// Background service worker — opens Side Panel, proxies localhost lookup/PDF render,
// and coordinates opt-in SSO MyASN Auto-Relogin (with multi-tab mutex & non-200 API detection).
// Strictly read-only on verification decisions: NEVER submits or approves applicant verifications.

if (typeof importScripts === "function") {
  try {
    importScripts("totp_helper.js");
  } catch (err) {
    console.warn("Verdok totp_helper import skipped:", err);
  }
  try {
    importScripts("rules_engine.js");
  } catch (err) {
    console.warn("Verdok rules_engine import skipped:", err);
  }
}

let cachedRules2026 = null;
async function loadBackgroundRules2026() {
  if (cachedRules2026) return cachedRules2026;
  const url = chrome.runtime?.getURL?.("rules_2026.json");
  if (!url) return null;
  const resp = await fetch(url);
  if (!resp.ok) return null;
  cachedRules2026 = await resp.json();
  return cachedRules2026;
}

const LOCAL_SERVER = "http://127.0.0.1:8765";
const BANPT_CACHE_TTL_MS = 10 * 24 * 3600 * 1000;
const BANPT_EMPTY_CACHE_TTL_MS = 30 * 60 * 1000;
const BANPT_CACHE_MAX_ENTRIES = 500;
const banptLookupCache = new Map();
const banptLookupInFlight = new Map();

function buildBanptCacheKey({ perguruanTinggi, prodi, tglLulus, tahunLulus }) {
  const norm = (s) => String(s || "").trim().replace(/\s+/g, " ").toLowerCase();
  return `${norm(perguruanTinggi)}|${norm(prodi)}|${norm(tglLulus)}|${norm(tahunLulus)}`;
}

function getFreshBanptCache(key) {
  const hit = banptLookupCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.ts >= hit.ttl) {
    banptLookupCache.delete(key);
    return null;
  }
  // Refresh LRU insertion order
  banptLookupCache.delete(key);
  banptLookupCache.set(key, hit);
  return hit.value;
}

function setBanptCache(key, value) {
  const status = String(value?.lookup?.status || "");
  if (!value?.ok || !status || status === "error") return;
  const ttl = status === "not_found" ? BANPT_EMPTY_CACHE_TTL_MS : BANPT_CACHE_TTL_MS;
  if (banptLookupCache.has(key)) banptLookupCache.delete(key);
  while (banptLookupCache.size >= BANPT_CACHE_MAX_ENTRIES) {
    const oldestKey = banptLookupCache.keys().next().value;
    if (oldestKey === undefined) break;
    banptLookupCache.delete(oldestKey);
  }
  banptLookupCache.set(key, { ts: Date.now(), ttl, value });
}
const VERIF_HOST = "verifikasi-sscasn.bkn.go.id";
const SSO_HOST = "sso-siasn.bkn.go.id";
const VERIF_LOGIN_URL = `https://${VERIF_HOST}/auth/login`;
const CONFIG_KEY = "verdokAutoReloginConfig";
const CREDS_KEY = "verdokAutoReloginCreds";
const RUNTIME_KEY = "verdokAutoReloginRuntime";

const RELOGIN_LOCK_TTL_MS = 90 * 1000;
const RELOGIN_ATTEMPT_WINDOW_MS = 5 * 60 * 1000;
const RELOGIN_MAX_ATTEMPTS = 3;
const RELOGIN_COOLDOWN_MS = 8 * 1000;
const CLICK_SSO_COOLDOWN_MS = 18 * 1000;
const OIDC_CALLBACK_WAIT_MS = 20 * 1000;
const POST_LOGIN_GRACE_MS = 15 * 1000;
const OIDC_TOKEN_VALID_WINDOW_MS = 60 * 1000;
const CONSECUTIVE_502_WINDOW_MS = 45 * 1000;
const DEDUPE_502_WINDOW_MS = 2500;
const NETWORK_ZERO_COOLDOWN_MS = 3000;
const DEFAULT_CONSECUTIVE_502_THRESHOLD = 2;

const DEFAULT_RELOGIN_CONFIG = {
  enabled: false,
  storageMode: "local", // "local" (default, persistent on this PC) | "session" (cleared on Chrome close)
  autoReloginOn502: true,
  autoReturnToList: true,
  consecutive502Threshold: DEFAULT_CONSECUTIVE_502_THRESHOLD,
  lastVerifListUrl: "",
};

const DEFAULT_RUNTIME = {
  active: false,
  ownerTabId: null,
  startedAt: 0,
  phase: "idle", // "idle" | "starting" | "sso_clicked" | "credentials_submitted" | "otp_submitted" | "exchanging_token"
  clickedSsoAt: 0,
  oidcTokenAt: 0,
  reason: "",
  waitingTabIds: [],
  attempts: [],
  attemptReasons: [],
  lastAttemptAt: 0,
  lastSuccessAt: 0,
  lastEvent: "",
  lastEventAt: 0,
  blockedReason: "",
  blockedKind: "", // "" | "rate_limit" | "auth" | "stuck" | "otp"
  blockedAt: 0,
  consecutive502Count: 0,
  last502At: 0,
  last502Url: "",
  lastZeroErrAt: 0,
  recent502Urls: {},
  lastStepKey: "",
  lastStepAt: 0,
};

function createDefaultRuntime() {
  return {
    ...DEFAULT_RUNTIME,
    waitingTabIds: [],
    attempts: [],
    attemptReasons: [],
    recent502Urls: {},
  };
}

let runtimeState = createDefaultRuntime();
let runtimeLoaded = false;
let runtimeLoadPromise = null;

chrome.sidePanel
  ?.setPanelBehavior?.({ openPanelOnActionClick: true })
  ?.catch?.((err) => console.error("SidePanel setup error:", err));

function storageGet(area, keys) {
  return new Promise((resolve) => {
    if (!area || typeof area.get !== "function") {
      resolve({});
      return;
    }
    try {
      const maybePromise = area.get(keys, (res) => resolve(res || {}));
      if (maybePromise && typeof maybePromise.then === "function") {
        maybePromise.then((res) => resolve(res || {})).catch(() => resolve({}));
      }
    } catch {
      resolve({});
    }
  });
}

function storageSet(area, obj) {
  return new Promise((resolve) => {
    if (!area || typeof area.set !== "function") {
      resolve();
      return;
    }
    try {
      const maybePromise = area.set(obj, () => resolve());
      if (maybePromise && typeof maybePromise.then === "function") {
        maybePromise.then(() => resolve()).catch(() => resolve());
      }
    } catch {
      resolve();
    }
  });
}

function storageRemove(area, keys) {
  return new Promise((resolve) => {
    if (!area || typeof area.remove !== "function") {
      resolve();
      return;
    }
    try {
      const maybePromise = area.remove(keys, () => resolve());
      if (maybePromise && typeof maybePromise.then === "function") {
        maybePromise.then(() => resolve()).catch(() => resolve());
      }
    } catch {
      resolve();
    }
  });
}

function getLocalStorageArea() {
  return chrome.storage?.local || null;
}

function getSessionStorageArea() {
  return chrome.storage?.session || null;
}

async function ensureRuntimeLoaded() {
  if (runtimeLoaded) return runtimeState;
  if (!runtimeLoadPromise) {
    runtimeLoadPromise = (async () => {
      const sess = getSessionStorageArea();
      if (sess) {
        const res = await storageGet(sess, [RUNTIME_KEY]);
        if (res?.[RUNTIME_KEY] && typeof res[RUNTIME_KEY] === "object") {
          runtimeState = { ...createDefaultRuntime(), ...res[RUNTIME_KEY] };
        }
      }
      runtimeLoaded = true;
      return runtimeState;
    })().catch(() => {
      runtimeLoaded = true;
      return runtimeState;
    });
  }
  return runtimeLoadPromise;
}

async function saveRuntimeState() {
  const sess = getSessionStorageArea();
  if (sess) {
    await storageSet(sess, { [RUNTIME_KEY]: runtimeState });
  }
}

