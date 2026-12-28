/**
 * Auto Supervisi SETUJU (MS + UMUM) — Portal SSC-ASN BKN 2026
 * Target URL: https://verifikasi-sscasn.bkn.go.id/portal/verification/Supervisor/<rekrutmenId>
 *
 * Cara pakai:
 *   1. Buka tab Supervisor SSC-ASN (sudah login sebagai Supervisor).
 *   2. Tekan F12 -> tab Console.
 *   3. Copy-paste seluruh isi file ini -> Enter.
 *   4. Panel kontrol mengambang akan muncul di pojok kanan bawah:
 *      - Default: DRY RUN aktif (HANYA membaca daftar via /supervisor/filter,
 *        TIDAK mengunci dan TIDAK mengirim SETUJU).
 *      - Jika sudah yakin, matikan centang "DRY RUN", atur Delay / Batas Max,
 *        lalu klik "Mulai".
 *      - Gunakan "Export CSV" kapan saja untuk menyimpan audit log.
 *
 * Endpoint resmi SSC-ASN yang dipakai:
 *   - POST /verifikasi/api/verifikasi/supervisor/filter
 *   - GET  /verifikasi/api/verifikasi/supervisi-take-detail/{id}
 *   - POST /verifikasi/api/verifikasi/supervise  ({ keterangan: null, isApprove: true, pendaftaranId })
 *   - GET  /verifikasi/api/verifikasi/free-supervisi/{id}   (unlock jika skip/batal/error)
 *
 * Pengamanan bawaan:
 *   - Wajib Status: SELESAI - MS (FINISH_MS) & Jenis Formasi: UMUM (1).
 *   - Verifikasi ulang data detail sebelum SETUJU (status LULUS, belum disupervisi,
 *     jenisFormasiApplied === "UMUM", bukan disabilitas kecuali diizinkan).
 *   - Otomatis unlock (free-supervisi) jika pelamar dilewati, dihentikan, atau error.
 *   - Otomatis memperbarui JWT dari header response `x-refresh-token` dan menyimpannya
 *     kembali ke localStorage agar sesi tidak putus tiap 30 menit.
 *   - Audit log tersimpan di memori dan bisa diunduh sebagai CSV.
 */
