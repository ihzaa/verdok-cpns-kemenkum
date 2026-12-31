/**
 * Content script for SSCASN Verifikator portal (verifikasi-sscasn.bkn.go.id).
 *  - Badges applicant cards on Daftar Pelamar (UMUM vs KHUSUS) using local Excel index.
 *  - Optionally hides KHUSUS cards when user enables the toggle.
 *  - Reads visible text & document URLs on demand.
 *  - Auto-frames embedded PDF viewers on /detail:
 *      * Transkrip / Daftar Nilai -> full single-page fit (#navpanes=0&page=1&view=Fit) + comfortable height.
 *      * Surat Lamaran -> last page scrolled to bottom-right (#navpanes=0&page=999&view=FitH,9999) for meterai & TTD.
 *  - Optionally switches ONLY the Transkrip/Daftar Nilai toggle to Valid when all strict checks pass.
 * NEVER clicks Submit, Simpan, or auto-finalizes verification.
 */

(function () {
  if (typeof window !== "undefined" && window.__verdokContentScriptLoaded) {
    return;
  }
  if (typeof window !== "undefined") {
    window.__verdokContentScriptLoaded = true;
  }
  const VERDOK_INSTANCE_ID = `inst_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const BADGE_CLASS = "verdok-formasi-badge";
  const KTP_HEADING_RE = /KARTU\s+TANDA\s+PENDUDUK/i;
  const KTP_HEADING_EXACT_RE = /^KARTU\s+TANDA\s+PENDUDUK(?:\s*\(KTP\))?$/i;
  const OTHER_ACCORDION_RE =
    /FORMASI\s+DILAMAR|PENDIDIKAN|SERTIFIKAT\s+BAHASA|RIWAYAT\s+PEKERJAAN|PERSYARATAN\s+UMUM|PERSYARATAN\s+KHUSUS/i;
  const DANGEROUS_EXPAND_TEXT_RE =
    /SUBMIT|SIMPAN|TUTUP|VERIFIKASI|KUNCI|EXPAND\s+ALL|COLLAPSE\s+ALL/i;
  const NON_KTP_IMG_RE =
    /(?:^data:image\/svg\+xml|\b(?:spinner|loading|loader|placeholder|no[-_]?image|default[-_]?avatar|pas[-_]?foto|avatar|profile)\b)/i;
  const PDF_VIEWER_PRESETS = {
    transkrip: {
      hash: "#navpanes=0&page=1&view=Fit",
      expandHeight: true,
    },
    surat_lamaran: {
      hash: "#navpanes=0&page=999&view=FitH,9999",
      expandHeight: true,
    },
  };
  let hideKhusus = false;
  let badgeTimer = null;
  let pdfPresetTimer = null;
  let activeDocFetchCount = 0;
  let isBadging = false;
  let badgeVersion = 0;
  let pelamarCacheLoaded = false;
  const pelamarCache = new Map();
  const createdHighlightBlobUrls = new Set();
  const ktpResizeCleanups = new Set();
  const MAG_LENS_ID = "verdok-mag-lens";
  const MAG_DEFAULT_ZOOM = 2.5;
  const MAG_MIN_ZOOM = 1.5;
  const MAG_MAX_ZOOM = 5.0;
  const MAG_CACHE_MAX = 8;
  const MAG_RENDER_DPI = 180;
  const MAG_FETCH_TIMEOUT_MS = 20000;
  const MAG_RENDER_TIMEOUT_MS = 25000;
  const magnifierRenderCache = new Map();
  const magnifierInFlight = new Map();
  const viewerAnnotatedBase64 = new WeakMap();
  const magnifierStates = new WeakMap();
  let autoPdfMagnifierEnabled = true;
  const SLTA_SBS_OVERLAY_ID = "verdok-sbs-overlay";
  let sltaSideBySideEnabled = false;
  const ACTION_SHORTCUTS_STORAGE_KEY = "actionShortcuts";
  const ACTION_SHORTCUT_DEFAULTS = {
    toggleTranskrip: "1",
    toggleLamaran: "2",
    inspectTranskrip: "z",
    inspectLamaran: "x",
    submitVerifikasi: "s",
    confirmSetuju: "f",
    recheck: " ",
    exitOverlay: "escape",
    unlockVerifikasi: "escape",
  };
  let actionShortcuts = { ...ACTION_SHORTCUT_DEFAULTS };
  const SUP_ACTION_SHORTCUTS_STORAGE_KEY = "supActionShortcuts";
  const SUP_ACTION_SHORTCUT_DEFAULTS = {
    recheck: " ",
    fillNote: "1",
    inspectTranskrip: "z",
    inspectLamaran: "x",
    approveSetuju: "s",
    requestKoreksi: "k",
    confirmAction: "f",
    exitOverlay: "escape",
    unlockSupervisi: "escape",
  };
  let supActionShortcuts = { ...SUP_ACTION_SHORTCUT_DEFAULTS };

  function sanitizeSupActionShortcuts(raw) {
    const out = { ...SUP_ACTION_SHORTCUT_DEFAULTS };
    if (!raw || typeof raw !== "object") return out;
    for (const k of Object.keys(SUP_ACTION_SHORTCUT_DEFAULTS)) {
      if (Object.prototype.hasOwnProperty.call(raw, k) && typeof raw[k] === "string") {
        out[k] = normalizeShortcutKey(raw[k]);
      }
    }
    return out;
  }

  function applySupActionShortcuts(nextRaw) {
    supActionShortcuts = sanitizeSupActionShortcuts(nextRaw);
    syncActionShortcutLabels();
    return { ok: true, shortcuts: { ...supActionShortcuts } };
  }

  function normalizeShortcutKey(raw) {
    if (typeof raw !== "string") return "";
    if (raw === " ") return " ";
    const trimmed = raw.trim().toLowerCase();
    if (!trimmed) return "";
    if (trimmed === "space" || trimmed === "spacebar" || trimmed === "spasi") return " ";
    if (trimmed === "esc") return "escape";
    return trimmed;
  }

  function sanitizeActionShortcuts(raw) {
    const out = { ...ACTION_SHORTCUT_DEFAULTS };
    if (!raw || typeof raw !== "object") return out;
    for (const k of Object.keys(ACTION_SHORTCUT_DEFAULTS)) {
      if (Object.prototype.hasOwnProperty.call(raw, k) && typeof raw[k] === "string") {
        out[k] = normalizeShortcutKey(raw[k]);
      }
    }
    return out;
  }

  function formatShortcutKeyLabel(key) {
    const norm = normalizeShortcutKey(key);
    if (!norm) return "";
    if (norm === " ") return "Space";
    if (norm === "escape") return "Esc";
    if (norm === "enter") return "Enter";
    if (norm === "backspace") return "Backspace";
    if (norm === "delete") return "Del";
    if (norm === "tab") return "Tab";
    if (norm === "arrowup") return "↑";
    if (norm === "arrowdown") return "↓";
    if (norm === "arrowleft") return "←";
    if (norm === "arrowright") return "→";
    if (norm.length === 1 || /^f\d+$/i.test(norm)) return norm.toUpperCase();
    return norm.charAt(0).toUpperCase() + norm.slice(1);
  }

  function syncActionShortcutLabels() {
    const fiCard = document.getElementById?.(FLOATING_INSPECTOR_ID);
    const recheckBtn = fiCard?.querySelector?.('[data-verdok-fi-action="recheck"]');
    if (recheckBtn) {
      const lbl = formatShortcutKeyLabel(actionShortcuts.recheck);
      recheckBtn.title = lbl
        ? `Cek ulang & arsir ulang dokumen peserta ini (Mode Cepat • Shortcut: ${lbl})`
        : "Cek ulang & arsir ulang dokumen peserta ini (Mode Cepat)";
    }
    if (fiCard) {
      for (const [kind, field] of [
        ["transkrip", "inspectTranskrip"],
        ["surat_lamaran", "inspectLamaran"],
      ]) {
        const lbl = formatShortcutKeyLabel(actionShortcuts[field]);
        const pill = fiCard.querySelector?.(`[data-verdok-fi-doc="${kind}"]`);
        if (pill) {
          const docLabel = getInspectorDocLabel(kind, floatingInspectorState.jenjang);
          pill.title = lbl
            ? `Lihat rincian ${docLabel} (Shortcut: ${lbl})`
            : `Lihat rincian ${docLabel}`;
        }
        const keyEl = fiCard.querySelector?.(`[data-verdok-fi-doc-key="${kind}"]`);
        if (keyEl) {
          keyEl.textContent = lbl;
          if (lbl) keyEl.classList?.remove?.("is-hidden");
          else keyEl.classList?.add?.("is-hidden");
        }
      }
    }
    const overlay = document.getElementById?.(SLTA_SBS_OVERLAY_ID);
    if (!overlay) return;
    for (const [kind, field, titleText] of [
      ["transkrip", "toggleTranskrip", "Transkrip / Daftar Nilai"],
      ["surat_lamaran", "toggleLamaran", "Surat Lamaran & Pernyataan"],
    ]) {
      const lbl = formatShortcutKeyLabel(actionShortcuts[field]);
      const sw = overlay.querySelector?.(`[data-verdok-sbs-switch="${kind}"]`);
      if (sw) {
        sw.setAttribute(
          "title",
          lbl
            ? `Switch Valid / Tidak Valid untuk ${titleText} (Shortcut: ${lbl})`
            : `Switch Valid / Tidak Valid untuk ${titleText}`
        );
      }
      const keyEl = overlay.querySelector?.(`[data-verdok-sbs-switch-key="${kind}"]`);
      if (keyEl) {
        keyEl.textContent = lbl;
        if (lbl) keyEl.classList?.remove?.("is-hidden");
        else keyEl.classList?.add?.("is-hidden");
      }
    }
    const draftBtn = overlay.querySelector?.('[data-verdok-sbs-draft="1"]');
    const submitBtn = overlay.querySelector?.('[data-verdok-sbs-submit="1"]');
    if (isSupervisorPageUrl()) {
      if (draftBtn) {
        const kLbl = formatShortcutKeyLabel(supActionShortcuts.requestKoreksi);
        draftBtn.setAttribute("title", kLbl ? `Verifikasi Ulang / Koreksi (Shortcut: ${kLbl})` : "Verifikasi Ulang / Koreksi");
        draftBtn.textContent = kLbl ? `KOREKSI (${kLbl})` : "KOREKSI";
      }
      if (submitBtn) {
        const sLbl = formatShortcutKeyLabel(supActionShortcuts.approveSetuju);
        submitBtn.setAttribute("title", sLbl ? `Setuju Supervisi (Shortcut: ${sLbl})` : "Setuju Supervisi");
        submitBtn.textContent = sLbl ? `SETUJU (${sLbl})` : "SETUJU";
      }
    } else {
      if (draftBtn) {
        draftBtn.setAttribute("title", "Simpan Draf Verifikasi");
        draftBtn.textContent = "Simpan Draf";
      }
      if (submitBtn) {
        const lbl = formatShortcutKeyLabel(actionShortcuts.submitVerifikasi);
        submitBtn.setAttribute("title", lbl ? `Submit Verifikasi (Shortcut: ${lbl})` : "Submit Verifikasi");
        submitBtn.textContent = lbl ? `Submit Verifikasi (${lbl})` : "Submit Verifikasi";
      }
    }
    const exitBtn = overlay.querySelector?.('[data-verdok-sbs-exit="1"]');
    if (exitBtn) {
      const lbl = formatShortcutKeyLabel(actionShortcuts.exitOverlay);
      exitBtn.setAttribute("title", lbl ? `Kembali ke Halaman Asli (Shortcut: ${lbl})` : "Kembali ke Halaman Asli");
      exitBtn.textContent = lbl ? `↺ Halaman Asli (${lbl})` : "↺ Halaman Asli";
    }
  }

  function applyActionShortcuts(nextRaw) {
    actionShortcuts = sanitizeActionShortcuts(nextRaw);
    syncActionShortcutLabels();
    return { ok: true, shortcuts: { ...actionShortcuts } };
  }
  let sbsSyncTimer = null;
  let sbsSyncDueAt = 0;
  let sbsAutoOpenTimer = null;
  let sbsDismissedApplicantKey = "";
  let sbsLastApplicantKey = "";
  const sbsAutoOpenedKeys = new Set();
  const sbsPaneOverrideHash = { transkrip: "", surat_lamaran: "" };
  const sbsMatSelectOptionsCache = new Map();
  const sbsAutoLoadedOptionKeys = new Set();
  const sbsLoadingOptionsKinds = new Set();
  let sbsAutoSelectingTmsCount = 0;
  const sbsRecentToastAt = new Map();
  let sbsSuppressEscapeUntil = 0;
  let sbsKeyListenerAttached = false;
  let sbsChangeListenerAttached = false;
  let sbsSavedBodyOverflow = null;
  let sbsLoadSeqCounter = 0;
  const activeMagnifierViewers = new Set();
  let activeMagnifierViewer = null;
  let magnifierKeyListenerAttached = false;
  let viewerLoadSeqCounter = 0;
  const handledListErrorEls = new WeakMap();
  let lastHandledListErrorSig = "";
  let lastHandledListErrorAt = 0;
  let bodyFallbackSuppressedSig = "";
  let bodyFallbackSuppressedUntil = 0;
  let refreshSeqCounter = 0;
  let refreshTrack = null; // { seq, clickedAt, sawLoading, settled, settledAt }
  const REFRESH_PENDING_MAX_MS = 1500;
  const FAST_CLAIM_CLICK_GUARD_MS = 1050;
  let fastClaimConfig = {
    enabled: false,
    mode: "slta",
    targetJabatan: "ALL_S1",
    statusFilter: "BELUM_VERIFIKASI",
    excludeNiks: [],
    excludeRegs: [],
    previousNiks: [],
    emptyState: false,
    pickOrder: "top",
    rapidBurst: false,
    armedAt: 0,
  };
  let fastClaimClickGuardUntil = 0;
  let pendingAutoClaimResult = null;
  let fastRoamConfig = {
    enabled: false,
    mode: "slta",
    targetJabatan: "ALL_S1",
    statusFilter: "BELUM_VERIFIKASI",
    excludeNiks: [],
    excludeRegs: [],
    persistentExcludeNiks: [],
    allowAutoRefresh: true,
    pickOrder: "top",
    rapidBurst: false,
    lastClickedNik: "",
  };
  const RAPID_BURST_STEP_MS = 85;
  const RAPID_BURST_SETTLE_MS = 280;
  let rapidBurstTimer = null;
  let rapidBurstActive = false;
  let rapidBurstRunId = 0;
  let apiDirectConfig = {
    enabled: false,
    mode: "slta",
    targetJabatan: "ALL_S1",
    statusFilter: "BELUM_VERIFIKASI",
    excludeNiks: [],
    excludeRegs: [],
    pickOrder: "random",
    genderFilter: "auto",
    rapidBurst: true,
    allowAutoRefresh: true,
    maxExtraWins: 0,
  };
  let apiDirectBatchInFlight = false;
  let apiDirectBatchStartedAt = 0;
  let apiDirectStartLoopAt = 0;
  let apiDirectStartLoopWaitSince = 0;
  let apiHookPongAt = 0;
  let apiHookPingSentAt = 0;
  let apiHookFirstPingAt = 0;
  const API_DIRECT_BATCH_MAX_MS = 22000;
  const API_PRELOCK_WON_TTL_MS = 90000;
  const DETAIL_NAV_GRACE_DEFAULT_MS = 12000;
  const NETWORK_INFLIGHT_STALE_MS = 25000;
  const PRELOCK_RELAY_TIMEOUT_MS = 40000;
  let takeDetailInFlightCount = 0;
  let takeDetailInFlightSince = 0;
  let detailNavGraceUntil = 0;
  let filterInFlightCount = 0;
  let filterInFlightSince = 0;
  let apiDirectStatusText = "";
  let apiDirectWonTarget = null;
  let apiDirectWonRetryTimer = null;
  let lastCapturedSltaFilter = null;
  let lastCapturedS1Filter = null;
  let lastStateMode = "slta";
  let lastStateS1Target = "ALL_S1";
  let lastStateStatusFilter = "BELUM_VERIFIKASI";
  const pendingPreLockResolvers = new Map();
  let preLockReqSeq = 0;
  const pendingReclaimResolvers = new Map();
  const pendingUnlockResolvers = new Map();
  const pendingNikLookupResolvers = new Map();
  let unlockReqSeq = 0;
  let reclaimReqSeq = 0;
  let nikLookupReqSeq = 0;
  let lastDetailLockSnapshot = null;
  const pendingDetailLockResolvers = new Map();
  let detailLockReqSeq = 0;
  const LOCK_BADGE_CLASS = "verdok-lock-badge";
  const LOCKED_CARD_TTL_MS = 5 * 60 * 1000;
  const lockedCardInfoByKey = new Map(); // nik or noRegister -> { lockedBy, message, at }
  let fastRoamEventSeq = 0;
  let pendingFastRoamEvents = [];
  const AGE_GUARD_BANNER_ID = "verdok-age-guard-banner";
  const AGE_GUARD_MODAL_ID = "verdok-age-guard-modal";
  const AGE_CUTOFF = { year: 2026, month: 11, day: 27 };
  const AGE_LIMITS = {
    SLTA: { minYears: 18, maxYears: 28, minDob: "1998-11-27", maxDob: "2008-11-27", tmsId: "3q" },
    "D-III": { minYears: 18, maxYears: 30, minDob: "1996-11-27", maxDob: "2008-11-27", tmsId: "3r" },
    "D-IV": { minYears: 18, maxYears: 35, minDob: "1991-11-27", maxDob: "2008-11-27", tmsId: "3s" },
    "S-1": { minYears: 18, maxYears: 35, minDob: "1991-11-27", maxDob: "2008-11-27", tmsId: "3s" },
    "S-2": { minYears: 18, maxYears: 35, minDob: "1991-11-27", maxDob: "2008-11-27", tmsId: "3s" },
  };
  let ageGuardOcrContext = null;
  let tmsGuardContext = null;
  const ageGuardBypassKeys = new Set();
  let ageGuardTimer = null;
  let lastAgeGuardApplicantKey = "";
  const TMS_CARD_LABELS = {
    transkrip: "Transkrip / Daftar Nilai",
    surat_lamaran: "Surat Lamaran & Pernyataan",
    akreditasi: "Akreditasi PT / Prodi",
    disabilitas: "Surat Keterangan Disabilitas",
    oap: "Dokumen OAP (Suket OAP / Akta)",
    other: "Dokumen Terkait",
  };
  const DETAIL_CLOSE_PENDING_TTL_MS = 60000;
  const DETAIL_SUBMIT_PENDING_TTL_MS = 120000;
  const DAILY_COUNTER_STORAGE_KEY = "dailyProcessedCounter";
  const DAILY_COUNTER_MAX_ITEMS = 2000;
  const PENDING_DETAIL_SUBMIT_KEY = "verdokPendingDetailSubmit";
  const SUP_DAILY_COUNTER_STORAGE_KEY = "dailySupProcessedCounter";
  const PENDING_SUP_SUBMIT_SESSION_KEY = "__verdokPendingSupSubmit";
  const SUP_SUBMIT_PENDING_TTL_MS = 120000;
  const SUP_MODAL_SUBMIT_GRACE_MS = 1800;
  const SUP_SETUJU_LABEL_RE = /\bSETUJU\b/i;
  const SUP_SETUJU_DENY_RE = /\b(?:tidak|belum|sudah|riwayat|status|batal)\s+setuju\b/i;
  const SUP_KOREKSI_LABEL_RE = /\b(?:VERIFIKASI\s+ULANG|KOREKSI)\b/i;
  const SUP_CANCEL_LABEL_RE =
    /^(?:batal|tidak|cancel|no|tutup|close|kembali|tolak)(?:\b|$)/i;
  const SUP_CONFIRM_SUBMIT_LABEL_RE =
    /\b(?:ya|iya|yakin|yes|ok|oke|submit|kirim|konfirm|konfirmasi|lanjut|lanjutkan|simpan|setuju|setujui|selesai|koreksi|verifikasi\s+ulang)\b/i;
  const CONFIRM_SUBMIT_LABEL_RE =
    /\b(?:ya|iya|yakin|yes|ok|oke|submit|kirim|konfirmasi|lanjut|lanjutkan|simpan|setuju|selesai)\b/i;
  const CANCEL_SUBMIT_LABEL_RE =
    /^(?:batal|tidak|cancel|no|tutup|close|kembali)(?:\b|$)/i;
  let lastDetailIdentity = null;
  let pendingDetailClose = null;
  let pendingDetailSubmit = null;
  let pendingSubmitReconciling = false;
  let pendingSupSubmit = null;
  let supModalSubmitTimer = null;
  const FLOATING_INSPECTOR_ID = "verdok-pdf-inspector";
  const FLOATING_INSPECTOR_POS_KEY = "verdok_floating_inspector_pos";
  const floatingInspectorState = {
    applicantKey: "",
    applicantNama: "",
    applicantTglLahir: "",
    applicantTglLahirIjazah: "",
    jabatan: "",
    jenisFormasi: "",
    lokasiFormasi: "",
    prodi: "",
    perguruanTinggi: "",
    ipk: "",
    ipkOcrFound: "",
    tglLulus: "",
    tglLulusOcr: "",
    tahunLulus: "",
    akredRanges: [],
    akredValidity: "",
    akredGrades: [],
    akredPtnMs: false,
    akredSourceTag: "",
    akredChecked: false,
    akredLookupUsed: false,
    akredLookupStatus: "",
    akredLookupMs: false,
    akredLookupSource: "",
    akredLookupKodePt: "",
    akredLookupMatchedPt: "",
    akredLookupMatchedProdi: "",
    akredLookupPtRows: [],
    akredLookupProdiRows: [],
    akredLookupLinks: [],
    akredLookupBusy: false,
    akredLookupError: "",
    akredLookupAutoKey: "",
    domS1Scraped: false,
    prodiOcrFound: "",
    prodiOcrChecked: false,
    manualProdiInput: "",
    manualProdiCheck: null,
    manualProdiBusy: false,
    manualProdiError: "",
    jenjang: "",
    formasi: "Umum",
    verifInfo: null,
    verifikatorStatus: "",
    verifikatorNama: "",
    verifikatorWaktu: "",
    verifikatorAlasan: "",
    verifikatorDocReasons: [],
    alasanSupervisi: "",
    supervisiConclusion: null,
    biodataFindings: [],
    docs: {}, // docKind -> { docKind, docType, findings: [...] }
    tmsTemplates: [],
    activeDocKind: "transkrip",
    activeTab: "rincian", // "rincian" | "template"
    searchQuery: "",
    showAllTemplates: false,
    collapsedGroups: { TMS: false, WARN: false, OK: true },
    minimized: false,
    dismissed: false,
    pos: null, // { left, top }
    toastText: "",
    toastWarn: false,
    toastTimer: null,
    recheckBusy: false,
    recheckTimer: null,
  };

  function isDetailPageUrl(url = window.location?.href || "") {
    return /\/detail(?:[/?#]|$)/i.test(String(url || ""));
  }

  function isSupervisorPageUrl(url = window.location?.href || "") {
    return /\/(?:supervisor|supervisi)(?:[/?#]|$)/i.test(String(url || ""));
  }

  function isSupervisorListUrl(url = window.location?.href || "") {
    const s = String(url || "");
    return !isDetailPageUrl(s) && /\/portal\/verification\/supervisor\/[^/?#]+\/?(?:[?#].*)?$/i.test(s);
  }

  function isListPageUrl(url = window.location?.href || "") {
    return !isDetailPageUrl(url) && /\/portal\/verification\/verifikator\/[^/?#]+\/?(?:[?#].*)?$/i.test(String(url || ""));
  }

  function persistPendingDetailClose(entry) {
    try {
      if (entry) {
        chrome?.storage?.local?.set?.({ verdokPendingDetailClose: entry });
      } else {
        chrome?.storage?.local?.remove?.("verdokPendingDetailClose");
      }
    } catch {
      // ignore storage errors in restricted contexts/tests
    }
  }

  function getDailyCounterDateKeyLocal(dateObj = new Date()) {
    const d = dateObj instanceof Date && !Number.isNaN(dateObj.getTime()) ? dateObj : new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function buildDailySubmitKey(entry = {}) {
    const cleanKey = String(entry.applicantKey || "").trim();
    if (cleanKey) return cleanKey;
    const cleanNik = String(entry.nik || "").trim();
    if (cleanNik) return cleanNik;
    const cleanReg = String(entry.noRegister || "").trim();
    if (cleanReg) return `reg:${cleanReg}`;
    const cleanNama = String(entry.nama || "").replace(/\s+/g, " ").trim().toLowerCase();
    if (cleanNama) return `nama:${cleanNama}`;
    return "";
  }

  function inferApplicantModeFromPage() {
    const text = String(document.body?.innerText || "");
    if (/PENGADMINISTRASI\s+PERKANTORAN/i.test(text)) return "slta";
    if (
      /Analis\s+Hukum\s+Ahli\s+Pertama|Perancang\s+Peraturan\s+Perundang[\-\s]*undangan\s+Ahli\s+Pertama|Penyuluh\s+Hukum\s+Ahli\s+Pertama|Pemeriksa\s+Merek\s+Ahli\s+Pertama|Analis\s+Kekayaan\s+Intelektual\s+Ahli\s+Pertama|Pemeriksa\s+Paten\s+Ahli\s+Pertama|Pemeriksa\s+Desain\s+Industri\s+Ahli\s+Pertama|Penerjemah\s+Ahli\s+Pertama|Pranata\s+Komputer\s+Ahli\s+Pertama|Penata\s+Kelola\s+Informatika\s+(?:SPBE|Sistem\s+Pemerintahan\s+Berbasis\s+Elektronik(?:\s*\(\s*SPBE\s*\))?)\s+Ahli\s+Pertama|Penelaah\s+Teknis\s+Kebijakan/i.test(
        text
      )
    ) {
      return "s1";
    }
    return "slta";
  }

  function persistPendingDetailSubmit(entry) {
    try {
      if (entry) {
        chrome?.storage?.local?.set?.({ [PENDING_DETAIL_SUBMIT_KEY]: entry });
      } else {
        chrome?.storage?.local?.remove?.(PENDING_DETAIL_SUBMIT_KEY);
      }
    } catch {
      // ignore storage errors in restricted contexts/tests
    }
  }

  function clearPendingDetailSubmit() {
    if (!pendingDetailSubmit) return;
    pendingDetailSubmit = null;
    persistPendingDetailSubmit(null);
  }

  function commitDailySubmitEntry(entry, now = new Date()) {
    if (!entry || typeof entry !== "object") return false;
    const key = buildDailySubmitKey(entry);
    if (!key) return false;
    const status = entry.status === "TMS" ? "TMS" : "MS";
    const mode = entry.mode === "s1" ? "s1" : "slta";
    const payload = { ...entry, status, mode };
    try {
      if (typeof chrome?.runtime?.sendMessage === "function") {
        Promise.resolve(
          chrome.runtime.sendMessage({
            type: "VERDOK_DAILY_SUBMIT_COMMIT",
            entry: payload,
          })
        ).catch(() => {
          commitDailySubmitEntryDirect(payload, now);
        });
        return true;
      }
    } catch {
      // fall through to direct storage write
    }
    return commitDailySubmitEntryDirect(payload, now);
  }

  function commitDailySubmitEntryDirect(entry, now = new Date()) {
    if (!entry || typeof entry !== "object") return false;
    const key = buildDailySubmitKey(entry);
    if (!key) return false;
    const status = entry.status === "TMS" ? "TMS" : "MS";
    const mode = entry.mode === "s1" ? "s1" : "slta";
    const today = getDailyCounterDateKeyLocal(now);
    const ts = now instanceof Date ? now.getTime() : Date.now();
    try {
      chrome?.storage?.local?.get?.([DAILY_COUNTER_STORAGE_KEY], (res) => {
        const raw = res?.[DAILY_COUNTER_STORAGE_KEY];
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
        if (keys.length > DAILY_COUNTER_MAX_ITEMS) {
          const sorted = keys.sort((a, b) => Number(items[a]?.at || 0) - Number(items[b]?.at || 0));
          const removeCount = sorted.length - DAILY_COUNTER_MAX_ITEMS;
          for (let i = 0; i < removeCount; i += 1) {
            delete items[sorted[i]];
          }
        }
        chrome?.storage?.local?.set?.({
          [DAILY_COUNTER_STORAGE_KEY]: { date: today, items, yesterday },
        });
      });
      return true;
    } catch {
      return false;
    }
  }

  function reconcilePendingDetailSubmitFromStorage() {
    if (pendingSubmitReconciling || !isListPageUrl()) return;
    try {
      if (typeof chrome?.storage?.local?.get !== "function") return;
      pendingSubmitReconciling = true;
      chrome.storage.local.get([PENDING_DETAIL_SUBMIT_KEY], (res) => {
        pendingSubmitReconciling = false;
        const stored = res?.[PENDING_DETAIL_SUBMIT_KEY];
        if (!stored || typeof stored !== "object") return;
        const isFresh = Date.now() - Number(stored.clickedAt || 0) <= DETAIL_SUBMIT_PENDING_TTL_MS;
        persistPendingDetailSubmit(null);
        if (isFresh) {
          commitDailySubmitEntry(stored);
        }
      });
    } catch {
      pendingSubmitReconciling = false;
    }
  }

  function commitPendingDetailSubmitIfActive() {
    if (!pendingDetailSubmit) return false;
    const entry = pendingDetailSubmit;
    const isFresh = Date.now() - Number(entry.clickedAt || 0) <= DETAIL_SUBMIT_PENDING_TTL_MS;
    pendingDetailSubmit = null;
    persistPendingDetailSubmit(null);
    if (!isFresh) return false;
    return commitDailySubmitEntry(entry);
  }

  function clearSupModalSubmitTimer() {
    if (supModalSubmitTimer !== null) {
      clearTimeout(supModalSubmitTimer);
      supModalSubmitTimer = null;
    }
  }

  function readPendingSupSubmitSession() {
    try {
      const raw = window?.sessionStorage?.getItem?.(PENDING_SUP_SUBMIT_SESSION_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch {
      return null;
    }
  }

  function writePendingSupSubmitSession(entry) {
    try {
      if (entry) {
        window?.sessionStorage?.setItem?.(PENDING_SUP_SUBMIT_SESSION_KEY, JSON.stringify(entry));
      } else {
        window?.sessionStorage?.removeItem?.(PENDING_SUP_SUBMIT_SESSION_KEY);
      }
    } catch {
      // ignore sessionStorage errors in restricted contexts/tests
    }
  }

  function clearPendingSupSubmit() {
    clearSupModalSubmitTimer();
    pendingSupSubmit = null;
    writePendingSupSubmitSession(null);
  }

  function inferSupervisorApplicantMode() {
    const fj = String(floatingInspectorState?.jenjang || "").trim().toUpperCase();
    if (fj === "S-1" || fj === "S1" || fj === "D-IV" || fj === "D4") return "s1";
    if (fj === "SLTA" || fj === "SMA" || fj === "SMK") return "slta";
    return inferApplicantModeFromPage();
  }

  function extractSupervisorVerifStatus() {
    const st = String(floatingInspectorState?.verifikatorStatus || "").trim().toUpperCase();
    if (st === "MS" || st === "TMS") return st;
    const text = String(document.body?.innerText || "");
    if (/SELESAI\s*[-–—]\s*TMS\b/i.test(text)) return "TMS";
    if (/SELESAI\s*[-–—]\s*MS\b/i.test(text)) return "MS";
    return "";
  }

  function extractSupervisorIdentity() {
    const extracted = extractQuickDetailIdentity();
    if (buildDailySubmitKey(extracted)) return extracted;
    const bodyText = String(document.body?.innerText || "");
    if (
      lastDetailIdentity &&
      lastDetailIdentity.applicantKey &&
      bodyText.includes(lastDetailIdentity.applicantKey)
    ) {
      return { ...lastDetailIdentity };
    }
    const fiKey = String(floatingInspectorState?.applicantKey || "").trim();
    const fiNama = String(floatingInspectorState?.applicantNama || "").trim();
    if (fiKey && bodyText.includes(fiKey)) {
      return {
        nik: /^\d{16}$/.test(fiKey) ? fiKey : "",
        noRegister: !/^\d{16}$/.test(fiKey) ? fiKey : "",
        nama: fiNama,
        applicantKey: fiKey,
      };
    }
    return extracted;
  }

  function commitSupDailySubmitEntryDirect(entry, now = new Date()) {
    if (!entry || typeof entry !== "object") return false;
    const key = buildDailySubmitKey(entry);
    const rawStatus = String(entry.status || "").trim().toUpperCase();
    if (!key || (rawStatus !== "SETUJU" && rawStatus !== "KOREKSI")) return false;
    const mode = entry.mode === "s1" ? "s1" : "slta";
    const rawVerif = String(entry.verifStatus || "").trim().toUpperCase();
    const verifStatus = rawVerif === "MS" || rawVerif === "TMS" ? rawVerif : "";
    const today = getDailyCounterDateKeyLocal(now);
    const ts = now instanceof Date ? now.getTime() : Date.now();
    try {
      chrome?.storage?.local?.get?.([SUP_DAILY_COUNTER_STORAGE_KEY], (res) => {
        const raw = res?.[SUP_DAILY_COUNTER_STORAGE_KEY];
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
          status: rawStatus,
          mode,
          ...(finalVerif ? { verifStatus: finalVerif } : {}),
          at: ts,
          source: "submit",
        };
        const keys = Object.keys(items);
        if (keys.length > DAILY_COUNTER_MAX_ITEMS) {
          const sorted = keys.sort((a, b) => Number(items[a]?.at || 0) - Number(items[b]?.at || 0));
          const removeCount = sorted.length - DAILY_COUNTER_MAX_ITEMS;
          for (let i = 0; i < removeCount; i += 1) {
            delete items[sorted[i]];
          }
        }
        chrome?.storage?.local?.set?.({
          [SUP_DAILY_COUNTER_STORAGE_KEY]: { date: today, items, yesterday },
        });
      });
      return true;
    } catch {
      return false;
    }
  }

  function commitSupDailySubmitEntry(entry, now = new Date()) {
    if (!entry || typeof entry !== "object") return false;
    const key = buildDailySubmitKey(entry);
    const rawStatus = String(entry.status || "").trim().toUpperCase();
    if (!key || (rawStatus !== "SETUJU" && rawStatus !== "KOREKSI")) return false;
    const mode = entry.mode === "s1" ? "s1" : "slta";
    const rawVerif = String(entry.verifStatus || "").trim().toUpperCase();
    const verifStatus = rawVerif === "MS" || rawVerif === "TMS" ? rawVerif : "";
    const payload = { ...entry, status: rawStatus, mode, verifStatus };
    try {
      if (typeof chrome?.runtime?.sendMessage === "function") {
        Promise.resolve(
          chrome.runtime.sendMessage({
            type: "VERDOK_SUP_DAILY_SUBMIT_COMMIT",
            entry: payload,
          })
        )
          .then((resp) => {
            if (!resp || resp.ok !== true) {
              commitSupDailySubmitEntryDirect(payload, now);
            }
          })
          .catch(() => {
            commitSupDailySubmitEntryDirect(payload, now);
          });
        return true;
      }
    } catch {
      // fall through to direct storage write
    }
    return commitSupDailySubmitEntryDirect(payload, now);
  }

  function commitPendingSupSubmitIfActive() {
    const entry = pendingSupSubmit || readPendingSupSubmitSession();
    if (!entry) return false;
    clearPendingSupSubmit();
    const isFresh = Date.now() - Number(entry.clickedAt || 0) <= SUP_SUBMIT_PENDING_TTL_MS;
    if (!isFresh) return false;
    return commitSupDailySubmitEntry(entry);
  }

  function reconcilePendingSupSubmitFromSession() {
    if (!isSupervisorListUrl()) return false;
    const stored = pendingSupSubmit || readPendingSupSubmitSession();
    if (!stored || typeof stored !== "object") return false;
    clearPendingSupSubmit();
    const isFresh = Date.now() - Number(stored.clickedAt || 0) <= SUP_SUBMIT_PENDING_TTL_MS;
    if (!isFresh) return false;
    const canCommit =
      stored.confirmed === true ||
      stored.stage === "awaiting_confirm" ||
      stored.stage === "modal_submitted";
    if (!canCommit) return false;
    return commitSupDailySubmitEntry(stored);
  }

  function getSupDialogVisibleEditableTextarea(dialog) {
    if (!dialog || typeof dialog.querySelectorAll !== "function") return null;
    const tas = Array.from(dialog.querySelectorAll("textarea") || []);
    for (const ta of tas) {
      if (!ta || ta.disabled || ta.readOnly) continue;
      if (ta.hidden || ta.hasAttribute?.("hidden") || ta.getAttribute?.("aria-hidden") === "true") continue;
      if (ta.style?.display === "none" || ta.style?.visibility === "hidden") continue;
      if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
        try {
          const cs = window.getComputedStyle(ta);
          if (cs && (cs.display === "none" || cs.visibility === "hidden")) continue;
        } catch {
          // ignore
        }
      }
      return ta;
    }
    return null;
  }

  function findVisibleSupervisorDialogs() {
    if (typeof document?.querySelectorAll !== "function") return [];
    const seen = new Set();
    const raw = Array.from(
      document.querySelectorAll(
        '[role="dialog"], [role="alertdialog"], .modal.show, .mat-dialog-container, .mat-mdc-dialog-container, .swal2-popup, .swal-modal, .p-dialog, .p-confirmdialog, .cdk-overlay-pane'
      ) || []
    );
    return raw.filter((el) => {
      if (!el || seen.has(el)) return false;
      seen.add(el);
      if (isInsideVerdokOverlayOrUi(el)) return false;
      const id = String(el.id || "");
      const cls = String(el.className || "");
      if (id.startsWith("verdok") || cls.includes("verdok-")) return false;
      if (
        cls.includes("mat-select-panel") ||
        cls.includes("mat-mdc-select-panel") ||
        el.getAttribute?.("role") === "listbox" ||
        el.querySelector?.('.mat-select-panel, .mat-mdc-select-panel, [role="listbox"]')
      ) {
        return false;
      }
      if (
        cls.includes("cdk-overlay-pane") &&
        el.querySelector?.(
          ".mat-tooltip, .mat-mdc-tooltip, .mat-snack-bar-container, .mat-mdc-snack-bar-container"
        ) &&
        !el.querySelector?.(
          '.mat-dialog-container, .mat-mdc-dialog-container, [role="dialog"], [role="alertdialog"]'
        )
      ) {
        return false;
      }
      if (!isElementVisibleForAction(el)) return false;
      if (hasViewerMediaInside(el)) return false;
      return true;
    });
  }

  function scheduleSupModalSubmitCheck() {
    clearSupModalSubmitTimer();
    supModalSubmitTimer = setTimeout(() => {
      supModalSubmitTimer = null;
      const active = pendingSupSubmit || readPendingSupSubmitSession();
      if (!active || active.stage !== "modal_submitted") return;
      if (Date.now() - Number(active.clickedAt || 0) > SUP_SUBMIT_PENDING_TTL_MS) {
        clearPendingSupSubmit();
        return;
      }
      if (isSupervisorListUrl()) {
        reconcilePendingSupSubmitFromSession();
        return;
      }
      const openDialogs = findVisibleSupervisorDialogs();
      if (openDialogs.some((d) => Boolean(getSupDialogVisibleEditableTextarea(d)))) {
        pendingSupSubmit = { ...active, stage: "modal_open", clickedAt: Date.now() };
        writePendingSupSubmitSession(pendingSupSubmit);
        return;
      }
      if (openDialogs.length > 0) {
        return;
      }
      commitPendingSupSubmitIfActive();
    }, SUP_MODAL_SUBMIT_GRACE_MS);
  }

  function handleSupervisorSubmitInteraction(actionBtn, rawLabel, evt = null) {
    if (!actionBtn || !isSupervisorPageUrl() || !isDetailPageUrl()) return;
    if (isInsideVerdokOverlayOrUi(actionBtn)) return;

    const activeDialog = findEnclosingConfirmDialog(actionBtn);
    if (activeDialog && !hasViewerMediaInside(activeDialog)) {
      const current = pendingSupSubmit || readPendingSupSubmitSession();
      if (
        !current ||
        Date.now() - Number(current.clickedAt || 0) > SUP_SUBMIT_PENDING_TTL_MS
      ) {
        return;
      }
      if (SUP_CANCEL_LABEL_RE.test(rawLabel) || CONFIRM_DIALOG_DENY_RE.test(rawLabel)) {
        clearPendingSupSubmit();
        return;
      }
      if (
        !evt?.defaultPrevented &&
        !actionBtn.disabled &&
        actionBtn.getAttribute?.("aria-disabled") !== "true" &&
        SUP_CONFIRM_SUBMIT_LABEL_RE.test(rawLabel)
      ) {
        const modalTextarea = getSupDialogVisibleEditableTextarea(activeDialog);
        if (modalTextarea) {
          if (!String(modalTextarea.value || "").trim()) {
            return;
          }
          pendingSupSubmit = {
            ...current,
            stage: "modal_submitted",
            clickedAt: Date.now(),
          };
          writePendingSupSubmitSession(pendingSupSubmit);
          scheduleSupModalSubmitCheck();
          return;
        }
        pendingSupSubmit = { ...current, confirmed: true, clickedAt: Date.now() };
        commitPendingSupSubmitIfActive();
      }
      return;
    }

    if (evt?.defaultPrevented) return;
    if (actionBtn.disabled || actionBtn.getAttribute?.("aria-disabled") === "true") return;

    if (SUP_SETUJU_LABEL_RE.test(rawLabel) && !SUP_SETUJU_DENY_RE.test(rawLabel)) {
      clearSupModalSubmitTimer();
      clearPendingDetailClose({ notify: true });
      const identity = extractSupervisorIdentity();
      if (buildDailySubmitKey(identity)) {
        pendingSupSubmit = {
          ...identity,
          status: "SETUJU",
          verifStatus: extractSupervisorVerifStatus(),
          mode: inferSupervisorApplicantMode(),
          clickedAt: Date.now(),
          url: window.location?.href || "",
          stage: "awaiting_confirm",
          confirmed: false,
        };
        writePendingSupSubmitSession(pendingSupSubmit);
      }
      return;
    }

    if (SUP_KOREKSI_LABEL_RE.test(rawLabel)) {
      clearSupModalSubmitTimer();
      clearPendingDetailClose({ notify: true });
      const identity = extractSupervisorIdentity();
      if (buildDailySubmitKey(identity)) {
        pendingSupSubmit = {
          ...identity,
          status: "KOREKSI",
          verifStatus: extractSupervisorVerifStatus(),
          mode: inferSupervisorApplicantMode(),
          clickedAt: Date.now(),
          url: window.location?.href || "",
          stage: "modal_open",
          confirmed: false,
        };
        writePendingSupSubmitSession(pendingSupSubmit);
      }
    }
  }

  function checkDetailCloseNavigation() {
    if (isSupervisorListUrl()) {
      reconcilePendingSupSubmitFromSession();
      return;
    }
    if (isListPageUrl()) {
      if (pendingDetailClose && !pendingDetailClose.confirmedExit && Date.now() - (pendingDetailClose.clickedAt || 0) <= DETAIL_CLOSE_PENDING_TTL_MS) {
        pendingDetailClose = { ...pendingDetailClose, confirmedExit: true };
        persistPendingDetailClose(pendingDetailClose);
      }
      if (pendingDetailSubmit) {
        commitPendingDetailSubmitIfActive();
      } else {
        reconcilePendingDetailSubmitFromStorage();
      }
    }
  }

  function markPendingDetailCloseExitIfActive() {
    if (!pendingDetailClose) return;
    if (Date.now() - (pendingDetailClose.clickedAt || 0) <= DETAIL_CLOSE_PENDING_TTL_MS) {
      pendingDetailClose = { ...pendingDetailClose, confirmedExit: true };
      persistPendingDetailClose(pendingDetailClose);
    }
  }

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("pagehide", () => {
      commitPendingDetailSubmitIfActive();
    });
    window.addEventListener("beforeunload", () => {
      markPendingDetailCloseExitIfActive();
      commitPendingDetailSubmitIfActive();
      for (const u of Array.from(createdHighlightBlobUrls)) {
        try {
          URL.revokeObjectURL(u);
        } catch {
          // ignore
        }
      }
      createdHighlightBlobUrls.clear();
      magnifierRenderCache.clear();
      magnifierInFlight.clear();
      activeMagnifierViewers.clear();
      activeMagnifierViewer = null;
    });
    window.addEventListener("pagehide", markPendingDetailCloseExitIfActive);
    window.addEventListener("popstate", () => {
      checkDetailCloseNavigation();
      if (!isDetailPageUrl()) {
        resetFloatingInspector();
        hideMagnifierLens();
        activeMagnifierViewers.clear();
        activeMagnifierViewer = null;
      }
    });
    window.addEventListener("hashchange", () => {
      checkDetailCloseNavigation();
      if (!isDetailPageUrl()) {
        resetFloatingInspector();
        hideMagnifierLens();
        activeMagnifierViewers.clear();
        activeMagnifierViewer = null;
      }
    });
    window.addEventListener("resize", () => {
      const card = document.getElementById?.(FLOATING_INSPECTOR_ID);
      if (card && floatingInspectorState.pos && !card.classList?.contains?.("is-sbs-docked")) {
        applyFloatingInspectorPosition(card);
      }
    });
  }

  const STYLE_VERSION = "2026-12-30-slta-sbs-v16";

  function injectStyles() {
    if (typeof document.createElement !== "function" || !document.head) return;
    let style = typeof document.getElementById === "function" ? document.getElementById("verdok-copilot-styles") : null;
    if (style && style.getAttribute?.("data-verdok-style-ver") === STYLE_VERSION) return;
    const isNew = !style;
    if (!style) {
      style = document.createElement("style");
      style.id = "verdok-copilot-styles";
    }
    style.setAttribute?.("data-verdok-style-ver", STYLE_VERSION);
    style.textContent = `
      .${BADGE_CLASS} {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        margin: 0 0 8px 0;
        padding: 5px 8px;
        border-radius: 6px;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 11.5px;
        font-weight: 700;
        line-height: 1.3;
      }
      .${BADGE_CLASS}.verdok-umum {
        background: #e8f7ee;
        color: #145c32;
        border: 1px solid #2e9e5b;
      }
      .${BADGE_CLASS}.verdok-khusus {
        background: #fdecec;
        color: #9b1c1c;
        border: 1.5px solid #dc2626;
      }
      .${BADGE_CLASS}.verdok-unknown {
        background: #f1f5f9;
        color: #475569;
        border: 1px dashed #94a3b8;
        font-weight: 600;
      }
      .${BADGE_CLASS} .verdok-sub {
        font-weight: 500;
        font-size: 10.5px;
        opacity: 0.9;
      }
      .verdok-card-khusus {
        outline: 2px dashed #dc2626 !important;
        opacity: 0.42 !important;
        transition: opacity 0.15s ease;
      }
      .verdok-card-khusus:hover {
        opacity: 0.85 !important;
      }
      .verdok-card-umum {
        outline: 2px solid #2e9e5b !important;
      }
      .verdok-card-hidden {
        display: none !important;
      }
      .${LOCK_BADGE_CLASS} {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        margin: 0 0 6px 0;
        padding: 5px 9px;
        border-radius: 7px;
        background: #fef2f2;
        border: 1px solid #fca5a5;
        color: #991b1b;
        font-size: 11px;
        font-weight: 700;
        line-height: 1.3;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      }
      .${LOCK_BADGE_CLASS} .verdok-lock-who {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .${LOCK_BADGE_CLASS} .verdok-lock-time {
        flex-shrink: 0;
        font-size: 10px;
        font-weight: 600;
        opacity: 0.78;
      }
      .verdok-card-locked {
        outline: 2px dashed #ef4444 !important;
        background-color: rgba(254, 242, 242, 0.35) !important;
      }
      .verdok-pdf-tall-viewer,
      .verdok-pdf-transkrip-viewer {
        height: clamp(900px, 88vh, 1200px) !important;
        min-height: 900px !important;
        max-height: none !important;
        flex-shrink: 0 !important;
      }
      .verdok-pdf-tall-wrap,
      .verdok-pdf-transkrip-wrap {
        height: auto !important;
        min-height: 900px !important;
        max-height: none !important;
      }
      .verdok-hl-bar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        margin: 4px 38px 6px 0;
        padding: 4px 8px;
        border-radius: 7px;
        background: #f8fafc;
        border: 1px solid #cbd5e1;
        box-sizing: border-box;
        max-width: calc(100% - 38px);
        min-width: 0;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 11px;
        line-height: 1.2;
      }
      .verdok-ktp-hl-bar {
        margin: 4px 0 6px 0;
        width: 100%;
        flex-basis: 100%;
      }
      .verdok-hl-group {
        display: inline-flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 4px;
      }
      .verdok-hl-btn {
        appearance: none;
        border: 1px solid #cbd5e1;
        background: #ffffff;
        color: #334155;
        border-radius: 999px;
        padding: 3px 9px;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        line-height: 1.2;
      }
      .verdok-hl-btn:hover {
        background: #f1f5f9;
      }
      .verdok-hl-btn.is-active {
        background: #0f766e;
        color: #ffffff;
        border-color: #0f766e;
      }
      .verdok-hl-btn.is-alert {
        background: #fef2f2;
        color: #b91c1c;
        border-color: #ef4444;
      }
      .verdok-hl-btn.is-alert.is-active {
        background: #dc2626;
        color: #ffffff;
        border-color: #b91c1c;
      }
      .verdok-mag-btn.is-active {
        background: #1d4ed8;
        color: #ffffff;
        border-color: #1d4ed8;
      }
      .verdok-mag-zoom-group {
        display: none;
        align-items: center;
        gap: 3px;
      }
      .verdok-mag-zoom-group.is-open {
        display: inline-flex;
      }
      .verdok-mag-zoom-btn {
        padding: 2px 7px;
        font-size: 10.5px;
      }
      .verdok-mag-zoom-btn.is-active {
        background: #1e40af;
        color: #ffffff;
        border-color: #1e40af;
      }
      .verdok-mag-status {
        font-size: 10.5px;
        font-weight: 600;
        color: #475569;
        padding: 0 4px;
      }
      .verdok-mag-status.is-error {
        color: #b91c1c;
      }
      .verdok-mag-iframe-hidden {
        visibility: hidden !important;
        position: absolute !important;
        width: 1px !important;
        height: 1px !important;
        min-height: 0 !important;
        pointer-events: none !important;
        opacity: 0 !important;
      }
      .verdok-mag-stage {
        position: relative;
        width: 100%;
        min-height: 560px;
        overflow-y: auto;
        overflow-x: hidden;
        background: #1e293b;
        border-radius: 6px;
        padding: 10px;
        box-sizing: border-box;
        cursor: zoom-in;
        user-select: none;
      }
      .verdok-mag-page {
        position: relative;
        margin: 0 auto 10px auto;
        background: #ffffff;
        box-shadow: 0 2px 10px rgba(0, 0, 0, 0.35);
        border-radius: 2px;
        overflow: hidden;
      }
      .verdok-mag-page:last-child {
        margin-bottom: 0;
      }
      .verdok-mag-page-badge {
        position: absolute;
        top: 6px;
        left: 6px;
        z-index: 2;
        padding: 2px 7px;
        border-radius: 999px;
        background: rgba(15, 23, 42, 0.72);
        color: #f8fafc;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 10px;
        font-weight: 700;
        pointer-events: none;
      }
      .verdok-mag-page-img {
        display: block;
        width: 100%;
        height: auto;
        pointer-events: auto;
        user-select: none;
        -webkit-user-drag: none;
      }
      #${MAG_LENS_ID} {
        position: fixed;
        display: none;
        width: 340px;
        height: 210px;
        z-index: 2147483645;
        pointer-events: none;
        border-radius: 8px;
        border: 2.5px solid #0f172a;
        box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.85) inset, 0 14px 36px rgba(15, 23, 42, 0.45);
        background-color: #ffffff;
        background-repeat: no-repeat;
        overflow: hidden;
      }
      #${MAG_LENS_ID} .verdok-mag-lens-badge {
        position: absolute;
        top: 6px;
        right: 6px;
        padding: 2px 7px;
        border-radius: 999px;
        background: rgba(15, 23, 42, 0.82);
        color: #f8fafc;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 10px;
        font-weight: 700;
        line-height: 1.3;
        letter-spacing: 0.2px;
      }
      #${MAG_LENS_ID} .verdok-mag-crosshair-h {
        position: absolute;
        top: 50%;
        left: 0;
        right: 0;
        height: 1px;
        background: rgba(29, 78, 216, 0.22);
      }
      #${MAG_LENS_ID} .verdok-mag-crosshair-v {
        position: absolute;
        left: 50%;
        top: 0;
        bottom: 0;
        width: 1px;
        background: rgba(29, 78, 216, 0.22);
      }
      .verdok-ktp-host {
        position: relative !important;
      }
      .verdok-ktp-overlay {
        position: absolute;
        pointer-events: none;
        z-index: 25;
        overflow: visible;
      }
      .verdok-hl-hidden {
        display: none !important;
      }
      .verdok-ktp-box {
        position: absolute;
        box-sizing: border-box;
        border-radius: 3px;
        border: 2px solid;
        pointer-events: none;
      }
      .verdok-hl-sev-ms {
        background: rgba(22, 163, 74, 0.20);
        border-color: #15803d;
      }
      .verdok-hl-sev-warn {
        background: rgba(245, 158, 11, 0.24);
        border-color: #b45309;
      }
      .verdok-hl-sev-tms {
        background: rgba(220, 38, 38, 0.24);
        border-color: #b91c1c;
      }
      .verdok-hl-sev-info {
        background: rgba(37, 99, 235, 0.18);
        border-color: #1d4ed8;
      }
      .verdok-ktp-tag {
        position: absolute;
        left: -2px;
        top: -17px;
        padding: 1px 5px;
        border-radius: 3px;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 10px;
        font-weight: 700;
        line-height: 1.25;
        white-space: nowrap;
        color: #ffffff;
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2);
      }
      .verdok-hl-sev-ms .verdok-ktp-tag {
        background: #15803d;
      }
      .verdok-hl-sev-warn .verdok-ktp-tag {
        background: #b45309;
      }
      .verdok-hl-sev-tms .verdok-ktp-tag {
        background: #b91c1c;
      }
      .verdok-hl-sev-info .verdok-ktp-tag {
        background: #1d4ed8;
      }
      #${AGE_GUARD_BANNER_ID} {
        position: sticky;
        top: 8px;
        z-index: 9998;
        margin: 8px 16px;
        padding: 10px 14px;
        border-radius: 10px;
        background: linear-gradient(135deg, #991b1b, #b91c1c);
        color: #ffffff;
        border: 2px solid #fecaca;
        box-shadow: 0 8px 24px rgba(153, 27, 27, 0.35);
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 13px;
        line-height: 1.4;
      }
      #${AGE_GUARD_BANNER_ID} .verdok-ag-title {
        font-size: 14px;
        font-weight: 800;
        letter-spacing: 0.2px;
        margin-bottom: 2px;
      }
      #${AGE_GUARD_BANNER_ID} .verdok-ag-sub {
        font-size: 12px;
        opacity: 0.96;
      }
      #${AGE_GUARD_MODAL_ID} {
        position: fixed;
        inset: 0;
        z-index: 2147483646;
        background: rgba(15, 23, 42, 0.72);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 16px;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      }
      #${AGE_GUARD_MODAL_ID} .verdok-ag-card {
        width: 100%;
        max-width: 480px;
        background: #ffffff;
        color: #0f172a;
        border-radius: 14px;
        border: 3px solid #dc2626;
        box-shadow: 0 24px 48px rgba(0, 0, 0, 0.4);
        overflow: hidden;
      }
      #${AGE_GUARD_MODAL_ID} .verdok-ag-head {
        background: #b91c1c;
        color: #ffffff;
        padding: 14px 18px;
        font-size: 15px;
        font-weight: 800;
      }
      #${AGE_GUARD_MODAL_ID} .verdok-ag-body {
        padding: 16px 18px;
        font-size: 13px;
        line-height: 1.5;
      }
      #${AGE_GUARD_MODAL_ID} .verdok-ag-meta {
        margin: 10px 0;
        padding: 10px 12px;
        border-radius: 8px;
        background: #fef2f2;
        border: 1px solid #fecaca;
        font-size: 12.5px;
        color: #7f1d1d;
      }
      #${AGE_GUARD_MODAL_ID} .verdok-ag-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        justify-content: flex-end;
        padding: 12px 18px 16px;
        background: #f8fafc;
        border-top: 1px solid #e2e8f0;
      }
      #${AGE_GUARD_MODAL_ID} .verdok-ag-btn-safe {
        appearance: none;
        border: none;
        background: #0f766e;
        color: #ffffff;
        padding: 9px 14px;
        border-radius: 8px;
        font-size: 13px;
        font-weight: 700;
        cursor: pointer;
      }
      #${AGE_GUARD_MODAL_ID} .verdok-ag-btn-override {
        appearance: none;
        border: 1px solid #fca5a5;
        background: #ffffff;
        color: #991b1b;
        padding: 9px 12px;
        border-radius: 8px;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
      }
      body.verdok-fi-dragging iframe,
      body.verdok-fi-dragging embed,
      body.verdok-fi-dragging object {
        pointer-events: none !important;
      }
      #verdok-pdf-inspector {
        position: fixed;
        top: 78px;
        right: 18px;
        width: 368px;
        max-width: calc(100vw - 24px);
        max-height: calc(100vh - 36px);
        z-index: 2147483645;
        display: flex;
        flex-direction: column;
        background: #ffffff;
        color: #0f172a;
        border: 1px solid #cbd5e1;
        border-radius: 12px;
        box-shadow: 0 16px 40px rgba(15, 23, 42, 0.24), 0 2px 8px rgba(15, 23, 42, 0.12);
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 12px;
        line-height: 1.4;
        overflow: hidden;
      }
      #verdok-pdf-inspector.is-minimized {
        width: auto;
        max-height: none;
        border-radius: 999px;
      }
      #verdok-pdf-inspector .verdok-fi-head {
        flex-shrink: 0;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 8px 10px;
        background: linear-gradient(135deg, #0f2d59, #174382);
        color: #ffffff;
        cursor: grab;
        user-select: none;
      }
      #verdok-pdf-inspector .verdok-fi-head:active {
        cursor: grabbing;
      }
      #verdok-pdf-inspector .verdok-fi-title-wrap {
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
        flex: 1;
      }
      #verdok-pdf-inspector .verdok-fi-grip {
        opacity: 0.72;
        font-size: 13px;
        letter-spacing: -1px;
        flex-shrink: 0;
      }
      #verdok-pdf-inspector .verdok-fi-title {
        font-weight: 700;
        font-size: 12.5px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      #verdok-pdf-inspector .verdok-fi-head-btns {
        display: flex;
        align-items: center;
        gap: 4px;
        flex-shrink: 0;
      }
      #verdok-pdf-inspector .verdok-fi-icon-btn {
        appearance: none;
        border: 1px solid rgba(255, 255, 255, 0.28);
        background: rgba(255, 255, 255, 0.12);
        color: #ffffff;
        width: 22px;
        height: 22px;
        border-radius: 6px;
        font-size: 12px;
        font-weight: 700;
        line-height: 1;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        padding: 0;
      }
      #verdok-pdf-inspector .verdok-fi-icon-btn:hover {
        background: rgba(255, 255, 255, 0.24);
      }
      #verdok-pdf-inspector .verdok-fi-applicant {
        flex-shrink: 0;
        display: grid;
        grid-template-columns: auto minmax(0, 1fr) auto;
        align-items: baseline;
        gap: 2px 8px;
        padding: 6px 10px;
        background: #eff6ff;
        border-bottom: 1px solid #dbeafe;
        user-select: text;
      }
      #verdok-pdf-inspector .verdok-fi-recheck-btn {
        grid-column: 3;
        grid-row: 1 / span 2;
        align-self: center;
        justify-self: end;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 4px;
        padding: 5px 9px;
        border: 1px solid #0f6536;
        border-radius: 6px;
        background: #147a43;
        color: #ffffff;
        font-size: 10.5px;
        font-weight: 700;
        line-height: 1.2;
        white-space: nowrap;
        cursor: pointer;
        box-shadow: 0 1px 2px rgba(15, 23, 42, 0.14);
        transition: background 0.15s ease, opacity 0.15s ease;
        user-select: none;
      }
      #verdok-pdf-inspector .verdok-fi-recheck-btn:hover:not(:disabled) {
        background: #0f6536;
      }
      #verdok-pdf-inspector .verdok-fi-recheck-btn:disabled,
      #verdok-pdf-inspector .verdok-fi-recheck-btn.is-busy {
        opacity: 0.65;
        cursor: wait;
      }
      #verdok-pdf-inspector .verdok-fi-applicant-label {
        font-size: 10.5px;
        font-weight: 700;
        color: #475569;
        white-space: nowrap;
      }
      #verdok-pdf-inspector .verdok-fi-applicant-value {
        font-size: 11.5px;
        font-weight: 700;
        color: #0f172a;
        word-break: break-word;
      }
      #verdok-pdf-inspector .verdok-fi-applicant-diff {
        display: inline-block;
        margin-left: 6px;
        padding: 1px 5px;
        border-radius: 4px;
        background: #fef3c7;
        color: #92400e;
        border: 1px solid #fde68a;
        font-size: 10px;
        font-weight: 700;
      }
      #verdok-pdf-inspector .verdok-fi-begalan {
        grid-column: 1 / -1;
        margin-top: 4px;
        padding: 4px 8px;
        border-radius: 6px;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 4px 6px;
        font-size: 10.5px;
        font-weight: 700;
        line-height: 1.3;
        background: #fef3c7;
        color: #92400e;
        border: 1px solid #fcd34d;
      }
      #verdok-pdf-inspector .verdok-fi-begalan.is-ms {
        background: #ecfdf5;
        color: #065f46;
        border-color: #6ee7b7;
      }
      #verdok-pdf-inspector .verdok-fi-begalan.is-tms {
        background: #fef2f2;
        color: #991b1b;
        border-color: #fca5a5;
      }
      #verdok-pdf-inspector .verdok-fi-begalan-text {
        min-width: 0;
        word-break: break-word;
      }
      #verdok-pdf-inspector .verdok-fi-begalan-status {
        flex-shrink: 0;
        padding: 1px 5px;
        border-radius: 4px;
        font-size: 9.5px;
        font-weight: 800;
        letter-spacing: 0.02em;
        background: #ffffff;
        border: 1px solid #cbd5e1;
        color: #334155;
      }
      #verdok-pdf-inspector .verdok-fi-begalan-status.is-ms {
        background: #d1fae5;
        border-color: #10b981;
        color: #065f46;
      }
      #verdok-pdf-inspector .verdok-fi-begalan-status.is-tms {
        background: #fee2e2;
        border-color: #ef4444;
        color: #991b1b;
      }
      #verdok-pdf-inspector .verdok-fi-applicant-sep {
        grid-column: 1 / -1;
        border-top: 1px dashed #cbd5e1;
        margin: 3px 0 2px;
      }
      #verdok-pdf-inspector .verdok-fi-applicant-val-sub {
        grid-column: 2 / -1;
        font-size: 11px;
        font-weight: 600;
        color: #1e293b;
        line-height: 1.3;
        word-break: break-word;
      }
      #verdok-pdf-inspector .verdok-fi-verif {
        flex-shrink: 0;
        padding: 7px 10px;
        border-bottom: 1px solid #cbd5e1;
        background: #f8fafc;
        color: #1e293b;
        user-select: text;
      }
      #verdok-pdf-inspector .verdok-fi-verif.is-ms {
        background: #ecfdf5;
        border-left: 4px solid #16a34a;
        border-bottom-color: #bbf7d0;
      }
      #verdok-pdf-inspector .verdok-fi-verif.is-tms {
        background: #fef2f2;
        border-left: 4px solid #dc2626;
        border-bottom-color: #fecaca;
      }
      #verdok-pdf-inspector .verdok-fi-verif-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        flex-wrap: wrap;
      }
      #verdok-pdf-inspector .verdok-fi-verif-status-row {
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
      }
      #verdok-pdf-inspector .verdok-fi-verif-badge {
        display: inline-flex;
        align-items: center;
        padding: 2px 7px;
        border-radius: 999px;
        font-size: 10.5px;
        font-weight: 800;
        letter-spacing: 0.2px;
        white-space: nowrap;
        background: #e2e8f0;
        color: #334155;
      }
      #verdok-pdf-inspector .verdok-fi-verif.is-ms .verdok-fi-verif-badge {
        background: #16a34a;
        color: #ffffff;
      }
      #verdok-pdf-inspector .verdok-fi-verif.is-tms .verdok-fi-verif-badge {
        background: #dc2626;
        color: #ffffff;
      }
      #verdok-pdf-inspector .verdok-fi-verif-title {
        font-size: 10.5px;
        font-weight: 700;
        color: #475569;
      }
      #verdok-pdf-inspector .verdok-fi-verif.is-ms .verdok-fi-verif-title {
        color: #166534;
      }
      #verdok-pdf-inspector .verdok-fi-verif.is-tms .verdok-fi-verif-title {
        color: #991b1b;
      }
      #verdok-pdf-inspector .verdok-fi-verif-actor {
        margin-top: 3px;
        font-size: 11px;
        color: #334155;
        word-break: break-word;
      }
      #verdok-pdf-inspector .verdok-fi-verif-actor strong {
        color: #0f172a;
        font-weight: 800;
      }
      #verdok-pdf-inspector .verdok-fi-verif-time {
        color: #64748b;
        font-size: 10px;
        font-weight: 600;
      }
      #verdok-pdf-inspector .verdok-fi-verif-reason-box {
        margin-top: 6px;
        padding: 6px 8px;
        border-radius: 6px;
        border: 1px solid #fca5a5;
        background: #ffffff;
      }
      #verdok-pdf-inspector .verdok-fi-verif-reason-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        margin-bottom: 3px;
      }
      #verdok-pdf-inspector .verdok-fi-verif-reason-label {
        font-size: 10px;
        font-weight: 800;
        text-transform: uppercase;
        letter-spacing: 0.25px;
        color: #991b1b;
      }
      #verdok-pdf-inspector .verdok-fi-verif-copy {
        border: 1px solid #fca5a5;
        border-radius: 4px;
        background: #fef2f2;
        color: #991b1b;
        font-size: 9.5px;
        font-weight: 700;
        padding: 1px 6px;
        cursor: pointer;
        white-space: nowrap;
      }
      #verdok-pdf-inspector .verdok-fi-verif-copy:hover {
        background: #fee2e2;
      }
      #verdok-pdf-inspector .verdok-fi-verif-reason-text {
        font-size: 11px;
        font-weight: 600;
        line-height: 1.38;
        color: #7f1d1d;
        white-space: pre-wrap;
        word-break: break-word;
      }
      #verdok-pdf-inspector .verdok-fi-verif-reason-empty {
        font-size: 10.5px;
        font-style: italic;
        color: #991b1b;
        opacity: 0.85;
      }
      #verdok-pdf-inspector .verdok-fi-verif-doc-list {
        margin: 4px 0 0;
        padding-left: 16px;
        font-size: 10.5px;
        color: #7f1d1d;
        line-height: 1.35;
      }
      #verdok-pdf-inspector .verdok-fi-verif-doc-list li {
        margin-top: 2px;
        word-break: break-word;
      }
      #verdok-pdf-inspector .verdok-fi-verif-sup-note {
        margin-top: 5px;
        padding: 4px 7px;
        border-radius: 5px;
        border: 1px solid #fcd34d;
        background: #fffbeb;
        font-size: 10.5px;
        line-height: 1.35;
        color: #92400e;
        white-space: pre-wrap;
        word-break: break-word;
      }
      #verdok-pdf-inspector .verdok-fi-verif-sup-note strong {
        color: #78350f;
      }
      #verdok-pdf-inspector .verdok-fi-sup-verdict {
        flex-shrink: 0;
        padding: 7px 10px;
        border-bottom: 1px solid #cbd5e1;
        background: #f8fafc;
        color: #1e293b;
        user-select: text;
      }
      #verdok-pdf-inspector .verdok-fi-sup-verdict.is-ok {
        background: #dcfce7;
        border-left: 4px solid #16a34a;
        border-bottom-color: #86efac;
      }
      #verdok-pdf-inspector .verdok-fi-sup-verdict.is-koreksi {
        background: #fee2e2;
        border-left: 4px solid #dc2626;
        border-bottom-color: #fca5a5;
      }
      #verdok-pdf-inspector .verdok-fi-sup-verdict.is-warn {
        background: #fef3c7;
        border-left: 4px solid #d97706;
        border-bottom-color: #fcd34d;
      }
      #verdok-pdf-inspector .verdok-fi-sup-verdict-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        flex-wrap: wrap;
      }
      #verdok-pdf-inspector .verdok-fi-sup-verdict-row {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
        min-width: 0;
      }
      #verdok-pdf-inspector .verdok-fi-sup-verdict-badge {
        display: inline-flex;
        align-items: center;
        padding: 2px 7px;
        border-radius: 999px;
        font-size: 10px;
        font-weight: 800;
        letter-spacing: 0.25px;
        white-space: nowrap;
        background: #64748b;
        color: #ffffff;
      }
      #verdok-pdf-inspector .verdok-fi-sup-verdict.is-ok .verdok-fi-sup-verdict-badge {
        background: #16a34a;
      }
      #verdok-pdf-inspector .verdok-fi-sup-verdict.is-koreksi .verdok-fi-sup-verdict-badge {
        background: #dc2626;
      }
      #verdok-pdf-inspector .verdok-fi-sup-verdict.is-warn .verdok-fi-sup-verdict-badge {
        background: #d97706;
      }
      #verdok-pdf-inspector .verdok-fi-sup-verdict-title {
        font-size: 11px;
        font-weight: 800;
        line-height: 1.3;
        color: #0f172a;
      }
      #verdok-pdf-inspector .verdok-fi-sup-verdict.is-ok .verdok-fi-sup-verdict-title {
        color: #14532d;
      }
      #verdok-pdf-inspector .verdok-fi-sup-verdict.is-koreksi .verdok-fi-sup-verdict-title {
        color: #7f1d1d;
      }
      #verdok-pdf-inspector .verdok-fi-sup-verdict.is-warn .verdok-fi-sup-verdict-title {
        color: #78350f;
      }
      #verdok-pdf-inspector .verdok-fi-sup-verdict-summary {
        margin-top: 3px;
        font-size: 10.5px;
        line-height: 1.35;
        color: #334155;
      }
      #verdok-pdf-inspector .verdok-fi-sup-verdict-list {
        margin: 4px 0 0;
        padding-left: 0;
        list-style: none;
        display: flex;
        flex-direction: column;
        gap: 2px;
        font-size: 10px;
        line-height: 1.32;
      }
      #verdok-pdf-inspector .verdok-fi-sup-verdict-list li {
        padding: 2px 5px;
        border-radius: 4px;
        background: rgba(255, 255, 255, 0.72);
        word-break: break-word;
      }
      #verdok-pdf-inspector .verdok-fi-sup-verdict-list li.is-match,
      #verdok-pdf-inspector .verdok-fi-sup-verdict-list li.is-ok {
        color: #166534;
        border-left: 2px solid #16a34a;
      }
      #verdok-pdf-inspector .verdok-fi-sup-verdict-list li.is-contradict,
      #verdok-pdf-inspector .verdok-fi-sup-verdict-list li.is-extra_tms {
        color: #991b1b;
        border-left: 2px solid #dc2626;
      }
      #verdok-pdf-inspector .verdok-fi-sup-verdict-list li.is-unverified,
      #verdok-pdf-inspector .verdok-fi-sup-verdict-list li.is-extra_warn {
        color: #92400e;
        border-left: 2px solid #d97706;
      }
      #verdok-pdf-inspector .verdok-fi-applicant-inline {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 3px 5px;
      }
      #verdok-pdf-inspector .verdok-fi-applicant-inline .verdok-fi-applicant-diff {
        margin-left: 0;
      }
      #verdok-pdf-inspector .verdok-fi-applicant-chip {
        display: inline-block;
        padding: 1px 6px;
        border-radius: 999px;
        font-size: 9.5px;
        font-weight: 700;
        line-height: 1.35;
        background: #e2e8f0;
        color: #334155;
        border: 1px solid #cbd5e1;
      }
      #verdok-pdf-inspector .verdok-fi-applicant-chip.is-cumlaude {
        background: #ede9fe;
        color: #5b21b6;
        border-color: #c4b5fd;
      }
      #verdok-pdf-inspector .verdok-fi-applicant-chip.is-disabilitas {
        background: #e0f2fe;
        color: #075985;
        border-color: #7dd3fc;
      }
      #verdok-pdf-inspector .verdok-fi-applicant-chip.is-oap {
        background: #fef3c7;
        color: #92400e;
        border-color: #fcd34d;
      }
      #verdok-pdf-inspector .verdok-fi-applicant-ipk {
        display: inline-block;
        padding: 1px 6px;
        border-radius: 4px;
        font-size: 11px;
        font-weight: 800;
        line-height: 1.25;
        background: #f1f5f9;
        color: #0f172a;
        border: 1px solid #cbd5e1;
      }
      #verdok-pdf-inspector .verdok-fi-applicant-ipk.is-ms {
        background: #dcfce7;
        color: #166534;
        border-color: #86efac;
      }
      #verdok-pdf-inspector .verdok-fi-applicant-ipk.is-tms {
        background: #fee2e2;
        color: #991b1b;
        border-color: #fca5a5;
      }
      #verdok-pdf-inspector .verdok-fi-applicant-meta-note {
        font-size: 10.5px;
        font-weight: 600;
        color: #475569;
      }
      #verdok-pdf-inspector .verdok-fi-applicant-range {
        display: inline-block;
        padding: 1px 6px;
        border-radius: 4px;
        font-size: 10px;
        font-weight: 700;
        line-height: 1.3;
        background: #f1f5f9;
        color: #0f172a;
        border: 1px solid #cbd5e1;
        white-space: nowrap;
      }
      #verdok-pdf-inspector .verdok-fi-applicant-range.is-ms {
        background: #dcfce7;
        color: #166534;
        border-color: #86efac;
      }
      #verdok-pdf-inspector .verdok-fi-applicant-range.is-warn {
        background: #fef3c7;
        color: #92400e;
        border-color: #fde68a;
      }
      #verdok-pdf-inspector .verdok-fi-applicant-range.is-tms {
        background: #fee2e2;
        color: #991b1b;
        border-color: #fca5a5;
      }
      #verdok-pdf-inspector .verdok-fi-banpt-stack {
        display: flex;
        flex-direction: column;
        gap: 3px;
        min-width: 0;
      }
      #verdok-pdf-inspector .verdok-fi-banpt-head {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 4px 6px;
      }
      #verdok-pdf-inspector .verdok-fi-banpt-entry {
        display: grid;
        grid-template-columns: 38px minmax(0, 1fr);
        align-items: start;
        gap: 1px 5px;
        padding: 2px 5px;
        border-radius: 4px;
        background: rgba(255, 255, 255, 0.72);
        border: 1px solid #dbeafe;
      }
      #verdok-pdf-inspector .verdok-fi-banpt-tag {
        font-size: 9px;
        font-weight: 800;
        color: #475569;
        text-transform: uppercase;
        letter-spacing: 0.25px;
        line-height: 1.5;
      }
      #verdok-pdf-inspector .verdok-fi-banpt-entry-body {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 2px 5px;
        min-width: 0;
      }
      #verdok-pdf-inspector .verdok-fi-banpt-name {
        font-size: 10.5px;
        font-weight: 700;
        color: #0f172a;
        line-height: 1.3;
        word-break: break-word;
      }
      #verdok-pdf-inspector .verdok-fi-banpt-name.is-muted {
        font-weight: 600;
        color: #475569;
      }
      #verdok-pdf-inspector .verdok-fi-banpt-code {
        font-size: 9.5px;
        font-weight: 600;
        color: #64748b;
        white-space: nowrap;
      }
      #verdok-pdf-inspector .verdok-fi-banpt-note {
        font-size: 9.5px;
        font-weight: 600;
        color: #64748b;
      }
      #verdok-pdf-inspector .verdok-fi-banpt-query {
        font-size: 10px;
        font-weight: 600;
        color: #475569;
        line-height: 1.3;
        word-break: break-word;
      }
      #verdok-pdf-inspector .verdok-fi-banpt-verdict {
        display: inline-block;
        padding: 1px 6px;
        border-radius: 4px;
        font-size: 10px;
        font-weight: 700;
        line-height: 1.3;
        background: #f1f5f9;
        color: #334155;
        border: 1px solid #cbd5e1;
        white-space: nowrap;
      }
      #verdok-pdf-inspector .verdok-fi-banpt-verdict.is-ms {
        background: #dcfce7;
        color: #166534;
        border-color: #86efac;
      }
      #verdok-pdf-inspector .verdok-fi-banpt-verdict.is-warn {
        background: #fef3c7;
        color: #92400e;
        border-color: #fde68a;
      }
      #verdok-pdf-inspector .verdok-fi-banpt-verdict.is-tms {
        background: #fee2e2;
        color: #991b1b;
        border-color: #fca5a5;
      }
      #verdok-pdf-inspector .verdok-fi-banpt-link {
        font-size: 10.5px;
        font-weight: 700;
        color: #1d4ed8;
        text-decoration: none;
        padding: 0 2px;
      }
      #verdok-pdf-inspector .verdok-fi-banpt-link:hover {
        text-decoration: underline;
      }
      #verdok-pdf-inspector .verdok-fi-docs {
        flex-shrink: 0;
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
        padding: 6px 8px;
        background: #f1f5f9;
        border-bottom: 1px solid #e2e8f0;
      }
      #verdok-pdf-inspector .verdok-fi-doc-pill {
        appearance: none;
        border: 1px solid #cbd5e1;
        background: #ffffff;
        color: #334155;
        border-radius: 999px;
        padding: 3px 9px;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 5px;
      }
      #verdok-pdf-inspector .verdok-fi-doc-pill.is-active {
        background: #0f3d7a;
        color: #ffffff;
        border-color: #0f3d7a;
      }
      #verdok-pdf-inspector .verdok-fi-doc-key {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-width: 15px;
        height: 15px;
        padding: 0 3px;
        border-radius: 4px;
        font-size: 9.5px;
        font-weight: 800;
        line-height: 1;
        background: rgba(15, 23, 42, 0.08);
        color: currentColor;
        border: 1px solid rgba(15, 23, 42, 0.2);
        opacity: 0.78;
      }
      #verdok-pdf-inspector .verdok-fi-doc-pill.is-active .verdok-fi-doc-key {
        background: rgba(255, 255, 255, 0.16);
        border-color: rgba(255, 255, 255, 0.35);
        opacity: 0.92;
      }
      #verdok-pdf-inspector .verdok-fi-doc-key.is-hidden {
        display: none;
      }
      #verdok-pdf-inspector .verdok-fi-dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        display: inline-block;
        flex-shrink: 0;
      }
      #verdok-pdf-inspector .verdok-fi-dot-tms { background: #dc2626; }
      #verdok-pdf-inspector .verdok-fi-dot-warn { background: #f59e0b; }
      #verdok-pdf-inspector .verdok-fi-dot-ok { background: #16a34a; }
      #verdok-pdf-inspector .verdok-fi-tabs {
        flex-shrink: 0;
        display: flex;
        background: #f8fafc;
        border-bottom: 1px solid #e2e8f0;
      }
      #verdok-pdf-inspector .verdok-fi-tab {
        appearance: none;
        flex: 1;
        border: none;
        border-bottom: 2px solid transparent;
        background: transparent;
        color: #475569;
        padding: 7px 8px;
        font-size: 11.5px;
        font-weight: 700;
        cursor: pointer;
        text-align: center;
      }
      #verdok-pdf-inspector .verdok-fi-tab.is-active {
        color: #0f3d7a;
        border-bottom-color: #0f3d7a;
        background: #ffffff;
      }
      #verdok-pdf-inspector .verdok-fi-body {
        flex: 1 1 auto;
        min-height: 0;
        overflow-y: auto;
        overscroll-behavior: contain;
        padding: 8px;
        display: flex;
        flex-direction: column;
        gap: 8px;
        background: #f8fafc;
        max-height: calc(100vh - 230px);
      }
      #verdok-pdf-inspector .verdok-fi-group {
        flex-shrink: 0;
        border-radius: 8px;
        border: 1px solid #e2e8f0;
        background: #ffffff;
        overflow: hidden;
      }
      #verdok-pdf-inspector .verdok-fi-group-tms { border-color: #fecaca; }
      #verdok-pdf-inspector .verdok-fi-group-warn { border-color: #fde68a; }
      #verdok-pdf-inspector .verdok-fi-group-ok { border-color: #bbf7d0; }
      #verdok-pdf-inspector .verdok-fi-group-head {
        appearance: none;
        width: 100%;
        border: none;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        padding: 7px 9px;
        font-size: 11.5px;
        font-weight: 800;
        cursor: pointer;
        text-align: left;
      }
      #verdok-pdf-inspector .verdok-fi-group-tms .verdok-fi-group-head {
        background: #fef2f2;
        color: #991b1b;
      }
      #verdok-pdf-inspector .verdok-fi-group-warn .verdok-fi-group-head {
        background: #fffbeb;
        color: #92400e;
      }
      #verdok-pdf-inspector .verdok-fi-group-ok .verdok-fi-group-head {
        background: #f0fdf4;
        color: #166534;
      }
      #verdok-pdf-inspector .verdok-fi-group-list {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 7px 8px;
        border-top: 1px solid rgba(15, 23, 42, 0.06);
      }
      #verdok-pdf-inspector .verdok-fi-group.is-collapsed .verdok-fi-group-list {
        display: none;
      }
      #verdok-pdf-inspector .verdok-fi-item {
        padding: 6px 8px;
        border-radius: 6px;
        background: #f8fafc;
        border-left: 3px solid #94a3b8;
      }
      #verdok-pdf-inspector .verdok-fi-group-tms .verdok-fi-item {
        background: #fff5f5;
        border-left-color: #dc2626;
      }
      #verdok-pdf-inspector .verdok-fi-group-warn .verdok-fi-item {
        background: #fffdf5;
        border-left-color: #d97706;
      }
      #verdok-pdf-inspector .verdok-fi-group-ok .verdok-fi-item {
        background: #f6fef9;
        border-left-color: #16a34a;
      }
      #verdok-pdf-inspector .verdok-fi-item-title {
        font-weight: 700;
        font-size: 11.5px;
        color: #0f172a;
        margin-bottom: 2px;
        word-break: break-word;
      }
      #verdok-pdf-inspector .verdok-fi-item-detail {
        font-size: 11px;
        color: #475569;
        white-space: pre-line;
        word-break: break-word;
      }
      #verdok-pdf-inspector .verdok-fi-tms-id {
        display: inline-block;
        margin-left: 4px;
        padding: 1px 5px;
        border-radius: 4px;
        background: #dc2626;
        color: #ffffff;
        font-size: 10px;
        font-weight: 700;
        vertical-align: middle;
      }
      #verdok-pdf-inspector .verdok-fi-item-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 5px;
        margin-top: 6px;
      }
      #verdok-pdf-inspector .verdok-fi-btn {
        appearance: none;
        border: 1px solid #cbd5e1;
        background: #ffffff;
        color: #1e293b;
        border-radius: 5px;
        padding: 3px 7px;
        font-size: 10.5px;
        font-weight: 700;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 4px;
      }
      #verdok-pdf-inspector .verdok-fi-btn:hover {
        background: #f1f5f9;
      }
      #verdok-pdf-inspector .verdok-fi-btn-primary {
        border-color: #b91c1c;
        background: #dc2626;
        color: #ffffff;
      }
      #verdok-pdf-inspector .verdok-fi-btn-primary:hover {
        background: #b91c1c;
      }
      #verdok-pdf-inspector .verdok-fi-btn-warn {
        border-color: #b45309;
        background: #d97706;
        color: #ffffff;
      }
      #verdok-pdf-inspector .verdok-fi-btn-warn:hover {
        background: #b45309;
      }
      #verdok-pdf-inspector .verdok-fi-search-wrap {
        flex-shrink: 0;
        display: flex;
        flex-direction: column;
        gap: 5px;
      }
      #verdok-pdf-inspector .verdok-fi-search {
        width: 100%;
        box-sizing: border-box;
        padding: 6px 8px;
        border: 1px solid #cbd5e1;
        border-radius: 6px;
        font-size: 11.5px;
        background: #ffffff;
        color: #0f172a;
        outline: none;
      }
      #verdok-pdf-inspector .verdok-fi-search:focus {
        border-color: #0f3d7a;
      }
      #verdok-pdf-inspector .verdok-fi-prodi-box {
        flex-shrink: 0;
        display: flex;
        flex-direction: column;
        gap: 5px;
        padding: 7px 8px;
        border-radius: 8px;
        border: 1px solid #cbd5e1;
        background: #ffffff;
      }
      #verdok-pdf-inspector .verdok-fi-prodi-box.is-missing {
        border-color: #f59e0b;
        background: #fffbeb;
      }
      #verdok-pdf-inspector .verdok-fi-prodi-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        font-size: 10.5px;
        font-weight: 700;
        color: #1e293b;
      }
      #verdok-pdf-inspector .verdok-fi-prodi-box.is-missing .verdok-fi-prodi-head {
        color: #92400e;
      }
      #verdok-pdf-inspector .verdok-fi-prodi-jab {
        font-size: 9.5px;
        font-weight: 600;
        color: #475569;
        background: #f1f5f9;
        padding: 1px 6px;
        border-radius: 999px;
        max-width: 155px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      #verdok-pdf-inspector .verdok-fi-prodi-row {
        display: flex;
        align-items: center;
        gap: 4px;
      }
      #verdok-pdf-inspector .verdok-fi-prodi-input {
        flex: 1;
        min-width: 0;
        box-sizing: border-box;
        padding: 5px 7px;
        border: 1px solid #cbd5e1;
        border-radius: 6px;
        font-size: 11.5px;
        background: #ffffff;
        color: #0f172a;
        outline: none;
      }
      #verdok-pdf-inspector .verdok-fi-prodi-input:focus {
        border-color: #0f3d7a;
      }
      #verdok-pdf-inspector .verdok-fi-prodi-btn {
        appearance: none;
        border: 1px solid #0f3d7a;
        background: #0f3d7a;
        color: #ffffff;
        border-radius: 6px;
        padding: 5px 9px;
        font-size: 11px;
        font-weight: 700;
        cursor: pointer;
        white-space: nowrap;
      }
      #verdok-pdf-inspector .verdok-fi-prodi-btn:hover {
        background: #1d4ed8;
        border-color: #1d4ed8;
      }
      #verdok-pdf-inspector .verdok-fi-prodi-btn:disabled {
        opacity: 0.6;
        cursor: wait;
      }
      #verdok-pdf-inspector .verdok-fi-prodi-clear {
        appearance: none;
        border: 1px solid #cbd5e1;
        background: #f8fafc;
        color: #475569;
        border-radius: 6px;
        padding: 4px 7px;
        font-size: 11px;
        font-weight: 700;
        cursor: pointer;
      }
      #verdok-pdf-inspector .verdok-fi-prodi-clear:hover {
        background: #e2e8f0;
        color: #0f172a;
      }
      #verdok-pdf-inspector .verdok-fi-prodi-result {
        font-size: 11px;
        line-height: 1.35;
        font-weight: 700;
        padding: 5px 7px;
        border-radius: 6px;
        border: 1px solid #e2e8f0;
        background: #f8fafc;
        color: #334155;
      }
      #verdok-pdf-inspector .verdok-fi-prodi-result.is-ms {
        background: #ecfdf5;
        border-color: #6ee7b7;
        color: #065f46;
      }
      #verdok-pdf-inspector .verdok-fi-prodi-result.is-tms {
        background: #fef2f2;
        border-color: #fca5a5;
        color: #991b1b;
      }
      #verdok-pdf-inspector .verdok-fi-prodi-result.is-warn {
        background: #fffbeb;
        border-color: #fcd34d;
        color: #92400e;
      }
      #verdok-pdf-inspector .verdok-fi-scope-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        font-size: 10.5px;
        color: #475569;
      }
      #verdok-pdf-inspector .verdok-fi-scope-btn {
        appearance: none;
        border: 1px solid #cbd5e1;
        background: #ffffff;
        color: #334155;
        border-radius: 999px;
        padding: 2px 8px;
        font-size: 10.5px;
        font-weight: 600;
        cursor: pointer;
      }
      #verdok-pdf-inspector .verdok-fi-scope-btn.is-active {
        background: #0f3d7a;
        color: #ffffff;
        border-color: #0f3d7a;
      }
      #verdok-pdf-inspector .verdok-fi-tpl-list {
        flex-shrink: 0;
        display: flex;
        flex-direction: column;
        gap: 5px;
      }
      #verdok-pdf-inspector .verdok-fi-tpl-card {
        flex-shrink: 0;
        display: flex;
        align-items: flex-start;
        gap: 6px;
        padding: 6px 8px;
        border-radius: 7px;
        border: 1px solid #e2e8f0;
        background: #ffffff;
        cursor: pointer;
        text-align: left;
      }
      #verdok-pdf-inspector .verdok-fi-tpl-card:hover {
        border-color: #dc2626;
        background: #fff5f5;
      }
      #verdok-pdf-inspector .verdok-fi-tpl-main {
        flex: 1;
        min-width: 0;
      }
      #verdok-pdf-inspector .verdok-fi-tpl-meta {
        display: flex;
        align-items: center;
        gap: 5px;
        margin-bottom: 2px;
      }
      #verdok-pdf-inspector .verdok-fi-tpl-doc {
        font-size: 10px;
        color: #64748b;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      #verdok-pdf-inspector .verdok-fi-tpl-text {
        font-size: 11px;
        color: #0f172a;
        word-break: break-word;
      }
      #verdok-pdf-inspector .verdok-fi-empty {
        text-align: center;
        color: #64748b;
        font-size: 11.5px;
        padding: 14px 8px;
      }
      #verdok-pdf-inspector .verdok-fi-toast {
        flex-shrink: 0;
        padding: 6px 10px;
        font-size: 11px;
        font-weight: 700;
        background: #0f766e;
        color: #ffffff;
        text-align: center;
        border-top: 1px solid rgba(255, 255, 255, 0.18);
      }
      #verdok-pdf-inspector .verdok-fi-toast.is-warn {
        background: #b45309;
      }
      #verdok-pdf-inspector .verdok-fi-toast.is-hidden {
        display: none;
      }
      #${SLTA_SBS_OVERLAY_ID} {
        position: fixed;
        inset: 0;
        z-index: 2147480000;
        display: flex;
        flex-direction: column;
        background: #0f172a;
        color: #f8fafc;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        box-sizing: border-box;
      }
      #${SLTA_SBS_OVERLAY_ID} * {
        box-sizing: border-box;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-topbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        height: 40px;
        padding: 0 10px;
        background: linear-gradient(135deg, #0f2d59, #1e3a5f);
        border-bottom: 1px solid rgba(148, 163, 184, 0.3);
        flex-shrink: 0;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-top-left,
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-top-right {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-title {
        font-size: 12.5px;
        font-weight: 700;
        color: #ffffff;
        white-space: nowrap;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-applicant {
        font-size: 11.5px;
        color: #dbeafe;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        max-width: 42vw;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-hint {
        font-size: 10.5px;
        color: #cbd5e1;
        white-space: nowrap;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-top-btn {
        appearance: none;
        border: 1px solid rgba(255, 255, 255, 0.3);
        background: rgba(255, 255, 255, 0.14);
        color: #ffffff;
        border-radius: 6px;
        padding: 4px 10px;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        white-space: nowrap;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-top-btn:hover {
        background: rgba(255, 255, 255, 0.24);
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-top-btn.is-exit {
        background: #b91c1c;
        border-color: #f87171;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-top-btn.is-exit:hover {
        background: #991b1b;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-top-btn.is-active {
        background: #0f766e;
        border-color: #5eead4;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-grid {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 6px;
        padding: 6px;
        flex: 1;
        min-height: 0;
        overflow: hidden;
      }
      #${SLTA_SBS_OVERLAY_ID}.has-inspector-dock .verdok-sbs-grid {
        padding-right: 332px;
      }
      #${SLTA_SBS_OVERLAY_ID}.has-inspector-dock .verdok-sbs-footer {
        padding-right: 332px;
      }
      body.verdok-sbs-open .modal-backdrop {
        z-index: 2147483641 !important;
      }
      body.verdok-sbs-open .cdk-overlay-container,
      body.verdok-sbs-open .modal,
      body.verdok-sbs-open .swal2-container,
      body.verdok-sbs-open #toast-container,
      body.verdok-sbs-open .toast-container,
      body.verdok-sbs-open .ngx-toastr,
      body.verdok-sbs-open .p-toast,
      body.verdok-sbs-open .MuiSnackbar-root,
      body.verdok-sbs-open .mat-snack-bar-container,
      body.verdok-sbs-open .mat-mdc-snack-bar-container {
        z-index: 2147483644 !important;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-alert-strip {
        display: flex;
        flex-direction: column;
        gap: 2px;
        padding: 6px 12px;
        background: linear-gradient(135deg, #991b1b, #b91c1c);
        color: #ffffff;
        border-bottom: 2px solid #fecaca;
        font-size: 11.5px;
        line-height: 1.35;
        flex-shrink: 0;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-alert-strip.is-hidden {
        display: none;
      }
      #${SLTA_SBS_OVERLAY_ID}.has-inspector-dock .verdok-sbs-alert-strip {
        padding-right: 332px;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-alert-strip .verdok-ag-title {
        font-size: 12px;
        font-weight: 800;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-alert-strip .verdok-ag-sub {
        font-size: 11px;
        opacity: 0.96;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-toast-stack {
        position: fixed;
        top: 48px;
        right: 12px;
        z-index: 2147483645;
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        gap: 6px;
        max-width: min(380px, calc(100vw - 24px));
        pointer-events: none;
      }
      #${SLTA_SBS_OVERLAY_ID}.has-inspector-dock .verdok-sbs-toast-stack {
        right: 336px;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-toast {
        padding: 7px 12px;
        border-radius: 8px;
        font-size: 11.5px;
        font-weight: 700;
        line-height: 1.35;
        color: #f8fafc;
        background: #1e293b;
        border: 1px solid #475569;
        box-shadow: 0 8px 24px rgba(15, 23, 42, 0.4);
        pointer-events: auto;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-toast.is-success {
        background: #14532d;
        border-color: #4ade80;
        color: #dcfce7;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-toast.is-warn {
        background: #78350f;
        border-color: #fbbf24;
        color: #fef3c7;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-toast.is-error {
        background: #7f1d1d;
        border-color: #f87171;
        color: #fee2e2;
      }
      body.verdok-sbs-prefetching-select .cdk-overlay-container {
        opacity: 0 !important;
        pointer-events: none !important;
      }
      body.verdok-sbs-open .cdk-overlay-container:not(:has(.mat-dialog-container, .mat-mdc-dialog-container, [role="dialog"], [role="alertdialog"])) .cdk-overlay-pane:has(.mat-select-panel, .mat-mdc-select-panel, [role="listbox"]),
      body.verdok-sbs-open .cdk-overlay-container:not(:has(.mat-dialog-container, .mat-mdc-dialog-container, [role="dialog"], [role="alertdialog"])) .cdk-overlay-pane.mat-select-panel,
      body.verdok-sbs-open .cdk-overlay-container:not(:has(.mat-dialog-container, .mat-mdc-dialog-container, [role="dialog"], [role="alertdialog"])) .cdk-overlay-pane.mat-mdc-select-panel,
      body.verdok-sbs-open .cdk-overlay-container:not(:has(.mat-dialog-container, .mat-mdc-dialog-container, [role="dialog"], [role="alertdialog"])) .cdk-overlay-pane[role="listbox"],
      body.verdok-sbs-open .cdk-overlay-container:not(:has(.mat-dialog-container, .mat-mdc-dialog-container, [role="dialog"], [role="alertdialog"])) .cdk-overlay-backdrop.cdk-overlay-transparent-backdrop {
        opacity: 0 !important;
        pointer-events: none !important;
      }
      #verdok-pdf-inspector.is-sbs-docked {
        top: 46px !important;
        right: 6px !important;
        bottom: 6px !important;
        left: auto !important;
        width: 320px !important;
        max-width: 320px !important;
        height: auto !important;
        max-height: none !important;
        z-index: 2147483645 !important;
        border-radius: 8px !important;
        box-shadow: none !important;
        border-color: #334155 !important;
      }
      #verdok-pdf-inspector.is-sbs-docked .verdok-fi-head {
        cursor: default !important;
      }
      #verdok-pdf-inspector.is-sbs-docked .verdok-fi-grip {
        display: none !important;
      }
      #verdok-pdf-inspector.is-sbs-docked .verdok-fi-body {
        max-height: none;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-pane {
        display: flex;
        flex-direction: column;
        min-width: 0;
        min-height: 0;
        background: #1e293b;
        border: 1px solid #334155;
        border-radius: 8px;
        overflow: hidden;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-pane-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        min-height: 34px;
        padding: 4px 8px;
        background: #f1f5f9;
        color: #0f172a;
        border-bottom: 1px solid #cbd5e1;
        flex-shrink: 0;
        flex-wrap: wrap;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-pane-title-wrap {
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-pane-title {
        font-size: 11.5px;
        font-weight: 700;
        color: #0f172a;
        white-space: nowrap;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-status {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        appearance: none;
        border: 1px solid #cbd5e1;
        padding: 2px 9px 2px 4px;
        border-radius: 999px;
        font-size: 10.5px;
        font-weight: 700;
        white-space: nowrap;
        background: #e2e8f0;
        color: #334155;
        cursor: pointer;
        line-height: 1.25;
        transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-status:disabled {
        opacity: 0.6;
        cursor: not-allowed;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-status .verdok-sbs-switch-track {
        position: relative;
        width: 26px;
        height: 14px;
        border-radius: 999px;
        background: #94a3b8;
        flex-shrink: 0;
        transition: background 0.14s ease;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-status .verdok-sbs-switch-thumb {
        position: absolute;
        top: 2px;
        left: 2px;
        width: 10px;
        height: 10px;
        border-radius: 999px;
        background: #ffffff;
        box-shadow: 0 1px 2px rgba(15, 23, 42, 0.3);
        transition: transform 0.14s ease;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-status.is-valid {
        background: #dcfce7;
        color: #166534;
        border-color: #4ade80;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-status.is-valid .verdok-sbs-switch-track {
        background: #16a34a;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-status.is-valid .verdok-sbs-switch-thumb {
        transform: translateX(12px);
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-status.is-invalid {
        background: #fee2e2;
        color: #991b1b;
        border-color: #f87171;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-status.is-invalid .verdok-sbs-switch-track {
        background: #dc2626;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-status.is-invalid .verdok-sbs-switch-thumb {
        transform: translateX(0);
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-switch-key {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-width: 15px;
        height: 15px;
        padding: 0 3px;
        border-radius: 4px;
        font-size: 9.5px;
        font-weight: 800;
        line-height: 1;
        background: rgba(15, 23, 42, 0.08);
        color: currentColor;
        border: 1px solid currentColor;
        opacity: 0.72;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-switch-key.is-hidden {
        display: none;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-pane-actions {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        flex-wrap: wrap;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-btn {
        appearance: none;
        border: 1px solid #cbd5e1;
        background: #ffffff;
        color: #334155;
        border-radius: 999px;
        padding: 2px 8px;
        font-size: 10.5px;
        font-weight: 600;
        cursor: pointer;
        line-height: 1.3;
        white-space: nowrap;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-btn:hover {
        background: #e2e8f0;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-btn.is-active {
        background: #0f766e;
        border-color: #0f766e;
        color: #ffffff;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-btn.is-hidden {
        display: none;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-body {
        position: relative;
        flex: 1;
        min-height: 0;
        background: #1e293b;
        display: flex;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-iframe {
        width: 100%;
        height: 100%;
        border: 0;
        background: #1e293b;
        display: block;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-iframe.is-hidden {
        display: none;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-placeholder {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 100%;
        height: 100%;
        padding: 16px;
        text-align: center;
        font-size: 12.5px;
        color: #cbd5e1;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-placeholder.is-hidden {
        display: none;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-mag-host {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        flex-wrap: wrap;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-mag-host.is-hidden {
        display: none;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-hl-btn {
        padding: 2px 7px;
        font-size: 10.5px;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-mag-zoom-btn {
        padding: 2px 6px;
        font-size: 10px;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-mag-status {
        font-size: 10px;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-body .verdok-mag-stage {
        width: 100% !important;
        max-width: 100% !important;
        height: 100% !important;
        min-height: 0 !important;
        flex: 1 1 auto;
        border-radius: 0;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-tms-row {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 5px 8px;
        background: #fef2f2;
        border-bottom: 1px solid #fecaca;
        flex-shrink: 0;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-tms-row.is-hidden {
        display: none;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-tms-label {
        font-size: 10.5px;
        font-weight: 700;
        color: #991b1b;
        white-space: nowrap;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-select {
        flex: 1;
        min-width: 0;
        height: 26px;
        padding: 2px 6px;
        border-radius: 6px;
        border: 1px solid #f87171;
        background: #ffffff;
        color: #0f172a;
        font-size: 11px;
        font-weight: 500;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-footer {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 6px 8px;
        background: #0f172a;
        border-top: 1px solid #334155;
        flex-shrink: 0;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-verif-strip {
        display: flex;
        flex-direction: column;
        gap: 4px;
        padding: 6px 10px;
        border-radius: 6px;
        background: #450a0a;
        border: 1px solid #ef4444;
        border-left: 4px solid #ef4444;
        color: #fef2f2;
        user-select: text;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-verif-strip.is-hidden {
        display: none;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-verif-strip.is-sup-only {
        background: #451a03;
        border-color: #f59e0b;
        border-left-color: #f59e0b;
        color: #fef3c7;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-verif-row {
        display: flex;
        align-items: flex-start;
        gap: 8px;
        min-width: 0;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-verif-label {
        flex-shrink: 0;
        display: inline-flex;
        align-items: center;
        padding: 1px 6px;
        border-radius: 4px;
        background: #dc2626;
        color: #ffffff;
        font-size: 10px;
        font-weight: 800;
        letter-spacing: 0.25px;
        text-transform: uppercase;
        white-space: nowrap;
        margin-top: 1px;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-verif-body {
        flex: 1;
        min-width: 0;
        max-height: 74px;
        overflow-y: auto;
        font-size: 11.5px;
        font-weight: 600;
        line-height: 1.35;
        color: #fff1f2;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-verif-text {
        display: block;
        white-space: pre-wrap;
        word-break: break-word;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-verif-empty {
        font-style: italic;
        font-weight: 500;
        color: #fecaca;
        opacity: 0.9;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-verif-doc-list {
        margin: 2px 0 0;
        padding-left: 16px;
        font-size: 11px;
        font-weight: 600;
        color: #fecaca;
        line-height: 1.32;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-verif-doc-list li {
        margin-top: 1px;
        word-break: break-word;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-verif-copy {
        flex-shrink: 0;
        appearance: none;
        border: 1px solid #fca5a5;
        border-radius: 4px;
        background: #7f1d1d;
        color: #fef2f2;
        font-size: 10px;
        font-weight: 700;
        padding: 2px 8px;
        cursor: pointer;
        white-space: nowrap;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-verif-copy:hover {
        background: #991b1b;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-verif-sup-note {
        padding: 3px 7px;
        border-radius: 4px;
        border: 1px solid #d97706;
        background: rgba(120, 53, 15, 0.72);
        font-size: 11px;
        line-height: 1.32;
        color: #fef3c7;
        white-space: pre-wrap;
        word-break: break-word;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-verif-sup-note strong {
        color: #fde68a;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-ta-wrap {
        display: flex;
        align-items: flex-start;
        gap: 8px;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-ta-wrap.is-hidden {
        display: none;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-ta-label {
        font-size: 11px;
        font-weight: 700;
        color: #fca5a5;
        white-space: nowrap;
        padding-top: 5px;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-textarea {
        flex: 1;
        min-width: 0;
        min-height: 46px;
        max-height: 110px;
        resize: vertical;
        padding: 6px 8px;
        border-radius: 6px;
        border: 1px solid #64748b;
        background: #ffffff;
        color: #0f172a;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 11.5px;
        line-height: 1.35;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-textarea:focus {
        outline: 2px solid #38bdf8;
        border-color: #38bdf8;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-action-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-summary-pill {
        display: inline-flex;
        align-items: center;
        flex-wrap: wrap;
        min-width: 0;
        padding: 3px 9px;
        border-radius: 999px;
        font-size: 11px;
        font-weight: 700;
        line-height: 1.25;
        background: #334155;
        color: #e2e8f0;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-summary-pill.is-ms {
        background: #14532d;
        color: #bbf7d0;
        border: 1px solid #22c55e;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-summary-pill.is-tms {
        background: #7f1d1d;
        color: #fecaca;
        border: 1px solid #ef4444;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-summary-pill.is-warn {
        background: #78350f;
        color: #fef3c7;
        border: 1px solid #f59e0b;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-action-btn.is-sup-recommended-ok {
        box-shadow: 0 0 0 2px #4ade80, 0 0 10px rgba(74, 222, 128, 0.55);
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-action-btn.is-sup-recommended-koreksi {
        box-shadow: 0 0 0 2px #f87171, 0 0 10px rgba(248, 113, 113, 0.55);
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-action-btns {
        display: inline-flex;
        align-items: center;
        gap: 6px;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-action-btn {
        appearance: none;
        border: 1px solid rgba(255, 255, 255, 0.25);
        border-radius: 6px;
        padding: 5px 12px;
        font-size: 11.5px;
        font-weight: 700;
        cursor: pointer;
        white-space: nowrap;
        color: #ffffff;
        background: #334155;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-action-btn:hover:not(:disabled) {
        filter: brightness(1.1);
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-action-btn:disabled {
        opacity: 0.45;
        cursor: not-allowed;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-action-btn.is-draft {
        background: #1d4ed8;
        border-color: #60a5fa;
      }
      #${SLTA_SBS_OVERLAY_ID} .verdok-sbs-action-btn.is-submit {
        background: #15803d;
        border-color: #4ade80;
      }
    `;
    if (isNew) {
      document.head.appendChild(style);
    }
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  /**
   * Event-driven DOM condition waiter backed by MutationObserver (+ safety poll fallback).
   * Resolves in <5ms the exact frame React/MUI mounts or updates target elements.
   */
  function waitForCondition(checkFn, timeoutMs = 2000, pollIntervalMs = 60) {
    const immediate = checkFn();
    if (immediate) return Promise.resolve(immediate);

    return new Promise((resolve) => {
      let settled = false;
      const done = (val) => {
        if (settled) return;
        settled = true;
        obs.disconnect();
        clearInterval(intervalId);
        clearTimeout(timeoutId);
        resolve(val);
      };

      const check = () => {
        try {
          const v = checkFn();
          if (v) done(v);
        } catch {
          // ignore transient DOM errors
        }
      };

      const obs = new MutationObserver(check);
      if (document.body) {
        obs.observe(document.body, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ["src", "data", "style", "class", "aria-expanded", "open", "data-state", "hidden"],
        });
      }
      const intervalId = setInterval(check, pollIntervalMs);
      const timeoutId = setTimeout(() => done(null), timeoutMs);
    });
  }

  function isPageLevelApplicantWrapper(node, txt) {
    if (!node || node === document.body || node === document.documentElement) return true;
    const tag = String(node.tagName || "").toUpperCase();
    if (tag === "MAIN" || tag === "BODY" || tag === "HTML") return true;
    if (
      /Filter\s+Data\s*:|Klik\s+di\s+sini\s+untuk\s+memfilter|Daftar\s+Pelamar|Verifikasi\s+Saya|Kembali\s+ke\s+Portal|Data\s+Tidak\s+Ditemukan/i.test(
        txt
      )
    ) {
      return true;
    }
    if (/Nomor\s+Registrasi[\s\S]*Nomor\s+Registrasi/i.test(txt)) return true;
    if (typeof node.querySelector === "function") {
      if (node.querySelector('select, [role="combobox"], [aria-haspopup="listbox"], .MuiSelect-select')) {
        return true;
      }
    }
    if (typeof node.querySelectorAll === "function") {
      const hasRefreshBtn = Array.from(node.querySelectorAll('button, a, [role="button"]')).some((b) =>
        /^(?:(?:refresh|sync|autorenew|cached|loop)\s+)?(?:Refresh(?:\s+Data)?|Muat\s+Ulang)$/i.test(
          (b.innerText || b.textContent || "").replace(/\s+/g, " ").trim()
        )
      );
      if (hasRefreshBtn) return true;
    }
    return false;
  }

  function findApplicantCards() {
    // Match cards on Daftar Pelamar: containers holding a VERIFIKASI button + NIK + Nomor Registrasi
    const buttons = Array.from(document.querySelectorAll("button, a")).filter((el) =>
      /^\s*VERIFIKASI\s*$/i.test(el.innerText || "")
    );
    const cards = [];
    const seen = new Set();

    for (const btn of buttons) {
      let node = btn.parentElement;
      let best = null;
      for (let depth = 0; depth < 7 && node && node !== document.body; depth++) {
        const txt = node.innerText || "";
        if (isPageLevelApplicantWrapper(node, txt)) {
          break;
        }
        const hasNik = /\b\d{16}\b/.test(txt);
        const hasReg = /Nomor\s+Registrasi/i.test(txt);
        if (hasNik && hasReg) {
          // Ensure we didn't climb up to the grid wrapper containing multiple cards
          const verifCount = Array.from(node.querySelectorAll("button, a")).filter((b) =>
            /^\s*VERIFIKASI\s*$/i.test(b.innerText || "")
          ).length;
          if (verifCount === 1) {
            if (!best || txt.trim() !== (best.innerText || "").trim()) {
              best = node;
            }
          } else {
            break;
          }
        }
        node = node.parentElement;
      }
      if (best && !seen.has(best)) {
        seen.add(best);
        const txt = best.innerText || "";
        const nikMatch = txt.match(/NIK\s*[:\n\r\s]+(\d{16})/i) || txt.match(/\b(\d{16})\b/);
        const regMatch = txt.match(/Nomor\s+Registrasi\s*[:\n\r\s]+(\d{12,20})/i);
        cards.push({
          el: best,
          nik: nikMatch ? nikMatch[1] : "",
          noRegister: regMatch ? regMatch[1] : "",
        });
      }
    }
    return cards;
  }

  function extractLockerNameFromText(txt) {
    const raw = String(txt || "").replace(/\s+/g, " ").trim();
    if (!raw) return "";
    const m =
      raw.match(/sedang\s+(?:di)?supervisi\s+oleh\s+supervisor\s+lain\s*[,:\-]\s*([^\n\r.;]+)/i) ||
      raw.match(/supervisor\s+lain\s*[,:\-]\s*([^\n\r.;]+)/i) ||
      raw.match(/sedang\s+diverifikasi\s+oleh\s+verifikator\s+lain\s*[,:\-]\s*([^\n\r.;]+)/i) ||
      raw.match(/verifikator\s+lain\s*[,:\-]\s*([^\n\r.;]+)/i) ||
      raw.match(/dikunci\s+oleh\s*[:\-]?\s*([^\n\r.;]+)/i);
    return m ? String(m[1] || "").trim().slice(0, 80) : "";
  }

  function formatLockAge(at) {
    const sec = Math.max(0, Math.floor((Date.now() - (at || Date.now())) / 1000));
    if (sec < 5) return "baru saja";
    if (sec < 60) return `${sec} dtk lalu`;
    const min = Math.floor(sec / 60);
    return `${min} mnt lalu`;
  }

  function getLockedCardRecord(nik, noRegister) {
    const now = Date.now();
    for (const k of [nik, noRegister]) {
      const key = String(k || "").trim();
      if (!key) continue;
      const rec = lockedCardInfoByKey.get(key);
      if (rec) {
        if (now - rec.at > LOCKED_CARD_TTL_MS) {
          lockedCardInfoByKey.delete(key);
        } else {
          return rec;
        }
      }
    }
    return null;
  }

  function applyLockBadgeToCard(cardInfo) {
    if (!cardInfo?.el) return;
    const rec = getLockedCardRecord(cardInfo.nik, cardInfo.noRegister);
    const existing = cardInfo.el.querySelector(`:scope > .${LOCK_BADGE_CLASS}`);
    if (!rec || !rec.lockedBy) {
      if (existing) existing.remove();
      cardInfo.el.classList.remove("verdok-card-locked");
      return;
    }
    injectStyles();
    cardInfo.el.classList.add("verdok-card-locked");
    let badge = existing;
    if (!badge) {
      badge = document.createElement("div");
      badge.className = LOCK_BADGE_CLASS;
      const topBadge = cardInfo.el.querySelector(`:scope > .${BADGE_CLASS}`);
      if (topBadge && topBadge.nextSibling) {
        cardInfo.el.insertBefore(badge, topBadge.nextSibling);
      } else if (topBadge) {
        cardInfo.el.appendChild(badge);
      } else {
        cardInfo.el.prepend(badge);
      }
    }
    badge.title = rec.message || `Sedang diverifikasi oleh ${rec.lockedBy}`;
    let whoEl = badge.querySelector(".verdok-lock-who");
    let timeEl = badge.querySelector(".verdok-lock-time");
    if (!whoEl || !timeEl) {
      badge.textContent = "";
      whoEl = document.createElement("span");
      whoEl.className = "verdok-lock-who";
      timeEl = document.createElement("span");
      timeEl.className = "verdok-lock-time";
      badge.appendChild(whoEl);
      badge.appendChild(timeEl);
    }
    const nextWho = `🔒 Dikunci: ${rec.lockedBy}`;
    const nextTime = formatLockAge(rec.at);
    if (whoEl.textContent !== nextWho) whoEl.textContent = nextWho;
    if (timeEl.textContent !== nextTime) timeEl.textContent = nextTime;
  }

  function applyLockBadgesToVisibleCards() {
    if (lockedCardInfoByKey.size === 0) return;
    const cards = findApplicantCards();
    for (const c of cards) {
      applyLockBadgeToCard(c);
    }
  }

  function recordLockedCard({ nik = "", noRegister = "", lockedBy = "", message = "", applyNow = true } = {}) {
    const who = String(lockedBy || "").trim() || extractLockerNameFromText(message);
    if (!who) return false;
    const cleanNik = String(nik || "").trim();
    const cleanReg = String(noRegister || "").trim();
    if (!cleanNik && !cleanReg) return false;
    const rec = { lockedBy: who, message: String(message || "").trim(), at: Date.now() };
    if (cleanNik) lockedCardInfoByKey.set(cleanNik, rec);
    if (cleanReg) lockedCardInfoByKey.set(cleanReg, rec);
    if (lockedCardInfoByKey.size > 400) {
      const oldestKey = lockedCardInfoByKey.keys().next().value;
      if (oldestKey) lockedCardInfoByKey.delete(oldestKey);
    }
    if (applyNow) {
      applyLockBadgesToVisibleCards();
    }
    return true;
  }

  function applyCardBadge(cardInfo, rec) {
    const { el } = cardInfo;
    el.classList.remove("verdok-card-khusus", "verdok-card-umum", "verdok-card-hidden");

    let badge = el.querySelector(`:scope > .${BADGE_CLASS}`);
    if (!badge) {
      badge = document.createElement("div");
      badge.className = BADGE_CLASS;
      el.prepend(badge);
    }

    if (!rec) {
      badge.className = `${BADGE_CLASS} verdok-unknown`;
      badge.innerHTML = `<span>⚪ Belum ada di Excel</span><span class="verdok-sub">(Klik Get Excel Terbaru di Co-Pilot)</span>`;
      return;
    }

    el.dataset.verdokJabatan = rec.jabatan || "";
    el.dataset.verdokPendidikan = rec.pendidikan || "";
    el.dataset.verdokIsUmum = rec.is_umum ? "1" : "0";

    const extraParts = [];
    if (rec.pendidikan) extraParts.push(rec.pendidikan);
    if (rec.ipk) extraParts.push(`IPK ${rec.ipk}`);
    if (rec.tgl_lahir_ktp && rec.tgl_lahir_ijazah && rec.tgl_lahir_ktp !== rec.tgl_lahir_ijazah) {
      extraParts.push("⚠️ Beda Tgl Lahir KTP/Ijazah");
    }
    const extraHtml = extraParts.length
      ? `<span class="verdok-sub">• ${extraParts.join(" • ")}</span>`
      : "";

    if (rec.is_umum) {
      badge.className = `${BADGE_CLASS} verdok-umum`;
      badge.innerHTML = `<span>🟢 UMUM</span>${extraHtml}`;
      el.classList.add("verdok-card-umum");
    } else {
      const jf = rec.jenis_formasi || "KHUSUS";
      const disab = rec.jenis_disabilitas && !/non/i.test(rec.jenis_disabilitas)
        ? ` (${rec.jenis_disabilitas})`
        : "";
      badge.className = `${BADGE_CLASS} verdok-khusus`;
      badge.innerHTML = `<span>⛔ KHUSUS: ${jf}${disab}</span>${extraHtml}`;
      el.classList.add("verdok-card-khusus");
      if (hideKhusus) {
        el.classList.add("verdok-card-hidden");
      }
    }
  }

  async function badgeDashboardCards(force = false) {
    if (isBadging) return;
    const cards = findApplicantCards();
    if (!cards.length) return;
    injectStyles();

    if (force) {
      badgeVersion += 1;
      pelamarCache.clear();
      pelamarCacheLoaded = false;
    }
    const pending = cards.filter((c) => {
      const key = `${c.nik}|${c.noRegister}|${hideKhusus ? 1 : 0}|${badgeVersion}`;
      return c.el.dataset.verdokKey !== key;
    });
    if (!pending.length) return;

    const missingNiks = [];
    const missingRegs = [];
    for (const c of pending) {
      const hasCached =
        pelamarCacheLoaded &&
        ((c.nik && pelamarCache.has(c.nik)) || (c.noRegister && pelamarCache.has(c.noRegister)));
      if (!hasCached) {
        if (c.nik) missingNiks.push(c.nik);
        if (c.noRegister) missingRegs.push(c.noRegister);
      }
    }

    isBadging = true;
    try {
      if (missingNiks.length || missingRegs.length || !pelamarCacheLoaded) {
        const resp = await chrome.runtime.sendMessage({
          type: "LOOKUP_PELAMAR",
          niks: missingNiks.length ? missingNiks : pending.map((c) => c.nik).filter(Boolean),
          noRegisters: missingRegs.length ? missingRegs : pending.map((c) => c.noRegister).filter(Boolean),
        });
        if (!resp?.ok || !resp.loaded) return;
        pelamarCacheLoaded = true;
        const results = resp.results || {};
        for (const c of pending) {
          const rec = results[c.nik] || results[c.noRegister] || null;
          if (c.nik) pelamarCache.set(c.nik, rec);
          if (c.noRegister) pelamarCache.set(c.noRegister, rec);
        }
      }
      for (const card of pending) {
        const rec =
          (card.nik && pelamarCache.get(card.nik)) ||
          (card.noRegister && pelamarCache.get(card.noRegister)) ||
          null;
        applyCardBadge(card, rec);
        applyLockBadgeToCard(card);
        card.el.dataset.verdokKey = `${card.nik}|${card.noRegister}|${hideKhusus ? 1 : 0}|${badgeVersion}`;
      }
    } catch {
      // Local server offline — silently skip
    } finally {
      setTimeout(() => {
        isBadging = false;
      }, 60);
    }
  }

  function scheduleBadgeScan() {
    if (isBadging) return;
    clearTimeout(badgeTimer);
    badgeTimer = setTimeout(() => badgeDashboardCards(false), 180);
  }

  // Load saved toggle preferences
  chrome.storage?.local?.get(["hideKhusus", "autoPdfMagnifier", "sltaSideBySidePdf", ACTION_SHORTCUTS_STORAGE_KEY, SUP_ACTION_SHORTCUTS_STORAGE_KEY], (res) => {
    hideKhusus = Boolean(res?.hideKhusus);
    if (typeof res?.autoPdfMagnifier === "boolean") {
      autoPdfMagnifierEnabled = res.autoPdfMagnifier;
    }
    sltaSideBySideEnabled = Boolean(res?.sltaSideBySidePdf);
    if (res?.[ACTION_SHORTCUTS_STORAGE_KEY]) {
      applyActionShortcuts(res[ACTION_SHORTCUTS_STORAGE_KEY]);
    }
    if (res?.[SUP_ACTION_SHORTCUTS_STORAGE_KEY]) {
      applySupActionShortcuts(res[SUP_ACTION_SHORTCUTS_STORAGE_KEY]);
    }
    if (/\/detail(?:[/?#]|$)/i.test(window.location?.href || "")) {
      if (autoPdfMagnifierEnabled) {
        schedulePdfViewerScan();
      } else {
        setTimeout(() => applyAutoPdfMagnifierToVisibleViewers(), 0);
      }
      if (sltaSideBySideEnabled) {
        scheduleSltaSbsSync(80);
      }
    }
    scheduleBadgeScan();
  });

  chrome.storage?.onChanged?.addListener?.((changes, area) => {
    if (area !== "local") return;
    if (changes?.autoPdfMagnifier && typeof changes.autoPdfMagnifier.newValue === "boolean") {
      setAutoPdfMagnifierEnabled(changes.autoPdfMagnifier.newValue);
    }
    if (changes?.sltaSideBySidePdf && typeof changes.sltaSideBySidePdf.newValue === "boolean") {
      setSltaSideBySideEnabled(changes.sltaSideBySidePdf.newValue);
    }
    if (changes?.[ACTION_SHORTCUTS_STORAGE_KEY]) {
      applyActionShortcuts(changes[ACTION_SHORTCUTS_STORAGE_KEY].newValue);
    }
    if (changes?.[SUP_ACTION_SHORTCUTS_STORAGE_KEY]) {
      applySupActionShortcuts(changes[SUP_ACTION_SHORTCUTS_STORAGE_KEY].newValue);
    }
  });

  // Re-badge when SSCASN renders new cards (pagination / filter / SPA navigation)
  // and auto-frame newly mounted PDF viewers on /detail pages (manual clicks too).
  const observer = new MutationObserver((mutations) => {
    let hasAddedElement = false;
    let hasViewerMutation = false;
    for (const m of mutations) {
      if (m.target?.closest?.(`#${SLTA_SBS_OVERLAY_ID}`)) {
        continue;
      }
      if (m.type === "attributes") {
        const tag = String(m.target?.tagName || "").toUpperCase();
        if (tag === "IFRAME" || tag === "EMBED" || tag === "OBJECT") {
          hasViewerMutation = true;
        }
        continue;
      }
      if (m.target?.classList?.contains?.(BADGE_CLASS) || m.target?.closest?.(`.${BADGE_CLASS}`)) {
        continue;
      }
      for (const n of Array.from(m.addedNodes || [])) {
        if (n.nodeType !== 1) continue;
        if (n.id === AGE_GUARD_BANNER_ID || n.id === AGE_GUARD_MODAL_ID || n.id === SLTA_SBS_OVERLAY_ID) {
          continue;
        }
        if (!n.classList?.contains(BADGE_CLASS) && !n.closest?.(`.${BADGE_CLASS}`)) {
          hasAddedElement = true;
        }
        const tag = String(n.tagName || "").toUpperCase();
        if (
          tag === "IFRAME" ||
          tag === "EMBED" ||
          tag === "OBJECT" ||
          (typeof n.querySelector === "function" &&
            n.querySelector("iframe[src], embed[src], object[data]"))
        ) {
          hasViewerMutation = true;
        }
      }
    }
    if (!isBadging && hasAddedElement) {
      scheduleBadgeScan();
      scheduleAgeGuardRefresh();
    }
    if (hasViewerMutation) schedulePdfViewerScan();
    checkDetailCloseNavigation();
    if (!isDetailPageUrl() && (activeMagnifierViewers.size > 0 || activeMagnifierViewer)) {
      hideMagnifierLens();
      activeMagnifierViewers.clear();
      activeMagnifierViewer = null;
    }
    if (!isDetailPageUrl()) {
      resetSltaSbsState();
    }
    if (isSupervisorListUrl()) {
      if (apiDirectWonTarget) {
        tryClickApiWonCard();
      }
    }
    if (isListPageUrl()) {
      updateRefreshTrackState(hasAddedElement);
      if (hasAddedElement && lockedCardInfoByKey.size > 0) {
        applyLockBadgesToVisibleCards();
      }
      if (apiDirectWonTarget) {
        tryClickApiWonCard();
      }
      if (hasAddedElement && fastRoamConfig.enabled && fastRoamConfig.lastClickedNik && !apiDirectBatchInFlight && !apiDirectWonTarget) {
        tryFastRoamOnListError();
      }
      if (fastClaimConfig.enabled && !apiDirectBatchInFlight && !apiDirectWonTarget) {
        tryFastClaimOnList("observer");
      }
    } else if (isDetailPageUrl()) {
      stopRapidBurstSweep();
      clearApiDirectRuntime({ disableHook: true });
      disarmFastClaim();
      disarmFastRoam();
      fastClaimClickGuardUntil = 0;
      if (hasAddedElement && floatingInspectorState.verifInfo?.is_selesai && !floatingInspectorState.verifInfo?.oleh) {
        scheduleBegalanVerifRefresh();
      }
      if (sltaSideBySideEnabled && (hasAddedElement || hasViewerMutation)) {
        scheduleSltaSbsSync();
        if (hasAddedElement && isSltaSbsOverlayVisible()) {
          for (const m of mutations) {
            for (const n of Array.from(m.addedNodes || [])) {
              mirrorExternalToastToSbs(n);
            }
          }
        }
      }
    }
  });
  if (document.body) {
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["src", "data", "disabled", "aria-disabled"],
    });
    schedulePdfViewerScan();
  }

  function dmyToIso(dmy) {
    if (!dmy) return "";
    const m = dmy.match(/(\d{1,2})[-/.](\d{1,2})[-/.](19\d{2}|20\d{2})/);
    if (!m) return "";
    return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  }

  function collectLeafCells() {
    const out = [];
    const nodes = document.querySelectorAll("td, th, div");
    for (let i = 0; i < nodes.length; i++) {
      const el = nodes[i];
      if (el.children.length > 0) continue;
      const txt = (el.textContent || "").trim();
      if (txt) out.push({ el, text: txt });
    }
    return out;
  }

  function readTableFieldFromCells(cells, labelRegex) {
    for (let i = 0; i < cells.length; i++) {
      if (labelRegex.test(cells[i].text)) {
        const next = cells[i].el.nextElementSibling;
        if (next) {
          const val = (next.textContent || "").trim();
          if (val) return val;
        }
      }
    }
    return "";
  }

  const SCRAPED_NAMA_STATUS_TOKEN_SRC =
    "(?:butuh\\s+koreksi|koreksi|memenuhi\\s+syarat|tidak\\s+memenuhi(?:\\s+syarat)?|tidak\\s+valid|valid|tms|ms|terverifikasi|diverifikasi|verifikasi|supervisi|disetujui|ditolak|selesai|sudah|belum|sedang|diproses|proses|menunggu|pending|perbaikan|perlu\\s+perbaikan|hasil\\s+verifikasi|hasil\\s+supervisi|draf|draft|baru|terkunci|reset|direset|simpan|disimpan)";
  const SCRAPED_NAMA_STATUS_RE = new RegExp(
    `^\\(?${SCRAPED_NAMA_STATUS_TOKEN_SRC}(?:(?:\\s*[-–—/:|(),_]+\\s*|\\s+)${SCRAPED_NAMA_STATUS_TOKEN_SRC})*\\)?$`,
    "i"
  );
  const SCRAPED_NAMA_SINGLE_RE =
    /^(?:pria|wanita|laki[\s\-]?laki|perempuan|belum[\s_]?kawin|kawin|cerai(?:\s+hidup|\s+mati)?|informasi\s+kunci\s+dokumen|buka\s+kunci\s+verifikasi)$/i;

  function cleanScrapedNama(raw) {
    const s = String(raw || "").replace(/^[\s:;=\-–—]+|[\s:;=\-–—]+$/g, "").trim();
    if (!s || s.length < 2 || s.length > 80) return "";
    if (/^[-—–:]+$/.test(s) || /\d{4,}/.test(s) || /^\d{1,2}[-/]\d{1,2}[-/]\d{2,4}$/.test(s)) return "";
    if (/^(?:verifikasi|pelamar|daftar|nik|detail|data|status|formasi|jabatan|instansi|no\.?\s*reg|nomor\s+registrasi|tempat|tgl|tanggal)\b/i.test(s)) {
      return "";
    }
    if (SCRAPED_NAMA_STATUS_RE.test(s) || SCRAPED_NAMA_SINGLE_RE.test(s)) {
      return "";
    }
    return s;
  }

  function normalizeVerifHasil(raw) {
    const s = String(raw || "").replace(/[\s\u00a0]+/g, " ").trim().toUpperCase();
    if (!s) return "";
    if (/TIDAK\s+MEMENUHI|^TMS$/.test(s)) return "TMS";
    if (/MEMENUHI|^MS$/.test(s)) return "MS";
    return s;
  }

  function normalizeVerifInfo(raw) {
    if (!raw || typeof raw !== "object") return null;
    const isSelesai = Boolean(raw.is_selesai ?? raw.isSelesai);
    const statusBadge = String(raw.status_badge ?? raw.statusBadge ?? "").replace(/[\s\u00a0]+/g, " ").trim();
    const oleh = String(raw.oleh || "").replace(/[\s\u00a0]+/g, " ").trim();
    const waktu = String(raw.waktu || "").replace(/[\s\u00a0]+/g, " ").trim();
    const hasil = normalizeVerifHasil(raw.hasil);
    if (!isSelesai && !statusBadge && !oleh && !waktu && !hasil) return null;
    return {
      is_selesai: isSelesai,
      status_badge: statusBadge,
      oleh,
      waktu,
      hasil,
    };
  }

  const VERIF_OLEH_DATE_SRC =
    "(?:\\d{1,2}[-/.]\\d{1,2}[-/.]\\d{4}|\\d{4}[-/.]\\d{1,2}[-/.]\\d{1,2}|\\d{1,2}\\s+(?:jan|feb|mar|apr|mei|may|jun|jul|agu|agt|aug|sep|okt|oct|nov|des|dec)[a-z]*\\s+\\d{4})";
  const VERIF_OLEH_TIME_SRC = "(?:\\s+\\d{1,2}[:.]\\d{2}(?:[:.]\\d{2})?(?:\\s+(?:WIB|WITA|WIT))?)?";
  const VERIF_OLEH_HASIL_SRC = "(?:\\s*[:\\-–—•|]?\\s*(MS|TMS|Memenuhi\\s+Syarat|Tidak\\s+Memenuhi(?:\\s+Syarat)?)\\b)?";
  const VERIF_OLEH_RE = new RegExp(
    `\\b(?:di)?verifikasi\\s+oleh\\s*[:\\-–—]?\\s*([A-Za-z][A-Za-z.'\`,\\-()\\s]{1,90}?)(?:\\s*[:\\-–—•|]\\s*|\\s+)(${VERIF_OLEH_DATE_SRC}${VERIF_OLEH_TIME_SRC})${VERIF_OLEH_HASIL_SRC}`,
    "i"
  );
  const VERIF_OLEH_BAD_NAME_RE = /\b(?:supervisi|alasan|hasil\s+verifikasi|belum\s+dilakukan|nama|nik|tgl\s+lahir|tanggal\s+lahir|ijazah|ktp)\b/i;

  function cleanVerifText(raw) {
    return String(raw || "")
      .replace(/[\u200b-\u200f\ufeff]/g, "")
      .replace(/[\s\u00a0]+/g, " ")
      .trim();
  }

  function collectElementTextSpaced(root) {
    if (!root) return "";
    const parts = [];
    const walk = (node) => {
      if (!node) return;
      if (node.nodeType === 3) {
        const t = cleanVerifText(node.nodeValue || node.textContent || "");
        if (t) parts.push(t);
        return;
      }
      if (node.nodeType === 1) {
        const tag = String(node.tagName || "").toUpperCase();
        if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT") return;
        if (node.id === FLOATING_INSPECTOR_ID || node.id === SLTA_SBS_OVERLAY_ID) return;
      }
      const kids = node.childNodes && node.childNodes.length ? node.childNodes : node.children;
      if (kids && kids.length) {
        for (let i = 0; i < kids.length; i++) walk(kids[i]);
      } else if (node.textContent) {
        const t = cleanVerifText(node.textContent);
        if (t) parts.push(t);
      }
    };
    walk(root);
    return parts.join(" ").replace(/[\s\u00a0]+/g, " ").trim();
  }

  function scrapeVerifInfoFromText(rawText, leafCells = [], { hasKoreksiBadge = false } = {}) {
    const text = String(rawText || "").replace(/[\u200b-\u200f\ufeff]/g, "");
    if (!text) {
      return { is_selesai: false, status_badge: "", oleh: "", waktu: "", hasil: "" };
    }
    const headerSlice = text.slice(0, 1500);
    const hasKoreksi =
      Boolean(hasKoreksiBadge) ||
      /\b(?:BUTUH\s+)?KOREKSI\b/i.test(headerSlice) ||
      /Alasan\s+tidak\s+lulus\s+supervisi\s*[:\-]?\s*[^\s\-]/i.test(text) ||
      /Supervisi\s+oleh\b[^\r\n]*\b(?:Butuh\s+Koreksi|Koreksi|Perbaikan)\b/i.test(text) ||
      (Array.isArray(leafCells) && leafCells.some((c) => /^(?:BUTUH\s+)?KOREKSI$/i.test(String(c?.text || ""))));

    const selesaiRe = /\b(?:SELESAI|SUDAH(?:\s+DIVERIFIKASI)?|TERVERIFIKASI)\s*(?:[-–—:]\s*|\s+)(MS|TMS)\b/i;
    const selesaiExactRe = /^(?:SELESAI|SUDAH(?:\s+DIVERIFIKASI)?|TERVERIFIKASI)\s*(?:[-–—:]\s*|\s+)(MS|TMS)$/i;
    const headerBadgeMatch = headerSlice.match(selesaiRe);
    const cellBadge = Array.isArray(leafCells)
      ? leafCells.find((c) => selesaiExactRe.test(String(c?.text || "").trim()))
      : null;
    const cellBadgeMatch = cellBadge ? String(cellBadge.text || "").trim().match(selesaiExactRe) : null;
    const statusBadgeMatch = headerBadgeMatch || cellBadgeMatch;
    const statusBadge = statusBadgeMatch
      ? cleanVerifText(statusBadgeMatch[0]).toUpperCase()
      : "";
    const statusBadgeHasil = statusBadgeMatch ? normalizeVerifHasil(statusBadgeMatch[1]) : "";

    const verifOlehMatch = text.match(VERIF_OLEH_RE);
    const rawOleh = verifOlehMatch ? cleanVerifText(verifOlehMatch[1]) : "";
    const oleh = rawOleh && rawOleh.length <= 80 && !VERIF_OLEH_BAD_NAME_RE.test(rawOleh) ? rawOleh : "";
    const waktu = oleh && verifOlehMatch ? cleanVerifText(verifOlehMatch[2]) : "";
    const hasil =
      normalizeVerifHasil(oleh && verifOlehMatch ? verifOlehMatch[3] : "") ||
      statusBadgeHasil;

    const isSelesai =
      !hasKoreksi &&
      Boolean(statusBadge || (oleh && waktu && hasil));

    return {
      is_selesai: isSelesai,
      status_badge: statusBadge,
      oleh,
      waktu,
      hasil,
    };
  }

  function scrapeVerifInfoFromDom(leafCells = [], { hasKoreksiBadge = false, bodyText = "" } = {}) {
    const primaryText = bodyText || (document.body ? document.body.innerText || "" : "");
    const primary = scrapeVerifInfoFromText(primaryText, leafCells, { hasKoreksiBadge });
    if (primary.is_selesai && primary.oleh && primary.waktu) {
      return primary;
    }
    if (!document.body) return primary;
    const spacedText = collectElementTextSpaced(document.body);
    if (!spacedText) return primary;
    const secondary = scrapeVerifInfoFromText(spacedText, leafCells, { hasKoreksiBadge });
    if (!primary.is_selesai && secondary.is_selesai) return secondary;
    if (primary.is_selesai && secondary.is_selesai) {
      const mergedOleh = primary.oleh || secondary.oleh;
      const mergedWaktu = primary.waktu || secondary.waktu;
      const mergedHasil = primary.hasil || secondary.hasil;
      const mergedBadge = primary.status_badge || secondary.status_badge;
      return {
        is_selesai: true,
        status_badge: mergedBadge,
        oleh: mergedOleh,
        waktu: mergedWaktu,
        hasil: mergedHasil,
      };
    }
    return primary;
  }

  let begalanVerifRefreshTimer = null;
  function scheduleBegalanVerifRefresh() {
    if (begalanVerifRefreshTimer) return;
    begalanVerifRefreshTimer = setTimeout(() => {
      begalanVerifRefreshTimer = null;
      if (!isDetailPageUrl() || isSupervisorPageUrl()) return;
      const cur = normalizeVerifInfo(floatingInspectorState.verifInfo);
      if (!cur?.is_selesai || (cur.oleh && cur.waktu)) return;
      const live = scrapeVerifInfoFromDom();
      if (live.is_selesai && ((live.oleh && !cur.oleh) || (live.waktu && !cur.waktu))) {
        floatingInspectorState.verifInfo = live;
        if (lastDetailIdentity && (!lastDetailIdentity.url || lastDetailIdentity.url === (window.location?.href || ""))) {
          lastDetailIdentity.verif_info = live;
        }
        renderFloatingInspector();
      }
    }, 150);
  }

  function isPlaceholderVerifReason(val) {
    const clean = String(val || "")
      .replace(/\s+/g, " ")
      .replace(/^[:\-–—\s]+/, "")
      .trim();
    if (!clean) return true;
    return /^(?:[-–—.]+|n\/?a|null|undefined|tidak\s+ada|belum\s+ada|kosong)$/i.test(clean);
  }

  const VERIF_SECTION_STOP_RE =
    /^(?:Supervisi\s+oleh|Alasan\s+tidak\s+lulus\s+supervisi|HASIL\s+SUPERVISI|HASIL\s+VERIFIKASI|Verifikasi\s+oleh|Status\s+Supervisi|Status\s+Verifikasi|Catatan\s+(?:Koreksi|Supervisi)|Dokumen\s+(?:Persyaratan|Unggahan)|Daftar\s+Dokumen|Biodata|Informasi\s+Pelamar|KOREKSI\b|SETUJU\b|SIMPAN\b|SUBMIT\b|TUTUP\b|KEMBALI\b|CEK\s+ULANG\b|BUKA\s+KUNCI\b)/i;

  function extractLabeledMultilineText(normText, labelPatterns) {
    const lines = String(normText || "").split(/\r?\n/);
    for (const pat of labelPatterns) {
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line) continue;
        const m = line.match(pat);
        if (!m) continue;
        const parts = [];
        const inlineRest = String(m[1] || "").replace(/^[:\-–—\s]+/, "").trim();
        if (inlineRest) {
          if (VERIF_SECTION_STOP_RE.test(inlineRest)) continue;
          parts.push(inlineRest);
        }
        let totalLen = inlineRest.length;
        let seenBlankAfterContent = false;
        for (let j = i + 1; j < lines.length && parts.length < 8 && totalLen < 900; j++) {
          const nextLine = lines[j].trim();
          if (!nextLine) {
            if (parts.length > 0) seenBlankAfterContent = true;
            continue;
          }
          if (VERIF_SECTION_STOP_RE.test(nextLine)) break;
          if (seenBlankAfterContent && parts.length > 0) break;
          if (parts.length === 0 && /^[:\-–—]+$/.test(nextLine)) continue;
          parts.push(nextLine);
          totalLen += nextLine.length;
        }
        const joined = parts.join("\n").trim();
        if (!isPlaceholderVerifReason(joined)) return joined;
      }
    }
    return "";
  }

  function parseVerifikatorDecisionFromText(rawText) {
    const norm = String(rawText || "").replace(/\u00a0/g, " ");
    const hasVerifStatusHeader = norm.match(/\bSELESAI\s*[-–—]\s*(TMS|MS)\b/i);
    const verifByMatch = norm.match(
      /Verifikasi\s+oleh\s+([A-Z0-9 .,'()-]+?)(?=\d{2}-\d{2}-\d{4}|\r?\n|$)/i
    );
    const verifTimeMatch = norm.match(
      /Verifikasi\s+oleh\s+[A-Z0-9 .,'()-]+?\s*(\d{2}-\d{2}-\d{4}(?:\s+\d{2}:\d{2}(?::\d{2})?)?)\s*(TMS|MS)?\b/i
    );
    const status = hasVerifStatusHeader
      ? hasVerifStatusHeader[1].toUpperCase()
      : verifTimeMatch?.[2]
      ? verifTimeMatch[2].toUpperCase()
      : /\bStatus\s+Verifikasi\s*[:\-]?\s*(?:Tidak\s+Memenuhi\s+Syarat|TMS)\b/i.test(norm)
      ? "TMS"
      : /\bStatus\s+Verifikasi\s*[:\-]?\s*(?:Memenuhi\s+Syarat|MS|LULUS)\b/i.test(norm)
      ? "MS"
      : "";
    const nama = verifByMatch ? verifByMatch[1].replace(/\s+/g, " ").trim() : "";
    const waktu = verifTimeMatch?.[1] ? verifTimeMatch[1].replace(/\s+/g, " ").trim() : "";

    const alasan = extractLabeledMultilineText(norm, [
      /Alasan\s+tidak\s+lulus\s+verifikasi\s*[:\-]?\s*(.*)$/i,
      /Alasan\s+tidak\s+memenuhi\s+syarat\s*[:\-]?\s*(.*)$/i,
      /Keterangan\s+tidak\s+lulus\s+verifikasi\s*[:\-]?\s*(.*)$/i,
      /Keterangan\s+tidak\s+memenuhi\s+syarat\s*[:\-]?\s*(.*)$/i,
      /Alasan\s+TMS(?:\s+verifikator|\s+verifikasi)?\s*[:\-]?\s*(.*)$/i,
      /Catatan\s+verifikator\s*[:\-]?\s*(.*)$/i,
    ]);
    const alasanSupervisi = extractLabeledMultilineText(norm, [
      /Alasan\s+tidak\s+lulus\s+supervisi\s*[:\-]?\s*(.*)$/i,
    ]);
    return { status, nama, waktu, alasan, alasanSupervisi };
  }

  function scrapeVerifikatorDocReasonsFromDom() {
    if (!isSupervisorPageUrl() || typeof document.querySelectorAll !== "function") return [];
    const reasons = [];
    const seen = new Set();
    const rows = Array.from(document.querySelectorAll("table tbody tr") || []);
    for (const tr of rows) {
      if (isInsideVerdokOverlayOrUi(tr)) continue;
      const rowText = String(tr.innerText || tr.textContent || "").replace(/\u00a0/g, " ").trim();
      if (!rowText || !/\b(?:Tidak\s+Valid|TMS)\b/i.test(rowText)) continue;
      // Ignore main applicant list rows
      if (/\bCEK\s+ULANG\b/i.test(rowText)) continue;
      let docLabel = "";
      const cells = Array.from(tr.querySelectorAll?.("td") || []);
      const firstCellText = String(cells[0]?.innerText || cells[0]?.textContent || "").replace(/\s+/g, " ").trim();
      if (/Transkrip|Daftar\s+Nilai/i.test(firstCellText)) docLabel = "Transkrip / Daftar Nilai";
      else if (/Surat\s+Lamaran|Pernyataan/i.test(firstCellText)) docLabel = "Surat Lamaran";
      else if (/Akreditasi/i.test(firstCellText)) docLabel = "Akreditasi";
      else if (/KTP/i.test(firstCellText)) docLabel = "e-KTP";
      else if (/Disabilitas/i.test(firstCellText)) docLabel = "Disabilitas";
      else if (/Papua|OAP/i.test(firstCellText)) docLabel = "OAP / Papua";
      else if (/Ijazah/i.test(firstCellText)) docLabel = "Ijazah";
      else if (/Akta/i.test(firstCellText)) docLabel = "Akta Lahir";

      let reason = "";
      const selEl = tr.querySelector?.("select, mat-select");
      if (selEl) {
        let selText = "";
        if (selEl.tagName === "SELECT") {
          const opt = selEl.options?.[selEl.selectedIndex];
          selText = String(opt?.text || opt?.textContent || "").replace(/\s+/g, " ").trim();
        } else {
          const valEl = selEl.querySelector?.(".mat-select-value-text, .mat-select-value");
          selText = String(valEl?.textContent || selEl.textContent || "").replace(/\s+/g, " ").trim();
        }
        if (selText && !isPlaceholderAlasanOption(selText) && !isPlaceholderVerifReason(selText)) {
          reason = selText;
        }
      }
      if (!reason) {
        const m = rowText.match(/(?:Alasan(?:\s+Tidak\s+Valid)?|Keterangan)\s*[:\-]\s*([^\n\r]+)/i);
        if (m && !isPlaceholderVerifReason(m[1])) {
          reason = m[1].replace(/\s+/g, " ").trim();
        }
      }
      if (!reason) continue;
      const entry = docLabel ? `${docLabel}: ${reason}` : reason;
      const key = entry.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        reasons.push(entry);
      }
    }
    return reasons;
  }

  function extractVerifikatorDecisionFromDom() {
    const bodyText = document.body ? String(document.body.innerText || "") : "";
    const parsed = parseVerifikatorDecisionFromText(bodyText);
    if (!parsed.alasan && typeof document.querySelectorAll === "function") {
      // Fallback: check readonly/disabled textareas labeled as verifier TMS reason (never editable Catatan Koreksi)
      const textareas = Array.from(document.querySelectorAll("textarea") || []);
      for (const ta of textareas) {
        if (isInsideVerdokOverlayOrUi(ta)) continue;
        const val = String(ta.value || "").trim();
        if (!val || isPlaceholderVerifReason(val)) continue;
        const ctx = `${ta.getAttribute?.("placeholder") || ""} ${ta.getAttribute?.("aria-label") || ""} ${ta.parentElement?.innerText || ""}`;
        const isReadOnly = Boolean(ta.readOnly || ta.disabled || ta.hasAttribute?.("readonly") || ta.hasAttribute?.("disabled"));
        if (/alasan\s+tidak\s+lulus\s+verifikasi|alasan\s+tms|keterangan\s+verifikator/i.test(ctx) && (isReadOnly || !/catatan\s+koreksi/i.test(ctx))) {
          parsed.alasan = val;
          break;
        }
      }
    }
    const docReasons = parsed.status === "TMS" ? scrapeVerifikatorDocReasonsFromDom() : [];
    return {
      status: parsed.status,
      nama: parsed.nama,
      waktu: parsed.waktu,
      alasan: parsed.alasan,
      docReasons,
      alasanSupervisi: parsed.alasanSupervisi,
    };
  }


  function extractPageData() {
    const bodyText = document.body ? document.body.innerText || "" : "";

    const tglIjazahMatch = bodyText.match(/Tgl\s*Lahir\s*Ijazah\s*[:\-]?\s*(\d{1,2}[-/.]\d{1,2}[-/.]\d{4})/i);
    const tglKtpMatch = bodyText.match(/Tgl\s*Lahir\s*KTP\s*[:\-]?\s*(\d{1,2}[-/.]\d{1,2}[-/.]\d{4})/i);
    const tmpHeaderMatch = bodyText.match(/([^\n\r,]{2,45}),\s*Tgl\s*Lahir\s*Ijazah/i);
    const tmpKtpMatch = bodyText.match(/Tempat\s*Lahir\s*KTP\s*[:\-]?\s*([^\n\r]+)/i);
    const tmpIjazahMatch = bodyText.match(/Tempat\s*Lahir\s*Ijazah\s*[:\-]?\s*([^\n\r]+)/i);
    const namaKtpMatch = bodyText.match(/Nama\s*(?:Lengkap\s*)?\(?\s*(?:Sesuai\s*)?KTP\s*\)?\s*[:\-]?\s*([^\n\r]+)/i);
    const namaIjazahMatch = bodyText.match(/Nama\s*(?:Lengkap\s*)?\(?\s*(?:Sesuai\s*)?Ijazah\s*\)?\s*[:\-]?\s*([^\n\r]+)/i);
    const regMatch = bodyText.match(/#(\d{12,20})/) || bodyText.match(/Nomor\s+Registrasi\s*[:\-]?\s*(\d{12,20})/i);
    const noRegister = regMatch ? regMatch[1] : "";

    // Find 16-digit NIK while excluding Nomor Registrasi (SSCASN Kemenkum no_register starts with 30...)
    const all16 = Array.from(bodyText.matchAll(/\b(\d{16})\b/g)).map((m) => m[1]);
    // Prefer the 16-digit number appearing right before "Tgl Lahir" in the profile header
    const headerNikMatch = bodyText.match(/\b(\d{16})\b[^\n]{0,30}\r?\n[^\n]{0,80}Tgl\s*Lahir\s*Ijazah/i);
    const nikVal =
      (headerNikMatch && headerNikMatch[1] !== noRegister ? headerNikMatch[1] : "") ||
      all16.find((n) => n !== noRegister && !n.startsWith("3038") && !n.startsWith("3004")) ||
      all16.find((n) => n !== noRegister) ||
      "";

    // Extract applicant Name from lines above NIK in SSCASN profile header if table field is absent
    let headerNama = "";
    if (nikVal) {
      const lines = bodyText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      // Prefer the NIK occurrence near "Tgl Lahir" if NIK appears multiple times on the page
      let nikIdx = lines.findIndex(
        (l, idx) => l.includes(nikVal) && lines.slice(idx + 1, idx + 4).some((nxt) => /Tgl\s*Lahir/i.test(nxt))
      );
      if (nikIdx < 0) nikIdx = lines.findIndex((l) => l.includes(nikVal));
      if (nikIdx > 0) {
        for (let back = 1; back <= Math.min(6, nikIdx); back++) {
          const cand = cleanScrapedNama(lines[nikIdx - back]);
          if (cand && /^[A-Za-z][A-Za-z\s.'`,-]{2,60}$/.test(cand)) {
            headerNama = cand;
            break;
          }
        }
      }
    }

    // Single-pass DOM scan for all detail page table fields (7x faster than querying DOM 7 times)
    const leafCells = collectLeafCells();
    const parseIpkVal = (raw) => {
      const s = String(raw || "").trim();
      if (!s) return "";
      const m = s.match(/(?:^|[^\d])([0-4](?:[.,]\d{1,3})?)(?=$|[^\d])/);
      if (!m) return "";
      const norm = m[1].replace(",", ".");
      const num = parseFloat(norm);
      return Number.isFinite(num) && num > 0 && num <= 4.0 ? norm : "";
    };
    const ipkRawCell = readTableFieldFromCells(
      leafCells,
      /^(?:Nilai\s*)?IPK(?:\s*\/\s*Nilai)?(?:\s*[:\-])?$|^(?:Nilai\s*\/\s*IPK|Nilai\s+IPK\s*\/\s*Ijazah|Indeks\s+Prestasi(?:\s+Kumulatif)?)(?:\s*[:\-])?$/i
    );
    const ipkTextRe =
      /(?:Nilai\s*(?:\/\s*)?IPK|IPK(?:\s*\/\s*Nilai)?|Indeks\s+Prestasi(?:\s+Kumulatif)?)\s*[:\-]?\s*([0-4](?:[.,]\d{1,3})?)(?=$|[^\d.,])/i;
    const ipkFieldVal =
      (ipkRawCell
        ? parseIpkVal(ipkRawCell) ||
          (/^[-—–]+$|^(?:n\/a|kosong|tidak\s+ada)$/i.test(ipkRawCell) ? "" : "")
        : "") ||
      (!/^[-—–]+$|^(?:n\/a|kosong|tidak\s+ada)$/i.test(ipkRawCell || "")
        ? parseIpkVal((bodyText.match(ipkTextRe) || [])[1]) ||
          parseIpkVal(((document.body?.textContent || "").match(ipkTextRe) || [])[1])
        : "");
    const namaField =
      cleanScrapedNama(
        readTableFieldFromCells(
          leafCells,
          /^Nama(?:\s+(?:Lengkap\s+)?(?:\(?\s*(?:Sesuai\s+)?KTP\s*\)?|Pelamar|Lengkap))?(?:\s*[:\-])?$/i
        )
      ) ||
      cleanScrapedNama(namaKtpMatch ? namaKtpMatch[1] : "") ||
      cleanScrapedNama(
        readTableFieldFromCells(leafCells, /^Nama(?:\s+(?:Lengkap\s+)?\(?\s*(?:Sesuai\s+)?Ijazah\s*\)?)(?:\s*[:\-])?$/i)
      ) ||
      cleanScrapedNama(namaIjazahMatch ? namaIjazahMatch[1] : "") ||
      headerNama;
    const tmpKtpField =
      readTableFieldFromCells(leafCells, /^Tempat\s+Lahir(?:\s+KTP)?$/i) ||
      (tmpKtpMatch ? tmpKtpMatch[1].trim() : "") ||
      (tmpHeaderMatch ? tmpHeaderMatch[1].trim() : "");
    const tmpIjazahField =
      readTableFieldFromCells(leafCells, /^Tempat\s+Lahir\s+Ijazah$/i) ||
      (tmpIjazahMatch ? tmpIjazahMatch[1].trim() : "") ||
      (tmpHeaderMatch ? tmpHeaderMatch[1].trim() : "");
    const jabatanField = readTableFieldFromCells(leafCells, /^Jabatan$/i);
    const jenisFormasiField = readTableFieldFromCells(leafCells, /^Jenis\s+Formasi$/i);
    const lokasiFormasiField = readTableFieldFromCells(leafCells, /^Lokasi\s+Formasi$/i);
    const prodiField =
      readTableFieldFromCells(leafCells, /^Kualifikasi\s+Pendidikan\s+Pada\s+Formasi$/i) ||
      readTableFieldFromCells(leafCells, /^(?:Program\s+Studi|Pendidikan)$/i);
    const perguruanTinggiField = readTableFieldFromCells(
      leafCells,
      /^(?:Perguruan\s+Tinggi(?:\s*\/\s*Sekolah)?|Nama\s+(?:Perguruan\s+Tinggi|Sekolah)|Asal\s+Sekolah)$/i
    );
    const tglIjazahDocField = readTableFieldFromCells(leafCells, /^Tanggal\s+Ijazah$/i);
    const tahunLulusField = readTableFieldFromCells(leafCells, /^Tahun\s+Lulus$/i);

    let formasi = "Umum";
    const jenisFormasiLine =
      jenisFormasiField ||
      (bodyText.match(/Jenis\s+(?:Formasi|Kebutuhan)\s*[:\-]?\s*([^\n\r]+)/i)?.[1] || "").trim();
    const sanitizedBody = bodyText
      .replace(/bukan\s+penyandang\s+disabilitas/gi, "")
      .replace(/non[\s-]*disabilitas/gi, "")
      .replace(/kecuali[^\n\r]{0,120}(?:cum\s*laude|lulusan\s*terbaik)/gi, "");
    const jfSource = jenisFormasiLine || sanitizedBody;
    if (/cum\s*laude|lulusan\s*terbaik/i.test(jfSource)) formasi = "Cum Laude";
    else if (
      /penyandang\s*disabilitas|formasi\s*disabilitas/i.test(jfSource) ||
      (jenisFormasiLine && /\bdisabilitas\b/i.test(jenisFormasiLine))
    ) {
      formasi = "Disabilitas";
    } else if (/orang\s*asli\s*papua|putra\/putri\s*papua|\boap\b/i.test(jfSource)) formasi = "OAP";

    const meteraiInfoMatch = bodyText.match(/Berkas\s+menggunakan\s+meterai[^\n\r]*/i);
    const meteraiInfo = meteraiInfoMatch ? meteraiInfoMatch[0].trim() : "";

    const links = Array.from(document.querySelectorAll("a[href]")).map((a) => a.href);
    const videoUrl =
      links.find((u) => /youtube\.com|youtu\.be|drive\.google\.com/i.test(u)) ||
      (bodyText.match(/https?:\/\/(?:www\.)?(?:youtube\.com|youtu\.be|drive\.google\.com)\S+/i) || [""])[0];

    const docs = [];
    const seen = new Set();
    const addDoc = (item) => {
      const key = item.url || item.buttonText;
      if (!key || seen.has(key)) return;
      seen.add(key);
      docs.push(item);
    };

    // 1. Pick the actual KTP image strictly inside the KTP section scope (never climbing into profile Pas Foto!)
    const scopedKtpCandidates = [];
    const fallbackKtpCandidates = [];
    const pushKtpCandidate = (list, img) => {
      if (img && img.src && !list.includes(img)) list.push(img);
    };
    const ktpAcc = findKtpAccordion();
    if (ktpAcc) {
      for (const panel of getKtpPanelScopes(ktpAcc)) {
        const imgs =
          panel.tagName === "IMG"
            ? [panel]
            : Array.from(panel.querySelectorAll ? panel.querySelectorAll("img") : []);
        imgs.forEach((img) => pushKtpCandidate(scopedKtpCandidates, img));
      }
    } else {
      const ktpHeading = leafCells.find((c) => /KARTU\s+TANDA\s+PENDUDUK/i.test(c.text))?.el ||
        Array.from(
          document.querySelectorAll("mat-panel-title, mat-expansion-panel-header, h1, h2, h3, h4, h5, h6, p, span, button")
        ).find(
          (el) => el.children.length === 0 && /KARTU\s+TANDA\s+PENDUDUK/i.test((el.textContent || "").trim())
        );
      if (ktpHeading) {
        let box = ktpHeading.parentElement;
        for (let i = 0; i < 4 && box && box !== document.body; i++) {
          if (hasDangerousOrSiblingContent(box)) break;
          if (!isExplicitAccordionItem(box) && hasPrecedingProfileSibling(box, ktpHeading)) break;
          const imgs = Array.from(box.querySelectorAll("img")).filter((img) => img.src);
          if (imgs.length) {
            imgs.forEach((img) => pushKtpCandidate(scopedKtpCandidates, img));
            break;
          }
          box = box.parentElement;
        }
      }
    }
    document.querySelectorAll('img[alt*="KTP" i]').forEach((img) => {
      pushKtpCandidate(fallbackKtpCandidates, img);
    });
    const ktpImg = pickBestKtpImg(scopedKtpCandidates, fallbackKtpCandidates);
    if (ktpImg && ktpImg.src) {
      addDoc({
        url: ktpImg.src,
        label: "e-KTP Pelamar (langsung dari halaman)",
        kind: "image",
        docType: "ktp",
        mode: "direct",
      });
    }

    // 2. Document preview buttons under Persyaratan Umum (e.g. Transkrip, Surat Lamaran)
    const docButtons = Array.from(document.querySelectorAll("button")).filter((b) => {
      if (isInsideVerdokOverlayOrUi(b)) return false;
      const t = (b.innerText || "").trim();
      if (!t || /^(TUTUP|SIMPAN\s+DRAF|SUBMIT\s+VERIFIKASI|Buka\s+Kunci|Expand\s+All|Collapse\s+All|Change\s+Password|Keluar)/i.test(t)) {
        return false;
      }
      return /Transkrip|Daftar\s+Nilai|Surat\s+Lamaran|Surat\s+Pernyataan|Akreditasi|Disabilitas|Papua|OAP|Akta/i.test(t);
    });
    docButtons.forEach((b) => {
      const label = (b.innerText || "").trim().slice(0, 80);
      let docType = "auto";
      if (/Transkrip|Daftar\s+Nilai/i.test(label)) docType = "transkrip";
      else if (/Surat\s+Lamaran|Surat\s+Pernyataan/i.test(label)) docType = "surat_lamaran";
      else if (/Akreditasi/i.test(label)) docType = "akreditasi";
      else if (/Disabilitas/i.test(label)) docType = "disabilitas";
      else if (/Papua|OAP|Akta/i.test(label)) docType = "oap";
      addDoc({
        buttonText: label,
        label,
        kind: "pdf",
        docType,
        mode: "modal_button",
      });
    });

    // 2b. Live SSCASN Supervisor /detail table rows: <a class="btn">Lihat</a> inside <tr> whose first cell describes the doc
    if (!docs.some((d) => d.docType === "transkrip") || !docs.some((d) => d.docType === "surat_lamaran")) {
      const supDocRows = Array.from(document.querySelectorAll("table tbody tr"));
      for (const tr of supDocRows) {
        if (isInsideVerdokOverlayOrUi(tr)) continue;
        const descText = String(tr.querySelector("td")?.innerText || tr.innerText || "").replace(/\s+/g, " ").trim();
        if (!descText) continue;
        const lihatEl = Array.from(tr.querySelectorAll("a, button")).find(
          (el) => el.offsetParent !== null && /^(?:lihat|preview)$/i.test(String(el.innerText || el.textContent || "").trim())
        );
        if (!lihatEl) continue;
        let docType = "auto";
        let label = descText.slice(0, 80);
        if (/Transkrip\s+nilai|Daftar\s+Nilai/i.test(descText)) {
          docType = "transkrip";
          label = "Transkrip / Daftar Nilai";
        } else if (/Surat\s+Lamaran|Surat\s+Pernyataan/i.test(descText)) {
          docType = "surat_lamaran";
          label = "Surat Lamaran & Pernyataan";
        } else if (/Surat\s+Keterangan\s+Disabilitas|\bDisabilitas\b/i.test(descText)) {
          docType = "disabilitas";
          label = "Surat Keterangan Disabilitas";
        } else if (/Akreditasi/i.test(descText)) {
          docType = "akreditasi";
          label = "Dokumen Akreditasi";
        } else if (/Papua|\bOAP\b|Akta/i.test(descText)) {
          docType = "oap";
          label = "Dokumen OAP / Akta";
        } else {
          continue;
        }
        if (docs.some((d) => d.docType === docType)) continue;
        addDoc({
          buttonText: `Lihat::${docType}`,
          label,
          kind: "pdf",
          docType,
          mode: "modal_button",
        });
      }
    }


    // 3. Any already-open iframe/embed/object PDFs (ignore our own side-by-side overlay clones)
    document.querySelectorAll("iframe[src], embed[src], object[data]").forEach((el, idx) => {
      if (isInsideSltaSbsOverlay(el)) return;
      const url = getViewerBaseUrl(el);
      if (!url || url === "about:blank") return;
      const absUrl = new URL(url, window.location.href).href;
      addDoc({ url: absUrl, label: `PDF Terbuka #${idx + 1}`, kind: "pdf", docType: "auto", mode: "direct" });
    });

    // Scrape KOREKSI / HASIL VERIFIKASI & Supervisi notes on detail page
    const verifDecision = extractVerifikatorDecisionFromDom();
    const alasanVerifSebelumnya = verifDecision.alasan;
    const alasanSupervisi = verifDecision.alasanSupervisi;
    const hasKoreksiBadge =
      /\b(?:BUTUH\s+)?KOREKSI\b/i.test(bodyText.slice(0, 1500)) ||
      Boolean(alasanSupervisi) ||
      leafCells.some((c) => /^(?:BUTUH\s+)?KOREKSI$/i.test(c.text));
    const koreksiInfo = {
      is_koreksi: Boolean(hasKoreksiBadge),
      alasan_verif_sebelumnya: alasanVerifSebelumnya,
      alasan_supervisi: alasanSupervisi,
      is_koreksi_akreditasi: Boolean(
        hasKoreksiBadge &&
          (/akreditasi/i.test(alasanSupervisi) || /akreditasi/i.test(alasanVerifSebelumnya))
      ),
    };
    const verifInfo = scrapeVerifInfoFromDom(leafCells, { hasKoreksiBadge, bodyText });
    const docValidSummary = isDetailPageUrl() ? getAllDocCardValidSummary() : null;
    const docValidStatus = docValidSummary
      ? {
          transkrip_valid:
            docValidSummary.byKind?.transkrip != null ? Boolean(docValidSummary.byKind.transkrip.valid) : null,
          surat_lamaran_valid:
            docValidSummary.byKind?.surat_lamaran != null
              ? Boolean(docValidSummary.byKind.surat_lamaran.valid)
              : null,
        }
      : { transkrip_valid: null, surat_lamaran_valid: null };

    if (isDetailPageUrl() && (nikVal || noRegister)) {
      lastDetailIdentity = {
        nik: nikVal,
        noRegister,
        nama: namaField || "",
        tgl_lahir_ktp: tglKtpMatch ? dmyToIso(tglKtpMatch[1]) : "",
        tgl_lahir_ijazah: tglIjazahMatch ? dmyToIso(tglIjazahMatch[1]) : "",
        verif_info: verifInfo,
        applicantKey: nikVal || noRegister || "",
        url: window.location?.href || "",
      };
    }

    return {
      url: window.location.href,
      title: document.title,
      nik: nikVal,
      no_register: noRegister,
      nama: namaField,
      tempat_lahir_ktp: tmpKtpField,
      tempat_lahir_ijazah: tmpIjazahField,
      jabatan: jabatanField,
      jenis_formasi: jenisFormasiField || "",
      lokasi_formasi: lokasiFormasiField,
      prodi: prodiField,
      perguruan_tinggi: perguruanTinggiField,
      tgl_ijazah_doc: dmyToIso(tglIjazahDocField),
      tahun_lulus: (tahunLulusField.match(/\b(19|20)\d{2}\b/) || [""])[0],
      tgl_lahir_ktp: tglKtpMatch ? dmyToIso(tglKtpMatch[1]) : "",
      tgl_lahir_ijazah: tglIjazahMatch ? dmyToIso(tglIjazahMatch[1]) : "",
      ipk: ipkFieldVal,
      formasi,
      meterai_info: meteraiInfo,
      video_url: videoUrl,
      koreksi_info: koreksiInfo,
      verif_info: verifInfo,
      verifikator_status: verifDecision.status,
      verifikator_nama: verifDecision.nama,
      verifikator_waktu: verifDecision.waktu,
      verifikator_alasan: verifDecision.alasan,
      verifikator_doc_reasons: verifDecision.docReasons,
      doc_valid_status: docValidStatus,
      raw_snippet: bodyText.slice(0, 3000),
      docs,
    };
  }

  function blobToBase64Native(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const res = String(reader.result || "");
        const commaIdx = res.indexOf(",");
        resolve(commaIdx >= 0 ? res.slice(commaIdx + 1) : "");
      };
      reader.onerror = () => reject(reader.error || new Error("FileReader gagal"));
      reader.readAsDataURL(blob);
    });
  }

  async function fetchDocumentAsBase64(url, timeoutMs = 0) {
    if (url.startsWith("data:")) {
      const commaIdx = url.indexOf(",");
      const header = url.slice(5, commaIdx);
      const contentType = header.split(";")[0] || "application/octet-stream";
      const base64 = url.slice(commaIdx + 1);
      return { base64, contentType, size: Math.floor((base64.length * 3) / 4) };
    }
    const useTimeout = Number(timeoutMs) > 0 && typeof AbortController === "function";
    const controller = useTimeout ? new AbortController() : null;
    const timerId = controller ? setTimeout(() => controller.abort(), Number(timeoutMs)) : null;
    try {
      const fetchOpts = { credentials: "include" };
      if (controller) fetchOpts.signal = controller.signal;
      const resp = await fetch(url, fetchOpts);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const contentType = resp.headers.get("content-type") || "application/octet-stream";
      const blob = await resp.blob();
      const base64 = await blobToBase64Native(blob);
      return { base64, contentType, size: blob.size };
    } catch (err) {
      if (err?.name === "AbortError" || /abort/i.test(String(err || ""))) {
        throw new Error("Timeout saat mengambil PDF");
      }
      throw err;
    } finally {
      if (timerId !== null) clearTimeout(timerId);
    }
  }

  function findSupervisorRowLihatLink(docType) {
    const typeRe =
      docType === "transkrip"
        ? /Transkrip\s+nilai|Daftar\s+Nilai/i
        : docType === "surat_lamaran"
        ? /Surat\s+Lamaran|Surat\s+Pernyataan/i
        : docType === "disabilitas"
        ? /Disabilitas/i
        : docType === "akreditasi"
        ? /Akreditasi/i
        : docType === "oap"
        ? /Papua|\bOAP\b|Akta/i
        : null;
    if (!typeRe) return null;
    const trs = Array.from(document.querySelectorAll("table tbody tr"));
    for (const tr of trs) {
      const descText = String(tr.querySelector("td")?.innerText || tr.innerText || "").replace(/\s+/g, " ").trim();
      if (!typeRe.test(descText)) continue;
      const el = Array.from(tr.querySelectorAll("a, button")).find(
        (b) => b.offsetParent !== null && /^(?:lihat|preview)$/i.test(String(b.innerText || b.textContent || "").trim())
      );
      if (el) return el;
    }
    return null;
  }


  function findSingleDocCardContainer(btn) {
    if (btn && isSupervisorPageUrl() && typeof btn.closest === "function") {
      const tr = btn.closest("tr");
      if (tr) return tr;
    }
    let node = btn?.parentElement;
    for (let i = 0; i < 12 && node && node !== document.body; i++) {
      const cbs = node.querySelectorAll('input[type="checkbox"]');
      const sws = node.querySelectorAll('[role="switch"]');
      if (cbs.length === 1 || (cbs.length === 0 && sws.length === 1)) {
        return node;
      }
      if (cbs.length > 1 || sws.length > 1) {
        return null;
      }
      node = node.parentElement;
    }
    return null;
  }

  function closeViewerNear(viewerEl, scopeEl, excludeBtn = null) {
    // Strictly close ONLY the viewer's own X button or modal close — NEVER footer TUTUP/SIMPAN/SUBMIT
    const searchRoots = [viewerEl?.parentElement, viewerEl?.parentElement?.parentElement, scopeEl].filter(Boolean);
    for (const root of searchRoots) {
      const closeBtn = Array.from(root.querySelectorAll('button, [role="button"]')).find((b) => {
        if (b === excludeBtn || b.disabled || b.offsetParent === null) return false;
        if (b.closest && b.closest(".verdok-hl-bar")) return false;
        const t = (b.innerText || "").trim();
        if (/SUBMIT|SIMPAN|VERIFIKASI|KUNCI/i.test(t)) return false;
        const aria = (b.getAttribute("aria-label") || "").trim();
        const title = (b.getAttribute("title") || "").trim();
        return (
          /^(×|✕|✖|x|close)$/i.test(t) ||
          /^(close|tutup)\b/i.test(aria) ||
          /^(close|tutup)\b/i.test(title) ||
          b.classList.contains("btn-close")
        );
      });
      if (closeBtn) {
        closeBtn.click();
        return true;
      }
    }

    // Fallback for SSCASN's icon-only SVG close button (pink [X] at top-right of PDF viewer):
    // strictly stay inside the viewer's immediate wrapper, NEVER climbing into card/page containers.
    const tightRoots = [viewerEl?.parentElement, viewerEl?.parentElement?.parentElement].filter(Boolean);
    for (const root of tightRoots) {
      if (root === document || root === document.body || root === scopeEl) break;
      if (excludeBtn && typeof root.contains === "function" && root.contains(excludeBtn)) break;
      if (root.querySelectorAll('input[type="checkbox"], [role="switch"]').length > 0) break;

      const iconBtns = Array.from(root.querySelectorAll('button, [role="button"]')).filter((b) => {
        if (b === excludeBtn || b.disabled || b.offsetParent === null) return false;
        if (b.closest && b.closest(".verdok-hl-bar")) return false;
        const t = (b.innerText || "").trim();
        if (t && !/^[×✕✖x]$/i.test(t)) return false;
        const aria = (b.getAttribute("aria-label") || "").trim();
        const title = (b.getAttribute("title") || "").trim();
        if (
          /download|unduh|print|cetak|zoom|rotate|putar|open|buka|tab|window|external|fullscreen|submit|simpan|verifikasi|kunci/i.test(
            `${aria} ${title}`
          )
        ) {
          return false;
        }
        if (b.closest && b.closest("a")) return false;
        if (b.querySelector && b.querySelector("a")) return false;
        return Boolean(b.querySelector && b.querySelector("svg, i"));
      });
      if (iconBtns.length === 1) {
        iconBtns[0].click();
        return true;
      }
      if (iconBtns.length > 1 && typeof viewerEl?.getBoundingClientRect === "function") {
        const vr = viewerEl.getBoundingClientRect();
        const best = iconBtns
          .map((b) => {
            const br = typeof b.getBoundingClientRect === "function" ? b.getBoundingClientRect() : null;
            const dist = br ? Math.hypot(br.right - vr.right, br.top - vr.top) : Number.POSITIVE_INFINITY;
            return { b, dist };
          })
          .sort((a, c) => a.dist - c.dist)[0];
        if (best && Number.isFinite(best.dist)) {
          best.b.click();
          return true;
        }
      }
    }
    return false;
  }

  function stripUrlHash(url) {
    return String(url || "").split("#")[0].trim();
  }

  function getViewerRawUrl(el) {
    return (el?.getAttribute?.("src") || el?.getAttribute?.("data") || "").trim();
  }

  function getViewerBaseUrl(el) {
    const raw = getViewerRawUrl(el);
    const stripped = stripUrlHash(raw);
    const orig = el?.dataset?.verdokOriginalUrl || "";
    const annot = el?.dataset?.verdokAnnotatedUrl || "";
    if ((!raw || raw === "about:blank") && orig) {
      return orig;
    }
    if (annot && stripped === annot && orig) {
      return orig;
    }
    return stripped;
  }

  function inferDocTypeFromLabel(label) {
    const t = String(label || "").trim();
    if (!t) return "";
    if (/Transkrip|Daftar\s+Nilai/i.test(t)) return "transkrip";
    if (/Surat\s+Lamaran|Surat\s+Pernyataan/i.test(t)) return "surat_lamaran";
    return "";
  }

  function inferViewerDocType(viewerEl) {
    const scope = findSingleDocCardContainer(viewerEl);
    if (!scope || scope === document || scope === document.body) return "";
    const btns = Array.from(scope.querySelectorAll("button"));
    let hasTranskrip = false;
    let hasLamaran = false;
    for (const b of btns) {
      const kind = inferDocTypeFromLabel((b.innerText || b.textContent || "").trim());
      if (kind === "transkrip") hasTranskrip = true;
      else if (kind === "surat_lamaran") hasLamaran = true;
    }
    if (hasTranskrip && !hasLamaran) return "transkrip";
    if (hasLamaran && !hasTranskrip) return "surat_lamaran";
    if (!hasTranskrip && !hasLamaran) {
      const txt = String(scope.innerText || scope.textContent || "");
      const txtTr = /Transkrip|Daftar\s+Nilai/i.test(txt);
      const txtSl = /Surat\s+Lamaran|Surat\s+Pernyataan/i.test(txt);
      if (txtTr && !txtSl) return "transkrip";
      if (txtSl && !txtTr) return "surat_lamaran";
    }
    return "";
  }

  function isInsideHighlightBar(el) {
    let cur = el;
    for (let i = 0; i < 4 && cur && cur !== document && cur !== document.body; i++) {
      if (cur.classList?.contains?.("verdok-hl-bar")) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  function isInsideFloatingInspector(el) {
    if (!el) return false;
    if (typeof el.closest === "function" && el.closest(`#${FLOATING_INSPECTOR_ID}`)) {
      return true;
    }
    let cur = el;
    for (let i = 0; i < 20 && cur && cur !== document && cur !== document.body; i++) {
      if (cur.id === FLOATING_INSPECTOR_ID) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  function isInsideVerdokOverlayOrUi(el) {
    return isInsideSltaSbsOverlay(el) || isInsideHighlightBar(el) || isInsideFloatingInspector(el);
  }

  function isTightViewerWrapper(parent) {
    if (!parent || parent === document || parent === document.body || parent === document.documentElement) {
      return false;
    }
    const tag = String(parent.tagName || "").toUpperCase();
    if (tag === "MAIN" || tag === "SECTION" || tag === "ARTICLE" || tag === "HTML" || tag === "BODY") {
      return false;
    }
    if (typeof parent.querySelectorAll === "function") {
      if (parent.querySelectorAll('input[type="checkbox"], [role="switch"]').length > 0) {
        return false;
      }
      if (parent.querySelectorAll("iframe, embed, object").length > 1) {
        return false;
      }
      const hasDocOrDangerBtn = Array.from(parent.querySelectorAll("button")).some((b) => {
        if (isInsideHighlightBar(b)) return false;
        const txt = (b.innerText || b.textContent || "").trim();
        if (!txt || /^(?:×|✕|✖|x|close|tutup)$/i.test(txt)) return false;
        return (
          txt.length >= 3 ||
          /Transkrip|Daftar\s+Nilai|Surat\s+Lamaran|Surat\s+Pernyataan|Ijazah|Akreditasi|Sertifikat|SUBMIT|SIMPAN|VERIFIKASI/i.test(
            txt
          )
        );
      });
      if (hasDocOrDangerBtn) return false;
    }
    return true;
  }

  function isLikelyPdfViewer(viewerEl, docType = "") {
    if (!viewerEl) return false;
    const tag = String(viewerEl.tagName || "").toUpperCase();
    if (tag !== "IFRAME" && tag !== "EMBED" && tag !== "OBJECT") return false;
    if (docType) return true;
    const baseUrl = getViewerBaseUrl(viewerEl);
    if (!baseUrl || baseUrl === "about:blank" || /^javascript:/i.test(baseUrl)) return false;
    if (/^(?:blob:|data:application\/pdf)/i.test(baseUrl) || /\.pdf(?:[?#]|$)/i.test(baseUrl)) {
      return true;
    }
    const typeAttr = String(viewerEl.getAttribute?.("type") || "").toLowerCase();
    return typeAttr.includes("pdf");
  }

  function applyPdfViewerHeight(viewerEl, docType = "") {
    if (!isLikelyPdfViewer(viewerEl, docType)) return false;
    injectStyles();
    viewerEl.classList?.add("verdok-pdf-tall-viewer");
    const isTranskrip =
      docType === "transkrip" || docType === "transkrip_slta" || docType === "akreditasi";
    if (isTranskrip) {
      viewerEl.classList?.add("verdok-pdf-transkrip-viewer");
    } else if (docType) {
      viewerEl.classList?.remove("verdok-pdf-transkrip-viewer");
    }
    let wrap = viewerEl.parentElement;
    for (let depth = 0; depth < 4 && isTightViewerWrapper(wrap); depth++) {
      wrap.classList?.add("verdok-pdf-tall-wrap");
      if (isTranskrip) {
        wrap.classList?.add("verdok-pdf-transkrip-wrap");
      } else if (docType) {
        wrap.classList?.remove("verdok-pdf-transkrip-wrap");
      }
      wrap = wrap.parentElement;
    }
    return true;
  }

  function applyPdfViewerPreset(viewerEl, docType) {
    const preset = PDF_VIEWER_PRESETS[docType];
    if (!viewerEl || !preset) return false;
    const tag = String(viewerEl.tagName || "").toUpperCase();
    if (tag !== "IFRAME" && tag !== "EMBED" && tag !== "OBJECT") return false;

    const rawUrl = getViewerRawUrl(viewerEl);
    const baseUrl = getViewerBaseUrl(viewerEl);
    if (!baseUrl || baseUrl === "about:blank" || /^(?:data|javascript):/i.test(baseUrl)) {
      return false;
    }

    if (!viewerEl.dataset) viewerEl.dataset = {};
    const appliedKey = `${docType}|${baseUrl}`;
    if (viewerEl.dataset.verdokPdfApplied === appliedKey) {
      if (preset.expandHeight) applyPdfViewerHeight(viewerEl, docType);
      return false;
    }

    viewerEl.dataset.verdokOriginalUrl = baseUrl;
    viewerEl.dataset.verdokPdfApplied = appliedKey;
    viewerEl.dataset.verdokDocType = docType;
    viewerEl.dataset.verdokCurrentHash = preset.hash || "";

    if (preset.expandHeight) {
      applyPdfViewerHeight(viewerEl, docType);
    } else {
      viewerEl.classList?.remove("verdok-pdf-tall-viewer");
      viewerEl.classList?.remove("verdok-pdf-transkrip-viewer");
      let wrap = viewerEl.parentElement;
      for (let depth = 0; depth < 4 && isTightViewerWrapper(wrap); depth++) {
        wrap.classList?.remove("verdok-pdf-tall-wrap");
        wrap.classList?.remove("verdok-pdf-transkrip-wrap");
        wrap = wrap.parentElement;
      }
    }

    const attr = tag === "OBJECT" ? "data" : "src";
    const targetUrl = `${baseUrl}${preset.hash}`;
    if (rawUrl === targetUrl) {
      return true;
    }

    // Reload via about:blank so Chromium's built-in PDF viewer re-parses fragment params on blob: URLs
    viewerEl.setAttribute(attr, "about:blank");
    setTimeout(() => {
      if (typeof document.contains === "function" && !document.contains(viewerEl)) return;
      if (viewerEl.dataset?.verdokPdfApplied !== appliedKey) return;
      if (viewerEl.dataset?.verdokHighlightActive === "1") return;
      viewerEl.setAttribute(attr, targetUrl);
    }, 30);
    return true;
  }

  function scanAndApplyPdfViewerPresets() {
    if (activeDocFetchCount > 0) return;
    if (!/\/detail(?:[/?#]|$)/i.test(window.location?.href || "")) {
      pruneOrphanHighlightBlobUrls();
      pruneDetachedMagnifierViewers();
      return;
    }
    pruneOrphanHighlightBlobUrls();
    pruneDetachedMagnifierViewers();
    const viewers = document.querySelectorAll("iframe[src], embed[src], object[data]");
    for (let i = 0; i < viewers.length; i++) {
      const el = viewers[i];
      if (isInsideSltaSbsOverlay(el)) continue;
      if (el.offsetParent === null) continue;
      if (el.dataset?.verdokHighlightActive === "1") {
        const curBase = getViewerBaseUrl(el);
        if (!curBase || curBase === el.dataset.verdokOriginalUrl) {
          applyPdfViewerHeight(el, el.dataset.verdokDocType || inferViewerDocType(el));
          ensurePdfViewerToolbar(el);
          continue;
        }
        cleanupViewerHighlight(el, false);
      } else {
        const magState = magnifierStates.get(el);
        if (magState) {
          const curBase = getViewerBaseUrl(el);
          if (magState.dismissedBaseUrl && curBase && curBase !== magState.dismissedBaseUrl) {
            magState.dismissedBaseUrl = "";
          }
          if (magState.autoFailedUrl && curBase && curBase !== stripUrlHash(magState.autoFailedUrl)) {
            magState.autoFailedUrl = "";
          }
          if (magState.active && curBase && magState.url && curBase !== magState.url) {
            closePdfMagnifier(el);
          }
        }
      }
      const docType = inferViewerDocType(el);
      if (docType) {
        applyPdfViewerPreset(el, docType);
      } else {
        applyPdfViewerHeight(el, "");
      }
      ensurePdfViewerToolbar(el, docType);
    }
    if (sltaSideBySideEnabled) {
      scheduleSltaSbsSync(80);
    }
  }

  function schedulePdfViewerScan() {
    if (activeDocFetchCount > 0) return;
    if (!/\/detail(?:[/?#]|$)/i.test(window.location?.href || "")) return;
    clearTimeout(pdfPresetTimer);
    pdfPresetTimer = setTimeout(scanAndApplyPdfViewerPresets, 120);
  }

  async function openDocButtonAndFetchPdf(buttonText, autoClose = false, excludeUrls = []) {
    // Safety guard: only click document preview buttons, NEVER submit/save buttons
    if (/SUBMIT|SIMPAN|TUTUP|VERIFIKASI|KUNCI/i.test(buttonText)) {
      throw new Error("Aksi diblokir oleh pengaman read-only.");
    }
    const lihatMatch = String(buttonText || "").match(/^Lihat::([a-z_]+)$/i);
    const btn = lihatMatch
      ? findSupervisorRowLihatLink(lihatMatch[1])
      : Array.from(document.querySelectorAll("button")).find(
          (b) => !isInsideVerdokOverlayOrUi(b) && (b.innerText || "").trim().slice(0, 80) === buttonText
        );
    if (!btn) throw new Error(`Tombol dokumen "${buttonText}" tidak ditemukan di halaman.`);

    activeDocFetchCount += 1;
    try {
      // Strictly isolate to THIS card's single-toggle container (never fall back to a multi-card wrapper or document!)
      const strictScope = findSingleDocCardContainer(btn);
      const excludeSet = new Set(
        (Array.isArray(excludeUrls) ? excludeUrls : [])
          .filter((u) => typeof u === "string" && u)
          .map(stripUrlHash)
          .filter(Boolean)
      );
      const getViewerUrl = (el) => getViewerBaseUrl(el);
      const isUsableUrl = (u) => Boolean(u && u !== "about:blank" && !excludeSet.has(u));

      // Snapshot currently visible viewer URLs BEFORE clicking so we never grab a previous card's PDF
      const existingUrls = new Set(
        Array.from(document.querySelectorAll("iframe[src], embed[src], object[data]"))
          .filter((el) => !isInsideSltaSbsOverlay(el) && el.offsetParent !== null)
          .map(getViewerUrl)
          .filter(Boolean)
      );

      const findScopedViewer = () => {
        if (!strictScope) return null;
        const scopedViewer = Array.from(
          strictScope.querySelectorAll("iframe[src], embed[src], object[data]")
        ).find((el) => {
          const u = getViewerUrl(el);
          return isUsableUrl(u) && el.offsetParent !== null;
        });
        if (scopedViewer) {
          return {
            viewerEl: scopedViewer,
            pdfUrl: getViewerUrl(scopedViewer),
            canvasEl: null,
          };
        }
        const scopedCanvas = Array.from(strictScope.querySelectorAll("canvas")).find(
          (c) => c.offsetParent !== null && c.width >= 300 && c.height >= 300
        );
        if (scopedCanvas) {
          return { viewerEl: null, pdfUrl: "", canvasEl: scopedCanvas };
        }
        return null;
      };

      const findNewViewerAnywhere = () => {
        const newViewer = Array.from(document.querySelectorAll("iframe[src], embed[src], object[data]")).find((el) => {
          if (isInsideSltaSbsOverlay(el)) return false;
          const u = getViewerUrl(el);
          if (!isUsableUrl(u) || existingUrls.has(u) || el.offsetParent === null) return false;
          // Never steal a viewer mounted inside a DIFFERENT document card (e.g. Card 1 re-rendering a new blob: URL while Card 2 loads)
          if (strictScope) {
            const elCard = findSingleDocCardContainer(el);
            if (elCard && elCard !== strictScope) return false;
          }
          return true;
        });
        if (newViewer) {
          return {
            viewerEl: newViewer,
            pdfUrl: getViewerUrl(newViewer),
            canvasEl: null,
          };
        }
        return null;
      };

      // Only reuse an already-open viewer if it is strictly proven to belong to THIS card
      let found = findScopedViewer();
      if (!found) {
        btn.click();
        // Event-driven MutationObserver wait (catches PDF viewer in <5ms instead of 200ms polling!)
        found = await waitForCondition(() => findScopedViewer() || findNewViewerAnywhere(), 14000, 60);
      }

      if (!found) {
        throw new Error("PDF viewer belum muncul setelah 14 detik. Pastikan dokumen tidak gagal load.");
      }

      let result;
      if (found.pdfUrl) {
        const absUrl = found.pdfUrl.startsWith("blob:") || found.pdfUrl.startsWith("data:")
          ? found.pdfUrl
          : new URL(found.pdfUrl, window.location.href).href;
        result = await fetchDocumentAsBase64(absUrl);
        result.sourceUrl = found.pdfUrl;
      } else if (found.canvasEl) {
        const dataUrl = found.canvasEl.toDataURL("image/png");
        result = await fetchDocumentAsBase64(dataUrl);
        result.sourceUrl = "";
      } else {
        throw new Error("PDF viewer tidak berisi dokumen yang dapat dibaca.");
      }

      if (autoClose && found.viewerEl) {
        const closed = closeViewerNear(found.viewerEl, strictScope, btn);
        if (closed) {
          await waitForCondition(
            () => !document.contains(found.viewerEl) || found.viewerEl.offsetParent === null,
            600,
            30
          );
        }
      } else if (!autoClose && found.viewerEl) {
        const keepHighlight =
          found.viewerEl.dataset?.verdokHighlightActive === "1" &&
          found.pdfUrl &&
          found.pdfUrl === found.viewerEl.dataset?.verdokOriginalUrl;
        if (!keepHighlight) {
          const docType = inferDocTypeFromLabel(buttonText) || inferViewerDocType(found.viewerEl);
          if (docType) {
            applyPdfViewerPreset(found.viewerEl, docType);
          } else {
            applyPdfViewerHeight(found.viewerEl, "");
          }
        } else {
          applyPdfViewerHeight(
            found.viewerEl,
            found.viewerEl.dataset?.verdokDocType || inferDocTypeFromLabel(buttonText) || inferViewerDocType(found.viewerEl)
          );
        }
      }
      return result;
    } finally {
      activeDocFetchCount = Math.max(0, activeDocFetchCount - 1);
      if (activeDocFetchCount === 0 && !autoClose) {
        schedulePdfViewerScan();
      }
    }
  }

  function findTranskripCardForToggle(btn) {
    return findSingleDocCardContainer(btn);
  }

  async function toggleSingleCardValidSwitch(scope, cardLabel) {
    if (!scope || scope === document || scope === document.body) {
      return { ok: false, reason: `Kontainer kartu ${cardLabel} tunggal tidak ditemukan — dibatalkan demi keamanan.` };
    }

    // Extra safety: never operate on a container that encloses Submit / Simpan buttons
    const dangerousBtn = Array.from(scope.querySelectorAll("button")).find((b) =>
      /SUBMIT\s+VERIFIKASI|SIMPAN\s+DRAF/i.test((b.innerText || "").trim())
    );
    if (dangerousBtn) {
      return { ok: false, reason: "Kontainer mencakup tombol Submit/Simpan — dibatalkan demi keamanan." };
    }

    const checkboxes = Array.from(scope.querySelectorAll('input[type="checkbox"]'));
    if (checkboxes.length === 1) {
      const cb = checkboxes[0];
      if (cb.disabled) {
        return { ok: false, reason: `Toggle Valid pada kartu ${cardLabel} sedang disabled.` };
      }
      if (cb.checked) {
        return { ok: true, toggled: false, alreadyValid: true };
      }
      cb.click();
      await sleep(50);
      if (!cb.checked) {
        const wrapper = cb.closest?.('label, [role="switch"], .MuiSwitch-root');
        if (wrapper && wrapper !== cb) {
          wrapper.click();
          await sleep(50);
        }
      }
      return {
        ok: Boolean(cb.checked),
        toggled: Boolean(cb.checked),
        alreadyValid: false,
        reason: cb.checked ? "" : "Toggle tidak berubah ke status Valid.",
      };
    }

    if (checkboxes.length === 0) {
      const switches = Array.from(scope.querySelectorAll('[role="switch"]'));
      if (switches.length === 1) {
        const sw = switches[0];
        if (sw.getAttribute("aria-checked") === "true") {
          return { ok: true, toggled: false, alreadyValid: true };
        }
        sw.click();
        await sleep(50);
        const nowOn = sw.getAttribute("aria-checked") === "true";
        return {
          ok: nowOn,
          toggled: nowOn,
          alreadyValid: false,
          reason: nowOn ? "" : "Switch tidak berubah ke status Valid.",
        };
      }
    }

    return { ok: false, reason: `Toggle Valid tunggal pada kartu ${cardLabel} tidak ditemukan.` };
  }

  function inferAgeGuardJenjang(prodi = "", jabatan = "") {
    const p = String(prodi || "").toUpperCase();
    if (p.trim()) {
      if (/\bS-?2\b|MAGISTER/.test(p)) return "S-2";
      if (/\bD-?IV\b|\bD4\b|DIPLOMA\s*(?:IV|4)/.test(p)) return "D-IV";
      if (/\bD-?III\b|\bD3\b|DIPLOMA\s*(?:III|3)/.test(p)) return "D-III";
      if (
        /\b(?:SMA|SMK|STM|SMU|MA|MAK|SLTA|PAKET\s*C)\b|MADRASAH\s+ALIYAH|SEKOLAH\s+(?:MENENGAH|LANJUTAN)/.test(
          p
        )
      ) {
        return "SLTA";
      }
      if (/\bS-?1\b|SARJANA|STRATA\s*1/.test(p)) return "S-1";
    }
    const j = String(jabatan || "").trim();
    if (j) {
      if (/pengadministrasi\s+perkantoran/i.test(j)) return "SLTA";
      if (/pengolah\s+data\s+dan\s+informasi/i.test(j)) return "D-III";
      if (/dosen\s+asisten\s+ahli|widyaiswara/i.test(j)) return "S-2";
      return "S-1";
    }
    return "";
  }

  function calcAgeOnCutoffIso(dobIso) {
    const m = String(dobIso || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return null;
    const dob = { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
    let years = AGE_CUTOFF.year - dob.year;
    let months = AGE_CUTOFF.month - dob.month;
    let days = AGE_CUTOFF.day - dob.day;
    if (days < 0) {
      months -= 1;
      const prevMonthDays = new Date(AGE_CUTOFF.year, AGE_CUTOFF.month - 1, 0).getDate();
      days += prevMonthDays;
    }
    if (months < 0) {
      years -= 1;
      months += 12;
    }
    return {
      years,
      months,
      days,
      label: `${years} thn ${months} bln ${days} hr`,
    };
  }

  function isDobOutsideSpec(dobIso, spec) {
    if (!dobIso || !spec) return "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dobIso)) return "";
    if (dobIso < spec.minDob) return "TOO_OLD";
    if (dobIso > spec.maxDob) return "TOO_YOUNG";
    return "";
  }

  function escapeGuardHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function getTmsCardLabel(kind) {
    return TMS_CARD_LABELS[kind] || TMS_CARD_LABELS.other;
  }

  function clearAllGuardState({ keepContext = false } = {}) {
    ageGuardBypassKeys.clear();
    if (!keepContext) {
      ageGuardOcrContext = null;
      tmsGuardContext = null;
    }
    closeAgeGuardModal();
  }

  function getMatchedGuardContext(ctx, applicantKey, url) {
    if (!ctx) return null;
    const ctxKey = String(ctx.applicantKey || "").trim();
    const curKey = String(applicantKey || "").trim();
    if (ctxKey && curKey && ctxKey !== curKey) {
      return null;
    }
    if (!ctxKey && curKey) {
      return null;
    }
    if (!curKey && ctx.url && url && ctx.url !== url) {
      return null;
    }
    return ctx;
  }

  function getMatchedAgeGuardOcrContext(applicantKey, url) {
    return getMatchedGuardContext(ageGuardOcrContext, applicantKey, url);
  }

  function getActiveTmsContextItems(ctx) {
    if (!ctx || !(ctx.itemsBySource instanceof Map)) return [];
    const out = [];
    for (const list of ctx.itemsBySource.values()) {
      if (Array.isArray(list)) out.push(...list);
    }
    return out;
  }

  function normalizeIncomingTmsItem(raw, fallbackSource = "full") {
    if (!raw || typeof raw !== "object") return null;
    const cardKind = String(raw.cardKind || "").trim().toLowerCase() || "other";
    const source = String(raw.source || fallbackSource || `doc:${cardKind}`).trim();
    const tmsId = String(raw.tmsId || raw.tms_id || "").trim().toLowerCase();
    const title = String(raw.title || raw.detail || (tmsId ? `TMS ${tmsId.toUpperCase()}` : "Temuan TMS")).trim();
    const detail = String(raw.detail || "").trim();
    const key = String(raw.key || `${source}|${cardKind}|${tmsId}|${title.toLowerCase()}`).trim();
    return { key, source, cardKind, tmsId, title, detail };
  }

  function applyTmsGuardContextMessage(msg = {}) {
    const applicantKey = String(msg.applicantKey || "").trim();
    const url = String(msg.url || window.location?.href || "");
    let pageKey = lastAgeGuardApplicantKey;
    if (!pageKey && isDetailPageUrl(url)) {
      try {
        const pd = extractPageData();
        pageKey = pd.nik || pd.no_register || "";
      } catch {
        pageKey = "";
      }
    }
    if (!applicantKey && pageKey) {
      return evaluatePageTmsGuard();
    }

    const prevKey = String(tmsGuardContext?.applicantKey || ageGuardOcrContext?.applicantKey || "").trim();
    if (prevKey && applicantKey && prevKey !== applicantKey) {
      clearAllGuardState();
    }

    const hasAgeFields =
      "jenjang" in msg ||
      "hasUsiaTms" in msg ||
      "hasOcrUsiaWarn" in msg ||
      "ocrKtpDob" in msg ||
      "ocrTranskripDob" in msg;
    const isReplace = msg.mode === "replace" || msg.type === "SET_PAGE_AGE_GUARD_CONTEXT";
    if (hasAgeFields || isReplace) {
      ageGuardOcrContext = {
        applicantKey,
        url,
        jenjang: String(msg.jenjang || "").trim(),
        hasUsiaTms: Boolean(msg.hasUsiaTms),
        hasOcrUsiaWarn: Boolean(msg.hasOcrUsiaWarn),
        ocrKtpDob: String(msg.ocrKtpDob || "").trim(),
        ocrTranskripDob: String(msg.ocrTranskripDob || "").trim(),
      };
    }

    if ("tmsItems" in msg || msg.type === "SET_PAGE_TMS_GUARD_CONTEXT") {
      const prevItems = getActiveTmsContextItems(tmsGuardContext);
      const prevKeys = new Set(prevItems.map((it) => it.key));

      const rawItems = Array.isArray(msg.tmsItems) ? msg.tmsItems : [];
      const fallbackSrc = String(msg.source || "full").trim();
      const normalized = rawItems.map((it) => normalizeIncomingTmsItem(it, fallbackSrc)).filter(Boolean);

      if (msg.mode === "merge_source" && msg.source) {
        if (!tmsGuardContext || (tmsGuardContext.applicantKey && applicantKey && tmsGuardContext.applicantKey !== applicantKey)) {
          tmsGuardContext = { applicantKey, url, itemsBySource: new Map() };
        } else {
          tmsGuardContext.applicantKey = applicantKey || tmsGuardContext.applicantKey;
          tmsGuardContext.url = url || tmsGuardContext.url;
        }
        tmsGuardContext.itemsBySource.set(String(msg.source), normalized);
      } else {
        const grouped = new Map();
        for (const it of normalized) {
          const src = it.source || fallbackSrc;
          if (!grouped.has(src)) grouped.set(src, []);
          grouped.get(src).push(it);
        }
        tmsGuardContext = { applicantKey, url, itemsBySource: grouped };
      }

      const nextItems = getActiveTmsContextItems(tmsGuardContext);
      let addedNewItem = false;
      const newKinds = new Set();
      for (const it of nextItems) {
        if (!prevKeys.has(it.key)) {
          addedNewItem = true;
          newKinds.add(it.cardKind);
        }
      }
      if (addedNewItem) {
        ageGuardBypassKeys.delete(`submit|${applicantKey}`);
        ageGuardBypassKeys.delete("submit|");
        for (const k of newKinds) {
          ageGuardBypassKeys.delete(`toggle:${k}|${applicantKey}`);
          ageGuardBypassKeys.delete(`toggle:${k}|`);
          if (k === "transkrip") {
            ageGuardBypassKeys.delete(`toggle|${applicantKey}`);
            ageGuardBypassKeys.delete("toggle|");
          }
        }
      }
    }

    refreshAgeGuardBanner();
    return evaluatePageTmsGuard();
  }

  function resolveTmsCardKind(rawKind, docSummary = null) {
    const k = String(rawKind || "").trim().toLowerCase() || "other";
    if (k === "akreditasi") {
      const cards = Array.isArray(docSummary?.cards) ? docSummary.cards : [];
      if (cards.some((c) => c.kind === "akreditasi")) return "akreditasi";
      if (cards.some((c) => c.kind === "transkrip")) return "transkrip";
    }
    return k;
  }

  function evaluatePageTmsGuard(prefetchedData = null) {
    const url = window.location?.href || "";
    if (!/\/detail(?:[/?#]|$)/i.test(url)) {
      if (lastAgeGuardApplicantKey || ageGuardOcrContext || tmsGuardContext || ageGuardBypassKeys.size > 0) {
        lastAgeGuardApplicantKey = "";
        clearAllGuardState();
        removeAgeGuardBanner();
      }
      if (floatingInspectorState.applicantKey || Object.keys(floatingInspectorState.docs).length > 0) {
        resetFloatingInspector();
      }
      return { blocked: false, ageBlocked: false, status: "NOT_DETAIL", items: [], affectedKinds: [] };
    }
    let d = prefetchedData;
    if (!d) {
      try {
        d = extractPageData();
      } catch {
        return { blocked: false, ageBlocked: false, status: "NO_DATA", items: [], affectedKinds: [] };
      }
    }
    const applicantKey = d.nik || d.no_register || "";
    if (lastAgeGuardApplicantKey && applicantKey && lastAgeGuardApplicantKey !== applicantKey) {
      ageGuardBypassKeys.clear();
      if (ageGuardOcrContext?.applicantKey && ageGuardOcrContext.applicantKey !== applicantKey) {
        ageGuardOcrContext = null;
      }
      if (tmsGuardContext?.applicantKey && tmsGuardContext.applicantKey !== applicantKey) {
        tmsGuardContext = null;
      }
      if (floatingInspectorState.applicantKey && floatingInspectorState.applicantKey !== applicantKey) {
        resetFloatingInspector();
      }
      closeAgeGuardModal();
    }
    if (applicantKey) {
      lastAgeGuardApplicantKey = applicantKey;
    }

    const ctx = getMatchedAgeGuardOcrContext(applicantKey, url);
    const matchedTmsCtx = getMatchedGuardContext(tmsGuardContext, applicantKey, url);
    const jenjang = inferAgeGuardJenjang(d.prodi, d.jabatan) || ctx?.jenjang || "";
    const spec = AGE_LIMITS[jenjang] || {
      minYears: 18,
      maxYears: 35,
      minDob: "1991-11-27",
      maxDob: "2008-11-27",
      tmsId: "3s",
    };

    const effectiveDob = d.tgl_lahir_ktp || d.tgl_lahir_ijazah || ctx?.ocrKtpDob || "";
    const primaryViolation = isDobOutsideSpec(effectiveDob, spec);
    const ijazahViolation = isDobOutsideSpec(d.tgl_lahir_ijazah, spec);
    const ocrKtpViolation = isDobOutsideSpec(ctx?.ocrKtpDob, spec);
    const ocrTrViolation = isDobOutsideSpec(ctx?.ocrTranskripDob, spec);

    const hasPrimaryTms = Boolean(primaryViolation) || Boolean(ctx?.hasUsiaTms);
    const hasConflictTms =
      !hasPrimaryTms &&
      Boolean(ijazahViolation || ocrKtpViolation || ocrTrViolation || ctx?.hasOcrUsiaWarn);
    const ageBlocked = hasPrimaryTms || hasConflictTms;

    const offenderDob = ageBlocked
      ? (primaryViolation && effectiveDob) ||
        (ijazahViolation && d.tgl_lahir_ijazah) ||
        (ocrTrViolation && ctx?.ocrTranskripDob) ||
        (ocrKtpViolation && ctx?.ocrKtpDob) ||
        effectiveDob
      : "";
    const ageObj = (ageBlocked ? offenderDob : effectiveDob)
      ? calcAgeOnCutoffIso(ageBlocked ? offenderDob : effectiveDob)
      : null;
    const ageLabel = ageObj ? ageObj.label : "-";
    const violationKind = ageBlocked
      ? primaryViolation || ijazahViolation || ocrTrViolation || ocrKtpViolation || "TOO_OLD"
      : "";
    const ageSeverity = ageBlocked ? (hasPrimaryTms ? "TMS" : "CONFLICT_TMS") : "";
    const ageHeadline = !ageBlocked
      ? ""
      : ageSeverity === "TMS"
        ? violationKind === "TOO_YOUNG"
          ? `USIA TMS (Belum 18 Tahun) — ${ageLabel} per 27 Nov 2026`
          : `USIA TMS (Terlalu Tua / Lewat Batas) — ${ageLabel} per 27 Nov 2026`
        : `KONFLIK TGL LAHIR BERPOTENSI USIA TMS (${offenderDob} / ${ageLabel} per 27 Nov 2026)`;

    const rawContextItems = getActiveTmsContextItems(matchedTmsCtx);
    const docSummary =
      typeof document !== "undefined" && typeof document.querySelectorAll === "function"
        ? getAllDocCardValidSummary()
        : { cards: [] };

    const items = [];
    const seenItemKeys = new Set();
    if (ageBlocked) {
      const ageItemKey = `age|transkrip|${spec.tmsId}`;
      seenItemKeys.add(ageItemKey);
      items.push({
        key: ageItemKey,
        source: "age",
        cardKind: "transkrip",
        targetKind: "transkrip",
        tmsId: spec.tmsId,
        title: ageHeadline,
        detail: `Batas ${jenjang || "Umum"}: ${spec.minYears}–${spec.maxYears} thn per 27 Nov 2026 (lahir ${spec.minDob} s.d. ${spec.maxDob}).`,
      });
    }

    const nonAgeItems = [];
    for (const rawIt of rawContextItems) {
      if (!rawIt) continue;
      const isAgeCode = ["3q", "3r", "3s"].includes(rawIt.tmsId) && /usia/i.test(rawIt.title || "");
      if (ageBlocked && isAgeCode) continue;
      const targetKind = resolveTmsCardKind(rawIt.cardKind, docSummary);
      const dedupeKey = `${targetKind}|${rawIt.tmsId}|${String(rawIt.title || "").toLowerCase()}`;
      if (seenItemKeys.has(dedupeKey)) continue;
      seenItemKeys.add(dedupeKey);
      const itemObj = {
        ...rawIt,
        targetKind,
      };
      items.push(itemObj);
      nonAgeItems.push(itemObj);
    }

    if (items.length === 0) {
      return {
        blocked: false,
        ageBlocked: false,
        ageSeverity: "",
        status: "MS",
        jenjang: jenjang || "Umum",
        ageLabel,
        applicantKey,
        items: [],
        affectedKinds: [],
      };
    }

    const affectedKinds = [];
    for (const it of items) {
      if (it.targetKind && !affectedKinds.includes(it.targetKind)) {
        affectedKinds.push(it.targetKind);
      }
    }

    const severity = hasPrimaryTms || nonAgeItems.length > 0 ? "TMS" : "CONFLICT_TMS";
    const cardLabelsText = affectedKinds.map((k) => getTmsCardLabel(k)).join(", ");
    let headline = ageHeadline;
    if (!ageBlocked) {
      headline =
        nonAgeItems.length === 1
          ? `${nonAgeItems[0].title}${nonAgeItems[0].tmsId ? ` [${nonAgeItems[0].tmsId}]` : ""}`
          : `${nonAgeItems.length} Temuan TMS (${cardLabelsText})`;
    } else if (nonAgeItems.length > 0) {
      headline = `${ageHeadline} + ${nonAgeItems.length} TMS Lain (${cardLabelsText})`;
    }

    return {
      blocked: true,
      ageBlocked,
      ageSeverity,
      severity,
      violationKind,
      headline,
      items,
      affectedKinds,
      jenjang: jenjang || "Umum",
      maxYears: spec.maxYears,
      minYears: spec.minYears,
      minDob: spec.minDob,
      maxDob: spec.maxDob,
      tmsId: ageBlocked ? spec.tmsId : items.find((x) => x.tmsId)?.tmsId || "",
      ageLabel,
      offenderDob,
      applicantKey,
      nama: d.nama || "",
      nik: d.nik || "",
      tglKtp: d.tgl_lahir_ktp || "",
      tglIjazah: d.tgl_lahir_ijazah || "",
      ocrTranskripDob: ctx?.ocrTranskripDob || "",
    };
  }

  function evaluatePageAgeGuard(prefetchedData = null) {
    return evaluatePageTmsGuard(prefetchedData);
  }

  function isToggleElCurrentlyValid(el) {
    if (!el) return false;
    if (el.tagName === "INPUT" && el.type === "checkbox") {
      return Boolean(el.checked);
    }
    if (el.getAttribute?.("role") === "switch") {
      return el.getAttribute("aria-checked") === "true";
    }
    const innerCb = el.querySelector?.('input[type="checkbox"]');
    if (innerCb) return Boolean(innerCb.checked);
    const innerSw = el.querySelector?.('[role="switch"]');
    if (innerSw) return innerSw.getAttribute("aria-checked") === "true";
    return Boolean(
      el.classList?.contains("mat-checked") ||
        el.classList?.contains("mat-mdc-slide-toggle-checked") ||
        el.getAttribute?.("aria-checked") === "true"
    );
  }

  function findToggleTriggerFromEventTarget(target) {
    if (!target || typeof target.closest !== "function") return null;
    if (target.closest(`#${AGE_GUARD_MODAL_ID}, #${AGE_GUARD_BANNER_ID}, #${SLTA_SBS_OVERLAY_ID}`)) return null;
    return target.closest('input[type="checkbox"], [role="switch"], mat-slide-toggle, label');
  }

  function findDocCardScopeForToggle(toggleEl) {
    let node = toggleEl;
    for (let i = 0; i < 12 && node && node !== document.body; i++) {
      const cbs = node.querySelectorAll ? Array.from(node.querySelectorAll('input[type="checkbox"]')) : [];
      const sws = node.querySelectorAll ? Array.from(node.querySelectorAll('[role="switch"]')) : [];
      if (cbs.length > 1 || sws.length > 1) return null;
      const btns = node.querySelectorAll ? Array.from(node.querySelectorAll("button")) : [];
      const hasDanger = btns.some((b) =>
        /SUBMIT\s+VERIFIKASI|SIMPAN\s+DRAF/i.test((b.innerText || b.textContent || "").trim())
      );
      if (hasDanger) return null;
      const hasDocMarker =
        btns.some((b) =>
          /Transkrip|Daftar\s+Nilai|Surat\s+Lamaran|Surat\s+Pernyataan|Akreditasi|Disabilitas|Papua|OAP|Akta/i.test(
            (b.innerText || b.textContent || "").trim()
          )
        ) ||
        /Transkrip\s+Nilai|Daftar\s+Nilai|Surat\s+Lamaran|Surat\s+Pernyataan|Surat\s+Keterangan\s+Disabilitas|Suket\s+Disabilitas|Orang\s+Asli\s+Papua|Suket\s+OAP|Sertifikat\s+Akreditasi/i.test(
          node.innerText || node.textContent || ""
        );
      if ((cbs.length === 1 || (cbs.length === 0 && sws.length === 1)) && hasDocMarker) {
        return node;
      }
      node = node.parentElement;
    }
    return null;
  }

  function getDocCardKindFromScope(scope) {
    if (!scope) return "";
    const btns = scope.querySelectorAll ? Array.from(scope.querySelectorAll("button")) : [];
    const btnTexts = btns.map((b) => (b.innerText || b.textContent || "").trim()).join(" ");
    if (/Transkrip|Daftar\s+Nilai/i.test(btnTexts)) return "transkrip";
    if (/Surat\s+Lamaran|Surat\s+Pernyataan/i.test(btnTexts)) return "surat_lamaran";
    if (/Disabilitas/i.test(btnTexts)) return "disabilitas";
    if (/Papua|OAP|Akta/i.test(btnTexts)) return "oap";
    if (/Akreditasi/i.test(btnTexts)) return "akreditasi";
    const txt = String(scope.innerText || scope.textContent || "");
    const matches = [];
    if (/Transkrip|Daftar\s+Nilai/i.test(txt)) matches.push("transkrip");
    if (/Surat\s+Lamaran|Surat\s+Pernyataan/i.test(txt)) matches.push("surat_lamaran");
    if (/Surat\s+Keterangan\s+Disabilitas|Suket\s+Disabilitas|\bDisabilitas\b/i.test(txt)) matches.push("disabilitas");
    if (/Orang\s+Asli\s+Papua|Suket\s+OAP|\bOAP\b|Akta\s+Kelahiran/i.test(txt)) matches.push("oap");
    if (/Sertifikat\s+Akreditasi|Akreditasi\s+(?:PT|Perguruan|Program\s+Studi)/i.test(txt)) matches.push("akreditasi");
    if (matches.length === 1) return matches[0];
    return "other";
  }

  function findTranskripCardScopeOnPage() {
    const btns = Array.from(document.querySelectorAll("button")).filter(
      (b) =>
        !isInsideVerdokOverlayOrUi(b) &&
        !/SUBMIT|SIMPAN|TUTUP|VERIFIKASI|KUNCI/i.test((b.innerText || b.textContent || "").trim()) &&
        /Transkrip|Daftar\s+Nilai/i.test((b.innerText || b.textContent || "").trim())
    );
    for (const btn of btns) {
      const scope = findDocCardScopeForToggle(btn) || findSingleDocCardContainer(btn);
      if (scope && getDocCardKindFromScope(scope) === "transkrip") return scope;
    }
    return null;
  }

  function getAllDocCardValidSummary() {
    const docBtns = Array.from(document.querySelectorAll("button")).filter((b) => {
      if (isInsideVerdokOverlayOrUi(b)) return false;
      const t = (b.innerText || b.textContent || "").trim();
      if (!t || /SUBMIT|SIMPAN|TUTUP|VERIFIKASI|KUNCI/i.test(t)) return false;
      return /Transkrip|Daftar\s+Nilai|Surat\s+Lamaran|Surat\s+Pernyataan|Akreditasi|Disabilitas|Papua|OAP|Akta/i.test(
        t
      );
    });
    const seenScopes = new Set();
    let totalCards = 0;
    let transkripValid = null;
    let anyInvalid = false;
    const cards = [];
    const byKind = {};
    for (const btn of docBtns) {
      const scope = findDocCardScopeForToggle(btn) || findSingleDocCardContainer(btn);
      if (!scope || seenScopes.has(scope)) continue;
      const state = isCardToggleCurrentlyValid(scope);
      if (!state.ok) continue;
      seenScopes.add(scope);
      totalCards += 1;
      const kind = getDocCardKindFromScope(scope);
      const entry = { kind, scope, valid: Boolean(state.valid) };
      cards.push(entry);
      if (!byKind[kind]) {
        byKind[kind] = entry;
      } else if (entry.valid) {
        byKind[kind] = entry;
      }
      if (kind === "transkrip") {
        transkripValid = state.valid;
      }
      if (!state.valid) {
        anyInvalid = true;
      }
    }
    return { totalCards, transkripValid, anyInvalid, cards, byKind };
  }

  function findDocCardScopeByKind(kind) {
    if (!kind) return findTranskripCardScopeOnPage();
    const summary = getAllDocCardValidSummary();
    const validMatch = summary.cards.find((c) => c.kind === kind && c.valid);
    if (validMatch?.scope) return validMatch.scope;
    const anyMatch = summary.cards.find((c) => c.kind === kind);
    if (anyMatch?.scope) return anyMatch.scope;
    if (kind === "transkrip") return findTranskripCardScopeOnPage();
    return null;
  }

  function removeAgeGuardBanner() {
    const old = document.getElementById?.(AGE_GUARD_BANNER_ID);
    if (old) old.remove();
    syncSltaSbsAlertBanner();
  }

  function refreshAgeGuardBanner() {
    if (!document.body || typeof document.createElement !== "function") return;
    const guard = evaluatePageTmsGuard();
    if (!guard.blocked) {
      removeAgeGuardBanner();
      return;
    }
    injectStyles();
    let banner = document.getElementById?.(AGE_GUARD_BANNER_ID);
    if (!banner) {
      banner = document.createElement("div");
      banner.id = AGE_GUARD_BANNER_ID;
      document.body.prepend?.(banner);
    }
    const affectedLabels = (guard.affectedKinds || []).map((k) => getTmsCardLabel(k)).join(", ");
    const nonAgeItems = (guard.items || []).filter((it) => it.source !== "age");
    if (guard.ageBlocked && nonAgeItems.length === 0) {
      const dobSummary = [
        guard.tglKtp ? `KTP: ${escapeGuardHtml(guard.tglKtp)}` : "",
        guard.tglIjazah ? `Ijazah: ${escapeGuardHtml(guard.tglIjazah)}` : "",
        guard.ocrTranskripDob ? `OCR Transkrip: ${escapeGuardHtml(guard.ocrTranskripDob)}` : "",
      ]
        .filter(Boolean)
        .join(" • ");
      banner.innerHTML =
        `<div class="verdok-ag-title">⛔ TAHAN! ${escapeGuardHtml(guard.headline)}</div>` +
        `<div class="verdok-ag-sub">Jenjang ${escapeGuardHtml(guard.jenjang)} (maks ${guard.maxYears} thn, lahir min ${escapeGuardHtml(guard.minDob)}) • ${dobSummary} • <b>Jangan centang Valid pada Transkrip/Daftar Nilai — pilih Tidak Valid + alasan TMS ${escapeGuardHtml(guard.tmsId)}!</b></div>`;
      syncSltaSbsAlertBanner();
      return;
    }

    const summaryItems = (guard.items || [])
      .slice(0, 4)
      .map((it) => {
        const tag = it.tmsId ? `[${escapeGuardHtml(it.tmsId)}] ` : "";
        return `${escapeGuardHtml(getTmsCardLabel(it.targetKind || it.cardKind))}: ${tag}${escapeGuardHtml(it.title)}`;
      })
      .join(" • ");
    banner.innerHTML =
      `<div class="verdok-ag-title">⛔ TAHAN! ${escapeGuardHtml(guard.headline)}</div>` +
      `<div class="verdok-ag-sub">${summaryItems} • <b>Jangan centang Valid pada ${escapeGuardHtml(affectedLabels || "kartu TMS")} — pilih Tidak Valid + alasan TMS!</b></div>`;
    syncSltaSbsAlertBanner();
  }

  function scheduleAgeGuardRefresh() {
    clearTimeout(ageGuardTimer);
    ageGuardTimer = setTimeout(refreshAgeGuardBanner, 120);
  }

  function closeAgeGuardModal() {
    const existing = document.getElementById?.(AGE_GUARD_MODAL_ID);
    if (existing) existing.remove();
  }

  function showAgeGuardModal({ mode = "toggle", cardKind = "transkrip", guard, triggerEl = null, unresolvedKinds = [] }) {
    if (!document.body || typeof document.createElement !== "function") return;
    injectStyles();
    closeAgeGuardModal();

    const modal = document.createElement("div");
    modal.id = AGE_GUARD_MODAL_ID;
    const isSubmit = mode === "submit";
    const activeKinds =
      isSubmit && Array.isArray(unresolvedKinds) && unresolvedKinds.length > 0
        ? unresolvedKinds
        : isSubmit
          ? guard.affectedKinds || ["transkrip"]
          : [cardKind];
    const itemsForModal = (guard.items || []).filter((it) =>
      isSubmit ? activeKinds.includes(it.targetKind || it.cardKind) : (it.targetKind || it.cardKind) === cardKind
    );
    const displayItems = itemsForModal.length > 0 ? itemsForModal : guard.items || [];
    const onlyAge = Boolean(guard.ageBlocked) && displayItems.every((it) => it.source === "age");
    const targetCardLabel = getTmsCardLabel(cardKind);
    const submitCardsLabel = activeKinds.map((k) => getTmsCardLabel(k)).join(", ") || "kartu TMS";

    let headline;
    let actionAdvice;
    if (isSubmit) {
      headline = onlyAge
        ? "TAHAN SUBMIT! Pelamar Ini Usia TMS (Melewati Batas)"
        : "TAHAN SUBMIT! Ada Temuan TMS yang Belum Ditandai Tidak Valid";
      actionAdvice = onlyAge
        ? `Kamu hampir meloloskan (MS) pelamar yang umurnya melewati batas! Matikan toggle <b>Valid</b> pada kartu <b>Transkrip / Daftar Nilai</b> lalu pilih alasan TMS <b>${escapeGuardHtml(guard.tmsId)}</b> sebelum Submit.`
        : `Kamu hampir meloloskan (MS) pelamar yang memiliki temuan <b>TMS</b>! Pastikan kartu <b>${escapeGuardHtml(submitCardsLabel)}</b> dalam status <b>Tidak Valid</b> dan pilih alasan TMS sebelum Submit.`;
    } else {
      headline = onlyAge
        ? "TAHAN! Jangan Validkan Transkrip / Daftar Nilai"
        : `TAHAN! Jangan Validkan ${targetCardLabel}`;
      const firstCode = displayItems.find((it) => it.tmsId)?.tmsId || guard.tmsId || "";
      const codeHint = firstCode ? ` (kode TMS <b>${escapeGuardHtml(firstCode)}</b>)` : "";
      actionAdvice = onlyAge
        ? `Per Juknis, alasan TMS usia diinput di kartu <b>Transkrip / Daftar Nilai</b> (kode TMS <b>${escapeGuardHtml(guard.tmsId)}</b>). Jangan ubah kartu ini ke <b>Valid</b>!`
        : `Kartu <b>${escapeGuardHtml(targetCardLabel)}</b> memiliki temuan <b>TMS</b>${codeHint}. Pilih <b>Tidak Valid</b> dan isi alasan TMS — jangan ubah ke <b>Valid</b>!`;
    }

    const card = document.createElement("div");
    card.className = "verdok-ag-card";

    const head = document.createElement("div");
    head.className = "verdok-ag-head";
    head.textContent = `⛔ ${headline}`;

    const body = document.createElement("div");
    body.className = "verdok-ag-body";

    const meta = document.createElement("div");
    meta.className = "verdok-ag-meta";
    const pelamarLine = `<div><b>Pelamar:</b> ${escapeGuardHtml(guard.nama || "-")} ${guard.nik ? `(${escapeGuardHtml(guard.nik)})` : ""}</div>`;
    const ageLines = onlyAge
      ? `<div><b>Status Usia:</b> ${escapeGuardHtml(guard.headline)}</div>` +
        `<div><b>Tgl Lahir KTP / Ijazah:</b> ${escapeGuardHtml(guard.tglKtp || "-")} / ${escapeGuardHtml(guard.tglIjazah || "-")}${guard.ocrTranskripDob ? ` • OCR: ${escapeGuardHtml(guard.ocrTranskripDob)}` : ""}</div>` +
        `<div><b>Batas ${escapeGuardHtml(guard.jenjang)}:</b> ${guard.minYears}–${guard.maxYears} thn per 27 Nov 2026 (lahir ${escapeGuardHtml(guard.minDob)} s.d. ${escapeGuardHtml(guard.maxDob)})</div>`
      : displayItems
          .map((it) => {
            const lbl = escapeGuardHtml(getTmsCardLabel(it.targetKind || it.cardKind));
            const code = it.tmsId ? `[${escapeGuardHtml(it.tmsId)}] ` : "";
            return `<div><b>${lbl}:</b> ${code}${escapeGuardHtml(it.title)}</div>`;
          })
          .join("");
    meta.innerHTML = pelamarLine + ageLines;

    const advice = document.createElement("div");
    advice.innerHTML = actionAdvice;

    body.appendChild(meta);
    body.appendChild(advice);

    const actions = document.createElement("div");
    actions.className = "verdok-ag-actions";

    const holdBtn = document.createElement("button");
    holdBtn.id = "verdok-age-btn-hold";
    holdBtn.className = "verdok-ag-btn-safe";
    holdBtn.textContent = isSubmit
      ? onlyAge
        ? "🛡️ Tahan Submit — Cek Transkrip"
        : "🛡️ Tahan Submit — Cek Kartu TMS"
      : "🛡️ Tahan & Batalkan (Tetap Tidak Valid)";
    holdBtn.addEventListener("click", () => {
      closeAgeGuardModal();
      if (isSubmit) {
        const scrollKind = activeKinds[0] || "transkrip";
        const targetScope = findDocCardScopeByKind(scrollKind);
        targetScope?.scrollIntoView?.({ block: "center" });
      }
    });

    const overrideBtn = document.createElement("button");
    overrideBtn.id = "verdok-age-btn-override";
    overrideBtn.className = "verdok-ag-btn-override";
    overrideBtn.textContent = isSubmit ? "Tetap Lanjutkan Submit" : "Tetap Validkan (Abaikan)";
    overrideBtn.addEventListener("click", () => {
      const appKey = guard.applicantKey || "";
      if (isSubmit) {
        ageGuardBypassKeys.add(`submit|${appKey}`);
      } else {
        ageGuardBypassKeys.add(`toggle:${cardKind}|${appKey}`);
        if (cardKind === "transkrip") {
          ageGuardBypassKeys.add(`toggle|${appKey}`);
        }
      }
      closeAgeGuardModal();
      if (triggerEl && typeof triggerEl.click === "function") {
        if (!triggerEl.dataset) triggerEl.dataset = {};
        triggerEl.dataset.verdokAgeGuardBypass = "1";
        try {
          triggerEl.click();
        } finally {
          delete triggerEl.dataset.verdokAgeGuardBypass;
        }
      }
    });

    actions.appendChild(overrideBtn);
    actions.appendChild(holdBtn);
    card.appendChild(head);
    card.appendChild(body);
    card.appendChild(actions);
    modal.appendChild(card);
    document.body.appendChild(modal);
    holdBtn.focus?.();
  }

  function handleTmsGuardInteraction(e, target) {
    if (!target) return;
    if (typeof target.closest === "function" && target.closest(`#${AGE_GUARD_MODAL_ID}, #${AGE_GUARD_BANNER_ID}`)) {
      return;
    }

    // 1. Guard manual SUBMIT VERIFIKASI / SIMPAN DRAF clicks when any TMS card is still Valid (or no card Invalid)
    const actionBtn = typeof target.closest === "function" ? target.closest('button, a, [role="button"]') : null;
    if (actionBtn) {
      if (actionBtn.dataset?.verdokAgeGuardBypass === "1") return;
      const label = (actionBtn.innerText || actionBtn.textContent || "").trim();
      if (/\b(?:SUBMIT\s+VERIFIKASI|SIMPAN\s+DRAF)\b/i.test(label)) {
        const guard = evaluatePageTmsGuard();
        if (guard.blocked && !ageGuardBypassKeys.has(`submit|${guard.applicantKey || ""}`)) {
          const docSummary = getAllDocCardValidSummary();
          const affected = Array.isArray(guard.affectedKinds) ? guard.affectedKinds : [];
          const unresolvedKinds = affected.filter((k) =>
            docSummary.cards.some((c) => c.kind === k && c.valid === true)
          );
          const shouldHoldSubmit =
            unresolvedKinds.length > 0 ||
            (docSummary.totalCards > 0 && !docSummary.anyInvalid) ||
            docSummary.totalCards === 0;
          if (shouldHoldSubmit) {
            e.preventDefault?.();
            e.stopPropagation?.();
            e.stopImmediatePropagation?.();
            showAgeGuardModal({ mode: "submit", guard, triggerEl: actionBtn, unresolvedKinds });
          }
        }
        return;
      }
    }

    // 2. Guard manual toggle turning an offending TMS card ON (Tidak Valid -> Valid)
    const toggleTrigger = findToggleTriggerFromEventTarget(target);
    if (toggleTrigger) {
      if (toggleTrigger.dataset?.verdokAgeGuardBypass === "1") return;
      const scope = findDocCardScopeForToggle(toggleTrigger);
      if (!scope) return;
      const kind = getDocCardKindFromScope(scope);
      const cardToggleState = isCardToggleCurrentlyValid(scope);
      if ((cardToggleState.ok && cardToggleState.valid) || isToggleElCurrentlyValid(toggleTrigger)) {
        return; // never block turning OFF (Valid -> Tidak Valid), including MDC sibling labels
      }
      const guard = evaluatePageTmsGuard();
      if (!guard.blocked) return;
      const affected = Array.isArray(guard.affectedKinds) ? guard.affectedKinds : [];
      if (!affected.includes(kind)) return;
      const appKey = guard.applicantKey || "";
      const hasBypass =
        ageGuardBypassKeys.has(`toggle:${kind}|${appKey}`) ||
        (kind === "transkrip" && ageGuardBypassKeys.has(`toggle|${appKey}`));
      if (!hasBypass) {
        e.preventDefault?.();
        e.stopPropagation?.();
        e.stopImmediatePropagation?.();
        showAgeGuardModal({ mode: "toggle", cardKind: kind, guard, triggerEl: toggleTrigger });
      }
    }
  }

  function handleAgeGuardInteraction(e, target) {
    return handleTmsGuardInteraction(e, target);
  }

  function extractQuickDetailIdentity() {
    const bodyText = document.body ? document.body.innerText || "" : "";
    if (
      lastDetailIdentity &&
      lastDetailIdentity.applicantKey &&
      bodyText.includes(lastDetailIdentity.applicantKey)
    ) {
      return { ...lastDetailIdentity };
    }
    const regMatch = bodyText.match(/#(\d{12,20})/) || bodyText.match(/Nomor\s+Registrasi\s*[:\-]?\s*(\d{12,20})/i);
    const noRegister = regMatch ? regMatch[1] : "";
    const all16 = Array.from(bodyText.matchAll(/\b(\d{16})\b/g)).map((m) => m[1]);
    const headerNikMatch = bodyText.match(/\b(\d{16})\b[^\n]{0,30}\r?\n[^\n]{0,80}Tgl\s*Lahir\s*Ijazah/i);
    const nik =
      (headerNikMatch && headerNikMatch[1] !== noRegister ? headerNikMatch[1] : "") ||
      all16.find((n) => n !== noRegister && !n.startsWith("3038") && !n.startsWith("3004")) ||
      all16.find((n) => n !== noRegister) ||
      "";
    const namaMatch = bodyText.match(/Nama\s*(?:Sesuai\s*)?KTP\s*[:\-]?\s*([^\n\r]+)/i);
    return {
      nik,
      noRegister,
      nama: cleanScrapedNama(namaMatch ? namaMatch[1] : ""),
      applicantKey: nik || noRegister || "",
    };
  }

  function clearPendingDetailClose({ notify = false } = {}) {
    if (!pendingDetailClose) return;
    pendingDetailClose = null;
    persistPendingDetailClose(null);
    if (notify) {
      try {
        Promise.resolve(chrome?.runtime?.sendMessage?.({ type: "SSCASN_DETAIL_CLOSE_CLEARED" })).catch(() => {});
      } catch {
        // ignore
      }
    }
  }

  function isIconOnlyChildNode(el) {
    if (!el || el.nodeType !== 1) return false;
    const tag = String(el.tagName || "").toUpperCase();
    if (tag === "MAT-ICON" || tag === "SVG" || tag === "I") return true;
    if (el.getAttribute?.("aria-hidden") === "true") return true;
    const cls = String(el.className || "");
    return /\b(?:material-icons|fa|fas|far|fal|mdi)\b/.test(cls);
  }

  function getActionButtonVisibleText(btn) {
    if (!btn) return "";
    const childNodes = btn.childNodes;
    if (childNodes && childNodes.length > 0) {
      const collect = (node) => {
        if (!node) return "";
        if (node.nodeType === 3) return node.nodeValue || node.textContent || "";
        if (node.nodeType !== 1) return "";
        if (isIconOnlyChildNode(node)) return " ";
        if (node.childNodes && node.childNodes.length > 0) {
          return Array.from(node.childNodes).map(collect).join(" ");
        }
        return node.innerText || node.textContent || "";
      };
      const out = Array.from(childNodes).map(collect).join(" ").replace(/\s+/g, " ").trim();
      if (out || (btn.children && btn.children.length > 0)) return out;
    }
    if (btn.children && btn.children.length > 0) {
      const hasOnlyIcons = Array.from(btn.children).every((ch) => isIconOnlyChildNode(ch));
      if (hasOnlyIcons) return "";
      const nonIconParts = Array.from(btn.children)
        .filter((ch) => !isIconOnlyChildNode(ch))
        .map((ch) => ch.innerText || ch.textContent || "")
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
      if (nonIconParts) return nonIconParts;
    }
    return String(btn.innerText || btn.textContent || "").replace(/\s+/g, " ").trim();
  }

  function isDialogContainerElement(el) {
    if (!el || el.nodeType !== 1) return false;
    const role = el.getAttribute?.("role") || "";
    if (role === "dialog" || role === "alertdialog") return true;
    const cls = String(el.className || "");
    return /\b(?:modal|modal-dialog|modal-content|mat-mdc-dialog-container|mat-dialog-container|p-dialog|p-confirmdialog|swal2-popup|swal-modal)\b/.test(cls);
  }

  function findEnclosingDialog(el) {
    let cur = el;
    for (let i = 0; i < 10 && cur && cur !== document.body; i++) {
      if (isDialogContainerElement(cur)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  const CONFIRM_EXIT_LABEL_RE =
    /^(?:ya(?:\s*,?\s*(?:yakin|tutup|keluar|(?:buka|lepas)(?:\s+kunci(?:\s+verifikasi)?)?|lanjut(?:kan)?))?|yakin|iya|ok|oke|lanjut(?:kan)?|close|tutup|(?:buka|lepas)\s+kunci(?:\s+verifikasi)?|yes|confirm|konfirmasi|setuju)[!.]*$/i;

  function isElementVisibleForAction(el) {
    if (!el || el.hidden || el.hasAttribute?.("hidden") || el.getAttribute?.("aria-hidden") === "true") {
      return false;
    }
    if (el.style?.display === "none" || el.style?.visibility === "hidden") return false;
    if (el.offsetParent !== null) return true;
    if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
      try {
        const cs = window.getComputedStyle(el);
        if (cs && (cs.position === "fixed" || cs.position === "sticky")) {
          return cs.display !== "none" && cs.visibility !== "hidden";
        }
      } catch {
        // ignore detached nodes
      }
    }
    return false;
  }

  function hasViewerMediaInside(container) {
    if (!container || typeof container.querySelector !== "function") return false;
    if (container.querySelector("iframe, embed, object") || container.querySelector('img[alt*="KTP" i]')) {
      return true;
    }
    if (typeof container.querySelectorAll === "function") {
      const canvases = Array.from(container.querySelectorAll("canvas"));
      if (canvases.some((c) => (c.width || 0) >= 300 && (c.height || 0) >= 300)) {
        return true;
      }
    }
    return false;
  }

  function isViewerContainerElement(btn) {
    const dialog = findEnclosingDialog(btn);
    if (dialog && hasViewerMediaInside(dialog)) {
      return true;
    }
    let cur = btn?.parentElement;
    for (let i = 0; i < 6 && cur && cur !== document.body; i++) {
      const hasMedia =
        typeof cur.querySelector === "function" &&
        (Boolean(cur.querySelector("iframe, embed, object")) ||
          (typeof cur.querySelectorAll === "function" &&
            Array.from(cur.querySelectorAll("canvas")).some((c) => (c.width || 0) >= 300 && (c.height || 0) >= 300)));
      if (hasMedia) {
        const btns = typeof cur.querySelectorAll === "function" ? Array.from(cur.querySelectorAll("button")) : [];
        const hasFooterSubmit = btns.some((b) =>
          /\b(?:SUBMIT\s+VERIFIKASI|SIMPAN\s+DRAF)\b/i.test(b.innerText || b.textContent || "")
        );
        if (!hasFooterSubmit && btns.length <= 6) {
          return true;
        }
      }
      cur = cur.parentElement;
    }
    return false;
  }

  function isDetailPageUnlockButton(actionBtn) {
    if (!actionBtn || !isDetailPageUrl()) return false;
    if (actionBtn.disabled || actionBtn.getAttribute?.("aria-disabled") === "true") return false;
    if (typeof actionBtn.closest === "function") {
      if (actionBtn.closest(`#${AGE_GUARD_MODAL_ID}`) || actionBtn.closest(`#${AGE_GUARD_BANNER_ID}`) || actionBtn.closest(".verdok-hl-bar")) {
        return false;
      }
    }
    const cls = String(actionBtn.className || "");
    const id = String(actionBtn.id || "");
    if (cls.includes("verdok-") || id.startsWith("verdok")) return false;

    const label = getActionButtonVisibleText(actionBtn);
    if (!label) return false;
    if (/SUBMIT|SIMPAN|TRANSKRIP|DAFTAR\s+NILAI|SURAT\s+LAMARAN|SURAT\s+PERNYATAAN|AKREDITASI|DISABILITAS|PAPUA|OAP|AKTA|KTP|DOWNLOAD|UNDUH|PRINT|CETAK|ZOOM|ROTATE|PUTAR/i.test(label)) {
      return false;
    }
    if (!/^(?:buka\s+kunci(?:\s+verifikasi)?)$/i.test(label)) {
      return false;
    }
    if (isViewerContainerElement(actionBtn)) return false;
    return true;
  }

  function isDetailPageCloseButton(actionBtn) {
    if (!actionBtn || !isDetailPageUrl()) return false;
    if (actionBtn.disabled || actionBtn.getAttribute?.("aria-disabled") === "true") return false;
    if (typeof actionBtn.closest === "function") {
      if (actionBtn.closest(`#${AGE_GUARD_MODAL_ID}`) || actionBtn.closest(`#${AGE_GUARD_BANNER_ID}`) || actionBtn.closest(".verdok-hl-bar")) {
        return false;
      }
    }
    const cls = String(actionBtn.className || "");
    const id = String(actionBtn.id || "");
    if (cls.includes("verdok-") || id.startsWith("verdok")) return false;

    const label = getActionButtonVisibleText(actionBtn);
    if (!label) return false;
    if (
      /SUBMIT|SIMPAN|VERIFIKASI|KUNCI|TRANSKRIP|DAFTAR\s+NILAI|SURAT\s+LAMARAN|SURAT\s+PERNYATAAN|AKREDITASI|DISABILITAS|PAPUA|OAP|AKTA|KTP|DOWNLOAD|UNDUH|PRINT|CETAK|ZOOM|ROTATE|PUTAR/i.test(
        label
      )
    ) {
      return false;
    }
    if (!/^(?:close|tutup(?:\s+halaman)?|kembali(?:\s+ke\s+daftar)?)$/i.test(label)) {
      return false;
    }
    if (isViewerContainerElement(actionBtn)) return false;
    return true;
  }

  function findSafeExitConfirmButton(excludeBtns = null) {
    const buttons = Array.from(document.querySelectorAll('button, a, [role="button"]'));
    for (const btn of buttons) {
      if (excludeBtns && excludeBtns.has(btn)) continue;
      if (!isElementVisibleForAction(btn) || btn.disabled || btn.getAttribute?.("aria-disabled") === "true") {
        continue;
      }
      if (typeof btn.closest === "function") {
        if (
          btn.closest(`#${AGE_GUARD_MODAL_ID}`) ||
          btn.closest(`#${AGE_GUARD_BANNER_ID}`) ||
          btn.closest(".verdok-hl-bar")
        ) {
          continue;
        }
      }
      const cls = String(btn.className || "");
      const id = String(btn.id || "");
      if (cls.includes("verdok-") || id.startsWith("verdok")) continue;

      const dialog = findEnclosingDialog(btn);
      if (!dialog) continue;
      if (dialog.id === AGE_GUARD_MODAL_ID || String(dialog.className || "").includes("verdok-")) continue;
      if (hasViewerMediaInside(dialog)) continue;

      const label = (
        getActionButtonVisibleText(btn) ||
        btn.innerText ||
        btn.textContent ||
        ""
      )
        .replace(/\s+/g, " ")
        .trim();
      if (!label) continue;
      if (/SUBMIT|SIMPAN|BATAL|TIDAK|CANCEL|NO/i.test(label)) continue;
      if (CONFIRM_EXIT_LABEL_RE.test(label)) {
        return btn;
      }
    }
    return null;
  }

  async function exitDetailToList(opts = {}) {
    if (!isDetailPageUrl()) {
      return { ok: false, error: "Diblokir: hanya boleh di halaman detail pelamar." };
    }

    const buttonWaitMs =
      opts?.buttonWaitMs !== undefined && Number(opts.buttonWaitMs) >= 0 ? Number(opts.buttonWaitMs) : 800;
    const closeWaitMs = Number(opts?.closeWaitMs) > 0 ? Number(opts.closeWaitMs) : 2000;
    const confirmWaitMs = Number(opts?.confirmWaitMs) > 0 ? Number(opts.confirmWaitMs) : 2500;

    disarmFastClaim();
    const closeSource = opts?.source === "s1_non_target" ? "s1_non_target" : "hunt";
    const identity = extractQuickDetailIdentity();

    const findUnlockButton = () =>
      Array.from(document.querySelectorAll('button, a, [role="button"]')).find(
        (b) => isElementVisibleForAction(b) && !findEnclosingDialog(b) && isDetailPageUnlockButton(b)
      ) || null;

    const pageUnlockBtn =
      findUnlockButton() || (buttonWaitMs > 0 ? await waitForCondition(findUnlockButton, buttonWaitMs, 30) : null);

    if (!pageUnlockBtn) {
      return {
        ok: false,
        error: "Tombol 'Buka Kunci Verifikasi' tidak ditemukan di halaman detail.",
        nik: identity.nik,
        noRegister: identity.noRegister,
      };
    }

    if (identity.nik || identity.noRegister) {
      pendingDetailClose = {
        ...identity,
        source: closeSource,
        clickedAt: Date.now(),
        confirmedExit: false,
        url: window.location?.href || "",
      };
      persistPendingDetailClose(pendingDetailClose);
    }

    try {
      pageUnlockBtn.scrollIntoView?.({ block: "center", behavior: "instant" });
    } catch {
      // ignore scroll errors in detached nodes or test stubs
    }
    pageUnlockBtn.click();

    const clickedConfirmBtns = new Set();
    for (let step = 0; step < 3; step += 1) {
      const waitMs = step === 0 ? closeWaitMs : confirmWaitMs;
      const outcome = await waitForCondition(
        () => {
          if (!isDetailPageUrl()) return { kind: "left" };
          if (step < 2) {
            const confirmBtn = findSafeExitConfirmButton(clickedConfirmBtns);
            if (confirmBtn) return { kind: "confirm", confirmBtn };
          }
          return null;
        },
        waitMs,
        30
      );

      if (outcome?.kind === "left") {
        if (pendingDetailClose) {
          pendingDetailClose = { ...pendingDetailClose, confirmedExit: true };
          persistPendingDetailClose(pendingDetailClose);
        }
        return {
          ok: true,
          method: clickedConfirmBtns.size > 0 ? "unlock_confirm" : "unlock",
          nik: identity.nik,
          noRegister: identity.noRegister,
        };
      }

      if (outcome?.kind === "confirm" && outcome.confirmBtn) {
        clickedConfirmBtns.add(outcome.confirmBtn);
        if (pendingDetailClose) {
          pendingDetailClose = { ...pendingDetailClose, clickedAt: Date.now(), confirmedByDialog: true };
          persistPendingDetailClose(pendingDetailClose);
        }
        outcome.confirmBtn.click();
        continue;
      }

      break;
    }

    clearPendingDetailClose({ notify: false });
    return {
      ok: false,
      error: "Tombol 'Buka Kunci Verifikasi' sudah diklik tetapi halaman detail belum keluar.",
      nik: identity.nik,
      noRegister: identity.noRegister,
    };
  }

  function handleDetailCloseInteraction(target, evt = null) {
    if (!target || !isDetailPageUrl()) return;
    if (typeof target.closest === "function") {
      if (
        target.closest(`#${AGE_GUARD_MODAL_ID}`) ||
        target.closest(`#${AGE_GUARD_BANNER_ID}`) ||
        target.closest(".verdok-hl-bar") ||
        target.closest(`#${SLTA_SBS_OVERLAY_ID}`)
      ) {
        return;
      }
    }
    const actionBtn =
      typeof target.closest === "function"
        ? target.closest('button, a, [role="button"]')
        : target.tagName === "BUTTON" || target.tagName === "A"
          ? target
          : null;
    if (!actionBtn) return;

    const rawLabel = (
      getActionButtonVisibleText(actionBtn) ||
      actionBtn.innerText ||
      actionBtn.textContent ||
      ""
    )
      .replace(/\s+/g, " ")
      .trim();

    if (isSupervisorPageUrl()) {
      handleSupervisorSubmitInteraction(actionBtn, rawLabel, evt);
      const supDialog = findEnclosingConfirmDialog(actionBtn);
      if (supDialog) {
        if (
          pendingDetailClose &&
          Date.now() - (pendingDetailClose.clickedAt || 0) <= DETAIL_CLOSE_PENDING_TTL_MS &&
          !hasViewerMediaInside(supDialog)
        ) {
          if (/^(?:batal|tidak|cancel|no)$/i.test(rawLabel)) {
            clearPendingDetailClose({ notify: true });
          } else if (CONFIRM_EXIT_LABEL_RE.test(rawLabel)) {
            pendingDetailClose = {
              ...pendingDetailClose,
              clickedAt: Date.now(),
              confirmedByDialog: true,
            };
            persistPendingDetailClose(pendingDetailClose);
            try {
              Promise.resolve(
                chrome?.runtime?.sendMessage?.({
                  type: "SSCASN_DETAIL_CLOSE_CLICKED",
                  ...pendingDetailClose,
                })
              ).catch(() => {});
            } catch {
              // ignore
            }
          }
        }
        return;
      }
      if (!isDetailPageUnlockButton(actionBtn) && !isDetailPageCloseButton(actionBtn)) return;
      clearPendingSupSubmit();
      const supIdentity = extractSupervisorIdentity();
      if (!supIdentity.nik && !supIdentity.noRegister) return;
      pendingDetailClose = {
        ...supIdentity,
        clickedAt: Date.now(),
        confirmedExit: false,
        url: window.location?.href || "",
      };
      persistPendingDetailClose(pendingDetailClose);
      try {
        Promise.resolve(
          chrome?.runtime?.sendMessage?.({
            type: "SSCASN_DETAIL_CLOSE_CLICKED",
            ...pendingDetailClose,
          })
        ).catch(() => {});
      } catch {
        // ignore
      }
      return;
    }

    if (/\bSUBMIT\s+VERIFIKASI\b/i.test(rawLabel)) {
      if (evt?.defaultPrevented) return;
      clearPendingDetailClose({ notify: true });
      const extracted = extractQuickDetailIdentity();
      const identity = buildDailySubmitKey(extracted)
        ? extracted
        : lastDetailIdentity && buildDailySubmitKey(lastDetailIdentity)
          ? { ...lastDetailIdentity }
          : extracted;
      const docSummary = getAllDocCardValidSummary();
      if (buildDailySubmitKey(identity)) {
        pendingDetailSubmit = {
          ...identity,
          status: docSummary.anyInvalid ? "TMS" : "MS",
          mode: inferApplicantModeFromPage(),
          clickedAt: Date.now(),
          url: window.location?.href || "",
        };
        persistPendingDetailSubmit(pendingDetailSubmit);
      }
      return;
    }

    if (/\bSIMPAN\s+DRAF\b/i.test(rawLabel)) {
      clearPendingDetailClose({ notify: true });
      clearPendingDetailSubmit();
      return;
    }

    const activeDialog = findEnclosingDialog(actionBtn);
    if (
      pendingDetailSubmit &&
      Date.now() - (pendingDetailSubmit.clickedAt || 0) <= DETAIL_SUBMIT_PENDING_TTL_MS &&
      activeDialog &&
      !hasViewerMediaInside(activeDialog)
    ) {
      if (CANCEL_SUBMIT_LABEL_RE.test(rawLabel)) {
        clearPendingDetailSubmit();
        return;
      }
      if (CONFIRM_SUBMIT_LABEL_RE.test(rawLabel)) {
        commitPendingDetailSubmitIfActive();
        return;
      }
    }

    if (
      pendingDetailClose &&
      Date.now() - (pendingDetailClose.clickedAt || 0) <= DETAIL_CLOSE_PENDING_TTL_MS &&
      activeDialog &&
      !hasViewerMediaInside(activeDialog)
    ) {
      if (/^(?:batal|tidak|cancel|no)$/i.test(rawLabel)) {
        clearPendingDetailClose({ notify: true });
        return;
      }
      if (CONFIRM_EXIT_LABEL_RE.test(rawLabel)) {
        pendingDetailClose = {
          ...pendingDetailClose,
          clickedAt: Date.now(),
          confirmedByDialog: true,
        };
        persistPendingDetailClose(pendingDetailClose);
        try {
          Promise.resolve(
            chrome?.runtime?.sendMessage?.({
              type: "SSCASN_DETAIL_CLOSE_CLICKED",
              ...pendingDetailClose,
            })
          ).catch(() => {});
        } catch {
          // ignore
        }
        return;
      }
    }

    if (!isDetailPageUnlockButton(actionBtn) && !isDetailPageCloseButton(actionBtn)) return;

    clearPendingDetailSubmit();
    const identity = extractQuickDetailIdentity();
    if (!identity.nik && !identity.noRegister) return;
    pendingDetailClose = {
      ...identity,
      clickedAt: Date.now(),
      confirmedExit: false,
      url: window.location?.href || "",
    };
    persistPendingDetailClose(pendingDetailClose);
    try {
      Promise.resolve(
        chrome?.runtime?.sendMessage?.({
          type: "SSCASN_DETAIL_CLOSE_CLICKED",
          ...pendingDetailClose,
        })
      ).catch(() => {});
    } catch {
      // ignore
    }
  }

  if (typeof document.addEventListener === "function") {
    document.addEventListener(
      "click",
      (e) => {
        handleAgeGuardInteraction(e, e?.target);
        handleDetailCloseInteraction(e?.target, e);
      },
      true
    );
    document.addEventListener(
      "keydown",
      (e) => {
        if (e?.key === "Enter" || e?.key === " ") {
          handleAgeGuardInteraction(e, e?.target);
          handleDetailCloseInteraction(e?.target, e);
        } else if (
          e?.key === "Escape" &&
          isSupervisorPageUrl() &&
          isDetailPageUrl() &&
          pendingSupSubmit?.stage === "awaiting_confirm" &&
          findVisibleSupervisorDialogs().length > 0
        ) {
          clearPendingSupSubmit();
        }
      },
      true
    );
    document.addEventListener("keydown", handleActionShortcutKeydown);
  }

  function setDocumentValidBlockedCheck(cardKind = "transkrip") {
    const guard = evaluatePageTmsGuard();
    if (!guard.blocked) return { blocked: false, blockedByAgeGuard: false, blockedByTmsGuard: false, reason: "" };
    const affected = Array.isArray(guard.affectedKinds) ? guard.affectedKinds : [];
    if (!affected.includes(cardKind)) {
      return { blocked: false, blockedByAgeGuard: false, blockedByTmsGuard: false, reason: "" };
    }
    const cardItems = (guard.items || []).filter((it) => (it.targetKind || it.cardKind) === cardKind);
    const isAge = Boolean(guard.ageBlocked) && cardKind === "transkrip" && cardItems.some((it) => it.source === "age");
    const detailText =
      cardItems.map((it) => (it.tmsId ? `[${it.tmsId}] ${it.title}` : it.title)).join("; ") || guard.headline;
    return {
      blocked: true,
      blockedByAgeGuard: isAge,
      blockedByTmsGuard: true,
      reason: isAge
        ? `Diblokir pengaman usia: ${guard.headline}`
        : `Diblokir pengaman TMS (${getTmsCardLabel(cardKind)}): ${detailText}`,
    };
  }

  if (document.body && /\/detail(?:[/?#]|$)/i.test(window.location?.href || "")) {
    refreshAgeGuardBanner();
  }

  async function setDocumentValid(buttonText) {
    const url = window.location.href || "";
    if (!/\/detail(?:[/?#]|$)/i.test(url)) {
      return { ok: false, reason: "Diblokir: hanya boleh di halaman detail pelamar." };
    }
    const label = String(buttonText || "").trim();
    if (!label || /SUBMIT|SIMPAN|TUTUP|VERIFIKASI|KUNCI/i.test(label)) {
      return { ok: false, reason: "Aksi diblokir oleh pengaman anti-submit." };
    }
    if (!/Transkrip|Daftar\s+Nilai/i.test(label)) {
      return { ok: false, reason: "Auto-centang Valid hanya diizinkan untuk kartu Transkrip/Daftar Nilai." };
    }
    const tmsGuard = setDocumentValidBlockedCheck("transkrip");
    if (tmsGuard.blocked) {
      return {
        ok: false,
        blockedByAgeGuard: tmsGuard.blockedByAgeGuard,
        blockedByTmsGuard: true,
        reason: tmsGuard.reason,
      };
    }

    const allButtons = Array.from(document.querySelectorAll("button"));
    const btn =
      allButtons.find((b) => (b.innerText || "").trim().slice(0, 80) === label) ||
      allButtons.find((b) => b.offsetParent !== null && /Transkrip|Daftar\s+Nilai/i.test((b.innerText || "").trim()));
    if (!btn) {
      return { ok: false, reason: "Tombol dokumen Transkrip/Daftar Nilai tidak ditemukan di halaman." };
    }

    const scope = findTranskripCardForToggle(btn);
    const res = await toggleSingleCardValidSwitch(scope, "Transkrip");
    if (sltaSideBySideEnabled) scheduleSltaSbsSync(50);
    return res;
  }

  async function setSuratLamaranValid(buttonText) {
    const url = window.location.href || "";
    if (!/\/detail(?:[/?#]|$)/i.test(url)) {
      return { ok: false, reason: "Diblokir: hanya boleh di halaman detail pelamar." };
    }
    const label = String(buttonText || "").trim();
    if (!label || /SUBMIT|SIMPAN|TUTUP|VERIFIKASI|KUNCI/i.test(label)) {
      return { ok: false, reason: "Aksi diblokir oleh pengaman anti-submit." };
    }
    if (!/Surat\s+Lamaran|Surat\s+Pernyataan/i.test(label)) {
      return { ok: false, reason: "Aksi ini hanya diizinkan untuk kartu Surat Lamaran & Pernyataan." };
    }
    const tmsGuard = setDocumentValidBlockedCheck("surat_lamaran");
    if (tmsGuard.blocked) {
      return {
        ok: false,
        blockedByTmsGuard: true,
        reason: tmsGuard.reason,
      };
    }

    const allButtons = Array.from(document.querySelectorAll("button"));
    const btn =
      allButtons.find((b) => (b.innerText || "").trim().slice(0, 80) === label) ||
      allButtons.find(
        (b) => b.offsetParent !== null && /Surat\s+Lamaran|Surat\s+Pernyataan/i.test((b.innerText || "").trim())
      );
    if (!btn) {
      return { ok: false, reason: "Tombol dokumen Surat Lamaran tidak ditemukan di halaman." };
    }

    const scope = findTranskripCardForToggle(btn);
    if (scope && typeof scope.innerText === "string" && scope.innerText.trim()) {
      if (!/Surat\s+Lamaran|Surat\s+Pernyataan/i.test(scope.innerText)) {
        return { ok: false, reason: "Kontainer tidak sesuai dengan kartu Surat Lamaran — dibatalkan demi keamanan." };
      }
    }
    return toggleSingleCardValidSwitch(scope, "Surat Lamaran");
  }

  function normalizeOptionText(s) {
    return String(s || "")
      .replace(/\u00a0/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function optionTextsEqual(a, b) {
    const na = normalizeOptionText(a).replace(/\.+$/, "").toLowerCase();
    const nb = normalizeOptionText(b).replace(/\.+$/, "").toLowerCase();
    return Boolean(na && nb && na === nb);
  }

  function optionMatchesTarget(candidateText, targetText) {
    if (optionTextsEqual(candidateText, targetText)) return true;
    const normTarget = normalizeOptionText(targetText).replace(/\.+$/, "").toLowerCase();
    if (normTarget.endsWith("/terunggah")) {
      const altTarget = normTarget.slice(0, -"/terunggah".length).trim();
      return optionTextsEqual(candidateText, altTarget);
    }
    return false;
  }

  function isPlaceholderReasonText(s) {
    const norm = normalizeOptionText(s);
    if (!norm) return true;
    const stripped = norm.replace(/^[-–—\s]+|[-–—\s]+$/g, "");
    if (!stripped) return true;
    return /^(?:pilih\s+alasan(?:\s+tidak\s+valid)?|alasan\s+tidak\s+valid|pilih\s+salah\s+satu|pilih)$/i.test(stripped);
  }

  function isCardToggleCurrentlyValid(scope) {
    const checkboxes = Array.from(scope.querySelectorAll('input[type="checkbox"]'));
    if (checkboxes.length === 1) {
      return { ok: true, valid: Boolean(checkboxes[0].checked) };
    }
    if (checkboxes.length === 0) {
      const switches = Array.from(scope.querySelectorAll('[role="switch"]'));
      if (switches.length === 1) {
        return { ok: true, valid: switches[0].getAttribute("aria-checked") === "true" };
      }
    }
    return { ok: false, valid: false };
  }

  function closeOpenSelectOverlay(panel) {
    try {
      sbsSuppressEscapeUntil = Math.max(sbsSuppressEscapeUntil, Date.now() + 250);
      const esc = new KeyboardEvent("keydown", {
        key: "Escape",
        code: "Escape",
        keyCode: 27,
        which: 27,
        bubbles: true,
        cancelable: true,
      });
      panel?.dispatchEvent?.(esc);
      document.dispatchEvent?.(esc);

      // Angular CDK backdrops use position: fixed so offsetParent is always null in real browsers;
      // use isElementVisibleForAction() and prefer the transparent backdrop tied to the select pane.
      const pane = panel?.closest?.(".cdk-overlay-pane") || null;
      const prevSibling = pane?.previousElementSibling || null;
      const prevBackdrop =
        prevSibling?.classList?.contains?.("cdk-overlay-backdrop") &&
        !prevSibling.classList?.contains?.("cdk-overlay-dark-backdrop")
          ? prevSibling
          : null;
      const allBackdrops = Array.from(document.querySelectorAll?.(".cdk-overlay-backdrop") || []);
      const transparentBackdrops = allBackdrops.filter((b) =>
        b?.classList?.contains?.("cdk-overlay-transparent-backdrop")
      );
      const fallbackBackdrop = allBackdrops[0] || document.querySelector?.(".cdk-overlay-backdrop") || null;
      const backdrop =
        prevBackdrop ||
        transparentBackdrops[transparentBackdrops.length - 1] ||
        (fallbackBackdrop && !fallbackBackdrop.classList?.contains?.("cdk-overlay-dark-backdrop")
          ? fallbackBackdrop
          : null);
      if (backdrop && isElementVisibleForAction(backdrop)) {
        backdrop.click?.();
      }
    } catch {
      // ignore cleanup errors
    }
  }

  function closeStaleMatSelectOverlays() {
    try {
      const hasDialog = Array.from(
        document.querySelectorAll?.(".cdk-overlay-pane") || []
      ).some((pane) => {
        if (!pane || isInsideSltaSbsOverlay(pane)) return false;
        if (isDialogContainerElement(pane)) return true;
        return Boolean(
          pane.querySelector?.('.mat-dialog-container, .mat-mdc-dialog-container, [role="dialog"], [role="alertdialog"]')
        );
      });
      if (hasDialog) return;
      const selectPanels = Array.from(
        document.querySelectorAll?.('.mat-select-panel, .mat-mdc-select-panel, [role="listbox"]') || []
      ).filter(
        (p) =>
          p &&
          Boolean(p.closest?.(".cdk-overlay-container")) &&
          !isInsideSltaSbsOverlay(p) &&
          isElementVisibleForAction(p)
      );
      for (const panel of selectPanels) {
        closeOpenSelectOverlay(panel);
      }
    } catch {
      // ignore cleanup errors
    }
  }

  async function selectDocumentTmsReason({ docKind = "", buttonText = "", optionText = "" } = {}) {
    const url = window.location.href || "";
    if (!/\/detail(?:[/?#]|$)/i.test(url)) {
      return { ok: false, reason: "Diblokir: hanya boleh di halaman detail pelamar." };
    }

    const kind = String(docKind || "").trim().toLowerCase();
    if (kind !== "transkrip" && kind !== "surat_lamaran") {
      return { ok: false, reason: "Jenis dokumen tidak didukung untuk auto-pilih Alasan Tidak Valid." };
    }

    const label = String(buttonText || "").trim();
    const targetOption = normalizeOptionText(optionText);
    if (!label || !targetOption || /SUBMIT|SIMPAN|TUTUP|VERIFIKASI|KUNCI/i.test(label)) {
      return { ok: false, reason: "Parameter tidak valid atau diblokir oleh pengaman anti-submit." };
    }

    const docRegex =
      kind === "surat_lamaran" ? /Surat\s+Lamaran|Surat\s+Pernyataan/i : /Transkrip|Daftar\s+Nilai/i;
    const cardLabel = kind === "surat_lamaran" ? "Surat Lamaran" : "Transkrip";

    if (!docRegex.test(label)) {
      return { ok: false, reason: `Tombol dokumen tidak sesuai dengan jenis kartu ${cardLabel}.` };
    }

    const allButtons = Array.from(document.querySelectorAll("button"));
    const btn =
      allButtons.find((b) => (b.innerText || "").trim().slice(0, 80) === label) ||
      allButtons.find((b) => b.offsetParent !== null && docRegex.test((b.innerText || "").trim()));
    if (!btn) {
      return { ok: false, reason: `Tombol dokumen ${cardLabel} tidak ditemukan di halaman.` };
    }

    const scope = findSingleDocCardContainer(btn);
    if (!scope || scope === document || scope === document.body) {
      return { ok: false, reason: `Kontainer kartu ${cardLabel} tunggal tidak ditemukan — dibatalkan demi keamanan.` };
    }

    const dangerousBtn = Array.from(scope.querySelectorAll("button")).find((b) =>
      /SUBMIT\s+VERIFIKASI|SIMPAN\s+DRAF/i.test((b.innerText || "").trim())
    );
    if (dangerousBtn) {
      return { ok: false, reason: "Kontainer mencakup tombol Submit/Simpan — dibatalkan demi keamanan." };
    }

    if (typeof scope.innerText === "string" && scope.innerText.trim() && !docRegex.test(scope.innerText)) {
      return { ok: false, reason: `Kontainer tidak sesuai dengan kartu ${cardLabel} — dibatalkan demi keamanan.` };
    }

    // Never touch the Valid/Tidak Valid toggle, and never pick a TMS reason if card is already Valid
    const toggleState = isCardToggleCurrentlyValid(scope);
    if (!toggleState.ok) {
      return { ok: false, reason: `Toggle Valid/Tidak Valid tunggal pada kartu ${cardLabel} tidak ditemukan.` };
    }
    if (toggleState.valid) {
      return { ok: false, reason: `Kartu ${cardLabel} sudah berstatus Valid — tidak mengubah Alasan Tidak Valid.` };
    }

    const findSelectsInNode = (root) => {
      const raw = Array.from(
        root.querySelectorAll('mat-select, [role="combobox"], [aria-haspopup="listbox"], select')
      ).filter(
        (el) =>
          el.offsetParent !== null &&
          !el.disabled &&
          el.getAttribute?.("aria-disabled") !== "true" &&
          !el.classList?.contains("mat-select-disabled")
      );
      return raw.filter((el) => !raw.some((other) => other !== el && other.contains?.(el)));
    };

    let selects = findSelectsInNode(scope);
    if (!selects.length) {
      // Allow climbing up to 3 levels ONLY while still strictly inside this single-toggle card
      let parent = scope.parentElement;
      for (let depth = 0; depth < 3 && parent && parent !== document.body; depth++) {
        const pCbs = parent.querySelectorAll('input[type="checkbox"]');
        const pSws = parent.querySelectorAll('[role="switch"]');
        if (!(pCbs.length === 1 || (pCbs.length === 0 && pSws.length === 1))) break;
        const hasDanger = Array.from(parent.querySelectorAll("button")).some((b) =>
          /SUBMIT\s+VERIFIKASI|SIMPAN\s+DRAF/i.test((b.innerText || "").trim())
        );
        if (hasDanger) break;
        const found = findSelectsInNode(parent);
        if (found.length) {
          selects = found;
          break;
        }
        parent = parent.parentElement;
      }
    }

    let selectEl = selects.length === 1 ? selects[0] : null;
    if (!selectEl && selects.length > 1) {
      const matched = selects.filter((el) => /Alasan\s+Tidak\s+Valid|Pilih\s+Alasan/i.test(getTriggerContextText(el)));
      if (matched.length === 1) selectEl = matched[0];
    }
    if (!selectEl) {
      return { ok: false, reason: `Dropdown Alasan Tidak Valid pada kartu ${cardLabel} tidak ditemukan.` };
    }

    // Native <select> support
    if (selectEl.tagName === "SELECT") {
      const currentOpt = selectEl.options?.[selectEl.selectedIndex];
      const currentText = normalizeOptionText(currentOpt?.text || "");
      if (optionMatchesTarget(currentText, targetOption)) {
        return { ok: true, selected: currentText, alreadySelected: true };
      }
      if (!isPlaceholderReasonText(currentText)) {
        return {
          ok: false,
          skipped: true,
          reason: `Alasan Tidak Valid sudah dipilih sebelumnya ("${currentText}").`,
        };
      }
      const optArr = Array.from(selectEl.options || []);
      const matchOpt =
        optArr.find((o) => optionTextsEqual(o.text, targetOption)) ||
        optArr.find((o) => optionMatchesTarget(o.text, targetOption));
      if (!matchOpt) {
        return { ok: false, reason: `Opsi "${targetOption}" tidak ditemukan di dropdown ${cardLabel}.` };
      }
      selectEl.value = matchOpt.value;
      selectEl.dispatchEvent(new Event("input", { bubbles: true }));
      selectEl.dispatchEvent(new Event("change", { bubbles: true }));
      return { ok: true, selected: normalizeOptionText(matchOpt.text), alreadySelected: false };
    }

    // Check current selected value on Angular Material <mat-select>
    const valueEl = selectEl.querySelector?.(".mat-select-value-text, .mat-select-value");
    const currentText = normalizeOptionText(valueEl ? valueEl.textContent : selectEl.textContent);
    if (optionMatchesTarget(currentText, targetOption)) {
      return { ok: true, selected: currentText, alreadySelected: true };
    }
    if (!isPlaceholderReasonText(currentText)) {
      return {
        ok: false,
        skipped: true,
        reason: `Alasan Tidak Valid sudah dipilih sebelumnya ("${currentText}").`,
      };
    }

    const selectId = selectEl.id || "";
    const findOwnedPanelById = () => {
      const controlsIds = [];
      const ariaControls = selectEl.getAttribute?.("aria-controls");
      if (ariaControls) controlsIds.push(...ariaControls.split(/\s+/).filter(Boolean));
      if (selectId) controlsIds.push(`${selectId}-panel`);

      for (const pid of controlsIds) {
        const byId = document.getElementById?.(pid);
        if (byId && byId.offsetParent !== null) {
          const opts = Array.from(byId.querySelectorAll('mat-option, [role="option"]')).filter(
            (o) => o.offsetParent !== null
          );
          if (opts.length) return { panel: byId, options: opts };
        }
      }
      return null;
    };

    const findTargetPanel = () => {
      const owned = findOwnedPanelById();
      if (owned) return owned;

      const panels = Array.from(
        document.querySelectorAll('.mat-select-panel[role="listbox"], .cdk-overlay-pane [role="listbox"], [role="listbox"]')
      ).filter((p) => p.offsetParent !== null);
      for (const p of panels) {
        const opts = Array.from(p.querySelectorAll('mat-option, [role="option"]')).filter(
          (o) => o.offsetParent !== null
        );
        if (opts.length) return { panel: p, options: opts };
      }
      return null;
    };

    let opened = findOwnedPanelById();
    if (!opened && sbsLoadingOptionsKinds.size > 0) {
      await waitForCondition(() => sbsLoadingOptionsKinds.size === 0, 1500, 30);
      opened = findOwnedPanelById();
    }
    const shouldHideDuringAutoSelect =
      !opened &&
      isSltaSbsOverlayVisible() &&
      !document.body?.classList?.contains?.("verdok-sbs-prefetching-select");
    if (shouldHideDuringAutoSelect) {
      document.body?.classList?.add?.("verdok-sbs-prefetching-select");
    }
    try {
      if (!opened) {
        selectEl.scrollIntoView?.({ block: "nearest" });
        const triggerEl = selectEl.querySelector?.(".mat-select-trigger") || selectEl;
        triggerEl.click();
        opened = await waitForCondition(findTargetPanel, 1500, 30);
      }
      if (!opened) {
        const stray = findTargetPanel();
        if (stray?.panel) closeOpenSelectOverlay(stray.panel);
        return { ok: false, reason: `Panel opsi Alasan Tidak Valid tidak muncul pada kartu ${cardLabel}.` };
      }

      const { panel, options } = opened;
      const findOptionWith = (matcher) =>
        options.find((opt) => {
          if (opt.getAttribute?.("aria-disabled") === "true") return false;
          const optSpan = opt.querySelector?.(".mat-option-text");
          const txt = normalizeOptionText(optSpan ? optSpan.textContent : opt.textContent);
          return matcher(txt, targetOption);
        });
      const targetOpt = findOptionWith(optionTextsEqual) || findOptionWith(optionMatchesTarget);

      if (!targetOpt) {
        closeOpenSelectOverlay(panel);
        await waitForCondition(
          () => !document.contains?.(panel) || panel.offsetParent === null,
          400,
          25
        );
        return {
          ok: false,
          reason: `Opsi "${targetOption}" tidak ditemukan di dropdown ${cardLabel} (${options.length} opsi).`,
        };
      }

      const optSpan = targetOpt.querySelector?.(".mat-option-text");
      const chosenText = normalizeOptionText(optSpan ? optSpan.textContent : targetOpt.textContent);
      targetOpt.click();

      await waitForCondition(
        () => !document.contains?.(panel) || panel.offsetParent === null,
        500,
        25
      );

      return { ok: true, selected: chosenText, alreadySelected: false };
    } finally {
      if (shouldHideDuringAutoSelect) {
        document.body?.classList?.remove?.("verdok-sbs-prefetching-select");
      }
    }
  }

  function normalizeSpace(s) {
    return String(s || "").replace(/\s+/g, " ").trim();
  }

  function hasDangerousOrSiblingContent(el) {
    if (!el) return true;
    const txt = normalizeSpace(el.textContent || "");
    if (OTHER_ACCORDION_RE.test(txt) || DANGEROUS_EXPAND_TEXT_RE.test(txt)) return true;
    if (el.querySelectorAll && el.querySelectorAll('input[type="checkbox"], [role="switch"]').length > 0) {
      return true;
    }
    return false;
  }

  function isSemanticAccordionTrigger(el) {
    if (!el) return false;
    if (
      el.tagName === "BUTTON" ||
      el.tagName === "SUMMARY" ||
      el.tagName === "MAT-EXPANSION-PANEL-HEADER"
    ) {
      return true;
    }
    if (el.getAttribute?.("role") === "button") return true;
    if (el.getAttribute?.("aria-expanded") !== null) return true;
    if (el.getAttribute?.("aria-controls") !== null) return true;
    if (
      el.classList?.contains("mat-expansion-panel-header") ||
      el.classList?.contains("MuiAccordionSummary-root") ||
      el.classList?.contains("accordion-button") ||
      el.classList?.contains("ant-collapse-header") ||
      el.classList?.contains("p-accordion-header-link")
    ) {
      return true;
    }
    return false;
  }

  function isExplicitAccordionItem(el) {
    if (!el) return false;
    return (
      el.tagName === "DETAILS" ||
      el.tagName === "MAT-EXPANSION-PANEL" ||
      Boolean(el.classList?.contains("mat-expansion-panel")) ||
      Boolean(el.classList?.contains("MuiAccordion-root")) ||
      Boolean(el.classList?.contains("accordion-item")) ||
      Boolean(el.classList?.contains("ant-collapse-item"))
    );
  }

  function isElementVisiblyExpanded(el, stopAt = null) {
    if (!el || el.hidden || el.offsetParent === null) return false;
    let cur = el;
    while (cur && cur !== document.body) {
      if (cur.hidden) return false;
      if (cur.getAttribute?.("aria-hidden") === "true") return false;
      if (
        cur.classList?.contains("MuiCollapse-hidden") ||
        cur.classList?.contains("hidden") ||
        cur.classList?.contains("d-none") ||
        cur.classList?.contains("ant-collapse-content-inactive") ||
        cur.classList?.contains("ant-collapse-content-hidden") ||
        (cur.classList?.contains("collapse") && !cur.classList?.contains("show"))
      ) {
        return false;
      }
      if (typeof window.getComputedStyle === "function") {
        const cs = window.getComputedStyle(cur);
        if (cs) {
          if (cs.display === "none" || cs.visibility === "hidden") return false;
          const h = parseFloat(cs.height);
          const mh = parseFloat(cs.maxHeight);
          const clips =
            cs.overflow === "hidden" ||
            cs.overflowY === "hidden" ||
            cs.overflow === "clip" ||
            cs.overflowY === "clip";
          if ((h === 0 && clips) || (mh === 0 && clips)) return false;
        }
      }
      if (cur === stopAt) break;
      cur = cur.parentElement;
    }
    if (el.tagName !== "IMG" && typeof el.getBoundingClientRect === "function") {
      const r = el.getBoundingClientRect();
      if (r && (r.width === 0 || r.height === 0)) return false;
    }
    return true;
  }

  function hasPrecedingProfileSibling(container, targetEl) {
    if (!container || !targetEl) return false;
    const children = Array.from(container.children || []);
    const branchIdx = children.findIndex((ch) => ch === targetEl || ch.contains?.(targetEl));
    if (branchIdx <= 0) return false;
    return children.slice(0, branchIdx).some((ch) => {
      if (ch.querySelector && ch.querySelector("img")) return true;
      return /Tgl\s*Lahir|Domisili|BELUM[_\s]*KAWIN/i.test(ch.textContent || "");
    });
  }

  function isPlausibleKtpImg(img) {
    if (!img || !img.src) return false;
    const src = String(img.src || "").trim();
    if (!src || src === "about:blank") return false;
    const alt = String(img.alt || "").trim();
    const hasKtpAlt = /\bktp\b/i.test(alt);
    if (!hasKtpAlt && (NON_KTP_IMG_RE.test(src) || NON_KTP_IMG_RE.test(alt))) {
      return false;
    }
    const nw = Number(img.naturalWidth) || 0;
    const nh = Number(img.naturalHeight) || 0;
    if (img.complete === true && nw === 0 && nh === 0) {
      return false;
    }
    if (nw > 0 && nh > 0 && Math.max(nw, nh) < 80) {
      return false;
    }
    return true;
  }

  function pickBestKtpImg(scopedCandidates = [], fallbackCandidates = []) {
    const pickFrom = (list) => {
      const valid = list.filter(isPlausibleKtpImg);
      if (!valid.length) return null;
      const visibleLarge = valid
        .filter((img) => img.offsetParent !== null && (img.naturalWidth || img.clientWidth) >= 120)
        .sort(
          (a, b) =>
            (b.naturalWidth || b.clientWidth) * (b.naturalHeight || b.clientHeight) -
            (a.naturalWidth || a.clientWidth) * (a.naturalHeight || a.clientHeight)
        )[0];
      if (visibleLarge) return visibleLarge;
      const largestLoaded = valid
        .filter((img) => (img.naturalWidth || img.clientWidth) >= 120)
        .sort(
          (a, b) =>
            (b.naturalWidth || b.clientWidth) * (b.naturalHeight || b.clientHeight) -
            (a.naturalWidth || a.clientWidth) * (a.naturalHeight || a.clientHeight)
        )[0];
      return largestLoaded || valid[0];
    };
    return pickFrom(scopedCandidates) || pickFrom(fallbackCandidates) || null;
  }

  function resolveKtpItemContainer(headerRoot) {
    let itemContainer = headerRoot;
    let node = headerRoot.parentElement;
    for (let depth = 0; depth < 4 && node && node !== document.body; depth++) {
      if (hasDangerousOrSiblingContent(node)) break;
      if (!isExplicitAccordionItem(node) && hasPrecedingProfileSibling(node, headerRoot)) {
        break;
      }
      itemContainer = node;
      if (isExplicitAccordionItem(node)) break;
      const hasBodySibling = Array.from(node.children || []).some(
        (ch) => ch !== headerRoot && !ch.contains?.(headerRoot)
      );
      if (hasBodySibling) break;
      node = node.parentElement;
    }
    return itemContainer;
  }

  function findKtpAccordion() {
    // Pass 1: Direct semantic accordion headers (Angular Material <mat-expansion-panel-header>, MUI, Bootstrap, AntD, PrimeNG, <summary>, etc.)
    const rawDirectHeaders = Array.from(
      document.querySelectorAll(
        'mat-expansion-panel-header, .mat-expansion-panel-header, .MuiAccordionSummary-root, .accordion-button, .ant-collapse-header, .p-accordion-header-link, summary, [aria-expanded], button, [role="button"]'
      )
    ).filter((el) => {
      if (el.offsetParent === null || el.disabled || el.getAttribute?.("aria-disabled") === "true") {
        return false;
      }
      const txt = normalizeSpace(el.textContent || "");
      if (!txt || txt.length > 100 || !KTP_HEADING_RE.test(txt)) return false;
      if (hasDangerousOrSiblingContent(el)) return false;
      return true;
    });

    const directHeaders = rawDirectHeaders.filter(
      (el) => !rawDirectHeaders.some((other) => other !== el && el.contains?.(other))
    );
    if (directHeaders.length) {
      directHeaders.sort((a, b) => {
        const ta = normalizeSpace(a.textContent || "");
        const tb = normalizeSpace(b.textContent || "");
        const ea = KTP_HEADING_EXACT_RE.test(ta) ? 0 : 1;
        const eb = KTP_HEADING_EXACT_RE.test(tb) ? 0 : 1;
        if (ea !== eb) return ea - eb;
        const ma =
          a.tagName === "MAT-EXPANSION-PANEL-HEADER" ||
          a.classList?.contains("mat-expansion-panel-header") ||
          a.getAttribute?.("aria-expanded") !== null
            ? 0
            : 1;
        const mb =
          b.tagName === "MAT-EXPANSION-PANEL-HEADER" ||
          b.classList?.contains("mat-expansion-panel-header") ||
          b.getAttribute?.("aria-expanded") !== null
            ? 0
            : 1;
        if (ma !== mb) return ma - mb;
        return ta.length - tb.length;
      });
      const trigger = directHeaders[0];
      return {
        headingEl: trigger,
        trigger,
        headerRoot: trigger,
        itemContainer: resolveKtpItemContainer(trigger),
      };
    }

    // Pass 2: Fallback for custom non-ARIA React/Tailwind/Angular accordions or sibling chevron buttons
    const rawCandidates = Array.from(
      document.querySelectorAll(
        "mat-panel-title, .mat-expansion-panel-header-title, h1, h2, h3, h4, h5, h6, p, span, div, button, summary, label, a, dt"
      )
    ).filter((el) => {
      if (el.offsetParent === null) return false;
      const txt = normalizeSpace(el.textContent || "");
      if (!txt || txt.length > 80 || !KTP_HEADING_RE.test(txt)) return false;
      if (OTHER_ACCORDION_RE.test(txt) || DANGEROUS_EXPAND_TEXT_RE.test(txt)) return false;
      return true;
    });

    const candidates = rawCandidates.filter(
      (el) => !rawCandidates.some((other) => other !== el && el.contains?.(other))
    );
    if (!candidates.length) return null;

    candidates.sort((a, b) => {
      const ta = normalizeSpace(a.textContent || "");
      const tb = normalizeSpace(b.textContent || "");
      const ea = KTP_HEADING_EXACT_RE.test(ta) ? 0 : 1;
      const eb = KTP_HEADING_EXACT_RE.test(tb) ? 0 : 1;
      if (ea !== eb) return ea - eb;
      return ta.length - tb.length;
    });
    const headingEl = candidates[0];

    let semanticTrigger = null;
    let iconHeaderRow = null;
    let pointerHeaderRow = null;
    let cur = headingEl;
    for (let depth = 0; depth < 6 && cur && cur !== document.body; depth++) {
      if (hasDangerousOrSiblingContent(cur)) break;
      const txt = normalizeSpace(cur.textContent || "");
      const hasLargeImg = Array.from(cur.querySelectorAll ? cur.querySelectorAll("img") : []).some(
        (img) => (img.naturalWidth || img.clientWidth || 0) >= 100 || /ktp/i.test(img.alt || "")
      );
      const hasBodyContent = hasLargeImg || Boolean(cur.querySelector && cur.querySelector("table"));
      if (txt.length > 100 || hasBodyContent) break;

      if (!semanticTrigger && isSemanticAccordionTrigger(cur)) {
        semanticTrigger = cur;
      }
      if (!iconHeaderRow) {
        const hasIcon = Boolean(
          cur.querySelector && cur.querySelector("svg, i, .mat-expansion-indicator")
        );
        if (hasIcon) {
          iconHeaderRow = cur;
        }
      }
      if (!pointerHeaderRow) {
        const hasTabIndex = cur.getAttribute?.("tabindex") !== null;
        const isPointer =
          typeof window.getComputedStyle === "function" &&
          window.getComputedStyle(cur)?.cursor === "pointer";
        const parentIsPointer =
          isPointer &&
          cur.parentElement &&
          cur.parentElement !== document.body &&
          !hasDangerousOrSiblingContent(cur.parentElement) &&
          typeof window.getComputedStyle === "function" &&
          window.getComputedStyle(cur.parentElement)?.cursor === "pointer";
        if (hasTabIndex || (isPointer && !parentIsPointer)) {
          pointerHeaderRow = cur;
        }
      }
      if (semanticTrigger) break;
      cur = cur.parentElement;
    }

    const headerRow = iconHeaderRow || pointerHeaderRow;
    const headerRoot = semanticTrigger || headerRow || headingEl;
    let trigger = semanticTrigger || headerRow || headingEl;

    if (!semanticTrigger && headerRoot && headerRoot.querySelectorAll) {
      const innerBtns = Array.from(
        headerRoot.querySelectorAll('button, [role="button"], [aria-expanded]')
      ).filter((b) => {
        if (b.disabled || b.offsetParent === null) return false;
        const t = normalizeSpace(b.textContent || "");
        if (DANGEROUS_EXPAND_TEXT_RE.test(t) || OTHER_ACCORDION_RE.test(t)) return false;
        const hasAria = b.getAttribute?.("aria-expanded") !== null;
        const isIconOnly =
          !t && Boolean(b.querySelector && b.querySelector("svg, i, .mat-expansion-indicator"));
        return hasAria || isIconOnly;
      });
      if (innerBtns.length === 1) {
        trigger = innerBtns[0];
      }
    }

    if (trigger.disabled || hasDangerousOrSiblingContent(trigger)) return null;

    return {
      headingEl,
      trigger,
      headerRoot,
      itemContainer: resolveKtpItemContainer(headerRoot),
    };
  }

  function getKtpPanelScopes(acc) {
    const { trigger, headerRoot, itemContainer } = acc;
    const scopes = [];
    const controlsId = trigger?.getAttribute?.("aria-controls") || headerRoot?.getAttribute?.("aria-controls");
    if (controlsId && typeof document.getElementById === "function") {
      const panel = document.getElementById(controlsId);
      if (panel) scopes.push(panel);
    }
    if (itemContainer && itemContainer !== headerRoot) {
      for (const ch of itemContainer.children || []) {
        if (ch !== headerRoot && !ch.contains?.(headerRoot)) {
          scopes.push(ch);
        }
      }
    } else if (headerRoot?.nextElementSibling && !hasDangerousOrSiblingContent(headerRoot.nextElementSibling)) {
      scopes.push(headerRoot.nextElementSibling);
    }
    return scopes;
  }

  function isKtpAccordionExpanded(acc) {
    const { trigger, headerRoot, itemContainer } = acc;
    for (const el of [trigger, headerRoot]) {
      const ae = el?.getAttribute?.("aria-expanded");
      if (ae === "true") return true;
      if (ae === "false") return false;
    }

    if (itemContainer?.tagName === "DETAILS") {
      return Boolean(itemContainer.open || itemContainer.getAttribute?.("open") !== null);
    }

    for (const el of [trigger, headerRoot, itemContainer]) {
      const ds = el?.getAttribute?.("data-state");
      if (ds === "open") return true;
      if (ds === "closed") return false;
      const dOpen = el?.getAttribute?.("data-open") ?? el?.getAttribute?.("data-expanded");
      if (dOpen === "true") return true;
      if (dOpen === "false") return false;
    }

    if (
      trigger?.classList?.contains("mat-expanded") ||
      headerRoot?.classList?.contains("mat-expanded") ||
      itemContainer?.classList?.contains("mat-expanded") ||
      trigger?.classList?.contains("Mui-expanded") ||
      headerRoot?.classList?.contains("Mui-expanded") ||
      itemContainer?.classList?.contains("Mui-expanded") ||
      itemContainer?.classList?.contains("ant-collapse-item-active")
    ) {
      return true;
    }
    if (trigger?.classList?.contains("collapsed") || headerRoot?.classList?.contains("collapsed")) {
      return false;
    }

    const panelScopes = getKtpPanelScopes(acc);
    for (const panel of panelScopes) {
      if (panel.classList?.contains("MuiCollapse-hidden")) return false;
      if (panel.classList?.contains("MuiCollapse-entered")) return true;
      if (panel.classList?.contains("collapse")) {
        return panel.classList.contains("show");
      }
      if (panel.classList?.contains("ant-collapse-content")) {
        if (panel.classList.contains("ant-collapse-content-active")) return true;
        if (
          panel.classList.contains("ant-collapse-content-inactive") ||
          panel.classList.contains("ant-collapse-content-hidden")
        ) {
          return false;
        }
      }
    }

    for (const panel of panelScopes) {
      if (!isElementVisiblyExpanded(panel, itemContainer)) continue;
      const imgs =
        panel.tagName === "IMG"
          ? [panel]
          : Array.from(panel.querySelectorAll ? panel.querySelectorAll("img") : []);
      if (imgs.some((img) => img.src && isElementVisiblyExpanded(img, itemContainer))) {
        return true;
      }
      const txt = normalizeSpace(panel.innerText || panel.textContent || "");
      if (txt.length >= 10) return true;
    }
    return false;
  }

  function findKtpImgUrlInScope(acc) {
    const scopedCandidates = [];
    const fallbackCandidates = [];
    if (acc) {
      for (const panel of getKtpPanelScopes(acc)) {
        const imgs =
          panel.tagName === "IMG"
            ? [panel]
            : Array.from(panel.querySelectorAll ? panel.querySelectorAll("img") : []);
        for (const img of imgs) {
          if (img.src && !scopedCandidates.includes(img)) scopedCandidates.push(img);
        }
      }
    }
    document.querySelectorAll('img[alt*="KTP" i]').forEach((img) => {
      if (img.src && !fallbackCandidates.includes(img)) fallbackCandidates.push(img);
    });
    const best = pickBestKtpImg(scopedCandidates, fallbackCandidates);
    return best?.src || "";
  }

  async function expandKtpSection({ waitForImg = false } = {}) {
    const url = window.location.href || "";
    if (!/\/detail(?:[/?#]|$)/i.test(url)) {
      return { ok: false, reason: "Diblokir: hanya boleh di halaman detail pelamar." };
    }

    const acc = findKtpAccordion();
    if (!acc) {
      return { ok: false, reason: "Bagian KARTU TANDA PENDUDUK (KTP) tidak ditemukan di halaman." };
    }

    if (isKtpAccordionExpanded(acc)) {
      let ktpImgUrl = findKtpImgUrlInScope(acc);
      if (waitForImg && !ktpImgUrl) {
        await waitForCondition(
          () => findKtpImgUrlInScope(findKtpAccordion() || acc) || null,
          4000,
          30
        );
        ktpImgUrl = findKtpImgUrlInScope(findKtpAccordion() || acc);
      }
      return {
        ok: true,
        expanded: false,
        alreadyExpanded: true,
        ktpImgUrl,
      };
    }

    acc.trigger.click();

    await waitForCondition(
      () => {
        const fresh = findKtpAccordion() || acc;
        const isOpen = isKtpAccordionExpanded(fresh);
        if (!isOpen) return null;
        if (waitForImg && !findKtpImgUrlInScope(fresh)) return null;
        return true;
      },
      waitForImg ? 4000 : 600,
      30
    );

    const finalAcc = findKtpAccordion() || acc;
    const nowExpanded = isKtpAccordionExpanded(finalAcc);
    return {
      ok: nowExpanded,
      expanded: nowExpanded,
      alreadyExpanded: false,
      ktpImgUrl: findKtpImgUrlInScope(finalAcc),
      reason: nowExpanded ? "" : "Bagian KTP belum terbuka setelah diklik.",
    };
  }

  function fillTmsTextarea(text, { append = false, scroll = true } = {}) {
    // Only fills/appends the Keterangan Alasan TMS Umum textarea — NEVER clicks submit/simpan/toggle
    const allTas = typeof document.querySelectorAll === "function"
      ? Array.from(document.querySelectorAll("textarea")).filter((el) => !isInsideSltaSbsOverlay(el))
      : [];
    const ta = allTas.find((el) => el && el.offsetParent !== null && !el.disabled) || allTas[0] || null;
    if (!ta) return { ok: false, error: "Kotak textarea Keterangan Alasan TMS tidak ditemukan di halaman ini." };
    const incoming = String(text || "").trim();
    if (!incoming) return { ok: false, error: "Teks alasan TMS kosong." };
    let nextValue = incoming;
    if (append) {
      const current = String(ta.value || "");
      const trimmedCurrent = current.replace(/\s+$/, "");
      nextValue = trimmedCurrent ? `${trimmedCurrent}\n${incoming}` : incoming;
    }
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
    if (setter) setter.call(ta, nextValue);
    else ta.value = nextValue;
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    ta.dispatchEvent(new Event("change", { bubbles: true }));
    if (scroll !== false && !isSltaSbsOverlayVisible() && typeof ta.scrollIntoView === "function") {
      ta.scrollIntoView({ block: "center" });
    }
    if (sltaSideBySideEnabled) scheduleSltaSbsSync(20);
    return { ok: true, appended: Boolean(append), value: nextValue };
  }

  // ---------- FLOATING PDF INSPECTOR OVERLAY (DRAGGABLE, COLLAPSIBLE, CONTEXTUAL TMS TEMPLATES) ----------
  // State & constants (FLOATING_INSPECTOR_ID, FLOATING_INSPECTOR_POS_KEY, floatingInspectorState)
  // are declared near the top of this script to avoid TDZ errors during early detail-page guards.

  function loadFloatingInspectorPos() {
    if (floatingInspectorState.pos) return floatingInspectorState.pos;
    try {
      const raw = window.localStorage?.getItem?.(FLOATING_INSPECTOR_POS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (typeof parsed?.left === "number" && typeof parsed?.top === "number") {
          floatingInspectorState.pos = { left: parsed.left, top: parsed.top };
          return floatingInspectorState.pos;
        }
      }
    } catch {
      // ignore storage errors
    }
    return null;
  }

  function saveFloatingInspectorPos(pos) {
    floatingInspectorState.pos = pos;
    try {
      window.localStorage?.setItem?.(FLOATING_INSPECTOR_POS_KEY, JSON.stringify(pos));
    } catch {
      // ignore storage errors
    }
  }

  function normalizeInspectorDocKind(raw = "") {
    const k = String(raw || "").trim().toLowerCase();
    if (!k) return "";
    if (k.includes("lamaran") || k.includes("pernyataan")) return "surat_lamaran";
    if (k.includes("transkrip") || k.includes("daftar_nilai") || k.includes("daftar nilai") || k.includes("biodata")) {
      return "transkrip";
    }
    if (k.includes("akreditasi")) return "akreditasi";
    if (k.includes("disabilitas")) return "disabilitas";
    if (k.includes("oap")) return "oap";
    return "";
  }

  function getInspectorDocLabel(docKind, jenjang = "") {
    if (docKind === "transkrip") {
      return String(jenjang || "").toUpperCase() === "SLTA" ? "Daftar Nilai SLTA" : "Transkrip Nilai";
    }
    if (docKind === "surat_lamaran") return "Surat Lamaran";
    if (docKind === "akreditasi") return "Akreditasi";
    if (docKind === "disabilitas") return "Disabilitas";
    if (docKind === "oap") return "OAP";
    return "Dokumen";
  }

  const INSPECTOR_MONTHS_ID = [
    "Januari",
    "Februari",
    "Maret",
    "April",
    "Mei",
    "Juni",
    "Juli",
    "Agustus",
    "September",
    "Oktober",
    "November",
    "Desember",
  ];

  function normalizeInspectorIsoDate(raw = "") {
    const s = String(raw || "").trim();
    if (!s) return "";
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    return dmyToIso(s) || s;
  }

  function formatInspectorDateIndo(raw = "") {
    const iso = normalizeInspectorIsoDate(raw);
    if (!iso) return "";
    const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return iso;
    const monthIdx = parseInt(m[2], 10) - 1;
    const dayNum = parseInt(m[3], 10);
    if (monthIdx < 0 || monthIdx > 11 || !Number.isFinite(dayNum) || dayNum < 1 || dayNum > 31) {
      return iso;
    }
    return `${dayNum} ${INSPECTOR_MONTHS_ID[monthIdx]} ${m[1]}`;
  }

  const INSPECTOR_MONTHS_SHORT_ID = [
    "Jan", "Feb", "Mar", "Apr", "Mei", "Jun",
    "Jul", "Agt", "Sep", "Okt", "Nov", "Des",
  ];

  function formatInspectorShortDateIndo(raw = "") {
    const iso = normalizeInspectorIsoDate(raw);
    if (!iso) return "";
    const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return iso;
    const monthIdx = parseInt(m[2], 10) - 1;
    const dayNum = parseInt(m[3], 10);
    if (monthIdx < 0 || monthIdx > 11 || !Number.isFinite(dayNum) || dayNum < 1 || dayNum > 31) {
      return iso;
    }
    return `${dayNum} ${INSPECTOR_MONTHS_SHORT_ID[monthIdx]} ${m[1]}`;
  }

  function normalizeInspectorAkredRanges(rawRanges) {
    if (!Array.isArray(rawRanges)) return [];
    const seen = new Set();
    const out = [];
    for (const pair of rawRanges) {
      if (!Array.isArray(pair) || pair.length < 2) continue;
      const startRaw = String(pair[0] || "").trim();
      const endRaw = String(pair[1] || "").trim();
      if (!startRaw && !endRaw) continue;
      const startNorm = startRaw ? normalizeInspectorIsoDate(startRaw) : "";
      const endNorm = endRaw ? normalizeInspectorIsoDate(endRaw) : "";
      const sig = `${startNorm}|${endNorm}`;
      if (seen.has(sig)) continue;
      seen.add(sig);
      out.push([startNorm || startRaw, endNorm || endRaw]);
    }
    return out;
  }

  function formatInspectorAkredRangeLabel(pair) {
    if (!Array.isArray(pair) || pair.length < 2) return "";
    const a = pair[0] ? formatInspectorShortDateIndo(pair[0]) : "?";
    const b = pair[1] ? formatInspectorShortDateIndo(pair[1]) : "?";
    return `${a} – ${b}`;
  }

  const BANPT_POS_GRADE_RE =
    /^(?:unggul|baik\s+sekali|baik|sangat\s+baik|[abc]|terakreditasi(?:\s+(?:unggul|sementara|pertama|minimum))?|\d+(?:[.,]\d+)?)$/i;
  const BANPT_NEG_GRADE_RE =
    /(?:tidak\s+terakreditasi|belum\s+terakreditasi|tidak\s+memenuhi\s+syarat|dicabut|ditolak|^\s*(?:tm|-)\s*$)/i;

  function cleanBanptIsoDate(raw = "") {
    const s = String(raw || "").trim().slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : "";
  }

  function shiftBanptIsoYears(iso, deltaYears) {
    const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return "";
    const baseY = parseInt(m[1], 10);
    if (baseY < 1950 || baseY > 2100) return "";
    const y = baseY + deltaYears;
    const mo = parseInt(m[2], 10);
    let d = parseInt(m[3], 10);
    if (mo === 2 && d === 29 && !(y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0))) d = 28;
    return `${String(y).padStart(4, "0")}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  }

  function classifyBanptGradeKind(peringkat) {
    const p = String(peringkat || "").replace(/\s+/g, " ").trim();
    if (!p || BANPT_NEG_GRADE_RE.test(p)) return "negative";
    if (BANPT_POS_GRADE_RE.test(p)) return "positive";
    if (/terakreditasi/i.test(p) && !BANPT_NEG_GRADE_RE.test(p)) return "positive";
    return "unknown";
  }

  function normalizeBanptRows(rawRows) {
    if (!Array.isArray(rawRows)) return [];
    const seen = new Set();
    const out = [];
    for (const r of rawRows) {
      if (!r || typeof r !== "object") continue;
      const tglSk = cleanBanptIsoDate(r.tgl_sk || "");
      const kedaluwarsa = cleanBanptIsoDate(r.kedaluwarsa || "");
      if (!tglSk && !kedaluwarsa) continue;
      const aktif = String(r.aktif || "").trim().toLowerCase();
      const sig = `${tglSk}|${kedaluwarsa}|${aktif}`;
      if (seen.has(sig)) continue;
      seen.add(sig);
      out.push({
        tgl_sk: tglSk,
        kedaluwarsa,
        aktif,
        gradeKind: classifyBanptGradeKind(r.peringkat),
      });
    }
    out.sort((a, b) => (a.tgl_sk || "9999-99-99").localeCompare(b.tgl_sk || "9999-99-99"));
    return out;
  }

  function evaluateBanptGroupForGrad(rows, gradIso, gradYear) {
    if (!rows.length) return { status: "empty", row: null, tone: "" };
    const posRows = rows.filter(
      (r) =>
        r.gradeKind === "positive" &&
        r.tgl_sk &&
        r.kedaluwarsa &&
        !(r.kedaluwarsa >= "9000-01-01" && r.aktif !== "ya")
    );
    const negRows = rows.filter((r) => r.gradeKind === "negative");
    const visibleRows = rows.filter((r) => r.tgl_sk && r.kedaluwarsa && r.kedaluwarsa < "9000-01-01");
    const latestVisible = visibleRows.length > 0 ? visibleRows[visibleRows.length - 1] : rows[rows.length - 1];

    if (gradIso) {
      const hit = posRows.find((r) => r.tgl_sk <= gradIso && gradIso <= r.kedaluwarsa);
      if (hit) return { status: "valid", row: hit, tone: "ms" };

      if (posRows.length >= 2) {
        let maxEnd = posRows[0].kedaluwarsa;
        let prev = posRows[0];
        for (let i = 1; i < posRows.length; i++) {
          const nxt = posRows[i];
          if (maxEnd < gradIso && gradIso < nxt.tgl_sk) {
            const hasNeg = negRows.some(
              (nr) =>
                (nr.tgl_sk && maxEnd < nr.tgl_sk && nr.tgl_sk < nxt.tgl_sk) ||
                (nr.kedaluwarsa && maxEnd < nr.kedaluwarsa && nr.kedaluwarsa < nxt.tgl_sk) ||
                (nr.tgl_sk && nr.tgl_sk <= gradIso && (!nr.kedaluwarsa || gradIso <= nr.kedaluwarsa))
            );
            if (!hasNeg) return { status: "jeda", row: prev, tone: "warn" };
          }
          if (nxt.kedaluwarsa > maxEnd) {
            maxEnd = nxt.kedaluwarsa;
            prev = nxt;
          }
        }
      }

      const ambig = posRows.find((r) => {
        const estStart = shiftBanptIsoYears(r.kedaluwarsa, -5);
        return Boolean(estStart && estStart <= gradIso && gradIso < r.tgl_sk);
      });
      if (ambig) return { status: "conversion_ambiguous", row: ambig, tone: "warn" };

      const negHit = negRows.find(
        (r) =>
          (r.tgl_sk && r.kedaluwarsa && r.tgl_sk <= gradIso && gradIso <= r.kedaluwarsa) ||
          (r.tgl_sk && !r.kedaluwarsa && r.tgl_sk <= gradIso)
      );
      if (negHit) return { status: "explicit_tms", row: negHit, tone: "tms" };

      if (posRows.length > 0) {
        const latestPos = posRows.reduce((best, r) => (r.kedaluwarsa > best.kedaluwarsa ? r : best), posRows[0]);
        const earliestPos = posRows.reduce((best, r) => (r.tgl_sk < best.tgl_sk ? r : best), posRows[0]);
        const earliestEst = posRows.reduce((minE, r) => {
          const e = shiftBanptIsoYears(r.kedaluwarsa, -5) || r.tgl_sk;
          return e < minE ? e : minE;
        }, earliestPos.tgl_sk);
        if (gradIso > latestPos.kedaluwarsa) {
          return { status: "after_latest_expiry", row: latestPos, tone: "warn" };
        }
        if (gradIso < earliestPos.tgl_sk && gradIso < earliestEst) {
          return { status: "before_first_sk", row: earliestPos, tone: "tms" };
        }
      }
      return { status: "unverified", row: latestVisible, tone: "warn" };
    }

    if (gradYear) {
      const yStart = `${gradYear}-01-01`;
      const yEnd = `${gradYear}-12-31`;
      const fullHit = posRows.find((r) => r.tgl_sk <= yStart && yEnd <= r.kedaluwarsa);
      if (fullHit) return { status: "valid_full_year", row: fullHit, tone: "ms" };
      const partialHit = posRows.find((r) => r.tgl_sk.slice(0, 4) <= gradYear && gradYear <= r.kedaluwarsa.slice(0, 4));
      if (partialHit) return { status: "partial_year_check", row: partialHit, tone: "warn" };
      if (posRows.length > 0) {
        const latestPos = posRows.reduce((best, r) => (r.kedaluwarsa > best.kedaluwarsa ? r : best), posRows[0]);
        if (gradYear > latestPos.kedaluwarsa.slice(0, 4)) {
          return { status: "after_latest_expiry", row: latestPos, tone: "warn" };
        }
      }
      return { status: "unverified", row: latestVisible, tone: "warn" };
    }

    return { status: "no_grad_date", row: latestVisible, tone: "warn" };
  }

  function formatBanptEntityLabel(rawLabel = "", codeFallback = "") {
    const raw = String(rawLabel || "").trim();
    const fallbackCode = String(codeFallback || "").trim();
    if (!raw) return { name: "", code: fallbackCode, raw: "" };
    const m = raw.match(/^((?=[A-Za-z0-9./-]*\d)[A-Za-z0-9./-]{3,16})\s+-\s+(.+)$/);
    if (m) {
      return { name: m[2].trim(), code: fallbackCode || m[1].trim(), raw };
    }
    return { name: raw, code: fallbackCode, raw };
  }

  function buildBanptSummary({
    used = false,
    status = "",
    kodePt = "",
    matchedPt = "",
    matchedProdi = "",
    queryPt = "",
    queryProdi = "",
    ptRows = [],
    prodiRows = [],
    links = [],
    tglLulus = "",
    tglLulusOcr = "",
    tahunLulus = "",
  } = {}) {
    const safeLinks = (Array.isArray(links) ? links : []).filter(
      (x) => x && typeof x.url === "string" && /^https:\/\//i.test(x.url)
    );
    const primaryUrl = safeLinks[0]?.url || "";
    const primaryLinkLabel = safeLinks[0]?.label || "Bianglala BAN-PT";
    const cleanQueryPt = String(queryPt || "").trim();
    const cleanQueryProdi = String(queryProdi || "").trim();
    const parsedPt = formatBanptEntityLabel(matchedPt, kodePt);
    const parsedProdi = formatBanptEntityLabel(matchedProdi, "");

    if (!used) {
      return {
        used: false,
        status: "",
        items: [],
        verdict: "",
        tone: "",
        url: primaryUrl,
        linkLabel: primaryLinkLabel,
        matchedPt: parsedPt.name,
        kodePt: parsedPt.code,
        matchedProdi: parsedProdi.name,
        queryPt: cleanQueryPt,
        queryProdi: cleanQueryProdi,
      };
    }

    const gradIso = cleanBanptIsoDate(normalizeInspectorIsoDate(tglLulus || tglLulusOcr));
    const gradYear = gradIso
      ? gradIso.slice(0, 4)
      : (String(tahunLulus || "").match(/\b((?:19|20)\d{2})\b/) || [])[1] || "";

    const normProdi = normalizeBanptRows(prodiRows);
    const normPt = normalizeBanptRows(ptRows);
    const prodiEval = evaluateBanptGroupForGrad(normProdi, gradIso, gradYear);
    const ptEval = evaluateBanptGroupForGrad(normPt, gradIso, gradYear);

    const prodiRange =
      prodiEval.row && !/^9999-/.test(prodiEval.row.kedaluwarsa)
        ? formatInspectorAkredRangeLabel([prodiEval.row.tgl_sk, prodiEval.row.kedaluwarsa])
        : "";
    const ptRange =
      ptEval.row && !/^9999-/.test(ptEval.row.kedaluwarsa)
        ? formatInspectorAkredRangeLabel([ptEval.row.tgl_sk, ptEval.row.kedaluwarsa])
        : "";

    const items = [];
    const hasRangeItems = Boolean(prodiRange || ptRange);

    if (prodiRange || parsedProdi.name || (cleanQueryProdi && status !== "verified_ptn")) {
      const isMatched = Boolean(parsedProdi.name);
      const displayName = parsedProdi.name || cleanQueryProdi;
      let missingNote = "";
      if (!prodiRange) {
        if (status === "not_found") missingNote = "belum dicek (PT tidak ditemukan)";
        else if (status === "error") missingNote = "gagal cek";
        else if (isMatched) missingNote = "tanpa rentang tgl SK";
        else if (parsedPt.name) missingNote = "belum ditemukan di BAN-PT";
        else missingNote = "dicari";
      }
      items.push({
        scope: "Prodi",
        label: prodiRange,
        tone: prodiEval.tone,
        name: displayName,
        code: isMatched ? parsedProdi.code : "",
        matched: isMatched,
        rawTitle: isMatched
          ? `Cocok di BAN-PT: ${parsedProdi.raw}`
          : displayName
            ? `Dicari dari data SSCASN/OCR: ${displayName}`
            : "",
        missingNote,
      });
    }

    if (ptRange || parsedPt.name || cleanQueryPt) {
      const isMatched = Boolean(parsedPt.name);
      const displayName = parsedPt.name || cleanQueryPt;
      let missingNote = "";
      if (!ptRange && status !== "verified_ptn") {
        if (status === "not_found") missingNote = "tidak ditemukan di BAN-PT";
        else if (status === "error") missingNote = "gagal cek";
        else if (isMatched) missingNote = "tanpa rentang tgl SK";
        else missingNote = "dicari";
      }
      items.push({
        scope: "PT",
        label: ptRange,
        tone: ptEval.tone,
        name: displayName,
        code: isMatched ? parsedPt.code : "",
        matched: isMatched,
        rawTitle: isMatched
          ? `Cocok di BAN-PT: ${parsedPt.code ? `${parsedPt.code} - ` : ""}${parsedPt.name}`
          : displayName
            ? `Dicari dari data SSCASN/OCR: ${displayName}`
            : "",
        missingNote,
      });
    }

    const statuses = [prodiEval.status, ptEval.status];
    let verdict = "";
    let tone = "";
    if (hasRangeItems) {
      if (statuses.includes("valid")) {
        verdict = "✓ Sesuai tgl lulus";
        tone = "ms";
      } else if (statuses.includes("valid_full_year")) {
        verdict = "✓ Sesuai thn lulus";
        tone = "ms";
      } else if (statuses.includes("jeda")) {
        verdict = "⚠ Jeda SK";
        tone = "warn";
      } else if (statuses.includes("conversion_ambiguous")) {
        verdict = "? Cek tgl SK";
        tone = "warn";
      } else if (statuses.includes("partial_year_check")) {
        verdict = "⚠ Cek tgl eksak";
        tone = "warn";
      } else if (statuses.includes("after_latest_expiry")) {
        verdict = "⚠ Cek pembaruan";
        tone = "warn";
      } else if (
        statuses.includes("explicit_tms") ||
        (prodiEval.status === "before_first_sk" && ptEval.status === "before_first_sk")
      ) {
        verdict = "✗ Di luar masa berlaku";
        tone = "tms";
      } else if (status === "verified_ms") {
        verdict = "✓ Sesuai tgl lulus";
        tone = "ms";
      } else if (status === "unaccredited_tms") {
        verdict = "✗ Di luar masa berlaku";
        tone = "tms";
      } else {
        verdict = "Cek manual";
        tone = "warn";
      }
    } else if (status === "verified_ptn") {
      verdict = "PTN (MS)";
      tone = "ms";
    } else if (status === "verified_ms") {
      verdict = "✓ Sesuai tgl lulus";
      tone = "ms";
    } else if (status === "unaccredited_tms") {
      verdict = "✗ Di luar masa berlaku";
      tone = "tms";
    } else if (status === "not_found") {
      verdict = "Tidak ditemukan";
      tone = "warn";
    } else if (status === "error") {
      verdict = "Gagal cek online";
      tone = "warn";
    } else {
      verdict = "Cek manual";
      tone = "warn";
    }

    return {
      used: true,
      status,
      items,
      verdict,
      tone,
      url: primaryUrl,
      linkLabel: primaryLinkLabel,
      matchedPt: parsedPt.name,
      kodePt: parsedPt.code,
      matchedProdi: parsedProdi.name,
      queryPt: cleanQueryPt,
      queryProdi: cleanQueryProdi,
    };
  }

  const INSPECTOR_TEKNIK_ABBR_RE =
    /(?<![a-z.])(?:t|tek|tekn)(?:\s*\.\s*|\s+)(?=(?:informatika(?!\s+multimedia\s+digital\b)|sipil|mesin|elektro|industri|kimia|komputer|lingkungan|arsitektur|fisika|geologi|geofisika|geodesi|geomatika|pertambangan|perminyakan|metalurgi|material|nuklir|kelautan|perkapalan|penerbangan|dirgantara|aeronautika|pesawat|telekomunikasi|mekatronika|biomedis|biomedik|biosistem|bioproses|konstruksi|tekstil|tenaga|energi|pembangkit|perancangan|pengairan|otomasi|automasi|robotika|instrumentasi|planologi|multimedia|sistem|manufaktur|logistik|keselamatan|grafika|perkeretaapian|sumber\s*daya|kosmetik|bioenergi|transportasi|infrastruktur|kehutanan)\b)/gi;

  function normalizeInspectorProdiCompare(raw = "") {
    return String(raw || "")
      .toLowerCase()
      .replace(/^(?:program\s+studi|prodi)\s*[:\-]?\s*/i, "")
      .replace(/^(?:s\s*[-]?\s*[12]|d\s*[-]?\s*(?:iv|iii|4|3)|sarjana(?:\s+terapan)?|diploma\s+(?:iii|iv|3|4))\s+/i, "")
      .replace(INSPECTOR_TEKNIK_ABBR_RE, "teknik ")
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  }

  function formatInspectorIpk(raw = "") {
    const s = String(raw ?? "").trim();
    if (!s) return "";
    const norm = s.replace(",", ".");
    const num = parseFloat(norm);
    if (!Number.isFinite(num) || num <= 0 || num > 4.0) return s;
    const decMatch = norm.match(/^\d+\.(\d+)$/);
    if (decMatch && decMatch[1].length >= 3 && !/0$/.test(decMatch[1])) {
      return num.toFixed(Math.min(3, decMatch[1].length));
    }
    return num.toFixed(2);
  }

  function isS1FloatingInspector() {
    const jenjangUp = String(floatingInspectorState.jenjang || "").trim().toUpperCase();
    return Boolean(jenjangUp && jenjangUp !== "SLTA");
  }

  function resolveFloatingInspectorApplicantInfo() {
    let nama = String(floatingInspectorState.applicantNama || "").trim();
    let tglKtp = String(floatingInspectorState.applicantTglLahir || "").trim();
    let tglIjazah = String(floatingInspectorState.applicantTglLahirIjazah || "").trim();
    let jabatan = String(floatingInspectorState.jabatan || "").trim();
    let formasi = String(floatingInspectorState.formasi || "").trim();
    let jenisFormasi = String(floatingInspectorState.jenisFormasi || "").trim();
    let lokasiFormasi = String(floatingInspectorState.lokasiFormasi || "").trim();
    let prodi = String(floatingInspectorState.prodi || "").trim();
    let perguruanTinggi = String(floatingInspectorState.perguruanTinggi || "").trim();
    let ipk = String(floatingInspectorState.ipk || "").trim();
    const ipkOcrFound = String(floatingInspectorState.ipkOcrFound || "").trim();
    const prodiOcrFound = String(floatingInspectorState.prodiOcrFound || "").trim();
    let tglLulus = String(floatingInspectorState.tglLulus || "").trim();
    const tglLulusOcr = String(floatingInspectorState.tglLulusOcr || "").trim();
    let tahunLulus = String(floatingInspectorState.tahunLulus || "").trim();
    const akredRanges = normalizeInspectorAkredRanges(floatingInspectorState.akredRanges);
    const akredValidity = String(floatingInspectorState.akredValidity || "").trim().toLowerCase();
    const akredGrades = Array.isArray(floatingInspectorState.akredGrades)
      ? floatingInspectorState.akredGrades.map((g) => String(g || "").trim()).filter(Boolean)
      : [];
    const akredPtnMs = Boolean(floatingInspectorState.akredPtnMs);
    const akredSourceTag = String(floatingInspectorState.akredSourceTag || "").trim();
    const akredChecked = Boolean(floatingInspectorState.akredChecked);
    const banpt = buildBanptSummary({
      used: Boolean(floatingInspectorState.akredLookupUsed),
      status: String(floatingInspectorState.akredLookupStatus || "").trim(),
      kodePt: String(floatingInspectorState.akredLookupKodePt || "").trim(),
      matchedPt: String(floatingInspectorState.akredLookupMatchedPt || "").trim(),
      matchedProdi: String(floatingInspectorState.akredLookupMatchedProdi || "").trim(),
      queryPt: perguruanTinggi,
      queryProdi: prodi,
      ptRows: floatingInspectorState.akredLookupPtRows,
      prodiRows: floatingInspectorState.akredLookupProdiRows,
      links: floatingInspectorState.akredLookupLinks,
      tglLulus,
      tglLulusOcr,
      tahunLulus,
    });
    const curKey = String(floatingInspectorState.applicantKey || "").trim();
    const isS1 = isS1FloatingInspector();
    let verifInfo = normalizeVerifInfo(floatingInspectorState.verifInfo);

    if ((!nama || (!tglKtp && !tglIjazah) || !verifInfo?.is_selesai) && lastDetailIdentity) {
      const lastKey = String(lastDetailIdentity.applicantKey || "").trim();
      const sameUrl = lastDetailIdentity.url && lastDetailIdentity.url === (window.location?.href || "");
      if ((!curKey || !lastKey || lastKey === curKey) && (sameUrl || (curKey && lastKey === curKey))) {
        if (!nama && lastDetailIdentity.nama) nama = String(lastDetailIdentity.nama).trim();
        if (!tglKtp && lastDetailIdentity.tgl_lahir_ktp) tglKtp = String(lastDetailIdentity.tgl_lahir_ktp).trim();
        if (!tglIjazah && lastDetailIdentity.tgl_lahir_ijazah) {
          tglIjazah = String(lastDetailIdentity.tgl_lahir_ijazah).trim();
        }
        if (!verifInfo?.is_selesai && lastDetailIdentity.verif_info?.is_selesai) {
          verifInfo = normalizeVerifInfo(lastDetailIdentity.verif_info);
        }
      }
    }

    if (isDetailPageUrl() && (!verifInfo?.is_selesai || !verifInfo?.oleh || !verifInfo?.waktu)) {
      try {
        const liveVerif = scrapeVerifInfoFromDom();
        if (
          liveVerif.is_selesai &&
          (!verifInfo?.is_selesai ||
            (!verifInfo?.oleh && liveVerif.oleh) ||
            (!verifInfo?.waktu && liveVerif.waktu))
        ) {
          verifInfo = liveVerif;
          floatingInspectorState.verifInfo = liveVerif;
        }
      } catch {
        // ignore DOM text read errors in minimal/test environments
      }
    }

    const needExtraS1 =
      isS1 &&
      !floatingInspectorState.domS1Scraped &&
      (!jabatan || !prodi || !ipk || !lokasiFormasi || !perguruanTinggi || !jenisFormasi || (!tglLulus && !tahunLulus));

    if (!nama || (!tglKtp && !tglIjazah) || needExtraS1) {
      try {
        const pd = extractPageData();
        const pdKey = String(pd?.nik || pd?.no_register || "").trim();
        if (!curKey || !pdKey || pdKey === curKey) {
          if (!nama && pd?.nama) nama = String(pd.nama).trim();
          if (!tglKtp && pd?.tgl_lahir_ktp) tglKtp = String(pd.tgl_lahir_ktp).trim();
          if (!tglIjazah && pd?.tgl_lahir_ijazah) tglIjazah = String(pd.tgl_lahir_ijazah).trim();
          if (isS1) {
            if (!jabatan && pd?.jabatan) {
              jabatan = String(pd.jabatan).trim();
              floatingInspectorState.jabatan = jabatan;
            }
            if ((!formasi || formasi === "Umum") && pd?.formasi) {
              formasi = String(pd.formasi).trim();
              floatingInspectorState.formasi = formasi;
            }
            if (!jenisFormasi && pd?.jenis_formasi) {
              jenisFormasi = String(pd.jenis_formasi).trim();
              floatingInspectorState.jenisFormasi = jenisFormasi;
            }
            if (!lokasiFormasi && pd?.lokasi_formasi) {
              lokasiFormasi = String(pd.lokasi_formasi).trim();
              floatingInspectorState.lokasiFormasi = lokasiFormasi;
            }
            if (!prodi && pd?.prodi) {
              prodi = String(pd.prodi).trim();
              floatingInspectorState.prodi = prodi;
            }
            if (!perguruanTinggi && pd?.perguruan_tinggi) {
              perguruanTinggi = String(pd.perguruan_tinggi).trim();
              floatingInspectorState.perguruanTinggi = perguruanTinggi;
            }
            if (!ipk && pd?.ipk) {
              ipk = String(pd.ipk).trim();
              floatingInspectorState.ipk = ipk;
            }
            if (!tglLulus && pd?.tgl_ijazah_doc) {
              tglLulus = String(pd.tgl_ijazah_doc).trim();
              floatingInspectorState.tglLulus = tglLulus;
            }
            if (!tahunLulus && pd?.tahun_lulus) {
              tahunLulus = String(pd.tahun_lulus).trim();
              floatingInspectorState.tahunLulus = tahunLulus;
            }
            floatingInspectorState.domS1Scraped = true;
          }
        }
      } catch {
        // ignore DOM extraction errors in minimal/test environments
      }
    }

    const primaryDob = tglKtp || tglIjazah;
    const tglLahirDisplay = formatInspectorDateIndo(primaryDob);
    const normPrimary = normalizeInspectorIsoDate(primaryDob);
    const normIjazah = normalizeInspectorIsoDate(tglIjazah);
    const hasDiffIjazah = Boolean(tglKtp && tglIjazah && normPrimary !== normIjazah);
    const tglLahirIjazahDiffDisplay = hasDiffIjazah ? formatInspectorDateIndo(tglIjazah) : "";

    const formasiLabel = jenisFormasi || formasi || "";
    const normProdi = normalizeInspectorProdiCompare(prodi);
    const normProdiOcr = normalizeInspectorProdiCompare(prodiOcrFound);
    const prodiOcrDiff = Boolean(prodiOcrFound && (!normProdi || normProdi !== normProdiOcr));

    const ipkDisplay = formatInspectorIpk(ipk);
    const ipkOcrDisplay = formatInspectorIpk(ipkOcrFound);
    const ipkNum = ipk ? parseFloat(String(ipk).replace(",", ".")) : NaN;
    const ipkOcrNum = ipkOcrFound ? parseFloat(String(ipkOcrFound).replace(",", ".")) : NaN;
    const ipkStatus = Number.isFinite(ipkNum) && ipkNum > 0 && ipkNum <= 4.0
      ? ipkNum < 2.75
        ? "tms"
        : "ms"
      : "";
    const ipkOcrDiff = Boolean(
      ipkOcrDisplay &&
        (!ipkDisplay ||
          !Number.isFinite(ipkNum) ||
          !Number.isFinite(ipkOcrNum) ||
          Math.abs(ipkNum - ipkOcrNum) >= 0.005)
    );
    const normTglLulus = normalizeInspectorIsoDate(tglLulus);
    const normTglLulusOcr = normalizeInspectorIsoDate(tglLulusOcr);
    const tglLulusFromOcr = Boolean(!tglLulus && tglLulusOcr);
    const tglLulusOcrDiff = Boolean(tglLulus && tglLulusOcr && normTglLulus !== normTglLulusOcr);
    const tglLulusDisplay = tglLulus
      ? formatInspectorDateIndo(tglLulus)
      : tglLulusOcr
        ? formatInspectorDateIndo(tglLulusOcr)
        : tahunLulus;
    const tglLulusOcrDiffDisplay = tglLulusOcrDiff ? formatInspectorDateIndo(tglLulusOcr) : "";
    const lulusDisplay = tglLulusDisplay;
    const akredTone =
      akredValidity === "valid"
        ? "ms"
        : akredValidity === "expired_or_mismatch"
          ? "tms"
          : akredValidity === "jeda" || akredValidity === "same_year" || akredValidity === "unverified"
            ? "warn"
            : akredPtnMs
              ? "ms"
              : "";
    const akredRangeLabels = akredRanges.slice(0, 4).map(formatInspectorAkredRangeLabel).filter(Boolean);
    const akredMoreCount = Math.max(0, akredRanges.length - 4);

    return {
      isS1,
      nama,
      tglLahir: primaryDob,
      tglLahirIjazah: tglIjazah,
      tglLahirDisplay,
      tglLahirIjazahDiffDisplay,
      jabatan,
      formasi,
      jenisFormasi,
      formasiLabel,
      lokasiFormasi,
      prodi,
      prodiOcrFound,
      prodiOcrDiff,
      perguruanTinggi,
      ipk,
      ipkDisplay,
      ipkStatus,
      ipkOcrFound,
      ipkOcrDisplay,
      ipkOcrDiff,
      tglLulus,
      tglLulusOcr,
      tglLulusFromOcr,
      tglLulusOcrDiff,
      tglLulusDisplay,
      tglLulusOcrDiffDisplay,
      tahunLulus,
      lulusDisplay,
      akredRanges,
      akredRangeLabels,
      akredMoreCount,
      akredValidity,
      akredTone,
      akredGrades,
      akredPtnMs,
      akredSourceTag,
      akredChecked,
      banpt,
      verifInfo,
    };
  }

  async function copyTextToClipboardSafe(text) {
    const clean = String(text || "").trim();
    if (!clean) return false;
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(clean);
        return true;
      }
    } catch {
      // fallback below
    }
    try {
      if (typeof document.createElement === "function" && document.body) {
        const ta = document.createElement("textarea");
        ta.value = clean;
        ta.style.position = "fixed";
        ta.style.left = "-9999px";
        ta.style.top = "-9999px";
        document.body.appendChild(ta);
        ta.select?.();
        const ok = typeof document.execCommand === "function" ? document.execCommand("copy") : false;
        ta.remove?.();
        return Boolean(ok);
      }
    } catch {
      // ignore
    }
    return false;
  }

  function resolveFindingTmsText(finding, templates = []) {
    const tmsId = String(finding?.tms_id || finding?.tmsId || "").trim();
    if (tmsId && Array.isArray(templates)) {
      const tpl = templates.find((t) => String(t?.id || "").trim().toLowerCase() === tmsId.toLowerCase());
      if (tpl?.alasan) return String(tpl.alasan).trim();
    }
    const title = String(finding?.title || "").trim();
    const detail = String(finding?.detail || "").trim();
    if (title && detail && !detail.includes(title)) return `${title} — ${detail}`;
    return title || detail;
  }

  function filterTemplatesForInspectorDoc(
    templates,
    docKind,
    { jenjang = "", formasi = "Umum", showAll = false, query = "" } = {}
  ) {
    const list = Array.isArray(templates) ? templates : [];
    const effKind = normalizeInspectorDocKind(docKind) || "transkrip";
    const isSlta = String(jenjang || "").toUpperCase() === "SLTA";
    const isCumLaude = /cum\s*laude/i.test(String(formasi || ""));
    const q = String(query || "").trim().toLowerCase();

    return list.filter((tpl) => {
      if (!tpl || !tpl.alasan) return false;
      if (!showAll) {
        const g = String(tpl.group || "").trim();
        if (effKind === "transkrip") {
          const allowed = isSlta ? g === "3" : g === "3" || g === "4" || (isCumLaude && g === "5");
          if (!allowed) return false;
        } else if (effKind === "surat_lamaran") {
          if (g !== "2") return false;
        } else if (effKind === "akreditasi") {
          if (g !== "4") return false;
        } else if (effKind === "disabilitas") {
          if (g !== "6" && g !== "7") return false;
        } else if (effKind === "oap") {
          if (g !== "8") return false;
        }
      }
      if (q) {
        const hay = `${tpl.id || ""} ${tpl.dokumen || ""} ${tpl.alasan || ""} ${tpl.catatan || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  const FLOATING_PRODI_FINDING_RE =
    /^(?:Prodi\s+(?:MS|TMS|Disepakati|Tidak Cocok|Transkrip|di Transkrip)|OCR Prodi Transkrip|Beda Prodi:|PERLU KOMPULIR|Jenjang Tidak Sesuai|Terdeteksi 'Fakultas Syariah')/i;

  function buildManualProdiFinding(mc) {
    if (!mc || !mc.prodi) return null;
    const sev = String(mc.severity || "INFO").toUpperCase();
    const rawTitle = String(mc.title || "").trim();
    const detail = String(mc.detail || "").trim();
    const tmsId = String(mc.tms_id || "").trim();
    if (sev === "MS") {
      const matchedNote = rawTitle.replace(/^Prodi\s+MS\s*[—-]\s*/i, "").trim();
      return {
        severity: "MS",
        title: `Prodi Manual MS: "${mc.prodi}"${matchedNote ? ` (${matchedNote})` : ""}`,
        detail: detail || `Sesuai persyaratan jabatan ${mc.jabatan || ""}.`,
        tms_id: "",
      };
    }
    if (sev === "TMS") {
      return {
        severity: "TMS",
        title: `Prodi Manual TMS: "${mc.prodi}" — ${rawTitle || "Tidak Sesuai Jabatan"}`,
        detail: detail || `Program Studi "${mc.prodi}" tidak memenuhi syarat untuk ${mc.jabatan || "jabatan ini"}.`,
        tms_id: tmsId || "3m",
      };
    }
    return {
      severity: sev === "WARN" ? "WARN" : "INFO",
      title: `Prodi Manual "${mc.prodi}": ${rawTitle || "Cek Manual"}`,
      detail,
      tms_id: tmsId,
    };
  }

  function getCombinedFindingsForDoc(docKind) {
    const effKind = normalizeInspectorDocKind(docKind) || "transkrip";
    const manualFinding =
      effKind === "transkrip" && floatingInspectorState.manualProdiCheck
        ? buildManualProdiFinding(floatingInspectorState.manualProdiCheck)
        : null;
    const combined = [];
    if (manualFinding) {
      combined.push(manualFinding);
    }
    if (effKind === "transkrip" && Array.isArray(floatingInspectorState.biodataFindings)) {
      for (const f of floatingInspectorState.biodataFindings) {
        if (manualFinding && FLOATING_PRODI_FINDING_RE.test(String(f?.title || ""))) continue;
        combined.push(f);
      }
    }
    const docEntry = floatingInspectorState.docs[effKind];
    if (docEntry && Array.isArray(docEntry.findings)) {
      for (const f of docEntry.findings) {
        if (manualFinding && FLOATING_PRODI_FINDING_RE.test(String(f?.title || ""))) continue;
        combined.push(f);
      }
    }
    const seen = new Set();
    const deduped = [];
    for (const f of combined) {
      if (!f || typeof f !== "object") continue;
      const sev = String(f.severity || "INFO").toUpperCase();
      const title = String(f.title || "").trim();
      const detail = String(f.detail || "").trim();
      const tmsId = String(f.tms_id || f.tmsId || "").trim();
      if (!title && !detail) continue;
      const sig = `${sev}|${tmsId}|${title.toLowerCase()}|${detail.toLowerCase()}`;
      if (seen.has(sig)) continue;
      seen.add(sig);
      deduped.push({ severity: sev, title, detail, tms_id: tmsId });
    }
    return deduped;
  }

  function splitInspectorFindings(findings) {
    const groups = { tms: [], warn: [], ok: [] };
    for (const f of Array.isArray(findings) ? findings : []) {
      const sev = String(f?.severity || "INFO").toUpperCase();
      if (sev === "TMS") groups.tms.push(f);
      else if (sev === "WARN") groups.warn.push(f);
      else groups.ok.push(f);
    }
    return groups;
  }

  function getAvailableInspectorDocKinds() {
    const order = ["transkrip", "surat_lamaran", "akreditasi", "disabilitas", "oap"];
    const out = [];
    for (const k of order) {
      const hasDoc = Boolean(floatingInspectorState.docs[k]);
      const hasBio = k === "transkrip" && floatingInspectorState.biodataFindings.length > 0;
      if (hasDoc || hasBio) out.push(k);
    }
    return out;
  }

  function showFloatingInspectorToast(message, isWarn = false) {
    floatingInspectorState.toastText = String(message || "");
    floatingInspectorState.toastWarn = Boolean(isWarn);
    if (floatingInspectorState.toastTimer) {
      clearTimeout(floatingInspectorState.toastTimer);
      floatingInspectorState.toastTimer = null;
    }
    const toastEl = document.getElementById?.(FLOATING_INSPECTOR_ID)?.querySelector?.(".verdok-fi-toast");
    if (toastEl) {
      toastEl.textContent = floatingInspectorState.toastText;
      if (floatingInspectorState.toastWarn) toastEl.classList?.add?.("is-warn");
      else toastEl.classList?.remove?.("is-warn");
      toastEl.classList?.remove?.("is-hidden");
    }
    if (floatingInspectorState.toastText) {
      floatingInspectorState.toastTimer = setTimeout(() => {
        floatingInspectorState.toastText = "";
        floatingInspectorState.toastTimer = null;
        const el = document.getElementById?.(FLOATING_INSPECTOR_ID)?.querySelector?.(".verdok-fi-toast");
        if (el) el.classList?.add?.("is-hidden");
      }, 2400);
    }
  }

  function syncFloatingInspectorDockState() {
    const overlay = typeof document.getElementById === "function"
      ? document.getElementById(SLTA_SBS_OVERLAY_ID)
      : null;
    const card = typeof document.getElementById === "function"
      ? document.getElementById(FLOATING_INSPECTOR_ID)
      : null;
    const shouldDock = Boolean(
      overlay &&
      card &&
      !floatingInspectorState.dismissed &&
      !floatingInspectorState.minimized
    );
    if (card) {
      if (shouldDock) {
        card.classList?.add?.("is-sbs-docked");
      } else {
        card.classList?.remove?.("is-sbs-docked");
      }
    }
    if (overlay) {
      if (shouldDock) {
        overlay.classList?.add?.("has-inspector-dock");
      } else {
        overlay.classList?.remove?.("has-inspector-dock");
      }
      const toggleBtn = overlay.querySelector?.('[data-verdok-sbs-inspector="1"]');
      if (toggleBtn) {
        if (shouldDock) {
          toggleBtn.classList?.add?.("is-active");
          toggleBtn.textContent = "📋 Tutup Ringkasan";
        } else {
          toggleBtn.classList?.remove?.("is-active");
          toggleBtn.textContent = "📋 Ringkasan";
        }
      }
    }
    return shouldDock;
  }

  function removeFloatingInspector() {
    const existing = document.getElementById?.(FLOATING_INSPECTOR_ID);
    if (existing) existing.remove?.();
    syncFloatingInspectorDockState();
  }

  function resetFloatingInspector() {
    floatingInspectorState.applicantKey = "";
    floatingInspectorState.applicantNama = "";
    floatingInspectorState.applicantTglLahir = "";
    floatingInspectorState.applicantTglLahirIjazah = "";
    floatingInspectorState.jabatan = "";
    floatingInspectorState.jenisFormasi = "";
    floatingInspectorState.lokasiFormasi = "";
    floatingInspectorState.prodi = "";
    floatingInspectorState.perguruanTinggi = "";
    floatingInspectorState.ipk = "";
    floatingInspectorState.ipkOcrFound = "";
    floatingInspectorState.tglLulus = "";
    floatingInspectorState.tglLulusOcr = "";
    floatingInspectorState.tahunLulus = "";
    floatingInspectorState.akredRanges = [];
    floatingInspectorState.akredValidity = "";
    floatingInspectorState.akredGrades = [];
    floatingInspectorState.akredPtnMs = false;
    floatingInspectorState.akredSourceTag = "";
    floatingInspectorState.akredChecked = false;
    floatingInspectorState.akredLookupUsed = false;
    floatingInspectorState.akredLookupStatus = "";
    floatingInspectorState.akredLookupMs = false;
    floatingInspectorState.akredLookupSource = "";
    floatingInspectorState.akredLookupKodePt = "";
    floatingInspectorState.akredLookupMatchedPt = "";
    floatingInspectorState.akredLookupMatchedProdi = "";
    floatingInspectorState.akredLookupPtRows = [];
    floatingInspectorState.akredLookupProdiRows = [];
    floatingInspectorState.akredLookupLinks = [];
    floatingInspectorState.akredLookupBusy = false;
    floatingInspectorState.akredLookupError = "";
    floatingInspectorState.akredLookupAutoKey = "";
    floatingInspectorState.domS1Scraped = false;
    floatingInspectorState.prodiOcrFound = "";
    floatingInspectorState.prodiOcrChecked = false;
    floatingInspectorState.manualProdiInput = "";
    floatingInspectorState.manualProdiCheck = null;
    floatingInspectorState.manualProdiBusy = false;
    floatingInspectorState.manualProdiError = "";
    floatingInspectorState.jenjang = "";
    floatingInspectorState.formasi = "Umum";
    floatingInspectorState.verifInfo = null;
    floatingInspectorState.biodataFindings = [];
    floatingInspectorState.docs = {};
    floatingInspectorState.activeDocKind = "transkrip";
    floatingInspectorState.activeTab = "rincian";
    floatingInspectorState.searchQuery = "";
    floatingInspectorState.showAllTemplates = false;
    floatingInspectorState.collapsedGroups = { TMS: false, WARN: false, OK: true };
    floatingInspectorState.dismissed = false;
    if (floatingInspectorState.toastTimer) {
      clearTimeout(floatingInspectorState.toastTimer);
      floatingInspectorState.toastTimer = null;
    }
    if (begalanVerifRefreshTimer) {
      clearTimeout(begalanVerifRefreshTimer);
      begalanVerifRefreshTimer = null;
    }
    floatingInspectorState.toastText = "";
    clearFloatingInspectorRecheckState();
    removeFloatingInspector();
  }

  function clampFloatingInspectorPosition(el, left, top) {
    const vw = typeof window !== "undefined" && window.innerWidth ? window.innerWidth : 1280;
    const vh = typeof window !== "undefined" && window.innerHeight ? window.innerHeight : 800;
    const rect = typeof el?.getBoundingClientRect === "function" ? el.getBoundingClientRect() : { width: 368, height: 420 };
    const w = rect.width > 40 ? rect.width : 368;
    const maxLeft = Math.max(8, vw - w - 8);
    const maxTop = Math.max(8, vh - 48);
    return {
      left: Math.max(8, Math.min(maxLeft, Math.round(left))),
      top: Math.max(8, Math.min(maxTop, Math.round(top))),
    };
  }

  function applyFloatingInspectorPosition(el) {
    if (!el || !el.style) return;
    const saved = loadFloatingInspectorPos();
    if (saved) {
      const clamped = clampFloatingInspectorPosition(el, saved.left, saved.top);
      el.style.left = `${clamped.left}px`;
      el.style.top = `${clamped.top}px`;
      el.style.right = "auto";
    } else {
      el.style.top = "78px";
      el.style.right = "18px";
      el.style.left = "auto";
    }
  }

  function attachFloatingInspectorDrag(cardEl, headEl) {
    if (!cardEl || !headEl || typeof headEl.addEventListener !== "function") return;
    headEl.addEventListener("mousedown", (ev) => {
      if (ev.button !== 0) return;
      if (cardEl.classList?.contains?.("is-sbs-docked")) return;
      if (ev.target?.closest?.("button")) return;
      ev.preventDefault?.();
      const rect = typeof cardEl.getBoundingClientRect === "function"
        ? cardEl.getBoundingClientRect()
        : { left: 800, top: 78 };
      const offsetX = ev.clientX - rect.left;
      const offsetY = ev.clientY - rect.top;
      document.body?.classList?.add?.("verdok-fi-dragging");

      const onMove = (moveEv) => {
        const clamped = clampFloatingInspectorPosition(cardEl, moveEv.clientX - offsetX, moveEv.clientY - offsetY);
        cardEl.style.left = `${clamped.left}px`;
        cardEl.style.top = `${clamped.top}px`;
        cardEl.style.right = "auto";
        floatingInspectorState.pos = clamped;
      };
      const onUp = () => {
        document.body?.classList?.remove?.("verdok-fi-dragging");
        window.removeEventListener?.("mousemove", onMove);
        window.removeEventListener?.("mouseup", onUp);
        if (floatingInspectorState.pos) {
          saveFloatingInspectorPos(floatingInspectorState.pos);
        }
      };
      window.addEventListener?.("mousemove", onMove);
      window.addEventListener?.("mouseup", onUp);
    });
  }

  function setNativeInputValue(el, value) {
    const proto =
      el?.tagName === "INPUT"
        ? window.HTMLInputElement?.prototype || {}
        : window.HTMLTextAreaElement?.prototype || {};
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
    el.dispatchEvent?.(new Event("input", { bubbles: true }));
    el.dispatchEvent?.(new Event("change", { bubbles: true }));
  }

  function fillSupervisorCorrectionEl(ta, text, { append = true } = {}) {
    const incoming = String(text || "").trim();
    if (!ta || !incoming) return { ok: false, error: "Catatan kosong." };
    let nextValue = incoming;
    if (append) {
      const current = String(ta.value || "");
      const trimmedCurrent = current.replace(/\s+$/, "");
      if (trimmedCurrent && trimmedCurrent.includes(incoming)) {
        nextValue = trimmedCurrent;
      } else {
        nextValue = trimmedCurrent ? `${trimmedCurrent}\n${incoming}` : incoming;
      }
    }
    setNativeInputValue(ta, nextValue);
    ta.focus?.();
    return { ok: true, filled: true, appended: Boolean(append), value: nextValue };
  }

  async function writeTextToSupervisorCorrection(text, { append = true } = {}) {
    const clean = String(text || "").trim();
    if (!clean) return { ok: false, error: "Teks kosong." };

    let ta = findSupervisorCorrectionTextarea();
    let openedKoreksi = false;

    if (!ta) {
      const klikRes = triggerSupervisorKoreksi({ viaShortcut: false });
      if (!klikRes.ok) {
        const copied = await copyTextToClipboardSafe(clean);
        showFloatingInspectorToast(
          copied
            ? `⚠ ${klikRes.reason || "Tombol Koreksi tidak tersedia"} — teks disalin`
            : `⚠ ${klikRes.reason || "Tombol Koreksi tidak tersedia"}`,
          true
        );
        return { ok: false, openedKoreksi: false, copied, error: klikRes.reason || "Tombol Koreksi tidak tersedia." };
      }
      openedKoreksi = true;
      showFloatingInspectorToast("↩ Membuka form Catatan Koreksi...");
      ta = await waitForCondition(() => findSupervisorCorrectionTextarea(), 4000, 50);
    }

    if (!ta) {
      const copied = await copyTextToClipboardSafe(clean);
      showFloatingInspectorToast(
        copied
          ? "⚠ Form Catatan Koreksi belum muncul — teks disalin"
          : "⚠ Form Catatan Koreksi tidak ditemukan",
        true
      );
      return { ok: false, openedKoreksi, missing: true, copied, error: "Form Catatan Koreksi tidak ditemukan." };
    }

    const fillRes = fillSupervisorCorrectionEl(ta, clean, { append });
    showFloatingInspectorToast(
      openedKoreksi
        ? "✓ Koreksi dibuka & ditulis ke Catatan Koreksi (belum dikirim)"
        : "✓ Ditambahkan ke Catatan Koreksi (belum dikirim)"
    );
    return { ...fillRes, openedKoreksi };
  }


  async function handleFloatingAppendKeterangan(text) {
    const clean = String(text || "").trim();
    if (!clean) return { ok: false, error: "Teks kosong." };
    if (isSupervisorPageUrl()) {
      return await writeTextToSupervisorCorrection(clean, { append: true });
    }
    const res = fillTmsTextarea(clean, { append: true, scroll: false });
    if (res.ok) {
      showFloatingInspectorToast("✓ Ditambahkan ke Keterangan (belum disubmit)");
      return res;
    }
    const copied = await copyTextToClipboardSafe(clean);
    showFloatingInspectorToast(
      copied ? "⚠ Kotak Keterangan belum ada — teks disalin" : "⚠ Kotak Keterangan tidak ditemukan",
      true
    );
    return { ...res, copied };
  }

  async function handleFloatingCopyText(text) {
    const clean = String(text || "").trim();
    if (!clean) return false;
    const ok = await copyTextToClipboardSafe(clean);
    showFloatingInspectorToast(ok ? "✓ Tersalin ke clipboard!" : "⚠ Gagal menyalin teks", !ok);
    return ok;
  }

  function requestManualProdiCheck(payload) {
    return new Promise((resolve) => {
      let settled = false;
      const done = (val) => {
        if (settled) return;
        settled = true;
        resolve(val);
      };
      try {
        if (!chrome?.runtime?.sendMessage) {
          done({ ok: false, error: "Extension runtime tidak tersedia — silakan refresh tab." });
          return;
        }
        const maybePromise = chrome.runtime.sendMessage({ type: "CHECK_MANUAL_PRODI", ...payload }, (resp) => {
          const lastErr = chrome?.runtime?.lastError;
          if (lastErr) {
            done({ ok: false, error: lastErr.message || "Gagal menghubungi ekstensi (refresh tab F5)." });
            return;
          }
          done(resp || { ok: false, error: "Tidak ada respons dari ekstensi." });
        });
        if (maybePromise && typeof maybePromise.then === "function") {
          maybePromise.then(
            (resp) => done(resp || { ok: false, error: "Tidak ada respons dari ekstensi." }),
            (err) => done({ ok: false, error: String(err) })
          );
        }
      } catch (err) {
        done({ ok: false, error: String(err) });
      }
    });
  }

  function resolveFloatingInspectorJabatan() {
    let jab = String(floatingInspectorState.jabatan || "").trim();
    if (!jab && typeof extractPageData === "function") {
      try {
        const pd = extractPageData();
        if (pd?.jabatan) {
          jab = String(pd.jabatan).trim();
          floatingInspectorState.jabatan = jab;
        }
      } catch {
        // ignore DOM extraction errors
      }
    }
    return jab;
  }

  async function handleFloatingManualProdiCheck(rawInput) {
    const prodiText = String(rawInput ?? floatingInspectorState.manualProdiInput ?? "").trim();
    floatingInspectorState.manualProdiInput = prodiText;
    floatingInspectorState.manualProdiError = "";
    if (!prodiText) {
      floatingInspectorState.manualProdiCheck = null;
      renderFloatingInspector();
      return { ok: false, error: "Ketik nama Program Studi terlebih dahulu." };
    }
    const jabatan = resolveFloatingInspectorJabatan();
    if (!jabatan) {
      floatingInspectorState.manualProdiError = "Jabatan pelamar belum terbaca — klik Baca dari SSCASN dulu.";
      renderFloatingInspector();
      return { ok: false, error: floatingInspectorState.manualProdiError };
    }
    floatingInspectorState.manualProdiBusy = true;
    renderFloatingInspector();
    const resp = await requestManualProdiCheck({
      jabatan,
      prodi: prodiText,
      jenjang: floatingInspectorState.jenjang || "",
    });
    floatingInspectorState.manualProdiBusy = false;
    if (!resp?.ok || !resp?.result) {
      floatingInspectorState.manualProdiError = resp?.error || "Gagal mengecek Prodi.";
      renderFloatingInspector();
      return { ok: false, error: floatingInspectorState.manualProdiError };
    }
    floatingInspectorState.jabatan = resp.jabatan || jabatan;
    floatingInspectorState.manualProdiCheck = {
      prodi: prodiText,
      jabatan: resp.jabatan || jabatan,
      jenjang: resp.jenjang || floatingInspectorState.jenjang || "S-1",
      ...resp.result,
    };
    const sev = String(resp.result.severity || "").toUpperCase();
    if (sev === "TMS") floatingInspectorState.collapsedGroups.TMS = false;
    else if (sev === "WARN") floatingInspectorState.collapsedGroups.WARN = false;
    renderFloatingInspector();
    showFloatingInspectorToast(
      sev === "MS"
        ? `✅ Prodi "${prodiText}" MS untuk ${floatingInspectorState.jabatan}`
        : sev === "TMS"
          ? `⛔ Prodi "${prodiText}" TMS (${resp.result.tms_id || "3m"})`
          : `⚠️ Prodi "${prodiText}" perlu cek Kompulir`,
      sev !== "MS"
    );
    return { ok: true, result: resp.result };
  }

  function requestBanptDatesLookup(payload) {
    return new Promise((resolve) => {
      let settled = false;
      const done = (val) => {
        if (settled) return;
        settled = true;
        resolve(val);
      };
      try {
        if (!chrome?.runtime?.sendMessage) {
          done({ ok: false, error: "Extension runtime tidak tersedia." });
          return;
        }
        const maybePromise = chrome.runtime.sendMessage({ type: "LOOKUP_BANPT_DATES", ...payload }, (resp) => {
          const lastErr = chrome?.runtime?.lastError;
          if (lastErr) {
            done({ ok: false, error: lastErr.message || "Gagal menghubungi server lokal." });
            return;
          }
          done(resp || { ok: false, error: "Tidak ada respons BAN-PT." });
        });
        if (maybePromise && typeof maybePromise.then === "function") {
          maybePromise.then(
            (resp) => done(resp || { ok: false, error: "Tidak ada respons BAN-PT." }),
            (err) => done({ ok: false, error: String(err) })
          );
        }
      } catch (err) {
        done({ ok: false, error: String(err) });
      }
    });
  }

  function buildBanptAutoKey(applicantKey, info) {
    const pt = String(info?.perguruanTinggi || "").trim().toLowerCase();
    if (!pt) return "";
    const prodi = String(info?.prodi || "").trim().toLowerCase();
    const grad = String(info?.tglLulus || info?.tglLulusOcr || info?.tahunLulus || "").trim();
    return `${String(applicantKey || "").trim()}|${pt}|${prodi}|${grad}`;
  }

  async function handleFloatingBanptCheck(autoKeyOverride = "") {
    const info = resolveFloatingInspectorApplicantInfo();
    const ptName = String(info.perguruanTinggi || "").trim();
    if (!ptName) return;
    const reqKey = String(floatingInspectorState.applicantKey || "").trim();
    const reqAutoKey = autoKeyOverride || buildBanptAutoKey(reqKey, info);
    floatingInspectorState.akredLookupAutoKey = reqAutoKey;
    floatingInspectorState.akredLookupBusy = true;
    floatingInspectorState.akredLookupError = "";
    renderFloatingInspector();
    const resp = await requestBanptDatesLookup({
      perguruanTinggi: ptName,
      prodi: String(info.prodi || "").trim(),
      tglLulus: String(info.tglLulus || "").trim(),
      tahunLulus: String(info.tahunLulus || "").trim(),
    });
    if (
      (reqKey && floatingInspectorState.applicantKey && floatingInspectorState.applicantKey !== reqKey) ||
      floatingInspectorState.akredLookupAutoKey !== reqAutoKey
    ) {
      return;
    }
    if (floatingInspectorState.akredLookupUsed) {
      floatingInspectorState.akredLookupBusy = false;
      return;
    }
    floatingInspectorState.akredLookupBusy = false;
    if (!resp?.ok || !resp?.lookup) {
      floatingInspectorState.akredLookupError = resp?.error || "Gagal cek BAN-PT.";
      renderFloatingInspector();
      return;
    }
    const lk = resp.lookup;
    floatingInspectorState.akredLookupUsed = true;
    floatingInspectorState.akredLookupStatus = String(lk.status || "").trim();
    floatingInspectorState.akredLookupMs = lk.status === "verified_ms" || lk.status === "verified_ptn";
    floatingInspectorState.akredLookupSource = String(lk.source || "BAN-PT Bianglala").trim();
    floatingInspectorState.akredLookupKodePt = String(lk.kode_pt || "").trim();
    floatingInspectorState.akredLookupMatchedPt = String(lk.matched_pt || "").trim();
    floatingInspectorState.akredLookupMatchedProdi = String(lk.matched_prodi || "").trim();
    floatingInspectorState.akredLookupPtRows = Array.isArray(lk.pt_rows) ? lk.pt_rows : [];
    floatingInspectorState.akredLookupProdiRows = Array.isArray(lk.prodi_rows) ? lk.prodi_rows : [];
    floatingInspectorState.akredLookupLinks = Array.isArray(lk.links) ? lk.links : [];
    floatingInspectorState.akredLookupError = "";
    renderFloatingInspector();
  }

  function maybeAutoTriggerBanptCheck(applicantInfo) {
    if (!applicantInfo?.isS1 || !applicantInfo?.perguruanTinggi) return;
    if (floatingInspectorState.akredLookupUsed || floatingInspectorState.akredLookupBusy) return;
    const autoKey = buildBanptAutoKey(floatingInspectorState.applicantKey, applicantInfo);
    if (!autoKey || floatingInspectorState.akredLookupAutoKey === autoKey) return;
    floatingInspectorState.akredLookupAutoKey = autoKey;
    floatingInspectorState.akredLookupBusy = true;
    setTimeout(() => {
      if (floatingInspectorState.akredLookupAutoKey !== autoKey) return;
      if (floatingInspectorState.akredLookupUsed) {
        floatingInspectorState.akredLookupBusy = false;
        return;
      }
      void handleFloatingBanptCheck(autoKey);
    }, 0);
  }

  const FLOATING_RECHECK_TIMEOUT_MS = 90000;

  function syncFloatingInspectorRecheckButton() {
    const btn = document
      .getElementById?.(FLOATING_INSPECTOR_ID)
      ?.querySelector?.('[data-verdok-fi-action="recheck"]');
    if (!btn) return;
    const busy = Boolean(floatingInspectorState.recheckBusy);
    btn.disabled = busy;
    btn.className = `verdok-fi-recheck-btn${busy ? " is-busy" : ""}`;
    btn.textContent = busy ? "⟳ Cek..." : "↻ Cek Ulang";
  }

  function clearFloatingInspectorRecheckState() {
    if (floatingInspectorState.recheckTimer) {
      clearTimeout(floatingInspectorState.recheckTimer);
      floatingInspectorState.recheckTimer = null;
    }
    floatingInspectorState.recheckBusy = false;
  }

  function triggerFloatingInspectorRecheck({ viaShortcut = false } = {}) {
    const keyLabel = formatShortcutKeyLabel(actionShortcuts.recheck);
    const keySuffix = viaShortcut && keyLabel ? ` (${keyLabel})` : "";
    if (floatingInspectorState.recheckBusy) {
      if (viaShortcut) {
        showFloatingInspectorToast(`⟳ Cek ulang sedang berjalan...${keySuffix}`, true);
        if (isSltaSbsOverlayVisible()) {
          showSbsToast(`⟳ Cek ulang sedang berjalan...${keySuffix}`, "warn");
        }
      }
      return;
    }
    const prevKey = floatingInspectorState.applicantKey || "";
    floatingInspectorState.recheckBusy = true;
    if (floatingInspectorState.recheckTimer) {
      clearTimeout(floatingInspectorState.recheckTimer);
    }
    floatingInspectorState.recheckTimer = setTimeout(() => {
      if (!floatingInspectorState.recheckBusy) return;
      floatingInspectorState.recheckBusy = false;
      floatingInspectorState.recheckTimer = null;
      syncFloatingInspectorRecheckButton();
      showFloatingInspectorToast(`Timeout cek ulang — silakan coba lagi.${keySuffix}`, true);
      if (isSltaSbsOverlayVisible()) {
        showSbsToast(`⚠ Timeout cek ulang — silakan coba lagi.${keySuffix}`, "warn");
      }
    }, FLOATING_RECHECK_TIMEOUT_MS);
    syncFloatingInspectorRecheckButton();
    if (viaShortcut) {
      showFloatingInspectorToast(`⟳ Memulai cek ulang...${keySuffix}`);
      if (isSltaSbsOverlayVisible()) {
        showSbsToast(`⟳ Memulai cek ulang...${keySuffix}`, "info");
      }
    }

    const modeHint = floatingInspectorState.jenjang
      ? (isS1FloatingInspector() ? "s1" : "slta")
      : "";
    const payload = {
      type: "VERDOK_TRIGGER_QUICK_RECHECK",
      applicantKey: prevKey,
      jenjang: floatingInspectorState.jenjang || "",
      modeHint,
      ...(isSupervisorPageUrl() ? { isSupervisor: true } : {}),
    };

    let settled = false;
    const finish = (resp, errMsg = "") => {
      if (settled) return;
      settled = true;
      if (prevKey && floatingInspectorState.applicantKey && floatingInspectorState.applicantKey !== prevKey) return;
      clearFloatingInspectorRecheckState();
      syncFloatingInspectorRecheckButton();
      if (errMsg) {
        showFloatingInspectorToast(`${errMsg}${keySuffix}`, true);
        if (isSltaSbsOverlayVisible()) {
          showSbsToast(`⚠ ${errMsg}${keySuffix}`, "warn");
        }
        return;
      }
      if (!resp?.ok) {
        const msg = resp?.reason === "busy"
          ? "Cek sedang berjalan, tunggu sebentar..."
          : (resp?.error || "Gagal menjalankan cek ulang.");
        showFloatingInspectorToast(`${msg}${keySuffix}`, true);
        if (isSltaSbsOverlayVisible()) {
          showSbsToast(`⚠ ${msg}${keySuffix}`, "warn");
        }
        return;
      }
      showFloatingInspectorToast(`✓ Cek & arsir ulang selesai.${keySuffix}`);
      if (isSltaSbsOverlayVisible()) {
        showSbsToast(`✓ Cek & arsir ulang selesai.${keySuffix}`, "success");
      }
    };

    try {
      if (!chrome?.runtime?.sendMessage) {
        finish(null, "Extension runtime tidak tersedia — silakan refresh tab.");
        return;
      }
      const maybePromise = chrome.runtime.sendMessage(payload, (resp) => {
        const lastErr = chrome?.runtime?.lastError;
        if (lastErr) {
          finish(null, "Buka panel samping VerDok untuk cek ulang.");
          return;
        }
        finish(resp || { ok: false, error: "Tidak ada respons dari panel samping." });
      });
      if (maybePromise && typeof maybePromise.then === "function") {
        maybePromise.then(
          (resp) => finish(resp || { ok: false, error: "Tidak ada respons dari panel samping." }),
          () => finish(null, "Buka panel samping VerDok untuk cek ulang.")
        );
      }
    } catch {
      finish(null, "Gagal menghubungi panel samping VerDok.");
    }
  }

  function resolveFloatingInspectorVerifikatorInfo() {
    let status = String(floatingInspectorState.verifikatorStatus || "").trim().toUpperCase();
    let nama = String(floatingInspectorState.verifikatorNama || "").trim();
    let waktu = String(floatingInspectorState.verifikatorWaktu || "").trim();
    let alasan = String(floatingInspectorState.verifikatorAlasan || "").trim();
    let docReasons = Array.isArray(floatingInspectorState.verifikatorDocReasons)
      ? floatingInspectorState.verifikatorDocReasons.map((r) => String(r || "").trim()).filter(Boolean)
      : [];
    let alasanSupervisi = String(floatingInspectorState.alasanSupervisi || "").trim();

    const needDomFallback =
      isSupervisorPageUrl() &&
      (!status || !nama || (status === "TMS" && !alasan && docReasons.length === 0));
    if (needDomFallback) {
      try {
        const domDecision = extractVerifikatorDecisionFromDom();
        if (!status && domDecision.status) {
          status = domDecision.status;
          floatingInspectorState.verifikatorStatus = status;
        }
        if (!nama && domDecision.nama) {
          nama = domDecision.nama;
          floatingInspectorState.verifikatorNama = nama;
        }
        if (!waktu && domDecision.waktu) {
          waktu = domDecision.waktu;
          floatingInspectorState.verifikatorWaktu = waktu;
        }
        if (!alasan && domDecision.alasan) {
          alasan = domDecision.alasan;
          floatingInspectorState.verifikatorAlasan = alasan;
        }
        if (docReasons.length === 0 && Array.isArray(domDecision.docReasons) && domDecision.docReasons.length > 0) {
          docReasons = domDecision.docReasons.slice();
          floatingInspectorState.verifikatorDocReasons = docReasons.slice();
        }
        if (!alasanSupervisi && domDecision.alasanSupervisi) {
          alasanSupervisi = domDecision.alasanSupervisi;
          floatingInspectorState.alasanSupervisi = alasanSupervisi;
        }
      } catch {
        // ignore DOM extraction errors in minimal/test environments
      }
    }

    const normAlasan = alasan.toLowerCase();
    const uniqueDocReasons = docReasons.filter((r) => {
      const rl = r.toLowerCase();
      if (!rl) return false;
      if (normAlasan && normAlasan.includes(rl)) return false;
      return true;
    });

    return {
      status,
      nama,
      waktu,
      alasan,
      docReasons: uniqueDocReasons,
      alasanSupervisi,
      hasDecision: Boolean(status || nama || alasan || uniqueDocReasons.length > 0 || alasanSupervisi),
    };
  }


  function renderFloatingInspector() {
    if (!document.body || typeof document.createElement !== "function") return;
    if (!isDetailPageUrl()) {
      removeFloatingInspector();
      return;
    }
    const availableKinds = getAvailableInspectorDocKinds();
    const verifInfo = resolveFloatingInspectorVerifikatorInfo();
    const hasAnyContent =
      availableKinds.length > 0 ||
      floatingInspectorState.tmsTemplates.length > 0 ||
      verifInfo.hasDecision;
    if (floatingInspectorState.dismissed || !hasAnyContent) {
      removeFloatingInspector();
      return;
    }
    if (availableKinds.length > 0 && !availableKinds.includes(floatingInspectorState.activeDocKind)) {
      floatingInspectorState.activeDocKind = availableKinds[0];
    }

    injectStyles();
    let card = document.getElementById?.(FLOATING_INSPECTOR_ID);
    const isNew = !card;
    if (!card) {
      card = document.createElement("div");
      card.id = FLOATING_INSPECTOR_ID;
      document.body.appendChild(card);
    }

    card.className = floatingInspectorState.minimized ? "is-minimized" : "";
    card.innerHTML = "";

    const activeKind = floatingInspectorState.activeDocKind;
    const activeLabel = getInspectorDocLabel(activeKind, floatingInspectorState.jenjang);
    const findings = getCombinedFindingsForDoc(activeKind);
    const grouped = splitInspectorFindings(findings);

    // Header (always draggable)
    const head = document.createElement("div");
    head.className = "verdok-fi-head";

    const titleWrap = document.createElement("div");
    titleWrap.className = "verdok-fi-title-wrap";
    const grip = document.createElement("span");
    grip.className = "verdok-fi-grip";
    grip.textContent = "⋮⋮";
    const title = document.createElement("span");
    title.className = "verdok-fi-title";
    if (floatingInspectorState.minimized) {
      const badgeParts = [];
      if (grouped.tms.length > 0) badgeParts.push(`TMS: ${grouped.tms.length}`);
      if (grouped.warn.length > 0) badgeParts.push(`Warn: ${grouped.warn.length}`);
      title.textContent = `📋 ${activeLabel}${badgeParts.length ? ` (${badgeParts.join(" · ")})` : ""}`;
    } else {
      title.textContent = `📋 Rincian: ${activeLabel}`;
    }
    titleWrap.appendChild(grip);
    titleWrap.appendChild(title);

    const headBtns = document.createElement("div");
    headBtns.className = "verdok-fi-head-btns";

    const minBtn = document.createElement("button");
    minBtn.type = "button";
    minBtn.className = "verdok-fi-icon-btn";
    minBtn.setAttribute("data-verdok-fi-action", "toggle-minimize");
    minBtn.title = floatingInspectorState.minimized ? "Perbesar panel" : "Perkecil panel";
    minBtn.textContent = floatingInspectorState.minimized ? "+" : "—";
    minBtn.addEventListener("click", (ev) => {
      ev?.stopPropagation?.();
      floatingInspectorState.minimized = !floatingInspectorState.minimized;
      renderFloatingInspector();
    });

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "verdok-fi-icon-btn";
    closeBtn.setAttribute("data-verdok-fi-action", "close");
    closeBtn.title = "Tutup sementara (buka lagi dari tombol Rincian di atas PDF)";
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", (ev) => {
      ev?.stopPropagation?.();
      floatingInspectorState.dismissed = true;
      removeFloatingInspector();
    });

    headBtns.appendChild(minBtn);
    headBtns.appendChild(closeBtn);
    head.appendChild(titleWrap);
    head.appendChild(headBtns);
    card.appendChild(head);
    attachFloatingInspectorDrag(card, head);

    if (floatingInspectorState.minimized) {
      card.classList?.remove?.("is-sbs-docked");
      applyFloatingInspectorPosition(card);
      syncFloatingInspectorDockState();
      return;
    }

    // Core applicant identity strip (Nama & Tanggal Lahir + complete S-1 details)
    const applicantInfo = resolveFloatingInspectorApplicantInfo();
    const hasS1Extra = Boolean(
      applicantInfo.isS1 &&
        (applicantInfo.jabatan ||
          applicantInfo.formasiLabel ||
          applicantInfo.lokasiFormasi ||
          applicantInfo.prodi ||
          applicantInfo.prodiOcrFound ||
          applicantInfo.perguruanTinggi ||
          applicantInfo.ipkDisplay ||
          applicantInfo.ipkOcrDisplay ||
          applicantInfo.tglLulusDisplay ||
          applicantInfo.akredRangeLabels.length > 0 ||
          applicantInfo.akredPtnMs ||
          applicantInfo.akredChecked)
    );
    const hasVerifInfo = Boolean(applicantInfo.verifInfo?.is_selesai);
    const offloadedToSbs = isSltaSbsOverlayVisible() && isSupervisorPageUrl();
    if (applicantInfo.nama || applicantInfo.tglLahirDisplay || hasS1Extra || (hasVerifInfo && !offloadedToSbs)) {
      const appBar = document.createElement("div");
      appBar.className = "verdok-fi-applicant";
      appBar.setAttribute("data-verdok-fi-applicant", "true");

      const appendRow = (labelText, fieldName, buildValue) => {
        const lbl = document.createElement("span");
        lbl.className = "verdok-fi-applicant-label";
        lbl.textContent = labelText;
        const val = document.createElement("span");
        val.className = fieldName === "nama" || fieldName === "tgl_lahir"
          ? "verdok-fi-applicant-value"
          : "verdok-fi-applicant-val-sub";
        if (fieldName) val.setAttribute("data-verdok-fi-applicant-field", fieldName);
        buildValue(val);
        appBar.appendChild(lbl);
        appBar.appendChild(val);
      };

      appendRow("Nama", "nama", (el) => {
        el.textContent = applicantInfo.nama || "-";
      });
      const recheckBtn = document.createElement("button");
      recheckBtn.type = "button";
      const isRechecking = Boolean(floatingInspectorState.recheckBusy);
      recheckBtn.className = `verdok-fi-recheck-btn${isRechecking ? " is-busy" : ""}`;
      recheckBtn.setAttribute("data-verdok-fi-action", "recheck");
      recheckBtn.disabled = isRechecking;
      const recheckKeyLbl = formatShortcutKeyLabel(actionShortcuts.recheck);
      recheckBtn.title = recheckKeyLbl
        ? `Cek ulang & arsir ulang dokumen peserta ini (Mode Cepat • Shortcut: ${recheckKeyLbl})`
        : "Cek ulang & arsir ulang dokumen peserta ini (Mode Cepat)";
      recheckBtn.textContent = isRechecking ? "⟳ Cek..." : "↻ Cek Ulang";
      recheckBtn.addEventListener("click", (ev) => {
        ev?.stopPropagation?.();
        triggerFloatingInspectorRecheck();
      });
      appBar.appendChild(recheckBtn);
      appendRow("Tgl Lahir", "tgl_lahir", (el) => {
        el.textContent = applicantInfo.tglLahirDisplay || "-";
        if (applicantInfo.tglLahirIjazahDiffDisplay) {
          const diffBadge = document.createElement("span");
          diffBadge.className = "verdok-fi-applicant-diff";
          diffBadge.textContent = `Ijazah: ${applicantInfo.tglLahirIjazahDiffDisplay}`;
          el.appendChild(diffBadge);
        }
      });

      if (hasVerifInfo && !offloadedToSbs) {
        const vi = applicantInfo.verifInfo;
        const statusUp = normalizeVerifHasil(vi.hasil);
        const toneCls = statusUp === "TMS" ? " is-tms" : statusUp === "MS" ? " is-ms" : "";
        const begalanBox = document.createElement("div");
        begalanBox.className = `verdok-fi-begalan${toneCls}`;
        begalanBox.setAttribute("data-verdok-fi-applicant-field", "begalan_info");
        const textSpan = document.createElement("span");
        textSpan.className = "verdok-fi-begalan-text";
        if (vi.oleh || vi.waktu) {
          const parts = ["Begalan dari"];
          if (vi.oleh) parts.push(vi.oleh);
          if (vi.waktu) parts.push(vi.waktu);
          textSpan.textContent = parts.join(" ");
        } else {
          textSpan.textContent = `Begalan dari (${vi.status_badge || "SELESAI"})`;
        }
        begalanBox.appendChild(textSpan);
        if (statusUp) {
          const statusChip = document.createElement("span");
          statusChip.className = `verdok-fi-begalan-status${toneCls}`;
          statusChip.setAttribute("data-verdok-fi-applicant-field", "begalan_status");
          statusChip.textContent = statusUp;
          begalanBox.appendChild(statusChip);
        }
        appBar.appendChild(begalanBox);
      }

      if (applicantInfo.isS1) {
        const sep = document.createElement("div");
        sep.className = "verdok-fi-applicant-sep";
        sep.setAttribute("data-verdok-fi-applicant-s1", "true");
        appBar.appendChild(sep);

        appendRow("Formasi", "formasi", (el) => {
          el.classList?.add?.("verdok-fi-applicant-inline");
          const jabSpan = document.createElement("span");
          jabSpan.textContent = applicantInfo.jabatan || "-";
          el.appendChild(jabSpan);
          if (applicantInfo.formasiLabel) {
            const chip = document.createElement("span");
            const flLow = applicantInfo.formasiLabel.toLowerCase();
            const chipTone = /cum\s*laude|terbaik/.test(flLow)
              ? " is-cumlaude"
              : /disabilitas/.test(flLow)
                ? " is-disabilitas"
                : /papua|\boap\b/.test(flLow)
                  ? " is-oap"
                  : "";
            chip.className = `verdok-fi-applicant-chip${chipTone}`;
            chip.setAttribute("data-verdok-fi-applicant-field", "jenis_formasi");
            chip.textContent = applicantInfo.formasiLabel;
            el.appendChild(chip);
          }
        });

        if (applicantInfo.lokasiFormasi) {
          appendRow("Lokasi", "lokasi_formasi", (el) => {
            el.textContent = applicantInfo.lokasiFormasi;
          });
        }

        appendRow("Jurusan", "prodi", (el) => {
          el.classList?.add?.("verdok-fi-applicant-inline");
          const prodiSpan = document.createElement("span");
          prodiSpan.textContent = applicantInfo.prodi || "-";
          el.appendChild(prodiSpan);
          if (applicantInfo.prodiOcrDiff && applicantInfo.prodiOcrFound) {
            const diffBadge = document.createElement("span");
            diffBadge.className = "verdok-fi-applicant-diff";
            diffBadge.setAttribute("data-verdok-fi-applicant-field", "prodi_ocr");
            diffBadge.textContent = `OCR: ${applicantInfo.prodiOcrFound}`;
            el.appendChild(diffBadge);
          }
        });

        if (applicantInfo.perguruanTinggi) {
          appendRow("Kampus", "perguruan_tinggi", (el) => {
            el.textContent = applicantInfo.perguruanTinggi;
          });
        }

        appendRow("IPK", "ipk", (el) => {
          el.classList?.add?.("verdok-fi-applicant-inline");
          const ipkBadge = document.createElement("span");
          ipkBadge.className = `verdok-fi-applicant-ipk${
            applicantInfo.ipkStatus === "ms"
              ? " is-ms"
              : applicantInfo.ipkStatus === "tms"
                ? " is-tms"
                : ""
          }`;
          ipkBadge.textContent = applicantInfo.ipkDisplay || "-";
          el.appendChild(ipkBadge);
          if (applicantInfo.ipkOcrDiff && applicantInfo.ipkOcrDisplay) {
            const diffBadge = document.createElement("span");
            diffBadge.className = "verdok-fi-applicant-diff";
            diffBadge.setAttribute("data-verdok-fi-applicant-field", "ipk_ocr");
            diffBadge.textContent = `OCR: ${applicantInfo.ipkOcrDisplay}`;
            el.appendChild(diffBadge);
          }
        });

        appendRow("Tgl Lulus", "tgl_lulus", (el) => {
          el.classList?.add?.("verdok-fi-applicant-inline");
          const lulusSpan = document.createElement("span");
          lulusSpan.textContent = applicantInfo.tglLulusDisplay || "-";
          el.appendChild(lulusSpan);
          if (applicantInfo.tglLulusFromOcr) {
            const ocrTag = document.createElement("span");
            ocrTag.className = "verdok-fi-applicant-meta-note";
            ocrTag.setAttribute("data-verdok-fi-applicant-field", "tgl_lulus_src");
            ocrTag.textContent = "(OCR)";
            el.appendChild(ocrTag);
          } else if (applicantInfo.tglLulusOcrDiff && applicantInfo.tglLulusOcrDiffDisplay) {
            const diffBadge = document.createElement("span");
            diffBadge.className = "verdok-fi-applicant-diff";
            diffBadge.setAttribute("data-verdok-fi-applicant-field", "tgl_lulus_ocr");
            diffBadge.textContent = `OCR: ${applicantInfo.tglLulusOcrDiffDisplay}`;
            el.appendChild(diffBadge);
          }
        });

        appendRow("Akreditasi", "akreditasi", (el) => {
          el.classList?.add?.("verdok-fi-applicant-inline");
          const toneCls =
            applicantInfo.akredTone === "ms"
              ? " is-ms"
              : applicantInfo.akredTone === "tms"
                ? " is-tms"
                : applicantInfo.akredTone === "warn"
                  ? " is-warn"
                  : "";
          if (applicantInfo.akredRangeLabels.length > 0) {
            for (const rLbl of applicantInfo.akredRangeLabels) {
              const rBadge = document.createElement("span");
              rBadge.className = `verdok-fi-applicant-range${toneCls}`;
              rBadge.setAttribute("data-verdok-fi-applicant-field", "akred_range");
              rBadge.textContent = rLbl;
              el.appendChild(rBadge);
            }
            if (applicantInfo.akredMoreCount > 0) {
              const moreSpan = document.createElement("span");
              moreSpan.className = "verdok-fi-applicant-meta-note";
              moreSpan.textContent = `+${applicantInfo.akredMoreCount}`;
              el.appendChild(moreSpan);
            }
          } else if (applicantInfo.akredPtnMs) {
            const ptnBadge = document.createElement("span");
            ptnBadge.className = "verdok-fi-applicant-range is-ms";
            ptnBadge.setAttribute("data-verdok-fi-applicant-field", "akred_range");
            ptnBadge.textContent = "PTN (MS Otomatis)";
            el.appendChild(ptnBadge);
          } else {
            const emptySpan = document.createElement("span");
            emptySpan.className = "verdok-fi-applicant-meta-note";
            emptySpan.textContent = applicantInfo.akredChecked ? "- (belum terbaca)" : "-";
            el.appendChild(emptySpan);
          }
          const noteParts = [];
          if (applicantInfo.akredGrades.length > 0) noteParts.push(applicantInfo.akredGrades.slice(0, 2).join("/"));
          if (applicantInfo.akredSourceTag) noteParts.push(applicantInfo.akredSourceTag);
          if (noteParts.length > 0) {
            const metaNote = document.createElement("span");
            metaNote.className = "verdok-fi-applicant-meta-note";
            metaNote.setAttribute("data-verdok-fi-applicant-field", "akred_meta");
            metaNote.textContent = noteParts.join(" · ");
            el.appendChild(metaNote);
          }
        });

        if (applicantInfo.banpt?.used || applicantInfo.perguruanTinggi) {
          maybeAutoTriggerBanptCheck(applicantInfo);
          appendRow("BAN-PT", "banpt", (el) => {
            el.classList?.add?.("verdok-fi-banpt-stack");
            const bp = applicantInfo.banpt;
            if (bp?.used) {
              if (bp.verdict || bp.url) {
                const head = document.createElement("div");
                head.className = "verdok-fi-banpt-head";
                if (bp.verdict) {
                  const vBadge = document.createElement("span");
                  vBadge.className = `verdok-fi-banpt-verdict${bp.tone ? ` is-${bp.tone}` : ""}`;
                  vBadge.setAttribute("data-verdok-fi-applicant-field", "banpt_verdict");
                  vBadge.textContent = bp.verdict;
                  head.appendChild(vBadge);
                }
                if (bp.url) {
                  const link = document.createElement("a");
                  link.className = "verdok-fi-banpt-link";
                  link.setAttribute("data-verdok-fi-applicant-field", "banpt_link");
                  link.href = bp.url;
                  link.target = "_blank";
                  link.rel = "noopener noreferrer";
                  link.title = `Buka ${bp.linkLabel || "BAN-PT"}`;
                  link.textContent = "BAN-PT ↗";
                  head.appendChild(link);
                }
                el.appendChild(head);
              }
              for (const item of bp.items) {
                const entry = document.createElement("div");
                entry.className = "verdok-fi-banpt-entry";
                entry.setAttribute(
                  "data-verdok-fi-applicant-field",
                  item.scope === "PT" ? "banpt_pt" : "banpt_prodi"
                );

                const tag = document.createElement("span");
                tag.className = "verdok-fi-banpt-tag";
                tag.textContent = item.scope;
                entry.appendChild(tag);

                const body = document.createElement("div");
                body.className = "verdok-fi-banpt-entry-body";

                if (item.name) {
                  const nameSpan = document.createElement("span");
                  nameSpan.className = `verdok-fi-banpt-name${item.matched ? "" : " is-muted"}`;
                  nameSpan.setAttribute(
                    "data-verdok-fi-applicant-field",
                    item.scope === "PT" ? "banpt_pt_name" : "banpt_prodi_name"
                  );
                  if (item.rawTitle) nameSpan.title = item.rawTitle;
                  nameSpan.textContent = item.name;
                  body.appendChild(nameSpan);

                  if (item.code) {
                    const codeSpan = document.createElement("span");
                    codeSpan.className = "verdok-fi-banpt-code";
                    codeSpan.setAttribute(
                      "data-verdok-fi-applicant-field",
                      item.scope === "PT" ? "banpt_pt_code" : "banpt_prodi_code"
                    );
                    codeSpan.textContent = `(${item.code})`;
                    body.appendChild(codeSpan);
                  }
                }

                if (item.label) {
                  const rBadge = document.createElement("span");
                  rBadge.className = `verdok-fi-applicant-range${item.tone ? ` is-${item.tone}` : ""}`;
                  rBadge.setAttribute("data-verdok-fi-applicant-field", "banpt_range");
                  rBadge.textContent = item.label;
                  body.appendChild(rBadge);
                } else if (item.missingNote) {
                  const noteSpan = document.createElement("span");
                  noteSpan.className = "verdok-fi-banpt-note";
                  noteSpan.textContent = `— ${item.missingNote}`;
                  body.appendChild(noteSpan);
                }

                entry.appendChild(body);
                el.appendChild(entry);
              }
            } else if (floatingInspectorState.akredLookupBusy) {
              const loadingSpan = document.createElement("span");
              loadingSpan.className = "verdok-fi-applicant-meta-note";
              loadingSpan.setAttribute("data-verdok-fi-applicant-field", "banpt_status");
              loadingSpan.textContent = "Mengecek BAN-PT…";
              el.appendChild(loadingSpan);
              const qParts = [applicantInfo.perguruanTinggi, applicantInfo.prodi].filter(Boolean);
              if (qParts.length > 0) {
                const qSpan = document.createElement("span");
                qSpan.className = "verdok-fi-banpt-query";
                qSpan.setAttribute("data-verdok-fi-applicant-field", "banpt_query");
                qSpan.textContent = `Dicari: ${qParts.join(" · ")}`;
                el.appendChild(qSpan);
              }
            } else if (floatingInspectorState.akredLookupError) {
              const errSpan = document.createElement("span");
              errSpan.className = "verdok-fi-banpt-verdict is-warn";
              errSpan.setAttribute("data-verdok-fi-applicant-field", "banpt_status");
              errSpan.textContent = floatingInspectorState.akredLookupError;
              el.appendChild(errSpan);
            }
          });
        }
      }

      card.appendChild(appBar);
    }

    // Verifikator decision banner (MS/TMS status, verifier name, and clear TMS message)
    // In Mode 2 PDF on Supervisi pages, verifier name/status sits in the footer pill
    // and TMS reason / Catatan Supervisi moves to the wide strip below the 2 PDFs.
    if (verifInfo.hasDecision && !offloadedToSbs) {
      const verifBox = document.createElement("div");
      const toneCls =
        verifInfo.status === "MS"
          ? " is-ms"
          : verifInfo.status === "TMS"
            ? " is-tms"
            : "";
      verifBox.className = `verdok-fi-verif${toneCls}`;
      verifBox.setAttribute("data-verdok-fi-verif", "true");
      if (verifInfo.status) {
        verifBox.setAttribute("data-verdok-fi-verif-status", verifInfo.status);
      }

      const vHead = document.createElement("div");
      vHead.className = "verdok-fi-verif-head";
      const statusRow = document.createElement("div");
      statusRow.className = "verdok-fi-verif-status-row";

      const badge = document.createElement("span");
      badge.className = "verdok-fi-verif-badge";
      badge.setAttribute("data-verdok-fi-verif-field", "status");
      badge.textContent =
        verifInfo.status === "MS"
          ? "✓ MS"
          : verifInfo.status === "TMS"
            ? "⚠ TMS"
            : "• BELUM TERDETEKSI";
      statusRow.appendChild(badge);

      const vTitle = document.createElement("span");
      vTitle.className = "verdok-fi-verif-title";
      vTitle.textContent = "Keputusan Verifikator";
      statusRow.appendChild(vTitle);
      vHead.appendChild(statusRow);
      verifBox.appendChild(vHead);

      if (verifInfo.nama || verifInfo.waktu) {
        const actor = document.createElement("div");
        actor.className = "verdok-fi-verif-actor";
        actor.setAttribute("data-verdok-fi-verif-field", "actor");
        const prefix = document.createElement("span");
        prefix.textContent = "Oleh: ";
        actor.appendChild(prefix);
        const strongName = document.createElement("strong");
        strongName.setAttribute("data-verdok-fi-verif-field", "nama");
        strongName.textContent = verifInfo.nama || "-";
        actor.appendChild(strongName);
        if (verifInfo.waktu) {
          const timeSpan = document.createElement("span");
          timeSpan.className = "verdok-fi-verif-time";
          timeSpan.setAttribute("data-verdok-fi-verif-field", "waktu");
          timeSpan.textContent = ` · ${verifInfo.waktu}`;
          actor.appendChild(timeSpan);
        }
        verifBox.appendChild(actor);
      }

      const showReasonBox =
        verifInfo.status === "TMS" || Boolean(verifInfo.alasan) || verifInfo.docReasons.length > 0;
      if (showReasonBox) {
        const reasonBox = document.createElement("div");
        reasonBox.className = "verdok-fi-verif-reason-box";
        reasonBox.setAttribute("data-verdok-fi-verif-field", "reason_box");

        const rHead = document.createElement("div");
        rHead.className = "verdok-fi-verif-reason-head";
        const rLabel = document.createElement("span");
        rLabel.className = "verdok-fi-verif-reason-label";
        rLabel.textContent = "Pesan / Alasan TMS:";
        rHead.appendChild(rLabel);

        const copyParts = [];
        if (verifInfo.alasan) copyParts.push(verifInfo.alasan);
        if (verifInfo.docReasons.length > 0) copyParts.push(...verifInfo.docReasons);
        const copyPayload = copyParts.join("\n");
        if (copyPayload) {
          const copyBtn = document.createElement("button");
          copyBtn.type = "button";
          copyBtn.className = "verdok-fi-verif-copy";
          copyBtn.setAttribute("data-verdok-fi-action", "copy-verif-reason");
          copyBtn.title = "Salin pesan TMS verifikator";
          copyBtn.textContent = "Salin";
          copyBtn.addEventListener("click", (ev) => {
            ev?.stopPropagation?.();
            void handleFloatingCopyText(copyPayload);
          });
          rHead.appendChild(copyBtn);
        }
        reasonBox.appendChild(rHead);

        if (verifInfo.alasan) {
          const rText = document.createElement("div");
          rText.className = "verdok-fi-verif-reason-text";
          rText.setAttribute("data-verdok-fi-verif-field", "alasan");
          rText.textContent = verifInfo.alasan;
          reasonBox.appendChild(rText);
        }
        if (verifInfo.docReasons.length > 0) {
          const ul = document.createElement("ul");
          ul.className = "verdok-fi-verif-doc-list";
          ul.setAttribute("data-verdok-fi-verif-field", "doc_reasons");
          for (const dr of verifInfo.docReasons) {
            const li = document.createElement("li");
            li.textContent = dr;
            ul.appendChild(li);
          }
          reasonBox.appendChild(ul);
        }
        if (!verifInfo.alasan && verifInfo.docReasons.length === 0) {
          const empty = document.createElement("div");
          empty.className = "verdok-fi-verif-reason-empty";
          empty.setAttribute("data-verdok-fi-verif-field", "alasan_empty");
          empty.textContent = "(Pesan alasan TMS tidak tertulis / belum terbaca dari halaman)";
          reasonBox.appendChild(empty);
        }
        verifBox.appendChild(reasonBox);
      }

      if (verifInfo.alasanSupervisi) {
        const supNote = document.createElement("div");
        supNote.className = "verdok-fi-verif-sup-note";
        supNote.setAttribute("data-verdok-fi-verif-field", "alasan_supervisi");
        const supLbl = document.createElement("strong");
        supLbl.textContent = "Catatan Supervisi: ";
        supNote.appendChild(supLbl);
        const supBody = document.createElement("span");
        supBody.textContent = verifInfo.alasanSupervisi;
        supNote.appendChild(supBody);
        verifBox.appendChild(supNote);
      }

      card.appendChild(verifBox);
    }

    // Kesimpulan Supervisi banner (Hijau = Boleh Setuju, Merah = Koreksi, Kuning = Cek Manual)
    const supConc = floatingInspectorState.supervisiConclusion;
    if (supConc && supConc.headline) {
      const concBox = document.createElement("div");
      const concTone = supConc.tone === "ok" ? "is-ok" : supConc.tone === "koreksi" ? "is-koreksi" : "is-warn";
      concBox.className = `verdok-fi-sup-verdict ${concTone}`;
      concBox.setAttribute("data-verdok-fi-sup-verdict", "true");
      concBox.setAttribute("data-verdok-fi-sup-action", supConc.action || "CEK_MANUAL");

      const cHead = document.createElement("div");
      cHead.className = "verdok-fi-sup-verdict-head";
      const cRow = document.createElement("div");
      cRow.className = "verdok-fi-sup-verdict-row";

      const cBadge = document.createElement("span");
      cBadge.className = "verdok-fi-sup-verdict-badge";
      cBadge.setAttribute("data-verdok-fi-sup-verdict-field", "badge");
      cBadge.textContent =
        supConc.action === "SETUJU"
          ? "✓ SETUJU"
          : supConc.action === "KOREKSI"
            ? "⛔ KOREKSI"
            : "⚠ CEK MANUAL";
      cRow.appendChild(cBadge);

      const cTitle = document.createElement("span");
      cTitle.className = "verdok-fi-sup-verdict-title";
      cTitle.setAttribute("data-verdok-fi-sup-verdict-field", "headline");
      cTitle.textContent = supConc.headline;
      cRow.appendChild(cTitle);
      cHead.appendChild(cRow);

      if (supConc.recommendedNote) {
        const noteActions = document.createElement("div");
        noteActions.style.display = "inline-flex";
        noteActions.style.gap = "4px";
        noteActions.style.flexWrap = "wrap";

        const noteBtn = document.createElement("button");
        noteBtn.type = "button";
        noteBtn.className = "verdok-fi-verif-copy";
        noteBtn.setAttribute("data-verdok-fi-action", "copy-sup-note");
        noteBtn.title = "Salin rekomendasi Catatan Koreksi";
        noteBtn.textContent = "Salin Catatan";
        noteBtn.addEventListener("click", (ev) => {
          ev?.stopPropagation?.();
          void handleFloatingCopyText(supConc.recommendedNote);
        });
        noteActions.appendChild(noteBtn);

        const writeNoteBtn = document.createElement("button");
        writeNoteBtn.type = "button";
        writeNoteBtn.className = "verdok-fi-btn verdok-fi-btn-primary";
        writeNoteBtn.setAttribute("data-verdok-fi-action", "write-sup-note");
        writeNoteBtn.title = "Klik Koreksi (K) lalu tulis rekomendasi ke Catatan Koreksi";
        writeNoteBtn.textContent = "➕ Tulis ke Keterangan";
        writeNoteBtn.addEventListener("click", (ev) => {
          ev?.stopPropagation?.();
          void writeTextToSupervisorCorrection(supConc.recommendedNote, { append: true });
        });
        noteActions.appendChild(writeNoteBtn);

        cHead.appendChild(noteActions);
      }
      concBox.appendChild(cHead);

      if (supConc.summary) {
        const cSum = document.createElement("div");
        cSum.className = "verdok-fi-sup-verdict-summary";
        cSum.setAttribute("data-verdok-fi-sup-verdict-field", "summary");
        cSum.textContent = supConc.summary;
        concBox.appendChild(cSum);
      }

      if (Array.isArray(supConc.details) && supConc.details.length > 0) {
        const cUl = document.createElement("ul");
        cUl.className = "verdok-fi-sup-verdict-list";
        cUl.setAttribute("data-verdok-fi-sup-verdict-field", "details");
        for (const item of supConc.details.slice(0, 5)) {
          const li = document.createElement("li");
          const st = String(item.status || "unverified");
          li.className = `is-${st}`;
          const icon =
            st === "match" || st === "ok"
              ? "✓ "
              : st === "contradict" || st === "extra_tms"
                ? "✕ "
                : "? ";
          const labelTxt = item.label || "";
          const reasonTxt = item.reason && item.reason !== labelTxt ? ` — ${item.reason}` : "";
          li.textContent = `${icon}${labelTxt}${reasonTxt}`;
          cUl.appendChild(li);
        }
        concBox.appendChild(cUl);
      }

      card.appendChild(concBox);
    }


    // Document switcher pills (when >= 1 doc)
    if (availableKinds.length > 1) {
      const docsBar = document.createElement("div");
      docsBar.className = "verdok-fi-docs";
      for (const kind of availableKinds) {
        const kFindings = getCombinedFindingsForDoc(kind);
        const kGrouped = splitInspectorFindings(kFindings);
        const docLabel = getInspectorDocLabel(kind, floatingInspectorState.jenjang);
        const shortcutField =
          kind === "transkrip" ? "inspectTranskrip" : kind === "surat_lamaran" ? "inspectLamaran" : "";
        const shortcutLbl = shortcutField ? formatShortcutKeyLabel(actionShortcuts[shortcutField]) : "";
        const pill = document.createElement("button");
        pill.type = "button";
        pill.className = `verdok-fi-doc-pill${kind === activeKind ? " is-active" : ""}`;
        pill.setAttribute("data-verdok-fi-doc", kind);
        if (shortcutField) {
          pill.title = shortcutLbl
            ? `Lihat rincian ${docLabel} (Shortcut: ${shortcutLbl})`
            : `Lihat rincian ${docLabel}`;
        }

        const dot = document.createElement("span");
        dot.className = `verdok-fi-dot ${
          kGrouped.tms.length > 0
            ? "verdok-fi-dot-tms"
            : kGrouped.warn.length > 0
              ? "verdok-fi-dot-warn"
              : "verdok-fi-dot-ok"
        }`;
        const lbl = document.createElement("span");
        lbl.textContent = docLabel + (kGrouped.tms.length > 0 ? ` (${kGrouped.tms.length})` : "");
        pill.appendChild(dot);
        pill.appendChild(lbl);
        if (shortcutField) {
          const keyEl = document.createElement("span");
          keyEl.className = `verdok-fi-doc-key${shortcutLbl ? "" : " is-hidden"}`;
          keyEl.setAttribute("data-verdok-fi-doc-key", kind);
          keyEl.textContent = shortcutLbl;
          pill.appendChild(keyEl);
        }
        pill.addEventListener("click", () => {
          floatingInspectorState.activeDocKind = kind;
          renderFloatingInspector();
        });
        docsBar.appendChild(pill);
      }
      card.appendChild(docsBar);
    }

    // 2 Tabs: Rincian | Template TMS
    const docTemplatesCount = filterTemplatesForInspectorDoc(floatingInspectorState.tmsTemplates, activeKind, {
      jenjang: floatingInspectorState.jenjang,
      formasi: floatingInspectorState.formasi,
      showAll: false,
      query: "",
    }).length;

    const tabsBar = document.createElement("div");
    tabsBar.className = "verdok-fi-tabs";

    const tabRincian = document.createElement("button");
    tabRincian.type = "button";
    tabRincian.className = `verdok-fi-tab${floatingInspectorState.activeTab === "rincian" ? " is-active" : ""}`;
    tabRincian.setAttribute("data-verdok-fi-tab", "rincian");
    tabRincian.textContent = `Rincian (${grouped.tms.length + grouped.warn.length + grouped.ok.length})`;
    tabRincian.addEventListener("click", () => {
      floatingInspectorState.activeTab = "rincian";
      renderFloatingInspector();
    });

    const tabTemplate = document.createElement("button");
    tabTemplate.type = "button";
    tabTemplate.className = `verdok-fi-tab${floatingInspectorState.activeTab === "template" ? " is-active" : ""}`;
    tabTemplate.setAttribute("data-verdok-fi-tab", "template");
    tabTemplate.textContent = `Template TMS (${docTemplatesCount})`;
    tabTemplate.addEventListener("click", () => {
      floatingInspectorState.activeTab = "template";
      renderFloatingInspector();
    });

    tabsBar.appendChild(tabRincian);
    tabsBar.appendChild(tabTemplate);
    card.appendChild(tabsBar);

    // Body
    const body = document.createElement("div");
    body.className = "verdok-fi-body";

    if (floatingInspectorState.activeTab === "rincian") {
      const showManualProdiChecker =
        activeKind === "transkrip" && String(floatingInspectorState.jenjang || "").toUpperCase() !== "SLTA";
      if (showManualProdiChecker) {
        const isOcrProdiMissing = Boolean(
          floatingInspectorState.prodiOcrChecked &&
            !floatingInspectorState.prodiOcrFound &&
            !floatingInspectorState.manualProdiCheck
        );
        const prodiBox = document.createElement("div");
        prodiBox.className = `verdok-fi-prodi-box${isOcrProdiMissing ? " is-missing" : ""}`;
        prodiBox.setAttribute("data-verdok-fi-prodi-box", "1");

        const prodiHead = document.createElement("div");
        prodiHead.className = "verdok-fi-prodi-head";
        const prodiLbl = document.createElement("span");
        prodiLbl.textContent = isOcrProdiMissing
          ? "⚠️ OCR Prodi gagal baca — ketik Prodi:"
          : "🎓 Cek Prodi Transkrip Manual";
        prodiHead.appendChild(prodiLbl);

        const jabPreview = resolveFloatingInspectorJabatan();
        if (jabPreview) {
          const jabTag = document.createElement("span");
          jabTag.className = "verdok-fi-prodi-jab";
          jabTag.textContent = jabPreview;
          jabTag.title = jabPreview;
          prodiHead.appendChild(jabTag);
        }
        prodiBox.appendChild(prodiHead);

        const prodiRow = document.createElement("div");
        prodiRow.className = "verdok-fi-prodi-row";

        const prodiInput = document.createElement("input");
        prodiInput.type = "text";
        prodiInput.className = "verdok-fi-prodi-input";
        prodiInput.setAttribute("data-verdok-fi-prodi-input", "1");
        prodiInput.value = floatingInspectorState.manualProdiInput || "";
        prodiInput.placeholder = floatingInspectorState.prodiOcrFound
          ? `OCR: "${floatingInspectorState.prodiOcrFound}" • ketik ulang...`
          : "Ketik Prodi di Transkrip (mis. Hukum Ekonomi Syariah)";
        prodiInput.addEventListener("input", (ev) => {
          floatingInspectorState.manualProdiInput = ev?.target?.value ?? "";
        });
        prodiInput.addEventListener("keydown", (ev) => {
          if (ev?.key === "Enter") {
            ev.preventDefault?.();
            void handleFloatingManualProdiCheck(prodiInput.value);
          }
        });

        const prodiSubmit = document.createElement("button");
        prodiSubmit.type = "button";
        prodiSubmit.className = "verdok-fi-prodi-btn";
        prodiSubmit.setAttribute("data-verdok-fi-prodi-submit", "1");
        prodiSubmit.disabled = Boolean(floatingInspectorState.manualProdiBusy);
        prodiSubmit.textContent = floatingInspectorState.manualProdiBusy ? "..." : "Cek";
        prodiSubmit.addEventListener("click", () => {
          void handleFloatingManualProdiCheck(prodiInput.value);
        });

        prodiRow.appendChild(prodiInput);
        prodiRow.appendChild(prodiSubmit);

        if (floatingInspectorState.manualProdiCheck || floatingInspectorState.manualProdiInput) {
          const clearBtn = document.createElement("button");
          clearBtn.type = "button";
          clearBtn.className = "verdok-fi-prodi-clear";
          clearBtn.setAttribute("data-verdok-fi-prodi-clear", "1");
          clearBtn.title = "Reset cek Prodi manual";
          clearBtn.textContent = "×";
          clearBtn.addEventListener("click", () => {
            floatingInspectorState.manualProdiInput = "";
            floatingInspectorState.manualProdiCheck = null;
            floatingInspectorState.manualProdiError = "";
            renderFloatingInspector();
          });
          prodiRow.appendChild(clearBtn);
        }

        prodiBox.appendChild(prodiRow);

        if (floatingInspectorState.manualProdiError) {
          const errEl = document.createElement("div");
          errEl.className = "verdok-fi-prodi-result is-warn";
          errEl.setAttribute("data-verdok-fi-prodi-result", "ERROR");
          errEl.textContent = `⚠️ ${floatingInspectorState.manualProdiError}`;
          prodiBox.appendChild(errEl);
        } else if (floatingInspectorState.manualProdiCheck) {
          const mc = floatingInspectorState.manualProdiCheck;
          const mSev = String(mc.severity || "INFO").toUpperCase();
          const resEl = document.createElement("div");
          resEl.className = `verdok-fi-prodi-result ${
            mSev === "MS" ? "is-ms" : mSev === "TMS" ? "is-tms" : "is-warn"
          }`;
          resEl.setAttribute("data-verdok-fi-prodi-result", mSev);
          const idTag = mc.tms_id ? ` [${mc.tms_id}]` : "";
          resEl.textContent =
            mSev === "MS"
              ? `✅ MS — ${mc.title}`
              : mSev === "TMS"
                ? `⛔ TMS${idTag} — ${mc.title}`
                : `⚠️ ${mc.title}`;
          prodiBox.appendChild(resEl);
        }

        body.appendChild(prodiBox);
      }

      const sections = [
        { key: "TMS", label: "TMS", icon: "⛔", cls: "verdok-fi-group-tms", items: grouped.tms },
        { key: "WARN", label: "Perlu Cek / Warn", icon: "⚠️", cls: "verdok-fi-group-warn", items: grouped.warn },
        { key: "OK", label: "OK / MS", icon: "✅", cls: "verdok-fi-group-ok", items: grouped.ok },
      ];

      let renderedAny = false;
      for (const sec of sections) {
        if (!sec.items.length) continue;
        renderedAny = true;
        const isCollapsed = Boolean(floatingInspectorState.collapsedGroups[sec.key]);
        const groupEl = document.createElement("section");
        groupEl.className = `verdok-fi-group ${sec.cls}${isCollapsed ? " is-collapsed" : ""}`;
        groupEl.setAttribute("data-verdok-fi-group", sec.key);

        const gHead = document.createElement("button");
        gHead.type = "button";
        gHead.className = "verdok-fi-group-head";
        gHead.setAttribute("aria-expanded", String(!isCollapsed));
        const gLabel = document.createElement("span");
        gLabel.textContent = `${isCollapsed ? "▶" : "▼"} ${sec.icon} ${sec.label} (${sec.items.length})`;
        gHead.appendChild(gLabel);
        gHead.addEventListener("click", () => {
          floatingInspectorState.collapsedGroups[sec.key] = !floatingInspectorState.collapsedGroups[sec.key];
          renderFloatingInspector();
        });

        const listEl = document.createElement("div");
        listEl.className = "verdok-fi-group-list";

        for (const item of sec.items) {
          const itemEl = document.createElement("div");
          itemEl.className = "verdok-fi-item";

          const itemTitle = document.createElement("div");
          itemTitle.className = "verdok-fi-item-title";
          itemTitle.textContent = item.title || "(Tanpa judul)";
          if (item.tms_id) {
            const idBadge = document.createElement("span");
            idBadge.className = "verdok-fi-tms-id";
            idBadge.textContent = item.tms_id;
            itemTitle.appendChild(idBadge);
          }
          itemEl.appendChild(itemTitle);

          if (item.detail) {
            const itemDetail = document.createElement("div");
            itemDetail.className = "verdok-fi-item-detail";
            itemDetail.textContent = item.detail;
            itemEl.appendChild(itemDetail);
          }

          if (sec.key === "TMS" || sec.key === "WARN") {
            const tmsText = resolveFindingTmsText(item, floatingInspectorState.tmsTemplates);
            const actions = document.createElement("div");
            actions.className = "verdok-fi-item-actions";

            const copyBtn = document.createElement("button");
            copyBtn.type = "button";
            copyBtn.className = "verdok-fi-btn";
            copyBtn.setAttribute("data-verdok-fi-tms-action", "copy");
            copyBtn.textContent = "📋 Salin";
            copyBtn.addEventListener("click", () => {
              void handleFloatingCopyText(tmsText);
            });

            const appendBtn = document.createElement("button");
            appendBtn.type = "button";
            appendBtn.className =
              sec.key === "WARN"
                ? "verdok-fi-btn verdok-fi-btn-warn"
                : "verdok-fi-btn verdok-fi-btn-primary";
            appendBtn.setAttribute("data-verdok-fi-tms-action", "append");
            appendBtn.textContent = "➕ Tulis ke Keterangan";
            appendBtn.addEventListener("click", () => {
              void handleFloatingAppendKeterangan(tmsText);
            });

            actions.appendChild(copyBtn);
            actions.appendChild(appendBtn);
            itemEl.appendChild(actions);
          }

          listEl.appendChild(itemEl);
        }

        groupEl.appendChild(gHead);
        groupEl.appendChild(listEl);
        body.appendChild(groupEl);
      }

      if (!renderedAny) {
        const empty = document.createElement("div");
        empty.className = "verdok-fi-empty";
        empty.textContent = "Belum ada rincian untuk dokumen ini.";
        body.appendChild(empty);
      }
    } else {
      // Tab 2: Template Penolakan (Kontekstual + Search + Append)
      const searchWrap = document.createElement("div");
      searchWrap.className = "verdok-fi-search-wrap";

      const tplList = document.createElement("div");
      tplList.className = "verdok-fi-tpl-list";

      const populateTemplateList = () => {
        tplList.innerHTML = "";
        const currentTemplates = filterTemplatesForInspectorDoc(floatingInspectorState.tmsTemplates, activeKind, {
          jenjang: floatingInspectorState.jenjang,
          formasi: floatingInspectorState.formasi,
          showAll: floatingInspectorState.showAllTemplates,
          query: floatingInspectorState.searchQuery,
        });

        if (!currentTemplates.length) {
          const empty = document.createElement("div");
          empty.className = "verdok-fi-empty";
          empty.textContent = floatingInspectorState.tmsTemplates.length
            ? "Tidak ada template yang cocok dengan pencarian."
            : "Template TMS belum dimuat dari Side Panel.";
          tplList.appendChild(empty);
          return;
        }

        for (const tpl of currentTemplates) {
          const row = document.createElement("div");
          row.className = "verdok-fi-tpl-card";
          row.setAttribute("data-verdok-fi-tpl-id", String(tpl.id || ""));

          const main = document.createElement("div");
          main.className = "verdok-fi-tpl-main";
          const meta = document.createElement("div");
          meta.className = "verdok-fi-tpl-meta";
          const idBadge = document.createElement("span");
          idBadge.className = "verdok-fi-tms-id";
          idBadge.style.marginLeft = "0";
          idBadge.textContent = String(tpl.id || "");
          const docSpan = document.createElement("span");
          docSpan.className = "verdok-fi-tpl-doc";
          docSpan.textContent = String(tpl.dokumen || "");
          meta.appendChild(idBadge);
          meta.appendChild(docSpan);

          const textDiv = document.createElement("div");
          textDiv.className = "verdok-fi-tpl-text";
          textDiv.textContent = String(tpl.alasan || "");

          main.appendChild(meta);
          main.appendChild(textDiv);

          const copyBtn = document.createElement("button");
          copyBtn.type = "button";
          copyBtn.className = "verdok-fi-btn";
          copyBtn.setAttribute("data-verdok-fi-tpl-copy", String(tpl.id || ""));
          copyBtn.title = "Salin ke clipboard saja";
          copyBtn.textContent = "📋";
          copyBtn.addEventListener("click", (ev) => {
            ev?.stopPropagation?.();
            void handleFloatingCopyText(tpl.alasan);
          });

          row.addEventListener("click", () => {
            void handleFloatingAppendKeterangan(tpl.alasan);
          });

          row.appendChild(main);
          row.appendChild(copyBtn);
          tplList.appendChild(row);
        }
      };

      const searchInput = document.createElement("input");
      searchInput.type = "text";
      searchInput.className = "verdok-fi-search";
      searchInput.placeholder = `Cari alasan ${activeLabel.toLowerCase()} (kode / kata kunci)...`;
      searchInput.value = floatingInspectorState.searchQuery;
      searchInput.addEventListener("input", (ev) => {
        floatingInspectorState.searchQuery = ev?.target?.value ?? "";
        populateTemplateList();
      });

      const scopeRow = document.createElement("div");
      scopeRow.className = "verdok-fi-scope-row";
      const scopeHint = document.createElement("span");
      scopeHint.textContent = "Klik template → tambah ke Keterangan";
      const scopeBtns = document.createElement("div");
      scopeBtns.style.display = "flex";
      scopeBtns.style.gap = "4px";

      const btnDocOnly = document.createElement("button");
      btnDocOnly.type = "button";
      btnDocOnly.className = `verdok-fi-scope-btn${!floatingInspectorState.showAllTemplates ? " is-active" : ""}`;
      btnDocOnly.textContent = "Dokumen Ini";
      btnDocOnly.addEventListener("click", () => {
        floatingInspectorState.showAllTemplates = false;
        btnDocOnly.classList?.add?.("is-active");
        btnAll.classList?.remove?.("is-active");
        populateTemplateList();
      });

      const btnAll = document.createElement("button");
      btnAll.type = "button";
      btnAll.className = `verdok-fi-scope-btn${floatingInspectorState.showAllTemplates ? " is-active" : ""}`;
      btnAll.textContent = "Semua";
      btnAll.addEventListener("click", () => {
        floatingInspectorState.showAllTemplates = true;
        btnAll.classList?.add?.("is-active");
        btnDocOnly.classList?.remove?.("is-active");
        populateTemplateList();
      });

      scopeBtns.appendChild(btnDocOnly);
      scopeBtns.appendChild(btnAll);
      scopeRow.appendChild(scopeHint);
      scopeRow.appendChild(scopeBtns);
      searchWrap.appendChild(searchInput);
      searchWrap.appendChild(scopeRow);
      body.appendChild(searchWrap);

      populateTemplateList();
      body.appendChild(tplList);
    }

    card.appendChild(body);

    const toast = document.createElement("div");
    toast.className = `verdok-fi-toast${floatingInspectorState.toastWarn ? " is-warn" : ""}${
      floatingInspectorState.toastText ? "" : " is-hidden"
    }`;
    toast.textContent = floatingInspectorState.toastText;
    card.appendChild(toast);

    const docked = syncFloatingInspectorDockState();
    if (!docked && (isNew || floatingInspectorState.pos)) {
      applyFloatingInspectorPosition(card);
    }
    if (offloadedToSbs) {
      syncSltaSbsVerifStrip();
    }
  }

  function updateFloatingInspector(msg = {}) {
    if (!isDetailPageUrl()) {
      resetFloatingInspector();
      return { ok: false, reason: "NOT_DETAIL" };
    }
    // Floating inspector is enabled on both Verifikator and Supervisor /detail pages
    const incomingKey = String(msg.applicantKey || "").trim();
    const isReplace = msg.mode === "replace";
    const isNewApplicant = Boolean(
      incomingKey && floatingInspectorState.applicantKey && floatingInspectorState.applicantKey !== incomingKey
    );

    if (isReplace || isNewApplicant) {
      floatingInspectorState.applicantNama = "";
      floatingInspectorState.applicantTglLahir = "";
      floatingInspectorState.applicantTglLahirIjazah = "";
      floatingInspectorState.jabatan = "";
      floatingInspectorState.jenisFormasi = "";
      floatingInspectorState.lokasiFormasi = "";
      floatingInspectorState.prodi = "";
      floatingInspectorState.perguruanTinggi = "";
      floatingInspectorState.ipk = "";
      floatingInspectorState.ipkOcrFound = "";
      floatingInspectorState.tglLulus = "";
      floatingInspectorState.tglLulusOcr = "";
      floatingInspectorState.tahunLulus = "";
      floatingInspectorState.akredRanges = [];
      floatingInspectorState.akredValidity = "";
      floatingInspectorState.akredGrades = [];
      floatingInspectorState.akredPtnMs = false;
      floatingInspectorState.akredSourceTag = "";
      floatingInspectorState.akredChecked = false;
      floatingInspectorState.akredLookupUsed = false;
      floatingInspectorState.akredLookupStatus = "";
      floatingInspectorState.akredLookupMs = false;
      floatingInspectorState.akredLookupSource = "";
      floatingInspectorState.akredLookupKodePt = "";
      floatingInspectorState.akredLookupMatchedPt = "";
      floatingInspectorState.akredLookupMatchedProdi = "";
      floatingInspectorState.akredLookupPtRows = [];
      floatingInspectorState.akredLookupProdiRows = [];
      floatingInspectorState.akredLookupLinks = [];
      floatingInspectorState.akredLookupBusy = false;
      floatingInspectorState.akredLookupError = "";
      floatingInspectorState.akredLookupAutoKey = "";
      floatingInspectorState.domS1Scraped = false;
      floatingInspectorState.prodiOcrFound = "";
      floatingInspectorState.prodiOcrChecked = false;
      floatingInspectorState.manualProdiInput = "";
      floatingInspectorState.manualProdiCheck = null;
      floatingInspectorState.manualProdiBusy = false;
      floatingInspectorState.manualProdiError = "";
      floatingInspectorState.verifInfo = null;
      floatingInspectorState.verifikatorStatus = "";
      floatingInspectorState.verifikatorNama = "";
      floatingInspectorState.verifikatorWaktu = "";
      floatingInspectorState.verifikatorAlasan = "";
      floatingInspectorState.verifikatorDocReasons = [];
      floatingInspectorState.alasanSupervisi = "";
      floatingInspectorState.supervisiConclusion = null;
      floatingInspectorState.biodataFindings = [];
      floatingInspectorState.docs = {};
      floatingInspectorState.collapsedGroups = { TMS: false, WARN: false, OK: true };
      floatingInspectorState.searchQuery = "";
      floatingInspectorState.showAllTemplates = false;
      floatingInspectorState.dismissed = false;
    }
    if (isNewApplicant) {
      clearFloatingInspectorRecheckState();
    }

    if (incomingKey) floatingInspectorState.applicantKey = incomingKey;
    const incomingNama = String(msg.applicantNama ?? msg.nama ?? "").trim();
    const incomingTglLahir = String(msg.applicantTglLahir ?? msg.tglLahir ?? msg.tglLahirKtp ?? "").trim();
    const incomingTglLahirIjazah = String(msg.applicantTglLahirIjazah ?? msg.tglLahirIjazah ?? "").trim();
    const incomingJabatan = String(msg.jabatan || "").trim();
    const incomingJenisFormasi = String(msg.jenisFormasi || "").trim();
    const incomingLokasiFormasi = String(msg.lokasiFormasi || "").trim();
    const incomingProdi = String(msg.prodi || "").trim();
    const incomingPt = String(msg.perguruanTinggi || "").trim();
    const incomingIpk = msg.ipk !== undefined && msg.ipk !== null ? String(msg.ipk).trim() : "";
    const incomingIpkOcr =
      msg.ipkOcrFound !== undefined && msg.ipkOcrFound !== null ? String(msg.ipkOcrFound).trim() : "";
    const incomingTglLulus = String(msg.tglLulus || "").trim();
    const incomingTglLulusOcr = String(msg.tglLulusOcr || "").trim();
    const incomingTahunLulus = String(msg.tahunLulus || "").trim();
    const incomingAkredValidity = String(msg.akredValidity || "").trim();
    const incomingAkredSourceTag = String(msg.akredSourceTag || "").trim();
    if (incomingNama) floatingInspectorState.applicantNama = incomingNama;
    if (incomingTglLahir) floatingInspectorState.applicantTglLahir = incomingTglLahir;
    if (incomingTglLahirIjazah) floatingInspectorState.applicantTglLahirIjazah = incomingTglLahirIjazah;
    if (incomingJabatan) floatingInspectorState.jabatan = incomingJabatan;
    if (incomingJenisFormasi) floatingInspectorState.jenisFormasi = incomingJenisFormasi;
    if (incomingLokasiFormasi) floatingInspectorState.lokasiFormasi = incomingLokasiFormasi;
    if (incomingProdi) floatingInspectorState.prodi = incomingProdi;
    if (incomingPt) floatingInspectorState.perguruanTinggi = incomingPt;
    if (incomingIpk) floatingInspectorState.ipk = incomingIpk;
    if (incomingIpkOcr) floatingInspectorState.ipkOcrFound = incomingIpkOcr;
    if (incomingTglLulus) floatingInspectorState.tglLulus = incomingTglLulus;
    if (incomingTglLulusOcr) floatingInspectorState.tglLulusOcr = incomingTglLulusOcr;
    if (incomingTahunLulus) floatingInspectorState.tahunLulus = incomingTahunLulus;
    if (Array.isArray(msg.akredRanges)) {
      const normRanges = normalizeInspectorAkredRanges(msg.akredRanges);
      if (normRanges.length > 0) floatingInspectorState.akredRanges = normRanges;
    }
    if (incomingAkredValidity) floatingInspectorState.akredValidity = incomingAkredValidity;
    if (Array.isArray(msg.akredGrades)) {
      const cleanGrades = msg.akredGrades.map((g) => String(g || "").trim()).filter(Boolean);
      if (cleanGrades.length > 0) floatingInspectorState.akredGrades = cleanGrades;
    }
    if (msg.akredPtnMs === true) floatingInspectorState.akredPtnMs = true;
    if (incomingAkredSourceTag) floatingInspectorState.akredSourceTag = incomingAkredSourceTag;
    if (msg.akredChecked === true) floatingInspectorState.akredChecked = true;
    if (msg.akredLookupUsed === true) {
      floatingInspectorState.akredLookupUsed = true;
      floatingInspectorState.akredLookupBusy = false;
      floatingInspectorState.akredLookupError = "";
      if (typeof msg.akredLookupStatus === "string") {
        floatingInspectorState.akredLookupStatus = msg.akredLookupStatus.trim();
      }
      if (msg.akredLookupMs === true) floatingInspectorState.akredLookupMs = true;
      if (typeof msg.akredLookupSource === "string") {
        floatingInspectorState.akredLookupSource = msg.akredLookupSource.trim();
      }
      if (typeof msg.akredLookupKodePt === "string") {
        floatingInspectorState.akredLookupKodePt = msg.akredLookupKodePt.trim();
      }
      if (typeof msg.akredLookupMatchedPt === "string") {
        floatingInspectorState.akredLookupMatchedPt = msg.akredLookupMatchedPt.trim();
      }
      if (typeof msg.akredLookupMatchedProdi === "string") {
        floatingInspectorState.akredLookupMatchedProdi = msg.akredLookupMatchedProdi.trim();
      }
      if (Array.isArray(msg.akredLookupPtRows)) {
        floatingInspectorState.akredLookupPtRows = msg.akredLookupPtRows;
      }
      if (Array.isArray(msg.akredLookupProdiRows)) {
        floatingInspectorState.akredLookupProdiRows = msg.akredLookupProdiRows;
      }
      if (Array.isArray(msg.akredLookupLinks)) {
        floatingInspectorState.akredLookupLinks = msg.akredLookupLinks;
      }
    }
    if (typeof msg.prodiOcrFound === "string") {
      floatingInspectorState.prodiOcrFound = msg.prodiOcrFound.trim();
      floatingInspectorState.prodiOcrChecked = true;
    } else if (msg.prodiOcrChecked === true) {
      floatingInspectorState.prodiOcrChecked = true;
    }
    if (msg.jenjang) floatingInspectorState.jenjang = String(msg.jenjang);
    if (msg.formasi) floatingInspectorState.formasi = String(msg.formasi);
    const incomingVerifStatus = String(msg.verifikatorStatus ?? msg.verifikator_status ?? "").trim().toUpperCase();
    const incomingVerifNama = String(msg.verifikatorNama ?? msg.verifikator_nama ?? "").trim();
    const incomingVerifWaktu = String(msg.verifikatorWaktu ?? msg.verifikator_waktu ?? "").trim();
    const incomingVerifAlasan = String(
      msg.verifikatorAlasan ?? msg.verifikator_alasan ?? msg.koreksi_info?.alasan_verif_sebelumnya ?? ""
    ).trim();
    const incomingAlasanSupervisi = String(
      msg.alasanSupervisi ?? msg.alasan_supervisi ?? msg.koreksi_info?.alasan_supervisi ?? ""
    ).trim();
    const incomingDocReasons = msg.verifikatorDocReasons ?? msg.verifikator_doc_reasons;
    if (incomingVerifStatus) floatingInspectorState.verifikatorStatus = incomingVerifStatus;
    if (incomingVerifNama) floatingInspectorState.verifikatorNama = incomingVerifNama;
    if (incomingVerifWaktu) floatingInspectorState.verifikatorWaktu = incomingVerifWaktu;
    if (incomingVerifAlasan) floatingInspectorState.verifikatorAlasan = incomingVerifAlasan;
    if (incomingAlasanSupervisi) floatingInspectorState.alasanSupervisi = incomingAlasanSupervisi;
    if (Array.isArray(incomingDocReasons)) {
      const cleaned = incomingDocReasons.map((r) => String(r || "").trim()).filter(Boolean);
      if (cleaned.length > 0) floatingInspectorState.verifikatorDocReasons = cleaned;
    }
    if (msg.supervisiConclusion !== undefined) {
      floatingInspectorState.supervisiConclusion =
        msg.supervisiConclusion && typeof msg.supervisiConclusion === "object"
          ? msg.supervisiConclusion
          : null;
    }
    if (msg.verifInfo && typeof msg.verifInfo === "object") {
      const normVerif = normalizeVerifInfo(msg.verifInfo);
      if (normVerif) floatingInspectorState.verifInfo = normVerif;
    }
    if (Array.isArray(msg.tmsTemplates) && msg.tmsTemplates.length > 0) {
      floatingInspectorState.tmsTemplates = msg.tmsTemplates;
    }

    if (Array.isArray(msg.biodataFindings)) {
      floatingInspectorState.biodataFindings = msg.biodataFindings;
    }

    let lastUpdatedDocKind = "";
    if (msg.docs && typeof msg.docs === "object") {
      for (const [rawKey, entry] of Object.entries(msg.docs)) {
        const kind = normalizeInspectorDocKind(rawKey || entry?.docType);
        if (!kind || !entry) continue;
        floatingInspectorState.docs[kind] = {
          docKind: kind,
          docType: String(entry.docType || kind),
          findings: Array.isArray(entry.findings) ? entry.findings : [],
        };
        lastUpdatedDocKind = kind;
      }
    }

    if (msg.activeDocKind) {
      const requested = normalizeInspectorDocKind(msg.activeDocKind);
      if (requested) floatingInspectorState.activeDocKind = requested;
    } else if (isReplace) {
      // Default to transkrip if available, otherwise first available doc
      const avail = getAvailableInspectorDocKinds();
      floatingInspectorState.activeDocKind = avail.includes("transkrip") ? "transkrip" : avail[0] || "transkrip";
    } else if (lastUpdatedDocKind && !floatingInspectorState.docs[floatingInspectorState.activeDocKind]) {
      floatingInspectorState.activeDocKind = lastUpdatedDocKind;
    }

    renderFloatingInspector();
    if (isSupervisorPageUrl() && isSltaSbsOverlayVisible() && typeof scheduleSltaSbsSync === "function") {
      scheduleSltaSbsSync(30);
    }
    return {
      ok: true,
      activeDocKind: floatingInspectorState.activeDocKind,
      availableDocs: getAvailableInspectorDocKinds(),
    };
  }

  function openFloatingInspector({ docKind = "", tab = "" } = {}) {
    if (!isDetailPageUrl()) return { ok: false, reason: "NOT_DETAIL" };
    const normKind = normalizeInspectorDocKind(docKind);
    if (normKind) floatingInspectorState.activeDocKind = normKind;
    if (tab === "rincian" || tab === "template") floatingInspectorState.activeTab = tab;
    floatingInspectorState.dismissed = false;
    floatingInspectorState.minimized = false;
    renderFloatingInspector();
    return { ok: true, activeDocKind: floatingInspectorState.activeDocKind };
  }

  function attachFloatingInspectorButtonToBar(bar, viewerEl, docType = "") {
    if (!bar || typeof document.createElement !== "function") return;
    const effKind = normalizeInspectorDocKind(docType || viewerEl?.dataset?.verdokDocType || inferViewerDocType(viewerEl));
    const btn = document.createElement("button");
    btn.setAttribute("type", "button");
    btn.className = "verdok-hl-btn";
    btn.setAttribute("data-verdok-fi-open", effKind || "transkrip");
    btn.title = "Buka / Fokuskan Card Rincian & Template TMS mengambang untuk PDF ini";
    btn.textContent = "📋 Rincian";
    btn.addEventListener("click", (ev) => {
      ev?.preventDefault?.();
      ev?.stopPropagation?.();
      openFloatingInspector({ docKind: effKind || "transkrip" });
    });
    const grp = document.createElement("div");
    grp.className = "verdok-hl-group";
    grp.appendChild(btn);
    bar.appendChild(grp);
  }

  function revokeHighlightBlobUrl(url) {
    if (!url) return;
    if (createdHighlightBlobUrls.has(url)) {
      createdHighlightBlobUrls.delete(url);
    }
    try {
      URL.revokeObjectURL(url);
    } catch {
      // ignore
    }
  }

  function pruneOrphanHighlightBlobUrls() {
    if (!createdHighlightBlobUrls.size) return;
    const activeUrls = new Set();
    const viewers = document.querySelectorAll("iframe[src], embed[src], object[data]");
    for (let i = 0; i < viewers.length; i++) {
      const u = viewers[i]?.dataset?.verdokAnnotatedUrl;
      if (u) activeUrls.add(u);
    }
    for (const u of Array.from(createdHighlightBlobUrls)) {
      if (!activeUrls.has(u)) {
        revokeHighlightBlobUrl(u);
      }
    }
  }

  function base64ToPdfBlobUrl(b64) {
    const clean = String(b64 || "").trim();
    if (!clean) return "";
    const bin = atob(clean);
    const len = bin.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    const blob = new Blob([bytes], { type: "application/pdf" });
    const blobUrl = URL.createObjectURL(blob);
    createdHighlightBlobUrls.add(blobUrl);
    return blobUrl;
  }

  function loadViewerWithHash(viewerEl, baseUrl, hash) {
    if (!viewerEl || !baseUrl) return;
    const tag = String(viewerEl.tagName || "").toUpperCase();
    const attr = tag === "OBJECT" ? "data" : "src";
    const targetUrl = `${baseUrl}${hash || ""}`;
    if (!viewerEl.dataset) viewerEl.dataset = {};
    viewerLoadSeqCounter += 1;
    const seq = String(viewerLoadSeqCounter);
    viewerEl.dataset.verdokLoadSeq = seq;
    viewerEl.dataset.verdokCurrentHash = hash || "";

    viewerEl.setAttribute(attr, "about:blank");
    setTimeout(() => {
      if (typeof document.contains === "function" && !document.contains(viewerEl)) return;
      if (viewerEl.dataset?.verdokLoadSeq !== seq) return;
      viewerEl.setAttribute(attr, targetUrl);
    }, 30);
  }

  function ensureViewerId(viewerEl) {
    if (!viewerEl) return "";
    if (!viewerEl.dataset) viewerEl.dataset = {};
    if (!viewerEl.dataset.verdokViewerId) {
      viewerLoadSeqCounter += 1;
      viewerEl.dataset.verdokViewerId = `v_${viewerLoadSeqCounter}`;
    }
    return viewerEl.dataset.verdokViewerId;
  }

  function getMagnifierState(viewerEl) {
    let state = magnifierStates.get(viewerEl);
    if (!state) {
      state = {
        active: false,
        loading: false,
        loadingUrl: "",
        zoom: MAG_DEFAULT_ZOOM,
        url: "",
        stageEl: null,
        pageEls: [],
        controls: null,
        lastPointer: null,
        reqSeq: 0,
        lockedWidth: 0,
        lockedHeight: 0,
        dismissedBaseUrl: "",
        autoFailedUrl: "",
      };
      magnifierStates.set(viewerEl, state);
    }
    return state;
  }

  function formatZoomLabel(zoom) {
    const rounded = Math.round(Number(zoom || MAG_DEFAULT_ZOOM) * 10) / 10;
    return Number.isInteger(rounded) ? `${rounded}` : `${rounded.toFixed(1)}`;
  }

  function getActiveMagnifierSourceUrl(viewerEl) {
    if (!viewerEl) return "";
    if (
      viewerEl.dataset?.verdokHighlightActive === "1" &&
      viewerEl.dataset?.verdokHighlightMode !== "original" &&
      viewerEl.dataset?.verdokAnnotatedUrl
    ) {
      return viewerEl.dataset.verdokAnnotatedUrl;
    }
    return getViewerBaseUrl(viewerEl);
  }

  function sendRenderPdfPagesMessage(payload, timeoutMs = MAG_RENDER_TIMEOUT_MS) {
    return new Promise((resolve) => {
      let settled = false;
      let timerId = null;
      const done = (val) => {
        if (settled) return;
        settled = true;
        if (timerId !== null) clearTimeout(timerId);
        resolve(val);
      };
      try {
        if (!chrome?.runtime?.sendMessage) {
          done({ ok: false, error: "Extension runtime tidak tersedia" });
          return;
        }
        const effTimeout = Math.max(1000, Number(timeoutMs) || MAG_RENDER_TIMEOUT_MS);
        timerId = setTimeout(() => {
          done({ ok: false, error: "Timeout: server lokal sibuk" });
        }, effTimeout);
        const maybePromise = chrome.runtime.sendMessage({ type: "RENDER_PDF_PAGES", ...payload }, (resp) => {
          const lastErr = chrome?.runtime?.lastError;
          if (lastErr) {
            done({ ok: false, error: lastErr.message || "Gagal menghubungi background" });
            return;
          }
          done(resp || { ok: false, error: "Server lokal tidak merespons" });
        });
        if (maybePromise && typeof maybePromise.then === "function") {
          maybePromise.then(
            (resp) => done(resp || { ok: false, error: "Server lokal tidak merespons" }),
            (err) => done({ ok: false, error: String(err) })
          );
        }
      } catch (err) {
        done({ ok: false, error: String(err) });
      }
    });
  }

  function setMagnifierCache(url, rendered) {
    if (!url || !rendered) return;
    if (magnifierRenderCache.has(url)) {
      magnifierRenderCache.delete(url);
    }
    magnifierRenderCache.set(url, rendered);
    while (magnifierRenderCache.size > MAG_CACHE_MAX) {
      const oldestKey = magnifierRenderCache.keys().next().value;
      if (oldestKey === undefined) break;
      magnifierRenderCache.delete(oldestKey);
    }
  }

  function fetchOrRenderMagnifierPages(viewerEl, activeUrl) {
    const cached = magnifierRenderCache.get(activeUrl);
    if (cached) return Promise.resolve({ ok: true, rendered: cached });

    const existing = magnifierInFlight.get(activeUrl);
    if (existing) return existing;

    const job = (async () => {
      const savedAnnot = viewerEl ? viewerAnnotatedBase64.get(viewerEl) : null;
      let base64 = "";
      let contentType = "application/pdf";
      if (savedAnnot && savedAnnot.url === activeUrl && savedAnnot.base64) {
        base64 = savedAnnot.base64;
      } else {
        const fetched = await fetchDocumentAsBase64(activeUrl, MAG_FETCH_TIMEOUT_MS);
        base64 = fetched.base64;
        contentType = fetched.contentType || "application/pdf";
      }

      const resp = await sendRenderPdfPagesMessage(
        {
          base64,
          filename: "document.pdf",
          contentType,
          dpi: MAG_RENDER_DPI,
          maxPages: 8,
          timeoutMs: MAG_FETCH_TIMEOUT_MS,
        },
        MAG_RENDER_TIMEOUT_MS
      );
      if (!resp?.ok || !Array.isArray(resp.pages) || resp.pages.length === 0) {
        return {
          ok: false,
          error: resp?.error ? `Gagal: ${String(resp.error).slice(0, 48)}` : "Server lokal tidak aktif",
        };
      }
      setMagnifierCache(activeUrl, resp);
      return { ok: true, rendered: resp };
    })()
      .catch((err) => ({
        ok: false,
        error: `Gagal: ${String(err?.message || err).slice(0, 48)}`,
      }))
      .finally(() => {
        if (magnifierInFlight.get(activeUrl) === job) {
          magnifierInFlight.delete(activeUrl);
        }
      });

    magnifierInFlight.set(activeUrl, job);
    return job;
  }

  function prefetchPdfMagnifier(viewerEl) {
    if (!viewerEl) return;
    const state = magnifierStates.get(viewerEl);
    if (state?.active || state?.loading) return;
    const activeUrl = getActiveMagnifierSourceUrl(viewerEl);
    if (!activeUrl || activeUrl === "about:blank") return;
    if (magnifierRenderCache.has(activeUrl) || magnifierInFlight.has(activeUrl)) return;
    fetchOrRenderMagnifierPages(viewerEl, activeUrl).catch(() => {});
  }

  function ensureMagnifierLensEl() {
    let lens = typeof document.getElementById === "function" ? document.getElementById(MAG_LENS_ID) : null;
    if (lens) return lens;
    if (typeof document.createElement !== "function" || !document.body) return null;
    lens = document.createElement("div");
    lens.id = MAG_LENS_ID;
    lens.setAttribute("data-verdok-mag-lens", "1");
    lens.style.display = "none";

    const chH = document.createElement("div");
    chH.className = "verdok-mag-crosshair-h";
    const chV = document.createElement("div");
    chV.className = "verdok-mag-crosshair-v";
    const badge = document.createElement("div");
    badge.className = "verdok-mag-lens-badge";
    badge.textContent = `${formatZoomLabel(MAG_DEFAULT_ZOOM)}×`;

    lens.appendChild(chH);
    lens.appendChild(chV);
    lens.appendChild(badge);
    document.body.appendChild(lens);
    return lens;
  }

  function hideMagnifierLens() {
    const lens = typeof document.getElementById === "function" ? document.getElementById(MAG_LENS_ID) : null;
    if (lens && lens.style) {
      lens.style.display = "none";
    }
  }

  function updateMagnifierLens(state, imgEl, clientX, clientY, pageNum = 1) {
    if (!state?.active || !imgEl) return;
    const lens = ensureMagnifierLensEl();
    if (!lens) return;
    const rect = typeof imgEl.getBoundingClientRect === "function" ? imgEl.getBoundingClientRect() : null;
    if (!rect || rect.width <= 0 || rect.height <= 0) {
      hideMagnifierLens();
      return;
    }

    const vw = Number(window?.innerWidth) || 1280;
    const vh = Number(window?.innerHeight) || 800;
    const lensW = Math.min(340, Math.max(180, vw - 24));
    const lensH = Math.min(210, Math.max(130, vh - 24));
    const left = Math.max(8, Math.min(vw - lensW - 8, clientX - lensW / 2));
    const top = Math.max(8, Math.min(vh - lensH - 8, clientY - lensH / 2));

    const relX = Math.max(0, Math.min(rect.width, clientX - rect.left));
    const relY = Math.max(0, Math.min(rect.height, clientY - rect.top));
    const bgW = rect.width * state.zoom;
    const bgH = rect.height * state.zoom;
    const bgX = lensW / 2 - relX * state.zoom;
    const bgY = lensH / 2 - relY * state.zoom;

    lens.style.width = `${lensW}px`;
    lens.style.height = `${lensH}px`;
    lens.style.left = `${left.toFixed(1)}px`;
    lens.style.top = `${top.toFixed(1)}px`;
    lens.style.backgroundImage = `url("${imgEl.src}")`;
    lens.style.backgroundSize = `${bgW.toFixed(1)}px ${bgH.toFixed(1)}px`;
    lens.style.backgroundPosition = `${bgX.toFixed(1)}px ${bgY.toFixed(1)}px`;
    lens.style.display = "block";

    const badge = lens.querySelector?.(".verdok-mag-lens-badge");
    if (badge) {
      badge.textContent = `${formatZoomLabel(state.zoom)}× · Hal ${pageNum} · Esc tutup`;
    }
    state.lastPointer = { imgEl, clientX, clientY, pageNum };
  }

  function syncMagnifierControlsUi(viewerEl, statusText = "", isError = false) {
    const state = magnifierStates.get(viewerEl);
    const controls = state?.controls;
    if (!controls) return;
    const { toggleBtn, zoomGroup, zoomBtns, statusEl } = controls;
    if (toggleBtn) {
      if (state.active) {
        toggleBtn.classList.add("is-active");
        toggleBtn.textContent = "✕ Zoom";
        toggleBtn.setAttribute?.("title", "Matikan kaca pembesar (kembali ke PDF biasa)");
      } else {
        toggleBtn.classList.remove("is-active");
        toggleBtn.textContent = state.loading ? "🔍 ..." : "🔍 Zoom";
        toggleBtn.setAttribute?.("title", "Kaca Pembesar Cepat ala Windows Magnifier (Esc untuk tutup)");
      }
    }
    if (zoomGroup) {
      if (state.active) {
        zoomGroup.classList.add("is-open");
        if (zoomGroup.style) zoomGroup.style.display = "inline-flex";
      } else {
        zoomGroup.classList.remove("is-open");
        if (zoomGroup.style) zoomGroup.style.display = "none";
      }
    }
    if (Array.isArray(zoomBtns)) {
      for (const zb of zoomBtns) {
        const val = Number(zb.getAttribute?.("data-verdok-mag-zoom"));
        if (Math.abs(val - state.zoom) < 0.05) zb.classList.add("is-active");
        else zb.classList.remove("is-active");
      }
    }
    if (statusEl) {
      statusEl.textContent = statusText || "";
      if (statusEl.style) statusEl.style.display = statusText ? "inline" : "none";
      if (isError) statusEl.classList.add("is-error");
      else statusEl.classList.remove("is-error");
    }
  }

  function setMagnifierZoom(viewerEl, nextZoom) {
    const state = magnifierStates.get(viewerEl);
    if (!state) return;
    const clamped = Math.max(MAG_MIN_ZOOM, Math.min(MAG_MAX_ZOOM, Math.round(Number(nextZoom) * 2) / 2));
    state.zoom = clamped;
    syncMagnifierControlsUi(viewerEl, state.controls?.statusEl?.textContent || "", state.controls?.statusEl?.classList?.contains("is-error"));
    const lens = typeof document.getElementById === "function" ? document.getElementById(MAG_LENS_ID) : null;
    if (state.active && state.lastPointer && lens && lens.style?.display === "block") {
      const { imgEl, clientX, clientY, pageNum } = state.lastPointer;
      updateMagnifierLens(state, imgEl, clientX, clientY, pageNum);
    }
  }

  function scrollMagnifierToPage(viewerEl, pageNum = 1, hash = "") {
    const state = magnifierStates.get(viewerEl);
    if (!state?.active || !state.stageEl || !state.pageEls.length) return;
    const isBottomLast = /page=999\b/i.test(String(hash || "")) || /9999\b/.test(String(hash || ""));
    if (isBottomLast) {
      if (typeof state.stageEl.scrollHeight === "number") {
        state.stageEl.scrollTop = Math.max(0, state.stageEl.scrollHeight - (state.stageEl.clientHeight || 0));
      }
      return;
    }
    const idx = Math.max(0, Math.min(state.pageEls.length - 1, (Number(pageNum) || 1) - 1));
    if (idx === 0) {
      state.stageEl.scrollTop = 0;
      return;
    }
    const targetEl = state.pageEls[idx];
    const offset = Number(targetEl?.offsetTop || 0);
    if (offset > 0) {
      state.stageEl.scrollTop = Math.max(0, offset - 10);
    } else if (typeof state.stageEl.scrollHeight === "number") {
      const approxPageH = Math.round(state.stageEl.scrollHeight / state.pageEls.length);
      state.stageEl.scrollTop = Math.max(0, idx * approxPageH);
    }
  }

  function attachMagnifierGlobalKeyListener() {
    if (magnifierKeyListenerAttached) return;
    if (typeof document.addEventListener !== "function") return;
    magnifierKeyListenerAttached = true;
    document.addEventListener("keydown", (ev) => {
      if (!activeMagnifierViewer) return;
      const overlayVisible = isSltaSbsOverlayVisible();
      if (overlayVisible && !isInsideSltaSbsOverlay(activeMagnifierViewer)) return;
      const state = magnifierStates.get(activeMagnifierViewer);
      if (!state?.active) {
        activeMagnifierViewer = null;
        return;
      }
      const targetTag = String(ev?.target?.tagName || "").toUpperCase();
      if (
        targetTag === "INPUT" ||
        targetTag === "TEXTAREA" ||
        targetTag === "SELECT" ||
        ev?.target?.isContentEditable
      ) {
        return;
      }
      const key = ev?.key;
      if (key === "Escape") {
        // Inside 2-PDF overlay, let Escape exit the overlay cleanly instead of only closing magnifier
        if (overlayVisible) return;
        ev?.preventDefault?.();
        closePdfMagnifier(activeMagnifierViewer, { userInitiated: true });
      } else if (key === "+" || key === "=") {
        ev?.preventDefault?.();
        setMagnifierZoom(activeMagnifierViewer, state.zoom + 0.5);
      } else if (key === "-" || key === "_") {
        ev?.preventDefault?.();
        setMagnifierZoom(activeMagnifierViewer, state.zoom - 0.5);
      }
    });
  }

  function removeDomNodeSafe(el) {
    if (!el) return;
    if (typeof el.remove === "function") el.remove();
    else if (el.parentElement && typeof el.parentElement.removeChild === "function") {
      el.parentElement.removeChild(el);
    }
  }

  function removeMagnifierStagesForViewer(viewerEl) {
    if (!viewerEl) return;
    const state = magnifierStates.get(viewerEl);
    if (state?.stageEl) {
      removeDomNodeSafe(state.stageEl);
      state.stageEl = null;
    }
    const parent = viewerEl.parentElement;
    if (!parent || typeof parent.querySelectorAll !== "function") return;
    const vid = viewerEl.dataset?.verdokViewerId || "";
    const liveViewersInParent = Array.from(parent.querySelectorAll("iframe, embed, object")).filter(
      (v) => v.offsetParent !== null
    );
    const liveIds = new Set(
      liveViewersInParent.map((v) => v.dataset?.verdokViewerId || "").filter(Boolean)
    );
    const stages = Array.from(parent.querySelectorAll(".verdok-mag-stage"));
    for (const st of stages) {
      const stVid = st.dataset?.verdokForViewer || st.getAttribute?.("data-verdok-for-viewer") || "";
      const isMatch = !vid || !stVid || stVid === vid;
      const isOrphan = Boolean(stVid && !liveIds.has(stVid));
      const isSingleViewerParent = liveViewersInParent.length <= 1;
      if (isMatch || isOrphan || isSingleViewerParent) {
        removeDomNodeSafe(st);
      }
    }
  }

  function closePdfMagnifier(viewerEl, { clearStatus = true, userInitiated = false } = {}) {
    if (!viewerEl) return;
    const state = magnifierStates.get(viewerEl);
    if (!state) {
      removeMagnifierStagesForViewer(viewerEl);
      viewerEl.classList?.remove("verdok-mag-iframe-hidden");
      return;
    }
    if (userInitiated) {
      const baseUrl = getViewerBaseUrl(viewerEl);
      if (baseUrl) state.dismissedBaseUrl = baseUrl;
    }
    state.reqSeq += 1;
    state.active = false;
    state.loading = false;
    state.loadingUrl = "";
    state.lastPointer = null;
    state.pageEls = [];
    state.lockedWidth = 0;
    state.lockedHeight = 0;
    activeMagnifierViewers.delete(viewerEl);
    removeMagnifierStagesForViewer(viewerEl);
    const bar = findHighlightBarForViewer(viewerEl);
    if (bar?.style) {
      bar.style.width = "";
      bar.style.maxWidth = "";
    }
    viewerEl.classList?.remove("verdok-mag-iframe-hidden");
    if (activeMagnifierViewer === viewerEl) {
      hideMagnifierLens();
      let nextActive = null;
      for (const v of activeMagnifierViewers) {
        const s = magnifierStates.get(v);
        if (s?.active && (typeof document.contains !== "function" || document.contains(v))) {
          nextActive = v;
        } else {
          activeMagnifierViewers.delete(v);
        }
      }
      activeMagnifierViewer = nextActive;
    }
    syncMagnifierControlsUi(viewerEl, clearStatus ? "" : state.controls?.statusEl?.textContent || "", false);
  }

  function measureSafeMagnifierWidth(viewerEl) {
    if (!viewerEl) return 0;
    const rect =
      typeof viewerEl.getBoundingClientRect === "function"
        ? viewerEl.getBoundingClientRect()
        : null;
    const rectW = Number(rect?.width) || 0;
    const offW = Number(viewerEl.offsetWidth) || 0;
    const parentClientW = Number(viewerEl.parentElement?.clientWidth) || 0;

    let cssW = 0;
    let mayHaveRoundedUp = false;
    if (offW > 100 && rectW > 100 && Math.abs(rectW - offW) > 1.5) {
      // CSS zoom/transform scales getBoundingClientRect() relative to unscaled layout pixels (offsetWidth)
      cssW = offW;
      mayHaveRoundedUp = true;
    } else if (rectW > 100) {
      cssW = rectW;
    } else if (offW > 100) {
      cssW = offW;
      mayHaveRoundedUp = true;
    }
    if (parentClientW > 100 && cssW > parentClientW) {
      cssW = parentClientW;
      mayHaveRoundedUp = true;
    }
    if (cssW <= 100) return 0;
    // Never round UP: fractional widths (e.g. 463.59px -> 464px) overflow tight flex-wrap rows and drop the PDF box below the button
    const floored = Math.floor(cssW);
    return Math.max(100, mayHaveRoundedUp ? floored - 1 : floored);
  }

  async function openPdfMagnifier(viewerEl, { auto = false } = {}) {
    if (!viewerEl || !viewerEl.parentElement) return false;
    injectStyles();
    attachMagnifierGlobalKeyListener();
    const state = getMagnifierState(viewerEl);
    if (!auto) {
      state.dismissedBaseUrl = "";
      state.autoFailedUrl = "";
    }
    const activeUrl = getActiveMagnifierSourceUrl(viewerEl);
    if (!activeUrl || activeUrl === "about:blank") {
      if (!auto) syncMagnifierControlsUi(viewerEl, "URL PDF tidak ditemukan", true);
      return false;
    }

    // Recover cleanly if a previous extension instance left a stale stage & hidden class on this viewer
    if (!state.active && !state.loading && viewerEl.classList?.contains?.("verdok-mag-iframe-hidden")) {
      removeMagnifierStagesForViewer(viewerEl);
      viewerEl.classList.remove("verdok-mag-iframe-hidden");
    }

    // Measure and lock width synchronously BEFORE any UI update or await so the flex container never wraps down
    const isViewerHidden = Boolean(viewerEl.classList?.contains?.("verdok-mag-iframe-hidden"));
    const measuredRect =
      !isViewerHidden && typeof viewerEl.getBoundingClientRect === "function"
        ? viewerEl.getBoundingClientRect()
        : null;
    const measuredW = !isViewerHidden ? measureSafeMagnifierWidth(viewerEl) : 0;
    const measuredH = !isViewerHidden ? Math.round(measuredRect?.height || viewerEl.offsetHeight || 0) : 0;
    const stageWidth = measuredW > 100 ? measuredW : Number(state.lockedWidth) || 0;
    const stageHeight = Math.max(560, measuredH > 100 ? measuredH : Number(state.lockedHeight) || 680);
    if (stageWidth > 0) state.lockedWidth = stageWidth;
    state.lockedHeight = stageHeight;

    const lockBarWidth = () => {
      const curBar = findHighlightBarForViewer(viewerEl);
      if (curBar?.style && stageWidth > 0) {
        const barW = `${Math.max(120, stageWidth - 38)}px`;
        curBar.style.width = barW;
        curBar.style.maxWidth = barW;
      }
    };
    const unlockBarWidthIfInactive = () => {
      const curBar = findHighlightBarForViewer(viewerEl);
      if (!state.active && curBar?.style) {
        curBar.style.width = "";
        curBar.style.maxWidth = "";
      }
    };
    lockBarWidth();

    const reqSeq = state.reqSeq + 1;
    state.reqSeq = reqSeq;
    let rendered = magnifierRenderCache.get(activeUrl) || null;
    if (!rendered) {
      state.loading = true;
      state.loadingUrl = activeUrl;
      syncMagnifierControlsUi(viewerEl, "", false);
      const res = await fetchOrRenderMagnifierPages(viewerEl, activeUrl);
      if (state.reqSeq !== reqSeq) return false;
      if (!res?.ok || !res.rendered) {
        state.loading = false;
        state.loadingUrl = "";
        unlockBarWidthIfInactive();
        const errText = String(res?.error || "");
        if (auto) {
          state.autoFailedUrl = activeUrl;
          if (/timeout/i.test(errText)) {
            syncMagnifierControlsUi(viewerEl, "Timeout: klik Zoom", true);
          } else {
            syncMagnifierControlsUi(viewerEl, "", false);
          }
        } else {
          syncMagnifierControlsUi(viewerEl, errText || "Server lokal tidak aktif", true);
        }
        return false;
      }
      rendered = res.rendered;
    }

    if (state.reqSeq !== reqSeq) return false;
    if (auto && !autoPdfMagnifierEnabled) {
      state.loading = false;
      state.loadingUrl = "";
      unlockBarWidthIfInactive();
      syncMagnifierControlsUi(viewerEl, "", false);
      return false;
    }
    if (typeof document.contains === "function" && !document.contains(viewerEl)) {
      state.loading = false;
      state.loadingUrl = "";
      return false;
    }
    pruneDetachedMagnifierViewers();

    try {
      // Allow multiple PDF magnifiers open simultaneously (e.g. Transkrip + Surat Lamaran)
      // while sharing one floating lens that follows whichever stage is hovered.
      // Always deduplicate any existing/orphaned stage in this viewer's container first.
      ensureViewerId(viewerEl);
      removeMagnifierStagesForViewer(viewerEl);

      const stage = document.createElement("div");
      stage.className = "verdok-mag-stage";
      stage.setAttribute("data-verdok-mag-stage", "1");
      stage.setAttribute("data-verdok-for-viewer", ensureViewerId(viewerEl));
      if (stageWidth > 0) {
        stage.style.width = `${stageWidth}px`;
        stage.style.maxWidth = `${stageWidth}px`;
      }
      stage.style.height = `${stageHeight}px`;
      lockBarWidth();

      const rawViewerUrl = getViewerRawUrl(viewerEl);
      const rawHash = rawViewerUrl.includes("#") ? `#${rawViewerUrl.split("#")[1]}` : "";
      const effectiveHash = viewerEl.dataset?.verdokCurrentHash || rawHash || "";
      const isFitWholePage = /[&#?]view=Fit(?:&|$)/i.test(effectiveHash);

      const pageEls = [];
      const totalCount = Number(rendered.page_count || rendered.pages.length) || rendered.pages.length;
      for (const p of rendered.pages) {
        const pageWrap = document.createElement("div");
        pageWrap.className = "verdok-mag-page";
        pageWrap.setAttribute("data-verdok-mag-page", String(p.page));
        if (isFitWholePage && stageWidth > 0 && Number(p.width) > 0 && Number(p.height) > 0) {
          const availH = Math.max(300, stageHeight - 68);
          const availW = Math.max(180, stageWidth - 36);
          const fitW = Math.min(availW, Math.round(availH * (Number(p.width) / Number(p.height))));
          pageWrap.style.width = `${fitW}px`;
        } else {
          pageWrap.style.width = "100%";
        }

        if (totalCount > 1) {
          const pageBadge = document.createElement("div");
          pageBadge.className = "verdok-mag-page-badge";
          pageBadge.textContent = `Hal ${p.page} / ${totalCount}`;
          pageWrap.appendChild(pageBadge);
        }

        const imgEl = document.createElement("img");
        imgEl.className = "verdok-mag-page-img";
        imgEl.setAttribute("alt", `Halaman ${p.page}`);
        imgEl.setAttribute("draggable", "false");
        if (Number(p.width) > 0 && Number(p.height) > 0) {
          imgEl.setAttribute("width", String(Math.round(Number(p.width))));
          imgEl.setAttribute("height", String(Math.round(Number(p.height))));
        }
        imgEl.src = `data:${p.mime || "image/jpeg"};base64,${p.base64}`;

        imgEl.addEventListener?.("mousemove", (ev) => {
          if (!state.active) return;
          activeMagnifierViewer = viewerEl;
          updateMagnifierLens(state, imgEl, ev.clientX, ev.clientY, p.page);
        });
        imgEl.addEventListener?.("mouseenter", (ev) => {
          if (!state.active) return;
          activeMagnifierViewer = viewerEl;
          updateMagnifierLens(state, imgEl, ev.clientX, ev.clientY, p.page);
        });

        pageWrap.appendChild(imgEl);
        stage.appendChild(pageWrap);
        pageEls.push(pageWrap);
      }

      stage.addEventListener?.("mouseleave", () => {
        state.lastPointer = null;
        if (activeMagnifierViewer === viewerEl) {
          hideMagnifierLens();
        }
      });
      stage.addEventListener?.("wheel", (ev) => {
        if (!state.active) return;
        activeMagnifierViewer = viewerEl;
        if (ev?.shiftKey || ev?.ctrlKey) {
          ev?.preventDefault?.();
          const delta = (ev.deltaY || 0) < 0 ? 0.5 : -0.5;
          setMagnifierZoom(viewerEl, state.zoom + delta);
        }
      });
      stage.addEventListener?.("scroll", () => {
        if (!state.active || !state.lastPointer) return;
        const { imgEl, clientX, clientY, pageNum } = state.lastPointer;
        updateMagnifierLens(state, imgEl, clientX, clientY, pageNum);
      });

      const parent = viewerEl.parentElement;
      if (!parent) {
        state.loading = false;
        state.loadingUrl = "";
        unlockBarWidthIfInactive();
        return false;
      }
      if (typeof parent.insertBefore === "function") {
        parent.insertBefore(stage, viewerEl);
      } else {
        parent.appendChild(stage);
      }
      viewerEl.classList?.add("verdok-mag-iframe-hidden");

      state.active = true;
      state.loading = false;
      state.loadingUrl = "";
      state.url = activeUrl;
      state.autoFailedUrl = "";
      state.stageEl = stage;
      state.pageEls = pageEls;
      activeMagnifierViewers.add(viewerEl);
      activeMagnifierViewer = viewerEl;

      const statusInfo = rendered.truncated
        ? `${rendered.rendered_count}/${totalCount} hal · Arahkan kursor`
        : "";
      syncMagnifierControlsUi(viewerEl, statusInfo, false);

      const curHash = viewerEl.dataset?.verdokCurrentHash || "";
      if (curHash) {
        const mPage = curHash.match(/page=(\d+)/i);
        scrollMagnifierToPage(viewerEl, mPage ? Number(mPage[1]) : 1, curHash);
      }
      return true;
    } catch (err) {
      state.loading = false;
      state.loadingUrl = "";
      unlockBarWidthIfInactive();
      if (auto) {
        state.autoFailedUrl = activeUrl;
        syncMagnifierControlsUi(viewerEl, "", false);
      } else {
        syncMagnifierControlsUi(viewerEl, `Gagal: ${String(err?.message || err).slice(0, 48)}`, true);
      }
      return false;
    }
  }

  function shouldAutoOpenPdfMagnifier(viewerEl) {
    if (!autoPdfMagnifierEnabled) return false;
    if (isSltaSbsOverlayVisible() && !isInsideSltaSbsOverlay(viewerEl)) return false;
    if (!viewerEl || !viewerEl.parentElement) return false;
    if (viewerEl.offsetParent === null) return false;
    if (!/\/detail(?:[/?#]|$)/i.test(window.location?.href || "")) return false;
    const activeUrl = getActiveMagnifierSourceUrl(viewerEl);
    if (!activeUrl || activeUrl === "about:blank") return false;
    const baseUrl = getViewerBaseUrl(viewerEl);
    const state = getMagnifierState(viewerEl);
    if (state.active || state.loading) return false;
    if (state.dismissedBaseUrl && baseUrl && state.dismissedBaseUrl === baseUrl) return false;
    if (state.autoFailedUrl && state.autoFailedUrl === activeUrl) return false;
    return true;
  }

  function maybeAutoOpenPdfMagnifier(viewerEl) {
    if (!shouldAutoOpenPdfMagnifier(viewerEl)) return false;
    openPdfMagnifier(viewerEl, { auto: true });
    return true;
  }

  function pruneDetachedMagnifierViewers() {
    let activeDetached = false;
    for (const v of Array.from(activeMagnifierViewers)) {
      const s = magnifierStates.get(v);
      const detached = typeof document.contains === "function" && !document.contains(v);
      const hidden = v.offsetParent === null;
      if (!s?.active || detached || hidden) {
        if (s?.stageEl) {
          removeDomNodeSafe(s.stageEl);
          s.stageEl = null;
        }
        if (s) {
          s.active = false;
          s.loading = false;
          s.loadingUrl = "";
          s.lastPointer = null;
          s.pageEls = [];
        }
        v.classList?.remove?.("verdok-mag-iframe-hidden");
        activeMagnifierViewers.delete(v);
        if (v === activeMagnifierViewer) activeDetached = true;
      }
    }
    // Remove any orphaned .verdok-mag-stage left behind by Angular DOM replacement or extension reload
    if (typeof document.querySelectorAll === "function") {
      const domStages = Array.from(document.querySelectorAll(".verdok-mag-stage"));
      for (const st of domStages) {
        const parent = st.parentElement;
        if (!parent || typeof parent.querySelectorAll !== "function") {
          removeDomNodeSafe(st);
          continue;
        }
        const stVid = st.dataset?.verdokForViewer || st.getAttribute?.("data-verdok-for-viewer") || "";
        const liveViewers = Array.from(parent.querySelectorAll("iframe, embed, object")).filter(
          (v) => v.offsetParent !== null
        );
        const matchedViewer = stVid
          ? liveViewers.find((v) => (v.dataset?.verdokViewerId || "") === stVid)
          : liveViewers[0];
        if (!matchedViewer) {
          removeDomNodeSafe(st);
        }
      }
    }
    if (
      activeDetached ||
      (activeMagnifierViewer &&
        ((typeof document.contains === "function" && !document.contains(activeMagnifierViewer)) ||
          activeMagnifierViewer.offsetParent === null))
    ) {
      hideMagnifierLens();
      let nextActive = null;
      for (const v of activeMagnifierViewers) nextActive = v;
      activeMagnifierViewer = nextActive;
    }
  }

  function applyAutoPdfMagnifierToVisibleViewers({ clearDismissed = false } = {}) {
    if (!autoPdfMagnifierEnabled) {
      const viewers = document.querySelectorAll("iframe[src], embed[src], object[data]");
      for (let i = 0; i < viewers.length; i++) {
        const el = viewers[i];
        const state = magnifierStates.get(el);
        if (state?.active || state?.loading) {
          closePdfMagnifier(el);
        }
      }
      for (const v of Array.from(activeMagnifierViewers)) {
        closePdfMagnifier(v);
      }
      hideMagnifierLens();
      return;
    }
    if (!/\/detail(?:[/?#]|$)/i.test(window.location?.href || "")) return;
    pruneDetachedMagnifierViewers();
    const overlayVisible = isSltaSbsOverlayVisible();
    const viewers = document.querySelectorAll("iframe[src], embed[src], object[data]");
    for (let i = 0; i < viewers.length; i++) {
      const el = viewers[i];
      const inOverlay = isInsideSltaSbsOverlay(el);
      if (overlayVisible && !inOverlay) continue;
      if (!overlayVisible && inOverlay) continue;
      if (el.offsetParent === null) continue;
      const docType = el.dataset?.verdokDocType || inferViewerDocType(el);
      if (!isLikelyPdfViewer(el, docType)) continue;
      const state = getMagnifierState(el);
      if (clearDismissed) {
        state.dismissedBaseUrl = "";
        state.autoFailedUrl = "";
      }
      if (inOverlay) {
        maybeAutoOpenPdfMagnifier(el);
      } else {
        ensurePdfViewerToolbar(el, docType);
      }
    }
  }

  function setAutoPdfMagnifierEnabled(enabled) {
    const next = Boolean(enabled);
    const changed = next !== autoPdfMagnifierEnabled;
    autoPdfMagnifierEnabled = next;
    if (changed || !next) {
      applyAutoPdfMagnifierToVisibleViewers({ clearDismissed: next });
    } else if (next) {
      applyAutoPdfMagnifierToVisibleViewers({ clearDismissed: false });
    }
    return { ok: true, enabled: autoPdfMagnifierEnabled };
  }

  function refreshMagnifierIfActive(viewerEl) {
    const state = magnifierStates.get(viewerEl);
    if (!state?.active) return;
    openPdfMagnifier(viewerEl, { auto: false });
  }

  function attachMagnifierControlsToBar(bar, viewerEl) {
    if (!bar || !viewerEl || typeof document.createElement !== "function") return;
    if (bar.querySelector?.('[data-verdok-mag-toggle="1"]')) {
      if (bar._verdokMagBound === VERDOK_INSTANCE_ID) return;
      const staleGroups = Array.from(bar.querySelectorAll?.(".verdok-mag-group") || []);
      for (const g of staleGroups) removeDomNodeSafe(g);
    }
    bar._verdokMagBound = VERDOK_INSTANCE_ID;

    const state = getMagnifierState(viewerEl);
    const magGroup = document.createElement("div");
    magGroup.className = "verdok-hl-group verdok-mag-group";

    const toggleBtn = document.createElement("button");
    toggleBtn.setAttribute("type", "button");
    toggleBtn.className = "verdok-hl-btn verdok-mag-btn";
    toggleBtn.setAttribute("data-verdok-mag-toggle", "1");
    toggleBtn.setAttribute("title", "Kaca Pembesar Cepat ala Windows Magnifier (Esc untuk tutup)");
    toggleBtn.textContent = "🔍 Zoom";
    toggleBtn.addEventListener?.("click", (ev) => {
      ev?.preventDefault?.();
      ev?.stopPropagation?.();
      if (state.active || state.loading) {
        closePdfMagnifier(viewerEl, { userInitiated: true });
      } else {
        openPdfMagnifier(viewerEl, { auto: false });
      }
    });
    const triggerHoverPrefetch = () => {
      prefetchPdfMagnifier(viewerEl);
    };
    toggleBtn.addEventListener?.("mouseenter", triggerHoverPrefetch);
    if (!bar.dataset?.verdokMagPrefetchBound) {
      if (bar.dataset) bar.dataset.verdokMagPrefetchBound = "1";
      bar.addEventListener?.("mouseenter", triggerHoverPrefetch);
    }

    const zoomGroup = document.createElement("div");
    zoomGroup.className = "verdok-mag-zoom-group";

    const minusBtn = document.createElement("button");
    minusBtn.setAttribute("type", "button");
    minusBtn.className = "verdok-hl-btn verdok-mag-zoom-btn";
    minusBtn.setAttribute("data-verdok-mag-step", "-0.5");
    minusBtn.textContent = "−";
    minusBtn.addEventListener?.("click", (ev) => {
      ev?.preventDefault?.();
      ev?.stopPropagation?.();
      setMagnifierZoom(viewerEl, state.zoom - 0.5);
    });
    zoomGroup.appendChild(minusBtn);

    const zoomBtns = [];
    for (const z of [2, 3, 4]) {
      const zb = document.createElement("button");
      zb.setAttribute("type", "button");
      zb.className = "verdok-hl-btn verdok-mag-zoom-btn";
      zb.setAttribute("data-verdok-mag-zoom", String(z));
      zb.textContent = `${z}x`;
      zb.addEventListener?.("click", (ev) => {
        ev?.preventDefault?.();
        ev?.stopPropagation?.();
        setMagnifierZoom(viewerEl, z);
      });
      zoomBtns.push(zb);
      zoomGroup.appendChild(zb);
    }

    const plusBtn = document.createElement("button");
    plusBtn.setAttribute("type", "button");
    plusBtn.className = "verdok-hl-btn verdok-mag-zoom-btn";
    plusBtn.setAttribute("data-verdok-mag-step", "0.5");
    plusBtn.textContent = "+";
    plusBtn.addEventListener?.("click", (ev) => {
      ev?.preventDefault?.();
      ev?.stopPropagation?.();
      setMagnifierZoom(viewerEl, state.zoom + 0.5);
    });
    zoomGroup.appendChild(plusBtn);

    const statusEl = document.createElement("span");
    statusEl.className = "verdok-mag-status";
    statusEl.setAttribute("data-verdok-mag-status", "1");

    magGroup.appendChild(toggleBtn);
    magGroup.appendChild(zoomGroup);
    magGroup.appendChild(statusEl);
    bar.appendChild(magGroup);

    state.controls = { toggleBtn, zoomGroup, zoomBtns, statusEl };
    syncMagnifierControlsUi(viewerEl, "", false);
  }

  function findHighlightBarForViewer(viewerEl) {
    const parent = viewerEl?.parentElement;
    if (!parent || typeof parent.querySelectorAll !== "function") return null;
    const vid = viewerEl?.dataset?.verdokViewerId || "";
    const bars = Array.from(parent.querySelectorAll(".verdok-hl-bar"));
    for (const bar of bars) {
      if (bar.classList?.contains("verdok-ktp-hl-bar")) continue;
      const barVid = bar.dataset?.verdokForViewer || bar.getAttribute?.("data-verdok-for-viewer") || "";
      if (vid && barVid === vid) return bar;
      if (!barVid && bar.parentElement === parent) return bar;
    }
    return null;
  }

  function ensurePdfViewerToolbar(viewerEl, docType = "") {
    if (!isLikelyPdfViewer(viewerEl, docType)) return null;
    if (!/\/detail(?:[/?#]|$)/i.test(window.location?.href || "")) return null;
    const parent = viewerEl?.parentElement;
    if (!parent || typeof document.createElement !== "function") return null;

    injectStyles();
    const vid = ensureViewerId(viewerEl);
    let bar = findHighlightBarForViewer(viewerEl);
    if (!bar) {
      bar = document.createElement("div");
      bar.className = "verdok-hl-bar";
      bar.setAttribute("data-verdok-hl-bar", "1");
      bar.setAttribute("data-verdok-for-viewer", vid);
      if (typeof parent.insertBefore === "function") {
        parent.insertBefore(bar, viewerEl);
      } else {
        parent.appendChild(bar);
      }
    } else if (!bar.getAttribute?.("data-verdok-for-viewer")) {
      bar.setAttribute("data-verdok-for-viewer", vid);
    }

    attachMagnifierControlsToBar(bar, viewerEl);
    maybeAutoOpenPdfMagnifier(viewerEl);
    return bar;
  }

  function removeHighlightBarForViewer(viewerEl) {
    const parent = viewerEl?.parentElement;
    if (!parent || typeof parent.querySelectorAll !== "function") return;
    const vid = viewerEl?.dataset?.verdokViewerId || "";
    const bars = Array.from(parent.querySelectorAll(".verdok-hl-bar"));
    for (const bar of bars) {
      if (bar.classList?.contains("verdok-ktp-hl-bar")) continue;
      const barVid = bar.dataset?.verdokForViewer || bar.getAttribute?.("data-verdok-for-viewer") || "";
      if (!vid || !barVid || barVid === vid) {
        if (typeof bar.remove === "function") bar.remove();
        else if (bar.parentElement && typeof bar.parentElement.removeChild === "function") {
          bar.parentElement.removeChild(bar);
        }
      }
    }
  }

  function cleanupViewerHighlight(viewerEl, restoreOriginal = false) {
    if (!viewerEl || !viewerEl.dataset) return;
    closePdfMagnifier(viewerEl);
    viewerAnnotatedBase64.delete(viewerEl);
    const oldAnnot = viewerEl.dataset.verdokAnnotatedUrl || "";
    const origUrl = viewerEl.dataset.verdokOriginalUrl || "";
    removeHighlightBarForViewer(viewerEl);
    if (oldAnnot) {
      revokeHighlightBlobUrl(oldAnnot);
      delete viewerEl.dataset.verdokAnnotatedUrl;
    }
    delete viewerEl.dataset.verdokHighlightActive;
    delete viewerEl.dataset.verdokHighlightMode;
    if (restoreOriginal && origUrl) {
      const hash = viewerEl.dataset.verdokCurrentHash || "";
      loadViewerWithHash(viewerEl, origUrl, hash);
    } else if (!restoreOriginal) {
      delete viewerEl.dataset.verdokOriginalUrl;
      delete viewerEl.dataset.verdokPdfApplied;
    }
  }

  function findPdfViewerForHighlight({ buttonText = "", sourceUrl = "", docType = "" } = {}) {
    const targetBase = stripUrlHash(sourceUrl);
    const allViewers = Array.from(
      document.querySelectorAll("iframe[src], embed[src], object[data]")
    ).filter((el) => !isInsideSltaSbsOverlay(el) && el.offsetParent !== null);

    let scopedViewers = [];
    if (buttonText) {
      const lihatMatch = String(buttonText || "").match(/^Lihat::([a-z_]+)$/i);
      const btn = lihatMatch
        ? findSupervisorRowLihatLink(lihatMatch[1])
        : Array.from(document.querySelectorAll("button")).find(
            (b) => (b.innerText || "").trim().slice(0, 80) === buttonText
          );
      if (btn) {
        const strictScope = findSingleDocCardContainer(btn);
        if (strictScope && typeof strictScope.querySelectorAll === "function") {
          scopedViewers = Array.from(
            strictScope.querySelectorAll("iframe[src], embed[src], object[data]")
          ).filter((el) => !isInsideSltaSbsOverlay(el) && el.offsetParent !== null);
        }
      }
    }

    if (targetBase) {
      const scopedMatch = scopedViewers.find((el) => getViewerBaseUrl(el) === targetBase);
      if (scopedMatch) return scopedMatch;
      const globalMatch = allViewers.find((el) => getViewerBaseUrl(el) === targetBase);
      if (globalMatch) return globalMatch;
    }

    if (scopedViewers.length > 0) {
      return scopedViewers[0];
    }

    if (docType) {
      const normType = docType === "transkrip_slta" || docType === "akreditasi" ? "transkrip" : docType;
      const inferredMatch = allViewers.find((el) => inferViewerDocType(el) === normType);
      if (inferredMatch) return inferredMatch;
    }
    return null;
  }

  function computeHighlightInitialHash(docType, targetPage) {
    const t = String(docType || "").trim().toLowerCase();
    const tp = Number(targetPage) || 0;
    if (t === "surat_lamaran") {
      if (tp === 1) return "#navpanes=0&page=1&view=FitH";
      return "#navpanes=0&page=999&view=FitH,9999";
    }
    if (t === "transkrip" || t === "transkrip_slta" || t === "akreditasi") {
      return "#navpanes=0&page=1&view=Fit";
    }
    if (tp >= 1) {
      return `#navpanes=0&page=${tp}&view=FitH`;
    }
    return "#navpanes=0&page=1&view=FitH";
  }

  function applyPdfHighlights({
    buttonText = "",
    sourceUrl = "",
    docType = "",
    annotatedBase64 = "",
    targetPage = 0,
    alertPages = [],
    highlightCount = 0,
    alertCount = 0,
  } = {}) {
    if (!/\/detail(?:[/?#]|$)/i.test(window.location?.href || "")) {
      return { ok: false, error: "Diblokir: hanya boleh di halaman detail pelamar." };
    }
    if (!annotatedBase64) {
      return { ok: false, error: "Data PDF terarsir kosong." };
    }
    const viewerEl = findPdfViewerForHighlight({ buttonText, sourceUrl, docType });
    if (!viewerEl) {
      return { ok: false, error: "PDF viewer tidak ditemukan atau sudah ditutup." };
    }

    injectStyles();
    pruneOrphanHighlightBlobUrls();
    if (!viewerEl.dataset) viewerEl.dataset = {};
    const origUrl = getViewerBaseUrl(viewerEl) || viewerEl.dataset.verdokOriginalUrl;
    if (!origUrl || origUrl === "about:blank") {
      return { ok: false, error: "URL asli PDF viewer tidak ditemukan." };
    }

    const prevAnnot = viewerEl.dataset.verdokAnnotatedUrl || "";
    const annotatedUrl = base64ToPdfBlobUrl(annotatedBase64);
    if (!annotatedUrl) {
      return { ok: false, error: "Gagal membuat blob PDF terarsir." };
    }
    if (prevAnnot && prevAnnot !== annotatedUrl) {
      revokeHighlightBlobUrl(prevAnnot);
    }

    if (!viewerEl.dataset.verdokViewerId) {
      viewerLoadSeqCounter += 1;
      viewerEl.dataset.verdokViewerId = `v_${viewerLoadSeqCounter}`;
    }

    const effDocType =
      docType || inferDocTypeFromLabel(buttonText) || inferViewerDocType(viewerEl) || "";
    const initialHash = computeHighlightInitialHash(effDocType, targetPage);

    viewerEl.dataset.verdokOriginalUrl = origUrl;
    viewerEl.dataset.verdokAnnotatedUrl = annotatedUrl;
    viewerEl.dataset.verdokHighlightActive = "1";
    viewerEl.dataset.verdokHighlightMode = "annotated";
    viewerEl.dataset.verdokPdfApplied = `${effDocType}|${origUrl}|hl`;
    viewerEl.dataset.verdokDocType = effDocType;
    viewerAnnotatedBase64.set(viewerEl, { url: annotatedUrl, base64: String(annotatedBase64).trim() });

    applyPdfViewerHeight(viewerEl, effDocType);

    // Mount / replace compact highlight toolbar bar right above the viewer (never overlaps SSCASN [X])
    const prevMagState = magnifierStates.get(viewerEl);
    const wasMagActive = Boolean(prevMagState?.active || prevMagState?.loading);
    if (wasMagActive) {
      closePdfMagnifier(viewerEl);
    } else {
      removeMagnifierStagesForViewer(viewerEl);
    }
    removeHighlightBarForViewer(viewerEl);
    const parent = viewerEl.parentElement;
    if (parent && typeof document.createElement === "function") {
      const bar = document.createElement("div");
      bar.className = "verdok-hl-bar";
      bar.setAttribute("data-verdok-hl-bar", "1");
      bar.setAttribute("data-verdok-for-viewer", viewerEl.dataset.verdokViewerId);

      const leftGroup = document.createElement("div");
      leftGroup.className = "verdok-hl-group";

      const hlCountNum = Number(highlightCount) || 0;
      const alertCountNum = Number(alertCount) || 0;
      const arsirBtn = document.createElement("button");
      arsirBtn.setAttribute("type", "button");
      arsirBtn.className = "verdok-hl-btn is-active";
      arsirBtn.setAttribute("data-verdok-hl-action", "annotated");
      arsirBtn.textContent =
        hlCountNum > 0
          ? `Arsir: ON (${hlCountNum}${alertCountNum > 0 ? ` · ${alertCountNum} ⚠` : ""})`
          : "Arsir: ON";

      const asliBtn = document.createElement("button");
      asliBtn.setAttribute("type", "button");
      asliBtn.className = "verdok-hl-btn";
      asliBtn.setAttribute("data-verdok-hl-action", "original");
      asliBtn.textContent = "Asli";

      const switchMode = (mode) => {
        if (viewerEl.dataset.verdokHighlightMode === mode) return;
        viewerEl.dataset.verdokHighlightMode = mode;
        if (mode === "annotated") {
          arsirBtn.classList.add("is-active");
          asliBtn.classList.remove("is-active");
          loadViewerWithHash(
            viewerEl,
            viewerEl.dataset.verdokAnnotatedUrl || annotatedUrl,
            viewerEl.dataset.verdokCurrentHash || initialHash
          );
        } else {
          asliBtn.classList.add("is-active");
          arsirBtn.classList.remove("is-active");
          loadViewerWithHash(
            viewerEl,
            viewerEl.dataset.verdokOriginalUrl || origUrl,
            viewerEl.dataset.verdokCurrentHash || initialHash
          );
        }
        refreshMagnifierIfActive(viewerEl);
      };

      arsirBtn.addEventListener("click", (ev) => {
        ev?.preventDefault?.();
        ev?.stopPropagation?.();
        switchMode("annotated");
      });
      asliBtn.addEventListener("click", (ev) => {
        ev?.preventDefault?.();
        ev?.stopPropagation?.();
        switchMode("original");
      });

      leftGroup.appendChild(arsirBtn);
      leftGroup.appendChild(asliBtn);
      bar.appendChild(leftGroup);

      // Quick-jump page buttons (especially for Surat Lamaran Hal 1 <-> Hal 2 and Transkrip Hal 1 <-> Hal 2+ Akreditasi)
      const alertSet = new Set(
        (Array.isArray(alertPages) ? alertPages : [])
          .map((p) => Number(p))
          .filter((p) => Number.isFinite(p) && p >= 1)
      );
      const jumpSpecs = [];
      const isLamaran = effDocType === "surat_lamaran";
      const isTranskrip =
        effDocType === "transkrip" || effDocType === "transkrip_slta" || effDocType === "akreditasi";

      if (isLamaran) {
        jumpSpecs.push({
          page: 1,
          label: alertSet.has(1) ? "⚠ Hal 1" : "Hal 1",
          hash: "#navpanes=0&page=1&view=FitH",
          isAlert: alertSet.has(1),
        });
        jumpSpecs.push({
          page: 2,
          label: alertSet.has(2) ? "⚠ Hal 2" : "Hal 2",
          hash: "#navpanes=0&page=999&view=FitH,9999",
          isAlert: alertSet.has(2),
        });
        for (const p of Array.from(alertSet).sort((a, b) => a - b)) {
          if (p >= 3) {
            jumpSpecs.push({
              page: p,
              label: `⚠ Hal ${p}`,
              hash: `#navpanes=0&page=${p}&view=FitH`,
              isAlert: true,
            });
          }
        }
      } else if (alertSet.size > 0) {
        const sortedPages = Array.from(alertSet).sort((a, b) => a - b);
        const hasOtherPage = sortedPages.some((p) => p >= 2);
        if (hasOtherPage) {
          jumpSpecs.push({
            page: 1,
            label: alertSet.has(1) ? "⚠ Hal 1" : "Hal 1",
            hash: isTranskrip ? "#navpanes=0&page=1&view=Fit" : "#navpanes=0&page=1&view=FitH",
            isAlert: alertSet.has(1),
          });
        }
        for (const p of sortedPages) {
          if (p === 1 && hasOtherPage) continue;
          jumpSpecs.push({
            page: p,
            label: `⚠ Hal ${p}`,
            hash: p === 1 && isTranskrip ? "#navpanes=0&page=1&view=Fit" : `#navpanes=0&page=${p}&view=FitH`,
            isAlert: true,
          });
        }
      }

      if (jumpSpecs.length > 0) {
        const rightGroup = document.createElement("div");
        rightGroup.className = "verdok-hl-group";
        const jumpButtons = [];
        for (const spec of jumpSpecs) {
          const jb = document.createElement("button");
          jb.setAttribute("type", "button");
          jb.className = `verdok-hl-btn${spec.isAlert ? " is-alert" : ""}${spec.hash === initialHash ? " is-active" : ""}`;
          jb.setAttribute("data-verdok-hl-page", String(spec.page));
          jb.textContent = spec.label;
          jb.addEventListener("click", (ev) => {
            ev?.preventDefault?.();
            ev?.stopPropagation?.();
            for (const other of jumpButtons) other.classList.remove("is-active");
            jb.classList.add("is-active");
            const activeBase =
              viewerEl.dataset.verdokHighlightMode === "original"
                ? viewerEl.dataset.verdokOriginalUrl || origUrl
                : viewerEl.dataset.verdokAnnotatedUrl || annotatedUrl;
            loadViewerWithHash(viewerEl, activeBase, spec.hash);
            scrollMagnifierToPage(viewerEl, spec.page, spec.hash);
          });
          jumpButtons.push(jb);
          rightGroup.appendChild(jb);
        }
        bar.appendChild(rightGroup);
      }

      attachMagnifierControlsToBar(bar, viewerEl);
      attachFloatingInspectorButtonToBar(bar, viewerEl, effDocType);

      if (typeof parent.insertBefore === "function") {
        parent.insertBefore(bar, viewerEl);
      } else {
        parent.appendChild(bar);
      }
    }

    loadViewerWithHash(viewerEl, annotatedUrl, initialHash);
    if (wasMagActive) {
      openPdfMagnifier(viewerEl, { auto: false });
    } else {
      maybeAutoOpenPdfMagnifier(viewerEl);
    }
    if (sltaSideBySideEnabled) {
      scheduleSltaSbsSync(40);
    }
    return { ok: true, initialHash, annotatedUrl };
  }

  function findKtpImgElement(ktpImgUrl = "") {
    const targetUrl = String(ktpImgUrl || "").trim();
    const scopedCandidates = [];
    const fallbackCandidates = [];
    const pushUnique = (list, img) => {
      if (img && img.src && !list.includes(img)) list.push(img);
    };

    const acc = findKtpAccordion();
    if (acc) {
      for (const panel of getKtpPanelScopes(acc)) {
        const imgs =
          panel.tagName === "IMG"
            ? [panel]
            : Array.from(panel.querySelectorAll ? panel.querySelectorAll("img") : []);
        imgs.forEach((img) => pushUnique(scopedCandidates, img));
      }
    }
    document.querySelectorAll('img[alt*="KTP" i]').forEach((img) => pushUnique(fallbackCandidates, img));
    const candidates = [...scopedCandidates, ...fallbackCandidates.filter((img) => !scopedCandidates.includes(img))];

    if (targetUrl) {
      const exact = candidates.find((img) => img.src === targetUrl && img.offsetParent !== null);
      if (exact) return exact;
      const anyExact = Array.from(document.querySelectorAll("img")).find(
        (img) => img.src === targetUrl && img.offsetParent !== null
      );
      if (anyExact) return anyExact;
      const hiddenExact = candidates.find((img) => img.src === targetUrl);
      if (hiddenExact) return hiddenExact;
    }

    return pickBestKtpImg(scopedCandidates, fallbackCandidates);
  }

  function applyKtpHighlights({ highlights = [], ktpImgUrl = "" } = {}) {
    if (!/\/detail(?:[/?#]|$)/i.test(window.location?.href || "")) {
      return { ok: false, error: "Diblokir: hanya boleh di halaman detail pelamar." };
    }
    const img = findKtpImgElement(ktpImgUrl);
    if (!img || !img.parentElement) {
      return { ok: false, error: "Gambar e-KTP tidak ditemukan di halaman." };
    }

    const getItemBbox = (h) => {
      if (Array.isArray(h?.bbox_norm) && h.bbox_norm.length === 4) return h.bbox_norm;
      if (Array.isArray(h?.bbox) && h.bbox.length === 4) return h.bbox;
      return null;
    };
    const validItems = (Array.isArray(highlights) ? highlights : []).filter((h) => Boolean(getItemBbox(h)));
    if (!validItems.length) {
      return { ok: true, count: 0 };
    }

    injectStyles();
    const parent = img.parentElement;

    // Clean previous KTP resize watchers, overlay & toggle bar on this container (never reparent img!)
    for (const cleanupFn of Array.from(ktpResizeCleanups)) {
      try {
        cleanupFn();
      } catch {
        // ignore
      }
    }
    ktpResizeCleanups.clear();
    if (typeof parent.querySelectorAll === "function") {
      Array.from(parent.querySelectorAll(".verdok-ktp-overlay, .verdok-ktp-hl-bar")).forEach((el) => {
        if (typeof el.remove === "function") el.remove();
        else if (el.parentElement) el.parentElement.removeChild(el);
      });
    }

    const compPos =
      typeof window.getComputedStyle === "function" ? window.getComputedStyle(parent)?.position : "";
    if (!compPos || compPos === "static") {
      parent.classList?.add("verdok-ktp-host");
    }

    // Mount toggle pill above img FIRST so subsequent offsetTop measurement includes the bar height
    const ktpBar = document.createElement("div");
    ktpBar.className = "verdok-hl-bar verdok-ktp-hl-bar";
    ktpBar.setAttribute("data-verdok-ktp-bar", "1");

    const grp = document.createElement("div");
    grp.className = "verdok-hl-group";

    const alertCnt = validItems.filter((h) => {
      const s = String(h.severity || "").toUpperCase();
      return s === "TMS" || s === "WARN";
    }).length;

    const btnOn = document.createElement("button");
    btnOn.setAttribute("type", "button");
    btnOn.className = "verdok-hl-btn is-active";
    btnOn.setAttribute("data-verdok-ktp-action", "on");
    btnOn.textContent = `Arsir KTP: ON (${validItems.length}${alertCnt > 0 ? ` · ${alertCnt} ⚠` : ""})`;

    const btnAsli = document.createElement("button");
    btnAsli.setAttribute("type", "button");
    btnAsli.className = "verdok-hl-btn";
    btnAsli.setAttribute("data-verdok-ktp-action", "asli");
    btnAsli.textContent = "Asli";

    grp.appendChild(btnOn);
    grp.appendChild(btnAsli);
    ktpBar.appendChild(grp);

    if (typeof parent.insertBefore === "function") {
      parent.insertBefore(ktpBar, img);
    } else {
      parent.appendChild(ktpBar);
    }

    const overlay = document.createElement("div");
    overlay.className = "verdok-ktp-overlay";
    overlay.setAttribute("data-verdok-ktp-overlay", "1");

    const syncOverlayRect = () => {
      if (img.offsetWidth > 0 && img.offsetHeight > 0) {
        overlay.style.left = `${img.offsetLeft || 0}px`;
        overlay.style.top = `${img.offsetTop || 0}px`;
        overlay.style.width = `${img.offsetWidth}px`;
        overlay.style.height = `${img.offsetHeight}px`;
      } else {
        overlay.style.left = "0";
        overlay.style.top = "0";
        overlay.style.width = "100%";
        overlay.style.height = "100%";
      }
    };

    for (const item of validItems) {
      const boxCoords = getItemBbox(item);
      const x0 = Math.max(0, Math.min(1, Number(boxCoords[0]) || 0));
      const y0 = Math.max(0, Math.min(1, Number(boxCoords[1]) || 0));
      const x1 = Math.max(x0, Math.min(1, Number(boxCoords[2]) || 0));
      const y1 = Math.max(y0, Math.min(1, Number(boxCoords[3]) || 0));
      if (x1 - x0 < 0.005 || y1 - y0 < 0.005) continue;

      const sevRaw = String(item.severity || "INFO").toLowerCase();
      const sevClass = ["ms", "warn", "tms", "info"].includes(sevRaw) ? sevRaw : "info";
      const cat = String(item.category || item.key || "");

      const box = document.createElement("div");
      box.className = `verdok-ktp-box verdok-hl-sev-${sevClass}`;
      box.setAttribute("data-verdok-hl-category", cat);
      box.setAttribute("data-verdok-hl-sev", sevClass.toUpperCase());
      box.style.left = `${(x0 * 100).toFixed(2)}%`;
      box.style.top = `${(y0 * 100).toFixed(2)}%`;
      box.style.width = `${((x1 - x0) * 100).toFixed(2)}%`;
      box.style.height = `${((y1 - y0) * 100).toFixed(2)}%`;

      const lblText = String(item.label || cat || "").trim();
      if (lblText) {
        const tag = document.createElement("span");
        tag.className = "verdok-ktp-tag";
        tag.textContent = lblText;
        const tipText = item.text || item.value || "";
        if (tipText) {
          tag.setAttribute("title", String(tipText));
        }
        box.appendChild(tag);
      }
      overlay.appendChild(box);
    }

    parent.appendChild(overlay);
    syncOverlayRect();
    if (!img.complete && typeof img.addEventListener === "function") {
      img.addEventListener("load", syncOverlayRect, { once: true });
    }
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(syncOverlayRect);
    }
    if (typeof ResizeObserver === "function") {
      const ro = new ResizeObserver(syncOverlayRect);
      ro.observe(img);
      ktpResizeCleanups.add(() => ro.disconnect());
    } else if (typeof window.addEventListener === "function" && typeof window.removeEventListener === "function") {
      window.addEventListener("resize", syncOverlayRect);
      ktpResizeCleanups.add(() => window.removeEventListener("resize", syncOverlayRect));
    }

    btnOn.addEventListener("click", (ev) => {
      ev?.preventDefault?.();
      ev?.stopPropagation?.();
      btnOn.classList.add("is-active");
      btnAsli.classList.remove("is-active");
      overlay.classList.remove("verdok-hl-hidden");
      syncOverlayRect();
    });
    btnAsli.addEventListener("click", (ev) => {
      ev?.preventDefault?.();
      ev?.stopPropagation?.();
      btnAsli.classList.add("is-active");
      btnOn.classList.remove("is-active");
      overlay.classList.add("verdok-hl-hidden");
    });

    return { ok: true, count: validItems.length };
  }

  function clearDocHighlights() {
    for (const cleanupFn of Array.from(ktpResizeCleanups)) {
      try {
        cleanupFn();
      } catch {
        // ignore
      }
    }
    ktpResizeCleanups.clear();
    const viewers = document.querySelectorAll("iframe[src], embed[src], object[data]");
    for (let i = 0; i < viewers.length; i++) {
      const el = viewers[i];
      if (isInsideSltaSbsOverlay(el)) continue;
      closePdfMagnifier(el);
      if (el.dataset?.verdokHighlightActive === "1" || el.dataset?.verdokAnnotatedUrl) {
        cleanupViewerHighlight(el, true);
      }
    }
    hideMagnifierLens();
    const lensEl = typeof document.getElementById === "function" ? document.getElementById(MAG_LENS_ID) : null;
    if (lensEl) {
      if (typeof lensEl.remove === "function") lensEl.remove();
      else if (lensEl.parentElement) lensEl.parentElement.removeChild(lensEl);
    }
    document.querySelectorAll(".verdok-hl-bar, .verdok-ktp-overlay, .verdok-ktp-hl-bar, .verdok-mag-stage").forEach((el) => {
      if (typeof el.remove === "function") el.remove();
      else if (el.parentElement) el.parentElement.removeChild(el);
    });
    for (const u of Array.from(createdHighlightBlobUrls)) {
      revokeHighlightBlobUrl(u);
    }
    magnifierRenderCache.clear();
    magnifierInFlight.clear();
    activeMagnifierViewers.clear();
    activeMagnifierViewer = null;
    if (sltaSideBySideEnabled) {
      scheduleSltaSbsSync(40);
    }
    return { ok: true };
  }

  // =========================================================================
  // SLTA Side-by-Side 2-PDF Overlay (LEFT: Transkrip, RIGHT: Surat Lamaran)
  // =========================================================================
  function syncSltaSbsAlertBanner() {
    const overlay = typeof document.getElementById === "function"
      ? document.getElementById(SLTA_SBS_OVERLAY_ID)
      : null;
    if (!overlay) return;
    const strip = overlay.querySelector?.('[data-verdok-sbs-alert="1"]');
    if (!strip) return;
    const realBanner = typeof document.getElementById === "function"
      ? document.getElementById(AGE_GUARD_BANNER_ID)
      : null;
    if (!realBanner) {
      strip.classList?.add?.("is-hidden");
      if (typeof strip.innerHTML === "string") strip.innerHTML = "";
      return;
    }
    const html = realBanner.innerHTML || "";
    const text = (realBanner.textContent || realBanner.innerText || "").trim();
    if (!html && !text) {
      strip.classList?.add?.("is-hidden");
      return;
    }
    strip.classList?.remove?.("is-hidden");
    if (html) strip.innerHTML = html;
    else strip.textContent = text;
  }

  function syncSltaSbsVerifStrip() {
    const overlay = typeof document.getElementById === "function"
      ? document.getElementById(SLTA_SBS_OVERLAY_ID)
      : null;
    if (!overlay) return;
    const strip = overlay.querySelector?.('[data-verdok-sbs-verif-strip="1"]');
    if (!strip) return;
    if (!isSupervisorPageUrl()) {
      strip.classList?.add?.("is-hidden");
      strip.classList?.remove?.("is-sup-only");
      strip.setAttribute?.("data-verdok-verif-sig", "");
      if (typeof strip.innerHTML === "string") strip.innerHTML = "";
      return;
    }

    const verifInfo = resolveFloatingInspectorVerifikatorInfo();
    const showReasonRow =
      verifInfo.status === "TMS" || Boolean(verifInfo.alasan) || verifInfo.docReasons.length > 0;
    const showSupNote = Boolean(verifInfo.alasanSupervisi);
    if (!showReasonRow && !showSupNote) {
      strip.classList?.add?.("is-hidden");
      strip.classList?.remove?.("is-sup-only");
      strip.setAttribute?.("data-verdok-verif-sig", "");
      if (typeof strip.innerHTML === "string") strip.innerHTML = "";
      return;
    }

    const sig = JSON.stringify([
      verifInfo.status || "",
      verifInfo.alasan || "",
      verifInfo.docReasons,
      verifInfo.alasanSupervisi || "",
    ]);
    if (strip.getAttribute?.("data-verdok-verif-sig") === sig) {
      return;
    }
    strip.setAttribute?.("data-verdok-verif-sig", sig);
    strip.classList?.remove?.("is-hidden");
    if (!showReasonRow && showSupNote) {
      strip.classList?.add?.("is-sup-only");
    } else {
      strip.classList?.remove?.("is-sup-only");
    }
    strip.innerHTML = "";

    if (showReasonRow) {
      const row = document.createElement("div");
      row.className = "verdok-sbs-verif-row";
      row.setAttribute("data-verdok-sbs-verif-field", "reason_box");

      const lbl = document.createElement("span");
      lbl.className = "verdok-sbs-verif-label";
      lbl.textContent = "⚠ Pesan TMS:";
      row.appendChild(lbl);

      const body = document.createElement("div");
      body.className = "verdok-sbs-verif-body";
      if (verifInfo.alasan) {
        const txt = document.createElement("span");
        txt.className = "verdok-sbs-verif-text";
        txt.setAttribute("data-verdok-sbs-verif-field", "alasan");
        txt.textContent = verifInfo.alasan;
        body.appendChild(txt);
      }
      if (verifInfo.docReasons.length > 0) {
        const ul = document.createElement("ul");
        ul.className = "verdok-sbs-verif-doc-list";
        ul.setAttribute("data-verdok-sbs-verif-field", "doc_reasons");
        for (const dr of verifInfo.docReasons) {
          const li = document.createElement("li");
          li.textContent = dr;
          ul.appendChild(li);
        }
        body.appendChild(ul);
      }
      if (!verifInfo.alasan && verifInfo.docReasons.length === 0) {
        const empty = document.createElement("span");
        empty.className = "verdok-sbs-verif-empty";
        empty.setAttribute("data-verdok-sbs-verif-field", "alasan_empty");
        empty.textContent = "(Pesan alasan TMS tidak tertulis / belum terbaca dari halaman)";
        body.appendChild(empty);
      }
      row.appendChild(body);

      const copyParts = [];
      if (verifInfo.alasan) copyParts.push(verifInfo.alasan);
      if (verifInfo.docReasons.length > 0) copyParts.push(...verifInfo.docReasons);
      const copyPayload = copyParts.join("\n");
      if (copyPayload) {
        const copyBtn = document.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "verdok-sbs-verif-copy";
        copyBtn.setAttribute("data-verdok-sbs-action", "copy-verif-reason");
        copyBtn.title = "Salin pesan TMS verifikator";
        copyBtn.textContent = "Salin";
        copyBtn.addEventListener("click", (ev) => {
          ev?.stopPropagation?.();
          void (async () => {
            const ok = await copyTextToClipboardSafe(copyPayload);
            showSbsToast(ok ? "✓ Pesan TMS tersalin!" : "⚠ Gagal menyalin pesan TMS", ok ? "success" : "warn");
          })();
        });
        row.appendChild(copyBtn);
      }
      strip.appendChild(row);
    }

    if (showSupNote) {
      const supNote = document.createElement("div");
      supNote.className = "verdok-sbs-verif-sup-note";
      supNote.setAttribute("data-verdok-sbs-verif-field", "alasan_supervisi");
      const supLbl = document.createElement("strong");
      supLbl.textContent = "Catatan Supervisi: ";
      supNote.appendChild(supLbl);
      const supBody = document.createElement("span");
      supBody.textContent = verifInfo.alasanSupervisi;
      supNote.appendChild(supBody);
      strip.appendChild(supNote);
    }
  }

  function showSbsToast(message, variant = "info", durationMs = 3200) {
    const msg = String(message || "").replace(/\s+/g, " ").trim().slice(0, 220);
    if (!msg) return false;
    const overlay = typeof document.getElementById === "function"
      ? document.getElementById(SLTA_SBS_OVERLAY_ID)
      : null;
    if (!overlay) return false;
    const stack = overlay.querySelector?.('[data-verdok-sbs-toast-stack="1"]');
    if (!stack || typeof document.createElement !== "function") return false;

    const now = Date.now();
    const lastAt = sbsRecentToastAt.get(msg) || 0;
    if (now - lastAt < 1800) return false;
    sbsRecentToastAt.set(msg, now);
    if (sbsRecentToastAt.size > 40) {
      for (const [k, ts] of Array.from(sbsRecentToastAt.entries())) {
        if (now - ts > 10000) sbsRecentToastAt.delete(k);
      }
    }

    const toast = document.createElement("div");
    const safeVariant =
      variant === "success" || variant === "warn" || variant === "error" ? variant : "info";
    toast.className = `verdok-sbs-toast is-${safeVariant}`;
    toast.setAttribute("role", "status");
    toast.setAttribute("data-verdok-sbs-toast", "1");
    toast.textContent = msg;
    stack.appendChild(toast);

    // Keep at most 3 stacked toasts
    while (stack.children && stack.children.length > 3) {
      removeDomNodeSafe(stack.children[0]);
    }
    setTimeout(() => {
      removeDomNodeSafe(toast);
    }, Math.max(800, Number(durationMs) || 3200));
    return true;
  }

  function mirrorExternalToastToSbs(node) {
    if (!node || node.nodeType !== 1) return;
    if (isInsideSltaSbsOverlay(node)) return;
    if (node.id === AGE_GUARD_BANNER_ID || node.id === AGE_GUARD_MODAL_ID || node.id === FLOATING_INSPECTOR_ID) {
      return;
    }
    const cls = String(node.className || "");
    if (cls.includes("verdok-")) return;
    const matchesToast = (el) => {
      if (!el || el.nodeType !== 1) return false;
      const role = String(el.getAttribute?.("role") || "").toLowerCase();
      if (role === "alert" || role === "status") return true;
      const c = String(el.className || "");
      return /toast|snack|alert|swal2-popup/i.test(c);
    };
    const targets = [];
    if (matchesToast(node)) targets.push(node);
    if (typeof node.querySelectorAll === "function") {
      try {
        for (const el of Array.from(node.querySelectorAll(LIST_TOAST_SELECTORS))) {
          if (!isInsideSltaSbsOverlay(el) && !String(el.className || "").includes("verdok-")) {
            targets.push(el);
          }
        }
      } catch {
        // ignore selector issues on stub DOM
      }
    }
    for (const el of targets.slice(0, 2)) {
      if (el.offsetParent === null) continue;
      const text = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
      if (!text || text.length < 3 || text.length > 260) continue;
      const c = `${el.className || ""}`;
      let variant = "info";
      if (/danger|error|gagal|invalid|ditolak/i.test(`${c} ${text}`)) variant = "error";
      else if (/warning|warn|perhatian|tahan|wajib/i.test(`${c} ${text}`)) variant = "warn";
      else if (/success|berhasil|tersimpan|sukses/i.test(`${c} ${text}`)) variant = "success";
      showSbsToast(text, variant, 3600);
    }
  }

  function isSltaSbsOverlayVisible() {
    return Boolean(
      typeof document.getElementById === "function" && document.getElementById(SLTA_SBS_OVERLAY_ID)
    );
  }

  function isInsideSltaSbsOverlay(el) {
    if (!el) return false;
    if (el.id === SLTA_SBS_OVERLAY_ID) return true;
    if (el.classList?.contains?.("verdok-sbs-iframe")) return true;
    return Boolean(el.closest?.(`#${SLTA_SBS_OVERLAY_ID}`));
  }

  function removeSltaSbsOverlay() {
    clearTimeout(sbsAutoOpenTimer);
    sbsAutoOpenTimer = null;
    const existing = typeof document.getElementById === "function"
      ? document.getElementById(SLTA_SBS_OVERLAY_ID)
      : null;
    const hadOverlay = Boolean(existing);
    if (existing) {
      const sbsFrames = existing.querySelectorAll?.(".verdok-sbs-iframe") || [];
      for (const frame of Array.from(sbsFrames)) {
        closePdfMagnifier(frame);
      }
      hideMagnifierLens();
      removeDomNodeSafe(existing);
    }
    syncFloatingInspectorDockState();
    const fiCard = typeof document.getElementById === "function"
      ? document.getElementById(FLOATING_INSPECTOR_ID)
      : null;
    if (fiCard) {
      fiCard.classList?.remove?.("is-sbs-docked");
      if (hadOverlay && !floatingInspectorState.dismissed && isSupervisorPageUrl()) {
        renderFloatingInspector();
      }
      const latestFiCard = typeof document.getElementById === "function"
        ? document.getElementById(FLOATING_INSPECTOR_ID)
        : null;
      if (latestFiCard) applyFloatingInspectorPosition(latestFiCard);
    }
    if (sbsSavedBodyOverflow !== null && document.body?.style) {
      document.body.style.overflow = sbsSavedBodyOverflow;
      sbsSavedBodyOverflow = null;
    }
    document.body?.classList?.remove?.("verdok-sbs-open");
    document.body?.classList?.remove?.("verdok-sbs-prefetching-select");
  }

  function resetSltaSbsState() {
    clearTimeout(sbsSyncTimer);
    sbsSyncTimer = null;
    sbsSyncDueAt = 0;
    removeSltaSbsOverlay();
    sbsDismissedApplicantKey = "";
    sbsLastApplicantKey = "";
    sbsAutoOpenedKeys.clear();
    sbsMatSelectOptionsCache.clear();
    sbsAutoLoadedOptionKeys.clear();
    sbsLoadingOptionsKinds.clear();
    sbsRecentToastAt.clear();
    sbsPaneOverrideHash.transkrip = "";
    sbsPaneOverrideHash.surat_lamaran = "";
  }

  function attachSbsKeyListener() {
    if (sbsKeyListenerAttached || typeof window?.addEventListener !== "function") return;
    sbsKeyListenerAttached = true;
    window.addEventListener("keydown", (ev) => {
      const configuredExitKey = actionShortcuts.exitOverlay;
      if (!configuredExitKey) return;
      const rawKey = ev?.key !== undefined && ev?.key !== "" ? ev.key : (ev?.code === "Space" ? " " : "");
      if (normalizeShortcutKey(rawKey) !== configuredExitKey) return;
      if (ev?.ctrlKey || ev?.metaKey || ev?.altKey) return;
      // Never let synthetic Escape (e.g. closeOpenSelectOverlay) close the 2-PDF overlay
      if (ev?.isTrusted === false) return;
      if (sbsLoadingOptionsKinds.size > 0 || Date.now() < sbsSuppressEscapeUntil) return;
      const overlay = document.getElementById?.(SLTA_SBS_OVERLAY_ID);
      if (!overlay) return;
      // Let Age Guard modal handle Escape first if open
      if (document.getElementById?.(AGE_GUARD_MODAL_ID)) return;
      // Let any open Angular Material select/dialog or Bootstrap/Swal modal handle Escape first
      const openPopup = Array.from(
        document.querySelectorAll?.(".cdk-overlay-pane, .modal.show, .swal2-container") || []
      ).some((p) => p && p.offsetParent !== null && !isInsideSltaSbsOverlay(p));
      if (openPopup) return;
      const targetTag = String(ev?.target?.tagName || "").toUpperCase();
      if (
        targetTag === "INPUT" ||
        targetTag === "TEXTAREA" ||
        targetTag === "SELECT" ||
        ev?.target?.isContentEditable
      ) {
        return;
      }
      ev.preventDefault?.();
      dismissSltaSbsForCurrentApplicant();
    });
  }

  function attachSbsChangeListener() {
    if (sbsChangeListenerAttached || typeof document?.addEventListener !== "function") return;
    sbsChangeListenerAttached = true;
    document.addEventListener("change", (ev) => {
      if (!sltaSideBySideEnabled || !isSltaSbsOverlayVisible()) return;
      if (isInsideSltaSbsOverlay(ev?.target)) return;
      scheduleSltaSbsSync(50);
    }, true);
  }

  function getSltaSbsDocButtons() {
    const buttons = Array.from(document.querySelectorAll("button"));
    let transkripBtn = null;
    let lamaranBtn = null;
    let hasExtraDoc = false;
    for (const b of buttons) {
      if (isInsideSltaSbsOverlay(b) || isInsideHighlightBar(b)) continue;
      const t = (b.innerText || b.textContent || "").trim();
      if (!t || DANGEROUS_EXPAND_TEXT_RE.test(t) || /^(?:Change\s+Password|Keluar)$/i.test(t)) continue;
      if (/Akreditasi|Disabilitas|Papua|OAP|Akta/i.test(t)) {
        hasExtraDoc = true;
      } else if (!transkripBtn && /Transkrip|Daftar\s+Nilai/i.test(t)) {
        transkripBtn = b;
      } else if (!lamaranBtn && /Surat\s+Lamaran|Surat\s+Pernyataan/i.test(t)) {
        lamaranBtn = b;
      }
    }
    // Live SSCASN Supervisor /detail: document triggers are <a class="btn">Lihat</a> inside table rows
    if (!transkripBtn || !lamaranBtn) {
      const trs = Array.from(document.querySelectorAll("table tbody tr"));
      for (const tr of trs) {
        if (isInsideSltaSbsOverlay(tr)) continue;
        const descText = String(tr.querySelector("td")?.innerText || tr.innerText || "").replace(/\s+/g, " ").trim();
        if (!descText) continue;
        const lihatEl = Array.from(tr.querySelectorAll("a, button")).find(
          (el) => el.offsetParent !== null && /^(?:lihat|preview)$/i.test(String(el.innerText || el.textContent || "").trim())
        );
        if (!lihatEl) continue;
        if (!transkripBtn && /Transkrip\s+nilai|Daftar\s+Nilai/i.test(descText)) {
          transkripBtn = lihatEl;
        } else if (!lamaranBtn && /Surat\s+Lamaran|Surat\s+Pernyataan/i.test(descText)) {
          lamaranBtn = lihatEl;
        } else if (/Akreditasi|Disabilitas|Papua|OAP|Akta/i.test(descText)) {
          hasExtraDoc = true;
        }
      }
    }
    return { transkripBtn, lamaranBtn, hasExtraDoc };
  }

  function getSltaSbsApplicantInfo() {
    const { transkripBtn, lamaranBtn, hasExtraDoc } = getSltaSbsDocButtons();
    const transkripViewer = findRealViewerForSbsKind("transkrip", transkripBtn);
    const lamaranViewer = findRealViewerForSbsKind("surat_lamaran", lamaranBtn);
    const hasTranskrip = Boolean(transkripBtn || transkripViewer);
    const hasLamaran = Boolean(lamaranBtn || lamaranViewer);
    if (hasExtraDoc || !hasTranskrip || !hasLamaran) {
      return {
        isSlta: false,
        eligible: false,
        key: window.location?.href || "",
        nama: "",
        transkripBtn,
        lamaranBtn,
        transkripViewer,
        lamaranViewer,
      };
    }

    let extracted = null;
    try {
      extracted = extractPageData();
    } catch {
      extracted = null;
    }
    const prodi = extracted?.prodi || "";
    const jabatan = extracted?.jabatan || "";
    const formasi = extracted?.formasi || "Umum";
    const jenjang = inferAgeGuardJenjang(prodi, jabatan);
    const isSlta = !jenjang || jenjang === "SLTA";
    const isS1Umum = jenjang === "S-1" && (!formasi || formasi === "Umum");
    const eligible = isSlta || isS1Umum;
    const key =
      extracted?.nik ||
      extracted?.noRegister ||
      lastDetailIdentity?.applicantKey ||
      window.location?.href ||
      "detail";
    const nama = extracted?.nama || lastDetailIdentity?.nama || "";
    return {
      isSlta,
      isS1Umum,
      eligible,
      key: String(key),
      nama: String(nama),
      jenjang: jenjang || "SLTA",
      formasi: String(formasi || "Umum"),
      transkripBtn,
      lamaranBtn,
      transkripViewer,
      lamaranViewer,
    };
  }

  function findRealViewerForSbsKind(kind, btn) {
    if (btn) {
      const strictScope = findSingleDocCardContainer(btn);
      if (strictScope && typeof strictScope.querySelectorAll === "function") {
        const scoped = Array.from(
          strictScope.querySelectorAll("iframe[src], embed[src], object[data]")
        ).find((el) => !isInsideSltaSbsOverlay(el) && el.offsetParent !== null && getViewerBaseUrl(el) && getViewerBaseUrl(el) !== "about:blank");
        if (scoped) return scoped;
      }
    }
    const viewers = Array.from(document.querySelectorAll("iframe[src], embed[src], object[data]"));
    for (const el of viewers) {
      if (isInsideSltaSbsOverlay(el) || el.offsetParent === null) continue;
      const base = getViewerBaseUrl(el);
      if (!base || base === "about:blank") continue;
      const dt = el.dataset?.verdokDocType || inferViewerDocType(el);
      const normDt = dt === "transkrip_slta" || dt === "akreditasi" ? "transkrip" : dt;
      if (normDt === kind) return el;
    }
    return null;
  }

  function findRealCardScopeForSbsKind(kind, btn, viewer) {
    if (btn) {
      const scope = findDocCardScopeForToggle(btn) || findSingleDocCardContainer(btn);
      if (scope) return scope;
    }
    if (viewer) {
      const scope = findSingleDocCardContainer(viewer);
      if (scope) return scope;
    }
    try {
      return findDocCardScopeByKind(kind);
    } catch {
      return null;
    }
  }

  function syncSbsIframeUrl(iframe, targetUrl) {
    if (!iframe) return;
    if (!iframe.dataset) iframe.dataset = {};
    if (!targetUrl) {
      if (iframe.dataset.verdokSbsUrl) {
        delete iframe.dataset.verdokSbsUrl;
        iframe.setAttribute("src", "about:blank");
      }
      return;
    }
    if (iframe.dataset.verdokSbsUrl === targetUrl) return;
    iframe.dataset.verdokSbsUrl = targetUrl;
    sbsLoadSeqCounter += 1;
    const seq = String(sbsLoadSeqCounter);
    iframe.dataset.verdokSbsLoadSeq = seq;
    // Reload via about:blank so Chromium's built-in PDF viewer re-parses fragment params on blob: URLs
    iframe.setAttribute("src", "about:blank");
    setTimeout(() => {
      if (typeof document.contains === "function" && !document.contains(iframe)) return;
      if (iframe.dataset?.verdokSbsLoadSeq !== seq) return;
      iframe.setAttribute("src", targetUrl);
    }, 30);
  }

  function dismissSltaSbsForCurrentApplicant() {
    if (sbsLastApplicantKey) {
      sbsDismissedApplicantKey = sbsLastApplicantKey;
    }
    removeSltaSbsOverlay();
    if (autoPdfMagnifierEnabled && isDetailPageUrl()) {
      schedulePdfViewerScan();
    }
  }

  function getRealCardToggleEl(scope) {
    if (!scope || scope === document || scope === document.body) return null;
    const dangerousBtn = Array.from(scope.querySelectorAll?.("button") || []).find((b) =>
      /SUBMIT\s+VERIFIKASI|SIMPAN\s+DRAF/i.test((b.innerText || "").trim())
    );
    if (dangerousBtn) return null;
    const checkboxes = Array.from(scope.querySelectorAll?.('input[type="checkbox"]') || []);
    if (checkboxes.length === 1) {
      const el = checkboxes[0];
      return { el, type: "checkbox", valid: Boolean(el.checked), disabled: Boolean(el.disabled) };
    }
    if (checkboxes.length === 0) {
      const switches = Array.from(scope.querySelectorAll?.('[role="switch"]') || []);
      if (switches.length === 1) {
        const el = switches[0];
        const disabled =
          Boolean(el.disabled) || el.getAttribute?.("aria-disabled") === "true";
        return { el, type: "switch", valid: el.getAttribute?.("aria-checked") === "true", disabled };
      }
    }
    return null;
  }

  const sbsToggleInFlightKinds = new Set();

  async function toggleRealCardValidSwitchFromSbs(kind, { viaShortcut = false } = {}) {
    if (sbsToggleInFlightKinds.has(kind)) {
      return { ok: false, busy: true };
    }
    sbsToggleInFlightKinds.add(kind);
    try {
      const info = getSltaSbsApplicantInfo();
      const btn = kind === "transkrip" ? info.transkripBtn : info.lamaranBtn;
      const viewer = kind === "transkrip" ? info.transkripViewer : info.lamaranViewer;
      const scope = findRealCardScopeForSbsKind(kind, btn, viewer);
      const toggle = getRealCardToggleEl(scope);
      const docLabel = kind === "transkrip" ? "Transkrip" : "Surat Lamaran";
      const shortcutLbl = formatShortcutKeyLabel(
        kind === "transkrip" ? actionShortcuts.toggleTranskrip : actionShortcuts.toggleLamaran
      );
      const keySuffix = viaShortcut && shortcutLbl ? ` (${shortcutLbl})` : "";
      if (!toggle || toggle.disabled) {
        scheduleSltaSbsSync(20);
        showSbsToast(`⚠ Toggle ${docLabel} tidak tersedia atau sedang disabled${keySuffix}`, "warn");
        return { ok: false, reason: "Toggle kartu tidak tersedia atau sedang disabled." };
      }
      const prevValid = toggle.valid;
      toggle.el.click?.();
      await sleep(60);
      const afterState = isCardToggleCurrentlyValid(scope);
      const ageGuardOpen = Boolean(document.getElementById?.(AGE_GUARD_MODAL_ID));
      if (!ageGuardOpen && afterState.ok && afterState.valid === prevValid) {
        const wrapper = toggle.el.closest?.('label, [role="switch"], .MuiSwitch-root');
        if (wrapper && wrapper !== toggle.el) {
          wrapper.click?.();
          await sleep(60);
        }
      }
      scheduleSltaSbsSync(20);
      const finalState = isCardToggleCurrentlyValid(scope);
      const changed = finalState.ok && finalState.valid !== prevValid;
      if (ageGuardOpen) {
        showSbsToast(`⛔ ${docLabel} ditahan oleh Guard — periksa peringatan!${keySuffix}`, "error");
      } else if (changed && finalState.valid) {
        showSbsToast(`✓ ${docLabel} diset Valid${keySuffix}`, "success");
      } else if (changed && !finalState.valid) {
        showSbsToast(`✗ ${docLabel} diset Tidak Valid${keySuffix}`, "warn");
      } else if (!changed) {
        showSbsToast(`⚠ Status ${docLabel} tidak berubah${keySuffix}`, "warn");
      }
      return {
        ok: finalState.ok,
        valid: finalState.valid,
        changed,
        blockedByGuard: ageGuardOpen,
      };
    } finally {
      sbsToggleInFlightKinds.delete(kind);
    }
  }

  function findRealTmsTextareaEl() {
    const allTas = typeof document.querySelectorAll === "function"
      ? Array.from(document.querySelectorAll("textarea")).filter((el) => !isInsideSltaSbsOverlay(el))
      : [];
    return allTas.find((el) => el && el.offsetParent !== null && !el.disabled) || allTas[0] || null;
  }

  function findRealFooterActionBtn(kind) {
    const re = kind === "submit" ? /^SUBMIT(?:\s+VERIFIKASI)?$/i : /^SIMPAN(?:\s+DRAF)?$/i;
    const buttons = Array.from(document.querySelectorAll("button"));
    for (const b of buttons) {
      if (isInsideSltaSbsOverlay(b) || isInsideHighlightBar(b)) continue;
      const cls = String(b.className || "");
      if (cls.includes("verdok-")) continue;
      const txt = getActionButtonVisibleText(b).trim();
      if (txt && re.test(txt)) return b;
    }
    return null;
  }

  const CONFIRM_AGREE_PRIMARY_RE = /\bsetuju(?:i)?\b/i;
  const CONFIRM_AGREE_EXACT_RE = /\bkonfirm(?:asi)?\s+setuju\b/i;
  const CONFIRM_AGREE_SECONDARY_RE = /\b(?:konfirmasi|konfirm|confirm)\b/i;
  const CONFIRM_DIALOG_DENY_RE =
    /\b(?:batal|tidak|cancel|no|tolak|kembali|tutup|close|draf|draft|hapus|delete|buka\s+kunci|lepas\s+kunci|change\s+password|keluar|logout|sign\s+out)\b/i;

  function isEditableKeyTarget(target) {
    if (!target) return false;
    const tag = String(target.tagName || "").toUpperCase();
    return (
      tag === "INPUT" ||
      tag === "TEXTAREA" ||
      tag === "SELECT" ||
      Boolean(target.isContentEditable)
    );
  }

  function hasOpenExternalPopupForShortcut() {
    if (document.getElementById?.(AGE_GUARD_MODAL_ID)) return true;
    const candidates = Array.from(
      document.querySelectorAll?.(
        '.cdk-overlay-pane, .modal.show, .swal2-container, [role="dialog"], [role="alertdialog"]'
      ) || []
    );
    return candidates.some((el) => {
      if (!el || isInsideSltaSbsOverlay(el)) return false;
      const id = String(el.id || "");
      const cls = String(el.className || "");
      if (id.startsWith("verdok") || cls.includes("verdok-")) return false;
      if (/\b(?:tooltip|snack-?bar|toast)\b/i.test(cls)) return false;
      if (
        typeof el.closest === "function" &&
        (el.closest(`#${AGE_GUARD_MODAL_ID}`) ||
          el.closest(`#${AGE_GUARD_BANNER_ID}`) ||
          el.closest(`#${FLOATING_INSPECTOR_ID}`))
      ) {
        return false;
      }
      if (!isElementVisibleForAction(el)) return false;
      if (hasViewerMediaInside(el)) return false;
      if (el.classList?.contains?.("cdk-overlay-pane")) {
        if (el.children && el.children.length === 0) return false;
        if (
          typeof el.querySelector === "function" &&
          el.querySelector(
            ".mat-tooltip, .mat-mdc-tooltip, .mat-snack-bar-container, .mat-mdc-snack-bar-container"
          ) &&
          !el.querySelector(
            '.mat-dialog-container, .mat-mdc-dialog-container, [role="dialog"], [role="alertdialog"], .mat-select-panel, .mat-mdc-select-panel, [role="listbox"]'
          )
        ) {
          return false;
        }
      }
      return true;
    });
  }

  function findEnclosingConfirmDialog(el) {
    const dlg = findEnclosingDialog(el);
    if (dlg) return dlg;
    if (typeof el?.closest !== "function") return null;
    const pane = el.closest(".cdk-overlay-pane, .modal.show, .swal2-container");
    if (!pane) return null;
    if (
      pane.classList?.contains?.("mat-select-panel") ||
      pane.classList?.contains?.("mat-mdc-select-panel") ||
      pane.getAttribute?.("role") === "listbox" ||
      pane.querySelector?.('.mat-select-panel, .mat-mdc-select-panel, [role="listbox"]')
    ) {
      return null;
    }
    return pane;
  }

  function findConfirmAgreeButton() {
    if (document.getElementById?.(AGE_GUARD_MODAL_ID)) return null;
    const buttons = Array.from(document.querySelectorAll?.('button, [role="button"], a') || []);
    let primary = null;
    let secondary = null;
    let fallback = null;
    let exactStandalone = null;
    for (let i = buttons.length - 1; i >= 0; i--) {
      const btn = buttons[i];
      if (!btn || !isElementVisibleForAction(btn)) continue;
      if (btn.disabled || btn.getAttribute?.("aria-disabled") === "true") continue;
      if (isInsideSltaSbsOverlay(btn) || isInsideHighlightBar(btn)) continue;
      if (
        typeof btn.closest === "function" &&
        (btn.closest(`#${AGE_GUARD_MODAL_ID}`) ||
          btn.closest(`#${AGE_GUARD_BANNER_ID}`) ||
          btn.closest(`#${FLOATING_INSPECTOR_ID}`))
      ) {
        continue;
      }
      const cls = String(btn.className || "");
      const id = String(btn.id || "");
      if (cls.includes("verdok-") || id.startsWith("verdok")) continue;

      const label = (getActionButtonVisibleText(btn) || btn.innerText || btn.textContent || "")
        .replace(/\s+/g, " ")
        .trim();
      if (!label) continue;
      if (CONFIRM_DIALOG_DENY_RE.test(label) || CANCEL_SUBMIT_LABEL_RE.test(label)) continue;

      const dialog = findEnclosingConfirmDialog(btn);
      if (!dialog) {
        if (!exactStandalone && CONFIRM_AGREE_EXACT_RE.test(label)) {
          exactStandalone = btn;
        }
        continue;
      }
      if (
        dialog.id === AGE_GUARD_MODAL_ID ||
        String(dialog.id || "").startsWith("verdok") ||
        String(dialog.className || "").includes("verdok-")
      ) {
        continue;
      }
      if (!isElementVisibleForAction(dialog)) continue;
      if (hasViewerMediaInside(dialog)) continue;

      if (CONFIRM_AGREE_PRIMARY_RE.test(label)) {
        primary = btn;
        break;
      }
      if (!secondary && CONFIRM_AGREE_SECONDARY_RE.test(label)) {
        secondary = btn;
      } else if (!fallback && CONFIRM_SUBMIT_LABEL_RE.test(label)) {
        fallback = btn;
      }
    }
    return primary || secondary || fallback || exactStandalone;
  }

  function triggerSubmitVerifikasi({ viaShortcut = false } = {}) {
    const realBtn = findRealFooterActionBtn("submit");
    const overlayVisible = isSltaSbsOverlayVisible();
    if (!realBtn || realBtn.disabled || realBtn.getAttribute?.("aria-disabled") === "true") {
      if (overlayVisible) {
        showSbsToast("⚠ Tombol Submit Verifikasi SSCASN tidak tersedia / disabled", "warn");
      }
      return { ok: false, reason: "Tombol Submit Verifikasi tidak tersedia / disabled." };
    }
    if (overlayVisible) {
      const submitLbl = formatShortcutKeyLabel(actionShortcuts.submitVerifikasi);
      showSbsToast(
        viaShortcut && submitLbl
          ? `📤 Memproses Submit Verifikasi... (${submitLbl})`
          : "📤 Memproses Submit Verifikasi...",
        "info"
      );
    }
    realBtn.click?.();
    // Keep 2-PDF mode open so cancelling the confirmation dialog leaves the user right here;
    // confirmation dialogs (.cdk-overlay-container / .modal / .swal2-container) render on top.
    return { ok: true };
  }

  function findDetailUnlockVerifikasiBtn() {
    return (
      Array.from(document.querySelectorAll?.('button, a, [role="button"]') || []).find(
        (b) => isElementVisibleForAction(b) && !findEnclosingDialog(b) && isDetailPageUnlockButton(b)
      ) || null
    );
  }

  function isFocusedNonVerdokInteractiveForSpace(target) {
    if (!target || typeof target !== "object") return false;
    const tag = String(target.tagName || "").toUpperCase();
    const role = String(target.getAttribute?.("role") || "").toLowerCase();
    const isInteractive =
      tag === "BUTTON" ||
      tag === "A" ||
      tag === "SUMMARY" ||
      role === "button" ||
      role === "switch" ||
      role === "checkbox" ||
      role === "radio" ||
      role === "option" ||
      role === "tab";
    if (!isInteractive) return false;
    const cls = String(target.className || "");
    const id = String(target.id || "");
    if (
      id.startsWith("verdok") ||
      cls.includes("verdok-") ||
      isInsideSltaSbsOverlay(target) ||
      isInsideHighlightBar(target) ||
      Boolean(target.closest?.(`#${FLOATING_INSPECTOR_ID}`))
    ) {
      return false;
    }
    return true;
  }

  function findSupervisorActionBtn(kind) {
    const re =
      kind === "setuju"
        ? /^(?:check\s+|done\s+)?SETUJU$/i
        : /^(?:VERIFIKASI\s+ULANG|KOREKSI)$/i;
    const buttons = Array.from(document.querySelectorAll("button"));
    for (const b of buttons) {
      if (isInsideVerdokOverlayOrUi(b)) continue;
      if (findEnclosingDialog(b)) continue;
      const cls = String(b.className || "");
      if (cls.includes("verdok-")) continue;
      const txt = getActionButtonVisibleText(b).trim();
      if (txt && re.test(txt)) return b;
    }
    return null;
  }

  function triggerSupervisorSetuju({ viaShortcut = false } = {}) {
    const realBtn = findSupervisorActionBtn("setuju");
    const overlayVisible = isSltaSbsOverlayVisible();
    if (!realBtn || realBtn.disabled || realBtn.getAttribute?.("aria-disabled") === "true") {
      if (overlayVisible) {
        showSbsToast("⚠ Tombol SETUJU SSCASN tidak tersedia / disabled", "warn");
      }
      return { ok: false, reason: "Tombol SETUJU tidak tersedia / disabled." };
    }
    if (overlayVisible) {
      const lbl = formatShortcutKeyLabel(supActionShortcuts.approveSetuju);
      showSbsToast(
        viaShortcut && lbl ? `✓ Membuka konfirmasi SETUJU... (${lbl})` : "✓ Membuka konfirmasi SETUJU...",
        "success"
      );
    }
    realBtn.click?.();
    return { ok: true };
  }

  function triggerSupervisorKoreksi({ viaShortcut = false } = {}) {
    const realBtn = findSupervisorActionBtn("koreksi");
    const overlayVisible = isSltaSbsOverlayVisible();
    if (!realBtn || realBtn.disabled || realBtn.getAttribute?.("aria-disabled") === "true") {
      if (overlayVisible) {
        showSbsToast("⚠ Tombol VERIFIKASI ULANG / KOREKSI tidak tersedia / disabled", "warn");
      }
      return { ok: false, reason: "Tombol VERIFIKASI ULANG / KOREKSI tidak tersedia / disabled." };
    }
    if (overlayVisible) {
      const lbl = formatShortcutKeyLabel(supActionShortcuts.requestKoreksi);
      showSbsToast(
        viaShortcut && lbl ? `↩ Membuka Verifikasi Ulang / Koreksi... (${lbl})` : "↩ Membuka Verifikasi Ulang / Koreksi...",
        "warn"
      );
    }
    realBtn.click?.();
    return { ok: true };
  }

  function triggerSupFillNoteShortcut({ viaShortcut = false } = {}) {
    try {
      chrome.runtime?.sendMessage?.({ type: "SUP_FILL_NOTE_SHORTCUT", viaShortcut });
    } catch {
      // ignore
    }
    if (isSltaSbsOverlayVisible()) {
      const lbl = formatShortcutKeyLabel(supActionShortcuts.fillNote);
      showSbsToast(viaShortcut && lbl ? `📋 Mengisi / menyalin Catatan Koreksi... (${lbl})` : "📋 Mengisi / menyalin Catatan Koreksi...", "info");
    }
    return { ok: true };
  }


  function handleActionShortcutKeydown(ev) {
    if (!ev || ev.defaultPrevented || ev.isTrusted === false || ev.repeat) return;
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    if (!isDetailPageUrl()) return;
    const rawKey = ev.key !== undefined && ev.key !== "" ? ev.key : (ev.code === "Space" ? " " : "");
    const key = normalizeShortcutKey(rawKey);
    if (!key) return;
    if (isEditableKeyTarget(ev.target)) return;

    if (isSupervisorPageUrl()) {
      if (supActionShortcuts.unlockSupervisi && key === supActionShortcuts.unlockSupervisi) {
        if (isSltaSbsOverlayVisible()) return;
        if (key === "escape" && activeMagnifierViewer && magnifierStates.get(activeMagnifierViewer)?.active) return;
        if (sbsLoadingOptionsKinds.size > 0 || Date.now() < sbsSuppressEscapeUntil) return;
        if (hasOpenExternalPopupForShortcut() || findConfirmAgreeButton()) return;
        const unlockBtn =
          Array.from(document.querySelectorAll?.('button, a, [role="button"]') || []).find(
            (b) =>
              isElementVisibleForAction(b) &&
              !findEnclosingDialog(b) &&
              (isDetailPageUnlockButton(b) || isDetailPageCloseButton(b))
          ) || null;
        if (!unlockBtn) return;
        ev.preventDefault?.();
        ev.stopPropagation?.();
        unlockBtn.click?.();
        return;
      }
      if (supActionShortcuts.confirmAction && key === supActionShortcuts.confirmAction) {
        const confirmBtn = findConfirmAgreeButton();
        if (confirmBtn) {
          ev.preventDefault?.();
          ev.stopPropagation?.();
          confirmBtn.click?.();
          return;
        }
      }
      if (supActionShortcuts.fillNote && key === supActionShortcuts.fillNote) {
        if (hasOpenExternalPopupForShortcut() || findConfirmAgreeButton()) return;
        ev.preventDefault?.();
        ev.stopPropagation?.();
        triggerSupFillNoteShortcut({ viaShortcut: true });
        return;
      }
      if (supActionShortcuts.approveSetuju && key === supActionShortcuts.approveSetuju) {
        if (hasOpenExternalPopupForShortcut() || findConfirmAgreeButton()) return;
        ev.preventDefault?.();
        ev.stopPropagation?.();
        triggerSupervisorSetuju({ viaShortcut: true });
        return;
      }
      if (supActionShortcuts.requestKoreksi && key === supActionShortcuts.requestKoreksi) {
        if (hasOpenExternalPopupForShortcut() || findConfirmAgreeButton()) return;
        ev.preventDefault?.();
        ev.stopPropagation?.();
        triggerSupervisorKoreksi({ viaShortcut: true });
        return;
      }
      if (supActionShortcuts.recheck && key === supActionShortcuts.recheck) {
        if (hasOpenExternalPopupForShortcut() || findConfirmAgreeButton()) return;
        if (key === " " && isFocusedNonVerdokInteractiveForSpace(ev.target)) return;
        ev.preventDefault?.();
        ev.stopPropagation?.();
        triggerFloatingInspectorRecheck({ viaShortcut: true });
        return;
      }
      if (
        (supActionShortcuts.inspectTranskrip && key === supActionShortcuts.inspectTranskrip) ||
        (supActionShortcuts.inspectLamaran && key === supActionShortcuts.inspectLamaran)
      ) {
        if (hasOpenExternalPopupForShortcut() || findConfirmAgreeButton()) return;
        const targetKind = key === supActionShortcuts.inspectTranskrip ? "transkrip" : "surat_lamaran";
        const availableKinds = getAvailableInspectorDocKinds();
        if (!availableKinds.includes(targetKind)) return;
        ev.preventDefault?.();
        ev.stopPropagation?.();
        openFloatingInspector({ docKind: targetKind });
        return;
      }
      return;
    }

    if (actionShortcuts.unlockVerifikasi && key === actionShortcuts.unlockVerifikasi) {
      if (isSltaSbsOverlayVisible()) return;
      if (key === "escape" && activeMagnifierViewer && magnifierStates.get(activeMagnifierViewer)?.active) return;
      if (sbsLoadingOptionsKinds.size > 0 || Date.now() < sbsSuppressEscapeUntil) return;
      if (hasOpenExternalPopupForShortcut() || findConfirmAgreeButton()) return;
      const unlockBtn = findDetailUnlockVerifikasiBtn();
      if (!unlockBtn) return;
      ev.preventDefault?.();
      ev.stopPropagation?.();
      unlockBtn.click?.();
      return;
    }

    if (actionShortcuts.confirmSetuju && key === actionShortcuts.confirmSetuju) {
      const confirmBtn = findConfirmAgreeButton();
      if (confirmBtn) {
        const label = (getActionButtonVisibleText(confirmBtn) || confirmBtn.innerText || confirmBtn.textContent || "")
          .replace(/\s+/g, " ")
          .trim();
        const confirmLbl = formatShortcutKeyLabel(actionShortcuts.confirmSetuju);
        ev.preventDefault?.();
        ev.stopPropagation?.();
        if (isSltaSbsOverlayVisible()) {
          showSbsToast(`✓ Konfirmasi ${label || "Setuju"}...${confirmLbl ? ` (${confirmLbl})` : ""}`, "success");
        }
        confirmBtn.click?.();
        return;
      }
    }

    if (
      (actionShortcuts.toggleTranskrip && key === actionShortcuts.toggleTranskrip) ||
      (actionShortcuts.toggleLamaran && key === actionShortcuts.toggleLamaran)
    ) {
      if (sbsLoadingOptionsKinds.size > 0) return;
      if (hasOpenExternalPopupForShortcut() || findConfirmAgreeButton()) return;
      const kind = key === actionShortcuts.toggleTranskrip ? "transkrip" : "surat_lamaran";
      ev.preventDefault?.();
      ev.stopPropagation?.();
      void toggleRealCardValidSwitchFromSbs(kind, { viaShortcut: true });
      return;
    }

    if (actionShortcuts.submitVerifikasi && key === actionShortcuts.submitVerifikasi) {
      if (sbsLoadingOptionsKinds.size > 0) return;
      if (hasOpenExternalPopupForShortcut() || findConfirmAgreeButton()) return;
      ev.preventDefault?.();
      ev.stopPropagation?.();
      triggerSubmitVerifikasi({ viaShortcut: true });
      return;
    }

    if (actionShortcuts.recheck && key === actionShortcuts.recheck) {
      if (sbsLoadingOptionsKinds.size > 0) return;
      if (hasOpenExternalPopupForShortcut() || findConfirmAgreeButton()) return;
      if (key === " " && isFocusedNonVerdokInteractiveForSpace(ev.target)) return;
      ev.preventDefault?.();
      ev.stopPropagation?.();
      triggerFloatingInspectorRecheck({ viaShortcut: true });
      return;
    }

    if (
      (actionShortcuts.inspectTranskrip && key === actionShortcuts.inspectTranskrip) ||
      (actionShortcuts.inspectLamaran && key === actionShortcuts.inspectLamaran)
    ) {
      if (sbsLoadingOptionsKinds.size > 0) return;
      if (hasOpenExternalPopupForShortcut() || findConfirmAgreeButton()) return;
      const targetKind = key === actionShortcuts.inspectTranskrip ? "transkrip" : "surat_lamaran";
      const availableKinds = getAvailableInspectorDocKinds();
      if (!availableKinds.includes(targetKind)) return;
      ev.preventDefault?.();
      ev.stopPropagation?.();
      if (
        !floatingInspectorState.dismissed &&
        !floatingInspectorState.minimized &&
        floatingInspectorState.activeDocKind === targetKind
      ) {
        return;
      }
      openFloatingInspector({ docKind: targetKind });
      return;
    }
  }

  function findRealTmsSelectForSbsCard(scope) {
    if (!scope || scope === document || scope === document.body) return null;
    const findSelectsInNode = (root) => {
      const raw = Array.from(
        root.querySelectorAll?.('mat-select, [role="combobox"], [aria-haspopup="listbox"], select') || []
      ).filter(
        (el) =>
          !isInsideSltaSbsOverlay(el) &&
          el.offsetParent !== null &&
          !el.disabled &&
          el.getAttribute?.("aria-disabled") !== "true" &&
          !el.classList?.contains?.("mat-select-disabled")
      );
      return raw.filter((el) => !raw.some((other) => other !== el && other.contains?.(el)));
    };

    let selects = findSelectsInNode(scope);
    if (!selects.length) {
      let parent = scope.parentElement;
      for (let depth = 0; depth < 3 && parent && parent !== document.body; depth++) {
        const pCbs = parent.querySelectorAll?.('input[type="checkbox"]') || [];
        const pSws = parent.querySelectorAll?.('[role="switch"]') || [];
        if (!(pCbs.length === 1 || (pCbs.length === 0 && pSws.length === 1))) break;
        const hasDanger = Array.from(parent.querySelectorAll?.("button") || []).some((b) =>
          /SUBMIT\s+VERIFIKASI|SIMPAN\s+DRAF/i.test((b.innerText || "").trim())
        );
        if (hasDanger) break;
        const found = findSelectsInNode(parent);
        if (found.length) {
          selects = found;
          break;
        }
        parent = parent.parentElement;
      }
    }

    let selectEl = selects.length === 1 ? selects[0] : null;
    if (!selectEl && selects.length > 1) {
      const matched = selects.filter((el) =>
        /Alasan\s+Tidak\s+Valid|Pilih\s+Alasan/i.test(getTriggerContextText(el))
      );
      if (matched.length === 1) selectEl = matched[0];
    }
    if (!selectEl) return null;

    if (selectEl.tagName === "SELECT") {
      const opts = Array.from(selectEl.options || []).map((o) => ({
        value: String(o.value ?? ""),
        text: normalizeOptionText(o.text || o.textContent || ""),
      }));
      const curOpt = selectEl.options?.[selectEl.selectedIndex];
      return {
        el: selectEl,
        isNative: true,
        currentText: normalizeOptionText(curOpt?.text || curOpt?.textContent || ""),
        currentValue: String(selectEl.value ?? ""),
        options: opts,
      };
    }

    const valueEl = selectEl.querySelector?.(".mat-select-value-text, .mat-select-value");
    const currentText = normalizeOptionText(valueEl ? valueEl.textContent : selectEl.textContent);
    const cacheKey = `${sbsLastApplicantKey || "detail"}|${getDocCardKindFromScope(scope) || "doc"}`;
    return {
      el: selectEl,
      isNative: false,
      currentText,
      currentValue: currentText,
      options: sbsMatSelectOptionsCache.get(cacheKey) || null,
      cacheKey,
    };
  }

  function findOpenedMatSelectPanel(selectEl) {
    const selectId = selectEl?.id || "";
    const controlsIds = [];
    const ariaControls = selectEl?.getAttribute?.("aria-controls");
    if (ariaControls) controlsIds.push(...ariaControls.split(/\s+/).filter(Boolean));
    if (selectId) controlsIds.push(`${selectId}-panel`);
    for (const pid of controlsIds) {
      const byId = document.getElementById?.(pid);
      if (byId && byId.offsetParent !== null) {
        const opts = Array.from(byId.querySelectorAll('mat-option, [role="option"]')).filter(
          (o) => o.offsetParent !== null
        );
        if (opts.length) return { panel: byId, options: opts };
      }
    }
    const panes = Array.from(document.querySelectorAll?.(".cdk-overlay-pane, [role='listbox']") || []).filter(
      (p) => p.offsetParent !== null && !isInsideSltaSbsOverlay(p)
    );
    for (let i = panes.length - 1; i >= 0; i--) {
      const opts = Array.from(panes[i].querySelectorAll('mat-option, [role="option"]')).filter(
        (o) => o.offsetParent !== null
      );
      if (opts.length) return { panel: panes[i], options: opts };
    }
    return null;
  }

  async function loadMatSelectOptionsForSbs(kind, { force = false, silent = false } = {}) {
    // Serialize Angular CDK overlay opens so two <mat-select>s never collide
    if (sbsLoadingOptionsKinds.size > 0 || sbsAutoSelectingTmsCount > 0) return false;
    // Never disturb an already-open popup/dialog
    const existingPopup = Array.from(
      document.querySelectorAll?.(".cdk-overlay-pane, .modal.show, .swal2-container") || []
    ).some((p) => p && p.offsetParent !== null && !isInsideSltaSbsOverlay(p));
    if (existingPopup) return false;

    const info = getSltaSbsApplicantInfo();
    const btn = kind === "transkrip" ? info.transkripBtn : info.lamaranBtn;
    const viewer = kind === "transkrip" ? info.transkripViewer : info.lamaranViewer;
    const scope = findRealCardScopeForSbsKind(kind, btn, viewer);
    const sel = findRealTmsSelectForSbsCard(scope);
    if (!sel || sel.isNative) return false;
    if (!force && sbsMatSelectOptionsCache.has(sel.cacheKey)) {
      return true;
    }
    sbsAutoLoadedOptionKeys.add(sel.cacheKey);
    sbsLoadingOptionsKinds.add(kind);
    const shouldAddHideClass =
      Boolean(silent) && !document.body?.classList?.contains?.("verdok-sbs-prefetching-select");
    if (shouldAddHideClass) document.body?.classList?.add?.("verdok-sbs-prefetching-select");
    let openedPanel = null;
    try {
      sel.el.click?.();
      const found = await waitForCondition(() => findOpenedMatSelectPanel(sel.el), 1200, 40);
      openedPanel = found?.panel || null;
      if (found?.options?.length) {
        const list = found.options
          .map((o) => normalizeOptionText(o.textContent || o.innerText || ""))
          .filter(Boolean)
          .map((t) => ({ value: t, text: t }));
        sbsMatSelectOptionsCache.set(sel.cacheKey, list);
        closeOpenSelectOverlay(found.panel);
        await waitForCondition(
          () => !document.contains?.(found.panel) || found.panel.offsetParent === null,
          400,
          25
        );
        scheduleSltaSbsSync(30);
        return true;
      }
      return false;
    } finally {
      const panelToClose =
        openedPanel && document.contains?.(openedPanel) && openedPanel.offsetParent !== null
          ? openedPanel
          : !openedPanel
            ? findOpenedMatSelectPanel(sel.el)?.panel || null
            : null;
      if (panelToClose) {
        closeOpenSelectOverlay(panelToClose);
        await waitForCondition(
          () => !document.contains?.(panelToClose) || panelToClose.offsetParent === null,
          300,
          25
        );
      }
      if (shouldAddHideClass) document.body?.classList?.remove?.("verdok-sbs-prefetching-select");
      sbsLoadingOptionsKinds.delete(kind);
      // Kick sync so a second invalid card (if any) can preload next in sequence
      if (sltaSideBySideEnabled && isSltaSbsOverlayVisible()) {
        scheduleSltaSbsSync(50);
      }
    }
  }

  async function applyRealCardTmsReasonFromSbs(kind, selectedValue) {
    const info = getSltaSbsApplicantInfo();
    const btn = kind === "transkrip" ? info.transkripBtn : info.lamaranBtn;
    const viewer = kind === "transkrip" ? info.transkripViewer : info.lamaranViewer;
    const scope = findRealCardScopeForSbsKind(kind, btn, viewer);
    const sel = findRealTmsSelectForSbsCard(scope);
    const docLabel = kind === "transkrip" ? "Transkrip" : "Surat Lamaran";
    if (!sel) {
      scheduleSltaSbsSync(20);
      showSbsToast(`⚠ Dropdown alasan ${docLabel} tidak ditemukan`, "error");
      return { ok: false, reason: "Dropdown Alasan Tidak Valid tidak ditemukan." };
    }
    if (sel.isNative) {
      sel.el.value = selectedValue;
      sel.el.dispatchEvent?.(new Event("input", { bubbles: true }));
      sel.el.dispatchEvent?.(new Event("change", { bubbles: true }));
      scheduleSltaSbsSync(30);
      const optObj = Array.isArray(sel.options) ? sel.options.find((o) => o.value === selectedValue) : null;
      showSbsToast(`✓ Alasan ${docLabel}: ${optObj?.text || selectedValue}`, "info");
      return { ok: true, selected: selectedValue };
    }
    const targetText = normalizeOptionText(selectedValue);
    if (!targetText) return { ok: false, reason: "Opsi kosong." };
    const shouldAddHideClass = !document.body?.classList?.contains?.("verdok-sbs-prefetching-select");
    if (shouldAddHideClass) document.body?.classList?.add?.("verdok-sbs-prefetching-select");
    let openedPanel = null;
    try {
      sel.el.click?.();
      const found = await waitForCondition(() => findOpenedMatSelectPanel(sel.el), 1200, 40);
      openedPanel = found?.panel || null;
      if (!found?.options?.length) {
        showSbsToast(`⚠ Opsi dropdown ${docLabel} tidak terbuka`, "error");
        return { ok: false, reason: "Opsi dropdown SSCASN tidak terbuka." };
      }
      const matchOpt =
        found.options.find((o) => optionTextsEqual(o.textContent || o.innerText || "", targetText)) ||
        found.options.find((o) => optionMatchesTarget(o.textContent || o.innerText || "", targetText));
      if (!matchOpt) {
        closeOpenSelectOverlay(found.panel);
        await waitForCondition(
          () => !document.contains?.(found.panel) || found.panel.offsetParent === null,
          400,
          25
        );
        showSbsToast(`⚠ Opsi "${targetText}" tidak ditemukan`, "error");
        return { ok: false, reason: `Opsi "${targetText}" tidak ditemukan.` };
      }
      matchOpt.click?.();
      await waitForCondition(
        () => !document.contains?.(found.panel) || found.panel.offsetParent === null,
        400,
        25
      );
      scheduleSltaSbsSync(40);
      const picked = normalizeOptionText(matchOpt.textContent || matchOpt.innerText || "");
      showSbsToast(`✓ Alasan ${docLabel}: ${picked}`, "info");
      return { ok: true, selected: picked };
    } finally {
      const panelToClose =
        openedPanel && document.contains?.(openedPanel) && openedPanel.offsetParent !== null
          ? openedPanel
          : !openedPanel
            ? findOpenedMatSelectPanel(sel.el)?.panel || null
            : null;
      if (panelToClose) {
        closeOpenSelectOverlay(panelToClose);
        await waitForCondition(
          () => !document.contains?.(panelToClose) || panelToClose.offsetParent === null,
          300,
          25
        );
      }
      if (shouldAddHideClass) document.body?.classList?.remove?.("verdok-sbs-prefetching-select");
    }
  }

  function clickRealHighlightAction(viewerEl, action) {
    if (!viewerEl || !action) return false;
    const bar = findHighlightBarForViewer(viewerEl);
    const btn = bar?.querySelector?.(`[data-verdok-hl-action="${action}"]`);
    if (btn && typeof btn.click === "function") {
      btn.click();
      scheduleSltaSbsSync(60);
      return true;
    }
    return false;
  }

  function scheduleAutoOpenSltaSbsDocs(info) {
    clearTimeout(sbsAutoOpenTimer);
    sbsAutoOpenTimer = null;
    const needTr = Boolean(info.transkripBtn && !info.transkripViewer && !sbsAutoOpenedKeys.has(`${info.key}|transkrip`));
    const needSl = Boolean(info.lamaranBtn && !info.lamaranViewer && !sbsAutoOpenedKeys.has(`${info.key}|surat_lamaran`));
    if (!needTr && !needSl) return;

    sbsAutoOpenTimer = setTimeout(() => {
      if (!sltaSideBySideEnabled || !isDetailPageUrl()) return;
      if (sbsDismissedApplicantKey && sbsDismissedApplicantKey === info.key) return;
      // Wait if Auto SLTA is currently fetching a PDF via openDocButtonAndFetchPdf
      if (activeDocFetchCount > 0) {
        scheduleSltaSbsSync(350);
        return;
      }
      const cur = getSltaSbsApplicantInfo();
      if (!cur.eligible || cur.key !== info.key) return;
      let clickedAny = false;
      const safeClickDocBtn = (btn, kind) => {
        const k = `${cur.key}|${kind}`;
        if (!btn || sbsAutoOpenedKeys.has(k)) return;
        const txt = (btn.innerText || btn.textContent || "").trim();
        if (!txt || DANGEROUS_EXPAND_TEXT_RE.test(txt)) return;
        sbsAutoOpenedKeys.add(k);
        btn.click();
        clickedAny = true;
      };
      if (!cur.transkripViewer) safeClickDocBtn(cur.transkripBtn, "transkrip");
      if (!cur.lamaranViewer) safeClickDocBtn(cur.lamaranBtn, "surat_lamaran");
      if (clickedAny) {
        scheduleSltaSbsSync(260);
      }
    }, 550);
  }

  function createSbsPaneEl(kind, titleText, jumpSpecs) {
    const pane = document.createElement("section");
    pane.className = "verdok-sbs-pane";
    pane.setAttribute("data-verdok-sbs-pane", kind);

    const head = document.createElement("div");
    head.className = "verdok-sbs-pane-head";

    const titleWrap = document.createElement("div");
    titleWrap.className = "verdok-sbs-pane-title-wrap";
    const title = document.createElement("span");
    title.className = "verdok-sbs-pane-title";
    title.textContent = titleText;
    const status = document.createElement("button");
    status.setAttribute("type", "button");
    status.setAttribute("role", "switch");
    status.setAttribute("aria-checked", "false");
    status.className = "verdok-sbs-status";
    status.setAttribute("data-verdok-sbs-status", kind);
    status.setAttribute("data-verdok-sbs-switch", kind);
    const shortcutKey = formatShortcutKeyLabel(
      kind === "transkrip" ? actionShortcuts.toggleTranskrip : actionShortcuts.toggleLamaran
    );
    status.setAttribute(
      "title",
      shortcutKey
        ? `Switch Valid / Tidak Valid untuk ${titleText} (Shortcut: ${shortcutKey})`
        : `Switch Valid / Tidak Valid untuk ${titleText}`
    );
    const track = document.createElement("span");
    track.className = "verdok-sbs-switch-track";
    const thumb = document.createElement("span");
    thumb.className = "verdok-sbs-switch-thumb";
    track.appendChild(thumb);
    const labelEl = document.createElement("span");
    labelEl.className = "verdok-sbs-switch-label";
    labelEl.setAttribute("data-verdok-sbs-switch-label", kind);
    labelEl.textContent = "—";
    const keyEl = document.createElement("span");
    keyEl.className = `verdok-sbs-switch-key${shortcutKey ? "" : " is-hidden"}`;
    keyEl.setAttribute("data-verdok-sbs-switch-key", kind);
    keyEl.setAttribute("aria-hidden", "true");
    keyEl.textContent = shortcutKey;
    status.appendChild(track);
    status.appendChild(labelEl);
    status.appendChild(keyEl);
    status.addEventListener("click", (ev) => {
      ev?.preventDefault?.();
      ev?.stopPropagation?.();
      void toggleRealCardValidSwitchFromSbs(kind);
    });
    titleWrap.appendChild(title);
    titleWrap.appendChild(status);

    const actions = document.createElement("div");
    actions.className = "verdok-sbs-pane-actions";

    const arsirBtn = document.createElement("button");
    arsirBtn.setAttribute("type", "button");
    arsirBtn.className = "verdok-sbs-btn is-hidden";
    arsirBtn.setAttribute("data-verdok-sbs-hl", `${kind}:annotated`);
    arsirBtn.textContent = "Arsir";
    arsirBtn.addEventListener("click", (ev) => {
      ev?.preventDefault?.();
      ev?.stopPropagation?.();
      const info = getSltaSbsApplicantInfo();
      const viewer = kind === "transkrip" ? info.transkripViewer : info.lamaranViewer;
      clickRealHighlightAction(viewer, "annotated");
    });

    const asliBtn = document.createElement("button");
    asliBtn.setAttribute("type", "button");
    asliBtn.className = "verdok-sbs-btn is-hidden";
    asliBtn.setAttribute("data-verdok-sbs-hl", `${kind}:original`);
    asliBtn.textContent = "Asli";
    asliBtn.addEventListener("click", (ev) => {
      ev?.preventDefault?.();
      ev?.stopPropagation?.();
      const info = getSltaSbsApplicantInfo();
      const viewer = kind === "transkrip" ? info.transkripViewer : info.lamaranViewer;
      clickRealHighlightAction(viewer, "original");
    });

    actions.appendChild(arsirBtn);
    actions.appendChild(asliBtn);

    const magHost = document.createElement("div");
    magHost.className = "verdok-sbs-mag-host is-hidden";
    magHost.setAttribute("data-verdok-sbs-mag-host", kind);
    actions.appendChild(magHost);

    for (const spec of jumpSpecs) {
      const jb = document.createElement("button");
      jb.setAttribute("type", "button");
      jb.className = "verdok-sbs-btn";
      jb.setAttribute("data-verdok-sbs-jump", `${kind}:${spec.id}`);
      jb.setAttribute("data-verdok-sbs-hash", spec.hash);
      jb.textContent = spec.label;
      jb.addEventListener("click", (ev) => {
        ev?.preventDefault?.();
        ev?.stopPropagation?.();
        sbsPaneOverrideHash[kind] = spec.hash;
        syncSltaSbsOverlay();
        const curIframe = document.getElementById?.(SLTA_SBS_OVERLAY_ID)?.querySelector?.(`[data-verdok-sbs-iframe="${kind}"]`);
        if (curIframe) {
          scrollMagnifierToPage(curIframe, spec.page || 1, spec.hash);
        }
      });
      actions.appendChild(jb);
    }

    head.appendChild(titleWrap);
    head.appendChild(actions);

    const tmsRow = document.createElement("div");
    tmsRow.className = "verdok-sbs-tms-row is-hidden";
    tmsRow.setAttribute("data-verdok-sbs-tms-row", kind);
    const tmsLabel = document.createElement("span");
    tmsLabel.className = "verdok-sbs-tms-label";
    tmsLabel.textContent = "Alasan Tidak Valid:";
    const tmsSelect = document.createElement("select");
    tmsSelect.className = "verdok-sbs-select";
    tmsSelect.setAttribute("data-verdok-sbs-select", kind);
    tmsSelect.addEventListener("focus", () => {
      void loadMatSelectOptionsForSbs(kind);
    });
    tmsSelect.addEventListener("change", () => {
      const val = String(tmsSelect.value || "");
      if (val) {
        void applyRealCardTmsReasonFromSbs(kind, val);
      }
    });
    const tmsReloadBtn = document.createElement("button");
    tmsReloadBtn.setAttribute("type", "button");
    tmsReloadBtn.className = "verdok-sbs-btn is-hidden";
    tmsReloadBtn.setAttribute("data-verdok-sbs-select-reload", kind);
    tmsReloadBtn.setAttribute("title", "Muat ulang opsi alasan dari dropdown SSCASN");
    tmsReloadBtn.textContent = "↻";
    tmsReloadBtn.addEventListener("click", (ev) => {
      ev?.preventDefault?.();
      ev?.stopPropagation?.();
      void loadMatSelectOptionsForSbs(kind, { force: true });
    });
    tmsRow.appendChild(tmsLabel);
    tmsRow.appendChild(tmsSelect);
    tmsRow.appendChild(tmsReloadBtn);

    const body = document.createElement("div");
    body.className = "verdok-sbs-body";
    const placeholder = document.createElement("div");
    placeholder.className = "verdok-sbs-placeholder";
    placeholder.setAttribute("data-verdok-sbs-placeholder", kind);
    placeholder.textContent = "Membuka PDF...";
    const iframe = document.createElement("iframe");
    iframe.className = "verdok-sbs-iframe is-hidden";
    iframe.setAttribute("data-verdok-sbs-iframe", kind);
    iframe.setAttribute("title", titleText);
    iframe.setAttribute("src", "about:blank");

    body.appendChild(placeholder);
    body.appendChild(iframe);
    pane.appendChild(head);
    pane.appendChild(tmsRow);
    pane.appendChild(body);
    return pane;
  }

  function ensureSltaSbsOverlayEl() {
    let overlay = document.getElementById?.(SLTA_SBS_OVERLAY_ID);
    if (overlay) return overlay;
    if (!document.body || typeof document.createElement !== "function") return null;

    injectStyles();
    attachSbsKeyListener();
    attachSbsChangeListener();

    overlay = document.createElement("div");
    overlay.id = SLTA_SBS_OVERLAY_ID;
    overlay.setAttribute("role", "region");
    overlay.setAttribute("aria-label", "Mode 2 PDF Kiri-Kanan SLTA / S1 Umum");

    const topbar = document.createElement("div");
    topbar.className = "verdok-sbs-topbar";

    const topLeft = document.createElement("div");
    topLeft.className = "verdok-sbs-top-left";
    const topTitle = document.createElement("span");
    topTitle.className = "verdok-sbs-title";
    topTitle.setAttribute("data-verdok-sbs-title", "1");
    topTitle.textContent = "📑 Mode 2 PDF SLTA";
    const topApplicant = document.createElement("span");
    topApplicant.className = "verdok-sbs-applicant";
    topApplicant.setAttribute("data-verdok-sbs-applicant", "1");
    topLeft.appendChild(topTitle);
    topLeft.appendChild(topApplicant);

    const topRight = document.createElement("div");
    topRight.className = "verdok-sbs-top-right";
    const hint = document.createElement("span");
    hint.className = "verdok-sbs-hint";
    hint.textContent = "Kiri: Transkrip • Kanan: Lamaran";

    const inspectorBtn = document.createElement("button");
    inspectorBtn.setAttribute("type", "button");
    inspectorBtn.className = "verdok-sbs-top-btn";
    inspectorBtn.setAttribute("data-verdok-sbs-inspector", "1");
    inspectorBtn.textContent = "📋 Ringkasan";
    inspectorBtn.addEventListener("click", (ev) => {
      ev?.preventDefault?.();
      ev?.stopPropagation?.();
      const card = document.getElementById?.(FLOATING_INSPECTOR_ID);
      const isCurrentlyDocked = Boolean(
        card && !floatingInspectorState.dismissed && !floatingInspectorState.minimized
      );
      if (isCurrentlyDocked) {
        floatingInspectorState.dismissed = true;
        removeFloatingInspector();
      } else {
        openFloatingInspector({ docKind: "transkrip" });
      }
    });

    const exitBtn = document.createElement("button");
    exitBtn.setAttribute("type", "button");
    exitBtn.className = "verdok-sbs-top-btn is-exit";
    exitBtn.setAttribute("data-verdok-sbs-exit", "1");
    const exitLbl = formatShortcutKeyLabel(actionShortcuts.exitOverlay);
    exitBtn.setAttribute("title", exitLbl ? `Kembali ke Halaman Asli (Shortcut: ${exitLbl})` : "Kembali ke Halaman Asli");
    exitBtn.textContent = exitLbl ? `↺ Halaman Asli (${exitLbl})` : "↺ Halaman Asli";
    exitBtn.addEventListener("click", (ev) => {
      ev?.preventDefault?.();
      ev?.stopPropagation?.();
      dismissSltaSbsForCurrentApplicant();
    });

    topRight.appendChild(hint);
    topRight.appendChild(inspectorBtn);
    topRight.appendChild(exitBtn);

    topbar.appendChild(topLeft);
    topbar.appendChild(topRight);

    const grid = document.createElement("div");
    grid.className = "verdok-sbs-grid";
    grid.appendChild(
      createSbsPaneEl("transkrip", "📄 Transkrip / Daftar Nilai", [
        { id: "p1", page: 1, label: "Hal 1", hash: "#navpanes=0&page=1&view=Fit" },
      ])
    );
    grid.appendChild(
      createSbsPaneEl("surat_lamaran", "📝 Surat Lamaran & Pernyataan", [
        { id: "p1", page: 1, label: "Hal 1", hash: "#navpanes=0&page=1&view=FitH" },
        { id: "last", page: 999, label: "Hal 2 / TTD", hash: "#navpanes=0&page=999&view=FitH,9999" },
      ])
    );

    const footer = document.createElement("div");
    footer.className = "verdok-sbs-footer";

    const taWrap = document.createElement("div");
    taWrap.className = "verdok-sbs-ta-wrap is-hidden";
    taWrap.setAttribute("data-verdok-sbs-ta-wrap", "1");
    const taLabel = document.createElement("span");
    taLabel.className = "verdok-sbs-ta-label";
    taLabel.textContent = "Keterangan TMS:";
    const taEl = document.createElement("textarea");
    taEl.className = "verdok-sbs-textarea";
    taEl.setAttribute("rows", "2");
    taEl.setAttribute("placeholder", "Isi keterangan alasan tidak memenuhi syarat (sinkron langsung ke SSCASN)...");
    taEl.setAttribute("data-verdok-sbs-textarea", "1");
    taEl.addEventListener("input", () => {
      const realTa = findRealTmsTextareaEl();
      if (!realTa) return;
      const val = String(taEl.value || "");
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement?.prototype || {}, "value")?.set;
      if (setter) setter.call(realTa, val);
      else realTa.value = val;
      realTa.dispatchEvent?.(new Event("input", { bubbles: true }));
      realTa.dispatchEvent?.(new Event("change", { bubbles: true }));
    });
    taWrap.appendChild(taLabel);
    taWrap.appendChild(taEl);

    const actionRow = document.createElement("div");
    actionRow.className = "verdok-sbs-action-row";
    const summaryPill = document.createElement("span");
    summaryPill.className = "verdok-sbs-summary-pill";
    summaryPill.setAttribute("data-verdok-sbs-summary-pill", "1");
    summaryPill.textContent = "• Menunggu status...";

    const actionBtns = document.createElement("div");
    actionBtns.className = "verdok-sbs-action-btns";
    const draftBtn = document.createElement("button");
    draftBtn.setAttribute("type", "button");
    draftBtn.className = "verdok-sbs-action-btn is-draft";
    draftBtn.setAttribute("data-verdok-sbs-draft", "1");
    draftBtn.textContent = "Simpan Draf";
    draftBtn.addEventListener("click", (ev) => {
      ev?.preventDefault?.();
      ev?.stopPropagation?.();
      if (isSupervisorPageUrl()) {
        triggerSupervisorKoreksi({ viaShortcut: false });
        return;
      }
      const realBtn = findRealFooterActionBtn("draft");
      if (!realBtn || realBtn.disabled) {
        showSbsToast("⚠ Tombol Simpan Draf SSCASN tidak tersedia / disabled", "warn");
        return;
      }
      showSbsToast("💾 Mengirim Simpan Draf...", "info");
      realBtn.click?.();
    });
    const submitBtn = document.createElement("button");
    submitBtn.setAttribute("type", "button");
    submitBtn.className = "verdok-sbs-action-btn is-submit";
    submitBtn.setAttribute("data-verdok-sbs-submit", "1");
    if (isSupervisorPageUrl()) {
      const kLbl = formatShortcutKeyLabel(supActionShortcuts.requestKoreksi);
      draftBtn.setAttribute("title", kLbl ? `Verifikasi Ulang / Koreksi (Shortcut: ${kLbl})` : "Verifikasi Ulang / Koreksi");
      draftBtn.textContent = kLbl ? `KOREKSI (${kLbl})` : "KOREKSI";
      const sLbl = formatShortcutKeyLabel(supActionShortcuts.approveSetuju);
      submitBtn.setAttribute("title", sLbl ? `Setuju Supervisi (Shortcut: ${sLbl})` : "Setuju Supervisi");
      submitBtn.textContent = sLbl ? `SETUJU (${sLbl})` : "SETUJU";
    } else {
      const submitLbl = formatShortcutKeyLabel(actionShortcuts.submitVerifikasi);
      submitBtn.setAttribute("title", submitLbl ? `Submit Verifikasi (Shortcut: ${submitLbl})` : "Submit Verifikasi");
      submitBtn.textContent = submitLbl ? `Submit Verifikasi (${submitLbl})` : "Submit Verifikasi";
    }
    submitBtn.addEventListener("click", (ev) => {
      ev?.preventDefault?.();
      ev?.stopPropagation?.();
      if (isSupervisorPageUrl()) {
        triggerSupervisorSetuju({ viaShortcut: false });
        return;
      }
      triggerSubmitVerifikasi({ viaShortcut: false });
    });
    actionBtns.appendChild(draftBtn);
    actionBtns.appendChild(submitBtn);
    actionRow.appendChild(summaryPill);
    actionRow.appendChild(actionBtns);

    const verifStrip = document.createElement("div");
    verifStrip.className = "verdok-sbs-verif-strip is-hidden";
    verifStrip.setAttribute("data-verdok-sbs-verif-strip", "1");

    footer.appendChild(taWrap);
    footer.appendChild(verifStrip);
    footer.appendChild(actionRow);

    const alertStrip = document.createElement("div");
    alertStrip.className = "verdok-sbs-alert-strip is-hidden";
    alertStrip.setAttribute("role", "alert");
    alertStrip.setAttribute("data-verdok-sbs-alert", "1");

    const toastStack = document.createElement("div");
    toastStack.className = "verdok-sbs-toast-stack";
    toastStack.setAttribute("data-verdok-sbs-toast-stack", "1");

    overlay.appendChild(topbar);
    overlay.appendChild(alertStrip);
    overlay.appendChild(grid);
    overlay.appendChild(footer);
    overlay.appendChild(toastStack);
    document.body.appendChild(overlay);
    document.body?.classList?.add?.("verdok-sbs-open");
    if (sbsLoadingOptionsKinds.size === 0 && sbsAutoSelectingTmsCount === 0) {
      closeStaleMatSelectOverlays();
    }

    if (sbsSavedBodyOverflow === null && document.body?.style) {
      sbsSavedBodyOverflow = document.body.style.overflow || "";
      document.body.style.overflow = "hidden";
    }
    return overlay;
  }

  function updateSbsPane(overlay, kind, realViewer, btn, defaultHash) {
    const iframe = overlay.querySelector?.(`[data-verdok-sbs-iframe="${kind}"]`);
    const placeholder = overlay.querySelector?.(`[data-verdok-sbs-placeholder="${kind}"]`);
    const statusEl = overlay.querySelector?.(`[data-verdok-sbs-status="${kind}"]`);
    const arsirBtn = overlay.querySelector?.(`[data-verdok-sbs-hl="${kind}:annotated"]`);
    const asliBtn = overlay.querySelector?.(`[data-verdok-sbs-hl="${kind}:original"]`);
    const magHost = overlay.querySelector?.(`[data-verdok-sbs-mag-host="${kind}"]`);

    const scope = findRealCardScopeForSbsKind(kind, btn, realViewer);
    const toggleInfo = getRealCardToggleEl(scope);
    const labelEl = overlay.querySelector?.(`[data-verdok-sbs-switch-label="${kind}"]`);
    if (statusEl) {
      statusEl.classList?.remove?.("is-valid", "is-invalid");
      if (toggleInfo) {
        statusEl.disabled = Boolean(toggleInfo.disabled);
        statusEl.setAttribute?.("aria-checked", toggleInfo.valid ? "true" : "false");
        const nextText = toggleInfo.valid ? "Valid" : "Tidak Valid";
        if (toggleInfo.valid) {
          statusEl.classList?.add?.("is-valid");
        } else {
          statusEl.classList?.add?.("is-invalid");
        }
        if (labelEl) labelEl.textContent = nextText;
        else statusEl.textContent = nextText;
      } else {
        statusEl.disabled = true;
        statusEl.setAttribute?.("aria-checked", "false");
        if (labelEl) labelEl.textContent = "—";
        else statusEl.textContent = "—";
      }
    }

    // Per-pane Alasan Tidak Valid dropdown synced with real SSCASN card
    const tmsRow = overlay.querySelector?.(`[data-verdok-sbs-tms-row="${kind}"]`);
    const tmsSelect = overlay.querySelector?.(`[data-verdok-sbs-select="${kind}"]`);
    const tmsReloadBtn = overlay.querySelector?.(`[data-verdok-sbs-select-reload="${kind}"]`);
    const isInvalid = Boolean(toggleInfo && !toggleInfo.valid);
    if (tmsRow && tmsSelect) {
      if (isInvalid) {
        tmsRow.classList?.remove?.("is-hidden");
        const realSel = findRealTmsSelectForSbsCard(scope);
        if (realSel) {
          tmsSelect.disabled = false;
          if (tmsReloadBtn) {
            if (realSel.isNative) tmsReloadBtn.classList?.add?.("is-hidden");
            else tmsReloadBtn.classList?.remove?.("is-hidden");
          }
          const opts = Array.isArray(realSel.options) ? realSel.options : [];
          const sig = `${realSel.isNative ? "n" : "m"}|${realSel.currentValue}|${opts.map((o) => `${o.value}:${o.text}`).join("||")}`;
          if (tmsSelect.dataset?.verdokSbsOptSig !== sig) {
            if (!tmsSelect.dataset) tmsSelect.dataset = {};
            tmsSelect.dataset.verdokSbsOptSig = sig;
            if (typeof tmsSelect.innerHTML === "string") {
              tmsSelect.innerHTML = "";
            }
            if (Array.isArray(tmsSelect.children)) {
              tmsSelect.children.length = 0;
            }
            const addOpt = (val, text, selected) => {
              const opt = document.createElement("option");
              opt.value = val;
              opt.textContent = text;
              opt.setAttribute?.("value", val);
              if (selected) {
                opt.selected = true;
                opt.setAttribute?.("selected", "selected");
              }
              tmsSelect.appendChild(opt);
            };
            const curIsPlaceholder = isPlaceholderReasonText(realSel.currentText);
            if (!opts.length) {
              const placeholderText = realSel.currentText || "— Pilih Alasan Tidak Valid (klik untuk muat) —";
              const optVal = curIsPlaceholder ? "" : realSel.currentText;
              addOpt(optVal, placeholderText, true);
              tmsSelect.value = realSel.isNative ? realSel.currentValue : optVal;
            } else {
              const exactCurrent = opts.find(
                (o) =>
                  o.value === realSel.currentValue ||
                  (realSel.currentText && optionTextsEqual(o.text, realSel.currentText))
              );
              const fallbackPlaceholder =
                curIsPlaceholder && !exactCurrent
                  ? opts.find((o) => isPlaceholderReasonText(o.text))
                  : null;
              const selectedOpt = exactCurrent || fallbackPlaceholder;
              if (!realSel.isNative && !selectedOpt) {
                addOpt("", realSel.currentText || "— Pilih Alasan Tidak Valid —", true);
              }
              for (const o of opts) {
                const isSel = Boolean(selectedOpt && o === selectedOpt);
                addOpt(o.value, o.text, isSel);
              }
              tmsSelect.value = realSel.isNative
                ? realSel.currentValue
                : (selectedOpt ? selectedOpt.value : "");
            }
          }
          // Silently preload <mat-select> options right when row becomes visible so 1st click already has all options!
          if (
            !realSel.isNative &&
            !opts.length &&
            sbsLoadingOptionsKinds.size === 0 &&
            sbsAutoSelectingTmsCount === 0 &&
            !sbsAutoLoadedOptionKeys.has(realSel.cacheKey)
          ) {
            void loadMatSelectOptionsForSbs(kind, { silent: true });
          }
        } else {
          tmsSelect.disabled = true;
          if (tmsReloadBtn) tmsReloadBtn.classList?.add?.("is-hidden");
          if (tmsSelect.dataset?.verdokSbsOptSig !== "missing") {
            if (!tmsSelect.dataset) tmsSelect.dataset = {};
            tmsSelect.dataset.verdokSbsOptSig = "missing";
            if (typeof tmsSelect.innerHTML === "string") tmsSelect.innerHTML = "";
            if (Array.isArray(tmsSelect.children)) tmsSelect.children.length = 0;
            const opt = document.createElement("option");
            opt.value = "";
            opt.textContent = "Dropdown SSCASN belum tampil";
            tmsSelect.appendChild(opt);
            tmsSelect.value = "";
          }
        }
      } else {
        tmsRow.classList?.add?.("is-hidden");
      }
    }

    if (!realViewer) {
      if (arsirBtn) arsirBtn.classList?.add?.("is-hidden");
      if (asliBtn) asliBtn.classList?.add?.("is-hidden");
      if (magHost) magHost.classList?.add?.("is-hidden");
      if (iframe) {
        closePdfMagnifier(iframe);
        iframe.classList?.add?.("is-hidden");
        syncSbsIframeUrl(iframe, "");
      }
      if (placeholder) {
        placeholder.classList?.remove?.("is-hidden");
        placeholder.textContent = btn
          ? `Membuka ${kind === "transkrip" ? "Transkrip / Daftar Nilai" : "Surat Lamaran"}...`
          : `Dokumen ${kind === "transkrip" ? "Transkrip / Daftar Nilai" : "Surat Lamaran"} tidak ditemukan.`;
      }
      return;
    }

    const isHighlighted = realViewer.dataset?.verdokHighlightActive === "1" && Boolean(realViewer.dataset?.verdokAnnotatedUrl);
    const hlMode = isHighlighted && realViewer.dataset?.verdokHighlightMode !== "original" ? "annotated" : "original";
    const baseUrl =
      hlMode === "annotated" && realViewer.dataset?.verdokAnnotatedUrl
        ? realViewer.dataset.verdokAnnotatedUrl
        : realViewer.dataset?.verdokOriginalUrl || getViewerBaseUrl(realViewer);

    if (arsirBtn && asliBtn) {
      if (isHighlighted) {
        arsirBtn.classList?.remove?.("is-hidden");
        asliBtn.classList?.remove?.("is-hidden");
        if (hlMode === "annotated") {
          arsirBtn.classList?.add?.("is-active");
          asliBtn.classList?.remove?.("is-active");
        } else {
          arsirBtn.classList?.remove?.("is-active");
          asliBtn.classList?.add?.("is-active");
        }
      } else {
        arsirBtn.classList?.add?.("is-hidden");
        asliBtn.classList?.add?.("is-hidden");
      }
    }

    const activeHash = sbsPaneOverrideHash[kind] || realViewer.dataset?.verdokCurrentHash || defaultHash;
    const jumpBtns = Array.from(overlay.querySelectorAll?.(".verdok-sbs-btn") || []).filter((b) => {
      const j = b.getAttribute?.("data-verdok-sbs-jump") || "";
      return j.startsWith(`${kind}:`);
    });
    for (const jb of jumpBtns) {
      const jHash = jb.getAttribute?.("data-verdok-sbs-hash") || "";
      if (jHash && jHash === activeHash) {
        jb.classList?.add?.("is-active");
      } else {
        jb.classList?.remove?.("is-active");
      }
    }
    const targetUrl = baseUrl && baseUrl !== "about:blank" ? `${baseUrl}${activeHash}` : "";
    if (!targetUrl) {
      if (magHost) magHost.classList?.add?.("is-hidden");
      if (iframe) {
        closePdfMagnifier(iframe);
        iframe.classList?.add?.("is-hidden");
        syncSbsIframeUrl(iframe, "");
      }
      if (placeholder) {
        placeholder.classList?.remove?.("is-hidden");
        placeholder.textContent = "Menunggu URL PDF...";
      }
      return;
    }

    if (placeholder) placeholder.classList?.add?.("is-hidden");
    if (iframe) {
      if (!iframe.dataset) iframe.dataset = {};
      const prevHash = iframe.dataset.verdokCurrentHash || "";
      iframe.dataset.verdokOriginalUrl = realViewer.dataset?.verdokOriginalUrl || getViewerBaseUrl(realViewer) || baseUrl;
      iframe.dataset.verdokDocType = kind;
      iframe.dataset.verdokCurrentHash = activeHash;
      if (isHighlighted && realViewer.dataset?.verdokAnnotatedUrl) {
        iframe.dataset.verdokHighlightActive = "1";
        iframe.dataset.verdokHighlightMode = hlMode;
        iframe.dataset.verdokAnnotatedUrl = realViewer.dataset.verdokAnnotatedUrl;
        const cachedBase64 = viewerAnnotatedBase64.get(realViewer);
        if (cachedBase64) viewerAnnotatedBase64.set(iframe, cachedBase64);
      } else {
        delete iframe.dataset.verdokHighlightActive;
        delete iframe.dataset.verdokHighlightMode;
        delete iframe.dataset.verdokAnnotatedUrl;
        viewerAnnotatedBase64.delete(iframe);
      }

      iframe.classList?.remove?.("is-hidden");
      syncSbsIframeUrl(iframe, targetUrl);

      if (magHost) {
        magHost.classList?.remove?.("is-hidden");
        attachMagnifierControlsToBar(magHost, iframe);
      }

      const magState = magnifierStates.get(iframe);
      const currentMagUrl = magState?.loading ? (magState.loadingUrl || magState.url) : magState?.url;
      if ((magState?.active || magState?.loading) && currentMagUrl && currentMagUrl !== baseUrl) {
        openPdfMagnifier(iframe, { auto: false });
      } else if (magState?.active && magState.url === baseUrl && prevHash && prevHash !== activeHash) {
        const mPage = activeHash.match(/page=(\d+)/i);
        scrollMagnifierToPage(iframe, mPage ? Number(mPage[1]) : 1, activeHash);
      } else if (autoPdfMagnifierEnabled) {
        maybeAutoOpenPdfMagnifier(iframe);
      }
    }
  }

  function syncSltaSbsOverlay() {
    if (!isDetailPageUrl()) {
      resetSltaSbsState();
      return { ok: true, active: false, reason: "not_detail" };
    }
    if (!sltaSideBySideEnabled) {
      removeSltaSbsOverlay();
      return { ok: true, active: false, reason: "disabled" };
    }
    const info = getSltaSbsApplicantInfo();
    if (!info.eligible) {
      removeSltaSbsOverlay();
      return { ok: true, active: false, reason: "not_slta" };
    }
    if (sbsLastApplicantKey && sbsLastApplicantKey !== info.key) {
      sbsDismissedApplicantKey = "";
      sbsPaneOverrideHash.transkrip = "";
      sbsPaneOverrideHash.surat_lamaran = "";
    }
    sbsLastApplicantKey = info.key;
    if (sbsDismissedApplicantKey && sbsDismissedApplicantKey === info.key) {
      removeSltaSbsOverlay();
      return { ok: true, active: false, reason: "dismissed" };
    }

    const wasSbsVisible = isSltaSbsOverlayVisible();
    const overlay = ensureSltaSbsOverlayEl();
    if (!overlay) {
      return { ok: false, active: false, reason: "no_body" };
    }
    const titleEl = overlay.querySelector?.('[data-verdok-sbs-title="1"]');
    if (titleEl) {
      titleEl.textContent = info.jenjang === "S-1" ? "📑 Mode 2 PDF S1 Umum" : "📑 Mode 2 PDF SLTA";
    }
    const applicantEl = overlay.querySelector?.('[data-verdok-sbs-applicant="1"]');
    if (applicantEl) {
      applicantEl.textContent = info.nama ? `• ${info.nama}` : "";
    }

    updateSbsPane(overlay, "transkrip", info.transkripViewer, info.transkripBtn, PDF_VIEWER_PRESETS.transkrip.hash);
    updateSbsPane(overlay, "surat_lamaran", info.lamaranViewer, info.lamaranBtn, PDF_VIEWER_PRESETS.surat_lamaran.hash);

    // Sync footer TMS textarea + summary pill + draft/submit buttons
    const trToggle = getRealCardToggleEl(findRealCardScopeForSbsKind("transkrip", info.transkripBtn, info.transkripViewer));
    const slToggle = getRealCardToggleEl(findRealCardScopeForSbsKind("surat_lamaran", info.lamaranBtn, info.lamaranViewer));
    const anyInvalid = Boolean((trToggle && !trToggle.valid) || (slToggle && !slToggle.valid));
    const allValid = Boolean(trToggle?.valid && slToggle?.valid);
    const realTa = findRealTmsTextareaEl();
    const taWrap = overlay.querySelector?.('[data-verdok-sbs-ta-wrap="1"]');
    const taEl = overlay.querySelector?.('[data-verdok-sbs-textarea="1"]');
    if (taWrap && taEl) {
      const realTaVal = String(realTa?.value || "");
      const showTa = Boolean(anyInvalid || realTaVal.trim());
      if (showTa) {
        taWrap.classList?.remove?.("is-hidden");
        taEl.disabled = !realTa || Boolean(realTa.disabled);
        const isFocused = typeof document.activeElement !== "undefined" && document.activeElement === taEl;
        if (!isFocused && taEl.value !== realTaVal) {
          taEl.value = realTaVal;
        }
      } else {
        taWrap.classList?.add?.("is-hidden");
      }
    }
    const summaryPill = overlay.querySelector?.('[data-verdok-sbs-summary-pill="1"]');
    if (summaryPill) {
      summaryPill.classList?.remove?.("is-ms", "is-tms", "is-warn");
      if (isSupervisorPageUrl()) {
        const supBody = String(document.body?.innerText || "");
        const dec = parseVerifikatorDecisionFromText(supBody);
        const fiVerif = resolveFloatingInspectorVerifikatorInfo();
        const stVal = dec.status || fiVerif.status;
        const byName = dec.nama || fiVerif.nama;
        const byWaktu = dec.waktu || fiVerif.waktu;
        const actorTxt = byName && byWaktu ? `${byName} · ${byWaktu}` : byName || byWaktu;
        const supConc = floatingInspectorState.supervisiConclusion;
        const concSuffix =
          supConc?.action === "SETUJU"
            ? " → ✓ Boleh SETUJU"
            : supConc?.action === "KOREKSI"
              ? " → ⛔ KOREKSI"
              : supConc?.action === "CEK_MANUAL"
                ? " → ⚠ Cek Manual"
                : "";
        if (supConc?.tone === "ok") summaryPill.classList?.add?.("is-ms");
        else if (supConc?.tone === "koreksi") summaryPill.classList?.add?.("is-tms");
        else if (supConc?.tone === "warn") summaryPill.classList?.add?.("is-warn");
        else if (stVal === "MS") summaryPill.classList?.add?.("is-ms");
        else if (stVal === "TMS") summaryPill.classList?.add?.("is-tms");
        if (stVal === "MS") {
          summaryPill.textContent = (actorTxt ? `✓ Verifikator: MS • ${actorTxt}` : "✓ Verifikator: SELESAI - MS") + concSuffix;
        } else if (stVal === "TMS") {
          summaryPill.textContent = (actorTxt ? `⚠ Verifikator: TMS • ${actorTxt}` : "⚠ Verifikator: SELESAI - TMS") + concSuffix;
        } else {
          summaryPill.textContent = (actorTxt ? `• Verifikator: ${actorTxt}` : "• Mode Supervisi") + concSuffix;
        }
        if (actorTxt) {
          summaryPill.setAttribute?.("title", `Verifikator: ${actorTxt}`);
        } else {
          summaryPill.removeAttribute?.("title");
        }
      } else if (allValid) {
        summaryPill.classList?.add?.("is-ms");
        summaryPill.textContent = "✓ 2 Dokumen Valid (MS)";
      } else if (anyInvalid) {
        summaryPill.classList?.add?.("is-tms");
        summaryPill.textContent = "⚠ Ada Dokumen Tidak Valid (TMS)";
      } else {
        summaryPill.textContent = "• Menunggu status dokumen";
      }
    }
    const draftBtn = overlay.querySelector?.('[data-verdok-sbs-draft="1"]');
    const realDraft = isSupervisorPageUrl() ? findSupervisorActionBtn("koreksi") : findRealFooterActionBtn("draft");
    if (draftBtn) draftBtn.disabled = !realDraft || Boolean(realDraft.disabled);
    const submitBtn = overlay.querySelector?.('[data-verdok-sbs-submit="1"]');
    const realSubmit = isSupervisorPageUrl() ? findSupervisorActionBtn("setuju") : findRealFooterActionBtn("submit");
    if (submitBtn) submitBtn.disabled = !realSubmit || Boolean(realSubmit.disabled);
    if (isSupervisorPageUrl()) {
      const supConc = floatingInspectorState.supervisiConclusion;
      draftBtn?.classList?.toggle?.("is-sup-recommended-koreksi", supConc?.action === "KOREKSI");
      submitBtn?.classList?.toggle?.("is-sup-recommended-ok", supConc?.action === "SETUJU");
    } else {
      draftBtn?.classList?.remove?.("is-sup-recommended-koreksi");
      submitBtn?.classList?.remove?.("is-sup-recommended-ok");
    }

    syncFloatingInspectorDockState();
    syncSltaSbsAlertBanner();
    syncSltaSbsVerifStrip();
    if (!wasSbsVisible && isSupervisorPageUrl()) {
      const existingFi = typeof document.getElementById === "function"
        ? document.getElementById(FLOATING_INSPECTOR_ID)
        : null;
      if (existingFi && !floatingInspectorState.dismissed) {
        renderFloatingInspector();
      }
    }
    scheduleAutoOpenSltaSbsDocs(info);
    return { ok: true, active: true, key: info.key, jenjang: info.jenjang };
  }

  function scheduleSltaSbsSync(delayMs = 120) {
    const dueAt = Date.now() + delayMs;
    if (sbsSyncTimer && sbsSyncDueAt > 0 && sbsSyncDueAt <= dueAt) {
      return;
    }
    clearTimeout(sbsSyncTimer);
    sbsSyncDueAt = dueAt;
    sbsSyncTimer = setTimeout(() => {
      sbsSyncTimer = null;
      sbsSyncDueAt = 0;
      syncSltaSbsOverlay();
    }, delayMs);
  }

  function setSltaSideBySideEnabled(enabled) {
    const next = Boolean(enabled);
    sltaSideBySideEnabled = next;
    if (!next) {
      clearTimeout(sbsSyncTimer);
      sbsSyncTimer = null;
      sbsSyncDueAt = 0;
      removeSltaSbsOverlay();
      return { ok: true, enabled: false, active: false };
    }
    sbsDismissedApplicantKey = "";
    const syncRes = syncSltaSbsOverlay();
    return {
      ok: true,
      enabled: true,
      active: Boolean(syncRes?.active),
      reason: syncRes?.reason || "",
      jenjang: syncRes?.jenjang || "",
    };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === "EXTRACT_SSCASN_DATA") {
      try {
        sendResponse({ ok: true, data: extractPageData() });
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
      return true;
    }

    if (msg?.type === "FETCH_DOC_BLOB") {
      fetchDocumentAsBase64(msg.url)
        .then((res) => sendResponse({ ok: true, ...res }))
        .catch((err) => sendResponse({ ok: false, error: String(err) }));
      return true;
    }

    if (msg?.type === "OPEN_AND_FETCH_DOC_BUTTON") {
      openDocButtonAndFetchPdf(msg.buttonText, Boolean(msg.autoClose), msg.excludeUrls || [])
        .then((res) => sendResponse({ ok: true, ...res }))
        .catch((err) => sendResponse({ ok: false, error: String(err) }));
      return true;
    }

    if (msg?.type === "EXPAND_KTP_SECTION") {
      expandKtpSection({ waitForImg: Boolean(msg.waitForImg) })
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: String(err) }));
      return true;
    }

    if (msg?.type === "FILL_TMS_TEXTAREA") {
      sendResponse(
        fillTmsTextarea(msg.text || "", {
          append: Boolean(msg.append),
          scroll: msg.scroll !== false,
        })
      );
      return true;
    }

    if (msg?.type === "UPDATE_FLOATING_INSPECTOR") {
      try {
        sendResponse(updateFloatingInspector(msg));
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
      return true;
    }

    if (msg?.type === "OPEN_FLOATING_INSPECTOR") {
      try {
        sendResponse(openFloatingInspector({ docKind: msg.docKind || "", tab: msg.tab || "" }));
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
      return true;
    }

    if (msg?.type === "GET_FLOATING_INSPECTOR_STATE") {
      const resolvedApplicant = resolveFloatingInspectorApplicantInfo();
      sendResponse({
        ok: true,
        applicantKey: floatingInspectorState.applicantKey,
        applicantNama: resolvedApplicant.nama,
        applicantTglLahir: resolvedApplicant.tglLahir,
        applicantTglLahirDisplay: resolvedApplicant.tglLahirDisplay,
        activeDocKind: floatingInspectorState.activeDocKind,
        activeTab: floatingInspectorState.activeTab,
        collapsedGroups: { ...floatingInspectorState.collapsedGroups },
        minimized: floatingInspectorState.minimized,
        dismissed: floatingInspectorState.dismissed,
        availableDocs: getAvailableInspectorDocKinds(),
        findings: getCombinedFindingsForDoc(floatingInspectorState.activeDocKind),
      });
      return true;
    }

    if (msg?.type === "APPLY_PDF_HIGHLIGHTS") {
      try {
        sendResponse(applyPdfHighlights(msg));
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
      return true;
    }

    if (msg?.type === "APPLY_KTP_HIGHLIGHTS") {
      try {
        sendResponse(applyKtpHighlights(msg));
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
      return true;
    }

    if (msg?.type === "CLEAR_DOC_HIGHLIGHTS") {
      try {
        sendResponse(clearDocHighlights());
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
      return true;
    }

    if (msg?.type === "SET_AUTO_PDF_MAGNIFIER") {
      try {
        sendResponse(setAutoPdfMagnifierEnabled(Boolean(msg.enabled)));
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
      return true;
    }

    if (msg?.type === "SET_SLTA_SIDE_BY_SIDE") {
      try {
        sendResponse(setSltaSideBySideEnabled(Boolean(msg.enabled)));
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
      return true;
    }

    if (msg?.type === "SET_ACTION_SHORTCUTS") {
      try {
        sendResponse(applyActionShortcuts(msg.shortcuts));
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
      return true;
    }

    if (msg?.type === "SET_DOC_VALID") {
      setDocumentValid(msg.buttonText || "")
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, reason: String(err) }));
      return true;
    }

    if (msg?.type === "SET_SURAT_LAMARAN_VALID") {
      setSuratLamaranValid(msg.buttonText || "")
        .then((res) => {
          if (sltaSideBySideEnabled) scheduleSltaSbsSync(50);
          sendResponse(res);
        })
        .catch((err) => sendResponse({ ok: false, reason: String(err) }));
      return true;
    }

    if (msg?.type === "SELECT_DOC_TMS_REASON") {
      sbsAutoSelectingTmsCount += 1;
      selectDocumentTmsReason({
        docKind: msg.docKind || "",
        buttonText: msg.buttonText || "",
        optionText: msg.optionText || "",
      })
        .then((res) => {
          if (sltaSideBySideEnabled) {
            scheduleSltaSbsSync(40);
            if (res?.ok && !res.alreadySelected) {
              const docLabel = msg.docKind === "surat_lamaran" ? "Surat Lamaran" : "Transkrip";
              showSbsToast(`📌 Alasan ${docLabel} otomatis: ${res.selected || msg.optionText}`, "info");
            }
          }
          sendResponse(res);
        })
        .catch((err) => sendResponse({ ok: false, reason: String(err) }))
        .finally(() => {
          sbsAutoSelectingTmsCount = Math.max(0, sbsAutoSelectingTmsCount - 1);
          if (sltaSideBySideEnabled && isSltaSbsOverlayVisible()) {
            scheduleSltaSbsSync(50);
          }
        });
      return true;
    }

    if (msg?.type === "REFRESH_DASHBOARD_BADGES") {
      if (typeof msg.hideKhusus === "boolean") {
        hideKhusus = msg.hideKhusus;
      }
      badgeDashboardCards(true).then(() => sendResponse({ ok: true }));
      return true;
    }

    if (msg?.type === "APPLY_SLTA_UMUM_FILTER") {
      applySltaUmumFilter(msg.statusFilter)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: String(err) }));
      return true;
    }

    if (msg?.type === "APPLY_S1_UMUM_FILTER") {
      applyS1UmumFilter(msg.targetJabatan || "ALL_S1", msg.statusFilter)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: String(err) }));
      return true;
    }

    if (msg?.type === "GET_SSCASN_PAGE_STATE") {
      try {
        sendResponse({
          ok: true,
          state: getSscasnPageState(msg.knownDetailKey || "", {
            mode: msg.mode || "slta",
            targetJabatan: msg.targetJabatan || "ALL_S1",
            statusFilter: msg.statusFilter,
            koreksiOnly: Boolean(msg.koreksiOnly),
            excludeNiks: msg.excludeNiks || [],
            excludeRegs: msg.excludeRegs || [],
            previousNiks: msg.previousNiks || [],
            autoClaim: Boolean(msg.autoClaim),
            armFastClaim: msg.armFastClaim || null,
            armFastRoam: msg.armFastRoam || null,
          }),
        });
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
      return true;
    }

    if (msg?.type === "ARM_FAST_CLAIM") {
      try {
        syncFastClaimConfig({ ...msg, enabled: true });
        if (isListPageUrl() && fastClaimConfig.enabled) {
          tryFastClaimOnList("arm");
        }
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
      return true;
    }

    if (msg?.type === "STOP_FAST_CLAIM") {
      try {
        stopRapidBurstSweep();
        clearApiDirectRuntime({ disableHook: true });
        disarmFastClaim();
        disarmFastRoam();
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
      return true;
    }

    if (msg?.type === "PRELOCK_ONE_SLTA_APPLICANT") {
      try {
        const requestId = `pl_${Date.now()}_${++preLockReqSeq}`;
        const timeoutMs = Math.max(4000, Math.min(60000, Number(msg.timeoutMs) || PRELOCK_RELAY_TIMEOUT_MS));
        const timer = setTimeout(() => {
          const entry = pendingPreLockResolvers.get(requestId);
          if (!entry) return;
          pendingPreLockResolvers.delete(requestId);
          try {
            window.postMessage({ source: "verdok-content", type: "VERDOK_API_PRELOCK_CANCEL", requestId }, "*");
          } catch {
            // ignore
          }
          entry.resolve({ ok: false, code: "timeout", error: "Timeout pre-lock API SSCASN" });
        }, timeoutMs);
        pendingPreLockResolvers.set(requestId, {
          timer,
          resolve: (res) => {
            try {
              sendResponse(res);
            } catch {
              // channel already closed
            }
          },
        });
        window.postMessage(
          {
            source: "verdok-content",
            type: "VERDOK_API_PRELOCK_RUN",
            requestId,
            progressId: String(msg.progressId || ""),
            filterReq: msg.filterReq || null,
            apiBase: msg.apiBase || "",
            mode: msg.mode || "slta",
            targetJabatan: msg.targetJabatan || "ALL_S1",
            isSupervisor: typeof msg.isSupervisor === "boolean" ? msg.isSupervisor : isSupervisorListUrl(),
            statusFilter: String(msg.statusFilter || "ALL").toUpperCase(),
            pickOrder: normalizePickOrder(msg.pickOrder),
            genderFilter: normalizeGenderFilter(msg.genderFilter),
            excludeNiks: Array.isArray(msg.excludeNiks) ? msg.excludeNiks : [],
            excludeRegs: Array.isArray(msg.excludeRegs) ? msg.excludeRegs : [],
            maxSweeps: Number(msg.maxSweeps) || 25,
            maxWins: Number(msg.maxWins) || 1,
            pollDelayMs: Number.isFinite(Number(msg.pollDelayMs)) ? Number(msg.pollDelayMs) : 60,
          },
          "*"
        );
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
      return true;
    }

    if (msg?.type === "RECLAIM_PREBOOK_APPLICANTS") {
      try {
        const requestId = `rc_${Date.now()}_${++reclaimReqSeq}`;
        const timeoutMs = Math.max(4000, Math.min(25000, Number(msg.timeoutMs) || 22000));
        const timer = setTimeout(() => {
          const entry = pendingReclaimResolvers.get(requestId);
          if (!entry) return;
          pendingReclaimResolvers.delete(requestId);
          entry.resolve({ ok: false, code: "timeout", error: "Timeout re-claim cadangan API SSCASN" });
        }, timeoutMs);
        pendingReclaimResolvers.set(requestId, {
          timer,
          resolve: (res) => {
            try {
              sendResponse(res);
            } catch {
              // channel already closed
            }
          },
        });
        window.postMessage(
          {
            source: "verdok-content",
            type: "VERDOK_API_RECLAIM_PREBOOK",
            requestId,
            apiBase: msg.apiBase || "",
            isSupervisor: typeof msg.isSupervisor === "boolean" ? msg.isSupervisor : isSupervisorListUrl(),
            concurrency: Number(msg.concurrency) || 2,
            items: Array.isArray(msg.items) ? msg.items : [],
          },
          "*"
        );
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
      return true;
    }

    if (msg?.type === "SUP_LOOKUP_BY_NIK") {
      try {
        const requestId = `nk_${Date.now()}_${++nikLookupReqSeq}`;
        const timeoutMs = Math.max(4000, Math.min(30000, Number(msg.timeoutMs) || 25000));
        const timer = setTimeout(() => {
          const entry = pendingNikLookupResolvers.get(requestId);
          if (!entry) return;
          pendingNikLookupResolvers.delete(requestId);
          entry.resolve({ ok: false, code: "timeout", error: "Timeout cari NIK via filter API SSCASN" });
        }, timeoutMs);
        pendingNikLookupResolvers.set(requestId, {
          timer,
          resolve: (res) => {
            try {
              sendResponse(res);
            } catch {
              // channel already closed
            }
          },
        });
        window.postMessage(
          {
            source: "verdok-content",
            type: "VERDOK_API_LOOKUP_BY_NIK",
            requestId,
            apiBase: msg.apiBase || "",
            rekrutmenId: msg.rekrutmenId || "",
            byJenisPengadaanId: msg.byJenisPengadaanId || "",
            filterReq: msg.filterReq || null,
            isSupervisor: typeof msg.isSupervisor === "boolean" ? msg.isSupervisor : true,
            concurrency: Number(msg.concurrency) || 2,
            timeoutMs,
            niks: Array.isArray(msg.niks) ? msg.niks : [],
          },
          "*"
        );
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
      return true;
    }

    if (msg?.type === "CANCEL_PRELOCK_API") {
      try {
        window.postMessage({ source: "verdok-content", type: "VERDOK_API_PRELOCK_CANCEL" }, "*");
        for (const [reqId, entry] of pendingPreLockResolvers.entries()) {
          clearTimeout(entry.timer);
          pendingPreLockResolvers.delete(reqId);
          entry.resolve({ ok: false, cancelled: true, error: "Pre-lock dibatalkan." });
        }
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
      return true;
    }

    if (msg?.type === "INSTALL_PRELOCK_PAYLOAD") {
      try {
        window.postMessage(
          { source: "verdok-content", type: "VERDOK_API_INSTALL_PRELOCK", payload: msg.payload || null },
          "*"
        );
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
      return true;
    }

    if (msg?.type === "GET_DETAIL_LOCK_SNAPSHOT") {
      (async () => {
        if (!isDetailPageUrl()) {
          sendResponse({ ok: true, isDetail: false, snapshot: null });
          return;
        }
        const hookSnap = await new Promise((resolve) => {
          const requestId = `dl_${Date.now()}_${++detailLockReqSeq}`;
          const timer = setTimeout(() => {
            if (!pendingDetailLockResolvers.has(requestId)) return;
            pendingDetailLockResolvers.delete(requestId);
            resolve(null);
          }, 400);
          pendingDetailLockResolvers.set(requestId, {
            timer,
            resolve: (snap) => resolve(snap || null),
          });
          try {
            window.postMessage(
              { source: "verdok-content", type: "VERDOK_API_GET_DETAIL_LOCK", requestId },
              "*"
            );
          } catch {
            clearTimeout(timer);
            pendingDetailLockResolvers.delete(requestId);
            resolve(null);
          }
        });
        const snapshot = hookSnap || lastDetailLockSnapshot || null;
        let isSltaDetail = true;
        let isS1Detail = false;
        let pageMeta = { nik: "", noRegister: "", nama: "" };
        try {
          const d = extractPageData();
          const isNonSlta = Boolean(d.jabatan && !/pengadministrasi\s+perkantoran/i.test(d.jabatan));
          const isKhusus = Boolean(d.formasi && d.formasi !== "Umum");
          const jabIsNonS1 = Boolean(
            d.jabatan && (NON_S1_JABATAN_RE.test(d.jabatan) || !S1_JABATAN_ANY_RE.test(d.jabatan))
          );
          const prodiIsNonS1 = Boolean(d.prodi && NON_S1_JENJANG_RE.test(d.prodi) && !/\bS-?1\b/i.test(d.prodi));
          isSltaDetail = !isNonSlta && !isKhusus;
          isS1Detail = !isKhusus && !jabIsNonS1 && !prodiIsNonS1;
          pageMeta = {
            nik: String(d.nik || "").trim(),
            noRegister: String(d.no_register || "").trim(),
            nama: String(d.nama || "").trim(),
          };
        } catch {
          // ignore DOM scrape errors
        }
        sendResponse({
          ok: true,
          isDetail: true,
          isSltaDetail,
          isS1Detail,
          pageMeta,
          snapshot,
        });
      })().catch((err) => {
        try {
          sendResponse({ ok: false, error: String(err) });
        } catch {
          // channel already closed
        }
      });
      return true;
    }

    if (msg?.type === "CLEAR_PENDING_DETAIL_CLOSE") {
      try {
        stopRapidBurstSweep();
        clearApiDirectRuntime({ disableHook: true });
        disarmFastClaim();
        disarmFastRoam();
        clearPendingDetailClose({ notify: false });
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
      return true;
    }

    if (msg?.type === "SUP_SET_ACTION_SHORTCUTS") {
      sendResponse(applySupActionShortcuts(msg.shortcuts));
      return true;
    }

    if (msg?.type === "SUP_GET_PAGE_STATE") {
      try {
        sendResponse({ ok: true, state: getSupervisorPageState(msg) });
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
      return true;
    }

    if (msg?.type === "SUP_APPLY_FILTER") {
      applySupervisorFilter(msg)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: String(err) }));
      return true;
    }

    if (msg?.type === "SUP_CLICK_TOP_CEK_ULANG") {
      try {
        sendResponse(clickTopSupervisorCekUlang(msg));
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
      return true;
    }

    if (msg?.type === "SUP_CLICK_NEXT_PAGE") {
      try {
        sendResponse(clickSupervisorNextPage());
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
      return true;
    }

    if (msg?.type === "SUP_FILL_NOTE") {
      try {
        const text = String(msg.text || "").trim();
        if (!text) {
          sendResponse({ ok: false, error: "Catatan kosong." });
          return true;
        }
        const ta = findSupervisorCorrectionTextarea();
        if (!ta) {
          sendResponse({ ok: false, missing: true, error: "Kotak Catatan Koreksi belum terbuka." });
          return true;
        }
        sendResponse(fillSupervisorCorrectionEl(ta, text, { append: false }));
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
      return true;
    }


    if (msg?.type === "SUP_API_DIRECT_SYNC_CONFIG") {
      try {
        window.postMessage(
          {
            source: "verdok-content",
            type: "VERDOK_API_SYNC_CONFIG",
            config: {
              enabled: Boolean(msg.enabled),
              isSupervisor: true,
              mode: msg.mode === "s1" ? "s1" : "slta",
              targetJabatan: msg.targetJabatan || "ALL_S1",
              statusFilter: String(msg.statusFilter || "ALL").toUpperCase(),
              pickOrder: normalizePickOrder(msg.pickOrder),
              genderFilter: "all",
              allowAutoRefresh: msg.allowAutoRefresh !== false,
              excludeNiks: Array.isArray(msg.excludeNiks) ? msg.excludeNiks : [],
              excludeRegs: Array.isArray(msg.excludeRegs) ? msg.excludeRegs : [],
              maxExtraWins: Number(msg.maxExtraWins) || 0,
              sharedFilterReq: msg.sharedFilterReq || null,
              sharedApiBase: msg.sharedApiBase || "",
              sharedFilterResponseTemplate: msg.sharedFilterResponseTemplate || "",
            },
          },
          "*"
        );
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
      return true;
    }

    if (msg?.type === "SUP_API_DIRECT_START_LOOP") {
      try {
        window.postMessage(
          {
            source: "verdok-content",
            type: "VERDOK_API_START_LOOP",
            forceEnable: true,
            forceRestart: Boolean(msg.forceRestart),
          },
          "*"
        );
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
      return true;
    }

    if (msg?.type === "SUP_API_DIRECT_CANCEL") {
      try {
        window.postMessage({ source: "verdok-content", type: "VERDOK_API_CANCEL" }, "*");
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
      return true;
    }

    if (msg?.type === "SUP_API_UNLOCK_ONE") {
      try {
        const requestId = `ul_${Date.now()}_${++unlockReqSeq}`;
        const timeoutMs = Math.max(3000, Math.min(20000, Number(msg.timeoutMs) || 10000));
        const timer = setTimeout(() => {
          const entry = pendingUnlockResolvers.get(requestId);
          if (!entry) return;
          pendingUnlockResolvers.delete(requestId);
          entry.resolve({ ok: false, code: "timeout", error: "Timeout unlock free-supervisi" });
        }, timeoutMs);
        pendingUnlockResolvers.set(requestId, {
          timer,
          resolve: (res) => {
            try { sendResponse(res); } catch {}
          },
        });
        window.postMessage(
          {
            source: "verdok-content",
            type: "VERDOK_API_UNLOCK_ONE",
            requestId,
            id: String(msg.id || "").trim(),
            apiBase: String(msg.apiBase || ""),
            isSupervisor: true,
          },
          "*"
        );
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
      return true;
    }

    if (msg?.type === "CLICK_TOP_SLTA_VERIFIKASI") {
      try {
        sendResponse(
          clickTopSltaVerifikasi({
            statusFilter: msg.statusFilter,
            excludeNiks: msg.excludeNiks || [],
            excludeRegs: msg.excludeRegs || [],
            pickOrder: msg.pickOrder,
            rapidBurst: Boolean(msg.rapidBurst),
            apiDirect: Boolean(msg.apiDirect),
          })
        );
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
      return true;
    }

    if (msg?.type === "CLICK_TOP_S1_VERIFIKASI") {
      try {
        sendResponse(
          clickTopS1Verifikasi(msg.targetJabatan || "ALL_S1", {
            statusFilter: msg.statusFilter,
            koreksiOnly: Boolean(msg.koreksiOnly),
            excludeNiks: msg.excludeNiks || [],
            excludeRegs: msg.excludeRegs || [],
            pickOrder: msg.pickOrder,
            rapidBurst: Boolean(msg.rapidBurst),
            apiDirect: Boolean(msg.apiDirect),
          })
        );
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
      return true;
    }

    if (msg?.type === "ACK_LIST_ERROR") {
      try {
        const ackedCount = markAllVisibleListErrorsHandled({ fromAck: true });
        fastClaimClickGuardUntil = 0;
        if (fastRoamConfig.enabled) {
          fastRoamConfig.lastClickedNik = "";
        }
        sendResponse({ ok: true, acked: ackedCount > 0, ackedCount });
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
      return true;
    }

    if (msg?.type === "CLICK_SSCASN_REFRESH_BUTTON") {
      try {
        sendResponse(clickSscasnRefreshButton(msg));
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
      return true;
    }

    if (msg?.type === "RELOAD_SSCASN_PAGE") {
      try {
        const toast = findListErrorToast();
        if (toast) markListErrorHandled(toast);
      } catch {
        // ignore
      }
      sendResponse({ ok: true });
      setTimeout(() => window.location.reload(), 60);
      return true;
    }

    if (msg?.type === "EXIT_DETAIL_TO_LIST") {
      exitDetailToList(msg)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: String(err) }));
      return true;
    }

    if (msg?.type === "GET_PAGE_AGE_GUARD_STATUS" || msg?.type === "GET_PAGE_TMS_GUARD_STATUS") {
      try {
        refreshAgeGuardBanner();
        sendResponse({
          ok: true,
          guard: evaluatePageTmsGuard(),
          docSummary: getAllDocCardValidSummary(),
        });
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
      return true;
    }

    if (msg?.type === "SET_PAGE_AGE_GUARD_CONTEXT" || msg?.type === "SET_PAGE_TMS_GUARD_CONTEXT") {
      try {
        const guard = applyTmsGuardContextMessage(msg);
        sendResponse({ ok: true, guard });
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
      return true;
    }
  });

  async function waitForOptions(timeoutMs = 2000) {
    const found = await waitForCondition(() => {
      const opts = Array.from(
        document.querySelectorAll('[role="listbox"] [role="option"], ul[role="listbox"] li, .MuiMenu-list li')
      ).filter((el) => el.offsetParent !== null);
      return opts.length > 0 ? opts : null;
    }, timeoutMs, 40);
    return found || [];
  }

  function findAllSelectTriggers() {
    const els = Array.from(
      document.querySelectorAll('select, [role="combobox"], [aria-haspopup="listbox"], .MuiSelect-select')
    );
    return els.filter((el) => el.offsetParent !== null);
  }

  function getTriggerContextText(el) {
    const parts = [
      el.textContent || "",
      el.getAttribute("aria-label") || "",
      el.getAttribute("name") || "",
      el.getAttribute("id") || "",
    ];
    const labelledBy = el.getAttribute("aria-labelledby");
    if (labelledBy) {
      labelledBy.split(/\s+/).forEach((id) => {
        const ref = document.getElementById(id);
        if (ref) parts.push(ref.textContent || "");
      });
    }
    const fc = el.closest(".MuiFormControl-root, .MuiInputBase-root, .form-group") || el.parentElement?.parentElement;
    if (fc) {
      fc.querySelectorAll("label, legend").forEach((l) => parts.push(l.textContent || ""));
    }
    return parts.join(" ").replace(/\s+/g, " ").trim();
  }

  async function selectFilterDropdown(fieldName, contextRegex, optionRegex) {
    const regexes = (Array.isArray(optionRegex) ? optionRegex : [optionRegex]).filter(Boolean);
    const matchesOptionText = (re, text, val) =>
      re.test((text || "").trim()) || re.test((val || "").trim());
    const findOptionByPriority = (items, getText, getVal) => {
      for (const re of regexes) {
        const hit = items.find((item) => matchesOptionText(re, getText(item), getVal(item)));
        if (hit) return hit;
      }
      return null;
    };

    const triggers = findAllSelectTriggers();
    const matchingTriggers = triggers.filter((el) => contextRegex.test(getTriggerContextText(el)));
    let trigger = matchingTriggers[0];
    if (matchingTriggers.length > 1) {
      trigger =
        matchingTriggers.find(
          (el) =>
            el.tagName === "SELECT" &&
            Boolean(findOptionByPriority(Array.from(el.options || []), (o) => o.text, (o) => o.value))
        ) || matchingTriggers[0];
    }

    if (!trigger) {
      const seen = triggers.map((t) => getTriggerContextText(t).slice(0, 35)).join("; ");
      return { ok: false, reason: `Dropdown ${fieldName} tidak ditemukan (terlihat: ${seen || "0 dropdown"})` };
    }

    // Native <select>
    if (trigger.tagName === "SELECT") {
      const opt = findOptionByPriority(Array.from(trigger.options), (o) => o.text, (o) => o.value);
      if (!opt) return { ok: false, reason: `Opsi ${fieldName} tidak ada di dropdown` };
      trigger.value = opt.value;
      trigger.dispatchEvent(new Event("input", { bubbles: true }));
      trigger.dispatchEvent(new Event("change", { bubbles: true }));
      return { ok: true, selected: opt.text.trim() };
    }

    // MUI Select opens on mousedown
    trigger.scrollIntoView({ block: "center" });
    trigger.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window }));
    trigger.click();

    const options = await waitForOptions(2000);
    if (!options.length) {
      return { ok: false, reason: `Menu opsi tidak muncul untuk ${fieldName}` };
    }

    const target = findOptionByPriority(
      options,
      (el) => el.textContent || "",
      (el) => el.getAttribute?.("data-value") || ""
    );
    if (!target) {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      return { ok: false, reason: `Opsi target tidak ditemukan di ${fieldName} (${options.length} opsi)` };
    }

    const chosenText = (target.textContent || "").trim();
    target.click();
    // Wait until MUI menu closes instead of blind 350ms sleep
    await waitForCondition(
      () => !document.querySelector('[role="listbox"] [role="option"], .MuiMenu-list li'),
      300,
      30
    );
    return { ok: true, selected: chosenText };
  }

  const DEFAULT_AUTO_STATUS_FILTER = "BELUM_VERIFIKASI";
  const AUTO_STATUS_TRIGGER_RE =
    /\bStatus(?:\s+Verifikasi)?\b|Status[\s_]?Verifikasi|byStatus|Semua\s+Status|BELUM[\s_]+(?:DI)?VERIFIKASI|\bRESET\b|\b(?:BUTUH[\s_]+)?KOREKSI\b|\bSIMPAN\b|\bSELESAI\b/i;

  function normalizeAutoStatusFilter(val) {
    const raw = String(val ?? "").trim().toUpperCase();
    if (!raw || raw === "__CUSTOM__") return DEFAULT_AUTO_STATUS_FILTER;
    const cleaned = raw
      .replace(/[\s/]+/g, "_")
      .replace(/[^A-Z0-9_-]/g, "")
      .replace(/_+/g, "_")
      .replace(/^[-_]+|[-_]+$/g, "");
    if (!cleaned) return DEFAULT_AUTO_STATUS_FILTER;
    if (/^BELUM_(?:DI)?VERIFIKASI$/.test(cleaned)) return DEFAULT_AUTO_STATUS_FILTER;
    return cleaned;
  }

  function escapeStatusRegex(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function buildAutoStatusPattern(statusFilter) {
    const norm = normalizeAutoStatusFilter(statusFilter);
    if (norm === "BELUM_VERIFIKASI") return "BELUM[\\s_]+(?:DI)?VERIFIKASI";
    if (norm === "KOREKSI") return "(?:BUTUH[\\s_]+)?KOREKSI";
    return norm
      .split(/[_\s-]+/)
      .filter(Boolean)
      .map(escapeStatusRegex)
      .join("[\\s_-]+");
  }

  function getAutoStatusTriggerRegex(statusFilter, prevStatusFilter = lastStateStatusFilter) {
    const parts = [buildAutoStatusPattern(statusFilter)];
    if (prevStatusFilter) parts.push(buildAutoStatusPattern(prevStatusFilter));
    return new RegExp(`${AUTO_STATUS_TRIGGER_RE.source}|\\b(?:${parts.join("|")})\\b`, "i");
  }

  function getAutoStatusOptionRegex(statusFilter) {
    const norm = normalizeAutoStatusFilter(statusFilter);
    if (norm === "BELUM_VERIFIKASI") {
      return /\bBELUM[\s_]+(?:DI)?VERIFIKASI\b/i;
    }
    if (norm === "KOREKSI") {
      return [/^KOREKSI$/i, /^BUTUH[\s_]+KOREKSI$/i];
    }
    return new RegExp(`^${buildAutoStatusPattern(norm)}$`, "i");
  }

  function getAutoStatusChipRegex(statusFilter) {
    const norm = normalizeAutoStatusFilter(statusFilter);
    if (norm === "BELUM_VERIFIKASI") {
      return /Status\s*:\s*BELUM[\s_]+(?:DI)?VERIFIKASI/i;
    }
    return new RegExp(`Status\\s*:\\s*${buildAutoStatusPattern(norm)}\\b`, "i");
  }

  function syncLastStateStatusFilter(statusFilter) {
    const next = normalizeAutoStatusFilter(statusFilter);
    if (next !== lastStateStatusFilter) {
      lastStateStatusFilter = next;
      lastCapturedSltaFilter = null;
      lastCapturedS1Filter = null;
    }
    return next;
  }

  async function applySltaUmumFilter(statusFilter = DEFAULT_AUTO_STATUS_FILTER) {
    const prevStatus = lastStateStatusFilter;
    const targetStatus = syncLastStateStatusFilter(statusFilter);
    // Step 1: Open Filter Pencarian panel if Status/Jabatan/Jenis Formasi dropdowns are not visible yet
    await ensureFilterPanelOpen();

    // Step 2: Select Status (BELUM_VERIFIKASI / RESET / KOREKSI / Custom)
    const statusRes = await selectFilterDropdown(
      "Status",
      getAutoStatusTriggerRegex(targetStatus, prevStatus),
      getAutoStatusOptionRegex(targetStatus)
    );

    // Step 3: Select Jabatan = PENGADMINISTRASI PERKANTORAN
    const jabRes = await selectFilterDropdown(
      "Jabatan",
      /\bJabatan\b|Semua\s+Jabatan/i,
      /PENGADMINISTRASI\s+PERKANTORAN/i
    );

    // Step 4: Select Jenis Formasi = UMUM
    const jfRes = await selectFilterDropdown(
      "Jenis Formasi",
      /Jenis[\s_]+Formasi|Semua\s+Jenis\s+Formasi/i,
      /^UMUM$/i
    );

    // Step 5: If there is an Apply / Terapkan / Cari button inside the filter sidebar, click it
    const applyBtn = Array.from(document.querySelectorAll("button")).find(
      (b) => b.offsetParent !== null && /^\s*(Terapkan|Cari|Terapkan\s+Filter)\s*$/i.test(b.textContent || "")
    );
    if (applyBtn) {
      applyBtn.click();
    }

    scheduleBadgeScan();

    const parts = [
      `Status: ${statusRes.ok ? statusRes.selected + " ✓" : statusRes.reason}`,
      `Jabatan: ${jabRes.ok ? jabRes.selected + " ✓" : jabRes.reason}`,
      `Formasi: ${jfRes.ok ? jfRes.selected + " ✓" : jfRes.reason}`,
    ];
    return {
      ok: Boolean(statusRes.ok && jabRes.ok && jfRes.ok),
      partial: Boolean(statusRes.ok || jabRes.ok || jfRes.ok),
      message: parts.join(" | "),
      status: statusRes,
      jabatan: jabRes,
      jenisFormasi: jfRes,
    };
  }

  function getFilterStatusText() {
    let txt = document.body ? document.body.innerText || "" : "";
    if (!txt) return "";
    // Exclude applicant card text so unfiltered cards containing "Jabatan:" / "Jenis Formasi:"
    // never falsely satisfy filter-active checks.
    const cards = findApplicantCards();
    for (const c of cards) {
      const cardTxt = c?.el?.innerText || "";
      if (!cardTxt) continue;
      if (/Filter\s+Data\s*:|Klik\s+di\s+sini\s+untuk\s+memfilter/i.test(cardTxt)) {
        continue;
      }
      if (txt.includes(cardTxt)) {
        txt = txt.replace(cardTxt, " ");
      }
    }
    return txt;
  }

  function isSltaUmumFilterActive(statusFilter = DEFAULT_AUTO_STATUS_FILTER) {
    const txt = getFilterStatusText();
    return (
      getAutoStatusChipRegex(statusFilter).test(txt) &&
      /Jabatan\s*:\s*PENGADMINISTRASI\s+PERKANTORAN/i.test(txt) &&
      /Jenis\s+Formasi\s*:\s*UMUM\b/i.test(txt)
    );
  }

  function getCachedPelamarRecord(nik, noRegister) {
    if (!pelamarCacheLoaded) return null;
    return (nik && pelamarCache.get(nik)) || (noRegister && pelamarCache.get(noRegister)) || null;
  }

  function findVisibleSltaUmumCards() {
    const cards = findApplicantCards();
    return cards.filter((c) => {
      if (!c.el || c.el.offsetParent === null) return false;
      if (c.el.classList.contains("verdok-card-hidden")) return false;
      if (c.el.classList.contains("verdok-card-khusus")) return false;
      if (c.el.dataset?.verdokIsUmum === "0") return false;
      const cached = c.el.dataset?.verdokIsUmum ? null : getCachedPelamarRecord(c.nik, c.noRegister);
      if (cached && cached.is_umum === false) return false;
      const txt = c.el.innerText || "";
      if (!/PENGADMINISTRASI\s+PERKANTORAN/i.test(txt)) return false;
      if (/⛔\s*KHUSUS/i.test(txt)) return false;
      if (/Jenis\s+Formasi\s*[:\n\r]+\s*(?!UMUM\b)[A-Z]/i.test(txt)) return false;
      const btn = Array.from(c.el.querySelectorAll("button, a")).find(
        (b) => /^\s*VERIFIKASI\s*$/i.test(b.innerText || "") && b.offsetParent !== null && !b.disabled
      );
      return Boolean(btn);
    });
  }

  const NON_S1_JABATAN_RE =
    /PENGADMINISTRASI\s+PERKANTORAN|PENGOLAH\s+DATA\s+DAN\s+INFORMASI|WIDYAISWARA|DOSEN\s+ASISTEN\s+AHLI/i;
  const S1_JABATAN_ANY_RE =
    /Analis\s+Hukum\s+Ahli\s+Pertama|Perancang\s+Peraturan\s+Perundang[\-\s]*undangan\s+Ahli\s+Pertama|Penyuluh\s+Hukum\s+Ahli\s+Pertama|Pemeriksa\s+Merek\s+Ahli\s+Pertama|Analis\s+Kekayaan\s+Intelektual\s+Ahli\s+Pertama|Pemeriksa\s+Paten\s+Ahli\s+Pertama|Pemeriksa\s+Desain\s+Industri\s+Ahli\s+Pertama|Penerjemah\s+Ahli\s+Pertama|Pranata\s+Komputer\s+Ahli\s+Pertama|Penata\s+Kelola\s+Informatika\s+(?:SPBE|Sistem\s+Pemerintahan\s+Berbasis\s+Elektronik(?:\s*\(\s*SPBE\s*\))?)\s+Ahli\s+Pertama|Penelaah\s+Teknis\s+Kebijakan/i;
  const NON_S1_JENJANG_RE =
    /\b(?:D-?IV|D4|DIPLOMA\s*IV|SARJANA\s+TERAPAN|S\.\s*TR\.?|D-?III|D3|DIPLOMA\s*III|S-?2|SLTA|SMA|SMK|STM|PAKET\s*C)\b/i;

  function buildJabatanOptionRegex(targetJabatan) {
    const raw = String(targetJabatan || "").trim();
    if (!raw || raw === "ALL_S1") return S1_JABATAN_ANY_RE;
    if (/Penata\s+Kelola\s+Informatika.*SPBE/i.test(raw)) {
      return /Penata\s+Kelola\s+Informatika\s+(?:SPBE|Sistem\s+Pemerintahan\s+Berbasis\s+Elektronik\s*\(\s*SPBE\s*\))\s+Ahli\s+Pertama/i;
    }
    const escaped = raw
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\s+/g, "\\s+");
    return new RegExp(escaped, "i");
  }

  async function ensureFilterPanelOpen() {
    const hasFilterFields = () =>
      findAllSelectTriggers().some((el) => /Jabatan|Jenis\s+Formasi/i.test(getTriggerContextText(el)));
    if (!hasFilterFields()) {
      const findInnermostBar = (re) => {
        const candidates = Array.from(document.querySelectorAll("div, button, input, span")).filter((el) => {
          if (el.offsetParent === null) return false;
          const t = el.textContent || el.placeholder || "";
          return re.test(t);
        });
        return (
          candidates.find(
            (el) => !Array.from(el.children || []).some((ch) => re.test(ch.textContent || ch.placeholder || ""))
          ) || candidates[0] || null
        );
      };
      // Pick the innermost matching element so we don't click an outer wrapper container
      const filterBar =
        findInnermostBar(/Klik\s+di\s+sini\s+untuk\s+memfilter\s+data\s+pelamar/i) ||
        findInnermostBar(/Filter\s+Data\s*:/i);
      if (filterBar) {
        filterBar.click();
        await waitForCondition(hasFilterFields, 1000, 40);
      }
    }
  }

  async function applyS1UmumFilter(targetJabatan = "ALL_S1", statusFilter = DEFAULT_AUTO_STATUS_FILTER) {
    const prevStatus = lastStateStatusFilter;
    const targetStatus = syncLastStateStatusFilter(statusFilter);
    await ensureFilterPanelOpen();

    // Step 2: Select Status (BELUM_VERIFIKASI / RESET / KOREKSI / Custom)
    const statusRes = await selectFilterDropdown(
      "Status",
      getAutoStatusTriggerRegex(targetStatus, prevStatus),
      getAutoStatusOptionRegex(targetStatus)
    );

    const isSpecific = Boolean(targetJabatan && targetJabatan !== "ALL_S1");
    let jabRes;
    if (isSpecific) {
      jabRes = await selectFilterDropdown(
        "Jabatan",
        /\bJabatan\b|Semua\s+Jabatan/i,
        buildJabatanOptionRegex(targetJabatan)
      );
    } else {
      // Clear any non-S1 Jabatan filter (e.g. leftover PENGADMINISTRASI PERKANTORAN) by selecting Semua Jabatan
      const bodyTxt = getFilterStatusText();
      if (/Jabatan\s*:/i.test(bodyTxt) && NON_S1_JABATAN_RE.test(bodyTxt)) {
        jabRes = await selectFilterDropdown(
          "Jabatan",
          /\bJabatan\b|Semua\s+Jabatan/i,
          /^(?:Semua(?:\s+Jabatan)?|Pilih\s+Jabatan|-)$/i
        );
      } else {
        jabRes = { ok: true, selected: "Semua Jabatan S-1" };
      }
    }

    const jfRes = await selectFilterDropdown(
      "Jenis Formasi",
      /Jenis[\s_]+Formasi|Semua\s+Jenis\s+Formasi/i,
      /^UMUM$/i
    );

    const applyBtn = Array.from(document.querySelectorAll("button")).find(
      (b) => b.offsetParent !== null && /^\s*(Terapkan|Cari|Terapkan\s+Filter)\s*$/i.test(b.textContent || "")
    );
    if (applyBtn) {
      applyBtn.click();
    }

    scheduleBadgeScan();

    const parts = [
      `Status: ${statusRes.ok ? statusRes.selected + " ✓" : statusRes.reason}`,
      `Jabatan: ${jabRes.ok ? jabRes.selected + " ✓" : jabRes.reason}`,
      `Formasi: ${jfRes.ok ? jfRes.selected + " ✓" : jfRes.reason}`,
    ];
    return {
      ok: Boolean(statusRes.ok && (isSpecific ? jabRes.ok : true) && jfRes.ok),
      partial: Boolean(statusRes.ok || jabRes.ok || jfRes.ok),
      message: parts.join(" | "),
      status: statusRes,
      jabatan: jabRes,
      jenisFormasi: jfRes,
    };
  }

  function normalizeJabatanChipText(str) {
    return String(str || "")
      .toLowerCase()
      .replace(/[-\s]+/g, " ")
      .trim();
  }

  function jabatanChipMatchesTarget(chipText, targetJabatan) {
    const rawChip = String(chipText || "")
      .replace(/\bJenis\s+Formasi\s*:.*$/i, "")
      .trim();
    if (!rawChip) return false;

    const jabRe = buildJabatanOptionRegex(targetJabatan);
    if (jabRe.test(rawChip)) return true;

    // SSCASN truncates long Jabatan filter chips with "..." / "…" (e.g. "Pemeriksa Desain Industri Ahl...")
    const truncMatch = rawChip.match(/^(.+?)(?:\.{2,}|…)/);
    if (!truncMatch) return false;

    const normPrefix = normalizeJabatanChipText(truncMatch[1]);
    if (normPrefix.length < 12) return false;

    const rawTarget = String(targetJabatan || "").trim();
    const candidates = [rawTarget];
    if (/Penata\s+Kelola\s+Informatika.*SPBE/i.test(rawTarget)) {
      candidates.push(
        "Penata Kelola Informatika Sistem Pemerintahan Berbasis Elektronik (SPBE) Ahli Pertama",
        "Penata Kelola Informatika SPBE Ahli Pertama"
      );
    }
    return candidates.some((cand) => normalizeJabatanChipText(cand).startsWith(normPrefix));
  }

  function isS1UmumFilterActive(targetJabatan = "ALL_S1", statusFilter = DEFAULT_AUTO_STATUS_FILTER) {
    const txt = getFilterStatusText();
    if (!getAutoStatusChipRegex(statusFilter).test(txt)) return false;
    if (!/Jenis\s+Formasi\s*:\s*UMUM\b/i.test(txt)) return false;

    const isSpecific = Boolean(targetJabatan && targetJabatan !== "ALL_S1");
    if (isSpecific) {
      const chipMatch = txt.match(/Jabatan\s*:\s*([^\n\r]+)/i);
      if (!chipMatch) return false;
      return jabatanChipMatchesTarget(chipMatch[1], targetJabatan);
    }

    // ALL_S1 mode: UMUM must be active, and Jabatan must NOT be locked to SLTA/D-III/S-2
    const chipMatch = txt.match(/Jabatan\s*:\s*([^\n\r]+)/i);
    if (chipMatch && NON_S1_JABATAN_RE.test(chipMatch[1])) {
      return false;
    }
    return true;
  }

  function isKoreksiCard(cardEl) {
    if (!cardEl) return false;
    const badgeEls = Array.from(cardEl.querySelectorAll("span, div, p, button, a, small, strong, b, label"));
    if (
      badgeEls.some((el) => {
        if (el.children && el.children.length > 0) return false;
        const t = (el.innerText || el.textContent || "").trim();
        return /^(?:BUTUH\s+)?KOREKSI$/i.test(t);
      })
    ) {
      return true;
    }
    const txt = cardEl.innerText || "";
    const head = txt.split(/Formasi\s+Dilamar|NIK\s*:/i)[0] || txt.slice(0, 200);
    return /\b(?:BUTUH\s+)?KOREKSI\b/i.test(head);
  }

  function findVisibleS1KoreksiCards(targetJabatan = "ALL_S1") {
    const cards = findApplicantCards();
    const isSpecific = Boolean(targetJabatan && targetJabatan !== "ALL_S1");
    const targetRe = isSpecific ? buildJabatanOptionRegex(targetJabatan) : S1_JABATAN_ANY_RE;

    return cards.filter((c) => {
      if (!c.el || c.el.offsetParent === null) return false;
      if (c.el.classList.contains("verdok-card-hidden")) return false;
      if (c.el.classList.contains("verdok-card-khusus")) return false;
      if (c.el.dataset?.verdokIsUmum === "0") return false;
      if (!isKoreksiCard(c.el)) return false;

      const cached = c.el.dataset?.verdokIsUmum ? null : getCachedPelamarRecord(c.nik, c.noRegister);
      if (cached && cached.is_umum === false) return false;

      const txt = c.el.innerText || "";
      if (/⛔\s*KHUSUS/i.test(txt)) return false;

      const jabSource = `${c.el.dataset?.verdokJabatan || cached?.jabatan || ""} ${txt}`;
      if (NON_S1_JABATAN_RE.test(c.el.dataset?.verdokJabatan || cached?.jabatan || "")) return false;
      if (!targetRe.test(jabSource)) return false;
      if (!isSpecific && NON_S1_JABATAN_RE.test(txt) && !S1_JABATAN_ANY_RE.test(txt)) return false;

      const pend = c.el.dataset?.verdokPendidikan || cached?.pendidikan || "";
      if (pend) {
        if (NON_S1_JENJANG_RE.test(pend) && !/\bS-?1\b/i.test(pend)) return false;
      } else if (NON_S1_JENJANG_RE.test(txt) && !/\bS-?1\b/i.test(txt)) {
        return false;
      }

      const btn = Array.from(c.el.querySelectorAll("button, a")).find(
        (b) => /^\s*VERIFIKASI\s*$/i.test(b.innerText || "") && b.offsetParent !== null && !b.disabled
      );
      return Boolean(btn);
    });
  }

  function findVisibleS1UmumCards(targetJabatan = "ALL_S1") {
    const cards = findApplicantCards();
    const isSpecific = Boolean(targetJabatan && targetJabatan !== "ALL_S1");
    const targetRe = isSpecific ? buildJabatanOptionRegex(targetJabatan) : S1_JABATAN_ANY_RE;

    return cards.filter((c) => {
      if (!c.el || c.el.offsetParent === null) return false;
      if (c.el.classList.contains("verdok-card-hidden")) return false;
      if (c.el.classList.contains("verdok-card-khusus")) return false;
      if (c.el.dataset?.verdokIsUmum === "0") return false;
      const cached = c.el.dataset?.verdokIsUmum ? null : getCachedPelamarRecord(c.nik, c.noRegister);
      if (cached && cached.is_umum === false) return false;

      const txt = c.el.innerText || "";
      if (/⛔\s*KHUSUS/i.test(txt)) return false;

      const jabSource = `${c.el.dataset?.verdokJabatan || cached?.jabatan || ""} ${txt}`;
      if (NON_S1_JABATAN_RE.test(c.el.dataset?.verdokJabatan || cached?.jabatan || "")) return false;
      if (!targetRe.test(jabSource)) return false;
      if (!isSpecific && NON_S1_JABATAN_RE.test(txt) && !S1_JABATAN_ANY_RE.test(txt)) return false;

      // Strict S-1 guard: on mixed S-1/D-IV jabatan, skip D-IV / D-III / S-2 / SLTA cards!
      const pend = c.el.dataset?.verdokPendidikan || cached?.pendidikan || "";
      if (pend) {
        if (NON_S1_JENJANG_RE.test(pend) && !/\bS-?1\b/i.test(pend)) return false;
      } else if (NON_S1_JENJANG_RE.test(txt) && !/\bS-?1\b/i.test(txt)) {
        return false;
      }

      const btn = Array.from(c.el.querySelectorAll("button, a")).find(
        (b) => /^\s*VERIFIKASI\s*$/i.test(b.innerText || "") && b.offsetParent !== null && !b.disabled
      );
      return Boolean(btn);
    });
  }

  const LIST_TOAST_SELECTORS =
    '[role="alert"], [role="alertdialog"], .toast-error, .ngx-toastr, .p-toast-message, .p-toast-message-error, .MuiAlert-root, .MuiSnackbar-root, .mat-snack-bar-container, .mat-mdc-snack-bar-container, .alert-danger, .alert-error, .swal2-popup, [class*="toast" i], [class*="snack" i], [class*="alert" i]';
  const LIST_ERROR_TEXT_RE =
    /\bERROR\b|sedang\s+diverifikasi\s+oleh\s+verifikator\s+lain|pendaftar\s+ini\s+sedang\s+diverifikasi|verifikator\s+lain|sudah\s+diverifikasi|terjadi\s+kesalahan|gagal\s+memuat|gagal\s+membuka|tidak\s+dapat\s+diakses/i;
  const LIST_ERROR_CLASS_RE =
    /toast-error|p-toast-message-error|alert-danger|alert-error|MuiAlert-(?:standard|filled|outlined)Error/i;

  function isToastElementVisible(el) {
    if (!el || el.hidden || el.hasAttribute?.("hidden") || el.getAttribute?.("aria-hidden") === "true") {
      return false;
    }
    const cls = String(el.className || "");
    const id = String(el.id || "");
    if (cls.includes("verdok-") || id.startsWith("verdok") || el.closest?.('[class*="verdok-"]')) {
      return false;
    }
    if (el.style?.display === "none" || el.style?.visibility === "hidden" || el.style?.opacity === "0") {
      return false;
    }
    if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
      try {
        const cs = window.getComputedStyle(el);
        if (cs && (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0")) {
          return false;
        }
        if (el.offsetParent === null && cs?.position !== "fixed" && cs?.position !== "sticky") {
          return false;
        }
      } catch {
        // ignore getComputedStyle issues on detached nodes
      }
    } else if (el.offsetParent === null && el.style?.position !== "fixed") {
      return false;
    }
    return true;
  }

  function normalizeErrorSig(txt) {
    return String(txt || "").toLowerCase().replace(/\s+/g, " ").trim();
  }

  function markListErrorHandled(toast, opts = {}) {
    if (!toast) return;
    if (toast.el) {
      const sig = toast.sig || "1";
      handledListErrorEls.set(toast.el, sig);
      if (toast.el.dataset) toast.el.dataset.verdokErrorHandled = sig;
      // Also mark nested/wrapping toast elements sharing this error node so outer wrappers
      // cannot re-trigger findListErrorToast() after resetHandledListErrorState().
      let cur = toast.el.parentElement;
      for (let depth = 0; cur && depth < 5; depth += 1) {
        const cTxt = (cur.innerText || cur.textContent || "").replace(/\s+/g, " ").trim();
        if (cTxt && cTxt.length <= 500) {
          const cSig = normalizeErrorSig(cTxt);
          if (cSig === sig) {
            handledListErrorEls.set(cur, cSig);
            if (cur.dataset) cur.dataset.verdokErrorHandled = cSig;
          }
        }
        cur = cur.parentElement;
      }
    } else if (opts.fromAck && toast.sig) {
      bodyFallbackSuppressedSig = toast.sig;
      bodyFallbackSuppressedUntil = Date.now() + 3500;
    }
    if (toast.sig) {
      lastHandledListErrorSig = toast.sig;
      lastHandledListErrorAt = Date.now();
    }
  }

  function markAllVisibleListErrorsHandled(opts = {}) {
    let candidates = [];
    try {
      candidates = Array.from(document.querySelectorAll(LIST_TOAST_SELECTORS));
    } catch {
      try {
        candidates = Array.from(document.querySelectorAll('[role="alert"], .toast-error, .ngx-toastr, .alert-danger'));
      } catch {
        candidates = [];
      }
    }
    let count = 0;
    for (const el of candidates) {
      if (el.closest?.(".verdok-card-umum, .verdok-card-khusus")) continue;
      if (!isToastElementVisible(el)) continue;
      const txt = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
      if (!txt || txt.length > 500) continue;
      if (/Nomor\s+Registrasi/i.test(txt) && /\bVERIFIKASI\b/.test(txt)) continue;
      const cls = String(el.className || "");
      const isExplicitErrorClass = LIST_ERROR_CLASS_RE.test(cls);
      if (!isExplicitErrorClass && !LIST_ERROR_TEXT_RE.test(txt)) continue;
      const sig = normalizeErrorSig(txt);
      if (
        (handledListErrorEls.get(el) && handledListErrorEls.get(el) === sig) ||
        (el.dataset?.verdokErrorHandled && el.dataset.verdokErrorHandled === sig)
      ) {
        continue;
      }
      markListErrorHandled({ el, text: txt, sig }, opts);
      count += 1;
    }
    if (count === 0) {
      const fallback = findListErrorToast();
      if (fallback) {
        markListErrorHandled(fallback, opts);
        count = 1;
      }
    }
    return count;
  }

  function resetHandledListErrorState() {
    lastHandledListErrorSig = "";
    lastHandledListErrorAt = 0;
    bodyFallbackSuppressedSig = "";
    bodyFallbackSuppressedUntil = 0;
  }

  function normalizeExcludeNiks(excludeNiks) {
    if (!Array.isArray(excludeNiks) || !excludeNiks.length) return null;
    const set = new Set(excludeNiks.map((n) => String(n || "").trim()).filter(Boolean));
    return set.size ? set : null;
  }

  function findListErrorToast() {
    let candidates = [];
    try {
      candidates = Array.from(document.querySelectorAll(LIST_TOAST_SELECTORS));
    } catch {
      try {
        candidates = Array.from(document.querySelectorAll('[role="alert"], .toast-error, .ngx-toastr, .alert-danger'));
      } catch {
        candidates = [];
      }
    }

    // Prefer innermost/shortest toast elements first so outer containers don't shadow inner error cards
    candidates.sort((a, b) => {
      const la = (a.innerText || a.textContent || "").length;
      const lb = (b.innerText || b.textContent || "").length;
      return la - lb;
    });

    const withinCooldown = (sig) =>
      Boolean(sig && sig === lastHandledListErrorSig && Date.now() - lastHandledListErrorAt < 8000);
    const suppressedSigs = new Set();

    for (const el of candidates) {
      if (el.closest?.(".verdok-card-umum, .verdok-card-khusus")) continue;
      if (!isToastElementVisible(el)) continue;

      const txt = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
      if (!txt || txt.length > 500) continue;
      if (/Nomor\s+Registrasi/i.test(txt) && /\bVERIFIKASI\b/.test(txt)) continue;

      const sig = normalizeErrorSig(txt);
      if (
        (handledListErrorEls.get(el) && handledListErrorEls.get(el) === sig) ||
        (el.dataset?.verdokErrorHandled && el.dataset.verdokErrorHandled === sig)
      ) {
        if (sig) suppressedSigs.add(sig);
        continue;
      }

      const cls = String(el.className || "");
      const isExplicitErrorClass = LIST_ERROR_CLASS_RE.test(cls);
      if (!isExplicitErrorClass && !LIST_ERROR_TEXT_RE.test(txt)) continue;

      if (withinCooldown(sig)) continue;
      return { el, text: txt, sig };
    }

    // Fallback for custom toast components lacking standard ARIA/toast classes
    const bodyText = document.body ? document.body.innerText || "" : "";
    const bodyMatch =
      bodyText.match(/(?:^|\n)\s*ERROR\s*[\r\n]+\s*([^\n]{5,240})/i) ||
      bodyText.match(/(Pendaftar\s+ini\s+sedang\s+diverifikasi\s+oleh\s+verifikator\s+lain[^\n]{0,160})/i);
    if (bodyMatch) {
      const rawText = (bodyMatch[1] || bodyMatch[0]).replace(/\s+/g, " ").trim();
      const txt = /^ERROR\b/i.test(rawText) ? rawText : `ERROR: ${rawText}`;
      const sig = normalizeErrorSig(txt);
      const bodyAcked =
        Boolean(sig && sig === bodyFallbackSuppressedSig && Date.now() < bodyFallbackSuppressedUntil);
      if (!suppressedSigs.has(sig) && !bodyAcked && !withinCooldown(sig)) {
        return { el: null, text: txt, sig };
      }
    }

    return null;
  }

  function isButtonDisabledOrLoading(btn) {
    if (!btn) return false;
    return Boolean(
      btn.disabled ||
        btn.hasAttribute?.("disabled") ||
        btn.getAttribute?.("aria-disabled") === "true" ||
        btn.classList?.contains?.("mat-button-disabled") ||
        btn.classList?.contains?.("mat-mdc-button-disabled") ||
        btn.classList?.contains?.("Mui-disabled")
    );
  }

  function hasVisibleListLoadingIndicator() {
    let nodes = [];
    try {
      nodes = Array.from(
        document.querySelectorAll(
          '[role="progressbar"], .MuiCircularProgress-root, .MuiLinearProgress-root, .mat-progress-spinner, .mat-mdc-progress-spinner, .spinner-border'
        )
      );
    } catch {
      return false;
    }
    return nodes.some((el) => {
      const cls = String(el.className || "");
      const id = String(el.id || "");
      if (cls.includes("verdok-") || id.startsWith("verdok") || el.closest?.('[class*="verdok-"]')) {
        return false;
      }
      return isToastElementVisible(el);
    });
  }

  function findSscasnRefreshButton() {
    const buttons = Array.from(document.querySelectorAll('button, a[role="button"], [role="button"]'));
    let firstDisabled = null;
    for (const btn of buttons) {
      const cls = String(btn.className || "");
      const id = String(btn.id || "");
      if (cls.includes("verdok-") || id.startsWith("verdok") || btn.closest?.('[class*="verdok-"]')) {
        continue;
      }
      if (btn.offsetParent === null) continue;
      const rawLabel = (btn.innerText || btn.textContent || "").replace(/\s+/g, " ").trim();
      const visibleLabel = (typeof getActionButtonVisibleText === "function" ? getActionButtonVisibleText(btn) : "")
        .replace(/\s+/g, " ")
        .trim();
      const label = visibleLabel || rawLabel;
      const aria = (btn.getAttribute?.("aria-label") || "").replace(/\s+/g, " ").trim();
      if (/SUBMIT|SIMPAN|TUTUP|KUNCI|VERIFIKASI/i.test(label)) continue;
      const matchesLabel =
        /^(?:(?:refresh|sync|autorenew|cached|loop)\s+)?(?:Refresh(?:\s+Data)?|Muat\s+Ulang)$/i.test(label) ||
        /^(?:(?:refresh|sync|autorenew|cached|loop)\s+)?(?:Refresh(?:\s+Data)?|Muat\s+Ulang)$/i.test(rawLabel) ||
        /^(?:Refresh(?:\s+Data)?|Muat\s+Ulang)$/i.test(aria);
      if (!matchesLabel) continue;
      if (!isButtonDisabledOrLoading(btn)) {
        return { btn, disabled: false };
      }
      if (!firstDisabled) firstDisabled = btn;
    }
    return { btn: firstDisabled, disabled: Boolean(firstDisabled) };
  }

  function updateRefreshTrackState(sawDomMutation = false) {
    if (!refreshTrack || refreshTrack.settled) return;
    const btnInfo = findSscasnRefreshButton();
    const loadingNow = Boolean(btnInfo.disabled || hasVisibleListLoadingIndicator());
    if (loadingNow) {
      refreshTrack.sawLoading = true;
      return;
    }
    if (refreshTrack.sawLoading) {
      refreshTrack.settled = true;
      refreshTrack.settledAt = Date.now();
      return;
    }
    if (sawDomMutation && Date.now() - refreshTrack.clickedAt >= 80) {
      refreshTrack.settled = true;
      refreshTrack.settledAt = Date.now();
    }
  }

  function isTakeDetailInFlightOrGrace() {
    const now = Date.now();
    if (takeDetailInFlightCount > 0 && takeDetailInFlightSince > 0 && now - takeDetailInFlightSince > NETWORK_INFLIGHT_STALE_MS) {
      takeDetailInFlightCount = 0;
      takeDetailInFlightSince = 0;
    }
    return takeDetailInFlightCount > 0 || detailNavGraceUntil > now;
  }

  function isFilterInFlightNow() {
    const now = Date.now();
    if (filterInFlightCount > 0 && filterInFlightSince > 0 && now - filterInFlightSince > NETWORK_INFLIGHT_STALE_MS) {
      filterInFlightCount = 0;
      filterInFlightSince = 0;
    }
    return filterInFlightCount > 0;
  }

  function applyHookInFlightState(data) {
    if (!data || typeof data !== "object") return;
    if (Number.isFinite(Number(data.inFlightTakeDetailCount))) {
      takeDetailInFlightCount = Math.max(0, Math.floor(Number(data.inFlightTakeDetailCount)));
      takeDetailInFlightSince = takeDetailInFlightCount > 0
        ? Number(data.lastTakeDetailStartAt) || takeDetailInFlightSince || Date.now()
        : 0;
    }
    if (Number.isFinite(Number(data.detailNavGraceUntil))) {
      const nextGrace = Number(data.detailNavGraceUntil);
      if (nextGrace > Date.now()) {
        detailNavGraceUntil = Math.max(detailNavGraceUntil, nextGrace);
      }
    }
    if (Number.isFinite(Number(data.inFlightFilterCount))) {
      filterInFlightCount = Math.max(0, Math.floor(Number(data.inFlightFilterCount)));
      filterInFlightSince = filterInFlightCount > 0
        ? Number(data.lastFilterStartAt) || filterInFlightSince || Date.now()
        : 0;
    }
  }

  function getRefreshTrackSnapshot() {
    updateRefreshTrackState(false);
    const filterInFlight = isFilterInFlightNow();
    if (!refreshTrack) {
      return { refreshPending: filterInFlight, refreshSettled: false, refreshSeq: 0 };
    }
    const elapsed = Date.now() - refreshTrack.clickedAt;
    const pending =
      (!refreshTrack.settled && elapsed < REFRESH_PENDING_MAX_MS) ||
      (filterInFlight && elapsed < NETWORK_INFLIGHT_STALE_MS);
    return {
      refreshPending: pending,
      refreshSettled: Boolean(refreshTrack.settled && !filterInFlight),
      refreshSeq: refreshTrack.seq,
    };
  }

  function normalizePickOrder(order) {
    const raw = String(order || "").toLowerCase().trim();
    if (raw === "random" || raw === "bottom") return raw;
    return "top";
  }

  function normalizeGenderFilter(val) {
    const raw = String(val ?? "").toLowerCase().trim();
    if (raw === "1" || raw === "l" || raw === "laki" || raw === "laki-laki" || raw === "male") return "1";
    if (raw === "2" || raw === "p" || raw === "perempuan" || raw === "female") return "2";
    if (raw === "all" || raw === "semua" || raw === "off" || raw === "none") return "all";
    return "auto";
  }

  function formatGenderSliceTag(slice) {
    const s = String(slice || "").trim();
    if (s === "1") return " [JK: Laki-laki]";
    if (s === "2") return " [JK: Perempuan]";
    return "";
  }

  function orderCardsByPickOrder(cards, pickOrder = "top") {
    if (!Array.isArray(cards) || cards.length <= 1) return Array.isArray(cards) ? cards.slice() : [];
    const mode = normalizePickOrder(pickOrder);
    if (mode === "bottom") return cards.slice().reverse();
    if (mode === "random") {
      const arr = cards.slice();
      for (let i = arr.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = arr[i];
        arr[i] = arr[j];
        arr[j] = tmp;
      }
      return arr;
    }
    return cards.slice();
  }

  function stopRapidBurstSweep() {
    if (rapidBurstTimer) {
      clearTimeout(rapidBurstTimer);
      rapidBurstTimer = null;
    }
    rapidBurstActive = false;
    rapidBurstRunId += 1;
  }

  function getApiWonTargetTtlMs(target) {
    return target?.preLocked ? API_PRELOCK_WON_TTL_MS : 18000;
  }

  function reportCapturedSltaFilter(data, allowDeferredRecheck = true) {
    if (!data || !data.filterReq || !data.filterReq.url || !data.filterReq.bodyText) return;
    const emitNow = () => {
      if (!isListPageUrl()) return false;
      const activeStatus = normalizeAutoStatusFilter(lastStateStatusFilter);
      const sltaActive = isSltaUmumFilterActive(activeStatus);
      const s1Active =
        lastStateMode === "s1" && isS1UmumFilterActive(lastStateS1Target || "ALL_S1", activeStatus);
      if (sltaActive && lastStateMode !== "s1") {
        const captured = {
          filterReq: {
            url: String(data.filterReq.url),
            bodyText: String(data.filterReq.bodyText),
            contentType: String(data.filterReq.contentType || "application/json"),
            capturedAt: Date.now(),
          },
          apiBase: String(data.apiBase || ""),
          filterResponseTemplate: String(data.filterResponseTemplate || "[]"),
          listUrl: String(window.location.href || "").split(/[?#]/)[0].replace(/\/+$/, ""),
          statusFilter: activeStatus,
          capturedAt: Date.now(),
        };
        lastCapturedSltaFilter = captured;
        try {
          Promise.resolve(
            chrome?.runtime?.sendMessage?.({
              type: "SSCASN_API_FILTER_CAPTURED",
              mode: "slta",
              ...captured,
            })
          ).catch(() => {});
        } catch {
          // ignore in isolated test harnesses
        }
        return true;
      }
      if (s1Active) {
        const capturedS1 = {
          filterReq: {
            url: String(data.filterReq.url),
            bodyText: String(data.filterReq.bodyText),
            contentType: String(data.filterReq.contentType || "application/json"),
            capturedAt: Date.now(),
          },
          apiBase: String(data.apiBase || ""),
          filterResponseTemplate: String(data.filterResponseTemplate || "[]"),
          listUrl: String(window.location.href || "").split(/[?#]/)[0].replace(/\/+$/, ""),
          targetJabatan: String(lastStateS1Target || "ALL_S1"),
          statusFilter: activeStatus,
          capturedAt: Date.now(),
        };
        lastCapturedS1Filter = capturedS1;
        try {
          Promise.resolve(
            chrome?.runtime?.sendMessage?.({
              type: "SSCASN_API_FILTER_CAPTURED",
              mode: "s1",
              ...capturedS1,
            })
          ).catch(() => {});
        } catch {
          // ignore in isolated test harnesses
        }
        return true;
      }
      return false;
    };
    if (!emitNow() && allowDeferredRecheck) {
      setTimeout(() => {
        emitNow();
      }, 260);
    }
  }

  function isApiHookMissingNow() {
    return Boolean(apiHookPongAt === 0 && apiHookFirstPingAt > 0 && Date.now() - apiHookFirstPingAt > 600);
  }

  function isApiDirectBusy() {
    if (apiDirectBatchInFlight && Date.now() - apiDirectBatchStartedAt >= API_DIRECT_BATCH_MAX_MS) {
      apiDirectBatchInFlight = false;
      apiDirectBatchStartedAt = 0;
      apiDirectStartLoopWaitSince = 0;
      try {
        window.postMessage({ source: "verdok-content", type: "VERDOK_API_CANCEL" }, "*");
      } catch {
        // ignore in isolated test harnesses
      }
    }
    if (apiDirectWonTarget && Date.now() - (apiDirectWonTarget.wonAt || 0) > getApiWonTargetTtlMs(apiDirectWonTarget)) {
      apiDirectWonTarget = null;
    }
    return Boolean(apiDirectBatchInFlight || apiDirectWonTarget);
  }

  function clearApiDirectRuntime(opts = {}) {
    apiDirectBatchInFlight = false;
    apiDirectBatchStartedAt = 0;
    apiDirectStartLoopAt = 0;
    apiDirectStartLoopWaitSince = 0;
    apiDirectStatusText = "";
    apiDirectWonTarget = null;
    if (apiDirectWonRetryTimer) {
      clearTimeout(apiDirectWonRetryTimer);
      apiDirectWonRetryTimer = null;
    }
    if (opts.disableHook) {
      apiDirectConfig.enabled = false;
      try {
        window.postMessage({ source: "verdok-content", type: "VERDOK_API_SYNC_CONFIG", config: { ...apiDirectConfig, enabled: false } }, "*");
        window.postMessage({ source: "verdok-content", type: "VERDOK_API_CANCEL" }, "*");
      } catch {
        // ignore in isolated test harnesses
      }
    }
  }

  function pingApiHook(force = false) {
    if (!force && apiHookPongAt > 0) return;
    if (Date.now() - apiHookPingSentAt < 250) return;
    const now = Date.now();
    apiHookPingSentAt = now;
    if (apiHookPongAt === 0 && apiHookFirstPingAt === 0) {
      apiHookFirstPingAt = now;
    }
    try {
      window.postMessage({ source: "verdok-content", type: "VERDOK_API_PING" }, "*");
    } catch {
      // ignore in isolated test harnesses
    }
  }

  function triggerApiDirectLoop(opts = {}) {
    stopRapidBurstSweep();
    disarmFastClaim();
    pingApiHook();
    if (isApiHookMissingNow()) {
      apiDirectStatusText = "⚠️ Hook API belum aktif di tab ini — mencoba mengaktifkan otomatis (atau tekan F5)...";
      return { hookMissing: true };
    }
    if (opts?.ensureEnabled && !apiDirectConfig.enabled) {
      apiDirectConfig = { ...apiDirectConfig, enabled: true };
      try {
        window.postMessage(
          { source: "verdok-content", type: "VERDOK_API_SYNC_CONFIG", config: apiDirectConfig },
          "*"
        );
      } catch {
        // ignore in isolated test harnesses
      }
    }
    const now = Date.now();
    if (!apiDirectStartLoopWaitSince) {
      apiDirectStartLoopWaitSince = now;
    }
    if (now - apiDirectStartLoopAt < 300) return { hookMissing: false };
    apiDirectStartLoopAt = now;
    const stalled =
      now - apiDirectStartLoopWaitSince >= 2000 &&
      !apiDirectBatchInFlight &&
      !isFilterInFlightNow() &&
      !isTakeDetailInFlightOrGrace();
    try {
      if (stalled) {
        apiDirectStartLoopWaitSince = now;
        window.postMessage({ source: "verdok-content", type: "VERDOK_API_CANCEL" }, "*");
        window.postMessage(
          { source: "verdok-content", type: "VERDOK_API_SYNC_CONFIG", config: { ...apiDirectConfig, enabled: true } },
          "*"
        );
        pingApiHook(true);
      }
      window.postMessage(
        {
          source: "verdok-content",
          type: "VERDOK_API_START_LOOP",
          forceEnable: Boolean(opts?.ensureEnabled || stalled),
          forceRestart: stalled,
        },
        "*"
      );
    } catch {
      // ignore in isolated test harnesses
    }
    return { hookMissing: false };
  }

  function syncApiDirectBridge(cfg) {
    const nextEnabled = Boolean(cfg && cfg.enabled && cfg.apiDirect);
    apiDirectConfig = {
      enabled: nextEnabled,
      mode: cfg?.mode === "s1" ? "s1" : "slta",
      targetJabatan: cfg?.targetJabatan || "ALL_S1",
      statusFilter: normalizeAutoStatusFilter(cfg?.statusFilter),
      excludeNiks: Array.isArray(cfg?.excludeNiks) ? cfg.excludeNiks.slice() : [],
      excludeRegs: Array.isArray(cfg?.excludeRegs) ? cfg.excludeRegs.slice() : [],
      pickOrder: normalizePickOrder(cfg?.pickOrder),
      genderFilter: normalizeGenderFilter(cfg?.genderFilter),
      rapidBurst: false,
      allowAutoRefresh: cfg?.allowAutoRefresh !== false,
      maxExtraWins:
        Number.isFinite(Number(cfg?.maxExtraWins)) && Number(cfg.maxExtraWins) >= 0
          ? Math.min(499, Math.floor(Number(cfg.maxExtraWins)))
          : 0,
      sharedFilterReq: cfg?.sharedFilterReq || null,
      sharedApiBase: cfg?.sharedApiBase || "",
      sharedFilterResponseTemplate: cfg?.sharedFilterResponseTemplate || "",
    };
    if (nextEnabled) {
      stopRapidBurstSweep();
      pingApiHook();
    } else if (!apiDirectWonTarget?.preLocked) {
      apiDirectBatchInFlight = false;
      apiDirectStatusText = "";
      apiDirectWonTarget = null;
      if (apiDirectWonRetryTimer) {
        clearTimeout(apiDirectWonRetryTimer);
        apiDirectWonRetryTimer = null;
      }
    }
    try {
      window.postMessage(
        { source: "verdok-content", type: "VERDOK_API_SYNC_CONFIG", config: apiDirectConfig },
        "*"
      );
    } catch {
      // ignore in isolated test harnesses
    }
  }

  function tryClickApiWonCard() {
    const target = apiDirectWonTarget;
    if (!target) return false;
    const wonTtl = getApiWonTargetTtlMs(target);
    const isSupList = isSupervisorListUrl();
    if ((!isListPageUrl() && !isSupList) || Date.now() - (target.wonAt || 0) > wonTtl) {
      apiDirectWonTarget = null;
      if (apiDirectWonRetryTimer) {
        clearTimeout(apiDirectWonRetryTimer);
        apiDirectWonRetryTimer = null;
      }
      return false;
    }
    if (isSupList) {
      const supRows = findSupervisorTableRows();
      let supMatch = supRows.find((r) => {
        if (target.nik && r.nik && String(r.nik) === String(target.nik)) return true;
        if (target.noRegister && r.noRegister && String(r.noRegister) === String(target.noRegister)) return true;
        return false;
      });
      const preLockWaitAge = Date.now() - (target.wonAt || 0);
      if (!supMatch && target.preLocked && !target.refreshedForCarrier && (supRows.length > 0 || preLockWaitAge >= 1200)) {
        const refreshAttempt = clickSscasnRefreshButton();
        if (refreshAttempt?.ok) {
          target.refreshedForCarrier = true;
          return false;
        }
      }
      // Give Angular time to process the single-item Refresh replay before falling back to a carrier row click
      if (!supMatch && target.preLocked && target.refreshedForCarrier && preLockWaitAge < 3500) {
        return false;
      }
      const carrierTtl = target.preLocked ? API_PRELOCK_WON_TTL_MS - 3000 : 16000;
      if (!supMatch && target.viaDirectLoop && Date.now() - (target.wonAt || 0) < carrierTtl) {
        supMatch = supRows.find((r) => r.btn && !isSupReadOnlyDetailButton(r.btn));
      }
      if (!supMatch && supRows.length === 0 && !target.refreshedForCarrier) {
        target.refreshedForCarrier = true;
        clickSscasnRefreshButton();
        return false;
      }
      if (!supMatch || !supMatch.btn || isSupReadOnlyDetailButton(supMatch.btn)) return false;
      apiDirectWonTarget = null;
      if (apiDirectWonRetryTimer) {
        clearTimeout(apiDirectWonRetryTimer);
        apiDirectWonRetryTimer = null;
      }
      supMatch.btn.click();
      try {
        Promise.resolve(
          chrome?.runtime?.sendMessage?.({
            type: "SUP_API_LOCK_CLICKED",
            nik: target.nik || supMatch.nik || "",
            noRegister: target.noRegister || supMatch.noRegister || "",
            nama: target.nama || supMatch.nama || "",
            id: target.id || "",
            preLocked: Boolean(target.preLocked),
          })
        ).catch(() => {});
      } catch {}
      return true;
    }
    const allCards = findApplicantCards();
    let match = allCards.find((c) => {
      if (!c?.el || c.el.offsetParent === null) return false;
      if (c.el.classList.contains("verdok-card-khusus") || c.el.dataset?.verdokIsUmum === "0") return false;
      if (target.nik && c.nik && String(c.nik) === String(target.nik)) return true;
      if (target.noRegister && c.noRegister && String(c.noRegister) === String(target.noRegister)) return true;
      return false;
    });
    // For Standby Pre-Lock tabs: if Angular already finished rendering an unfiltered list
    // before our payload arrived (allCards.length > 0), or if DOM is still empty after 1.2s
    // with no filter request currently in flight, click Refresh ONCE so api_hook.js intercepts
    // POST /filter at 0ms and renders ONLY the winning SLTA UMUM card.
    const preLockWaitAge = Date.now() - (target.wonAt || 0);
    const shouldPreLockRefresh =
      !match &&
      target.preLocked &&
      !target.refreshedForCarrier &&
      (allCards.length > 0 ||
        (!isFilterInFlightNow() && preLockWaitAge >= 1200) ||
        preLockWaitAge >= 4000);
    if (shouldPreLockRefresh) {
      const refreshAttempt = clickSscasnRefreshButton();
      if (refreshAttempt?.ok) {
        target.refreshedForCarrier = true;
        return false;
      }
    }
    // Direct API Loop may win a newly fetched applicant whose card isn't in Angular's current DOM.
    // Click any visible UMUM VERIFIKASI button as a carrier while well inside WON_LOCK_TTL_MS:
    // api_hook.js intercepts GET /take-detail/* BEFORE it leaves the browser and replays the winning 200 payload.
    const carrierTtl = target.preLocked ? API_PRELOCK_WON_TTL_MS - 3000 : 16000;
    if (!match && target.viaDirectLoop && Date.now() - (target.wonAt || 0) < carrierTtl) {
      match = allCards.find((c) => {
        if (!c?.el || c.el.offsetParent === null) return false;
        if (c.el.classList.contains("verdok-card-khusus") || c.el.dataset?.verdokIsUmum === "0") return false;
        const btn = Array.from(c.el.querySelectorAll("button, a")).find(
          (b) => /^\s*VERIFIKASI\s*$/i.test(b.innerText || "") && b.offsetParent !== null && !b.disabled
        );
        return Boolean(btn);
      });
    }
    // If DOM currently has 0 cards (empty state), click Refresh once so api_hook.js replays
    // [wonLockCache.winningItem] into Angular and renders the exact winning card at 0ms.
    if (!match && allCards.length === 0 && !target.refreshedForCarrier) {
      target.refreshedForCarrier = true;
      clickSscasnRefreshButton();
      return false;
    }
    if (!match) return false;

    const btn = Array.from(match.el.querySelectorAll("button, a")).find(
      (b) => /^\s*VERIFIKASI\s*$/i.test(b.innerText || "") && b.offsetParent !== null && !b.disabled
    );
    if (!btn) return false;
    const label = (btn.innerText || "").trim();
    if (/SUBMIT|SIMPAN|TUTUP|KUNCI/i.test(label)) return false;

    apiDirectWonTarget = null;
    if (apiDirectWonRetryTimer) {
      clearTimeout(apiDirectWonRetryTimer);
      apiDirectWonRetryTimer = null;
    }
    stopRapidBurstSweep();
    disarmFastClaim();
    resetHandledListErrorState();
    fastClaimClickGuardUntil = Date.now() + FAST_CLAIM_CLICK_GUARD_MS;
    detailNavGraceUntil = Math.max(detailNavGraceUntil, Date.now() + DETAIL_NAV_GRACE_DEFAULT_MS);
    btn.click();
    const claimInfo = {
      ok: true,
      nik: target.nik || match.nik || "",
      noRegister: target.noRegister || match.noRegister || "",
      clickedAt: Date.now(),
      via: "api_direct",
    };
    pendingAutoClaimResult = claimInfo;
    try {
      Promise.resolve(
        chrome?.runtime?.sendMessage?.({
          type: "SSCASN_FAST_CLAIMED",
          ...claimInfo,
        })
      ).catch(() => {});
    } catch {
      // ignore
    }
    return true;
  }

  function scheduleApiWonCardRetries() {
    if (apiDirectWonRetryTimer) clearTimeout(apiDirectWonRetryTimer);
    let tries = 0;
    const tick = () => {
      apiDirectWonRetryTimer = null;
      const target = apiDirectWonTarget;
      if (!target) return;
      if (tryClickApiWonCard()) return;
      tries += 1;
      const wonTtl = getApiWonTargetTtlMs(target);
      const elapsed = Date.now() - (Number(target.wonAt) || 0);
      if (apiDirectWonTarget && isListPageUrl() && elapsed < wonTtl) {
        const delayMs = tries <= 60 ? 25 : tries <= 160 ? 80 : 150;
        apiDirectWonRetryTimer = setTimeout(tick, delayMs);
      }
    };
    apiDirectWonRetryTimer = setTimeout(tick, 20);
  }

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("message", (ev) => {
      if (ev.source !== window || !ev.data || ev.data.source !== "verdok-api-hook") return;
      if (ev.data.type === "VERDOK_API_PONG") {
        apiHookPongAt = Date.now();
        apiHookFirstPingAt = 0;
        applyHookInFlightState(ev.data);
        if (ev.data.filterReq) {
          if (ev.data.isSupervisor || isSupervisorListUrl()) {
            try {
              Promise.resolve(
                chrome?.runtime?.sendMessage?.({
                  type: "SUP_API_FILTER_CAPTURED",
                  isSupervisor: true,
                  filterReq: ev.data.filterReq,
                  apiBase: String(ev.data.apiBase || ""),
                  filterResponseTemplate: String(ev.data.filterResponseTemplate || "[]"),
                  listUrl: String(window.location.href || "").split(/[?#]/)[0].replace(/\/+$/, ""),
                  capturedAt: Date.now(),
                })
              ).catch(() => {});
            } catch {}
          } else {
            reportCapturedSltaFilter(ev.data, false);
          }
        }
        if (ev.data.batchRunning && !apiDirectBatchInFlight && !apiDirectWonTarget && isListPageUrl()) {
          try {
            window.postMessage({ source: "verdok-content", type: "VERDOK_API_CANCEL" }, "*");
          } catch {
            // ignore
          }
        }
        if (ev.data.wonLockTarget && !apiDirectWonTarget && (isListPageUrl() || isSupervisorListUrl())) {
          apiDirectWonTarget = {
            id: ev.data.wonLockTarget.id || "",
            nik: ev.data.wonLockTarget.nik || "",
            noRegister: ev.data.wonLockTarget.noRegister || "",
            nama: ev.data.wonLockTarget.nama || "",
            viaDirectLoop: Boolean(ev.data.wonLockTarget.viaDirectLoop),
            preLocked: Boolean(ev.data.wonLockTarget.preLocked),
            wonAt: Number(ev.data.wonLockTarget.wonAt) || Date.now(),
          };
          apiDirectStatusText = `⚡ [Pre-Lock 0ms] NIK ${apiDirectWonTarget.nik || apiDirectWonTarget.id || ""} — membuka detail...`;
          if (!tryClickApiWonCard()) {
            scheduleApiWonCardRetries();
          }
        }
        return;
      }
      if (ev.data.type === "VERDOK_API_FILTER_CAPTURED") {
        apiHookPongAt = Date.now();
        if (ev.data.isSupervisor || isSupervisorListUrl()) {
          try {
            Promise.resolve(
              chrome?.runtime?.sendMessage?.({
                type: "SUP_API_FILTER_CAPTURED",
                isSupervisor: true,
                filterReq: ev.data.filterReq || null,
                apiBase: String(ev.data.apiBase || ""),
                filterResponseTemplate: String(ev.data.filterResponseTemplate || "[]"),
                listUrl: String(window.location.href || "").split(/[?#]/)[0].replace(/\/+$/, ""),
                capturedAt: Date.now(),
              })
            ).catch(() => {});
          } catch {}
          return;
        }
        if (isListPageUrl() && !apiDirectWonTarget) {
          lastDetailLockSnapshot = null;
        }
        reportCapturedSltaFilter(ev.data, true);
        return;
      }
      if (ev.data.type === "VERDOK_API_DETAIL_LOCK_CAPTURED") {
        apiHookPongAt = Date.now();
        const snap = ev.data.snapshot;
        if (snap && snap.id && snap.responseText) {
          lastDetailLockSnapshot = snap;
        }
        return;
      }
      if (ev.data.type === "VERDOK_API_DETAIL_LOCK_RESULT") {
        apiHookPongAt = Date.now();
        const reqId = String(ev.data.requestId || "");
        const entry = pendingDetailLockResolvers.get(reqId);
        if (entry) {
          clearTimeout(entry.timer);
          pendingDetailLockResolvers.delete(reqId);
          const snap = ev.data.snapshot;
          if (snap && snap.id && snap.responseText) {
            lastDetailLockSnapshot = snap;
            entry.resolve(snap);
          } else {
            entry.resolve(null);
          }
        }
        return;
      }
      if (ev.data.type === "VERDOK_API_TAKE_DETAIL_STATE" || ev.data.type === "VERDOK_API_FILTER_STATE") {
        apiHookPongAt = Date.now();
        applyHookInFlightState(ev.data);
        return;
      }
      if (ev.data.type === "VERDOK_API_PRELOCK_PROGRESS") {
        apiHookPongAt = Date.now();
        const reqId = String(ev.data.requestId || "");
        if (!reqId || !pendingPreLockResolvers.has(reqId)) return;
        try {
          Promise.resolve(
            chrome?.runtime?.sendMessage?.({
              type: "SSCASN_API_PRELOCK_PROGRESS",
              progressId: String(ev.data.progressId || ""),
              mode: ev.data.mode === "s1" ? "s1" : "slta",
              sweep: Number(ev.data.sweep) || 1,
              maxSweeps: Number(ev.data.maxSweeps) || 25,
              genderSlice: String(ev.data.genderSlice ?? ""),
              totalCards: Number(ev.data.totalCards) || 0,
              eligibleCards: Number(ev.data.eligibleCards) || 0,
              errorText: String(ev.data.errorText || "").slice(0, 160),
            })
          ).catch(() => {});
        } catch {
          // ignore messaging errors in isolated harnesses
        }
        return;
      }
      if (ev.data.type === "VERDOK_API_PRELOCK_RESULT") {
        apiHookPongAt = Date.now();
        const reqId = String(ev.data.requestId || "");
        const entry = pendingPreLockResolvers.get(reqId);
        if (entry) {
          clearTimeout(entry.timer);
          pendingPreLockResolvers.delete(reqId);
          entry.resolve(ev.data);
        }
        return;
      }
      if (ev.data.type === "VERDOK_API_UNLOCK_RESULT") {
        apiHookPongAt = Date.now();
        const reqId = String(ev.data.requestId || "");
        const entry = pendingUnlockResolvers.get(reqId);
        if (entry) {
          clearTimeout(entry.timer);
          pendingUnlockResolvers.delete(reqId);
          entry.resolve(ev.data);
        }
        return;
      }
      if (ev.data.type === "VERDOK_API_RECLAIM_RESULT") {
        apiHookPongAt = Date.now();
        const reqId = String(ev.data.requestId || "");
        const entry = pendingReclaimResolvers.get(reqId);
        if (entry) {
          clearTimeout(entry.timer);
          pendingReclaimResolvers.delete(reqId);
          entry.resolve(ev.data);
        }
        return;
      }
      if (ev.data.type === "VERDOK_API_LOOKUP_BY_NIK_RESULT") {
        apiHookPongAt = Date.now();
        const reqId = String(ev.data.requestId || "");
        const entry = pendingNikLookupResolvers.get(reqId);
        if (entry) {
          clearTimeout(entry.timer);
          pendingNikLookupResolvers.delete(reqId);
          entry.resolve(ev.data);
        }
        return;
      }
      if (ev.data.type === "VERDOK_API_DIAG") {
        apiHookPongAt = Date.now();
        apiHookFirstPingAt = 0;
        apiDirectStartLoopWaitSince = 0;
        if (ev.data.message) {
          apiDirectStatusText = `⚠️ [API] ${ev.data.message}`;
        }
        return;
      }
      if (ev.data.type === "VERDOK_API_AUTH_ISSUE") {
        apiHookPongAt = Date.now();
        try {
          chrome.runtime?.sendMessage?.({
            type: "SSO_RELOGIN_API_SIGNAL",
            status: Number(ev.data.status) || 0,
            url: String(ev.data.url || ""),
            message: String(ev.data.message || ""),
          });
        } catch {
          // ignore if runtime unavailable
        }
        return;
      }
      if (ev.data.type === "VERDOK_API_AUTH_OK") {
        apiHookPongAt = Date.now();
        try {
          chrome.runtime?.sendMessage?.({
            type: "SSO_RELOGIN_API_OK",
            url: String(ev.data.url || ""),
          });
        } catch {
          // ignore if runtime unavailable
        }
        return;
      }
      if (ev.data.type === "VERDOK_API_CARD_LOCKED") {
        apiHookPongAt = Date.now();
        if (apiDirectBatchInFlight) apiDirectBatchStartedAt = Date.now();
        recordLockedCard({
          nik: ev.data.nik || "",
          noRegister: ev.data.noRegister || "",
          lockedBy: ev.data.lockedBy || "",
          message: ev.data.message || "",
        });
        return;
      }
      if (ev.data.type === "VERDOK_API_CARDS_LOCKED") {
        apiHookPongAt = Date.now();
        if (apiDirectBatchInFlight) apiDirectBatchStartedAt = Date.now();
        const items = Array.isArray(ev.data.items) ? ev.data.items : [];
        let changed = false;
        for (const it of items) {
          if (
            recordLockedCard({
              nik: it?.nik || "",
              noRegister: it?.noRegister || "",
              lockedBy: it?.lockedBy || "",
              message: it?.message || "",
              applyNow: false,
            })
          ) {
            changed = true;
          }
        }
        if (changed) applyLockBadgesToVisibleCards();
        return;
      }
      if (ev.data.type === "VERDOK_API_BATCH_START") {
        apiHookPongAt = Date.now();
        apiHookFirstPingAt = 0;
        apiDirectStartLoopWaitSince = 0;
        stopRapidBurstSweep();
        disarmFastClaim();
        apiDirectBatchInFlight = true;
        apiDirectBatchStartedAt = Date.now();
        apiDirectStatusText = `⚡ [API 0ms] Sweep #${ev.data.sweep || 1}/${ev.data.maxSweeps || 60} — mencari pelamar bebas tanpa Refresh DOM...`;
        apiDirectWonTarget = null;
        return;
      }
      if (ev.data.type === "VERDOK_API_SWEEP_RETRY") {
        apiHookPongAt = Date.now();
        apiHookFirstPingAt = 0;
        apiDirectStartLoopWaitSince = 0;
        stopRapidBurstSweep();
        disarmFastClaim();
        apiDirectBatchInFlight = true;
        apiDirectBatchStartedAt = Date.now();
        const whoLocked = extractLockerNameFromText(ev.data.errorText);
        const reasonSummary = whoLocked ? `terakhir dikunci ${whoLocked}` : (ev.data.errorText || "mencari pelamar bebas");
        const genderTag = formatGenderSliceTag(ev.data.genderSlice);
        apiDirectStatusText = `⚡ [API 0ms] Sweep #${ev.data.sweep || 2}/${ev.data.maxSweeps || 60}${genderTag} (refresh API di background) — ${reasonSummary}...`;
        return;
      }
      if (ev.data.type === "VERDOK_API_BONUS_LOCK_WON") {
        apiHookPongAt = Date.now();
        try {
          Promise.resolve(
            chrome?.runtime?.sendMessage?.({
              type: "SSCASN_API_BONUS_LOCK_WON",
              ...(ev.data.isSupervisor || isSupervisorListUrl() ? { isSupervisor: true, statusFilter: String(ev.data.statusFilter || "ALL").toUpperCase() } : {}),
              mode:
                ev.data.mode === "s1" || ev.data.mode === "slta"
                  ? ev.data.mode
                  : apiDirectConfig.mode === "s1"
                    ? "s1"
                    : "slta",
              targetJabatan:
                ev.data.mode === "s1"
                  ? ev.data.targetJabatan || apiDirectConfig.targetJabatan || "ALL_S1"
                  : ev.data.mode === "slta"
                    ? ""
                    : apiDirectConfig.mode === "s1"
                      ? apiDirectConfig.targetJabatan || "ALL_S1"
                      : "",
              id: ev.data.id || "",
              nik: ev.data.nik || "",
              noRegister: ev.data.noRegister || "",
              nama: ev.data.nama || "",
              winningItem: ev.data.winningItem || null,
              responseText: ev.data.responseText || "",
              filterResponseTemplate: ev.data.filterResponseTemplate || "[]",
              filterReq: ev.data.filterReq || null,
              apiBase: ev.data.apiBase || "",
              sweep: ev.data.sweep || 1,
              genderSlice: ev.data.genderSlice || "",
            })
          ).catch(() => {});
        } catch {
          // ignore messaging errors in isolated harnesses
        }
        return;
      }
      if (ev.data.type === "VERDOK_API_NEED_FILTER_CAPTURE") {
        apiHookPongAt = Date.now();
        apiHookFirstPingAt = 0;
        apiDirectStartLoopWaitSince = 0;
        if (!isListPageUrl() || getActivePendingDetailClose() || !apiDirectConfig.enabled) return;
        const refreshSnap = getRefreshTrackSnapshot();
        if (refreshSnap.refreshPending) return;
        apiDirectStatusText = "⚡ [API 0ms] Menangkap payload filter UMUM (1x Refresh)...";
        clickSscasnRefreshButton();
        return;
      }
      if (ev.data.type === "VERDOK_API_LOCK_WON") {
        apiHookPongAt = Date.now();
        apiHookFirstPingAt = 0;
        apiDirectStartLoopWaitSince = 0;
        apiDirectBatchInFlight = false;
        apiDirectBatchStartedAt = 0;
        const wonGenderTag = formatGenderSliceTag(ev.data.genderSlice);
        apiDirectStatusText = ev.data.preLocked
          ? `⚡ [Pre-Lock 0ms] NIK ${ev.data.nik || ev.data.id || ""} — membuka detail...`
          : `⚡ [API 0ms] Menang lock NIK ${ev.data.nik || ev.data.id || ""} (Sweep #${ev.data.sweep || 1}${wonGenderTag}) — membuka detail...`;
        apiDirectWonTarget = {
          id: ev.data.id || "",
          nik: ev.data.nik || "",
          noRegister: ev.data.noRegister || "",
          nama: ev.data.nama || "",
          viaDirectLoop: Boolean(ev.data.viaDirectLoop),
          preLocked: Boolean(ev.data.preLocked),
          wonAt: Date.now(),
        };
        if (!tryClickApiWonCard()) {
          scheduleApiWonCardRetries();
        }
        return;
      }
      if (ev.data.type === "VERDOK_API_ALL_FAILED") {
        apiHookPongAt = Date.now();
        apiHookFirstPingAt = 0;
        apiDirectStartLoopWaitSince = 0;
        apiDirectBatchInFlight = false;
        apiDirectBatchStartedAt = 0;
        apiDirectStatusText = "";
        apiDirectWonTarget = null;
        if (!isListPageUrl() || getActivePendingDetailClose()) return;
        markAllVisibleListErrorsHandled({ fromAck: true });
        fastClaimClickGuardUntil = 0;
        const errText = ev.data.errorText || "Semua kartu di halaman ini terkunci (API)";
        const prevNiks = Array.isArray(ev.data.allNiks) ? ev.data.allNiks.slice() : [];
        if (ev.data.allowAutoRefresh !== false && apiDirectConfig.allowAutoRefresh) {
          // Do NOT arm DOM rapidBurst when Mode API Langsung is active!
          const refreshRes = clickSscasnRefreshButton();
          if (refreshRes?.ok) {
            emitFastRoamEvent({
              action: "refreshed",
              failedNik: ev.data.failedNik || "",
              errorText: `[API 0ms] ${errText}`,
              previousNiks: prevNiks,
              totalCards: ev.data.total || prevNiks.length,
              clickedAt: Date.now(),
            });
            return;
          }
        }
        emitFastRoamEvent({
          action: "exhausted",
          failedNik: ev.data.failedNik || "",
          errorText: `[API 0ms] ${errText}`,
          totalCards: ev.data.total || prevNiks.length,
          clickedAt: Date.now(),
        });
      }
    });
  }

  function disarmFastClaim() {
    fastClaimConfig.enabled = false;
  }

  function disarmFastRoam() {
    fastRoamConfig.enabled = false;
    fastRoamConfig.lastClickedNik = "";
  }

  function syncFastRoamConfig(cfg) {
    if (!cfg || cfg.enabled === false) {
      disarmFastRoam();
      return;
    }
    fastRoamConfig = {
      enabled: true,
      mode: cfg.mode === "s1" ? "s1" : "slta",
      targetJabatan: cfg.targetJabatan || "ALL_S1",
      statusFilter: normalizeAutoStatusFilter(cfg.statusFilter),
      koreksiOnly: Boolean(cfg.koreksiOnly),
      excludeNiks: Array.isArray(cfg.excludeNiks) ? cfg.excludeNiks.slice() : [],
      excludeRegs: Array.isArray(cfg.excludeRegs) ? cfg.excludeRegs.slice() : [],
      persistentExcludeNiks: Array.isArray(cfg.persistentExcludeNiks) ? cfg.persistentExcludeNiks.slice() : [],
      allowAutoRefresh: cfg.allowAutoRefresh !== false,
      pickOrder: normalizePickOrder(cfg.pickOrder),
      rapidBurst: Boolean(cfg.rapidBurst),
      lastClickedNik:
        cfg.lastClickedNik !== undefined ? String(cfg.lastClickedNik || "") : fastRoamConfig.lastClickedNik,
    };
  }

  function consumePendingFastRoamEvents() {
    if (!pendingFastRoamEvents.length) return [];
    const out = pendingFastRoamEvents;
    pendingFastRoamEvents = [];
    return out;
  }

  function emitFastRoamEvent(ev) {
    fastRoamEventSeq += 1;
    const payload = {
      id: `${Date.now()}-${fastRoamEventSeq}`,
      ...ev,
    };
    pendingFastRoamEvents.push(payload);
    if (pendingFastRoamEvents.length > 20) {
      pendingFastRoamEvents.splice(0, pendingFastRoamEvents.length - 20);
    }
    try {
      Promise.resolve(
        chrome?.runtime?.sendMessage?.({
          type: "SSCASN_FAST_ROAMED",
          ...payload,
        })
      ).catch(() => {});
    } catch {
      // ignore messaging issues in isolated harnesses
    }
    return payload;
  }

  function tryFastRoamOnListError() {
    if (rapidBurstActive || apiDirectConfig.enabled || isApiDirectBusy()) return null;
    if (!fastRoamConfig.enabled || !fastRoamConfig.lastClickedNik) return null;
    if (!isListPageUrl()) {
      disarmFastRoam();
      return null;
    }
    if (getActivePendingDetailClose()) return null;

    const toast = findListErrorToast();
    if (!toast) return null;

    markListErrorHandled(toast, { fromAck: true });
    fastClaimClickGuardUntil = 0;

    const failedNik = fastRoamConfig.lastClickedNik;
    fastRoamConfig.lastClickedNik = "";
    if (failedNik) {
      recordLockedCard({ nik: failedNik, message: toast.text });
    }
    if (failedNik && !fastRoamConfig.excludeNiks.includes(failedNik)) {
      fastRoamConfig.excludeNiks.push(failedNik);
    }

    const mode = fastRoamConfig.mode === "s1" ? "s1" : "slta";
    const targetJabatan = fastRoamConfig.targetJabatan || "ALL_S1";
    const statusFilter = normalizeAutoStatusFilter(fastRoamConfig.statusFilter);
    const koreksiOnly = mode === "s1" && Boolean(fastRoamConfig.koreksiOnly);
    const filterActive =
      mode === "s1"
        ? koreksiOnly
          ? true
          : isS1UmumFilterActive(targetJabatan, statusFilter)
        : isSltaUmumFilterActive(statusFilter);
    if (!filterActive) {
      return emitFastRoamEvent({
        action: "error_only",
        failedNik,
        errorText: toast.text,
        clickedAt: Date.now(),
      });
    }

    const allCards =
      mode === "s1"
        ? koreksiOnly
          ? findVisibleS1KoreksiCards(targetJabatan)
          : findVisibleS1UmumCards(targetJabatan)
        : findVisibleSltaUmumCards();
    const cards = filterCardsByExclusions(allCards, {
      excludeNiks: fastRoamConfig.excludeNiks,
      excludeRegs: fastRoamConfig.excludeRegs,
    });

    if (cards.length > 0) {
      const clickRes = clickTopApplicantCard(cards, "Tombol VERIFIKASI tidak ditemukan.", {
        pickOrder: fastRoamConfig.pickOrder,
      });
      if (clickRes?.ok) {
        return emitFastRoamEvent({
          action: "roamed",
          failedNik,
          nextNik: clickRes.nik || "",
          noRegister: clickRes.noRegister || "",
          errorText: toast.text,
          totalCards: allCards.length,
          availCards: cards.length,
          clickedAt: Date.now(),
        });
      }
    }

    if (fastRoamConfig.allowAutoRefresh) {
      const prevNiks = Array.from(
        new Set([...allCards.map((c) => c.nik).filter(Boolean), ...fastRoamConfig.excludeNiks])
      );
      const persistentExcludes = fastRoamConfig.persistentExcludeNiks.slice();
      const refreshRes = clickSscasnRefreshButton({
        armFastClaim: {
          enabled: true,
          mode,
          targetJabatan,
          statusFilter,
          koreksiOnly,
          excludeNiks: persistentExcludes,
          excludeRegs: fastRoamConfig.excludeRegs.slice(),
          previousNiks: prevNiks,
          emptyState: false,
          pickOrder: fastRoamConfig.pickOrder,
          rapidBurst: fastRoamConfig.rapidBurst,
        },
      });
      if (refreshRes?.ok) {
        return emitFastRoamEvent({
          action: "refreshed",
          failedNik,
          errorText: toast.text,
          previousNiks: prevNiks,
          totalCards: allCards.length,
          clickedAt: Date.now(),
        });
      }
    }

    return emitFastRoamEvent({
      action: "exhausted",
      failedNik,
      errorText: toast.text,
      totalCards: allCards.length,
      clickedAt: Date.now(),
    });
  }

  function syncFastClaimConfig(cfg) {
    if (!cfg || cfg.enabled === false || apiDirectConfig.enabled || cfg.apiDirect) {
      disarmFastClaim();
      return;
    }
    fastClaimConfig = {
      enabled: true,
      mode: cfg.mode === "s1" ? "s1" : "slta",
      targetJabatan: cfg.targetJabatan || "ALL_S1",
      statusFilter: normalizeAutoStatusFilter(cfg.statusFilter),
      koreksiOnly: Boolean(cfg.koreksiOnly),
      excludeNiks: Array.isArray(cfg.excludeNiks) ? cfg.excludeNiks.slice() : [],
      excludeRegs: Array.isArray(cfg.excludeRegs) ? cfg.excludeRegs.slice() : [],
      previousNiks: Array.isArray(cfg.previousNiks) ? cfg.previousNiks.slice() : [],
      emptyState: Boolean(cfg.emptyState),
      pickOrder: normalizePickOrder(cfg.pickOrder),
      rapidBurst: Boolean(cfg.rapidBurst),
      armedAt: Date.now(),
    };
  }

  function consumePendingAutoClaim() {
    const res = pendingAutoClaimResult;
    pendingAutoClaimResult = null;
    return res;
  }

  function clickSingleCardElement(card) {
    if (!card?.el || card.el.offsetParent === null) return { ok: false };
    const btn = Array.from(card.el.querySelectorAll("button, a")).find(
      (b) => /^\s*VERIFIKASI\s*$/i.test(b.innerText || "") && b.offsetParent !== null && !b.disabled
    );
    if (!btn) return { ok: false };
    const label = (btn.innerText || "").trim();
    if (/SUBMIT|SIMPAN|TUTUP|KUNCI/i.test(label)) return { ok: false };
    btn.click();
    return { ok: true, nik: card.nik || "", noRegister: card.noRegister || "" };
  }

  function startRapidBurstSweep(cards, cfg = {}) {
    const ordered = orderCardsByPickOrder(cards, cfg.pickOrder);
    if (!ordered.length) return { ok: false, error: "Tombol VERIFIKASI tidak ditemukan." };

    stopRapidBurstSweep();
    markAllVisibleListErrorsHandled({ fromAck: true });
    resetHandledListErrorState();
    disarmFastClaim();

    const firstRes = clickSingleCardElement(ordered[0]);
    if (!firstRes.ok) return { ok: false, error: "Tombol VERIFIKASI tidak ditemukan." };

    const attemptedNiks = [];
    if (firstRes.nik) attemptedNiks.push(firstRes.nik);

    if (ordered.length === 1) {
      fastClaimClickGuardUntil = Date.now() + FAST_CLAIM_CLICK_GUARD_MS;
      if (fastRoamConfig.enabled) {
        fastRoamConfig.lastClickedNik = firstRes.nik || "";
      }
      return { ok: true, nik: firstRes.nik, noRegister: firstRes.noRegister, burstCount: 1 };
    }

    rapidBurstActive = true;
    const runId = rapidBurstRunId;
    const totalQueue = ordered.length;
    const mode = cfg.mode === "s1" ? "s1" : "slta";
    const targetJabatan = cfg.targetJabatan || "ALL_S1";
    const pickOrder = normalizePickOrder(cfg.pickOrder);
    const allowAutoRefresh =
      cfg.allowAutoRefresh !== undefined ? Boolean(cfg.allowAutoRefresh) : fastRoamConfig.allowAutoRefresh !== false;
    fastClaimClickGuardUntil = Date.now() + Math.max(FAST_CLAIM_CLICK_GUARD_MS, totalQueue * RAPID_BURST_STEP_MS + RAPID_BURST_SETTLE_MS + 350);

    let idx = 1;
    const step = () => {
      if (runId !== rapidBurstRunId || !rapidBurstActive) return;
      if (!isListPageUrl() || getActivePendingDetailClose()) {
        stopRapidBurstSweep();
        return;
      }

      if (idx < ordered.length) {
        const card = ordered[idx];
        idx += 1;
        const res = clickSingleCardElement(card);
        if (res.ok && res.nik) {
          attemptedNiks.push(res.nik);
        }
        rapidBurstTimer = setTimeout(step, RAPID_BURST_STEP_MS);
        return;
      }

      // All cards in burst clicked; wait for any in-flight take-detail requests or /detail navigation
      const burstFinishedAt = Date.now();
      const settleAfterBurst = () => {
        if (runId !== rapidBurstRunId || !rapidBurstActive) return;
        if (!isListPageUrl() || getActivePendingDetailClose()) {
          rapidBurstActive = false;
          rapidBurstTimer = null;
          return;
        }
        if (
          isTakeDetailInFlightOrGrace() &&
          Date.now() - burstFinishedAt < NETWORK_INFLIGHT_STALE_MS
        ) {
          rapidBurstTimer = setTimeout(settleAfterBurst, 150);
          return;
        }
        rapidBurstActive = false;
        rapidBurstTimer = null;

        const latestToast = findListErrorToast();
        const errText = latestToast?.text || "Semua kartu di halaman ini terkunci";
        markAllVisibleListErrorsHandled({ fromAck: true });
        fastClaimClickGuardUntil = 0;

        if (allowAutoRefresh) {
          const koreksiOnly = mode === "s1" && Boolean(cfg.koreksiOnly || fastRoamConfig.koreksiOnly);
          const allNow =
            mode === "s1"
              ? koreksiOnly
                ? findVisibleS1KoreksiCards(targetJabatan)
                : findVisibleS1UmumCards(targetJabatan)
              : findVisibleSltaUmumCards();
          const prevNiks = Array.from(
            new Set([
              ...allNow.map((c) => c.nik).filter(Boolean),
              ...attemptedNiks,
              ...(Array.isArray(fastRoamConfig.excludeNiks) ? fastRoamConfig.excludeNiks : []),
            ])
          );
          const persistentExcludes = Array.isArray(fastRoamConfig.persistentExcludeNiks)
            ? fastRoamConfig.persistentExcludeNiks.slice()
            : [];
          const excludeRegs = Array.isArray(fastRoamConfig.excludeRegs)
            ? fastRoamConfig.excludeRegs.slice()
            : Array.isArray(cfg.excludeRegs)
              ? cfg.excludeRegs.slice()
              : [];
          const refreshRes = clickSscasnRefreshButton({
            armFastClaim: {
              enabled: true,
              mode,
              targetJabatan,
              koreksiOnly,
              excludeNiks: persistentExcludes,
              excludeRegs,
              previousNiks: prevNiks,
              emptyState: false,
              pickOrder,
              rapidBurst: true,
            },
          });
          if (refreshRes?.ok) {
            emitFastRoamEvent({
              action: "refreshed",
              failedNik: attemptedNiks[attemptedNiks.length - 1] || "",
              errorText: errText,
              previousNiks: prevNiks,
              totalCards: totalQueue,
              clickedAt: Date.now(),
            });
            return;
          }
        }

        emitFastRoamEvent({
          action: "exhausted",
          failedNik: attemptedNiks[attemptedNiks.length - 1] || "",
          errorText: errText,
          totalCards: totalQueue,
          clickedAt: Date.now(),
        });
      };
      rapidBurstTimer = setTimeout(settleAfterBurst, RAPID_BURST_SETTLE_MS);
    };

    rapidBurstTimer = setTimeout(step, RAPID_BURST_STEP_MS);
    return { ok: true, nik: firstRes.nik, noRegister: firstRes.noRegister, burstCount: totalQueue };
  }

  function tryFastClaimOnList(via = "observer", overrideOpts = null) {
    if (rapidBurstActive || apiDirectConfig.enabled || overrideOpts?.apiDirect || isApiDirectBusy()) return null;
    const cfg = overrideOpts || fastClaimConfig;
    if (!overrideOpts && !fastClaimConfig.enabled) return null;
    if (!isListPageUrl()) {
      disarmFastClaim();
      return null;
    }
    if (Date.now() < fastClaimClickGuardUntil) return null;
    if (isTakeDetailInFlightOrGrace()) return null;
    if (findListErrorToast()) return null;

    const mode = cfg.mode === "s1" ? "s1" : "slta";
    const targetJabatan = cfg.targetJabatan || "ALL_S1";
    const statusFilter = normalizeAutoStatusFilter(cfg.statusFilter);
    const koreksiOnly = mode === "s1" && Boolean(cfg.koreksiOnly);
    const filterActive =
      mode === "s1"
        ? koreksiOnly
          ? true
          : isS1UmumFilterActive(targetJabatan, statusFilter)
        : isSltaUmumFilterActive(statusFilter);
    if (!filterActive) return null;

    const excludeNiks = Array.isArray(cfg.excludeNiks) ? cfg.excludeNiks.slice() : [];
    const excludeRegs = Array.isArray(cfg.excludeRegs) ? cfg.excludeRegs.slice() : [];
    const activePendingClose = getActivePendingDetailClose();
    if (activePendingClose?.nik) excludeNiks.push(activePendingClose.nik);
    if (activePendingClose?.noRegister) excludeRegs.push(activePendingClose.noRegister);

    const midRefreshPrevNiks =
      Array.isArray(cfg.previousNiks) && cfg.previousNiks.length > 0
        ? cfg.previousNiks
        : fastClaimConfig.previousNiks;
    if (
      refreshTrack &&
      !refreshTrack.settled &&
      Date.now() - refreshTrack.clickedAt < REFRESH_PENDING_MAX_MS &&
      Array.isArray(midRefreshPrevNiks) &&
      midRefreshPrevNiks.length > 0
    ) {
      for (const n of midRefreshPrevNiks) {
        if (n) excludeNiks.push(n);
      }
    }

    const allCards =
      mode === "s1"
        ? koreksiOnly
          ? findVisibleS1KoreksiCards(targetJabatan)
          : findVisibleS1UmumCards(targetJabatan)
        : findVisibleSltaUmumCards();
    const cards = filterCardsByExclusions(allCards, { excludeNiks, excludeRegs });
    if (!cards.length) return null;

    const pickOrder = normalizePickOrder(cfg.pickOrder);
    const clickRes = cfg.rapidBurst
      ? startRapidBurstSweep(cards, {
          mode,
          targetJabatan,
          koreksiOnly,
          pickOrder,
          excludeRegs,
          allowAutoRefresh: fastRoamConfig.allowAutoRefresh,
        })
      : clickTopApplicantCard(cards, "Tombol VERIFIKASI tidak ditemukan.", { pickOrder });
    if (!clickRes?.ok) return null;

    if (!cfg.rapidBurst) {
      fastClaimClickGuardUntil = Date.now() + FAST_CLAIM_CLICK_GUARD_MS;
    }
    disarmFastClaim();
    const claimInfo = {
      ok: true,
      nik: clickRes.nik || "",
      noRegister: clickRes.noRegister || "",
      clickedAt: Date.now(),
      via,
    };
    if (!overrideOpts) {
      pendingAutoClaimResult = claimInfo;
      try {
        Promise.resolve(
          chrome?.runtime?.sendMessage?.({
            type: "SSCASN_FAST_CLAIMED",
            ...claimInfo,
          })
        ).catch(() => {});
      } catch {
        // ignore messaging issues in isolated harnesses
      }
    }
    return claimInfo;
  }

  function clickSscasnRefreshButton(opts = {}) {
    const url = window.location.href || "";
    if (/\/detail(?:[/?#]|$)/i.test(url)) {
      return { ok: false, reason: "detail", error: "Diblokir: sedang di halaman detail, bukan list pelamar." };
    }

    stopRapidBurstSweep();
    markAllVisibleListErrorsHandled({ fromAck: true });

    const { btn: refreshBtn, disabled } = findSscasnRefreshButton();
    if (!refreshBtn) {
      return { ok: false, reason: "missing", error: "Tombol Refresh tidak ditemukan." };
    }
    if (disabled) {
      if (refreshTrack && !refreshTrack.settled) refreshTrack.sawLoading = true;
      disarmFastClaim();
      return { ok: false, reason: "disabled", error: "Tombol Refresh sedang memuat data." };
    }

    refreshSeqCounter += 1;
    refreshTrack = {
      seq: refreshSeqCounter,
      clickedAt: Date.now(),
      sawLoading: false,
      settled: false,
      settledAt: 0,
    };
    fastClaimClickGuardUntil = 0;
    if (fastRoamConfig.enabled) {
      fastRoamConfig.lastClickedNik = "";
      fastRoamConfig.excludeNiks = fastRoamConfig.persistentExcludeNiks.slice();
    }

    refreshBtn.click();
    if (isButtonDisabledOrLoading(refreshBtn) || hasVisibleListLoadingIndicator()) {
      refreshTrack.sawLoading = true;
    }
    if (opts?.armFastClaim) {
      syncFastClaimConfig(opts.armFastClaim);
    }
    if (typeof scheduleBadgeScan === "function") {
      setTimeout(scheduleBadgeScan, 350);
    }
    return { ok: true, method: "button", seq: refreshTrack.seq };
  }

  function filterCardsByExclusions(cards, opts = {}) {
    const excludeNikSet = normalizeExcludeNiks(opts?.excludeNiks);
    const excludeRegSet = normalizeExcludeNiks(opts?.excludeRegs);
    if (!excludeNikSet && !excludeRegSet) return cards;
    return cards.filter((c) => {
      if (excludeNikSet && c.nik && excludeNikSet.has(c.nik)) return false;
      if (excludeRegSet && c.noRegister && excludeRegSet.has(c.noRegister)) return false;
      return true;
    });
  }

  function getActivePendingDetailClose() {
    if (!pendingDetailClose) return null;
    if (
      !pendingDetailClose.confirmedExit &&
      Date.now() - (pendingDetailClose.clickedAt || 0) > DETAIL_CLOSE_PENDING_TTL_MS
    ) {
      pendingDetailClose = null;
      persistPendingDetailClose(null);
      return null;
    }
    return { ...pendingDetailClose };
  }

  function getSscasnPageState(knownDetailKey = "", opts = {}) {
    const mode = opts?.mode === "s1" ? "s1" : "slta";
    const targetJabatan = opts?.targetJabatan || "ALL_S1";
    const url = window.location.href || "";
    const isDetail = /\/portal\/verification\/verifikator\/[^/?#]+\/detail(?:[/?#]|$)/i.test(url);
    const isList = !isDetail && /\/portal\/verification\/verifikator\/[^/?#]+\/?(?:[?#].*)?$/i.test(url);

    if (isList) {
      checkDetailCloseNavigation();
      const activePendingClose = getActivePendingDetailClose();
      const apiDirectBusy = isApiDirectBusy();
      const listToast = rapidBurstActive || apiDirectBusy ? null : findListErrorToast();
      const listError = listToast ? listToast.text : "";
      const bodyText = document.body ? document.body.innerText || "" : "";
      const hasEmptyBanner =
        /Data\s+Tidak\s+Ditemukan|Pencarian\s+dengan\s+filter\s+aktif\s+tidak\s+menemukan\s+kecocokan\s+pelamar|Tidak\s+ada\s+data\s+pelamar/i.test(
          bodyText
        );
      const refreshSnap = getRefreshTrackSnapshot();
      const fastRoamEvents = consumePendingFastRoamEvents();
      if (opts?.armFastRoam) {
        if (activePendingClose || opts.armFastRoam.enabled === false) {
          disarmFastRoam();
          syncApiDirectBridge({ enabled: false });
        } else if (fastRoamEvents.length === 0) {
          syncFastRoamConfig(opts.armFastRoam);
        }
      }
      let autoClaimed = consumePendingAutoClaim();
      const statusFilter = syncLastStateStatusFilter(opts?.statusFilter);
      if (mode === "s1") {
        lastStateMode = "s1";
        lastStateS1Target = targetJabatan;
        const koreksiOnly = Boolean(opts?.koreksiOnly);
        const filterActive = koreksiOnly ? true : isS1UmumFilterActive(targetJabatan, statusFilter);
        if (filterActive && !koreksiOnly && !lastCapturedS1Filter) {
          pingApiHook(true);
        }
        if (opts?.armFastRoam && !activePendingClose && opts.armFastRoam.enabled !== false && fastRoamEvents.length === 0) {
          syncApiDirectBridge({
            ...opts.armFastRoam,
            enabled: Boolean(filterActive) && !koreksiOnly,
            apiDirect: koreksiOnly ? false : Boolean(opts.apiDirect || opts.armFastRoam.apiDirect),
          });
        }
        const allS1Cards = koreksiOnly ? findVisibleS1KoreksiCards(targetJabatan) : findVisibleS1UmumCards(targetJabatan);
        const s1Cards = filterCardsByExclusions(allS1Cards, opts);
        if (
          !autoClaimed &&
          fastRoamEvents.length === 0 &&
          opts?.autoClaim &&
          !listError &&
          !activePendingClose &&
          !apiDirectBusy &&
          (!apiDirectConfig.enabled || koreksiOnly) &&
          (!opts?.apiDirect || koreksiOnly) &&
          filterActive &&
          s1Cards.length > 0
        ) {
          autoClaimed = tryFastClaimOnList("state_sync", {
            mode: "s1",
            targetJabatan,
            statusFilter,
            koreksiOnly,
            excludeNiks: opts.excludeNiks || [],
            excludeRegs: opts.excludeRegs || [],
            previousNiks: opts.previousNiks || [],
            pickOrder: opts.pickOrder,
            rapidBurst: Boolean(opts.rapidBurst),
          });
        } else if (!autoClaimed && fastRoamEvents.length === 0 && opts?.armFastClaim) {
          if (
            listError ||
            activePendingClose ||
            opts.armFastClaim.enabled === false ||
            (!koreksiOnly && (apiDirectConfig.enabled || opts?.apiDirect))
          ) {
            disarmFastClaim();
          } else {
            syncFastClaimConfig({ ...opts.armFastClaim, koreksiOnly, statusFilter });
          }
        }
        return {
          url,
          pageType: "list",
          filterActive,
          sltaCardCount: 0,
          totalSltaCardCount: 0,
          s1CardCount: s1Cards.length,
          totalS1CardCount: allS1Cards.length,
          topApplicantNik: s1Cards[0]?.nik || "",
          visibleNiks: s1Cards.map((c) => c.nik).filter(Boolean),
          allVisibleNiks: allS1Cards.map((c) => c.nik).filter(Boolean),
          listError,
          listEmptyState: allS1Cards.length === 0 && hasEmptyBanner,
          pendingDetailClose: activePendingClose,
          apiDirectBusy: isApiDirectBusy(),
          apiDirectStatus: apiDirectStatusText,
          apiHookMissing: isApiHookMissingNow(),
          takeDetailPending: isTakeDetailInFlightOrGrace(),
          takeDetailInFlight: takeDetailInFlightCount > 0,
          detailNavGraceUntil: detailNavGraceUntil > Date.now() ? detailNavGraceUntil : 0,
          filterPending: isFilterInFlightNow(),
          capturedS1Filter: lastCapturedS1Filter,
          autoClaimed,
          fastRoamEvents,
          ...refreshSnap,
          detailReady: false,
          applicantKey: "",
          isSltaDetail: false,
          isS1Detail: false,
        };
      }
      lastStateMode = "slta";
      const filterActive = isSltaUmumFilterActive(statusFilter);
      if (filterActive && !lastCapturedSltaFilter) {
        pingApiHook(true);
      }
      if (opts?.armFastRoam && !activePendingClose && opts.armFastRoam.enabled !== false && fastRoamEvents.length === 0) {
        syncApiDirectBridge({
          ...opts.armFastRoam,
          enabled: Boolean(filterActive),
          apiDirect: Boolean(opts.apiDirect || opts.armFastRoam.apiDirect),
        });
      }
      const allSltaCards = findVisibleSltaUmumCards();
      const sltaCards = filterCardsByExclusions(allSltaCards, opts);
      if (
        !autoClaimed &&
        fastRoamEvents.length === 0 &&
        opts?.autoClaim &&
        !listError &&
        !activePendingClose &&
        !apiDirectBusy &&
        !apiDirectConfig.enabled &&
        !opts?.apiDirect &&
        filterActive &&
        sltaCards.length > 0
      ) {
        autoClaimed = tryFastClaimOnList("state_sync", {
          mode: "slta",
          statusFilter,
          excludeNiks: opts.excludeNiks || [],
          excludeRegs: opts.excludeRegs || [],
          previousNiks: opts.previousNiks || [],
          pickOrder: opts.pickOrder,
          rapidBurst: Boolean(opts.rapidBurst),
        });
      } else if (!autoClaimed && fastRoamEvents.length === 0 && opts?.armFastClaim) {
        if (listError || activePendingClose || opts.armFastClaim.enabled === false || apiDirectConfig.enabled || opts?.apiDirect) {
          disarmFastClaim();
        } else {
          syncFastClaimConfig(opts.armFastClaim);
        }
      }
      return {
        url,
        pageType: "list",
        filterActive,
        sltaCardCount: sltaCards.length,
        totalSltaCardCount: allSltaCards.length,
        s1CardCount: 0,
        totalS1CardCount: 0,
        topApplicantNik: sltaCards[0]?.nik || "",
        visibleNiks: sltaCards.map((c) => c.nik).filter(Boolean),
        allVisibleNiks: allSltaCards.map((c) => c.nik).filter(Boolean),
        listError,
        listEmptyState: allSltaCards.length === 0 && hasEmptyBanner,
        pendingDetailClose: activePendingClose,
        apiDirectBusy: isApiDirectBusy(),
        apiDirectStatus: apiDirectStatusText,
        apiHookMissing: isApiHookMissingNow(),
        takeDetailPending: isTakeDetailInFlightOrGrace(),
        takeDetailInFlight: takeDetailInFlightCount > 0,
        detailNavGraceUntil: detailNavGraceUntil > Date.now() ? detailNavGraceUntil : 0,
        filterPending: isFilterInFlightNow(),
        capturedSltaFilter: lastCapturedSltaFilter,
        autoClaimed,
        fastRoamEvents,
        ...refreshSnap,
        detailReady: false,
        applicantKey: "",
        isSltaDetail: false,
        isS1Detail: false,
      };
    }

    if (isDetail) {
      stopRapidBurstSweep();
      clearApiDirectRuntime({ disableHook: true });
      disarmFastClaim();
      disarmFastRoam();
      pendingAutoClaimResult = null;
      pendingFastRoamEvents = [];
      fastClaimClickGuardUntil = 0;
      takeDetailInFlightCount = 0;
      takeDetailInFlightSince = 0;
      detailNavGraceUntil = 0;
      filterInFlightCount = 0;
      filterInFlightSince = 0;
      refreshTrack = null;
      // Fast-path when already idle on an already-handled applicant (skips full DOM scan!)
      if (knownDetailKey && knownDetailKey !== "handled") {
        const bodyText = document.body ? document.body.innerText || "" : "";
        if (bodyText.includes(knownDetailKey)) {
          return {
            url,
            pageType: "detail",
            filterActive: false,
            sltaCardCount: 0,
            s1CardCount: 0,
            detailReady: true,
            applicantKey: knownDetailKey,
            isSltaDetail: mode === "slta",
            isS1Detail: mode === "s1",
            pageData: null,
          };
        }
      }

      const d = extractPageData();
      const applicantKey = d.nik || d.no_register || "";
      const detailReady = Boolean(applicantKey && (d.docs || []).length > 0);
      const isNonSlta = Boolean(d.jabatan && !/pengadministrasi\s+perkantoran/i.test(d.jabatan));
      const isKhusus = Boolean(d.formasi && d.formasi !== "Umum");
      const jabIsNonS1 = Boolean(d.jabatan && (NON_S1_JABATAN_RE.test(d.jabatan) || !S1_JABATAN_ANY_RE.test(d.jabatan)));
      const prodiIsNonS1 = Boolean(d.prodi && NON_S1_JENJANG_RE.test(d.prodi) && !/\bS-?1\b/i.test(d.prodi));
      return {
        url,
        pageType: "detail",
        filterActive: false,
        sltaCardCount: 0,
        s1CardCount: 0,
        detailReady,
        applicantKey,
        isSltaDetail: !isNonSlta && !isKhusus,
        isS1Detail: !isKhusus && !jabIsNonS1 && !prodiIsNonS1,
        isKoreksiDetail: Boolean(d.koreksi_info?.is_koreksi),
        pageData: detailReady ? d : null,
      };
    }

    return {
      url,
      pageType: "other",
      filterActive: false,
      sltaCardCount: 0,
      s1CardCount: 0,
      detailReady: false,
      applicantKey: "",
      isSltaDetail: false,
      isS1Detail: false,
    };
  }

  function clickTopApplicantCard(cards, missingBtnError, opts = {}) {
    const ordered = orderCardsByPickOrder(cards, opts?.pickOrder);
    const topCard = ordered[0];
    if (!topCard) {
      return { ok: false, error: missingBtnError };
    }
    const btn = Array.from(topCard.el.querySelectorAll("button, a")).find(
      (b) => /^\s*VERIFIKASI\s*$/i.test(b.innerText || "") && b.offsetParent !== null && !b.disabled
    );
    if (!btn) {
      return { ok: false, error: missingBtnError };
    }
    const label = (btn.innerText || "").trim();
    if (/SUBMIT|SIMPAN|TUTUP|KUNCI/i.test(label)) {
      return { ok: false, error: "Aksi diblokir oleh pengaman anti-submit." };
    }
    resetHandledListErrorState();
    disarmFastClaim();
    fastClaimClickGuardUntil = Date.now() + FAST_CLAIM_CLICK_GUARD_MS;
    if (fastRoamConfig.enabled) {
      fastRoamConfig.lastClickedNik = topCard.nik || "";
    }
    btn.click();
    return { ok: true, nik: topCard.nik, noRegister: topCard.noRegister };
  }

  function clickTopSltaVerifikasi(opts = {}) {
    // STRICT SAFETY GUARD: only ever click VERIFIKASI on the list page, NEVER on /detail
    const url = window.location.href || "";
    if (/\/detail(?:[/?#]|$)/i.test(url)) {
      return { ok: false, error: "Diblokir: sedang di halaman detail, bukan list pelamar." };
    }
    if (isApiDirectBusy()) {
      return { ok: false, busy: true, apiDirect: true, error: apiDirectStatusText || "Mode API Langsung sedang memproses pelamar..." };
    }
    if (!isSltaUmumFilterActive(opts?.statusFilter)) {
      const targetStatus = normalizeAutoStatusFilter(opts?.statusFilter);
      return { ok: false, error: `Filter SLTA (Status: ${targetStatus} + Pengadministrasi Perkantoran + Umum) belum aktif.` };
    }
    if (apiDirectConfig.enabled || opts?.apiDirect) {
      const trig = triggerApiDirectLoop({ ensureEnabled: true });
      return {
        ok: false,
        busy: true,
        apiDirect: true,
        apiHookMissing: Boolean(trig?.hookMissing),
        error: apiDirectStatusText || "⚡ Mode API Langsung aktif — memulai Direct API Loop (tanpa klik DOM)...",
      };
    }
    const allCards = findVisibleSltaUmumCards();
    const cards = filterCardsByExclusions(allCards, opts);
    if (!cards.length) {
      return {
        ok: false,
        error: allCards.length
          ? "Semua kartu SLTA Umum di halaman ini sudah dicoba/dilewati."
          : "Tidak ada kartu pelamar SLTA Umum yang terlihat.",
      };
    }
    if (opts?.rapidBurst) {
      return startRapidBurstSweep(cards, {
        mode: "slta",
        pickOrder: opts.pickOrder,
        excludeRegs: opts.excludeRegs || [],
      });
    }
    return clickTopApplicantCard(cards, "Tombol VERIFIKASI pada kartu teratas tidak ditemukan.", opts);
  }

  function clickTopS1Verifikasi(targetJabatan = "ALL_S1", opts = {}) {
    // STRICT SAFETY GUARD: only ever click VERIFIKASI on the list page, NEVER on /detail
    const url = window.location.href || "";
    if (/\/detail(?:[/?#]|$)/i.test(url)) {
      return { ok: false, error: "Diblokir: sedang di halaman detail, bukan list pelamar." };
    }
    const koreksiOnly = Boolean(opts?.koreksiOnly);
    if (!koreksiOnly && isApiDirectBusy()) {
      return { ok: false, busy: true, apiDirect: true, error: apiDirectStatusText || "Mode API Langsung sedang memproses pelamar..." };
    }
    if (!koreksiOnly && !isS1UmumFilterActive(targetJabatan, opts?.statusFilter)) {
      const targetStatus = normalizeAutoStatusFilter(opts?.statusFilter);
      const label =
        targetJabatan && targetJabatan !== "ALL_S1"
          ? `Status: ${targetStatus} + ${targetJabatan} + Umum`
          : `Status: ${targetStatus} + S-1 Umum`;
      return { ok: false, error: `Filter ${label} belum aktif.` };
    }
    if (!koreksiOnly && (apiDirectConfig.enabled || opts?.apiDirect)) {
      const trig = triggerApiDirectLoop({ ensureEnabled: true });
      return {
        ok: false,
        busy: true,
        apiDirect: true,
        apiHookMissing: Boolean(trig?.hookMissing),
        error: apiDirectStatusText || "⚡ Mode API Langsung aktif — memulai Direct API Loop (tanpa klik DOM)...",
      };
    }
    const allCards = koreksiOnly ? findVisibleS1KoreksiCards(targetJabatan) : findVisibleS1UmumCards(targetJabatan);
    const cards = filterCardsByExclusions(allCards, opts);
    if (!cards.length) {
      return {
        ok: false,
        error: allCards.length
          ? koreksiOnly
            ? "Semua kartu KOREKSI S-1 di halaman ini sudah dicoba/dilewati."
            : "Semua kartu S-1 Umum di halaman ini sudah dicoba/dilewati."
          : koreksiOnly
            ? "Tidak ada kartu KOREKSI S-1 yang terlihat di halaman ini."
            : "Tidak ada kartu pelamar S-1 Umum yang terlihat di halaman ini.",
      };
    }
    if (opts?.rapidBurst) {
      return startRapidBurstSweep(cards, {
        mode: "s1",
        targetJabatan,
        koreksiOnly,
        pickOrder: opts.pickOrder,
        excludeRegs: opts.excludeRegs || [],
      });
    }
    return clickTopApplicantCard(
      cards,
      koreksiOnly
        ? "Tombol VERIFIKASI pada kartu KOREKSI S-1 teratas tidak ditemukan."
        : "Tombol VERIFIKASI pada kartu S-1 teratas tidak ditemukan.",
      opts
    );
  }

  // Immediately ping MAIN-world api_hook.js on list page startup so any pre-locked
  // applicant handed off at document_start is clicked at 0ms as soon as content.js loads.
  // ==================== SUPERVISOR TABLE & PAGINATION HELPERS ====================

  function getSupButtonLabel(btn) {
    if (!btn) return "";
    return String(btn.innerText || btn.textContent || btn.getAttribute?.("aria-label") || btn.title || "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function isSupReadOnlyDetailButton(btn) {
    const label = getSupButtonLabel(btn);
    return /^(?:search\s+|visibility\s+|zoom_in\s+)?(?:DETAIL|LIHAT|LIHAT\s+DETAIL|PREVIEW)$/i.test(label);
  }

  function isSupCekUlangButton(btn) {
    if (!btn || btn.disabled || btn.getAttribute?.("aria-disabled") === "true") return false;
    const cls = String(btn.className || "");
    const id = String(btn.id || "");
    if (cls.includes("verdok-") || id.startsWith("verdok")) return false;
    if (isSupReadOnlyDetailButton(btn)) return false;
    const label = getSupButtonLabel(btn);
    if (!label) return false;
    if (/\b(?:SUBMIT|SIMPAN|TUTUP|KUNCI|SETUJU|KONFIRM|HAPUS|BATAL)\b/i.test(label)) return false;
    return /\bCEK\s+ULANG\b/i.test(label);
  }

  function parseSupRowVerifStatus(txt) {
    const s = String(txt || "").replace(/\u00a0/g, " ").toUpperCase();
    if (/SELESAI\s*[-–—]\s*TMS\b|\bTIDAK\s+MEMENUHI\s+SYARAT\b/.test(s)) return "TMS";
    if (/SELESAI\s*[-–—]\s*MS\b|\bMEMENUHI\s+SYARAT\b/.test(s)) return "MS";
    return "";
  }

  function parseSupRowSupervisiStatus(txt, rowEl) {
    if (rowEl && typeof rowEl.querySelectorAll === "function") {
      const cells = Array.from(rowEl.querySelectorAll("td"));
      if (cells.length >= 5) {
        const supText = String(cells[4]?.innerText || cells[4]?.textContent || "").replace(/\u00a0/g, " ").trim().toUpperCase();
        if (/\bSUDAH\b/.test(supText)) return "SUDAH";
        if (/\bBELUM\b/.test(supText)) return "BELUM";
      }
    }
    const s = String(txt || "").replace(/\u00a0/g, " ").toUpperCase();
    if (/\bSUDAH\s+(?:DI)?SUPERVISI\b/.test(s)) return "SUDAH";
    if (/\bBELUM\s+(?:DI)?SUPERVISI\b/.test(s)) return "BELUM";
    return "";
  }

  function findSupervisorTableRows() {
    const rows = Array.from(
      document.querySelectorAll?.("table tbody tr, .p-datatable-tbody tr, .ant-table-tbody tr, tbody tr") || []
    );
    const out = [];
    for (const tr of rows) {
      if (!tr || tr.offsetParent === null) continue;
      const txt = String(tr.innerText || tr.textContent || "").replace(/\u00a0/g, " ");
      if (!txt || /Data\s+Tidak\s+Ditemukan|Tidak\s+ada\s+data/i.test(txt)) continue;
      const btns = Array.from(tr.querySelectorAll?.("button, a, [role='button']") || []);
      const cekUlangBtn = btns.find((b) => b.offsetParent !== null && isSupCekUlangButton(b));
      if (!cekUlangBtn) continue;
      const cells = Array.from(tr.querySelectorAll?.("td") || []);
      const pendaftarCell = cells.length >= 2 ? String(cells[1]?.innerText || cells[1]?.textContent || "") : txt;
      const formasiCell = cells.length >= 3 ? String(cells[2]?.innerText || cells[2]?.textContent || "") : txt;
      const statusCell = cells.length >= 4 ? String(cells[3]?.innerText || cells[3]?.textContent || "") : txt;
      const nikMatch = txt.match(/\b(\d{16})\b/);
      const regMatch = txt.match(/Nomor\s+Registrasi\s*[:\n\r\s]+(\d{12,20})/i);
      const namaLines = pendaftarCell
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter((s) => s && !/^\d{12,20}$/.test(s) && s.length >= 2);
      out.push({
        el: tr,
        btn: cekUlangBtn,
        nik: nikMatch ? nikMatch[1] : "",
        noRegister: regMatch ? regMatch[1] : "",
        nama: namaLines[0] || "",
        formasiText: formasiCell.replace(/\s+/g, " ").trim(),
        verifStatus: parseSupRowVerifStatus(statusCell),
        supervisiStatus: parseSupRowSupervisiStatus(txt, tr),
      });
    }
    return out;
  }

  function findVisibleSupervisorRows(opts = {}) {
    const mode = opts?.mode === "s1" ? "s1" : "slta";
    const targetJabatan = opts?.targetJabatan || "ALL_S1";
    const statusFilter = String(opts?.statusFilter || "ALL").toUpperCase();
    const isSpecific = Boolean(targetJabatan && targetJabatan !== "ALL_S1");
    const targetRe = mode === "slta"
      ? /PENGADMINISTRASI\s+PERKANTORAN/i
      : isSpecific
      ? buildJabatanOptionRegex(targetJabatan)
      : S1_JABATAN_ANY_RE;

    return findSupervisorTableRows().filter((row) => {
      if (row.supervisiStatus === "SUDAH") return false;
      if (statusFilter === "FINISH_MS" && row.verifStatus !== "MS") return false;
      if (statusFilter === "FINISH_TMS" && row.verifStatus !== "TMS") return false;
      const cached = getCachedPelamarRecord(row.nik, row.noRegister);
      if (cached && cached.is_umum === false) return false;
      const txt = `${row.formasiText} ${row.el.innerText || ""}`;
      if (/⛔\s*KHUSUS|DISABILITAS|PUTRA[\s/]+PUTRI|\bPAPUA\b|\bOAP\b|CUM\s*LAUDE|LULUSAN\s+TERBAIK/i.test(txt)) return false;
      if (mode === "slta") {
        if (!/PENGADMINISTRASI\s+PERKANTORAN/i.test(txt)) return false;
      } else {
        if (!targetRe.test(txt)) return false;
        if (NON_S1_JABATAN_RE.test(row.formasiText) && !S1_JABATAN_ANY_RE.test(row.formasiText)) return false;
        const pend = cached?.pendidikan || "";
        if (pend && NON_S1_JENJANG_RE.test(pend) && !/\bS-?1\b/i.test(pend)) return false;
      }
      return true;
    });
  }

  function getSupervisorPaginationState() {
    const nextBtn = document.querySelector?.('ng-pagination a[aria-label="Next"], a[aria-label="Next"], button[aria-label="Next"]');
    const activeEl = document.querySelector?.('ng-pagination a.active, a[aria-current="page"], .pagination .active');
    const currentPage = activeEl ? Number(String(activeEl.innerText || activeEl.textContent || "").match(/\d+/)?.[0] || 1) : 1;
    let totalPages = currentPage;
    const pagContainer = nextBtn?.parentElement || document.querySelector?.("ng-pagination, .pagination");
    if (pagContainer) {
      const nums = Array.from(pagContainer.querySelectorAll?.("a, button") || [])
        .map((el) => Number(String(el.innerText || el.textContent || "").trim()))
        .filter((n) => Number.isFinite(n) && n > 0);
      if (nums.length) totalPages = Math.max(...nums);
    }
    const nextDisabled =
      !nextBtn ||
      Boolean(nextBtn.disabled) ||
      nextBtn.getAttribute?.("aria-disabled") === "true" ||
      nextBtn.classList?.contains?.("disabled");
    return {
      hasPagination: Boolean(nextBtn || pagContainer),
      hasNextPage: Boolean(nextBtn && !nextDisabled),
      currentPage: currentPage || 1,
      totalPages: totalPages || 1,
    };
  }

  function clickSupervisorNextPage() {
    if (isDetailPageUrl()) {
      return { ok: false, error: "Diblokir: sedang di halaman detail Supervisor." };
    }
    const state = getSupervisorPaginationState();
    const nextBtn = document.querySelector?.('ng-pagination a[aria-label="Next"], a[aria-label="Next"], button[aria-label="Next"]');
    if (!nextBtn || !state.hasNextPage) {
      return { ok: false, exhausted: true, error: "Sudah di halaman terakhir tabel Supervisi.", ...state };
    }
    nextBtn.click?.();
    return { ok: true, fromPage: state.currentPage, targetPage: state.currentPage + 1, totalPages: state.totalPages };
  }

  function findSupervisorCorrectionTextarea() {
    const selectors = [
      "textarea[placeholder*='koreksi' i]",
      "textarea[placeholder*='catatan' i]",
      "textarea[placeholder*='alasan' i]",
      "textarea[placeholder*='keterangan' i]",
      ".modal.show textarea",
      ".p-dialog textarea",
      ".mat-dialog-container textarea",
      "mat-dialog-container textarea",
      "[role='dialog'] textarea",
      "textarea",
      "input[type='text'][placeholder*='koreksi' i]",
      "input[type='text'][placeholder*='catatan' i]",
    ];
    for (const sel of selectors) {
      const list = Array.from(document.querySelectorAll?.(sel) || []);
      const found = list.find((el) => {
        if (!el || el.disabled || el.readOnly) return false;
        if (isInsideVerdokOverlayOrUi(el)) return false;
        if (el.hasAttribute?.("readonly") === true) return false;
        if (el.getAttribute?.("aria-readonly") === "true") return false;
        if (el.offsetParent === null && !findEnclosingDialog(el)) return false;
        try {
          const st = window.getComputedStyle?.(el);
          if (st && (st.display === "none" || st.visibility === "hidden")) return false;
        } catch {
          // ignore
        }
        return true;
      });
      if (found) return found;
    }
    return null;
  }

  async function applySupervisorFilter(opts = {}) {
    const preNiks = findSupervisorTableRows().map((r) => r.nik).filter(Boolean);
    await ensureFilterPanelOpen();
    const mode = opts?.mode === "s1" ? "s1" : "slta";
    const targetJabatan = opts?.targetJabatan || "ALL_S1";
    const statusFilter = String(opts?.statusFilter || "ALL").toUpperCase();
    const statusOptionRe =
      statusFilter === "FINISH_MS"
        ? /SELESAI\s*[-–—]\s*MS\b/i
        : statusFilter === "FINISH_TMS"
        ? /SELESAI\s*[-–—]\s*TMS\b/i
        : /SELESAI\s*[-–—]\s*SEMUA\b/i;
    const statusRes = await selectFilterDropdown(
      "Status",
      /\bStatus(?:\s+Verifikasi)?\b|Status[\s_]?Verifikasi|byStatus|Semua\s+Status|SELESAI/i,
      statusOptionRe
    );
    let jabRes;
    if (mode === "slta") {
      jabRes = await selectFilterDropdown(
        "Jabatan",
        /\bJabatan\b|Semua\s+Jabatan/i,
        /PENGADMINISTRASI\s+PERKANTORAN/i
      );
    } else if (targetJabatan && targetJabatan !== "ALL_S1") {
      jabRes = await selectFilterDropdown(
        "Jabatan",
        /\bJabatan\b|Semua\s+Jabatan/i,
        buildJabatanOptionRegex(targetJabatan)
      );
    } else {
      const chipTxt = String(document.querySelector?.(".custom-filter-box")?.innerText || "");
      if (/Jabatan\s*:/i.test(chipTxt) && NON_S1_JABATAN_RE.test(chipTxt)) {
        jabRes = await selectFilterDropdown(
          "Jabatan",
          /\bJabatan\b|Semua\s+Jabatan/i,
          /^(?:Semua(?:\s+Jabatan)?|Pilih\s+Jabatan|-)$/i
        );
      } else {
        jabRes = { ok: true, selected: "Semua Jabatan S-1" };
      }
    }
    const jfRes = await selectFilterDropdown(
      "Jenis Formasi",
      /Jenis[\s_]+Formasi|Semua\s+Jenis\s+Formasi/i,
      /^UMUM$/i
    );
    const applyBtn = Array.from(document.querySelectorAll("button")).find(
      (b) => b.offsetParent !== null && /^\s*(Terapkan|Cari|Terapkan\s+Filter)\s*$/i.test(b.textContent || "")
    );
    if (applyBtn) applyBtn.click();
    // Wait up to 4.5s for table rows to actually reload so stale pre-filter rows (e.g. OAP) are NEVER clicked!
    const okAll = Boolean(statusRes.ok && jfRes.ok && jabRes.ok);
    if (okAll && preNiks.length > 0) {
      const preSig = preNiks.join(",");
      await waitForCondition(() => {
        const curNiks = findSupervisorTableRows().map((r) => r.nik).filter(Boolean);
        return curNiks.length > 0 && curNiks.join(",") !== preSig;
      }, 4500, 120);
    } else if (okAll) {
      await waitForCondition(() => findSupervisorTableRows().length > 0, 3500, 120);
    }
    return {
      ok: okAll,
      preNiks,
      message: `Status: ${statusRes.ok ? statusRes.selected + " ✓" : statusRes.reason} | Jabatan: ${jabRes.ok ? jabRes.selected + " ✓" : jabRes.reason} | Formasi: ${jfRes.ok ? jfRes.selected + " ✓" : jfRes.reason}`,
    };
  }

  function clickTopSupervisorCekUlang(opts = {}) {
    const url = window.location.href || "";
    if (isDetailPageUrl(url)) {
      return { ok: false, error: "Diblokir: sedang di halaman detail, bukan tabel Supervisi." };
    }
    if (!isSupervisorListUrl(url)) {
      return { ok: false, error: "Bukan halaman tabel /portal/verification/Supervisor/." };
    }
    const allRows = findVisibleSupervisorRows(opts);
    const filtered = filterCardsByExclusions(allRows, opts);
    if (!filtered.length) {
      return {
        ok: false,
        exhaustedPage: true,
        error: allRows.length
          ? "Semua baris yang cocok di halaman ini sudah dilewati."
          : "Tidak ada baris yang cocok (BELUM supervisi) di halaman ini.",
      };
    }
    const top = filtered[0];
    if (!top.btn || isSupReadOnlyDetailButton(top.btn)) {
      return { ok: false, error: "Tombol CEK ULANG tidak ditemukan (menolak klik DETAIL)." };
    }
    top.btn.click();
    return {
      ok: true,
      nik: top.nik,
      noRegister: top.noRegister,
      nama: top.nama,
      verifStatus: top.verifStatus,
    };
  }

  function isSupervisorFilterActive(opts = {}) {
    const filterBox = document.querySelector?.(".custom-filter-box");
    const chipTxt = String(filterBox?.innerText || filterBox?.textContent || "")
      .replace(/\u00a0/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!chipTxt || /Klik\s+di\s+sini\s+untuk\s+memfilter/i.test(chipTxt)) return false;

    const mode = opts?.mode === "s1" ? "s1" : "slta";
    const targetJabatan = opts?.targetJabatan || "ALL_S1";
    const statusFilter = String(opts?.statusFilter || "ALL").toUpperCase();

    if (!/Jenis\s+Formasi\s*:\s*UMUM\b/i.test(chipTxt)) return false;

    if (statusFilter === "FINISH_MS" && !/Status\s*:\s*SELESAI\s*[-–—]\s*MS\b/i.test(chipTxt)) return false;
    if (statusFilter === "FINISH_TMS" && !/Status\s*:\s*SELESAI\s*[-–—]\s*TMS\b/i.test(chipTxt)) return false;
    if (statusFilter === "ALL" && !/Status\s*:\s*SELESAI\b/i.test(chipTxt)) return false;

    if (mode === "slta") {
      return /Jabatan\s*:\s*PENGADMINISTRASI\s+PERKANTORAN/i.test(chipTxt);
    }
    if (targetJabatan && targetJabatan !== "ALL_S1") {
      const m = chipTxt.match(/Jabatan\s*:\s*([^\n\r]+?)(?:\s+Jenis\s+Formasi\s*:|$)/i);
      return Boolean(m && jabatanChipMatchesTarget(m[1], targetJabatan));
    }
    // ALL_S1: make sure Jabatan isn't stuck on SLTA/non-S1
    const mAll = chipTxt.match(/Jabatan\s*:\s*([^\n\r]+?)(?:\s+Jenis\s+Formasi\s*:|$)/i);
    if (mAll && NON_S1_JABATAN_RE.test(mAll[1])) return false;
    return true;
  }

  function getSupervisorPageState(opts = {}) {
    const url = window.location.href || "";
    const isSupDetail = isDetailPageUrl(url) && isSupervisorPageUrl(url);
    const isSupList = isSupervisorListUrl(url);
    if (isSupList) {
      reconcilePendingSupSubmitFromSession();
      const filterActive = isSupervisorFilterActive(opts);
      const allRows = findVisibleSupervisorRows(opts);
      const rows = filterCardsByExclusions(allRows, opts);
      return {
        url,
        pageType: "supervisor_list",
        filterActive,
        rowCount: rows.length,
        totalRowCount: allRows.length,
        visibleNiks: rows.map((r) => r.nik).filter(Boolean),
        allVisibleNiks: allRows.map((r) => r.nik).filter(Boolean),
        pagination: getSupervisorPaginationState(),
        detailReady: false,
        applicantKey: "",
      };
    }
    if (isSupDetail) {
      const d = extractPageData();
      const applicantKey = d.nik || d.no_register || "";
      const detailReady = Boolean(applicantKey && (d.docs || []).length > 0);
      return {
        url,
        pageType: "supervisor_detail",
        rowCount: 0,
        totalRowCount: 0,
        detailReady,
        applicantKey,
        verifikatorStatus: d.verifikator_status || "",
        verifikatorNama: d.verifikator_nama || "",
        pageData: detailReady ? d : null,
      };
    }
    return {
      url,
      pageType: "other",
      rowCount: 0,
      totalRowCount: 0,
      detailReady: false,
      applicantKey: "",
    };
  }

  if (typeof window !== "undefined" && (isListPageUrl() || isSupervisorListUrl())) {
    pingApiHook();
  }
  if (isSupervisorListUrl()) {
    reconcilePendingSupSubmitFromSession();
  }
})();
