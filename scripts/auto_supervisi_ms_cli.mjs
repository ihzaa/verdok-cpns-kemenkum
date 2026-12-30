#!/usr/bin/env node
/**
 * Auto Supervisi SETUJU (MS + UMUM) — Background CLI Runner (Node.js 18+)
 * Zero dependencies. Berjalan di luar browser (tanpa throttling tab Chrome),
 * mendukung worker paralel (concurrency), auto-refresh JWT, dan audit log CSV live.
 *
 * Cara login otomatis (tanpa perlu copy token manual!):
 *   1. Simpan kredensial SSO MyASN di logs/sscasn_creds.json (folder logs/ sudah di-.gitignore):
 *      mkdir -p logs && umask 077 && cat > logs/sscasn_creds.json <<'EOF'
 *      { "username": "NIP_ANDA", "password": "PASSWORD_ANDA", "totpSecret": "SECRET_BASE32_ATAU_OTPAUTH" }
 *      EOF
 *      (atau gunakan env var SSCASN_USER, SSCASN_PASS, SSCASN_TOTP_SECRET)
 *
 * Contoh penggunaan:
 *   # 1) Simulasi aman (default DRY RUN, tidak lock & tidak submit):
 *   node scripts/auto_supervisi_ms_cli.mjs --creds-file logs/sscasn_creds.json --max 20
 *
 *   # 2) Uji coba LIVE 5 pelamar dulu (concurrency 1):
 *   node scripts/auto_supervisi_ms_cli.mjs --creds-file logs/sscasn_creds.json --live --max 5 --concurrency 1
 *
 *   # 3) Jalan headless di background (nohup) dengan auto-relogin & concurrency 3:
 *   nohup node scripts/auto_supervisi_ms_cli.mjs \
 *     --creds-file logs/sscasn_creds.json --live --yes \
 *     --concurrency 3 --delay-ms 100 \
 *     > logs/auto_supervisi.log 2>&1 &
 *
 *   # Pantau log:
 *   tail -f logs/auto_supervisi.log
 *   # Hentikan dengan aman (otomatis unlock lock aktif):
 *   kill -TERM <PID>
 *
 * Opsi lengkap:
 *   --creds-file <path>    File JSON { username, password, totpSecret } untuk login SSO otomatis
 *   --token-file <path>    Opsional: cache JWT (diperbarui otomatis via x-refresh-token & relogin)
 *   --live                 Mode LIVE (kirim SETUJU sungguhan). Tanpa flag ini = DRY RUN.
 *   --yes                  Lewati konfirmasi interaktif saat --live (untuk nohup/background)
 *   --concurrency <n>      Jumlah worker paralel (default: 3, disarankan 1..5)
 *   --delay-ms <n>         Jeda per worker antar pelamar dalam ms (default: 100)
 *   --max <n>              Batas maksimum pelamar per run (0 = semua, default: 0)
 *   --daily-max <n>        Batas maksimum SETUJU per hari WIB lintas CSV (0 = tanpa batas, default: 0)
 *   --page-size <n>        Jumlah baris per request filter (default: 100)
 *   --jabatan-id <id>      Opsional: batasi ke 1 jabatan tertentu
 *   --rekrutmen-id <id>    Default: 2ebb3c23-e7db-11f1-961f-005056b4b9fa
 *   --tipe-result <mode>   SHUFFLE (default) | PAGING
 *   --allow-disabilitas    Izinkan UMUM dengan flag disabilitas (default: skip & unlock)
 *   --out <path>           Path audit CSV (default: data/audit_supervisi_ms_<timestamp>.csv)
 *   --help                 Tampilkan bantuan
 */

import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { loginSsoHeadless } from "./sscasn_sso_login.mjs";

const API_BASE = "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi";
const ORIGIN = "https://verifikasi-sscasn.bkn.go.id";
const DEFAULT_REKRUTMEN_ID = "2ebb3c23-e7db-11f1-961f-005056b4b9fa";
const DEFAULT_JENIS_PENGADAAN_ID = "2"; // CPNS
const REQUIRED_STATUS_FILTER = "FINISH_MS"; // SELESAI - MS
const REQUIRED_JENIS_FORMASI_ID = "1"; // UMUM

const LOCK_CONFLICT_RE =
  /sedang\s+(?:di)?supervisi|sedang\s+diverifikasi|dikunci|verifikator\s+lain|supervisor\s+lain|already|conflict/i;
