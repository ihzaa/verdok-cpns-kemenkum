/* Side Panel controller — Read-Only Co-Pilot (NEVER auto-submits SSCASN) */

const OCR_SERVER = "http://127.0.0.1:8765";
let RULES = null;
let ACTIVE_TMS_GROUP = "ALL";
let DETECTED_PAGE_DOCS = [];
let CURRENT_SSCASN_IDENTITY = {
  nik: "",
  nama: "",
  tempat_lahir: "",
  tgl_lahir: "",
  tempat_lahir_ijazah: "",
  tgl_lahir_ijazah: "",
};
let CURRENT_APPLICANT_META = {
  no_register: "",
  tgl_lulus: "",
  tahun_lulus: "",
  ipk: "",
  prodi: "",
  jabatan: "",
  jenis_formasi: "",
  lokasi_formasi: "",
  perguruan_tinggi: "",
  meterai_info: "",
  koreksi_info: {
    is_koreksi: false,
    alasan_verif_sebelumnya: "",
    alasan_supervisi: "",
    is_koreksi_akreditasi: false,
  },
  doc_valid_status: {
    transkrip_valid: null,
    surat_lamaran_valid: null,
  },
};

function cleanMetaField(val) {
  const s = String(val || "").replace(/\s+/g, " ").trim();
  if (!s || /^(-+|–+|—+|n\/?a|null|none|tidak\s+ada)$/i.test(s)) return "";
  return s;
}

function buildSuratLamaranRef(baseRef = {}, explicitFormasi = "", ctx = null) {
  const out = { ...baseRef };
  const identity = ctx?.identity || CURRENT_SSCASN_IDENTITY;
  const meta = ctx?.meta || CURRENT_APPLICANT_META;
  const snap = ctx?.formSnapshot || null;
  const pendidikan = cleanMetaField((snap ? snap.prodi : $("inProdi")?.value) || meta.prodi);
  const perguruanTinggi = cleanMetaField(meta.perguruan_tinggi);
  const jabatan = cleanMetaField((snap ? snap.jabatan : $("inJabatan")?.value) || meta.jabatan);
  const penempatan = cleanMetaField(meta.lokasi_formasi);
  const hasApplicantContext = Boolean(
    identity.nik ||
      meta.jenis_formasi ||
      pendidikan ||
      perguruanTinggi ||
      jabatan ||
      penempatan
  );
  const jenisKebutuhan = cleanMetaField(
    explicitFormasi ||
      meta.jenis_formasi ||
      (hasApplicantContext ? (snap ? snap.formasi : $("inFormasi")?.value) : "")
  );
  if (pendidikan) out.pendidikan = pendidikan;
  if (perguruanTinggi) out.perguruan_tinggi = perguruanTinggi;
  if (jenisKebutuhan) out.jenis_kebutuhan = jenisKebutuhan;
  if (jabatan) out.jabatan = jabatan;
  if (penempatan) out.penempatan = penempatan;
  return out;
}

const $ = (id) => document.getElementById(id);

function showToast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.add("hidden"), 1800);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    showToast("Alasan TMS tersalin! Tinggal Ctrl+V");
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
    showToast("Alasan TMS tersalin!");
  }
}

function getTmsById(id) {
  if (!RULES || !id) return null;
  return RULES.tms_templates.find((t) => t.id === id) || null;
}

// --- Daily Processed Counter (Counter Harian, local date, deduplicated per applicant) ---
const DAILY_COUNTER_STORAGE_KEY = "dailyProcessedCounter";
const DAILY_COUNTER_MAX_ITEMS = 2000;
const DAILY_LOG_MAX_RENDERED_ROWS = 200;
const DAILY_COUNTER_MONTHS_ID = [
  "Jan", "Feb", "Mar", "Apr", "Mei", "Jun",
  "Jul", "Agu", "Sep", "Okt", "Nov", "Des",
];

function getDailyCounterDateKey(dateObj = new Date()) {
  const d =
    dateObj && typeof dateObj.getTime === "function" && !Number.isNaN(dateObj.getTime())
      ? dateObj
      : new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatDailyCounterDateLabel(dateKey) {
  const m = String(dateKey || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return String(dateKey || "—");
  const monthIdx = Math.max(0, Math.min(11, Number(m[2]) - 1));
  return `${Number(m[3])} ${DAILY_COUNTER_MONTHS_ID[monthIdx]} ${m[1]}`;
}

function buildDailyApplicantKey({ applicantKey = "", nik = "", noRegister = "", nama = "" } = {}) {
  const cleanKey = String(applicantKey || "").trim();
  if (cleanKey) return cleanKey;
  const cleanNik = String(nik || "").trim();
  if (cleanNik) return cleanNik;
  const cleanReg = String(noRegister || "").trim();
  if (cleanReg) return `reg:${cleanReg}`;
  const cleanNama = String(nama || "").replace(/\s+/g, " ").trim().toLowerCase();
  if (cleanNama) return `nama:${cleanNama}`;
  return "";
}

let dailyCounterState = {
  date: getDailyCounterDateKey(),
  items: {},
  yesterday: null,
};
let dailyCounterResetArmedTimer = null;
let dailyLogOpen = false;
let dailyLogFilter = "ALL";
let dailyLogQuery = "";

function formatDailyLogTime(ts) {
  const num = Number(ts || 0);
  if (!Number.isFinite(num) || num <= 0) return "—";
  const d = new Date(num);
  if (Number.isNaN(d.getTime())) return "—";
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

function getDailyCounterLogEntries({ filter = "ALL", query = "" } = {}, now = new Date()) {
  ensureDailyCounterCurrentDate(now);
  const normFilter = filter === "MS" || filter === "TMS" ? filter : "ALL";
  const normQuery = String(query || "").trim().toLowerCase();
  const rows = [];
  for (const [key, entry] of Object.entries(dailyCounterState.items || {})) {
    if (!key || !entry || typeof entry !== "object") continue;
    const status = entry.status === "TMS" ? "TMS" : "MS";
    const mode = entry.mode === "s1" ? "s1" : "slta";
    const at = Number(entry.at || 0);
    if (normFilter !== "ALL" && status !== normFilter) continue;
    if (normQuery) {
      const timeStr = formatDailyLogTime(at).toLowerCase();
      const modeLabel = mode === "s1" ? "s-1 s1" : "slta";
      const hay = `${key.toLowerCase()} ${timeStr} ${status.toLowerCase()} ${modeLabel}`;
      if (!hay.includes(normQuery)) continue;
    }
    rows.push({ key, status, mode, at });
  }
  rows.sort((a, b) => (b.at - a.at) || a.key.localeCompare(b.key));
  return rows;
}

function escapeCsvCell(val) {
  const raw = String(val ?? "");
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

function buildDailyCounterCsv(entries = [], dateKey = dailyCounterState.date) {
  const lines = ["tanggal,jam,key,status,mode"];
  for (const row of entries) {
    lines.push(
      [
        escapeCsvCell(dateKey),
        escapeCsvCell(formatDailyLogTime(row.at)),
        escapeCsvCell(row.key),
        escapeCsvCell(row.status),
        escapeCsvCell(row.mode === "s1" ? "S-1" : "SLTA"),
      ].join(",")
    );
  }
  return lines.join("\r\n");
}

function renderDailyCounterLog(now = new Date()) {
  const panelEl = $("dailyCounterLogPanel");
  const toggleBtn = $("btnToggleDailyLog");
  if (toggleBtn) {
    toggleBtn.setAttribute?.("aria-expanded", dailyLogOpen ? "true" : "false");
    toggleBtn.textContent = dailyLogOpen ? "Tutup Log" : "Log";
  }
  if (panelEl) {
    panelEl.classList.toggle("hidden", !dailyLogOpen);
  }
  const filterBtns =
    typeof document?.querySelectorAll === "function"
      ? document.querySelectorAll(".daily-log-filter")
      : [];
  for (const btn of filterBtns) {
    const val = btn.dataset?.filter || "ALL";
    btn.classList?.toggle?.("active", val === dailyLogFilter);
  }
  if (!dailyLogOpen) return [];

  const allEntries = getDailyCounterLogEntries({ filter: "ALL", query: "" }, now);
  const filtered = getDailyCounterLogEntries({ filter: dailyLogFilter, query: dailyLogQuery }, now);
  const countEl = $("dailyLogCount");
  const listEl = $("dailyLogList");

  if (countEl) {
    if (allEntries.length === 0) {
      countEl.textContent = "Belum ada submit hari ini.";
    } else if (dailyLogFilter !== "ALL" || String(dailyLogQuery || "").trim()) {
      countEl.textContent = `Menampilkan ${filtered.length} dari ${allEntries.length} entri (terbaru di atas)`;
    } else {
      countEl.textContent = `${allEntries.length} entri hari ini (terbaru di atas) • klik NIK untuk salin`;
    }
  }

  if (listEl && typeof document?.createElement === "function") {
    listEl.textContent = "";
    if (filtered.length === 0) {
      const empty = document.createElement("div");
      empty.className = "daily-log-empty";
      empty.textContent =
        allEntries.length === 0
          ? "Belum ada pelamar yang di-Submit hari ini."
          : "Tidak ada entri yang cocok dengan filter/pencarian.";
      listEl.appendChild(empty);
      return filtered;
    }

    const slice = filtered.slice(0, DAILY_LOG_MAX_RENDERED_ROWS);
    for (const item of slice) {
      const row = document.createElement("div");
      row.className = "daily-log-row";
      row.setAttribute?.("role", "listitem");

      const keyEl = document.createElement("span");
      keyEl.className = "daily-log-key";
      keyEl.textContent = item.key;
      keyEl.title = `Klik untuk salin: ${item.key}`;
      keyEl.addEventListener?.("click", () => {
        try {
          if (typeof navigator?.clipboard?.writeText === "function") {
            Promise.resolve(navigator.clipboard.writeText(item.key))
              .then(() => {
                if (typeof showToast === "function") showToast(`Disalin: ${item.key}`);
              })
              .catch(() => {});
          }
        } catch {
          // ignore clipboard errors
        }
      });

      const right = document.createElement("span");
      right.className = "daily-log-meta-right";

      const modeEl = document.createElement("span");
      modeEl.className = "daily-log-mode";
      modeEl.textContent = item.mode === "s1" ? "S-1" : "SLTA";

      const badgeEl = document.createElement("span");
      badgeEl.className = `daily-log-badge ${item.status === "TMS" ? "is-tms" : "is-ms"}`;
      badgeEl.textContent = item.status;

      const timeEl = document.createElement("span");
      timeEl.className = "daily-log-time";
      timeEl.textContent = formatDailyLogTime(item.at);

      right.appendChild(modeEl);
      right.appendChild(badgeEl);
      right.appendChild(timeEl);
      row.appendChild(keyEl);
      row.appendChild(right);
      listEl.appendChild(row);
    }

    if (filtered.length > slice.length) {
      const more = document.createElement("div");
      more.className = "daily-log-more";
      more.textContent = `…dan ${filtered.length - slice.length} entri lainnya. Gunakan pencarian atau export CSV.`;
      listEl.appendChild(more);
    }
  }
  return filtered;
}

function setDailyLogOpen(open, now = new Date()) {
  dailyLogOpen = Boolean(open);
  return renderDailyCounterLog(now);
}

function exportDailyCounterCsv(now = new Date()) {
  ensureDailyCounterCurrentDate(now);
  const entries = getDailyCounterLogEntries({ filter: dailyLogFilter, query: dailyLogQuery }, now);
  if (entries.length === 0) {
    if (typeof showToast === "function") showToast("Tidak ada data log untuk diexport.");
    return false;
  }
  const csv = `\uFEFF${buildDailyCounterCsv(entries, dailyCounterState.date)}`;
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `verdok-counter-log-${dailyCounterState.date}.csv`;
  document.body?.appendChild?.(a);
  a.click?.();
  a.remove?.();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  if (typeof showToast === "function") {
    showToast(`Export CSV (${entries.length} entri) selesai.`);
  }
  return true;
}

function ensureDailyCounterCurrentDate(now = new Date()) {
  const today = getDailyCounterDateKey(now);
  if (dailyCounterState.date === today) return false;
  const prevTotal = Object.keys(dailyCounterState.items || {}).length;
  if (prevTotal > 0 && dailyCounterState.date) {
    dailyCounterState.yesterday = {
      date: dailyCounterState.date,
      total: prevTotal,
    };
  }
  dailyCounterState.date = today;
  dailyCounterState.items = {};
  return true;
}

function getDailyCounterStats(now = new Date()) {
  ensureDailyCounterCurrentDate(now);
  let total = 0;
  let ms = 0;
  let tms = 0;
  let slta = 0;
  let s1 = 0;
  for (const entry of Object.values(dailyCounterState.items || {})) {
    if (!entry || typeof entry !== "object") continue;
    total += 1;
    if (entry.status === "TMS") tms += 1;
    else ms += 1;
    if (entry.mode === "s1") s1 += 1;
    else slta += 1;
  }
  return {
    date: dailyCounterState.date,
    total,
    ms,
    tms,
    slta,
    s1,
    yesterday: dailyCounterState.yesterday,
  };
}

function saveDailyCounterState() {
  try {
    chrome.storage?.local?.set?.({
      [DAILY_COUNTER_STORAGE_KEY]: {
        date: dailyCounterState.date,
        items: dailyCounterState.items,
        yesterday: dailyCounterState.yesterday,
      },
    });
  } catch {
    // ignore storage errors
  }
}

function pruneDailyCounterItems() {
  const keys = Object.keys(dailyCounterState.items || {});
  if (keys.length <= DAILY_COUNTER_MAX_ITEMS) return;
  const sorted = keys.sort(
    (a, b) => Number(dailyCounterState.items[a]?.at || 0) - Number(dailyCounterState.items[b]?.at || 0)
  );
  const removeCount = sorted.length - DAILY_COUNTER_MAX_ITEMS;
  for (let i = 0; i < removeCount; i += 1) {
    delete dailyCounterState.items[sorted[i]];
  }
}

function renderDailyCounter(now = new Date()) {
  const stats = getDailyCounterStats(now);
  const dateEl = $("dailyCounterDate");
  const totalEl = $("dailyCounterTotal");
  const msEl = $("dailyCounterMs");
  const tmsEl = $("dailyCounterTms");
  const metaEl = $("dailyCounterMeta");
  const resetBtn = $("btnResetDailyCounter");

  if (dateEl) dateEl.textContent = formatDailyCounterDateLabel(stats.date);
  if (totalEl) totalEl.textContent = String(stats.total);
  if (msEl) msEl.textContent = `${stats.ms} MS`;
  if (tmsEl) tmsEl.textContent = `${stats.tms} TMS`;
  if (resetBtn) {
    resetBtn.classList.toggle("hidden", stats.total === 0);
  }
  if (metaEl) {
    const parts = [];
    if (stats.slta > 0 || stats.s1 > 0) {
      parts.push(`SLTA: ${stats.slta} • S-1: ${stats.s1}`);
    }
    if (stats.yesterday?.total > 0) {
      parts.push(`Kemarin: ${stats.yesterday.total}`);
    }
    if (parts.length > 0) {
      metaEl.textContent = parts.join("  |  ");
      metaEl.classList.remove("hidden");
    } else {
      metaEl.textContent = "";
      metaEl.classList.add("hidden");
    }
  }
  renderDailyCounterLog(now);
  return stats;
}

function recordDailyProcessed(payload = {}, now = new Date()) {
  const rolledOver = ensureDailyCounterCurrentDate(now);
  const key = buildDailyApplicantKey(payload);
  if (!key) {
    if (rolledOver) saveDailyCounterState();
    return renderDailyCounter(now);
  }
  const status = payload.hasTms ? "TMS" : "MS";
  const mode = payload.mode === "s1" ? "s1" : "slta";
  dailyCounterState.items[key] = {
    status,
    mode,
    at: now && typeof now.getTime === "function" && !Number.isNaN(now.getTime()) ? now.getTime() : Date.now(),
  };
  pruneDailyCounterItems();
  saveDailyCounterState();
  return renderDailyCounter(now);
}

function resetDailyCounter(now = new Date()) {
  ensureDailyCounterCurrentDate(now);
  dailyCounterState.items = {};
  saveDailyCounterState();
  return renderDailyCounter(now);
}

function loadDailyCounterFromStorage(raw, now = new Date()) {
  const today = getDailyCounterDateKey(now);
  const rawDate = typeof raw?.date === "string" ? raw.date.trim() : "";
  const rawItems = raw?.items && typeof raw.items === "object" && !Array.isArray(raw.items) ? raw.items : {};
  const rawYesterday =
    raw?.yesterday && typeof raw.yesterday === "object" && Number(raw.yesterday.total) > 0
      ? { date: String(raw.yesterday.date || ""), total: Number(raw.yesterday.total) }
      : null;

  if (rawDate === today) {
    const cleanItems = {};
    for (const [k, v] of Object.entries(rawItems)) {
      if (!k || !v || typeof v !== "object") continue;
      cleanItems[k] = {
        status: v.status === "TMS" ? "TMS" : "MS",
        mode: v.mode === "s1" ? "s1" : "slta",
        at: Number(v.at || 0),
      };
    }
    dailyCounterState = { date: today, items: cleanItems, yesterday: rawYesterday };
    pruneDailyCounterItems();
  } else {
    const prevTotal = Object.keys(rawItems).length;
    const yesterday =
      prevTotal > 0 && rawDate
        ? { date: rawDate, total: prevTotal }
        : rawYesterday;
    dailyCounterState = { date: today, items: {}, yesterday };
    saveDailyCounterState();
  }
  return renderDailyCounter(now);
}

if (typeof globalThis !== "undefined") {
  globalThis.getDailyCounterDateKey = getDailyCounterDateKey;
  globalThis.formatDailyCounterDateLabel = formatDailyCounterDateLabel;
  globalThis.buildDailyApplicantKey = buildDailyApplicantKey;
  globalThis.getDailyCounterStats = getDailyCounterStats;
  globalThis.recordDailyProcessed = recordDailyProcessed;
  globalThis.resetDailyCounter = resetDailyCounter;
  globalThis.loadDailyCounterFromStorage = loadDailyCounterFromStorage;
  globalThis.renderDailyCounter = renderDailyCounter;
  globalThis.formatDailyLogTime = formatDailyLogTime;
  globalThis.getDailyCounterLogEntries = getDailyCounterLogEntries;
  globalThis.buildDailyCounterCsv = buildDailyCounterCsv;
  globalThis.renderDailyCounterLog = renderDailyCounterLog;
  globalThis.setDailyLogOpen = setDailyLogOpen;
}

let lastOcrOnline = false;
let lastOcrCheckAt = 0;
let lastOcrErrorKind = "";
let ocrHealthInFlight = null;
let onOcrServerOnlineHook = null;
let autoCheckUpdateHook = null;
let onUpdateServerOfflineHook = null;

function formatOcrUnavailableMessage(suffix = "") {
  if (lastOcrErrorKind === "timeout") {
    return `Local OCR Server sedang sibuk/timeout${suffix ? ` ${suffix}` : " (coba lagi)."}`;
  }
  if (lastOcrErrorKind === "http") {
    return `Local OCR Server error sementara${suffix ? ` ${suffix}` : " (coba lagi)."}`;
  }
  return `Local OCR Server offline (jalankan ./start.sh)${suffix ? ` ${suffix}` : "."}`;
}

async function checkOcrHealth(force = false) {
  const badge = $("ocrBadge");
  if (!force && lastOcrOnline && Date.now() - lastOcrCheckAt < 5000) {
    return true;
  }
  if (ocrHealthInFlight) {
    return await ocrHealthInFlight;
  }

  ocrHealthInFlight = (async () => {
    const wasOffline = !lastOcrOnline;
    const timeouts = [2500, 3500];
    let errKind = "network";
    let lastErr = null;
    let lastStatus = 0;

    for (let attempt = 0; attempt < timeouts.length; attempt++) {
      try {
        const resp = await fetch(`${OCR_SERVER}/health`, {
          signal: AbortSignal.timeout(timeouts[attempt]),
          cache: "no-store",
        });
        if (resp.ok) {
          const info = await resp.json().catch(() => ({}));
          lastOcrOnline = true;
          lastOcrErrorKind = "";
          lastOcrCheckAt = Date.now();
          if (badge) {
            badge.textContent = info.warmed ? "OCR: Online ⚡" : "OCR: Online (Lokal)";
            badge.className = "badge badge-online";
          }
          if (wasOffline) {
            if (typeof onOcrServerOnlineHook === "function") {
              void onOcrServerOnlineHook();
            }
            if (typeof autoCheckUpdateHook === "function") {
              void autoCheckUpdateHook();
            }
          }
          return true;
        }
        lastStatus = resp.status;
        errKind = "http";
        // Only retry transient 5xx responses
        if (resp.status < 500) break;
      } catch (err) {
        lastErr = err;
        const name = String(err?.name || "");
        errKind = name === "TimeoutError" || name === "AbortError" ? "timeout" : "network";
      }

      if (attempt < timeouts.length - 1) {
        const shouldRetry = !wasOffline || errKind === "timeout" || (errKind === "http" && lastStatus >= 500);
        if (!shouldRetry) break;
        await new Promise((r) => setTimeout(r, 250));
      }
    }

    lastOcrOnline = false;
    lastOcrErrorKind = errKind;
    lastOcrCheckAt = Date.now();
    if (typeof console !== "undefined" && typeof console.warn === "function") {
      const detail = lastStatus ? `HTTP ${lastStatus}` : lastErr?.name || lastErr?.message || errKind;
      console.warn(`[verdok] OCR /health gagal (${errKind}): ${detail}`);
    }
    if (badge) {
      badge.textContent = errKind === "timeout" ? "OCR: Sibuk/Timeout" : "OCR: Offline";
      badge.className = "badge badge-offline";
    }
    if (typeof onUpdateServerOfflineHook === "function") {
      onUpdateServerOfflineHook();
    }
    return false;
  })();

  try {
    return await ocrHealthInFlight;
  } finally {
    ocrHealthInFlight = null;
  }
}

async function base64ToFile(base64, contentType, filename) {
  const safeType = contentType || "application/octet-stream";
  const resp = await fetch(`data:${safeType};base64,${base64}`);
  const blob = await resp.blob();
  return new File([blob], filename, { type: safeType });
}

async function fillTmsInPage(text) {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) return;
    const resp = await chrome.tabs.sendMessage(tab.id, { type: "FILL_TMS_TEXTAREA", text });
    if (resp?.ok) {
      showToast("Alasan TMS diisikan ke kotak SSCASN (belum disubmit)!");
    } else {
      await copyText(text);
    }
  } catch {
    await copyText(text);
  }
}

async function tryAutoSelectTmsReason({ tabId, docKind, doc, evalTms, out, prepend = false }) {
  const autoSelectTmsOn = $("chkAutoSelectTms") ? $("chkAutoSelectTms").checked : true;
  if (!autoSelectTmsOn || !evalTms?.select || !evalTms.optionText) return null;
  if (!tabId || doc?.mode !== "modal_button" || !doc.buttonText) return null;

  const docLabel = docKind === "surat_lamaran" ? "Surat Lamaran" : "Transkrip/Daftar Nilai";
  const addCard = (cardObj) => {
    if (!out) return;
    const el = renderFindingCard(cardObj);
    if (prepend) out.prepend(el);
    else out.appendChild(el);
  };

  try {
    let resp;
    try {
      resp = await chrome.tabs.sendMessage(tabId, {
        type: "SELECT_DOC_TMS_REASON",
        docKind,
        buttonText: doc.buttonText,
        optionText: evalTms.optionText,
      });
    } catch {
      await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
      resp = await chrome.tabs.sendMessage(tabId, {
        type: "SELECT_DOC_TMS_REASON",
        docKind,
        buttonText: doc.buttonText,
        optionText: evalTms.optionText,
      });
    }

    if (resp?.ok) {
      addCard({
        severity: "INFO",
        title: resp.alreadySelected
          ? `✓ Alasan Tidak Valid ${docLabel} Sudah Terpilih`
          : `📌 Alasan Tidak Valid ${docLabel} Otomatis Dipilih`,
        detail: `Opsi: "${resp.selected || evalTms.optionText}" (${evalTms.reason}). Pesan/keterangan TMS tetap kamu isi sendiri.`,
      });
    } else if (resp && !resp.skipped && resp.reason) {
      addCard({
        severity: "INFO",
        title: `Auto-Pilih Alasan Tidak Valid ${docLabel} Tidak Dijalankan`,
        detail: `${resp.reason} — pilih manual di dropdown SSCASN.`,
      });
    }
    return resp || null;
  } catch {
    return null;
  }
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, sub);
  }
  return btoa(binary);
}

function buildHighlightOverrides({
  docType = "",
  usiaChecks = [],
  prodiCheck = null,
  prodiOcrCheck = null,
  ipkCheck = null,
  ocrData = null,
} = {}) {
  const overrides = [];
  const seenCats = new Set();
  const existingByCat = new Map();
  for (const h of Array.isArray(ocrData?.highlights) ? ocrData.highlights : []) {
    const cat = String(h?.category || h?.key || "").trim();
    if (cat && !existingByCat.has(cat)) {
      existingByCat.set(cat, String(h?.severity || "").toUpperCase());
    }
  }

  const pushOverride = (category, severity, label, onlyIfChanged = false) => {
    if (!category || seenCats.has(category)) return;
    if (onlyIfChanged && existingByCat.get(category) === String(severity || "").toUpperCase()) {
      return;
    }
    seenCats.add(category);
    overrides.push({ category, severity, label });
  };

  const dt = String(docType || ocrData?.doc_type || "").toLowerCase();
  const usiaList = Array.isArray(usiaChecks) ? usiaChecks : [];
  if (dt === "ktp" || dt === "transkrip" || dt === "transkrip_slta") {
    const usiaTms = usiaList.find((u) => u && u.severity === "TMS");
    const usiaWarn = usiaList.find((u) => u && u.severity === "WARN");
    if (usiaTms) {
      pushOverride("ttl", "TMS", "Usia TMS!");
    } else if (usiaWarn) {
      pushOverride("ttl", "WARN", "Cek Tgl Lahir!");
    }
  }

  if (dt === "transkrip") {
    const effProdiCheck = prodiOcrCheck || prodiCheck;
    if (effProdiCheck?.severity === "TMS") {
      pushOverride("prodi", "TMS", "Prodi TMS!");
    } else if (effProdiCheck?.severity === "WARN") {
      pushOverride("prodi", "WARN", "Prodi Kompulir!");
    } else if (effProdiCheck?.severity === "MS" && ocrData?.checks?.prodi_matches_ref === true) {
      // Only push MS override if backend had non-MS (e.g. Kompulir Col C <-> Col D or Transcript-MS reconciliation)
      pushOverride("prodi", "MS", "OK Prodi", true);
    }
    if (
      (prodiOcrCheck?.severity === "MS" || prodiCheck?.severity === "MS") &&
      ocrData?.checks?.akred_prodi_matches_ref === true
    ) {
      pushOverride("akred_scope", "MS", "OK Prodi Akred", true);
    }
    if (ipkCheck?.severity === "TMS") {
      pushOverride("ipk", "TMS", "IPK TMS!");
    }
  }

  // Sync post-reconciliation identity statuses (only when different from backend so clean docs hit rendered cache!)
  const ccFields = ocrData?.cross_check?.fields || {};
  if (ccFields.nik?.status === "mismatch") {
    pushOverride("nik", "WARN", "Beda NIK!", true);
  } else if (ccFields.nik?.status === "match") {
    pushOverride("nik", "MS", "OK NIK", true);
  }
  if (ccFields.nama?.status === "mismatch") {
    pushOverride("nama", "WARN", "Beda Nama!", true);
  } else if (ccFields.nama?.status === "match") {
    pushOverride("nama", "MS", "OK Nama", true);
  }
  if (ccFields.tgl_lahir?.status === "mismatch") {
    pushOverride("ttl", "WARN", "Beda TTL!", true);
  } else if (ccFields.tgl_lahir?.status === "match") {
    pushOverride("ttl", "MS", "OK TTL", true);
  }

  return overrides;
}

function applyClientOverridesToHighlights(highlights, overrides) {
  const list = Array.isArray(highlights) ? highlights : [];
  const ovMap = new Map();
  for (const ov of Array.isArray(overrides) ? overrides : []) {
    const cat = String(ov?.category || ov?.key || "").trim();
    if (cat) ovMap.set(cat, ov);
  }
  return list.map((item) => {
    if (!item || typeof item !== "object") return item;
    const cat = String(item.category || item.key || "").trim();
    const ov = ovMap.get(cat);
    if (!ov) return { ...item };
    return {
      ...item,
      ...(ov.severity ? { severity: ov.severity } : {}),
      ...(ov.label ? { label: ov.label } : {}),
    };
  });
}

function buildDocQuoteSummary(ocrData) {
  if (!ocrData || typeof ocrData !== "object") return "";
  const dt = String(ocrData.doc_type || "").toLowerCase();
  const checks = ocrData.checks || {};
  const id = ocrData.identity || {};
  const parts = [];

  const clip = (s, n = 44) => {
    const clean = String(s || "").replace(/\s+/g, " ").trim();
    if (!clean) return "";
    return clean.length > n ? `${clean.slice(0, n - 1)}…` : clean;
  };

  if (dt === "surat_lamaran") {
    if (checks.tujuan_text) parts.push(`Tujuan: "${clip(checks.tujuan_text, 48)}"`);
    const pts = checks.pernyataan_points;
    const ptsCount =
      pts && typeof pts.butir_count === "number"
        ? pts.butir_count
        : pts && typeof pts.count === "number"
        ? pts.count
        : null;
    if (ptsCount !== null) {
      const extraTag =
        Array.isArray(pts.extra_numbers) && pts.extra_numbers.length
          ? ` (+#${pts.extra_numbers.join(",#")})`
          : "";
      parts.push(`Poin: ${ptsCount}/11${extraTag}`);
    }
  } else if (dt === "transkrip") {
    if (typeof checks.ipk_found === "number") parts.push(`IPK: ${checks.ipk_found.toFixed(2)}`);
    if (checks.prodi_found) parts.push(`Prodi: "${clip(checks.prodi_found, 30)}"`);
    if (checks.akred_pt_found) parts.push(`Akred PT: "${clip(checks.akred_pt_found, 28)}"`);
    if (checks.akred_prodi_found) parts.push(`Akred Prodi: "${clip(checks.akred_prodi_found, 28)}"`);
    if (Array.isArray(checks.akred_grades) && checks.akred_grades.length) {
      parts.push(`Peringkat: ${checks.akred_grades.slice(0, 2).join("/")}`);
    }
  } else if (dt === "transkrip_slta") {
    if (checks.non_slta_level) {
      parts.push(`Jenjang: "BUKAN SLTA (${clip(checks.non_slta_level, 24)})"`);
    } else if (checks.title_matched) {
      parts.push(`Judul: "${clip(checks.title_matched, 28)}"`);
    }
    if (typeof checks.bottom_stamp === "boolean") parts.push(`Cap: ${checks.bottom_stamp ? "Ada" : "Tidak"}`);
  } else if (dt === "ktp") {
    if (id.nik) parts.push(`NIK: ${id.nik}`);
    if (id.nama) parts.push(`Nama: "${clip(id.nama, 26)}"`);
    if (id.tgl_lahir) parts.push(`TTL: ${id.tgl_lahir}`);
  }

  const hlList = Array.isArray(ocrData.highlights) ? ocrData.highlights : [];
  if (hlList.length > 0) {
    const alertCnt = hlList.filter((h) => h && (h.severity === "TMS" || h.severity === "WARN")).length;
    parts.push(`🎨 ${hlList.length} arsir${alertCnt > 0 ? ` (${alertCnt} ⚠)` : ""}`);
  }
  return parts.join(" · ");
}

async function applyVisualHighlightsAsync({ tabId, jobs = [] } = {}) {
  try {
    const autoHighlightOn = $("chkAutoHighlightDocs") ? $("chkAutoHighlightDocs").checked : true;
    if (!autoHighlightOn || !tabId || !Array.isArray(jobs) || jobs.length === 0) return;

    const sendMsg = async (msg) => {
      try {
        return await chrome.tabs.sendMessage(tabId, msg);
      } catch {
        if (chrome.scripting?.executeScript) {
          await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
          return await chrome.tabs.sendMessage(tabId, msg);
        }
        return null;
      }
    };

    const tasks = jobs.map(async (job) => {
      if (!job || !job.ocrData) return;
      const overrides = Array.isArray(job.overrides) ? job.overrides : [];

      if (job.kind === "ktp") {
        const merged = applyClientOverridesToHighlights(job.ocrData.highlights, overrides);
        if (!merged.length) return;
        await sendMsg({
          type: "APPLY_KTP_HIGHLIGHTS",
          highlights: merged,
          ktpImgUrl: job.ktpImgUrl || "",
        });
        return;
      }

      if (job.kind === "pdf") {
        const token = job.ocrData.annotated_pdf_id;
        const baseHl = Array.isArray(job.ocrData.highlights) ? job.ocrData.highlights : [];
        if (!token || !baseHl.length) return;

        const resp = await fetch(`${OCR_SERVER}/annotated-pdf/${encodeURIComponent(token)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ overrides }),
          signal: AbortSignal.timeout(4000),
        });
        if (!resp.ok) return;

        const buf = await resp.arrayBuffer();
        if (!buf || !buf.byteLength) return;
        const annotatedBase64 = arrayBufferToBase64(buf);

        // Backend h.page is 0-based (0 = Hal 1, 1 = Hal 2); convert to 1-based for PDF viewer fragments & pills
        const mergedHl = applyClientOverridesToHighlights(baseHl, overrides);
        const alertPagesSet = new Set();
        let alertCount = 0;
        for (const h of mergedHl) {
          if (h && (h.severity === "TMS" || h.severity === "WARN")) {
            alertCount += 1;
            const pg1 = typeof h.page === "number" && Number.isFinite(h.page) ? h.page + 1 : 0;
            if (pg1 >= 1) alertPagesSet.add(pg1);
          }
        }
        if (alertPagesSet.size === 0 && overrides.length === 0 && Array.isArray(job.ocrData.highlight_alert_pages)) {
          for (const p of job.ocrData.highlight_alert_pages) {
            const pg1 = Number(p);
            if (Number.isFinite(pg1) && pg1 >= 1) alertPagesSet.add(pg1);
          }
        }
        const alertPages = Array.from(alertPagesSet).sort((a, b) => a - b);
        const effDocType = job.ocrData.doc_type || job.docType || "";
        let targetPage = Number(job.ocrData.highlight_target_page) || 0;
        if (effDocType === "surat_lamaran") {
          targetPage = alertPages.includes(1) ? 1 : 0;
        }

        await sendMsg({
          type: "APPLY_PDF_HIGHLIGHTS",
          buttonText: job.buttonText || "",
          sourceUrl: job.sourceUrl || "",
          docType: effDocType,
          annotatedBase64,
          targetPage,
          alertPages,
          highlightCount: mergedHl.length,
          alertCount,
        });
      }
    });

    await Promise.allSettled(tasks);
  } catch {
    // Silent non-blocking fallback — never disrupts verification or auto flows
  }
}

function splitFindingsForCard(findings) {
  const list = Array.isArray(findings) ? findings : [];
  const alertRank = { TMS: 0, WARN: 1, INFO: 2 };
  const alertItems = [];
  const msItems = [];

  for (const f of list) {
    const sev = String(f?.severity || "INFO").toUpperCase();
    if (sev === "MS") {
      msItems.push(f);
    } else {
      alertItems.push(f);
    }
  }

  alertItems.sort((a, b) => {
    const ra = alertRank[String(a?.severity || "INFO").toUpperCase()] ?? 3;
    const rb = alertRank[String(b?.severity || "INFO").toUpperCase()] ?? 3;
    return ra - rb;
  });

  return { alertItems, msItems };
}

function buildFindingList(items, listClass) {
  const ul = document.createElement("ul");
  ul.className = `finding-list ${listClass}`;
  items.forEach((f) => {
    const sev = String(f?.severity || "INFO").toUpperCase();
    const li = document.createElement("li");
    li.className = `finding-row sev-${sev}`;
    if (f?.detail) li.title = f.detail;

    const pill = document.createElement("span");
    pill.className = `sev-pill sev-pill-${sev}`;
    pill.textContent = sev;

    const txt = document.createElement("span");
    txt.className = "finding-text";
    txt.textContent = f?.title || f?.detail || "";

    li.appendChild(pill);
    li.appendChild(txt);
    ul.appendChild(li);
  });
  return ul;
}

function collectCardTmsIds(findings, preferredTmsId = "") {
  const list = Array.isArray(findings) ? findings : [];
  const ids = [];
  const pushUnique = (rawId) => {
    const id = String(rawId || "").trim();
    if (id && !ids.includes(id)) ids.push(id);
  };
  for (const f of list) {
    if (String(f?.severity || "").toUpperCase() === "TMS" && f?.tms_id) {
      pushUnique(f.tms_id);
    }
  }
  for (const f of list) {
    if (String(f?.severity || "").toUpperCase() === "WARN" && f?.tms_id) {
      pushUnique(f.tms_id);
    }
  }
  const pref = String(preferredTmsId || "").trim();
  if (pref) {
    const idx = ids.findIndex((id) => id.toLowerCase() === pref.toLowerCase());
    if (idx > 0) {
      const [hit] = ids.splice(idx, 1);
      ids.unshift(hit);
    }
  }
  return ids;
}

function renderFindingCard(item) {
  const div = document.createElement("div");
  div.className = `result-item sev-${item.severity || "INFO"}`;

  const title = document.createElement("div");
  title.className = "result-title";
  title.textContent = item.title;
  div.appendChild(title);

  if (Array.isArray(item.findings) && item.findings.length > 0) {
    const { alertItems, msItems } = splitFindingsForCard(item.findings);
    const groups = document.createElement("div");
    groups.className = "result-groups";
    if (alertItems.length > 0) {
      groups.appendChild(buildFindingList(alertItems, "finding-list-alert"));
    }
    if (msItems.length > 0) {
      groups.appendChild(buildFindingList(msItems, "finding-list-ms"));
    }
    div.appendChild(groups);
  } else {
    const detail = document.createElement("div");
    detail.className = "result-detail";
    detail.textContent = item.detail;
    div.appendChild(detail);
  }

  if (item.quoteSummary) {
    const q = document.createElement("div");
    q.className = "finding-quote-strip";
    q.textContent = item.quoteSummary;
    div.appendChild(q);
  }

  // Render clickable external verification links (e.g. Bianglala BAN-PT, LAM, PDDIKTI)
  const collectedLinks = [];
  const seenLinkUrls = new Set();
  const pushLinks = (arr) => {
    if (!Array.isArray(arr)) return;
    for (const lnk of arr) {
      const url = String(lnk?.url || "").trim();
      const label = String(lnk?.label || "").trim();
      if (!url || !label || !/^https?:\/\//i.test(url) || seenLinkUrls.has(url)) continue;
      seenLinkUrls.add(url);
      collectedLinks.push({ label, url });
    }
  };
  pushLinks(item.links);
  if (Array.isArray(item.findings)) {
    for (const f of item.findings) pushLinks(f?.links);
  }
  if (collectedLinks.length > 0) {
    const linksRow = document.createElement("div");
    linksRow.className = "finding-links-row";
    for (const lnk of collectedLinks) {
      const a = document.createElement("a");
      a.className = "finding-link-btn";
      a.href = lnk.url;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.textContent = `🔗 ${lnk.label}`;
      a.title = `Buka ${lnk.label} (${lnk.url})`;
      linksRow.appendChild(a);
    }
    div.appendChild(linksRow);
  }

  const rawTmsIds =
    Array.isArray(item.tms_ids) && item.tms_ids.length > 0
      ? item.tms_ids
      : item.tms_id
      ? [item.tms_id]
      : [];
  const uniqueTmsIds = [];
  for (const rawId of rawTmsIds) {
    const id = String(rawId || "").trim();
    if (id && !uniqueTmsIds.includes(id)) uniqueTmsIds.push(id);
  }

  uniqueTmsIds.forEach((tmsId, idx) => {
    const tpl = getTmsById(tmsId);
    if (!tpl) return;
    const row = document.createElement("div");
    row.style.display = "flex";
    row.style.gap = "6px";
    row.style.flexWrap = "wrap";
    if (idx > 0) row.style.marginTop = "4px";

    const btn = document.createElement("button");
    btn.className = "btn-copy";
    btn.textContent = `Salin TMS [${tpl.id}]`;
    btn.title = tpl.alasan;
    btn.addEventListener("click", () => copyText(tpl.alasan));
    row.appendChild(btn);

    const btnFill = document.createElement("button");
    btnFill.className = "btn-copy";
    btnFill.textContent = idx === 0 ? "Isi ke Kotak TMS" : `Isi [${tpl.id}] ke Kotak TMS`;
    btnFill.title = "Isi ke kolom Keterangan Alasan TMS Umum (tidak auto-submit)";
    btnFill.addEventListener("click", () => fillTmsInPage(tpl.alasan));
    row.appendChild(btnFill);

    div.appendChild(row);
  });
  return div;
}

function updateFormVisibility() {
  const formasi = $("inFormasi")?.value || "Umum";
  $("wrapTglLulus")?.classList.toggle("hidden", formasi !== "Cum Laude");
  $("wrapYoutube")?.classList.toggle("hidden", formasi !== "Disabilitas");
}

function resolveTmsGuardDocCardKind(rawType, docData = null) {
  let dt = String(rawType || "").trim().toLowerCase();
  if (!dt || dt === "auto") {
    dt = String(docData?.doc_type || "").trim().toLowerCase();
  }
  if (dt === "transkrip" || dt === "transkrip_slta") return "transkrip";
  if (dt === "surat_lamaran") return "surat_lamaran";
  if (dt === "akreditasi" || dt === "disabilitas" || dt === "oap") return dt;
  return "";
}

async function pushTmsGuardContextToTab(tabId, opts = {}) {
  try {
    const {
      applicantKey = "",
      applicantNama,
      applicantTglLahir,
      applicantTglLahirIjazah,
      jabatan = "",
      jenjang = "",
      formasi = "",
      jenisFormasi = "",
      lokasiFormasi = "",
      prodi = "",
      perguruanTinggi = "",
      ipk = "",
      ipkOcrFound = "",
      tglLulus = "",
      tglLulusOcr = "",
      tahunLulus = "",
      akredRanges = null,
      akredValidity = "",
      akredGrades = null,
      akredPtnMs = false,
      akredSourceTag = "",
      mode = "replace",
      source = "",
      usiaChecks,
      prodiCheck = null,
      prodiOcrCheck = null,
      prodiOcrFound = "",
      ipkCheck = null,
      cumCheck = null,
      transkripData = null,
      lamaranData = null,
      docData = null,
      docType = "",
      ocrKtpDob = "",
      ocrTranskripDob = "",
    } = opts || {};

    const cleanKey = String(applicantKey || "").trim();
    if (!cleanKey && mode === "merge_source") return;

    let targetTabId = tabId;
    if (!targetTabId && chrome?.tabs?.query) {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id || !/\/detail(?:[/?#]|$)/i.test(tab.url || "")) return;
      targetTabId = tab.id;
    }
    if (!targetTabId || !chrome?.tabs?.sendMessage) return;

    const tmsItems = window.VerdokRulesEngine?.collectActiveTmsGuardItems
      ? window.VerdokRulesEngine.collectActiveTmsGuardItems({
          usiaChecks: Array.isArray(usiaChecks) ? usiaChecks : [],
          prodiCheck,
          ipkCheck,
          transkripData,
          lamaranData,
          docData,
          docType,
          source: mode === "merge_source" ? source : "",
        })
      : [];

    const payload = {
      type: "SET_PAGE_TMS_GUARD_CONTEXT",
      applicantKey: cleanKey,
      mode: mode === "merge_source" ? "merge_source" : "replace",
      ...(source ? { source: String(source) } : {}),
      tmsItems,
    };

    // Only emit age fields on replace or explicit age checks so doc-only merges keep existing age context
    const includeAgeFields = mode === "replace" || "usiaChecks" in (opts || {});
    if (includeAgeFields) {
      const usiaList = Array.isArray(usiaChecks) ? usiaChecks : [];
      payload.jenjang = jenjang;
      payload.hasUsiaTms = usiaList.some((u) => u && u.severity === "TMS");
      payload.hasOcrUsiaWarn = usiaList.some(
        (u) => u && u.severity === "WARN" && /melampaui\s+batas\s+usia/i.test(`${u.title || ""} ${u.detail || ""}`)
      );
      if ("ocrKtpDob" in (opts || {}) || mode === "replace") {
        payload.ocrKtpDob = ocrKtpDob;
      }
      if ("ocrTranskripDob" in (opts || {}) || mode === "replace") {
        payload.ocrTranskripDob = ocrTranskripDob;
      }
    }

    await chrome.tabs.sendMessage(targetTabId, payload).catch(() => {});

    // Sync floating PDF inspector overlay on /detail with detailed per-doc findings & TMS templates
    const effFormasi = formasi || (typeof $ === "function" ? $("inFormasi")?.value || "Umum" : "Umum");
    const inspectorDocs = {};
    if (transkripData && Array.isArray(transkripData.findings)) {
      inspectorDocs.transkrip = {
        docType: transkripData.doc_type || (jenjang === "SLTA" ? "transkrip_slta" : "transkrip"),
        findings: transkripData.findings,
      };
    }
    if (lamaranData && Array.isArray(lamaranData.findings)) {
      inspectorDocs.surat_lamaran = {
        docType: lamaranData.doc_type || "surat_lamaran",
        findings: lamaranData.findings,
      };
    }
    if (docData && Array.isArray(docData.findings)) {
      const docKindKey = resolveTmsGuardDocCardKind(docType, docData) || String(docType || "").trim().toLowerCase();
      if (docKindKey) {
        inspectorDocs[docKindKey] = {
          docType: docData.doc_type || docType || docKindKey,
          findings: docData.findings,
        };
      }
    }
    const trFindingsForAlert = Array.isArray(transkripData?.findings)
      ? transkripData.findings
      : String(docData?.doc_type || docType || "").toLowerCase() === "transkrip" && Array.isArray(docData?.findings)
        ? docData.findings
        : [];
    const hasReconciledOcrProdiAlert = Boolean(
      trFindingsForAlert.some(
        (f) =>
          f &&
          (f.severity === "TMS" || f.severity === "WARN") &&
          (f.ocr_prodi_only || /Fakultas Syariah/i.test(String(f.title || "")))
      )
    );
    const trSourceData =
      transkripData?.ok && !transkripData?.corrupt
        ? transkripData
        : docData?.ok && !docData?.corrupt && String(docData?.doc_type || docType || "").toLowerCase() === "transkrip"
          ? docData
          : null;
    const hasProdiOcrInfo = Boolean(trSourceData?.checks && "prodi_found" in trSourceData.checks);
    const effProdiOcrFound = hasProdiOcrInfo
      ? String(trSourceData.checks.prodi_found || "").trim()
      : String(prodiOcrFound || "").trim() || undefined;
    const hasStandaloneOcrProdiAlert = Boolean(
      !hasReconciledOcrProdiAlert &&
        prodiOcrCheck &&
        (prodiOcrCheck.severity === "TMS" || prodiOcrCheck.severity === "WARN")
    );
    const hasAnyOcrProdiAlert = hasReconciledOcrProdiAlert || hasStandaloneOcrProdiAlert;
    const effectiveBioProdiCheck = hasAnyOcrProdiAlert && prodiCheck?.severity === "MS" ? null : prodiCheck;
    const standaloneOcrProdiFinding =
      hasStandaloneOcrProdiAlert &&
      (!effectiveBioProdiCheck ||
        effectiveBioProdiCheck.severity !== prodiOcrCheck.severity ||
        String(effectiveBioProdiCheck.tms_id || "") !== String(prodiOcrCheck.tms_id || ""))
        ? {
            ...prodiOcrCheck,
            title: effProdiOcrFound
              ? `OCR Prodi Transkrip ("${effProdiOcrFound}"): ${prodiOcrCheck.title}`
              : `OCR Prodi Transkrip: ${prodiOcrCheck.title}`,
          }
        : null;
    const includeBiodata =
      mode === "replace" ||
      source === "biodata" ||
      "usiaChecks" in (opts || {}) ||
      Boolean(prodiCheck || prodiOcrCheck || ipkCheck || cumCheck);
    const biodataFindings = includeBiodata
      ? [
          ...(Array.isArray(usiaChecks) ? usiaChecks : []),
          effectiveBioProdiCheck,
          standaloneOcrProdiFinding,
          ipkCheck,
          cumCheck,
        ].filter(Boolean)
      : undefined;

    if (includeBiodata || Object.keys(inspectorDocs).length > 0) {
      const isSameAsActivePanel = !tabId || (currentActiveTabId && tabId === currentActiveTabId);
      const effApplicantNama = String(
        applicantNama !== undefined
          ? applicantNama
          : isSameAsActivePanel
            ? CURRENT_SSCASN_IDENTITY?.nama || ""
            : ""
      ).trim();
      const effApplicantTglLahir = String(
        applicantTglLahir !== undefined
          ? applicantTglLahir
          : isSameAsActivePanel
            ? (typeof $ === "function" ? $("inTglKtp")?.value || "" : "") || CURRENT_SSCASN_IDENTITY?.tgl_lahir || ""
            : ""
      ).trim();
      const effApplicantTglLahirIjazah = String(
        applicantTglLahirIjazah !== undefined
          ? applicantTglLahirIjazah
          : isSameAsActivePanel
            ? (typeof $ === "function" ? $("inTglIjazah")?.value || "" : "") || CURRENT_SSCASN_IDENTITY?.tgl_lahir_ijazah || ""
            : ""
      ).trim();
      const effJabatan = String(
        jabatan ||
          (isSameAsActivePanel
            ? (typeof $ === "function" ? $("inJabatan")?.value || "" : "") || CURRENT_APPLICANT_META?.jabatan || ""
            : "")
      ).trim();
      const effJenisFormasi = String(
        jenisFormasi || (isSameAsActivePanel ? CURRENT_APPLICANT_META?.jenis_formasi || "" : "")
      ).trim();
      const effLokasiFormasi = String(
        lokasiFormasi || (isSameAsActivePanel ? CURRENT_APPLICANT_META?.lokasi_formasi || "" : "")
      ).trim();
      const effProdi = String(
        prodi ||
          (isSameAsActivePanel
            ? (typeof $ === "function" ? $("inProdi")?.value || "" : "") || CURRENT_APPLICANT_META?.prodi || ""
            : "")
      ).trim();
      const effPerguruanTinggi = String(
        perguruanTinggi || (isSameAsActivePanel ? CURRENT_APPLICANT_META?.perguruan_tinggi || "" : "")
      ).trim();
      const effIpk = String(
        ipk ||
          (isSameAsActivePanel
            ? (typeof $ === "function" ? $("inIpk")?.value || "" : "") || CURRENT_APPLICANT_META?.ipk || ""
            : "")
      ).trim();
      const effIpkOcrFound =
        typeof trSourceData?.checks?.ipk_found === "number" && Number.isFinite(trSourceData.checks.ipk_found)
          ? String(trSourceData.checks.ipk_found)
          : String(ipkOcrFound || "").trim();
      const effTglLulus = String(
        tglLulus ||
          (isSameAsActivePanel
            ? (typeof $ === "function" ? $("inTglLulus")?.value || "" : "") || CURRENT_APPLICANT_META?.tgl_lulus || ""
            : "")
      ).trim();
      const effTahunLulus = String(
        tahunLulus ||
          (isSameAsActivePanel ? CURRENT_APPLICANT_META?.tahun_lulus || "" : "") ||
          (effTglLulus ? effTglLulus.slice(0, 4) : "")
      ).trim();
      const effTglLulusOcr = String(
        trSourceData?.checks?.grad_date_found || tglLulusOcr || ""
      ).trim();
      const akSourceData =
        docData?.ok && !docData?.corrupt && String(docData?.doc_type || docType || "").toLowerCase() === "akreditasi"
          ? docData
          : null;
      const effAkChecks = trSourceData?.checks || akSourceData?.checks || null;
      const isAkredCheckAttempted = Boolean(
        trSourceData?.checks?.akred_present ||
          trSourceData?.checks?.akred_ptn_ms ||
          effAkChecks?.akred_lookup_used ||
          akSourceData ||
          (Array.isArray(akredRanges) && akredRanges.length > 0) ||
          akredValidity
      );
      let effAkredRanges = [];
      let effAkredSourceTag = String(akredSourceTag || "").trim();
      const rawDocRanges = Array.isArray(akredRanges)
        ? akredRanges
        : Array.isArray(effAkChecks?.akred_ranges)
          ? effAkChecks.akred_ranges
          : [];
      for (const pair of rawDocRanges) {
        if (Array.isArray(pair) && pair.length >= 2 && (pair[0] || pair[1])) {
          effAkredRanges.push([String(pair[0] || "").trim(), String(pair[1] || "").trim()]);
        }
      }
      if (!effAkredRanges.length && effAkChecks) {
        const lookupRows = [
          ...(Array.isArray(effAkChecks.akred_lookup_prodi_rows) ? effAkChecks.akred_lookup_prodi_rows : []),
          ...(Array.isArray(effAkChecks.akred_lookup_pt_rows) ? effAkChecks.akred_lookup_pt_rows : []),
        ];
        for (const row of lookupRows) {
          const s = String(row?.tgl_sk || "").trim();
          const e = String(row?.kedaluwarsa || "").trim();
          if (!s && !e) continue;
          if (/^9999-/.test(e)) continue;
          effAkredRanges.push([s, e]);
        }
        if (effAkredRanges.length && !effAkredSourceTag) {
          effAkredSourceTag = "BAN-PT/LAM";
        }
      }
      if (!effAkredRanges.length && akSourceData && Array.isArray(akSourceData.findings)) {
        for (const f of akSourceData.findings) {
          const txt = `${f?.title || ""} ${f?.detail || ""}`;
          for (const m of txt.matchAll(/(\d{4}-\d{2}-\d{2})\s*s\.d\.\s*(\d{4}-\d{2}-\d{2})/g)) {
            effAkredRanges.push([m[1], m[2]]);
          }
        }
      }
      const effAkredValidity = String(
        effAkChecks?.akred_validity || akredValidity || ""
      ).trim();
      const effAkredGrades = Array.isArray(akredGrades)
        ? akredGrades.map((g) => String(g || "").trim()).filter(Boolean)
        : Array.isArray(effAkChecks?.akred_grades)
          ? effAkChecks.akred_grades.map((g) => String(g || "").trim()).filter(Boolean)
          : [];
      const effAkredPtnMs = Boolean(effAkChecks?.akred_ptn_ms || akredPtnMs);
      const effAkredLookupUsed = Boolean(effAkChecks?.akred_lookup_used);
      const effAkredLookupStatus = String(effAkChecks?.akred_lookup_status || "").trim();
      const effAkredLookupMs = Boolean(effAkChecks?.akred_lookup_ms);
      const effAkredLookupSource = String(effAkChecks?.akred_lookup_source || "").trim();
      const effAkredLookupKodePt = String(effAkChecks?.akred_lookup_kode_pt || "").trim();
      const effAkredLookupMatchedPt = String(effAkChecks?.akred_lookup_matched_pt || "").trim();
      const effAkredLookupMatchedProdi = String(effAkChecks?.akred_lookup_matched_prodi || "").trim();
      const effAkredLookupPtRows = Array.isArray(effAkChecks?.akred_lookup_pt_rows)
        ? effAkChecks.akred_lookup_pt_rows
        : [];
      const effAkredLookupProdiRows = Array.isArray(effAkChecks?.akred_lookup_prodi_rows)
        ? effAkChecks.akred_lookup_prodi_rows
        : [];
      const effAkredLookupLinks = Array.isArray(effAkChecks?.akred_lookup_links)
        ? effAkChecks.akred_lookup_links
        : [];
      const inspectorPayload = {
        type: "UPDATE_FLOATING_INSPECTOR",
        applicantKey: cleanKey,
        ...(effApplicantNama ? { applicantNama: effApplicantNama } : {}),
        ...(effApplicantTglLahir ? { applicantTglLahir: effApplicantTglLahir } : {}),
        ...(effApplicantTglLahirIjazah ? { applicantTglLahirIjazah: effApplicantTglLahirIjazah } : {}),
        ...(effJabatan ? { jabatan: effJabatan } : {}),
        ...(effJenisFormasi ? { jenisFormasi: effJenisFormasi } : {}),
        ...(effLokasiFormasi ? { lokasiFormasi: effLokasiFormasi } : {}),
        ...(effProdi ? { prodi: effProdi } : {}),
        ...(effPerguruanTinggi ? { perguruanTinggi: effPerguruanTinggi } : {}),
        ...(effIpk ? { ipk: effIpk } : {}),
        ...(effIpkOcrFound ? { ipkOcrFound: effIpkOcrFound } : {}),
        ...(effTglLulus ? { tglLulus: effTglLulus } : {}),
        ...(effTglLulusOcr ? { tglLulusOcr: effTglLulusOcr } : {}),
        ...(effTahunLulus ? { tahunLulus: effTahunLulus } : {}),
        ...(effAkredRanges.length > 0 ? { akredRanges: effAkredRanges } : {}),
        ...(effAkredValidity ? { akredValidity: effAkredValidity } : {}),
        ...(effAkredGrades.length > 0 ? { akredGrades: effAkredGrades } : {}),
        ...(effAkredPtnMs ? { akredPtnMs: true } : {}),
        ...(effAkredSourceTag ? { akredSourceTag: effAkredSourceTag } : {}),
        ...(effAkredLookupUsed
          ? {
              akredLookupUsed: true,
              ...(effAkredLookupStatus ? { akredLookupStatus: effAkredLookupStatus } : {}),
              ...(effAkredLookupMs ? { akredLookupMs: true } : {}),
              ...(effAkredLookupSource ? { akredLookupSource: effAkredLookupSource } : {}),
              ...(effAkredLookupKodePt ? { akredLookupKodePt: effAkredLookupKodePt } : {}),
              ...(effAkredLookupMatchedPt ? { akredLookupMatchedPt: effAkredLookupMatchedPt } : {}),
              ...(effAkredLookupMatchedProdi ? { akredLookupMatchedProdi: effAkredLookupMatchedProdi } : {}),
              ...(effAkredLookupPtRows.length > 0 ? { akredLookupPtRows: effAkredLookupPtRows } : {}),
              ...(effAkredLookupProdiRows.length > 0 ? { akredLookupProdiRows: effAkredLookupProdiRows } : {}),
              ...(effAkredLookupLinks.length > 0 ? { akredLookupLinks: effAkredLookupLinks } : {}),
            }
          : {}),
        ...(isAkredCheckAttempted ? { akredChecked: true } : {}),
        ...(hasProdiOcrInfo ? { prodiOcrFound: effProdiOcrFound, prodiOcrChecked: true } : {}),
        jenjang,
        formasi: effFormasi,
        mode: mode === "merge_source" ? "merge_source" : "replace",
        ...(biodataFindings ? { biodataFindings } : {}),
        ...(Object.keys(inspectorDocs).length > 0 ? { docs: inspectorDocs } : {}),
        ...(Array.isArray(RULES?.tms_templates) && RULES.tms_templates.length > 0
          ? { tmsTemplates: RULES.tms_templates }
          : {}),
      };
      await chrome.tabs.sendMessage(targetTabId, inspectorPayload).catch(() => {});
    }
  } catch {
    // ignore if tab unavailable
  }
}

async function pushAgeGuardContextToTab(
  tabId,
  { applicantKey = "", jenjang = "", usiaChecks = [], ocrKtpDob = "", ocrTranskripDob = "" } = {}
) {
  try {
    let targetTabId = tabId;
    if (!targetTabId && chrome?.tabs?.query) {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id || !/\/detail(?:[/?#]|$)/i.test(tab.url || "")) return;
      targetTabId = tab.id;
    }
    if (!targetTabId || !chrome?.tabs?.sendMessage) return;
    const list = Array.isArray(usiaChecks) ? usiaChecks : [];
    const hasUsiaTms = list.some((u) => u && u.severity === "TMS");
    const hasOcrUsiaWarn = list.some(
      (u) => u && u.severity === "WARN" && /melampaui\s+batas\s+usia/i.test(`${u.title || ""} ${u.detail || ""}`)
    );
    await chrome.tabs
      .sendMessage(targetTabId, {
        type: "SET_PAGE_AGE_GUARD_CONTEXT",
        applicantKey,
        jenjang,
        hasUsiaTms,
        hasOcrUsiaWarn,
        ocrKtpDob,
        ocrTranskripDob,
      })
      .catch(() => {});
  } catch {
    // ignore if tab unavailable
  }
}

const tabResultsCache = new Map();
let isSltaOcrTabClosedHook = null;
function isSltaOcrTabClosed(tabId) {
  return typeof isSltaOcrTabClosedHook === "function" ? Boolean(isSltaOcrTabClosedHook(tabId)) : false;
}
const tabPool = new Map();
let currentActiveTabId = null;
let sidepanelWindowId = null;

function rememberActiveTabContext(tab) {
  if (!tab) return;
  if (tab.id) currentActiveTabId = tab.id;
  if (tab.windowId !== undefined && tab.windowId !== null) {
    sidepanelWindowId = tab.windowId;
  }
}

function replaceChildNodes(el, nodes = []) {
  if (!el) return;
  const list = Array.isArray(nodes) ? nodes.filter(Boolean) : [];
  if (typeof el.replaceChildren === "function") {
    el.replaceChildren(...list);
    return;
  }
  el.innerHTML = "";
  if (Array.isArray(el.children)) el.children.length = 0;
  if (Array.isArray(el.childNodes)) el.childNodes.length = 0;
  for (const node of list) {
    if (typeof el.appendChild === "function") el.appendChild(node);
  }
}

function hydrateSidePanelFromTabCache(tabId) {
  const entry = tabResultsCache.get(tabId);
  if (!entry || entry.stage !== "ready") return false;
  currentActiveTabId = tabId;

  CURRENT_SSCASN_IDENTITY = {
    nik: entry.identity?.nik || entry.nik || "",
    nama: entry.identity?.nama || "",
    tempat_lahir: entry.identity?.tempat_lahir || "",
    tgl_lahir: entry.identity?.tgl_lahir || "",
    tempat_lahir_ijazah: entry.identity?.tempat_lahir_ijazah || "",
    tgl_lahir_ijazah: entry.identity?.tgl_lahir_ijazah || "",
  };
  CURRENT_APPLICANT_META = {
    no_register: entry.meta?.no_register || entry.noRegister || "",
    tgl_lulus: entry.meta?.tgl_lulus || "",
    tahun_lulus: entry.meta?.tahun_lulus || "",
    ipk: entry.meta?.ipk || "",
    prodi: entry.meta?.prodi || "",
    jabatan: entry.meta?.jabatan || "",
    jenis_formasi: entry.meta?.jenis_formasi || "",
    lokasi_formasi: entry.meta?.lokasi_formasi || "",
    perguruan_tinggi: entry.meta?.perguruan_tinggi || "",
    meterai_info: entry.meta?.meterai_info || "",
    koreksi_info: entry.meta?.koreksi_info
      ? { ...entry.meta.koreksi_info }
      : {
          is_koreksi: false,
          alasan_verif_sebelumnya: "",
          alasan_supervisi: "",
          is_koreksi_akreditasi: false,
        },
    doc_valid_status: entry.meta?.doc_valid_status
      ? { ...entry.meta.doc_valid_status }
      : {
          ktp_valid: null,
          transkrip_valid: null,
          surat_lamaran_valid: null,
        },
  };
  DETECTED_PAGE_DOCS = Array.isArray(entry.detectedDocs) ? entry.detectedDocs.slice() : [];

  const snap = entry.formSnapshot || {};
  if ($("inFormasi")) $("inFormasi").value = snap.formasi || "Umum";
  if ($("inJenjang")) $("inJenjang").value = snap.jenjang || "SLTA";
  if ($("inJabatan")) $("inJabatan").value = snap.jabatan || "";
  if ($("inProdi")) $("inProdi").value = snap.prodi || "";
  if ($("inTglKtp")) $("inTglKtp").value = snap.tglKtp || "";
  if ($("inTglIjazah")) $("inTglIjazah").value = snap.tglIjazah || "";
  if ($("inIpk")) $("inIpk").value = snap.ipk || "";
  if ($("inTglLulus")) $("inTglLulus").value = snap.tglLulus || "";
  if ($("inYoutube")) $("inYoutube").value = snap.youtube || "";
  updateFormVisibility();

  renderDetectedPageDocs();
  if ($("pageStatus")) {
    $("pageStatus").textContent = entry.pageStatusText || "";
  }

  replaceChildNodes($("sltaQuickResults"), entry.quickResultNodes || []);
  replaceChildNodes($("verifResults"), entry.verifResultNodes || []);
  replaceChildNodes($("formasiChecklist"), entry.checklistNodes || []);
  return true;
}

function resetActiveSidePanelResults(statusText = "") {
  replaceChildNodes($("sltaQuickResults"), []);
  replaceChildNodes($("verifResults"), []);
  replaceChildNodes($("formasiChecklist"), []);
  DETECTED_PAGE_DOCS = [];
  CURRENT_SSCASN_IDENTITY = {
    nik: "",
    nama: "",
    tempat_lahir: "",
    tgl_lahir: "",
    tempat_lahir_ijazah: "",
    tgl_lahir_ijazah: "",
  };
  CURRENT_APPLICANT_META = {
    no_register: "",
    tgl_lulus: "",
    tahun_lulus: "",
    ipk: "",
    prodi: "",
    jabatan: "",
    jenis_formasi: "",
    lokasi_formasi: "",
    perguruan_tinggi: "",
    meterai_info: "",
    koreksi_info: {
      is_koreksi: false,
      alasan_verif_sebelumnya: "",
      alasan_supervisi: "",
      is_koreksi_akreditasi: false,
    },
    doc_valid_status: {
      transkrip_valid: null,
      surat_lamaran_valid: null,
    },
  };
  ["inProdi", "inTglKtp", "inTglIjazah", "inIpk", "inTglLulus", "inYoutube"].forEach((id) => {
    if ($(id)) $(id).value = "";
  });
  if ($("inFormasi")) $("inFormasi").value = "Umum";
  if ($("inJabatan")) $("inJabatan").value = "";
  updateFormVisibility();
  renderDetectedPageDocs();
  if ($("pageStatus") && typeof statusText === "string") {
    $("pageStatus").textContent = statusText;
  }
}

function runVerification(opts = {}) {
  if (!RULES) return;
  const targetCtx = opts?.targetCtx || null;
  if (!targetCtx) {
    updateFormVisibility();
  }

  const snap = targetCtx?.formSnapshot || null;
  const formasi = snap ? snap.formasi || "Umum" : $("inFormasi").value;
  const jenjang = snap ? snap.jenjang || "S-1" : $("inJenjang").value;
  const jabatan = snap ? snap.jabatan || "" : $("inJabatan").value;
  const prodi = snap ? snap.prodi || "" : $("inProdi").value;
  const tglKtp = snap ? snap.tglKtp || "" : $("inTglKtp").value;
  const tglIjazah = snap ? snap.tglIjazah || "" : $("inTglIjazah").value;
  const ipk = snap ? snap.ipk || "" : $("inIpk").value;
  const tglLulus = snap ? snap.tglLulus || "" : $("inTglLulus").value;

  const usiaChecks = window.VerdokRulesEngine.checkUsia(tglKtp, tglIjazah, jenjang, RULES);
  const prodiCheck = window.VerdokRulesEngine.checkProdi(jabatan, prodi, jenjang, RULES);
  const ipkCheck = window.VerdokRulesEngine.checkIpk(ipk, jenjang);
  const findings = [];
  findings.push(...usiaChecks);
  findings.push(prodiCheck);
  findings.push(ipkCheck);

  const cumCheck = window.VerdokRulesEngine.checkCumLaudeDate(tglLulus, formasi);
  if (cumCheck) findings.push(cumCheck);

  if (!opts?.skipGuardSync) {
    const applicantKey = targetCtx
      ? targetCtx.identity?.nik || targetCtx.meta?.no_register || ""
      : CURRENT_SSCASN_IDENTITY?.nik || CURRENT_APPLICANT_META?.no_register || "";
    const applicantNama = targetCtx
      ? targetCtx.identity?.nama || ""
      : CURRENT_SSCASN_IDENTITY?.nama || "";
    const applicantTglLahir =
      tglKtp || (targetCtx ? targetCtx.identity?.tgl_lahir : CURRENT_SSCASN_IDENTITY?.tgl_lahir) || "";
    const applicantTglLahirIjazah =
      tglIjazah || (targetCtx ? targetCtx.identity?.tgl_lahir_ijazah : CURRENT_SSCASN_IDENTITY?.tgl_lahir_ijazah) || "";
    void pushTmsGuardContextToTab(opts?.tabId || null, {
      applicantKey,
      applicantNama,
      applicantTglLahir,
      applicantTglLahirIjazah,
      jabatan,
      jenjang,
      formasi,
      jenisFormasi: (targetCtx ? targetCtx.meta?.jenis_formasi : CURRENT_APPLICANT_META?.jenis_formasi) || "",
      lokasiFormasi: (targetCtx ? targetCtx.meta?.lokasi_formasi : CURRENT_APPLICANT_META?.lokasi_formasi) || "",
      prodi,
      perguruanTinggi: (targetCtx ? targetCtx.meta?.perguruan_tinggi : CURRENT_APPLICANT_META?.perguruan_tinggi) || "",
      ipk,
      tglLulus,
      tahunLulus:
        (targetCtx ? targetCtx.meta?.tahun_lulus : CURRENT_APPLICANT_META?.tahun_lulus) ||
        (tglLulus ? tglLulus.slice(0, 4) : ""),
      mode: "merge_source",
      source: "biodata",
      usiaChecks,
      prodiCheck,
      ipkCheck,
      cumCheck,
    });
  }

  const verifNodes = findings.map((f) => renderFindingCard(f));

  // Render checklist
  const items = RULES.formasi_checklist[formasi] || RULES.formasi_checklist["Umum"] || [];
  const checklistNodes = items.map((txt) => {
    const li = document.createElement("li");
    const cb = document.createElement("input");
    cb.type = "checkbox";
    const span = document.createElement("span");
    span.textContent = txt;
    li.appendChild(cb);
    li.appendChild(span);
    return li;
  });

  if (targetCtx) {
    targetCtx.verifResultNodes = verifNodes;
    targetCtx.checklistNodes = checklistNodes;
  }
  if (!targetCtx || opts?.syncActivePanel) {
    replaceChildNodes($("verifResults"), verifNodes);
    replaceChildNodes($("formasiChecklist"), checklistNodes);
  }
}

async function refreshExcelStatus() {
  try {
    const resp = await fetch(`${OCR_SERVER}/pelamar/status`, { signal: AbortSignal.timeout(2500) });
    if (!resp.ok) return;
    const m = await resp.json();
    if (m.loaded) {
      $("excelCountBadge").textContent = `${m.umum} Umum • ${m.khusus} Khusus`;
      $("excelMetaText").textContent = `Sumber: ${m.source_file} (${m.updated_at})`;
    } else {
      $("excelCountBadge").textContent = "Belum dimuat";
    }
  } catch {
    // offline
  }
}

async function notifyDashboardRefresh() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) return;
    await chrome.tabs.sendMessage(tab.id, {
      type: "REFRESH_DASHBOARD_BADGES",
      hideKhusus: $("chkHideKhusus").checked,
    });
  } catch {
    // tab may not be on SSCASN
  }
}

async function triggerSyncStb() {
  const btn = $("btnSyncStb");
  btn.disabled = true;
  $("excelMetaText").textContent = "Login SSO via kredensial STB & menarik Excel terbaru (10–30 dtk)...";
  try {
    const resp = await fetch(`${OCR_SERVER}/pelamar/sync-stb`, { method: "POST" });
    const data = await resp.json().catch(() => ({}));
    if (resp.ok && data.ok) {
      showToast(`Berhasil muat ${data.meta.total} pelamar terbaru!`);
      await refreshExcelStatus();
      await notifyDashboardRefresh();
    } else {
      const msg = data.error || data.detail || `HTTP ${resp.status}`;
      $("excelMetaText").textContent = `Gagal tarik STB: ${msg}`;
    }
  } catch (err) {
    $("excelMetaText").textContent = `Local server belum jalan (${err.message}). Jalankan ./start.sh`;
  } finally {
    btn.disabled = false;
  }
}

async function triggerLoadLocal() {
  const btn = $("btnLoadLocal");
  btn.disabled = true;
  $("excelMetaText").textContent = "Membaca file export-data_pelamar*.xlsx terbaru di Downloads...";
  try {
    const resp = await fetch(`${OCR_SERVER}/pelamar/load-latest-local`, { method: "POST" });
    const data = await resp.json().catch(() => ({}));
    if (resp.ok && data.ok) {
      showToast(`Berhasil muat ${data.meta.total} pelamar!`);
      await refreshExcelStatus();
      await notifyDashboardRefresh();
    } else {
      const msg = data.error || data.detail || `HTTP ${resp.status}`;
      $("excelMetaText").textContent = `Gagal: ${msg}`;
    }
  } catch (err) {
    $("excelMetaText").textContent = `Local server belum jalan (${err.message}). Jalankan ./start.sh`;
  } finally {
    btn.disabled = false;
  }
}

async function triggerUploadExcel(file) {
  $("excelMetaText").textContent = `Memproses "${file.name}"...`;
  const fd = new FormData();
  fd.append("file", file);
  try {
    const resp = await fetch(`${OCR_SERVER}/pelamar/upload-excel`, { method: "POST", body: fd });
    const data = await resp.json().catch(() => ({}));
    if (resp.ok && data.ok) {
      showToast(`Berhasil muat ${data.meta.total} pelamar!`);
      await refreshExcelStatus();
      await notifyDashboardRefresh();
    } else {
      const msg = data.error || data.detail || `HTTP ${resp.status}`;
      $("excelMetaText").textContent = `Gagal: ${msg}`;
    }
  } catch (err) {
    $("excelMetaText").textContent = `Local server belum jalan (${err.message}). Jalankan ./start.sh`;
  }
}

function mapJenisFormasi(raw) {
  const up = (raw || "").toUpperCase();
  if (up.includes("LULUSAN TERBAIK") || up.includes("CUM LAUDE")) return "Cum Laude";
  if (up.includes("DISABILITAS")) return "Disabilitas";
  if (up.includes("PAPUA") || up.includes("OAP")) return "OAP";
  return "Umum";
}

function inferJenjang(pendidikan, jabatan = "") {
  const s = (pendidikan || "").toUpperCase();
  if (/\bS-?2\b|MAGISTER/.test(s)) return "S-2";
  if (/\bD-?IV\b|\bD4\b|DIPLOMA\s*(?:IV|4)/.test(s)) return "D-IV";
  if (/\bD-?III\b|\bD3\b|DIPLOMA\s*(?:III|3)/.test(s)) return "D-III";
  if (
    /\bSMA\b|\bSMK\b|\bSTM\b|\bSMU\b|\bMA\b|\bMAK\b|MADRASAH\s+ALIYAH|SEKOLAH\s+(?:MENENGAH|LANJUTAN)|\bPAKET\s*C\b|\bSLTA\b/.test(
      s
    )
  ) {
    return "SLTA";
  }
  const j = String(jabatan || "");
  if (/pengadministrasi\s+perkantoran/i.test(j)) return "SLTA";
  if (/pengolah\s+data\s+dan\s+informasi/i.test(j)) return "D-III";
  return "S-1";
}

async function readFromActiveTab(prefetchedData = null, opts = {}) {
  const targetCtx = opts?.targetCtx || null;
  const syncActivePanel = !targetCtx || Boolean(opts?.syncActivePanel);
  const statusEl = syncActivePanel ? $("pageStatus") : null;
  if (statusEl) statusEl.textContent = "Membaca halaman aktif...";
  try {
    let targetTabId = opts?.tabId || null;
    let d = prefetchedData && Array.isArray(prefetchedData.docs) ? prefetchedData : null;
    if (!d) {
      if (!targetTabId) {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab?.id) {
          if (statusEl) statusEl.textContent = "Tidak ada tab aktif.";
          if (targetCtx) {
            targetCtx.errorText = "Tidak ada tab aktif.";
            targetCtx.pageStatusText = "Tidak ada tab aktif.";
          }
          return { ok: false, error: "Tidak ada tab aktif." };
        }
        if (syncActivePanel) {
          rememberActiveTabContext(tab);
        }
        targetTabId = tab.id;
      }
      let resp;
      try {
        resp = await chrome.tabs.sendMessage(targetTabId, { type: "EXTRACT_SSCASN_DATA" });
      } catch {
        await chrome.scripting.executeScript({ target: { tabId: targetTabId }, files: ["content.js"] });
        resp = await chrome.tabs.sendMessage(targetTabId, { type: "EXTRACT_SSCASN_DATA" });
      }

      if (!resp?.ok) {
        const failMsg = `Gagal membaca halaman: ${resp?.error || "tidak diketahui"}`;
        if (statusEl) statusEl.textContent = failMsg;
        if (targetCtx) {
          targetCtx.errorText = failMsg;
          targetCtx.pageStatusText = failMsg;
        }
        return { ok: false, error: resp?.error || "tidak diketahui" };
      }
      d = resp.data;
    }

    const identity = {
      nik: d.nik || "",
      nama: d.nama || "",
      tempat_lahir: d.tempat_lahir_ktp || d.tempat_lahir_ijazah || "",
      tgl_lahir: d.tgl_lahir_ktp || "",
      tempat_lahir_ijazah: d.tempat_lahir_ijazah || "",
      tgl_lahir_ijazah: d.tgl_lahir_ijazah || "",
    };
    const matchJabRule = (rawJab) => {
      if (!rawJab || !RULES) return null;
      if (window.VerdokRulesEngine?.findJabatanRule) {
        return window.VerdokRulesEngine.findJabatanRule(RULES, rawJab);
      }
      return RULES.jabatan.find((j) => j.jabatan.toLowerCase() === String(rawJab).toLowerCase()) || null;
    };

    const meta = {
      no_register: d.no_register || "",
      tgl_lulus: d.tgl_ijazah_doc || "",
      tahun_lulus: d.tahun_lulus || (d.tgl_ijazah_doc ? d.tgl_ijazah_doc.slice(0, 4) : ""),
      ipk: d.ipk || "",
      prodi: d.prodi || "",
      jabatan: d.jabatan || "",
      jenis_formasi: d.jenis_formasi || d.formasi || "",
      lokasi_formasi: d.lokasi_formasi || "",
      perguruan_tinggi: d.perguruan_tinggi || "",
      meterai_info: d.meterai_info || "",
      koreksi_info: d.koreksi_info || {
        is_koreksi: false,
        alasan_verif_sebelumnya: "",
        alasan_supervisi: "",
        is_koreksi_akreditasi: false,
      },
      doc_valid_status: d.doc_valid_status || {
        transkrip_valid: null,
        surat_lamaran_valid: null,
      },
    };

    const formSnapshot = {
      formasi: d.formasi || "Umum",
      prodi: d.prodi || "",
      jenjang: d.prodi || d.jabatan ? inferJenjang(d.prodi, d.jabatan) : "S-1",
      jabatan: "",
      tglLulus: d.tgl_ijazah_doc || "",
      tglKtp: d.tgl_lahir_ktp || "",
      tglIjazah: d.tgl_lahir_ijazah || "",
      ipk: d.ipk || "",
      youtube: d.video_url || "",
    };
    if (d.jabatan && RULES) {
      const matchedJab = matchJabRule(d.jabatan);
      if (matchedJab) {
        formSnapshot.jabatan = matchedJab.jabatan;
        meta.jabatan = matchedJab.jabatan;
      }
    }

    // Enrich with Excel record if available
    let enrichedNote = "";
    if (d.nik || d.no_register) {
      try {
        const lk = await fetch(`${OCR_SERVER}/pelamar/lookup`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            niks: d.nik ? [d.nik] : [],
            no_registers: d.no_register ? [d.no_register] : [],
          }),
          signal: AbortSignal.timeout(2000),
        });
        if (lk.ok) {
          const lkData = await lk.json();
          const rec = lkData.results?.[d.nik] || lkData.results?.[d.no_register];
          if (rec) {
            formSnapshot.formasi = mapJenisFormasi(rec.jenis_formasi);
            if (rec.jenis_formasi) {
              meta.jenis_formasi = rec.jenis_formasi;
            }
            if (rec.lokasi_formasi) {
              meta.lokasi_formasi = rec.lokasi_formasi;
            }
            if (rec.pendidikan || rec.jabatan) {
              if (rec.pendidikan) {
                formSnapshot.prodi = rec.pendidikan;
                meta.prodi = rec.pendidikan;
              }
              formSnapshot.jenjang = inferJenjang(rec.pendidikan, rec.jabatan || d.jabatan);
            }
            if (rec.ipk) {
              formSnapshot.ipk = rec.ipk;
              meta.ipk = rec.ipk;
            }
            if (rec.tgl_lahir_ktp) formSnapshot.tglKtp = rec.tgl_lahir_ktp;
            if (rec.tgl_lahir_ijazah) formSnapshot.tglIjazah = rec.tgl_lahir_ijazah;
            if (rec.tgl_ijazah) {
              formSnapshot.tglLulus = rec.tgl_ijazah;
              meta.tgl_lulus = rec.tgl_ijazah;
            }
            if (rec.tahun_lulus) {
              meta.tahun_lulus = String(rec.tahun_lulus);
            } else if (rec.tgl_ijazah) {
              meta.tahun_lulus = rec.tgl_ijazah.slice(0, 4);
            }
            if (rec.nik) identity.nik = rec.nik;
            if (rec.nama_ktp) identity.nama = rec.nama_ktp;
            if (rec.tempat_lahir_ktp && !identity.tempat_lahir) {
              identity.tempat_lahir = rec.tempat_lahir_ktp;
            }
            if (rec.tempat_lahir_ijazah && !identity.tempat_lahir_ijazah) {
              identity.tempat_lahir_ijazah = rec.tempat_lahir_ijazah;
            }
            if (rec.tgl_lahir_ktp) identity.tgl_lahir = rec.tgl_lahir_ktp;
            if (rec.tgl_lahir_ijazah) identity.tgl_lahir_ijazah = rec.tgl_lahir_ijazah;
            if (rec.link_disabilitas && rec.link_disabilitas !== "-") formSnapshot.youtube = rec.link_disabilitas;
            if (rec.jabatan && RULES) {
              const matchedJab = matchJabRule(rec.jabatan);
              if (matchedJab) {
                formSnapshot.jabatan = matchedJab.jabatan;
                meta.jabatan = matchedJab.jabatan;
              }
            }
            enrichedNote = ` • Excel: ${rec.jenis_formasi}`;
          }
        }
      } catch {
        // ignore if server offline
      }
    }

    if (!formSnapshot.jabatan && d.raw_snippet && RULES) {
      const lower = d.raw_snippet.toLowerCase();
      const matchedJab = RULES.jabatan.find((j) => {
        const jl = j.jabatan.toLowerCase();
        if (lower.includes(jl)) return true;
        if (/spbe/i.test(jl) && /penata\s+kelola\s+informatika\s+spbe/i.test(lower)) return true;
        return false;
      });
      if (matchedJab) {
        formSnapshot.jabatan = matchedJab.jabatan;
        meta.jabatan = matchedJab.jabatan;
      }
    }

    const detectedDocs = d.docs || [];
    const meteraiNote = d.meterai_info ? ` • ${d.meterai_info}` : "";
    const pageStatusText = `Berhasil baca halaman (${d.nik ? "NIK " + d.nik : d.no_register ? "#" + d.no_register : "OK"}, ${detectedDocs.length} dokumen${enrichedNote}${meteraiNote}).`;

    if (targetCtx) {
      targetCtx.tabId = targetTabId;
      targetCtx.identity = identity;
      targetCtx.meta = meta;
      targetCtx.formSnapshot = formSnapshot;
      targetCtx.detectedDocs = detectedDocs;
      targetCtx.pageStatusText = pageStatusText;
    }

    if (syncActivePanel) {
      CURRENT_SSCASN_IDENTITY = identity;
      CURRENT_APPLICANT_META = meta;
      DETECTED_PAGE_DOCS = detectedDocs;
      $("inFormasi").value = formSnapshot.formasi;
      $("inProdi").value = formSnapshot.prodi;
      $("inJenjang").value = formSnapshot.jenjang;
      $("inJabatan").value = formSnapshot.jabatan;
      $("inTglLulus").value = formSnapshot.tglLulus;
      $("inTglKtp").value = formSnapshot.tglKtp;
      $("inTglIjazah").value = formSnapshot.tglIjazah;
      $("inIpk").value = formSnapshot.ipk;
      $("inYoutube").value = formSnapshot.youtube;
      renderDetectedPageDocs();
      if (statusEl) statusEl.textContent = pageStatusText;
      if (!opts?.tabId && targetTabId) {
        currentActiveTabId = targetTabId;
      }
    }

    runVerification({
      skipGuardSync: Boolean(opts?.skipGuardSync),
      tabId: targetTabId,
      targetCtx: targetCtx || undefined,
      syncActivePanel,
    });
    return {
      ok: true,
      tabId: targetTabId,
      identity,
      meta,
      formSnapshot,
      detectedDocs,
      pageStatusText,
    };
  } catch (err) {
    const errMsg = `Tidak bisa membaca tab ini (${err.message}). Kamu tetap bisa isi manual atau drop PDF di Tab 2.`;
    if (statusEl) statusEl.textContent = errMsg;
    if (targetCtx) {
      targetCtx.errorText = errMsg;
      targetCtx.pageStatusText = errMsg;
    }
    return { ok: false, error: err.message };
  }
}

function renderDetectedPageDocs() {
  const sec = $("pageDocsSection");
  const list = $("pageDocsList");
  if (!sec || !list) return;
  list.innerHTML = "";
  if (!DETECTED_PAGE_DOCS.length) {
    sec.classList.add("hidden");
    return;
  }
  sec.classList.remove("hidden");
  DETECTED_PAGE_DOCS.forEach((doc) => {
    const row = document.createElement("div");
    row.className = "doc-row";
    const span = document.createElement("span");
    span.textContent = `[${String(doc.kind || doc.docType || "doc").toUpperCase()}] ${doc.label}`;
    span.title = doc.url;
    const btn = document.createElement("button");
    btn.className = "btn btn-secondary";
    btn.textContent = "Scan OCR";
    btn.addEventListener("click", () => scanPageDoc(doc));
    row.appendChild(span);
    row.appendChild(btn);
    list.appendChild(row);
  });
}

async function scanPageDoc(doc) {
  if (doc.docType) {
    $("ocrDocType").value =
      doc.docType === "transkrip" && $("inJenjang").value === "SLTA" ? "transkrip_slta" : doc.docType;
  }
  $("ocrStatus").textContent =
    doc.mode === "modal_button"
      ? `Membuka preview "${doc.label}" di SSCASN & mengambil PDF...`
      : `Mengambil "${doc.label}" dari tab aktif...`;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    let docUrl = doc.url;
    if (doc.docType === "ktp") {
      const expandResp = await chrome.tabs
        .sendMessage(tab.id, { type: "EXPAND_KTP_SECTION", waitForImg: !docUrl })
        .catch(() => null);
      if (!docUrl && expandResp?.ktpImgUrl) docUrl = expandResp.ktpImgUrl;
    }
    const msg =
      doc.mode === "modal_button"
        ? { type: "OPEN_AND_FETCH_DOC_BUTTON", buttonText: doc.buttonText }
        : { type: "FETCH_DOC_BLOB", url: docUrl };
    const blobResp = await chrome.tabs.sendMessage(tab.id, msg);
    if (!blobResp?.ok) throw new Error(blobResp?.error || "Gagal mengambil file dari tab");

    const ext = blobResp.contentType.includes("pdf") ? "pdf" : blobResp.contentType.includes("jpeg") ? "jpg" : "png";
    const file = await base64ToFile(blobResp.base64, blobResp.contentType, `sscasn_${doc.docType || "doc"}.${ext}`);
    await sendFileToOcr(file, {
      fromSscasnDoc: doc,
      tabId: tab.id,
      sourceUrl: blobResp.sourceUrl || docUrl || "",
    });
  } catch (err) {
    $("ocrStatus").textContent = `Gagal ambil dokumen langsung (${err.message}). Unduh file lalu drop di kotak di atas.`;
  }
}

const INLINE_AKRED_QUALIFIED_LABEL_SRC =
  "(?:(?:status|peringkat|hasil|keterangan)\\s+)?(?:ter[\\s\\-]*akred[il1]tas[il1]?|akred[il1]tas[il1]?|" +
  "accreditation(?:\\s+(?:status|grade|rank))?)(?:\\s+(?:institusi(?:\\s+perguruan\\s+tinggi)?|perguruan\\s+tinggi|pt|program\\s+studi|prodi))?";
const INLINE_AKRED_DOC_REF_LABEL_SRC =
  "(?:sk|no\\.?|nomor|keputusan|sertifikat|surat\\s+keterangan)\\s+akred[il1]tas[il1]?";
const INLINE_AKRED_INPROGRESS_SRC =
  "(?:(?:masih|sedang|dalam|menunggu)\\s+proses|(?:on|in)[\\s\\-]*process|in[\\s\\-]*progress|pending)";
const INLINE_AKRED_NEGATION_RE = new RegExp(
  `\\b(?:tidak|belum|bukan|non[\\s\\-]*)\\s*(?:ter[\\s\\-]*akred[il1]tas[il1]?|akred[il1]tas[il1]?)\\b|` +
    `\\b(?:not|non[\\s\\-]*)?\\s*\\bunaccredited\\b|\\b(?:not(?:\\s+yet)?|non[\\s\\-]*)\\s*accredited\\b|` +
    `\\b(?:${INLINE_AKRED_QUALIFIED_LABEL_SRC}|${INLINE_AKRED_DOC_REF_LABEL_SRC})\\s*[:=\\-–—]+\\s*(?:tidak|belum|bukan|non|none|null|nil|n\\/?a|kosong|${INLINE_AKRED_INPROGRESS_SRC})\\b|` +
    `\\b(?:${INLINE_AKRED_QUALIFIED_LABEL_SRC}|${INLINE_AKRED_DOC_REF_LABEL_SRC})\\s+${INLINE_AKRED_INPROGRESS_SRC}\\b|` +
    `\\b(?:${INLINE_AKRED_QUALIFIED_LABEL_SRC}|${INLINE_AKRED_DOC_REF_LABEL_SRC})\\s*[:=]\\s*[\\-–—]+\\s*(?:$|\\()`,
  "i"
);
const INLINE_AKRED_HEADER_ONLY_RE = new RegExp(
  `\\b(?:${INLINE_AKRED_QUALIFIED_LABEL_SRC}|${INLINE_AKRED_DOC_REF_LABEL_SRC}(?:\\s+(?:institusi(?:\\s+perguruan\\s+tinggi)?|perguruan\\s+tinggi|pt|program\\s+studi|prodi))?)\\s*[:=\\-–—]?\\s*$`,
  "i"
);
const INLINE_AKRED_LAM_SRC =
  "lam[\\s\\-]*(?:ptkes|ptip|pt\\b|dik|emba|infokom|teknik|sama|sppak|hukum|desain|komunikasi)\\b";
const INLINE_AKRED_VAL_AFTER_SEP_SRC =
  `(?:[\"'“”‘’(]?\\s*(?:unggul|baik(?:\\s+sekali)?|sangat\\s+baik|[abc])\\b|` +
  `\\d|ter[\\s\\-]*akred[il1]tas[il1]?|accredited\\b|` +
  `sk\\b|no\\.?|nomor\\b|peringkat\\b|status\\b|sertifikat\\b|` +
  `ban[\\s\\-]*pt\\b|${INLINE_AKRED_LAM_SRC})`;
const INLINE_AKRED_VAL_NO_SEP_SRC =
  `(?:[\"'“”‘’(]?\\s*(?:unggul|baik(?:\\s+sekali)?|sangat\\s+baik|[abc])[\"'“”‘’)]?(?:\\s|$|[.,;:/(-])|` +
  `ter[\\s\\-]*akred[il1]tas[il1]?|accredited\\b|` +
  `sk\\b|no\\.?|nomor\\b|` +
  `ban[\\s\\-]*pt\\b|${INLINE_AKRED_LAM_SRC})`;
const INLINE_AKRED_MS_STRONG_RE = new RegExp(
  `\\bter[\\s\\-]*akred[il1]tas[il1]?\\b|` +
    `\\baccredited\\b|` +
    `\\baccreditation(?:\\s+(?:status|grade|rank))?\\s*(?:[:=\\-–—]\\s*(?:[\"'“”‘’(]?\\s*(?:unggul|baik(?:\\s+sekali)?|sangat\\s+baik|excellent|very\\s+good|good|[abc])\\b|\\d|accredited\\b|ter[\\s\\-]*akred|ban[\\s\\-]*pt\\b|lam[\\s\\-]*\\w+\\b|sk\\b|no\\.?|nomor\\b)|by\\s+(?:ban[\\s\\-]*pt|lam[\\s\\-]*\\w+)\\b)|` +
    `\\baccreditation\\s+(?:status|grade|rank)\\s+[\"'“”‘’(]?(?:excellent|very\\s+good|good|unggul|baik(?:\\s+sekali)?|sangat\\s+baik|[abc])\\b|` +
    `\\bakred[il1]tas[il1]?\\s*[:=\\-–—]?\\s*(?:ban[\\s\\-]*pt\\b|${INLINE_AKRED_LAM_SRC})|` +
    `\\b${INLINE_AKRED_DOC_REF_LABEL_SRC}(?:\\s+(?:institusi(?:\\s+perguruan\\s+tinggi)?|perguruan\\s+tinggi|pt|program\\s+studi|prodi))?\\s*(?:[:=\\-–—]\\s*${INLINE_AKRED_VAL_AFTER_SEP_SRC}|\\s+${INLINE_AKRED_VAL_NO_SEP_SRC})|` +
    `\\b(?:(?:status|peringkat)\\s+)?akred[il1]tas[il1]?(?:\\s+(?:institusi(?:\\s+perguruan\\s+tinggi)?|perguruan\\s+tinggi|pt|program\\s+studi|prodi))?\\s*(?:[:=\\-–—]\\s*${INLINE_AKRED_VAL_AFTER_SEP_SRC}|\\s+${INLINE_AKRED_VAL_NO_SEP_SRC})|` +
    `\\b(?:(?:status|peringkat)\\s+)?akred[il1]tas[il1]?\\s+(?:program\\s+studi|prodi)\\s+(?!ipk\\b|gpa\\b|cgpa\\b|sks\\b|nim\\b|npm\\b|nama\\b|t(?:gl|anggal)\\b)[a-z][a-z\\s.&-]{1,40}\\s*[:=\\-–—]\\s*(?:[\"'“”‘’(]?\\s*(?:unggul|baik(?:\\s+sekali)?|sangat\\s+baik|[abc])\\b|ter[\\s\\-]*akred[il1]tas[il1]?|accredited\\b|ban[\\s\\-]*pt\\b|${INLINE_AKRED_LAM_SRC})|` +
    `\\b(?:(?:status|peringkat)\\s+)?akred[il1]tas[il1]?(?:\\s+(?:institusi(?:\\s+perguruan\\s+tinggi)?|perguruan\\s+tinggi|pt|program\\s+studi|prodi))?\\s*[:=\\-–—]?\\s*\\(\\s*(?:unggul|baik(?:\\s+sekali)?|sangat\\s+baik|[abc])\\s*\\)|` +
    `\\b(?:sk|keputusan|no\\.?|nomor)[^\\n]{0,40}(?:ban[\\s\\-]*pt|${INLINE_AKRED_LAM_SRC})`,
  "i"
);
const INLINE_AKRED_GRADE_LINE_RE =
  /\bakred[il1]tas[il1]?\s+["'“”‘’]?(?:unggul|baik(?:\s+sekali)?|sangat\s+baik|[abc])["'“”‘’]?\b/i;
const INLINE_AKRED_LABEL_END_RE = INLINE_AKRED_HEADER_ONLY_RE;
const INLINE_COURSE_ROW_PREFIX_RE = /^\s*\d{1,3}\s*[.)]?\s+/;

function isStrongInlineAkredText(rawText) {
  const unwrapped = String(rawText || "").replace(/(\bter)-\s*\n\s*(akred[il1]tas[il1]?\b)/gi, "$1$2");
  const lines = unwrapped
    .split(/\r?\n/)
    .map((ln) => ln.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    if (INLINE_COURSE_ROW_PREFIX_RE.test(line)) continue;
    if (INLINE_AKRED_NEGATION_RE.test(line)) continue;
    if (
      idx + 1 < lines.length &&
      (/[:=\-–—]\s*$/.test(line) || INLINE_AKRED_HEADER_ONLY_RE.test(line)) &&
      INLINE_AKRED_NEGATION_RE.test(`${line} ${lines[idx + 1]}`)
    ) {
      continue;
    }
    if (INLINE_AKRED_MS_STRONG_RE.test(line)) return true;
    if (INLINE_AKRED_GRADE_LINE_RE.test(line)) return true;
    if (idx + 1 < lines.length && INLINE_AKRED_LABEL_END_RE.test(line)) {
      if (INLINE_COURSE_ROW_PREFIX_RE.test(lines[idx + 1])) continue;
      const joined = `${line} ${lines[idx + 1]}`;
      if (INLINE_AKRED_NEGATION_RE.test(joined)) continue;
      if (INLINE_AKRED_MS_STRONG_RE.test(joined) || INLINE_AKRED_GRADE_LINE_RE.test(joined)) {
        return true;
      }
    }
  }
  return false;
}

function reconcileS1TranskripOcr({ transkripData, jabatan, prodi, prodiCheck, jenjang = "" }) {
  const checks = transkripData?.checks;
  const prodiOcrFound = checks?.prodi_found || "";
  const effJenjang =
    String(jenjang || "").trim().toUpperCase() ||
    (typeof inferJenjang === "function" ? inferJenjang(prodi, jabatan) : "") ||
    "S-1";
  const hasJabRule = Boolean(
    jabatan &&
      RULES &&
      (typeof window.VerdokRulesEngine?.findJabatanRule === "function"
        ? window.VerdokRulesEngine.findJabatanRule(RULES, jabatan)
        : true)
  );
  let prodiOcrCheck =
    prodiOcrFound && hasJabRule
      ? window.VerdokRulesEngine.checkProdi(jabatan, prodiOcrFound, effJenjang, RULES)
      : null;
  const extractJenjangPrefix = (s) => {
    const raw = String(s || "")
      .trim()
      .replace(/^(?:program\s+studi|prodi)\s+/i, "")
      .replace(/^program\s+(?=(?:sarjana|magister|diploma|strata|s-?[12]|d-?(?:iii|iv|3|4))\b)/i, "");
    if (/^sarjana\s+terapan\b/i.test(raw)) return "D-IV";
    if (/^(?:s-?1|strata\s*(?:1|satu)|sarjana)\b/i.test(raw)) return "S-1";
    if (/^(?:s-?2|strata\s*(?:2|dua)|magister)\b/i.test(raw)) return "S-2";
    if (/^(?:d-?iii|d-?3|diploma\s*(?:iii|3|tiga))\b/i.test(raw)) return "D-III";
    if (/^(?:d-?iv|d-?4|diploma\s*(?:iv|4|empat))\b/i.test(raw)) return "D-IV";
    if (/^slta\b/i.test(raw)) return "SLTA";
    return "";
  };
  const ocrExplicitJenjang = extractJenjangPrefix(prodiOcrFound);
  const refExplicitJenjang = extractJenjangPrefix(prodi) || effJenjang;
  const ocrJenjangConflicts = Boolean(
    ocrExplicitJenjang && refExplicitJenjang && ocrExplicitJenjang !== refExplicitJenjang
  );
  const ocrHasExtraParenQualifier = Boolean(/\([^)]+\)/.test(prodiOcrFound) && !/\([^)]+\)/.test(prodi || ""));
  // When OCR server already confirmed prodi_found matches SSCASN prodi via minor OCR typo/spacing tolerance
  // (e.g. "Teknik Infomatika" / "TeknikInformatika" vs "S-1 Teknik Informatika") and checkProdi only fell through
  // to generic unmatched TMS (not Kompulir TMS/Dibahas and not 3p jenjang mismatch), inherit SSCASN prodiCheck
  // so main panel, floating inspector, highlights, and auto-valid stay consistent and free of typo false-positives.
  if (
    checks?.prodi_matches_ref === true &&
    prodiCheck &&
    prodiCheck.severity !== "INFO" &&
    prodiOcrCheck &&
    prodiOcrCheck.severity === "TMS" &&
    !prodiOcrCheck.kompulir_status &&
    prodiOcrCheck.tms_id !== "3p" &&
    !ocrJenjangConflicts &&
    !ocrHasExtraParenQualifier &&
    !checks?.non_s1_jenjang_found
  ) {
    prodiOcrCheck = {
      ...prodiCheck,
      ocr_typo_matched_ref: true,
    };
  }
  const isOfficialPair = (candProdi, refCandidate = prodi) => {
    if (!candProdi || !refCandidate) return false;
    if (typeof window.VerdokRulesEngine?.isOfficialMsEquivalentPair === "function") {
      return window.VerdokRulesEngine.isOfficialMsEquivalentPair(jabatan, candProdi, refCandidate, RULES);
    }
    return Boolean(window.VerdokRulesEngine?.isHukumSynonymPair?.(candProdi, refCandidate));
  };
  const isSameBareProdi = (a, b) => {
    const expand =
      typeof window.VerdokRulesEngine?.expandProdiAbbreviations === "function"
        ? window.VerdokRulesEngine.expandProdiAbbreviations
        : (x) => x;
    const norm = (s) =>
      expand(
        String(s || "")
          .toLowerCase()
          .replace(
            /^(?:s-?1|s-?2|d-?iv|d-?4|d-?iii|d-?3|sarjana(?:\s+terapan)?|diploma\s*(?:iv|iii|4|3)|magister)\s+/i,
            ""
          )
      )
        .replace(/[^a-z0-9]+/g, " ")
        .trim();
    const na = norm(a);
    const nb = norm(b);
    return Boolean(na && nb && na === nb);
  };

  if (checks?.prodi_matches_ref === false && prodiOcrCheck) {
    if (prodiOcrCheck.severity === "MS") {
      checks.prodi_matches_ref = true;
      const officialPair = prodiCheck?.severity === "MS" && isOfficialPair(prodiOcrFound);
      if (Array.isArray(transkripData.findings)) {
        transkripData.findings = transkripData.findings.map((f) => {
          if (!(f && f.severity === "WARN" && /Beda Prodi:/i.test(f.title || ""))) return f;
          if (officialPair) {
            return {
              severity: "MS",
              title: `Prodi di Transkrip Sesuai (${prodiOcrFound} ↔ ${prodi} — Padanan Resmi MS)`,
              detail: `Program Studi "${prodiOcrFound}" pada Transkrip setara MS dengan "${prodi}" (Kompulir Kualdik / Kepdirjendikti 96/2025 & Surat BKN 8625/2026) untuk jabatan ${jabatan}.`,
              tms_id: "",
            };
          }
          const matchedNote = String(prodiOcrCheck.title || "").replace(/^Prodi\s+MS\s*[—-]\s*/i, "").trim();
          const detailBody = String(prodiOcrCheck.detail || "").replace(/\.+$/, "").trim();
          return {
            severity: "MS",
            title: `Prodi Transkrip MS: "${prodiOcrFound}"${matchedNote ? ` (${matchedNote})` : ""}`,
            detail: `Program Studi "${prodiOcrFound}" pada Transkrip memenuhi syarat MS untuk ${jabatan}${detailBody ? ` (${detailBody})` : ""}. Input SSCASN berbeda ("${prodi}") diabaikan karena patokan mengikuti Transkrip asli.`,
            tms_id: "",
          };
        });
      }
    } else if (prodiOcrCheck.severity === "TMS") {
      if (Array.isArray(transkripData.findings)) {
        transkripData.findings = transkripData.findings.map((f) =>
          f && f.severity === "WARN" && /Beda Prodi:/i.test(f.title || "")
            ? {
                severity: "TMS",
                title: `Prodi Transkrip TMS: "${prodiOcrFound}" — ${prodiOcrCheck.title}`,
                detail: `${prodiOcrCheck.detail} (Transkrip: "${prodiOcrFound}" • Input SSCASN: "${prodi}").`,
                tms_id: prodiOcrCheck.tms_id || "3m",
                ocr_prodi_only: true,
              }
            : f
        );
      }
    } else if (prodiOcrCheck.severity === "WARN") {
      if (Array.isArray(transkripData.findings)) {
        transkripData.findings = transkripData.findings.map((f) =>
          f && f.severity === "WARN" && /Beda Prodi:/i.test(f.title || "")
            ? {
                severity: "WARN",
                title: `Prodi Transkrip "${prodiOcrFound}": ${prodiOcrCheck.title}`,
                detail: `${prodiOcrCheck.detail} (Transkrip: "${prodiOcrFound}" • Input SSCASN: "${prodi}").`,
                tms_id: prodiOcrCheck.tms_id || "3m",
                ocr_prodi_only: true,
              }
            : f
        );
      }
    }
  }

  const akredProdiFound = checks?.akred_prodi_found || "";
  const akredMatchesSscasnPair = prodiCheck?.severity === "MS" && isOfficialPair(akredProdiFound);
  const akredMatchesTranscriptMs =
    prodiOcrCheck?.severity === "MS" &&
    (isSameBareProdi(akredProdiFound, prodiOcrFound) || isOfficialPair(akredProdiFound, prodiOcrFound));
  if (
    checks?.akred_prodi_matches_ref === false &&
    akredProdiFound &&
    (!prodiOcrCheck || prodiOcrCheck.severity === "MS") &&
    (akredMatchesSscasnPair || akredMatchesTranscriptMs)
  ) {
    checks.akred_prodi_matches_ref = true;
    if (Array.isArray(transkripData.findings)) {
      transkripData.findings = transkripData.findings.map((f) =>
        f && f.severity === "WARN" && /Prodi pada Akreditasi Berbeda/i.test(f.title || "")
          ? akredMatchesSscasnPair
            ? {
                severity: "MS",
                title: `Prodi pada Akreditasi Sesuai (${akredProdiFound} ↔ ${prodi} — Padanan Resmi MS)`,
                detail: `Program Studi "${akredProdiFound}" pada bukti Akreditasi setara MS dengan "${prodi}" (Kompulir Kualdik / Kepdirjendikti 96/2025 & Surat BKN 8625/2026) untuk jabatan ${jabatan}.`,
                tms_id: "",
              }
            : {
                severity: "MS",
                title: `Prodi pada Akreditasi Sesuai Transkrip (${akredProdiFound} — MS Jabatan)`,
                detail: `Program Studi "${akredProdiFound}" pada bukti Akreditasi cocok dengan Transkrip "${prodiOcrFound}" yang memenuhi syarat MS untuk jabatan ${jabatan}.`,
                tms_id: "",
              }
          : f
      );
    }
  }

  // Graceful pre-restart inline-MS reconciliation against older/stale OCR server responses:
  // Handles both missing akred_inline_ms (undefined) and stale Dec 10–14 forced-TMS 4a inline findings.
  const formasiVal = String($("inFormasi")?.value || "Umum").trim();
  if (checks && !checks.akred_present && checks.akred_inline_detected && formasiVal !== "Cum Laude") {
    const findingsArr = Array.isArray(transkripData.findings) ? transkripData.findings : [];
    const isLegacyForcedInline4a = (f) =>
      f &&
      String(f.tms_id || "").trim().toLowerCase() === "4a" &&
      (/Ket\.\s*di\s*Transkrip\s*TMS/i.test(String(f.title || "")) ||
        /TIDAK\s+berlaku\s*\/\s*bukan\s+pengganti\s+SS\s+Akreditasi/i.test(String(f.detail || "")));
    const isLegacyInlineWarn4a = (f) =>
      f &&
      f.severity === "WARN" &&
      String(f.tms_id || "").trim().toLowerCase() === "4a" &&
      /Keterangan Akreditasi di Transkrip/i.test(String(f.title || ""));

    const needsReconcile =
      typeof checks.akred_inline_ms !== "boolean" ||
      (checks.akred_inline_ms === false && findingsArr.some(isLegacyForcedInline4a));

    if (needsReconcile) {
      const inlineText = String(checks.akred_inline_text || "").trim();
      const snippetNote = inlineText ? ` ("${inlineText}")` : "";
      const strong = isStrongInlineAkredText(inlineText);
      const pageCount = Number(transkripData.page_count) || 1;
      const inlineBlockedByExtraPage =
        pageCount >= 2 && (Boolean(checks.any_page_blurry) || Boolean(checks.has_sparse_extra_page));
      checks.akred_inline_ms = strong;
      if (Array.isArray(transkripData.findings)) {
        transkripData.findings = transkripData.findings.map((f) => {
          if (!isLegacyForcedInline4a(f) && !isLegacyInlineWarn4a(f)) return f;
          if (strong && !inlineBlockedByExtraPage) {
            return {
              severity: "MS",
              title: "Keterangan Akreditasi Inline Terbaca di Transkrip (MS Akreditasi)",
              detail: `Terbaca keterangan terakreditasi eksplisit pada halaman Transkrip${snippetNote} (PDF ${pageCount} hal).`,
              tms_id: "",
            };
          }
          if (isLegacyForcedInline4a(f)) {
            return {
              severity: "WARN",
              title: "Ada Keterangan Akreditasi di Transkrip — Cek Manual (Bukan Mutlak TMS 4a)",
              detail: `Terbaca keterangan akreditasi inline pada halaman Transkrip${snippetNote} (PDF ${pageCount} hal). Bukan mutlak TMS 4a — cek manual kesesuaian akreditasi/SK pada tahun kelulusan.`,
              tms_id: "4a",
            };
          }
          return f;
        });
      }
    }
  }

  return { prodiOcrFound, prodiOcrCheck };
}

async function sendFileToOcr(file, options = {}) {
  const online = await checkOcrHealth();
  if (!online) {
    $("ocrStatus").textContent = "Local OCR Server belum jalan! Jalankan ./start.sh di folder verdok-copilot/ocr-server/";
    return;
  }

  const docType = $("ocrDocType").value;
  const formasi = $("inFormasi").value;
  $("ocrLoader").classList.remove("hidden");
  $("ocrLoaderText").textContent = `Sedang memindai OCR "${file.name}"...`;
  $("ocrStatus").textContent = "";
  $("ocrResults").innerHTML = "";

  const fd = new FormData();
  fd.append("file", file);
  fd.append("doc_type", docType);
  fd.append("formasi", formasi);
  const ref = {
    nik: CURRENT_SSCASN_IDENTITY.nik || "",
    nama: CURRENT_SSCASN_IDENTITY.nama || "",
    tempat_lahir: CURRENT_SSCASN_IDENTITY.tempat_lahir || "",
    tgl_lahir: $("inTglKtp").value || CURRENT_SSCASN_IDENTITY.tgl_lahir || "",
  };
  if (docType === "transkrip" || docType === "transkrip_slta" || docType === "akreditasi" || docType === "auto") {
    const ipkVal = ($("inIpk")?.value || CURRENT_APPLICANT_META.ipk || "").trim();
    const prodiVal = ($("inProdi")?.value || CURRENT_APPLICANT_META.prodi || "").trim();
    const perguruanTinggiVal = cleanMetaField(CURRENT_APPLICANT_META.perguruan_tinggi);
    const tglLulusVal = ($("inTglLulus")?.value || CURRENT_APPLICANT_META.tgl_lulus || "").trim();
    const tahunLulusVal = (CURRENT_APPLICANT_META.tahun_lulus || (tglLulusVal ? tglLulusVal.slice(0, 4) : "")).trim();
    if (ipkVal && docType !== "transkrip_slta") ref.ipk = ipkVal;
    if (prodiVal && docType !== "transkrip_slta") ref.prodi = prodiVal;
    if (perguruanTinggiVal && docType !== "transkrip_slta") ref.perguruan_tinggi = perguruanTinggiVal;
    if (tglLulusVal) ref.tgl_lulus = tglLulusVal;
    if (tahunLulusVal) ref.tahun_lulus = tahunLulusVal;
  }
  if (docType === "surat_lamaran" || docType === "auto") {
    Object.assign(ref, buildSuratLamaranRef(ref));
  }
  if (Object.values(ref).some(Boolean)) {
    fd.append("reference_json", JSON.stringify(ref));
  }

  try {
    const resp = await fetch(`${OCR_SERVER}/analyze`, { method: "POST", body: fd });
    const data = await resp.json();
    $("ocrStatus").textContent = `Selesai: ${file.name} (${data.page_count || 0} hal • jenis: ${data.doc_type || docType})`;

    const effDocType = String(data?.doc_type || docType || "").trim().toLowerCase();
    if (effDocType === "transkrip" && data?.ok && !data?.corrupt && RULES) {
      const jabatan = ($("inJabatan")?.value || CURRENT_APPLICANT_META?.jabatan || "").trim();
      const prodi = ($("inProdi")?.value || CURRENT_APPLICANT_META?.prodi || "").trim();
      const jenjang = inferJenjang(prodi, jabatan);
      const prodiCheck = jabatan && prodi ? window.VerdokRulesEngine?.checkProdi?.(jabatan, prodi, jenjang, RULES) : null;
      reconcileS1TranskripOcr({ transkripData: data, jabatan, prodi, prodiCheck, jenjang });
    }

    const out = $("ocrResults");
    out.innerHTML = "";
    (data.findings || []).forEach((f) => out.appendChild(renderFindingCard(f)));

    // Guarded auto-toggle Valid for Surat Lamaran ONLY when scanned directly from SSCASN page (never local drop!)
    const fromDoc = options?.fromSscasnDoc || null;
    if (fromDoc && options?.tabId && data?.ok && !data?.corrupt) {
      const scanCardKind = resolveTmsGuardDocCardKind(fromDoc.docType || docType, data);
      const scanKey = CURRENT_SSCASN_IDENTITY?.nik || CURRENT_APPLICANT_META?.no_register || "";
      if (scanCardKind && scanKey) {
        const effScanJenjang =
          effDocType === "transkrip_slta"
            ? "SLTA"
            : effDocType === "transkrip"
              ? inferJenjang(
                  ($("inProdi")?.value || CURRENT_APPLICANT_META?.prodi || "").trim(),
                  ($("inJabatan")?.value || CURRENT_APPLICANT_META?.jabatan || "").trim()
                )
              : "";
        await pushTmsGuardContextToTab(options.tabId, {
          applicantKey: scanKey,
          applicantNama: CURRENT_SSCASN_IDENTITY?.nama || "",
          applicantTglLahir: $("inTglKtp")?.value || CURRENT_SSCASN_IDENTITY?.tgl_lahir || "",
          applicantTglLahirIjazah: $("inTglIjazah")?.value || CURRENT_SSCASN_IDENTITY?.tgl_lahir_ijazah || "",
          ...(effScanJenjang ? { jenjang: effScanJenjang } : {}),
          mode: "merge_source",
          source: `doc:${scanCardKind}`,
          docData: data,
          docType: scanCardKind,
        });
      }
    }
    const autoValidLamaranOn = $("chkAutoValidLamaran") ? $("chkAutoValidLamaran").checked : true;
    if (
      autoValidLamaranOn &&
      fromDoc?.mode === "modal_button" &&
      fromDoc.docType === "surat_lamaran" &&
      options?.tabId &&
      data?.ok &&
      window.VerdokRulesEngine?.evaluateSuratLamaranAutoValid
    ) {
      const evalLamaran = window.VerdokRulesEngine.evaluateSuratLamaranAutoValid({
        lamaranData: data,
        ktpData: null,
        ktpRef: ref,
      });
      if (evalLamaran.allow) {
        try {
          const toggleResp = await chrome.tabs.sendMessage(options.tabId, {
            type: "SET_SURAT_LAMARAN_VALID",
            buttonText: fromDoc.buttonText,
          });
          if (toggleResp?.ok) {
            out.prepend(
              renderFindingCard({
                severity: "MS",
                title: toggleResp.alreadyValid
                  ? "✓ Surat Lamaran Sudah Berstatus Valid"
                  : "✅ Surat Lamaran Otomatis Dicentang Valid",
                detail: `${evalLamaran.reason} Klik SUBMIT VERIFIKASI tetap manual.`,
              })
            );
          }
        } catch {
          // ignore if tab navigated away
        }
      }
    }

    // Guarded auto-select Alasan Tidak Valid dropdown ONLY when scanned directly from SSCASN page & clearly TMS
    if (fromDoc?.mode === "modal_button" && options?.tabId && data?.ok) {
      if (
        fromDoc.docType === "transkrip" &&
        window.VerdokRulesEngine?.evaluateTranskripAutoTmsReason
      ) {
        const evalTms = window.VerdokRulesEngine.evaluateTranskripAutoTmsReason({
          transkripData: data,
        });
        await tryAutoSelectTmsReason({
          tabId: options.tabId,
          docKind: "transkrip",
          doc: fromDoc,
          evalTms,
          out,
          prepend: true,
        });
      } else if (
        fromDoc.docType === "surat_lamaran" &&
        window.VerdokRulesEngine?.evaluateSuratLamaranAutoTmsReason
      ) {
        const evalTms = window.VerdokRulesEngine.evaluateSuratLamaranAutoTmsReason({
          lamaranData: data,
        });
        await tryAutoSelectTmsReason({
          tabId: options.tabId,
          docKind: "surat_lamaran",
          doc: fromDoc,
          evalTms,
          out,
          prepend: true,
        });
      }
    }

    // Cross-check dates found in OCR with KTP date in Tab 1
    if (data.dates_found?.length) {
      out.appendChild(
        renderFindingCard({
          severity: "INFO",
          title: `Tanggal Terbaca di Dokumen (${data.dates_found.length})`,
          detail: data.dates_found.join(", "),
        })
      );
    }

    if (data.text_preview) {
      const pre = document.createElement("div");
      pre.className = "ocr-preview";
      pre.textContent = data.text_preview;
      out.appendChild(pre);
    }

    // Non-blocking visual highlight for Tab 2 SSCASN document scans (never fires on local drag-drop)
    if (fromDoc && options?.tabId && data?.ok) {
      const hlJob =
        fromDoc.docType === "ktp" || data.doc_type === "ktp"
          ? { kind: "ktp", ktpImgUrl: options.sourceUrl || fromDoc.url || "", ocrData: data, overrides: [] }
          : {
              kind: "pdf",
              buttonText: fromDoc.buttonText || "",
              sourceUrl: options.sourceUrl || "",
              docType: data.doc_type || fromDoc.docType || docType,
              ocrData: data,
              overrides: [],
            };
      void applyVisualHighlightsAsync({ tabId: options.tabId, jobs: [hlJob] });
    }
  } catch (err) {
    $("ocrStatus").textContent = `Error menghubungi OCR server: ${err.message}`;
  } finally {
    $("ocrLoader").classList.add("hidden");
  }
}

async function checkYoutubeLink() {
  const url = $("inYoutube").value.trim();
  const out = $("ytResult");
  out.innerHTML = "";
  if (!url) {
    out.appendChild(renderFindingCard({ severity: "TMS", title: "Link Kosong", detail: "Pelamar Disabilitas wajib mencantumkan link YouTube.", tms_id: "7a" }));
    return;
  }
  const online = await checkOcrHealth();
  if (!online) {
    // Fallback client-side check
    const isYt = /youtube\.com|youtu\.be/i.test(url);
    out.appendChild(
      renderFindingCard({
        severity: isYt ? "INFO" : "TMS",
        title: isYt ? "Format URL YouTube Valid (Nyalakan OCR server untuk cek status publik)" : "Bukan Tautan YouTube!",
        detail: isYt ? "Klik langsung link di SSCASN untuk memastikan tidak private." : "Tautan wajib menggunakan YouTube (bukan Google Drive).",
        tms_id: isYt ? "" : "7b",
      })
    );
    return;
  }
  try {
    const resp = await fetch(`${OCR_SERVER}/check-youtube`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
    });
    const data = await resp.json();
    out.appendChild(
      renderFindingCard({
        severity: data.status || "INFO",
        title: data.ok ? "Video YouTube Publik & Valid" : "Masalah Tautan Video YouTube",
        detail: data.detail,
        tms_id: data.tms_id || "",
      })
    );
  } catch (err) {
    out.appendChild(renderFindingCard({ severity: "WARN", title: "Gagal Cek YouTube", detail: err.message }));
  }
}

function renderTmsTemplates() {
  if (!RULES) return;
  const q = ($("tmsSearch").value || "").toLowerCase().trim();
  const list = $("tmsList");
  list.innerHTML = "";

  const filtered = RULES.tms_templates.filter((t) => {
    if (ACTIVE_TMS_GROUP !== "ALL" && t.group !== ACTIVE_TMS_GROUP) return false;
    if (!q) return true;
    return (
      t.id.toLowerCase().includes(q) ||
      t.dokumen.toLowerCase().includes(q) ||
      t.alasan.toLowerCase().includes(q)
    );
  });

  filtered.forEach((t) => {
    const card = document.createElement("div");
    card.className = "tms-card";
    card.title = "Klik untuk menyalin alasan TMS ini";
    card.innerHTML = `<div class="tms-meta">[${t.id}] ${t.dokumen}</div><div class="tms-text">${t.alasan}</div>`;
    card.addEventListener("click", () => copyText(t.alasan));
    list.appendChild(card);
  });
}

function initTmsChips() {
  const groups = [
    { id: "ALL", label: "Semua" },
    { id: "2", label: "Surat Lamaran" },
    { id: "3", label: "Transkrip & Usia" },
    { id: "4", label: "Akreditasi" },
    { id: "5", label: "Cum Laude" },
    { id: "6", label: "Suket Disab" },
    { id: "7", label: "Video Disab" },
    { id: "8", label: "OAP" },
  ];
  const row = $("tmsCategories");
  row.innerHTML = "";
  groups.forEach((g) => {
    const btn = document.createElement("button");
    btn.className = `chip ${g.id === "ALL" ? "active" : ""}`;
    btn.textContent = g.label;
    btn.addEventListener("click", () => {
      ACTIVE_TMS_GROUP = g.id;
      row.querySelectorAll(".chip").forEach((c) => c.classList.remove("active"));
      btn.classList.add("active");
      renderTmsTemplates();
    });
    row.appendChild(btn);
  });
}

async function init() {
  const resp = await fetch(chrome.runtime.getURL("rules_2026.json"));
  RULES = await resp.json();
  if (typeof globalThis !== "undefined") {
    globalThis.runQuickSltaCheck = runQuickSltaCheck;
  }

  // Populate Jabatan dropdown
  const jabSelect = $("inJabatan");
  jabSelect.innerHTML = `<option value="">-- Pilih Jabatan (15 Formasi) --</option>`;
  RULES.jabatan.forEach((j) => {
    const opt = document.createElement("option");
    opt.value = j.jabatan;
    opt.textContent = j.jabatan;
    jabSelect.appendChild(opt);
  });

  // Tab navigation
  document.querySelectorAll(".tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
      document.querySelectorAll(".tab-content").forEach((c) => c.classList.remove("active"));
      btn.classList.add("active");
      $(`tab-${btn.dataset.tab}`).classList.add("active");
    });
  });

  // Live re-evaluation on input changes
  ["inFormasi", "inJenjang", "inJabatan", "inProdi", "inTglKtp", "inTglIjazah", "inIpk", "inTglLulus"].forEach(
    (id) => $(id).addEventListener("input", runVerification)
  );
  ["inFormasi", "inJenjang", "inJabatan"].forEach((id) =>
    $(id).addEventListener("change", runVerification)
  );

function renderIdentityMatrixCard({ ktpRef, ktpRaw, sscasn, transkrip, lamaran, ktpCc, transkripCc, lamaranCc }) {
  const anyMismatch =
    Boolean(ktpCc?.has_mismatch) ||
    Boolean(transkripCc?.has_mismatch) ||
    Boolean(lamaranCc?.has_mismatch) ||
    Boolean(ktpRef.tgl_lahir && sscasn.tgl_lahir_ijazah && ktpRef.tgl_lahir !== sscasn.tgl_lahir_ijazah);

  const card = document.createElement("div");
  card.className = `id-matrix-card${anyMismatch ? " has-warn" : ""}`;

  const title = document.createElement("div");
  title.className = "id-matrix-title";
  title.textContent = anyMismatch
    ? "⚠️ Cek Silang Identitas (Patokan: e-KTP) — Ada Perbedaan!"
    : "✓ Cek Silang Identitas (Patokan: e-KTP)";
  card.appendChild(title);

  const table = document.createElement("table");
  table.className = "id-matrix-table";
  table.innerHTML = `
    <thead>
      <tr>
        <th style="width:54px;">Data</th>
        <th>e-KTP</th>
        <th>SSCASN</th>
        <th>Transkrip</th>
        <th>Lamaran</th>
      </tr>
    </thead>
  `;

  const tbody = document.createElement("tbody");
  const rows = [
    { key: "tgl_lahir", label: "Tgl Lahir" },
    { key: "tempat_lahir", label: "Tmp Lahir" },
    { key: "nama", label: "Nama" },
    { key: "nik", label: "NIK" },
  ];

  const makeCell = (val, status) => {
    const td = document.createElement("td");
    const display = val || "-";
    if (status === "match") {
      td.className = "id-cell-ok";
      td.textContent = `✓ ${display}`;
    } else if (status === "mismatch") {
      td.className = "id-cell-warn";
      td.textContent = `⚠️ ${display}`;
    } else {
      td.className = "id-cell-na";
      td.textContent = display;
    }
    return td;
  };

  rows.forEach(({ key, label }) => {
    const tr = document.createElement("tr");
    const tdField = document.createElement("td");
    tdField.className = "id-field";
    tdField.textContent = label;
    tr.appendChild(tdField);

    // 1. e-KTP column (source of truth: prefer OCR, mark fallback if from SSCASN)
    const tdKtp = document.createElement("td");
    if (ktpRaw?.[key]) {
      tdKtp.textContent = ktpRaw[key];
    } else if (ktpRef?.[key]) {
      tdKtp.className = "id-cell-na";
      tdKtp.textContent = `${ktpRef[key]} (web)`;
    } else {
      tdKtp.className = "id-cell-na";
      tdKtp.textContent = "-";
    }
    tr.appendChild(tdKtp);

    // 2. SSCASN column (compared against e-KTP OCR)
    let sscVal = sscasn?.[key] || "";
    if (key === "tgl_lahir" && sscasn?.tgl_lahir_ijazah && sscasn.tgl_lahir_ijazah !== sscVal) {
      sscVal = sscVal ? `${sscVal} / Ijz:${sscasn.tgl_lahir_ijazah}` : sscasn.tgl_lahir_ijazah;
    }
    let sscStatus = ktpCc?.fields?.[key]?.status || "skipped";
    if (key === "tgl_lahir" && ktpRef.tgl_lahir && sscasn?.tgl_lahir_ijazah && ktpRef.tgl_lahir !== sscasn.tgl_lahir_ijazah) {
      sscStatus = "mismatch";
    }
    tr.appendChild(makeCell(sscVal, sscStatus));

    // 3. Transkrip / Daftar Nilai column
    const trVal = transkrip?.[key] || "";
    const trStatus = transkripCc?.fields?.[key]?.status || "skipped";
    tr.appendChild(makeCell(trVal, trStatus));

    // 4. Surat Lamaran column
    const lmVal = lamaran?.[key] || "";
    const lmStatus = lamaranCc?.fields?.[key]?.status || "skipped";
    tr.appendChild(makeCell(lmVal, lmStatus));

    tbody.appendChild(tr);
  });

  table.appendChild(tbody);
  card.appendChild(table);
  return card;
}

async function runQuickSltaCheck(prefetchedData = null, opts = {}) {
  const validPrefetch = prefetchedData && Array.isArray(prefetchedData.docs) ? prefetchedData : null;
  const isBackground = Boolean(opts?.background);
  const explicitTabId = opts?.tabId || null;
  const onProgress = typeof opts?.onProgress === "function" ? opts.onProgress : null;
  const tStart = performance.now();
  const btn = !isBackground ? $("btnQuickSlta") : null;
  const out = isBackground ? document.createElement("div") : $("sltaQuickResults");
  const statusEl = !isBackground ? $("pageStatus") : null;
  const loader = !isBackground ? $("sltaLoader") : null;
  const loaderText = !isBackground ? $("sltaLoaderText") : null;
  if (btn) btn.disabled = true;
  if (out) out.innerHTML = "";
  if (loader) loader.classList.remove("hidden");
  const initProgressText = "⚡ Membaca biodata & meluncurkan scan paralel...";
  if (loaderText) loaderText.textContent = initProgressText;
  if (onProgress) onProgress(initProgressText);
  if (statusEl) statusEl.textContent = "";

  let targetTabId = explicitTabId;
  const tabCtx = isBackground
    ? {
        tabId: targetTabId,
        identity: {
          nik: "",
          nama: "",
          tempat_lahir: "",
          tgl_lahir: "",
          tempat_lahir_ijazah: "",
          tgl_lahir_ijazah: "",
        },
        meta: {
          no_register: "",
          tgl_lulus: "",
          tahun_lulus: "",
          ipk: "",
          prodi: "",
          jabatan: "",
          jenis_formasi: "",
          lokasi_formasi: "",
          perguruan_tinggi: "",
          meterai_info: "",
        },
        formSnapshot: {
          formasi: "Umum",
          jenjang: "SLTA",
          jabatan: "",
          prodi: "",
          tglKtp: "",
          tglIjazah: "",
          ipk: "",
          tglLulus: "",
          youtube: "",
        },
        detectedDocs: [],
        verifResultNodes: [],
        checklistNodes: [],
        pageStatusText: "",
        errorText: "",
      }
    : null;

  try {
    const readRes = await readFromActiveTab(validPrefetch, {
      tabId: targetTabId,
      targetCtx: tabCtx,
      syncActivePanel: !isBackground,
    });
    if (isBackground && readRes && !readRes.ok) {
      if (targetTabId) {
        tabResultsCache.set(targetTabId, {
          tabId: targetTabId,
          stage: "error",
          errorText: readRes.error || "Gagal membaca halaman.",
          updatedAt: Date.now(),
        });
      }
      return { ok: false, error: readRes.error || "Gagal membaca halaman." };
    }
    if (!targetTabId && readRes?.tabId) {
      targetTabId = readRes.tabId;
    }

    // Force SLTA / Pengadministrasi Perkantoran context
    if (tabCtx) {
      tabCtx.formSnapshot.jenjang = "SLTA";
      if (RULES) {
        const sltaJab = RULES.jabatan.find((j) => /pengadministrasi\s+perkantoran/i.test(j.jabatan));
        if (sltaJab) tabCtx.formSnapshot.jabatan = sltaJab.jabatan;
      }
      runVerification({ tabId: targetTabId, targetCtx: tabCtx, syncActivePanel: false });
    } else {
      $("inJenjang").value = "SLTA";
      if (RULES) {
        const sltaJab = RULES.jabatan.find((j) => /pengadministrasi\s+perkantoran/i.test(j.jabatan));
        if (sltaJab) $("inJabatan").value = sltaJab.jabatan;
      }
      runVerification({ tabId: targetTabId });
    }

    const online = await checkOcrHealth();
    if (!online) {
      const msg = formatOcrUnavailableMessage();
      out.appendChild(
        renderFindingCard({
          severity: "WARN",
          title: lastOcrErrorKind === "timeout" ? "Local OCR Server Sibuk/Timeout" : "Local OCR Server Offline",
          detail:
            lastOcrErrorKind === "timeout"
              ? "Usia sudah dicek di bawah, tapi server OCR di http://127.0.0.1:8765 tidak sempat merespons (sedang sibuk). Coba scan ulang sebentar lagi."
              : "Usia sudah dicek di bawah, tapi scan e-KTP & 2 PDF butuh ./start.sh menyala di http://127.0.0.1:8765.",
        })
      );
      if (isBackground && targetTabId) {
        tabResultsCache.set(targetTabId, {
          tabId: targetTabId,
          stage: "error",
          errorText: msg,
          updatedAt: Date.now(),
        });
      }
      return { ok: false, isNetworkOrServerError: true, error: msg };
    }

    if (!targetTabId) {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) return { ok: false, error: "Tab aktif tidak ditemukan." };
      targetTabId = tab.id;
    }
    if (!isBackground && targetTabId) {
      currentActiveTabId = targetTabId;
    }

    const pageDocs = tabCtx ? tabCtx.detectedDocs : DETECTED_PAGE_DOCS;
    const ctxIdentity = tabCtx ? tabCtx.identity : CURRENT_SSCASN_IDENTITY;
    const ctxMeta = tabCtx ? tabCtx.meta : CURRENT_APPLICANT_META;
    const ctxForm = tabCtx
      ? tabCtx.formSnapshot
      : {
          formasi: $("inFormasi")?.value || "Umum",
          jenjang: $("inJenjang")?.value || "SLTA",
          jabatan: $("inJabatan")?.value || "",
          prodi: $("inProdi")?.value || "",
          tglKtp: $("inTglKtp")?.value || "",
          tglIjazah: $("inTglIjazah")?.value || "",
          ipk: $("inIpk")?.value || "",
          tglLulus: $("inTglLulus")?.value || "",
          youtube: $("inYoutube")?.value || "",
        };

    const docKtp = pageDocs.find((d) => d.docType === "ktp");
    const docTranskrip = pageDocs.find((d) => d.docType === "transkrip");
    const docSurat = pageDocs.find((d) => d.docType === "surat_lamaran");

    let hasTms = false;
    let hasWarn = false;
    let docFetchFailed = false;

    const sscasnIdentity = {
      nik: ctxIdentity.nik || "",
      nama: ctxIdentity.nama || "",
      tempat_lahir: ctxIdentity.tempat_lahir || "",
      tgl_lahir: ctxForm.tglKtp || ctxIdentity.tgl_lahir || "",
      tgl_lahir_ijazah: ctxForm.tglIjazah || ctxIdentity.tgl_lahir_ijazah || "",
    };

    const initialRef = {
      nik: sscasnIdentity.nik,
      nama: sscasnIdentity.nama,
      tempat_lahir: sscasnIdentity.tempat_lahir,
      tgl_lahir: sscasnIdentity.tgl_lahir,
    };

    const tglLulusSlta = (ctxForm.tglLulus || ctxMeta.tgl_lulus || "").trim();
    const tahunLulusSlta = (
      ctxMeta.tahun_lulus ||
      (tglLulusSlta ? tglLulusSlta.slice(0, 4) : "")
    ).trim();
    const sltaTranskripRef = {
      ...initialRef,
      ...(tglLulusSlta ? { tgl_lulus: tglLulusSlta } : {}),
      ...(tahunLulusSlta ? { tahun_lulus: tahunLulusSlta } : {}),
    };

    const doneFlags = { ktp: false, dn: false, sl: false };
    const updateProgressText = () => {
      const p = [
        doneFlags.ktp ? "KTP ✓" : "KTP…",
        doneFlags.dn ? "Daftar Nilai ✓" : "Daftar Nilai…",
        doneFlags.sl ? "Lamaran ✓" : "Lamaran…",
      ];
      const progressStr = `⚡ Scan paralel: ${p.join(" | ")}`;
      if (loaderText) loaderText.textContent = progressStr;
      if (onProgress) onProgress(progressStr);
    };

    const postBlobToOcr = async (blobResp, docType, referenceObj, flagKey) => {
      const ext = (blobResp.contentType || "").includes("pdf")
        ? "pdf"
        : (blobResp.contentType || "").includes("jpeg")
        ? "jpg"
        : "png";
      const file = await base64ToFile(blobResp.base64, blobResp.contentType, `slta_${docType}.${ext}`);
      const fd = new FormData();
      fd.append("file", file);
      fd.append("doc_type", docType);
      fd.append("formasi", "Umum");
      if (referenceObj && Object.values(referenceObj).some(Boolean)) {
        fd.append("reference_json", JSON.stringify(referenceObj));
      }
      const ocrResp = await fetch(`${OCR_SERVER}/analyze`, { method: "POST", body: fd });
      if (!ocrResp.ok) throw new Error(`OCR HTTP ${ocrResp.status}`);
      const ocrData = await ocrResp.json();
      doneFlags[flagKey] = true;
      updateProgressText();
      return ocrData;
    };

    const fetchDocFromTab = async (doc, fetchOpts = {}) => {
      if (!doc) return { ok: false, missing: true, error: "Dokumen tidak ditemukan di halaman." };
      const msg =
        doc.mode === "modal_button"
          ? {
              type: "OPEN_AND_FETCH_DOC_BUTTON",
              buttonText: doc.buttonText,
              // Keep PDF viewers open so the verifier can visually inspect every document themselves
              autoClose: false,
              excludeUrls: fetchOpts.excludeUrls || [],
            }
          : { type: "FETCH_DOC_BLOB", url: doc.url };
      return chrome.tabs.sendMessage(targetTabId, msg);
    };

    updateProgressText();

    // PIPELINED PARALLEL EXECUTION:
    // 0) Expand KARTU TANDA PENDUDUK (KTP) accordion so verifier can inspect e-KTP alongside opened PDFs
    const expandKtpPromise = sendTabMessageSafe(targetTabId, {
      type: "EXPAND_KTP_SECTION",
      waitForImg: !docKtp,
    }).catch((err) => ({ ok: false, error: err.message }));

    // 1) Fire e-KTP fetch + OCR immediately (if KTP img is lazy-mounted on expand, use expandResp.ktpImgUrl)
    const hasKtpOcrIdentity = (ocrData) =>
      Boolean(ocrData?.identity?.nik || ocrData?.identity?.tgl_lahir || ocrData?.identity?.nama);
    const makeDirectKtpDoc = (url) => ({
      url,
      label: "e-KTP Pelamar (langsung dari halaman)",
      kind: "image",
      docType: "ktp",
      mode: "direct",
    });
    const ktpTask = (async () => {
      let targetDocKtp = docKtp;
      let awaitedExpand = false;
      if (!targetDocKtp) {
        awaitedExpand = true;
        const expandResp = await expandKtpPromise;
        if (expandResp?.ktpImgUrl) {
          targetDocKtp = makeDirectKtpDoc(expandResp.ktpImgUrl);
        }
      }
      const blobResp = await fetchDocFromTab(targetDocKtp);
      let firstResult = blobResp?.ok
        ? {
            data: await postBlobToOcr(blobResp, "ktp", initialRef, "ktp"),
            ktpImgUrl: targetDocKtp?.url || "",
          }
        : { errorResp: blobResp };

      // Defense-in-depth: if pre-expand docKtp failed or yielded empty KTP OCR (e.g. stale/placeholder img before expand),
      // check the expanded KTP accordion's real image URL and re-OCR once if it differs!
      if (!awaitedExpand && (firstResult.errorResp || !hasKtpOcrIdentity(firstResult.data))) {
        let expandResp = await expandKtpPromise;
        if (!expandResp?.ktpImgUrl) {
          expandResp = await sendTabMessageSafe(targetTabId, {
            type: "EXPAND_KTP_SECTION",
            waitForImg: true,
          }).catch(() => null);
        }
        if (expandResp?.ktpImgUrl && expandResp.ktpImgUrl !== targetDocKtp?.url) {
          const retryDoc = makeDirectKtpDoc(expandResp.ktpImgUrl);
          const retryBlob = await fetchDocFromTab(retryDoc);
          if (retryBlob?.ok) {
            return {
              data: await postBlobToOcr(retryBlob, "ktp", initialRef, "ktp"),
              ktpImgUrl: retryDoc.url,
            };
          }
        }
      }
      return firstResult;
    })().catch((err) => ({ errorResp: { ok: false, error: err.message } }));

    // 2) Simultaneously fetch modal PDFs one after another, firing each OCR request
    //    the millisecond its bytes arrive (overlapping BKN download with local OpenVINO OCR!)
    let dnOcrPromise = Promise.resolve({ errorResp: { ok: false, missing: true, error: "Dokumen tidak ditemukan." } });
    let slOcrPromise = Promise.resolve({ errorResp: { ok: false, missing: true, error: "Dokumen tidak ditemukan." } });

    const dnBlobResp = await fetchDocFromTab(docTranskrip).catch((err) => ({ ok: false, error: err.message }));
    if (dnBlobResp?.ok) {
      dnOcrPromise = postBlobToOcr(dnBlobResp, "transkrip_slta", sltaTranskripRef, "dn")
        .then((data) => ({ data }))
        .catch((err) => ({ errorResp: { ok: false, error: err.message } }));
    } else {
      doneFlags.dn = true;
      dnOcrPromise = Promise.resolve({ errorResp: dnBlobResp });
    }

    const slExcludeUrls =
      dnBlobResp?.ok && dnBlobResp.sourceUrl
        ? [dnBlobResp.sourceUrl]
        : [];
    let slBlobResp = await fetchDocFromTab(docSurat, { excludeUrls: slExcludeUrls }).catch((err) => ({
      ok: false,
      error: err.message,
    }));
    const isDuplicateSlOfDn = (resp) =>
      Boolean(
        dnBlobResp?.ok &&
          resp?.ok &&
          ((resp.sourceUrl && resp.sourceUrl === dnBlobResp.sourceUrl) ||
            (dnBlobResp.base64 &&
              dnBlobResp.base64.length >= 2048 &&
              resp.base64 &&
              resp.base64 === dnBlobResp.base64))
      );
    if (isDuplicateSlOfDn(slBlobResp)) {
      // Auto-retry once if SSCASN briefly served Card 1's PDF bytes while Card 2 was still loading
      await new Promise((r) => setTimeout(r, 350));
      const retryExclude = Array.from(new Set([...slExcludeUrls, slBlobResp.sourceUrl].filter(Boolean)));
      const slRetry = await fetchDocFromTab(docSurat, { excludeUrls: retryExclude }).catch((err) => ({
        ok: false,
        error: err.message,
      }));
      if (slRetry?.ok) slBlobResp = slRetry;
    }
    const duplicateViewerUrl = isDuplicateSlOfDn(slBlobResp);
    if (slBlobResp?.ok && !duplicateViewerUrl) {
      const slLamaranRef = buildSuratLamaranRef(initialRef, "Umum", tabCtx);
      slOcrPromise = postBlobToOcr(slBlobResp, "surat_lamaran", slLamaranRef, "sl")
        .then((data) => ({ data }))
        .catch((err) => ({ errorResp: { ok: false, error: err.message } }));
    } else {
      doneFlags.sl = true;
      slOcrPromise = Promise.resolve({
        errorResp: duplicateViewerUrl
          ? { ok: false, error: "PDF viewer masih menampilkan Daftar Nilai (bukan Surat Lamaran) — buka manual lalu scan ulang." }
          : slBlobResp,
      });
    }

    updateProgressText();
    const [ktpRes, dnRes, slRes, expandKtpRes] = await Promise.all([ktpTask, dnOcrPromise, slOcrPromise, expandKtpPromise]);

    const ktpData = ktpRes?.data || null;
    const transkripData = dnRes?.data || null;
    const lamaranData = slRes?.data || null;
    const ktpRaw = ktpData?.identity || {};

    // Stable KTP reference: prefer SSCASN Dukcapil KTP data (exact, no OCR typos),
    // enriched by e-KTP OCR for any missing field.
    const ktpRef = {
      nik: sscasnIdentity.nik || ktpRaw.nik || "",
      nama: sscasnIdentity.nama || ktpRaw.nama || "",
      tempat_lahir: sscasnIdentity.tempat_lahir || ktpRaw.tempat_lahir || "",
      tgl_lahir: sscasnIdentity.tgl_lahir || ktpRaw.tgl_lahir || "",
    };

    // Rare fallback: if e-KTP OCR filled a field missing from SSCASN, reconcile cross-check (<1ms, zero OCR)
    const refChanged =
      ktpRef.nik !== initialRef.nik ||
      ktpRef.nama !== initialRef.nama ||
      ktpRef.tempat_lahir !== initialRef.tempat_lahir ||
      ktpRef.tgl_lahir !== initialRef.tgl_lahir;
    if (refChanged) {
      const reconcile = async (docData, docType) => {
        if (!docData?.identity) return;
        try {
          const ccResp = await fetch(`${OCR_SERVER}/crosscheck`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ doc_type: docType, identity: docData.identity, reference: ktpRef }),
          });
          if (ccResp.ok) {
            const newCc = await ccResp.json();
            const oldCcTitles = new Set((docData.cross_check?.findings || []).map((f) => f.title));
            docData.findings = (docData.findings || []).filter((f) => !oldCcTitles.has(f.title));
            if (newCc.findings?.length) docData.findings.push(...newCc.findings);
            docData.cross_check = newCc;
          }
        } catch {
          // keep original cross-check
        }
      };
      await Promise.all([
        reconcile(transkripData, "transkrip_slta"),
        reconcile(lamaranData, "surat_lamaran"),
      ]);
    }

    const renderDocCard = (resObj, labelPrefix, preferredTmsId = "") => {
      const err = resObj?.errorResp;
      if (err) {
        hasWarn = true;
        docFetchFailed = true;
        out.appendChild(
          renderFindingCard({
            severity: "WARN",
            title: err.missing
              ? `${labelPrefix}: Dokumen Tidak Ditemukan di Halaman`
              : `${labelPrefix}: Gagal Ambil Otomatis`,
            detail: err.missing
              ? "Pastikan kamu berada di halaman detail pelamar."
              : `${err.error || "error"} — cek manual langsung di layar SSCASN.`,
          })
        );
        return;
      }
      const ocrData = resObj.data;
      const findings = ocrData.findings || [];
      const tmsItem = findings.find((f) => f.severity === "TMS");
      const warnItem = findings.find((f) => f.severity === "WARN");
      if (tmsItem) hasTms = true;
      else if (warnItem) hasWarn = true;

      const summarySev = tmsItem ? "TMS" : warnItem ? "WARN" : "MS";
      const tmsIds = collectCardTmsIds(findings, preferredTmsId);
      const tierTag = ocrData.ocr_tier === "verified_v5" ? " • ✓v5" : ocrData.cached ? " • cache" : "";
      out.appendChild(
        renderFindingCard({
          severity: summarySev,
          title: `${labelPrefix} (${ocrData.page_count || 0} hal${tierTag}) — ${summarySev}`,
          findings,
          quoteSummary: buildDocQuoteSummary(ocrData),
          detail: "Selesai dipindai.",
          tms_id: tmsIds[0] || "",
          tms_ids: tmsIds,
        })
      );
    };

    // 1. Usia check using KTP DOB vs Ijazah SSCASN DOB (fallback to OCR Transkrip DOB if both empty)
    const ocrTrDob = transkripData?.identity?.tgl_lahir || "";
    const usiaChecks = window.VerdokRulesEngine.checkUsia(
      ktpRef.tgl_lahir || (!sscasnIdentity.tgl_lahir_ijazah ? ocrTrDob : ""),
      sscasnIdentity.tgl_lahir_ijazah,
      "SLTA",
      RULES
    );
    if (ocrTrDob && ktpRef.tgl_lahir && ocrTrDob !== ktpRef.tgl_lahir) {
      const ocrTrUsia = window.VerdokRulesEngine.checkUsia(ocrTrDob, "", "SLTA", RULES);
      if (ocrTrUsia.some((u) => u.severity === "TMS")) {
        usiaChecks.push({
          severity: "WARN",
          title: `Tgl Lahir OCR Daftar Nilai (${ocrTrDob}) Melampaui Batas Usia SLTA!`,
          detail: `Tgl Lahir pada scan Daftar Nilai (${ocrTrDob}) berbeda dengan KTP (${ktpRef.tgl_lahir}) dan melampaui batas usia SLTA. Cek langsung scan e-KTP & Daftar Nilai asli!`,
          tms_id: "",
        });
      }
    }
    usiaChecks.forEach((u) => {
      if (u.severity === "TMS") hasTms = true;
      if (u.severity === "WARN") hasWarn = true;
      out.appendChild(renderFindingCard({ ...u, title: `1. ${u.title}` }));
    });
    await pushTmsGuardContextToTab(targetTabId, {
      applicantKey: ktpRef.nik || ctxIdentity.nik || ctxMeta.no_register || "",
      applicantNama: ktpRef.nama || sscasnIdentity.nama || ctxIdentity.nama || "",
      applicantTglLahir: ktpRef.tgl_lahir || sscasnIdentity.tgl_lahir || ctxIdentity.tgl_lahir || "",
      applicantTglLahirIjazah: sscasnIdentity.tgl_lahir_ijazah || ctxIdentity.tgl_lahir_ijazah || "",
      jenjang: "SLTA",
      mode: "replace",
      usiaChecks,
      ocrKtpDob: ktpRaw.tgl_lahir || "",
      ocrTranskripDob: ocrTrDob,
      transkripData,
      lamaranData,
    });

    // 2-4. Per-document summary cards in logical order
    const evalTrTms = window.VerdokRulesEngine?.evaluateTranskripAutoTmsReason
      ? window.VerdokRulesEngine.evaluateTranskripAutoTmsReason({
          usiaChecks,
          transkripData,
        })
      : null;
    renderDocCard(ktpRes, "2. e-KTP (Patokan Utama)");
    renderDocCard(dnRes, "3. Daftar Nilai SLTA", evalTrTms?.select ? evalTrTms.tmsId : "");

    // Guarded auto-toggle Valid for Transkrip / Daftar Nilai SLTA (NEVER auto-submits!)
    let transkripAutoValid = { attempted: false, ok: false, alreadyValid: false, reason: "" };
    const autoValidEnabled = $("chkAutoValidTranskrip") ? $("chkAutoValidTranskrip").checked : true;
    if (autoValidEnabled && docTranskrip?.mode === "modal_button" && transkripData?.ok) {
      const evalRes = window.VerdokRulesEngine.evaluateTranskripAutoValid({
        usiaChecks,
        ktpData,
        transkripData,
        ktpRef,
        sscasnIdentity,
      });
      if (evalRes.allow) {
        transkripAutoValid.attempted = true;
        try {
          const toggleResp = await sendTabMessageSafe(targetTabId, {
            type: "SET_DOC_VALID",
            buttonText: docTranskrip.buttonText,
          });
          transkripAutoValid.ok = Boolean(toggleResp?.ok);
          transkripAutoValid.alreadyValid = Boolean(toggleResp?.alreadyValid);
          transkripAutoValid.reason = toggleResp?.reason || evalRes.reason;
          if (toggleResp?.ok) {
            out.appendChild(
              renderFindingCard({
                severity: "MS",
                title: toggleResp.alreadyValid
                  ? "✓ Transkrip/Daftar Nilai Sudah Berstatus Valid"
                  : "✅ Transkrip/Daftar Nilai Otomatis Dicentang Valid",
                detail: `${evalRes.reason} Klik SUBMIT VERIFIKASI tetap manual.`,
              })
            );
          } else {
            out.appendChild(
              renderFindingCard({
                severity: "INFO",
                title: "Auto-Centang Valid Transkrip Gagal di Halaman SSCASN",
                detail: `${toggleResp?.reason || "Toggle tidak berubah"} — centang manual di halaman SSCASN.`,
              })
            );
          }
        } catch (err) {
          transkripAutoValid.reason = err.message;
          out.appendChild(
            renderFindingCard({
              severity: "INFO",
              title: "Auto-Centang Valid Transkrip Gagal",
              detail: `${err.message} — centang manual di halaman SSCASN.`,
            })
          );
        }
      } else {
        transkripAutoValid.reason = evalRes.reason;
        const dnHasAlert = (transkripData.findings || []).some(
          (f) => f.severity === "TMS" || f.severity === "WARN"
        );
        const usiaHasAlert = usiaChecks.some((u) => u.severity === "TMS" || u.severity === "WARN");
        if (!dnHasAlert && !usiaHasAlert) {
          out.appendChild(
            renderFindingCard({
              severity: "INFO",
              title: "Toggle Valid Transkrip Tidak Dicentang Otomatis",
              detail: evalRes.reason,
            })
          );
        }
      }
    }

    // Guarded auto-select Alasan Tidak Valid dropdown for Transkrip ONLY when clearly TMS (never fills textarea!)
    if (!transkripAutoValid.ok && docTranskrip?.mode === "modal_button" && evalTrTms) {
      await tryAutoSelectTmsReason({
        tabId: targetTabId,
        docKind: "transkrip",
        doc: docTranskrip,
        evalTms: evalTrTms,
        out,
      });
    }

    renderDocCard(slRes, "4. Surat Lamaran & Pernyataan");

    // Guarded auto-toggle Valid for Surat Lamaran & Pernyataan (fail-closed: all checks + meterai/e-meterai + TTD!)
    let lamaranAutoValid = { attempted: false, ok: false, alreadyValid: false, reason: "" };
    const autoValidLamaranEnabled = $("chkAutoValidLamaran") ? $("chkAutoValidLamaran").checked : true;
    if (
      autoValidLamaranEnabled &&
      docSurat?.mode === "modal_button" &&
      lamaranData?.ok &&
      window.VerdokRulesEngine?.evaluateSuratLamaranAutoValid
    ) {
      const evalLamaran = window.VerdokRulesEngine.evaluateSuratLamaranAutoValid({
        lamaranData,
        ktpData,
        ktpRef,
      });
      if (evalLamaran.allow) {
        lamaranAutoValid.attempted = true;
        try {
          const toggleResp = await sendTabMessageSafe(targetTabId, {
            type: "SET_SURAT_LAMARAN_VALID",
            buttonText: docSurat.buttonText,
          });
          lamaranAutoValid.ok = Boolean(toggleResp?.ok);
          lamaranAutoValid.alreadyValid = Boolean(toggleResp?.alreadyValid);
          lamaranAutoValid.reason = toggleResp?.reason || evalLamaran.reason;
          if (toggleResp?.ok) {
            out.appendChild(
              renderFindingCard({
                severity: "MS",
                title: toggleResp.alreadyValid
                  ? "✓ Surat Lamaran Sudah Berstatus Valid"
                  : "✅ Surat Lamaran Otomatis Dicentang Valid",
                detail: `${evalLamaran.reason} Klik SUBMIT VERIFIKASI tetap manual.`,
              })
            );
          } else {
            out.appendChild(
              renderFindingCard({
                severity: "INFO",
                title: "Auto-Centang Valid Surat Lamaran Gagal di Halaman SSCASN",
                detail: `${toggleResp?.reason || "Toggle tidak berubah"} — centang manual di halaman SSCASN.`,
              })
            );
          }
        } catch (err) {
          lamaranAutoValid.reason = err.message;
          out.appendChild(
            renderFindingCard({
              severity: "INFO",
              title: "Auto-Centang Valid Surat Lamaran Gagal",
              detail: `${err.message} — centang manual di halaman SSCASN.`,
            })
          );
        }
      } else {
        lamaranAutoValid.reason = evalLamaran.reason;
        const slHasAlert = (lamaranData.findings || []).some(
          (f) => f.severity === "TMS" || f.severity === "WARN"
        );
        if (!slHasAlert) {
          out.appendChild(
            renderFindingCard({
              severity: "INFO",
              title: "Toggle Valid Surat Lamaran Tidak Dicentang Otomatis",
              detail: evalLamaran.reason,
            })
          );
        }
      }
    }

    // Guarded auto-select Alasan Tidak Valid dropdown for Surat Lamaran ONLY when clearly TMS (never fills textarea!)
    if (
      !lamaranAutoValid.ok &&
      docSurat?.mode === "modal_button" &&
      lamaranData?.ok &&
      window.VerdokRulesEngine?.evaluateSuratLamaranAutoTmsReason
    ) {
      const evalSlTms = window.VerdokRulesEngine.evaluateSuratLamaranAutoTmsReason({
        lamaranData,
      });
      await tryAutoSelectTmsReason({
        tabId: targetTabId,
        docKind: "surat_lamaran",
        doc: docSurat,
        evalTms: evalSlTms,
        out,
      });
    }

    // Identity Cross-Check Matrix Card (right below verdict banner)
    out.prepend(
      renderIdentityMatrixCard({
        ktpRef,
        ktpRaw,
        sscasn: sscasnIdentity,
        transkrip: transkripData?.identity || {},
        lamaran: lamaranData?.identity || {},
        ktpCc: ktpData?.cross_check || null,
        transkripCc: transkripData?.cross_check || null,
        lamaranCc: lamaranData?.cross_check || null,
      })
    );

    // Compute structured cross-check stats for Auto SLTA skip evaluation
    // Note: tempat_lahir is intentionally excluded (Bahan Verdok Slide 7: bukan alasan TMS)
    const matrixKeys = ["tgl_lahir", "nama", "nik"];
    const sscasnMismatchFields = [];
    const ktpOcrSuspectedFields = [];
    let matrixWarnCount = 0;
    for (const key of matrixKeys) {
      let sscStatus = ktpData?.cross_check?.fields?.[key]?.status || "skipped";
      if (
        key === "tgl_lahir" &&
        ktpRef.tgl_lahir &&
        sscasnIdentity.tgl_lahir_ijazah &&
        ktpRef.tgl_lahir !== sscasnIdentity.tgl_lahir_ijazah
      ) {
        sscStatus = "mismatch";
      }
      const trStatus = transkripData?.cross_check?.fields?.[key]?.status || "skipped";
      const lmStatus = lamaranData?.cross_check?.fields?.[key]?.status || "skipped";

      if (sscStatus === "mismatch") {
        // 3-way consensus guard: if SSCASN, Transkrip, and Lamaran ALL agree on nama
        // and only e-KTP OCR disagreed, do NOT auto-skip — stop for visual check.
        if (key === "nama" && trStatus === "match" && lmStatus === "match") {
          ktpOcrSuspectedFields.push(key);
        } else {
          sscasnMismatchFields.push(key);
          matrixWarnCount += 1;
        }
      }
      if (trStatus === "mismatch") {
        matrixWarnCount += 1;
      }
      if (lmStatus === "mismatch") {
        matrixWarnCount += 1;
      }
    }

    const elapsedSec = ((performance.now() - tStart) / 1000).toFixed(2);

    const usiaTmsBanner = usiaChecks.some((u) => u.severity === "TMS");
    const nonSltaLevel = transkripData?.checks?.non_slta_level || "";

    // Final Verdict Banner
    out.prepend(
      renderFindingCard({
        severity: hasTms ? "TMS" : hasWarn ? "WARN" : "MS",
        title: usiaTmsBanner
          ? "⛔ TAHAN! USIA TMS — JANGAN VALIDKAN TRANSKRIP / JANGAN SUBMIT MS!"
          : nonSltaLevel
          ? `⛔ TAHAN! BUKAN SLTA (${nonSltaLevel}) — JANGAN VALIDKAN TRANSKRIP / JANGAN SUBMIT MS!`
          : hasTms
          ? "⛔ REKOMENDASI: POTENSI TMS — Cek detail di bawah!"
          : hasWarn
          ? "⚠️ REKOMENDASI: CEK VISUAL MANUAL (ada catatan / beda data)"
          : "✅ REKOMENDASI: MS (Identitas & dokumen cocok — cek sekilas TTD & meterai lalu Submit sendiri)",
        detail: `Mode Cepat SLTA selesai dalam ${elapsedSec} dtk (OpenVINO paralel). Keputusan & klik Submit tetap 100% di tanganmu.`,
      })
    );
    const finalStatusText = `⚡ Mode Cepat SLTA selesai dalam ${elapsedSec} dtk!`;
    if (statusEl) statusEl.textContent = finalStatusText;
    if (tabCtx) tabCtx.pageStatusText = finalStatusText;

    // Fire visual highlighting ("arsir stabilo") asynchronously AFTER verdict & Auto-Valid render (zero latency impact!)
    const sltaHlJobs = [];
    if (ktpData?.ok) {
      sltaHlJobs.push({
        kind: "ktp",
        ktpImgUrl: ktpRes?.ktpImgUrl || expandKtpRes?.ktpImgUrl || docKtp?.url || "",
        ocrData: ktpData,
        overrides: buildHighlightOverrides({ docType: "ktp", usiaChecks, ocrData: ktpData }),
      });
    }
    if (transkripData?.ok) {
      sltaHlJobs.push({
        kind: "pdf",
        buttonText: docTranskrip?.buttonText || "",
        sourceUrl: dnBlobResp?.sourceUrl || "",
        docType: "transkrip_slta",
        ocrData: transkripData,
        overrides: buildHighlightOverrides({ docType: "transkrip_slta", usiaChecks, ocrData: transkripData }),
      });
    }
    if (lamaranData?.ok) {
      sltaHlJobs.push({
        kind: "pdf",
        buttonText: docSurat?.buttonText || "",
        sourceUrl: slBlobResp?.sourceUrl || "",
        docType: "surat_lamaran",
        ocrData: lamaranData,
        overrides: buildHighlightOverrides({ docType: "surat_lamaran", ocrData: lamaranData }),
      });
    }
    if (sltaHlJobs.length > 0) {
      void applyVisualHighlightsAsync({ tabId: targetTabId, jobs: sltaHlJobs });
    }

    const summary = {
      ok: true,
      hasTms,
      hasWarn,
      docFetchFailed,
      sscasnMismatchFields,
      ktpOcrSuspectedFields,
      matrixWarnCount,
      elapsedSec,
      applicantKey: ctxIdentity.nik || ktpRef.nik || ctxMeta.no_register || "",
    };

    let cacheEntry = null;
    if (targetTabId) {
      cacheEntry = {
        tabId: targetTabId,
        stage: "ready",
        applicantKey: summary.applicantKey,
        nik: ctxIdentity.nik || ktpRef.nik || "",
        noRegister: ctxMeta.no_register || "",
        identity: {
          ...ctxIdentity,
          nik: ctxIdentity.nik || ktpRef.nik || "",
        },
        meta: { ...ctxMeta },
        pageStatusText: finalStatusText,
        formSnapshot: { ...ctxForm },
        detectedDocs: Array.isArray(pageDocs) ? pageDocs.slice() : [],
        quickResultNodes: Array.from(out?.children || []),
        verifResultNodes: tabCtx
          ? (tabCtx.verifResultNodes || []).slice()
          : Array.from($("verifResults")?.children || []),
        checklistNodes: tabCtx
          ? (tabCtx.checklistNodes || []).slice()
          : Array.from($("formasiChecklist")?.children || []),
        summary,
        errorText: "",
        updatedAt: Date.now(),
      };
      if (!(isBackground && isSltaOcrTabClosed(targetTabId))) {
        tabResultsCache.set(targetTabId, cacheEntry);
      }
    }

    return {
      ...summary,
      cacheEntry,
    };
  } catch (err) {
    lastOcrOnline = false;
    if (statusEl) statusEl.textContent = `Error Mode Cepat SLTA: ${err.message}`;
    if (isBackground && targetTabId && !isSltaOcrTabClosed(targetTabId)) {
      tabResultsCache.set(targetTabId, {
        tabId: targetTabId,
        stage: "error",
        errorText: err.message,
        updatedAt: Date.now(),
      });
    }
    return { ok: false, error: err.message };
  } finally {
    if (loader) loader.classList.add("hidden");
    if (btn) btn.disabled = false;
  }
}

  const S1_HUNT_ANALYZE_TIMEOUT_MS = 45000;
  const s1ActiveAbortCtrls = new Set();
  let s1RequestEpoch = 0;

  function registerS1AbortController(timeoutMs = 0) {
    if (typeof AbortController !== "function") {
      const sig =
        timeoutMs > 0 && typeof AbortSignal?.timeout === "function"
          ? AbortSignal.timeout(timeoutMs)
          : undefined;
      return { ctrl: null, signal: sig, cleanup: () => {} };
    }
    const ctrl = new AbortController();
    s1ActiveAbortCtrls.add(ctrl);
    let timeoutId = null;
    if (timeoutMs > 0) {
      timeoutId = setTimeout(() => {
        try {
          ctrl.abort();
        } catch {
          // ignore abort error
        }
      }, timeoutMs);
    }
    return {
      ctrl,
      signal: ctrl.signal,
      cleanup: () => {
        if (timeoutId) {
          clearTimeout(timeoutId);
          timeoutId = null;
        }
        s1ActiveAbortCtrls.delete(ctrl);
      },
    };
  }

  function abortAllS1Requests() {
    s1RequestEpoch += 1;
    for (const ctrl of Array.from(s1ActiveAbortCtrls)) {
      try {
        ctrl.abort();
      } catch {
        // ignore abort error
      }
    }
    s1ActiveAbortCtrls.clear();
  }

  // --- Mode Cepat S-1 Formasi Umum (Pipelined Parallel: e-KTP + Transkrip/Akreditasi + Surat Lamaran) ---
  async function runQuickS1Check(prefetchedData = null, opts = {}) {
    const validPrefetch = prefetchedData && Array.isArray(prefetchedData.docs) ? prefetchedData : null;
    const isBackground = Boolean(opts?.background);
    const explicitTabId = opts?.tabId || null;
    const onProgress = typeof opts?.onProgress === "function" ? opts.onProgress : null;
    const prefetchedTranskripBlob = opts?.prefetchedTranskripBlob?.ok ? opts.prefetchedTranskripBlob : null;
    const prefetchedTranskripOcr = opts?.prefetchedTranskripOcr?.ok ? opts.prefetchedTranskripOcr : null;
    const prefetchedLamaranBlob = opts?.prefetchedLamaranBlob?.ok ? opts.prefetchedLamaranBlob : null;
    const prefetchedLamaranOcr = opts?.prefetchedLamaranOcr?.ok ? opts.prefetchedLamaranOcr : null;
    const deferPageMutations = Boolean(opts?.deferPageMutations);
    const myEpoch = s1RequestEpoch;
    const tStart = performance.now();
    const btn = !isBackground ? $("btnQuickSlta") : null;
    const out = isBackground ? document.createElement("div") : $("sltaQuickResults");
    const statusEl = !isBackground ? $("pageStatus") : null;
    const loader = !isBackground ? $("sltaLoader") : null;
    const loaderText = !isBackground ? $("sltaLoaderText") : null;
    if (btn) btn.disabled = true;
    if (out) out.innerHTML = "";
    if (loader) loader.classList.remove("hidden");
    const initProgressText = "⚡ Membaca biodata S-1 & meluncurkan scan paralel...";
    if (loaderText) loaderText.textContent = initProgressText;
    if (onProgress) onProgress(initProgressText);
    if (statusEl) statusEl.textContent = "";

    let targetTabId = explicitTabId;
    const tabCtx = isBackground
      ? {
          tabId: targetTabId,
          identity: {
            nik: "",
            nama: "",
            tempat_lahir: "",
            tgl_lahir: "",
            tempat_lahir_ijazah: "",
            tgl_lahir_ijazah: "",
          },
          meta: {
            no_register: "",
            tgl_lulus: "",
            tahun_lulus: "",
            ipk: "",
            prodi: "",
            jabatan: "",
            jenis_formasi: "",
            lokasi_formasi: "",
            perguruan_tinggi: "",
            meterai_info: "",
            koreksi_info: {
              is_koreksi: false,
              alasan_verif_sebelumnya: "",
              alasan_supervisi: "",
              is_koreksi_akreditasi: false,
            },
            doc_valid_status: {
              ktp_valid: null,
              transkrip_valid: null,
              surat_lamaran_valid: null,
            },
          },
          formSnapshot: {
            formasi: "Umum",
            jenjang: "S-1",
            jabatan: "",
            prodi: "",
            tglKtp: "",
            tglIjazah: "",
            ipk: "",
            tglLulus: "",
            youtube: "",
          },
          detectedDocs: [],
          verifResultNodes: [],
          checklistNodes: [],
          pageStatusText: "",
          errorText: "",
        }
      : null;

    try {
      const readRes = await readFromActiveTab(validPrefetch, {
        tabId: targetTabId,
        targetCtx: tabCtx,
        syncActivePanel: !isBackground,
        skipGuardSync: deferPageMutations,
      });
      if (isBackground && readRes && !readRes.ok) {
        if (targetTabId && !isSltaOcrTabClosed(targetTabId)) {
          tabResultsCache.set(targetTabId, {
            tabId: targetTabId,
            mode: "s1",
            stage: "error",
            errorText: readRes.error || "Gagal membaca halaman.",
            updatedAt: Date.now(),
          });
        }
        return { ok: false, error: readRes.error || "Gagal membaca halaman." };
      }
      if (!targetTabId && readRes?.tabId) {
        targetTabId = readRes.tabId;
      }
      if (deferPageMutations && myEpoch !== s1RequestEpoch) {
        return { ok: false, aborted: true, error: "Dibatalkan." };
      }

      const ctxIdentity = tabCtx ? tabCtx.identity : CURRENT_SSCASN_IDENTITY;
      const ctxMeta = tabCtx ? tabCtx.meta : CURRENT_APPLICANT_META;
      const ctxForm = tabCtx
        ? tabCtx.formSnapshot
        : {
            formasi: ($("inFormasi")?.value || "Umum").trim() || "Umum",
            jenjang: ($("inJenjang")?.value || "").trim(),
            jabatan: ($("inJabatan")?.value || "").trim(),
            prodi: ($("inProdi")?.value || "").trim(),
            tglKtp: ($("inTglKtp")?.value || "").trim(),
            tglIjazah: ($("inTglIjazah")?.value || "").trim(),
            ipk: ($("inIpk")?.value || "").trim(),
            tglLulus: ($("inTglLulus")?.value || "").trim(),
            youtube: ($("inYoutube")?.value || "").trim(),
          };

      const formasi = (ctxForm.formasi || "Umum").trim() || "Umum";
      const jabatan = (ctxForm.jabatan || ctxMeta.jabatan || "").trim();
      const prodi = (ctxForm.prodi || ctxMeta.prodi || "").trim();
      const ipk = (ctxForm.ipk || ctxMeta.ipk || "").trim();
      const jenjang = (ctxForm.jenjang || inferJenjang(prodi)).trim();

      // Strict S-1 Formasi Umum guard (rejects Cum Laude, Disabilitas, OAP, D-IV, D-III, S-2, SLTA)
      const s1Eligibility = window.VerdokRulesEngine?.isS1UmumApplicant
        ? window.VerdokRulesEngine.isS1UmumApplicant({ formasi, jenjang, jabatan, prodi }, RULES)
        : { ok: formasi === "Umum" && jenjang === "S-1", reason: "" };
      if (!s1Eligibility.ok) {
        out.appendChild(
          renderFindingCard({
            severity: "WARN",
            title: "Bukan Pelamar S-1 Formasi Umum",
            detail: `${s1Eligibility.reason} Mode Cepat S-1 khusus untuk S-1 Formasi Umum saja (bukan Formasi Khusus / D-IV / D-III / SLTA / S-2).`,
          })
        );
        const skipStatus = `⚠️ Dilewati: ${s1Eligibility.reason}`;
        if (statusEl) statusEl.textContent = skipStatus;
        if (tabCtx) tabCtx.pageStatusText = skipStatus;
        return { ok: false, nonS1OrKhusus: true, error: s1Eligibility.reason };
      }

      if (tabCtx) {
        tabCtx.formSnapshot.jenjang = "S-1";
        ctxForm.jenjang = "S-1";
        runVerification({ tabId: targetTabId, targetCtx: tabCtx, syncActivePanel: false, skipGuardSync: deferPageMutations });
      } else {
        $("inJenjang").value = "S-1";
        ctxForm.jenjang = "S-1";
        runVerification({ tabId: targetTabId, skipGuardSync: deferPageMutations });
      }

      const online = await checkOcrHealth();
      if (!online) {
        const msg = formatOcrUnavailableMessage();
        out.appendChild(
          renderFindingCard({
            severity: "WARN",
            title: lastOcrErrorKind === "timeout" ? "Local OCR Server Sibuk/Timeout" : "Local OCR Server Offline",
            detail:
              lastOcrErrorKind === "timeout"
                ? "Usia, Prodi & IPK SSCASN sudah dicek di bawah, tapi server OCR di http://127.0.0.1:8765 tidak sempat merespons (sedang sibuk). Coba scan ulang sebentar lagi."
                : "Usia, Prodi & IPK SSCASN sudah dicek di bawah, tapi scan e-KTP, Transkrip+Akreditasi & Surat Lamaran butuh ./start.sh menyala di http://127.0.0.1:8765.",
          })
        );
        if (isBackground && targetTabId && !isSltaOcrTabClosed(targetTabId)) {
          tabResultsCache.set(targetTabId, {
            tabId: targetTabId,
            mode: "s1",
            stage: "error",
            errorText: msg,
            updatedAt: Date.now(),
          });
        }
        return { ok: false, isNetworkOrServerError: true, error: msg };
      }

      if (!targetTabId) {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab?.id) return { ok: false, error: "Tab aktif tidak ditemukan." };
        targetTabId = tab.id;
      }
      if (!isBackground && targetTabId) {
        currentActiveTabId = targetTabId;
      }
      const tab = { id: targetTabId };

      const pageDocs = tabCtx ? tabCtx.detectedDocs : DETECTED_PAGE_DOCS;
      const docKtp = pageDocs.find((d) => d.docType === "ktp");
      const docTranskrip = pageDocs.find((d) => d.docType === "transkrip");
      const docSurat = pageDocs.find((d) => d.docType === "surat_lamaran");

      let hasTms = false;
      let hasWarn = false;
      let docFetchFailed = false;

      const sscasnIdentity = {
        nik: ctxIdentity.nik || "",
        nama: ctxIdentity.nama || "",
        tempat_lahir: ctxIdentity.tempat_lahir || "",
        tgl_lahir: ctxForm.tglKtp || ctxIdentity.tgl_lahir || "",
        tgl_lahir_ijazah: ctxForm.tglIjazah || ctxIdentity.tgl_lahir_ijazah || "",
      };

      const initialRef = {
        nik: sscasnIdentity.nik,
        nama: sscasnIdentity.nama,
        tempat_lahir: sscasnIdentity.tempat_lahir,
        tgl_lahir: sscasnIdentity.tgl_lahir,
      };

      const tglLulusVal = (ctxForm.tglLulus || ctxMeta.tgl_lulus || "").trim();
      const tahunLulusVal = (ctxMeta.tahun_lulus || (tglLulusVal ? tglLulusVal.slice(0, 4) : "")).trim();
      const perguruanTinggiVal = cleanMetaField(ctxMeta.perguruan_tinggi);
      const s1TranskripRef = {
        ...initialRef,
        ipk: String(ipk || "").trim(),
        prodi: String(prodi || "").trim(),
        perguruan_tinggi: perguruanTinggiVal,
        jabatan: String(jabatan || "").trim(),
        tgl_lulus: tglLulusVal,
        tahun_lulus: tahunLulusVal,
      };

      const koreksiInfo = ctxMeta.koreksi_info || {};
      const docValidStatus = ctxMeta.doc_valid_status || {};
      const koreksiFocus = Boolean(opts?.koreksiFocus ?? isS1KoreksiModeActive());
      const koreksiNoteText = `${koreksiInfo.alasan_supervisi || ""} ${koreksiInfo.alasan_verif_sebelumnya || ""}`;
      const koreksiMentionsOtherDocs =
        /\b(?:e-?ktp|ktp|lamaran|pernyataan|meterai|identitas|usia|tgl\s*lahir|tanggal\s*lahir)\b/i.test(
          koreksiNoteText
        );
      const skipNonTranskripInKoreksi = Boolean(
        koreksiFocus &&
          koreksiInfo.is_koreksi === true &&
          docValidStatus.surat_lamaran_valid === true &&
          !koreksiMentionsOtherDocs
      );

      const doneFlags = {
        ktp: skipNonTranskripInKoreksi,
        tr: false,
        sl: skipNonTranskripInKoreksi,
      };
      const updateProgressText = () => {
        let nextText = "";
        if (skipNonTranskripInKoreksi) {
          nextText = doneFlags.tr
            ? "🔄 Mode Koreksi S-1: Transkrip+Akred ✓"
            : "🔄 Mode Koreksi S-1: fokus scan Transkrip+Akreditasi (Lamaran sudah Valid)...";
        } else {
          const p = [
            doneFlags.ktp ? "KTP ✓" : "KTP…",
            doneFlags.tr ? "Transkrip+Akred ✓" : "Transkrip+Akred…",
            doneFlags.sl ? "Lamaran ✓" : "Lamaran…",
          ];
          nextText = `⚡ Scan S-1 paralel: ${p.join(" | ")}`;
        }
        if (loaderText) loaderText.textContent = nextText;
        if (onProgress) onProgress(nextText);
      };

      const postBlobToOcr = async (blobResp, docType, referenceObj, flagKey) => {
        if (deferPageMutations && myEpoch !== s1RequestEpoch) {
          const abortErr = new Error("Dibatalkan.");
          abortErr.isAborted = true;
          throw abortErr;
        }
        const ext = (blobResp.contentType || "").includes("pdf")
          ? "pdf"
          : (blobResp.contentType || "").includes("jpeg")
          ? "jpg"
          : "png";
        const file = await base64ToFile(blobResp.base64, blobResp.contentType, `s1_${docType}.${ext}`);
        const fd = new FormData();
        fd.append("file", file);
        fd.append("doc_type", docType);
        fd.append("formasi", "Umum");
        if (referenceObj && Object.values(referenceObj).some(Boolean)) {
          fd.append("reference_json", JSON.stringify(referenceObj));
        }
        const reqAbort = registerS1AbortController(deferPageMutations ? S1_HUNT_ANALYZE_TIMEOUT_MS : 0);
        try {
          const fetchOpts = { method: "POST", body: fd };
          if (reqAbort.signal) fetchOpts.signal = reqAbort.signal;
          const ocrResp = await fetch(`${OCR_SERVER}/analyze`, fetchOpts);
          if (!ocrResp.ok) {
            const httpErr = new Error(`OCR HTTP ${ocrResp.status}`);
            httpErr.httpStatus = ocrResp.status;
            httpErr.isNetworkOrServerError = ocrResp.status >= 500;
            throw httpErr;
          }
          const ocrData = await ocrResp.json();
          doneFlags[flagKey] = true;
          updateProgressText();
          return ocrData;
        } catch (err) {
          if (err && typeof err === "object" && typeof err.isNetworkOrServerError !== "boolean") {
            err.isNetworkOrServerError = true;
          }
          throw err;
        } finally {
          reqAbort.cleanup();
        }
      };

      const fetchDocFromTab = async (doc, docOpts = {}) => {
        if (!doc) return { ok: false, missing: true, error: "Dokumen tidak ditemukan di halaman." };
        const msg =
          doc.mode === "modal_button"
            ? {
                type: "OPEN_AND_FETCH_DOC_BUTTON",
                buttonText: doc.buttonText,
                // Always keep PDF viewers open so verifier can visually inspect Transkrip, Akreditasi & Lamaran
                autoClose: false,
                excludeUrls: docOpts.excludeUrls || [],
              }
            : { type: "FETCH_DOC_BLOB", url: doc.url };
        return chrome.tabs.sendMessage(tab.id, msg);
      };

      updateProgressText();

      // 0) Expand KARTU TANDA PENDUDUK (KTP) accordion (skipped in Koreksi S-1 Transkrip-focus mode)
      const expandKtpPromise = skipNonTranskripInKoreksi
        ? Promise.resolve({ ok: false, skipped: true })
        : sendTabMessageSafe(tab.id, {
            type: "EXPAND_KTP_SECTION",
            waitForImg: !docKtp,
          }).catch((err) => ({ ok: false, error: err.message }));

      // 1) Fire e-KTP OCR immediately (skipped in Koreksi S-1 Transkrip-focus mode)
      const hasKtpOcrIdentityS1 = (ocrData) =>
        Boolean(ocrData?.identity?.nik || ocrData?.identity?.tgl_lahir || ocrData?.identity?.nama);
      const makeDirectKtpDocS1 = (url) => ({
        url,
        label: "e-KTP Pelamar (langsung dari halaman)",
        kind: "image",
        docType: "ktp",
        mode: "direct",
      });
      const ktpTask = skipNonTranskripInKoreksi
        ? Promise.resolve({ skipped: true, skipLabel: "Mode Koreksi S-1: e-KTP dilewati (fokus Akreditasi/Transkrip)" })
        : (async () => {
        let targetDocKtp = docKtp;
        let awaitedExpand = false;
        if (!targetDocKtp) {
          awaitedExpand = true;
          const expandResp = await expandKtpPromise;
          if (expandResp?.ktpImgUrl) {
            targetDocKtp = makeDirectKtpDocS1(expandResp.ktpImgUrl);
          }
        }
        const blobResp = await fetchDocFromTab(targetDocKtp);
        let firstResult = blobResp?.ok
          ? {
              data: await postBlobToOcr(blobResp, "ktp", initialRef, "ktp"),
              ktpImgUrl: targetDocKtp?.url || "",
            }
          : { errorResp: blobResp };

        if (!awaitedExpand && (firstResult.errorResp || !hasKtpOcrIdentityS1(firstResult.data))) {
          let expandResp = await expandKtpPromise;
          if (!expandResp?.ktpImgUrl) {
            expandResp = await sendTabMessageSafe(tab.id, {
              type: "EXPAND_KTP_SECTION",
              waitForImg: true,
            }).catch(() => null);
          }
          if (expandResp?.ktpImgUrl && expandResp.ktpImgUrl !== targetDocKtp?.url) {
            const retryDoc = makeDirectKtpDocS1(expandResp.ktpImgUrl);
            const retryBlob = await fetchDocFromTab(retryDoc);
            if (retryBlob?.ok) {
              return {
                data: await postBlobToOcr(retryBlob, "ktp", initialRef, "ktp"),
                ktpImgUrl: retryDoc.url,
              };
            }
          }
        }
        return firstResult;
      })().catch((err) => ({
        errorResp: {
          ok: false,
          error: err.message,
          isNetworkOrServerError: Boolean(err?.isNetworkOrServerError),
        },
      }));

      // 2) Simultaneously fetch Transkrip+Akreditasi and Surat Lamaran PDFs & fire OCR as bytes arrive
      let trOcrPromise = Promise.resolve({ errorResp: { ok: false, missing: true, error: "Dokumen tidak ditemukan." } });
      let slOcrPromise = Promise.resolve({ errorResp: { ok: false, missing: true, error: "Dokumen tidak ditemukan." } });

      const trBlobResp = prefetchedTranskripBlob
        ? prefetchedTranskripBlob
        : await fetchDocFromTab(docTranskrip).catch((err) => ({ ok: false, error: err.message }));
      if (prefetchedTranskripOcr) {
        doneFlags.tr = true;
        trOcrPromise = Promise.resolve({ data: prefetchedTranskripOcr });
      } else if (trBlobResp?.ok) {
        trOcrPromise = postBlobToOcr(trBlobResp, "transkrip", s1TranskripRef, "tr")
          .then((data) => ({ data }))
          .catch((err) => ({
            errorResp: {
              ok: false,
              error: err.message,
              isNetworkOrServerError: Boolean(err?.isNetworkOrServerError),
            },
          }));
      } else {
        doneFlags.tr = true;
        trOcrPromise = Promise.resolve({ errorResp: trBlobResp });
      }

      let slBlobResp = prefetchedLamaranBlob;
      if (skipNonTranskripInKoreksi) {
        doneFlags.sl = true;
        slOcrPromise = Promise.resolve({
          skipped: true,
          alreadyValid: true,
          skipLabel: "Surat Lamaran sudah berstatus Valid dari verifikasi sebelumnya (dilewati di Mode Koreksi S-1).",
        });
      } else if (prefetchedLamaranOcr) {
        doneFlags.sl = true;
        slOcrPromise = Promise.resolve({ data: prefetchedLamaranOcr });
      } else {
        const slExcludeUrls =
          trBlobResp?.ok && trBlobResp.sourceUrl
            ? [trBlobResp.sourceUrl]
            : [];
        if (!slBlobResp) {
          slBlobResp = await fetchDocFromTab(docSurat, { excludeUrls: slExcludeUrls }).catch((err) => ({
            ok: false,
            error: err.message,
          }));
        }
        const isDuplicateSlOfTr = (resp) =>
          Boolean(
            trBlobResp?.ok &&
              resp?.ok &&
              ((resp.sourceUrl && resp.sourceUrl === trBlobResp.sourceUrl) ||
                (trBlobResp.base64 &&
                  trBlobResp.base64.length >= 2048 &&
                  resp.base64 &&
                  resp.base64 === trBlobResp.base64))
          );
        if (isDuplicateSlOfTr(slBlobResp)) {
          await new Promise((r) => setTimeout(r, 350));
          const retryExclude = Array.from(new Set([...slExcludeUrls, slBlobResp.sourceUrl].filter(Boolean)));
          const slRetry = await fetchDocFromTab(docSurat, { excludeUrls: retryExclude }).catch((err) => ({
            ok: false,
            error: err.message,
          }));
          if (slRetry?.ok) slBlobResp = slRetry;
        }
        const duplicateViewerUrl = isDuplicateSlOfTr(slBlobResp);
        if (slBlobResp?.ok && !duplicateViewerUrl) {
          const s1LamaranRef = buildSuratLamaranRef(initialRef, "Umum", tabCtx);
          slOcrPromise = postBlobToOcr(slBlobResp, "surat_lamaran", s1LamaranRef, "sl")
            .then((data) => ({ data }))
            .catch((err) => ({
              errorResp: {
                ok: false,
                error: err.message,
                isNetworkOrServerError: Boolean(err?.isNetworkOrServerError),
              },
            }));
        } else {
          doneFlags.sl = true;
          slOcrPromise = Promise.resolve({
            errorResp: duplicateViewerUrl
              ? { ok: false, error: "PDF viewer masih menampilkan Transkrip (bukan Surat Lamaran) — buka manual lalu scan ulang." }
              : slBlobResp,
          });
        }
      }

      updateProgressText();
      const [ktpRes, trRes, slRes, expandKtpRes] = await Promise.all([ktpTask, trOcrPromise, slOcrPromise, expandKtpPromise]);
      if (deferPageMutations && myEpoch !== s1RequestEpoch) {
        return { ok: false, aborted: true, error: "Dibatalkan." };
      }

      const ocrServerErrRes = [ktpRes, trRes, slRes].find((r) => r?.errorResp?.isNetworkOrServerError);
      if (deferPageMutations && ocrServerErrRes) {
        return {
          ok: false,
          isNetworkOrServerError: true,
          error: ocrServerErrRes.errorResp.error || "Local OCR Server bermasalah.",
        };
      }

      const ktpData = ktpRes?.data || null;
      const transkripData = trRes?.data || null;
      const lamaranData = slRes?.data || null;
      const ktpRaw = ktpData?.identity || {};

      const ktpRef = {
        nik: sscasnIdentity.nik || ktpRaw.nik || "",
        nama: sscasnIdentity.nama || ktpRaw.nama || "",
        tempat_lahir: sscasnIdentity.tempat_lahir || ktpRaw.tempat_lahir || "",
        tgl_lahir: sscasnIdentity.tgl_lahir || ktpRaw.tgl_lahir || "",
      };

      const refChanged =
        ktpRef.nik !== initialRef.nik ||
        ktpRef.nama !== initialRef.nama ||
        ktpRef.tempat_lahir !== initialRef.tempat_lahir ||
        ktpRef.tgl_lahir !== initialRef.tgl_lahir;
      let crosscheckServerErr = "";
      if (refChanged) {
        const reconcile = async (docData, docType) => {
          if (!docData?.identity) return;
          const ccAbort = registerS1AbortController(deferPageMutations ? S1_HUNT_ANALYZE_TIMEOUT_MS : 0);
          try {
            const fetchOpts = {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ doc_type: docType, identity: docData.identity, reference: ktpRef }),
            };
            if (ccAbort.signal) fetchOpts.signal = ccAbort.signal;
            const ccResp = await fetch(`${OCR_SERVER}/crosscheck`, fetchOpts);
            if (ccResp.ok) {
              const newCc = await ccResp.json();
              const oldCcTitles = new Set((docData.cross_check?.findings || []).map((f) => f.title));
              docData.findings = (docData.findings || []).filter((f) => !oldCcTitles.has(f.title));
              if (newCc.findings?.length) docData.findings.push(...newCc.findings);
              docData.cross_check = newCc;
            } else if (ccResp.status >= 500) {
              crosscheckServerErr = `OCR HTTP ${ccResp.status} saat crosscheck`;
            }
          } catch (err) {
            crosscheckServerErr = err?.message || "Gagal menghubungi /crosscheck";
          } finally {
            ccAbort.cleanup();
          }
        };
        await Promise.all([
          reconcile(transkripData, "transkrip"),
          reconcile(lamaranData, "surat_lamaran"),
        ]);
        if (deferPageMutations && myEpoch !== s1RequestEpoch) {
          return { ok: false, aborted: true, error: "Dibatalkan." };
        }
        if (deferPageMutations && crosscheckServerErr) {
          return { ok: false, isNetworkOrServerError: true, error: crosscheckServerErr };
        }
      }

      const renderDocCard = (resObj, labelPrefix, preferredTmsId = "") => {
        if (resObj?.skipped) {
          out.appendChild(
            renderFindingCard({
              severity: resObj.alreadyValid ? "MS" : "INFO",
              title: resObj.alreadyValid
                ? `✓ ${labelPrefix} — Sudah Valid (Dilewati)`
                : `⏭️ ${labelPrefix} — Dilewati`,
              detail: resObj.skipLabel || "Dilewati di Mode Koreksi S-1 agar fokus Transkrip & Akreditasi.",
            })
          );
          return;
        }
        const err = resObj?.errorResp;
        if (err) {
          hasWarn = true;
          docFetchFailed = true;
          out.appendChild(
            renderFindingCard({
              severity: "WARN",
              title: err.missing
                ? `${labelPrefix}: Dokumen Tidak Ditemukan di Halaman`
                : `${labelPrefix}: Gagal Ambil Otomatis`,
              detail: err.missing
                ? "Pastikan kamu berada di halaman detail pelamar."
                : `${err.error || "error"} — cek manual langsung di layar SSCASN.`,
            })
          );
          return;
        }
        const ocrData = resObj.data;
        const findings = ocrData.findings || [];
        const tmsItem = findings.find((f) => f.severity === "TMS");
        const warnItem = findings.find((f) => f.severity === "WARN");
        if (tmsItem) hasTms = true;
        else if (warnItem) hasWarn = true;

        const summarySev = tmsItem ? "TMS" : warnItem ? "WARN" : "MS";
        const tmsIds = collectCardTmsIds(findings, preferredTmsId);
        const tierTag = ocrData.ocr_tier === "verified_v5" ? " • ✓v5" : ocrData.cached ? " • cache" : "";
        out.appendChild(
          renderFindingCard({
            severity: summarySev,
            title: `${labelPrefix} (${ocrData.page_count || 0} hal${tierTag}) — ${summarySev}`,
            findings,
            quoteSummary: buildDocQuoteSummary(ocrData),
            detail: "Selesai dipindai.",
            tms_id: tmsIds[0] || "",
            tms_ids: tmsIds,
          })
        );
      };

      // 1. S-1 Core Eligibility Checks: Usia (18-35) + Prodi (vs Pengumuman/Kompulir) + IPK (>= 2,75)
      const ocrTrDobS1 = transkripData?.identity?.tgl_lahir || "";
      const usiaChecks = window.VerdokRulesEngine.checkUsia(
        ktpRef.tgl_lahir || (!sscasnIdentity.tgl_lahir_ijazah ? ocrTrDobS1 : ""),
        sscasnIdentity.tgl_lahir_ijazah,
        "S-1",
        RULES
      );
      if (ocrTrDobS1 && ktpRef.tgl_lahir && ocrTrDobS1 !== ktpRef.tgl_lahir) {
        const ocrTrUsiaS1 = window.VerdokRulesEngine.checkUsia(ocrTrDobS1, "", "S-1", RULES);
        if (ocrTrUsiaS1.some((u) => u.severity === "TMS")) {
          usiaChecks.push({
            severity: "WARN",
            title: `Tgl Lahir OCR Transkrip (${ocrTrDobS1}) Melampaui Batas Usia S-1!`,
            detail: `Tgl Lahir pada scan Transkrip (${ocrTrDobS1}) berbeda dengan KTP (${ktpRef.tgl_lahir}) dan melampaui batas usia S-1. Cek langsung scan e-KTP & Transkrip asli!`,
            tms_id: "",
          });
        }
      }

      const prodiCheck = window.VerdokRulesEngine.checkProdi(jabatan, prodi, "S-1", RULES);
      const { prodiOcrFound, prodiOcrCheck } = reconcileS1TranskripOcr({
        transkripData,
        jabatan,
        prodi,
        prodiCheck,
      });
      const ipkCheck = window.VerdokRulesEngine.checkIpk(ipk, "S-1");

      const coreFindings = [...usiaChecks, prodiCheck, ipkCheck];
      if (prodiOcrCheck && (prodiOcrCheck.severity !== "MS" || prodiCheck?.severity !== "MS")) {
        coreFindings.push({
          ...prodiOcrCheck,
          title: `OCR Prodi Transkrip ("${prodiOcrFound}"): ${prodiOcrCheck.title}`,
        });
      }
      coreFindings.forEach((f) => {
        if (f.severity === "TMS") hasTms = true;
        else if (f.severity === "WARN") hasWarn = true;
      });

      const coreTms = coreFindings.find((f) => f.severity === "TMS");
      const coreWarn = coreFindings.find((f) => f.severity === "WARN");
      const coreSev = coreTms ? "TMS" : coreWarn ? "WARN" : "MS";
      const coreTmsSrc =
        coreFindings.find((f) => f.severity === "TMS" && f.tms_id) ||
        coreFindings.find((f) => f.severity === "WARN" && f.tms_id);
      const gradTag = tglLulusVal || tahunLulusVal ? ` • Lulus ${tglLulusVal || tahunLulusVal}` : "";
      out.appendChild(
        renderFindingCard({
          severity: coreSev,
          title: `1. Syarat S-1 Umum (${jabatan || "Jabatan?"}${gradTag}) — ${coreSev}`,
          findings: coreFindings,
          detail: "Usia 18–35, Prodi & IPK SSCASN.",
          tms_id: coreTmsSrc?.tms_id || "",
        })
      );

      // 2-3. e-KTP & Transkrip + Akreditasi PT & Prodi
      const evalTrTms = window.VerdokRulesEngine?.evaluateTranskripAutoTmsReason
        ? window.VerdokRulesEngine.evaluateTranskripAutoTmsReason({
            usiaChecks,
            transkripData,
            prodiCheck,
            ipkCheck,
          })
        : null;
      renderDocCard(ktpRes, "2. e-KTP (Patokan Utama)");
      renderDocCard(trRes, "3. Transkrip Nilai + Akreditasi", evalTrTms?.select ? evalTrTms.tmsId : "");

      const commitTmsGuard = async () => {
        await pushTmsGuardContextToTab(tab.id, {
          applicantKey: ktpRef.nik || ctxIdentity.nik || ctxMeta.no_register || "",
          applicantNama: ktpRef.nama || sscasnIdentity?.nama || ctxIdentity?.nama || "",
          applicantTglLahir: ktpRef.tgl_lahir || sscasnIdentity?.tgl_lahir || ctxIdentity?.tgl_lahir || "",
          applicantTglLahirIjazah: sscasnIdentity?.tgl_lahir_ijazah || ctxIdentity?.tgl_lahir_ijazah || "",
          jabatan,
          jenjang: "S-1",
          formasi,
          jenisFormasi: ctxMeta?.jenis_formasi || "",
          lokasiFormasi: ctxMeta?.lokasi_formasi || "",
          prodi,
          perguruanTinggi: perguruanTinggiVal || "",
          ipk,
          tglLulus: tglLulusVal || "",
          tahunLulus: tahunLulusVal || "",
          mode: "replace",
          usiaChecks,
          prodiCheck,
          prodiOcrCheck,
          prodiOcrFound,
          ipkCheck,
          transkripData,
          lamaranData,
          ocrKtpDob: ktpRaw.tgl_lahir || "",
          ocrTranskripDob: ocrTrDobS1,
        });
      };

      const commitTranskripPageActions = async () => {
        let transkripAutoValid = { attempted: false, ok: false, alreadyValid: false, reason: "" };
        const autoValidEnabled = $("chkAutoValidTranskrip") ? $("chkAutoValidTranskrip").checked : true;
        if (
          autoValidEnabled &&
          docTranskrip?.mode === "modal_button" &&
          transkripData?.ok &&
          window.VerdokRulesEngine?.evaluateS1TranskripAutoValid
        ) {
          const evalRes = window.VerdokRulesEngine.evaluateS1TranskripAutoValid({
            usiaChecks,
            prodiCheck,
            prodiOcrCheck,
            ipkCheck,
            ktpData,
            transkripData,
            ktpRef,
            sscasnIdentity,
          });
          if (evalRes.allow) {
            transkripAutoValid.attempted = true;
            try {
              const toggleResp = await sendTabMessageSafe(tab.id, {
                type: "SET_DOC_VALID",
                buttonText: docTranskrip.buttonText,
              });
              transkripAutoValid.ok = Boolean(toggleResp?.ok);
              transkripAutoValid.alreadyValid = Boolean(toggleResp?.alreadyValid);
              transkripAutoValid.reason = toggleResp?.reason || evalRes.reason;
              if (toggleResp?.ok) {
                out.appendChild(
                  renderFindingCard({
                    severity: "MS",
                    title: toggleResp.alreadyValid
                      ? "✓ Transkrip + Akreditasi Sudah Berstatus Valid"
                      : "✅ Transkrip + Akreditasi S-1 Otomatis Dicentang Valid",
                    detail: `${evalRes.reason} Klik SUBMIT VERIFIKASI tetap manual.`,
                  })
                );
              } else {
                out.appendChild(
                  renderFindingCard({
                    severity: "INFO",
                    title: "Auto-Centang Valid Transkrip S-1 Gagal di Halaman SSCASN",
                    detail: `${toggleResp?.reason || "Toggle tidak berubah"} — centang manual di halaman SSCASN.`,
                  })
                );
              }
            } catch (err) {
              transkripAutoValid.reason = err.message;
              out.appendChild(
                renderFindingCard({
                  severity: "INFO",
                  title: "Auto-Centang Valid Transkrip S-1 Gagal",
                  detail: `${err.message} — centang manual di halaman SSCASN.`,
                })
              );
            }
          } else {
            transkripAutoValid.reason = evalRes.reason;
            const trHasAlert = (transkripData.findings || []).some(
              (f) => f.severity === "TMS" || f.severity === "WARN"
            );
            const coreHasAlert = coreFindings.some((f) => f.severity === "TMS" || f.severity === "WARN");
            if (!trHasAlert && !coreHasAlert) {
              out.appendChild(
                renderFindingCard({
                  severity: "INFO",
                  title: "Toggle Valid Transkrip S-1 Tidak Dicentang Otomatis",
                  detail: evalRes.reason,
                })
              );
            }
          }
        }

        // Guarded auto-select Alasan Tidak Valid dropdown for Transkrip S-1 ONLY on clear TMS (NEVER Kompulir/3l/4b WARN; NEVER fills textarea!)
        if (!transkripAutoValid.ok && docTranskrip?.mode === "modal_button" && evalTrTms) {
          await tryAutoSelectTmsReason({
            tabId: tab.id,
            docKind: "transkrip",
            doc: docTranskrip,
            evalTms: evalTrTms,
            out,
          });
        }
      };

      if (!deferPageMutations) {
        await commitTmsGuard();
        await commitTranskripPageActions();
      }

      // 4. Surat Lamaran & Pernyataan (100% same rules as SLTA!)
      renderDocCard(slRes, "4. Surat Lamaran & Pernyataan");

      const commitLamaranPageActions = async () => {
        let lamaranAutoValid = { attempted: false, ok: false, alreadyValid: false, reason: "" };
        const autoValidLamaranEnabled = $("chkAutoValidLamaran") ? $("chkAutoValidLamaran").checked : true;
        if (
          autoValidLamaranEnabled &&
          docSurat?.mode === "modal_button" &&
          lamaranData?.ok &&
          window.VerdokRulesEngine?.evaluateSuratLamaranAutoValid
        ) {
          const evalLamaran = window.VerdokRulesEngine.evaluateSuratLamaranAutoValid({
            lamaranData,
            ktpData,
            ktpRef,
          });
          if (evalLamaran.allow) {
            lamaranAutoValid.attempted = true;
            try {
              const toggleResp = await sendTabMessageSafe(tab.id, {
                type: "SET_SURAT_LAMARAN_VALID",
                buttonText: docSurat.buttonText,
              });
              lamaranAutoValid.ok = Boolean(toggleResp?.ok);
              lamaranAutoValid.alreadyValid = Boolean(toggleResp?.alreadyValid);
              lamaranAutoValid.reason = toggleResp?.reason || evalLamaran.reason;
              if (toggleResp?.ok) {
                out.appendChild(
                  renderFindingCard({
                    severity: "MS",
                    title: toggleResp.alreadyValid
                      ? "✓ Surat Lamaran Sudah Berstatus Valid"
                      : "✅ Surat Lamaran Otomatis Dicentang Valid",
                    detail: `${evalLamaran.reason} Klik SUBMIT VERIFIKASI tetap manual.`,
                  })
                );
              } else {
                out.appendChild(
                  renderFindingCard({
                    severity: "INFO",
                    title: "Auto-Centang Valid Surat Lamaran Gagal di Halaman SSCASN",
                    detail: `${toggleResp?.reason || "Toggle tidak berubah"} — centang manual di halaman SSCASN.`,
                  })
                );
              }
            } catch (err) {
              lamaranAutoValid.reason = err.message;
              out.appendChild(
                renderFindingCard({
                  severity: "INFO",
                  title: "Auto-Centang Valid Surat Lamaran Gagal",
                  detail: `${err.message} — centang manual di halaman SSCASN.`,
                })
              );
            }
          } else {
            lamaranAutoValid.reason = evalLamaran.reason;
            const slHasAlert = (lamaranData.findings || []).some(
              (f) => f.severity === "TMS" || f.severity === "WARN"
            );
            if (!slHasAlert) {
              out.appendChild(
                renderFindingCard({
                  severity: "INFO",
                  title: "Toggle Valid Surat Lamaran Tidak Dicentang Otomatis",
                  detail: evalLamaran.reason,
                })
              );
            }
          }
        }

        if (
          !lamaranAutoValid.ok &&
          docSurat?.mode === "modal_button" &&
          lamaranData?.ok &&
          window.VerdokRulesEngine?.evaluateSuratLamaranAutoTmsReason
        ) {
          const evalSlTms = window.VerdokRulesEngine.evaluateSuratLamaranAutoTmsReason({
            lamaranData,
          });
          await tryAutoSelectTmsReason({
            tabId: tab.id,
            docKind: "surat_lamaran",
            doc: docSurat,
            evalTms: evalSlTms,
            out,
          });
        }
      };

      if (!deferPageMutations) {
        await commitLamaranPageActions();
      }

      const { strictProdiIpk, strictLamaran } = getS1MsHuntTargets();
      const extraDocs = pageDocs.filter(
        (d) => d?.mode === "modal_button" && !["transkrip", "surat_lamaran"].includes(d.docType)
      );
      const strictMsEval = window.VerdokRulesEngine?.evaluateS1StrictMs
        ? window.VerdokRulesEngine.evaluateS1StrictMs({
            usiaChecks,
            prodiCheck,
            prodiOcrCheck,
            ipkCheck,
            ktpData,
            transkripData,
            lamaranData,
            ktpRef,
            sscasnIdentity,
            tglLulusRef: tglLulusVal,
            tahunLulusRef: tahunLulusVal,
            perguruanTinggiRef: perguruanTinggiVal,
            docFetchFailed,
            extraDocs,
            meteraiInfo: ctxMeta.meterai_info || "",
            strictProdiIpk,
            strictLamaran,
          })
        : { ok: false, reason: "Rules engine S-1 Strict MS tidak tersedia.", lamaranNeedsVisualCheck: false };

      // Identity Cross-Check Matrix Card (right below verdict banner)
      out.prepend(
        renderIdentityMatrixCard({
          ktpRef,
          ktpRaw,
          sscasn: sscasnIdentity,
          transkrip: transkripData?.identity || {},
          lamaran: lamaranData?.identity || {},
          ktpCc: ktpData?.cross_check || null,
          transkripCc: transkripData?.cross_check || null,
          lamaranCc: lamaranData?.cross_check || null,
        })
      );

      // Koreksi S-1 Akreditasi Summary Card (when in Koreksi mode or page has KOREKSI badge)
      if (koreksiFocus || koreksiInfo.is_koreksi) {
        const trChecks = transkripData?.checks || {};
        const trFindings = transkripData?.findings || [];
        const akredFinding = trFindings.find((f) => /akreditasi|ban-pt|lam-?pt|ptn|pts/i.test(`${f.title || ""} ${f.detail || ""}`));
        let akredStatusLine = "Perlu cek visual bukti Akreditasi pada Transkrip";
        let akredSev = "WARN";
        if (trChecks.akred_ptn_ms) {
          akredStatusLine = "✅ PTN Resmi (Auto-MS tanpa perlu SS Akreditasi)";
          akredSev = "MS";
        } else if (trChecks.akred_lookup_ms) {
          akredStatusLine = "✅ PTS Terverifikasi BAN-PT / LAM (Auto-MS)";
          akredSev = "MS";
        } else if (trChecks.akred_inline_ms) {
          akredStatusLine = "✅ Keterangan Akreditasi Inline Kuat pada Transkrip (MS)";
          akredSev = "MS";
        } else if (trChecks.akred_present && (!akredFinding || akredFinding.severity === "MS")) {
          akredStatusLine = "✅ Bukti / Sertifikat Akreditasi Terlampir (MS)";
          akredSev = "MS";
        } else if (akredFinding) {
          akredStatusLine = `${akredFinding.severity === "TMS" ? "⛔" : "⚠️"} ${akredFinding.title}`;
          akredSev = akredFinding.severity === "TMS" ? "TMS" : "WARN";
        }
        const detailParts = [`Akreditasi: ${akredStatusLine}`];
        if (koreksiInfo.alasan_supervisi) {
          detailParts.push(`Supervisi: ${koreksiInfo.alasan_supervisi}`);
        }
        if (koreksiInfo.alasan_verif_sebelumnya) {
          detailParts.push(`TMS sebelumnya: ${koreksiInfo.alasan_verif_sebelumnya}`);
        }
        if (docValidStatus.surat_lamaran_valid === true) {
          detailParts.push("Surat Lamaran: Sudah Valid (fokus koreksi di Transkrip saja).");
        } else if (docValidStatus.surat_lamaran_valid === false) {
          detailParts.push("Surat Lamaran: Belum Valid (ikut diperiksa di bawah).");
        }
        out.prepend(
          renderFindingCard({
            severity: akredSev,
            title: `🔄 KOREKSI S-1 — Status Akreditasi: ${akredSev}`,
            detail: detailParts.join(" • "),
          })
        );
      }

      const elapsedSec = ((performance.now() - tStart) / 1000).toFixed(2);

      const usiaTmsBannerS1 = usiaChecks.some((u) => u.severity === "TMS");

      // Final Verdict Banner
      out.prepend(
        renderFindingCard({
          severity: hasTms ? "TMS" : hasWarn ? "WARN" : "MS",
          title: usiaTmsBannerS1
            ? "⛔ TAHAN! USIA S-1 TMS — JANGAN VALIDKAN TRANSKRIP / JANGAN SUBMIT MS!"
            : hasTms
            ? "⛔ REKOMENDASI S-1: POTENSI TMS — Cek detail di bawah!"
            : hasWarn
            ? "⚠️ REKOMENDASI S-1: CEK VISUAL MANUAL (ada catatan / Kompulir / akreditasi)"
            : "✅ REKOMENDASI S-1: MS (Identitas, Prodi, IPK, Akreditasi PT/Prodi & Lamaran cocok — cek sekilas lalu Submit sendiri)",
          detail: `Mode Cepat S-1 selesai dalam ${elapsedSec} dtk (OpenVINO paralel). Keputusan & klik Submit tetap 100% di tanganmu.`,
        })
      );
      const finalStatusText = `⚡ Mode Cepat S-1 selesai dalam ${elapsedSec} dtk!`;
      if (statusEl) statusEl.textContent = finalStatusText;
      if (tabCtx) tabCtx.pageStatusText = finalStatusText;

      // Prepare visual highlighting ("arsir stabilo") jobs
      const s1HlJobs = [];
      if (ktpData?.ok) {
        s1HlJobs.push({
          kind: "ktp",
          ktpImgUrl: ktpRes?.ktpImgUrl || expandKtpRes?.ktpImgUrl || docKtp?.url || "",
          ocrData: ktpData,
          overrides: buildHighlightOverrides({ docType: "ktp", usiaChecks, ocrData: ktpData }),
        });
      }
      if (transkripData?.ok) {
        s1HlJobs.push({
          kind: "pdf",
          buttonText: docTranskrip?.buttonText || "",
          sourceUrl: trBlobResp?.sourceUrl || "",
          docType: "transkrip",
          ocrData: transkripData,
          overrides: buildHighlightOverrides({
            docType: "transkrip",
            usiaChecks,
            prodiCheck,
            prodiOcrCheck,
            ipkCheck,
            ocrData: transkripData,
          }),
        });
      }
      if (lamaranData?.ok) {
        s1HlJobs.push({
          kind: "pdf",
          buttonText: docSurat?.buttonText || "",
          sourceUrl: slBlobResp?.sourceUrl || "",
          docType: "surat_lamaran",
          ocrData: lamaranData,
          overrides: buildHighlightOverrides({ docType: "surat_lamaran", ocrData: lamaranData }),
        });
      }

      const commitHighlights = () => {
        if (s1HlJobs.length > 0) {
          void applyVisualHighlightsAsync({ tabId: tab.id, jobs: s1HlJobs });
        }
      };

      let pageActionsCommitted = !deferPageMutations;
      if (!deferPageMutations) {
        commitHighlights();
      }

      const commitPageActions = async () => {
        if (pageActionsCommitted) return;
        pageActionsCommitted = true;
        await commitTmsGuard();
        await commitTranskripPageActions();
        await commitLamaranPageActions();
        commitHighlights();
      };

      const transkripOk = Boolean(transkripData?.ok && !transkripData?.corrupt);
      const transkripMissingFinding = transkripOk ? getTranskripMissingTmsFinding(transkripData) : null;
      const transkripMissing = Boolean(transkripMissingFinding);
      const transkripPageCount = Number(transkripData?.page_count) || 0;
      const lamaranOk = Boolean(lamaranData?.ok && !lamaranData?.corrupt);
      const lamaranHuntTmsFinding = lamaranOk ? getSuratLamaranHuntTmsFinding(lamaranData) : null;

      const summary = {
        ok: true,
        hasTms,
        hasWarn,
        transkripOk,
        transkripMissing,
        transkripPageCount,
        transkripMissingReason: transkripMissingFinding?.title || "",
        lamaranOk,
        lamaranHuntTmsReason: lamaranHuntTmsFinding?.title || "",
        docFetchFailed,
        strictMsEval,
        commitPageActions,
        elapsedSec,
        applicantKey: ctxIdentity.nik || ktpRef.nik || ctxMeta.no_register || "",
      };

      let cacheEntry = null;
      if (targetTabId) {
        cacheEntry = {
          tabId: targetTabId,
          mode: "s1",
          stage: "ready",
          applicantKey: summary.applicantKey,
          nik: ctxIdentity.nik || ktpRef.nik || "",
          noRegister: ctxMeta.no_register || "",
          identity: {
            ...ctxIdentity,
            nik: ctxIdentity.nik || ktpRef.nik || "",
          },
          meta: {
            ...ctxMeta,
            koreksi_info: ctxMeta.koreksi_info ? { ...ctxMeta.koreksi_info } : undefined,
            doc_valid_status: ctxMeta.doc_valid_status ? { ...ctxMeta.doc_valid_status } : undefined,
          },
          pageStatusText: finalStatusText,
          formSnapshot: { ...ctxForm },
          detectedDocs: Array.isArray(pageDocs) ? pageDocs.slice() : [],
          quickResultNodes: Array.from(out?.children || []),
          verifResultNodes: tabCtx
            ? (tabCtx.verifResultNodes || []).slice()
            : Array.from($("verifResults")?.children || []),
          checklistNodes: tabCtx
            ? (tabCtx.checklistNodes || []).slice()
            : Array.from($("formasiChecklist")?.children || []),
          summary,
          errorText: "",
          updatedAt: Date.now(),
        };
        if (!(isBackground && isSltaOcrTabClosed(targetTabId))) {
          tabResultsCache.set(targetTabId, cacheEntry);
        }
      }

      return {
        ...summary,
        cacheEntry,
      };
    } catch (err) {
      lastOcrOnline = false;
      if (statusEl) statusEl.textContent = `Error Mode Cepat S-1: ${err.message}`;
      if (isBackground && targetTabId && !isSltaOcrTabClosed(targetTabId)) {
        tabResultsCache.set(targetTabId, {
          tabId: targetTabId,
          mode: "s1",
          stage: "error",
          errorText: err.message,
          updatedAt: Date.now(),
        });
      }
      return { ok: false, isNetworkOrServerError: Boolean(err?.isNetworkOrServerError), error: err.message };
    } finally {
      if (loader) loader.classList.add("hidden");
      if (btn) btn.disabled = false;
    }
  }

  // --- Unified Auto Orchestrator (SLTA Umum & S-1 Umum; Buka & Scan Otomatis, F5 & Submit 100% Manual) ---
  let autoMode = "slta"; // "slta" | "s1"
  let autoS1Jabatan = "ALL_S1";
  const AUTO_LIST_REFRESH_MAX_SWEEPS = Infinity; // tanpa batas
  const AUTO_LIST_POLL_INTERVAL_MS = 80;
  const AUTO_LIST_REFRESH_MIN_COOLDOWN_MS = 180;
  const AUTO_LIST_REFRESH_MAX_WAIT_MS = 650;
  const AUTO_LIST_BUTTON_DISABLED_RELOAD_MS = 3000;
  const AUTO_LIST_SILENT_CLICK_GUARD_MS = 1000;
  const AUTO_LIST_EMPTY_NO_BANNER_MS = 1200;
  const AUTO_LIST_FILTER_WAIT_MS = 6000;
  let autoSltaEnabled = false;
  let autoSltaInFlight = false;
  let autoSltaHandledDetailKey = "";
  let autoSltaListEmptyTicks = 0;
  let autoSltaListEmptySince = 0;
  let autoSltaFilterWaitStartedAt = 0;
  let autoSltaFilterAppliedOnList = false;
  let autoSltaFilterSettleUntil = 0;
  let autoSltaPreFilterNiks = [];
  let autoSltaCooldownUntil = 0;
  let autoSltaAwaitingRefreshUntil = 0;
  let autoSltaButtonWaitStartedAt = 0;
  let autoSltaLastKnownListNiks = [];
  let autoSltaLastClickGuard = { nik: "", until: 0 };
  let autoSltaSkippedNiks = new Set();
  let autoSltaRefreshSweepCount = 0;
  let autoSltaLastRefreshMethod = ""; // "" | "button" | "reload"
  let autoSltaSameNikAttemptCount = 0;
  let autoSltaLastAttemptedNik = "";
  let autoSltaPollTimer = null;
  let autoRapidBurstEnabled = false;
  let autoApiDirectEnabled = false;
  let autoPickOrder = "top"; // "top" | "random" | "bottom"
  let autoPickOrderExplicit = false;
  let autoGenderFilter = "auto"; // "auto" | "all" | "1" | "2"
  function normalizeAutoPickOrder(val) {
    const raw = String(val || "").toLowerCase().trim();
    if (raw === "bottom" || raw === "top" || raw === "random") return raw;
    return "top";
  }
  function normalizeAutoGenderFilter(val) {
    const raw = String(val ?? "").toLowerCase().trim();
    if (raw === "1" || raw === "l" || raw === "laki" || raw === "laki-laki" || raw === "male") return "1";
    if (raw === "2" || raw === "p" || raw === "perempuan" || raw === "female") return "2";
    if (raw === "all" || raw === "semua" || raw === "off" || raw === "none") return "all";
    return "auto";
  }
  const CLOSED_APPLICANT_TTL_MS = 24 * 60 * 60 * 1000;
  const CLOSED_APPLICANT_MAX_ITEMS = 500;
  let skipClosedApplicantEnabled = true;
  let closedSkippedApplicants = new Map(); // key (nik || reg:noRegister) -> { nik, noRegister, nama, closedAt }
  let pendingClosedApplicant = null;
  let s1TmsHuntEnabled = false;
  let s1TmsHuntMissingTranskrip = true;
  let s1TmsHunt1Page = false;
  let s1TmsHuntBiodata = false;
  let s1TmsHuntLamaran = false;
  let s1MsHuntEnabled = false;
  let s1MsHuntStrictProdiIpk = true;
  let s1MsHuntStrictLamaran = false;
  let s1KoreksiModeEnabled = false;
  const S1_HUNT_SKIPPED_MAX_ITEMS = 2000;
  const S1_HUNT_MAX_UNCHANGED_REFRESHES = 5;
  const S1_HUNT_UNCHANGED_BACKOFF_MS = 2000;
  const S1_HUNT_STUCK_EXIT_MS = 4000;
  let s1HuntSkippedNiks = new Set();
  let s1HuntSkippedRegs = new Set();
  let s1NonTargetSkippedNiks = new Set();
  let s1NonTargetSkippedRegs = new Set();
  let autoS1OpenedDetailFromList = false;
  let s1HuntSkippedCount = 0;
  let s1HuntLastSkipReason = "";
  let s1HuntSkipReasonCounts = new Map();
  let s1HuntPendingExit = null; // { key, since }
  let s1HuntUnchangedRefreshCount = 0;
  let s1HuntLastExhaustedSig = "";
  let autoNotifSoundEnabled = true;
  let autoLastNotifiedDetailKey = "";
  let notifAudioCtx = null;
  const MIN_STANDBY_TABS = 2;
  const MAX_STANDBY_TABS = 20;
  const DEFAULT_STANDBY_TABS = 5;
  const MAX_PREBOOK_TABS = 500;
  const PRELOCK_BATCH_MAX_WINS = 10;
  const PREBOOK_LOCK_DURATION_MS = 30 * 60 * 1000;
  const PREBOOK_RENEW_AT_MS = 26 * 60 * 1000;
  const PREBOOK_RECLAIM_DELAY_MS = 100;
  const PREBOOK_RECLAIM_GRACE_MS = 45 * 1000;
  const PREBOOK_QUEUE_TTL_MS = PREBOOK_LOCK_DURATION_MS;
  const PREBOOK_HARD_TTL_MS = PREBOOK_LOCK_DURATION_MS + PREBOOK_RECLAIM_GRACE_MS;
  const PREBOOK_RECLAIM_CONCURRENCY = 2;
  const PREBOOK_RECLAIM_MAX_ATTEMPTS = 3;
  const PREBOOK_STORAGE_KEY = "verdokPreBookQueueV1";
  const PREBOOK_BACKUP_STORAGE_KEY = "verdokPreBookBackup";
  const PREBOOK_PERSIST_DEBOUNCE_MS = 500;
  let autoSltaMultiTabEnabled = false;
  let autoSltaStandbyTarget = DEFAULT_STANDBY_TABS;
  let autoSltaPreBookEnabled = false;
  let autoSltaPreBookTarget = DEFAULT_STANDBY_TABS + 1;
  const preBookQueue = [];
  let drainingPreBookPromise = null;
  let preBookReclaimRunning = false;
  let preBookReclaimRunId = 0;
  let preBookReclaimCooldownUntil = 0;
  let preBookReclaimTimer = null;
  let preBookPersistTimer = null;
  let preBookStorageLoaded = false;
  let preBookQueueDirty = false;
  let preBookPersistSeq = 0;
  let preBookLoadEpoch = 0;
  let preBookBackupInFlight = false;
  const preBookReclaimingIds = new Set();
  let standbyWindowId = null;
  let standbyListUrl = "";
  let autoStartUrl = "";
  let autoStartUrlInputDirty = false;
  let autoStartUrlPendingServerSync = false;
  let autoStartNavUntil = 0;
  let autoStartNavTabId = null;
  let autoStartForceNavigateOnce = false;
  let activeRoamTabId = null;
  let multiTabAnchorPromise = null;
  let spawningStandbyTabPromise = null;
  const pendingDetailCloseByTab = new Map();
  const CAPTURED_SLTA_FILTER_TTL_MS = 12 * 60 * 60 * 1000;
  const SLTA_FILTER_CACHE_VERSION = 2;
  const S1_FILTER_CACHE_VERSION = 3;
  const PRELOCK_TAB_TIMEOUT_MS = 90000;
  const PRELOCK_TAB_ACTIVE_GRACE_MS = 30000;
  const AUTO_START_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const AUTO_START_VERIF_PATH_RE = /^(\/portal\/verification\/verifikator\/[^/?#]+?)(?:\/detail(?:[/?#].*)?)?\/?$/i;
  let capturedSltaFilter = null; // { filterReq, apiBase, filterResponseTemplate, listUrl, capturedAt }
  let capturedS1Filter = null; // { filterReq, apiBase, filterResponseTemplate, listUrl, targetJabatan, capturedAt }
  let preLockPumpRunning = false;
  let preLockCooldownUntil = 0;
  let preLockStatusText = "";
  let preLockHandoffSeq = 0;
  let activePreLockProgressId = "";
  let preLockLastFailureReason = "";
  const reconcilingPreLockTabIds = new Set();

  function formatPreLockGenderTag(genderSlice) {
    const g = String(genderSlice ?? "").trim();
    if (g === "1") return " [L]";
    if (g === "2") return " [P]";
    return " [All]";
  }

  function formatPreLockReasonShort(errText) {
    const raw = String(errText || "").replace(/\s+/g, " ").trim();
    if (!raw) return "";
    const m =
      raw.match(/sedang\s+diverifikasi\s+oleh\s+verifikator\s+lain\s*[,:\-]\s*([^\n\r.;]+)/i) ||
      raw.match(/verifikator\s+lain\s*[,:\-]\s*([^\n\r.;]+)/i) ||
      raw.match(/dikunci\s+oleh\s*[:\-]?\s*([^\n\r.;]+)/i);
    if (m && m[1]) {
      return `dikunci ${String(m[1]).trim().slice(0, 48)}`;
    }
    return raw.length > 72 ? `${raw.slice(0, 69)}...` : raw;
  }

  function normalizeStandbyListUrl(url) {
    return String(url || "").trim().split(/[?#]/)[0].replace(/\/+$/, "");
  }

  function normalizeAutoStartUrlInput(raw) {
    let text = String(raw || "").trim();
    if (!text) {
      return { ok: true, url: "" };
    }
    if (AUTO_START_UUID_RE.test(text)) {
      return {
        ok: true,
        url: `https://verifikasi-sscasn.bkn.go.id/portal/verification/Verifikator/${text}`,
      };
    }
    if (!/^https?:\/\//i.test(text)) {
      if (/^[a-z0-9.-]+\.bkn\.go\.id(?:\/|$)/i.test(text)) {
        text = `https://${text}`;
      } else {
        return {
          ok: false,
          error:
            "Format URL tidak valid. Gunakan https://verifikasi-sscasn.bkn.go.id/portal/verification/Verifikator/<ID> atau ID UUID saja.",
        };
      }
    }
    let parsed;
    try {
      parsed = new URL(text);
    } catch {
      return { ok: false, error: "URL tidak valid." };
    }
    const scheme = String(parsed.protocol || "").toLowerCase();
    const host = String(parsed.hostname || "").toLowerCase();
    if ((scheme !== "http:" && scheme !== "https:") || !host) {
      return { ok: false, error: "URL harus menggunakan http:// atau https://." };
    }
    if (host !== "bkn.go.id" && !host.endsWith(".bkn.go.id")) {
      return {
        ok: false,
        error: "Host URL harus domain resmi *.bkn.go.id (mis. verifikasi-sscasn.bkn.go.id).",
      };
    }
    let pathname = String(parsed.pathname || "").replace(/\/+$/, "");
    const mVerif = pathname.match(AUTO_START_VERIF_PATH_RE);
    if (mVerif) {
      pathname = mVerif[1];
    }
    const portPart = parsed.port ? `:${parsed.port}` : "";
    return { ok: true, url: `${scheme}//${host}${portPart}${pathname}` };
  }

  function isAutoStartVerifListUrl(url) {
    const s = String(url || "");
    return (
      /bkn\.go\.id/i.test(s) &&
      /\/portal\/verification\/verifikator\/[^/?#]+\/?(?:[?#].*)?$/i.test(s) &&
      !/\/detail(?:[/?#]|$)/i.test(s)
    );
  }

  function isAutoStartLoginOrSsoUrl(url) {
    const s = String(url || "");
    return (
      /sso-siasn\.bkn\.go\.id/i.test(s) ||
      /\/auth\/(?:login|logout|callback)(?:[/?#]|$)/i.test(s)
    );
  }

  function isSameAutoStartListUrl(a, b) {
    const na = normalizeStandbyListUrl(a).toLowerCase();
    const nb = normalizeStandbyListUrl(b).toLowerCase();
    return Boolean(na && nb && na === nb);
  }

  function isSameAutoStartHost(a, b) {
    try {
      const ha = new URL(String(a || "")).hostname.toLowerCase();
      const hb = new URL(String(b || "")).hostname.toLowerCase();
      return Boolean(ha && hb && ha === hb);
    } catch {
      return false;
    }
  }

  function setAutoStartUrlHint(text, tone = "") {
    const el = $("autoStartUrlHint");
    if (!el) return;
    el.textContent = text;
    el.classList.remove("is-ok", "is-warn", "is-err");
    if (tone === "ok") el.classList.add("is-ok");
    else if (tone === "warn") el.classList.add("is-warn");
    else if (tone === "err") el.classList.add("is-err");
  }

  function syncAutoStartUrlToSsoRelogin(url) {
    if (!isAutoStartVerifListUrl(url)) return;
    try {
      const p = chrome.runtime?.sendMessage?.({
        type: "SSO_RELOGIN_REMEMBER_LIST_URL",
        url,
      });
      if (p && typeof p.catch === "function") p.catch(() => {});
    } catch {
      // ignore if runtime unavailable in tests
    }
  }

  async function saveAutoStartUrl(rawValue, { silent = false } = {}) {
    const parsed = normalizeAutoStartUrlInput(rawValue);
    if (!parsed.ok) {
      setAutoStartUrlHint(`⚠️ ${parsed.error}`, "err");
      return { ok: false, error: parsed.error };
    }
    const nextUrl = parsed.url;
    autoStartUrl = nextUrl;
    autoStartUrlInputDirty = false;
    if ($("inAutoStartUrl")) {
      $("inAutoStartUrl").value = nextUrl;
    }
    try {
      chrome.storage?.local?.set?.({ autoStartUrl: nextUrl });
    } catch {
      // ignore storage errors
    }
    syncAutoStartUrlToSsoRelogin(nextUrl);

    try {
      const resp = await fetch(`${OCR_SERVER}/config/auto-start-url`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ start_url: nextUrl }),
        signal: AbortSignal.timeout(3000),
      });
      const data = await resp.json().catch(() => ({}));
      if (resp.ok && typeof data?.start_url === "string") {
        autoStartUrl = data.start_url;
        autoStartUrlPendingServerSync = false;
        if ($("inAutoStartUrl")) {
          $("inAutoStartUrl").value = data.start_url;
        }
        try {
          chrome.storage?.local?.set?.({ autoStartUrl: data.start_url });
        } catch {
          // ignore
        }
        const fileLabel = data.file_path || "data/auto_start_url.json";
        setAutoStartUrlHint(
          data.start_url
            ? `✅ Tersimpan di ${fileLabel}`
            : `✅ URL start dikosongkan di ${fileLabel} (mengikuti tab aktif)`,
          "ok"
        );
        if (!silent) {
          showToast(
            data.start_url
              ? "URL Start Auto disimpan ke JSON!"
              : "URL Start Auto dikosongkan di JSON!"
          );
        }
        return { ok: true, persistedToDisk: true, url: data.start_url, filePath: fileLabel };
      }
      if (resp.status >= 400 && data?.detail) {
        setAutoStartUrlHint(`⚠️ ${data.detail}`, "err");
        return { ok: false, error: String(data.detail) };
      }
      autoStartUrlPendingServerSync = true;
      setAutoStartUrlHint(
        "⚠️ Server lokal belum mendukung simpan JSON (restart ./start.sh) — tersimpan di browser.",
        "warn"
      );
      if (!silent) showToast("Tersimpan di browser (restart ./start.sh untuk simpan JSON)");
      return { ok: true, persistedToDisk: false, url: nextUrl };
    } catch {
      autoStartUrlPendingServerSync = true;
      setAutoStartUrlHint(
        "⚠️ Server lokal offline — tersimpan di browser (otomatis ditulis ke data/auto_start_url.json saat server menyala).",
        "warn"
      );
      if (!silent) showToast("Tersimpan di browser (server lokal offline)");
      return { ok: true, persistedToDisk: false, url: nextUrl };
    }
  }

  async function loadAutoStartUrlFromServer() {
    if (autoStartUrlPendingServerSync) {
      await saveAutoStartUrl(autoStartUrl, { silent: true });
      return true;
    }
    try {
      const resp = await fetch(`${OCR_SERVER}/config/auto-start-url`, {
        signal: AbortSignal.timeout(2500),
      });
      if (!resp.ok) return false;
      const data = await resp.json().catch(() => ({}));
      if (typeof data?.start_url !== "string") return false;
      autoStartUrl = data.start_url;
      if ($("inAutoStartUrl") && !autoStartUrlInputDirty) {
        $("inAutoStartUrl").value = data.start_url;
      }
      try {
        chrome.storage?.local?.set?.({ autoStartUrl: data.start_url });
      } catch {
        // ignore
      }
      syncAutoStartUrlToSsoRelogin(data.start_url);
      const fileLabel = data.file_path || "data/auto_start_url.json";
      setAutoStartUrlHint(
        data.start_url
          ? `Tersimpan di ${fileLabel}`
          : `URL start kosong di ${fileLabel} (mengikuti tab aktif)`,
        data.start_url ? "ok" : ""
      );
      return true;
    } catch {
      return false;
    }
  }

  async function ensureTabOnAutoStartUrl(tab, { forceFromList = false } = {}) {
    if (!autoStartUrl) {
      return { navigated: false, waiting: false };
    }
    const curUrl = String(tab?.url || "");
    if (isAutoStartLoginOrSsoUrl(curUrl)) {
      return { navigated: false, waiting: false };
    }
    if (/\/detail(?:[/?#]|$)/i.test(curUrl)) {
      autoStartForceNavigateOnce = false;
      return { navigated: false, waiting: false };
    }
    if (isSameAutoStartListUrl(curUrl, autoStartUrl)) {
      autoStartNavUntil = 0;
      autoStartNavTabId = null;
      autoStartForceNavigateOnce = false;
      return { navigated: false, waiting: false };
    }
    const onSomeVerifList = isAutoStartVerifListUrl(curUrl);
    if (onSomeVerifList && !forceFromList) {
      return { navigated: false, waiting: false };
    }
    if (Date.now() < autoStartNavUntil && (!tab?.id || autoStartNavTabId === tab.id)) {
      return { navigated: false, waiting: true, tabId: autoStartNavTabId };
    }
    if (tab?.id && typeof chrome.tabs?.update === "function") {
      autoStartNavUntil = Date.now() + 6000;
      autoStartNavTabId = tab.id;
      autoStartForceNavigateOnce = false;
      try {
        await chrome.tabs.update(tab.id, { url: autoStartUrl });
        return { navigated: true, waiting: true, tabId: tab.id };
      } catch {
        autoStartNavUntil = 0;
        autoStartNavTabId = null;
        return { navigated: false, waiting: false };
      }
    }
    if (!tab?.id && typeof chrome.tabs?.create === "function") {
      autoStartNavUntil = Date.now() + 6000;
      autoStartNavTabId = null;
      autoStartForceNavigateOnce = false;
      try {
        const created = await chrome.tabs.create({ url: autoStartUrl, active: true });
        autoStartNavTabId = created?.id ?? null;
        return { navigated: true, waiting: true, tabId: created?.id ?? null };
      } catch {
        autoStartNavUntil = 0;
        autoStartNavTabId = null;
        return { navigated: false, waiting: false };
      }
    }
    return { navigated: false, waiting: false };
  }

  onOcrServerOnlineHook = () => loadAutoStartUrlFromServer();

  function getValidCapturedSltaFilter() {
    if (!capturedSltaFilter || !capturedSltaFilter.filterReq?.url || !capturedSltaFilter.filterReq?.bodyText) {
      return null;
    }
    const age = Date.now() - (Number(capturedSltaFilter.capturedAt) || 0);
    if (age < 0 || age > CAPTURED_SLTA_FILTER_TTL_MS) {
      return null;
    }
    const curList = normalizeStandbyListUrl(standbyListUrl);
    const capList = normalizeStandbyListUrl(capturedSltaFilter.listUrl);
    if (curList && capList && curList !== capList) {
      return null;
    }
    return capturedSltaFilter;
  }

  function saveCapturedSltaFilter(data) {
    if (!data || !data.filterReq?.url || !data.filterReq?.bodyText) return false;
    capturedSltaFilter = {
      filterVersion: SLTA_FILTER_CACHE_VERSION,
      filterReq: {
        url: String(data.filterReq.url),
        bodyText: String(data.filterReq.bodyText),
        contentType: String(data.filterReq.contentType || "application/json"),
        capturedAt: Date.now(),
      },
      apiBase: String(data.apiBase || ""),
      filterResponseTemplate: String(data.filterResponseTemplate || "[]"),
      listUrl: normalizeStandbyListUrl(data.listUrl || standbyListUrl),
      capturedAt: Date.now(),
    };
    try {
      chrome.storage?.local?.set?.({ verdokCapturedSltaFilter: capturedSltaFilter });
    } catch {
      // ignore storage errors
    }
    return true;
  }

  function clearCapturedSltaFilter() {
    capturedSltaFilter = null;
    try {
      chrome.storage?.local?.remove?.("verdokCapturedSltaFilter");
    } catch {
      // ignore storage errors
    }
  }

  function getValidCapturedS1Filter(targetJabatan = autoS1Jabatan) {
    if (!capturedS1Filter || !capturedS1Filter.filterReq?.url || !capturedS1Filter.filterReq?.bodyText) {
      return null;
    }
    const age = Date.now() - (Number(capturedS1Filter.capturedAt) || 0);
    if (age < 0 || age > CAPTURED_SLTA_FILTER_TTL_MS) {
      return null;
    }
    const curList = normalizeStandbyListUrl(standbyListUrl);
    const capList = normalizeStandbyListUrl(capturedS1Filter.listUrl);
    if (curList && capList && curList !== capList) {
      return null;
    }
    const curTarget = String(targetJabatan || "ALL_S1").trim() || "ALL_S1";
    const capTarget = String(capturedS1Filter.targetJabatan || "ALL_S1").trim() || "ALL_S1";
    if (curTarget !== capTarget) {
      return null;
    }
    return capturedS1Filter;
  }

  function saveCapturedS1Filter(data) {
    if (!data || !data.filterReq?.url || !data.filterReq?.bodyText) return false;
    capturedS1Filter = {
      filterVersion: S1_FILTER_CACHE_VERSION,
      filterReq: {
        url: String(data.filterReq.url),
        bodyText: String(data.filterReq.bodyText),
        contentType: String(data.filterReq.contentType || "application/json"),
        capturedAt: Date.now(),
      },
      apiBase: String(data.apiBase || ""),
      filterResponseTemplate: String(data.filterResponseTemplate || "[]"),
      listUrl: normalizeStandbyListUrl(data.listUrl || standbyListUrl),
      targetJabatan: String(data.targetJabatan || autoS1Jabatan || "ALL_S1").trim() || "ALL_S1",
      capturedAt: Date.now(),
    };
    try {
      chrome.storage?.local?.set?.({ verdokCapturedS1Filter: capturedS1Filter });
    } catch {
      // ignore storage errors
    }
    return true;
  }

  function clearCapturedS1Filter() {
    capturedS1Filter = null;
    try {
      chrome.storage?.local?.remove?.("verdokCapturedS1Filter");
    } catch {
      // ignore storage errors
    }
  }

  function getValidCapturedFilterForMode(mode = autoMode) {
    return mode === "s1" ? getValidCapturedS1Filter() : getValidCapturedSltaFilter();
  }

  function deriveListUrlFromDetail(url) {
    const raw = String(url || "").trim();
    if (!raw) return "";
    const detailIdx = raw.search(/\/detail(?:[/?#]|$)/i);
    if (detailIdx >= 0) {
      return raw.slice(0, detailIdx);
    }
    return raw;
  }

  function clampStandbyTabCount(val) {
    const parsed = parseInt(String(val ?? ""), 10);
    if (!Number.isFinite(parsed)) return DEFAULT_STANDBY_TABS;
    return Math.min(MAX_STANDBY_TABS, Math.max(MIN_STANDBY_TABS, parsed));
  }

  function clampPreBookCount(val, standbyCount = autoSltaStandbyTarget) {
    const minBook = Math.min(MAX_PREBOOK_TABS, clampStandbyTabCount(standbyCount) + 1);
    const parsed = parseInt(String(val ?? ""), 10);
    if (!Number.isFinite(parsed)) return minBook;
    return Math.min(MAX_PREBOOK_TABS, Math.max(minBook, parsed));
  }

  function isMultiTabSltaActive() {
    if (autoMode !== "slta" && autoMode !== "s1") return false;
    return $("chkAutoSltaMultiTab")
      ? Boolean($("chkAutoSltaMultiTab").checked)
      : autoSltaMultiTabEnabled;
  }

  function isPreBookSltaActive() {
    if (autoMode !== "slta" || !isMultiTabSltaActive()) return false;
    return $("chkAutoSltaPreBook")
      ? Boolean($("chkAutoSltaPreBook").checked)
      : autoSltaPreBookEnabled;
  }

  function getEffectiveSltaLockTarget() {
    if (!isMultiTabSltaActive()) return 1;
    if (!isPreBookSltaActive()) return autoSltaStandbyTarget;
    return clampPreBookCount(autoSltaPreBookTarget, autoSltaStandbyTarget);
  }

  function getPreBookReserveTarget() {
    if (!isPreBookSltaActive()) return 0;
    return Math.max(0, getEffectiveSltaLockTarget() - autoSltaStandbyTarget);
  }

  function updatePreBookSuffixText(countVal = autoSltaPreBookTarget) {
    const suffix = $("sltaPreBookSuffix");
    if (!suffix) return;
    const reserve = Math.max(0, countVal - autoSltaStandbyTarget);
    suffix.textContent = `pelamar (+${reserve})`;
  }

  function syncPreBookCountDropdown({ persistIfClamped = false } = {}) {
    const prevTarget = autoSltaPreBookTarget;
    const minBook = Math.min(MAX_PREBOOK_TABS, autoSltaStandbyTarget + 1);
    autoSltaPreBookTarget = clampPreBookCount(autoSltaPreBookTarget, autoSltaStandbyTarget);
    const input = $("inAutoSltaPreBookCount");
    if (input) {
      input.min = String(minBook);
      input.max = String(MAX_PREBOOK_TABS);
      input.value = String(autoSltaPreBookTarget);
    }
    updatePreBookSuffixText(autoSltaPreBookTarget);
    if (persistIfClamped && autoSltaPreBookTarget !== prevTarget) {
      chrome.storage?.local?.set?.({ autoSltaPreBookCount: autoSltaPreBookTarget });
    }
    return autoSltaPreBookTarget;
  }

  function isAutoNotifSoundEnabled() {
    return $("chkAutoNotifSound") ? Boolean($("chkAutoNotifSound").checked) : autoNotifSoundEnabled;
  }

  function getNotifAudioContext() {
    if (notifAudioCtx && notifAudioCtx.state !== "closed") {
      return notifAudioCtx;
    }
    const AudioCtx =
      typeof window !== "undefined" ? window.AudioContext || window.webkitAudioContext : null;
    if (typeof AudioCtx !== "function") return null;
    try {
      notifAudioCtx = new AudioCtx();
      return notifAudioCtx;
    } catch {
      return null;
    }
  }

  function unlockNotifAudio() {
    const ctx = getNotifAudioContext();
    if (!ctx) return;
    if (ctx.state === "suspended" && typeof ctx.resume === "function") {
      try {
        const res = ctx.resume();
        if (res && typeof res.catch === "function") res.catch(() => {});
      } catch {
        // ignore autoplay resume errors
      }
    }
  }

  function scheduleTlingChime(ctx, kind = "found") {
    if (!ctx || typeof ctx.createOscillator !== "function" || typeof ctx.createGain !== "function") {
      return false;
    }
    const now = (Number(ctx.currentTime) || 0) + 0.01;
    const notes =
      kind === "tms_found"
        ? [
            { freq: 1046.5, start: 0.0, dur: 0.34, gain: 0.22 }, // C6
            { freq: 1318.5, start: 0.1, dur: 0.36, gain: 0.22 }, // E6
            { freq: 1568.0, start: 0.2, dur: 0.52, gain: 0.26 }, // G6
          ]
        : kind === "ms_found"
          ? [
              { freq: 1318.51, start: 0.0, dur: 0.32, gain: 0.22 }, // E6
              { freq: 1661.22, start: 0.09, dur: 0.34, gain: 0.22 }, // G#6
              { freq: 1975.53, start: 0.18, dur: 0.54, gain: 0.26 }, // B6
            ]
          : [
              { freq: 1174.66, start: 0.0, dur: 0.38, gain: 0.22 }, // D6
              { freq: 1760.0, start: 0.085, dur: 0.52, gain: 0.24 }, // A6 ("tliing!")
            ];

    for (const n of notes) {
      const t0 = now + n.start;
      const tEnd = t0 + n.dur;

      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(n.freq, t0);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(n.gain, t0 + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, tEnd);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(t0);
      osc.stop(tEnd + 0.02);

      const over = ctx.createOscillator();
      const og = ctx.createGain();
      over.type = "triangle";
      over.frequency.setValueAtTime(n.freq * 2, t0);
      og.gain.setValueAtTime(0.0001, t0);
      og.gain.exponentialRampToValueAtTime(n.gain * 0.28, t0 + 0.008);
      og.gain.exponentialRampToValueAtTime(0.0001, t0 + Math.min(0.22, n.dur * 0.6));
      over.connect(og);
      og.connect(ctx.destination);
      over.start(t0);
      over.stop(t0 + Math.min(0.24, n.dur * 0.65));
    }
    return true;
  }

  function playNotifSound(kind = "found", detailKey = "") {
    if (typeof window !== "undefined" && typeof window.__VERDOK_ON_NOTIF_SOUND__ === "function") {
      try {
        window.__VERDOK_ON_NOTIF_SOUND__({ kind, detailKey });
      } catch {
        // ignore test hook errors
      }
    }
    const ctx = getNotifAudioContext();
    if (!ctx) return false;
    try {
      if (ctx.state === "suspended" && typeof ctx.resume === "function") {
        const p = ctx.resume();
        if (p && typeof p.then === "function") {
          p.then(() => scheduleTlingChime(ctx, kind)).catch(() => {});
          return true;
        }
      }
      return scheduleTlingChime(ctx, kind);
    } catch {
      return false;
    }
  }

  function triggerAutoNotifSound(kind = "found", detailKey = "") {
    if (!isAutoNotifSoundEnabled()) return false;
    const normKey = String(detailKey || "detail").trim() || "detail";
    if (normKey === autoLastNotifiedDetailKey) return false;
    autoLastNotifiedDetailKey = normKey;
    return playNotifSound(kind, normKey);
  }

  function addCappedSetItem(setObj, val, maxSize = S1_HUNT_SKIPPED_MAX_ITEMS) {
    const clean = String(val || "").trim();
    if (!clean) return;
    if (setObj.has(clean)) setObj.delete(clean);
    setObj.add(clean);
    while (setObj.size > maxSize) {
      const oldest = setObj.values().next().value;
      if (oldest === undefined) break;
      setObj.delete(oldest);
    }
  }

  function isS1KoreksiModeActive() {
    if (autoMode !== "s1") return false;
    return $("chkS1KoreksiMode") ? Boolean($("chkS1KoreksiMode").checked) : s1KoreksiModeEnabled;
  }

  function isS1TmsHuntActive() {
    if (autoMode !== "s1") return false;
    if (isS1KoreksiModeActive()) return false;
    return $("chkS1TmsHunt") ? Boolean($("chkS1TmsHunt").checked) : s1TmsHuntEnabled;
  }

  function isS1MsHuntActive() {
    if (autoMode !== "s1") return false;
    if (isS1KoreksiModeActive()) return false;
    return $("chkS1MsHunt") ? Boolean($("chkS1MsHunt").checked) : s1MsHuntEnabled;
  }

  function isAnyS1HuntActive() {
    return isS1TmsHuntActive() || isS1MsHuntActive();
  }

  function getS1TmsHuntTargets() {
    const wantMissingTranskrip = $("chkS1TmsHuntMissingTranskrip")
      ? Boolean($("chkS1TmsHuntMissingTranskrip").checked)
      : s1TmsHuntMissingTranskrip;
    const want1Page = $("chkS1TmsHunt1Page") ? Boolean($("chkS1TmsHunt1Page").checked) : s1TmsHunt1Page;
    const wantBiodata = $("chkS1TmsHuntBiodata") ? Boolean($("chkS1TmsHuntBiodata").checked) : s1TmsHuntBiodata;
    const wantLamaran = $("chkS1TmsHuntLamaran") ? Boolean($("chkS1TmsHuntLamaran").checked) : s1TmsHuntLamaran;
    return { wantMissingTranskrip, want1Page, wantBiodata, wantLamaran };
  }

  function hasAnyS1TmsHuntTarget(targets = getS1TmsHuntTargets()) {
    return Boolean(
      targets?.wantMissingTranskrip ||
        targets?.want1Page ||
        targets?.wantBiodata ||
        targets?.wantLamaran
    );
  }

  function isBlueSignatureInk(sig) {
    if (!sig || typeof sig !== "object") return false;
    if (typeof sig.is_blue_ink === "boolean") return sig.is_blue_ink;
    const ev = Array.isArray(sig.evidence) ? sig.evidence.join(" ") : "";
    if (/blue_pen_ink/i.test(ev)) return true;
    // Legacy server fallback (when is_blue_ink isn't present yet): only fall back on non_black
    return sig.ink_color === "non_black";
  }

  function getSuratLamaranHuntTmsFinding(lamaranData) {
    if (!lamaranData || !lamaranData.ok || lamaranData.corrupt) return null;
    if (lamaranData.doc_type && lamaranData.doc_type !== "surat_lamaran") return null;
    const findings = Array.isArray(lamaranData.findings) ? lamaranData.findings : [];
    const realTms = findings.find((f) => String(f?.severity || "").toUpperCase() === "TMS");
    if (realTms) return realTms;

    const sig = lamaranData.surat_lamaran_auth?.signature || null;
    const hasExplicitSigMeta = Boolean(
      sig && (typeof sig.is_blue_ink === "boolean" || Array.isArray(sig.evidence) || typeof sig.ink_color === "string")
    );
    const blueInkHit = isBlueSignatureInk(sig);

    if (blueInkHit) {
      const inkWarn = findings.find(
        (f) =>
          String(f?.tms_id || "").trim().toLowerCase() === "2i" ||
          /tinta\s+hitam|non[\s\-]*hitam|biru/i.test(String(f?.title || ""))
      );
      return {
        severity: "TMS",
        tms_id: "2i",
        title:
          inkWarn && /biru/i.test(String(inkWarn.title || ""))
            ? inkWarn.title
            : "Indikasi Tanda Tangan Tinta Biru (TMS 2i)",
      };
    }

    // For TTD ink color (2i), hunt ONLY blue ink — gray / non-blue tints are often accepted as MS.
    const filteredFindings = hasExplicitSigMeta
      ? findings.filter((f) => {
          const id = String(f?.tms_id || "").trim().toLowerCase();
          return !(String(f?.severity || "").toUpperCase() === "WARN" && id === "2i");
        })
      : findings;

    const evalSlTms = window.VerdokRulesEngine?.evaluateSuratLamaranAutoTmsReason
      ? window.VerdokRulesEngine.evaluateSuratLamaranAutoTmsReason({
          lamaranData: { ...lamaranData, findings: filteredFindings },
        })
      : null;
    if (evalSlTms?.select) {
      const targetId = String(evalSlTms.tmsId || "").trim().toLowerCase();
      const matched = targetId
        ? filteredFindings.find(
            (f) =>
              String(f?.tms_id || "").trim().toLowerCase() === targetId &&
              ["TMS", "WARN"].includes(String(f?.severity || "").toUpperCase())
          )
        : null;
      return (
        matched || {
          severity: "TMS",
          tms_id: targetId,
          title: evalSlTms.reason || evalSlTms.optionText || "Indikasi TMS Surat Lamaran",
        }
      );
    }

    return null;
  }

  function getTranskripMissingTmsFinding(ocrData) {
    const findings = Array.isArray(ocrData?.findings) ? ocrData.findings : [];
    const matchingFinding = findings.find(
      (f) =>
        String(f?.severity || "").toUpperCase() === "TMS" &&
        (String(f?.tms_id || "").trim().toLowerCase() === "2o" ||
          /transkrip\s+nilai\s+tidak\s+terlampir|hanya\s+bukti\s+akreditasi/i.test(
            String(f?.title || "")
          ))
    );
    if (matchingFinding) return matchingFinding;
    if (ocrData?.checks?.transkrip_missing) {
      return {
        severity: "TMS",
        tms_id: "2o",
        title: "Transkrip Nilai Tidak Terlampir (Hanya Bukti Akreditasi)",
      };
    }
    return null;
  }

  function getS1MsHuntTargets() {
    const strictProdiIpk = $("chkS1MsHuntStrictProdiIpk")
      ? Boolean($("chkS1MsHuntStrictProdiIpk").checked)
      : s1MsHuntStrictProdiIpk;
    const strictLamaran = $("chkS1MsHuntStrictLamaran")
      ? Boolean($("chkS1MsHuntStrictLamaran").checked)
      : s1MsHuntStrictLamaran;
    return { strictProdiIpk, strictLamaran };
  }

  function summarizeS1HuntSkipBucket(reason) {
    const s = String(reason || "").trim();
    if (!s) return "Lainnya";
    if (/stempel|cap|tte/i.test(s)) return "Cap/TTE Transkrip";
    if (/tanggal\s+(?:kelulusan|lulus|ijazah)|tahun\s+kelulusan/i.test(s)) return "Tgl Lulus";
    if (/perguruan\s+tinggi|nama\s+kampus/i.test(s)) return "Nama PT/Kampus";
    if (/transkrip\s+\d+\s+hal\s+terlampir|bukan\s+hanya\s+akreditasi/i.test(s)) return "Transkrip Ada";
    if (/multi-baris|masa\s+berlaku|sumber\s+resmi|akreditasi|4a|4b|4c|4d/i.test(s)) return "Akreditasi/SS";
    if (/program\s+studi.*(?:transkrip|ocr)|beda\s+prodi/i.test(s)) return "Prodi OCR";
    if (/kualifikasi\s+program\s+studi|kompulir/i.test(s)) return "Prodi SSCASN";
    if (/\bipk\b/i.test(s)) return "IPK";
    if (/usia|tanggal\s+lahir/i.test(s)) return "Usia/TTL";
    if (/e-ktp|ktp/i.test(s)) return "e-KTP";
    if (/surat\s+lamaran|pernyataan|meterai/i.test(s)) return "Surat Lamaran";
    if (/nama\s+pada\s+transkrip|identitas/i.test(s)) return "Identitas Transkrip";
    if (/judul\s+['"]?transkrip/i.test(s)) return "Judul Transkrip";
    if (/dokumen\s+tambahan/i.test(s)) return "Dokumen Ekstra";
    if (/hitam-putih|fotokopi|legalisir/i.test(s)) return "B&W/Legalisir";
    if (/buram/i.test(s)) return "Dokumen Buram";
    return s.length > 36 ? `${s.slice(0, 35).trim()}…` : s;
  }

  function recordS1HuntSkipReason(reason) {
    const clean = String(reason || "").replace(/\s+/g, " ").trim();
    if (!clean) return;
    s1HuntLastSkipReason = clean;
    const bucket = summarizeS1HuntSkipBucket(clean);
    s1HuntSkipReasonCounts.set(bucket, (s1HuntSkipReasonCounts.get(bucket) || 0) + 1);
  }

  function formatStrictMsVisualNote(strictMsEval) {
    const needKtp = Boolean(strictMsEval?.ktpNeedsVisualCheck);
    const needLamaran = Boolean(strictMsEval?.lamaranNeedsVisualCheck);
    if (needKtp && needLamaran) return " (cek visual e-KTP & Surat Lamaran)";
    if (needKtp) return " (cek visual e-KTP)";
    if (needLamaran) return " (cek visual Surat Lamaran)";
    return "";
  }

  function clearS1HuntSkipped() {
    s1HuntSkippedNiks.clear();
    s1HuntSkippedRegs.clear();
    s1HuntSkippedCount = 0;
    s1HuntLastSkipReason = "";
    s1HuntSkipReasonCounts.clear();
  }

  function renderS1TmsHuntUi() {
    const isS1 = autoMode === "s1";
    const koreksiOn = isS1KoreksiModeActive();
    const tmsHuntOn = isS1TmsHuntActive();
    const msHuntOn = isS1MsHuntActive();
    const wrapKoreksiBox = $("wrapS1KoreksiMode");
    const wrapKoreksiOpts = $("wrapS1KoreksiOptions");
    const wrapBox = $("wrapS1TmsHunt");
    const wrapOpts = $("wrapS1TmsHuntOptions");
    const badge = $("s1TmsHuntCounterBadge");
    const wrapMsBox = $("wrapS1MsHunt");
    const wrapMsOpts = $("wrapS1MsHuntOptions");
    const msBadge = $("s1MsHuntCounterBadge");
    const skipSummaryEl = $("s1HuntSkipSummary");
    const lblNotif = $("lblAutoNotifSound");
    if (wrapKoreksiBox) wrapKoreksiBox.classList.toggle("hidden", !isS1);
    if (wrapKoreksiOpts) wrapKoreksiOpts.classList.toggle("hidden", !isS1 || !koreksiOn);
    if (wrapBox) wrapBox.classList.toggle("hidden", !isS1);
    if (wrapOpts) wrapOpts.classList.toggle("hidden", !isS1 || !tmsHuntOn);
    if (badge) {
      badge.textContent = `(${s1HuntSkippedCount} di-skip)`;
      badge.classList.toggle("hidden", s1HuntSkippedCount === 0 || !tmsHuntOn);
    }
    if (wrapMsBox) wrapMsBox.classList.toggle("hidden", !isS1);
    if (wrapMsOpts) wrapMsOpts.classList.toggle("hidden", !isS1 || !msHuntOn);
    const topSkipEntries = Array.from(s1HuntSkipReasonCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3);
    if (msBadge) {
      msBadge.textContent = `(${s1HuntSkippedCount} di-skip)`;
      msBadge.classList.toggle("hidden", s1HuntSkippedCount === 0 || !msHuntOn);
      msBadge.title =
        s1HuntSkippedCount > 0 && topSkipEntries.length
          ? `Alasan skip terbanyak:\n${topSkipEntries.map(([k, v]) => `- ${k}: ${v}x`).join("\n")}`
          : "";
    }
    if (skipSummaryEl) {
      const showSummary = isS1 && msHuntOn && s1HuntSkippedCount > 0 && Boolean(s1HuntLastSkipReason);
      skipSummaryEl.classList.toggle("hidden", !showSummary);
      if (showSummary) {
        const lastShort =
          s1HuntLastSkipReason.length > 96
            ? `${s1HuntLastSkipReason.slice(0, 95).trim()}…`
            : s1HuntLastSkipReason;
        const topText = topSkipEntries.map(([k, v]) => `${k} (${v})`).join(", ");
        skipSummaryEl.textContent = topText
          ? `Skip terakhir: ${lastShort} • Terbanyak: ${topText}`
          : `Skip terakhir: ${lastShort}`;
      } else {
        skipSummaryEl.textContent = "";
      }
    }
    if (lblNotif) {
      if (isS1 && tmsHuntOn && msHuntOn) {
        lblNotif.innerHTML = '🔔 <b>Notif suara</b> hanya saat ketemu <b>TMS</b> atau <b>Pasti MS</b>';
      } else if (isS1 && tmsHuntOn) {
        lblNotif.innerHTML = '🔔 <b>Notif suara ("tling")</b> hanya saat ketemu target <b>TMS</b>';
      } else if (isS1 && msHuntOn) {
        lblNotif.innerHTML = '🔔 <b>Notif suara</b> hanya saat ketemu target <b>Pasti MS</b>';
      } else {
        lblNotif.innerHTML = '🔔 <b>Notif suara ("tling")</b> saat halaman verif terbuka';
      }
    }
  }

  function base64ToUint8Array(b64) {
    const clean = String(b64 || "").trim();
    if (!clean) return new Uint8Array(0);
    const bin = atob(clean);
    const len = bin.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  }

  async function analyzeDocForHunt(blobResp, docType, refObj = {}) {
    const docLabel = docType === "surat_lamaran" ? "Surat Lamaran" : "Transkrip";
    if (!blobResp?.ok || !blobResp.base64) {
      return { ok: false, ocrData: null, isNetworkOrServerError: false, error: `Data ${docLabel} kosong.` };
    }
    const ctype = String(blobResp.contentType || "");
    const ext = ctype.includes("pdf")
      ? "pdf"
      : ctype.includes("png")
      ? "png"
      : ctype.includes("jpeg") || ctype.includes("jpg")
      ? "jpg"
      : "bin";
    const reqAbort = registerS1AbortController(S1_HUNT_ANALYZE_TIMEOUT_MS);
    try {
      const file = await base64ToFile(blobResp.base64, ctype || "application/pdf", `s1_${docType}.${ext}`);
      const fd = new FormData();
      fd.append("file", file);
      fd.append("doc_type", docType);
      fd.append("formasi", "Umum");
      if (refObj && Object.values(refObj).some(Boolean)) {
        fd.append("reference_json", JSON.stringify(refObj));
      }
      const fetchOpts = { method: "POST", body: fd };
      if (reqAbort.signal) fetchOpts.signal = reqAbort.signal;
      const ocrResp = await fetch(`${OCR_SERVER}/analyze`, fetchOpts);
      if (!ocrResp.ok) {
        return {
          ok: false,
          ocrData: null,
          isNetworkOrServerError: ocrResp.status >= 500,
          error: `OCR HTTP ${ocrResp.status} saat cek ${docLabel}.`,
        };
      }
      const ocrData = await ocrResp.json().catch(() => null);
      if (ocrData?.ok && !ocrData.corrupt) {
        return { ok: true, ocrData, isNetworkOrServerError: false, error: "" };
      }
      return {
        ok: false,
        ocrData,
        isNetworkOrServerError: false,
        error: ocrData?.corrupt ? `PDF ${docLabel} rusak/corrupt.` : `Hasil /analyze ${docLabel} tidak valid.`,
      };
    } catch (err) {
      return {
        ok: false,
        ocrData: null,
        isNetworkOrServerError: true,
        error: err?.message || "Gagal menghubungi /analyze.",
      };
    } finally {
      reqAbort.cleanup();
    }
  }

  async function analyzeTranskripForHunt(blobResp, s1TranskripRef = {}) {
    return analyzeDocForHunt(blobResp, "transkrip", s1TranskripRef);
  }

  async function countTranskripPagesFast(blobResp, s1TranskripRef = {}) {
    if (!blobResp?.ok || !blobResp.base64) {
      return { ok: false, isNetworkOrServerError: false, error: "Data Transkrip kosong." };
    }
    const ctype = String(blobResp.contentType || "");
    if (/^image\//i.test(ctype)) {
      return { ok: true, pageCount: 1, source: "image", isNetworkOrServerError: false };
    }

    const ext = ctype.includes("pdf") ? "pdf" : ctype.includes("jpeg") ? "jpg" : "bin";
    const file = await base64ToFile(blobResp.base64, ctype || "application/pdf", `s1_transkrip.${ext}`);

    const reqAbort = registerS1AbortController(4000);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const fetchOpts = { method: "POST", body: fd };
      if (reqAbort.signal) fetchOpts.signal = reqAbort.signal;
      const resp = await fetch(`${OCR_SERVER}/pdf-page-count`, fetchOpts);
      if (resp.ok) {
        const d = await resp.json().catch(() => ({}));
        if (d?.ok && Number(d.page_count) >= 1) {
          return { ok: true, pageCount: Number(d.page_count), source: "server", isNetworkOrServerError: false };
        }
        return {
          ok: false,
          isNetworkOrServerError: false,
          error: d?.error || "PDF Transkrip rusak atau tidak terbaca.",
        };
      }
      if (resp.status !== 404) {
        return {
          ok: false,
          isNetworkOrServerError: resp.status >= 500,
          error: `HTTP ${resp.status} saat cek jumlah halaman PDF.`,
        };
      }
    } catch (err) {
      return {
        ok: false,
        isNetworkOrServerError: true,
        error: err?.message || "Gagal menghubungi OCR server saat cek halaman.",
      };
    } finally {
      reqAbort.cleanup();
    }

    // Graceful fallback when running OCR server hasn't been restarted yet (HTTP 404 on /pdf-page-count):
    // 1) Conservative pure-JS parser for uncompressed single-revision PDFs (<2ms, fails closed -> null)
    try {
      const bytes = base64ToUint8Array(blobResp.base64);
      const jsCount = window.VerdokRulesEngine?.parsePdfPageCountFromBytes?.(bytes);
      if (typeof jsCount === "number" && jsCount >= 1) {
        return { ok: true, pageCount: jsCount, source: "js_fallback", isNetworkOrServerError: false };
      }
    } catch {
      // Fall through to /analyze fallback
    }

    // 2) Full /analyze fallback for compressed (/ObjStm) or incremental PDFs (result reused on HIT!)
    const fbRes = await analyzeTranskripForHunt(blobResp, s1TranskripRef);
    if (fbRes.ok && Number(fbRes.ocrData?.page_count) >= 1) {
      return {
        ok: true,
        pageCount: Number(fbRes.ocrData.page_count),
        source: "analyze_fallback",
        prefetchedOcrData: fbRes.ocrData,
        isNetworkOrServerError: false,
      };
    }
    return {
      ok: false,
      isNetworkOrServerError: Boolean(fbRes.isNetworkOrServerError),
      error: fbRes.error || "Jumlah halaman Transkrip tidak terbaca pada /analyze.",
    };
  }

  async function runS1TmsHuntProbe(tabId, st) {
    await readFromActiveTab(st.pageData || null, { skipGuardSync: true });
    if (!autoSltaEnabled || !isAnyS1HuntActive()) {
      return { action: "aborted" };
    }

    const tmsOn = isS1TmsHuntActive();
    const msOn = isS1MsHuntActive();

    const formasi = ($("inFormasi").value || "Umum").trim() || "Umum";
    const jabatan = ($("inJabatan").value || CURRENT_APPLICANT_META.jabatan || "").trim();
    const prodi = ($("inProdi").value || CURRENT_APPLICANT_META.prodi || "").trim();
    const ipk = ($("inIpk").value || CURRENT_APPLICANT_META.ipk || "").trim();
    const jenjang = ($("inJenjang").value || inferJenjang(prodi, jabatan)).trim();

    const s1Eligibility = window.VerdokRulesEngine?.isS1UmumApplicant
      ? window.VerdokRulesEngine.isS1UmumApplicant({ formasi, jenjang, jabatan, prodi }, RULES)
      : { ok: formasi === "Umum" && jenjang === "S-1", reason: "" };
    if (!s1Eligibility.ok) {
      return {
        action: "skip_non_s1",
        error: s1Eligibility.reason || "Bukan pelamar S-1 Formasi Umum.",
        nik: CURRENT_SSCASN_IDENTITY.nik || st.pageData?.nik || "",
        noRegister: st.pageData?.no_register || "",
      };
    }

    const { wantMissingTranskrip, want1Page, wantBiodata, wantLamaran } = getS1TmsHuntTargets();
    if (tmsOn && !hasAnyS1TmsHuntTarget({ wantMissingTranskrip, want1Page, wantBiodata, wantLamaran })) {
      return {
        action: "pause",
        error: "Centang minimal 1 target TMS S-1 (Tanpa Transkrip Nilai, Transkrip 1 halaman, TMS Biodata instan, atau TMS Surat Lamaran).",
      };
    }

    const nik = CURRENT_SSCASN_IDENTITY.nik || st.pageData?.nik || "";
    const noRegister = st.pageData?.no_register || "";
    const nama = CURRENT_SSCASN_IDENTITY.nama || st.pageData?.nama || "";
    const tglKtp = $("inTglKtp").value || CURRENT_SSCASN_IDENTITY.tgl_lahir || "";
    const tglIjazah = $("inTglIjazah").value || CURRENT_SSCASN_IDENTITY.tgl_lahir_ijazah || "";
    const tglLulusVal = ($("inTglLulus")?.value || CURRENT_APPLICANT_META.tgl_lulus || "").trim();
    const tahunLulusVal = (
      CURRENT_APPLICANT_META.tahun_lulus || (tglLulusVal ? tglLulusVal.slice(0, 4) : "")
    ).trim();
    const perguruanTinggiVal = cleanMetaField(CURRENT_APPLICANT_META.perguruan_tinggi);

    const usiaChecks = window.VerdokRulesEngine.checkUsia(tglKtp, tglIjazah, "S-1", RULES);
    const prodiCheck = window.VerdokRulesEngine.checkProdi(jabatan, prodi, "S-1", RULES);
    const ipkCheck = window.VerdokRulesEngine.checkIpk(ipk, "S-1");

    // Stage 1: 0ms Biodata Instant TMS & Strict MS Precheck BEFORE touching any PDF or KTP
    if (tmsOn && wantBiodata && window.VerdokRulesEngine?.evaluateS1BiodataInstantTms) {
      const bioEval = window.VerdokRulesEngine.evaluateS1BiodataInstantTms({
        usiaChecks,
        prodiCheck,
        ipkCheck,
      });
      if (bioEval.hit) {
        return {
          action: "hit",
          hitType: "tms",
          hitReason: bioEval.reasons[0] || "TMS Biodata S-1",
          prefetchedTranskripBlob: null,
          prefetchedTranskripOcr: null,
        };
      }
    }

    let canStillBeMs = msOn;
    if (msOn) {
      const extraDocs = DETECTED_PAGE_DOCS.filter(
        (d) => d?.mode === "modal_button" && !["transkrip", "surat_lamaran"].includes(d.docType)
      );
      let msBioReason = "";
      if (extraDocs.length > 0) {
        const extraLabels = extraDocs
          .map((d) => d?.label || d?.buttonText || d?.docType || "dokumen tambahan")
          .slice(0, 3)
          .join(", ");
        msBioReason = `Terdapat dokumen tambahan (${extraLabels}) — wajib cek manual.`;
      } else if (window.VerdokRulesEngine?.evaluateS1BiodataStrictMsPrecheck) {
        const msBioEval = window.VerdokRulesEngine.evaluateS1BiodataStrictMsPrecheck({
          usiaChecks,
          prodiCheck,
          ipkCheck,
          tglKtp,
          tglIjazah,
          jabatan,
          prodi,
          ipk,
        });
        if (!msBioEval.ok) {
          msBioReason = msBioEval.reason || "Biodata S-1 belum memenuhi syarat Pasti MS.";
        }
      }
      if (msBioReason) {
        if (!tmsOn || (!want1Page && !wantMissingTranskrip && !wantLamaran)) {
          return {
            action: "skip",
            pageCount: null,
            skipReason: msBioReason,
            nik,
            noRegister,
            nama,
          };
        }
        canStillBeMs = false;
      }
    }

    const needTranskripProbe = (tmsOn && (want1Page || wantMissingTranskrip)) || (msOn && canStillBeMs);
    const needLamaranProbe = tmsOn && wantLamaran;
    if (!needTranskripProbe && !needLamaranProbe) {
      return {
        action: "skip",
        pageCount: null,
        nik,
        noRegister,
        nama,
      };
    }

    let trBlobResp = null;
    let ocrData = null;
    let resolvedPageCount = null;
    let trSkipReason = "";
    let trMsEval = null;

    if (needTranskripProbe) {
    // Stage 2: Transkrip-ONLY fast page-count probe (NEVER touches KTP or Surat Lamaran!)
    const docTranskrip = DETECTED_PAGE_DOCS.find((d) => d.docType === "transkrip");
    if (!docTranskrip) {
      if (tmsOn) {
        return { action: "fallback_full", reason: "Dokumen Transkrip tidak ditemukan di halaman." };
      }
      return {
        action: "skip",
        pageCount: null,
        skipReason: "Dokumen Transkrip tidak ditemukan di halaman.",
        nik,
        noRegister,
        nama,
      };
    }

    const s1TranskripRef = {
      nik,
      nama,
      tempat_lahir: CURRENT_SSCASN_IDENTITY.tempat_lahir || "",
      tgl_lahir: tglKtp,
      ipk: String(ipk || "").trim(),
      prodi: String(prodi || "").trim(),
      perguruan_tinggi: perguruanTinggiVal,
      jabatan: String(jabatan || "").trim(),
      tgl_lulus: tglLulusVal,
      tahun_lulus: tahunLulusVal,
    };

    setAutoSltaStatus(
      msOn && canStillBeMs
        ? "🔍 Fokus Transkrip: mengambil PDF & cek halaman sebelum buka KTP/Lamaran..."
        : "🎯 Fokus Transkrip: mengambil PDF & mengecek jumlah halaman..."
    );
    const fetchMsg =
      docTranskrip.mode === "modal_button"
        ? {
            type: "OPEN_AND_FETCH_DOC_BUTTON",
            buttonText: docTranskrip.buttonText,
            autoClose: false,
            excludeUrls: [],
          }
        : { type: "FETCH_DOC_BLOB", url: docTranskrip.url };

    trBlobResp = await sendTabMessageSafe(tabId, fetchMsg).catch((err) => ({
      ok: false,
      error: err?.message || "Gagal mengambil Transkrip",
    }));
    if (!autoSltaEnabled || !isAnyS1HuntActive()) {
      return { action: "aborted" };
    }
    if (!trBlobResp?.ok) {
      if (tmsOn) {
        return { action: "fallback_full", reason: trBlobResp?.error || "Gagal mengambil PDF Transkrip." };
      }
      if (trBlobResp?.missing) {
        return {
          action: "skip",
          pageCount: null,
          skipReason: trBlobResp.error || "Transkrip tidak ditemukan.",
          nik,
          noRegister,
          nama,
        };
      }
      return { action: "pause", error: trBlobResp?.error || "Gagal mengambil PDF Transkrip dari SSCASN." };
    }

    const wantMissingActive = tmsOn && wantMissingTranskrip;
    let countRes = null;

    if (!wantMissingActive || (tmsOn && want1Page) || (msOn && canStillBeMs)) {
      countRes = await countTranskripPagesFast(trBlobResp, s1TranskripRef);
      if (!autoSltaEnabled || !isAnyS1HuntActive()) {
        return { action: "aborted" };
      }
      if (!countRes.ok) {
        if (msOn && countRes.isNetworkOrServerError) {
          return {
            action: "pause",
            error: countRes.error || "Local OCR Server offline/error saat cek halaman Transkrip.",
          };
        }
        if (tmsOn) {
          return { action: "fallback_full", reason: countRes.error || "Jumlah halaman Transkrip tidak terbaca." };
        }
        return {
          action: "skip",
          pageCount: null,
          skipReason: countRes.error || "PDF Transkrip rusak/tidak terbaca.",
          nik,
          noRegister,
          nama,
        };
      }

      // If MS is ruled out and we are NOT hunting missing-transcript (which can be 1 or 2+ pages),
      // skip 2+ page PDFs at <5ms without running OCR (still run Lamaran probe if wantLamaran is ON).
      if ((!msOn || !canStillBeMs) && !wantMissingActive && countRes.pageCount > 1) {
        if (!needLamaranProbe) {
          return {
            action: "skip",
            pageCount: countRes.pageCount,
            nik,
            noRegister,
            nama,
          };
        }
        resolvedPageCount = countRes.pageCount;
      } else {
        ocrData = countRes.prefetchedOcrData || null;
      }
    }

    // Stage 3: Transkrip-only OCR (missing-transcript, 1-page TMS, and/or Strict MS check)
    if (resolvedPageCount === null) {
      if (!ocrData) {
        setAutoSltaStatus(
          msOn && canStillBeMs
            ? countRes && countRes.pageCount <= 1
              ? "🔍 Transkrip 1 hal: mengecek akreditasi inline / TMS 4a..."
              : `🔍 Transkrip ${countRes ? `${countRes.pageCount} hal` : "PDF"}: cek Prodi, IPK, cap & Akreditasi sebelum buka KTP/Lamaran...`
            : wantMissingActive
              ? "🎯 Fokus Transkrip: mengecek apakah Transkrip Nilai terlampir atau hanya Akreditasi..."
              : "🎯 Transkrip 1 hal: mengecek apakah ada keterangan Terakreditasi/Akreditasi inline..."
        );
        const ocrRes = await analyzeTranskripForHunt(trBlobResp, s1TranskripRef);
        if (!autoSltaEnabled || !isAnyS1HuntActive()) {
          return { action: "aborted" };
        }
        if (!ocrRes.ok || !ocrRes.ocrData?.ok || ocrRes.ocrData?.corrupt) {
          if (msOn && ocrRes.isNetworkOrServerError) {
            return {
              action: "pause",
              error: ocrRes.error || "Local OCR Server offline/error saat scan Transkrip.",
            };
          }
          if (tmsOn) {
            return {
              action: "fallback_full",
              reason: ocrRes.error || "Gagal mengecek isi Transkrip.",
              prefetchedTranskripBlob: trBlobResp,
            };
          }
          return {
            action: "skip",
            pageCount: Number(ocrRes.ocrData?.page_count) || countRes?.pageCount || null,
            skipReason: ocrRes.error || "PDF Transkrip rusak/corrupt.",
            nik,
            noRegister,
            nama,
          };
        }
        ocrData = ocrRes.ocrData;
      }
      resolvedPageCount = Number(ocrData?.page_count) || countRes?.pageCount || 1;

      const { prodiOcrCheck } = reconcileS1TranskripOcr({
        transkripData: ocrData,
        jabatan,
        prodi,
        prodiCheck,
      });

      if (tmsOn) {
        if (wantMissingTranskrip) {
          const missingFinding = getTranskripMissingTmsFinding(ocrData);
          if (missingFinding) {
            return {
              action: "hit",
              hitType: "tms",
              hitReason:
                missingFinding.title || "Transkrip Nilai Tidak Terlampir (Hanya Bukti Akreditasi)",
              prefetchedTranskripBlob: trBlobResp,
              prefetchedTranskripOcr: ocrData,
            };
          }
        }
        if (want1Page && (resolvedPageCount <= 1 || (msOn && canStillBeMs))) {
          const tmsFinding = Array.isArray(ocrData.findings)
            ? ocrData.findings.find((f) => String(f?.severity || "").toUpperCase() === "TMS")
            : null;
          if (tmsFinding) {
            return {
              action: "hit",
              hitType: "tms",
              hitReason: tmsFinding.title || "Transkrip terindikasi TMS",
              prefetchedTranskripBlob: trBlobResp,
              prefetchedTranskripOcr: ocrData,
            };
          }
        }
      }

      trSkipReason =
        tmsOn && wantMissingTranskrip && !want1Page
          ? `Transkrip ${resolvedPageCount} hal terlampir (bukan hanya Akreditasi)`
          : ocrData.checks?.akred_inline_ms
          ? "Transkrip 1 hal ada ket. Terakreditasi inline (MS)"
          : ocrData.checks?.akred_ptn_ms
          ? `PTN resmi (${ocrData.checks?.pt_matched_name || "Negeri"}) — MS Akreditasi`
          : ocrData.checks?.akred_lookup_ms
          ? `PTS terverifikasi MS via ${ocrData.checks?.akred_lookup_source || "BAN-PT/LAM"}`
          : ocrData.checks?.pt_status === "pts" && !ocrData.checks?.akred_present
          ? "PTS tanpa SS Akreditasi — perlu cek manual BAN-PT/LAM (bukan mutlak TMS)"
          : ocrData.checks?.akred_inline_detected
          ? "Transkrip 1 hal ada ket. akreditasi inline"
          : ocrData.checks?.akred_present
          ? "Transkrip 1 hal ada SS Akreditasi"
          : "Transkrip 1 hal bukan mutlak TMS";

      if (!msOn || !canStillBeMs) {
        if (!needLamaranProbe) {
          return {
            action: "skip",
            pageCount: resolvedPageCount,
            skipReason: trSkipReason,
            nik,
            noRegister,
            nama,
          };
        }
      } else {
        const { strictProdiIpk } = getS1MsHuntTargets();
        const stage3KtpRef = {
          nik,
          nama,
          tempat_lahir: CURRENT_SSCASN_IDENTITY.tempat_lahir || "",
          tgl_lahir: tglKtp,
        };
        const stage3SscasnIdentity = {
          nik,
          nama,
          tempat_lahir: CURRENT_SSCASN_IDENTITY.tempat_lahir || "",
          tgl_lahir: tglKtp,
          tgl_lahir_ijazah: tglIjazah,
        };
        trMsEval = window.VerdokRulesEngine?.evaluateS1StrictMsTranskrip
          ? window.VerdokRulesEngine.evaluateS1StrictMsTranskrip({
              usiaChecks,
              prodiCheck,
              prodiOcrCheck,
              ipkCheck,
              transkripData: ocrData,
              ktpRef: stage3KtpRef,
              sscasnIdentity: stage3SscasnIdentity,
              tglLulusRef: tglLulusVal,
              tahunLulusRef: tahunLulusVal,
              perguruanTinggiRef: perguruanTinggiVal,
              strictProdiIpk,
            })
          : { ok: false, reason: "Rules engine S-1 Strict MS tidak tersedia." };

        if (!trMsEval.ok && !needLamaranProbe) {
          return {
            action: "skip",
            pageCount: resolvedPageCount,
            skipReason: trMsEval.reason || "Transkrip/Akreditasi belum Pasti MS",
            nik,
            noRegister,
            nama,
          };
        }
      }
    }
    }

    // Stage 3b: Surat Lamaran TMS probe (TTD belum ada / tinta biru-non-hitam / meterai / poin / format 2a-2k)
    let slBlobResp = null;
    let slOcrData = null;
    if (needLamaranProbe) {
      const docSurat = DETECTED_PAGE_DOCS.find((d) => d.docType === "surat_lamaran");
      if (!docSurat) {
        return {
          action: "fallback_full",
          reason: "Dokumen Surat Lamaran tidak ditemukan di halaman.",
          prefetchedTranskripBlob: trBlobResp,
          prefetchedTranskripOcr: ocrData,
        };
      }
      setAutoSltaStatus(
        "🎯 Fokus Surat Lamaran: cek TTD, warna tinta, meterai, poin & format..."
      );
      const slExcludeUrls = trBlobResp?.ok && trBlobResp.sourceUrl ? [trBlobResp.sourceUrl] : [];
      const slFetchMsg =
        docSurat.mode === "modal_button"
          ? {
              type: "OPEN_AND_FETCH_DOC_BUTTON",
              buttonText: docSurat.buttonText,
              autoClose: false,
              excludeUrls: slExcludeUrls,
            }
          : { type: "FETCH_DOC_BLOB", url: docSurat.url };
      slBlobResp = await sendTabMessageSafe(tabId, slFetchMsg).catch((err) => ({
        ok: false,
        error: err?.message || "Gagal mengambil Surat Lamaran",
      }));
      if (!autoSltaEnabled || !isAnyS1HuntActive()) {
        return { action: "aborted" };
      }
      const isDuplicateSlOfTr = (resp) =>
        Boolean(
          trBlobResp?.ok &&
            resp?.ok &&
            ((resp.sourceUrl && resp.sourceUrl === trBlobResp.sourceUrl) ||
              (trBlobResp.base64 &&
                trBlobResp.base64.length >= 2048 &&
                resp.base64 &&
                resp.base64 === trBlobResp.base64))
        );
      if (isDuplicateSlOfTr(slBlobResp)) {
        await new Promise((r) => setTimeout(r, 350));
        if (!autoSltaEnabled || !isAnyS1HuntActive()) {
          return { action: "aborted" };
        }
        const retryExclude = Array.from(new Set([...slExcludeUrls, slBlobResp.sourceUrl].filter(Boolean)));
        const slRetry = await sendTabMessageSafe(tabId, {
          ...slFetchMsg,
          excludeUrls: retryExclude,
        }).catch(() => null);
        if (slRetry?.ok) slBlobResp = slRetry;
      }
      if (!slBlobResp?.ok || isDuplicateSlOfTr(slBlobResp)) {
        return {
          action: "fallback_full",
          reason: slBlobResp?.error || "Gagal mengambil PDF Surat Lamaran.",
          prefetchedTranskripBlob: trBlobResp,
          prefetchedTranskripOcr: ocrData,
        };
      }
      const s1LamaranRef = buildSuratLamaranRef(
        {
          nik,
          nama,
          tempat_lahir: CURRENT_SSCASN_IDENTITY.tempat_lahir || "",
          tgl_lahir: tglKtp,
        },
        "Umum"
      );
      const slOcrRes = await analyzeDocForHunt(slBlobResp, "surat_lamaran", s1LamaranRef);
      if (!autoSltaEnabled || !isAnyS1HuntActive()) {
        return { action: "aborted" };
      }
      if (!slOcrRes.ok || !slOcrRes.ocrData?.ok || slOcrRes.ocrData?.corrupt) {
        if (msOn && slOcrRes.isNetworkOrServerError) {
          return {
            action: "pause",
            error: slOcrRes.error || "Local OCR Server offline/error saat scan Surat Lamaran.",
          };
        }
        return {
          action: "fallback_full",
          reason: slOcrRes.error || "Gagal mengecek isi Surat Lamaran.",
          prefetchedTranskripBlob: trBlobResp,
          prefetchedTranskripOcr: ocrData,
          prefetchedLamaranBlob: slBlobResp,
        };
      }
      slOcrData = slOcrRes.ocrData;
      const slHit = getSuratLamaranHuntTmsFinding(slOcrData);
      if (slHit) {
        return {
          action: "hit",
          hitType: "tms",
          hitReason: slHit.title || "Indikasi TMS Surat Lamaran",
          prefetchedTranskripBlob: trBlobResp,
          prefetchedTranskripOcr: ocrData,
          prefetchedLamaranBlob: slBlobResp,
          prefetchedLamaranOcr: slOcrData,
        };
      }
    }

    if (!msOn || !canStillBeMs) {
      const skipParts = [];
      if (trSkipReason) skipParts.push(trSkipReason);
      if (needLamaranProbe) skipParts.push("Surat Lamaran aman (tidak ada indikasi TMS)");
      return {
        action: "skip",
        pageCount: resolvedPageCount,
        skipReason: skipParts.join(" • ") || "Bukan target TMS",
        nik,
        noRegister,
        nama,
      };
    }

    if (trMsEval && !trMsEval.ok) {
      return {
        action: "skip",
        pageCount: resolvedPageCount,
        skipReason: trMsEval.reason || "Transkrip/Akreditasi belum Pasti MS",
        nik,
        noRegister,
        nama,
      };
    }

    return {
      action: "verify_ms_full",
      pageCount: resolvedPageCount,
      prefetchedTranskripBlob: trBlobResp,
      prefetchedTranskripOcr: ocrData,
      prefetchedLamaranBlob: slBlobResp,
      prefetchedLamaranOcr: slOcrData,
      nik,
      noRegister,
      nama,
    };
  }

  function isSkipClosedEnabled() {
    return $("chkSkipClosedApplicant") ? Boolean($("chkSkipClosedApplicant").checked) : skipClosedApplicantEnabled;
  }

  function pruneClosedSkippedApplicants() {
    const now = Date.now();
    for (const [k, v] of Array.from(closedSkippedApplicants.entries())) {
      if (!v || (v.closedAt && now - v.closedAt > CLOSED_APPLICANT_TTL_MS)) {
        closedSkippedApplicants.delete(k);
      }
    }
    if (closedSkippedApplicants.size > CLOSED_APPLICANT_MAX_ITEMS) {
      const sorted = Array.from(closedSkippedApplicants.entries()).sort(
        (a, b) => (a[1]?.closedAt || 0) - (b[1]?.closedAt || 0)
      );
      const dropCount = sorted.length - CLOSED_APPLICANT_MAX_ITEMS;
      for (let i = 0; i < dropCount; i += 1) {
        closedSkippedApplicants.delete(sorted[i][0]);
      }
    }
  }

  function renderClosedSkippedUi() {
    const badge = $("closedSkippedCountBadge");
    const resetBtn = $("btnResetClosedSkipped");
    const count = closedSkippedApplicants.size;
    if (badge) {
      badge.textContent = `(${count} dilewati)`;
      badge.classList.toggle("hidden", count === 0);
      if (count > 0) {
        const preview = Array.from(closedSkippedApplicants.values())
          .slice(-10)
          .map((x) => `${x.nik || x.noRegister}${x.nama ? ` - ${x.nama}` : ""}`)
          .join("\n");
        badge.title = `Pelamar yang di-Close:\n${preview}`;
      } else {
        badge.title = "";
      }
    }
    if (resetBtn) {
      resetBtn.classList.toggle("hidden", count === 0);
    }
  }

  function saveClosedSkippedApplicants() {
    pruneClosedSkippedApplicants();
    try {
      chrome.storage?.local?.set?.({
        closedSkippedApplicants: Array.from(closedSkippedApplicants.values()),
      });
    } catch {
      // ignore storage errors in test stubs
    }
  }

  function commitClosedApplicant(info) {
    if (!info || !isSkipClosedEnabled()) return false;
    const nik = String(info.nik || "").trim();
    const noRegister = String(info.noRegister || "").trim();
    const key = nik || (noRegister ? `reg:${noRegister}` : "");
    if (!key) return false;
    closedSkippedApplicants.set(key, {
      nik,
      noRegister,
      nama: String(info.nama || "").trim(),
      closedAt: Date.now(),
    });
    saveClosedSkippedApplicants();
    renderClosedSkippedUi();
    return true;
  }

  function clearAllClosedSkippedApplicants() {
    closedSkippedApplicants.clear();
    clearS1HuntSkipped();
    pendingClosedApplicant = null;
    try {
      chrome.storage?.local?.remove?.("verdokPendingDetailClose");
      chrome.storage?.local?.set?.({ closedSkippedApplicants: [] });
    } catch {
      // ignore
    }
    renderClosedSkippedUi();
    renderS1TmsHuntUi();
  }

  function getPoolExcludedApplicants(roamingTabId = null) {
    const nikSet = new Set();
    const regSet = new Set();
    for (const [tid, entry] of tabPool.entries()) {
      if (!entry) continue;
      const entryTabId = entry.tabId ?? tid;
      if (roamingTabId !== null && roamingTabId !== undefined && entryTabId === roamingTabId) {
        continue;
      }
      const nik = String(entry.nik || "").trim();
      const noReg = String(entry.noRegister || "").trim();
      if (nik) nikSet.add(nik);
      if (noReg) regSet.add(noReg);
    }
    for (const booked of preBookQueue) {
      if (!booked) continue;
      const nik = String(booked.nik || "").trim();
      const noReg = String(booked.noRegister || "").trim();
      if (nik) nikSet.add(nik);
      if (noReg) regSet.add(noReg);
    }
    return {
      excludeNiks: Array.from(nikSet),
      excludeRegs: Array.from(regSet),
    };
  }

  function getCombinedExcludeLists(forTabId = null) {
    const nikSet = new Set(autoSltaSkippedNiks);
    const regSet = new Set();
    if (isSkipClosedEnabled()) {
      pruneClosedSkippedApplicants();
      for (const item of closedSkippedApplicants.values()) {
        if (item?.nik) nikSet.add(item.nik);
        if (item?.noRegister) regSet.add(item.noRegister);
      }
    }
    if (isAnyS1HuntActive()) {
      for (const n of s1HuntSkippedNiks) if (n) nikSet.add(n);
      for (const r of s1HuntSkippedRegs) if (r) regSet.add(r);
    }
    if (autoMode === "s1") {
      for (const n of s1NonTargetSkippedNiks) if (n) nikSet.add(n);
      for (const r of s1NonTargetSkippedRegs) if (r) regSet.add(r);
    }
    if (isMultiTabSltaActive()) {
      const poolExcl = getPoolExcludedApplicants(forTabId);
      for (const n of poolExcl.excludeNiks) nikSet.add(n);
      for (const r of poolExcl.excludeRegs) regSet.add(r);
    }
    return {
      excludeNiks: Array.from(nikSet),
      excludeRegs: Array.from(regSet),
    };
  }

  const processedFastRoamIds = new Set();

  function resetAutoListErrorState() {
    autoSltaSkippedNiks.clear();
    processedFastRoamIds.clear();
    autoSltaRefreshSweepCount = 0;
    autoSltaLastRefreshMethod = "";
    autoSltaSameNikAttemptCount = 0;
    autoSltaLastAttemptedNik = "";
    autoSltaAwaitingRefreshUntil = 0;
    autoSltaButtonWaitStartedAt = 0;
    autoSltaListEmptySince = 0;
    autoSltaFilterWaitStartedAt = 0;
    autoSltaFilterSettleUntil = 0;
    autoSltaPreFilterNiks = [];
    autoSltaLastKnownListNiks = [];
  }

  function resetTransientListRoamState() {
    autoSltaHandledDetailKey = "";
    autoSltaListEmptyTicks = 0;
    autoSltaFilterAppliedOnList = false;
    autoSltaFilterSettleUntil = 0;
    autoSltaPreFilterNiks = [];
    autoSltaCooldownUntil = 0;
    autoSltaLastClickGuard = { nik: "", until: 0 };
    s1HuntPendingExit = null;
    s1HuntUnchangedRefreshCount = 0;
    s1HuntLastExhaustedSig = "";
    autoS1OpenedDetailFromList = false;
    resetAutoListErrorState();
  }

  async function ensureOcrOnlineFast() {
    if (lastOcrOnline) {
      if (Date.now() - lastOcrCheckAt >= 15000) {
        void checkOcrHealth();
      }
      return true;
    }
    return await checkOcrHealth();
  }

  function getPersistentExcludeNiks(forTabId = null) {
    const persistent = new Set();
    if (isSkipClosedEnabled()) {
      for (const item of closedSkippedApplicants.values()) {
        if (item?.nik) persistent.add(item.nik);
      }
    }
    if (isAnyS1HuntActive()) {
      for (const n of s1HuntSkippedNiks) {
        if (n) persistent.add(n);
      }
    }
    if (autoMode === "s1") {
      for (const n of s1NonTargetSkippedNiks) {
        if (n) persistent.add(n);
      }
    }
    if (isMultiTabSltaActive()) {
      for (const n of getPoolExcludedApplicants(forTabId).excludeNiks) {
        if (n) persistent.add(n);
      }
    }
    return Array.from(persistent);
  }

  function buildFastClaimPayload({ previousNiks = [], emptyState = false, forTabId = null } = {}) {
    const { excludeNiks, excludeRegs } = getCombinedExcludeLists(forTabId);
    const koreksiOnly = isS1KoreksiModeActive();
    return {
      enabled: true,
      mode: autoMode,
      targetJabatan: autoS1Jabatan,
      koreksiOnly,
      excludeNiks,
      excludeRegs,
      previousNiks: Array.isArray(previousNiks) ? previousNiks : [],
      emptyState: Boolean(emptyState),
      pickOrder: autoPickOrder,
      genderFilter: autoGenderFilter,
      rapidBurst: Boolean(autoRapidBurstEnabled),
      apiDirect: koreksiOnly ? false : Boolean(autoApiDirectEnabled),
    };
  }

  function buildFastRoamPayload(forTabId = null) {
    const { excludeNiks, excludeRegs } = getCombinedExcludeLists(forTabId);
    const koreksiOnly = isS1KoreksiModeActive();
    const canAutoRefresh =
      autoSltaRefreshSweepCount + 1 <= AUTO_LIST_REFRESH_MAX_SWEEPS &&
      !(autoMode === "s1" && isAnyS1HuntActive());
    const activeCap = getValidCapturedFilterForMode(autoMode);
    const lockTarget = autoMode === "slta" ? getEffectiveSltaLockTarget() : autoSltaStandbyTarget;
    const maxExtraWins =
      isMultiTabSltaActive() && Boolean(autoApiDirectEnabled) && !koreksiOnly
        ? Math.max(0, lockTarget - Math.max(1, tabPool.size) - (autoMode === "slta" ? preBookQueue.length : 0))
        : 0;
    return {
      enabled: Boolean(autoSltaEnabled),
      mode: autoMode,
      targetJabatan: autoS1Jabatan,
      koreksiOnly,
      excludeNiks,
      excludeRegs,
      persistentExcludeNiks: getPersistentExcludeNiks(forTabId),
      allowAutoRefresh: canAutoRefresh,
      pickOrder: autoPickOrder,
      genderFilter: autoGenderFilter,
      rapidBurst: Boolean(autoRapidBurstEnabled),
      apiDirect: koreksiOnly ? false : Boolean(autoApiDirectEnabled),
      maxExtraWins,
      sharedFilterReq: activeCap?.filterReq || null,
      sharedApiBase: activeCap?.apiBase || "",
      sharedFilterResponseTemplate: activeCap?.filterResponseTemplate || "",
    };
  }

  function applyFastRoamEvent(ev) {
    if (!ev || !ev.action) return "";
    if (ev.id) {
      if (processedFastRoamIds.has(ev.id)) return "";
      processedFastRoamIds.add(ev.id);
      if (processedFastRoamIds.size > 60) {
        const oldest = processedFastRoamIds.values().next().value;
        if (oldest) processedFastRoamIds.delete(oldest);
      }
    }

    const shortErr = formatListErrorSummary(ev.errorText);
    if (ev.action === "roamed") {
      if (ev.failedNik) autoSltaSkippedNiks.add(ev.failedNik);
      autoSltaLastClickGuard = { nik: "", until: 0 };
      autoSltaSameNikAttemptCount = 0;
      autoSltaLastAttemptedNik = "";
      emitAuditEvent("list_lock_error", {
        meta: {
          error_kind: shortErr,
          skipped_cards: autoSltaSkippedNiks.size,
          avail_cards: ev.availCards || 0,
          total_cards: ev.totalCards || 0,
          via: "fast_roam",
        },
      });
      recordClickedApplicant(ev.nextNik || "");
      setAutoSltaStatus(
        `⚡ ${shortErr} (NIK ${ev.failedNik || "?"}) — langsung coba NIK ${ev.nextNik || "berikutnya"} (${autoSltaSkippedNiks.size}/${ev.totalCards || "?"})...`
      );
      return "roamed";
    }

    if (ev.action === "refreshed") {
      autoSltaSkippedNiks.clear();
      autoSltaLastClickGuard = { nik: "", until: 0 };
      autoSltaSameNikAttemptCount = 0;
      autoSltaLastAttemptedNik = "";
      autoSltaListEmptyTicks = 0;
      autoSltaListEmptySince = 0;
      autoSltaButtonWaitStartedAt = 0;
      autoSltaRefreshSweepCount += 1;
      autoSltaLastRefreshMethod = "button";
      if (Array.isArray(ev.previousNiks) && ev.previousNiks.length > 0) {
        autoSltaLastKnownListNiks = ev.previousNiks.slice();
      }
      autoSltaCooldownUntil = Date.now() + AUTO_LIST_REFRESH_MIN_COOLDOWN_MS;
      autoSltaAwaitingRefreshUntil = Date.now() + AUTO_LIST_REFRESH_MAX_WAIT_MS;
      emitAuditEvent("list_refresh", {
        meta: {
          method: "button",
          sweep: autoSltaRefreshSweepCount,
          empty_state: false,
          reason: shortErr,
          via: "fast_roam",
        },
      });
      setAutoSltaStatus(
        `⚡ ${shortErr} — semua kartu sudah dicoba, menekan tombol Refresh (${autoSltaRefreshSweepCount}/∞)...`
      );
      return "refreshed";
    }

    if (ev.action === "exhausted" || ev.action === "error_only") {
      if (ev.failedNik) autoSltaSkippedNiks.add(ev.failedNik);
      autoSltaLastClickGuard = { nik: "", until: 0 };
      autoSltaSameNikAttemptCount = 0;
      autoSltaLastAttemptedNik = "";
      autoSltaCooldownUntil = 0;
      return ev.action === "exhausted" ? "needs_refresh" : "error_only";
    }

    return "";
  }

  const AUDIT_TELEMETRY_ENABLED = false;
  let autoAuditListEnteredAt = 0;
  let autoAuditLastClickAt = 0;

  function emitAuditEvent(event, { durationMs = null, meta = {} } = {}) {
    try {
      if (!AUDIT_TELEMETRY_ENABLED || typeof fetch !== "function" || !chrome?.runtime?.id || !lastOcrOnline) return;
      const payload = {
        source: "verdok-copilot",
        event: String(event || "unknown"),
        mode: autoMode || "slta",
        meta: {
          auto_mode: autoMode || "slta",
          hunt_active: autoMode === "s1" && isAnyS1HuntActive(),
          ...(meta || {}),
        },
      };
      if (typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs >= 0) {
        payload.duration_ms = Math.round(durationMs * 10) / 10;
      }
      void fetch(`${OCR_SERVER}/audit/event`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }).catch(() => {});
    } catch {
      // Strictly fail-safe: audit telemetry must never affect extension behavior
    }
  }

  function recordClickedApplicant(clickedNik) {
    const nik = String(clickedNik || "").trim();
    if (nik && nik === autoSltaLastAttemptedNik) {
      autoSltaSameNikAttemptCount += 1;
    } else {
      autoSltaLastAttemptedNik = nik;
      autoSltaSameNikAttemptCount = nik ? 1 : 0;
    }
    autoAuditLastClickAt = Date.now();
    if (autoMode === "s1") autoS1OpenedDetailFromList = true;
    autoSltaAwaitingRefreshUntil = 0;
    autoSltaButtonWaitStartedAt = 0;
    autoSltaListEmptySince = 0;
    autoSltaListEmptyTicks = 0;
    autoSltaCooldownUntil = Date.now() + AUTO_LIST_POLL_INTERVAL_MS;
    autoSltaLastClickGuard = { nik, until: Date.now() + AUTO_LIST_SILENT_CLICK_GUARD_MS };
    emitAuditEvent("list_click", {
      meta: { skipped_cards: autoSltaSkippedNiks.size },
    });
    setAutoSltaStatus(
      `Membuka detail pelamar${nik ? " (NIK " + nik + ")" : ""}...`
    );
  }

  async function claimTopApplicantOnList(tabId, { isS1, topNikFallback = "" } = {}) {
    const clickLists = getCombinedExcludeLists(isMultiTabSltaActive() ? tabId : null);
    const koreksiOnly = Boolean(isS1 && isS1KoreksiModeActive());
    const clickResp = await sendTabMessageSafe(
      tabId,
      isS1
        ? {
            type: "CLICK_TOP_S1_VERIFIKASI",
            targetJabatan: autoS1Jabatan,
            koreksiOnly,
            excludeNiks: clickLists.excludeNiks,
            excludeRegs: clickLists.excludeRegs,
            pickOrder: autoPickOrder,
            genderFilter: autoGenderFilter,
            rapidBurst: Boolean(autoRapidBurstEnabled),
            apiDirect: koreksiOnly ? false : Boolean(autoApiDirectEnabled),
          }
        : {
            type: "CLICK_TOP_SLTA_VERIFIKASI",
            excludeNiks: clickLists.excludeNiks,
            excludeRegs: clickLists.excludeRegs,
            pickOrder: autoPickOrder,
            genderFilter: autoGenderFilter,
            rapidBurst: Boolean(autoRapidBurstEnabled),
            apiDirect: Boolean(autoApiDirectEnabled),
          }
    );
    if (clickResp?.ok) {
      recordClickedApplicant(clickResp.nik || topNikFallback || "");
      return true;
    }
    if (clickResp?.apiDirect) {
      if (clickResp.apiHookMissing) {
        void ensureApiHookInjectedInTab(tabId);
      }
      setAutoSltaStatus(clickResp.error || "⚡ Mode API Langsung (0ms) sedang mencari pelamar...");
      return false;
    }
    setAutoSltaStatus(`Menunggu: ${clickResp?.error || "gagal klik tombol VERIFIKASI"}`);
    return false;
  }

  function formatListErrorSummary(errorText) {
    const cleaned = String(errorText || "").replace(/\s+/g, " ").trim();
    if (/sedang\s+diverifikasi\s+oleh\s+verifikator\s+lain/i.test(cleaned)) {
      return "Terkunci verifikator lain";
    }
    const stripped = cleaned.replace(/^ERROR\s*[:\-]?\s*/i, "").trim();
    if (!stripped) return "Response error dari SSCASN";
    return stripped.length > 72 ? `${stripped.slice(0, 69)}...` : stripped;
  }

  async function refreshListAfterRoamingExhausted(tabId, reasonText, modeLabel, opts = {}) {
    const nextSweep = autoSltaRefreshSweepCount + 1;
    if (nextSweep > AUTO_LIST_REFRESH_MAX_SWEEPS) {
      stopAutoSlta(
        `${modeLabel} dijeda: gagal mendapatkan pelamar setelah ${AUTO_LIST_REFRESH_MAX_SWEEPS}x refresh (${reasonText}). Coba Refresh manual lalu klik Mulai lagi.`
      );
      return;
    }

    const actionPrefix = opts.emptyState
      ? `⚠️ ${reasonText}`
      : `⚠️ ${reasonText} — semua kartu sudah dicoba`;
    const prevNiks = opts.emptyState
      ? []
      : Array.from(new Set([...autoSltaLastKnownListNiks, ...autoSltaSkippedNiks]));

    try {
      const forTabId = isMultiTabSltaActive() ? tabId : null;
      const persistentExcludeNiks = new Set(getPersistentExcludeNiks(forTabId));
      const armFastClaim = {
        ...buildFastClaimPayload({ previousNiks: prevNiks, emptyState: Boolean(opts.emptyState), forTabId }),
        excludeNiks: getCombinedExcludeLists(forTabId).excludeNiks.filter(
          (n) => !autoSltaSkippedNiks.has(n) || persistentExcludeNiks.has(n)
        ),
      };
      const refreshResp = await sendTabMessageSafe(tabId, {
        type: "CLICK_SSCASN_REFRESH_BUTTON",
        armFastClaim,
      });
      if (refreshResp?.ok) {
        autoSltaSkippedNiks.clear();
        autoSltaLastClickGuard = { nik: "", until: 0 };
        autoSltaSameNikAttemptCount = 0;
        autoSltaLastAttemptedNik = "";
        autoSltaListEmptyTicks = 0;
        autoSltaListEmptySince = 0;
        autoSltaButtonWaitStartedAt = 0;
        autoSltaRefreshSweepCount = nextSweep;
        autoSltaLastRefreshMethod = "button";
        const extraCd = Number(opts.extraCooldownMs) > 0 ? Number(opts.extraCooldownMs) : 0;
        autoSltaCooldownUntil = Date.now() + AUTO_LIST_REFRESH_MIN_COOLDOWN_MS + extraCd;
        autoSltaAwaitingRefreshUntil = Date.now() + AUTO_LIST_REFRESH_MAX_WAIT_MS;
        emitAuditEvent("list_refresh", {
          meta: {
            method: "button",
            sweep: nextSweep,
            empty_state: Boolean(opts.emptyState),
            reason: reasonText,
          },
        });
        setAutoSltaStatus(
          `${actionPrefix}, menekan tombol Refresh (${autoSltaRefreshSweepCount}/∞)...`
        );
        return;
      }
      if (refreshResp?.reason === "disabled") {
        if (!autoSltaButtonWaitStartedAt) {
          autoSltaButtonWaitStartedAt = Date.now();
        }
        if (Date.now() - autoSltaButtonWaitStartedAt < AUTO_LIST_BUTTON_DISABLED_RELOAD_MS) {
          autoSltaCooldownUntil = Date.now() + AUTO_LIST_POLL_INTERVAL_MS;
          setAutoSltaStatus(`${actionPrefix}, menunggu proses Refresh SSCASN selesai...`);
          return;
        }
      }
    } catch {
      // Fallback to full page reload below
    }

    autoSltaSkippedNiks.clear();
    autoSltaLastClickGuard = { nik: "", until: 0 };
    autoSltaSameNikAttemptCount = 0;
    autoSltaLastAttemptedNik = "";
    autoSltaListEmptyTicks = 0;
    autoSltaListEmptySince = 0;
    autoSltaButtonWaitStartedAt = 0;
    autoSltaAwaitingRefreshUntil = 0;
    autoSltaRefreshSweepCount = nextSweep;
    autoSltaLastRefreshMethod = "reload";
    autoSltaFilterAppliedOnList = false;
    autoSltaCooldownUntil = Date.now() + (opts.emptyState ? 1800 : 1600);
    emitAuditEvent("list_refresh", {
      meta: {
        method: "reload",
        sweep: nextSweep,
        empty_state: Boolean(opts.emptyState),
        reason: reasonText,
      },
    });
    setAutoSltaStatus(
      `${actionPrefix}, me-refresh halaman SSCASN (${autoSltaRefreshSweepCount}/∞)...`
    );
    await sendTabMessageSafe(tabId, { type: "RELOAD_SSCASN_PAGE" });
  }

  async function handleAutoListError(tabId, st, modeLabel) {
    const isS1 = autoMode === "s1";
    const shortErr = formatListErrorSummary(st.listError);
    const failedNik = autoSltaLastAttemptedNik || st.topApplicantNik || "";

    try {
      await sendTabMessageSafe(tabId, { type: "ACK_LIST_ERROR" });
    } catch {
      // ignore if tab navigated mid-ack
    }

    autoSltaLastClickGuard = { nik: "", until: 0 };
    autoSltaSameNikAttemptCount = 0;
    autoSltaLastAttemptedNik = "";

    const availCount = isS1 ? (st.s1CardCount || 0) : (st.sltaCardCount || 0);
    const totalCount = isS1 ? (st.totalS1CardCount || availCount) : (st.totalSltaCardCount || availCount);
    emitAuditEvent("list_lock_error", {
      meta: {
        error_kind: shortErr,
        skipped_cards: autoSltaSkippedNiks.size + (failedNik && !autoSltaSkippedNiks.has(failedNik) ? 1 : 0),
        avail_cards: availCount,
        total_cards: totalCount,
      },
    });

    if (failedNik && !autoSltaSkippedNiks.has(failedNik)) {
      autoSltaSkippedNiks.add(failedNik);
      if (availCount > 1) {
        autoSltaCooldownUntil = 0;
        setAutoSltaStatus(
          `⚠️ ${shortErr} (NIK ${failedNik}) — lewati & coba kartu berikutnya (${autoSltaSkippedNiks.size}/${totalCount || "?"})...`
        );
        await claimTopApplicantOnList(tabId, { isS1 });
        return;
      }
    }

    await refreshListAfterRoamingExhausted(tabId, shortErr, modeLabel);
  }

  function populateS1JabatanSelect() {
    const sel = $("inAutoS1Jabatan");
    if (!sel || !RULES) return;
    sel.innerHTML = "";
    const optAll = document.createElement("option");
    optAll.value = "ALL_S1";
    optAll.textContent = "Semua Jabatan S-1 (Filter Umum saja)";
    sel.appendChild(optAll);

    const s1List = window.VerdokRulesEngine?.getS1JabatanList
      ? window.VerdokRulesEngine.getS1JabatanList(RULES)
      : [];
    s1List.forEach((j) => {
      const opt = document.createElement("option");
      opt.value = j.jabatan;
      const shortName = j.jabatan.replace(
        /Sistem Pemerintahan Berbasis Elektronik \(SPBE\)/i,
        "SPBE"
      );
      opt.textContent = shortName;
      sel.appendChild(opt);
    });
    if (autoS1Jabatan) sel.value = autoS1Jabatan;
  }

  function getActiveS1TargetLabel() {
    if (!autoS1Jabatan || autoS1Jabatan === "ALL_S1") return "Semua S-1";
    return autoS1Jabatan.replace(/Sistem Pemerintahan Berbasis Elektronik \(SPBE\)/i, "SPBE");
  }

  function setAutoSltaStatus(text) {
    if ($("autoSltaStatus")) $("autoSltaStatus").textContent = text;
  }

  function updateAutoSltaUi() {
    const isS1 = autoMode === "s1";
    const btn = $("btnToggleAutoSlta");
    const card = $("autoSltaCard");
    const titleEl = $("autoModeTitle");
    const wrapS1 = $("wrapS1TargetJabatan");
    const btnSltaPill = $("btnModeSlta");
    const btnS1Pill = $("btnModeS1");
    const filterBtn = $("btnFilterSlta");
    const quickBtn = $("btnQuickSlta");
    const lblTr = $("lblAutoValidTranskrip");

    if (card) card.classList.toggle("mode-s1", isS1);
    if (wrapS1) wrapS1.classList.toggle("hidden", !isS1);
    const wrapMultiTab = $("wrapSltaMultiTab");
    const wrapPreBook = $("wrapSltaPreBook");
    const multiTabOn = isMultiTabSltaActive();
    if (wrapMultiTab) wrapMultiTab.classList.remove("hidden");
    if (wrapPreBook) wrapPreBook.classList.toggle("hidden", isS1);
    const wrapPreBookBackup = $("wrapSltaPreBookBackup");
    if (wrapPreBookBackup) wrapPreBookBackup.classList.toggle("hidden", isS1);
    syncPreBookCountDropdown();
    updateMultiTabBadge();
    renderS1TmsHuntUi();
    if (btnSltaPill) btnSltaPill.classList.toggle("active", !isS1);
    if (btnS1Pill) btnS1Pill.classList.toggle("active", isS1);

    if (titleEl) {
      titleEl.innerHTML = isS1
        ? "🤖 Auto S-1 Umum <small>(Buka & Scan Otomatis • Submit/F5 Manual)</small>"
        : "🤖 Auto SLTA <small>(Buka & Scan Otomatis • Submit/F5 Manual)</small>";
    }
    if (filterBtn) {
      filterBtn.textContent = isS1
        ? `⚡ 1-Klik Filter: Belum Verifikasi + ${getActiveS1TargetLabel()} + Umum`
        : "⚡ 1-Klik Filter: Belum Verifikasi + Pengadministrasi Perkantoran + Umum";
    }
    if (quickBtn) {
      quickBtn.textContent = isS1
        ? "⚡ Mode Cepat S-1 (KTP + Transkrip/Akred + Lamaran)"
        : "⚡ Mode Cepat SLTA (KTP + 2 Dok)";
    }
    if (lblTr) {
      lblTr.innerHTML = isS1
        ? "Auto-centang <b>Valid</b> Transkrip+Akred S-1 (hanya jika Usia, Prodi, IPK cocok, cap/TTE &amp; Akreditasi PT/Prodi atau ket. inline bersih)"
        : "Auto-centang <b>Valid</b> Transkrip SLTA (hanya jika judul Transkrip/Daftar Nilai, cap stempel, identitas &amp; usia bersih)";
    }

    if (btn) {
      if (autoSltaEnabled) {
        btn.textContent = isS1 ? "⏹ Stop Auto S-1" : "⏹ Stop Auto SLTA";
        btn.className = "btn btn-auto-on";
        card?.classList.add("is-active");
      } else {
        btn.textContent = isS1 ? "▶ Mulai Auto S-1" : "▶ Mulai Auto SLTA";
        btn.className = "btn btn-auto-off";
        card?.classList.remove("is-active");
      }
    }
  }

  function setAutoMode(nextMode, { silent = false } = {}) {
    const normalized = nextMode === "s1" ? "s1" : "slta";
    if (autoSltaEnabled) {
      stopAutoSlta(`Auto dimatikan karena pindah ke mode ${normalized === "s1" ? "S-1 Umum" : "SLTA Umum"}.`);
    }
    autoMode = normalized;
    chrome.storage?.local?.set({ autoMode });
    updateAutoSltaUi();
    if (!silent) {
      setAutoSltaStatus(
        autoMode === "s1"
          ? `Mode S-1 Umum (${getActiveS1TargetLabel()}). Saat ON: otomatis buka peserta S-1 Umum teratas → scan KTP + Transkrip/Akreditasi + Lamaran. F5 & Submit 100% manual.`
          : "Nonaktif. Saat ON: di list otomatis buka peserta SLTA teratas → di detail otomatis jalankan Mode Cepat SLTA. Refresh (F5) & Submit 100% manual."
      );
    }
  }

  const ocrQueue = [];
  let ocrRunningTabId = null;
  let ocrQueueRunning = false;
  const ocrPendingPageData = new Map();
  const ocrClosedTabIds = new Set();
  isSltaOcrTabClosedHook = (tabId) => ocrClosedTabIds.has(tabId);
  let multiTabSessionEpoch = 0;
  const ocrTrackedInPoolTabs = new Set();

  function updateMultiTabBadge() {
    const multiTabBadge = $("sltaMultiTabBadge");
    const preBookBadge = $("sltaPreBookBadge");
    const multiTabOn = isMultiTabSltaActive();
    const preBookOn = isPreBookSltaActive();
    if (multiTabBadge) {
      if (!multiTabOn) {
        multiTabBadge.textContent = "";
        multiTabBadge.classList.add("hidden");
      } else {
        if (tabPool.size > 0 || ocrRunningTabId !== null || ocrQueue.length > 0) {
          let readyCount = 0;
          for (const [tid, entry] of tabPool.entries()) {
            if (entry?.stage === "ready" || tabResultsCache.get(tid)?.stage === "ready") {
              readyCount += 1;
            }
          }
          const queueInfo = ocrRunningTabId !== null
            ? ` • OCR ${ocrQueue.length + 1}`
            : ocrQueue.length > 0
            ? ` • antri ${ocrQueue.length}`
            : "";
          multiTabBadge.textContent = `(${readyCount}/${autoSltaStandbyTarget} siap${queueInfo})`;
        } else {
          multiTabBadge.textContent = `(${autoSltaStandbyTarget} tab)`;
        }
        multiTabBadge.classList.remove("hidden");
      }
    }
    if (preBookBadge) {
      if (!preBookOn && preBookQueue.length === 0) {
        preBookBadge.textContent = "";
        preBookBadge.classList.add("hidden");
      } else {
        const reserveTarget = getPreBookReserveTarget();
        if (preBookQueue.length > 0 || tabPool.size > 0) {
          preBookBadge.textContent = `(${preBookQueue.length}/${reserveTarget} cadangan)`;
        } else {
          preBookBadge.textContent = `(+${reserveTarget} cadangan)`;
        }
        preBookBadge.classList.remove("hidden");
      }
    }
  }

  function setActiveOcrLoader(text) {
    const loader = $("sltaLoader");
    const loaderText = $("sltaLoaderText");
    if (loader) loader.classList.remove("hidden");
    if (loaderText && text) loaderText.textContent = text;
  }

  function isOcrTabStillOpen(tabId) {
    if (!tabId || ocrClosedTabIds.has(tabId)) return false;
    if (tabPool.has(tabId) || tabId === currentActiveTabId) return true;
    if (ocrTrackedInPoolTabs.has(tabId) || tabPool.size > 0) return false;
    return true;
  }

  function enqueueSltaOcrTab(tabId, { prioritize = false, pageData = null, mode = autoMode } = {}) {
    if (!tabId) return false;
    if (ocrRunningTabId === tabId || tabResultsCache.get(tabId)?.stage === "ready") {
      return false;
    }
    const itemMode = mode === "s1" ? "s1" : "slta";
    ocrClosedTabIds.delete(tabId);
    const poolEntry = tabPool.get(tabId);
    if (poolEntry) {
      poolEntry.mode = itemMode;
      ocrTrackedInPoolTabs.add(tabId);
    }
    if (pageData) {
      ocrPendingPageData.set(tabId, pageData);
    }

    const existingIdx = ocrQueue.indexOf(tabId);
    if (existingIdx >= 0) {
      if (prioritize && existingIdx > 0) {
        ocrQueue.splice(existingIdx, 1);
        ocrQueue.unshift(tabId);
      }
    } else if (prioritize) {
      ocrQueue.unshift(tabId);
    } else {
      ocrQueue.push(tabId);
    }

    if (poolEntry && poolEntry.stage !== "ocr_running") {
      poolEntry.stage = "ocr_queued";
    }
    updateMultiTabBadge();
    void processNextOcrQueueItem();
    return true;
  }

  function promoteTabInOcrQueue(tabId) {
    if (!tabId) return false;
    if (ocrRunningTabId === tabId) {
      if (tabId === currentActiveTabId) {
        setActiveOcrLoader("⏳ Pre-scan OCR Tab ini sedang berjalan...");
      }
      return true;
    }
    const idx = ocrQueue.indexOf(tabId);
    if (idx < 0) return false;
    if (idx > 0) {
      ocrQueue.splice(idx, 1);
      ocrQueue.unshift(tabId);
    }
    if (tabId === currentActiveTabId) {
      setActiveOcrLoader("⏳ Pre-scan OCR Tab ini diprioritaskan...");
    }
    return true;
  }

  function removeTabFromOcrQueue(tabId) {
    if (!tabId) return;
    ocrClosedTabIds.add(tabId);
    for (let i = ocrQueue.length - 1; i >= 0; i -= 1) {
      if (ocrQueue[i] === tabId) ocrQueue.splice(i, 1);
    }
    ocrPendingPageData.delete(tabId);
    tabResultsCache.delete(tabId);
    updateMultiTabBadge();
  }

  function clearSltaOcrQueue() {
    ocrQueue.length = 0;
    ocrPendingPageData.clear();
    for (const entry of tabPool.values()) {
      if (entry?.stage === "ocr_queued") entry.stage = "idle";
    }
    updateMultiTabBadge();
  }

  async function processNextOcrQueueItem() {
    if (ocrQueueRunning || ocrRunningTabId !== null) return;
    ocrQueueRunning = true;
    try {
      while (ocrQueue.length > 0) {
        const nextTabId = ocrQueue.shift();
        if (!nextTabId) continue;

        if (!isOcrTabStillOpen(nextTabId)) {
          ocrPendingPageData.delete(nextTabId);
          tabResultsCache.delete(nextTabId);
          ocrTrackedInPoolTabs.delete(nextTabId);
          continue;
        }

        const pageData = ocrPendingPageData.get(nextTabId) || null;
        ocrPendingPageData.delete(nextTabId);

        ocrRunningTabId = nextTabId;
        const poolEntry = tabPool.get(nextTabId);
        const itemMode = poolEntry?.mode === "s1" ? "s1" : poolEntry?.mode === "slta" ? "slta" : autoMode;
        const itemModeTag = itemMode === "s1" ? "S-1" : "SLTA";
        if (poolEntry) {
          poolEntry.stage = "ocr_running";
        }
        updateMultiTabBadge();

        if (nextTabId === currentActiveTabId) {
          setActiveOcrLoader("⏳ Pre-scan OCR Tab ini sedang berjalan...");
        }

        let summary = null;
        let thrownErr = null;
        try {
          const checkOpts = {
            tabId: nextTabId,
            background: true,
            onProgress: (progressText) => {
              if (nextTabId === currentActiveTabId && !ocrClosedTabIds.has(nextTabId)) {
                setActiveOcrLoader(progressText);
              }
            },
          };
          summary =
            itemMode === "s1"
              ? await runQuickS1Check(pageData, { ...checkOpts, koreksiFocus: isS1KoreksiModeActive() })
              : await runQuickSltaCheck(pageData, checkOpts);
        } catch (err) {
          thrownErr = err;
        } finally {
          const wasClosed = !isOcrTabStillOpen(nextTabId);
          ocrRunningTabId = null;

          if (wasClosed) {
            tabResultsCache.delete(nextTabId);
            ocrPendingPageData.delete(nextTabId);
            ocrTrackedInPoolTabs.delete(nextTabId);
          } else {
            const entryAfter = tabPool.get(nextTabId);
            if (nextTabId === currentActiveTabId && $("sltaLoader")) {
              $("sltaLoader").classList.add("hidden");
            }
            if (summary?.ok) {
              if (entryAfter) {
                entryAfter.stage = "ready";
                entryAfter.mode = itemMode;
                if (summary.applicantKey) entryAfter.applicantKey = summary.applicantKey;
                if (summary.cacheEntry?.nik) entryAfter.nik = summary.cacheEntry.nik;
                if (summary.cacheEntry?.noRegister) entryAfter.noRegister = summary.cacheEntry.noRegister;
              }
              if (!wasClosed && nextTabId === currentActiveTabId && itemMode === autoMode) {
                hydrateSidePanelFromTabCache(nextTabId);
              }
            } else {
              const errMsg = summary?.error || thrownErr?.message || "";
              const isOffline = /offline/i.test(errMsg);
              if (entryAfter) entryAfter.stage = "error";
              if (!isOffline && nextTabId === currentActiveTabId) {
                const statusEl = $("pageStatus");
                if (statusEl) {
                  statusEl.textContent = `Gagal memindai dokumen Tab ini${errMsg ? `: ${errMsg}` : ""}. Klik Mode Cepat ${itemModeTag} untuk coba ulang.`;
                }
              }
              if (isOffline) {
                clearSltaOcrQueue();
                if (autoSltaEnabled) {
                  stopAutoSlta(`Auto ${itemModeTag} dijeda: ${errMsg || "Local OCR Server offline (jalankan ./start.sh)."}`);
                }
              }
            }
          }
          updateMultiTabBadge();
        }
      }
    } finally {
      ocrRunningTabId = null;
      ocrQueueRunning = false;
      updateMultiTabBadge();
    }
  }

  async function anchorMultiTabPoolFromActiveTab() {
    const epoch = multiTabSessionEpoch;
    const [tab] = (await chrome.tabs?.query?.({ active: true, currentWindow: true })) || [];
    if (epoch !== multiTabSessionEpoch || !autoSltaEnabled || !isMultiTabSltaActive()) return null;
    const allowInitialAutoStart = autoStartForceNavigateOnce;
    autoStartForceNavigateOnce = false;
    if (!tab?.id) {
      if (autoStartUrl && allowInitialAutoStart && typeof chrome.tabs?.create === "function") {
        const nav = await ensureTabOnAutoStartUrl(null, { forceFromList: true });
        if (epoch !== multiTabSessionEpoch || !autoSltaEnabled || !isMultiTabSltaActive()) return null;
        if (nav.tabId) {
          standbyListUrl = autoStartUrl;
          tabPool.set(nav.tabId, {
            tabId: nav.tabId,
            role: "list",
            stage: "roaming",
            nik: "",
            noRegister: "",
            applicantKey: "",
          });
          activeRoamTabId = nav.tabId;
          updateMultiTabBadge();
          return { id: nav.tabId, url: autoStartUrl };
        }
      }
      return null;
    }
    const curUrl = String(tab.url || "");
    const isDetailUrl = /\/detail(?:[/?#]|$)/i.test(curUrl);
    if (!/bkn\.go\.id/i.test(curUrl)) {
      if (autoStartUrl && allowInitialAutoStart && typeof chrome.tabs?.update === "function") {
        const nav = await ensureTabOnAutoStartUrl(tab, { forceFromList: true });
        if (epoch !== multiTabSessionEpoch || !autoSltaEnabled || !isMultiTabSltaActive()) return null;
        if (!nav.navigated && !nav.waiting) return null;
        standbyWindowId = tab.windowId ?? null;
        standbyListUrl = autoStartUrl;
        tabPool.set(tab.id, {
          tabId: tab.id,
          role: "list",
          stage: "roaming",
          nik: "",
          noRegister: "",
          applicantKey: "",
        });
        activeRoamTabId = tab.id;
        updateMultiTabBadge();
        return tab;
      }
      return null;
    }
    standbyWindowId = tab.windowId ?? null;
    rememberActiveTabContext(tab);
    if (isDetailUrl) {
      standbyListUrl = autoStartUrl || deriveListUrlFromDetail(curUrl);
      tabPool.set(tab.id, {
        tabId: tab.id,
        role: "detail",
        stage: "roaming",
        nik: "",
        noRegister: "",
        applicantKey: "",
      });
    } else {
      if (
        autoStartUrl &&
        !isAutoStartLoginOrSsoUrl(curUrl) &&
        !isSameAutoStartListUrl(curUrl, autoStartUrl) &&
        (allowInitialAutoStart ||
          (!isAutoStartVerifListUrl(curUrl) && isSameAutoStartHost(curUrl, autoStartUrl)))
      ) {
        await ensureTabOnAutoStartUrl(tab, { forceFromList: allowInitialAutoStart });
        if (epoch !== multiTabSessionEpoch || !autoSltaEnabled || !isMultiTabSltaActive()) return null;
        standbyListUrl = autoStartUrl;
      } else {
        standbyListUrl = autoStartUrl || curUrl;
      }
      tabPool.set(tab.id, {
        tabId: tab.id,
        role: "list",
        stage: "roaming",
        nik: "",
        noRegister: "",
        applicantKey: "",
      });
    }
    activeRoamTabId = tab.id;
    updateMultiTabBadge();
    return tab;
  }

  async function spawnNextStandbyListTab() {
    if (spawningStandbyTabPromise) {
      return await spawningStandbyTabPromise;
    }
    if (!autoSltaEnabled || !isMultiTabSltaActive()) return null;
    if (!standbyListUrl || tabPool.size >= autoSltaStandbyTarget || activeRoamTabId !== null) {
      return null;
    }
    const epoch = multiTabSessionEpoch;
    const run = async () => {
      if (!autoSltaEnabled || !isMultiTabSltaActive()) return null;
      if (!standbyListUrl || tabPool.size >= autoSltaStandbyTarget || activeRoamTabId !== null) {
        return null;
      }
      const createOpts = {
        url: standbyListUrl,
        active: false,
      };
      if (standbyWindowId !== null && standbyWindowId !== undefined) {
        createOpts.windowId = standbyWindowId;
      }
      let newTab = null;
      try {
        newTab = await chrome.tabs?.create?.(createOpts);
      } catch {
        return null;
      }
      if (!newTab?.id) return null;
      if (
        epoch !== multiTabSessionEpoch ||
        !autoSltaEnabled ||
        !isMultiTabSltaActive() ||
        activeRoamTabId !== null ||
        tabPool.size >= autoSltaStandbyTarget
      ) {
        try {
          chrome.tabs?.remove?.(newTab.id)?.catch?.(() => {});
        } catch {
          // ignore
        }
        return null;
      }
      tabPool.set(newTab.id, {
        tabId: newTab.id,
        role: "list",
        stage: "roaming",
        nik: "",
        noRegister: "",
        applicantKey: "",
      });
      activeRoamTabId = newTab.id;
      resetTransientListRoamState();
      updateMultiTabBadge();
      return newTab.id;
    };
    spawningStandbyTabPromise = run().finally(() => {
      spawningStandbyTabPromise = null;
    });
    return await spawningStandbyTabPromise;
  }

  function pickPreLockRelayTabId() {
    for (const [tid, entry] of tabPool.entries()) {
      if (tid && entry?.role === "detail") return tid;
    }
    for (const [tid, entry] of tabPool.entries()) {
      if (tid && entry?.role === "list") return tid;
    }
    if (currentActiveTabId) {
      const activeEntry = tabPool.get(currentActiveTabId);
      if (!activeEntry || activeEntry.role !== "prelock") {
        return currentActiveTabId;
      }
    }
    return null;
  }

  function canUseStandbyApiPreLock() {
    return Boolean(
      autoSltaEnabled &&
      isMultiTabSltaActive() &&
      !isS1KoreksiModeActive() &&
      (autoApiDirectEnabled || isPreBookSltaActive()) &&
      standbyListUrl &&
      getValidCapturedFilterForMode(autoMode) &&
      pickPreLockRelayTabId() !== null
    );
  }

  function countPreLockOpeningTabs() {
    let n = 0;
    for (const entry of tabPool.values()) {
      if (entry?.role === "prelock") n += 1;
    }
    return n;
  }

  async function deliverPreLockPayloadToTab(tabId) {
    const entry = tabPool.get(tabId);
    if (!entry || entry.role !== "prelock" || !entry.preLockPayload) return false;
    const payload = entry.preLockPayload;
    let delivered = false;
    if (typeof chrome.scripting?.executeScript === "function") {
      try {
        await chrome.scripting.executeScript({
          target: { tabId },
          world: "MAIN",
          injectImmediately: true,
          func: (pl) => {
            window.__verdokPreLockPayload = pl;
            window.dispatchEvent(new CustomEvent("verdok-prelock-inject", { detail: pl }));
          },
          args: [payload],
        });
        delivered = true;
      } catch {
        // Tab may still be initializing its document; will retry on onUpdated / tick.
      }
    }
    try {
      await chrome.tabs?.sendMessage?.(tabId, {
        type: "INSTALL_PRELOCK_PAYLOAD",
        payload,
      });
      delivered = true;
    } catch {
      // content.js may still be loading at document_idle.
    }
    if (delivered && tabPool.get(tabId) === entry) {
      entry.preLockDeliveredAt = Date.now();
    }
    return delivered;
  }

  function hasApplicantInTabPool({ id = "", nik = "", noRegister = "" } = {}) {
    const cleanId = String(id || "").trim();
    const cleanNik = String(nik || "").trim();
    const cleanReg = String(noRegister || "").trim();
    for (const entry of tabPool.values()) {
      if (!entry) continue;
      if (cleanNik && entry.nik && String(entry.nik).trim() === cleanNik) return true;
      if (cleanReg && entry.noRegister && String(entry.noRegister).trim() === cleanReg) return true;
      if (cleanId && entry.preLockPayload?.id && String(entry.preLockPayload.id).trim() === cleanId) return true;
      if (cleanId && entry.bookingSnapshot?.id && String(entry.bookingSnapshot.id).trim() === cleanId) return true;
    }
    return false;
  }

  function isApplicantNonTargetSkipped({ nik = "", noRegister = "", mode = autoMode } = {}) {
    if (mode !== "s1") return false;
    const cleanNik = String(nik || "").trim();
    const cleanReg = String(noRegister || "").trim();
    if (cleanNik && s1NonTargetSkippedNiks.has(cleanNik)) return true;
    if (cleanReg && s1NonTargetSkippedRegs.has(cleanReg)) return true;
    return false;
  }

  function hasApplicantInPreBookQueue({ id = "", nik = "", noRegister = "" } = {}) {
    const cleanId = String(id || "").trim();
    const cleanNik = String(nik || "").trim();
    const cleanReg = String(noRegister || "").trim();
    for (const item of preBookQueue) {
      if (!item) continue;
      if (cleanNik && item.nik && String(item.nik).trim() === cleanNik) return true;
      if (cleanReg && item.noRegister && String(item.noRegister).trim() === cleanReg) return true;
      if (cleanId && item.id && String(item.id).trim() === cleanId) return true;
    }
    return false;
  }

  function getPreBookStorageArea() {
    return chrome.storage?.session || null;
  }

  function getPreBookBackupStorageArea() {
    return chrome.storage?.local || null;
  }

  function storageAreaGet(area, keys) {
    return new Promise((resolve, reject) => {
      if (!area || typeof area.get !== "function") {
        resolve({});
        return;
      }
      let settled = false;
      const finish = (val, err) => {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve(val || {});
      };
      try {
        const maybePromise = area.get(keys, (res) => {
          const err = chrome.runtime?.lastError;
          if (err) finish(null, new Error(err.message || String(err)));
          else finish(res, null);
        });
        if (maybePromise && typeof maybePromise.then === "function") {
          maybePromise.then((res) => finish(res, null), (err) => finish(null, err));
        }
      } catch (err) {
        finish(null, err);
      }
    });
  }

  function storageAreaSet(area, obj) {
    return new Promise((resolve, reject) => {
      if (!area || typeof area.set !== "function") {
        reject(new Error("Storage tidak tersedia"));
        return;
      }
      let settled = false;
      const finish = (err) => {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve(true);
      };
      try {
        const maybePromise = area.set(obj, () => {
          const err = chrome.runtime?.lastError;
          if (err) finish(new Error(err.message || String(err)));
          else finish(null);
        });
        if (maybePromise && typeof maybePromise.then === "function") {
          maybePromise.then(() => finish(null), (err) => finish(err));
        }
      } catch (err) {
        finish(err);
      }
    });
  }

  function storageAreaRemove(area, keys) {
    return new Promise((resolve, reject) => {
      if (!area || typeof area.remove !== "function") {
        resolve(false);
        return;
      }
      let settled = false;
      const finish = (err) => {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve(true);
      };
      try {
        const maybePromise = area.remove(keys, () => {
          const err = chrome.runtime?.lastError;
          if (err) finish(new Error(err.message || String(err)));
          else finish(null);
        });
        if (maybePromise && typeof maybePromise.then === "function") {
          maybePromise.then(() => finish(null), (err) => finish(err));
        }
      } catch (err) {
        finish(err);
      }
    });
  }

  function formatBackupClock(ts) {
    const n = Number(ts) || 0;
    if (n <= 0) return "";
    const d = new Date(n);
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    return `${hh}:${mm}`;
  }

  function setPreBookBackupInfo(text, tone = "") {
    const el = $("sltaPreBookBackupInfo");
    if (!el) return;
    el.textContent = text;
    el.classList.toggle("is-ok", tone === "ok");
    el.classList.toggle("is-error", tone === "error");
    el.title = text;
  }

  function setClearPreBookBackupVisible(visible) {
    const btn = $("btnClearPreBookBackup");
    if (!btn) return;
    btn.classList.toggle("hidden", !visible);
  }

  function markPreBookQueueDirty() {
    preBookQueueDirty = true;
    preBookPersistSeq += 1;
  }

  function isApplicantClosedSkipped(nik = "", noRegister = "") {
    if (!isSkipClosedEnabled()) return false;
    const cleanNik = String(nik || "").trim();
    const cleanReg = String(noRegister || "").trim();
    if (cleanNik && closedSkippedApplicants.has(cleanNik)) return true;
    if (cleanReg && closedSkippedApplicants.has(`reg:${cleanReg}`)) return true;
    return false;
  }

  function normalizeBookingRecord(src, fallback = {}) {
    if (!src || typeof src !== "object") return null;
    const id = String(src.id || "").trim();
    const responseText = typeof src.responseText === "string" ? src.responseText : "";
    const winningItem = src.winningItem && typeof src.winningItem === "object" ? src.winningItem : null;
    if (!id || !responseText || !winningItem) return null;
    const filterReq =
      src.filterReq && src.filterReq.url && src.filterReq.bodyText
        ? {
            url: String(src.filterReq.url),
            bodyText: String(src.filterReq.bodyText),
            contentType: String(src.filterReq.contentType || "application/json"),
          }
        : null;
    const rawBookedAt = Number(src.bookedAt || fallback.bookedAt) || Date.now();
    return {
      id,
      nik: String(src.nik || fallback.nik || "").trim(),
      noRegister: String(src.noRegister || fallback.noRegister || "").trim(),
      nama: String(src.nama || fallback.nama || "").trim(),
      winningItem,
      responseText,
      filterResponseTemplate: String(src.filterResponseTemplate || fallback.filterResponseTemplate || "[]"),
      filterReq,
      apiBase: String(src.apiBase || fallback.apiBase || ""),
      bookedAt: rawBookedAt,
      reclaimAttempts: Number(src.reclaimAttempts) || 0,
      nextReclaimAt: Number(src.nextReclaimAt) || 0,
      unlockedPendingReclaim: Boolean(src.unlockedPendingReclaim),
      source: fallback.source === "open_tab" || src.source === "open_tab" ? "open_tab" : "queue",
    };
  }

  function serializeBookingItems(sourceItems, { includeSource = false } = {}) {
    const templates = [];
    const templateIdxMap = new Map();
    const filterReqs = [];
    const filterReqIdxMap = new Map();
    const items = [];
    let openTabCount = 0;
    for (const item of sourceItems || []) {
      if (!item || !item.id || !item.responseText || !item.winningItem) continue;
      const tpl = String(item.filterResponseTemplate || "[]");
      let tplIdx = templateIdxMap.get(tpl);
      if (tplIdx === undefined) {
        tplIdx = templates.length;
        templates.push(tpl);
        templateIdxMap.set(tpl, tplIdx);
      }
      let frIdx = -1;
      if (item.filterReq && item.filterReq.url && item.filterReq.bodyText) {
        const frKey = `${item.filterReq.url}\n${item.filterReq.bodyText}\n${item.filterReq.contentType || ""}`;
        frIdx = filterReqIdxMap.get(frKey);
        if (frIdx === undefined) {
          frIdx = filterReqs.length;
          filterReqs.push({
            url: item.filterReq.url,
            bodyText: item.filterReq.bodyText,
            contentType: item.filterReq.contentType || "application/json",
          });
          filterReqIdxMap.set(frKey, frIdx);
        }
      }
      const row = {
        id: String(item.id),
        nik: String(item.nik || "").trim(),
        noRegister: String(item.noRegister || "").trim(),
        nama: String(item.nama || ""),
        winningItem: item.winningItem,
        responseText: String(item.responseText),
        t: tplIdx,
        f: frIdx,
        apiBase: String(item.apiBase || ""),
        bookedAt: Number(item.bookedAt) || Date.now(),
        reclaimAttempts: Number(item.reclaimAttempts) || 0,
        nextReclaimAt: Number(item.nextReclaimAt) || 0,
        unlockedPendingReclaim: Boolean(item.unlockedPendingReclaim),
      };
      if (includeSource && item.source === "open_tab") {
        row.source = "open_tab";
        openTabCount += 1;
      }
      items.push(row);
    }
    const snapshot = {
      v: 1,
      savedAt: Date.now(),
      templates,
      filterReqs,
      items,
    };
    if (includeSource && openTabCount > 0) {
      snapshot.openTabCount = openTabCount;
    }
    return snapshot;
  }

  function serializePreBookQueue() {
    return serializeBookingItems(preBookQueue, { includeSource: false });
  }

  function sendTabMessageWithTimeout(tabId, message, timeoutMs = 1200) {
    return new Promise((resolve) => {
      if (!tabId || typeof chrome.tabs?.sendMessage !== "function") {
        resolve(null);
        return;
      }
      let settled = false;
      const done = (val) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve(val);
      };
      const timer = setTimeout(() => done(null), timeoutMs);
      try {
        const maybePromise = chrome.tabs.sendMessage(tabId, message);
        if (maybePromise && typeof maybePromise.then === "function") {
          maybePromise.then((res) => done(res || null), () => done(null));
        } else {
          done(null);
        }
      } catch {
        done(null);
      }
    });
  }

  async function collectOpenTabsForBackup({ maxAgeMs = PREBOOK_LOCK_DURATION_MS, nowTs = Date.now() } = {}) {
    const openTabItems = [];
    const handledTabIds = new Set();
    let skippedNoPayload = 0;
    let skippedExpired = 0;

    let queriedTabs = null;
    if (typeof chrome.tabs?.query === "function") {
      try {
        const targetWindowId = standbyWindowId ?? sidepanelWindowId;
        const queryOpts =
          targetWindowId !== null && targetWindowId !== undefined
            ? { windowId: targetWindowId }
            : { currentWindow: true };
        const res = await chrome.tabs.query(queryOpts);
        if (Array.isArray(res)) queriedTabs = res;
      } catch {
        queriedTabs = null;
      }
    }
    const liveTabIds = queriedTabs ? new Set(queriedTabs.map((t) => t?.id).filter((id) => id !== undefined && id !== null)) : null;

    const pushIfFresh = (rec) => {
      if (!rec) return;
      if (isApplicantClosedSkipped(rec.nik, rec.noRegister)) return;
      if (rec.bookedAt <= 0 || nowTs - rec.bookedAt > maxAgeMs) {
        skippedExpired += 1;
        return;
      }
      openTabItems.push(rec);
    };

    for (const [tid, entry] of tabPool.entries()) {
      if (!entry || entry.mode === "s1" || entry.stage === "skipping_non_target") continue;
      if (pendingDetailCloseByTab.has(tid)) {
        handledTabIds.add(tid);
        continue;
      }
      if (liveTabIds && !liveTabIds.has(tid)) {
        continue;
      }
      if (entry.role === "prelock" && entry.preLockPayload) {
        const rec = normalizeBookingRecord(entry.preLockPayload, {
          nik: entry.nik,
          noRegister: entry.noRegister,
          bookedAt: Number(entry.bookedAt || entry.preLockPayload.bookedAt || entry.preLockCreatedAt) || nowTs,
          source: "open_tab",
        });
        if (rec) {
          pushIfFresh(rec);
          handledTabIds.add(tid);
        }
      } else if (entry.role === "detail" && entry.bookingSnapshot) {
        const rec = normalizeBookingRecord(entry.bookingSnapshot, {
          nik: entry.nik,
          noRegister: entry.noRegister,
          bookedAt: Number(entry.bookedAt || entry.bookingSnapshot.bookedAt) || nowTs,
          source: "open_tab",
        });
        if (rec) {
          pushIfFresh(rec);
          handledTabIds.add(tid);
        }
      }
    }

    const detailCandidates = [];
    const candidateIds = new Set();
    const DETAIL_URL_RE = /\/portal\/verification\/verifikator\/[^/?#]+\/detail(?:[/?#]|$)/i;
    if (queriedTabs) {
      for (const tab of queriedTabs) {
        const tid = tab?.id;
        if (!tid || handledTabIds.has(tid) || candidateIds.has(tid)) continue;
        if (pendingDetailCloseByTab.has(tid)) continue;
        const poolEntry = tabPool.get(tid);
        if (poolEntry && (poolEntry.mode === "s1" || poolEntry.stage === "skipping_non_target")) continue;
        const tabUrl = String(tab?.url || "");
        if (!/bkn\.go\.id/i.test(tabUrl) || !DETAIL_URL_RE.test(tabUrl)) continue;
        candidateIds.add(tid);
        detailCandidates.push(tid);
      }
    } else {
      for (const [tid, entry] of tabPool.entries()) {
        if (!tid || handledTabIds.has(tid) || candidateIds.has(tid)) continue;
        if (!entry || entry.role !== "detail" || entry.mode === "s1" || entry.stage === "skipping_non_target") continue;
        if (pendingDetailCloseByTab.has(tid)) continue;
        candidateIds.add(tid);
        detailCandidates.push(tid);
      }
    }

    if (detailCandidates.length > 0) {
      const results = await Promise.all(
        detailCandidates.map(async (tid) => {
          const resp = await sendTabMessageWithTimeout(tid, { type: "GET_DETAIL_LOCK_SNAPSHOT" }, 1200);
          return { tid, resp };
        })
      );
      for (const { tid, resp } of results) {
        if (!resp || !resp.ok) {
          skippedNoPayload += 1;
          continue;
        }
        if (!resp.isDetail) continue;
        if (resp.isS1Detail && !resp.isSltaDetail) continue;
        if (resp.snapshot?.mode === "s1") continue;
        const meta = resp.pageMeta || {};
        if (isApplicantClosedSkipped(meta.nik || resp.snapshot?.nik, meta.noRegister || resp.snapshot?.noRegister)) {
          continue;
        }
        const rec = normalizeBookingRecord(resp.snapshot, {
          nik: meta.nik,
          noRegister: meta.noRegister,
          nama: meta.nama,
          source: "open_tab",
        });
        if (!rec) {
          skippedNoPayload += 1;
          continue;
        }
        const poolEntry = tabPool.get(tid);
        if (poolEntry && poolEntry.role === "detail") {
          poolEntry.bookingSnapshot = rec;
          if (!poolEntry.bookedAt) poolEntry.bookedAt = rec.bookedAt;
          if (!poolEntry.nik && rec.nik) poolEntry.nik = rec.nik;
          if (!poolEntry.noRegister && rec.noRegister) poolEntry.noRegister = rec.noRegister;
        }
        pushIfFresh(rec);
      }
    }

    return { items: openTabItems, skippedNoPayload, skippedExpired };
  }

  function hydratePreBookQueueSnapshot(raw, { nowTs = Date.now(), allowGrace = false } = {}) {
    if (!raw || raw.v !== 1 || !Array.isArray(raw.items)) {
      return { total: 0, restored: 0, restoredOpenTabs: 0, skippedExpired: 0, skippedDuplicate: 0, skippedInvalid: 0 };
    }
    const templates = Array.isArray(raw.templates) ? raw.templates : [];
    const filterReqs = Array.isArray(raw.filterReqs) ? raw.filterReqs : [];
    const maxAgeMs = allowGrace ? PREBOOK_HARD_TTL_MS : PREBOOK_LOCK_DURATION_MS;
    let restored = 0;
    let restoredOpenTabs = 0;
    let skippedExpired = 0;
    let skippedDuplicate = 0;
    let skippedInvalid = 0;
    for (const row of raw.items) {
      if (!row || !row.id || !row.responseText || !row.winningItem) {
        skippedInvalid += 1;
        continue;
      }
      const bookedAt = Number(row.bookedAt) || 0;
      const ageMs = nowTs - bookedAt;
      if (bookedAt <= 0 || ageMs > maxAgeMs) {
        skippedExpired += 1;
        continue;
      }
      const nik = String(row.nik || "").trim();
      const noRegister = String(row.noRegister || "").trim();
      if (
        hasApplicantInTabPool({ id: row.id, nik, noRegister }) ||
        hasApplicantInPreBookQueue({ id: row.id, nik, noRegister })
      ) {
        skippedDuplicate += 1;
        continue;
      }
      preBookQueue.push({
        id: String(row.id),
        nik,
        noRegister,
        nama: String(row.nama || ""),
        winningItem: row.winningItem,
        responseText: String(row.responseText),
        filterResponseTemplate: templates[row.t] || "[]",
        filterReq: row.f >= 0 ? filterReqs[row.f] || null : null,
        apiBase: String(row.apiBase || ""),
        bookedAt,
        reclaimAttempts: Number(row.reclaimAttempts) || 0,
        nextReclaimAt: Number(row.nextReclaimAt) || 0,
        unlockedPendingReclaim: Boolean(row.unlockedPendingReclaim),
      });
      restored += 1;
      if (row.source === "open_tab") restoredOpenTabs += 1;
    }
    if (restored > 0) {
      preBookQueue.sort((a, b) => (Number(a.bookedAt) || 0) - (Number(b.bookedAt) || 0));
      updateMultiTabBadge();
      scheduleNextPreBookReclaimTimer();
    }
    return {
      total: raw.items.length,
      restored,
      restoredOpenTabs,
      skippedExpired,
      skippedDuplicate,
      skippedInvalid,
    };
  }

  async function flushPreBookQueueStorage({ force = false } = {}) {
    if (preBookPersistTimer) {
      clearTimeout(preBookPersistTimer);
      preBookPersistTimer = null;
    }
    const area = getPreBookStorageArea();
    if (!area) return false;
    // Prevent an untouched/unloaded empty side panel from deleting a valid session queue
    // written by another context (e.g., service worker restore) during beforeunload/visibilitychange.
    if (!force && !preBookQueueDirty) {
      return false;
    }
    if (!force && preBookQueue.length === 0 && !preBookStorageLoaded) {
      return false;
    }
    const writeSeq = ++preBookPersistSeq;
    try {
      if (preBookQueue.length === 0) {
        if (typeof area.remove === "function") {
          await area.remove(PREBOOK_STORAGE_KEY);
        } else if (typeof area.set === "function") {
          await area.set({ [PREBOOK_STORAGE_KEY]: null });
        } else {
          return false;
        }
      } else if (typeof area.set === "function") {
        await area.set({ [PREBOOK_STORAGE_KEY]: serializePreBookQueue() });
      } else {
        return false;
      }
      if (writeSeq === preBookPersistSeq) {
        preBookQueueDirty = false;
      }
      return true;
    } catch {
      // Ignore quota/transient storage failures; in-memory queue stays dirty for retry
      return false;
    }
  }

  function schedulePreBookQueuePersist() {
    markPreBookQueueDirty();
    if (!getPreBookStorageArea()) return;
    if (preBookPersistTimer) return;
    preBookPersistTimer = setTimeout(() => {
      preBookPersistTimer = null;
      void flushPreBookQueueStorage();
    }, PREBOOK_PERSIST_DEBOUNCE_MS);
  }

  async function loadPreBookQueueFromStorage() {
    const area = getPreBookStorageArea();
    const loadEpoch = preBookLoadEpoch;
    if (!area || typeof area.get !== "function") {
      preBookStorageLoaded = true;
      return 0;
    }
    let raw = null;
    try {
      const res = await area.get([PREBOOK_STORAGE_KEY]);
      raw = res?.[PREBOOK_STORAGE_KEY] || null;
    } catch {
      if (loadEpoch === preBookLoadEpoch) preBookStorageLoaded = true;
      return 0;
    }
    if (loadEpoch !== preBookLoadEpoch) {
      return 0;
    }
    preBookStorageLoaded = true;
    const stats = hydratePreBookQueueSnapshot(raw, {
      nowTs: Date.now(),
      allowGrace: autoSltaEnabled && isPreBookSltaActive(),
    });
    return stats.restored;
  }

  function summarizePreBookBackup(raw, nowTs = Date.now()) {
    if (!raw || raw.v !== 1 || !Array.isArray(raw.items) || raw.items.length === 0) {
      return { exists: false, total: 0, fresh: 0, openTabTotal: 0, openTabFresh: 0, savedAt: 0 };
    }
    const maxAgeMs = autoSltaEnabled && isPreBookSltaActive() ? PREBOOK_HARD_TTL_MS : PREBOOK_LOCK_DURATION_MS;
    let fresh = 0;
    let openTabTotal = 0;
    let openTabFresh = 0;
    let sawSourceTag = false;
    for (const row of raw.items) {
      if (!row || !row.id || !row.responseText || !row.winningItem) continue;
      const isTab = row.source === "open_tab";
      if (isTab) {
        sawSourceTag = true;
        openTabTotal += 1;
      }
      const bookedAt = Number(row.bookedAt) || 0;
      if (bookedAt > 0 && nowTs - bookedAt <= maxAgeMs) {
        fresh += 1;
        if (isTab) openTabFresh += 1;
      }
    }
    if (!sawSourceTag && Number(raw.openTabCount) > 0) {
      openTabTotal = Math.min(raw.items.length, Number(raw.openTabCount) || 0);
      openTabFresh = Math.min(fresh, openTabTotal);
    }
    return {
      exists: true,
      total: raw.items.length,
      fresh,
      openTabTotal,
      openTabFresh,
      savedAt: Number(raw.savedAt) || 0,
    };
  }

  function renderPreBookBackupSummary(summary) {
    if (!summary?.exists) {
      setClearPreBookBackupVisible(false);
      setPreBookBackupInfo("Backup cadangan: belum ada");
      return;
    }
    setClearPreBookBackupVisible(true);
    const clock = formatBackupClock(summary.savedAt);
    const clockSuffix = clock ? ` (${clock})` : "";
    const hasTabs = (Number(summary.openTabTotal) || 0) > 0;
    if (summary.fresh === 0) {
      const tabPart = hasTabs ? ` (${summary.openTabTotal} tab)` : "";
      setPreBookBackupInfo(`Backup: 0/${summary.total} aktif${tabPart} — expired${clockSuffix}`, "error");
    } else if (summary.fresh < summary.total) {
      const tabPart = hasTabs ? ` (${summary.openTabFresh} tab)` : "";
      setPreBookBackupInfo(`Backup: ${summary.fresh}/${summary.total} aktif${tabPart}${clockSuffix}`, "ok");
    } else {
      const tabPart = hasTabs ? ` (${summary.openTabTotal} tab)` : "";
      setPreBookBackupInfo(`Backup: ${summary.total} aktif${tabPart}${clockSuffix}`, "ok");
    }
  }

  async function refreshPreBookBackupSummary() {
    const area = getPreBookBackupStorageArea();
    if (!area) {
      renderPreBookBackupSummary({ exists: false });
      return { exists: false, total: 0, fresh: 0, openTabTotal: 0, openTabFresh: 0, savedAt: 0 };
    }
    try {
      const res = await storageAreaGet(area, [PREBOOK_BACKUP_STORAGE_KEY]);
      const summary = summarizePreBookBackup(res?.[PREBOOK_BACKUP_STORAGE_KEY] || null);
      renderPreBookBackupSummary(summary);
      return summary;
    } catch {
      renderPreBookBackupSummary({ exists: false });
      return { exists: false, total: 0, fresh: 0, openTabTotal: 0, openTabFresh: 0, savedAt: 0 };
    }
  }

  async function backupPreBookQueueToLocal() {
    if (preBookBackupInFlight) {
      return { ok: false, count: 0, reason: "in_flight" };
    }
    const area = getPreBookBackupStorageArea();
    if (!area) {
      setPreBookBackupInfo("Storage lokal tidak tersedia.", "error");
      return { ok: false, count: 0 };
    }
    preBookBackupInFlight = true;
    try {
      prunePreBookQueue();
      const nowTs = Date.now();
      const maxAgeMs = autoSltaEnabled && isPreBookSltaActive() ? PREBOOK_HARD_TTL_MS : PREBOOK_LOCK_DURATION_MS;
      const openTabsResult = await collectOpenTabsForBackup({ maxAgeMs, nowTs });

      const combined = [];
      const seenIds = new Set();
      const seenNiks = new Set();
      const seenRegs = new Set();
      const registerItem = (rec) => {
        const cleanId = String(rec.id || "").trim();
        const cleanNik = String(rec.nik || "").trim();
        const cleanReg = String(rec.noRegister || "").trim();
        if (cleanId && seenIds.has(cleanId)) return false;
        if (cleanNik && seenNiks.has(cleanNik)) return false;
        if (cleanReg && seenRegs.has(cleanReg)) return false;
        if (cleanId) seenIds.add(cleanId);
        if (cleanNik) seenNiks.add(cleanNik);
        if (cleanReg) seenRegs.add(cleanReg);
        combined.push(rec);
        return true;
      };

      const sortedOpenTabs = openTabsResult.items
        .slice()
        .sort((a, b) => (Number(a.bookedAt) || 0) - (Number(b.bookedAt) || 0));
      let openTabCount = 0;
      for (const rec of sortedOpenTabs) {
        if (registerItem(rec)) openTabCount += 1;
      }

      let queueCount = 0;
      for (const item of preBookQueue) {
        const rec = normalizeBookingRecord(item, { source: "queue" });
        if (!rec) continue;
        if (isApplicantClosedSkipped(rec.nik, rec.noRegister)) continue;
        if (rec.bookedAt <= 0 || nowTs - rec.bookedAt > maxAgeMs) continue;
        if (registerItem(rec)) queueCount += 1;
      }

      if (combined.length === 0) {
        if (openTabsResult.skippedNoPayload > 0) {
          setPreBookBackupInfo(
            `${openTabsResult.skippedNoPayload} tab terbuka belum punya data lock (F5/buka ulang).`,
            "error"
          );
          return { ok: false, count: 0, skippedNoPayload: openTabsResult.skippedNoPayload, reason: "no_payload" };
        }
        setPreBookBackupInfo("Tidak ada cadangan atau tab terbuka untuk di-backup.", "error");
        return { ok: false, count: 0, reason: "empty" };
      }

      combined.sort((a, b) => (Number(a.bookedAt) || 0) - (Number(b.bookedAt) || 0));
      const snapshot = serializeBookingItems(combined, { includeSource: true });
      if (!snapshot.items.length) {
        setPreBookBackupInfo("Tidak ada cadangan valid untuk di-backup.", "error");
        return { ok: false, count: 0, reason: "empty" };
      }
      await storageAreaSet(area, { [PREBOOK_BACKUP_STORAGE_KEY]: snapshot });
      const clock = formatBackupClock(snapshot.savedAt);
      const clockSuffix = clock ? ` (${clock})` : "";
      setClearPreBookBackupVisible(true);
      if (openTabCount === 0 && openTabsResult.skippedNoPayload === 0) {
        setPreBookBackupInfo(`Backup OK: ${queueCount} cadangan${clockSuffix}`, "ok");
      } else {
        const parts = [];
        if (openTabCount > 0) parts.push(`${openTabCount} tab`);
        if (queueCount > 0) parts.push(`${queueCount} cadangan`);
        const extra = openTabsResult.skippedNoPayload > 0 ? `, ${openTabsResult.skippedNoPayload} tab tanpa data` : "";
        setPreBookBackupInfo(`Backup OK: ${snapshot.items.length} (${parts.join(" + ")}${extra})${clockSuffix}`, "ok");
      }
      return {
        ok: true,
        count: snapshot.items.length,
        openTabCount,
        queueCount,
        skippedNoPayload: openTabsResult.skippedNoPayload,
        savedAt: snapshot.savedAt,
      };
    } catch (err) {
      const msg = String(err?.message || err || "gagal menyimpan");
      setPreBookBackupInfo(`Gagal backup: ${msg}`, "error");
      return { ok: false, count: 0, error: msg };
    } finally {
      preBookBackupInFlight = false;
    }
  }

  async function restorePreBookQueueFromLocal() {
    const area = getPreBookBackupStorageArea();
    if (!area) {
      setPreBookBackupInfo("Storage lokal tidak tersedia.", "error");
      return { ok: false, restored: 0 };
    }
    let raw = null;
    try {
      const res = await storageAreaGet(area, [PREBOOK_BACKUP_STORAGE_KEY]);
      raw = res?.[PREBOOK_BACKUP_STORAGE_KEY] || null;
    } catch (err) {
      const msg = String(err?.message || err || "gagal membaca backup");
      setPreBookBackupInfo(`Gagal restore: ${msg}`, "error");
      return { ok: false, restored: 0, error: msg };
    }
    if (!raw || raw.v !== 1 || !Array.isArray(raw.items) || raw.items.length === 0) {
      setClearPreBookBackupVisible(false);
      setPreBookBackupInfo("Belum ada backup cadangan tersimpan.", "error");
      return { ok: false, restored: 0, reason: "missing" };
    }
    const stats = hydratePreBookQueueSnapshot(raw, {
      nowTs: Date.now(),
      allowGrace: autoSltaEnabled && isPreBookSltaActive(),
    });
    setClearPreBookBackupVisible(true);
    if (stats.restored > 0) {
      preBookStorageLoaded = true;
      markPreBookQueueDirty();
      await flushPreBookQueueStorage({ force: true });
      const extraParts = [];
      if (stats.restoredOpenTabs > 0) {
        const restoredQueue = stats.restored - stats.restoredOpenTabs;
        extraParts.push(
          restoredQueue > 0
            ? `${stats.restoredOpenTabs} tab + ${restoredQueue} cadangan`
            : `${stats.restoredOpenTabs} tab`
        );
      }
      if (stats.skippedExpired > 0) extraParts.push(`${stats.skippedExpired} >30 mnt`);
      if (stats.skippedDuplicate > 0) extraParts.push(`${stats.skippedDuplicate} sudah ada`);
      const suffix = extraParts.length > 0 ? ` (${extraParts.join(", ")})` : "";
      setPreBookBackupInfo(`Restore OK: ${stats.restored} dimuat${suffix}`, "ok");
      if (
        autoSltaEnabled &&
        autoMode === "slta" &&
        isMultiTabSltaActive() &&
        standbyListUrl &&
        tabPool.size < autoSltaStandbyTarget
      ) {
        void drainPreBookQueueToStandbyTabs({ epoch: multiTabSessionEpoch });
      }
      return { ok: true, ...stats };
    }
    if (stats.skippedExpired > 0 && stats.skippedDuplicate === 0) {
      setPreBookBackupInfo(`Backup expired (${stats.skippedExpired} >30 mnt).`, "error");
    } else if (stats.skippedDuplicate > 0) {
      setPreBookBackupInfo(`Semua ${stats.skippedDuplicate} cadangan backup sudah aktif.`, "ok");
    } else {
      setPreBookBackupInfo("Backup tidak berisi cadangan valid.", "error");
    }
    return { ok: false, ...stats };
  }

  async function clearPreBookBackupFromLocal() {
    const area = getPreBookBackupStorageArea();
    if (!area) return false;
    try {
      await storageAreaRemove(area, PREBOOK_BACKUP_STORAGE_KEY);
      renderPreBookBackupSummary({ exists: false });
      return true;
    } catch (err) {
      setPreBookBackupInfo(`Gagal hapus backup: ${String(err?.message || err)}`, "error");
      return false;
    }
  }

  function clearPreBookQueue({ persist = true } = {}) {
    preBookLoadEpoch += 1;
    if (preBookReclaimTimer) {
      clearTimeout(preBookReclaimTimer);
      preBookReclaimTimer = null;
    }
    preBookReclaimingIds.clear();
    preBookQueue.length = 0;
    updateMultiTabBadge();
    if (persist) {
      preBookStorageLoaded = true;
      markPreBookQueueDirty();
      void flushPreBookQueueStorage({ force: true });
    }
  }

  function isPreBookItemDueForReclaim(item, nowTs = Date.now()) {
    if (!item || !item.id || !item.winningItem) return false;
    if (preBookReclaimingIds.has(String(item.id))) return false;
    const attempts = Number(item.reclaimAttempts) || 0;
    if (attempts >= PREBOOK_RECLAIM_MAX_ATTEMPTS) return false;
    const nextAt = Number(item.nextReclaimAt) || 0;
    if (nextAt > 0 && nowTs < nextAt) return false;
    if (item.unlockedPendingReclaim) return true;
    const ageMs = nowTs - (Number(item.bookedAt) || 0);
    if (ageMs < PREBOOK_RENEW_AT_MS) return false;
    if (ageMs > PREBOOK_HARD_TTL_MS) return false;
    return true;
  }

  function scheduleNextPreBookReclaimTimer() {
    if (preBookReclaimTimer) {
      clearTimeout(preBookReclaimTimer);
      preBookReclaimTimer = null;
    }
    if (!autoSltaEnabled || !isPreBookSltaActive() || preBookQueue.length === 0) return;
    const nowTs = Date.now();
    let earliestTarget = Infinity;
    for (const item of preBookQueue) {
      if (!item || !item.id || preBookReclaimingIds.has(String(item.id))) continue;
      if ((Number(item.reclaimAttempts) || 0) >= PREBOOK_RECLAIM_MAX_ATTEMPTS) continue;
      const targetAt =
        Number(item.nextReclaimAt) > 0
          ? Number(item.nextReclaimAt)
          : item.unlockedPendingReclaim
            ? nowTs
            : (Number(item.bookedAt) || 0) + PREBOOK_RENEW_AT_MS;
      if (targetAt < earliestTarget) earliestTarget = targetAt;
    }
    if (!Number.isFinite(earliestTarget)) return;
    const effectiveTarget = Math.max(earliestTarget, preBookReclaimCooldownUntil);
    const delayMs = Math.max(50, Math.min(60000, effectiveTarget - nowTs));
    preBookReclaimTimer = setTimeout(() => {
      preBookReclaimTimer = null;
      if (!autoSltaEnabled || !isPreBookSltaActive()) return;
      void reclaimDuePreBookItems();
    }, delayMs);
  }

  function prunePreBookQueue() {
    if (preBookQueue.length === 0) {
      if (preBookReclaimTimer) {
        clearTimeout(preBookReclaimTimer);
        preBookReclaimTimer = null;
      }
      return 0;
    }
    const nowTs = Date.now();
    const allowReclaimGrace = autoSltaEnabled && isPreBookSltaActive();
    const maxAgeMs = allowReclaimGrace ? PREBOOK_HARD_TTL_MS : PREBOOK_LOCK_DURATION_MS;
    let removed = 0;
    for (let i = preBookQueue.length - 1; i >= 0; i -= 1) {
      const item = preBookQueue[i];
      const ageMs = nowTs - (Number(item?.bookedAt) || 0);
      const exhaustedReclaim =
        allowReclaimGrace &&
        (Number(item?.reclaimAttempts) || 0) >= PREBOOK_RECLAIM_MAX_ATTEMPTS &&
        (!item?.nextReclaimAt || nowTs >= Number(item.nextReclaimAt));
      const expired =
        !item || !item.id || !item.responseText || !item.winningItem || ageMs > maxAgeMs || exhaustedReclaim;
      const inPool =
        !expired &&
        hasApplicantInTabPool({ id: item.id, nik: item.nik, noRegister: item.noRegister });
      if (expired || inPool) {
        if (item?.id) preBookReclaimingIds.delete(String(item.id));
        preBookQueue.splice(i, 1);
        removed += 1;
      }
    }
    if (removed > 0) {
      updateMultiTabBadge();
      schedulePreBookQueuePersist();
    }
    scheduleNextPreBookReclaimTimer();
    return removed;
  }

  async function reclaimDuePreBookItems() {
    if (preBookReclaimRunning) return 0;
    if (!autoSltaEnabled || !isPreBookSltaActive()) return 0;
    if (Date.now() < preBookReclaimCooldownUntil) {
      scheduleNextPreBookReclaimTimer();
      return 0;
    }
    prunePreBookQueue();
    const nowTs = Date.now();
    const dueItems = preBookQueue
      .filter((item) => isPreBookItemDueForReclaim(item, nowTs))
      .sort(
        (a, b) =>
          (b.unlockedPendingReclaim ? 1 : 0) - (a.unlockedPendingReclaim ? 1 : 0) ||
          (Number(a.bookedAt) || 0) - (Number(b.bookedAt) || 0)
      )
      .slice(0, PREBOOK_RECLAIM_CONCURRENCY);
    if (dueItems.length === 0) {
      scheduleNextPreBookReclaimTimer();
      return 0;
    }
    const relayTabId = pickPreLockRelayTabId();
    if (!relayTabId) {
      scheduleNextPreBookReclaimTimer();
      return 0;
    }

    const epoch = multiTabSessionEpoch;
    const runId = ++preBookReclaimRunId;
    preBookReclaimRunning = true;
    const dueIds = dueItems.map((it) => String(it.id));
    for (const id of dueIds) preBookReclaimingIds.add(id);

    let reclaimedCount = 0;
    let droppedCount = 0;
    let mutatedAttempts = false;
    try {
      const cap = getValidCapturedFilterForMode("slta");
      const res = await sendTabMessageSafe(relayTabId, {
        type: "RECLAIM_PREBOOK_APPLICANTS",
        apiBase: cap?.apiBase || "",
        concurrency: PREBOOK_RECLAIM_CONCURRENCY,
        timeoutMs: 25000,
        items: dueItems.map((it) => ({
          id: it.id,
          winningItem: it.winningItem,
          apiBase: it.apiBase || cap?.apiBase || "",
          skipUnlock:
            Boolean(it.unlockedPendingReclaim) ||
            nowTs - (Number(it.bookedAt) || 0) >= PREBOOK_LOCK_DURATION_MS,
        })),
      });

      if (epoch !== multiTabSessionEpoch || !autoSltaEnabled || !isPreBookSltaActive()) {
        return 0;
      }

      if (!res?.ok || !Array.isArray(res.results)) {
        preBookReclaimCooldownUntil = Date.now() + 2000;
        return 0;
      }

      const resultById = new Map();
      for (const r of res.results) {
        if (r && r.id) resultById.set(String(r.id), r);
      }
      let sawFatal = false;
      for (let i = preBookQueue.length - 1; i >= 0; i -= 1) {
        const item = preBookQueue[i];
        if (!item || !resultById.has(String(item.id))) continue;
        const r = resultById.get(String(item.id));
        if (r.ok) {
          item.bookedAt = Date.now();
          if (r.text) item.responseText = String(r.text);
          item.reclaimAttempts = 0;
          item.nextReclaimAt = 0;
          item.unlockedPendingReclaim = false;
          reclaimedCount += 1;
        } else if (r.isFatal) {
          if (r.unlocked) {
            item.unlockedPendingReclaim = true;
            mutatedAttempts = true;
          }
          sawFatal = true;
          preBookReclaimCooldownUntil = Date.now() + 5000;
        } else if (r.stage === "unlock") {
          // Unlock failed (e.g. 504/timeout) — lock is still held; retry gently without dropping.
          item.nextReclaimAt = Date.now() + 2000;
          mutatedAttempts = true;
        } else {
          if (r.unlocked) item.unlockedPendingReclaim = true;
          item.reclaimAttempts = (Number(item.reclaimAttempts) || 0) + 1;
          if (item.reclaimAttempts >= PREBOOK_RECLAIM_MAX_ATTEMPTS) {
            preBookQueue.splice(i, 1);
            droppedCount += 1;
          } else {
            item.nextReclaimAt = Date.now() + (r.isTransient ? 300 : 150);
          }
          mutatedAttempts = true;
        }
      }
      if (reclaimedCount > 0 || droppedCount > 0) {
        updateMultiTabBadge();
        schedulePreBookQueuePersist();
        if (reclaimedCount > 0) {
          preLockStatusText = `🔄 [Booking API] ${reclaimedCount} cadangan berhasil di-renew (unlock→claim 0ms) (${preBookQueue.length}/${getPreBookReserveTarget()} siap ganti)`;
          setAutoSltaStatus(preLockStatusText);
        }
      } else if (mutatedAttempts) {
        schedulePreBookQueuePersist();
      }
      if (!sawFatal && tabPool.size < autoSltaStandbyTarget && reclaimedCount > 0) {
        void drainPreBookQueueToStandbyTabs({ epoch });
      }
      if (droppedCount > 0 && canUseStandbyApiPreLock() && tabPool.size + preBookQueue.length < getEffectiveSltaLockTarget()) {
        void pumpStandbyApiPreLock();
      }
    } catch {
      preBookReclaimCooldownUntil = Date.now() + 2000;
    } finally {
      if (runId === preBookReclaimRunId) {
        for (const id of dueIds) preBookReclaimingIds.delete(id);
        preBookReclaimRunning = false;
        if (autoSltaEnabled && isPreBookSltaActive()) {
          const hasMoreDue = preBookQueue.some((it) => isPreBookItemDueForReclaim(it, Date.now()));
          if (hasMoreDue && Date.now() >= preBookReclaimCooldownUntil) {
            if (preBookReclaimTimer) clearTimeout(preBookReclaimTimer);
            preBookReclaimTimer = setTimeout(() => {
              preBookReclaimTimer = null;
              if (autoSltaEnabled && isPreBookSltaActive()) void reclaimDuePreBookItems();
            }, 120);
          } else {
            scheduleNextPreBookReclaimTimer();
          }
        }
      }
    }
    return reclaimedCount;
  }

  function enqueuePreBookedWin(win, { fallbackCap = null } = {}) {
    if (!win || !win.id || !win.responseText || !win.winningItem) return false;
    prunePreBookQueue();
    const nik = String(win.nik || "").trim();
    const noRegister = String(win.noRegister || "").trim();
    if (
      hasApplicantInTabPool({ id: win.id, nik, noRegister }) ||
      hasApplicantInPreBookQueue({ id: win.id, nik, noRegister })
    ) {
      return false;
    }
    preBookQueue.push({
      id: win.id,
      nik,
      noRegister,
      nama: win.nama || "",
      winningItem: win.winningItem,
      responseText: win.responseText,
      filterResponseTemplate: win.filterResponseTemplate || fallbackCap?.filterResponseTemplate || "[]",
      filterReq: win.filterReq || fallbackCap?.filterReq || null,
      apiBase: win.apiBase || fallbackCap?.apiBase || "",
      bookedAt: Date.now(),
      reclaimAttempts: 0,
      nextReclaimAt: 0,
      unlockedPendingReclaim: false,
    });
    updateMultiTabBadge();
    schedulePreBookQueuePersist();
    scheduleNextPreBookReclaimTimer();
    return true;
  }

  async function drainPreBookQueueToStandbyTabs({ epoch = multiTabSessionEpoch } = {}) {
    if (drainingPreBookPromise) {
      return await drainingPreBookPromise;
    }
    const run = async () => {
      let opened = 0;
      prunePreBookQueue();
      while (
        epoch === multiTabSessionEpoch &&
        autoSltaEnabled &&
        isMultiTabSltaActive() &&
        standbyListUrl &&
        tabPool.size < autoSltaStandbyTarget &&
        preBookQueue.length > 0
      ) {
        const nowTs = Date.now();
        const freshIdx = preBookQueue.findIndex(
          (item) =>
            item &&
            !item.unlockedPendingReclaim &&
            nowTs - (Number(item.bookedAt) || 0) < PREBOOK_LOCK_DURATION_MS &&
            !preBookReclaimingIds.has(String(item.id))
        );
        if (freshIdx < 0) break;
        const [nextWin] = preBookQueue.splice(freshIdx, 1);
        updateMultiTabBadge();
        schedulePreBookQueuePersist();
        const tid = await spawnPreLockStandbyTabFromWin(nextWin, {
          fallbackCap: getValidCapturedSltaFilter(),
          epoch,
        });
        if (tid) {
          opened += 1;
        } else if (
          nextWin &&
          !hasApplicantInTabPool({ id: nextWin.id, nik: nextWin.nik, noRegister: nextWin.noRegister }) &&
          !isApplicantNonTargetSkipped({ nik: nextWin.nik, noRegister: nextWin.noRegister, mode: nextWin.mode || autoMode })
        ) {
          // Pool became full, epoch changed, or tabs.create failed — put booked win back at front
          preBookQueue.unshift(nextWin);
          updateMultiTabBadge();
          schedulePreBookQueuePersist();
          break;
        }
      }
      scheduleNextPreBookReclaimTimer();
      return opened;
    };
    drainingPreBookPromise = run().finally(() => {
      drainingPreBookPromise = null;
    });
    return await drainingPreBookPromise;
  }

  async function handleIncomingPreLockWin(win, { fallbackCap = null, epoch = multiTabSessionEpoch } = {}) {
    if (!win || !win.id || !win.responseText || !win.winningItem) return null;
    if (epoch !== multiTabSessionEpoch || !autoSltaEnabled || !isMultiTabSltaActive()) return null;
    if (isApplicantNonTargetSkipped({ nik: win.nik, noRegister: win.noRegister, mode: win.mode || autoMode })) {
      return null;
    }
    if (tabPool.size < autoSltaStandbyTarget) {
      const tid = await spawnPreLockStandbyTabFromWin(win, { fallbackCap, epoch });
      if (tid) return tid;
    }
    const lockTarget = getEffectiveSltaLockTarget();
    prunePreBookQueue();
    if (isPreBookSltaActive() && tabPool.size + preBookQueue.length < lockTarget) {
      const queued = enqueuePreBookedWin(win, { fallbackCap });
      if (queued) {
        const nik = String(win.nik || "").trim();
        preLockStatusText = `🎯 [Booking API] NIK ${nik || win.id} di-booking (${tabPool.size} tab + ${preBookQueue.length}/${getPreBookReserveTarget()} cadangan siap ganti)`;
        setAutoSltaStatus(preLockStatusText);
        return "booked";
      }
    }
    return null;
  }

  async function spawnPreLockStandbyTabFromWin(win, { fallbackCap = null, epoch = multiTabSessionEpoch } = {}) {
    if (!win || !win.id || !win.responseText || !win.winningItem) return null;
    if (
      epoch !== multiTabSessionEpoch ||
      !autoSltaEnabled ||
      !isMultiTabSltaActive() ||
      !standbyListUrl ||
      tabPool.size >= autoSltaStandbyTarget
    ) {
      return null;
    }
    const nik = String(win.nik || "").trim();
    const noRegister = String(win.noRegister || "").trim();
    const runModeCheck = win.mode === "s1" ? "s1" : win.mode === "slta" ? "slta" : autoMode;
    if (
      hasApplicantInTabPool({ id: win.id, nik, noRegister }) ||
      isApplicantNonTargetSkipped({ nik, noRegister, mode: runModeCheck })
    ) {
      return null;
    }

    const createOpts = {
      url: standbyListUrl,
      active: false,
    };
    if (standbyWindowId !== null && standbyWindowId !== undefined) {
      createOpts.windowId = standbyWindowId;
    }
    let newTab = null;
    try {
      newTab = await chrome.tabs?.create?.(createOpts);
    } catch {
      return null;
    }
    if (!newTab?.id) return null;

    if (
      epoch !== multiTabSessionEpoch ||
      !autoSltaEnabled ||
      !isMultiTabSltaActive() ||
      tabPool.size >= autoSltaStandbyTarget ||
      hasApplicantInTabPool({ id: win.id, nik, noRegister })
    ) {
      try {
        chrome.tabs?.remove?.(newTab.id)?.catch?.(() => {});
      } catch {
        // ignore
      }
      return null;
    }

    const runMode = win.mode === "s1" ? "s1" : win.mode === "slta" ? "slta" : autoMode;
    const runTargetJabatan = runMode === "s1" ? (win.targetJabatan || autoS1Jabatan || "ALL_S1") : "";
    const handoffId = `handoff_${Date.now()}_${++preLockHandoffSeq}`;
    const applicantKey = nik || noRegister || String(win.id || `tab:${newTab.id}`);
    const bookedAt = Number(win.bookedAt) || Date.now();
    tabPool.set(newTab.id, {
      tabId: newTab.id,
      role: "prelock",
      mode: runMode,
      targetJabatan: runTargetJabatan,
      stage: "opening_detail",
      nik,
      noRegister,
      applicantKey,
      bookedAt,
      preLockPayload: {
        handoffId,
        id: win.id,
        nik,
        noRegister,
        nama: win.nama || "",
        winningItem: win.winningItem,
        responseText: win.responseText,
        filterResponseTemplate: win.filterResponseTemplate || fallbackCap?.filterResponseTemplate || "[]",
        filterReq: win.filterReq || fallbackCap?.filterReq || null,
        apiBase: win.apiBase || fallbackCap?.apiBase || "",
        bookedAt,
        mode: runMode,
        reclaimAttempts: Number(win.reclaimAttempts) || 0,
        nextReclaimAt: Number(win.nextReclaimAt) || 0,
        unlockedPendingReclaim: Boolean(win.unlockedPendingReclaim),
        ttlMs: PRELOCK_TAB_TIMEOUT_MS,
      },
      preLockCreatedAt: Date.now(),
      preLockDeliveredAt: 0,
    });
    updateMultiTabBadge();
    void deliverPreLockPayloadToTab(newTab.id);
    preLockStatusText = `⚡ [Pre-Lock API] NIK ${nik || win.id} dikunci (${tabPool.size}/${autoSltaStandbyTarget} tab) — membuka detail paralel...`;
    setAutoSltaStatus(preLockStatusText);
    return newTab.id;
  }

  async function pumpStandbyApiPreLock() {
    if (preLockPumpRunning) return;
    if (!canUseStandbyApiPreLock()) return;
    prunePreBookQueue();
    const initialLockTarget = getEffectiveSltaLockTarget();
    if (
      activeRoamTabId !== null ||
      (tabPool.size >= autoSltaStandbyTarget && tabPool.size + preBookQueue.length >= initialLockTarget)
    ) {
      return;
    }
    if (Date.now() < preLockCooldownUntil) return;

    const epoch = multiTabSessionEpoch;
    preLockPumpRunning = true;
    let consecutiveTransientRetries = 0;
    try {
      while (
        epoch === multiTabSessionEpoch &&
        autoSltaEnabled &&
        isMultiTabSltaActive() &&
        (autoApiDirectEnabled || isPreBookSltaActive()) &&
        activeRoamTabId === null
      ) {
        prunePreBookQueue();
        if (tabPool.size < autoSltaStandbyTarget && preBookQueue.length > 0) {
          await drainPreBookQueueToStandbyTabs({ epoch });
          if (epoch !== multiTabSessionEpoch || !autoSltaEnabled || !isMultiTabSltaActive()) break;
        }
        const lockTarget = getEffectiveSltaLockTarget();
        const totalLocked = tabPool.size + preBookQueue.length;
        if (tabPool.size >= autoSltaStandbyTarget && totalLocked >= lockTarget) break;

        const runMode = autoMode;
        const cap = getValidCapturedFilterForMode(runMode);
        const relayTabId = pickPreLockRelayTabId();
        if (!cap || !relayTabId || !standbyListUrl) break;

        const { excludeNiks, excludeRegs } = getCombinedExcludeLists(null);
        const slotsNeeded = Math.max(1, lockTarget - totalLocked);
        const batchMaxWins = Math.min(slotsNeeded, PRELOCK_BATCH_MAX_WINS);
        const slotNum = totalLocked + 1;
        const progressId = `plp_${Date.now()}_${++preLockHandoffSeq}`;
        activePreLockProgressId = progressId;
        const prevReasonSuffix = preLockLastFailureReason ? ` (sebelumnya: ${preLockLastFailureReason})` : "";
        if (tabPool.size >= autoSltaStandbyTarget && isPreBookSltaActive()) {
          preLockStatusText = `🎯 [Booking API] Mem-booking ${slotsNeeded} cadangan pelamar (${totalLocked}/${lockTarget} terkunci) agar siap ganti tab...${prevReasonSuffix}`;
        } else {
          preLockStatusText =
            slotsNeeded > 1
              ? `⚡ [Pre-Lock API] Memburu ${batchMaxWins} slot paralel (${slotNum}–${Math.min(lockTarget, totalLocked + batchMaxWins)}/${lockTarget}) langsung via API...${prevReasonSuffix}`
              : `⚡ [Pre-Lock API] Mengunci slot ${slotNum}/${lockTarget} langsung via API (tanpa tunggu halaman)...${prevReasonSuffix}`;
        }
        setAutoSltaStatus(preLockStatusText);

        let res = null;
        try {
          res = await sendTabMessageSafe(relayTabId, {
            type: "PRELOCK_ONE_SLTA_APPLICANT",
            progressId,
            filterReq: cap.filterReq,
            apiBase: cap.apiBase,
            mode: runMode,
            targetJabatan: runMode === "s1" ? autoS1Jabatan : "ALL_S1",
            pickOrder: autoPickOrder,
            genderFilter: autoGenderFilter,
            excludeNiks,
            excludeRegs,
            maxSweeps: 25,
            maxWins: batchMaxWins,
            pollDelayMs: 60,
          });
        } catch (err) {
          res = { ok: false, error: String(err?.message || err || "Gagal menghubungi tab relay") };
        } finally {
          if (activePreLockProgressId === progressId) {
            activePreLockProgressId = "";
          }
        }

        if (
          epoch !== multiTabSessionEpoch ||
          !autoSltaEnabled ||
          !isMultiTabSltaActive() ||
          autoMode !== runMode ||
          (!autoApiDirectEnabled && !isPreBookSltaActive())
        ) {
          break;
        }

        if (!res?.ok) {
          if (res?.cancelled) break;
          if (res?.fatal) {
            preLockCooldownUntil = Date.now() + 5000;
            preLockStatusText = `⚠️ [Pre-Lock API] Dijeda sementara: ${res.error || "HTTP " + (res.status || "error")}`;
            setAutoSltaStatus(preLockStatusText);
            break;
          }
          if (res?.invalidFilter || res?.code === "no_filter_req") {
            if (runMode === "s1") clearCapturedS1Filter();
            else clearCapturedSltaFilter();
            preLockStatusText = "";
            break;
          }
          if (res?.code === "no_auth" || res?.code === "timeout") {
            preLockCooldownUntil = Date.now() + 2500;
            preLockStatusText =
              res.code === "timeout"
                ? "⚠️ [Pre-Lock API] Relay tab belum merespons (tekan F5 di tab SSCASN jika baru reload ekstensi)..."
                : `⚠️ [Pre-Lock API] ${res.error || "Token Authorization belum tersedia"}`;
            setAutoSltaStatus(preLockStatusText);
            break;
          }
          consecutiveTransientRetries += 1;
          preLockLastFailureReason = formatPreLockReasonShort(res?.error || "Mencari pelamar bebas");
          preLockCooldownUntil = Date.now() + 100;
          preLockStatusText = `⚡ [Pre-Lock API] ${preLockLastFailureReason || "Mencari pelamar bebas"} — mencoba ulang...`;
          setAutoSltaStatus(preLockStatusText);
          if (consecutiveTransientRetries <= 5 && res?.code !== "empty") {
            await new Promise((r) => setTimeout(r, 100));
            continue;
          }
          break;
        }
        consecutiveTransientRetries = 0;
        preLockLastFailureReason = "";

        const currentLockTarget = getEffectiveSltaLockTarget();
        if (tabPool.size >= autoSltaStandbyTarget && tabPool.size + preBookQueue.length >= currentLockTarget) {
          break;
        }

        const winsList = (Array.isArray(res.wins) && res.wins.length > 0 ? res.wins : [res]).map((w) => ({
          ...w,
          mode: runMode,
          targetJabatan: runMode === "s1" ? autoS1Jabatan : "",
        }));
        const openSlotsNeeded = Math.max(0, autoSltaStandbyTarget - tabPool.size);
        const winsForTabs = winsList.slice(0, openSlotsNeeded);
        const winsForReserve = winsList.slice(openSlotsNeeded);
        let handledAny = false;

        if (winsForTabs.length > 0) {
          const openedIds = await Promise.all(
            winsForTabs.map((w) => spawnPreLockStandbyTabFromWin(w, { fallbackCap: cap, epoch }))
          );
          for (let i = 0; i < openedIds.length; i += 1) {
            if (openedIds[i]) {
              handledAny = true;
            } else if (
              isPreBookSltaActive() &&
              tabPool.size + preBookQueue.length < getEffectiveSltaLockTarget() &&
              enqueuePreBookedWin(winsForTabs[i], { fallbackCap: cap })
            ) {
              handledAny = true;
            }
          }
        }
        if (winsForReserve.length > 0 && isPreBookSltaActive()) {
          for (const w of winsForReserve) {
            if (tabPool.size + preBookQueue.length >= getEffectiveSltaLockTarget()) break;
            if (enqueuePreBookedWin(w, { fallbackCap: cap })) {
              handledAny = true;
              const nik = String(w.nik || "").trim();
              preLockStatusText = `🎯 [Booking API] NIK ${nik || w.id} di-booking (${tabPool.size} tab + ${preBookQueue.length}/${getPreBookReserveTarget()} cadangan siap ganti)`;
              setAutoSltaStatus(preLockStatusText);
            }
          }
        }
        if (!handledAny) {
          preLockCooldownUntil = Date.now() + 300;
          break;
        }
      }
    } finally {
      preLockPumpRunning = false;
      if (tabPool.size >= autoSltaStandbyTarget && tabPool.size + preBookQueue.length >= getEffectiveSltaLockTarget()) {
        preLockStatusText = "";
        preLockLastFailureReason = "";
      }
      activePreLockProgressId = "";
    }
  }

  async function triggerStandbySlotFill() {
    if (!autoSltaEnabled || !isMultiTabSltaActive()) return null;
    if (activeRoamTabId !== null) return null;
    prunePreBookQueue();
    const lockTarget = getEffectiveSltaLockTarget();
    if (tabPool.size < autoSltaStandbyTarget && preBookQueue.length > 0) {
      const opened = await drainPreBookQueueToStandbyTabs({ epoch: multiTabSessionEpoch });
      if (opened > 0 && canUseStandbyApiPreLock() && tabPool.size + preBookQueue.length < lockTarget) {
        void pumpStandbyApiPreLock();
      }
      if (tabPool.size >= autoSltaStandbyTarget) {
        return "prebook_drained";
      }
    }
    if (tabPool.size < autoSltaStandbyTarget) {
      if (canUseStandbyApiPreLock()) {
        void pumpStandbyApiPreLock();
        return "prelock";
      }
      return await spawnNextStandbyListTab();
    }
    if (isPreBookSltaActive() && tabPool.size + preBookQueue.length < lockTarget && canUseStandbyApiPreLock()) {
      void pumpStandbyApiPreLock();
      return "prebook";
    }
    return null;
  }

  async function reconcilePreLockTabs() {
    if (!autoSltaEnabled || !isMultiTabSltaActive()) return;
    const preLockEntries = [];
    for (const [tid, entry] of tabPool.entries()) {
      if (entry?.role === "prelock" && !reconcilingPreLockTabIds.has(tid)) {
        preLockEntries.push({ tabId: tid, entry });
      }
    }
    if (preLockEntries.length === 0) return;

    const epoch = multiTabSessionEpoch;
    await Promise.all(
      preLockEntries.map(async ({ tabId, entry }) => {
        if (reconcilingPreLockTabIds.has(tabId)) return;
        reconcilingPreLockTabIds.add(tabId);
        try {
          if (epoch !== multiTabSessionEpoch || !autoSltaEnabled || !isMultiTabSltaActive()) return;
          if (tabPool.get(tabId)?.role !== "prelock") return;

          const entryMode = entry.mode === "s1" ? "s1" : entry.mode === "slta" ? "slta" : autoMode;
          const ageMs = Date.now() - (Number(entry.preLockCreatedAt) || 0);
          let stateResp = null;
          try {
            stateResp = await chrome.tabs?.sendMessage?.(tabId, {
              type: "GET_SSCASN_PAGE_STATE",
              knownDetailKey: "",
              mode: entryMode,
              targetJabatan: entry.targetJabatan || autoS1Jabatan,
              autoClaim: false,
              armFastClaim: { enabled: false },
              armFastRoam: { enabled: false },
            });
          } catch {
            // Tab still loading Angular / content.js; keep injecting preLock payload into MAIN world
            if (ageMs > PRELOCK_TAB_TIMEOUT_MS) {
              if (activeRoamTabId === null) {
                tabPool.set(tabId, {
                  tabId,
                  role: "list",
                  stage: "roaming",
                  nik: "",
                  noRegister: "",
                  applicantKey: "",
                });
                activeRoamTabId = tabId;
                resetTransientListRoamState();
              } else {
                tabPool.delete(tabId);
                try {
                  chrome.tabs?.remove?.(tabId)?.catch?.(() => {});
                } catch {
                  // ignore
                }
              }
              updateMultiTabBadge();
              return;
            }
            if (!entry.preLockDeliveredAt || Date.now() - entry.preLockDeliveredAt > 450) {
              await deliverPreLockPayloadToTab(tabId);
            }
            return;
          }

          if (!autoSltaEnabled || !isMultiTabSltaActive()) return;
          if (tabPool.get(tabId)?.role !== "prelock") return;
          const st = stateResp?.ok ? stateResp.state : null;
          if (!st) return;

          // Always check /detail FIRST so a tab that already opened /detail is NEVER closed
          // just because biodata/documents take longer than PRELOCK_TAB_TIMEOUT_MS to load.
          if (st.pageType === "detail") {
            if (!st.detailReady) {
              if (!entry.preLockDetailSeenAt) {
                entry.preLockDetailSeenAt = Date.now();
                entry.stage = "loading_detail";
                updateMultiTabBadge();
              }
              return;
            }
            const isValidDetail = entryMode === "s1" ? Boolean(st.isS1Detail) : Boolean(st.isSltaDetail);
            if (!isValidDetail) {
              const skipNik = String(
                st.pageData?.nik ||
                  st.nik ||
                  entry.nik ||
                  (/^\d{16}$/.test(st.applicantKey || "") ? st.applicantKey : "")
              ).trim();
              const skipReg = String(st.pageData?.no_register || st.noRegister || entry.noRegister || "").trim();
              const skipKey = String(
                st.applicantKey || skipNik || skipReg || entry.applicantKey || st.url || `tab:${tabId}`
              ).trim();
              const reasonClean = String(
                st.pageData?.prodi ||
                  (st.pageData?.formasi && st.pageData.formasi !== "Umum" ? st.pageData.formasi : "") ||
                  st.pageData?.jabatan ||
                  ""
              ).trim();
              const reasonTag = reasonClean ? ` (${reasonClean.slice(0, 60)})` : "";
              const modeLabelTag = entryMode === "s1" ? "S-1 Umum" : "SLTA Umum";

              if (entryMode === "s1") {
                if (skipNik) addCappedSetItem(s1NonTargetSkippedNiks, skipNik);
                if (skipReg) addCappedSetItem(s1NonTargetSkippedRegs, skipReg);
              } else if (skipNik) {
                autoSltaSkippedNiks.add(skipNik);
              }

              tabPool.set(tabId, {
                tabId,
                role: "detail",
                mode: entryMode,
                stage: "skipping_non_target",
                nik: skipNik,
                noRegister: skipReg,
                applicantKey: skipKey,
              });
              updateMultiTabBadge();
              setAutoSltaStatus(
                `⏭️ Bukan ${modeLabelTag}${reasonTag} — membuka kunci & menutup tab, lanjut cari berikutnya...`
              );

              const exitResp = await sendTabMessageSafe(tabId, {
                type: "EXIT_DETAIL_TO_LIST",
                source: entryMode === "s1" ? "s1_non_target" : "hunt",
              }).catch((err) => ({
                ok: false,
                error: err?.message || "gagal menghubungi halaman SSCASN",
              }));

              if (epoch !== multiTabSessionEpoch || !autoSltaEnabled || !isMultiTabSltaActive()) return;
              if (tabPool.get(tabId)?.stage !== "skipping_non_target") return;

              if (exitResp?.ok) {
                pendingDetailCloseByTab.delete(tabId);
                if (tabId === currentActiveTabId) {
                  pendingClosedApplicant = null;
                }
                try {
                  chrome.storage?.local?.remove?.("verdokPendingDetailClose");
                } catch {
                  // ignore
                }
                await sendTabMessageSafe(tabId, { type: "CLEAR_PENDING_DETAIL_CLOSE" }).catch(() => {});
                if (epoch !== multiTabSessionEpoch || !autoSltaEnabled || !isMultiTabSltaActive()) return;
                if (tabPool.get(tabId)?.stage !== "skipping_non_target") return;

                if (tabPool.size > 1) {
                  tabPool.delete(tabId);
                  removeTabFromOcrQueue(tabId);
                  if (activeRoamTabId === tabId) {
                    activeRoamTabId = null;
                    resetTransientListRoamState();
                  }
                  if (currentActiveTabId === tabId) {
                    currentActiveTabId = null;
                  }
                  updateMultiTabBadge();
                  try {
                    await chrome.tabs?.remove?.(tabId);
                  } catch {
                    // tab already closed by user
                  }
                  if (activeRoamTabId === null && tabPool.size < autoSltaStandbyTarget) {
                    void triggerStandbySlotFill();
                  }
                } else {
                  tabPool.set(tabId, {
                    tabId,
                    role: "list",
                    stage: "roaming",
                    nik: "",
                    noRegister: "",
                    applicantKey: "",
                  });
                  activeRoamTabId = tabId;
                  resetTransientListRoamState();
                  updateMultiTabBadge();
                }
              } else {
                tabPool.set(tabId, {
                  tabId,
                  role: "detail",
                  mode: entryMode,
                  stage: "error",
                  nik: skipNik,
                  noRegister: skipReg,
                  applicantKey: skipKey,
                });
                updateMultiTabBadge();
                setAutoSltaStatus(
                  `⚠️ Bukan ${modeLabelTag}${reasonTag} — gagal buka kunci otomatis (${exitResp?.error || "error"}). Klik Buka Kunci Verifikasi / tutup tab ini.`
                );
              }
              return;
            }
            const nik = String(
              st.pageData?.nik ||
                st.nik ||
                entry.nik ||
                (/^\d{16}$/.test(st.applicantKey || "") ? st.applicantKey : "")
            ).trim();
            const noRegister = String(st.pageData?.no_register || st.noRegister || entry.noRegister || "").trim();
            const applicantKey = String(
              st.applicantKey || nik || noRegister || entry.applicantKey || st.url || `tab:${tabId}`
            ).trim();
            const bookingSnapshot = normalizeBookingRecord(entry.preLockPayload, {
              nik,
              noRegister,
              bookedAt: Number(entry.bookedAt || entry.preLockPayload?.bookedAt || entry.preLockCreatedAt) || Date.now(),
              source: "open_tab",
            });
            tabPool.set(tabId, {
              tabId,
              role: "detail",
              mode: entryMode,
              stage: "ocr_queued",
              nik,
              noRegister,
              applicantKey,
              ...(bookingSnapshot ? { bookedAt: bookingSnapshot.bookedAt, bookingSnapshot } : {}),
            });
            triggerAutoNotifSound("found", applicantKey || st.url || `tab:${tabId}`);
            enqueueSltaOcrTab(tabId, {
              prioritize: tabId === currentActiveTabId,
              pageData: st.pageData || null,
              mode: entryMode,
            });
            updateMultiTabBadge();
            return;
          }

          const networkBusy = Boolean(st.apiDirectBusy || st.takeDetailPending || st.filterPending);
          const effectiveTimeoutMs = networkBusy
            ? PRELOCK_TAB_TIMEOUT_MS + PRELOCK_TAB_ACTIVE_GRACE_MS
            : PRELOCK_TAB_TIMEOUT_MS;
          if (ageMs > effectiveTimeoutMs) {
            // Timed out waiting for Angular to open /detail — convert cleanly or drop so pool never stalls
            if (activeRoamTabId === null) {
              tabPool.set(tabId, {
                tabId,
                role: "list",
                stage: "roaming",
                nik: "",
                noRegister: "",
                applicantKey: "",
              });
              activeRoamTabId = tabId;
              resetTransientListRoamState();
            } else {
              tabPool.delete(tabId);
              try {
                chrome.tabs?.remove?.(tabId)?.catch?.(() => {});
              } catch {
                // ignore
              }
            }
            updateMultiTabBadge();
            return;
          }

          if (st.pageType === "list") {
            if (
              !st.apiDirectBusy &&
              !st.takeDetailPending &&
              (!entry.preLockDeliveredAt || Date.now() - entry.preLockDeliveredAt > 500)
            ) {
              await deliverPreLockPayloadToTab(tabId);
            }
            return;
          }
        } finally {
          reconcilingPreLockTabIds.delete(tabId);
        }
      })
    );
  }

  function handleMultiTabActivated(activeInfo) {
    const tabId = activeInfo?.tabId;
    const windowId = activeInfo?.windowId;
    const expectedWindowId = standbyWindowId ?? sidepanelWindowId;
    if (
      expectedWindowId !== null &&
      expectedWindowId !== undefined &&
      windowId !== undefined &&
      windowId !== expectedWindowId
    ) {
      return;
    }
    if (autoMode !== "slta" && autoMode !== "s1") return;
    if (!tabId) return;
    const modeTag = autoMode === "s1" ? "S-1" : "SLTA";
    currentActiveTabId = tabId;
    const cached = tabResultsCache.get(tabId);
    const poolEntry = tabPool.get(tabId);
    if (cached?.stage === "ready" && (cached.mode || "slta") === autoMode) {
      hydrateSidePanelFromTabCache(tabId);
      if ($("sltaLoader")) $("sltaLoader").classList.add("hidden");
      return;
    }
    if (
      (poolEntry?.stage === "ocr_queued" || poolEntry?.stage === "ocr_running") &&
      (ocrRunningTabId === tabId || ocrQueue.includes(tabId))
    ) {
      resetActiveSidePanelResults("⏳ Pre-scan OCR Tab ini sedang berjalan...");
      promoteTabInOcrQueue(tabId);
      setActiveOcrLoader("⏳ Pre-scan OCR Tab ini sedang berjalan...");
      return;
    }
    if (poolEntry?.role === "prelock") {
      if ($("sltaLoader")) $("sltaLoader").classList.add("hidden");
      resetActiveSidePanelResults(`⚡ Pelamar ${modeTag} sudah dikunci via API — membuka halaman detail...`);
      return;
    }
    if (poolEntry?.role === "list") {
      if ($("sltaLoader")) $("sltaLoader").classList.add("hidden");
      resetActiveSidePanelResults(`Tab ini sedang mencari pelamar ${modeTag} berikutnya di daftar...`);
      return;
    }
    if (poolEntry?.role === "detail" && poolEntry?.stage === "error") {
      if ($("sltaLoader")) $("sltaLoader").classList.add("hidden");
      resetActiveSidePanelResults(`Gagal memindai dokumen Tab ini. Klik Mode Cepat ${modeTag} untuk coba ulang.`);
    }
  }

  function handleMultiTabRemoved(tabId, removeInfo = null) {
    if (!tabId) return;
    const expectedWindowId = standbyWindowId ?? sidepanelWindowId;
    if (
      removeInfo?.windowId !== undefined &&
      expectedWindowId !== null &&
      expectedWindowId !== undefined &&
      removeInfo.windowId !== expectedWindowId
    ) {
      return;
    }
    const wasTracked =
      tabPool.has(tabId) ||
      tabResultsCache.has(tabId) ||
      pendingDetailCloseByTab.has(tabId) ||
      activeRoamTabId === tabId ||
      ocrRunningTabId === tabId ||
      ocrQueue.includes(tabId) ||
      ocrTrackedInPoolTabs.has(tabId);
    tabPool.delete(tabId);
    tabResultsCache.delete(tabId);
    pendingDetailCloseByTab.delete(tabId);
    if (wasTracked) {
      removeTabFromOcrQueue(tabId);
    }
    if (activeRoamTabId === tabId) {
      activeRoamTabId = null;
      resetTransientListRoamState();
    }
    if (currentActiveTabId === tabId) {
      currentActiveTabId = null;
    }
    updateMultiTabBadge();
    if (
      !removeInfo?.isWindowClosing &&
      autoSltaEnabled &&
      isMultiTabSltaActive() &&
      activeRoamTabId === null &&
      (tabPool.size < autoSltaStandbyTarget ||
        (isPreBookSltaActive() && tabPool.size + preBookQueue.length < getEffectiveSltaLockTarget()))
    ) {
      void triggerStandbySlotFill();
    }
  }

  const reconcilingDetailTabIds = new Set();

  async function reconcileDetailTabsReturnedToList({ onlyTabIds = null, onUpdatedUrl = "" } = {}) {
    if (!autoSltaEnabled || !isMultiTabSltaActive()) return;
    const isTargetedCheck = Array.isArray(onlyTabIds);
    const candidates = [];
    for (const [tid, entry] of tabPool.entries()) {
      if (!entry || entry.role !== "detail") continue;
      if (entry.stage === "skipping_non_target") continue;
      if (isTargetedCheck && !onlyTabIds.includes(tid)) continue;
      if (
        !isTargetedCheck &&
        entry.stage !== "ready" &&
        entry.stage !== "error" &&
        !pendingDetailCloseByTab.has(tid)
      ) {
        continue;
      }
      if (reconcilingDetailTabIds.has(tid)) continue;
      candidates.push({ tabId: tid, entry });
    }
    if (candidates.length === 0) return;

    for (const { tabId, entry } of candidates) {
      if (!autoSltaEnabled || !isMultiTabSltaActive()) return;
      if (!tabPool.has(tabId) || tabPool.get(tabId)?.role !== "detail") continue;
      if (reconcilingDetailTabIds.has(tabId)) continue;

      reconcilingDetailTabIds.add(tabId);
      try {
        let stateResp = null;
        try {
          stateResp = await sendTabMessageSafe(tabId, {
            type: "GET_SSCASN_PAGE_STATE",
            knownDetailKey: entry.applicantKey || "",
            mode: autoMode,
            autoClaim: false,
            armFastClaim: { enabled: false },
            armFastRoam: { enabled: false },
          });
        } catch {
          continue;
        }
        if (!autoSltaEnabled || !isMultiTabSltaActive()) return;
        const currentEntry = tabPool.get(tabId);
        if (!currentEntry || currentEntry.role !== "detail") continue;

        const st = stateResp?.ok ? stateResp.state : null;
        const isListViaState = st?.pageType === "list";
        const isListViaUpdatedFallback =
          !st &&
          Boolean(onUpdatedUrl) &&
          /bkn\.go\.id/i.test(onUpdatedUrl) &&
          !/\/detail(?:[/?#]|$)/i.test(onUpdatedUrl);
        if (!isListViaState && !isListViaUpdatedFallback) {
          continue;
        }

        const pendingClose = st?.pendingDetailClose || pendingDetailCloseByTab.get(tabId) || null;
        if (
          pendingClose &&
          (pendingClose.confirmedExit || !pendingClose.clickedAt || Date.now() - pendingClose.clickedAt <= 60000)
        ) {
          pendingDetailCloseByTab.delete(tabId);
          if (!isMultiTabSltaActive() || tabId === currentActiveTabId) {
            pendingClosedApplicant = null;
          }
          try {
            chrome.storage?.local?.remove?.("verdokPendingDetailClose");
          } catch {
            // ignore
          }
          commitClosedApplicant(pendingClose);
          await sendTabMessageSafe(tabId, { type: "STOP_FAST_CLAIM" }).catch(() => {});
          await sendTabMessageSafe(tabId, { type: "CLEAR_PENDING_DETAIL_CLOSE" }).catch(() => {});
        }

        tabResultsCache.delete(tabId);
        if (tabPool.size > 1) {
          tabPool.delete(tabId);
          removeTabFromOcrQueue(tabId);
          if (activeRoamTabId === tabId) {
            activeRoamTabId = null;
            resetTransientListRoamState();
          }
          if (currentActiveTabId === tabId) {
            currentActiveTabId = null;
          }
          updateMultiTabBadge();
          try {
            await chrome.tabs?.remove?.(tabId);
          } catch {
            // tab already closed by user
          }
          if (activeRoamTabId === null && tabPool.size < autoSltaStandbyTarget) {
            void triggerStandbySlotFill();
          }
        } else {
          tabPool.set(tabId, {
            tabId,
            role: "list",
            stage: "roaming",
            nik: "",
            noRegister: "",
            applicantKey: "",
          });
          activeRoamTabId = tabId;
          resetTransientListRoamState();
          updateMultiTabBadge();
        }
      } finally {
        reconcilingDetailTabIds.delete(tabId);
      }
    }
  }

  if (typeof globalThis !== "undefined") {
    globalThis.tabPool = tabPool;
    globalThis.preBookQueue = preBookQueue;
    globalThis.tabResultsCache = tabResultsCache;
    globalThis.ocrQueue = ocrQueue;
    globalThis.pendingDetailCloseByTab = pendingDetailCloseByTab;
    globalThis.autoSltaSkippedNiks = autoSltaSkippedNiks;
    globalThis.s1NonTargetSkippedNiks = s1NonTargetSkippedNiks;
    globalThis.s1NonTargetSkippedRegs = s1NonTargetSkippedRegs;
    globalThis.enqueueSltaOcrTab = enqueueSltaOcrTab;
    globalThis.promoteTabInOcrQueue = promoteTabInOcrQueue;
    globalThis.removeTabFromOcrQueue = removeTabFromOcrQueue;
    globalThis.clearSltaOcrQueue = clearSltaOcrQueue;
    globalThis.processNextOcrQueueItem = processNextOcrQueueItem;
    globalThis.deriveListUrlFromDetail = deriveListUrlFromDetail;
    globalThis.getPoolExcludedApplicants = getPoolExcludedApplicants;
    globalThis.getCombinedExcludeLists = getCombinedExcludeLists;
    globalThis.spawnNextStandbyListTab = spawnNextStandbyListTab;
    globalThis.pumpStandbyApiPreLock = pumpStandbyApiPreLock;
    globalThis.triggerStandbySlotFill = triggerStandbySlotFill;
    globalThis.clampPreBookCount = clampPreBookCount;
    globalThis.syncPreBookCountDropdown = syncPreBookCountDropdown;
    globalThis.enqueuePreBookedWin = enqueuePreBookedWin;
    globalThis.drainPreBookQueueToStandbyTabs = drainPreBookQueueToStandbyTabs;
    globalThis.prunePreBookQueue = prunePreBookQueue;
    globalThis.reclaimDuePreBookItems = reclaimDuePreBookItems;
    globalThis.loadPreBookQueueFromStorage = loadPreBookQueueFromStorage;
    globalThis.flushPreBookQueueStorage = flushPreBookQueueStorage;
    globalThis.clearPreBookQueue = clearPreBookQueue;
    globalThis.backupPreBookQueueToLocal = backupPreBookQueueToLocal;
    globalThis.restorePreBookQueueFromLocal = restorePreBookQueueFromLocal;
    globalThis.clearPreBookBackupFromLocal = clearPreBookBackupFromLocal;
    globalThis.refreshPreBookBackupSummary = refreshPreBookBackupSummary;
    globalThis.PREBOOK_LOCK_DURATION_MS = PREBOOK_LOCK_DURATION_MS;
    globalThis.PREBOOK_RENEW_AT_MS = PREBOOK_RENEW_AT_MS;
    globalThis.PREBOOK_RECLAIM_DELAY_MS = PREBOOK_RECLAIM_DELAY_MS;
    globalThis.PREBOOK_HARD_TTL_MS = PREBOOK_HARD_TTL_MS;
    globalThis.getEffectiveSltaLockTarget = getEffectiveSltaLockTarget;
    globalThis.getPreBookReserveTarget = getPreBookReserveTarget;
    globalThis.reconcilePreLockTabs = reconcilePreLockTabs;
    globalThis.deliverPreLockPayloadToTab = deliverPreLockPayloadToTab;
    globalThis.saveCapturedSltaFilter = saveCapturedSltaFilter;
    globalThis.clearCapturedSltaFilter = clearCapturedSltaFilter;
    globalThis.saveCapturedS1Filter = saveCapturedS1Filter;
    globalThis.clearCapturedS1Filter = clearCapturedS1Filter;
    globalThis.normalizeAutoStartUrlInput = normalizeAutoStartUrlInput;
    globalThis.saveAutoStartUrl = saveAutoStartUrl;
    globalThis.loadAutoStartUrlFromServer = loadAutoStartUrlFromServer;
    globalThis.resetTransientListRoamState = resetTransientListRoamState;
    globalThis.handleMultiTabActivated = handleMultiTabActivated;
    globalThis.handleMultiTabRemoved = handleMultiTabRemoved;
    globalThis.reconcileDetailTabsReturnedToList = reconcileDetailTabsReturnedToList;
    Object.defineProperties(globalThis, {
      ocrRunningTabId: { get: () => ocrRunningTabId, configurable: true },
      ocrQueueRunning: { get: () => ocrQueueRunning, configurable: true },
      autoSltaEnabled: { get: () => autoSltaEnabled, configurable: true },
      standbyWindowId: { get: () => standbyWindowId, configurable: true },
      standbyListUrl: { get: () => standbyListUrl, configurable: true },
      autoStartUrl: {
        get: () => autoStartUrl,
        set: (v) => { autoStartUrl = String(v || ""); },
        configurable: true,
      },
      closedSkippedApplicants: { get: () => closedSkippedApplicants, configurable: true },
      activeRoamTabId: {
        get: () => activeRoamTabId,
        set: (v) => { activeRoamTabId = v; },
        configurable: true,
      },
    });
  }

  function stopAutoSlta(reasonText) {
    if (isMultiTabSltaActive()) multiTabSessionEpoch += 1;
    autoSltaEnabled = false;
    autoStartNavUntil = 0;
    autoStartNavTabId = null;
    autoStartForceNavigateOnce = false;
    autoS1OpenedDetailFromList = false;
    autoLastNotifiedDetailKey = "";
    s1HuntPendingExit = null;
    s1HuntUnchangedRefreshCount = 0;
    s1HuntLastExhaustedSig = "";
    activeRoamTabId = null;
    multiTabAnchorPromise = null;
    preLockPumpRunning = false;
    preLockCooldownUntil = 0;
    preLockStatusText = "";
    drainingPreBookPromise = null;
    if (preBookReclaimTimer) {
      clearTimeout(preBookReclaimTimer);
      preBookReclaimTimer = null;
    }
    preBookReclaimingIds.clear();
    preBookReclaimRunId += 1;
    preBookReclaimRunning = false;
    preBookReclaimCooldownUntil = 0;
    prunePreBookQueue();
    void flushPreBookQueueStorage();
    reconcilingPreLockTabIds.clear();
    abortAllS1Requests();
    if (autoSltaPollTimer) {
      clearInterval(autoSltaPollTimer);
      autoSltaPollTimer = null;
    }
    resetAutoListErrorState();
    const hadMultiTabState = isMultiTabSltaActive() || tabPool.size > 0 || ocrQueue.length > 0;
    if (hadMultiTabState) {
      for (const [tid] of tabPool.entries()) {
        if (tid) {
          chrome.tabs?.sendMessage?.(tid, { type: "STOP_FAST_CLAIM" })?.catch?.(() => {});
          chrome.tabs?.sendMessage?.(tid, { type: "CANCEL_PRELOCK_API" })?.catch?.(() => {});
        }
      }
      clearSltaOcrQueue();
    }
    chrome.tabs?.query?.({ active: true, currentWindow: true })
      ?.then?.(([tab]) => {
        if (tab?.id && !tabPool.has(tab.id) && /bkn\.go\.id/i.test(tab.url || "")) {
          chrome.tabs.sendMessage(tab.id, { type: "STOP_FAST_CLAIM" }).catch(() => {});
        }
      })
      ?.catch?.(() => {});
    chrome.storage?.local?.set({ autoSltaEnabled: false });
    updateAutoSltaUi();
    if (reasonText) {
      emitAuditEvent("auto_paused", { meta: { reason: reasonText } });
      setAutoSltaStatus(reasonText);
    }
  }

  function startAutoSlta() {
    unlockNotifAudio();
    if (autoMode === "s1" && isS1TmsHuntActive()) {
      if (!hasAnyS1TmsHuntTarget()) {
        stopAutoSlta(
          "Auto S-1 dijeda: centang minimal 1 target TMS S-1 (Tanpa Transkrip Nilai, Transkrip 1 halaman, TMS Biodata instan, atau TMS Surat Lamaran)."
        );
        return;
      }
    }
    autoSltaEnabled = true;
    autoStartNavUntil = 0;
    autoStartNavTabId = null;
    if (autoStartUrlInputDirty && $("inAutoStartUrl")) {
      const candidate = normalizeAutoStartUrlInput($("inAutoStartUrl").value);
      if (candidate.ok) {
        void saveAutoStartUrl(candidate.url, { silent: true });
      }
    }
    autoStartForceNavigateOnce = Boolean(autoStartUrl);
    autoS1OpenedDetailFromList = false;
    autoSltaHandledDetailKey = "";
    autoLastNotifiedDetailKey = "";
    s1HuntPendingExit = null;
    s1HuntUnchangedRefreshCount = 0;
    s1HuntLastExhaustedSig = "";
    abortAllS1Requests();
    autoSltaListEmptyTicks = 0;
    autoSltaFilterAppliedOnList = false;
    autoSltaFilterSettleUntil = 0;
    autoSltaPreFilterNiks = [];
    autoSltaCooldownUntil = 0;
    autoSltaLastClickGuard = { nik: "", until: 0 };
    resetAutoListErrorState();
    if (isMultiTabSltaActive()) {
      multiTabSessionEpoch += 1;
      standbyWindowId = null;
      standbyListUrl = "";
      activeRoamTabId = null;
      preLockPumpRunning = false;
      preLockCooldownUntil = 0;
      preLockStatusText = "";
      reconcilingPreLockTabIds.clear();
      tabPool.clear();
      tabResultsCache.clear();
      pendingDetailCloseByTab.clear();
      ocrClosedTabIds.clear();
      ocrTrackedInPoolTabs.clear();
      clearSltaOcrQueue();
      prunePreBookQueue();
      multiTabAnchorPromise = anchorMultiTabPoolFromActiveTab().finally(() => {
        multiTabAnchorPromise = null;
      });
    }
    chrome.storage?.local?.set({ autoSltaEnabled: true });
    updateAutoSltaUi();
    const label = autoMode === "s1" ? `Auto S-1 (${getActiveS1TargetLabel()})` : "Auto SLTA";
    setAutoSltaStatus(`${label} aktif — memeriksa halaman SSCASN...`);
    if (!autoSltaPollTimer) {
      autoSltaPollTimer = setInterval(autoSltaTick, AUTO_LIST_POLL_INTERVAL_MS);
    }
    autoSltaTick();
  }

  const apiHookInjectAttemptAtByTab = new Map();

  async function ensureApiHookInjectedInTab(tabId) {
    if (!tabId || typeof chrome.scripting?.executeScript !== "function") return false;
    const now = Date.now();
    const lastAttempt = apiHookInjectAttemptAtByTab.get(tabId) || 0;
    if (now - lastAttempt < 3000) return false;
    apiHookInjectAttemptAtByTab.set(tabId, now);
    if (apiHookInjectAttemptAtByTab.size > 40) {
      const oldest = apiHookInjectAttemptAtByTab.keys().next().value;
      if (oldest !== undefined) apiHookInjectAttemptAtByTab.delete(oldest);
    }
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        world: "MAIN",
        files: ["api_hook.js"],
      });
      return true;
    } catch {
      return false;
    }
  }

  async function sendTabMessageSafe(tabId, message) {
    try {
      return await chrome.tabs.sendMessage(tabId, message);
    } catch {
      await ensureApiHookInjectedInTab(tabId);
      await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
      return await chrome.tabs.sendMessage(tabId, message);
    }
  }

  async function autoSkipNonS1Detail(tabId, st, reasonText = "", fallbackIds = {}) {
    const skipNik = String(fallbackIds.nik || st.pageData?.nik || st.applicantKey || "").trim();
    const skipReg = String(fallbackIds.noRegister || st.pageData?.no_register || "").trim();
    if (skipNik) addCappedSetItem(s1NonTargetSkippedNiks, skipNik);
    if (skipReg) addCappedSetItem(s1NonTargetSkippedRegs, skipReg);
    const handledKey = st.applicantKey || skipNik || "handled";
    const reasonClean = String(reasonText || "").trim();
    const reasonTag = reasonClean ? ` (${reasonClean.slice(0, 60)})` : "";
    setAutoSltaStatus(`⏭️ Bukan S-1 Umum${reasonTag} — membuka kunci & lanjut cari S-1 berikutnya...`);
    const exitResp = await sendTabMessageSafe(tabId, {
      type: "EXIT_DETAIL_TO_LIST",
      source: "s1_non_target",
    }).catch((err) => ({
      ok: false,
      error: err?.message || "gagal menghubungi halaman SSCASN",
    }));
    if (!autoSltaEnabled) return;
    if (!exitResp?.ok) {
      stopAutoSlta(
        `Auto S-1 dijeda: gagal keluar otomatis via Buka Kunci Verifikasi (${exitResp?.error || "error"}). Klik Buka Kunci Verifikasi manual.`
      );
      return;
    }
    autoS1OpenedDetailFromList = false;
    autoSltaHandledDetailKey = handledKey;
    s1HuntPendingExit = { key: handledKey, since: Date.now() };
    autoSltaCooldownUntil = Date.now() + 120;
  }

  async function exitS1HuntSkippedDetail(
    tabId,
    st,
    modeLabel,
    { nik = "", noRegister = "", reasonLabel = "" } = {}
  ) {
    const skipNik = String(nik || st.applicantKey || "").trim();
    const skipReg = String(noRegister || "").trim();
    if (skipNik) addCappedSetItem(s1HuntSkippedNiks, skipNik);
    if (skipReg) addCappedSetItem(s1HuntSkippedRegs, skipReg);
    s1HuntSkippedCount += 1;
    const handledKey = st.applicantKey || skipNik || "handled";
    const reasonTag = reasonLabel || "Bukan target S-1";
    recordS1HuntSkipReason(reasonTag);
    renderS1TmsHuntUi();
    setAutoSltaStatus(`⏭️ Skip #${s1HuntSkippedCount} (${reasonTag}) — membuka kunci & cari berikutnya...`);
    const exitResp = await sendTabMessageSafe(tabId, {
      type: "EXIT_DETAIL_TO_LIST",
      source: "hunt",
    }).catch((err) => ({
      ok: false,
      error: err?.message || "gagal menghubungi halaman SSCASN",
    }));
    if (!autoSltaEnabled) return;
    if (!exitResp?.ok) {
      stopAutoSlta(
        `${modeLabel} dijeda: gagal keluar otomatis via Buka Kunci Verifikasi (${exitResp?.error || "error"}). Klik Buka Kunci Verifikasi manual.`
      );
      return;
    }
    autoSltaHandledDetailKey = handledKey;
    s1HuntPendingExit = { key: handledKey, since: Date.now() };
    autoSltaCooldownUntil = Date.now() + 120;
  }

  async function autoSltaTick() {
    if (!autoSltaEnabled || autoSltaInFlight || Date.now() < autoSltaCooldownUntil) {
      return;
    }
    autoSltaInFlight = true;
    const isS1 = autoMode === "s1";
    const koreksiOnly = isS1KoreksiModeActive();
    const modeLabel = isS1 ? (koreksiOnly ? "Auto Koreksi S-1" : "Auto S-1") : "Auto SLTA";
    const multiTabOn = isMultiTabSltaActive();
    try {
      let targetTabId = null;
      let forTabId = null;

      if (multiTabOn) {
        if (multiTabAnchorPromise) {
          await multiTabAnchorPromise;
        }
        if (!autoSltaEnabled || !isMultiTabSltaActive()) return;
        if (tabPool.size === 0 && activeRoamTabId === null) {
          await anchorMultiTabPoolFromActiveTab();
          if (!autoSltaEnabled || !isMultiTabSltaActive()) return;
        }
        await reconcileDetailTabsReturnedToList();
        await reconcilePreLockTabs();
        if (!autoSltaEnabled || !isMultiTabSltaActive()) return;
        if (autoMode === "slta" && preBookQueue.length > 0) {
          prunePreBookQueue();
          if (isPreBookSltaActive() && preBookQueue.some((it) => isPreBookItemDueForReclaim(it, Date.now()))) {
            void reclaimDuePreBookItems();
          }
          if (standbyListUrl && tabPool.size < autoSltaStandbyTarget) {
            await drainPreBookQueueToStandbyTabs({ epoch: multiTabSessionEpoch });
            if (!autoSltaEnabled || !isMultiTabSltaActive()) return;
          }
        }
        const lockTarget = getEffectiveSltaLockTarget();
        if (
          activeRoamTabId === null &&
          (tabPool.size < autoSltaStandbyTarget ||
            (isPreBookSltaActive() && tabPool.size + preBookQueue.length < lockTarget))
        ) {
          await triggerStandbySlotFill();
          if (!autoSltaEnabled || !isMultiTabSltaActive()) return;
        }
        if (activeRoamTabId === null) {
          updateMultiTabBadge();
          const openingCount = countPreLockOpeningTabs();
          const reserveTarget = getPreBookReserveTarget();
          if (tabPool.size === 0) {
            setAutoSltaStatus("Menunggu tab portal Verifikator SSCASN aktif...");
          } else if (preLockPumpRunning && preLockStatusText) {
            setAutoSltaStatus(preLockStatusText);
          } else if (tabPool.size < autoSltaStandbyTarget) {
            setAutoSltaStatus(
              preLockStatusText ||
                `⏳ Membuka tab standby (${tabPool.size}/${autoSltaStandbyTarget} tab) — menunggu / coba lagi...`
            );
          } else if (openingCount > 0) {
            setAutoSltaStatus(
              `⚡ Pool penuh (${tabPool.size}/${autoSltaStandbyTarget} tab${reserveTarget > 0 ? ` • 🎯 ${preBookQueue.length}/${reserveTarget} booking` : ""}) — ${openingCount} tab pre-lock sedang membuka /detail paralel...`
            );
          } else if (reserveTarget > 0) {
            setAutoSltaStatus(
              `✅ Pool standby penuh (${tabPool.size}/${autoSltaStandbyTarget} tab • 🎯 ${preBookQueue.length}/${reserveTarget} booking siap ganti) — menunggu OCR & verifikasi manual.`
            );
          } else {
            setAutoSltaStatus(
              `✅ Pool standby penuh (${tabPool.size}/${autoSltaStandbyTarget} tab) — menunggu OCR & verifikasi manual.`
            );
          }
          return;
        }
        targetTabId = activeRoamTabId;
        forTabId = activeRoamTabId;
      } else {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        const allowInitialAutoStart = autoStartForceNavigateOnce;
        autoStartForceNavigateOnce = false;
        if (!tab?.id || !/bkn\.go\.id/i.test(tab.url || "")) {
          if (autoStartUrl && allowInitialAutoStart) {
            const nav = await ensureTabOnAutoStartUrl(tab, { forceFromList: true });
            if (nav.navigated || nav.waiting) {
              setAutoSltaStatus("🔗 Membuka halaman start Verifikator SSCASN...");
              return;
            }
          } else if (
            autoStartUrl &&
            tab?.id &&
            autoStartNavTabId === tab.id &&
            Date.now() < autoStartNavUntil
          ) {
            setAutoSltaStatus("🔗 Membuka halaman start Verifikator SSCASN...");
            return;
          }
          setAutoSltaStatus("Menunggu tab portal Verifikator SSCASN aktif...");
          return;
        }
        if (
          autoStartUrl &&
          !isAutoStartLoginOrSsoUrl(tab.url || "") &&
          !/\/detail(?:[/?#]|$)/i.test(tab.url || "") &&
          !isSameAutoStartListUrl(tab.url || "", autoStartUrl) &&
          (allowInitialAutoStart ||
            (!isAutoStartVerifListUrl(tab.url || "") && isSameAutoStartHost(tab.url || "", autoStartUrl)))
        ) {
          const nav = await ensureTabOnAutoStartUrl(tab, {
            forceFromList: allowInitialAutoStart,
          });
          if (nav.navigated || nav.waiting) {
            setAutoSltaStatus("🔗 Mengarahkan tab ke halaman start Verifikator...");
            return;
          }
        }
        rememberActiveTabContext(tab);
        targetTabId = tab.id;
      }

      if (isS1 && isS1TmsHuntActive()) {
        if (!hasAnyS1TmsHuntTarget()) {
          stopAutoSlta(
            `${modeLabel} dijeda: centang minimal 1 target TMS S-1 (Tanpa Transkrip Nilai, Transkrip 1 halaman, TMS Biodata instan, atau TMS Surat Lamaran).`
          );
          return;
        }
      }

      let stateResp;
      const { excludeNiks, excludeRegs } = getCombinedExcludeLists(forTabId);
      const activePendingClose = multiTabOn
        ? pendingDetailCloseByTab.get(targetTabId) || null
        : pendingClosedApplicant;
      const canFastClaimNow =
        Date.now() >= autoSltaLastClickGuard.until &&
        Date.now() >= autoSltaFilterSettleUntil &&
        !autoSltaFilterAppliedOnList &&
        !activePendingClose;
      const allowFastClaimArm =
        canFastClaimNow &&
        !autoSltaHandledDetailKey &&
        autoSltaSameNikAttemptCount < 2;
      const prevNiksForGuard = autoSltaAwaitingRefreshUntil > 0 ? autoSltaLastKnownListNiks : [];
      try {
        stateResp = await sendTabMessageSafe(targetTabId, {
          type: "GET_SSCASN_PAGE_STATE",
          knownDetailKey: autoSltaHandledDetailKey,
          mode: autoMode,
          targetJabatan: autoS1Jabatan,
          koreksiOnly,
          excludeNiks,
          excludeRegs,
          previousNiks: prevNiksForGuard,
          pickOrder: autoPickOrder,
          genderFilter: autoGenderFilter,
          rapidBurst: Boolean(autoRapidBurstEnabled),
          apiDirect: koreksiOnly ? false : Boolean(autoApiDirectEnabled),
          autoClaim:
            allowFastClaimArm &&
            !(autoSltaAwaitingRefreshUntil > 0 && Date.now() >= autoSltaAwaitingRefreshUntil),
          armFastClaim: allowFastClaimArm
            ? buildFastClaimPayload({
                previousNiks: prevNiksForGuard,
                emptyState: prevNiksForGuard.length === 0,
                forTabId,
              })
            : { enabled: false },
          armFastRoam:
            autoSltaEnabled && !autoSltaFilterAppliedOnList && !activePendingClose && !autoSltaHandledDetailKey
              ? buildFastRoamPayload(forTabId)
              : { enabled: false },
        });
      } catch {
        setAutoSltaStatus("Menunggu halaman SSCASN selesai dimuat...");
        return;
      }
      if (!stateResp?.ok || !stateResp.state) return;
      const st = stateResp.state;
      if (st.capturedSltaFilter && autoMode === "slta") {
        saveCapturedSltaFilter(st.capturedSltaFilter);
      }
      if (st.capturedS1Filter && autoMode === "s1") {
        saveCapturedS1Filter(st.capturedS1Filter);
      }

      if (st.pageType === "list") {
        autoStartNavUntil = 0;
        autoStartNavTabId = null;
        if (multiTabOn && st.url && !/\/detail(?:[/?#]|$)/i.test(st.url)) {
          standbyListUrl = autoStartUrl || st.url;
        }
        if (!autoAuditListEnteredAt) autoAuditListEnteredAt = Date.now();
        if (Date.now() >= autoSltaLastClickGuard.until) {
          autoS1OpenedDetailFromList = false;
        }
        autoSltaHandledDetailKey = "";
        autoLastNotifiedDetailKey = "";
        s1HuntPendingExit = null;
        if (Array.isArray(st.allVisibleNiks) && st.allVisibleNiks.length > 0) {
          autoSltaLastKnownListNiks = st.allVisibleNiks.slice();
        } else if (Array.isArray(st.visibleNiks) && st.visibleNiks.length > 0) {
          autoSltaLastKnownListNiks = Array.from(new Set([...st.visibleNiks, ...autoSltaSkippedNiks]));
        } else if (st.topApplicantNik) {
          autoSltaLastKnownListNiks = Array.from(new Set([st.topApplicantNik, ...autoSltaSkippedNiks]));
        }

        const pendingClose = st.pendingDetailClose || activePendingClose;
        if (
          pendingClose &&
          (pendingClose.confirmedExit || Date.now() - (pendingClose.clickedAt || 0) <= 60000)
        ) {
          if (multiTabOn) {
            pendingDetailCloseByTab.delete(targetTabId);
          } else {
            pendingClosedApplicant = null;
          }
          try {
            chrome.storage?.local?.remove?.("verdokPendingDetailClose");
          } catch {
            // ignore
          }
          sendTabMessageSafe(targetTabId, { type: "STOP_FAST_CLAIM" }).catch(() => {});
          sendTabMessageSafe(targetTabId, { type: "CLEAR_PENDING_DETAIL_CLOSE" }).catch(() => {});
          if (pendingClose.source === "hunt" || pendingClose.source === "s1_non_target") {
            if (!isS1) {
              // Ignore S-1 hunt close markers leaked from another window via shared storage
              autoSltaLastClickGuard = { nik: "", until: 0 };
              autoSltaCooldownUntil = Date.now() + 50;
              return;
            }
            if (pendingClose.source === "s1_non_target") {
              if (pendingClose.nik) addCappedSetItem(s1NonTargetSkippedNiks, pendingClose.nik);
              if (pendingClose.noRegister) addCappedSetItem(s1NonTargetSkippedRegs, pendingClose.noRegister);
            } else {
              if (pendingClose.nik) addCappedSetItem(s1HuntSkippedNiks, pendingClose.nik);
              if (pendingClose.noRegister) addCappedSetItem(s1HuntSkippedRegs, pendingClose.noRegister);
            }
            autoSltaLastClickGuard = { nik: "", until: 0 };
            autoSltaSameNikAttemptCount = 0;
            autoSltaLastAttemptedNik = "";
            autoSltaCooldownUntil = Date.now() + 50;
            return;
          }
          if (commitClosedApplicant(pendingClose)) {
            autoSltaLastClickGuard = { nik: "", until: 0 };
            autoSltaSameNikAttemptCount = 0;
            autoSltaLastAttemptedNik = "";
            const who = pendingClose.nik
              ? `NIK ${pendingClose.nik}`
              : `No. Reg ${pendingClose.noRegister}`;
            setAutoSltaStatus(`⏭️ Pelamar ${who} di-Close — dilewati & tidak akan dibuka lagi.`);
            autoSltaCooldownUntil = Date.now() + 50;
            return;
          }
        }

        const online = await ensureOcrOnlineFast();
        if (!online) {
          const msg = formatOcrUnavailableMessage();
          if (lastOcrErrorKind === "timeout") {
            setAutoSltaStatus(`${modeLabel}: ${msg}`);
          } else {
            stopAutoSlta(`${modeLabel} dijeda: ${msg}`);
          }
          return;
        }

        if (Array.isArray(st.fastRoamEvents) && st.fastRoamEvents.length > 0) {
          let needsRefreshReason = "";
          let handledFastRoam = false;
          for (const ev of st.fastRoamEvents) {
            const outcome = applyFastRoamEvent(ev);
            if (outcome) handledFastRoam = true;
            if (outcome === "needs_refresh") {
              needsRefreshReason = formatListErrorSummary(ev.errorText);
            }
          }
          if (needsRefreshReason) {
            await refreshListAfterRoamingExhausted(targetTabId, needsRefreshReason, modeLabel);
            return;
          }
          if (handledFastRoam && !st.autoClaimed?.ok && !st.listError) {
            return;
          }
        }

        if (st.autoClaimed?.ok) {
          recordClickedApplicant(st.autoClaimed.nik || st.topApplicantNik || "");
        }

        if (st.listError) {
          await handleAutoListError(targetTabId, st, modeLabel);
          return;
        }

        if (st.autoClaimed?.ok) {
          return;
        }

        if (st.apiHookMissing && autoApiDirectEnabled && !koreksiOnly) {
          void ensureApiHookInjectedInTab(targetTabId);
        }

        if (st.apiDirectBusy) {
          setAutoSltaStatus(st.apiDirectStatus || "⚡ Mode API Langsung (0ms) sedang mengunci pelamar...");
          return;
        }

        if (st.takeDetailPending) {
          setAutoSltaStatus(
            st.takeDetailInFlight
              ? "⏳ Menunggu respons server (take-detail sedang diproses)..."
              : "⏳ Lock berhasil — menunggu halaman /detail terbuka..."
          );
          return;
        }

        if (!st.filterActive) {
          autoSltaAwaitingRefreshUntil = 0;
          autoSltaButtonWaitStartedAt = 0;
          const filterLabel = isS1
            ? `S-1 (Status: BELUM_VERIFIKASI + ${getActiveS1TargetLabel()} + Umum)`
            : "SLTA (Status: BELUM_VERIFIKASI + Pengadministrasi Perkantoran + Umum)";
          if (!autoSltaFilterAppliedOnList) {
            autoSltaFilterAppliedOnList = true;
            autoSltaPreFilterNiks = Array.isArray(st.allVisibleNiks) ? st.allVisibleNiks.slice() : [];
            if (!autoSltaFilterWaitStartedAt) {
              autoSltaFilterWaitStartedAt = Date.now();
            }
            setAutoSltaStatus(`Memasang filter ${filterLabel}...`);
            const applyResp = await sendTabMessageSafe(
              targetTabId,
              isS1
                ? { type: "APPLY_S1_UMUM_FILTER", targetJabatan: autoS1Jabatan }
                : { type: "APPLY_SLTA_UMUM_FILTER" }
            );
            if (!autoSltaEnabled) return;
            if (applyResp && applyResp.ok === false) {
              if (Date.now() - autoSltaFilterWaitStartedAt >= AUTO_LIST_FILTER_WAIT_MS) {
                stopAutoSlta(`${modeLabel} dijeda: filter ${filterLabel} tidak kunjung aktif. Cek filter di SSCASN lalu klik Mulai lagi.`);
              } else {
                autoSltaFilterAppliedOnList = false;
                autoSltaPreFilterNiks = [];
                autoSltaFilterSettleUntil = 0;
                autoSltaCooldownUntil = Date.now() + 450;
                setAutoSltaStatus(`Menunggu panel filter ${filterLabel} siap...`);
              }
              return;
            }
            if (autoSltaPreFilterNiks.length > 0) {
              autoSltaFilterSettleUntil = Date.now() + 1200;
            }
            autoSltaCooldownUntil = Date.now() + 250;
          } else {
            if (!autoSltaFilterWaitStartedAt) {
              autoSltaFilterWaitStartedAt = Date.now();
            }
            autoSltaListEmptyTicks += 1;
            const filterTimeoutMs = st.filterPending ? Math.max(AUTO_LIST_FILTER_WAIT_MS, 25000) : AUTO_LIST_FILTER_WAIT_MS;
            setAutoSltaStatus(
              st.filterPending
                ? `⏳ Menunggu respons filter ${filterLabel} dari server...`
                : `Menunggu filter ${filterLabel} aktif...`
            );
            if (Date.now() - autoSltaFilterWaitStartedAt >= filterTimeoutMs) {
              stopAutoSlta(`${modeLabel} dijeda: filter ${filterLabel} tidak kunjung aktif. Cek filter di SSCASN lalu klik Mulai lagi.`);
            }
          }
          return;
        }

        autoSltaFilterAppliedOnList = false;
        autoSltaFilterWaitStartedAt = 0;
        if (autoSltaFilterSettleUntil > 0) {
          const curNiks = Array.isArray(st.allVisibleNiks) ? st.allVisibleNiks : [];
          const sameAsPreFilter =
            autoSltaPreFilterNiks.length > 0 &&
            curNiks.length === autoSltaPreFilterNiks.length &&
            curNiks.every((n, idx) => n === autoSltaPreFilterNiks[idx]);
          if (sameAsPreFilter && Date.now() < autoSltaFilterSettleUntil) {
            setAutoSltaStatus("Menunggu daftar pelamar terfilter termuat...");
            return;
          }
          autoSltaFilterSettleUntil = 0;
          autoSltaPreFilterNiks = [];
        }
        const cardCount = isS1 ? (st.s1CardCount || 0) : (st.sltaCardCount || 0);
        const totalCardCount = isS1 ? (st.totalS1CardCount || 0) : (st.totalSltaCardCount || 0);
        if (cardCount === 0) {
          if (st.filterPending) {
            setAutoSltaStatus("⏳ Menunggu respons daftar pelamar dari server...");
            return;
          }
          if (autoSltaAwaitingRefreshUntil > 0) {
            if (st.refreshPending) {
              setAutoSltaStatus("Menunggu hasil Refresh SSCASN...");
              return;
            }
            if (!st.refreshSettled && Date.now() < autoSltaAwaitingRefreshUntil) {
              return;
            }
            autoSltaAwaitingRefreshUntil = 0;
          }
          if (totalCardCount > 0 && autoSltaSkippedNiks.size > 0) {
            await refreshListAfterRoamingExhausted(targetTabId, "Semua kartu di halaman ini terkunci", modeLabel);
            return;
          }
          if (
            totalCardCount > 0 &&
            isS1 &&
            (isAnyS1HuntActive() || s1NonTargetSkippedNiks.size > 0 || s1NonTargetSkippedRegs.size > 0)
          ) {
            const batchSig = (Array.isArray(st.allVisibleNiks) ? st.allVisibleNiks : [])
              .slice()
              .sort()
              .join(",");
            if (batchSig && batchSig === s1HuntLastExhaustedSig) {
              s1HuntUnchangedRefreshCount += 1;
            } else {
              s1HuntLastExhaustedSig = batchSig;
              s1HuntUnchangedRefreshCount = 0;
            }
            if (s1HuntUnchangedRefreshCount >= S1_HUNT_MAX_UNCHANGED_REFRESHES) {
              stopAutoSlta(
                `${modeLabel} dijeda: ${S1_HUNT_MAX_UNCHANGED_REFRESHES}x Refresh berturut-turut menampilkan daftar kartu S-1 yang sama (semua sudah dilewati). Pindah halaman SSCASN, tunggu pelamar baru, atau uncheck/Reset.`
              );
              return;
            }
            await refreshListAfterRoamingExhausted(
              targetTabId,
              isAnyS1HuntActive()
                ? isS1TmsHuntActive() && isS1MsHuntActive()
                  ? "Semua kartu S-1 di halaman ini sudah dilewati (bukan target TMS/MS)"
                  : isS1MsHuntActive()
                    ? "Semua kartu S-1 di halaman ini sudah dilewati (bukan Pasti MS)"
                    : "Semua kartu S-1 di halaman ini sudah dilewati (bukan target TMS)"
                : "Semua kartu di halaman ini bukan S-1 Umum / sudah dilewati",
              modeLabel,
              {
                extraCooldownMs: s1HuntUnchangedRefreshCount > 0 ? S1_HUNT_UNCHANGED_BACKOFF_MS : 0,
              }
            );
            return;
          }
          const visibleNiksForClosed = Array.isArray(st.allVisibleNiks) ? st.allVisibleNiks : [];
          const allVisibleReallyClosed =
            !multiTabOn ||
            (visibleNiksForClosed.length > 0 &&
              visibleNiksForClosed.every((n) => closedSkippedApplicants.has(n)));
          if (
            totalCardCount > 0 &&
            isSkipClosedEnabled() &&
            closedSkippedApplicants.size > 0 &&
            allVisibleReallyClosed
          ) {
            await refreshListAfterRoamingExhausted(
              targetTabId,
              `Semua ${totalCardCount} kartu di halaman ini sudah pernah di-Close`,
              modeLabel
            );
            return;
          }
          if (st.listEmptyState) {
            await refreshListAfterRoamingExhausted(targetTabId, "Data Tidak Ditemukan", modeLabel, { emptyState: true });
            return;
          }
          if (!autoSltaListEmptySince) {
            autoSltaListEmptySince = Date.now();
          }
          autoSltaListEmptyTicks += 1;
          setAutoSltaStatus(
            isS1
              ? `Menunggu kartu pelamar S-1 Umum (${getActiveS1TargetLabel()}) termuat...`
              : "Menunggu kartu pelamar SLTA Umum termuat..."
          );
          if (Date.now() - autoSltaListEmptySince >= AUTO_LIST_EMPTY_NO_BANNER_MS) {
            await refreshListAfterRoamingExhausted(
              targetTabId,
              isS1
                ? `Belum ada kartu S-1 Umum (${getActiveS1TargetLabel()})`
                : "Belum ada kartu SLTA Umum",
              modeLabel,
              { emptyState: true }
            );
          }
          return;
        }

        autoSltaListEmptySince = 0;
        if (autoSltaAwaitingRefreshUntil > 0) {
          const topIsOldCard =
            Boolean(st.topApplicantNik) && autoSltaLastKnownListNiks.includes(st.topApplicantNik);
          if (st.refreshPending && topIsOldCard) {
            return;
          }
          autoSltaAwaitingRefreshUntil = 0;
        }

        // Prevent accidental double-click while navigation to /detail is still in flight
        if (Date.now() < autoSltaLastClickGuard.until) {
          return;
        }

        const topNik = st.topApplicantNik || "";
        if (topNik && topNik === autoSltaLastAttemptedNik && autoSltaSameNikAttemptCount >= 2) {
          autoSltaSkippedNiks.add(topNik);
          autoSltaSameNikAttemptCount = 0;
          autoSltaLastAttemptedNik = "";
          autoSltaLastClickGuard = { nik: "", until: 0 };
          if (cardCount > 1) {
            autoSltaCooldownUntil = 0;
            setAutoSltaStatus(
              `⚠️ Detail NIK ${topNik} tidak terbuka — lewati & coba kartu berikutnya (${autoSltaSkippedNiks.size}/${totalCardCount || "?"})...`
            );
            await claimTopApplicantOnList(targetTabId, { isS1 });
            return;
          }
          await refreshListAfterRoamingExhausted(targetTabId, `Detail NIK ${topNik} tidak terbuka`, modeLabel);
          return;
        }

        autoSltaListEmptyTicks = 0;
        if (isS1 && isS1TmsHuntActive()) {
          if (!hasAnyS1TmsHuntTarget()) {
            stopAutoSlta(
              `${modeLabel} dijeda: centang minimal 1 target TMS S-1 (Tanpa Transkrip Nilai, Transkrip 1 halaman, TMS Biodata instan, atau TMS Surat Lamaran).`
            );
            return;
          }
        }
        s1HuntUnchangedRefreshCount = 0;
        s1HuntLastExhaustedSig = "";
        if (!autoApiDirectEnabled) {
          const skipCount = autoSltaSkippedNiks.size;
          const tryPrefix = skipCount > 0 ? `kartu #${skipCount + 1}` : "teratas";
          setAutoSltaStatus(
            isS1
              ? `Membuka peserta S-1 Umum ${tryPrefix}...`
              : `Membuka peserta SLTA Umum ${tryPrefix}...`
          );
        } else if (st.apiDirectStatus) {
          setAutoSltaStatus(st.apiDirectStatus);
        }
        await claimTopApplicantOnList(targetTabId, { isS1, topNikFallback: topNik });
        return;
      }

      if (st.pageType === "detail") {
        autoSltaListEmptyTicks = 0;
        autoSltaFilterAppliedOnList = false;
        autoSltaLastClickGuard = { nik: "", until: 0 };
        s1HuntUnchangedRefreshCount = 0;
        s1HuntLastExhaustedSig = "";
        resetAutoListErrorState();

        if (multiTabOn) {
          const tabPendingClose = pendingDetailCloseByTab.get(targetTabId);
          if (
            tabPendingClose &&
            st.applicantKey &&
            st.applicantKey !== tabPendingClose.nik &&
            st.applicantKey !== tabPendingClose.noRegister &&
            st.applicantKey !== tabPendingClose.applicantKey
          ) {
            pendingDetailCloseByTab.delete(targetTabId);
          }
        } else if (
          pendingClosedApplicant &&
          st.applicantKey &&
          st.applicantKey !== pendingClosedApplicant.nik &&
          st.applicantKey !== pendingClosedApplicant.noRegister &&
          st.applicantKey !== pendingClosedApplicant.applicantKey
        ) {
          pendingClosedApplicant = null;
          try {
            chrome.storage?.local?.remove?.("verdokPendingDetailClose");
          } catch {
            // ignore
          }
        }

        if (!st.detailReady) {
          setAutoSltaStatus("Menunggu biodata & dokumen pelamar termuat...");
          return;
        }
        if (s1HuntPendingExit && st.applicantKey && st.applicantKey !== s1HuntPendingExit.key) {
          s1HuntPendingExit = null;
        }
        if (st.applicantKey && st.applicantKey === autoSltaHandledDetailKey) {
          if (
            s1HuntPendingExit &&
            s1HuntPendingExit.key === st.applicantKey &&
            Date.now() - s1HuntPendingExit.since >= S1_HUNT_STUCK_EXIT_MS
          ) {
            stopAutoSlta(
              `${modeLabel} dijeda: halaman detail masih berada pada pelamar yang sama setelah mencoba keluar otomatis. Tutup/Refresh manual lalu klik Mulai lagi.`
            );
          }
          return;
        }
        if (isS1 ? !st.isS1Detail : !st.isSltaDetail) {
          if (isS1 && (autoS1OpenedDetailFromList || isAnyS1HuntActive())) {
            const nonS1DetailReason =
              st.pageData?.prodi ||
              (st.pageData?.formasi && st.pageData.formasi !== "Umum" ? st.pageData.formasi : "") ||
              st.pageData?.jabatan ||
              "";
            await autoSkipNonS1Detail(targetTabId, st, nonS1DetailReason);
            return;
          }
          stopAutoSlta(
            isS1
              ? "Auto S-1 dijeda: halaman detail ini bukan pelamar S-1 Formasi Umum."
              : "Auto SLTA dijeda: halaman detail ini bukan SLTA Pengadministrasi Perkantoran Umum."
          );
          return;
        }

        const nowDetailReady = Date.now();
        const listWaitMs = autoAuditListEnteredAt > 0 ? Math.max(0, nowDetailReady - autoAuditListEnteredAt) : null;
        const clickToDetailMs = autoAuditLastClickAt > 0 ? Math.max(0, nowDetailReady - autoAuditLastClickAt) : null;
        autoAuditListEnteredAt = 0;
        autoAuditLastClickAt = 0;
        emitAuditEvent("detail_ready", {
          durationMs: clickToDetailMs,
          meta: {
            list_wait_ms: listWaitMs,
            click_to_detail_ms: clickToDetailMs,
            jabatan_scope: isS1 ? getActiveS1TargetLabel() : "SLTA",
          },
        });

        if (multiTabOn) {
          const existingPoolEntry = tabPool.get(targetTabId);
          const alreadyTrackedDetail =
            existingPoolEntry?.role === "detail" &&
            (existingPoolEntry.stage === "ocr_queued" ||
              existingPoolEntry.stage === "ocr_running" ||
              existingPoolEntry.stage === "ready");
          const nik = String(
            st.pageData?.nik ||
              st.nik ||
              (/^\d{16}$/.test(st.applicantKey || "") ? st.applicantKey : "")
          ).trim();
          const noRegister = String(st.pageData?.no_register || st.noRegister || "").trim();
          const applicantKey = String(
            st.applicantKey || nik || noRegister || st.url || `tab:${targetTabId}`
          ).trim();

          if (alreadyTrackedDetail || (st.applicantKey && st.applicantKey === autoSltaHandledDetailKey)) {
            if (activeRoamTabId === targetTabId) {
              activeRoamTabId = null;
              resetTransientListRoamState();
              await triggerStandbySlotFill();
            }
            return;
          }

          const modeTag = isS1 ? "S-1" : "SLTA";
          tabPool.set(targetTabId, {
            tabId: targetTabId,
            role: "detail",
            mode: autoMode,
            stage: "ocr_queued",
            nik,
            noRegister,
            applicantKey,
          });
          triggerAutoNotifSound("found", applicantKey || st.url || `tab:${targetTabId}`);
          enqueueSltaOcrTab(targetTabId, {
            prioritize: targetTabId === currentActiveTabId,
            pageData: st.pageData || null,
            mode: autoMode,
          });
          activeRoamTabId = null;
          resetTransientListRoamState();
          updateMultiTabBadge();
          const fillMode = await triggerStandbySlotFill();
          if (fillMode === "prebook_drained") {
            setAutoSltaStatus(
              `🎯 Pelamar ${modeTag} ditemukan (${tabPool.size}/${autoSltaStandbyTarget} tab) — tab pengganti dibuka instan dari antrean Booking (${preBookQueue.length} tersisa)...`
            );
          } else if (fillMode === "prelock" || fillMode === "prebook") {
            setAutoSltaStatus(
              preLockStatusText ||
                `⚡ Pelamar ${modeTag} ditemukan (${tabPool.size}/${autoSltaStandbyTarget} tab) — langsung Pre-Lock API paralel...`
            );
          } else if (activeRoamTabId !== null) {
            setAutoSltaStatus(
              `⚡ Pelamar ${modeTag} ditemukan (${tabPool.size}/${autoSltaStandbyTarget} tab) — membuka tab standby berikutnya...`
            );
          } else {
            setAutoSltaStatus(
              `✅ Pool standby penuh (${tabPool.size}/${autoSltaStandbyTarget} tab) — menunggu OCR & verifikasi manual.`
            );
          }
          return;
        }

        if (isS1 && isAnyS1HuntActive()) {
          const tmsOn = isS1TmsHuntActive();
          const msOn = isS1MsHuntActive();
          setAutoSltaStatus(
            tmsOn && msOn
              ? "🎯 Cari TMS + Pasti MS S-1: cek biodata & Transkrip dulu..."
              : msOn
                ? "✅ Cari Pasti MS S-1: cek biodata & Transkrip dulu..."
                : "🎯 Cari TMS Cepat S-1: cek biodata & jumlah halaman Transkrip dulu..."
          );
          const tProbe0 = Date.now();
          const probe = await runS1TmsHuntProbe(targetTabId, st);
          emitAuditEvent("hunt_probe_done", {
            durationMs: Math.max(0, Date.now() - tProbe0),
            meta: {
              action: probe?.action || "unknown",
              page_count: Number(probe?.pageCount) || 0,
              hit_reason: probe?.hitReason || "",
              reason: probe?.skipReason || probe?.reason || "",
            },
          });
          if (!autoSltaEnabled || !isAnyS1HuntActive() || probe?.action === "aborted") {
            return;
          }
          if (probe?.action === "skip_non_s1") {
            await autoSkipNonS1Detail(targetTabId, st, probe.error || "", {
              nik: probe.nik,
              noRegister: probe.noRegister,
            });
            return;
          }
          if (probe?.action === "pause") {
            stopAutoSlta(`${modeLabel} dijeda: ${probe.error || "tidak memenuhi syarat Hunt S-1."}`);
            return;
          }
          if (probe?.action === "skip") {
            const pgTag =
              probe.skipReason || (probe.pageCount ? `Transkrip ${probe.pageCount} hal` : "Biodata bukan target");
            await exitS1HuntSkippedDetail(targetTabId, st, modeLabel, {
              nik: probe.nik,
              noRegister: probe.noRegister,
              reasonLabel: pgTag,
            });
            return;
          }

          if (probe?.action === "verify_ms_full") {
            setAutoSltaStatus("✅ Transkrip+Akreditasi S-1 lolos! Melengkapi cek e-KTP & Surat Lamaran...");
            const tQuickMs0 = Date.now();
            const summary = await runQuickS1Check(st.pageData || null, {
              prefetchedTranskripBlob: probe.prefetchedTranskripBlob || null,
              prefetchedTranskripOcr: probe.prefetchedTranskripOcr || null,
              prefetchedLamaranBlob: probe.prefetchedLamaranBlob || null,
              prefetchedLamaranOcr: probe.prefetchedLamaranOcr || null,
              deferPageMutations: true,
            });
            emitAuditEvent("quick_check_done", {
              durationMs: Math.max(0, Date.now() - tQuickMs0),
              meta: {
                ok: Boolean(summary?.ok),
                has_tms: Boolean(summary?.hasTms),
                has_warn: Boolean(summary?.hasWarn),
                strict_ms_ok: Boolean(summary?.strictMsEval?.ok),
                action: "verify_ms_full",
              },
            });
            if (!autoSltaEnabled || !isAnyS1HuntActive() || summary?.aborted) {
              return;
            }
            if (!summary?.ok) {
              if (summary?.nonS1OrKhusus) {
                await autoSkipNonS1Detail(targetTabId, st, summary.error || "", {
                  nik: probe.nik,
                  noRegister: probe.noRegister,
                });
                return;
              }
              if (summary?.isNetworkOrServerError || !summary?.docFetchFailed) {
                stopAutoSlta(`${modeLabel} dijeda: ${summary?.error || "gagal menghubungi Local OCR Server."}`);
                return;
              }
              await exitS1HuntSkippedDetail(targetTabId, st, modeLabel, {
                nik: probe.nik,
                noRegister: probe.noRegister,
                reasonLabel: summary?.error || "Gagal verifikasi lengkap S-1",
              });
              return;
            }

            const speedTag = summary.elapsedSec ? ` (${summary.elapsedSec} dtk)` : "";
            if (summary.strictMsEval?.ok) {
              triggerAutoNotifSound("ms_found", st.applicantKey || summary.applicantKey || st.url || "detail");
              await summary.commitPageActions?.();
              if (!autoSltaEnabled) return;
              autoSltaHandledDetailKey = st.applicantKey || summary.applicantKey || "handled";
              const visualNote = formatStrictMsVisualNote(summary.strictMsEval);
              setAutoSltaStatus(
                `✅ TARGET PASTI MS DITEMUKAN${speedTag}${visualNote}: ${summary.strictMsEval.reason} Cek sekilas lalu Submit manual (atau Close untuk lanjut).`
              );
              return;
            }

            if (isS1TmsHuntActive() && summary.hasTms) {
              const { wantMissingTranskrip, want1Page, wantBiodata, wantLamaran } = getS1TmsHuntTargets();
              const allowFullFlowTmsHit = want1Page || wantBiodata || wantLamaran || !wantMissingTranskrip;
              if (allowFullFlowTmsHit) {
                triggerAutoNotifSound("tms_found", st.applicantKey || summary.applicantKey || st.url || "detail");
                await summary.commitPageActions?.();
                if (!autoSltaEnabled) return;
                autoSltaHandledDetailKey = st.applicantKey || summary.applicantKey || "handled";
                setAutoSltaStatus(
                  `🎯 TARGET TMS DITEMUKAN${speedTag}: ditemukan indikasi TMS pada verifikasi lengkap. Cek detail lalu Submit manual (atau Close untuk lanjut).`
                );
                return;
              }
            }

            await exitS1HuntSkippedDetail(targetTabId, st, modeLabel, {
              nik: probe.nik || summary.applicantKey,
              noRegister: probe.noRegister,
              reasonLabel: summary.strictMsEval?.reason || "Belum Pasti MS (KTP/Lamaran/Ekstra)",
            });
            return;
          }

          if (probe?.action === "hit") {
            triggerAutoNotifSound("tms_found", st.applicantKey || st.url || "detail");
          }
          const isTmsOnlyFallback =
            probe?.action !== "hit" && isS1TmsHuntActive() && !isS1MsHuntActive();
          setAutoSltaStatus(
            probe?.action === "hit"
              ? `🎯 KETEMU TARGET TMS (${probe.hitReason})! Melengkapi scan KTP + Transkrip + Lamaran...`
              : `⚠️ Cek awal Transkrip gagal (${probe?.reason || "fallback"}) — menjalankan scan lengkap...`
          );
          const tQuickS1Hunt0 = Date.now();
          const summary = await runQuickS1Check(st.pageData || null, {
            prefetchedTranskripBlob: probe?.prefetchedTranskripBlob || null,
            prefetchedTranskripOcr: probe?.prefetchedTranskripOcr || null,
            prefetchedLamaranBlob: probe?.prefetchedLamaranBlob || null,
            prefetchedLamaranOcr: probe?.prefetchedLamaranOcr || null,
            huntHitReason: probe?.action === "hit" ? probe.hitReason : "",
            deferPageMutations: isTmsOnlyFallback,
          });
          emitAuditEvent("quick_check_done", {
            durationMs: Math.max(0, Date.now() - tQuickS1Hunt0),
            meta: {
              ok: Boolean(summary?.ok),
              has_tms: Boolean(summary?.hasTms),
              has_warn: Boolean(summary?.hasWarn),
              transkrip_ok: Boolean(summary?.transkripOk),
              transkrip_missing: Boolean(summary?.transkripMissing),
              action: probe?.action || "fallback_full",
            },
          });
          if (!autoSltaEnabled) return;
          if (!summary?.ok) {
            stopAutoSlta(`${modeLabel} dijeda: ${summary?.error || "gagal menjalankan Mode Cepat S-1."}`);
            return;
          }
          const speedTag = summary.elapsedSec ? ` (${summary.elapsedSec} dtk)` : "";
          if (probe?.action === "hit") {
            autoSltaHandledDetailKey = st.applicantKey || summary.applicantKey || "handled";
            setAutoSltaStatus(
              `🎯 TARGET TMS DITEMUKAN${speedTag}: ${probe.hitReason}. Cek visual lalu Submit manual (atau Close untuk lanjut).`
            );
            return;
          }
          if (isTmsOnlyFallback) {
            const { wantMissingTranskrip, want1Page, wantLamaran } = getS1TmsHuntTargets();
            const isMissingHit = Boolean(wantMissingTranskrip && summary.transkripOk && summary.transkripMissing);
            const isLamaranHit = Boolean(wantLamaran && summary.lamaranOk && summary.lamaranHuntTmsReason);
            const isLegacyTmsHit = Boolean(want1Page && summary.transkripOk && summary.hasTms);
            if (isMissingHit || isLamaranHit || isLegacyTmsHit) {
              triggerAutoNotifSound("tms_found", st.applicantKey || summary.applicantKey || st.url || "detail");
              await summary.commitPageActions?.();
              if (!autoSltaEnabled) return;
              autoSltaHandledDetailKey = st.applicantKey || summary.applicantKey || "handled";
              const hitLabel = isMissingHit
                ? summary.transkripMissingReason || "Transkrip Nilai Tidak Terlampir (Hanya Bukti Akreditasi)"
                : isLamaranHit
                ? summary.lamaranHuntTmsReason || "Indikasi TMS Surat Lamaran"
                : "Ada potensi TMS pada verifikasi lengkap";
              setAutoSltaStatus(
                `🎯 TARGET TMS DITEMUKAN${speedTag}: ${hitLabel}. Cek detail lalu Submit manual (atau Close untuk lanjut).`
              );
              return;
            }
            const needTrOk = Boolean(wantMissingTranskrip || want1Page);
            const needSlOk = Boolean(wantLamaran);
            const fallbackDocsReady = (!needTrOk || summary.transkripOk) && (!needSlOk || summary.lamaranOk);
            if (fallbackDocsReady) {
              const reasonParts = [];
              if (needTrOk) {
                reasonParts.push(
                  summary.transkripPageCount
                    ? `Transkrip ${summary.transkripPageCount} hal terlampir (bukan hanya Akreditasi)`
                    : "Transkrip bukan target TMS"
                );
              }
              if (needSlOk) {
                reasonParts.push("Surat Lamaran aman (tidak ada indikasi TMS)");
              }
              await exitS1HuntSkippedDetail(targetTabId, st, modeLabel, {
                nik: summary.applicantKey || st.pageData?.nik || "",
                noRegister: st.pageData?.no_register || "",
                reasonLabel: reasonParts.join(" • ") || "Bukan target TMS (hasil fallback lengkap)",
              });
              return;
            }
          }
          await summary.commitPageActions?.();
          if (!autoSltaEnabled) return;
          autoSltaHandledDetailKey = st.applicantKey || summary.applicantKey || "handled";
          if (summary.hasTms) {
            triggerAutoNotifSound("tms_found", st.applicantKey || summary.applicantKey || st.url || "detail");
            setAutoSltaStatus(`⛔ Ada potensi TMS${speedTag} — cek detail lalu Submit manual, atau Close/F5 untuk skip.`);
          } else if (isS1MsHuntActive() && summary.strictMsEval?.ok) {
            triggerAutoNotifSound("ms_found", st.applicantKey || summary.applicantKey || st.url || "detail");
            const visualNote = formatStrictMsVisualNote(summary.strictMsEval);
            setAutoSltaStatus(
              `✅ TARGET PASTI MS DITEMUKAN${speedTag}${visualNote}: ${summary.strictMsEval.reason} Cek sekilas lalu Submit manual (atau Close untuk lanjut).`
            );
          } else {
            setAutoSltaStatus(`⚠️ Cek manual${speedTag} (fallback gagal hitung halaman) — Submit atau Close untuk lanjut.`);
          }
          return;
        }

        triggerAutoNotifSound("found", st.applicantKey || st.url || "detail");
        setAutoSltaStatus(
          isS1
            ? koreksiOnly
              ? "🔄 Menjalankan Mode Koreksi S-1 (fokus Akreditasi & Transkrip)..."
              : "⚡ Menjalankan Mode Cepat S-1 (paralel)..."
            : "⚡ Menjalankan Mode Cepat SLTA (paralel)..."
        );
        const tQuick0 = Date.now();
        const summary = isS1
          ? await runQuickS1Check(st.pageData || null, { koreksiFocus: koreksiOnly })
          : await runQuickSltaCheck(st.pageData || null);
        emitAuditEvent("quick_check_done", {
          durationMs: Math.max(0, Date.now() - tQuick0),
          meta: {
            ok: Boolean(summary?.ok),
            has_tms: Boolean(summary?.hasTms),
            has_warn: Boolean(summary?.hasWarn),
          },
        });
        if (!autoSltaEnabled) return;

        if (!summary?.ok) {
          if (isS1 && summary?.nonS1OrKhusus && autoS1OpenedDetailFromList) {
            await autoSkipNonS1Detail(targetTabId, st, summary.error || "");
            return;
          }
          stopAutoSlta(`${modeLabel} dijeda: ${summary?.error || `gagal menjalankan Mode Cepat ${isS1 ? "S-1" : "SLTA"}.`}`);
          return;
        }

        autoSltaHandledDetailKey = st.applicantKey || summary.applicantKey || "handled";
        const speedTag = summary.elapsedSec ? ` (${summary.elapsedSec} dtk)` : "";
        if (summary.hasTms) {
          setAutoSltaStatus(`⛔ Ada potensi TMS${speedTag} — cek detail lalu Submit manual, atau tekan F5 untuk skip.`);
        } else if (summary.hasWarn) {
          setAutoSltaStatus(`⚠️ Ada catatan/beda data${speedTag} — cek visual lalu Submit manual, atau tekan F5 untuk skip.`);
        } else {
          setAutoSltaStatus(`✅ Peserta aman${speedTag}! Cek sekilas lalu Submit manual (Auto lanjut saat balik ke list).`);
        }
        return;
      }

      if (
        autoStartUrl &&
        !isAutoStartLoginOrSsoUrl(st.url || "") &&
        isSameAutoStartHost(st.url || "", autoStartUrl)
      ) {
        const nav = await ensureTabOnAutoStartUrl(
          { id: targetTabId, url: st.url || "" },
          { forceFromList: false }
        );
        if (nav.navigated || nav.waiting) {
          setAutoSltaStatus("🔗 Mengarahkan tab ke halaman start Verifikator...");
          return;
        }
      }
      setAutoSltaStatus(`Buka halaman Daftar Pelamar Verifikator SSCASN untuk menjalankan ${modeLabel}.`);
    } finally {
      autoSltaInFlight = false;
    }
  }

  populateS1JabatanSelect();

  if ($("btnModeSlta")) {
    $("btnModeSlta").addEventListener("click", () => setAutoMode("slta"));
  }
  if ($("btnModeS1")) {
    $("btnModeS1").addEventListener("click", () => setAutoMode("s1"));
  }
  if ($("inAutoS1Jabatan")) {
    $("inAutoS1Jabatan").addEventListener("change", () => {
      autoS1Jabatan = $("inAutoS1Jabatan").value || "ALL_S1";
      autoSltaFilterAppliedOnList = false;
      clearCapturedS1Filter();
      chrome.storage?.local?.set({ autoS1Jabatan });
      updateAutoSltaUi();
    });
  }

  if ($("btnToggleAutoSlta")) {
    $("btnToggleAutoSlta").addEventListener("click", () => {
      if (autoSltaEnabled) {
        stopAutoSlta(`${autoMode === "s1" ? "Auto S-1" : "Auto SLTA"} dimatikan manual.`);
      } else {
        startAutoSlta();
      }
    });
  }

  if ($("inAutoStartUrl")) {
    $("inAutoStartUrl").addEventListener("input", () => {
      autoStartUrlInputDirty = true;
    });
  }
  if ($("autoStartUrlForm")) {
    $("autoStartUrlForm").addEventListener("submit", async (e) => {
      if (e && typeof e.preventDefault === "function") e.preventDefault();
      const rawVal = $("inAutoStartUrl") ? $("inAutoStartUrl").value : "";
      await saveAutoStartUrl(rawVal);
    });
  }
  if ($("btnGrabAutoStartUrl")) {
    $("btnGrabAutoStartUrl").addEventListener("click", async () => {
      try {
        const [tab] = (await chrome.tabs?.query?.({ active: true, currentWindow: true })) || [];
        const rawUrl = String(tab?.url || "").trim();
        if (!rawUrl || !/bkn\.go\.id/i.test(rawUrl)) {
          setAutoStartUrlHint("⚠️ Tab aktif bukan halaman verifikasi SSCASN (*.bkn.go.id).", "err");
          return;
        }
        const parsed = normalizeAutoStartUrlInput(rawUrl);
        if (!parsed.ok || !parsed.url) {
          setAutoStartUrlHint(`⚠️ ${parsed.error || "URL tab aktif tidak valid."}`, "err");
          return;
        }
        await saveAutoStartUrl(parsed.url);
      } catch (err) {
        setAutoStartUrlHint(`⚠️ Gagal membaca tab aktif: ${err?.message || err}`, "err");
      }
    });
  }
  if ($("btnOpenAutoStartUrl")) {
    $("btnOpenAutoStartUrl").addEventListener("click", async () => {
      const rawVal = $("inAutoStartUrl") ? $("inAutoStartUrl").value : autoStartUrl;
      const parsed = normalizeAutoStartUrlInput(rawVal);
      if (!parsed.ok || !parsed.url) {
        setAutoStartUrlHint(
          `⚠️ ${parsed.error || "Isi URL start terlebih dahulu sebelum membuka halaman."}`,
          "err"
        );
        return;
      }
      if (autoStartUrlInputDirty || parsed.url !== autoStartUrl) {
        await saveAutoStartUrl(parsed.url, { silent: true });
      }
      try {
        const [tab] = (await chrome.tabs?.query?.({ active: true, currentWindow: true })) || [];
        if (tab?.id && typeof chrome.tabs?.update === "function") {
          await chrome.tabs.update(tab.id, { url: parsed.url });
        } else if (typeof chrome.tabs?.create === "function") {
          await chrome.tabs.create({ url: parsed.url, active: true });
        }
        showToast("Membuka halaman start Verifikator!");
      } catch (err) {
        setAutoStartUrlHint(`⚠️ Gagal membuka tab: ${err?.message || err}`, "err");
      }
    });
  }

  updateAutoSltaUi();
  renderDailyCounter();

  if (typeof chrome?.storage?.onChanged?.addListener === "function") {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName && areaName !== "local") return;
      if (changes?.[DAILY_COUNTER_STORAGE_KEY]) {
        loadDailyCounterFromStorage(changes[DAILY_COUNTER_STORAGE_KEY].newValue);
      }
    });
  }

  if ($("btnToggleDailyLog")) {
    $("btnToggleDailyLog").addEventListener("click", () => {
      setDailyLogOpen(!dailyLogOpen);
    });
  }
  if ($("dailyLogSearch")) {
    $("dailyLogSearch").addEventListener("input", (e) => {
      dailyLogQuery = String(e.target?.value || "");
      renderDailyCounterLog();
    });
  }
  if (typeof document?.querySelectorAll === "function") {
    for (const btn of document.querySelectorAll(".daily-log-filter")) {
      btn.addEventListener("click", () => {
        dailyLogFilter = btn.dataset?.filter || "ALL";
        renderDailyCounterLog();
      });
    }
  }
  if ($("btnExportDailyLog")) {
    $("btnExportDailyLog").addEventListener("click", () => {
      exportDailyCounterCsv();
    });
  }

  if ($("btnResetDailyCounter")) {
    $("btnResetDailyCounter").addEventListener("click", () => {
      const btn = $("btnResetDailyCounter");
      if (btn.dataset.armed !== "1") {
        btn.dataset.armed = "1";
        btn.textContent = "Yakin?";
        clearTimeout(dailyCounterResetArmedTimer);
        dailyCounterResetArmedTimer = setTimeout(() => {
          btn.dataset.armed = "";
          btn.textContent = "Reset";
        }, 3000);
        return;
      }
      clearTimeout(dailyCounterResetArmedTimer);
      btn.dataset.armed = "";
      btn.textContent = "Reset";
      resetDailyCounter();
      showToast("Counter harian direset ke 0.");
    });
  }

  $("btnQuickSlta").addEventListener("click", () =>
    autoMode === "s1" ? runQuickS1Check(null) : runQuickSltaCheck(null)
  );
  $("btnReadPage").addEventListener("click", () => readFromActiveTab(null));
  $("btnReset").addEventListener("click", () => {
    ["inProdi", "inTglKtp", "inTglIjazah", "inIpk", "inTglLulus", "inYoutube"].forEach((id) => ($(id).value = ""));
    $("inFormasi").value = "Umum";
    $("inJabatan").value = "";
    $("ytResult").innerHTML = "";
    $("sltaQuickResults").innerHTML = "";
    DETECTED_PAGE_DOCS = [];
    CURRENT_SSCASN_IDENTITY = {
      nik: "",
      nama: "",
      tempat_lahir: "",
      tgl_lahir: "",
      tempat_lahir_ijazah: "",
      tgl_lahir_ijazah: "",
    };
    CURRENT_APPLICANT_META = {
      no_register: "",
      tgl_lulus: "",
      tahun_lulus: "",
      ipk: "",
      prodi: "",
      jabatan: "",
      jenis_formasi: "",
      lokasi_formasi: "",
      perguruan_tinggi: "",
      meterai_info: "",
    };
    renderDetectedPageDocs();
    runVerification();
  });
  $("btnCheckYt").addEventListener("click", checkYoutubeLink);

  // Drop zone for local OCR
  const dz = $("dropZone");
  const fi = $("fileInput");
  dz.addEventListener("click", () => fi.click());
  dz.addEventListener("dragover", (e) => {
    e.preventDefault();
    dz.classList.add("dragover");
  });
  dz.addEventListener("dragleave", () => dz.classList.remove("dragover"));
  dz.addEventListener("drop", (e) => {
    e.preventDefault();
    dz.classList.remove("dragover");
    if (e.dataTransfer.files?.[0]) sendFileToOcr(e.dataTransfer.files[0]);
  });
  fi.addEventListener("change", () => {
    if (fi.files?.[0]) sendFileToOcr(fi.files[0]);
  });

  // Excel Pelamar (by-request) controls
  $("btnSyncStb").addEventListener("click", triggerSyncStb);
  $("btnLoadLocal").addEventListener("click", triggerLoadLocal);
  $("btnUploadExcel").addEventListener("click", () => $("excelFileInput").click());
  $("excelFileInput").addEventListener("change", () => {
    if ($("excelFileInput").files?.[0]) triggerUploadExcel($("excelFileInput").files[0]);
  });
  chrome.runtime?.onMessage?.addListener?.((msg, sender, sendResponse) => {
    const senderTabId = sender?.tab?.id ?? null;
    const senderWindowId = sender?.tab?.windowId ?? null;
    if (
      senderWindowId !== null &&
      sidepanelWindowId !== null &&
      senderWindowId !== sidepanelWindowId
    ) {
      return;
    }
    if (msg?.type === "VERDOK_TRIGGER_QUICK_RECHECK") {
      const quickBtn = $("btnQuickSlta");
      if (quickBtn?.disabled) {
        sendResponse?.({ ok: false, reason: "busy", error: "Pengecekan sedang berjalan." });
        return false;
      }
      const modeHint = msg.modeHint === "s1" || msg.modeHint === "slta" ? msg.modeHint : "";
      const runMode = modeHint || (autoMode === "s1" ? "s1" : "slta");
      const opts = senderTabId !== null ? { tabId: senderTabId } : {};
      const promise = runMode === "s1" ? runQuickS1Check(null, opts) : runQuickSltaCheck(null, opts);
      Promise.resolve(promise)
        .then((res) => {
          sendResponse?.({
            ok: Boolean(res?.ok !== false),
            mode: runMode,
            error: res?.ok === false ? String(res?.error || "Gagal menjalankan cek ulang.") : "",
          });
        })
        .catch((err) => {
          sendResponse?.({
            ok: false,
            mode: runMode,
            error: String(err?.message || err || "Gagal menjalankan cek ulang."),
          });
        });
      return true;
    }
    if (msg?.type === "SSCASN_DETAIL_CLOSE_CLICKED") {
      const closeEntry = {
        nik: String(msg.nik || "").trim(),
        noRegister: String(msg.noRegister || "").trim(),
        nama: String(msg.nama || "").trim(),
        applicantKey: String(msg.applicantKey || "").trim(),
        clickedAt: Number(msg.clickedAt || Date.now()),
        confirmedExit: Boolean(msg.confirmedExit),
      };
      if (senderTabId !== null) {
        pendingDetailCloseByTab.set(senderTabId, closeEntry);
      }
      if (!isMultiTabSltaActive() || senderTabId === null || senderTabId === currentActiveTabId) {
        pendingClosedApplicant = closeEntry;
      }
    } else if (msg?.type === "SSCASN_DETAIL_CLOSE_CLEARED") {
      if (senderTabId !== null) {
        pendingDetailCloseByTab.delete(senderTabId);
      }
      if (!isMultiTabSltaActive() || senderTabId === null || senderTabId === currentActiveTabId) {
        pendingClosedApplicant = null;
      }
    } else if (msg?.type === "SSCASN_FAST_CLAIMED" && autoSltaEnabled) {
      if (isMultiTabSltaActive()) {
        if (senderTabId !== activeRoamTabId) return;
      } else if (
        senderTabId !== null &&
        currentActiveTabId !== null &&
        senderTabId !== currentActiveTabId
      ) {
        return;
      }
      if (autoMode === "s1") autoS1OpenedDetailFromList = true;
      autoSltaAwaitingRefreshUntil = 0;
      autoSltaButtonWaitStartedAt = 0;
      const claimedNik = String(msg.nik || "").trim();
      setAutoSltaStatus(`⚡ Cepat: membuka detail pelamar${claimedNik ? " (NIK " + claimedNik + ")" : ""}...`);
    } else if (msg?.type === "SSCASN_FAST_ROAMED" && autoSltaEnabled) {
      if (isMultiTabSltaActive()) {
        if (senderTabId !== activeRoamTabId) return;
      } else if (
        senderTabId !== null &&
        currentActiveTabId !== null &&
        senderTabId !== currentActiveTabId
      ) {
        return;
      }
      applyFastRoamEvent(msg);
    } else if (msg?.type === "SSCASN_API_FILTER_CAPTURED" && msg.mode === "slta") {
      saveCapturedSltaFilter(msg);
      if (
        autoMode === "slta" &&
        autoSltaEnabled &&
        isMultiTabSltaActive() &&
        activeRoamTabId === null &&
        (tabPool.size < autoSltaStandbyTarget ||
          (isPreBookSltaActive() && tabPool.size + preBookQueue.length < getEffectiveSltaLockTarget()))
      ) {
        void triggerStandbySlotFill();
      }
    } else if (msg?.type === "SSCASN_API_FILTER_CAPTURED" && msg.mode === "s1") {
      saveCapturedS1Filter(msg);
      if (
        autoMode === "s1" &&
        autoSltaEnabled &&
        isMultiTabSltaActive() &&
        activeRoamTabId === null &&
        tabPool.size < autoSltaStandbyTarget
      ) {
        void triggerStandbySlotFill();
      }
    } else if (msg?.type === "SSCASN_API_PRELOCK_PROGRESS" && autoSltaEnabled && preLockPumpRunning) {
      if (msg.mode && msg.mode !== autoMode) return;
      if (!activePreLockProgressId || String(msg.progressId || "") !== activePreLockProgressId) return;
      const prefix =
        tabPool.size >= autoSltaStandbyTarget && isPreBookSltaActive()
          ? "🎯 [Booking API]"
          : "⚡ [Pre-Lock API]";
      const genderTag = formatPreLockGenderTag(msg.genderSlice);
      const cardsLabel =
        msg.eligibleCards === msg.totalCards
          ? `${msg.totalCards} kartu`
          : `${msg.eligibleCards}/${msg.totalCards} cocok`;
      const reasonShort = formatPreLockReasonShort(msg.errorText);
      if (reasonShort) preLockLastFailureReason = reasonShort;
      preLockStatusText = `${prefix} Sweep #${msg.sweep || 1}/${msg.maxSweeps || 25}${genderTag} · ${cardsLabel}${reasonShort ? ` — ${reasonShort}` : ""}...`;
      setAutoSltaStatus(preLockStatusText);
    } else if (msg?.type === "SSCASN_API_BONUS_LOCK_WON" && autoSltaEnabled) {
      if (msg.mode && msg.mode !== autoMode) return;
      if (
        isMultiTabSltaActive() &&
        (autoApiDirectEnabled || isPreBookSltaActive()) &&
        tabPool.size + (autoMode === "slta" ? preBookQueue.length : 0) < (autoMode === "slta" ? getEffectiveSltaLockTarget() : autoSltaStandbyTarget)
      ) {
        if (!standbyListUrl && sender?.tab?.url) {
          standbyListUrl = autoStartUrl || deriveListUrlFromDetail(sender.tab.url);
        }
        void handleIncomingPreLockWin(
          { ...msg, mode: msg.mode || autoMode, targetJabatan: msg.targetJabatan || autoS1Jabatan },
          {
            fallbackCap: getValidCapturedFilterForMode(autoMode),
            epoch: multiTabSessionEpoch,
          }
        );
      }
    }
  });

  chrome.tabs?.onActivated?.addListener?.((activeInfo) => {
    handleMultiTabActivated(activeInfo);
  });
  chrome.tabs?.onRemoved?.addListener?.((tabId, removeInfo) => {
    handleMultiTabRemoved(tabId, removeInfo);
  });
  chrome.tabs?.onUpdated?.addListener?.((tabId, changeInfo, tab) => {
    if (!autoSltaEnabled || !isMultiTabSltaActive()) return;
    if (!tabId) return;
    if (
      standbyWindowId !== null &&
      standbyWindowId !== undefined &&
      tab?.windowId !== undefined &&
      tab.windowId !== standbyWindowId
    ) {
      return;
    }
    const poolEntry = tabPool.get(tabId);
    if (!poolEntry) return;
    if (poolEntry.role === "prelock") {
      if (changeInfo?.url && /\/detail(?:[/?#]|$)/i.test(changeInfo.url)) {
        void reconcilePreLockTabs();
      } else if (changeInfo?.status === "loading" || changeInfo?.status === "complete" || changeInfo?.url) {
        void deliverPreLockPayloadToTab(tabId);
      }
      return;
    }
    if (!changeInfo?.url || poolEntry.role !== "detail") return;
    if (/bkn\.go\.id/i.test(changeInfo.url) && !/\/detail(?:[/?#]|$)/i.test(changeInfo.url)) {
      void reconcileDetailTabsReturnedToList({ onlyTabIds: [tabId], onUpdatedUrl: changeInfo.url });
    }
  });

  chrome.storage?.onChanged?.addListener?.((changes, area) => {
    if (area !== "local") return;
    if (changes.verdokPendingDetailClose) {
      pendingClosedApplicant = changes.verdokPendingDetailClose.newValue || null;
    }
    if (Object.prototype.hasOwnProperty.call(changes, PREBOOK_BACKUP_STORAGE_KEY)) {
      renderPreBookBackupSummary(summarizePreBookBackup(changes[PREBOOK_BACKUP_STORAGE_KEY]?.newValue || null));
    }
  });

  // --- Pengaturan Shortcut Tombol ---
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
  const ACTION_SHORTCUT_ITEMS = [
    { key: "recheck", label: "↻ Cek Ulang", desc: "Cek ulang & arsir ulang (Mode Cepat)" },
    { key: "toggleTranskrip", label: "Switch Transkrip", desc: "Toggle Valid / Tidak Valid Transkrip" },
    { key: "toggleLamaran", label: "Switch Surat Lamaran", desc: "Toggle Valid / Tidak Valid Surat Lamaran" },
    { key: "inspectTranskrip", label: "Rincian Transkrip / Nilai", desc: "Pilih pil Transkrip / Daftar Nilai di panel Rincian" },
    { key: "inspectLamaran", label: "Rincian Surat Lamaran", desc: "Pilih pil Surat Lamaran di panel Rincian" },
    { key: "submitVerifikasi", label: "Submit Verifikasi", desc: "Klik tombol Submit Verifikasi SSCASN" },
    { key: "confirmSetuju", label: "Konfirm Setuju", desc: "Klik KONFIRM SETUJU di modal konfirmasi" },
    { key: "exitOverlay", label: "Tutup Mode 2 PDF", desc: "Kembali ke halaman asli dari Mode 2 PDF" },
    { key: "unlockVerifikasi", label: "Buka Kunci Verifikasi", desc: "Keluar dari halaman detail normal" },
  ];
  const IGNORED_RECORD_KEYS = new Set([
    "control",
    "shift",
    "alt",
    "meta",
    "capslock",
    "numlock",
    "scrolllock",
    "dead",
    "unidentified",
    "process",
    "altgraph",
  ]);
  let currentActionShortcuts = { ...ACTION_SHORTCUT_DEFAULTS };
  let recordingShortcutField = null;
  let shortcutSettingsBound = false;
  let shortcutHintTimer = null;

  chrome.storage?.local?.get(
    [
      "hideKhusus",
      "autoValidTranskrip",
      "autoValidSuratLamaran",
      "autoSelectTmsReason",
      "autoHighlightDocs",
      "autoPdfMagnifier",
      "sltaSideBySidePdf",
      "actionShortcuts",
      "skipClosedApplicant",
      "closedSkippedApplicants",
      "verdokPendingDetailClose",
      "autoMode",
      "autoS1Jabatan",
      "s1TmsHuntEnabled",
      "s1TmsHuntMissingTranskrip",
      "s1TmsHunt1Page",
      "s1TmsHuntBiodata",
      "s1TmsHuntLamaran",
      "s1MsHuntEnabled",
      "s1MsHuntStrictProdiIpk",
      "s1MsHuntStrictLamaran",
      "s1KoreksiModeEnabled",
      "autoNotifSound",
      "autoSltaMultiTab",
      "autoSltaStandbyCount",
      "autoSltaPreBook",
      "autoSltaPreBookCount",
      "autoRapidBurst",
      "autoApiDirect",
      "autoPickOrder",
      "autoGenderFilter",
      "verdokCapturedSltaFilter",
      "verdokCapturedS1Filter",
      "autoStartUrl",
      DAILY_COUNTER_STORAGE_KEY,
    ],
    (res) => {
      $("chkHideKhusus").checked = Boolean(res?.hideKhusus);
      if ($("chkAutoValidTranskrip")) {
        $("chkAutoValidTranskrip").checked =
          typeof res?.autoValidTranskrip === "boolean" ? res.autoValidTranskrip : true;
      }
      if ($("chkAutoValidLamaran")) {
        $("chkAutoValidLamaran").checked =
          typeof res?.autoValidSuratLamaran === "boolean" ? res.autoValidSuratLamaran : true;
      }
      if ($("chkAutoSelectTms")) {
        $("chkAutoSelectTms").checked =
          typeof res?.autoSelectTmsReason === "boolean" ? res.autoSelectTmsReason : true;
      }
      if ($("chkAutoHighlightDocs")) {
        $("chkAutoHighlightDocs").checked =
          typeof res?.autoHighlightDocs === "boolean" ? res.autoHighlightDocs : true;
      }
      if ($("chkAutoPdfMagnifier")) {
        $("chkAutoPdfMagnifier").checked =
          typeof res?.autoPdfMagnifier === "boolean" ? res.autoPdfMagnifier : true;
      }
      if ($("chkSltaSideBySide")) {
        $("chkSltaSideBySide").checked = Boolean(res?.sltaSideBySidePdf);
      }
      initActionShortcutSettings(res?.actionShortcuts);
      skipClosedApplicantEnabled =
        typeof res?.skipClosedApplicant === "boolean" ? res.skipClosedApplicant : true;
      if ($("chkSkipClosedApplicant")) {
        $("chkSkipClosedApplicant").checked = skipClosedApplicantEnabled;
      }
      if (Array.isArray(res?.closedSkippedApplicants)) {
        closedSkippedApplicants.clear();
        for (const item of res.closedSkippedApplicants) {
          const nik = String(item?.nik || "").trim();
          const noRegister = String(item?.noRegister || "").trim();
          const key = nik || (noRegister ? `reg:${noRegister}` : "");
          if (!key) continue;
          closedSkippedApplicants.set(key, {
            nik,
            noRegister,
            nama: String(item?.nama || "").trim(),
            closedAt: Number(item?.closedAt || Date.now()),
          });
        }
        pruneClosedSkippedApplicants();
      }
      if (res?.verdokPendingDetailClose) {
        pendingClosedApplicant = res.verdokPendingDetailClose;
      }
      renderClosedSkippedUi();
      loadDailyCounterFromStorage(res?.[DAILY_COUNTER_STORAGE_KEY]);
      if (typeof res?.autoS1Jabatan === "string" && res.autoS1Jabatan) {
        autoS1Jabatan = res.autoS1Jabatan;
        if ($("inAutoS1Jabatan")) $("inAutoS1Jabatan").value = autoS1Jabatan;
      }
      s1TmsHuntEnabled = Boolean(res?.s1TmsHuntEnabled);
      s1TmsHuntMissingTranskrip =
        typeof res?.s1TmsHuntMissingTranskrip === "boolean" ? res.s1TmsHuntMissingTranskrip : true;
      s1TmsHunt1Page = typeof res?.s1TmsHunt1Page === "boolean" ? res.s1TmsHunt1Page : false;
      s1TmsHuntBiodata = typeof res?.s1TmsHuntBiodata === "boolean" ? res.s1TmsHuntBiodata : false;
      s1TmsHuntLamaran = Boolean(res?.s1TmsHuntLamaran);
      s1MsHuntEnabled = Boolean(res?.s1MsHuntEnabled);
      s1MsHuntStrictProdiIpk =
        typeof res?.s1MsHuntStrictProdiIpk === "boolean" ? res.s1MsHuntStrictProdiIpk : true;
      s1MsHuntStrictLamaran = Boolean(res?.s1MsHuntStrictLamaran);
      s1KoreksiModeEnabled = Boolean(res?.s1KoreksiModeEnabled);
      autoNotifSoundEnabled =
        typeof res?.autoNotifSound === "boolean" ? res.autoNotifSound : true;
      autoSltaMultiTabEnabled = Boolean(res?.autoSltaMultiTab);
      autoSltaStandbyTarget = clampStandbyTabCount(res?.autoSltaStandbyCount);
      autoSltaPreBookEnabled = Boolean(res?.autoSltaPreBook);
      autoSltaPreBookTarget = clampPreBookCount(res?.autoSltaPreBookCount, autoSltaStandbyTarget);
      autoRapidBurstEnabled = Boolean(res?.autoRapidBurst);
      autoApiDirectEnabled = Boolean(res?.autoApiDirect);
      autoPickOrderExplicit = typeof res?.autoPickOrder === "string" && Boolean(res.autoPickOrder.trim());
      autoPickOrder = autoPickOrderExplicit
        ? normalizeAutoPickOrder(res?.autoPickOrder)
        : (autoApiDirectEnabled ? "random" : "top");
      autoGenderFilter = normalizeAutoGenderFilter(res?.autoGenderFilter);
      if (
        res?.verdokCapturedSltaFilter?.filterVersion === SLTA_FILTER_CACHE_VERSION &&
        res?.verdokCapturedSltaFilter?.filterReq?.url &&
        res?.verdokCapturedSltaFilter?.filterReq?.bodyText
      ) {
        capturedSltaFilter = res.verdokCapturedSltaFilter;
      }
      if (
        res?.verdokCapturedS1Filter?.filterVersion === S1_FILTER_CACHE_VERSION &&
        res?.verdokCapturedS1Filter?.filterReq?.url &&
        res?.verdokCapturedS1Filter?.filterReq?.bodyText
      ) {
        capturedS1Filter = res.verdokCapturedS1Filter;
      }
      if ($("chkS1TmsHunt")) $("chkS1TmsHunt").checked = s1TmsHuntEnabled;
      if ($("chkS1TmsHuntMissingTranskrip")) {
        $("chkS1TmsHuntMissingTranskrip").checked = s1TmsHuntMissingTranskrip;
      }
      if ($("chkS1TmsHunt1Page")) $("chkS1TmsHunt1Page").checked = s1TmsHunt1Page;
      if ($("chkS1TmsHuntBiodata")) $("chkS1TmsHuntBiodata").checked = s1TmsHuntBiodata;
      if ($("chkS1TmsHuntLamaran")) $("chkS1TmsHuntLamaran").checked = s1TmsHuntLamaran;
      if ($("chkS1MsHunt")) $("chkS1MsHunt").checked = s1MsHuntEnabled;
      if ($("chkS1MsHuntStrictProdiIpk")) $("chkS1MsHuntStrictProdiIpk").checked = s1MsHuntStrictProdiIpk;
      if ($("chkS1MsHuntStrictLamaran")) $("chkS1MsHuntStrictLamaran").checked = s1MsHuntStrictLamaran;
      if ($("chkS1KoreksiMode")) $("chkS1KoreksiMode").checked = s1KoreksiModeEnabled;
      if ($("chkAutoNotifSound")) $("chkAutoNotifSound").checked = autoNotifSoundEnabled;
      if ($("chkAutoSltaMultiTab")) $("chkAutoSltaMultiTab").checked = autoSltaMultiTabEnabled;
      if ($("inAutoSltaStandbyCount")) $("inAutoSltaStandbyCount").value = String(autoSltaStandbyTarget);
      if ($("chkAutoSltaPreBook")) $("chkAutoSltaPreBook").checked = autoSltaPreBookEnabled;
      syncPreBookCountDropdown();
      if ($("chkAutoRapidBurst")) $("chkAutoRapidBurst").checked = autoRapidBurstEnabled;
      if ($("chkAutoApiDirect")) $("chkAutoApiDirect").checked = autoApiDirectEnabled;
      if ($("inAutoPickOrder")) $("inAutoPickOrder").value = autoPickOrder;
      if ($("inAutoGenderFilter")) $("inAutoGenderFilter").value = autoGenderFilter;
      if (typeof res?.autoStartUrl === "string") {
        autoStartUrl = res.autoStartUrl;
        if ($("inAutoStartUrl") && !autoStartUrlInputDirty) {
          $("inAutoStartUrl").value = autoStartUrl;
        }
        syncAutoStartUrlToSsoRelogin(autoStartUrl);
      }
      void loadAutoStartUrlFromServer();
      void loadPreBookQueueFromStorage();
      void refreshPreBookBackupSummary();
      if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
        window.addEventListener("beforeunload", () => {
          void flushPreBookQueueStorage();
        });
      }
      if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "hidden") {
            void flushPreBookQueueStorage();
          }
        });
      }
      if (res?.autoMode === "s1" || res?.autoMode === "slta") {
        setAutoMode(res.autoMode, { silent: true });
      } else {
        updateAutoSltaUi();
      }
    }
  );
  $("chkHideKhusus").addEventListener("change", () => {
    const val = $("chkHideKhusus").checked;
    chrome.storage?.local?.set({ hideKhusus: val });
    notifyDashboardRefresh();
  });
  if ($("chkAutoValidTranskrip")) {
    $("chkAutoValidTranskrip").addEventListener("change", () => {
      chrome.storage?.local?.set({ autoValidTranskrip: $("chkAutoValidTranskrip").checked });
    });
  }
  if ($("chkAutoValidLamaran")) {
    $("chkAutoValidLamaran").addEventListener("change", () => {
      chrome.storage?.local?.set({ autoValidSuratLamaran: $("chkAutoValidLamaran").checked });
    });
  }
  if ($("chkAutoSelectTms")) {
    $("chkAutoSelectTms").addEventListener("change", () => {
      chrome.storage?.local?.set({ autoSelectTmsReason: $("chkAutoSelectTms").checked });
    });
  }
  if ($("chkAutoHighlightDocs")) {
    $("chkAutoHighlightDocs").addEventListener("change", async () => {
      const enabled = $("chkAutoHighlightDocs").checked;
      chrome.storage?.local?.set({ autoHighlightDocs: enabled });
      if (!enabled) {
        try {
          const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
          if (tab?.id) {
            await chrome.tabs.sendMessage(tab.id, { type: "CLEAR_DOC_HIGHLIGHTS" });
          }
        } catch {
          // ignore if tab not on SSCASN
        }
      }
    });
  }
  if ($("chkAutoPdfMagnifier")) {
    $("chkAutoPdfMagnifier").addEventListener("change", async () => {
      const enabled = $("chkAutoPdfMagnifier").checked;
      chrome.storage?.local?.set?.({ autoPdfMagnifier: enabled });
      try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tab?.id) {
          await chrome.tabs.sendMessage(tab.id, { type: "SET_AUTO_PDF_MAGNIFIER", enabled });
        }
      } catch {
        // ignore if tab not on SSCASN
      }
    });
  }
  if ($("chkSltaSideBySide")) {
    $("chkSltaSideBySide").addEventListener("change", async () => {
      const enabled = $("chkSltaSideBySide").checked;
      chrome.storage?.local?.set?.({ sltaSideBySidePdf: enabled });
      try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tab?.id) {
          await chrome.tabs.sendMessage(tab.id, { type: "SET_SLTA_SIDE_BY_SIDE", enabled });
        }
      } catch {
        // ignore if tab not on SSCASN
      }
    });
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
    if (!norm) return "Nonaktif";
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

  function showShortcutHint(message, tone = "info", autoHideMs = 3500) {
    const hintEl = $("shortcutSettingsHint");
    if (!hintEl) return;
    if (shortcutHintTimer) {
      clearTimeout(shortcutHintTimer);
      shortcutHintTimer = null;
    }
    if (!message) {
      hintEl.className = "shortcut-hint hidden";
      hintEl.textContent = "";
      return;
    }
    hintEl.className = `shortcut-hint${tone === "warn" ? " is-warn" : tone === "ok" ? " is-ok" : ""}`;
    hintEl.textContent = message;
    if (autoHideMs > 0) {
      shortcutHintTimer = setTimeout(() => {
        hintEl.className = "shortcut-hint hidden";
        hintEl.textContent = "";
      }, autoHideMs);
    }
  }

  function findShortcutConflict(field, candidateKey) {
    if (!candidateKey) return null;
    for (const item of ACTION_SHORTCUT_ITEMS) {
      if (item.key === field) continue;
      if (
        (field === "exitOverlay" && item.key === "unlockVerifikasi") ||
        (field === "unlockVerifikasi" && item.key === "exitOverlay")
      ) {
        continue;
      }
      if (currentActionShortcuts[item.key] === candidateKey) {
        return item;
      }
    }
    return null;
  }

  async function persistActionShortcuts(nextMap) {
    currentActionShortcuts = sanitizeActionShortcuts(nextMap);
    chrome.storage?.local?.set?.({ [ACTION_SHORTCUTS_STORAGE_KEY]: { ...currentActionShortcuts } });
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab?.id) {
        await chrome.tabs.sendMessage(tab.id, {
          type: "SET_ACTION_SHORTCUTS",
          shortcuts: { ...currentActionShortcuts },
        });
      }
    } catch {
      // ignore if tab not on SSCASN
    }
  }

  function renderActionShortcutSettings() {
    const listEl = $("shortcutSettingsList");
    const badgeEl = $("shortcutSettingsBadge");
    const activeCount = ACTION_SHORTCUT_ITEMS.filter((it) => Boolean(currentActionShortcuts[it.key])).length;
    if (badgeEl) {
      badgeEl.textContent = `${activeCount}/${ACTION_SHORTCUT_ITEMS.length} aktif`;
    }
    if (!listEl) return;
    listEl.innerHTML = "";
    for (const item of ACTION_SHORTCUT_ITEMS) {
      const row = document.createElement("div");
      row.className = "shortcut-row";
      row.setAttribute("data-shortcut-row", item.key);

      const info = document.createElement("div");
      info.className = "shortcut-row-info";
      const lbl = document.createElement("div");
      lbl.className = "shortcut-row-label";
      lbl.textContent = item.label;
      const desc = document.createElement("div");
      desc.className = "shortcut-row-desc";
      desc.textContent = item.desc;
      info.appendChild(lbl);
      info.appendChild(desc);

      const controls = document.createElement("div");
      controls.className = "shortcut-row-controls";
      const val = currentActionShortcuts[item.key] || "";
      const isRec = recordingShortcutField === item.key;

      const keyBtn = document.createElement("button");
      keyBtn.type = "button";
      keyBtn.className = `shortcut-key-btn${isRec ? " is-recording" : !val ? " is-disabled" : ""}`;
      keyBtn.setAttribute("data-shortcut-key-btn", item.key);
      keyBtn.title = isRec
        ? "Tekan tombol keyboard untuk menyimpan (klik lagi untuk batal)"
        : "Klik lalu tekan tombol keyboard untuk mengubah shortcut";
      keyBtn.textContent = isRec ? "Tekan..." : formatShortcutKeyLabel(val);
      keyBtn.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (recordingShortcutField === item.key) {
          recordingShortcutField = null;
          showShortcutHint("");
        } else {
          recordingShortcutField = item.key;
          showShortcutHint(`Tekan tombol keyboard untuk "${item.label}"...`, "info", 0);
        }
        renderActionShortcutSettings();
      });

      const clearBtn = document.createElement("button");
      clearBtn.type = "button";
      clearBtn.className = "shortcut-clear-btn";
      clearBtn.setAttribute("data-shortcut-clear-btn", item.key);
      clearBtn.title = `Nonaktifkan shortcut ${item.label}`;
      clearBtn.textContent = "×";
      clearBtn.disabled = !val;
      clearBtn.addEventListener("click", async (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        recordingShortcutField = null;
        await persistActionShortcuts({ ...currentActionShortcuts, [item.key]: "" });
        renderActionShortcutSettings();
        showShortcutHint(`Shortcut "${item.label}" dinonaktifkan.`, "info");
      });

      controls.appendChild(keyBtn);
      controls.appendChild(clearBtn);
      row.appendChild(info);
      row.appendChild(controls);
      listEl.appendChild(row);
    }
  }

  function handleShortcutRecordKeydown(ev) {
    if (!recordingShortcutField) return;
    const rawKey = ev?.key !== undefined && ev?.key !== "" ? ev.key : (ev?.code === "Space" ? " " : "");
    const norm = normalizeShortcutKey(rawKey);
    if (!norm || IGNORED_RECORD_KEYS.has(norm)) return;
    ev.preventDefault?.();
    ev.stopPropagation?.();
    if (ev.ctrlKey || ev.metaKey || ev.altKey) {
      showShortcutHint("Gunakan tombol tanpa Ctrl/Alt/Meta.", "warn");
      return;
    }
    const targetField = recordingShortcutField;
    const targetItem = ACTION_SHORTCUT_ITEMS.find((it) => it.key === targetField);
    const conflict = findShortcutConflict(targetField, norm);
    if (conflict) {
      showShortcutHint(
        `Tombol "${formatShortcutKeyLabel(norm)}" sudah dipakai untuk "${conflict.label}". Pilih tombol lain.`,
        "warn",
        4500
      );
      return;
    }
    recordingShortcutField = null;
    void persistActionShortcuts({ ...currentActionShortcuts, [targetField]: norm }).then(() => {
      renderActionShortcutSettings();
      showShortcutHint(
        `✓ "${targetItem?.label || targetField}" diatur ke ${formatShortcutKeyLabel(norm)}.`,
        "ok"
      );
    });
  }

  function initActionShortcutSettings(savedRaw) {
    currentActionShortcuts = sanitizeActionShortcuts(savedRaw);
    renderActionShortcutSettings();
    if (shortcutSettingsBound) return;
    shortcutSettingsBound = true;
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("keydown", handleShortcutRecordKeydown, true);
      document.addEventListener("click", (ev) => {
        if (!recordingShortcutField) return;
        const t = ev?.target;
        if (t?.closest?.("[data-shortcut-key-btn]")) return;
        recordingShortcutField = null;
        showShortcutHint("");
        renderActionShortcutSettings();
      });
    }
    if ($("btnResetShortcuts")) {
      $("btnResetShortcuts").addEventListener("click", async () => {
        recordingShortcutField = null;
        await persistActionShortcuts({ ...ACTION_SHORTCUT_DEFAULTS });
        renderActionShortcutSettings();
        showShortcutHint("✓ Semua shortcut dikembalikan ke default.", "ok");
      });
    }
  }
  if ($("chkSkipClosedApplicant")) {
    $("chkSkipClosedApplicant").addEventListener("change", () => {
      skipClosedApplicantEnabled = Boolean($("chkSkipClosedApplicant").checked);
      chrome.storage?.local?.set?.({ skipClosedApplicant: skipClosedApplicantEnabled });
      if (!skipClosedApplicantEnabled) {
        pendingClosedApplicant = null;
        try {
          chrome.storage?.local?.remove?.("verdokPendingDetailClose");
        } catch {
          // ignore
        }
      }
    });
  }
  if ($("btnResetClosedSkipped")) {
    $("btnResetClosedSkipped").addEventListener("click", () => {
      clearAllClosedSkippedApplicants();
      showToast("Daftar pelamar di-Close dibersihkan!");
    });
  }
  if ($("chkAutoNotifSound")) {
    $("chkAutoNotifSound").addEventListener("change", () => {
      autoNotifSoundEnabled = Boolean($("chkAutoNotifSound").checked);
      chrome.storage?.local?.set?.({ autoNotifSound: autoNotifSoundEnabled });
      if (autoNotifSoundEnabled) {
        unlockNotifAudio();
      }
    });
  }
  if ($("btnTestNotifSound")) {
    $("btnTestNotifSound").addEventListener("click", () => {
      unlockNotifAudio();
      const kind = isS1TmsHuntActive()
        ? "tms_found"
        : isS1MsHuntActive()
          ? "ms_found"
          : "found";
      playNotifSound(kind, "manual_test");
    });
  }
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("pointerdown", unlockNotifAudio, { passive: true });
    document.addEventListener("keydown", unlockNotifAudio, { passive: true });
  }
  if ($("chkAutoSltaMultiTab")) {
    $("chkAutoSltaMultiTab").addEventListener("change", () => {
      autoSltaMultiTabEnabled = Boolean($("chkAutoSltaMultiTab").checked);
      chrome.storage?.local?.set?.({ autoSltaMultiTab: autoSltaMultiTabEnabled });
      updateAutoSltaUi();
    });
  }
  if ($("chkAutoRapidBurst")) {
    $("chkAutoRapidBurst").addEventListener("change", () => {
      autoRapidBurstEnabled = Boolean($("chkAutoRapidBurst").checked);
      chrome.storage?.local?.set?.({ autoRapidBurst: autoRapidBurstEnabled });
    });
  }
  if ($("chkAutoApiDirect")) {
    $("chkAutoApiDirect").addEventListener("change", () => {
      autoApiDirectEnabled = Boolean($("chkAutoApiDirect").checked);
      if (autoApiDirectEnabled && !autoPickOrderExplicit && autoPickOrder === "top") {
        autoPickOrder = "random";
        if ($("inAutoPickOrder")) $("inAutoPickOrder").value = autoPickOrder;
      }
      chrome.storage?.local?.set?.({ autoApiDirect: autoApiDirectEnabled });
      if (
        autoApiDirectEnabled &&
        autoSltaEnabled &&
        isMultiTabSltaActive() &&
        activeRoamTabId === null &&
        tabPool.size < autoSltaStandbyTarget
      ) {
        void triggerStandbySlotFill();
      }
    });
  }
  if ($("inAutoPickOrder")) {
    $("inAutoPickOrder").addEventListener("change", () => {
      autoPickOrderExplicit = true;
      autoPickOrder = normalizeAutoPickOrder($("inAutoPickOrder").value);
      $("inAutoPickOrder").value = autoPickOrder;
      chrome.storage?.local?.set?.({ autoPickOrder });
    });
  }
  if ($("inAutoGenderFilter")) {
    $("inAutoGenderFilter").addEventListener("change", () => {
      autoGenderFilter = normalizeAutoGenderFilter($("inAutoGenderFilter").value);
      $("inAutoGenderFilter").value = autoGenderFilter;
      chrome.storage?.local?.set?.({ autoGenderFilter });
    });
  }
  if ($("inAutoSltaStandbyCount")) {
    $("inAutoSltaStandbyCount").addEventListener("change", () => {
      autoSltaStandbyTarget = clampStandbyTabCount($("inAutoSltaStandbyCount").value);
      $("inAutoSltaStandbyCount").value = String(autoSltaStandbyTarget);
      chrome.storage?.local?.set?.({ autoSltaStandbyCount: autoSltaStandbyTarget });
      syncPreBookCountDropdown({ persistIfClamped: true });
      updateAutoSltaUi();
      if (autoSltaEnabled && isMultiTabSltaActive()) {
        const lockTarget = getEffectiveSltaLockTarget();
        if (activeRoamTabId === null && tabPool.size < autoSltaStandbyTarget) {
          setAutoSltaStatus(
            `⏳ Target dinaikkan (${tabPool.size}/${autoSltaStandbyTarget} tab) — membuka tab standby...`
          );
          void triggerStandbySlotFill();
        } else if (
          activeRoamTabId === null &&
          isPreBookSltaActive() &&
          tabPool.size + preBookQueue.length < lockTarget
        ) {
          void triggerStandbySlotFill();
        } else if (activeRoamTabId === null && tabPool.size >= autoSltaStandbyTarget) {
          setAutoSltaStatus(
            `✅ Pool standby penuh (${tabPool.size}/${autoSltaStandbyTarget} tab) — menunggu OCR & verifikasi manual.`
          );
        }
      }
    });
  }
  if ($("chkAutoSltaPreBook")) {
    $("chkAutoSltaPreBook").addEventListener("change", () => {
      autoSltaPreBookEnabled = Boolean($("chkAutoSltaPreBook").checked);
      chrome.storage?.local?.set?.({ autoSltaPreBook: autoSltaPreBookEnabled });
      syncPreBookCountDropdown({ persistIfClamped: true });
      updateAutoSltaUi();
      if (
        autoSltaPreBookEnabled &&
        autoSltaEnabled &&
        isMultiTabSltaActive() &&
        activeRoamTabId === null &&
        tabPool.size + preBookQueue.length < getEffectiveSltaLockTarget()
      ) {
        void triggerStandbySlotFill();
      }
    });
  }
  if ($("inAutoSltaPreBookCount")) {
    $("inAutoSltaPreBookCount").addEventListener("input", () => {
      const parsed = parseInt(String($("inAutoSltaPreBookCount").value ?? ""), 10);
      const minBook = Math.min(MAX_PREBOOK_TABS, autoSltaStandbyTarget + 1);
      if (Number.isFinite(parsed) && parsed >= minBook && parsed <= MAX_PREBOOK_TABS) {
        updatePreBookSuffixText(parsed);
      }
    });
    $("inAutoSltaPreBookCount").addEventListener("change", () => {
      autoSltaPreBookTarget = clampPreBookCount($("inAutoSltaPreBookCount").value, autoSltaStandbyTarget);
      $("inAutoSltaPreBookCount").value = String(autoSltaPreBookTarget);
      updatePreBookSuffixText(autoSltaPreBookTarget);
      chrome.storage?.local?.set?.({ autoSltaPreBookCount: autoSltaPreBookTarget });
      updateAutoSltaUi();
      if (
        autoSltaEnabled &&
        isPreBookSltaActive() &&
        activeRoamTabId === null &&
        tabPool.size + preBookQueue.length < getEffectiveSltaLockTarget()
      ) {
        void triggerStandbySlotFill();
      }
    });
  }
  if ($("btnBackupPreBook")) {
    $("btnBackupPreBook").addEventListener("click", () => {
      void backupPreBookQueueToLocal();
    });
  }
  if ($("btnRestorePreBook")) {
    $("btnRestorePreBook").addEventListener("click", () => {
      void restorePreBookQueueFromLocal();
    });
  }
  if ($("btnClearPreBookBackup")) {
    $("btnClearPreBookBackup").addEventListener("click", () => {
      void clearPreBookBackupFromLocal();
    });
  }
  if ($("chkS1KoreksiMode")) {
    $("chkS1KoreksiMode").addEventListener("change", () => {
      s1KoreksiModeEnabled = Boolean($("chkS1KoreksiMode").checked);
      const storageUpdate = { s1KoreksiModeEnabled };
      if (s1KoreksiModeEnabled) {
        if (s1TmsHuntEnabled) {
          s1TmsHuntEnabled = false;
          if ($("chkS1TmsHunt")) $("chkS1TmsHunt").checked = false;
          storageUpdate.s1TmsHuntEnabled = false;
        }
        if (s1MsHuntEnabled) {
          s1MsHuntEnabled = false;
          if ($("chkS1MsHunt")) $("chkS1MsHunt").checked = false;
          storageUpdate.s1MsHuntEnabled = false;
        }
      }
      chrome.storage?.local?.set?.(storageUpdate);
      renderS1TmsHuntUi();
    });
  }
  if ($("chkS1TmsHunt")) {
    $("chkS1TmsHunt").addEventListener("change", () => {
      s1TmsHuntEnabled = Boolean($("chkS1TmsHunt").checked);
      const storageUpdate = { s1TmsHuntEnabled };
      if (s1TmsHuntEnabled && s1KoreksiModeEnabled) {
        s1KoreksiModeEnabled = false;
        if ($("chkS1KoreksiMode")) $("chkS1KoreksiMode").checked = false;
        storageUpdate.s1KoreksiModeEnabled = false;
      }
      chrome.storage?.local?.set?.(storageUpdate);
      if (s1TmsHuntEnabled || !s1MsHuntEnabled) {
        clearS1HuntSkipped();
      }
      renderS1TmsHuntUi();
    });
  }
  if ($("chkS1TmsHuntMissingTranskrip")) {
    $("chkS1TmsHuntMissingTranskrip").addEventListener("change", () => {
      s1TmsHuntMissingTranskrip = Boolean($("chkS1TmsHuntMissingTranskrip").checked);
      chrome.storage?.local?.set?.({ s1TmsHuntMissingTranskrip });
    });
  }
  if ($("chkS1TmsHunt1Page")) {
    $("chkS1TmsHunt1Page").addEventListener("change", () => {
      s1TmsHunt1Page = Boolean($("chkS1TmsHunt1Page").checked);
      chrome.storage?.local?.set?.({ s1TmsHunt1Page });
    });
  }
  if ($("chkS1TmsHuntBiodata")) {
    $("chkS1TmsHuntBiodata").addEventListener("change", () => {
      s1TmsHuntBiodata = Boolean($("chkS1TmsHuntBiodata").checked);
      chrome.storage?.local?.set?.({ s1TmsHuntBiodata });
    });
  }
  if ($("chkS1TmsHuntLamaran")) {
    $("chkS1TmsHuntLamaran").addEventListener("change", () => {
      s1TmsHuntLamaran = Boolean($("chkS1TmsHuntLamaran").checked);
      chrome.storage?.local?.set?.({ s1TmsHuntLamaran });
      clearS1HuntSkipped();
      renderS1TmsHuntUi();
    });
  }
  if ($("chkS1MsHunt")) {
    $("chkS1MsHunt").addEventListener("change", () => {
      s1MsHuntEnabled = Boolean($("chkS1MsHunt").checked);
      const storageUpdate = { s1MsHuntEnabled };
      if (s1MsHuntEnabled && s1KoreksiModeEnabled) {
        s1KoreksiModeEnabled = false;
        if ($("chkS1KoreksiMode")) $("chkS1KoreksiMode").checked = false;
        storageUpdate.s1KoreksiModeEnabled = false;
      }
      chrome.storage?.local?.set?.(storageUpdate);
      if (s1MsHuntEnabled || !s1TmsHuntEnabled) {
        clearS1HuntSkipped();
      }
      renderS1TmsHuntUi();
    });
  }
  if ($("chkS1MsHuntStrictProdiIpk")) {
    $("chkS1MsHuntStrictProdiIpk").addEventListener("change", () => {
      s1MsHuntStrictProdiIpk = Boolean($("chkS1MsHuntStrictProdiIpk").checked);
      chrome.storage?.local?.set?.({ s1MsHuntStrictProdiIpk });
      if (!s1MsHuntStrictProdiIpk && isS1MsHuntActive()) {
        clearS1HuntSkipped();
        renderS1TmsHuntUi();
      }
    });
  }
  if ($("chkS1MsHuntStrictLamaran")) {
    $("chkS1MsHuntStrictLamaran").addEventListener("change", () => {
      s1MsHuntStrictLamaran = Boolean($("chkS1MsHuntStrictLamaran").checked);
      chrome.storage?.local?.set?.({ s1MsHuntStrictLamaran });
      if (!s1MsHuntStrictLamaran && isS1MsHuntActive()) {
        clearS1HuntSkipped();
        renderS1TmsHuntUi();
      }
    });
  }

  $("btnFilterSlta").addEventListener("click", async () => {
    const btn = $("btnFilterSlta");
    const st = $("filterStatus");
    const isS1 = autoMode === "s1";
    const filterMsg = isS1
      ? { type: "APPLY_S1_UMUM_FILTER", targetJabatan: autoS1Jabatan }
      : { type: "APPLY_SLTA_UMUM_FILTER" };
    btn.disabled = true;
    st.textContent = isS1
      ? `Menerapkan filter Status: BELUM_VERIFIKASI, Jabatan: ${getActiveS1TargetLabel()} & Formasi: UMUM...`
      : "Menerapkan filter Status: BELUM_VERIFIKASI, Jabatan: PENGADMINISTRASI PERKANTORAN & Formasi: UMUM...";
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) throw new Error("Tab aktif tidak ditemukan.");
      let resp;
      try {
        resp = await chrome.tabs.sendMessage(tab.id, filterMsg);
      } catch {
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] });
        resp = await chrome.tabs.sendMessage(tab.id, filterMsg);
      }
      if (resp?.ok) {
        st.textContent = resp.message || "Filter diterapkan!";
        showToast(isS1 ? "Filter S-1 Umum diterapkan!" : "Filter SLTA Umum diterapkan!");
      } else {
        st.textContent = resp?.error || resp?.message || "Gagal menerapkan filter.";
      }
    } catch (err) {
      st.textContent = `Gagal: ${err.message}`;
    } finally {
      btn.disabled = false;
    }
  });

  // Auto-Relogin SSO MyASN Panel (Opt-in)
  initSsoReloginPanel();

  // Self-update button (topbar)
  initUpdatePanel();

  // TMS templates
  initTmsChips();
  $("tmsSearch").addEventListener("input", renderTmsTemplates);
  renderTmsTemplates();

  runVerification();
  checkOcrHealth();
  refreshExcelStatus();
  setInterval(checkOcrHealth, 10000);
}

function initUpdatePanel() {
  const btnCheck = $("btnCheckUpdate");
  const statusBadge = $("updateStatusBadge");
  const lastCheckedEl = $("updateLastChecked");
  const banner = $("updateBanner");
  const titleEl = $("updateBannerTitle");
  const bodyEl = $("updateBannerBody");
  const commitsEl = $("updateBannerCommits");
  const actionsEl = $("updateBannerActions");
  const btnApply = $("btnApplyUpdate");
  const btnReload = $("btnReloadExtension");
  const btnClose = $("btnCloseUpdateBanner");

  if (!btnCheck || !banner || !titleEl || !bodyEl) return;

  const AUTO_CHECK_INTERVAL_MS = 5 * 60 * 1000;
  const AUTO_CHECK_GRACE_MS = 15 * 1000;
  const AUTO_CHECK_KEY = "lastAutoUpdateCheckAt";
  const UPDATE_STATUS_KEY = "lastUpdateCheckResult";
  let busy = false;
  let autoCheckRunning = false;
  let hasLiveStatus = false;
  let checkSeq = 0;
  let lastRemoteCommit = "";
  let dismissedRemoteCommit = "";
  let lastKnownStatus = null;

  const formatClock = (ts) => {
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return "";
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  };

  const setUpdatePill = (state, text, { title = "", checkedAt = 0, fromCache = false } = {}) => {
    if (!fromCache) hasLiveStatus = true;
    if (statusBadge) {
      statusBadge.classList.remove("is-idle", "is-checking", "is-ok", "is-available", "is-warn", "is-offline", "is-error");
      statusBadge.classList.add(`is-${state}`);
      statusBadge.textContent = text;
      if (title) statusBadge.title = title;
    }
    btnCheck.classList.toggle("has-update", state === "available");
    if (lastCheckedEl && checkedAt > 0) {
      const clock = formatClock(checkedAt);
      if (clock) {
        lastCheckedEl.textContent = `Cek ${clock}`;
        lastCheckedEl.title = `Terakhir dicek pukul ${clock} • Otomatis cek tiap 5 menit`;
      }
    }
  };

  const persistStatus = (summary) => {
    lastKnownStatus = summary;
    try {
      chrome.storage?.local?.set?.({
        [AUTO_CHECK_KEY]: summary.checkedAt,
        [UPDATE_STATUS_KEY]: summary,
      });
    } catch {
      // ignore storage errors
    }
  };

  const applySummaryToPill = (summary, { fromCache = false } = {}) => {
    if (!summary || !summary.state) return;
    const verParts = [summary.mode, summary.branch, summary.localCommit].filter(Boolean).join(" • ");
    const clock = summary.checkedAt ? formatClock(summary.checkedAt) : "";
    const meta = [verParts ? `(${verParts})` : "", clock ? `• Dicek ${clock}` : ""].filter(Boolean).join(" ");

    if (summary.state === "available") {
      const count = Number(summary.behindCount || 0);
      const label = count > 0 ? `⬆ Update tersedia (${count})` : "⬆ Update tersedia";
      setUpdatePill("available", label, {
        title: `Update tersedia ${meta}. Klik '↻ Update' untuk melihat detail.`,
        checkedAt: summary.checkedAt,
        fromCache,
      });
      return;
    }
    if (summary.state === "ok") {
      setUpdatePill("ok", "✓ Up to date", {
        title: `Sudah versi terbaru ${meta}`.trim(),
        checkedAt: summary.checkedAt,
        fromCache,
      });
      return;
    }
    if (summary.state === "warn") {
      setUpdatePill("warn", "⚠ Perlu cek manual", {
        title: `Riwayat lokal berbeda ${meta}`.trim(),
        checkedAt: summary.checkedAt,
        fromCache,
      });
    }
  };

  const setBanner = ({ tone = "info", title = "", body = "", commits = [], showApply = false, showReload = false } = {}) => {
    banner.classList.remove("hidden", "is-available", "is-ok", "is-error");
    if (tone === "available") banner.classList.add("is-available");
    else if (tone === "ok") banner.classList.add("is-ok");
    else if (tone === "error") banner.classList.add("is-error");

    titleEl.textContent = title;
    bodyEl.textContent = body;

    if (commitsEl) {
      commitsEl.innerHTML = "";
      if (Array.isArray(commits) && commits.length > 0) {
        commits.slice(0, 8).forEach((line) => {
          const li = document.createElement("li");
          li.textContent = String(line || "");
          commitsEl.appendChild(li);
        });
        commitsEl.classList.remove("hidden");
      } else {
        commitsEl.classList.add("hidden");
      }
    }

    if (btnApply) btnApply.classList.toggle("hidden", !showApply);
    if (btnReload) btnReload.classList.toggle("hidden", !showReload);
    if (actionsEl) actionsEl.classList.toggle("hidden", !showApply && !showReload);
  };

  const setBusy = (nextBusy, btnLabel = "↻ Update") => {
    busy = nextBusy;
    btnCheck.disabled = nextBusy;
    btnCheck.textContent = btnLabel;
    if (btnApply) btnApply.disabled = nextBusy;
  };

  const renderCheckResult = (data, { silent = false, checkedAt = Date.now() } = {}) => {
    const modeLabel = String(data.mode || "").toUpperCase();
    const branch = data.branch || "main";
    const localCommit = String(data.local_commit || "").trim();
    const remoteCommit = String(data.remote_commit || "").trim();
    const behindCount = Number(data.behind_count || 0) || (Array.isArray(data.commits) ? data.commits.length : 0);

    if (data.diverged) {
      lastRemoteCommit = remoteCommit || "diverged";
      const summary = { state: "warn", mode: modeLabel, branch, localCommit, remoteCommit, behindCount, checkedAt };
      persistStatus(summary);
      applySummaryToPill(summary);
      if (!silent || dismissedRemoteCommit !== lastRemoteCommit) {
        setBanner({
          tone: "error",
          title: `Perlu sinkron manual (${modeLabel} • ${branch})`,
          body: data.message || "Riwayat Git lokal berbeda dari GitHub.",
          commits: data.commits || [],
          showApply: false,
        });
      }
      return;
    }

    if (data.update_available) {
      lastRemoteCommit = remoteCommit || String((data.commits || [])[0] || "available");
      const summary = { state: "available", mode: modeLabel, branch, localCommit, remoteCommit, behindCount, checkedAt };
      persistStatus(summary);
      applySummaryToPill(summary);
      if (!silent || dismissedRemoteCommit !== lastRemoteCommit) {
        const hasDirty = Array.isArray(data.dirty_files) && data.dirty_files.length > 0;
        const extra = hasDirty
          ? ` ⚠️ Ada perubahan lokal di: ${data.dirty_files.slice(0, 3).join(", ")}.`
          : "";
        setBanner({
          tone: "available",
          title: `Update tersedia (${modeLabel} • ${branch})`,
          body: `${data.message || "Versi baru tersedia di GitHub."}${extra}`,
          commits: data.commits || [],
          showApply: true,
        });
      }
      return;
    }

    lastRemoteCommit = "";
    dismissedRemoteCommit = "";
    const summary = { state: "ok", mode: modeLabel, branch, localCommit, remoteCommit, behindCount: 0, checkedAt };
    persistStatus(summary);
    applySummaryToPill(summary);
    if (!silent) {
      setBanner({
        tone: "ok",
        title: `Sudah terbaru (${modeLabel} • ${branch})`,
        body: data.message || "Tidak ada pembaruan baru.",
      });
    }
  };

  const handleCheckUpdate = async () => {
    if (busy) return;
    const mySeq = ++checkSeq;
    dismissedRemoteCommit = "";
    setBusy(true, "⏳ Cek...");
    setUpdatePill("checking", "Mengecek...", { title: "Memeriksa pembaruan terbaru dari GitHub..." });
    setBanner({
      tone: "info",
      title: "Memeriksa update...",
      body: "Menghubungi GitHub lewat Local OCR Server...",
    });

    try {
      const online = await checkOcrHealth(true);
      if (mySeq !== checkSeq) return;
      if (!online) {
        setUpdatePill("offline", "Server offline", { title: "Local OCR Server belum berjalan." });
        setBanner({
          tone: "error",
          title: "Local OCR Server Offline",
          body: "Jalankan start.bat / ./start.sh agar tombol Update bisa bekerja, atau double-click update.bat / jalankan ./update.sh langsung.",
        });
        return;
      }

      const resp = await fetch(`${OCR_SERVER}/update/status`, {
        signal: AbortSignal.timeout(20000),
      });
      if (mySeq !== checkSeq) return;
      if (resp.status === 404) {
        setUpdatePill("error", "⚠ Restart server", { title: "OCR server belum memiliki endpoint /update." });
        setBanner({
          tone: "error",
          title: "Server perlu di-restart",
          body: "OCR server yang sedang jalan belum memiliki endpoint /update. Restart start.bat / ./start.sh atau jalankan update.bat / ./update.sh.",
        });
        return;
      }
      const data = await resp.json().catch(() => ({}));
      if (mySeq !== checkSeq) return;
      if (!resp.ok || !data.ok) {
        setUpdatePill("error", "⚠ Gagal cek", { title: data.error || data.detail || `HTTP ${resp.status}` });
        setBanner({
          tone: "error",
          title: "Gagal memeriksa update",
          body: data.error || data.detail || `HTTP ${resp.status}`,
        });
        return;
      }

      renderCheckResult(data, { silent: false, checkedAt: Date.now() });
    } catch (err) {
      if (mySeq !== checkSeq) return;
      setUpdatePill("error", "⚠ Gagal cek", { title: err?.message || "Tidak dapat menghubungi server lokal / GitHub." });
      setBanner({
        tone: "error",
        title: "Gagal memeriksa update",
        body: err?.message || "Tidak dapat menghubungi server lokal / GitHub.",
      });
    } finally {
      setBusy(false, "↻ Update");
    }
  };

  const runAutoCheckIfDue = async ({ force = false } = {}) => {
    if (busy || autoCheckRunning) return;
    if (!lastOcrOnline) {
      setUpdatePill("offline", "Server offline", { title: "Local OCR Server offline. Akan otomatis cek saat server online." });
      return;
    }
    const mySeq = ++checkSeq;
    autoCheckRunning = true;
    try {
      const saved = await chrome.storage?.local?.get?.([AUTO_CHECK_KEY, UPDATE_STATUS_KEY]).catch(() => ({}));
      if (mySeq !== checkSeq || busy) return;
      const lastAt = Number(saved?.[AUTO_CHECK_KEY] || 0);
      const savedSummary = saved?.[UPDATE_STATUS_KEY];
      if (!force && lastAt > 0 && Date.now() - lastAt < AUTO_CHECK_INTERVAL_MS - AUTO_CHECK_GRACE_MS) {
        if (savedSummary && savedSummary.state) {
          lastKnownStatus = savedSummary;
          applySummaryToPill(savedSummary, { fromCache: true });
        }
        return;
      }

      setUpdatePill("checking", "Mengecek...", { title: "Cek otomatis pembaruan dari GitHub..." });
      const resp = await fetch(`${OCR_SERVER}/update/status`, {
        signal: AbortSignal.timeout(15000),
      });
      if (mySeq !== checkSeq || busy) return;
      if (!resp.ok) {
        if (lastKnownStatus) applySummaryToPill(lastKnownStatus);
        else setUpdatePill("error", "⚠ Gagal cek", { title: `HTTP ${resp.status}` });
        return;
      }
      const data = await resp.json().catch(() => ({}));
      if (mySeq !== checkSeq || busy) return;
      if (!data?.ok) {
        if (lastKnownStatus) applySummaryToPill(lastKnownStatus);
        else setUpdatePill("error", "⚠ Gagal cek", { title: data?.error || data?.detail || "Respons tidak valid" });
        return;
      }

      renderCheckResult(data, { silent: true, checkedAt: Date.now() });
    } catch {
      if (mySeq !== checkSeq || busy) return;
      if (lastKnownStatus) applySummaryToPill(lastKnownStatus);
      else setUpdatePill("error", "⚠ Gagal cek", { title: "Tidak dapat menghubungi server lokal / GitHub." });
    } finally {
      autoCheckRunning = false;
    }
  };

  autoCheckUpdateHook = () => runAutoCheckIfDue({ force: false });
  onUpdateServerOfflineHook = () => {
    if (!busy && !autoCheckRunning) {
      setUpdatePill("offline", "Server offline", { title: "Local OCR Server offline. Akan otomatis cek saat server online." });
    }
  };

  // Restore cached badge immediately on panel open (without overwriting live state)
  Promise.resolve(chrome.storage?.local?.get?.([UPDATE_STATUS_KEY]))
    .then((saved) => {
      const savedSummary = saved?.[UPDATE_STATUS_KEY];
      if (savedSummary && savedSummary.state && !lastKnownStatus && !hasLiveStatus) {
        lastKnownStatus = savedSummary;
        applySummaryToPill(savedSummary, { fromCache: true });
      }
    })
    .catch(() => {});

  // Re-check periodically every 5 minutes while the sidepanel stays open
  setInterval(() => {
    void runAutoCheckIfDue({ force: false });
  }, AUTO_CHECK_INTERVAL_MS);

  const handleApplyUpdate = async () => {
    if (busy) return;
    setBusy(true, "⏳ Update...");
    setUpdatePill("checking", "Mengupdate...", { title: "Sedang mengunduh dan menerapkan update..." });
    if (btnApply) btnApply.textContent = "⏳ Menarik update...";
    setBanner({
      tone: "info",
      title: "Menerapkan update...",
      body: "Sedang mengunduh file terbaru dari GitHub. Jangan tutup jendela ini.",
      showApply: true,
    });

    try {
      const resp = await fetch(`${OCR_SERVER}/update/apply`, {
        method: "POST",
        signal: AbortSignal.timeout(360000),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.ok) {
        setUpdatePill("error", "⚠ Update gagal", { title: data.error || data.detail || `HTTP ${resp.status}` });
        setBanner({
          tone: "error",
          title: "Update gagal",
          body: data.error || data.detail || `HTTP ${resp.status}`,
        });
        return;
      }

      lastRemoteCommit = "";
      dismissedRemoteCommit = "";
      const summary = {
        state: "ok",
        mode: String(data.mode || lastKnownStatus?.mode || "").toUpperCase(),
        branch: data.branch || lastKnownStatus?.branch || "main",
        localCommit: String(data.after_commit || lastKnownStatus?.localCommit || "").trim(),
        remoteCommit: String(data.after_commit || "").trim(),
        behindCount: 0,
        checkedAt: Date.now(),
      };
      persistStatus(summary);
      applySummaryToPill(summary);

      const notes = [data.message || "Update selesai."];
      if (Array.isArray(data.preserved_files) && data.preserved_files.length > 0) {
        notes.push(`Pengaturan dipertahankan: ${data.preserved_files.join(", ")}.`);
      }
      if (data.deps_synced) {
        notes.push("Dependency Python disinkronkan (uv sync).");
      } else if (data.deps_error) {
        notes.push(`Peringatan dependency: ${data.deps_error}`);
      }
      if (data.server_changed) {
        notes.push("Restart OCR server (start.bat / ./start.sh) agar kode server terbaru aktif.");
      }
      if (data.extension_changed) {
        notes.push("Klik 'Reload Extension' di bawah agar kode extension terbaru aktif.");
      }

      setBanner({
        tone: "ok",
        title: data.updated ? "Update berhasil! 🎉" : "Sudah versi terbaru",
        body: notes.join(" "),
        commits: data.commits || [],
        showReload: Boolean(data.updated && data.extension_changed),
      });
      showToast(data.updated ? "Update selesai!" : "Sudah versi terbaru!");
    } catch (err) {
      setUpdatePill("error", "⚠ Update gagal", { title: err?.message || "Koneksi terputus saat menarik update." });
      setBanner({
        tone: "error",
        title: "Update gagal",
        body: err?.message || "Koneksi terputus saat menarik update.",
      });
    } finally {
      if (btnApply) btnApply.textContent = "⬇ Update Sekarang";
      setBusy(false, "↻ Update");
    }
  };

  btnCheck.addEventListener("click", () => void handleCheckUpdate());
  if (btnApply) btnApply.addEventListener("click", () => void handleApplyUpdate());
  if (btnReload) {
    btnReload.addEventListener("click", () => {
      try {
        chrome.runtime?.reload?.();
      } catch {
        showToast("Buka chrome://extensions lalu klik Reload.");
      }
    });
  }
  if (btnClose) {
    btnClose.addEventListener("click", () => {
      if (lastRemoteCommit) dismissedRemoteCommit = lastRemoteCommit;
      banner.classList.add("hidden");
    });
  }
}

function initSsoReloginPanel() {
  const card = $("ssoReloginCard");
  if (!card) return;

  const badgeEl = $("ssoReloginBadge");
  const statusEl = $("ssoReloginStatus");
  const chkEnabled = $("chkSsoReloginEnabled");
  const inUser = $("inSsoUsername");
  const inPass = $("inSsoPassword");
  const inTotp = $("inSsoTotpSecret");
  const btnUploadQr = $("btnSsoUploadQr");
  const inQrFile = $("inSsoQrFile");
  const otpBox = $("ssoOtpPreviewBox");
  const otpCodeEl = $("ssoOtpPreviewCode");
  const otpTimerEl = $("ssoOtpPreviewTimer");
  const btnCopyOtp = $("btnSsoCopyOtp");
  const chkOn502 = $("chkSsoOn502");
  const chkReturnList = $("chkSsoReturnList");
  const chkSessionOnly = $("chkSsoSessionOnly");
  const btnSave = $("btnSsoSave");
  const btnTriggerNow = $("btnSsoTriggerNow");
  const btnResetBlock = $("btnSsoResetBlock");
  const btnClear = $("btnSsoClear");

  let ssoState = null;
  let lastRawOtpCode = "";
  let otpIntervalId = null;

  function sendBgMessage(payload) {
    return new Promise((resolve) => {
      if (!chrome?.runtime?.sendMessage) {
        resolve(null);
        return;
      }
      try {
        chrome.runtime.sendMessage(payload, (resp) => {
          if (chrome.runtime.lastError) {
            resolve(null);
            return;
          }
          resolve(resp || null);
        });
      } catch {
        resolve(null);
      }
    });
  }

  function formatOtpDisplay(code) {
    const clean = String(code || "").trim();
    if (clean.length === 6) return `${clean.slice(0, 3)} ${clean.slice(3)}`;
    return clean || "------";
  }

  function setStatus(text, isError = false) {
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.style.color = isError ? "#b91c1c" : "";
  }

  function renderSsoState(state, { populateInputs = false } = {}) {
    if (!state || !state.ok) return;
    ssoState = state;
    const cfg = state.config || {};
    const sum = state.credsSummary || {};
    const rt = state.runtime || {};

    if (chkEnabled) chkEnabled.checked = Boolean(cfg.enabled);
    if (chkOn502) chkOn502.checked = cfg.autoReloginOn502 !== false;
    if (chkReturnList) chkReturnList.checked = cfg.autoReturnToList !== false;
    if (chkSessionOnly) chkSessionOnly.checked = cfg.storageMode === "session";

    if (populateInputs && inUser && !inUser.value) {
      inUser.value = sum.username || "";
    }
    if (inPass) {
      inPass.placeholder = sum.hasPassword
        ? "•••••••• (tersimpan — kosongkan jika tetap)"
        : "Password MyASN";
    }
    if (inTotp) {
      const metaLabel = sum.totpMeta?.account || sum.totpMeta?.issuer || "";
      inTotp.placeholder = sum.hasTotpSecret
        ? `Tersimpan${metaLabel ? ` (${metaLabel})` : ""} — kosongkan jika tetap`
        : "otpauth://totp/... atau JBSWY3DP...";
    }

    if (badgeEl) {
      badgeEl.classList.remove("sso-badge-off", "sso-badge-ready", "sso-badge-active", "sso-badge-blocked");
      if (rt.blockedReason) {
        badgeEl.textContent = "⛔ Dijeda";
        badgeEl.classList.add("sso-badge-blocked");
      } else if (rt.active) {
        badgeEl.textContent = "🔄 Login...";
        badgeEl.classList.add("sso-badge-active");
      } else if (cfg.enabled && sum.complete) {
        badgeEl.textContent = cfg.storageMode === "session" ? "Aktif (Sesi)" : "Aktif";
        badgeEl.classList.add("sso-badge-ready");
      } else if (cfg.enabled && !sum.complete) {
        badgeEl.textContent = "Data Kurang";
        badgeEl.classList.add("sso-badge-blocked");
      } else {
        badgeEl.textContent = "Nonaktif";
        badgeEl.classList.add("sso-badge-off");
      }
    }

    if (btnResetBlock) {
      btnResetBlock.classList.toggle("hidden", !rt.blockedReason);
    }

    if (rt.blockedReason) {
      const extraParts = [];
      if (rt.blockedKind === "rate_limit" && rt.lastAttemptReason) {
        extraParts.push(`Pemicu terakhir: ${rt.lastAttemptReason}.`);
      }
      if (rt.blockedKind === "rate_limit") {
        extraParts.push("Otomatis lanjut setelah 5 menit.");
      }
      const extraText = extraParts.length > 0 ? ` (${extraParts.join(" ")})` : "";
      setStatus(`⛔ ${rt.blockedReason}${extraText}`, true);
    } else if (rt.lastEvent) {
      setStatus(rt.lastEvent, false);
    } else if (sum.complete) {
      const modeText = cfg.storageMode === "session" ? "hanya sesi ini" : "lokal permanen di PC ini";
      setStatus(`Kredensial & OTP tersimpan (${modeText}). ${cfg.enabled ? "Auto-Relogin aktif." : "Centang Aktifkan untuk menyalakan."}`);
    } else {
      setStatus("100% lokal di browser ini. Isi Username, Password, & QR/Secret OTP lalu klik Simpan.");
    }
  }

  async function refreshOtpPreview() {
    const draftSecret = String(inTotp?.value || "").trim();
    const hasSaved = Boolean(ssoState?.credsSummary?.hasTotpSecret);
    if (!draftSecret && !hasSaved) {
      if (otpBox) otpBox.classList.add("hidden");
      lastRawOtpCode = "";
      return;
    }

    let res = null;
    if (draftSecret && window.VerdokTotp?.generateTotp) {
      res = await window.VerdokTotp.generateTotp(draftSecret);
    } else if (hasSaved) {
      res = await sendBgMessage({ type: "SSO_RELOGIN_GET_PREVIEW_OTP" });
    }

    if (!res || !res.ok) {
      if (draftSecret && res?.error && otpBox) {
        otpBox.classList.remove("hidden");
        if (otpCodeEl) otpCodeEl.textContent = "INVALID";
        if (otpTimerEl) otpTimerEl.textContent = "";
      } else if (otpBox) {
        otpBox.classList.add("hidden");
      }
      lastRawOtpCode = "";
      return;
    }

    lastRawOtpCode = String(res.code || "");
    if (otpBox) otpBox.classList.remove("hidden");
    if (otpCodeEl) otpCodeEl.textContent = formatOtpDisplay(lastRawOtpCode);
    if (otpTimerEl) {
      const rem = Number(res.remainingSec) || 0;
      otpTimerEl.textContent = `${rem} dtk`;
      otpTimerEl.style.color = rem <= 5 ? "#b91c1c" : "#0369a1";
    }
  }

  function ensureOtpTimerRunning() {
    if (otpIntervalId) return;
    otpIntervalId = setInterval(() => {
      if (card.open) {
        void refreshOtpPreview();
      }
    }, 1000);
  }

  async function decodeQrImageFile(file) {
    if (!file) return;
    setStatus("📷 Membaca QR Code OTP secara lokal...");

    let decodedText = "";
    // 1. Try Chrome built-in BarcodeDetector first (100% offline in browser)
    if (typeof window.BarcodeDetector === "function" && typeof createImageBitmap === "function") {
      try {
        const detector = new window.BarcodeDetector({ formats: ["qr_code"] });
        const bitmap = await createImageBitmap(file);
        try {
          const hits = await detector.detect(bitmap);
          const first = Array.isArray(hits) ? hits.find((h) => h?.rawValue) : null;
          if (first?.rawValue) {
            decodedText = String(first.rawValue).trim();
          }
        } finally {
          if (typeof bitmap.close === "function") bitmap.close();
        }
      } catch {
        // Fallback to local OCR server OpenCV QRCodeDetector
      }
    }

    // 2. Fallback to local ocr-server /decode-qr (OpenCV with quiet-zone padding & multi-pass)
    if (!decodedText) {
      try {
        const form = new FormData();
        form.append("file", file, file.name || "qr.png");
        const resp = await fetch(`${OCR_SERVER}/decode-qr`, { method: "POST", body: form });
        const data = await resp.json();
        if (data?.ok && data.text) {
          decodedText = String(data.text).trim();
        } else if (data?.error) {
          setStatus(`⚠️ ${data.error}`, true);
          return;
        }
      } catch {
        setStatus(
          "⚠️ Gagal decode gambar QR (BarcodeDetector tidak membaca & OCR server lokal 127.0.0.1:8765 offline). Jalankan ocr-server atau paste teks otpauth:// / Base32 langsung.",
          true
        );
        return;
      }
    }

    if (!decodedText) {
      setStatus("⚠️ QR Code tidak ditemukan di gambar. Coba crop lebih jelas atau paste secret Base32.", true);
      return;
    }

    const parsed = window.VerdokTotp?.extractTotpParams
      ? window.VerdokTotp.extractTotpParams(decodedText)
      : { ok: true, secret: decodedText };
    if (!parsed.ok) {
      setStatus(`⚠️ QR terbaca tapi bukan OTP TOTP yang valid: ${parsed.error}`, true);
      return;
    }

    if (inTotp) inTotp.value = decodedText;
    const who = parsed.account || parsed.issuer || "";
    setStatus(
      `✅ QR Code OTP terbaca${who ? ` (${who})` : ""}! Cocokkan Preview OTP Live dengan HP lalu klik Simpan.`
    );
    showToast("QR Code OTP berhasil dibaca!");
    await refreshOtpPreview();
  }

  async function saveFromForm({ overrideEnabled } = {}) {
    const username = String(inUser?.value || "").trim();
    const password = String(inPass?.value || "");
    const totpSecret = String(inTotp?.value || "").trim();
    const enabled = typeof overrideEnabled === "boolean" ? overrideEnabled : Boolean(chkEnabled?.checked);
    const storageMode = chkSessionOnly?.checked ? "session" : "local";

    if (totpSecret && window.VerdokTotp?.extractTotpParams) {
      const check = window.VerdokTotp.extractTotpParams(totpSecret);
      if (!check.ok) {
        setStatus(`⚠️ ${check.error}`, true);
        return;
      }
    }

    const resp = await sendBgMessage({
      type: "SSO_RELOGIN_SAVE_CONFIG",
      enabled,
      storageMode,
      autoReloginOn502: Boolean(chkOn502?.checked),
      autoReturnToList: Boolean(chkReturnList?.checked),
      username,
      password,
      totpSecret,
    });
    if (!resp?.ok) {
      setStatus(`⚠️ Gagal menyimpan: ${resp?.error || "error tidak diketahui"}`, true);
      return;
    }
    // Clear plain input fields for password & secret after saving securely in storage
    if (inPass && password) inPass.value = "";
    if (inTotp && totpSecret) inTotp.value = "";
    renderSsoState(resp);
    await refreshOtpPreview();
    showToast("Pengaturan Auto-Relogin tersimpan!");
  }

  // Wire events
  card.addEventListener("toggle", () => {
    if (card.open) {
      void refreshOtpPreview();
      ensureOtpTimerRunning();
    }
  });

  // Support Ctrl+V pasting a QR screenshot directly anywhere inside the Auto-Relogin card
  card.addEventListener("paste", (ev) => {
    const items = ev.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.kind === "file" && /^image\//i.test(item.type || "")) {
        const file = item.getAsFile();
        if (file) {
          ev.preventDefault();
          void decodeQrImageFile(file);
          return;
        }
      }
    }
  });

  if (btnUploadQr && inQrFile) {
    btnUploadQr.addEventListener("click", () => inQrFile.click());
    inQrFile.addEventListener("change", () => {
      const file = inQrFile.files?.[0];
      inQrFile.value = "";
      if (file) void decodeQrImageFile(file);
    });
  }

  if (inTotp) {
    inTotp.addEventListener("input", () => {
      void refreshOtpPreview();
    });
  }

  if (btnCopyOtp) {
    btnCopyOtp.addEventListener("click", async () => {
      if (!lastRawOtpCode) return;
      try {
        await navigator.clipboard.writeText(lastRawOtpCode);
        showToast(`OTP ${lastRawOtpCode} tersalin!`);
      } catch {
        showToast("Gagal menyalin OTP.");
      }
    });
  }

  if (btnSave) {
    btnSave.addEventListener("click", () => void saveFromForm());
  }

  if (chkEnabled) {
    chkEnabled.addEventListener("change", () => {
      void saveFromForm({ overrideEnabled: Boolean(chkEnabled.checked) });
    });
  }

  if (btnTriggerNow) {
    btnTriggerNow.addEventListener("click", async () => {
      // Save any typed edits first if user filled fields without clicking Simpan
      const typedUser = String(inUser?.value || "").trim();
      const savedUser = String(ssoState?.credsSummary?.username || "").trim();
      if (inPass?.value || inTotp?.value || (typedUser && typedUser !== savedUser)) {
        await saveFromForm();
      }
      if (!ssoState?.credsSummary?.complete) {
        setStatus("⚠️ Lengkapi Username, Password, dan QR/Secret OTP lalu klik Simpan terlebih dahulu.", true);
        return;
      }
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const res = await sendBgMessage({ type: "SSO_RELOGIN_TRIGGER_NOW", tabId: tab?.id });
      if (!res?.ok) {
        setStatus(`⚠️ Gagal memulai relogin: ${res?.reason || res?.error || "cek tab aktif"}`, true);
        return;
      }
      setStatus("🔄 Mengarahkan tab aktif ke /auth/login untuk relogin SSO...");
      showToast("Auto-Relogin SSO dimulai!");
    });
  }

  if (btnResetBlock) {
    btnResetBlock.addEventListener("click", async () => {
      const resp = await sendBgMessage({ type: "SSO_RELOGIN_RESET_BLOCK" });
      if (resp?.ok) {
        renderSsoState(resp);
        showToast("Jeda Auto-Relogin di-reset!");
      }
    });
  }

  if (btnClear) {
    btnClear.addEventListener("click", async () => {
      const resp = await sendBgMessage({ type: "SSO_RELOGIN_CLEAR_CREDS" });
      if (inUser) inUser.value = "";
      if (inPass) inPass.value = "";
      if (inTotp) inTotp.value = "";
      if (resp?.ok) {
        renderSsoState(resp);
        await refreshOtpPreview();
        showToast("Kredensial & OTP dihapus!");
      }
    });
  }

  // Listen for live state broadcasts from background.js
  chrome.runtime?.onMessage?.addListener?.((msg) => {
    if (msg?.type === "SSO_RELOGIN_STATE_UPDATED") {
      sendBgMessage({ type: "SSO_RELOGIN_GET_STATE" }).then((state) => {
        if (state?.ok) {
          const prevBlocked = ssoState?.runtime?.blockedReason || "";
          renderSsoState(state);
          if (state.runtime?.blockedReason && state.runtime.blockedReason !== prevBlocked) {
            playNotifSound("tms_found", `sso_blocked_${Date.now()}`);
          }
        }
      });
    }
  });

  // Initial load
  sendBgMessage({ type: "SSO_RELOGIN_GET_STATE" }).then((state) => {
    if (state?.ok) {
      renderSsoState(state, { populateInputs: true });
      void refreshOtpPreview();
    }
  });
}

init();