async function loadReloginConfig() {
  const local = getLocalStorageArea();
  const res = await storageGet(local, [CONFIG_KEY]);
  const raw = res?.[CONFIG_KEY] && typeof res[CONFIG_KEY] === "object" ? res[CONFIG_KEY] : {};
  const threshold = Number(raw.consecutive502Threshold);
  return {
    ...DEFAULT_RELOGIN_CONFIG,
    ...raw,
    storageMode: raw.storageMode === "session" ? "session" : "local",
    autoReloginOn502: raw.autoReloginOn502 !== false,
    autoReturnToList: raw.autoReturnToList !== false,
    consecutive502Threshold:
      Number.isInteger(threshold) && threshold >= 1 && threshold <= 10
        ? threshold
        : DEFAULT_CONSECUTIVE_502_THRESHOLD,
    lastVerifListUrl: typeof raw.lastVerifListUrl === "string" ? raw.lastVerifListUrl : "",
  };
}

async function saveReloginConfig(patch) {
  const cur = await loadReloginConfig();
  const next = {
    ...cur,
    ...patch,
  };
  next.storageMode = next.storageMode === "session" ? "session" : "local";
  next.autoReloginOn502 = next.autoReloginOn502 !== false;
  next.autoReturnToList = next.autoReturnToList !== false;
  const local = getLocalStorageArea();
  if (local) {
    await storageSet(local, { [CONFIG_KEY]: next });
  }
  return next;
}

async function loadReloginCreds(storageModeOverride) {
  const cfg = storageModeOverride ? { storageMode: storageModeOverride } : await loadReloginConfig();
  const primaryArea =
    cfg.storageMode === "session" ? getSessionStorageArea() || getLocalStorageArea() : getLocalStorageArea();
  const res = await storageGet(primaryArea, [CREDS_KEY]);
  let creds = res?.[CREDS_KEY] && typeof res[CREDS_KEY] === "object" ? res[CREDS_KEY] : null;
  if (!creds && cfg.storageMode === "local") {
    const sessRes = await storageGet(getSessionStorageArea(), [CREDS_KEY]);
    if (sessRes?.[CREDS_KEY] && typeof sessRes[CREDS_KEY] === "object") {
      creds = sessRes[CREDS_KEY];
    }
  }
  return {
    username: String(creds?.username || "").trim(),
    password: String(creds?.password || ""),
    totpSecret: String(creds?.totpSecret || "").trim(),
  };
}

async function saveReloginCreds(creds, storageMode) {
  const clean = {
    username: String(creds?.username || "").trim(),
    password: String(creds?.password || ""),
    totpSecret: String(creds?.totpSecret || "").trim(),
  };
  const local = getLocalStorageArea();
  const sess = getSessionStorageArea();
  if (storageMode === "session" && sess) {
    await storageSet(sess, { [CREDS_KEY]: clean });
    if (local) await storageRemove(local, [CREDS_KEY]);
  } else if (local) {
    await storageSet(local, { [CREDS_KEY]: clean });
    if (sess) await storageRemove(sess, [CREDS_KEY]);
  }
  return clean;
}

async function clearReloginCreds() {
  const local = getLocalStorageArea();
  const sess = getSessionStorageArea();
  if (local) await storageRemove(local, [CREDS_KEY]);
  if (sess) await storageRemove(sess, [CREDS_KEY]);
}