const ALREADY_DONE_RE =
  /sudah\s+(?:selesai\s+)?disupervisi|telah\s+(?:selesai\s+)?disupervisi|already\s+(?:been\s+)?supervised/i;

const CSV_HEADER = [
  "timestamp",
  "worker",
  "id",
  "noRegister",
  "nik",
  "nama",
  "formasi",
  "verifikator",
  "tglVerifikasi",
  "aksi",
  "catatan",
];

function printHelp() {
  const src = fs.readFileSync(new URL(import.meta.url), "utf8");
  const comment = src.match(/\/\*\*([\s\S]*?)\*\//)?.[1] || "";
  console.log(comment.replace(/^\s*\*\s?/gm, "").trim());
}

function parseArgs(argv) {
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const opts = {
    credsFile: "",
    tokenFile: "",
    live: false,
    yes: false,
    concurrency: 3,
    delayMs: 100,
    maxItems: 0,
    dailyMax: 0,
    pageSize: 100,
    jabatanId: "",
    rekrutmenId: DEFAULT_REKRUTMEN_ID,
    tipeResult: "SHUFFLE",
    allowDisabilitas: false,
    out: path.join("data", `audit_supervisi_ms_${ts}.csv`),
    lockCooldownMs: 60000,
    errorCooldownMs: 120000,
    filterEmptyDelayMs: 5000,
    rateLimitBackoffMs: 15000,
    maxConsecutiveErrors: 15,
    requestTimeoutMs: 30000,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${a}`);
      return argv[++i];
    };
    if (a === "--help" || a === "-h") opts.help = true;
    else if (a === "--creds-file") opts.credsFile = next();
    else if (a === "--token-file") opts.tokenFile = next();
    else if (a === "--live") opts.live = true;
    else if (a === "--yes" || a === "-y") opts.yes = true;
    else if (a === "--concurrency") opts.concurrency = Math.max(1, Math.floor(Number(next()) || 1));
    else if (a === "--delay-ms") opts.delayMs = Math.max(0, Math.floor(Number(next()) || 0));
    else if (a === "--max") opts.maxItems = Math.max(0, Math.floor(Number(next()) || 0));
    else if (a === "--daily-max") opts.dailyMax = Math.max(0, Math.floor(Number(next()) || 0));
    else if (a === "--page-size") opts.pageSize = Math.min(200, Math.max(1, Math.floor(Number(next()) || 100)));
    else if (a === "--jabatan-id") opts.jabatanId = next().trim();
    else if (a === "--rekrutmen-id") opts.rekrutmenId = next().trim();
    else if (a === "--tipe-result") opts.tipeResult = next().trim().toUpperCase();
    else if (a === "--allow-disabilitas") opts.allowDisabilitas = true;
    else if (a === "--out") opts.out = next();
    else if (a === "--max-consecutive-errors") opts.maxConsecutiveErrors = Math.max(1, Math.floor(Number(next()) || 15));
    else throw new Error(`Unknown option: ${a}`);
  }

  if (opts.tipeResult !== "SHUFFLE" && opts.tipeResult !== "PAGING") {
    throw new Error(`Invalid --tipe-result: ${opts.tipeResult} (use SHUFFLE or PAGING)`);
  }
  return opts;
}

function loadCreds(credsFile) {
  if (credsFile) {
    const parsed = JSON.parse(fs.readFileSync(credsFile, "utf8"));
    return {
      username: String(parsed?.username || "").trim(),
      password: String(parsed?.password || ""),
      totpSecret: String(parsed?.totpSecret || "").trim(),
    };
  }
  const username = String(process.env.SSCASN_USER || "").trim();
  const password = String(process.env.SSCASN_PASS || "");
  const totpSecret = String(process.env.SSCASN_TOTP_SECRET || "").trim();
  if (username && password) {
    return { username, password, totpSecret };
  }
  return null;
}

function loadInitialToken(tokenFile) {
  if (tokenFile && fs.existsSync(tokenFile)) {
    const raw = fs.readFileSync(tokenFile, "utf8").trim();
    return raw.replace(/^Bearer\s+/i, "").trim();
  }
  const envTok = String(process.env.SSCASN_TOKEN || "").trim();
  return envTok.replace(/^Bearer\s+/i, "").trim();
}

function persistTokenSafe(tokenFile, token) {
  if (!tokenFile || !token) return;
  try {
    const tmp = `${tokenFile}.tmp`;
    fs.writeFileSync(tmp, `${token}\n`, { mode: 0o600 });
    fs.renameSync(tmp, tokenFile);
  } catch (e) {
    console.warn(`[WARN] Gagal menyimpan x-refresh-token ke ${tokenFile}: ${e?.message || e}`);
  }
}

function csvEscape(v) {
  return `"${String(v ?? "").replace(/"/g, '""')}"`;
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

function getWibDateKey(dateInput = new Date()) {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Jakarta",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(dateInput);
  } catch {
    const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }
}

