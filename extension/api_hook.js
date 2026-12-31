/**
 * Verdok CPNS Kemenkum 2026 Co-Pilot — MAIN-world Direct API Hook (Opt-in)
 *
 * Strictly READ-ONLY on verification decisions (NEVER calls save/submit/approve).
 * When enabled via Side Panel checkbox ("Mode API Langsung"):
 * 1. Observes Angular's POST .../verifikasi/verifikator/filter(-v2) XHR response at 0ms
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

  // Capture OIDC callback fragment/query at document_start BEFORE keycloak-js strips
  // #state=...&session_state=...&code=... via history.replaceState during Angular boot.
  try {
    const _locHashAndSearch = `${window.location?.search || ""}${window.location?.hash || ""}`;
    if (/(?:^|[#&?])(?:code|session_state|access_token)=/i.test(_locHashAndSearch)) {
      window.sessionStorage?.setItem("__verdokOidcCallbackAt", String(Date.now()));
    }
    const _errMatch = _locHashAndSearch.match(/(?:^|[#&?])error=([^&#]+)/i);
    if (_errMatch && _errMatch[1]) {
      window.sessionStorage?.setItem("__verdokOidcError", decodeURIComponent(_errMatch[1]));
    }
  } catch {
    // ignore storage errors
  }

  const FILTER_URL_RE = /\/api\/verifikasi\/(?:verifikator|supervisor)\/filter(?:-v\d+)?(?:[/?#]|$)/i;
  const SUPERVISOR_FILTER_URL_RE = /\/api\/verifikasi\/supervisor\/filter(?:-v\d+)?(?:[/?#]|$)/i;
  const TAKE_DETAIL_URL_RE =
    /\/api\/verifikasi\/(?:supervisi-take-detail|take-detail-supervisi|take-detail)\/([^/?#]+)(?:[/?#]|$)/i;
  const DETAIL_PAGE_RE = /\/portal\/verification\/(?:verifikator|supervisor)\/[^/?#]+\/detail(?:[/?#]|$)/i;
  const LIST_PAGE_RE = /\/portal\/verification\/(?:verifikator|supervisor)\/[^/?#]+\/?(?:[?#].*)?$/i;
  const SUPERVISOR_PAGE_RE = /\/portal\/verification\/supervisor\//i;
  const NON_S1_JABATAN_RE =
    /PENGADMINISTRASI\s+PERKANTORAN|PENGOLAH\s+DATA\s+DAN\s+INFORMASI|WIDYAISWARA|DOSEN\s+ASISTEN\s+AHLI/i;
  const KHUSUS_FORMASI_RE =
    /\b(?:KHUSUS|CUMLAUDE|CUM\s+LAUDE|DISABILITAS|PUTRA[\s\/]+PUTRI|PAPUA|KALIMANTAN|DIASPORA|LULUSAN\s+TERBAIK)\b/i;
  const S1_JABATAN_ANY_RE =
    /Analis\s+Hukum\s+Ahli\s+Pertama|Perancang\s+Peraturan\s+Perundang[\-\s]*undangan\s+Ahli\s+Pertama|Penyuluh\s+Hukum\s+Ahli\s+Pertama|Pemeriksa\s+Merek\s+Ahli\s+Pertama|Analis\s+Kekayaan\s+Intelektual\s+Ahli\s+Pertama|Pemeriksa\s+Paten\s+Ahli\s+Pertama|Pemeriksa\s+Desain\s+Industri\s+Ahli\s+Pertama|Penerjemah\s+Ahli\s+Pertama|Pranata\s+Komputer\s+Ahli\s+Pertama|Penata\s+Kelola\s+Informatika\s+(?:SPBE|Sistem\s+Pemerintahan\s+Berbasis\s+Elektronik(?:\s*\(\s*SPBE\s*\))?)\s+Ahli\s+Pertama|Penelaah\s+Teknis\s+Kebijakan|Ahli\s+Pertama\s*[-–—]\s*(?:Analis\s+Hukum|Perancang\s+Peraturan\s+Perundang[\-\s]*undangan|Penyuluh\s+Hukum|Pemeriksa\s+Merek|Analis\s+Kekayaan\s+Intelektual|Pemeriksa\s+Paten|Pemeriksa\s+Desain\s+Industri|Penerjemah|Pranata\s+Komputer|Penata\s+Kelola\s+Informatika)/i;
  const NON_S1_JENJANG_RE =
    /\b(?:D-?IV|D4|DIPLOMA\s*IV|SARJANA\s+TERAPAN|S\.\s*TR\.?|D-?III|D3|DIPLOMA\s*III|S-?2|SLTA|SMA|SMK|STM|PAKET\s*C)\b/i;

  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  const origSetHeader = XMLHttpRequest.prototype.setRequestHeader;
  const origFetch = typeof window.fetch === "function" ? window.fetch.bind(window) : null;

  let config = {
    enabled: false,
    isSupervisor: false,
    mode: "slta",
    targetJabatan: "ALL_S1",
    statusFilter: "ALL", // "ALL" | "FINISH_MS" | "FINISH_TMS" (Supervisor only)
    excludeNiks: [],
    excludeRegs: [],
    pickOrder: "random",
    genderFilter: "auto", // "auto" | "all" | "1" | "2"
    rapidBurst: false,
    allowAutoRefresh: true,
    pollDelayMs: 60,
    maxSweeps: 60,
    maxExtraWins: 0,
  };

  let hasSyncedConfig = false;
  let lastAuthHeader = "";
  let lastApiBase = "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi";
  let lastFilterReq = null; // { url, bodyText, contentType, capturedAt }
  let lastFilterResponseTemplate = ""; // compact JSON wrapper template with empty list []
  let itemById = Object.create(null); // id -> { id, nik, noRegister, nama }
  const rawItemById = new Map(); // id -> full filter item (capped FIFO)
  const MAX_RAW_ITEM_CACHE = 200;
  let lastDetailLock = null; // { id, nik, noRegister, nama, winningItem, responseText, filterResponseTemplate, filterReq, apiBase, bookedAt, mode }
  let detailLockCaptureSeq = 0;
  let lastDetailLockSeq = 0;
  let seenApplicantIds = Object.create(null); // id -> lastSeenAt (prioritize brand-new arrivals)
  let sharedReprobePool = new Map(); // id -> { item, mode, seenAt } (rolling across gender slices & runs)
  let recentLockedIds = Object.create(null); // id -> { at, until }
  let finishedApplicantIds = Object.create(null); // id -> until (already finished by another verifier)
  let inFlightFilterFetches = new Map(); // `${url}\n${bodyText}` -> Promise<listRes>
  let emptyGenderUntil = Object.create(null); // "" | "1" | "2" -> until
  let lastAllFilterCount = -1;
  let lastAllFilterCountAt = 0;
  let preLockGenderCursor = 0;
  let activeBatchId = 0;
  let batchRunning = false;
  let batchLastActivityAt = 0;
  let activeBatchAbortController = null;
  let activePreLockRunId = 0;
  let activePreLockRequestId = "";
  let activePreLockAbortController = null;
  let installedPreLockHandoffId = "";
  let wonLockCache = null; // { id, nik, noRegister, nama, responseText, winningItem, filterResponseSample, allowCarrierReplay, preLocked, handoffId, ttlMs, wonAt }
  const WON_LOCK_TTL_MS = 20000;
  const PRELOCK_WON_TTL_MS = 90000;
  const API_FETCH_TIMEOUT_MS = 15000;
  const FILTER_LOOP_TIMEOUT_MS = 5000;
  const TAKE_DETAIL_RACE_TIMEOUT_MS = 6000;
  const FILTER_BG_REPROBE_START_MS = 100;
  const FILTER_BG_REPROBE_INTERVAL_MS = 85;
  const FILTER_BG_REPROBE_MAX_PER_TICK = 5;
  const STALE_BATCH_MS = 20000;
  const DETAIL_NAV_GRACE_MS = 12000;
  const IN_FLIGHT_STALE_MS = 25000;
  let inFlightTakeDetailCount = 0;
  let lastTakeDetailStartAt = 0;
  let detailNavGraceUntil = 0;
  let inFlightFilterCount = 0;
  let lastFilterStartAt = 0;
  const API_STEP_DELAY_MS = 0;
  const DEFAULT_API_POLL_DELAY_MS = 60;
  const DEFAULT_MAX_API_LOOP_SWEEPS = 60;
  const DEFAULT_PRELOCK_MAX_SWEEPS = 25;
  const MAX_LOCK_CONCURRENCY = 10;
  const POST_FIRST_WIN_DRAIN_MS = 450;
  const MAX_CONSECUTIVE_EMPTY_SWEEPS = 3;
  const LOCKED_ID_COOLDOWN_MS = 900;
  const FINISHED_APPLICANT_TTL_MS = 5 * 60 * 1000;
  const FINISHED_APPLICANT_RE =
    /sudah\s+(?:selesai\s+)?(?:diverifikasi|disupervisi)|telah\s+(?:selesai\s+)?(?:diverifikasi|disupervisi)|already\s+(?:been\s+)?(?:verified|supervised)/i;
  const COOLING_RETRY_SWEEPS = 2;
  const EMPTY_GENDER_COOLDOWN_MS = 3000;
  const NO_ELIGIBLE_GENDER_COOLDOWN_MS = 1500;
  const THIN_GENDER_THRESHOLD = 2;
  const THIN_GENDER_COOLDOWN_MS = 6000;
  const DYNAMIC_GENDER_SPLIT_THRESHOLD = 9;
  const ALL_FILTER_COUNT_TTL_MS = 15000;
  const REPROBE_POOL_TTL_MS = 30000;
  const MAX_REPROBE_POOL_SIZE = 24;
  const SEEN_APPLICANT_TTL_MS = 5 * 60 * 1000;
  const MAX_SEEN_APPLICANTS = 600;
  const GENDER_ROTATION_ORDER = ["", "1", "2"];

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

  function isSupervisorPage() {
    return SUPERVISOR_PAGE_RE.test(window.location.href || "");
  }

  function isSupervisorFilterUrl(url) {
    return SUPERVISOR_FILTER_URL_RE.test(String(url || ""));
  }

  function resolveTakeDetailUrl(apiBase, id, isSup = false) {
    const base = String(apiBase || lastApiBase || "").replace(/\/+$/, "");
    const seg = isSup ? "supervisi-take-detail" : "take-detail";
    return `${base}/${seg}/${encodeURIComponent(id)}`;
  }

  function resolveUnlockUrl(apiBase, id, isSup = false) {
    const base = String(apiBase || lastApiBase || "").replace(/\/+$/, "");
    const seg = isSup ? "free-supervisi" : "free";
    return `${base}/${seg}/${encodeURIComponent(id)}`;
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
      return /Penata\s+Kelola\s+Informatika\s+(?:SPBE|Sistem\s+Pemerintahan\s+Berbasis\s+Elektronik(?:\s*\(\s*SPBE\s*\))?)\s+Ahli\s+Pertama|Ahli\s+Pertama\s*[-–—]\s*Penata\s+Kelola\s+Informatika/i;
    }
    const escaped = raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    const reversedMatch = raw.match(/^(.+?)\s+Ahli\s+Pertama$/i);
    if (reversedMatch) {
      const baseEsc = reversedMatch[1].trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
      return new RegExp(`(?:${escaped}|Ahli\\s+Pertama\\s*[-–—]\\s*${baseEsc})`, "i");
    }
    return new RegExp(escaped, "i");
  }

  function extractLockerName(msg) {
    const raw = String(msg || "").replace(/\s+/g, " ").trim();
    if (!raw) return "";
    const m =
      raw.match(/sedang\s+(?:di)?supervisi\s+oleh\s+supervisor\s+lain\s*[,:\-]\s*([^\n\r.;]+)/i) ||
      raw.match(/supervisor\s+lain\s*[,:\-]\s*([^\n\r.;]+)/i) ||
      raw.match(/sedang\s+diverifikasi\s+oleh\s+verifikator\s+lain\s*[,:\-]\s*([^\n\r.;]+)/i) ||
      raw.match(/verifikator\s+lain\s*[,:\-]\s*([^\n\r.;]+)/i) ||
      raw.match(/dikunci\s+oleh\s*[:\-]?\s*([^\n\r.;]+)/i);
    return m ? String(m[1] || "").trim().slice(0, 80) : "";
  }

  function extractListArray(parsed) {
    if (Array.isArray(parsed)) return parsed;
    if (!parsed || typeof parsed !== "object") return null;
    if (Array.isArray(parsed.data)) return parsed.data;
    if (Array.isArray(parsed.content)) return parsed.content;
    if (Array.isArray(parsed.rows)) return parsed.rows;
    if (Array.isArray(parsed.items)) return parsed.items;
    if (Array.isArray(parsed.list)) return parsed.list;
    if (parsed.data && typeof parsed.data === "object") {
      if (Array.isArray(parsed.data.content)) return parsed.data.content;
      if (Array.isArray(parsed.data.rows)) return parsed.data.rows;
      if (Array.isArray(parsed.data.items)) return parsed.data.items;
      if (Array.isArray(parsed.data.list)) return parsed.data.list;
    }
    return null;
  }

  function extractFilterResponseTemplate(parsed) {
    if (!parsed || Array.isArray(parsed) || typeof parsed !== "object") return "[]";
    try {
      if (Array.isArray(parsed.data)) return JSON.stringify({ ...parsed, data: [] });
      if (Array.isArray(parsed.content)) return JSON.stringify({ ...parsed, content: [] });
      if (Array.isArray(parsed.rows)) return JSON.stringify({ ...parsed, rows: [] });
      if (Array.isArray(parsed.items)) return JSON.stringify({ ...parsed, items: [] });
      if (Array.isArray(parsed.list)) return JSON.stringify({ ...parsed, list: [] });
      if (parsed.data && typeof parsed.data === "object") {
        if (Array.isArray(parsed.data.content)) return JSON.stringify({ ...parsed, data: { ...parsed.data, content: [] } });
        if (Array.isArray(parsed.data.rows)) return JSON.stringify({ ...parsed, data: { ...parsed.data, rows: [] } });
        if (Array.isArray(parsed.data.items)) return JSON.stringify({ ...parsed, data: { ...parsed.data, items: [] } });
        if (Array.isArray(parsed.data.list)) return JSON.stringify({ ...parsed, data: { ...parsed.data, list: [] } });
      }
    } catch {
      // ignore serialization edge cases
    }
    return "[]";
  }

  function buildSupervisorPageFallback(winningItem) {
    return JSON.stringify({
      content: [winningItem],
      pageable: {
        sort: { sorted: false, unsorted: true, empty: true },
        offset: 0,
        pageNumber: 0,
        pageSize: 10,
        paged: true,
        unpaged: false,
      },
      last: true,
      totalElements: 1,
      totalPages: 1,
      sort: { sorted: false, unsorted: true, empty: true },
      size: 10,
      number: 0,
      numberOfElements: 1,
      first: true,
      empty: false,
    });
  }

  function buildSingleItemFilterResponse(winningItem, templateText, isSupervisor = false) {
    const parsed = parseJsonSafe(templateText);
    if (!parsed || Array.isArray(parsed) || typeof parsed !== "object") {
      return isSupervisor ? buildSupervisorPageFallback(winningItem) : JSON.stringify([winningItem]);
    }
    try {
      if (Array.isArray(parsed.data)) return JSON.stringify({ ...parsed, data: [winningItem] });
      if (Array.isArray(parsed.content)) {
        return JSON.stringify({
          ...parsed,
          content: [winningItem],
          ...(typeof parsed.totalElements === "number" ? { totalElements: 1 } : {}),
          ...(typeof parsed.totalPages === "number" ? { totalPages: 1 } : {}),
          ...(typeof parsed.numberOfElements === "number" ? { numberOfElements: 1 } : {}),
          ...(typeof parsed.first === "boolean" ? { first: true } : {}),
          ...(typeof parsed.last === "boolean" ? { last: true } : {}),
          ...(typeof parsed.empty === "boolean" ? { empty: false } : {}),
        });
      }
      if (Array.isArray(parsed.rows)) return JSON.stringify({ ...parsed, rows: [winningItem] });
      if (Array.isArray(parsed.items)) return JSON.stringify({ ...parsed, items: [winningItem] });
      if (Array.isArray(parsed.list)) return JSON.stringify({ ...parsed, list: [winningItem] });
      if (parsed.data && typeof parsed.data === "object") {
        if (Array.isArray(parsed.data.content)) return JSON.stringify({ ...parsed, data: { ...parsed.data, content: [winningItem] } });
        if (Array.isArray(parsed.data.rows)) return JSON.stringify({ ...parsed, data: { ...parsed.data, rows: [winningItem] } });
        if (Array.isArray(parsed.data.items)) return JSON.stringify({ ...parsed, data: { ...parsed.data, items: [winningItem] } });
        if (Array.isArray(parsed.data.list)) return JSON.stringify({ ...parsed, data: { ...parsed.data, list: [winningItem] } });
      }
    } catch {
      // fallback to bare array or supervisor Spring Page
    }
    return isSupervisor ? buildSupervisorPageFallback(winningItem) : JSON.stringify([winningItem]);
  }

  function isValidUmumFilterReq(req, expectedIsSupervisor = undefined) {
    if (!req || typeof req !== "object" || !req.url || typeof req.bodyText !== "string") return false;
    const reqUrl = String(req.url);
    if (!FILTER_URL_RE.test(reqUrl)) return false;
    if (typeof expectedIsSupervisor === "boolean" && isSupervisorFilterUrl(reqUrl) !== expectedIsSupervisor) {
      return false;
    }
    const reqBody = parseJsonSafe(req.bodyText);
    if (!reqBody || typeof reqBody !== "object") return false;
    const jfRaw = reqBody.byJenisFormasiId ?? reqBody.jenisFormasiId ?? "";
    return /^(?:1|UMUM)$/i.test(String(jfRaw || "").trim());
  }

  function normalizeGenderFilter(val) {
    const s = String(val ?? "").trim().toLowerCase();
    if (s === "1" || s === "l" || s === "laki" || s === "laki-laki" || s === "male") return "1";
    if (s === "2" || s === "p" || s === "perempuan" || s === "female") return "2";
    if (s === "all" || s === "semua" || s === "off" || s === "none") return "all";
    return "auto";
  }

  function getReqGenderValue(req) {
    if (!req || typeof req.bodyText !== "string") return "";
    const parsed = parseJsonSafe(req.bodyText);
    if (!parsed || typeof parsed !== "object") return "";
    const raw = String(parsed.byJenisKelamin ?? "").trim();
    return raw === "1" || raw === "2" ? raw : "";
  }

  function buildFilterReqForGender(baseReq, genderValue) {
    if (!baseReq || typeof baseReq.bodyText !== "string") return baseReq;
    const parsed = parseJsonSafe(baseReq.bodyText);
    if (!parsed || typeof parsed !== "object") return baseReq;
    const next = { ...parsed };
    if (genderValue === "1" || genderValue === "2") {
      next.byJenisKelamin = genderValue;
    } else {
      delete next.byJenisKelamin;
    }
    return {
      ...baseReq,
      bodyText: JSON.stringify(next),
    };
  }

  function getItemNikGender(item) {
    const nik = getItemNik(item);
    if (!/^\d{16}$/.test(nik)) return "";
    const day = Number(nik.slice(6, 8));
    if (day >= 1 && day <= 31) return "1";
    if (day >= 41 && day <= 71) return "2";
    return "";
  }

  function markGenderEmpty(genderVal, durationMs = EMPTY_GENDER_COOLDOWN_MS) {
    if (genderVal !== "1" && genderVal !== "2") return;
    const ttl = Number.isFinite(Number(durationMs)) && Number(durationMs) > 0
      ? Number(durationMs)
      : EMPTY_GENDER_COOLDOWN_MS;
    emptyGenderUntil[genderVal] = Date.now() + ttl;
  }

  function clearGenderEmpty(genderVal) {
    if (genderVal === "1" || genderVal === "2") {
      delete emptyGenderUntil[genderVal];
    }
  }

  function buildAutoGenderCycle(baseGender) {
    if (baseGender === "1") return ["1", "2", ""];
    if (baseGender === "2") return ["2", "", "1"];
    return GENDER_ROTATION_ORDER;
  }

  function recordAllFilterCount(count) {
    const n = Number(count);
    if (!Number.isFinite(n) || n < 0) return;
    lastAllFilterCount = Math.floor(n);
    lastAllFilterCountAt = Date.now();
  }

  function getDynamicGenderSplitThreshold(baseReq) {
    const parsed = baseReq && typeof baseReq.bodyText === "string" ? parseJsonSafe(baseReq.bodyText) : null;
    const pageSize = Number(parsed?.paginatedRequest?.size);
    if (Number.isFinite(pageSize) && pageSize >= 2) {
      return Math.min(DYNAMIC_GENDER_SPLIT_THRESHOLD, pageSize - 1);
    }
    return 0;
  }

  function shouldStayOnAllGender(baseReq) {
    const threshold = getDynamicGenderSplitThreshold(baseReq);
    if (threshold <= 0) return false;
    if (lastAllFilterCount < 0) return false;
    if (Date.now() - lastAllFilterCountAt >= ALL_FILTER_COUNT_TTL_MS) return false;
    return lastAllFilterCount < threshold;
  }

  function pickSweepGender(genderFilter, stepIndex, baseGender, baseReq = null) {
    if (genderFilter === "1") return { gender: "1", advance: 1 };
    if (genderFilter === "2") return { gender: "2", advance: 1 };
    if (genderFilter === "all") return { gender: undefined, advance: 1 };
    if (shouldStayOnAllGender(baseReq)) return { gender: "", advance: 1 };
    const cycle = buildAutoGenderCycle(baseGender);
    const now = Date.now();
    const len = cycle.length;
    const startIdx = ((Number(stepIndex) || 0) % len + len) % len;
    for (let offset = 0; offset < len; offset += 1) {
      const candidate = cycle[(startIdx + offset) % len];
      if (!emptyGenderUntil[candidate] || emptyGenderUntil[candidate] <= now) {
        return { gender: candidate, advance: offset + 1 };
      }
    }
    return { gender: cycle[startIdx], advance: 1 };
  }

  function markRecentlyLocked(id) {
    const key = String(id || "").trim();
    if (!key) return;
    const now = Date.now();
    recentLockedIds[key] = { at: now, until: now + LOCKED_ID_COOLDOWN_MS };
    const keys = Object.keys(recentLockedIds);
    if (keys.length > 200) {
      for (const k of keys) {
        if (!recentLockedIds[k] || recentLockedIds[k].until <= now) {
          delete recentLockedIds[k];
        }
      }
    }
  }

  function isFinishedApplicantError(status, message) {
    const st = Number(status) || 0;
    if (st === 401 || st === 403 || st === 429 || st === 0) return false;
    return FINISHED_APPLICANT_RE.test(String(message || ""));
  }

  function markApplicantFinished(id) {
    const key = String(id || "").trim();
    if (!key) return;
    const now = Date.now();
    finishedApplicantIds[key] = now + FINISHED_APPLICANT_TTL_MS;
    delete recentLockedIds[key];
    sharedReprobePool.delete(key);
    const keys = Object.keys(finishedApplicantIds);
    if (keys.length > 400) {
      for (const k of keys) {
        if (!finishedApplicantIds[k] || finishedApplicantIds[k] <= now) {
          delete finishedApplicantIds[k];
        }
      }
    }
  }

  function isApplicantMarkedFinished(id) {
    const key = String(id || "").trim();
    if (!key) return false;
    const until = finishedApplicantIds[key] || 0;
    if (!until) return false;
    if (until <= Date.now()) {
      delete finishedApplicantIds[key];
      return false;
    }
    return true;
  }

  function isLockErrorResponse(status, message) {
    const st = Number(status) || 0;
    if (st === 401 || st === 403 || st === 429 || st === 0) return false;
    if (isFinishedApplicantError(st, message)) return false;
    if (st === 409) return true;
    const msg = String(message || "");
    if (extractLockerName(msg)) return true;
    return /sedang\s+(?:di)?(?:verifikasi|supervisi)|dikunci|verifikator\s+lain|supervisor\s+lain|already\s+locked/i.test(msg);
  }

  function snapshotSeenIds() {
    const out = new Set();
    const now = Date.now();
    for (const id of Object.keys(seenApplicantIds)) {
      const seenAt = seenApplicantIds[id] || 0;
      if (seenAt > 0 && now - seenAt < SEEN_APPLICANT_TTL_MS) {
        out.add(id);
      } else {
        delete seenApplicantIds[id];
      }
    }
    return out;
  }

  function markSeenIds(list) {
    if (!Array.isArray(list) || list.length === 0) return;
    const now = Date.now();
    for (const item of list) {
      const id = getItemId(item);
      if (id) {
        seenApplicantIds[id] = now;
      }
    }
    const keys = Object.keys(seenApplicantIds);
    if (keys.length > MAX_SEEN_APPLICANTS) {
      for (const k of keys) {
        if (!seenApplicantIds[k] || now - seenApplicantIds[k] >= SEEN_APPLICANT_TTL_MS) {
          delete seenApplicantIds[k];
        }
      }
      const remaining = Object.keys(seenApplicantIds);
      if (remaining.length > MAX_SEEN_APPLICANTS) {
        remaining.sort((a, b) => (seenApplicantIds[a] || 0) - (seenApplicantIds[b] || 0));
        const dropCount = remaining.length - MAX_SEEN_APPLICANTS;
        for (let i = 0; i < dropCount; i += 1) {
          delete seenApplicantIds[remaining[i]];
        }
      }
    }
  }

  function prioritizeUnseenItems(orderedItems, seenBeforeSweep) {
    if (!Array.isArray(orderedItems) || orderedItems.length <= 1) return orderedItems;
    if (!seenBeforeSweep || seenBeforeSweep.size === 0) return orderedItems;
    const unseen = [];
    const seen = [];
    for (const item of orderedItems) {
      const id = getItemId(item);
      if (id && !seenBeforeSweep.has(id)) {
        unseen.push(item);
      } else {
        seen.push(item);
      }
    }
    return unseen.length > 0 && seen.length > 0 ? unseen.concat(seen) : orderedItems;
  }

  function recordReprobeItems(items, mode) {
    if (!Array.isArray(items) || items.length === 0) return;
    const now = Date.now();
    const m = mode === "s1" ? "s1" : "slta";
    for (const item of items) {
      const id = getItemId(item);
      if (!id || isApplicantMarkedFinished(id)) continue;
      sharedReprobePool.set(id, { item, mode: m, seenAt: now });
    }
    for (const [id, entry] of sharedReprobePool.entries()) {
      if (!entry || now - entry.seenAt >= REPROBE_POOL_TTL_MS) {
        sharedReprobePool.delete(id);
      }
    }
    if (sharedReprobePool.size > MAX_REPROBE_POOL_SIZE) {
      const entries = Array.from(sharedReprobePool.entries()).sort((a, b) => a[1].seenAt - b[1].seenAt);
      const dropCount = entries.length - MAX_REPROBE_POOL_SIZE;
      for (let i = 0; i < dropCount; i += 1) {
        sharedReprobePool.delete(entries[i][0]);
      }
    }
  }

  function getReprobeItemsSnapshot(cfg) {
    const now = Date.now();
    const m = cfg?.mode === "s1" ? "s1" : "slta";
    const out = [];
    for (const [id, entry] of sharedReprobePool.entries()) {
      if (!entry || now - entry.seenAt >= REPROBE_POOL_TTL_MS || isApplicantMarkedFinished(id)) {
        sharedReprobePool.delete(id);
        continue;
      }
      if (entry.mode !== m) continue;
      const nik = getItemNik(entry.item);
      const noReg = getItemNoRegister(entry.item);
      if (nik && cfg?.excludeNikSet?.has(nik)) continue;
      if (noReg && cfg?.excludeRegSet?.has(noReg)) continue;
      // Keep cross-gender rolling reprobe intact, while enforcing S-1 targetJabatan & D-IV/non-S1 guards
      if (m === "s1" && !isEligibleItem(entry.item, { ...cfg, genderFilter: "all" })) continue;
      out.push(entry);
    }
    out.sort((a, b) => b.seenAt - a.seenAt);
    return out.slice(0, MAX_REPROBE_POOL_SIZE).map((e) => e.item);
  }

  function removeReprobeItem(id) {
    const cleanId = String(id || "").trim();
    if (cleanId) sharedReprobePool.delete(cleanId);
  }

  function partitionByRecentLock(items) {
    const fresh = [];
    const coolingEntries = [];
    const now = Date.now();
    for (const item of items) {
      const id = getItemId(item);
      const entry = id ? recentLockedIds[id] : null;
      if (entry && entry.until > now) {
        coolingEntries.push({ item, at: entry.at });
      } else {
        if (entry && id) delete recentLockedIds[id];
        fresh.push(item);
      }
    }
    coolingEntries.sort((a, b) => a.at - b.at);
    return {
      fresh,
      cooling: coolingEntries.map((e) => e.item),
    };
  }

  function getItemId(item) {
    if (!item || typeof item !== "object") return "";
    return String(item.id || item.pendaftaranId || item.verifikasiId || "").trim();
  }

  function getItemNik(item) {
    if (!item || typeof item !== "object") return "";
    return String(item.pendaftarId?.nik || item.pendaftar?.nik || item.nik || "").trim();
  }

  function getItemNoRegister(item) {
    if (!item || typeof item !== "object") return "";
    return String(item.noRegister || item.no_register || item.nomorRegistrasi || item.pendaftarId?.noRegister || "").trim();
  }

  function getItemNama(item) {
    if (!item || typeof item !== "object") return "";
    return String(item.pendaftarId?.nama || item.pendaftar?.nama || item.nama || "").trim();
  }

  function getItemJabatanText(item) {
    if (!item || typeof item !== "object") return "";
    const parts = [];
    if (typeof item.formasi === "string") parts.push(item.formasi);
    else if (item.formasi && typeof item.formasi === "object") {
      parts.push(
        item.formasi.nama || "",
        item.formasi.namaFormasi || "",
        item.formasi.jabatan || "",
        item.formasi.namaJabatan || ""
      );
    }
    if (typeof item.namaFormasi === "string") parts.push(item.namaFormasi);
    if (typeof item.formasiNama === "string") parts.push(item.formasiNama);
    if (typeof item.jabatan === "string") parts.push(item.jabatan);
    else if (item.jabatan && typeof item.jabatan === "object") parts.push(item.jabatan.nama || "");
    if (typeof item.namaJabatan === "string") parts.push(item.namaJabatan);
    if (typeof item.jabatanNama === "string") parts.push(item.jabatanNama);
    if (typeof item.formasiJabatan === "string") parts.push(item.formasiJabatan);
    if (typeof item.formasiJabatanNama === "string") parts.push(item.formasiJabatanNama);
    return parts.filter(Boolean).join(" | ");
  }

  function getItemPendidikanText(item) {
    if (!item || typeof item !== "object") return "";
    const parts = [];
    if (typeof item.pendidikan === "string") parts.push(item.pendidikan);
    else if (item.pendidikan && typeof item.pendidikan === "object") {
      parts.push(item.pendidikan.nama || "", item.pendidikan.pendidikanNama || "");
    }
    if (typeof item.pendidikanNama === "string") parts.push(item.pendidikanNama);
    if (typeof item.namaPendidikan === "string") parts.push(item.namaPendidikan);
    if (typeof item.jenjang === "string") parts.push(item.jenjang);
    if (typeof item.jenjangPendidikan === "string") parts.push(item.jenjangPendidikan);
    if (typeof item.tingkatPendidikan === "string") parts.push(item.tingkatPendidikan);
    if (item.formasi && typeof item.formasi === "object") {
      if (typeof item.formasi.pendidikan === "string") parts.push(item.formasi.pendidikan);
      else if (item.formasi.pendidikan && typeof item.formasi.pendidikan === "object") {
        parts.push(item.formasi.pendidikan.nama || "", item.formasi.pendidikan.pendidikanNama || "");
      }
      if (typeof item.formasi.pendidikanNama === "string") parts.push(item.formasi.pendidikanNama);
    }
    if (item.pendaftarId && typeof item.pendaftarId === "object") {
      if (typeof item.pendaftarId.pendidikan === "string") parts.push(item.pendaftarId.pendidikan);
      else if (item.pendaftarId.pendidikan && typeof item.pendaftarId.pendidikan === "object") {
        parts.push(item.pendaftarId.pendidikan.nama || "", item.pendaftarId.pendidikan.pendidikanNama || "");
      }
    }
    return parts.filter(Boolean).join(" | ");
  }

  function getItemJenisFormasi(item) {
    if (!item || typeof item !== "object") return "";
    if (typeof item.jenisFormasi === "string") return item.jenisFormasi;
    if (item.jenisFormasi && typeof item.jenisFormasi === "object") return String(item.jenisFormasi.nama || "");
    return String(item.jenisFormasiNama || item.jenis_formasi || "").trim();
  }

  function getItemLockedBy(item) {
    if (!item || typeof item !== "object") return "";
    const candidates = [
      item.supervisorNama,
      item.namaSupervisor,
      item.sedangDisupervisiOleh,
      item.supervisor?.nama,
      item.supervisorId?.nama,
      typeof item.supervisor === "string" ? item.supervisor : "",
      item.verifikatorNama,
      item.namaVerifikator,
      item.lockedBy,
      item.lockedByName,
      item.userVerif,
      item.sedangDiverifikasiOleh,
      item.verifikator?.nama,
      item.verifikatorId?.nama,
      typeof item.verifikator === "string" ? item.verifikator : "",
    ];
    for (const c of candidates) {
      const s = String(c || "").trim();
      if (s && s.length >= 2 && !/^(?:null|undefined|false|0|-)$/i.test(s)) return s.slice(0, 80);
    }
    return "";
  }

  function getItemIsSudahSupervisi(item) {
    if (!item || typeof item !== "object") return false;
    if (item.isSudahSupervisi === true || item.sudahSupervisi === true) return true;
    const supStr = String(
      item.statusSupervisi ?? item.supervisiStatus ?? item.status_supervisi ?? ""
    )
      .replace(/\u00a0/g, " ")
      .trim()
      .toUpperCase();
    return /\bSUDAH\b/.test(supStr);
  }

  function getItemVerifStatus(item) {
    if (!item || typeof item !== "object") return "";
    const raw = [
      item.statusVerifikasi,
      item.statusVerif,
      item.hasilVerifikasi,
      item.status,
      item.verifikasiStatus,
      item.status_verifikasi,
    ]
      .filter((v) => v !== null && v !== undefined)
      .map((v) => (typeof v === "object" ? String(v.nama || v.label || v.code || "") : String(v)))
      .join(" ")
      .replace(/\u00a0/g, " ")
      .toUpperCase();
    if (/FINISH_TMS|\bTMS\b|TIDAK\s+MEMENUHI\s+SYARAT|TIDAK\s+LULUS/.test(raw)) return "TMS";
    if (/FINISH_MS|\bMS\b|MEMENUHI\s+SYARAT|\bLULUS\b/.test(raw)) return "MS";
    return "";
  }

  function rememberFilterItems(list) {
    if (!Array.isArray(list) || !list.length) return;
    if (Object.keys(itemById).length > 800) {
      itemById = Object.create(null);
    }
    const lockedUpdates = [];
    for (const item of list) {
      const id = getItemId(item);
      const nik = getItemNik(item);
      const noRegister = getItemNoRegister(item);
      const nama = getItemNama(item);
      if (id) {
        itemById[id] = { id, nik, noRegister, nama };
        if (rawItemById.has(id)) rawItemById.delete(id);
        rawItemById.set(id, item);
        while (rawItemById.size > MAX_RAW_ITEM_CACHE) {
          const oldestId = rawItemById.keys().next().value;
          if (oldestId === undefined) break;
          rawItemById.delete(oldestId);
        }
      }
      const lockedBy = getItemLockedBy(item);
      if (lockedBy && (nik || noRegister || id)) {
        const msgVerb = isSupervisorPage() ? "disupervisi" : "diverifikasi";
        lockedUpdates.push({ id, nik, noRegister, nama, lockedBy, message: `Sedang ${msgVerb} oleh ${lockedBy}` });
      }
    }
    if (lockedUpdates.length > 0) {
      emitToContent("VERDOK_API_CARDS_LOCKED", { items: lockedUpdates });
    }
  }

  function isEligibleItem(item, cfg) {
    const id = getItemId(item);
    if (!id) return false;
    if (isApplicantMarkedFinished(id)) return false;
    const nik = getItemNik(item);
    const noReg = getItemNoRegister(item);
    if (nik && cfg.excludeNikSet.has(nik)) return false;
    if (noReg && cfg.excludeRegSet.has(noReg)) return false;

    const jf = getItemJenisFormasi(item);
    if (jf && KHUSUS_FORMASI_RE.test(jf) && !/\bUMUM\b/i.test(jf)) return false;

    // Skip cards that backend already reports as locked by another verifier/supervisor
    if (getItemLockedBy(item)) return false;

    if (cfg.isSupervisor) {
      if (getItemIsSudahSupervisi(item)) return false;
      const sf = String(cfg.statusFilter || "ALL").toUpperCase();
      if (sf === "FINISH_MS" && getItemVerifStatus(item) !== "MS") return false;
      if (sf === "FINISH_TMS" && getItemVerifStatus(item) !== "TMS") return false;
    }

    if (cfg.genderFilter === "1" || cfg.genderFilter === "2") {
      const nikGender = getItemNikGender(item);
      if (nikGender && nikGender !== cfg.genderFilter) return false;
    }

    const formasi = getItemJabatanText(item);
    if (cfg.mode === "s1") {
      if (NON_S1_JABATAN_RE.test(formasi)) return false;
      const re = buildJabatanRegex(cfg.targetJabatan);
      if (!re.test(formasi)) return false;
      const pend = getItemPendidikanText(item);
      if (pend && NON_S1_JENJANG_RE.test(pend) && !/\bS-?1\b/i.test(pend)) return false;
      return true;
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
    batchLastActivityAt = 0;
    if (activeBatchAbortController) {
      try {
        activeBatchAbortController.abort();
      } catch {
        // ignore abort errors
      }
      activeBatchAbortController = null;
    }
  }

  function cancelActivePreLock(onlyRequestId = "") {
    if (onlyRequestId && activePreLockRequestId && String(onlyRequestId) !== String(activePreLockRequestId)) {
      return;
    }
    activePreLockRunId += 1;
    activePreLockRequestId = "";
    if (activePreLockAbortController) {
      try {
        activePreLockAbortController.abort();
      } catch {
        // ignore abort errors
      }
      activePreLockAbortController = null;
    }
  }

  function getInFlightSnapshot() {
    const now = Date.now();
    if (inFlightTakeDetailCount > 0 && lastTakeDetailStartAt > 0 && now - lastTakeDetailStartAt > IN_FLIGHT_STALE_MS) {
      inFlightTakeDetailCount = 0;
      lastTakeDetailStartAt = 0;
    }
    if (inFlightFilterCount > 0 && lastFilterStartAt > 0 && now - lastFilterStartAt > IN_FLIGHT_STALE_MS) {
      inFlightFilterCount = 0;
      lastFilterStartAt = 0;
    }
    return {
      inFlightTakeDetailCount,
      lastTakeDetailStartAt,
      detailNavGraceUntil: detailNavGraceUntil > now ? detailNavGraceUntil : 0,
      inFlightFilterCount,
      lastFilterStartAt,
    };
  }

  function emitTakeDetailState(extra = {}) {
    emitToContent("VERDOK_API_TAKE_DETAIL_STATE", {
      ...getInFlightSnapshot(),
      ...extra,
    });
  }

  function beginTakeDetailTrack(meta = {}) {
    let released = false;
    inFlightTakeDetailCount += 1;
    lastTakeDetailStartAt = Date.now();
    emitTakeDetailState({ id: meta.id || "", active: true });
    return (status = 0, ok = false) => {
      if (released) return;
      released = true;
      inFlightTakeDetailCount = Math.max(0, inFlightTakeDetailCount - 1);
      if (inFlightTakeDetailCount === 0) lastTakeDetailStartAt = 0;
      const st = Number(status) || 0;
      const succeeded = Boolean(ok || st === 200);
      if (succeeded) {
        detailNavGraceUntil = Date.now() + DETAIL_NAV_GRACE_MS;
      }
      emitTakeDetailState({ id: meta.id || "", active: false, status: st, ok: succeeded });
    };
  }

  function markTakeDetailReplayWon(meta = {}) {
    detailNavGraceUntil = Date.now() + DETAIL_NAV_GRACE_MS;
    emitTakeDetailState({
      id: meta.id || "",
      active: false,
      replayed: true,
      status: 200,
      ok: true,
    });
  }

  function beginFilterTrack() {
    let released = false;
    inFlightFilterCount += 1;
    lastFilterStartAt = Date.now();
    emitToContent("VERDOK_API_FILTER_STATE", {
      ...getInFlightSnapshot(),
      active: true,
    });
    return (status = 0, ok = false) => {
      if (released) return;
      released = true;
      inFlightFilterCount = Math.max(0, inFlightFilterCount - 1);
      if (inFlightFilterCount === 0) lastFilterStartAt = 0;
      emitToContent("VERDOK_API_FILTER_STATE", {
        ...getInFlightSnapshot(),
        active: false,
        status: Number(status) || 0,
        ok: Boolean(ok),
      });
    };
  }

  async function fetchWithTimeout(url, init = {}, parentSignal = undefined, timeoutMs = API_FETCH_TIMEOUT_MS) {
    if (!origFetch) throw new Error("fetch tidak tersedia");
    if (typeof AbortController !== "function") {
      return await origFetch(url, { ...init, signal: parentSignal });
    }
    const ctrl = new AbortController();
    let timedOut = false;
    const onParentAbort = () => {
      try {
        ctrl.abort();
      } catch {
        // ignore
      }
    };
    if (parentSignal) {
      if (parentSignal.aborted) {
        onParentAbort();
      } else if (typeof parentSignal.addEventListener === "function") {
        parentSignal.addEventListener("abort", onParentAbort, { once: true });
      }
    }
    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            try {
              ctrl.abort();
            } catch {
              // ignore
            }
          }, timeoutMs)
        : null;
    try {
      return await origFetch(url, { ...init, signal: ctrl.signal });
    } catch (err) {
      if (timedOut) {
        throw new Error(`Timeout API SSCASN (${Math.round(timeoutMs / 1000)}d)`);
      }
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
      if (parentSignal && typeof parentSignal.removeEventListener === "function") {
        parentSignal.removeEventListener("abort", onParentAbort);
      }
    }
  }

  function emitToContent(type, detail = {}) {
    try {
      window.postMessage({ source: "verdok-api-hook", type, ...detail }, "*");
    } catch {
      // ignore postMessage errors
    }
  }

  let sawRecentAuthIssue = false;
  function reportApiAuthStatus(status, url, message = "") {
    const st = Number(status) || 0;
    const msg = String(message || "").trim();
    if (st === 200) {
      if (sawRecentAuthIssue) {
        sawRecentAuthIssue = false;
        emitToContent("VERDOK_API_AUTH_OK", { url: String(url || "") });
      }
      return;
    }
    if (st === 401 || st === 403 || st === 502 || (st === 0 && /failed\s+to\s+fetch|network/i.test(msg))) {
      sawRecentAuthIssue = true;
      emitToContent("VERDOK_API_AUTH_ISSUE", {
        status: st,
        url: String(url || ""),
        message: msg,
      });
    }
  }

  async function tryLockOne(
    item,
    authHeader,
    signal,
    apiBaseOverride = "",
    timeoutMs = API_FETCH_TIMEOUT_MS,
    isSupervisorOverride = undefined
  ) {
    if (!origFetch) return { ok: false, status: 0, message: "fetch tidak tersedia", item };
    const id = getItemId(item);
    const isSup = typeof isSupervisorOverride === "boolean" ? isSupervisorOverride : isSupervisorPage();
    const url = resolveTakeDetailUrl(apiBaseOverride || lastApiBase, id, isSup);
    const resp = await fetchWithTimeout(
      url,
      {
        method: "GET",
        headers: {
          Authorization: authHeader,
          Accept: "application/json, text/plain, */*",
        },
        credentials: "omit",
      },
      signal,
      timeoutMs
    );
    const text = await resp.text();
    if (resp.ok) {
      reportApiAuthStatus(200, url);
      return { ok: true, status: resp.status, text, item };
    }
    let msg = "";
    try {
      const j = JSON.parse(text);
      msg = String(j?.message || j?.error || "").trim();
    } catch {
      msg = text.slice(0, 160);
    }
    reportApiAuthStatus(resp.status, url, msg);
    return { ok: false, status: resp.status, message: msg || `HTTP ${resp.status}`, item };
  }

  async function fetchNextFilterList(
    authHeader,
    filterReqOverride = null,
    genderOverride = undefined,
    signal = undefined,
    timeoutMs = API_FETCH_TIMEOUT_MS
  ) {
    if (!origFetch) return { ok: false, status: 0, message: "fetch tidak tersedia" };
    const baseReq = filterReqOverride || lastFilterReq;
    if (!baseReq || !baseReq.url || !baseReq.bodyText) {
      return { ok: false, status: 0, message: "Belum ada request filter UMUM yang terekam." };
    }
    const req = genderOverride !== undefined ? buildFilterReqForGender(baseReq, genderOverride) : baseReq;
    const dedupeKey = `${req.url}\n${req.bodyText}`;

    let entry = inFlightFilterFetches.get(dedupeKey);
    if (!entry) {
      const sharedCtrl = typeof AbortController === "function" ? new AbortController() : null;
      const subscribers = new Set();
      const promise = (async () => {
        const resp = await fetchWithTimeout(
          req.url,
          {
            method: "POST",
            headers: {
              Authorization: authHeader,
              "Content-Type": req.contentType || "application/json",
              Accept: "application/json, text/plain, */*",
            },
            body: req.bodyText,
            credentials: "omit",
          },
          sharedCtrl?.signal,
          timeoutMs
        );
        const text = await resp.text();
        if (!resp.ok) {
          let msg = "";
          try {
            const j = JSON.parse(text);
            msg = String(j?.message || j?.error || "").trim();
          } catch {
            msg = text.slice(0, 160);
          }
          reportApiAuthStatus(resp.status, req.url, msg);
          return { ok: false, status: resp.status, message: msg || `HTTP ${resp.status}` };
        }
        reportApiAuthStatus(200, req.url);
        const parsed = parseJsonSafe(text);
        const list = extractListArray(parsed);
        if (!list) {
          return { ok: false, status: resp.status, message: "Response filter bukan array JSON." };
        }
        const template = extractFilterResponseTemplate(parsed);
        if (!filterReqOverride) {
          lastFilterResponseTemplate = template;
        }
        return { ok: true, status: resp.status, data: list, responseText: text, template };
      })();
      entry = { promise, ctrl: sharedCtrl, subscribers };
      inFlightFilterFetches.set(dedupeKey, entry);
      const cleanup = () => {
        if (inFlightFilterFetches.get(dedupeKey) === entry) {
          inFlightFilterFetches.delete(dedupeKey);
        }
      };
      promise.then(cleanup, cleanup);
    }

    const subToken = Symbol("filterSub");
    entry.subscribers.add(subToken);
    const releaseSub = (abortIfEmpty = false) => {
      entry.subscribers.delete(subToken);
      if (abortIfEmpty && entry.subscribers.size === 0) {
        if (inFlightFilterFetches.get(dedupeKey) === entry) {
          inFlightFilterFetches.delete(dedupeKey);
        }
        try {
          entry.ctrl?.abort();
        } catch {
          // ignore
        }
      }
    };

    if (!signal) {
      try {
        return await entry.promise;
      } finally {
        releaseSub(false);
      }
    }
    if (signal.aborted) {
      releaseSub(true);
      throw new Error("aborted");
    }
    return await new Promise((resolve, reject) => {
      const onAbort = () => {
        releaseSub(true);
        reject(new Error("aborted"));
      };
      signal.addEventListener("abort", onAbort, { once: true });
      entry.promise.then(
        (val) => {
          signal.removeEventListener("abort", onAbort);
          releaseSub(false);
          resolve(val);
        },
        (err) => {
          signal.removeEventListener("abort", onAbort);
          releaseSub(false);
          reject(err);
        }
      );
    });
  }

  /**
   * While a slow POST /filter (~1.5-2.0s on BKN) is in flight, gently re-probe
   * the oldest-failed known applicant IDs (~35-65ms per GET /take-detail) so
   * any released lock is caught in ~240ms instead of waiting a full filter cycle.
   * Only kicks in after FILTER_BG_REPROBE_START_MS (220ms), so fast /filter
   * calls incur zero extra take-detail requests.
   */
  async function waitForFilterWithReprobe({
    filterPromise,
    reprobeItems,
    authHeader,
    apiBase = "",
    isSupervisor = undefined,
    signal,
    isActive,
    onWin,
    onFatal,
    onLockError,
    maxConcurrent = 1,
  }) {
    if (!Array.isArray(reprobeItems) || reprobeItems.length === 0) {
      return { filterSettled: true, filterResult: await filterPromise, won: false, fatal: false };
    }
    let filterDone = false;
    let filterResult = null;
    let filterErr = null;
    let stopped = false;
    let won = false;
    let fatal = false;
    let cursor = 0;

    const trackedFilter = filterPromise.then(
      (res) => {
        filterDone = true;
        filterResult = res;
      },
      (err) => {
        filterDone = true;
        filterErr = err;
      }
    );

    const waitMsOrFilter = (ms) =>
      new Promise((resolve) => {
        if (filterDone || stopped || !isActive()) {
          resolve();
          return;
        }
        const timer = setTimeout(() => {
          cleanup();
          resolve();
        }, ms);
        const onAbort = () => {
          stopped = true;
          cleanup();
          resolve();
        };
        const cleanup = () => {
          clearTimeout(timer);
          if (signal && typeof signal.removeEventListener === "function") {
            signal.removeEventListener("abort", onAbort);
          }
        };
        if (signal && typeof signal.addEventListener === "function") {
          signal.addEventListener("abort", onAbort, { once: true });
        }
        trackedFilter.then(() => {
          cleanup();
          resolve();
        });
      });

    await waitMsOrFilter(FILTER_BG_REPROBE_START_MS);
    const probeBatchSize = Math.max(1, Math.min(FILTER_BG_REPROBE_MAX_PER_TICK, maxConcurrent, reprobeItems.length));

    while (!filterDone && !stopped && isActive()) {
      const batch = [];
      for (let i = 0; i < reprobeItems.length && batch.length < probeBatchSize; i += 1) {
        const candidate = reprobeItems[(cursor + i) % reprobeItems.length];
        if (!isApplicantMarkedFinished(getItemId(candidate))) {
          batch.push(candidate);
        }
      }
      cursor += probeBatchSize;
      if (batch.length === 0) {
        await trackedFilter;
        break;
      }
      const batchPromises = batch.map((item) => {
        if (stopped || !isActive()) return Promise.resolve();
        const id = getItemId(item);
        if (isApplicantMarkedFinished(id)) return Promise.resolve();
        return (async () => {
          try {
            const res = await tryLockOne(item, authHeader, signal, apiBase, TAKE_DETAIL_RACE_TIMEOUT_MS, isSupervisor);
            if (res.ok) {
              if (!won) {
                won = true;
                stopped = true;
              }
              onWin?.(res, item);
              return;
            }
            if (stopped) return;
            if (isFinishedApplicantError(res.status, res.message)) {
              markApplicantFinished(id);
            } else if (isLockErrorResponse(res.status, res.message)) {
              markRecentlyLocked(id);
              onLockError?.(res, item);
            }
            if (res.status === 401 || res.status === 403 || res.status === 429) {
              fatal = true;
              stopped = true;
              onFatal?.(res);
            }
          } catch {
            // ignore transient timeout/abort during opportunistic re-probe
          }
        })();
      });
      // Do NOT let a slow/hung reprobe block a newly resolved POST /filter response;
      // any late in-flight win still invokes onWin so it is never orphaned.
      await Promise.race([Promise.all(batchPromises), trackedFilter]);
      if (won || fatal || filterDone || stopped || !isActive()) break;
      await waitMsOrFilter(FILTER_BG_REPROBE_INTERVAL_MS);
    }

    if (won || fatal) {
      return { filterSettled: filterDone, filterResult, won, fatal };
    }
    if (!filterDone) {
      await trackedFilter;
    }
    if (filterErr) {
      throw filterErr;
    }
    return { filterSettled: true, filterResult, won: false, fatal: false };
  }

  function captureDetailLockSnapshot(info = {}) {
    const id = String(info.id || "").trim();
    const responseText = typeof info.responseText === "string" ? info.responseText : "";
    if (!id || !responseText) return null;
    const known = itemById[id] || {};
    const rawItem =
      info.winningItem && typeof info.winningItem === "object"
        ? info.winningItem
        : rawItemById.get(id) || null;
    const apiBase = String(info.apiBase || lastApiBase || "").replace(/\/+$/, "");
    const filterReqSrc = info.filterReq && isValidUmumFilterReq(info.filterReq)
      ? info.filterReq
      : isValidUmumFilterReq(lastFilterReq)
        ? lastFilterReq
        : null;
    const filterReq = filterReqSrc
      ? {
          url: String(filterReqSrc.url),
          bodyText: String(filterReqSrc.bodyText),
          contentType: String(filterReqSrc.contentType || "application/json"),
        }
      : null;
    const snap = {
      id,
      nik: String(info.nik || getItemNik(rawItem) || known.nik || "").trim(),
      noRegister: String(info.noRegister || getItemNoRegister(rawItem) || known.noRegister || "").trim(),
      nama: String(info.nama || getItemNama(rawItem) || known.nama || "").trim(),
      winningItem: rawItem,
      responseText,
      filterResponseTemplate: String(info.filterResponseTemplate || lastFilterResponseTemplate || "[]"),
      filterReq,
      apiBase,
      bookedAt: Number(info.bookedAt) > 0 ? Number(info.bookedAt) : Date.now(),
      mode: info.mode === "s1" ? "s1" : "slta",
      ...(info.isSupervisor ? { isSupervisor: true } : {}),
    };
    lastDetailLock = snap;
    lastDetailLockSeq = ++detailLockCaptureSeq;
    emitToContent("VERDOK_API_DETAIL_LOCK_CAPTURED", { snapshot: snap });
    return snap;
  }

  function hasActiveWonLock() {
    if (!wonLockCache) return false;
    const ttl = Number(wonLockCache.ttlMs) > 0 ? Number(wonLockCache.ttlMs) : WON_LOCK_TTL_MS;
    return Date.now() - (wonLockCache.wonAt || 0) < ttl;
  }

  function installPreLockPayload(payload) {
    if (!payload || typeof payload !== "object") return false;
    const id = String(payload.id || "").trim();
    const responseText = typeof payload.responseText === "string" ? payload.responseText : "";
    const winningItem = payload.winningItem && typeof payload.winningItem === "object" ? payload.winningItem : null;
    if (!id || !responseText || !winningItem) return false;

    const handoffId = String(payload.handoffId || "").trim();
    if (handoffId && handoffId === installedPreLockHandoffId) {
      if (hasActiveWonLock()) {
        emitToContent("VERDOK_API_LOCK_WON", {
          id: wonLockCache.id,
          nik: wonLockCache.nik,
          noRegister: wonLockCache.noRegister,
          nama: wonLockCache.nama,
          attemptedCount: 1,
          total: 1,
          sweep: 1,
          viaDirectLoop: true,
          preLocked: true,
        });
      }
      return true;
    }

    if (handoffId) installedPreLockHandoffId = handoffId;
    cancelActiveBatch();
    const payloadIsSup =
      typeof payload.isSupervisor === "boolean"
        ? payload.isSupervisor
        : payload.filterReq?.url
          ? isSupervisorFilterUrl(payload.filterReq.url)
          : isSupervisorPage();
    if (payload.filterReq && isValidUmumFilterReq(payload.filterReq, payloadIsSup)) {
      lastFilterReq = {
        url: String(payload.filterReq.url),
        bodyText: String(payload.filterReq.bodyText),
        contentType: String(payload.filterReq.contentType || "application/json"),
        capturedAt: Date.now(),
      };
    }
    if (payload.apiBase) {
      lastApiBase = String(payload.apiBase).replace(/\/+$/, "");
    }
    if (payload.filterResponseTemplate) {
      lastFilterResponseTemplate = String(payload.filterResponseTemplate);
    }

    wonLockCache = {
      id,
      nik: String(payload.nik || getItemNik(winningItem) || "").trim(),
      noRegister: String(payload.noRegister || getItemNoRegister(winningItem) || "").trim(),
      nama: String(payload.nama || getItemNama(winningItem) || "").trim(),
      responseText,
      winningItem,
      filterResponseSample: String(payload.filterResponseTemplate || lastFilterResponseTemplate || "[]"),
      filterReq: payload.filterReq && isValidUmumFilterReq(payload.filterReq, payloadIsSup)
        ? {
            url: String(payload.filterReq.url),
            bodyText: String(payload.filterReq.bodyText),
            contentType: String(payload.filterReq.contentType || "application/json"),
          }
        : null,
      apiBase: String(payload.apiBase || lastApiBase || "").replace(/\/+$/, ""),
      mode: payload.mode === "s1" ? "s1" : payload.mode === "slta" ? "slta" : config.mode === "s1" ? "s1" : "slta",
      isSupervisor: payloadIsSup,
      bookedAt: Number(payload.bookedAt) > 0 ? Number(payload.bookedAt) : Date.now(),
      allowCarrierReplay: true,
      preLocked: true,
      handoffId,
      ttlMs: Number(payload.ttlMs) > 0 ? Number(payload.ttlMs) : PRELOCK_WON_TTL_MS,
      wonAt: Date.now(),
    };

    emitToContent("VERDOK_API_LOCK_WON", {
      id: wonLockCache.id,
      nik: wonLockCache.nik,
      noRegister: wonLockCache.noRegister,
      nama: wonLockCache.nama,
      attemptedCount: 1,
      total: 1,
      sweep: 1,
      viaDirectLoop: true,
      preLocked: true,
      ...(wonLockCache.isSupervisor ? { isSupervisor: true } : {}),
    });
    try {
      if (window.__verdokPreLockPayload === payload) {
        window.__verdokPreLockPayload = null;
      }
    } catch {
      // ignore
    }
    return true;
  }

  async function unlockOne(
    itemOrId,
    authHeader,
    signal,
    apiBaseOverride = "",
    timeoutMs = TAKE_DETAIL_RACE_TIMEOUT_MS,
    isSupervisorOverride = undefined
  ) {
    if (!origFetch) return { ok: false, status: 0, message: "fetch tidak tersedia" };
    const id = typeof itemOrId === "object" && itemOrId !== null ? getItemId(itemOrId) : String(itemOrId || "");
    const isSup = typeof isSupervisorOverride === "boolean" ? isSupervisorOverride : isSupervisorPage();
    const url = resolveUnlockUrl(apiBaseOverride || lastApiBase, id, isSup);
    const resp = await fetchWithTimeout(
      url,
      {
        method: "GET",
        headers: {
          Authorization: authHeader,
          Accept: "text/plain, application/json, */*",
        },
        credentials: "omit",
      },
      signal,
      timeoutMs
    );
    const text = await resp.text();
    if (resp.ok) {
      reportApiAuthStatus(200, url);
      return { ok: true, status: resp.status, text, message: "" };
    }
    let msg = "";
    try {
      const j = JSON.parse(text);
      msg = String(j?.message || j?.error || "").trim();
    } catch {
      msg = text.slice(0, 160);
    }
    reportApiAuthStatus(resp.status, url, msg);
    return { ok: false, status: resp.status, message: msg || `HTTP ${resp.status}` };
  }

  async function runReclaimPreBookItems(req = {}) {
    const requestId = String(req.requestId || "");
    const reply = (payload) => {
      emitToContent("VERDOK_API_RECLAIM_RESULT", { requestId, ...payload });
    };
    try {
      const authHeader = getAuthHeader();
      if (!authHeader) {
        reply({ ok: false, code: "no_auth", error: "Token Authorization belum tersedia." });
        return;
      }
      const items = Array.isArray(req.items) ? req.items.filter((it) => it && it.id && it.winningItem) : [];
      if (items.length === 0) {
        reply({ ok: true, results: [] });
        return;
      }
      const defaultApiBase = String(req.apiBase || lastApiBase || "").replace(/\/+$/, "");
      const concurrency = Math.max(1, Math.min(2, Number(req.concurrency) || 2, items.length));
      const results = new Array(items.length);
      let nextIdx = 0;

      const worker = async () => {
        while (nextIdx < items.length) {
          const idx = nextIdx++;
          const entry = items[idx];
          const id = String(entry.id || "");
          const apiBase = String(entry.apiBase || defaultApiBase || "").replace(/\/+$/, "");
          const isSupEntry =
            typeof entry.isSupervisor === "boolean"
              ? entry.isSupervisor
              : typeof req.isSupervisor === "boolean"
                ? req.isSupervisor
                : isSupervisorPage();
          const skipUnlock = Boolean(entry.skipUnlock);
          let unlocked = skipUnlock;
          try {
            // Phase 1: Explicit unlock via GET /free(-supervisi)/{id} before 30m expiry so WE control the exact release instant.
            if (!skipUnlock) {
              const unlockRes = await unlockOne(id, authHeader, undefined, apiBase, TAKE_DETAIL_RACE_TIMEOUT_MS, isSupEntry);
              if (!unlockRes.ok) {
                const ust = Number(unlockRes?.status) || 0;
                const umsg = String(unlockRes?.message || "");
                const isFatal = ust === 401 || ust === 403 || ust === 429;
                const isTransient = !isFatal && (ust === 0 || ust >= 500 || /timeout|failed\s+to\s+fetch|network/i.test(umsg));
                results[idx] = {
                  id,
                  ok: false,
                  stage: "unlock",
                  unlocked: false,
                  status: ust,
                  text: "",
                  message: umsg,
                  isFatal,
                  isTransient,
                  isLocked: false,
                };
                continue;
              }
              unlocked = true;
            }

            // Phase 2: Immediately re-claim via GET /take-detail/{id} (0ms after unlock).
            let res = await tryLockOne(
              entry.winningItem,
              authHeader,
              undefined,
              apiBase,
              TAKE_DETAIL_RACE_TIMEOUT_MS,
              isSupEntry
            );
            let st = Number(res?.status) || 0;
            let msg = String(res?.message || "");
            let isFatal = !res.ok && (st === 401 || st === 403 || st === 429);
            let isLocked = !res.ok && !isFatal && isLockErrorResponse(st, msg);
            let isTransient = !res.ok && !isFatal && !isLocked && (st === 0 || st >= 500 || /timeout|failed\s+to\s+fetch|network/i.test(msg));

            // One instant retry right after unlock if take-detail hit a transient error (e.g. 504/500 blip)
            if (unlocked && !res.ok && isTransient) {
              await sleepMs(50);
              res = await tryLockOne(
                entry.winningItem,
                authHeader,
                undefined,
                apiBase,
                TAKE_DETAIL_RACE_TIMEOUT_MS,
                isSupEntry
              );
              st = Number(res?.status) || 0;
              msg = String(res?.message || "");
              isFatal = !res.ok && (st === 401 || st === 403 || st === 429);
              isLocked = !res.ok && !isFatal && isLockErrorResponse(st, msg);
              isTransient = !res.ok && !isFatal && !isLocked && (st === 0 || st >= 500 || /timeout|failed\s+to\s+fetch|network/i.test(msg));
            }

            results[idx] = {
              id,
              ok: Boolean(res.ok),
              stage: "take",
              unlocked,
              status: st,
              text: res.ok ? String(res.text || "") : "",
              message: msg,
              isFatal,
              isTransient,
              isLocked,
            };
          } catch (err) {
            const msg = String(err?.message || err || "Gagal re-claim API SSCASN");
            results[idx] = {
              id,
              ok: false,
              stage: unlocked ? "take" : "unlock",
              unlocked,
              status: 0,
              text: "",
              message: msg,
              isFatal: false,
              isTransient: true,
              isLocked: false,
            };
          }
        }
      };

      const workers = [];
      for (let i = 0; i < concurrency; i += 1) {
        workers.push(worker());
      }
      await Promise.all(workers);
      reply({ ok: true, results: results.filter(Boolean) });
    } catch (err) {
      reply({ ok: false, error: String(err?.message || err || "Gagal re-claim cadangan") });
    }
  }

  function extractRekrutmenIdFromContext(req = {}) {
    const direct = String(req.rekrutmenId || "").trim();
    if (direct) return direct;
    const reqSources = [req.filterReq, lastFilterReq];
    for (const src of reqSources) {
      if (!src || typeof src.bodyText !== "string") continue;
      const parsed = parseJsonSafe(src.bodyText);
      const rid = String(parsed?.rekrutmenId || parsed?.byRekrutmenId || "").trim();
      if (rid) return rid;
    }
    const urlMatch = String(window.location?.href || "").match(
      /\/portal\/verification\/(?:supervisor|verifikator|operator[^/]*|admin[^/]*)\/([0-9a-f-]{8,})/i
    );
    return urlMatch ? String(urlMatch[1] || "").trim() : "";
  }

  function extractJenisPengadaanIdFromContext(req = {}) {
    const direct = String(req.byJenisPengadaanId || "").trim();
    if (direct) return direct;
    const reqSources = [req.filterReq, lastFilterReq];
    for (const src of reqSources) {
      if (!src || typeof src.bodyText !== "string") continue;
      const parsed = parseJsonSafe(src.bodyText);
      const pid = String(parsed?.byJenisPengadaanId || "").trim();
      if (pid) return pid;
    }
    return "2";
  }

  async function runLookupApplicantsByNik(req = {}) {
    const requestId = String(req.requestId || "");
    const reply = (payload) => {
      emitToContent("VERDOK_API_LOOKUP_BY_NIK_RESULT", { requestId, ...payload });
    };
    try {
      const authHeader = getAuthHeader();
      if (!authHeader) {
        reply({ ok: false, code: "no_auth", error: "Token Authorization belum tersedia." });
        return;
      }
      if (!origFetch) {
        reply({ ok: false, code: "no_fetch", error: "fetch tidak tersedia." });
        return;
      }
      const rawNiks = Array.isArray(req.niks) ? req.niks : [];
      const niks = rawNiks.map((x) => String(x || "").replace(/\D+/g, "")).filter((x) => /^\d{16}$/.test(x));
      if (niks.length === 0) {
        reply({ ok: true, results: [] });
        return;
      }
      const apiBase = String(req.apiBase || lastApiBase || "").replace(/\/+$/, "");
      const rekrutmenId = extractRekrutmenIdFromContext(req);
      if (!rekrutmenId) {
        reply({ ok: false, code: "no_rekrutmen_id", error: "rekrutmenId belum terdeteksi dari halaman SSCASN." });
        return;
      }
      const byJenisPengadaanId = extractJenisPengadaanIdFromContext(req);
      const isSup =
        typeof req.isSupervisor === "boolean" ? req.isSupervisor : isSupervisorPage();
      const filterUrl = `${apiBase}/${isSup ? "supervisor" : "verifikator"}/filter`;
      const concurrency = Math.max(1, Math.min(3, Number(req.concurrency) || 2, niks.length));
      const timeoutMs = Math.max(4000, Math.min(25000, Number(req.timeoutMs) || API_FETCH_TIMEOUT_MS));
      const results = new Array(niks.length);
      let nextIdx = 0;

      const worker = async () => {
        while (nextIdx < niks.length) {
          const idx = nextIdx++;
          const nik = niks[idx];
          const bodyObj = {
            byJenisPengadaanId,
            rekrutmenId,
            byRekrutmenId: rekrutmenId,
            byNik: nik,
            paginatedRequest: { tipeResult: "SHUFFLE", size: 10, page: 1 },
          };
          try {
            const resp = await fetchWithTimeout(
              filterUrl,
              {
                method: "POST",
                headers: {
                  Authorization: authHeader,
                  "Content-Type": "application/json",
                  Accept: "application/json, text/plain, */*",
                },
                body: JSON.stringify(bodyObj),
                credentials: "omit",
              },
              undefined,
              timeoutMs
            );
            const text = await resp.text();
            if (!resp.ok) {
              let msg = "";
              try {
                const j = JSON.parse(text);
                msg = String(j?.message || j?.error || "").trim();
              } catch {
                msg = text.slice(0, 160);
              }
              const isFatal = resp.status === 401 || resp.status === 403 || resp.status === 429;
              reportApiAuthStatus(resp.status, filterUrl, msg);
              results[idx] = {
                nik,
                ok: false,
                found: false,
                status: resp.status,
                message: msg || `HTTP ${resp.status}`,
                isFatal,
              };
              continue;
            }
            reportApiAuthStatus(200, filterUrl);
            const parsed = parseJsonSafe(text);
            const tpl = extractFilterResponseTemplate(parsed);
            if (tpl && tpl !== "[]") {
              lastFilterResponseTemplate = tpl;
            }
            const list = extractListArray(parsed) || [];
            const match =
              list.find((it) => getItemNik(it) === nik) ||
              (list.length === 1 ? list[0] : null);
            if (!match || !getItemId(match)) {
              results[idx] = {
                nik,
                ok: false,
                found: false,
                status: 200,
                message: "NIK tidak ditemukan di daftar filter",
                isFatal: false,
              };
              continue;
            }
            const id = getItemId(match);
            const noRegister = getItemNoRegister(match);
            const nama = getItemNama(match);
            const formasi = String(match.formasi || match.jabatanNama || match.jabatan || "").trim();
            const statusVerifikasi = String(match.statusVerifikasi || match.status || "").trim();
            results[idx] = {
              nik: getItemNik(match) || nik,
              ok: true,
              found: true,
              id,
              noRegister,
              nama,
              formasi,
              statusVerifikasi,
              winningItem: match,
              filterResponseTemplate: tpl && tpl !== "[]" ? tpl : "",
              status: 200,
              message: "",
              isFatal: false,
            };
          } catch (err) {
            results[idx] = {
              nik,
              ok: false,
              found: false,
              status: 0,
              message: String(err?.message || err || "Gagal cari NIK"),
              isFatal: false,
            };
          }
        }
      };

      const workers = [];
      for (let i = 0; i < concurrency; i += 1) {
        workers.push(worker());
      }
      await Promise.all(workers);
      reply({ ok: true, results: results.filter(Boolean) });
    } catch (err) {
      reply({ ok: false, error: String(err?.message || err || "Gagal lookup NIK") });
    }
  }

  async function runBackgroundPreLock(req = {}) {
    const requestId = String(req.requestId || "");
    const progressId = String(req.progressId || "");
    cancelActivePreLock();
    const runId = activePreLockRunId;
    activePreLockRequestId = requestId;
    const runAbort = typeof AbortController === "function" ? new AbortController() : null;
    activePreLockAbortController = runAbort;

    const reply = (payload) => {
      emitToContent("VERDOK_API_PRELOCK_RESULT", { requestId, ...payload });
    };
    const emitProgress = (payload) => {
      emitToContent("VERDOK_API_PRELOCK_PROGRESS", {
        requestId,
        progressId,
        ...payload,
      });
    };

    try {
      const authHeader = getAuthHeader();
      if (!authHeader) {
        reply({ ok: false, code: "no_auth", error: "Token Authorization belum tersedia." });
        return;
      }

      const reqIsSupervisor =
        typeof req.isSupervisor === "boolean"
          ? req.isSupervisor
          : req.filterReq?.url
            ? isSupervisorFilterUrl(req.filterReq.url)
            : isSupervisorPage();
      const filterReq = req.filterReq && isValidUmumFilterReq(req.filterReq, reqIsSupervisor)
        ? {
            url: String(req.filterReq.url),
            bodyText: String(req.filterReq.bodyText),
            contentType: String(req.filterReq.contentType || "application/json"),
          }
        : isValidUmumFilterReq(lastFilterReq, reqIsSupervisor)
          ? { ...lastFilterReq }
          : null;

      if (!filterReq) {
        const modeTag = req.mode === "s1" ? "S-1" : "SLTA";
        const kindTag = reqIsSupervisor ? "Supervisi " : "";
        reply({ ok: false, code: "no_filter_req", error: `Payload filter ${kindTag}${modeTag} UMUM belum terekam.` });
        return;
      }

      const apiBase = String(req.apiBase || lastApiBase || "").replace(/\/+$/, "");
      const mode = req.mode === "s1" ? "s1" : "slta";
      const targetJabatan = req.targetJabatan || "ALL_S1";
      const statusFilter = String(req.statusFilter || "ALL").toUpperCase();
      const isSupervisor = reqIsSupervisor;
      const pickOrder = req.pickOrder || "random";
      const genderFilter = normalizeGenderFilter(req.genderFilter ?? config.genderFilter);
      const baseGender = getReqGenderValue(filterReq);
      const startGenderCursor = genderFilter === "auto" ? preLockGenderCursor++ % GENDER_ROTATION_ORDER.length : 0;
      const maxSweeps =
        Number.isFinite(Number(req.maxSweeps)) && Number(req.maxSweeps) >= 1
          ? Math.min(60, Math.floor(Number(req.maxSweeps)))
          : DEFAULT_PRELOCK_MAX_SWEEPS;
      const maxWins =
        Number.isFinite(Number(req.maxWins)) && Number(req.maxWins) >= 1
          ? Math.min(500, Math.floor(Number(req.maxWins)))
          : 1;
      const pollDelayMs =
        Number.isFinite(Number(req.pollDelayMs)) && Number(req.pollDelayMs) >= 0
          ? Number(req.pollDelayMs)
          : DEFAULT_API_POLL_DELAY_MS;
      const excludeNikSet = new Set((req.excludeNiks || []).map((x) => String(x || "").trim()).filter(Boolean));
      const excludeRegSet = new Set((req.excludeRegs || []).map((x) => String(x || "").trim()).filter(Boolean));

      const cfgSnapshot = {
        isSupervisor,
        statusFilter,
        mode,
        targetJabatan,
        pickOrder,
        genderFilter,
        excludeNikSet,
        excludeRegSet,
      };

      let lastError = "Semua kartu di halaman ini terkunci";
      let emptySweeps = 0;
      let coolingOnlySweeps = 0;
      let lastEligibleForReprobe = getReprobeItemsSnapshot(cfgSnapshot);
      let lastFilterTemplateSnap = lastFilterResponseTemplate || "[]";

      let preLockStep = startGenderCursor;
      for (let sweep = 1; sweep <= maxSweeps; sweep += 1) {
        if (runId !== activePreLockRunId) {
          reply({ ok: false, cancelled: true, error: "Pre-lock dibatalkan." });
          return;
        }

        const picked = pickSweepGender(genderFilter, preLockStep, baseGender, filterReq);
        preLockStep += picked.advance;
        const targetGender = picked.gender;
        const activeGender = targetGender !== undefined ? targetGender : baseGender;

        let listRes;
        const reprobeWins = [];
        let reprobeFatal = null;
        let reprobeWaitExited = false;
        try {
          const filterPromise = fetchNextFilterList(
            authHeader,
            filterReq,
            targetGender,
            runAbort?.signal,
            FILTER_LOOP_TIMEOUT_MS
          );
          const waited = await waitForFilterWithReprobe({
            filterPromise,
            reprobeItems: lastEligibleForReprobe,
            authHeader,
            apiBase,
            isSupervisor,
            signal: runAbort?.signal,
            isActive: () => runId === activePreLockRunId,
            maxConcurrent: Math.min(MAX_LOCK_CONCURRENCY, maxWins),
            onWin: (res, item) => {
              const wonId = getItemId(item);
              removeReprobeItem(wonId);
              const winPayload = {
                id: wonId,
                nik: getItemNik(item),
                noRegister: getItemNoRegister(item),
                nama: getItemNama(item),
                winningItem: item,
                responseText: res.text,
                filterResponseTemplate: lastFilterTemplateSnap,
                filterReq,
                apiBase,
                sweep,
                genderSlice: activeGender,
                mode,
                targetJabatan: mode === "s1" ? targetJabatan : "",
                ...(isSupervisor ? { isSupervisor: true, statusFilter } : {}),
              };
              // If waitForFilterWithReprobe already returned on filterDone (non-blocking),
              // forward any late reprobe 200 OK as a bonus lock so it is never orphaned.
              if (reprobeWaitExited || runId !== activePreLockRunId) {
                emitToContent("VERDOK_API_BONUS_LOCK_WON", winPayload);
                return;
              }
              reprobeWins.push(winPayload);
            },
            onFatal: (res) => {
              reprobeFatal = {
                ok: false,
                fatal: true,
                status: res.status,
                error: res.message || `HTTP ${res.status}`,
              };
            },
            onLockError: (res) => {
              lastError = res.message || lastError;
            },
          });
          reprobeWaitExited = true;
          if (runId !== activePreLockRunId) {
            reply({ ok: false, cancelled: true, error: "Pre-lock dibatalkan." });
            return;
          }
          if (reprobeWins.length > 0) {
            reply({ ok: true, ...reprobeWins[0], wins: reprobeWins });
            return;
          }
          if (reprobeFatal) {
            reply(reprobeFatal);
            return;
          }
          listRes = waited.filterResult;
        } catch (err) {
          reprobeWaitExited = true;
          if (runId !== activePreLockRunId) return;
          const errMsg = String(err?.message || err || "Gagal mengambil daftar filter SSCASN");
          if (/timeout\s+api\s+sscasn/i.test(errMsg) && sweep < maxSweeps) {
            lastError = errMsg;
            emitProgress({
              sweep,
              maxSweeps,
              genderSlice: activeGender,
              totalCards: 0,
              eligibleCards: 0,
              errorText: lastError,
              mode,
            });
            if (pollDelayMs > 0) await sleepMs(pollDelayMs);
            continue;
          }
          reply({ ok: false, error: errMsg });
          return;
        }
        if (runId !== activePreLockRunId) {
          reply({ ok: false, cancelled: true, error: "Pre-lock dibatalkan." });
          return;
        }

        if (!listRes.ok) {
          const st = Number(listRes.status) || 0;
          const fatal = st === 401 || st === 403 || st === 429;
          const invalidFilter = st === 400 || st === 404;
          reply({
            ok: false,
            fatal,
            invalidFilter,
            status: st,
            error: listRes.message || `HTTP ${st}`,
          });
          return;
        }

        const seenBeforeSweep = snapshotSeenIds();
        markSeenIds(listRes.data);
        const eligible = listRes.data.filter((item) => isEligibleItem(item, cfgSnapshot));
        if (genderFilter === "auto" && activeGender === "") {
          recordAllFilterCount(listRes.data.length);
        }
        if (genderFilter === "auto" && (targetGender === "1" || targetGender === "2")) {
          if (listRes.data.length === 0) markGenderEmpty(targetGender, EMPTY_GENDER_COOLDOWN_MS);
          else if (eligible.length === 0) markGenderEmpty(targetGender, NO_ELIGIBLE_GENDER_COOLDOWN_MS);
          else if (eligible.length <= THIN_GENDER_THRESHOLD) markGenderEmpty(targetGender, THIN_GENDER_COOLDOWN_MS);
          else clearGenderEmpty(targetGender);
        }

        const ordered = prioritizeUnseenItems(orderItems(eligible, pickOrder), seenBeforeSweep);
        recordReprobeItems(ordered, mode);
        lastEligibleForReprobe = getReprobeItemsSnapshot(cfgSnapshot);
        lastFilterTemplateSnap = listRes.template || lastFilterResponseTemplate || "[]";
        emitProgress({
          sweep,
          maxSweeps,
          genderSlice: activeGender,
          totalCards: listRes.data.length,
          eligibleCards: ordered.length,
          errorText:
            ordered.length === 0
              ? listRes.data.length === 0
                ? "Daftar pelamar kosong"
                : "0 pelamar cocok"
              : lastError,
          mode,
        });
        let triedAnyCandidate = false;

        if (ordered.length === 0) {
          emptySweeps += 1;
          coolingOnlySweeps = 0;
          if (emptySweeps >= MAX_CONSECUTIVE_EMPTY_SWEEPS) {
            const modeLbl = mode === "s1" ? "S-1" : "SLTA";
            const kindLbl = isSupervisor ? "Supervisi " : "";
            reply({
              ok: false,
              code: "empty",
              error: listRes.data.length === 0 ? "Daftar pelamar kosong" : `0 pelamar ${kindLbl}${modeLbl} UMUM bebas`,
            });
            return;
          }
        } else {
          emptySweeps = 0;
          const { fresh, cooling } = partitionByRecentLock(ordered);
          let candidates = [];
          if (fresh.length > 0) {
            coolingOnlySweeps = 0;
            candidates = fresh;
          } else {
            coolingOnlySweeps += 1;
            if (sweep >= maxSweeps) {
              candidates = cooling;
            } else if (coolingOnlySweeps >= COOLING_RETRY_SWEEPS && cooling.length > 0) {
              coolingOnlySweeps = 0;
              candidates = cooling.slice(0, Math.min(Math.max(2, maxWins), cooling.length));
            }
          }

          if (candidates.length > 0) {
            triedAnyCandidate = true;
            // Bounded parallel wave: concurrency is NEVER above remaining open slots (maxWins),
            // so it is mathematically impossible to over-lock beyond the Multi-Tab Standby target.
            const wins = [];
            let fatalReply = null;
            let nextIdx = 0;
            let inFlight = 0;
            let stopLaunching = false;
            let firstWinAt = 0;
            const concurrencyLimit = Math.min(MAX_LOCK_CONCURRENCY, maxWins, candidates.length);

            await new Promise((resolveWave) => {
              const maybeDone = () => {
                if (inFlight === 0 && (stopLaunching || nextIdx >= candidates.length || runId !== activePreLockRunId)) {
                  resolveWave();
                }
              };
              const launchMore = () => {
                while (!stopLaunching && runId === activePreLockRunId && nextIdx < candidates.length) {
                  if (firstWinAt > 0 && Date.now() - firstWinAt >= POST_FIRST_WIN_DRAIN_MS) {
                    stopLaunching = true;
                    break;
                  }
                  const remainingBudget = maxWins - wins.length - inFlight;
                  if (remainingBudget <= 0 || inFlight >= concurrencyLimit) break;
                  const item = candidates[nextIdx++];
                  const id = getItemId(item);
                  const nik = getItemNik(item);
                  const noRegister = getItemNoRegister(item);
                  const nama = getItemNama(item);
                  inFlight += 1;
                  tryLockOne(item, authHeader, runAbort?.signal, apiBase, TAKE_DETAIL_RACE_TIMEOUT_MS, isSupervisor)
                    .then((res) => {
                      inFlight -= 1;
                      if (runId !== activePreLockRunId) {
                        maybeDone();
                        return;
                      }
                      if (res.ok) {
                        removeReprobeItem(id);
                        wins.push({
                          id,
                          nik,
                          noRegister,
                          nama,
                          winningItem: item,
                          responseText: res.text,
                          filterResponseTemplate: listRes.template || lastFilterResponseTemplate || "[]",
                          filterReq,
                          apiBase,
                          sweep,
                          genderSlice: activeGender,
                          mode,
                          targetJabatan: mode === "s1" ? targetJabatan : "",
                          ...(isSupervisor ? { isSupervisor: true, statusFilter } : {}),
                        });
                        if (firstWinAt === 0) firstWinAt = Date.now();
                        // Keep draining remaining candidates from this /filter page while budget
                        // remains and within POST_FIRST_WIN_DRAIN_MS, avoiding a slow re-/filter.
                        if (wins.length >= maxWins) {
                          stopLaunching = true;
                        } else if (!stopLaunching) {
                          launchMore();
                        }
                        maybeDone();
                        return;
                      }
                      lastError = res.message || lastError;
                      if (isFinishedApplicantError(res.status, res.message)) {
                        markApplicantFinished(id);
                      } else if (isLockErrorResponse(res.status, res.message)) {
                        markRecentlyLocked(id);
                      }
                      if (res.status === 401 || res.status === 403 || res.status === 429) {
                        fatalReply = {
                          ok: false,
                          fatal: true,
                          status: res.status,
                          error: res.message || `HTTP ${res.status}`,
                        };
                        stopLaunching = true;
                      }
                      if (!stopLaunching) {
                        launchMore();
                      }
                      maybeDone();
                    })
                    .catch((err) => {
                      inFlight -= 1;
                      if (runId === activePreLockRunId) {
                        lastError = String(err?.message || err || "Gagal menghubungi API SSCASN");
                        if (!stopLaunching) {
                          launchMore();
                        }
                      }
                      maybeDone();
                    });
                }
                maybeDone();
              };
              launchMore();
            });

            if (runId !== activePreLockRunId) {
              reply({ ok: false, cancelled: true, error: "Pre-lock dibatalkan." });
              return;
            }
            if (wins.length > 0) {
              reply({
                ok: true,
                ...wins[0],
                wins,
              });
              return;
            }
            if (fatalReply) {
              reply(fatalReply);
              return;
            }
          }
        }

        const nextGenderPreview = pickSweepGender(genderFilter, preLockStep, baseGender, filterReq).gender;
        const fastRotate = !triedAnyCandidate && nextGenderPreview !== undefined && nextGenderPreview !== activeGender;
        if (sweep < maxSweeps && pollDelayMs > 0 && !fastRotate) {
          await sleepMs(pollDelayMs);
        }
      }

      if (runId !== activePreLockRunId) return;
      reply({ ok: false, code: "exhausted", error: lastError });
    } finally {
      if (activePreLockAbortController === runAbort) {
        activePreLockAbortController = null;
      }
      if (runId === activePreLockRunId) {
        activePreLockRequestId = "";
      }
    }
  }

  async function runDirectLockBatch(initialList) {
    if (!config.enabled || !isListUrl()) return;
    if (hasActiveWonLock()) return;

    const authHeader = getAuthHeader();
    if (!authHeader) {
      emitToContent("VERDOK_API_DIAG", { code: "no_auth", message: "Token Authorization belum terekam — klik Refresh 1x di SSCASN." });
      return;
    }

    const hasInitialList = Array.isArray(initialList) && initialList.length > 0;
    if (!hasInitialList && !lastFilterReq) {
      emitToContent("VERDOK_API_NEED_FILTER_CAPTURE", {});
      return;
    }

    const isSupLoop = Boolean(config.isSupervisor || isSupervisorPage());
    const cfgSnapshot = {
      isSupervisor: isSupLoop,
      statusFilter: String(config.statusFilter || "ALL").toUpperCase(),
      mode: config.mode === "s1" ? "s1" : "slta",
      targetJabatan: config.targetJabatan || "ALL_S1",
      pickOrder: config.pickOrder || "random",
      genderFilter: normalizeGenderFilter(config.genderFilter),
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
      maxExtraWins:
        Number.isFinite(Number(config.maxExtraWins)) && Number(config.maxExtraWins) >= 0
          ? Math.min(499, Math.floor(Number(config.maxExtraWins)))
          : 0,
      excludeNikSet: new Set((config.excludeNiks || []).map((x) => String(x || "").trim()).filter(Boolean)),
      excludeRegSet: new Set((config.excludeRegs || []).map((x) => String(x || "").trim()).filter(Boolean)),
    };

    cancelActiveBatch();
    const batchId = activeBatchId;
    const batchAbort = typeof AbortController === "function" ? new AbortController() : null;
    activeBatchAbortController = batchAbort;
    batchRunning = true;
    batchLastActivityAt = Date.now();
    wonLockCache = null;

    const baseGender = getReqGenderValue(lastFilterReq);
    let activeGender = hasInitialList ? baseGender : "";
    let nextGenderStep = hasInitialList ? 1 : 0;
    let currentList = hasInitialList ? initialList : null;
    let isDirectLoopSweep = !hasInitialList;
    let lastErrorText = "Semua kartu di halaman ini terkunci";
    let lastFailedNik = "";
    let abortAutoRefresh = false;
    let lastAllNiks = [];
    let lastOrderedCount = 0;
    let emptySweeps = 0;
    let coolingOnlySweeps = 0;
    let lastEligibleForReprobe = getReprobeItemsSnapshot(cfgSnapshot);
    let lastFilterTemplateForReprobe = lastFilterResponseTemplate || "[]";
    const attemptedNiks = [];

    try {
      emitToContent("VERDOK_API_BATCH_START", {
        total: hasInitialList ? initialList.length : 0,
        allNiks: hasInitialList ? initialList.map(getItemNik).filter(Boolean) : [],
        sweep: 1,
        maxSweeps: cfgSnapshot.maxSweeps,
        genderSlice: activeGender,
      });

      for (let sweep = 1; sweep <= cfgSnapshot.maxSweeps; sweep += 1) {
        if (batchId !== activeBatchId || !config.enabled || !isListUrl()) {
          return;
        }
        batchLastActivityAt = Date.now();

        let usedInitialListOnThisSweep = false;
        if (!currentList) {
          const picked = pickSweepGender(cfgSnapshot.genderFilter, nextGenderStep, baseGender, lastFilterReq);
          nextGenderStep += picked.advance;
          const targetGender = picked.gender;
          activeGender = targetGender !== undefined ? targetGender : baseGender;
          try {
            const filterReqSnap = isValidUmumFilterReq(lastFilterReq) ? { ...lastFilterReq } : null;
            const apiBaseSnap = lastApiBase;
            const genderSnap = activeGender;
            const maxExtraWinsLive =
              Number.isFinite(Number(config.maxExtraWins)) && Number(config.maxExtraWins) >= 0
                ? Math.min(499, Math.floor(Number(config.maxExtraWins)))
                : 0;
            let reprobePrimaryWon = false;
            let reprobeBonusCount = 0;
            let reprobeFatal = false;
            let reprobeWaitExited = false;
            const filterPromise = fetchNextFilterList(
              authHeader,
              null,
              targetGender,
              batchAbort?.signal,
              FILTER_LOOP_TIMEOUT_MS
            );
            const waited = await waitForFilterWithReprobe({
              filterPromise,
              reprobeItems: lastEligibleForReprobe,
              authHeader,
              isSupervisor: cfgSnapshot.isSupervisor,
              signal: batchAbort?.signal,
              isActive: () => batchId === activeBatchId && config.enabled && isListUrl(),
              maxConcurrent: Math.min(MAX_LOCK_CONCURRENCY, 1 + maxExtraWinsLive),
              onWin: (res, item) => {
                const winId = getItemId(item);
                removeReprobeItem(winId);
                const winNik = getItemNik(item);
                const winReg = getItemNoRegister(item);
                const winNama = getItemNama(item);
                if (
                  !reprobeWaitExited &&
                  !reprobePrimaryWon &&
                  batchId === activeBatchId &&
                  config.enabled &&
                  isListUrl()
                ) {
                  reprobePrimaryWon = true;
                  batchRunning = false;
                  batchLastActivityAt = Date.now();
                  wonLockCache = {
                    id: winId,
                    nik: winNik,
                    noRegister: winReg,
                    nama: winNama,
                    responseText: res.text,
                    winningItem: item,
                    filterResponseSample: lastFilterTemplateForReprobe,
                    filterReq: filterReqSnap,
                    apiBase: apiBaseSnap,
                    mode: cfgSnapshot.mode,
                    bookedAt: Date.now(),
                    allowCarrierReplay: true,
                    preLocked: false,
                    ttlMs: WON_LOCK_TTL_MS,
                    wonAt: Date.now(),
                  };
                  emitToContent("VERDOK_API_LOCK_WON", {
                    id: winId,
                    nik: winNik,
                    noRegister: winReg,
                    nama: winNama,
                    attemptedCount: attemptedNiks.length + 1,
                    total: lastEligibleForReprobe.length,
                    sweep,
                    viaDirectLoop: true,
                    genderSlice: genderSnap,
                    ...(cfgSnapshot.isSupervisor ? { isSupervisor: true, statusFilter: cfgSnapshot.statusFilter } : {}),
                  });
                  return;
                }
                if (
                  reprobeWaitExited &&
                  !reprobePrimaryWon &&
                  !hasActiveWonLock() &&
                  batchId === activeBatchId &&
                  config.enabled &&
                  isListUrl()
                ) {
                  reprobePrimaryWon = true;
                  cancelActiveBatch();
                  wonLockCache = {
                    id: winId,
                    nik: winNik,
                    noRegister: winReg,
                    nama: winNama,
                    responseText: res.text,
                    winningItem: item,
                    filterResponseSample: lastFilterTemplateForReprobe,
                    filterReq: filterReqSnap,
                    apiBase: apiBaseSnap,
                    mode: cfgSnapshot.mode,
                    bookedAt: Date.now(),
                    allowCarrierReplay: true,
                    preLocked: false,
                    ttlMs: WON_LOCK_TTL_MS,
                    wonAt: Date.now(),
                  };
                  emitToContent("VERDOK_API_LOCK_WON", {
                    id: winId,
                    nik: winNik,
                    noRegister: winReg,
                    nama: winNama,
                    attemptedCount: attemptedNiks.length + 1,
                    total: lastEligibleForReprobe.length,
                    sweep,
                    viaDirectLoop: true,
                    genderSlice: genderSnap,
                    ...(cfgSnapshot.isSupervisor ? { isSupervisor: true, statusFilter: cfgSnapshot.statusFilter } : {}),
                  });
                  return;
                }
                if ((reprobeWaitExited || reprobePrimaryWon) && reprobeBonusCount < maxExtraWinsLive) {
                  reprobeBonusCount += 1;
                  emitToContent("VERDOK_API_BONUS_LOCK_WON", {
                    id: winId,
                    nik: winNik,
                    noRegister: winReg,
                    nama: winNama,
                    winningItem: item,
                    responseText: res.text,
                    filterResponseTemplate: lastFilterTemplateForReprobe,
                    filterReq: filterReqSnap,
                    apiBase: apiBaseSnap,
                    sweep,
                    genderSlice: genderSnap,
                    mode: cfgSnapshot.mode,
                    targetJabatan: cfgSnapshot.mode === "s1" ? cfgSnapshot.targetJabatan : "",
                    ...(cfgSnapshot.isSupervisor ? { isSupervisor: true, statusFilter: cfgSnapshot.statusFilter } : {}),
                  });
                }
              },
              onFatal: (res) => {
                reprobeFatal = true;
                abortAutoRefresh = true;
                lastErrorText = res.message || lastErrorText;
              },
              onLockError: (res, item) => {
                batchLastActivityAt = Date.now();
                lastErrorText = res.message || lastErrorText;
                const lockedBy = extractLockerName(res.message);
                if (lockedBy) {
                  emitToContent("VERDOK_API_CARD_LOCKED", {
                    id: getItemId(item),
                    nik: getItemNik(item),
                    noRegister: getItemNoRegister(item),
                    nama: getItemNama(item),
                    lockedBy,
                    message: res.message,
                  });
                }
              },
            });
            reprobeWaitExited = true;
            if (reprobePrimaryWon) {
              return;
            }
            if (reprobeFatal) {
              break;
            }
            const nextRes = waited.filterResult;
            if (batchId !== activeBatchId || !config.enabled || !isListUrl()) {
              return;
            }
            batchLastActivityAt = Date.now();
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
            reprobeWaitExited = true;
            if (batchId !== activeBatchId) return;
            const errMsg = String(err?.message || err || "Gagal mengambil daftar filter SSCASN");
            lastErrorText = errMsg;
            if (
              /timeout\s+api\s+sscasn/i.test(errMsg) &&
              !abortAutoRefresh &&
              cfgSnapshot.allowAutoRefresh &&
              lastFilterReq &&
              sweep < cfgSnapshot.maxSweeps
            ) {
              batchLastActivityAt = Date.now();
              const nextPreviewGender = pickSweepGender(cfgSnapshot.genderFilter, nextGenderStep, baseGender, lastFilterReq).gender;
              emitToContent("VERDOK_API_SWEEP_RETRY", {
                sweep: sweep + 1,
                maxSweeps: cfgSnapshot.maxSweeps,
                errorText: lastErrorText,
                failedNik: lastFailedNik,
                total: lastOrderedCount,
                genderSlice: nextPreviewGender !== undefined ? nextPreviewGender : baseGender,
              });
              if (cfgSnapshot.pollDelayMs > 0) {
                await sleepMs(cfgSnapshot.pollDelayMs);
                if (batchId !== activeBatchId || !config.enabled || !isListUrl()) {
                  return;
                }
              }
              currentList = null;
              continue;
            }
            break;
          }
        } else {
          usedInitialListOnThisSweep = true;
        }

        const seenBeforeSweep = snapshotSeenIds();
        markSeenIds(currentList);
        rememberFilterItems(currentList);

        // Refresh live exclusions, gender filter & standby slot budget each sweep
        cfgSnapshot.genderFilter = normalizeGenderFilter(config.genderFilter);
        cfgSnapshot.maxExtraWins =
          Number.isFinite(Number(config.maxExtraWins)) && Number(config.maxExtraWins) >= 0
            ? Math.min(499, Math.floor(Number(config.maxExtraWins)))
            : 0;
        cfgSnapshot.excludeNikSet = new Set((config.excludeNiks || []).map((x) => String(x || "").trim()).filter(Boolean));
        cfgSnapshot.excludeRegSet = new Set((config.excludeRegs || []).map((x) => String(x || "").trim()).filter(Boolean));
        lastAllNiks = currentList.map(getItemNik).filter(Boolean);
        const eligible = currentList.filter((item) => isEligibleItem(item, cfgSnapshot));
        if (cfgSnapshot.genderFilter === "auto" && activeGender === "") {
          recordAllFilterCount(currentList.length);
        }
        if (
          !usedInitialListOnThisSweep &&
          cfgSnapshot.genderFilter === "auto" &&
          (activeGender === "1" || activeGender === "2")
        ) {
          if (currentList.length === 0) markGenderEmpty(activeGender, EMPTY_GENDER_COOLDOWN_MS);
          else if (eligible.length === 0) markGenderEmpty(activeGender, NO_ELIGIBLE_GENDER_COOLDOWN_MS);
          else if (eligible.length <= THIN_GENDER_THRESHOLD) markGenderEmpty(activeGender, THIN_GENDER_COOLDOWN_MS);
          else clearGenderEmpty(activeGender);
        }
        const ordered = prioritizeUnseenItems(orderItems(eligible, cfgSnapshot.pickOrder), seenBeforeSweep);
        lastOrderedCount = ordered.length;
        recordReprobeItems(ordered, cfgSnapshot.mode);
        lastEligibleForReprobe = getReprobeItemsSnapshot(cfgSnapshot);
        lastFilterTemplateForReprobe = lastFilterResponseTemplate || "[]";

        const canContinueAfterSweep =
          !abortAutoRefresh && cfgSnapshot.allowAutoRefresh && Boolean(lastFilterReq) && sweep < cfgSnapshot.maxSweeps;
        let triedAnyCandidate = false;

        if (ordered.length === 0) {
          coolingOnlySweeps = 0;
          const mismatchedInitialGender =
            usedInitialListOnThisSweep &&
            (cfgSnapshot.genderFilter === "1" || cfgSnapshot.genderFilter === "2") &&
            baseGender !== cfgSnapshot.genderFilter;
          if (!mismatchedInitialGender) {
            emptySweeps += 1;
            if (emptySweeps >= MAX_CONSECUTIVE_EMPTY_SWEEPS) {
              const sampleJab = currentList.length > 0 ? getItemJabatanText(currentList[0]).slice(0, 60) : "";
              lastErrorText =
                currentList.length === 0
                  ? "Daftar pelamar kosong"
                  : sampleJab
                    ? `0 pelamar cocok di halaman ini (contoh: ${sampleJab})`
                    : "Tidak ada pelamar yang cocok di halaman ini";
              break;
            }
          }
        } else {
          emptySweeps = 0;
          const { fresh, cooling } = partitionByRecentLock(ordered);
          let candidates = [];
          if (fresh.length > 0) {
            coolingOnlySweeps = 0;
            candidates = fresh;
          } else {
            coolingOnlySweeps += 1;
            if (!canContinueAfterSweep) {
              candidates = cooling;
            } else if (coolingOnlySweeps >= COOLING_RETRY_SWEEPS && cooling.length > 0) {
              coolingOnlySweeps = 0;
              candidates = cooling.slice(0, Math.min(Math.max(2, 1 + cfgSnapshot.maxExtraWins), cooling.length));
            }
          }

          if (candidates.length > 0) {
            triedAnyCandidate = true;
            // Single-tab: concurrency = 1 (never double-locks).
            // Multi-Tab Standby (maxExtraWins > 0): up to min(MAX_LOCK_CONCURRENCY, 1 + maxExtraWins) parallel requests;
            // first 200 OK opens this tab at 0ms, any other already-in-flight 200 OKs emit VERDOK_API_BONUS_LOCK_WON
            // to spawn standby tabs immediately with zero orphaned locks.
            const maxTotalWins = 1 + cfgSnapshot.maxExtraWins;
            const concurrencyLimit = Math.min(MAX_LOCK_CONCURRENCY, maxTotalWins, candidates.length);
            const filterReqSnapshot = isValidUmumFilterReq(lastFilterReq) ? { ...lastFilterReq } : null;
            const filterTemplateSnapshot = lastFilterResponseTemplate || "[]";
            const apiBaseSnapshot = lastApiBase;
            const sweepSnapshot = sweep;
            const genderSnapshot = activeGender;
            const directLoopSnapshot = Boolean(isDirectLoopSweep);

            let primaryWon = false;
            let bonusCount = 0;
            let stopLaunching = false;
            let nextIdx = 0;
            let inFlight = 0;
            let settledWaveResolve = null;

            const waveDonePromise = new Promise((resolveWave) => {
              settledWaveResolve = resolveWave;
            });

            const checkWaveDone = () => {
              if (
                primaryWon ||
                (inFlight === 0 && (stopLaunching || nextIdx >= candidates.length || batchId !== activeBatchId || !config.enabled || !isListUrl()))
              ) {
                settledWaveResolve();
              }
            };

            const launchMore = () => {
              while (
                !stopLaunching &&
                !primaryWon &&
                batchId === activeBatchId &&
                config.enabled &&
                isListUrl() &&
                nextIdx < candidates.length
              ) {
                const remainingBudget = maxTotalWins - (primaryWon ? 1 : 0) - bonusCount - inFlight;
                if (remainingBudget <= 0 || inFlight >= concurrencyLimit) break;
                const item = candidates[nextIdx++];
                const id = getItemId(item);
                const nik = getItemNik(item);
                const noRegister = getItemNoRegister(item);
                const nama = getItemNama(item);
                if (nik) attemptedNiks.push(nik);
                batchLastActivityAt = Date.now();
                inFlight += 1;

                // When racing multiple slots for Multi-Tab, detach in-flight take-detail from batchAbort
                // so navigating to /detail after primary win never aborts a sibling lock already won on BKN.
                const reqSignal = concurrencyLimit > 1 ? undefined : batchAbort?.signal;
                tryLockOne(item, authHeader, reqSignal, "", TAKE_DETAIL_RACE_TIMEOUT_MS, cfgSnapshot.isSupervisor)
                  .then((res) => {
                    inFlight -= 1;
                    if (res.ok) {
                      removeReprobeItem(id);
                      if (!primaryWon && batchId === activeBatchId && config.enabled && isListUrl()) {
                        primaryWon = true;
                        stopLaunching = true;
                        batchRunning = false;
                        batchLastActivityAt = Date.now();
                        wonLockCache = {
                          id,
                          nik,
                          noRegister,
                          nama,
                          responseText: res.text,
                          winningItem: item,
                          filterResponseSample: filterTemplateSnapshot,
                          filterReq: filterReqSnapshot,
                          apiBase: apiBaseSnapshot,
                          mode: cfgSnapshot.mode,
                          bookedAt: Date.now(),
                          allowCarrierReplay: directLoopSnapshot,
                          preLocked: false,
                          ttlMs: WON_LOCK_TTL_MS,
                          wonAt: Date.now(),
                        };
                        emitToContent("VERDOK_API_LOCK_WON", {
                          id,
                          nik,
                          noRegister,
                          nama,
                          attemptedCount: attemptedNiks.length,
                          total: ordered.length,
                          sweep: sweepSnapshot,
                          viaDirectLoop: directLoopSnapshot,
                          genderSlice: genderSnapshot,
                          ...(cfgSnapshot.isSupervisor ? { isSupervisor: true, statusFilter: cfgSnapshot.statusFilter } : {}),
                        });
                        checkWaveDone();
                        return;
                      }
                      if (primaryWon && bonusCount < cfgSnapshot.maxExtraWins) {
                        bonusCount += 1;
                        emitToContent("VERDOK_API_BONUS_LOCK_WON", {
                          id,
                          nik,
                          noRegister,
                          nama,
                          winningItem: item,
                          responseText: res.text,
                          filterResponseTemplate: filterTemplateSnapshot,
                          filterReq: filterReqSnapshot,
                          apiBase: apiBaseSnapshot,
                          sweep: sweepSnapshot,
                          genderSlice: genderSnapshot,
                          mode: cfgSnapshot.mode,
                          targetJabatan: cfgSnapshot.mode === "s1" ? cfgSnapshot.targetJabatan : "",
                          ...(cfgSnapshot.isSupervisor ? { isSupervisor: true, statusFilter: cfgSnapshot.statusFilter } : {}),
                        });
                      }
                      checkWaveDone();
                      return;
                    }

                    if (batchId !== activeBatchId || primaryWon) {
                      checkWaveDone();
                      return;
                    }
                    batchLastActivityAt = Date.now();
                    lastErrorText = res.message || lastErrorText;
                    lastFailedNik = nik || lastFailedNik;
                    if (isFinishedApplicantError(res.status, res.message)) {
                      markApplicantFinished(id);
                    } else if (isLockErrorResponse(res.status, res.message)) {
                      markRecentlyLocked(id);
                    }
                    const lockedBy = extractLockerName(res.message);
                    if (lockedBy) {
                      emitToContent("VERDOK_API_CARD_LOCKED", {
                        id,
                        nik,
                        noRegister,
                        nama,
                        lockedBy,
                        message: res.message,
                      });
                    }
                    if (res.status === 401 || res.status === 403 || res.status === 429) {
                      abortAutoRefresh = true;
                      stopLaunching = true;
                    }
                    if (!stopLaunching) {
                      launchMore();
                    }
                    checkWaveDone();
                  })
                  .catch((err) => {
                    inFlight -= 1;
                    if (batchId === activeBatchId && !primaryWon) {
                      lastErrorText = String(err?.message || err || "Gagal menghubungi API SSCASN");
                      lastFailedNik = nik || lastFailedNik;
                      if (!stopLaunching) {
                        launchMore();
                      }
                    }
                    checkWaveDone();
                  });
              }
              checkWaveDone();
            };

            launchMore();
            await waveDonePromise;
            if (primaryWon) {
              return;
            }
            if (batchId !== activeBatchId || !config.enabled || !isListUrl()) {
              return;
            }
          }
        }

        if (abortAutoRefresh || !cfgSnapshot.allowAutoRefresh || !lastFilterReq || sweep >= cfgSnapshot.maxSweeps) {
          break;
        }

        const nextPreviewGender = pickSweepGender(cfgSnapshot.genderFilter, nextGenderStep, baseGender, lastFilterReq).gender;
        emitToContent("VERDOK_API_SWEEP_RETRY", {
          sweep: sweep + 1,
          maxSweeps: cfgSnapshot.maxSweeps,
          errorText: lastErrorText,
          failedNik: lastFailedNik,
          total: ordered.length,
          genderSlice: nextPreviewGender !== undefined ? nextPreviewGender : baseGender,
        });

        const fastRotate = !triedAnyCandidate && nextPreviewGender !== undefined && nextPreviewGender !== activeGender;
        if (cfgSnapshot.pollDelayMs > 0 && !fastRotate) {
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
    } finally {
      if (batchId === activeBatchId) {
        batchRunning = false;
        batchLastActivityAt = 0;
        if (activeBatchAbortController === batchAbort) {
          activeBatchAbortController = null;
        }
      }
    }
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
      hasActiveWonLock() &&
      (String(tdMatch[1]) === String(wonLockCache.id) || wonLockCache.allowCarrierReplay)
    ) {
      const cached = wonLockCache;
      wonLockCache = null;
      captureDetailLockSnapshot({
        id: cached.id,
        nik: cached.nik,
        noRegister: cached.noRegister,
        nama: cached.nama,
        winningItem: cached.winningItem,
        responseText: cached.responseText,
        filterResponseTemplate: cached.filterResponseSample || lastFilterResponseTemplate || "[]",
        filterReq: cached.filterReq || null,
        apiBase: cached.apiBase || lastApiBase || "",
        bookedAt: Number(cached.bookedAt || cached.wonAt) || Date.now(),
        mode: cached.mode || config.mode,
      });
      markTakeDetailReplayWon({ id: cached.id, nik: cached.nik, noRegister: cached.noRegister });
      replayCachedXhr(this, cached);
      return;
    }

    // Observe failed Angular take-detail XHRs too (Mode DOM / manual clicks) to stamp locker badges on cards
    if (tdMatch) {
      const tdId = String(tdMatch[1] || "").trim();
      const endTd = beginTakeDetailTrack({ id: tdId });
      let tdAborted = false;
      this.addEventListener("abort", () => {
        tdAborted = true;
        endTd(0, false);
      });
      this.addEventListener("error", () => endTd(0, false));
      this.addEventListener("loadend", () => {
        endTd(this.status, this.status === 200);
        if (this.status === 200) {
          reportApiAuthStatus(200, url);
          try {
            if (tdId && (this.responseType === "" || this.responseType === "text" || this.responseType === "json")) {
              const rawText =
                this.responseType === "json"
                  ? this.response && typeof this.response === "object"
                    ? JSON.stringify(this.response)
                    : ""
                  : String(this.responseText || "");
              if (rawText) {
                const baseMatch = url.match(/^(https?:\/\/[^/]+\/verifikasi\/api\/verifikasi)\//i);
                captureDetailLockSnapshot({
                  id: tdId,
                  responseText: rawText,
                  apiBase: baseMatch ? baseMatch[1] : lastApiBase,
                  bookedAt: Date.now(),
                  mode: config.mode,
                });
              }
            }
          } catch {
            // ignore capture errors
          }
          return;
        }
        if (this.status === 0 && tdAborted) return;
        if (!tdId) return;
        try {
          const raw =
            this.responseType === "json"
              ? JSON.stringify(this.response || {})
              : String(this.responseText || "");
          let msg = "";
          const parsed = parseJsonSafe(raw);
          msg = String(parsed?.message || parsed?.error || raw).trim();
          reportApiAuthStatus(this.status, url, msg || (this.status === 0 ? "network error" : ""));
          const lockedBy = extractLockerName(msg);
          if (lockedBy) {
            markRecentlyLocked(tdId);
            const known = itemById[tdId] || {};
            emitToContent("VERDOK_API_CARD_LOCKED", {
              id: tdId,
              nik: known.nik || "",
              noRegister: known.noRegister || "",
              nama: known.nama || "",
              lockedBy,
              message: msg,
            });
          }
        } catch {
          // ignore
        }
      });
    }

    if (FILTER_URL_RE.test(url)) {
      // If we already won a lock (e.g., from Direct API Loop or Standby Pre-Lock) and Angular
      // requests POST /filter, replay just the winning item so Angular renders it at 0ms!
      if (hasActiveWonLock() && wonLockCache.winningItem) {
        const isSupReplay = isSupervisorFilterUrl(url) || Boolean(wonLockCache.isSupervisor) || isSupervisorPage();
        const singleBody = buildSingleItemFilterResponse(
          wonLockCache.winningItem,
          wonLockCache.filterResponseSample || lastFilterResponseTemplate,
          isSupReplay
        );
        replayCachedXhr(this, { responseText: singleBody });
        return;
      }

      const reqBody = typeof body === "string" ? parseJsonSafe(body) : null;
      const jfRaw = reqBody ? (reqBody.byJenisFormasiId ?? reqBody.jenisFormasiId ?? "") : "";
      const isUmumFilterReq = Boolean(reqBody && /^(?:1|UMUM)$/i.test(String(jfRaw || "").trim()));
      const capturedReq = isUmumFilterReq
        ? {
            url,
            bodyText: body,
            contentType: this.__verdokContentType || "application/json",
            capturedAt: Date.now(),
          }
        : null;
      if (isUmumFilterReq) {
        lastFilterReq = capturedReq;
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

      const filterLockSeqAtStart = detailLockCaptureSeq;
      const endFilterXhr = beginFilterTrack();
      let filterAborted = false;
      this.addEventListener("abort", () => {
        filterAborted = true;
        endFilterXhr(0, false);
      });
      this.addEventListener("error", () => endFilterXhr(0, false));
      this.addEventListener("loadend", () => {
        endFilterXhr(this.status, this.status === 200);
        if (this.status !== 200) {
          if (this.status === 0 && filterAborted) return;
          let errMsg = "";
          try {
            const rawErr =
              this.responseType === "json"
                ? JSON.stringify(this.response || {})
                : String(this.responseText || "");
            const parsedErr = parseJsonSafe(rawErr);
            errMsg = String(parsedErr?.message || parsedErr?.error || rawErr).slice(0, 180);
          } catch {
            // ignore
          }
          reportApiAuthStatus(this.status, url, errMsg || (this.status === 0 ? "network error" : ""));
          return;
        }
        reportApiAuthStatus(200, url);
        if (
          isListUrl() &&
          !hasActiveWonLock() &&
          (!lastDetailLock || lastDetailLockSeq <= filterLockSeqAtStart)
        ) {
          lastDetailLock = null;
        }
        let list = null;
        try {
          const raw =
            this.responseType === "json"
              ? this.response
              : JSON.parse(this.responseText || "null");
          list = extractListArray(raw);
          if (list) {
            lastFilterResponseTemplate = extractFilterResponseTemplate(raw);
            rememberFilterItems(list);
          }
        } catch {
          // ignore malformed response
        }
        if (isUmumFilterReq && capturedReq && list !== null) {
          emitToContent("VERDOK_API_FILTER_CAPTURED", {
            filterReq: capturedReq,
            apiBase: lastApiBase,
            filterResponseTemplate: lastFilterResponseTemplate,
            isSupervisor: isSupervisorFilterUrl(capturedReq.url) || isSupervisorPage(),
          });
        }
        if (!config.enabled || !isListUrl() || hasActiveWonLock()) return;
        // STRICT SAFETY GUARD: only auto-lock when the filter request explicitly targets Formasi UMUM ("1")
        if (!isUmumFilterReq) {
          emitToContent("VERDOK_API_DIAG", {
            code: "non_umum_filter",
            message: `Filter API bukan Formasi UMUM (byJenisFormasiId=${String(jfRaw || "kosong")})`,
          });
          return;
        }
        if (Array.isArray(list) && list.length > 0) {
          void runDirectLockBatch(list);
        } else if (list === null) {
          emitToContent("VERDOK_API_DIAG", {
            code: "non_array_response",
            message: "Response API /filter bukan array daftar pelamar yang dikenali.",
          });
        }
      });
    }

    return origSend.apply(this, arguments);
  };

  // Also observe window.fetch in case Angular uses FetchBackend (withFetch)
  if (origFetch && typeof window.fetch === "function") {
    window.fetch = function (input, init) {
      const url = typeof input === "string" ? input : String(input?.url || "");
      const headers = init?.headers;
      try {
        if (headers && typeof headers.get === "function") {
          const auth = headers.get("Authorization") || headers.get("authorization");
          if (auth) lastAuthHeader = String(auth);
        } else if (headers && typeof headers === "object") {
          for (const k of Object.keys(headers)) {
            if (/^authorization$/i.test(k) && headers[k]) {
              lastAuthHeader = String(headers[k]);
            }
          }
        }
      } catch {
        // ignore header inspect errors
      }

      const tdMatch = url.match(TAKE_DETAIL_URL_RE);
      if (
        tdMatch &&
        hasActiveWonLock() &&
        typeof Response === "function" &&
        (String(tdMatch[1]) === String(wonLockCache.id) || wonLockCache.allowCarrierReplay)
      ) {
        const cached = wonLockCache;
        wonLockCache = null;
        captureDetailLockSnapshot({
          id: cached.id,
          nik: cached.nik,
          noRegister: cached.noRegister,
          nama: cached.nama,
          winningItem: cached.winningItem,
          responseText: cached.responseText,
          filterResponseTemplate: cached.filterResponseSample || lastFilterResponseTemplate || "[]",
          filterReq: cached.filterReq || null,
          apiBase: cached.apiBase || lastApiBase || "",
          bookedAt: Number(cached.bookedAt || cached.wonAt) || Date.now(),
          mode: cached.mode || config.mode,
        });
        markTakeDetailReplayWon({ id: cached.id, nik: cached.nik, noRegister: cached.noRegister });
        return Promise.resolve(
          new Response(cached.responseText, {
            status: 200,
            statusText: "OK",
            headers: { "Content-Type": "application/json;charset=UTF-8" },
          })
        );
      }

      const isFilter = FILTER_URL_RE.test(url);
      if (isFilter && hasActiveWonLock() && wonLockCache.winningItem && typeof Response === "function") {
        const isSupReplay = isSupervisorFilterUrl(url) || Boolean(wonLockCache.isSupervisor) || isSupervisorPage();
        const singleBody = buildSingleItemFilterResponse(
          wonLockCache.winningItem,
          wonLockCache.filterResponseSample || lastFilterResponseTemplate,
          isSupReplay
        );
        return Promise.resolve(
          new Response(singleBody, {
            status: 200,
            statusText: "OK",
            headers: { "Content-Type": "application/json;charset=UTF-8" },
          })
        );
      }
      let isUmumFilterReq = false;
      let capturedFetchReq = null;
      if (isFilter) {
        const bodyStr = typeof init?.body === "string" ? init.body : "";
        const reqBody = bodyStr ? parseJsonSafe(bodyStr) : null;
        const jfRaw = reqBody ? (reqBody.byJenisFormasiId ?? reqBody.jenisFormasiId ?? "") : "";
        isUmumFilterReq = Boolean(reqBody && /^(?:1|UMUM)$/i.test(String(jfRaw || "").trim()));
        if (isUmumFilterReq) {
          capturedFetchReq = {
            url,
            bodyText: bodyStr,
            contentType: "application/json",
            capturedAt: Date.now(),
          };
          lastFilterReq = capturedFetchReq;
        } else {
          lastFilterReq = null;
        }
        try {
          const baseMatch = url.match(/^(https?:\/\/[^/]+\/verifikasi\/api\/verifikasi)\//i);
          if (baseMatch) lastApiBase = baseMatch[1];
        } catch {
          // ignore
        }
      }

      const filterLockSeqAtStart = isFilter ? detailLockCaptureSeq : 0;
      const endFetchTd = tdMatch ? beginTakeDetailTrack({ id: String(tdMatch[1] || "").trim() }) : null;
      const endFetchFilter = isFilter ? beginFilterTrack() : null;
      const promise = origFetch(input, init);
      if (isFilter || tdMatch) {
        promise
          .then((resp) => {
            if (endFetchTd) endFetchTd(resp?.status || 0, Boolean(resp?.ok));
            if (endFetchFilter) endFetchFilter(resp?.status || 0, Boolean(resp?.ok));
            if (!resp || typeof resp.clone !== "function") return;
            const cloned = resp.clone();
            if (resp.ok) {
              reportApiAuthStatus(200, url);
            }
            if (isFilter && resp.ok) {
              cloned.text().then((txt) => {
                const parsed = parseJsonSafe(txt);
                const list = extractListArray(parsed);
                if (list) {
                  if (
                    isListUrl() &&
                    !hasActiveWonLock() &&
                    (!lastDetailLock || lastDetailLockSeq <= filterLockSeqAtStart)
                  ) {
                    lastDetailLock = null;
                  }
                  lastFilterResponseTemplate = extractFilterResponseTemplate(parsed);
                  rememberFilterItems(list);
                }
                if (isUmumFilterReq && capturedFetchReq && list !== null) {
                  emitToContent("VERDOK_API_FILTER_CAPTURED", {
                    filterReq: capturedFetchReq,
                    apiBase: lastApiBase,
                    filterResponseTemplate: lastFilterResponseTemplate,
                    isSupervisor: isSupervisorFilterUrl(capturedFetchReq.url) || isSupervisorPage(),
                  });
                }
                if (config.enabled && isListUrl() && !hasActiveWonLock() && isUmumFilterReq && list && list.length > 0) {
                  void runDirectLockBatch(list);
                }
              }).catch(() => {});
            } else if (isFilter && !resp.ok) {
              cloned.text().then((txt) => {
                const parsed = parseJsonSafe(txt);
                const msg = String(parsed?.message || parsed?.error || txt).trim().slice(0, 180);
                reportApiAuthStatus(resp.status, url, msg);
              }).catch(() => {
                reportApiAuthStatus(resp.status, url, `HTTP ${resp.status}`);
              });
            } else if (tdMatch && resp.ok) {
              const tdId = String(tdMatch[1] || "").trim();
              if (tdId) {
                cloned.text().then((txt) => {
                  if (!txt) return;
                  const baseMatch = url.match(/^(https?:\/\/[^/]+\/verifikasi\/api\/verifikasi)\//i);
                  captureDetailLockSnapshot({
                    id: tdId,
                    responseText: txt,
                    apiBase: baseMatch ? baseMatch[1] : lastApiBase,
                    bookedAt: Date.now(),
                    mode: config.mode,
                  });
                }).catch(() => {});
              }
            } else if (tdMatch && !resp.ok) {
              const tdId = String(tdMatch[1] || "").trim();
              cloned.text().then((txt) => {
                const parsed = parseJsonSafe(txt);
                const msg = String(parsed?.message || parsed?.error || txt).trim();
                reportApiAuthStatus(resp.status, url, msg);
                const lockedBy = extractLockerName(msg);
                if (lockedBy && tdId) {
                  markRecentlyLocked(tdId);
                  const known = itemById[tdId] || {};
                  emitToContent("VERDOK_API_CARD_LOCKED", {
                    id: tdId,
                    nik: known.nik || "",
                    noRegister: known.noRegister || "",
                    nama: known.nama || "",
                    lockedBy,
                    message: msg,
                  });
                }
              }).catch(() => {});
            }
          })
          .catch((err) => {
            if (endFetchTd) endFetchTd(0, false);
            if (endFetchFilter) endFetchFilter(0, false);
            const errMsg = String(err?.message || err || "Failed to fetch");
            if (err?.name === "AbortError" || /\babort(?:ed)?\b|\bcancel(?:ed|led)?\b/i.test(errMsg)) {
              return;
            }
            reportApiAuthStatus(0, url, errMsg);
          });
      }
      return promise;
    };
  }

  window.addEventListener("message", (ev) => {
    if (ev.source !== window || !ev.data || ev.data.source !== "verdok-content") return;
    if (ev.data.type === "VERDOK_API_PING") {
      emitToContent("VERDOK_API_PONG", {
        hasFilterReq: Boolean(lastFilterReq),
        filterReq: isValidUmumFilterReq(lastFilterReq, isSupervisorPage()) ? { ...lastFilterReq } : null,
        apiBase: lastApiBase,
        filterResponseTemplate: lastFilterResponseTemplate,
        hasAuth: Boolean(getAuthHeader()),
        isSupervisor: isSupervisorPage(),
        batchRunning: Boolean(batchRunning),
        hasWonLock: hasActiveWonLock(),
        ...getInFlightSnapshot(),
        wonLockTarget: hasActiveWonLock()
          ? {
              id: wonLockCache.id,
              nik: wonLockCache.nik,
              noRegister: wonLockCache.noRegister,
              nama: wonLockCache.nama,
              viaDirectLoop: Boolean(wonLockCache.allowCarrierReplay),
              preLocked: Boolean(wonLockCache.preLocked),
              wonAt: wonLockCache.wonAt,
            }
          : null,
      });
      return;
    }
    if (ev.data.type === "VERDOK_API_SYNC_CONFIG") {
      const next = ev.data.config || {};
      const wasEnabled = config.enabled;
      const prevMode = config.mode;
      const prevTargetJabatan = config.targetJabatan || "ALL_S1";
      const nextMode = next.mode === "s1" ? "s1" : "slta";
      const nextTargetJabatan = next.targetJabatan || "ALL_S1";
      const nextIsSupervisor =
        typeof next.isSupervisor === "boolean" ? next.isSupervisor : isSupervisorPage();
      const prevStatusFilter = String(config.statusFilter || "ALL").toUpperCase();
      const nextStatusFilter = String(
        next.statusFilter || (nextIsSupervisor ? "ALL" : "BELUM_VERIFIKASI")
      ).toUpperCase();
      const modeChanged = hasSyncedConfig && prevMode !== nextMode;
      const roleChanged = hasSyncedConfig && Boolean(config.isSupervisor) !== nextIsSupervisor;
      const statusChanged = hasSyncedConfig && prevStatusFilter !== nextStatusFilter;
      const s1TargetChanged =
        hasSyncedConfig && nextMode === "s1" && prevMode === "s1" && prevTargetJabatan !== nextTargetJabatan;
      hasSyncedConfig = true;
      if (modeChanged || s1TargetChanged || roleChanged || statusChanged) {
        cancelActiveBatch();
        lastAllFilterCount = -1;
        lastAllFilterCountAt = 0;
        if (s1TargetChanged || roleChanged || statusChanged) {
          for (const [id, entry] of sharedReprobePool.entries()) {
            if (s1TargetChanged && entry?.mode === "s1") sharedReprobePool.delete(id);
            else if (roleChanged || statusChanged) sharedReprobePool.delete(id);
          }
        }
        if (wonLockCache && !wonLockCache.preLocked) {
          wonLockCache = null;
        }
        if (!next.sharedFilterReq) {
          lastFilterReq = null;
        }
      }
      if (
        next.sharedFilterReq &&
        (modeChanged || s1TargetChanged || roleChanged || statusChanged || !lastFilterReq) &&
        isValidUmumFilterReq(next.sharedFilterReq, nextIsSupervisor)
      ) {
        lastFilterReq = {
          url: String(next.sharedFilterReq.url),
          bodyText: String(next.sharedFilterReq.bodyText),
          contentType: String(next.sharedFilterReq.contentType || "application/json"),
          capturedAt: Date.now(),
        };
      }
      if (next.sharedApiBase) {
        lastApiBase = String(next.sharedApiBase).replace(/\/+$/, "");
      }
      if (
        next.sharedFilterResponseTemplate &&
        (modeChanged || s1TargetChanged || statusChanged || !lastFilterResponseTemplate)
      ) {
        lastFilterResponseTemplate = String(next.sharedFilterResponseTemplate);
      }
      config = {
        enabled: Boolean(next.enabled),
        isSupervisor: nextIsSupervisor,
        statusFilter: nextStatusFilter,
        mode: nextMode,
        targetJabatan: nextTargetJabatan,
        excludeNiks: Array.isArray(next.excludeNiks) ? next.excludeNiks.slice() : [],
        excludeRegs: Array.isArray(next.excludeRegs) ? next.excludeRegs.slice() : [],
        pickOrder: next.pickOrder || "random",
        genderFilter: normalizeGenderFilter(next.genderFilter),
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
        maxExtraWins:
          Number.isFinite(Number(next.maxExtraWins)) && Number(next.maxExtraWins) >= 0
            ? Math.min(499, Math.floor(Number(next.maxExtraWins)))
            : 0,
      };
      if (!config.enabled && (wasEnabled || batchRunning)) {
        cancelActiveBatch();
      }
    } else if (ev.data.type === "VERDOK_API_START_LOOP") {
      if (!isListUrl() || hasActiveWonLock()) return;
      if (!config.enabled) {
        if (ev.data.forceEnable) {
          config.enabled = true;
        } else {
          return;
        }
      }
      if (batchRunning) {
        const isStale = batchLastActivityAt > 0 && Date.now() - batchLastActivityAt >= STALE_BATCH_MS;
        if (isStale || ev.data.forceRestart) {
          cancelActiveBatch();
        } else {
          return;
        }
      }
      if (lastFilterReq && getAuthHeader()) {
        void runDirectLockBatch(null);
      } else {
        emitToContent("VERDOK_API_NEED_FILTER_CAPTURE", {
          hasFilterReq: Boolean(lastFilterReq),
          hasAuth: Boolean(getAuthHeader()),
        });
      }
    } else if (ev.data.type === "VERDOK_API_PRELOCK_RUN") {
      void runBackgroundPreLock(ev.data);
    } else if (ev.data.type === "VERDOK_API_RECLAIM_PREBOOK") {
      void runReclaimPreBookItems(ev.data);
    } else if (ev.data.type === "VERDOK_API_LOOKUP_BY_NIK") {
      void runLookupApplicantsByNik(ev.data);
    } else if (ev.data.type === "VERDOK_API_PRELOCK_CANCEL") {
      cancelActivePreLock(ev.data.requestId || "");
    } else if (ev.data.type === "VERDOK_API_INSTALL_PRELOCK") {
      installPreLockPayload(ev.data.payload);
    } else if (ev.data.type === "VERDOK_API_GET_DETAIL_LOCK") {
      emitToContent("VERDOK_API_DETAIL_LOCK_RESULT", {
        requestId: String(ev.data.requestId || ""),
        snapshot: lastDetailLock || null,
      });
      return;
    } else if (ev.data.type === "VERDOK_API_UNLOCK_ONE") {
      const requestId = String(ev.data.requestId || "");
      const id = String(ev.data.id || "").trim();
      const apiBase = String(ev.data.apiBase || lastApiBase || "").replace(/\/+$/, "");
      const isSup = typeof ev.data.isSupervisor === "boolean" ? ev.data.isSupervisor : isSupervisorPage();
      const authHeader = getAuthHeader();
      if (!id || !authHeader) {
        emitToContent("VERDOK_API_UNLOCK_RESULT", {
          requestId,
          id,
          ok: false,
          error: !id ? "ID kosong" : "Token Authorization belum tersedia.",
        });
        return;
      }
      unlockOne(id, authHeader, undefined, apiBase, TAKE_DETAIL_RACE_TIMEOUT_MS, isSup)
        .then((res) => {
          emitToContent("VERDOK_API_UNLOCK_RESULT", {
            requestId,
            id,
            ok: Boolean(res?.ok),
            status: Number(res?.status) || 0,
            message: String(res?.message || ""),
          });
        })
        .catch((err) => {
          emitToContent("VERDOK_API_UNLOCK_RESULT", {
            requestId,
            id,
            ok: false,
            status: 0,
            message: String(err?.message || err || "Gagal unlock"),
          });
        });
      return;
    } else if (ev.data.type === "VERDOK_API_CANCEL") {
      cancelActiveBatch();
    }
  });

  if (typeof window.addEventListener === "function") {
    window.addEventListener("verdok-prelock-inject", (ev) => {
      installPreLockPayload(ev?.detail || window.__verdokPreLockPayload);
    });
  }
  if (window.__verdokPreLockPayload) {
    installPreLockPayload(window.__verdokPreLockPayload);
  }
})();