function getHostnameSafe(urlStr) {
  try {
    return new URL(String(urlStr || "")).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function isVerifListUrl(urlStr) {
  const s = String(urlStr || "");
  return (
    getHostnameSafe(s) === VERIF_HOST &&
    /\/portal\/verification\/(?:verifikator|supervisor)\/[^/?#]+\/?(?:[?#].*)?$/i.test(s) &&
    !/\/detail(?:[/?#]|$)/i.test(s)
  );
}

function isLoginOrSsoUrl(urlStr) {
  const s = String(urlStr || "");
  const host = getHostnameSafe(s);
  if (host === SSO_HOST) return true;
  if (host === VERIF_HOST && /\/auth\/(?:login|logout|callback)(?:[/?#]|$)/i.test(s)) return true;
  return false;
}

function isAuthenticatedVerifUrl(urlStr) {
  const s = String(urlStr || "");
  if (getHostnameSafe(s) !== VERIF_HOST) return false;
  try {
    const pathname = new URL(s).pathname || "/";
    if (pathname === "/" || /^\/auth(?:\/|$)/i.test(pathname)) return false;
    return /^\/(?:portal|dashboard|verif|home)/i.test(pathname) || pathname.length > 1;
  } catch {
    return false;
  }
}

function getTabSafe(tabId) {
  return new Promise((resolve) => {
    if (!chrome.tabs || typeof chrome.tabs.get !== "function" || typeof tabId !== "number") {
      resolve(null);
      return;
    }
    try {
      const maybePromise = chrome.tabs.get(tabId, (tab) => resolve(tab || null));
      if (maybePromise && typeof maybePromise.then === "function") {
        maybePromise.then((tab) => resolve(tab || null)).catch(() => resolve(null));
      }
    } catch {
      resolve(null);
    }
  });
}

function sendTabMessageSafeBg(tabId, msg) {
  return new Promise((resolve) => {
    if (!chrome.tabs || typeof chrome.tabs.sendMessage !== "function" || typeof tabId !== "number") {
      resolve(null);
      return;
    }
    try {
      const maybePromise = chrome.tabs.sendMessage(tabId, msg, (resp) => resolve(resp || null));
      if (maybePromise && typeof maybePromise.then === "function") {
        maybePromise.then((resp) => resolve(resp || null)).catch(() => resolve(null));
      }
    } catch {
      resolve(null);
    }
  });
}

function isVerifApiUrl(urlStr) {
  const s = String(urlStr || "");
  const host = getHostnameSafe(s);
  if (!host || host === SSO_HOST) return false;
  if (host === "api-rekrutmen.bkn.go.id") return true;
  if (host === VERIF_HOST && /\/api\//i.test(s)) return true;
  return false;
}

function isReloginLockActive(now = Date.now()) {
  if (!runtimeState.active) return false;
  if (now - Number(runtimeState.startedAt || 0) > RELOGIN_LOCK_TTL_MS) {
    runtimeState.active = false;
    runtimeState.ownerTabId = null;
    runtimeState.startedAt = 0;
    runtimeState.lastStepKey = "";
    return false;
  }
  return true;
}

function pruneAttempts(now = Date.now()) {
  const list = Array.isArray(runtimeState.attempts) ? runtimeState.attempts : [];
  runtimeState.attempts = list.filter((ts) => now - Number(ts) < RELOGIN_ATTEMPT_WINDOW_MS);
  if (Array.isArray(runtimeState.attemptReasons)) {
    runtimeState.attemptReasons = runtimeState.attemptReasons
      .filter((item) => item && now - Number(item.at || 0) < RELOGIN_ATTEMPT_WINDOW_MS)
      .slice(-5);
  } else {
    runtimeState.attemptReasons = [];
  }
  return runtimeState.attempts;
}

function reset502Counters() {
  runtimeState.consecutive502Count = 0;
  runtimeState.last502At = 0;
  runtimeState.last502Url = "";
  runtimeState.lastZeroErrAt = 0;
  runtimeState.recent502Urls = {};
}

function pruneRecent502Urls(now = Date.now()) {
  const raw =
    runtimeState.recent502Urls && typeof runtimeState.recent502Urls === "object"
      ? runtimeState.recent502Urls
      : {};
  const next = {};
  for (const [k, ts] of Object.entries(raw)) {
    if (k && now - Number(ts || 0) < DEDUPE_502_WINDOW_MS) {
      next[k] = Number(ts);
    }
  }
  runtimeState.recent502Urls = next;
  return next;
}

function clearBlockState() {
  runtimeState.blockedReason = "";
  runtimeState.blockedKind = "";
  runtimeState.blockedAt = 0;
}

function isRateLimitBlock(reason = runtimeState.blockedReason, kind = runtimeState.blockedKind) {
  if (kind === "rate_limit") return true;
  return !kind && /^Batas auto-relogin tercapai/i.test(String(reason || ""));
}

async function maybeAutoClearExpiredBlock(now = Date.now()) {
  if (!runtimeState.blockedReason) return false;
  if (!isRateLimitBlock()) return false;
  const recent = pruneAttempts(now);
  const blockedAt = Number(runtimeState.blockedAt || runtimeState.lastAttemptAt || 0);
  if (recent.length >= RELOGIN_MAX_ATTEMPTS) return false;
  if (blockedAt && now - blockedAt < RELOGIN_ATTEMPT_WINDOW_MS) return false;
  clearBlockState();
  reset502Counters();
  await setRuntimeEvent("🔄 Cooldown jeda 5 menit selesai — Auto-Relogin aktif kembali.");
  return true;
}

function hasCompleteCreds(creds) {
  return Boolean(creds && creds.username && creds.password && creds.totpSecret);
}

function broadcastReloginUpdate() {
  try {
    const maybePromise = chrome.runtime?.sendMessage?.({ type: "SSO_RELOGIN_STATE_UPDATED" });
    if (maybePromise && typeof maybePromise.catch === "function") {
      maybePromise.catch(() => {});
    }
  } catch {
    // Side Panel might be closed
  }
}

async function setRuntimeEvent(msg) {
  runtimeState.lastEvent = String(msg || "");
  runtimeState.lastEventAt = Date.now();
  await saveRuntimeState();
  broadcastReloginUpdate();
}

function updateTabUrlSafe(tabId, url) {
  return new Promise((resolve) => {
    if (!chrome.tabs || typeof chrome.tabs.update !== "function" || typeof tabId !== "number") {
      resolve(false);
      return;
    }
    try {
      const maybePromise = chrome.tabs.update(tabId, { url }, () => resolve(true));
      if (maybePromise && typeof maybePromise.then === "function") {
        maybePromise.then(() => resolve(true)).catch(() => resolve(false));
      }
    } catch {
      resolve(false);
    }
  });
}

function reloadTabSafe(tabId) {
  return new Promise((resolve) => {
    if (!chrome.tabs || typeof chrome.tabs.reload !== "function" || typeof tabId !== "number") {
      resolve(false);
      return;
    }
    try {
      const maybePromise = chrome.tabs.reload(tabId, {}, () => resolve(true));
      if (maybePromise && typeof maybePromise.then === "function") {
        maybePromise.then(() => resolve(true)).catch(() => resolve(false));
      }
    } catch {
      resolve(false);
    }
  });
}

function queryTabsSafe(queryInfo) {
  return new Promise((resolve) => {
    if (!chrome.tabs || typeof chrome.tabs.query !== "function") {
      resolve([]);
      return;
    }
    try {
      const maybePromise = chrome.tabs.query(queryInfo, (tabs) => resolve(Array.isArray(tabs) ? tabs : []));
      if (maybePromise && typeof maybePromise.then === "function") {
        maybePromise.then((tabs) => resolve(Array.isArray(tabs) ? tabs : [])).catch(() => resolve([]));
      }
    } catch {
      resolve([]);
    }
  });
}

async function beginReloginCycle(tabId, reason, opts = {}) {
  await ensureRuntimeLoaded();
  const cfg = await loadReloginConfig();
  const creds = await loadReloginCreds(cfg.storageMode);
  const now = Date.now();

  if (!cfg.enabled && !opts.manual) {
    return { ok: false, skipped: true, reason: "disabled" };
  }
  if (!hasCompleteCreds(creds)) {
    return { ok: false, skipped: true, reason: "incomplete_creds" };
  }
  if (opts.navigateToLogin && typeof tabId !== "number") {
    return { ok: false, skipped: true, reason: "no_tab_id" };
  }
  if (!opts.manual) {
    await maybeAutoClearExpiredBlock(now);
    if (runtimeState.blockedReason) {
      return { ok: false, blocked: true, reason: runtimeState.blockedReason };
    }
  }

  if (isReloginLockActive(now)) {
    if (opts.manual) {
      // Allow manual button click to reset a stuck cycle cleanly
      runtimeState.active = false;
      runtimeState.ownerTabId = null;
      runtimeState.phase = "idle";
      runtimeState.clickedSsoAt = 0;
      runtimeState.lastStepKey = "";
    } else if (typeof tabId === "number" && runtimeState.ownerTabId !== tabId) {
      if (!runtimeState.waitingTabIds.includes(tabId)) {
        runtimeState.waitingTabIds.push(tabId);
        await saveRuntimeState();
      }
      return { ok: true, queued: true, ownerTabId: runtimeState.ownerTabId };
    } else {
      return { ok: true, alreadyOwner: true, ownerTabId: runtimeState.ownerTabId };
    }
  }

  if (!opts.manual) {
    const recent = pruneAttempts(now);
    if (recent.length >= RELOGIN_MAX_ATTEMPTS) {
      runtimeState.blockedReason = `Batas auto-relogin tercapai (${RELOGIN_MAX_ATTEMPTS}x dalam 5 menit). Cek koneksi/akun lalu klik Reset.`;
      runtimeState.blockedKind = "rate_limit";
      runtimeState.blockedAt = now;
      await setRuntimeEvent(`⛔ ${runtimeState.blockedReason}`);
      return { ok: false, blocked: true, reason: runtimeState.blockedReason };
    }
    if (runtimeState.lastAttemptAt && now - runtimeState.lastAttemptAt < RELOGIN_COOLDOWN_MS) {
      return { ok: false, cooldown: true, reason: "cooldown" };
    }
  } else {
    clearBlockState();
    runtimeState.attempts = [];
    runtimeState.attemptReasons = [];
    runtimeState.clickedSsoAt = 0;
    runtimeState.oidcTokenAt = 0;
  }

  runtimeState.active = true;
  runtimeState.ownerTabId = typeof tabId === "number" ? tabId : null;
  runtimeState.startedAt = now;
  runtimeState.phase = "starting";
  runtimeState.reason = String(reason || "Sesi habis");
  runtimeState.waitingTabIds = [];
  runtimeState.lastStepKey = "";
  runtimeState.lastStepAt = 0;
  reset502Counters();
  runtimeState.lastAttemptAt = now;
  pruneAttempts(now);
  runtimeState.attempts.push(now);
  runtimeState.attemptReasons.push({ at: now, reason: runtimeState.reason });
  if (runtimeState.attemptReasons.length > 5) {
    runtimeState.attemptReasons = runtimeState.attemptReasons.slice(-5);
  }
  await setRuntimeEvent(`🔄 Auto-Relogin dimulai (${runtimeState.reason})...`);

  if (opts.navigateToLogin && typeof tabId === "number") {
    await updateTabUrlSafe(tabId, VERIF_LOGIN_URL);
  }
  return { ok: true, started: true, ownerTabId: runtimeState.ownerTabId };
}

async function handleApiStatusSignal({ tabId, status, url, message = "", source = "api", isMainFrame = false }) {
  await ensureRuntimeLoaded();
  const cfg = await loadReloginConfig();
  if (!cfg.enabled) return { ok: false, ignored: true };
  const code = Number(status) || 0;
  const now = Date.now();
  const msgStr = String(message || "");
  await maybeAutoClearExpiredBlock(now);
  if (runtimeState.blockedReason) return { ok: false, blocked: true };

  if (code === 200) {
    if (
      runtimeState.consecutive502Count > 0 ||
      runtimeState.last502Url ||
      runtimeState.lastZeroErrAt ||
      (runtimeState.recent502Urls && Object.keys(runtimeState.recent502Urls).length > 0)
    ) {
      reset502Counters();
      await saveRuntimeState();
    }
    return { ok: true, reset: true };
  }

  // Never interrupt an active login/OIDC exchange or fire during post-login grace window
  if (isReloginLockActive(now)) {
    return { ok: false, ignored: true, reason: "relogin_in_progress" };
  }
  if (runtimeState.lastSuccessAt && now - runtimeState.lastSuccessAt < POST_LOGIN_GRACE_MS) {
    return { ok: false, ignored: true, reason: "post_login_grace" };
  }
  if (typeof tabId === "number") {
    const tab = await getTabSafe(tabId);
    if (tab?.url && isLoginOrSsoUrl(tab.url)) {
      return { ok: false, ignored: true, reason: "already_on_login_or_sso" };
    }
  }

  // Immediate trigger on 401 Unauthorized, or 403 explicitly mentioning expired/invalid token/session
  const isAuth403 =
    code === 403 &&
    /expired|unauthorized|invalid\s*token|token\s*(?:tidak|invalid|expired)|sesi\s*(?:habis|berakhir)|silakan\s*login/i.test(
      msgStr
    );
  if (code === 401 || isAuth403) {
    return beginReloginCycle(tabId, `HTTP ${code} (${source})`, { navigateToLogin: true });
  }

  // Consecutive 502 (or CORS-stripped 502 reported as status 0 with non-abort network error)
  const isAbortMsg = /\babort(?:ed)?\b|\bcancel(?:ed|led)?\b/i.test(msgStr);
  const isZeroNetwork = code === 0 && !isAbortMsg && /failed\s+to\s+fetch|network\s*error/i.test(msgStr);
  const isGateway502 = code === 502 || isZeroNetwork;
  if (isGateway502 && cfg.autoReloginOn502) {
    if (isZeroNetwork && globalThis.navigator?.onLine === false) {
      return { ok: false, ignored: true, reason: "offline" };
    }
    const normUrl = String(url || "").split("?")[0];
    const recentUrls = pruneRecent502Urls(now);
    // Deduplicate the same failed HTTP request reported by both webRequest and api_hook (even interleaved)
    if (normUrl && recentUrls[normUrl] && now - Number(recentUrls[normUrl]) < DEDUPE_502_WINDOW_MS) {
      return { ok: true, deduped: true, counted: runtimeState.consecutive502Count };
    }
    // Collapse simultaneous status=0 network errors (e.g., Wi-Fi blip / sleep-wake) into a single count
    if (isZeroNetwork && runtimeState.lastZeroErrAt && now - runtimeState.lastZeroErrAt < NETWORK_ZERO_COOLDOWN_MS) {
      if (normUrl) recentUrls[normUrl] = now;
      await saveRuntimeState();
      return { ok: true, deduped: true, counted: runtimeState.consecutive502Count };
    }
    if (runtimeState.last502At && now - runtimeState.last502At > CONSECUTIVE_502_WINDOW_MS) {
      runtimeState.consecutive502Count = 0;
    }
    runtimeState.consecutive502Count += 1;
    runtimeState.last502At = now;
    runtimeState.last502Url = normUrl;
    if (normUrl) recentUrls[normUrl] = now;
    if (isZeroNetwork) {
      runtimeState.lastZeroErrAt = now;
    }
    const threshold = cfg.consecutive502Threshold || DEFAULT_CONSECUTIVE_502_THRESHOLD;
    await saveRuntimeState();

    if (runtimeState.consecutive502Count >= threshold) {
      const label = isMainFrame
        ? `Halaman HTTP 502 (${runtimeState.consecutive502Count}x)`
        : `API HTTP ${code || "502/CORS"} beruntun (${runtimeState.consecutive502Count}x)`;
      return beginReloginCycle(tabId, label, { navigateToLogin: true });
    }
    await setRuntimeEvent(
      `⚠️ Terdeteksi API HTTP ${code || "502/CORS"} (${runtimeState.consecutive502Count}/${threshold}) — memantau sebelum relogin...`
    );
    return { ok: true, counted: runtimeState.consecutive502Count, threshold };
  }

  return { ok: false, ignored: true };
}

async function completeReloginCycle(tabId, currentUrl, hasAuthToken = false) {
  await ensureRuntimeLoaded();
  const now = Date.now();
  const recentTokenExchange = Boolean(
    runtimeState.oidcTokenAt && now - Number(runtimeState.oidcTokenAt) < OIDC_TOKEN_VALID_WINDOW_MS
  );
  // Require both an authenticated portal route AND either a local auth token or recent 2xx OIDC token exchange
  if (!isAuthenticatedVerifUrl(currentUrl) || (!hasAuthToken && !recentTokenExchange)) {
    return { ok: true, action: "none" };
  }
  const cfg = await loadReloginConfig();
  const wasActive = isReloginLockActive(now) && (runtimeState.ownerTabId === null || runtimeState.ownerTabId === tabId);
  if (!wasActive) {
    return { ok: true, action: "none" };
  }

  const waiting = Array.isArray(runtimeState.waitingTabIds) ? runtimeState.waitingTabIds.slice() : [];
  runtimeState.active = false;
  runtimeState.ownerTabId = null;
  runtimeState.startedAt = 0;
  runtimeState.phase = "idle";
  runtimeState.clickedSsoAt = 0;
  runtimeState.oidcTokenAt = 0;
  runtimeState.waitingTabIds = [];
  // Keep recent attempts so pruneAttempts() still bounds slow login -> 401 -> relogin loops
  pruneAttempts(now);
  reset502Counters();
  runtimeState.lastStepKey = "";
  clearBlockState();
  runtimeState.lastSuccessAt = now;
  await setRuntimeEvent("✅ Auto-Relogin SSO berhasil! Sesi aktif kembali.");

  // Resume waiting SSCASN standby tabs without reloading /auth/login (which would trigger a cascade of relogins)
  const listTarget =
    cfg.autoReturnToList && cfg.lastVerifListUrl && isVerifListUrl(cfg.lastVerifListUrl)
      ? cfg.lastVerifListUrl
      : "";
  for (const wtId of waiting) {
    if (typeof wtId === "number" && wtId !== tabId) {
      if (listTarget) {
        const wtTab = await getTabSafe(wtId);
        if (wtTab?.url && isLoginOrSsoUrl(wtTab.url)) {
          void updateTabUrlSafe(wtId, listTarget);
          continue;
        }
      }
      void reloadTabSafe(wtId);
    }
  }

  if (listTarget) {
    const curNorm = String(currentUrl || "").split("#")[0].replace(/\/+$/, "");
    const targetNorm = listTarget.split("#")[0].replace(/\/+$/, "");
    if (curNorm !== targetNorm && !isVerifListUrl(currentUrl)) {
      return { ok: true, action: "return_to_list", targetUrl: listTarget };
    }
  }
  return { ok: true, action: "completed" };
}

async function getSanitizedStateForPanel() {
  await ensureRuntimeLoaded();
  await maybeAutoClearExpiredBlock();
  const cfg = await loadReloginConfig();
  const creds = await loadReloginCreds(cfg.storageMode);
  const totpHelper = globalThis.VerdokTotp;
  let totpMeta = null;
  if (creds.totpSecret && totpHelper?.extractTotpParams) {
    const parsed = totpHelper.extractTotpParams(creds.totpSecret);
    if (parsed.ok) {
      totpMeta = {
        issuer: parsed.issuer || "",
        account: parsed.account || "",
        digits: parsed.digits,
        period: parsed.period,
      };
    }
  }
  const recentCount = pruneAttempts().length;
  const attemptReasons = Array.isArray(runtimeState.attemptReasons)
    ? runtimeState.attemptReasons.slice(-5)
    : [];
  const lastAttemptReason = attemptReasons.length > 0 ? attemptReasons[attemptReasons.length - 1].reason : runtimeState.reason;
  return {
    ok: true,
    config: cfg,
    credsSummary: {
      username: creds.username,
      hasUsername: Boolean(creds.username),
      hasPassword: Boolean(creds.password),
      hasTotpSecret: Boolean(creds.totpSecret),
      complete: hasCompleteCreds(creds),
      totpMeta,
    },
    runtime: {
      active: isReloginLockActive(),
      ownerTabId: runtimeState.ownerTabId,
      reason: runtimeState.reason,
      lastAttemptReason: lastAttemptReason || "",
      attemptReasons,
      lastSuccessAt: runtimeState.lastSuccessAt,
      lastEvent: runtimeState.lastEvent,
      lastEventAt: runtimeState.lastEventAt,
      blockedReason: runtimeState.blockedReason,
      blockedKind: runtimeState.blockedKind || "",
      blockedAt: Number(runtimeState.blockedAt || 0),
      consecutive502Count: runtimeState.consecutive502Count,
      recentAttempts: recentCount,
    },
  };
}

// Observe real HTTP status codes (including 502 even when nginx omits CORS headers!)
chrome.webRequest?.onCompleted?.addListener?.(
  (details) => {
    if (!details || typeof details.statusCode !== "number") return;
    const url = String(details.url || "");
    const tabId = typeof details.tabId === "number" && details.tabId >= 0 ? details.tabId : null;
    if (details.type === "main_frame") {
      if (getHostnameSafe(url) === VERIF_HOST && details.statusCode === 502) {
        void handleApiStatusSignal({
          tabId,
          status: 502,
          url,
          source: "webRequest-page",
          isMainFrame: true,
        });
      }
      return;
    }
    // Observe successful Keycloak OIDC token exchange so we know Angular is completing login callback!
    if (
      getHostnameSafe(url) === SSO_HOST &&
      /\/protocol\/openid-connect\/token(?:[/?#]|$)/i.test(url) &&
      details.statusCode >= 200 &&
      details.statusCode < 300
    ) {
      void (async () => {
        await ensureRuntimeLoaded();
        runtimeState.oidcTokenAt = Date.now();
        if (runtimeState.active) {
          runtimeState.phase = "exchanging_token";
        }
        await saveRuntimeState();
      })();
      return;
    }
    if (!isVerifApiUrl(url)) return;
    if (details.statusCode === 200 || details.statusCode === 401 || details.statusCode === 502) {
      void handleApiStatusSignal({
        tabId,
        status: details.statusCode,
        url,
        source: "webRequest",
      });
    }
  },
  {
    urls: ["https://*.bkn.go.id/*", "http://*.bkn.go.id/*"],
    types: ["xmlhttprequest", "main_frame"],
  }
);

chrome.tabs?.onRemoved?.addListener?.((removedTabId) => {
  void (async () => {
    await ensureRuntimeLoaded();
    let changed = false;
    if (Array.isArray(runtimeState.waitingTabIds) && runtimeState.waitingTabIds.includes(removedTabId)) {
      runtimeState.waitingTabIds = runtimeState.waitingTabIds.filter((id) => id !== removedTabId);
      changed = true;
    }
    if (runtimeState.active && runtimeState.ownerTabId === removedTabId) {
      runtimeState.active = false;
      runtimeState.ownerTabId = null;
      runtimeState.startedAt = 0;
      runtimeState.phase = "idle";
      changed = true;
    }
    if (changed) {
      await saveRuntimeState();
      broadcastReloginUpdate();
    }
  })();
});

let supDailyCommitChain = Promise.resolve();

function commitSupDailyCounterSerialized({ key, status, mode, verifStatus, today, ts }) {
  const run = async () => {
    const res = await chrome.storage.local.get(["dailySupProcessedCounter"]);
    const raw = res?.dailySupProcessedCounter;
    const rawDate = typeof raw?.date === "string" ? raw.date.trim() : "";
    const rawItems =
      raw?.items && typeof raw.items === "object" && !Array.isArray(raw.items) ? raw.items : {};
    const rawYesterday =
      raw?.yesterday && typeof raw.yesterday === "object" && Number(raw.yesterday.total) > 0
        ? { date: String(raw.yesterday.date || ""), total: Number(raw.yesterday.total) }
        : null;
    let items = {};
    let yesterday = rawYesterday;
    if (rawDate === today) {
      items = { ...rawItems };
    } else {
      const prevTotal = Object.keys(rawItems).filter((k) => {
        const v = rawItems[k];
        const st = String(v?.status || "").trim().toUpperCase();
        return v && typeof v === "object" && (st === "SETUJU" || st === "KOREKSI");
      }).length;
      if (prevTotal > 0 && rawDate) {
        yesterday = { date: rawDate, total: prevTotal };
      }
    }
    const prev = items[key];
    const prevVerif = String(prev?.verifStatus || "").trim().toUpperCase();
    const finalVerif =
      verifStatus || (prevVerif === "MS" || prevVerif === "TMS" ? prevVerif : "");
    items[key] = {
      status,
      mode,
      ...(finalVerif ? { verifStatus: finalVerif } : {}),
      at: ts,
      source: "submit",
    };
    const keys = Object.keys(items);
    if (keys.length > 2000) {
      const sorted = keys.sort((a, b) => Number(items[a]?.at || 0) - Number(items[b]?.at || 0));
      const removeCount = sorted.length - 2000;
      for (let i = 0; i < removeCount; i += 1) {
        delete items[sorted[i]];
      }
    }
    await chrome.storage.local.set({
      dailySupProcessedCounter: { date: today, items, yesterday },
    });
    return { key, status, total: Object.keys(items).length };
  };
  const next = supDailyCommitChain.then(run, run);
  supDailyCommitChain = next.catch(() => {});
  return next;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "LOOKUP_PELAMAR") {
    fetch(`${LOCAL_SERVER}/pelamar/lookup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        niks: msg.niks || [],
        no_registers: msg.noRegisters || [],
      }),
    })
      .then((r) => r.json())
      .then((data) => sendResponse({ ok: true, ...data }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg?.type === "RENDER_PDF_PAGES") {
    const cleanB64 = String(msg.base64 || "").trim();
    if (!cleanB64) {
      sendResponse({ ok: false, error: "Data PDF kosong." });
      return false;
    }
    try {
      const bin = atob(cleanB64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) {
        bytes[i] = bin.charCodeAt(i);
      }
      const ctype = String(msg.contentType || "application/pdf");
      const fname = String(msg.filename || "document.pdf");
      const form = new FormData();
      form.append("file", new Blob([bytes], { type: ctype }), fname);
      form.append("dpi", String(Number(msg.dpi) || 180));
      form.append("max_pages", String(Number(msg.maxPages) || 8));

      const timeoutMs = Math.max(2000, Math.min(30000, Number(msg.timeoutMs) || 20000));
      const controller = typeof AbortController === "function" ? new AbortController() : null;
      const timerId = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
      const fetchOpts = { method: "POST", body: form };
      if (controller) fetchOpts.signal = controller.signal;

      fetch(`${LOCAL_SERVER}/render-pdf-pages`, fetchOpts)
        .then(async (r) => {
          if (!r.ok) {
            sendResponse({ ok: false, error: `Server lokal HTTP ${r.status}` });
            return;
          }
          const data = await r.json();
          sendResponse(data && typeof data === "object" ? data : { ok: false, error: "Respons server tidak valid" });
        })
        .catch((err) => {
          const isAbort = err?.name === "AbortError" || /abort/i.test(String(err || ""));
          sendResponse({
            ok: false,
            error: isAbort ? `Timeout: server lokal sibuk (>${Math.round(timeoutMs / 1000)} dtk)` : String(err),
          });
        })
        .finally(() => {
          if (timerId !== null) clearTimeout(timerId);
        });
      return true;
    } catch (err) {
      sendResponse({ ok: false, error: String(err) });
      return false;
    }
  }

  // ---------- SSO AUTO-RELOGIN COORDINATOR ----------

  if (msg?.type === "VERDOK_DAILY_SUBMIT_COMMIT") {
    const entry = msg.entry || {};
    const key =
      String(entry.applicantKey || "").trim() ||
      String(entry.nik || "").trim() ||
      (String(entry.noRegister || "").trim() ? `reg:${String(entry.noRegister).trim()}` : "") ||
      (String(entry.nama || "").trim()
        ? `nama:${String(entry.nama).replace(/\s+/g, " ").trim().toLowerCase()}`
        : "");
    if (!key) {
      sendResponse({ ok: false, reason: "empty_key" });
      return false;
    }
    const status = entry.status === "TMS" ? "TMS" : "MS";
    const mode = entry.mode === "s1" ? "s1" : "slta";
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(
      now.getDate()
    ).padStart(2, "0")}`;
    const ts = now.getTime();
    (async () => {
      const res = await chrome.storage.local.get(["dailyProcessedCounter"]);
      const raw = res?.dailyProcessedCounter;
      const rawDate = typeof raw?.date === "string" ? raw.date.trim() : "";
      const rawItems =
        raw?.items && typeof raw.items === "object" && !Array.isArray(raw.items) ? raw.items : {};
      const rawYesterday =
        raw?.yesterday && typeof raw.yesterday === "object" && Number(raw.yesterday.total) > 0
          ? { date: String(raw.yesterday.date || ""), total: Number(raw.yesterday.total) }
          : null;
      let items = {};
      let yesterday = rawYesterday;
      if (rawDate === today) {
        items = { ...rawItems };
      } else {
        const prevTotal = Object.keys(rawItems).length;
        if (prevTotal > 0 && rawDate) {
          yesterday = { date: rawDate, total: prevTotal };
        }
      }
      items[key] = { status, mode, at: ts, source: "submit" };
      const keys = Object.keys(items);
      if (keys.length > 2000) {
        const sorted = keys.sort((a, b) => Number(items[a]?.at || 0) - Number(items[b]?.at || 0));
        const removeCount = sorted.length - 2000;
        for (let i = 0; i < removeCount; i += 1) {
          delete items[sorted[i]];
        }
      }
      await chrome.storage.local.set({
        dailyProcessedCounter: { date: today, items, yesterday },
      });
      await chrome.storage.local.remove("verdokPendingDetailSubmit");
      sendResponse({ ok: true, key, status, total: Object.keys(items).length });
    })().catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg?.type === "VERDOK_SUP_DAILY_SUBMIT_COMMIT") {
    const entry = msg.entry || {};
    const key =
      String(entry.applicantKey || "").trim() ||
      String(entry.nik || "").trim() ||
      (String(entry.noRegister || "").trim() ? `reg:${String(entry.noRegister).trim()}` : "") ||
      (String(entry.nama || "").trim()
        ? `nama:${String(entry.nama).replace(/\s+/g, " ").trim().toLowerCase()}`
        : "");
    if (!key) {
      sendResponse({ ok: false, reason: "empty_key" });
      return false;
    }
    const rawStatus = String(entry.status || "").trim().toUpperCase();
    if (rawStatus !== "SETUJU" && rawStatus !== "KOREKSI") {
      sendResponse({ ok: false, reason: "invalid_status" });
      return false;
    }
    const status = rawStatus;
    const mode = entry.mode === "s1" ? "s1" : "slta";
    const rawVerif = String(entry.verifStatus || "").trim().toUpperCase();
    const verifStatus = rawVerif === "MS" || rawVerif === "TMS" ? rawVerif : "";
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(
      now.getDate()
    ).padStart(2, "0")}`;
    const ts = now.getTime();
    commitSupDailyCounterSerialized({ key, status, mode, verifStatus, today, ts })
      .then((out) => sendResponse({ ok: true, ...out }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg?.type === "SSO_RELOGIN_GET_STATE") {
    getSanitizedStateForPanel()
      .then((data) => sendResponse(data))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg?.type === "SSO_RELOGIN_GET_PREVIEW_OTP") {
    // Only trusted extension pages (Side Panel, no sender.tab) may request preview OTP
    if (sender?.tab) {
      sendResponse({ ok: false, error: "Akses ditolak." });
      return false;
    }
    (async () => {
      const cfg = await loadReloginConfig();
      const creds = await loadReloginCreds(cfg.storageMode);
      const secret = String(msg.secretOverride || creds.totpSecret || "").trim();
      if (!secret) {
        sendResponse({ ok: false, error: "Secret OTP belum diisi." });
        return;
      }
      const totpHelper = globalThis.VerdokTotp;
      if (!totpHelper?.generateTotp) {
        sendResponse({ ok: false, error: "Helper TOTP tidak tersedia." });
        return;
      }
      const res = await totpHelper.generateTotp(secret);
      sendResponse(res);
    })().catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg?.type === "SSO_RELOGIN_SAVE_CONFIG") {
    if (sender?.tab) {
      sendResponse({ ok: false, error: "Akses ditolak." });
      return false;
    }
    (async () => {
      await ensureRuntimeLoaded();
      const prevCfg = await loadReloginConfig();
      const prevCreds = await loadReloginCreds(prevCfg.storageMode);
      const nextMode = msg.storageMode === "session" ? "session" : "local";

      const nextUsername =
        typeof msg.username === "string" ? msg.username.trim() : prevCreds.username;
      const nextPassword =
        typeof msg.password === "string" && msg.password.length > 0 ? msg.password : prevCreds.password;
      const nextTotpSecret =
        typeof msg.totpSecret === "string" && msg.totpSecret.trim().length > 0
          ? msg.totpSecret.trim()
          : prevCreds.totpSecret;

      if (nextTotpSecret && globalThis.VerdokTotp?.extractTotpParams) {
        const check = globalThis.VerdokTotp.extractTotpParams(nextTotpSecret);
        if (!check.ok) {
          sendResponse({ ok: false, error: check.error });
          return;
        }
      }

      await saveReloginCreds(
        { username: nextUsername, password: nextPassword, totpSecret: nextTotpSecret },
        nextMode
      );

      const nextCfg = await saveReloginConfig({
        enabled: typeof msg.enabled === "boolean" ? msg.enabled : prevCfg.enabled,
        storageMode: nextMode,
        autoReloginOn502:
          typeof msg.autoReloginOn502 === "boolean" ? msg.autoReloginOn502 : prevCfg.autoReloginOn502,
        autoReturnToList:
          typeof msg.autoReturnToList === "boolean" ? msg.autoReturnToList : prevCfg.autoReturnToList,
        consecutive502Threshold: Number.isInteger(Number(msg.consecutive502Threshold))
          ? Number(msg.consecutive502Threshold)
          : prevCfg.consecutive502Threshold,
      });

      // Reset block & attempt counter whenever user saves/updates configuration
      clearBlockState();
      runtimeState.attempts = [];
      runtimeState.attemptReasons = [];
      reset502Counters();
      await setRuntimeEvent(
        nextCfg.enabled
          ? `✅ Pengaturan Auto-Relogin tersimpan (${nextMode === "session" ? "hanya sesi ini" : "lokal permanen"}).`
          : "Pengaturan Auto-Relogin tersimpan (Nonaktif)."
      );

      const state = await getSanitizedStateForPanel();
      sendResponse(state);
    })().catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg?.type === "SSO_RELOGIN_CLEAR_CREDS") {
    if (sender?.tab) {
      sendResponse({ ok: false, error: "Akses ditolak." });
      return false;
    }
    (async () => {
      await ensureRuntimeLoaded();
      await clearReloginCreds();
      await saveReloginConfig({ enabled: false });
      runtimeState = createDefaultRuntime();
      await setRuntimeEvent("🗑️ Kredensial & secret OTP telah dihapus dari browser.");
      const state = await getSanitizedStateForPanel();
      sendResponse(state);
    })().catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg?.type === "SSO_RELOGIN_RESET_BLOCK") {
    if (sender?.tab) {
      sendResponse({ ok: false, error: "Akses ditolak." });
      return false;
    }
    (async () => {
      await ensureRuntimeLoaded();
      clearBlockState();
      runtimeState.attempts = [];
      runtimeState.attemptReasons = [];
      runtimeState.active = false;
      runtimeState.ownerTabId = null;
      runtimeState.startedAt = 0;
      runtimeState.phase = "idle";
      runtimeState.clickedSsoAt = 0;
      runtimeState.oidcTokenAt = 0;
      runtimeState.lastStepKey = "";
      reset502Counters();
      await setRuntimeEvent("🔄 Status Auto-Relogin di-reset. Siap digunakan lagi.");
      const state = await getSanitizedStateForPanel();
      sendResponse(state);
    })().catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg?.type === "SSO_RELOGIN_TRIGGER_NOW") {
    if (sender?.tab) {
      sendResponse({ ok: false, error: "Akses ditolak." });
      return false;
    }
    (async () => {
      let targetTabId = typeof msg.tabId === "number" ? msg.tabId : null;
      let targetTabUrl = "";
      if (targetTabId === null) {
        const tabs = await queryTabsSafe({ active: true, currentWindow: true });
        if (tabs[0]?.id) {
          targetTabId = tabs[0].id;
          targetTabUrl = String(tabs[0].url || "");
        }
      } else {
        const tab = await getTabSafe(targetTabId);
        targetTabUrl = String(tab?.url || "");
      }
      if (targetTabId === null) {
        sendResponse({ ok: false, error: "Tab aktif tidak ditemukan." });
        return;
      }
      const alreadyOnLoginOrSso = isLoginOrSsoUrl(targetTabUrl);
      const res = await beginReloginCycle(targetTabId, "Manual dari Side Panel", {
        manual: true,
        navigateToLogin: !alreadyOnLoginOrSso,
      });
      if (res.ok && alreadyOnLoginOrSso) {
        // Trigger sso_relogin.js directly on the current page without reloading/flickering
        const ack = await sendTabMessageSafeBg(targetTabId, { type: "SSO_RELOGIN_RESUME_PAGE" });
        if (!ack?.ok) {
          await updateTabUrlSafe(targetTabId, VERIF_LOGIN_URL);
        }
      }
      sendResponse(res);
    })().catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg?.type === "SSO_RELOGIN_REMEMBER_LIST_URL") {
    const url = String(msg.url || sender?.tab?.url || "");
    if (!isVerifListUrl(url)) {
      sendResponse({ ok: false, ignored: true });
      return false;
    }
    saveReloginConfig({ lastVerifListUrl: url })
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg?.type === "SSO_RELOGIN_API_SIGNAL") {
    const tabId = typeof sender?.tab?.id === "number" ? sender.tab.id : null;
    handleApiStatusSignal({
      tabId,
      status: msg.status,
      url: msg.url,
      message: msg.message,
      source: "api_hook",
    })
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg?.type === "SSO_RELOGIN_API_OK") {
    handleApiStatusSignal({
      tabId: typeof sender?.tab?.id === "number" ? sender.tab.id : null,
      status: 200,
      url: msg.url || "",
      source: "api_hook",
    })
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg?.type === "SSO_RELOGIN_REQUEST_STEP") {
    (async () => {
      await ensureRuntimeLoaded();
      const tabId = typeof sender?.tab?.id === "number" ? sender.tab.id : null;
      const tabUrl = sender?.tab ? String(sender.tab.url || "") : String(msg.url || "");
      const host = getHostnameSafe(tabUrl);
      const step = String(msg.step || "");

      // STRICT ORIGIN GUARD: only verifikasi-sscasn.bkn.go.id and sso-siasn.bkn.go.id are permitted
      if (host !== VERIF_HOST && host !== SSO_HOST) {
        sendResponse({ ok: false, action: "none", error: "Host tidak diizinkan." });
        return;
      }

      if (host === VERIF_HOST && step === "post_login_check") {
        const res = await completeReloginCycle(tabId, tabUrl, Boolean(msg.hasAuthToken));
        sendResponse(res);
        return;
      }

      const cfg = await loadReloginConfig();
      const creds = await loadReloginCreds(cfg.storageMode);
      if (!cfg.enabled && !isReloginLockActive()) {
        sendResponse({ ok: true, action: "none", reason: "disabled" });
        return;
      }
      if (!hasCompleteCreds(creds)) {
        sendResponse({ ok: true, action: "none", reason: "incomplete_creds" });
        return;
      }
      await maybeAutoClearExpiredBlock();
      if (runtimeState.blockedReason) {
        sendResponse({ ok: true, action: "blocked", reason: runtimeState.blockedReason });
        return;
      }

      // Step on verifikasi-sscasn.bkn.go.id/auth/login -> acquire mutex and click SSO button AT MOST ONCE per cycle!
      if (host === VERIF_HOST && step === "login_page") {
        const now = Date.now();
        // Guard 1: OIDC callback detected at document_start or token exchange observed -> NEVER click SSO again!
        if (
          msg.recentOidcCallback ||
          (runtimeState.oidcTokenAt && now - Number(runtimeState.oidcTokenAt) < OIDC_CALLBACK_WAIT_MS)
        ) {
          await setRuntimeEvent("⏳ Menyelesaikan callback token SSO MyASN...");
          sendResponse({ ok: true, action: "wait_callback" });
          return;
        }

        // Guard 2a: If another tab already owns the active relogin lock, queue this tab BEFORE Guard 3 cooldown!
        if (
          isReloginLockActive(now) &&
          runtimeState.ownerTabId !== null &&
          tabId !== null &&
          runtimeState.ownerTabId !== tabId
        ) {
          if (!runtimeState.waitingTabIds.includes(tabId)) {
            runtimeState.waitingTabIds.push(tabId);
            await saveRuntimeState();
          }
          sendResponse({ ok: true, action: "wait_other_tab" });
          return;
        }

        // Guard 2b: If this tab ALREADY clicked SSO / submitted credentials / submitted OTP in this cycle,
        // returning to /auth/login means keycloak-js is processing the callback (it strips #code= immediately!).
        if (
          isReloginLockActive(now) &&
          (runtimeState.ownerTabId === null || runtimeState.ownerTabId === tabId) &&
          ["sso_clicked", "credentials_submitted", "otp_submitted", "exchanging_token"].includes(runtimeState.phase)
        ) {
          const elapsedSinceClick = now - Number(runtimeState.clickedSsoAt || runtimeState.startedAt || 0);
          if (elapsedSinceClick < OIDC_CALLBACK_WAIT_MS) {
            await setRuntimeEvent("⏳ Menunggu Angular menyelesaikan autentikasi SSO MyASN...");
            sendResponse({ ok: true, action: "wait_callback" });
            return;
          }
          // Stuck on /auth/login for >20s after returning from SSO -> stop cleanly instead of flickering!
          runtimeState.active = false;
          runtimeState.ownerTabId = null;
          runtimeState.phase = "idle";
          runtimeState.blockedReason =
            "Login SSO kembali ke /auth/login lebih dari 20 dtk tanpa masuk portal. Coba login manual sekali lalu klik Reset Jeda.";
          runtimeState.blockedKind = "stuck";
          runtimeState.blockedAt = now;
          await setRuntimeEvent(`⛔ ${runtimeState.blockedReason}`);
          sendResponse({ ok: true, action: "blocked", reason: runtimeState.blockedReason });
          return;
        }

        // Guard 3: Hard cooldown between SSO clicks so we NEVER flicker/bounce on /auth/login
        if (runtimeState.clickedSsoAt && now - Number(runtimeState.clickedSsoAt) < CLICK_SSO_COOLDOWN_MS) {
          sendResponse({ ok: true, action: "wait_callback" });
          return;
        }

        const cycle = await beginReloginCycle(tabId, "Halaman /auth/login SSCASN", {
          navigateToLogin: false,
        });
        if (!cycle.ok) {
          sendResponse({ ok: true, action: cycle.blocked ? "blocked" : "none", reason: cycle.reason });
          return;
        }
        if (cycle.queued) {
          sendResponse({ ok: true, action: "wait_other_tab" });
          return;
        }
        runtimeState.phase = "sso_clicked";
        runtimeState.clickedSsoAt = now;
        await setRuntimeEvent("🔑 Di /auth/login — mengklik Masuk dengan SSO MyASN...");
        sendResponse({ ok: true, action: "click_sso" });
        return;
      }

      // Steps on sso-siasn.bkn.go.id (Keycloak)
      if (host === SSO_HOST && (step === "credentials" || step === "otp")) {
        // Acquire lock if user landed directly on SSO redirect without visiting /auth/login first
        if (!isReloginLockActive()) {
          const cycle = await beginReloginCycle(tabId, "Redirect langsung ke SSO MyASN", {
            navigateToLogin: false,
          });
          if (!cycle.ok) {
            sendResponse({ ok: true, action: cycle.blocked ? "blocked" : "none", reason: cycle.reason });
            return;
          }
          if (cycle.queued) {
            sendResponse({ ok: true, action: "wait_other_tab" });
            return;
          }
        } else if (runtimeState.ownerTabId !== null && tabId !== null && runtimeState.ownerTabId !== tabId) {
          if (!runtimeState.waitingTabIds.includes(tabId)) {
            runtimeState.waitingTabIds.push(tabId);
            await saveRuntimeState();
          }
          sendResponse({ ok: true, action: "wait_other_tab" });
          return;
        }

        const stepKey = `${step}:${String(msg.stepKey || tabUrl)}`;
        const now = Date.now();
        if (runtimeState.lastStepKey === stepKey && now - Number(runtimeState.lastStepAt || 0) < 15000) {
          sendResponse({ ok: true, action: "none", reason: "already_submitted_step" });
          return;
        }
        runtimeState.lastStepKey = stepKey;
        runtimeState.lastStepAt = now;
        await saveRuntimeState();

        if (step === "credentials") {
          runtimeState.phase = "credentials_submitted";
          runtimeState.startedAt = now;
          runtimeState.clickedSsoAt = runtimeState.clickedSsoAt || now;
          await setRuntimeEvent("🔑 Mengisi Username & Password di SSO MyASN...");
          sendResponse({
            ok: true,
            action: "fill_credentials",
            username: creds.username,
            password: creds.password,
          });
          return;
        }

        if (step === "otp") {
          const totpHelper = globalThis.VerdokTotp;
          if (!totpHelper?.generateTotpSafe) {
            runtimeState.blockedReason = "Helper TOTP tidak tersedia di service worker.";
            runtimeState.blockedKind = "otp";
            runtimeState.blockedAt = now;
            await setRuntimeEvent(`⛔ ${runtimeState.blockedReason}`);
            sendResponse({ ok: false, action: "blocked", reason: runtimeState.blockedReason });
            return;
          }
          runtimeState.startedAt = now;
          await setRuntimeEvent("🔐 Menghasilkan kode OTP 6-digit untuk SSO MyASN...");
          const otpRes = await totpHelper.generateTotpSafe(creds.totpSecret, { minRemainingSec: 3 });
          if (!otpRes.ok) {
            runtimeState.blockedReason = `OTP gagal dibuat: ${otpRes.error}`;
            runtimeState.blockedKind = "otp";
            runtimeState.blockedAt = Date.now();
            runtimeState.active = false;
            runtimeState.ownerTabId = null;
            runtimeState.phase = "idle";
            await setRuntimeEvent(`⛔ ${runtimeState.blockedReason}`);
            sendResponse({ ok: false, action: "blocked", reason: runtimeState.blockedReason });
            return;
          }
          runtimeState.phase = "otp_submitted";
          runtimeState.startedAt = Date.now();
          runtimeState.clickedSsoAt = Date.now();
          await setRuntimeEvent(
            `🔐 Mengirim kode OTP ke SSO MyASN (sisa ${otpRes.remainingSec} dtk)...`
          );
          sendResponse({
            ok: true,
            action: "fill_otp",
            code: otpRes.code,
            remainingSec: otpRes.remainingSec,
          });
          return;
        }
      }

      sendResponse({ ok: true, action: "none" });
    })().catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg?.type === "CHECK_MANUAL_PRODI") {
    (async () => {
      const engine = globalThis.VerdokRulesEngine;
      if (!engine || typeof engine.checkProdi !== "function") {
        sendResponse({ ok: false, error: "Rules engine tidak tersedia di background worker." });
        return;
      }
      const rules = await loadBackgroundRules2026();
      if (!rules) {
        sendResponse({ ok: false, error: "Gagal memuat rules_2026.json." });
        return;
      }
      const rawProdi = String(msg.prodi || "").trim();
      const rawJabatan = String(msg.jabatan || "").trim();
      if (!rawProdi) {
        sendResponse({ ok: false, error: "Nama Program Studi masih kosong." });
        return;
      }
      if (!rawJabatan) {
        sendResponse({ ok: false, error: "Jabatan pelamar belum terdeteksi." });
        return;
      }
      const jabRule = engine.findJabatanRule ? engine.findJabatanRule(rules, rawJabatan) : null;
      const resolvedJabatan = jabRule?.jabatan || rawJabatan;
      let effJenjang = String(msg.jenjang || "").trim().toUpperCase();
      if (!effJenjang && Array.isArray(jabRule?.prodi_ms) && jabRule.prodi_ms.length > 0) {
        const firstP = String(jabRule.prodi_ms[0] || "").trim().toUpperCase();
        if (/^S-?2\b/.test(firstP)) effJenjang = "S-2";
        else if (/^D-?IV\b/.test(firstP)) effJenjang = "D-IV";
        else if (/^D-?III\b/.test(firstP)) effJenjang = "D-III";
        else if (/^SLTA\b/.test(firstP)) effJenjang = "SLTA";
        else effJenjang = "S-1";
      }
      if (!effJenjang) effJenjang = "S-1";

      const result = engine.checkProdi(resolvedJabatan, rawProdi, effJenjang, rules);
      sendResponse({
        ok: true,
        prodi: rawProdi,
        jabatan: resolvedJabatan,
        jenjang: effJenjang,
        result,
      });
    })().catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg?.type === "LOOKUP_BANPT_DATES") {
    (async () => {
      const perguruanTinggi = String(msg.perguruanTinggi || msg.perguruan_tinggi || "").trim();
      if (!perguruanTinggi) {
        sendResponse({ ok: false, error: "Nama Perguruan Tinggi kosong." });
        return;
      }
      const prodi = String(msg.prodi || "").trim();
      const tglLulus = String(msg.tglLulus || msg.tgl_lulus || "").trim();
      const tahunLulus = String(msg.tahunLulus || msg.tahun_lulus || "").trim();
      const cacheKey = buildBanptCacheKey({ perguruanTinggi, prodi, tglLulus, tahunLulus });

      const cachedVal = getFreshBanptCache(cacheKey);
      if (cachedVal) {
        sendResponse({ ...cachedVal, cached: true });
        return;
      }

      if (banptLookupInFlight.has(cacheKey)) {
        const shared = await banptLookupInFlight.get(cacheKey);
        sendResponse(shared);
        return;
      }

      const promise = (async () => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 9000);
        try {
          const resp = await fetch(`${LOCAL_SERVER}/lookup-akreditasi`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              perguruan_tinggi: perguruanTinggi,
              prodi,
              tgl_lulus: tglLulus,
              tahun_lulus: tahunLulus,
              fetch_rows: true,
            }),
            signal: controller.signal,
          });
          if (!resp.ok) {
            return { ok: false, error: `Server lokal HTTP ${resp.status}` };
          }
          const data = await resp.json();
          const result = {
            ok: Boolean(data?.ok),
            pt_info: data?.pt_info || null,
            lookup: data?.lookup || null,
          };
          setBanptCache(cacheKey, result);
          return result;
        } catch (err) {
          const msgErr = err?.name === "AbortError" ? "Timeout cek BAN-PT" : "Server OCR lokal tidak aktif";
          return { ok: false, error: msgErr };
        } finally {
          clearTimeout(timer);
          banptLookupInFlight.delete(cacheKey);
        }
      })();

      banptLookupInFlight.set(cacheKey, promise);
      sendResponse(await promise);
    })().catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg?.type === "SSO_RELOGIN_SSO_BTN_MISSING") {
    (async () => {
      await ensureRuntimeLoaded();
      const tabId = typeof sender?.tab?.id === "number" ? sender.tab.id : null;
      if (
        isReloginLockActive() &&
        (runtimeState.ownerTabId === null || runtimeState.ownerTabId === tabId) &&
        runtimeState.phase === "sso_clicked"
      ) {
        runtimeState.phase = "starting";
        runtimeState.clickedSsoAt = 0;
        await saveRuntimeState();
      }
      sendResponse({ ok: true });
    })().catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg?.type === "SSO_RELOGIN_REPORT_ERROR") {
    (async () => {
      await ensureRuntimeLoaded();
      const tabUrl = sender?.tab ? String(sender.tab.url || "") : String(msg.url || "");
      const host = getHostnameSafe(tabUrl);
      if (sender?.tab && host !== VERIF_HOST && host !== SSO_HOST) {
        sendResponse({ ok: false, ignored: true, error: "Host tidak diizinkan." });
        return;
      }
      const cfg = await loadReloginConfig();
      if (!cfg.enabled && !isReloginLockActive()) {
        sendResponse({ ok: true, ignored: true });
        return;
      }
      const reason = String(msg.reason || "Error login SSO terdeteksi.").trim();
      runtimeState.blockedReason = reason;
      runtimeState.blockedKind = "auth";
      runtimeState.blockedAt = Date.now();
      runtimeState.active = false;
      runtimeState.ownerTabId = null;
      runtimeState.startedAt = 0;
      runtimeState.phase = "idle";
      runtimeState.clickedSsoAt = 0;
      runtimeState.oidcTokenAt = 0;
      runtimeState.lastStepKey = "";
      await setRuntimeEvent(`⛔ Auto-Relogin dihentikan: ${reason}`);
      sendResponse({ ok: true });
    })().catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }
});