(() => {
  "use strict";

  const INSTANCE_KEY = "__verdokAutoSupervisi";
  if (window[INSTANCE_KEY]?.destroy) {
    try {
      window[INSTANCE_KEY].destroy();
    } catch {
      // ignore teardown errors
    }
  }

  const API_BASE = "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi";
  const DEFAULT_REKRUTMEN_ID = "2ebb3c23-e7db-11f1-961f-005056b4b9fa";
  const DEFAULT_JENIS_PENGADAAN_ID = "2"; // CPNS
  const REQUIRED_STATUS_FILTER = "FINISH_MS"; // SELESAI - MS
  const REQUIRED_JENIS_FORMASI_ID = "1"; // UMUM

  const PANEL_ID = "verdok-auto-supervisi-panel";
  const LOCK_CONFLICT_RE =
    /sedang\s+(?:di)?supervisi|sedang\s+diverifikasi|dikunci|verifikator\s+lain|supervisor\s+lain|already|conflict/i;
  const ALREADY_DONE_RE =
    /sudah\s+(?:selesai\s+)?disupervisi|telah\s+(?:selesai\s+)?disupervisi|already\s+(?:been\s+)?supervised/i;

  function detectRekrutmenId() {
    const m = (window.location?.pathname || "").match(/\/Supervisor\/([^/?#]+)/i);
    return m?.[1] || DEFAULT_REKRUTMEN_ID;
  }

  const CONFIG = {
    rekrutmenId: detectRekrutmenId(),
    jenisPengadaanId: DEFAULT_JENIS_PENGADAAN_ID,
    byStatusVerifikasi: REQUIRED_STATUS_FILTER,
    byJenisFormasiId: REQUIRED_JENIS_FORMASI_ID,
    usePageJabatanFilter: false, // false = SEMUA jabatan; true = ikuti filter Jabatan halaman
    allowDisabilitas: false, // false = skip & unlock jika jenisFormasiIsDisabilitas === true
    tipeResult: "SHUFFLE", // "SHUFFLE" | "PAGING"
    pageSize: 100,
    delayMs: 300, // jeda antar pelamar (ms)
    filterEmptyDelayMs: 5000, // jeda saat antrean kosong sebelum cek ulang
    lockCooldownMs: 60000, // cooldown ID yang sedang dikunci supervisor lain
    errorCooldownMs: 120000, // cooldown ID yang gagal error biasa
    rateLimitBackoffMs: 15000, // jeda awal saat HTTP 429
    maxConsecutiveErrors: 10, // berhenti otomatis jika error berturut-turut
    maxItems: 0, // 0 = tanpa batas
    dryRun: true, // DEFAULT: simulasi aman (read-only)
  };

  // --- Auth & Token Refresh ---
  function findAuthStorageKey() {
    try {
      const keys = Object.keys(localStorage);
      return keys.find((k) => /auth/i.test(k) && (() => {
        try {
          const v = JSON.parse(localStorage.getItem(k) || "null");
          return Boolean(v && typeof v === "object" && "accessToken" in v);
        } catch {
          return false;
        }
      })()) || null;
    } catch {
      return null;
    }
  }

  const authStorageKey = findAuthStorageKey();
  let currentToken = "";

  function loadToken() {
    if (authStorageKey) {
      try {
        const parsed = JSON.parse(localStorage.getItem(authStorageKey) || "null");
        if (parsed?.accessToken) {
          currentToken = String(parsed.accessToken).trim();
          return currentToken;
        }
      } catch {
        // ignore storage errors
      }
    }
    return currentToken;
  }

  function updateTokenFromResponse(res) {
    try {
      const refreshed = res?.headers?.get?.("x-refresh-token");
      if (!refreshed || !refreshed.trim()) return;
      const next = refreshed.trim();
      if (next === currentToken) return;
      currentToken = next;
      if (authStorageKey) {
        const parsed = JSON.parse(localStorage.getItem(authStorageKey) || "{}");
        parsed.accessToken = next;
        localStorage.setItem(authStorageKey, JSON.stringify(parsed));
      }
    } catch {
      // ignore storage errors
    }
  }

  function getSavedPageJabatan() {
    try {
      const key = `portal_verification_filter_supervisor_${CONFIG.rekrutmenId}`;
      const saved = JSON.parse(localStorage.getItem(key) || "null");
      const jab = saved?.byJabatanId;
      if (jab && typeof jab === "object" && jab.value) {
        return { value: String(jab.value), text: String(jab.text || jab.value) };
      }
    } catch {
      // ignore
    }
    return null;
  }

  // --- Runtime State ---
  const state = {
    running: false,
    stopRequested: false,
    currentlyLockedId: null,
    totalQueue: 0,
    approved: 0,
    dryRunMatched: 0,
    skipped: 0,
    conflicts: 0,
    errors: 0,
    consecutiveErrors: 0,
    lastPage: 1,
    doneIds: new Set(),
    dryRunSeenIds: new Set(),
    cooldownIds: new Map(), // id -> retryAtMs
    auditLog: [], // array of log entries for CSV export
    uiLogs: [], // last 60 lines for UI display
    abortController: null,
    startedAt: null,
  };

  function nowTimeStr() {
    return new Date().toLocaleTimeString("id-ID", { hour12: false });
  }

  function sleep(ms, signal) {
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      if (signal) {
        signal.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true }
        );
      }
    });
  }

  function addLog(level, message, entry = null) {
    const line = `[${nowTimeStr()}] ${message}`;
    state.uiLogs.unshift({ level, line });
    if (state.uiLogs.length > 60) state.uiLogs.length = 60;
    if (entry) {
      state.auditLog.push({
        timestamp: new Date().toISOString(),
        ...entry,
      });
    }
    if (level === "error") console.error("[AutoSupervisi]", line);
    else if (level === "warn") console.warn("[AutoSupervisi]", line);
    else console.log("[AutoSupervisi]", line);
    renderUI();
  }

  function makeHeaders(isJson = true) {
    const token = currentToken || loadToken();
    const h = {
      accept: "application/json, text/plain, */*",
      authorization: `Bearer ${token}`,
    };
    if (isJson) h["content-type"] = "application/json";
    return h;
  }

  async function apiFetch(url, options = {}) {
    const res = await fetch(url, options);
    updateTokenFromResponse(res);
    return res;
  }

  async function parseResponseBody(res) {
    const text = await res.text().catch(() => "");
    let json = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }
    return { text, json };
  }

  // --- API Calls ---
  async function fetchSupervisorList(page, signal) {
    const body = {
      byJenisFormasiId: REQUIRED_JENIS_FORMASI_ID,
      byJenisPengadaanId: CONFIG.jenisPengadaanId,
      rekrutmenId: CONFIG.rekrutmenId,
      byRekrutmenId: CONFIG.rekrutmenId,
      byStatusVerifikasi: REQUIRED_STATUS_FILTER,
      paginatedRequest: {
        tipeResult: CONFIG.tipeResult,
        size: CONFIG.pageSize,
        page,
      },
    };
    if (CONFIG.usePageJabatanFilter) {
      const jab = getSavedPageJabatan();
      if (jab?.value) {
        body.byJabatanId = jab.value;
      }
    }
    const res = await apiFetch(`${API_BASE}/supervisor/filter`, {
      method: "POST",
      headers: makeHeaders(true),
      body: JSON.stringify(body),
      signal,
    });
    const { text, json } = await parseResponseBody(res);
    if (!res.ok) {
      const err = new Error(json?.message || text || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return {
      content: Array.isArray(json?.content) ? json.content : [],
      totalElements: Number(json?.totalElements ?? 0),
      totalPages: Number(json?.totalPages ?? 1),
    };
  }

  async function takeDetailSupervisi(id, signal) {
    const res = await apiFetch(`${API_BASE}/supervisi-take-detail/${encodeURIComponent(id)}`, {
      method: "GET",
      headers: makeHeaders(false),
      signal,
    });
    const { text, json } = await parseResponseBody(res);
    if (!res.ok) {
      const err = new Error(json?.message || text || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return json;
  }

  async function freeSupervisi(id) {
    if (!id) return;
    try {
      await apiFetch(`${API_BASE}/free-supervisi/${encodeURIComponent(id)}`, {
        method: "GET",
        headers: makeHeaders(false),
      });
    } catch (e) {
      console.warn(`[AutoSupervisi] Gagal free-supervisi(${id}):`, e?.message || e);
    }
  }

  async function submitSuperviseApprove(pendaftaranId, signal) {
    const res = await apiFetch(`${API_BASE}/supervise`, {
      method: "POST",
      headers: makeHeaders(true),
      body: JSON.stringify({
        keterangan: null,
        isApprove: true,
        pendaftaranId,
      }),
      signal,
    });
    // Catatan: SSC-ASN sering mengembalikan plain text dengan HTTP 200.
    const { text, json } = await parseResponseBody(res);
    if (res.status !== 200) {
      const err = new Error(json?.message || json?.text || text || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return { status: res.status, text, json };
  }

  // --- Safety Guards ---
  function validateListItem(item) {
    if (!item || !item.id) return { ok: false, reason: "ID kosong" };
    if (item.isSudahSupervisi === true) return { ok: false, reason: "Sudah disupervisi" };
    if (String(item.statusVerifikasi || "").toUpperCase() !== "FINISH") {
      return { ok: false, reason: `statusVerifikasi=${item.statusVerifikasi}` };
    }
    if (String(item.statusLulusVerifikasi || "").toUpperCase() !== "LULUS") {
      return { ok: false, reason: `statusLulusVerifikasi=${item.statusLulusVerifikasi}` };
    }
    return { ok: true };
  }

  function validateDetailPayload(detail) {
    const p = detail?.pendaftaran;
    if (!p || !p.id) return { ok: false, reason: "detail.pendaftaran.id tidak ada" };
    const hv = p.hasilVerifikasi;
    if (!hv) return { ok: false, reason: "detail.pendaftaran.hasilVerifikasi tidak ada" };
    const lulus = String(hv.statusLulusVerifikasi || "").toUpperCase();
    if (lulus !== "LULUS") {
      return { ok: false, reason: `statusLulusVerifikasi detail=${lulus || "-"}` };
    }
    if (hv.isKoreksi !== null && hv.isKoreksi !== undefined) {
      return { ok: false, reason: `Sudah pernah disupervisi (isKoreksi=${hv.isKoreksi})` };
    }
    const jf = String(p.jenisFormasiApplied || "").trim().toUpperCase();
    if (jf !== "UMUM") {
      return { ok: false, reason: `jenisFormasiApplied=${p.jenisFormasiApplied || "-"}` };
    }
    if (!CONFIG.allowDisabilitas && p.jenisFormasiIsDisabilitas === true) {
      return { ok: false, reason: "UMUM - Disabilitas (dilewati)" };
    }
    return {
      ok: true,
      pendaftaranId: p.id,
      verifikator: hv.userVerifikasiNama || "-",
      tglVerifikasi: hv.tglVerifikasi || "-",
      jenisFormasi: p.jenisFormasiApplied || "UMUM",
    };
  }

  function cleanupCooldowns() {
    const now = Date.now();
    for (const [id, until] of state.cooldownIds.entries()) {
      if (until <= now) state.cooldownIds.delete(id);
    }
  }

  function reachedMaxItems() {
    if (CONFIG.maxItems <= 0) return false;
    const doneCount = CONFIG.dryRun ? state.dryRunMatched : state.approved;
    return doneCount >= CONFIG.maxItems;
  }

  // --- Main Loop ---
  async function runLoop() {
    if (state.running) return;
    if (!loadToken()) {
      addLog("error", "Token auth tidak ditemukan di localStorage. Pastikan sudah login SSC-ASN.");
      return;
    }

    state.running = true;
    state.stopRequested = false;
    state.consecutiveErrors = 0;
    state.abortController = new AbortController();
    state.startedAt = state.startedAt || new Date().toISOString();

    const jabInfo = CONFIG.usePageJabatanFilter ? getSavedPageJabatan() : null;
    addLog(
      "info",
      `Mulai (${CONFIG.dryRun ? "DRY RUN - SIMULASI" : "LIVE - SETUJU"}) | Status: FINISH_MS | Formasi: UMUM | Jabatan: ${jabInfo ? jabInfo.text : "SEMUA"} | Delay: ${CONFIG.delayMs}ms | Max: ${CONFIG.maxItems || "∞"}`
    );

    let page = 1;
    let totalPages = 1;
    let backoffMs = CONFIG.rateLimitBackoffMs;

    try {
      while (!state.stopRequested && !reachedMaxItems()) {
        cleanupCooldowns();
        let listRes;
        try {
          listRes = await fetchSupervisorList(page, state.abortController.signal);
          state.totalQueue = listRes.totalElements;
          totalPages = Math.max(1, listRes.totalPages || 1);
          state.lastPage = page;
          state.consecutiveErrors = 0;
          backoffMs = CONFIG.rateLimitBackoffMs;
        } catch (err) {
          if (state.stopRequested || err?.name === "AbortError") break;
          const status = err?.status || 0;
          if (status === 401) {
            addLog("error", "HTTP 401 Unauthorized — sesi/token kadaluarsa. Berhenti.");
            break;
          }
          if (status === 403) {
            addLog("error", "HTTP 403 Forbidden — akses ditolak. Berhenti.");
            break;
          }
          state.errors += 1;
          state.consecutiveErrors += 1;
          if (status === 429) {
            addLog("warn", `HTTP 429 Rate Limit pada filter. Pause ${backoffMs / 1000}s...`);
            await sleep(backoffMs, state.abortController.signal);
            backoffMs = Math.min(backoffMs * 2, 120000);
          } else {
            addLog("error", `Gagal ambil list halaman ${page}: ${err?.message || err}`);
            await sleep(3000, state.abortController.signal);
          }
          if (state.consecutiveErrors >= CONFIG.maxConsecutiveErrors) {
            addLog("error", `Terlalu banyak error berturut-turut (${state.consecutiveErrors}). Berhenti otomatis.`);
            break;
          }
          continue;
        }

        const items = listRes.content;
        if (!items.length) {
          if (page > 1) {
            page = 1;
            continue;
          }
          addLog("info", `Antrean kosong (total: ${state.totalQueue}). Cek ulang dalam ${CONFIG.filterEmptyDelayMs / 1000}s...`);
          await sleep(CONFIG.filterEmptyDelayMs, state.abortController.signal);
          continue;
        }

        const seenSet = CONFIG.dryRun ? state.dryRunSeenIds : state.doneIds;
        const candidates = items.filter(
          (it) => it?.id && !seenSet.has(it.id) && !state.cooldownIds.has(it.id)
        );

        if (!candidates.length) {
          page = page < totalPages ? page + 1 : 1;
          if (page === 1) {
            addLog("info", "Semua item di halaman yang tercek sedang cooldown/selesai. Tunggu 3s...");
            await sleep(3000, state.abortController.signal);
          }
          continue;
        }

        for (const item of candidates) {
          if (state.stopRequested || reachedMaxItems()) break;

          const id = item.id;
          const nama = item.pendaftarId?.nama || "-";
          const nik = item.pendaftarId?.nik || "-";
          const noReg = item.noRegister || "-";
          const formasi = item.formasi || "-";

          const listCheck = validateListItem(item);
          if (!listCheck.ok) {
            state.skipped += 1;
            seenSet.add(id);
            addLog("warn", `SKIP [list] ${nama} (${nik}): ${listCheck.reason}`, {
              id, noRegister: noReg, nik, nama, formasi, verifikator: "", tglVerifikasi: "",
              aksi: "SKIP_LIST", catatan: listCheck.reason,
            });
            continue;
          }

          // Mode simulasi: TIDAK memanggil take-detail ataupun supervise!
          if (CONFIG.dryRun) {
            state.dryRunMatched += 1;
            state.dryRunSeenIds.add(id);
            addLog("info", `[DRY RUN] Akan SETUJU: ${nama} (${nik}) | ${formasi}`, {
              id, noRegister: noReg, nik, nama, formasi, verifikator: "", tglVerifikasi: "",
              aksi: "DRY_RUN_MATCH", catatan: "Sesuai filter FINISH_MS + UMUM",
            });
            if (CONFIG.delayMs > 0) {
              await sleep(Math.min(CONFIG.delayMs, 150), state.abortController.signal);
            }
            continue;
          }

          // Mode LIVE: take-detail -> validasi detail -> supervise -> fallback free-supervisi
          let detail = null;
          let approvedOk = false;
          try {
            detail = await takeDetailSupervisi(id, state.abortController.signal);
            state.currentlyLockedId = id;

            const detailCheck = validateDetailPayload(detail);
            if (!detailCheck.ok) {
              state.skipped += 1;
              state.doneIds.add(id);
              addLog("warn", `SKIP [detail] ${nama} (${nik}): ${detailCheck.reason} (di-unlock)`, {
                id, noRegister: noReg, nik, nama, formasi,
                verifikator: detail?.pendaftaran?.hasilVerifikasi?.userVerifikasiNama || "",
                tglVerifikasi: detail?.pendaftaran?.hasilVerifikasi?.tglVerifikasi || "",
                aksi: "SKIP_DETAIL", catatan: detailCheck.reason,
              });
              continue;
            }

            if (state.stopRequested) break;

            await submitSuperviseApprove(detailCheck.pendaftaranId, state.abortController.signal);
            approvedOk = true;
            state.approved += 1;
            state.doneIds.add(id);
            state.consecutiveErrors = 0;
            backoffMs = CONFIG.rateLimitBackoffMs;
            addLog(
              "ok",
              `SETUJU #${state.approved}: ${nama} (${nik}) | verif: ${detailCheck.verifikator}`,
              {
                id, noRegister: noReg, nik, nama, formasi,
                verifikator: detailCheck.verifikator,
                tglVerifikasi: detailCheck.tglVerifikasi,
                aksi: "SETUJU", catatan: "OK",
              }
            );
          } catch (err) {
            if (state.stopRequested || err?.name === "AbortError") break;
            const status = err?.status || 0;
            const msg = String(err?.message || err || "");

            if (status === 401) {
              addLog("error", "HTTP 401 Unauthorized — sesi/token kadaluarsa. Berhenti.");
              state.stopRequested = true;
              break;
            }
            if (status === 403) {
              addLog("error", "HTTP 403 Forbidden — akses ditolak. Berhenti.");
              state.stopRequested = true;
              break;
            }
            if (ALREADY_DONE_RE.test(msg)) {
              state.skipped += 1;
              state.doneIds.add(id);
              addLog("warn", `SKIP [sudah] ${nama} (${nik}): ${msg}`, {
                id, noRegister: noReg, nik, nama, formasi, verifikator: "", tglVerifikasi: "",
                aksi: "ALREADY_DONE", catatan: msg,
              });
            } else if (status === 409 || LOCK_CONFLICT_RE.test(msg)) {
              state.conflicts += 1;
              state.cooldownIds.set(id, Date.now() + CONFIG.lockCooldownMs);
              addLog("warn", `LOCK ${nama} (${nik}): ${msg}`, {
                id, noRegister: noReg, nik, nama, formasi, verifikator: "", tglVerifikasi: "",
                aksi: "LOCK_CONFLICT", catatan: msg,
              });
            } else if (status === 429) {
              state.errors += 1;
              state.consecutiveErrors += 1;
              state.cooldownIds.set(id, Date.now() + backoffMs);
              addLog("warn", `HTTP 429 Rate Limit pada ${nama}. Pause ${backoffMs / 1000}s...`);
              await sleep(backoffMs, state.abortController.signal);
              backoffMs = Math.min(backoffMs * 2, 120000);
            } else {
              state.errors += 1;
              state.consecutiveErrors += 1;
              state.cooldownIds.set(id, Date.now() + CONFIG.errorCooldownMs);
              addLog("error", `ERROR ${nama} (${nik}): ${msg}`, {
                id, noRegister: noReg, nik, nama, formasi, verifikator: "", tglVerifikasi: "",
                aksi: "ERROR", catatan: msg,
              });
              if (state.consecutiveErrors >= CONFIG.maxConsecutiveErrors) {
                addLog("error", `Terlalu banyak error berturut-turut (${state.consecutiveErrors}). Berhenti otomatis.`);
                state.stopRequested = true;
                break;
              }
            }
          } finally {
            if (state.currentlyLockedId === id) {
              if (!approvedOk) {
                await freeSupervisi(id);
              }
              state.currentlyLockedId = null;
            }
          }

          if (!state.stopRequested && !reachedMaxItems() && CONFIG.delayMs > 0) {
            await sleep(CONFIG.delayMs, state.abortController.signal);
          }
        }

        // Di mode DRY RUN kita maju ke halaman berikutnya supaya tidak mengulang page 1
        if (CONFIG.dryRun) {
          page = page < totalPages ? page + 1 : 1;
        } else {
          // Di mode LIVE, tetap utamakan page 1 karena item yang disetujui keluar dari antrean BELUM
          page = 1;
        }
      }
    } finally {
      if (state.currentlyLockedId) {
        const leftover = state.currentlyLockedId;
        state.currentlyLockedId = null;
        await freeSupervisi(leftover);
      }
      state.running = false;
      state.abortController = null;
      if (reachedMaxItems()) {
        addLog("ok", `Selesai — batas max (${CONFIG.maxItems}) tercapai.`);
      } else {
        addLog("info", "Berhenti.");
      }
      renderUI();
    }
  }

  function stop() {
    if (!state.running) return;
    state.stopRequested = true;
    addLog("warn", "Menghentikan... (sedang menyelesaikan & unlock item aktif)");
    try {
      state.abortController?.abort();
    } catch {
      // ignore
    }
    renderUI();
  }

  function csvEscape(v) {
    const s = String(v ?? "");
    return `"${s.replace(/"/g, '""')}"`;
  }

  function exportCsv() {
    const header = [
      "timestamp", "id", "noRegister", "nik", "nama", "formasi",
      "verifikator", "tglVerifikasi", "aksi", "catatan",
    ];
    const rows = [header.join(",")];
    for (const r of state.auditLog) {
      rows.push(header.map((k) => csvEscape(r[k])).join(","));
    }
    const blob = new Blob([rows.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `audit-supervisi-ms-umum-${new Date().toISOString().replace(/[:.]/g, "-")}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    addLog("info", `Export CSV berhasil (${state.auditLog.length} baris).`);
  }

  // --- Floating UI Panel ---
  let ui = null;

  function buildUI() {
    const old = document.getElementById(PANEL_ID);
    if (old) old.remove();

    const savedJab = getSavedPageJabatan();
    const wrap = document.createElement("div");
    wrap.id = PANEL_ID;
    wrap.style.cssText = [
      "position:fixed",
      "right:16px",
      "bottom:16px",
      "width:390px",
      "max-width:calc(100vw - 32px)",
      "background:#0f172a",
      "color:#e2e8f0",
      "border:1px solid #334155",
      "border-radius:12px",
      "box-shadow:0 12px 32px rgba(0,0,0,0.45)",
      "font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif",
      "font-size:12px",
      "z-index:2147483000",
      "overflow:hidden",
    ].join(";");

    wrap.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;padding:10px 12px;background:#1e293b;border-bottom:1px solid #334155;">
        <div style="font-weight:700;color:#38bdf8;">Auto Supervisi SETUJU (MS + UMUM)</div>
        <button data-act="close" title="Tutup" style="background:none;border:none;color:#94a3b8;font-size:16px;cursor:pointer;line-height:1;">×</button>
      </div>
      <div style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;">
        <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:6px;text-align:center;">
          <div style="background:#1e293b;padding:6px 4px;border-radius:6px;">
            <div style="font-size:10px;color:#94a3b8;">Antrean</div>
            <div data-stat="queue" style="font-weight:700;font-size:13px;color:#f8fafc;">-</div>
          </div>
          <div style="background:#1e293b;padding:6px 4px;border-radius:6px;">
            <div style="font-size:10px;color:#94a3b8;">Setuju</div>
            <div data-stat="approved" style="font-weight:700;font-size:13px;color:#4ade80;">0</div>
          </div>
          <div style="background:#1e293b;padding:6px 4px;border-radius:6px;">
            <div style="font-size:10px;color:#94a3b8;">Skip/Lock</div>
            <div data-stat="skip" style="font-weight:700;font-size:13px;color:#fbbf24;">0</div>
          </div>
          <div style="background:#1e293b;padding:6px 4px;border-radius:6px;">
            <div style="font-size:10px;color:#94a3b8;">Error</div>
            <div data-stat="err" style="font-weight:700;font-size:13px;color:#f87171;">0</div>
          </div>
        </div>
        <div style="background:#1e293b;padding:6px 8px;border-radius:6px;font-size:11px;color:#cbd5e1;">
          Filter wajib: <b>SELESAI - MS</b> &bull; <b>UMUM</b>
          <div data-stat="jabatan" style="margin-top:2px;color:#94a3b8;"></div>
        </div>
        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;color:#fde68a;">
          <input type="checkbox" data-cfg="dryRun" ${CONFIG.dryRun ? "checked" : ""} />
          <span><b>DRY RUN</b> (Simulasi saja, tidak submit)</span>
        </label>
        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;color:#cbd5e1;">
          <input type="checkbox" data-cfg="usePageJabatanFilter" ${CONFIG.usePageJabatanFilter ? "checked" : ""} />
          <span>Ikuti filter Jabatan halaman${savedJab ? ` (${escapeHtml(savedJab.text)})` : " (belum dipilih)"}</span>
        </label>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
          <label style="display:flex;flex-direction:column;gap:2px;font-size:11px;color:#94a3b8;">
            Delay (ms)
            <input type="number" min="0" step="50" data-cfg="delayMs" value="${CONFIG.delayMs}"
              style="background:#0f172a;color:#f8fafc;border:1px solid #334155;border-radius:6px;padding:4px 6px;" />
          </label>
          <label style="display:flex;flex-direction:column;gap:2px;font-size:11px;color:#94a3b8;">
            Batas Max (0 = semua)
            <input type="number" min="0" step="1" data-cfg="maxItems" value="${CONFIG.maxItems}"
              style="background:#0f172a;color:#f8fafc;border:1px solid #334155;border-radius:6px;padding:4px 6px;" />
          </label>
        </div>
        <div style="display:flex;gap:6px;">
          <button data-act="start" style="flex:1;padding:7px;border:none;border-radius:6px;background:#16a34a;color:#fff;font-weight:700;cursor:pointer;">Mulai</button>
          <button data-act="stop" style="flex:1;padding:7px;border:none;border-radius:6px;background:#dc2626;color:#fff;font-weight:700;cursor:pointer;">Stop</button>
          <button data-act="csv" style="padding:7px 10px;border:1px solid #475569;border-radius:6px;background:#1e293b;color:#e2e8f0;cursor:pointer;">CSV</button>
        </div>
        <div data-log style="height:150px;overflow-y:auto;background:#020617;border:1px solid #1e293b;border-radius:6px;padding:6px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10.5px;line-height:1.45;"></div>
      </div>
    `;

    document.body.appendChild(wrap);

    const els = {
      root: wrap,
      queue: wrap.querySelector('[data-stat="queue"]'),
      approved: wrap.querySelector('[data-stat="approved"]'),
      skip: wrap.querySelector('[data-stat="skip"]'),
      err: wrap.querySelector('[data-stat="err"]'),
      jabatan: wrap.querySelector('[data-stat="jabatan"]'),
      dryRun: wrap.querySelector('[data-cfg="dryRun"]'),
      useJab: wrap.querySelector('[data-cfg="usePageJabatanFilter"]'),
      delayMs: wrap.querySelector('[data-cfg="delayMs"]'),
      maxItems: wrap.querySelector('[data-cfg="maxItems"]'),
      startBtn: wrap.querySelector('[data-act="start"]'),
      stopBtn: wrap.querySelector('[data-act="stop"]'),
      csvBtn: wrap.querySelector('[data-act="csv"]'),
      closeBtn: wrap.querySelector('[data-act="close"]'),
      log: wrap.querySelector("[data-log]"),
    };

    els.dryRun.addEventListener("change", () => {
      CONFIG.dryRun = Boolean(els.dryRun.checked);
      renderUI();
    });
    els.useJab.addEventListener("change", () => {
      CONFIG.usePageJabatanFilter = Boolean(els.useJab.checked);
      renderUI();
    });
    els.delayMs.addEventListener("change", () => {
      CONFIG.delayMs = Math.max(0, Number(els.delayMs.value) || 0);
    });
    els.maxItems.addEventListener("change", () => {
      CONFIG.maxItems = Math.max(0, Math.floor(Number(els.maxItems.value) || 0));
    });
    els.startBtn.addEventListener("click", () => {
      CONFIG.delayMs = Math.max(0, Number(els.delayMs.value) || 0);
      CONFIG.maxItems = Math.max(0, Math.floor(Number(els.maxItems.value) || 0));
      if (!CONFIG.dryRun) {
        const jab = CONFIG.usePageJabatanFilter ? getSavedPageJabatan() : null;
        const ok = window.confirm(
          `KONFIRMASI MODE LIVE!\n\nScript akan langsung menekan SETUJU supervisi untuk:\n` +
            `- Status: SELESAI - MS\n` +
            `- Jenis Formasi: UMUM\n` +
            `- Jabatan: ${jab ? jab.text : "SEMUA JABATAN"}\n` +
            `- Batas Max: ${CONFIG.maxItems || "Tanpa batas"}\n\n` +
            `Tindakan ini tidak dapat dibatalkan. Lanjutkan?`
        );
        if (!ok) return;
      }
      void runLoop();
    });
    els.stopBtn.addEventListener("click", () => stop());
    els.csvBtn.addEventListener("click", () => exportCsv());
    els.closeBtn.addEventListener("click", () => destroy());

    ui = els;
    renderUI();
  }

  function renderUI() {
    if (!ui) return;
    ui.queue.textContent = state.totalQueue ? state.totalQueue.toLocaleString("id-ID") : "-";
    ui.approved.textContent = CONFIG.dryRun
      ? `${state.dryRunMatched} (sim)`
      : String(state.approved);
    ui.skip.textContent = `${state.skipped}/${state.conflicts}`;
    ui.err.textContent = String(state.errors);
    const jab = CONFIG.usePageJabatanFilter ? getSavedPageJabatan() : null;
    ui.jabatan.textContent = `Jabatan aktif: ${jab ? jab.text : "SEMUA JABATAN"}`;
    ui.startBtn.disabled = state.running;
    ui.startBtn.style.opacity = state.running ? "0.5" : "1";
    ui.stopBtn.disabled = !state.running;
    ui.stopBtn.style.opacity = state.running ? "1" : "0.5";
    ui.dryRun.disabled = state.running;
    ui.useJab.disabled = state.running;

    const colorMap = {
      ok: "#4ade80",
      warn: "#fbbf24",
      error: "#f87171",
      info: "#cbd5e1",
    };
    ui.log.innerHTML = state.uiLogs
      .map((l) => `<div style="color:${colorMap[l.level] || "#cbd5e1"};">${escapeHtml(l.line)}</div>`)
      .join("");
  }

  function escapeHtml(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  function destroy() {
    stop();
    const el = document.getElementById(PANEL_ID);
    if (el) el.remove();
    ui = null;
    if (window[INSTANCE_KEY]?.api === api) {
      delete window[INSTANCE_KEY];
    }
  }

  const api = {
    config: CONFIG,
    start: () => runLoop(),
    stop,
    exportCsv,
    getStats: () => ({
      running: state.running,
      totalQueue: state.totalQueue,
      approved: state.approved,
      dryRunMatched: state.dryRunMatched,
      skipped: state.skipped,
      conflicts: state.conflicts,
      errors: state.errors,
      auditLogLength: state.auditLog.length,
    }),
    destroy,
  };

  window[INSTANCE_KEY] = { api, destroy };
  buildUI();
  addLog(
    "info",
    `Siap. Rekrutmen: ${CONFIG.rekrutmenId} | Auth key: ${authStorageKey || "tidak ditemukan"}`
  );
})();