function countTodayLiveApproved(dataDir, todayKey = getWibDateKey()) {
  if (!dataDir || !fs.existsSync(dataDir)) return 0;
  let total = 0;
  for (const name of fs.readdirSync(dataDir)) {
    if (!/^audit_supervisi_ms_.*\.csv$/i.test(name)) continue;
    const full = path.join(dataDir, name);
    let content = "";
    try {
      content = fs.readFileSync(full, "utf8");
    } catch {
      continue;
    }
    const lines = content.split(/\r?\n/);
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i];
      if (!line || !line.includes('"SETUJU"')) continue;
      const mTs = line.match(/^"([^"]+)"/);
      if (!mTs) continue;
      const dt = new Date(mTs[1]);
      if (Number.isNaN(dt.getTime())) continue;
      if (getWibDateKey(dt) !== todayKey) continue;
      if (/,"SETUJU",/.test(line)) total += 1;
    }
  }
  return total;
}

function tsNow() {
  return new Date().toLocaleTimeString("id-ID", { hour12: false });
}

async function confirmPrompt(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await new Promise((resolve) => rl.question(question, resolve));
    return /^(y|ya|yes)$/i.test(String(answer || "").trim());
  } finally {
    rl.close();
  }
}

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

function validateDetailPayload(detail, allowDisabilitas) {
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
  if (!allowDisabilitas && p.jenisFormasiIsDisabilitas === true) {
    return { ok: false, reason: "UMUM - Disabilitas (dilewati)" };
  }
  return {
    ok: true,
    pendaftaranId: p.id,
    verifikator: hv.userVerifikasiNama || "-",
    tglVerifikasi: hv.tglVerifikasi || "-",
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const creds = loadCreds(opts.credsFile);
  let token = loadInitialToken(opts.tokenFile);
  if (!token && creds) {
    console.log(`[${tsNow()}] Login otomatis ke SSO MyASN...`);
    const auth = await loginSsoHeadless({
      ...creds,
      timeoutMs: opts.requestTimeoutMs,
      onLog: (m) => console.log(`[${tsNow()}] ${m}`),
    });
    token = auth.accessToken;
    persistTokenSafe(opts.tokenFile, token);
    const nama = auth.userPrincipal?.nama || creds.username;
    console.log(`[${tsNow()}] Login SSO berhasil: ${nama}`);
  }
  if (!token) {
    console.error(
      "ERROR: Berikan --creds-file logs/sscasn_creds.json (atau env SSCASN_USER/SSCASN_PASS/SSCASN_TOTP_SECRET) atau --token-file logs/sscasn_token.txt."
    );
    process.exit(1);
  }

  if (opts.concurrency > 10) {
    console.warn(`[WARN] concurrency=${opts.concurrency} sangat tinggi — rawan HTTP 429 atau beban berlebih pada server BKN.`);
  }

  // Hitung batas harian (WIB) untuk mode LIVE sebelum meminta konfirmasi atau membuat file CSV baru
  const todayKey = getWibDateKey();
  const todayAlready = opts.live ? countTodayLiveApproved(path.dirname(opts.out), todayKey) : 0;
  let effectiveMaxItems = opts.maxItems;
  if (opts.live && opts.dailyMax > 0) {
    const remainingToday = Math.max(0, opts.dailyMax - todayAlready);
    if (remainingToday <= 0) {
      console.log(
        `[${tsNow()}] SELESAI (0.0s) | Batas harian tercapai (${todayAlready}/${opts.dailyMax} pada ${todayKey}). Tidak ada yang diproses.`
      );
      return;
    }
    effectiveMaxItems = opts.maxItems > 0 ? Math.min(opts.maxItems, remainingToday) : remainingToday;
    console.log(
      `[${tsNow()}] Batas Harian (${todayKey}): ${todayAlready}/${opts.dailyMax} (sisa hari ini: ${remainingToday}, limit run ini: ${effectiveMaxItems})`
    );
  }

  if (opts.live && !opts.yes) {
    const ok = await confirmPrompt(
      `KONFIRMASI MODE LIVE:\n` +
        `  Status        : SELESAI - MS (FINISH_MS)\n` +
        `  Jenis Formasi : UMUM (1)\n` +
        `  Jabatan       : ${opts.jabatanId || "SEMUA JABATAN"}\n` +
        `  Concurrency   : ${opts.concurrency}\n` +
        `  Delay (ms)    : ${opts.delayMs}\n` +
        `  Batas Max Run : ${opts.maxItems || "Tanpa batas"}\n` +
        `  Batas Harian  : ${opts.dailyMax ? `${todayAlready}/${opts.dailyMax} (sisa ${Math.max(0, opts.dailyMax - todayAlready)})` : "Tanpa batas"}\n` +
        `  Audit CSV     : ${opts.out}\n` +
        `Lanjutkan? (y/N): `
    );
    if (!ok) {
      console.log("Dibatalkan.");
      return;
    }
  }

  // Setup CSV stream
  fs.mkdirSync(path.dirname(opts.out), { recursive: true });
  const csvExists = fs.existsSync(opts.out) && fs.statSync(opts.out).size > 0;
  const csvStream = fs.createWriteStream(opts.out, { flags: "a" });
  if (!csvExists) {
    csvStream.write(`${CSV_HEADER.join(",")}\n`);
  }

  function writeCsv(entry) {
    const row = { timestamp: new Date().toISOString(), ...entry };
    csvStream.write(`${CSV_HEADER.map((k) => csvEscape(row[k])).join(",")}\n`);
  }

  const state = {
    stopRequested: false,
    fatalReason: "",
    totalQueue: 0,
    approved: 0,
    dryRunMatched: 0,
    reserved: 0, // approved/matched + currently active slots toward maxItems
    skipped: 0,
    conflicts: 0,
    errors: 0,
    consecutiveErrors: 0,
    rateLimitUntil: 0,
    rateLimitBackoffMs: opts.rateLimitBackoffMs,
    nextPage: 1,
    totalPages: 1,
    queue: [],
    inFlightIds: new Set(),
    doneIds: new Set(),
    cooldownIds: new Map(), // id -> retryAtMs
    lockedByWorker: new Map(), // workerId -> locked applicant id
    printedFirstQueueStats: false,
    refillPromise: null,
    reloginPromise: null,
    reloginAttempts: 0,
    lastReloginAt: 0,
    startedAt: Date.now(),
  };

  const MAX_RELOGINS = 5;
  const RELOGIN_COOLDOWN_MS = 15000;

  async function ensureRelogin(failedToken) {
    if (!creds) return false;
    // Jika worker lain sudah memperbarui token setelah request kita dikirim, langsung retry saja
    if (token && failedToken && token !== failedToken) return true;
    if (state.reloginPromise) return state.reloginPromise;
    const now = Date.now();
    if (state.reloginAttempts >= MAX_RELOGINS) {
      console.error(`[${tsNow()}] Batas auto-relogin (${MAX_RELOGINS}) tercapai.`);
      return false;
    }
    if (state.lastReloginAt && now - state.lastReloginAt < RELOGIN_COOLDOWN_MS) {
      await sleep(RELOGIN_COOLDOWN_MS - (now - state.lastReloginAt), abortController.signal);
    }
    state.reloginAttempts += 1;
    state.lastReloginAt = Date.now();
    state.reloginPromise = (async () => {
      try {
        console.log(`[${tsNow()}] Token kedaluwarsa (401) — relogin otomatis #${state.reloginAttempts}...`);
        const auth = await loginSsoHeadless({
          ...creds,
          timeoutMs: opts.requestTimeoutMs,
          onLog: (m) => console.log(`[${tsNow()}] ${m}`),
        });
        token = auth.accessToken;
        persistTokenSafe(opts.tokenFile, token);
        console.log(`[${tsNow()}] Auto-relogin berhasil.`);
        return true;
      } catch (e) {
        console.error(`[${tsNow()}] Auto-relogin gagal: ${e?.message || e}`);
        return false;
      } finally {
        state.reloginPromise = null;
      }
    })();
    return state.reloginPromise;
  }

  const abortController = new AbortController();

  function updateTokenFromResponse(res) {
    const refreshed = res?.headers?.get?.("x-refresh-token");
    if (!refreshed || !refreshed.trim()) return;
    const next = refreshed.trim();
    if (next === token) return;
    token = next;
    persistTokenSafe(opts.tokenFile, token);
  }

  function makeHeaders(isJson = true) {
    const h = {
      accept: "application/json, text/plain, */*",
      authorization: `Bearer ${token}`,
      origin: ORIGIN,
      referer: `${ORIGIN}/`,
      "user-agent":
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
    };
    if (isJson) h["content-type"] = "application/json";
    return h;
  }

  async function apiFetch(url, fetchOpts = {}, allowAbort = true, retriedAuth = false) {
    const usedToken = token;
    const signals = [];
    if (opts.requestTimeoutMs > 0) signals.push(AbortSignal.timeout(opts.requestTimeoutMs));
    if (allowAbort) signals.push(abortController.signal);
    const signal = signals.length === 1 ? signals[0] : signals.length > 1 ? AbortSignal.any(signals) : undefined;
    const headers = {
      ...(fetchOpts.headers || {}),
      authorization: `Bearer ${usedToken}`,
    };
    const res = await fetch(url, { ...fetchOpts, headers, signal });
    updateTokenFromResponse(res);
    if (res.status === 401 && !retriedAuth && creds && allowAbort && !state.stopRequested) {
      const ok = await ensureRelogin(usedToken);
      if (ok && !state.stopRequested) {
        return apiFetch(url, fetchOpts, allowAbort, true);
      }
    }
    return res;
  }

  async function parseBody(res) {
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

  async function fetchSupervisorList(page) {
    const body = {
      byJenisFormasiId: REQUIRED_JENIS_FORMASI_ID,
      byJenisPengadaanId: DEFAULT_JENIS_PENGADAAN_ID,
      rekrutmenId: opts.rekrutmenId,
      byRekrutmenId: opts.rekrutmenId,
      byStatusVerifikasi: REQUIRED_STATUS_FILTER,
      paginatedRequest: {
        tipeResult: opts.tipeResult,
        size: opts.pageSize,
        page,
      },
    };
    if (opts.jabatanId) {
      body.byJabatanId = opts.jabatanId;
    }
    const res = await apiFetch(`${API_BASE}/supervisor/filter`, {
      method: "POST",
      headers: makeHeaders(true),
      body: JSON.stringify(body),
    });
    const { text, json } = await parseBody(res);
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

  async function takeDetailSupervisi(id) {
    const res = await apiFetch(`${API_BASE}/supervisi-take-detail/${encodeURIComponent(id)}`, {
      method: "GET",
      headers: makeHeaders(false),
    });
    const { text, json } = await parseBody(res);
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
      await apiFetch(
        `${API_BASE}/free-supervisi/${encodeURIComponent(id)}`,
        { method: "GET", headers: makeHeaders(false) },
        false // jangan ikut ter-abort saat SIGTERM
      );
    } catch (e) {
      console.warn(`[WARN] Gagal free-supervisi(${id}): ${e?.message || e}`);
    }
  }

  async function submitSuperviseApprove(pendaftaranId) {
    const res = await apiFetch(`${API_BASE}/supervise`, {
      method: "POST",
      headers: makeHeaders(true),
      body: JSON.stringify({
        keterangan: null,
        isApprove: true,
        pendaftaranId,
      }),
    });
    const { text, json } = await parseBody(res);
    if (res.status !== 200) {
      const err = new Error(json?.message || json?.text || text || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return { status: res.status, text };
  }

  function cleanupCooldowns() {
    const now = Date.now();
    for (const [id, until] of state.cooldownIds.entries()) {
      if (until <= now) state.cooldownIds.delete(id);
    }
  }

  function doneCount() {
    return opts.live ? state.approved : state.dryRunMatched;
  }

  function reachedMaxItems() {
    return effectiveMaxItems > 0 && doneCount() >= effectiveMaxItems;
  }

  function triggerStop(reason) {
    if (!state.stopRequested) {
      state.stopRequested = true;
      state.fatalReason = reason;
      console.log(`[${tsNow()}] Menghentikan: ${reason}`);
      abortController.abort();
    }
  }

  async function handleRateLimit(context) {
    const waitMs = state.rateLimitBackoffMs;
    const until = Date.now() + waitMs;
    if (until > state.rateLimitUntil) {
      state.rateLimitUntil = until;
      state.rateLimitBackoffMs = Math.min(state.rateLimitBackoffMs * 2, 120000);
      console.warn(`[${tsNow()}] HTTP 429 Rate Limit (${context}) — semua worker pause ${waitMs / 1000}s`);
    }
    await sleep(Math.max(0, state.rateLimitUntil - Date.now()), abortController.signal);
  }

  async function waitForRateLimitPause() {
    const remain = state.rateLimitUntil - Date.now();
    if (remain > 0) {
      await sleep(remain, abortController.signal);
    }
  }

  async function refillQueueOnce() {
    if (state.stopRequested || reachedMaxItems()) return;
    await waitForRateLimitPause();
    if (state.stopRequested || reachedMaxItems()) return;

    cleanupCooldowns();
    const page = state.nextPage;
    try {
      const res = await fetchSupervisorList(page);
      state.totalQueue = res.totalElements;
      state.totalPages = Math.max(1, res.totalPages || 1);
      state.consecutiveErrors = 0;
      state.rateLimitBackoffMs = opts.rateLimitBackoffMs;
      if (!state.printedFirstQueueStats) {
        state.printedFirstQueueStats = true;
        console.log(
          `[${tsNow()}] [STATS] ${opts.live ? "SETUJU" : "DRY-RUN"}=${doneCount()} | antrean=${state.totalQueue} | skip=${state.skipped} | lock=${state.conflicts} | err=${state.errors} | speed=0.00/s`
        );
      }

      if (!res.content.length) {
        if (state.nextPage > 1) {
          state.nextPage = 1;
        } else {
          console.log(`[${tsNow()}] Antrean kosong (total: ${state.totalQueue}). Tunggu ${opts.filterEmptyDelayMs / 1000}s...`);
          await sleep(opts.filterEmptyDelayMs, abortController.signal);
        }
        return;
      }

      const queuedIds = new Set(state.queue.map((x) => x.id));
      let added = 0;
      for (const item of res.content) {
        if (!item?.id) continue;
        if (state.doneIds.has(item.id)) continue;
        if (state.inFlightIds.has(item.id)) continue;
        if (state.cooldownIds.has(item.id)) continue;
        if (queuedIds.has(item.id)) continue;
        state.queue.push(item);
        queuedIds.add(item.id);
        added++;
      }

      if (opts.live) {
        // Di mode LIVE, utamakan page 1 kecuali page 1 tidak memberi item baru
        state.nextPage = added > 0 ? 1 : state.nextPage < state.totalPages ? state.nextPage + 1 : 1;
      } else {
        state.nextPage = state.nextPage < state.totalPages ? state.nextPage + 1 : 1;
      }

      if (added === 0) {
        await sleep(500, abortController.signal);
      }
    } catch (err) {
      if (state.stopRequested || err?.name === "AbortError") return;
      const status = err?.status || 0;
      if (status === 401) {
        triggerStop("HTTP 401 Unauthorized — token kadaluarsa.");
        return;
      }
      if (status === 403) {
        triggerStop("HTTP 403 Forbidden — akses ditolak.");
        return;
      }
      state.errors += 1;
      state.consecutiveErrors += 1;
      if (status === 429) {
        await handleRateLimit("filter");
      } else {
        console.error(`[${tsNow()}] [FILTER ERROR] page ${page}: ${err?.message || err}`);
        await sleep(3000, abortController.signal);
      }
      if (state.consecutiveErrors >= opts.maxConsecutiveErrors) {
        triggerStop(`Terlalu banyak error berturut-turut (${state.consecutiveErrors}).`);
      }
    }
  }

  async function nextItem() {
    while (!state.stopRequested && !reachedMaxItems()) {
      if (state.queue.length > 0) {
        const item = state.queue.shift();
        if (
          !item?.id ||
          state.doneIds.has(item.id) ||
          state.inFlightIds.has(item.id) ||
          state.cooldownIds.has(item.id)
        ) {
          continue;
        }
        state.inFlightIds.add(item.id);
        return item;
      }
      if (!state.refillPromise) {
        state.refillPromise = refillQueueOnce().finally(() => {
          state.refillPromise = null;
        });
      }
      await state.refillPromise;
    }
    return null;
  }

  async function runWorker(workerId) {
    while (!state.stopRequested && !reachedMaxItems()) {
      await waitForRateLimitPause();
      if (state.stopRequested || reachedMaxItems()) break;

      const item = await nextItem();
      if (!item) break;

      const id = item.id;
      const nama = item.pendaftarId?.nama || "-";
      const nik = item.pendaftarId?.nik || "-";
      const noRegister = item.noRegister || "-";
      const formasi = item.formasi || "-";

      // Hormati batas maxItems / dailyMax secara ketat di antara worker paralel
      if (effectiveMaxItems > 0) {
        if (state.reserved >= effectiveMaxItems) {
          state.inFlightIds.delete(id);
          // Kembalikan ke antrean jika worker lain masih mungkin gagal
          state.queue.unshift(item);
          await sleep(100, abortController.signal);
          continue;
        }
        state.reserved += 1;
      }

      let slotCommitted = false;
      let approvedOk = false;

      try {
        const listCheck = validateListItem(item);
        if (!listCheck.ok) {
          state.skipped += 1;
          state.doneIds.add(id);
          writeCsv({
            worker: workerId, id, noRegister, nik, nama, formasi,
            verifikator: "", tglVerifikasi: "", aksi: "SKIP_LIST", catatan: listCheck.reason,
          });
          console.log(`[${tsNow()}] [W${workerId}] SKIP [list] ${nama} (${nik}): ${listCheck.reason}`);
          continue;
        }

        if (!opts.live) {
          state.dryRunMatched += 1;
          state.doneIds.add(id);
          slotCommitted = true;
          writeCsv({
            worker: workerId, id, noRegister, nik, nama, formasi,
            verifikator: "", tglVerifikasi: "", aksi: "DRY_RUN_MATCH", catatan: "FINISH_MS + UMUM",
          });
          console.log(`[${tsNow()}] [W${workerId}] DRY-RUN #${state.dryRunMatched}: ${nama} (${nik}) | ${formasi}`);
          continue;
        }

        const detail = await takeDetailSupervisi(id);
        state.lockedByWorker.set(workerId, id);

        const detailCheck = validateDetailPayload(detail, opts.allowDisabilitas);
        if (!detailCheck.ok) {
          state.skipped += 1;
          state.doneIds.add(id);
          writeCsv({
            worker: workerId, id, noRegister, nik, nama, formasi,
            verifikator: detail?.pendaftaran?.hasilVerifikasi?.userVerifikasiNama || "",
            tglVerifikasi: detail?.pendaftaran?.hasilVerifikasi?.tglVerifikasi || "",
            aksi: "SKIP_DETAIL", catatan: detailCheck.reason,
          });
          console.log(`[${tsNow()}] [W${workerId}] SKIP [detail] ${nama} (${nik}): ${detailCheck.reason} (unlock)`);
          continue;
        }

        if (state.stopRequested) continue;

        await submitSuperviseApprove(detailCheck.pendaftaranId);
        approvedOk = true;
        slotCommitted = true;
        state.approved += 1;
        state.doneIds.add(id);
        state.consecutiveErrors = 0;
        state.rateLimitBackoffMs = opts.rateLimitBackoffMs;
        writeCsv({
          worker: workerId, id, noRegister, nik, nama, formasi,
          verifikator: detailCheck.verifikator,
          tglVerifikasi: detailCheck.tglVerifikasi,
          aksi: "SETUJU", catatan: "OK",
        });
        console.log(
          `[${tsNow()}] [W${workerId}] SETUJU #${state.approved}/${state.totalQueue}: ${nama} (${nik}) | verif: ${detailCheck.verifikator}`
        );
      } catch (err) {
        if (state.stopRequested || err?.name === "AbortError") continue;
        const status = err?.status || 0;
        const msg = String(err?.message || err || "");

        if (status === 401) {
          triggerStop("HTTP 401 Unauthorized — token kadaluarsa.");
        } else if (status === 403) {
          triggerStop("HTTP 403 Forbidden — akses ditolak.");
        } else if (ALREADY_DONE_RE.test(msg)) {
          state.skipped += 1;
          state.doneIds.add(id);
          writeCsv({
            worker: workerId, id, noRegister, nik, nama, formasi,
            verifikator: "", tglVerifikasi: "", aksi: "ALREADY_DONE", catatan: msg,
          });
          console.log(`[${tsNow()}] [W${workerId}] SKIP [sudah] ${nama} (${nik}): ${msg}`);
        } else if (status === 409 || LOCK_CONFLICT_RE.test(msg)) {
          state.conflicts += 1;
          state.cooldownIds.set(id, Date.now() + opts.lockCooldownMs);
          writeCsv({
            worker: workerId, id, noRegister, nik, nama, formasi,
            verifikator: "", tglVerifikasi: "", aksi: "LOCK_CONFLICT", catatan: msg,
          });
          console.warn(`[${tsNow()}] [W${workerId}] LOCK ${nama} (${nik}): ${msg}`);
        } else if (status === 429) {
          state.errors += 1;
          state.consecutiveErrors += 1;
          state.cooldownIds.set(id, Date.now() + state.rateLimitBackoffMs);
          await handleRateLimit(`W${workerId} ${nama}`);
        } else {
          state.errors += 1;
          state.consecutiveErrors += 1;
          state.cooldownIds.set(id, Date.now() + opts.errorCooldownMs);
          writeCsv({
            worker: workerId, id, noRegister, nik, nama, formasi,
            verifikator: "", tglVerifikasi: "", aksi: "ERROR", catatan: msg,
          });
          console.error(`[${tsNow()}] [W${workerId}] ERROR ${nama} (${nik}): ${msg}`);
          if (state.consecutiveErrors >= opts.maxConsecutiveErrors) {
            triggerStop(`Terlalu banyak error berturut-turut (${state.consecutiveErrors}).`);
          }
        }
      } finally {
        if (effectiveMaxItems > 0 && !slotCommitted) {
          state.reserved = Math.max(doneCount(), state.reserved - 1);
        }
        const lockedId = state.lockedByWorker.get(workerId);
        if (lockedId) {
          state.lockedByWorker.delete(workerId);
          if (!approvedOk) {
            await freeSupervisi(lockedId);
          }
        }
        state.inFlightIds.delete(id);
      }

      if (!state.stopRequested && !reachedMaxItems() && opts.delayMs > 0) {
        await sleep(opts.delayMs, abortController.signal);
      }
    }
  }

  const onSig = (sig) => triggerStop(`Signal ${sig}`);
  process.on("SIGINT", onSig);
  process.on("SIGTERM", onSig);

  const statsTimer = setInterval(() => {
    const elapsedSec = Math.max(1, (Date.now() - state.startedAt) / 1000);
    const count = doneCount();
    const rate = (count / elapsedSec).toFixed(2);
    console.log(
      `[${tsNow()}] [STATS] ${opts.live ? "SETUJU" : "DRY-RUN"}=${count} | antrean=${state.totalQueue} | skip=${state.skipped} | lock=${state.conflicts} | err=${state.errors} | speed=${rate}/s`
    );
  }, 15000);
  statsTimer.unref?.();

  console.log(
    `[${tsNow()}] START (${opts.live ? "LIVE" : "DRY RUN"}) | Status: FINISH_MS | Formasi: UMUM | Jabatan: ${opts.jabatanId || "SEMUA"} | Concurrency: ${opts.concurrency} | Delay: ${opts.delayMs}ms | Max: ${opts.maxItems || "∞"} | DailyMax: ${opts.dailyMax || "∞"} | CSV: ${opts.out}`
  );

  try {
    const workers = Array.from({ length: opts.concurrency }, (_, i) => runWorker(i + 1));
    await Promise.all(workers);
  } finally {
    clearInterval(statsTimer);
    // Pastikan semua lock tersisa dilepas
    for (const [wid, id] of Array.from(state.lockedByWorker.entries())) {
      state.lockedByWorker.delete(wid);
      await freeSupervisi(id);
    }
    await new Promise((resolve) => csvStream.end(resolve));
    process.off("SIGINT", onSig);
    process.off("SIGTERM", onSig);
  }

  const elapsedSec = ((Date.now() - state.startedAt) / 1000).toFixed(1);
  const doneReason =
    state.fatalReason ||
    (opts.live && opts.dailyMax > 0 && todayAlready + state.approved >= opts.dailyMax
      ? "daily_limit"
      : "done");
  console.log(
    `[${tsNow()}] SELESAI (${elapsedSec}s) | ${opts.live ? "SETUJU" : "DRY-RUN"}=${doneCount()} | skip=${state.skipped} | lock=${state.conflicts} | err=${state.errors} | reason=${doneReason} | CSV=${opts.out}`
  );
  if (state.fatalReason && /401|403|error berturut/i.test(state.fatalReason)) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error("FATAL:", err);
  process.exit(1);
});
