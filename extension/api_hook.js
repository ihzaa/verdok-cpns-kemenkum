/**
 * Verdok CPNS Kemenkum 2026 Co-Pilot — MAIN-world Direct API Hook (Opt-in)
 *
 * Strictly READ-ONLY on verification decisions (NEVER calls save/submit/approve).
 * When enabled via Side Panel checkbox ("Mode API Langsung"):
 * 1. Observes Angular's POST .../verifikasi/verifikator/filter XHR response at 0ms
 *    (before Angular renders DOM cards or fetches applicant photos).
 * 2. Filters eligible applicants in-memory (mode, jabatan, excludeNiks/excludeRegs)
 *    and orders them according to pickOrder ("random" | "bottom" | "top").
 * 3. Calls GET .../verifikasi/take-detail/{id} directly using the active session's
 *    Authorization header, stopping immediately upon the first HTTP 200 lock win.
 * 4. Caches the winning 200 JSON response so when content.js clicks that exact card's
 *    VERIFIKASI button, Angular's HttpClient receives the cached 200 response with
 *    0ms latency and natively opens /detail via verifikasiService.setDetails(e).
 */
(() => {
  if (window.__verdokApiHookInstalled) return;
  window.__verdokApiHookInstalled = true;

  const FILTER_URL_RE = /\/api\/verifikasi\/verifikator\/filter(?:[/?#]|$)/i;
  const TAKE_DETAIL_URL_RE = /\/api\/verifikasi\/take-detail\/([^/?#]+)(?:[/?#]|$)/i;
  const DETAIL_PAGE_RE = /\/portal\/verification\/verifikator\/[^/?#]+\/detail(?:[/?#]|$)/i;
  const LIST_PAGE_RE = /\/portal\/verification\/verifikator\/[^/?#]+\/?(?:[?#].*)?$/i;
  const NON_S1_JABATAN_RE =
    /PENGADMINISTRASI\s+PERKANTORAN|PENGOLAH\s+DATA\s+DAN\s+INFORMASI|WIDYAISWARA|DOSEN\s+ASISTEN\s+AHLI/i;
  const S1_JABATAN_ANY_RE =
    /Analis\s+Hukum\s+Ahli\s+Pertama|Perancang\s+Peraturan\s+Perundang[\-\s]*undangan\s+Ahli\s+Pertama|Penyuluh\s+Hukum\s+Ahli\s+Pertama|Pemeriksa\s+Merek\s+Ahli\s+Pertama|Analis\s+Kekayaan\s+Intelektual\s+Ahli\s+Pertama|Pemeriksa\s+Paten\s+Ahli\s+Pertama|Pemeriksa\s+Desain\s+Industri\s+Ahli\s+Pertama|Penerjemah\s+Ahli\s+Pertama|Pranata\s+Komputer\s+Ahli\s+Pertama|Penata\s+Kelola\s+Informatika\s+(?:SPBE|Sistem\s+Pemerintahan\s+Berbasis\s+Elektronik(?:\s*\(\s*SPBE\s*\))?)\s+Ahli\s+Pertama|Penelaah\s+Teknis\s+Kebijakan/i;

  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  const origSetHeader = XMLHttpRequest.prototype.setRequestHeader;
  const origFetch = window.fetch.bind(window);

  let config = {
    enabled: false,
    mode: "slta",
    targetJabatan: "ALL_S1",
    excludeNiks: [],
    excludeRegs: [],
    pickOrder: "random",
    rapidBurst: false,
    allowAutoRefresh: true,
    pollDelayMs: 120,
    maxSweeps: 25,
  };

  let lastAuthHeader = "";
  let lastApiBase = "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi";
  let lastFilterReq = null; // { url, bodyText, contentType, capturedAt }
  let activeBatchId = 0;
  let batchRunning = false;
  let wonLockCache = null; // { id, nik, noRegister, nama, responseText, allowCarrierReplay, wonAt }
  const WON_LOCK_TTL_MS = 12000;
  const API_STEP_DELAY_MS = 0;
  const DEFAULT_API_POLL_DELAY_MS = 120;
  const DEFAULT_MAX_API_LOOP_SWEEPS = 25;
  const MAX_CONSECUTIVE_EMPTY_SWEEPS = 3;

  function sleepMs(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function parseJsonSafe(raw) {
    if (!raw || typeof raw !== "string") return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  function isListUrl() {
    const u = window.location.href || "";
    return !DETAIL_PAGE_RE.test(u) && LIST_PAGE_RE.test(u);
  }

  function getAuthHeader() {
    if (lastAuthHeader) return lastAuthHeader;
    try {
      for (const k of Object.keys(localStorage)) {
        if (/auth/i.test(k)) {
          const parsed = JSON.parse(localStorage.getItem(k) || "null");
          if (parsed?.accessToken) {
            return `Bearer ${parsed.accessToken}`;
          }
        }
      }
    } catch {
      // ignore storage errors
    }
    return "";
  }

  function buildJabatanRegex(targetJabatan) {
    const raw = String(targetJabatan || "").trim();
    if (!raw || raw === "ALL_S1") return S1_JABATAN_ANY_RE;
    if (/Penata\s+Kelola\s+Informatika.*SPBE/i.test(raw)) {
      return /Penata\s+Kelola\s+Informatika\s+(?:SPBE|Sistem\s+Pemerintahan\s+Berbasis\s+Elektronik\s*\(\s*SPBE\s*\))\s+Ahli\s+Pertama/i;
    }
    const escaped = raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    return new RegExp(escaped, "i");
  }

  function isEligibleItem(item, cfg) {
    if (!item || !item.id) return false;
    const nik = String(item.pendaftarId?.nik || "").trim();
    const noReg = String(item.noRegister || "").trim();
    if (nik && cfg.excludeNikSet.has(nik)) return false;
    if (noReg && cfg.excludeRegSet.has(noReg)) return false;

    const formasi = String(item.formasi || "");
    if (cfg.mode === "s1") {
      if (NON_S1_JABATAN_RE.test(formasi)) return false;
      const re = buildJabatanRegex(cfg.targetJabatan);
      return re.test(formasi);
    }
    return /PENGADMINISTRASI\s+PERKANTORAN/i.test(formasi);
  }

  function orderItems(items, pickOrder) {
    const arr = items.slice();
    if (arr.length <= 1) return arr;
    if (pickOrder === "bottom") return arr.reverse();
    if (pickOrder === "random") {
      for (let i = arr.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = arr[i];
        arr[i] = arr[j];
        arr[j] = tmp;
      }
      return arr;
    }
    return arr;
  }

  function cancelActiveBatch() {
    activeBatchId += 1;
    batchRunning = false;
  }

  function emitToContent(type, detail = {}) {
    try {
      window.postMessage({ source: "verdok-api-hook", type, ...detail }, "*");
    } catch {
      // ignore postMessage errors
    }
  }

  async function tryLockOne(item, authHeader, signal) {
    const url = `${lastApiBase}/take-detail/${encodeURIComponent(item.id)}`;
    const resp = await origFetch(url, {
      method: "GET",
      headers: {
        Authorization: authHeader,
        Accept: "application/json, text/plain, */*",
      },
      credentials: "omit",
      signal,
    });
    const text = await resp.text();
    if (resp.ok) {
      return { ok: true, status: resp.status, text, item };
    }
    let msg = "";
    try {
      const j = JSON.parse(text);
      msg = String(j?.message || j?.error || "").trim();
    } catch {
      msg = text.slice(0, 160);
    }
    return { ok: false, status: resp.status, message: msg || `HTTP ${resp.status}`, item };
  }

  async function fetchNextFilterList(authHeader) {
    if (!lastFilterReq || !lastFilterReq.url || !lastFilterReq.bodyText) {
      return { ok: false, status: 0, message: "Belum ada request filter UMUM yang terekam." };
    }
    const resp = await origFetch(lastFilterReq.url, {
      method: "POST",
      headers: {
        Authorization: authHeader,
        "Content-Type": lastFilterReq.contentType || "application/json",
        Accept: "application/json, text/plain, */*",
      },
      body: lastFilterReq.bodyText,
      credentials: "omit",
    });
    const text = await resp.text();
    if (!resp.ok) {
      let msg = "";
      try {
        const j = JSON.parse(text);
        msg = String(j?.message || j?.error || "").trim();
      } catch {
        msg = text.slice(0, 160);
      }
      return { ok: false, status: resp.status, message: msg || `HTTP ${resp.status}` };
    }
    const parsed = parseJsonSafe(text);
    if (!Array.isArray(parsed)) {
      return { ok: false, status: resp.status, message: "Response filter bukan array JSON." };
    }
    return { ok: true, status: resp.status, data: parsed, responseText: text };
  }

  function hasActiveWonLock() {
    return Boolean(wonLockCache && Date.now() - (wonLockCache.wonAt || 0) < WON_LOCK_TTL_MS);
  }

  async function runDirectLockBatch(initialList) {
    if (!config.enabled || !isListUrl()) return;
    if (hasActiveWonLock()) return;

    const authHeader = getAuthHeader();
    if (!authHeader) return;

    const hasInitialList = Array.isArray(initialList) && initialList.length > 0;
    if (!hasInitialList && !lastFilterReq) return;

    const cfgSnapshot = {
      mode: config.mode === "s1" ? "s1" : "slta",
      targetJabatan: config.targetJabatan || "ALL_S1",
      pickOrder: config.pickOrder || "random",
      rapidBurst: false,
      allowAutoRefresh: config.allowAutoRefresh !== false,
      pollDelayMs:
        Number.isFinite(Number(config.pollDelayMs)) && Number(config.pollDelayMs) >= 0
          ? Number(config.pollDelayMs)
          : DEFAULT_API_POLL_DELAY_MS,
      maxSweeps:
        Number.isFinite(Number(config.maxSweeps)) && Number(config.maxSweeps) >= 1
          ? Math.floor(Number(config.maxSweeps))
          : DEFAULT_MAX_API_LOOP_SWEEPS,
      excludeNikSet: new Set((config.excludeNiks || []).map((x) => String(x || "").trim()).filter(Boolean)),
      excludeRegSet: new Set((config.excludeRegs || []).map((x) => String(x || "").trim()).filter(Boolean)),
    };

    const batchId = ++activeBatchId;
    batchRunning = true;
    wonLockCache = null;

    let currentList = hasInitialList ? initialList : null;
    let isDirectLoopSweep = !hasInitialList;
    let lastErrorText = "Semua kartu di halaman ini terkunci";
    let lastFailedNik = "";
    let abortAutoRefresh = false;
    let lastAllNiks = [];
    let lastOrderedCount = 0;
    let emptySweeps = 0;
    const attemptedNiks = [];

    emitToContent("VERDOK_API_BATCH_START", {
      total: hasInitialList ? initialList.length : 0,
      allNiks: hasInitialList
        ? initialList.map((x) => String(x?.pendaftarId?.nik || "").trim()).filter(Boolean)
        : [],
      sweep: 1,
      maxSweeps: cfgSnapshot.maxSweeps,
    });

    for (let sweep = 1; sweep <= cfgSnapshot.maxSweeps; sweep += 1) {
      if (batchId !== activeBatchId || !config.enabled || !isListUrl()) {
        return;
      }

      if (!currentList) {
        try {
          const nextRes = await fetchNextFilterList(authHeader);
          if (batchId !== activeBatchId || !config.enabled || !isListUrl()) {
            return;
          }
          if (!nextRes.ok) {
            lastErrorText = nextRes.message || lastErrorText;
            if (nextRes.status === 401 || nextRes.status === 403 || nextRes.status === 429) {
              abortAutoRefresh = true;
            }
            break;
          }
          currentList = nextRes.data;
          isDirectLoopSweep = true;
        } catch (err) {
          if (batchId !== activeBatchId) return;
          lastErrorText = String(err?.message || err || "Gagal mengambil daftar filter SSCASN");
          break;
        }
      }

      // Refresh live exclusions each sweep (keeps multi-tab pool exclusions in sync)
      cfgSnapshot.excludeNikSet = new Set((config.excludeNiks || []).map((x) => String(x || "").trim()).filter(Boolean));
      cfgSnapshot.excludeRegSet = new Set((config.excludeRegs || []).map((x) => String(x || "").trim()).filter(Boolean));
      lastAllNiks = currentList.map((x) => String(x?.pendaftarId?.nik || "").trim()).filter(Boolean);
      const eligible = currentList.filter((item) => isEligibleItem(item, cfgSnapshot));
      const ordered = orderItems(eligible, cfgSnapshot.pickOrder);
      lastOrderedCount = ordered.length;

      if (ordered.length === 0) {
        emptySweeps += 1;
        if (emptySweeps >= MAX_CONSECUTIVE_EMPTY_SWEEPS) {
          lastErrorText = currentList.length === 0 ? "Daftar pelamar kosong" : "Tidak ada pelamar yang cocok di halaman ini";
          break;
        }
      } else {
        emptySweeps = 0;
        // Sequential 0ms-overhead lock attempts (never double-locks 2 applicants at once!).
        for (let i = 0; i < ordered.length; i += 1) {
          const item = ordered[i];
          if (batchId !== activeBatchId || !config.enabled || !isListUrl()) {
            return;
          }
          if (i > 0 && API_STEP_DELAY_MS > 0) {
            await sleepMs(API_STEP_DELAY_MS);
            if (batchId !== activeBatchId || !config.enabled || !isListUrl()) {
              return;
            }
          }
          const nik = String(item.pendaftarId?.nik || "").trim();
          const noRegister = String(item.noRegister || "").trim();
          const nama = String(item.pendaftarId?.nama || "").trim();
          if (nik) attemptedNiks.push(nik);

          try {
            const res = await tryLockOne(item, authHeader);
            if (batchId !== activeBatchId || !config.enabled || !isListUrl()) {
              return;
            }
            if (res.ok) {
              batchRunning = false;
              wonLockCache = {
                id: String(item.id),
                nik,
                noRegister,
                nama,
                responseText: res.text,
                winningItem: item,
                allowCarrierReplay: Boolean(isDirectLoopSweep),
                wonAt: Date.now(),
              };
              emitToContent("VERDOK_API_LOCK_WON", {
                id: String(item.id),
                nik,
                noRegister,
                nama,
                attemptedCount: attemptedNiks.length,
                total: ordered.length,
                sweep,
                viaDirectLoop: Boolean(isDirectLoopSweep),
              });
              return;
            }
            lastErrorText = res.message || lastErrorText;
            lastFailedNik = nik || lastFailedNik;
            if (res.status === 401 || res.status === 403 || res.status === 429) {
              abortAutoRefresh = true;
              break;
            }
          } catch (err) {
            if (batchId !== activeBatchId) return;
            lastErrorText = String(err?.message || err || "Gagal menghubungi API SSCASN");
            lastFailedNik = nik || lastFailedNik;
          }
        }
      }

      if (abortAutoRefresh || !cfgSnapshot.allowAutoRefresh || !lastFilterReq || sweep >= cfgSnapshot.maxSweeps) {
        break;
      }

      emitToContent("VERDOK_API_SWEEP_RETRY", {
        sweep: sweep + 1,
        maxSweeps: cfgSnapshot.maxSweeps,
        errorText: lastErrorText,
        failedNik: lastFailedNik,
        total: ordered.length,
      });

      if (cfgSnapshot.pollDelayMs > 0) {
        await sleepMs(cfgSnapshot.pollDelayMs);
        if (batchId !== activeBatchId || !config.enabled || !isListUrl()) {
          return;
        }
      }
      currentList = null;
    }

    if (batchId !== activeBatchId) return;
    batchRunning = false;
    emitToContent("VERDOK_API_ALL_FAILED", {
      errorText: lastErrorText,
      failedNik: lastFailedNik,
      attemptedNiks,
      allNiks: lastAllNiks,
      total: lastOrderedCount,
      allowAutoRefresh: !abortAutoRefresh && cfgSnapshot.allowAutoRefresh,
    });
  }

  function replayCachedXhr(xhr, cached) {
    const body = cached.responseText;
    const isJson = xhr.responseType === "json";
    let parsedJson = null;
    if (isJson) {
      try {
        parsedJson = JSON.parse(body);
      } catch {
        parsedJson = null;
      }
    }
    const defineRO = (prop, val) => {
      try {
        Object.defineProperty(xhr, prop, { configurable: true, get: () => val });
      } catch {
        // ignore if non-configurable
      }
    };
    defineRO("readyState", 4);
    defineRO("status", 200);
    defineRO("statusText", "OK");
    defineRO("responseText", body);
    defineRO("response", isJson ? parsedJson : body);
    defineRO("responseURL", xhr.__verdokUrl || "");
    xhr.getResponseHeader = (name) => {
      if (/^content-type$/i.test(String(name || ""))) return "application/json;charset=UTF-8";
      return null;
    };
    xhr.getAllResponseHeaders = () => "content-type: application/json;charset=UTF-8\r\n";

    setTimeout(() => {
      try {
        xhr.dispatchEvent(new Event("readystatechange"));
        xhr.dispatchEvent(new ProgressEvent("load", { lengthComputable: true, loaded: body.length, total: body.length }));
        xhr.dispatchEvent(new ProgressEvent("loadend", { lengthComputable: true, loaded: body.length, total: body.length }));
      } catch {
        if (typeof xhr.onreadystatechange === "function") xhr.onreadystatechange();
        if (typeof xhr.onload === "function") xhr.onload();
        if (typeof xhr.onloadend === "function") xhr.onloadend();
      }
    }, 0);
  }

  XMLHttpRequest.prototype.open = function (method, url) {
    this.__verdokMethod = String(method || "GET").toUpperCase();
    this.__verdokUrl = String(url || "");
    return origOpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    const key = String(name || "");
    if (/^authorization$/i.test(key) && value) {
      lastAuthHeader = String(value);
    } else if (/^content-type$/i.test(key) && value) {
      this.__verdokContentType = String(value);
    }
    return origSetHeader.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function (body) {
    const url = this.__verdokUrl || "";

    // Replay cached 200 take-detail response when Angular clicks the winner (or carrier) card
    const tdMatch = url.match(TAKE_DETAIL_URL_RE);
    if (
      tdMatch &&
      wonLockCache &&
      Date.now() - wonLockCache.wonAt < WON_LOCK_TTL_MS &&
      (String(tdMatch[1]) === String(wonLockCache.id) || wonLockCache.allowCarrierReplay)
    ) {
      const cached = wonLockCache;
      wonLockCache = null;
      replayCachedXhr(this, cached);
      return;
    }

    if (FILTER_URL_RE.test(url)) {
      // If we already won a lock (e.g., from Direct API Loop on an empty DOM) and content.js
      // clicked Refresh to materialize a card, replay just the winning item so Angular renders it at 0ms!
      if (hasActiveWonLock() && wonLockCache.winningItem) {
        replayCachedXhr(this, { responseText: JSON.stringify([wonLockCache.winningItem]) });
        return;
      }

      const reqBody = typeof body === "string" ? parseJsonSafe(body) : null;
      const isUmumFilterReq = Boolean(reqBody && String(reqBody.byJenisFormasiId || "") === "1");
      if (isUmumFilterReq) {
        lastFilterReq = {
          url,
          bodyText: body,
          contentType: this.__verdokContentType || "application/json",
          capturedAt: Date.now(),
        };
      } else {
        // Clear cached filter request whenever user switches away from Formasi UMUM
        lastFilterReq = null;
      }
      try {
        const baseMatch = url.match(/^(https?:\/\/[^/]+\/verifikasi\/api\/verifikasi)\//i);
        if (baseMatch) lastApiBase = baseMatch[1];
      } catch {
        // keep default base
      }

      this.addEventListener("loadend", () => {
        if (!config.enabled || !isListUrl() || hasActiveWonLock()) return;
        if (this.status !== 200) return;
        // STRICT SAFETY GUARD: only auto-lock when the filter request explicitly targets Formasi UMUM ("1")
        if (!isUmumFilterReq) return;
        try {
          const data =
            this.responseType === "json"
              ? this.response
              : JSON.parse(this.responseText || "null");
          if (Array.isArray(data) && data.length > 0) {
            void runDirectLockBatch(data);
          }
        } catch {
          // ignore malformed response
        }
      });
    }

    return origSend.apply(this, arguments);
  };

  window.addEventListener("message", (ev) => {
    if (ev.source !== window || !ev.data || ev.data.source !== "verdok-content") return;
    if (ev.data.type === "VERDOK_API_SYNC_CONFIG") {
      const next = ev.data.config || {};
      const wasEnabled = config.enabled;
      config = {
        enabled: Boolean(next.enabled),
        mode: next.mode === "s1" ? "s1" : "slta",
        targetJabatan: next.targetJabatan || "ALL_S1",
        excludeNiks: Array.isArray(next.excludeNiks) ? next.excludeNiks.slice() : [],
        excludeRegs: Array.isArray(next.excludeRegs) ? next.excludeRegs.slice() : [],
        pickOrder: next.pickOrder || "random",
        rapidBurst: false,
        allowAutoRefresh: next.allowAutoRefresh !== false,
        pollDelayMs:
          Number.isFinite(Number(next.pollDelayMs)) && Number(next.pollDelayMs) >= 0
            ? Number(next.pollDelayMs)
            : DEFAULT_API_POLL_DELAY_MS,
        maxSweeps:
          Number.isFinite(Number(next.maxSweeps)) && Number(next.maxSweeps) >= 1
            ? Math.floor(Number(next.maxSweeps))
            : DEFAULT_MAX_API_LOOP_SWEEPS,
      };
      if (!config.enabled && wasEnabled) {
        cancelActiveBatch();
      }
    } else if (ev.data.type === "VERDOK_API_START_LOOP") {
      if (!config.enabled || !isListUrl() || batchRunning || hasActiveWonLock()) return;
      if (lastFilterReq && getAuthHeader()) {
        void runDirectLockBatch(null);
      } else {
        emitToContent("VERDOK_API_NEED_FILTER_CAPTURE", {});
      }
    } else if (ev.data.type === "VERDOK_API_CANCEL") {
      cancelActiveBatch();
    }
  });
})();
