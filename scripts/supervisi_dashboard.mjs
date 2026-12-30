#!/usr/bin/env node
/**
 * Dashboard Localhost — Auto Supervisi SETUJU (MS + UMUM)
 * Zero dependencies (Node.js built-in http + child_process).
 * Hanya bind ke 127.0.0.1 (lokal saja) untuk menjalankan, memantau,
 * melihat log live, tes login SSO, dan mengunduh audit CSV.
 *
 * Cara menjalankan:
 *   node scripts/supervisi_dashboard.mjs
 *   # atau port custom:
 *   node scripts/supervisi_dashboard.mjs --port 3847
 *
 * Lalu buka di browser: http://127.0.0.1:3847
 */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loginSsoHeadless } from "./sscasn_sso_login.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");
const CLI_SCRIPT = path.join(__dirname, "auto_supervisi_ms_cli.mjs");
const LOGS_DIR = path.join(REPO_ROOT, "logs");
const DATA_DIR = path.join(REPO_ROOT, "data");
const CREDS_FILE = path.join(LOGS_DIR, "sscasn_creds.json");
const TOKEN_FILE = path.join(LOGS_DIR, "sscasn_token.txt");
const MAX_LOGS = 600;

function parseArgs(argv) {
  const opts = { port: Number(process.env.PORT || 3847), host: "127.0.0.1" };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--port" && argv[i + 1]) {
      opts.port = Math.max(1, Math.min(65535, Math.floor(Number(argv[++i]) || 3847)));
    } else if (argv[i] === "--help" || argv[i] === "-h") {
      console.log("Usage: node scripts/supervisi_dashboard.mjs [--port 3847]");
      process.exit(0);
    }
  }
  return opts;
}

const OPTS = parseArgs(process.argv.slice(2));
fs.mkdirSync(LOGS_DIR, { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });

// --- State ---
const runtime = {
  child: null,
  pid: null,
  running: false,
  stopping: false,
  mode: "idle", // "idle" | "dry-run" | "live"
  startedAt: null,
  finishedAt: null,
  exitCode: null,
  activeCsv: "",
  lastConfig: {
    live: false,
    concurrency: 3,
    delayMs: 50,
    maxItems: 0,
    dailyMax: 0,
    jabatanId: "",
    tipeResult: "SHUFFLE",
    allowDisabilitas: false,
  },
  todayBaseBeforeRun: 0,
  todayKeyAtStart: "",
  stats: {
    queue: 0,
    done: 0,
    skip: 0,
    lock: 0,
    err: 0,
    speed: 0,
  },
  seq: 0,
  logs: [], // { seq, ts, level, text }
};

function pushLog(level, text) {
  const clean = String(text ?? "").replace(/\r?\n$/, "");
  if (!clean) return;
  runtime.seq += 1;
  runtime.logs.push({
    seq: runtime.seq,
    ts: new Date().toLocaleTimeString("id-ID", { hour12: false }),
    level,
    text: clean,
  });
  if (runtime.logs.length > MAX_LOGS) {
    runtime.logs.splice(0, runtime.logs.length - MAX_LOGS);
  }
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
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }
}

const csvCountCache = new Map(); // filename -> { size, mtimeMs, dateKey, count }

function countTodayLiveApproved(todayKey = getWibDateKey()) {
  let total = 0;
  try {
    for (const name of fs.readdirSync(DATA_DIR)) {
      if (!/^audit_supervisi_ms_.*\.csv$/i.test(name)) continue;
      const full = path.join(DATA_DIR, name);
      const st = fs.statSync(full);
      const cached = csvCountCache.get(name);
      if (cached && cached.size === st.size && cached.mtimeMs === st.mtimeMs && cached.dateKey === todayKey) {
        total += cached.count;
        continue;
      }
      let count = 0;
      const content = fs.readFileSync(full, "utf8");
      const lines = content.split(/\r?\n/);
      for (let i = 1; i < lines.length; i++) {
        const line = lines[i];
        if (!line || !line.includes('"SETUJU"')) continue;
        const mTs = line.match(/^"([^"]+)"/);
        if (!mTs) continue;
        const dt = new Date(mTs[1]);
        if (Number.isNaN(dt.getTime())) continue;
        if (getWibDateKey(dt) !== todayKey) continue;
        if (/,"SETUJU",/.test(line)) count += 1;
      }
      csvCountCache.set(name, { size: st.size, mtimeMs: st.mtimeMs, dateKey: todayKey, count });
      total += count;
    }
  } catch {
    // ignore fs read races
  }
  return total;
}

function getTodaySummary() {
  const dateKey = getWibDateKey();
  const count =
    runtime.running && runtime.mode === "live" && runtime.todayKeyAtStart === dateKey
      ? runtime.todayBaseBeforeRun + runtime.stats.done
      : countTodayLiveApproved(dateKey);
  return {
    date: dateKey,
    count,
    dailyMax: Number(runtime.lastConfig?.dailyMax || 0),
  };
}

function classifyLogLevel(line) {
  if (/\]\s*\[W\d+\]\s*ERROR\b|\[FILTER ERROR\]|\bFATAL\b|Auto-relogin gagal|\[TestLogin\]\s*Gagal|Gagal menjalankan|Gagal menyimpan/i.test(line)) {
    return "error";
  }
  if (/\]\s*\[W\d+\]\s*(?:SKIP|LOCK)\b|HTTP\s*429|\[WARN\]|Batas auto-relogin|Token kedaluwarsa|Mengirim SIGTERM/i.test(line)) {
    return "warn";
  }
  if (/\[STATS\]/.test(line)) return "stats";
  if (/\]\s*\[W\d+\]\s*(?:SETUJU|DRY-RUN)\b|\]\s*SELESAI\b|\[TestLogin\]\s*Berhasil|Auto-relogin berhasil|Login SSO berhasil|\bcode=0\b/i.test(line)) {
    return "ok";
  }
  return "info";
}

function parseLineIntoStats(line) {
  const mCsv = line.match(/\bCSV[=:]\s*(\S+\.csv)/);
  if (mCsv && mCsv[1]) {
    runtime.activeCsv = path.basename(mCsv[1]);
  }
  const mDoneLive = line.match(/\]\s*\[W\d+\]\s*SETUJU\s*#(\d+)(?:\/(\d+))?/);
  if (mDoneLive) {
    runtime.stats.done = Math.max(runtime.stats.done, Number(mDoneLive[1]));
    if (mDoneLive[2]) runtime.stats.queue = Number(mDoneLive[2]);
    return;
  }
  const mDoneDry = line.match(/\]\s*\[W\d+\]\s*DRY-RUN\s*#(\d+)/);
  if (mDoneDry) {
    runtime.stats.done = Math.max(runtime.stats.done, Number(mDoneDry[1]));
    return;
  }
  if (/\]\s*\[W\d+\]\s*SKIP\b/.test(line)) {
    runtime.stats.skip += 1;
    return;
  }
  if (/\]\s*\[W\d+\]\s*LOCK\b/.test(line)) {
    runtime.stats.lock += 1;
    return;
  }
  if (/\]\s*\[W\d+\]\s*ERROR\b/.test(line)) {
    runtime.stats.err += 1;
    return;
  }
  const mStats = line.match(
    /(?:SETUJU|DRY-RUN)=(\d+)\s*\|\s*(?:antrean=(\d+)\s*\|\s*)?skip=(\d+)\s*\|\s*lock=(\d+)\s*\|\s*err=(\d+)(?:\s*\|\s*speed=([\d.]+)\/s)?/
  );
  if (mStats) {
    runtime.stats.done = Number(mStats[1]);
    if (mStats[2] !== undefined) runtime.stats.queue = Number(mStats[2]);
    runtime.stats.skip = Number(mStats[3]);
    runtime.stats.lock = Number(mStats[4]);
    runtime.stats.err = Number(mStats[5]);
    if (mStats[6] !== undefined) runtime.stats.speed = Number(mStats[6]);
  }
}

function readCredsRaw() {
  try {
    if (!fs.existsSync(CREDS_FILE)) return null;
    const p = JSON.parse(fs.readFileSync(CREDS_FILE, "utf8"));
    return {
      username: String(p?.username || "").trim(),
      password: String(p?.password || ""),
      totpSecret: String(p?.totpSecret || "").trim(),
    };
  } catch {
    return null;
  }
}

function getCredsMeta() {
  const c = readCredsRaw();
  return {
    configured: Boolean(c?.username && c?.password),
    username: c?.username || "",
    hasPassword: Boolean(c?.password),
    hasTotpSecret: Boolean(c?.totpSecret),
    tokenCached: fs.existsSync(TOKEN_FILE) && fs.statSync(TOKEN_FILE).size > 20,
    credsPath: "logs/sscasn_creds.json",
  };
}

function saveTokenSafe(token) {
  const tmp = `${TOKEN_FILE}.tmp`;
  fs.writeFileSync(tmp, `${String(token).trim()}\n`, { mode: 0o600 });
  fs.renameSync(tmp, TOKEN_FILE);
}

function parseCsvRow(line) {
  const fields = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      fields.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  fields.push(cur);
  return fields;
}

function toExcelSafeCsv(rawCsvText) {
  const lines = String(rawCsvText || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  if (!lines.length) return "\uFEFF";
  const header = parseCsvRow(lines[0]);
  const textColIndexes = new Set();
  header.forEach((col, idx) => {
    const norm = String(col || "").trim().toLowerCase();
    if (norm === "nik" || norm === "noregister") textColIndexes.add(idx);
  });

  const out = [lines[0]];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const fields = parseCsvRow(line);
    const formatted = fields.map((val, idx) => {
      if (textColIndexes.has(idx) && /^\d{8,}$/.test(val)) {
        return `"=""${val}"""`;
      }
      return `"${String(val).replace(/"/g, '""')}"`;
    });
    out.push(formatted.join(","));
  }
  return "\uFEFF" + out.join("\r\n") + "\r\n";
}

function listCsvFiles() {
  try {
    return fs
      .readdirSync(DATA_DIR)
      .filter((f) => /^audit_supervisi_ms_.*\.csv$/i.test(f))
      .map((name) => {
        const full = path.join(DATA_DIR, name);
        const st = fs.statSync(full);
        return { name, sizeBytes: st.size, mtime: st.mtime.toISOString() };
      })
      .sort((a, b) => b.mtime.localeCompare(a.mtime))
      .slice(0, 25);
  } catch {
    return [];
  }
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(body);
}

async function readJsonBody(req, maxBytes = 64 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const ch of req) {
    total += ch.length;
    if (total > maxBytes) throw new Error("Request body terlalu besar");
    chunks.push(ch);
  }
  const txt = Buffer.concat(chunks).toString("utf8").trim();
  return txt ? JSON.parse(txt) : {};
}

function attachLineReader(stream, isStderr = false) {
  let buf = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    buf += chunk;
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      parseLineIntoStats(line);
      pushLog(isStderr ? "error" : classifyLogLevel(line), line);
    }
  });
  stream.on("end", () => {
    if (buf.trim()) {
      parseLineIntoStats(buf);
      pushLog(isStderr ? "error" : classifyLogLevel(buf), buf);
    }
  });
}

function startRunner(cfg) {
  if (runtime.running) {
    return { ok: false, error: "Script masih berjalan. Stop dulu sebelum memulai ulang." };
  }
  const creds = readCredsRaw();
  const hasToken = fs.existsSync(TOKEN_FILE) && fs.statSync(TOKEN_FILE).size > 20;
  if (!creds?.username && !hasToken) {
    return { ok: false, error: "Kredensial SSO belum diisi (atau token belum tersedia)." };
  }

  const live = Boolean(cfg?.live);
  const concurrency = Math.max(1, Math.min(20, Math.floor(Number(cfg?.concurrency) || 1)));
  const delayMs = Math.max(0, Math.min(60000, Math.floor(Number(cfg?.delayMs) || 0)));
  const maxItems = Math.max(0, Math.floor(Number(cfg?.maxItems) || 0));
  const dailyMax = Math.max(0, Math.floor(Number(cfg?.dailyMax) || 0));
  const jabatanId = String(cfg?.jabatanId || "").trim();
  const tipeResult = cfg?.tipeResult === "PAGING" ? "PAGING" : "SHUFFLE";
  const allowDisabilitas = Boolean(cfg?.allowDisabilitas);

  const todayKey = getWibDateKey();
  const todayAlready = countTodayLiveApproved(todayKey);
  if (live && dailyMax > 0 && todayAlready >= dailyMax) {
    return {
      ok: false,
      error: `Batas harian sudah tercapai (${todayAlready.toLocaleString("id-ID")}/${dailyMax.toLocaleString("id-ID")} pada ${todayKey}). Naikkan Batas Harian atau tunggu besok.`,
    };
  }

  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const csvRel = path.join("data", `audit_supervisi_ms_${ts}.csv`);

  const args = [
    CLI_SCRIPT,
    "--token-file", TOKEN_FILE,
    "--concurrency", String(concurrency),
    "--delay-ms", String(delayMs),
    "--max", String(maxItems),
    "--daily-max", String(dailyMax),
    "--tipe-result", tipeResult,
    "--out", csvRel,
  ];
  if (creds?.username && creds?.password) {
    args.push("--creds-file", CREDS_FILE);
  }
  if (jabatanId) {
    args.push("--jabatan-id", jabatanId);
  }
  if (allowDisabilitas) {
    args.push("--allow-disabilitas");
  }
  if (live) {
    args.push("--live", "--yes");
  }

  runtime.stats = { queue: 0, done: 0, skip: 0, lock: 0, err: 0, speed: 0 };
  runtime.lastConfig = { live, concurrency, delayMs, maxItems, dailyMax, jabatanId, tipeResult, allowDisabilitas };
  runtime.todayBaseBeforeRun = todayAlready;
  runtime.todayKeyAtStart = todayKey;
  runtime.activeCsv = path.basename(csvRel);
  runtime.startedAt = Date.now();
  runtime.finishedAt = null;
  runtime.exitCode = null;
  runtime.stopping = false;
  runtime.mode = live ? "live" : "dry-run";

  pushLog(
    "info",
    `>>> Spawn CLI (${live ? "LIVE" : "DRY RUN"}) | concurrency=${concurrency} | delay=${delayMs}ms | max=${maxItems || "∞"} | dailyMax=${dailyMax || "∞"} | jabatan=${jabatanId || "SEMUA"}`
  );

  const child = spawn(process.execPath, args, {
    cwd: REPO_ROOT,
    stdio: ["ignore", "pipe", "pipe"],
  });

  runtime.child = child;
  runtime.pid = child.pid;
  runtime.running = true;

  attachLineReader(child.stdout, false);
  attachLineReader(child.stderr, true);

  child.on("error", (err) => {
    pushLog("error", `Gagal menjalankan child process: ${err?.message || err}`);
  });

  child.on("close", (code, signal) => {
    runtime.running = false;
    runtime.stopping = false;
    runtime.child = null;
    runtime.pid = null;
    runtime.finishedAt = Date.now();
    runtime.exitCode = code;
    runtime.mode = "idle";
    pushLog(code === 0 ? "ok" : "warn", `<<< Proses selesai (code=${code}, signal=${signal || "-"})`);
  });

  return { ok: true, pid: child.pid, activeCsv: runtime.activeCsv };
}

function stopRunner() {
  if (!runtime.running || !runtime.child) {
    return { ok: false, error: "Tidak ada proses yang sedang berjalan." };
  }
  runtime.stopping = true;
  pushLog("warn", `>>> Mengirim SIGTERM ke PID ${runtime.pid} (graceful unlock)...`);
  const target = runtime.child;
  try {
    target.kill("SIGTERM");
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
  const killTimer = setTimeout(() => {
    if (runtime.child === target && runtime.running) {
      pushLog("error", `>>> PID ${target.pid} tidak berhenti dalam 15s, mengirim SIGKILL...`);
      try {
        target.kill("SIGKILL");
      } catch {
        // ignore
      }
    }
  }, 15000);
  killTimer.unref?.();
  return { ok: true };
}

// --- Minimalist Clean Web UI ---
const DASHBOARD_HTML = `<!doctype html>
<html lang="id">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Auto Supervisi MS + UMUM — Dashboard</title>
<style>
  :root {
    --bg: #0b1120;
    --card: #111827;
    --card2: #1e293b;
    --border: #263244;
    --text: #e2e8f0;
    --muted: #94a3b8;
    --ok: #22c55e;
    --warn: #f59e0b;
    --err: #ef4444;
    --info: #38bdf8;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 20px;
    background: var(--bg);
    color: var(--text);
    font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
    font-size: 13px;
  }
  .wrap { max-width: 1120px; margin: 0 auto; display: flex; flex-direction: column; gap: 14px; }
  header {
    display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px;
    background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 14px 18px;
  }
  header h1 { margin: 0; font-size: 17px; color: #f8fafc; }
  .sub { color: var(--muted); font-size: 12px; margin-top: 2px; }
  .pill {
    display: inline-flex; align-items: center; gap: 6px; padding: 5px 12px;
    border-radius: 999px; font-weight: 700; font-size: 11px; letter-spacing: 0.4px;
    background: var(--card2); border: 1px solid var(--border);
  }
  .pill .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--muted); }
  .pill.dry { color: #fde68a; border-color: #b45309; background: rgba(245,158,11,0.12); }
  .pill.dry .dot { background: var(--warn); }
  .pill.live { color: #86efac; border-color: #15803d; background: rgba(34,197,94,0.15); }
  .pill.live .dot { background: var(--ok); }
  .pill.stop { color: #fca5a5; border-color: #b91c1c; background: rgba(239,68,68,0.15); }
  .pill.stop .dot { background: var(--err); }

  .kpis { display: grid; grid-template-columns: repeat(6, 1fr); gap: 10px; }
  @media (max-width: 820px) { .kpis { grid-template-columns: repeat(3, 1fr); } }
  .kpi {
    background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 12px;
    text-align: center;
  }
  .kpi .lbl { font-size: 11px; color: var(--muted); margin-bottom: 4px; }
  .kpi .val { font-size: 20px; font-weight: 700; font-variant-numeric: tabular-nums; }
  .val.ok { color: #4ade80; }
  .val.warn { color: #fbbf24; }
  .val.err { color: #f87171; }
  .val.info { color: #38bdf8; }

  .grid2 { display: grid; grid-template-columns: 1fr 1.25fr; gap: 14px; }
  @media (max-width: 820px) { .grid2 { grid-template-columns: 1fr; } }

  .card {
    background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 14px 16px;
    display: flex; flex-direction: column; gap: 10px;
  }
  .card h2 {
    margin: 0; font-size: 13px; text-transform: uppercase; letter-spacing: 0.6px; color: #cbd5e1;
    display: flex; align-items: center; justify-content: space-between;
  }
  .row { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
  label.f { display: flex; flex-direction: column; gap: 4px; font-size: 11px; color: var(--muted); }
  input[type="text"], input[type="password"], input[type="number"], select {
    background: #0f172a; color: #f8fafc; border: 1px solid #334155; border-radius: 7px;
    padding: 7px 9px; font-size: 12.5px; width: 100%;
  }
  input:focus, select:focus { outline: none; border-color: var(--info); }
  .chk { display: flex; align-items: center; gap: 7px; font-size: 12px; color: #cbd5e1; cursor: pointer; }
  .mode-box {
    display: grid; grid-template-columns: 1fr 1fr; gap: 8px;
  }
  .mode-btn {
    border: 1px solid #334155; background: #0f172a; color: #cbd5e1; border-radius: 8px;
    padding: 8px; cursor: pointer; text-align: center; font-weight: 600; font-size: 12px;
  }
  .mode-btn.active-dry { border-color: #f59e0b; background: rgba(245,158,11,0.14); color: #fde68a; }
  .mode-btn.active-live { border-color: #22c55e; background: rgba(34,197,94,0.16); color: #86efac; }
  .btns { display: flex; gap: 8px; flex-wrap: wrap; }
  button.btn {
    border: none; border-radius: 8px; padding: 9px 14px; font-weight: 700; font-size: 12.5px; cursor: pointer;
    color: #fff; background: #334155;
  }
  button.btn:disabled { opacity: 0.45; cursor: not-allowed; }
  button.start { background: #16a34a; flex: 1; }
  button.stop { background: #dc2626; flex: 1; }
  button.primary { background: #0284c7; }
  button.ghost { background: #1e293b; border: 1px solid #334155; color: #e2e8f0; padding: 6px 10px; font-size: 11.5px; }

  .log-box {
    height: 360px; overflow-y: auto; background: #020617; border: 1px solid #1e293b;
    border-radius: 8px; padding: 10px; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 11.5px; line-height: 1.5; white-space: pre-wrap; word-break: break-word;
  }
  .l-ok { color: #4ade80; }
  .l-warn { color: #fbbf24; }
  .l-error { color: #f87171; }
  .l-stats { color: #38bdf8; }
  .l-info { color: #cbd5e1; }
  .msg { font-size: 11.5px; min-height: 16px; color: var(--muted); }
  .csv-list { display: flex; flex-direction: column; gap: 6px; max-height: 160px; overflow-y: auto; }
  .csv-item {
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    background: #0f172a; border: 1px solid #1e293b; border-radius: 7px; padding: 6px 10px;
    font-size: 11.5px;
  }
  .csv-item a { color: #38bdf8; text-decoration: none; font-weight: 600; }
  .csv-item a:hover { text-decoration: underline; }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1>Auto Supervisi SETUJU (SELESAI - MS &bull; UMUM)</h1>
      <div class="sub">Runner headless SSC-ASN Kemenkum 2026 &mdash; <span id="metaLine">localhost only</span></div>
    </div>
    <div id="statusPill" class="pill"><span class="dot"></span><span id="statusText">IDLE</span></div>
  </header>

  <section class="kpis">
    <div class="kpi"><div class="lbl">Antrean</div><div class="val" id="kQueue">-</div></div>
    <div class="kpi"><div class="lbl" id="kDoneLbl">Setuju</div><div class="val ok" id="kDone">0</div></div>
    <div class="kpi"><div class="lbl">Skip</div><div class="val warn" id="kSkip">0</div></div>
    <div class="kpi"><div class="lbl">Lock Conflict</div><div class="val warn" id="kLock">0</div></div>
    <div class="kpi"><div class="lbl">Error</div><div class="val err" id="kErr">0</div></div>
    <div class="kpi"><div class="lbl">Kecepatan</div><div class="val info" id="kSpeed">0/s</div></div>
  </section>

  <section class="card" style="padding:10px 16px;gap:6px;">
    <div style="display:flex;align-items:center;justify-content:space-between;font-size:12px;">
      <span><b>Progress Hari Ini (WIB):</b> <span id="todayLabel" style="color:#cbd5e1;">-</span></span>
      <span id="todayPct" style="color:var(--muted);font-variant-numeric:tabular-nums;"></span>
    </div>
    <div style="height:8px;background:#0f172a;border:1px solid #1e293b;border-radius:999px;overflow:hidden;">
      <div id="todayBar" style="height:100%;width:0%;background:linear-gradient(90deg,#16a34a,#38bdf8);transition:width 0.3s ease;"></div>
    </div>
  </section>

  <section class="grid2">
    <div class="card">
      <h2>Kredensial SSO MyASN <span id="credBadge" style="font-size:10.5px;color:var(--muted);"></span></h2>
      <label class="f">NIP / Username
        <input type="text" id="cUser" placeholder="Masukkan NIP" autocomplete="off" />
      </label>
      <label class="f">Password <span style="font-size:10px;">(kosongkan jika tidak ingin mengubah)</span>
        <input type="password" id="cPass" placeholder="••••••••" autocomplete="new-password" />
      </label>
      <label class="f">Secret TOTP / URI otpauth:// <span style="font-size:10px;">(kosongkan jika tidak mengubah)</span>
        <input type="password" id="cTotp" placeholder="Base32 atau otpauth://totp/..." autocomplete="new-password" />
      </label>
      <div class="btns">
        <button class="btn primary" id="btnSaveCreds">Simpan Kredensial</button>
        <button class="btn ghost" id="btnTestLogin">Tes Login SSO</button>
      </div>
      <div class="msg" id="credMsg">Disimpan lokal di logs/sscasn_creds.json (mode 0600, di-.gitignore).</div>
    </div>

    <div class="card">
      <h2>Kontrol Runner</h2>
      <div class="mode-box">
        <button type="button" class="mode-btn active-dry" id="mDry">DRY RUN (Simulasi)</button>
        <button type="button" class="mode-btn" id="mLive">LIVE (SETUJU Sungguhan)</button>
      </div>
      <div class="row">
        <label class="f">Concurrency (worker)
          <input type="number" id="rConc" min="1" max="20" value="3" />
        </label>
        <label class="f">Delay antar pelamar (ms)
          <input type="number" id="rDelay" min="0" step="50" value="50" />
        </label>
      </div>
      <div class="row">
        <label class="f">Batas Harian / WIB (0 = tanpa batas)
          <input type="number" id="rDailyMax" min="0" step="100" value="0" />
        </label>
        <label class="f">Batas Max per Run (0 = semua)
          <input type="number" id="rMax" min="0" step="1" value="0" />
        </label>
      </div>
      <div class="row">
        <label class="f">Tipe Urutan
          <select id="rTipe">
            <option value="SHUFFLE">SHUFFLE (acak)</option>
            <option value="PAGING">PAGING (urut)</option>
          </select>
        </label>
        <label class="f">Filter Jabatan (opsional)
          <select id="rJabPreset">
            <option value="">SEMUA JABATAN</option>
            <option value="8ae482884fde72e4014fdf1f1abe3f3c">PENGADMINISTRASI PERKANTORAN</option>
            <option value="__custom__">Custom Jabatan ID...</option>
          </select>
        </label>
      </div>
      <input type="text" id="rJabCustom" placeholder="UUID jabatan" style="display:none;margin-top:-4px;" />
      <label class="chk">
        <input type="checkbox" id="rDisab" />
        <span>Izinkan UMUM - Disabilitas (default: skip &amp; unlock)</span>
      </label>
      <div class="btns">
        <button class="btn start" id="btnStart">Mulai</button>
        <button class="btn stop" id="btnStop" disabled>Stop (Aman)</button>
      </div>
      <div class="msg" id="runMsg"></div>
    </div>
  </section>

  <section class="card">
    <h2>
      <span>Log Live</span>
      <span style="display:flex;align-items:center;gap:8px;text-transform:none;letter-spacing:0;">
        <input type="text" id="logFilter" placeholder="Filter log..." style="width:160px;padding:4px 8px;font-size:11.5px;" />
        <label class="chk" style="font-size:11px;"><input type="checkbox" id="autoScroll" checked /> Auto-scroll</label>
        <button class="btn ghost" id="btnClearLog">Clear</button>
      </span>
    </h2>
    <div class="log-box" id="logBox"></div>
  </section>

  <section class="card">
    <h2>Audit Log CSV (data/)</h2>
    <div class="csv-list" id="csvList"><div class="msg">Belum ada file audit CSV.</div></div>
  </section>
</div>

<script>
(() => {
  let selectedLive = false;
  let lastSeq = 0;
  let allLogs = [];
  let loadedUserOnce = false;

  const $ = (id) => document.getElementById(id);

  function setModeUI(isLive) {
    selectedLive = Boolean(isLive);
    $("mDry").className = "mode-btn" + (!selectedLive ? " active-dry" : "");
    $("mLive").className = "mode-btn" + (selectedLive ? " active-live" : "");
    $("btnStart").textContent = selectedLive ? "Mulai LIVE (SETUJU)" : "Mulai DRY RUN";
    $("btnStart").style.background = selectedLive ? "#16a34a" : "#d97706";
  }

  $("mDry").onclick = () => setModeUI(false);
  $("mLive").onclick = () => setModeUI(true);
  $("rJabPreset").onchange = () => {
    $("rJabCustom").style.display = $("rJabPreset").value === "__custom__" ? "block" : "none";
  };

  function getJabatanId() {
    const v = $("rJabPreset").value;
    return v === "__custom__" ? $("rJabCustom").value.trim() : v;
  }

  function renderLogs() {
    const q = $("logFilter").value.trim().toLowerCase();
    const filtered = q ? allLogs.filter((l) => l.text.toLowerCase().includes(q)) : allLogs;
    const box = $("logBox");
    box.innerHTML = filtered
      .map((l) => {
        const hasPrefixTs = /^\[\d{2}[:.]\d{2}[:.]\d{2}\]\s*/.test(l.text);
        const line = hasPrefixTs ? l.text : "[" + l.ts + "] " + l.text;
        return '<div class="l-' + l.level + '">' + esc(line) + "</div>";
      })
      .join("");
    if ($("autoScroll").checked) {
      box.scrollTop = box.scrollHeight;
    }
  }

  function esc(s) {
    return String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  $("logFilter").oninput = renderLogs;

  $("btnClearLog").onclick = async () => {
    await fetch("/api/logs/clear", { method: "POST" });
    allLogs = [];
    renderLogs();
  };

  $("btnSaveCreds").onclick = async () => {
    $("credMsg").textContent = "Menyimpan...";
    const r = await fetch("/api/creds", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        username: $("cUser").value.trim(),
        password: $("cPass").value,
        totpSecret: $("cTotp").value.trim(),
      }),
    });
    const d = await r.json();
    if (d.ok) {
      $("cPass").value = "";
      $("cTotp").value = "";
      $("credMsg").textContent = "Tersimpan aman (mode 0600).";
      $("credMsg").style.color = "#4ade80";
    } else {
      $("credMsg").textContent = "Gagal: " + (d.error || "unknown");
      $("credMsg").style.color = "#f87171";
    }
    await poll();
  };

  $("btnTestLogin").onclick = async () => {
    $("btnTestLogin").disabled = true;
    $("credMsg").textContent = "Menguji login SSO MyASN...";
    $("credMsg").style.color = "#38bdf8";
    try {
      const r = await fetch("/api/test-login", { method: "POST" });
      const d = await r.json();
      if (d.ok) {
        $("credMsg").textContent = "Login berhasil: " + (d.nama || "-") + " (token di-cache)";
        $("credMsg").style.color = "#4ade80";
      } else {
        $("credMsg").textContent = "Login gagal: " + (d.error || "unknown");
        $("credMsg").style.color = "#f87171";
      }
    } catch (e) {
      $("credMsg").textContent = "Error: " + e.message;
      $("credMsg").style.color = "#f87171";
    } finally {
      $("btnTestLogin").disabled = false;
      await poll();
    }
  };

  $("btnStart").onclick = async () => {
    const cfg = {
      live: selectedLive,
      concurrency: Number($("rConc").value) || 1,
      delayMs: Number($("rDelay").value) || 0,
      maxItems: Number($("rMax").value) || 0,
      dailyMax: Math.max(0, Math.floor(Number($("rDailyMax").value) || 0)),
      jabatanId: getJabatanId(),
      tipeResult: $("rTipe").value,
      allowDisabilitas: $("rDisab").checked,
    };
    if (cfg.live) {
      const jabLbl = $("rJabPreset").selectedOptions[0]?.textContent || cfg.jabatanId || "SEMUA";
      const ok = window.confirm(
        "KONFIRMASI MODE LIVE!\\n\\n" +
        "Status: SELESAI - MS | Formasi: UMUM\\n" +
        "Jabatan: " + jabLbl + "\\n" +
        "Concurrency: " + cfg.concurrency + " | Delay: " + cfg.delayMs + "ms\\n" +
        "Batas Harian: " + (cfg.dailyMax ? cfg.dailyMax.toLocaleString("id-ID") : "Tanpa batas") +
        " | Batas per Run: " + (cfg.maxItems ? cfg.maxItems.toLocaleString("id-ID") : "Tanpa batas") + "\\n\\n" +
        "Tindakan SETUJU tidak dapat dibatalkan. Lanjutkan?"
      );
      if (!ok) return;
    }
    const r = await fetch("/api/start", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(cfg),
    });
    const d = await r.json();
    $("runMsg").textContent = d.ok ? "Berjalan (PID " + d.pid + ")" : "Gagal: " + (d.error || "");
    $("runMsg").style.color = d.ok ? "#4ade80" : "#f87171";
    await poll();
  };

  $("btnStop").onclick = async () => {
    const r = await fetch("/api/stop", { method: "POST" });
    const d = await r.json();
    $("runMsg").textContent = d.ok ? "Menghentikan dengan aman (unlock aktif)..." : (d.error || "");
    $("runMsg").style.color = "#fbbf24";
    await poll();
  };

  async function poll() {
    try {
      const r = await fetch("/api/status?since=" + lastSeq);
      const d = await r.json();

      if (d.resetLogs) {
        allLogs = [];
        lastSeq = 0;
      }
      if (Array.isArray(d.logs) && d.logs.length) {
        for (const l of d.logs) {
          allLogs.push(l);
          if (l.seq > lastSeq) lastSeq = l.seq;
        }
        if (allLogs.length > 600) allLogs.splice(0, allLogs.length - 600);
        renderLogs();
      }

      const pill = $("statusPill");
      const stTxt = $("statusText");
      if (d.stopping) {
        pill.className = "pill stop"; stTxt.textContent = "STOPPING";
      } else if (d.running && d.mode === "live") {
        pill.className = "pill live"; stTxt.textContent = "RUNNING • LIVE";
      } else if (d.running) {
        pill.className = "pill dry"; stTxt.textContent = "RUNNING • DRY RUN";
      } else {
        pill.className = "pill"; stTxt.textContent = "IDLE";
      }

      const metaParts = ["localhost only"];
      if (d.pid) metaParts.push("PID " + d.pid);
      if (d.elapsedSec > 0) metaParts.push(d.elapsedSec + "s");
      if (d.activeCsv) metaParts.push(d.activeCsv);
      $("metaLine").textContent = metaParts.join(" • ");

      $("kQueue").textContent = d.stats.queue ? Number(d.stats.queue).toLocaleString("id-ID") : "-";
      $("kDoneLbl").textContent = d.mode === "dry-run" || (!d.running && !d.lastConfig?.live) ? "Dry-Run Match" : "Setuju";
      $("kDone").textContent = Number(d.stats.done || 0).toLocaleString("id-ID");
      $("kSkip").textContent = String(d.stats.skip || 0);
      $("kLock").textContent = String(d.stats.lock || 0);
      $("kErr").textContent = String(d.stats.err || 0);
      $("kSpeed").textContent = (Number(d.stats.speed || 0)).toFixed(2) + "/s";

      const td = d.today || { date: "-", count: 0, dailyMax: 0 };
      const inputDailyMax = Math.max(0, Math.floor(Number($("rDailyMax").value) || 0));
      const shownDailyMax = d.running ? Number(td.dailyMax || 0) : inputDailyMax;
      if (shownDailyMax > 0) {
        const pct = Math.min(100, (td.count / shownDailyMax) * 100);
        $("todayLabel").textContent = td.count.toLocaleString("id-ID") + " / " + shownDailyMax.toLocaleString("id-ID") + " (" + td.date + ")";
        $("todayPct").textContent = pct.toFixed(1) + "%";
        $("todayBar").style.width = pct.toFixed(1) + "%";
      } else {
        $("todayLabel").textContent = td.count.toLocaleString("id-ID") + " SETUJU (tanpa batas harian • " + td.date + ")";
        $("todayPct").textContent = "";
        $("todayBar").style.width = "0%";
      }

      $("btnStart").disabled = d.running;
      $("btnStop").disabled = !d.running;

      const c = d.creds || {};
      if (!loadedUserOnce && c.username) {
        $("cUser").value = c.username;
        loadedUserOnce = true;
      }
      $("credBadge").textContent = c.configured
        ? (c.hasTotpSecret ? "✓ Tersimpan + TOTP" : "✓ Tersimpan (tanpa TOTP)")
        : (c.tokenCached ? "Token cached" : "Belum diisi");
      $("credBadge").style.color = c.configured || c.tokenCached ? "#4ade80" : "#fbbf24";

      const csvs = d.csvFiles || [];
      $("csvList").innerHTML = csvs.length
        ? csvs.map((f) => {
            const kb = (f.sizeBytes / 1024).toFixed(1);
            const enc = encodeURIComponent(f.name);
            return '<div class="csv-item"><span><b>' + esc(f.name) + '</b> <span style="color:var(--muted);">(' + kb + ' KB)</span></span><span style="display:flex;gap:10px;white-space:nowrap;"><a href="/api/csv/download?file=' + enc + '&excel=1">Excel/Calc</a><a href="/api/csv/download?file=' + enc + '" style="color:var(--muted);">CSV Raw</a></span></div>';
          }).join("")
        : '<div class="msg">Belum ada file audit CSV.</div>';
    } catch {
      $("statusText").textContent = "OFFLINE";
    }
  }

  setModeUI(false);
  poll();
  setInterval(poll, 1200);
})();
</script>
</body>
</html>`;

const ALLOWED_HOSTS = new Set([`127.0.0.1:${OPTS.port}`, `localhost:${OPTS.port}`]);
const ALLOWED_ORIGINS = new Set([`http://127.0.0.1:${OPTS.port}`, `http://localhost:${OPTS.port}`]);

// --- HTTP Server ---
const server = http.createServer(async (req, res) => {
  try {
    const hostHdr = String(req.headers.host || "").toLowerCase();
    if (hostHdr && !ALLOWED_HOSTS.has(hostHdr)) {
      sendJson(res, 403, { ok: false, error: "Host tidak diizinkan." });
      return;
    }
    if (req.method === "POST") {
      const originHdr = String(req.headers.origin || "").toLowerCase();
      const secFetchSite = String(req.headers["sec-fetch-site"] || "").toLowerCase();
      if ((originHdr && !ALLOWED_ORIGINS.has(originHdr)) || secFetchSite === "cross-site") {
        sendJson(res, 403, { ok: false, error: "Cross-origin POST diblokir (CSRF guard)." });
        return;
      }
    }

    const u = new URL(req.url || "/", `http://${OPTS.host}:${OPTS.port}`);
    const pathname = u.pathname;

    if (req.method === "GET" && pathname === "/") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(DASHBOARD_HTML);
      return;
    }

    if (req.method === "GET" && pathname === "/api/status") {
      const since = Math.max(0, Number(u.searchParams.get("since") || 0));
      const resetLogs = since > runtime.seq;
      const logs = resetLogs ? runtime.logs : runtime.logs.filter((l) => l.seq > since);
      const elapsedSec = runtime.startedAt
        ? Math.floor(((runtime.finishedAt || Date.now()) - runtime.startedAt) / 1000)
        : 0;
      sendJson(res, 200, {
        running: runtime.running,
        stopping: runtime.stopping,
        pid: runtime.pid,
        mode: runtime.mode,
        elapsedSec,
        exitCode: runtime.exitCode,
        activeCsv: runtime.activeCsv,
        lastConfig: runtime.lastConfig,
        stats: runtime.stats,
        today: getTodaySummary(),
        creds: getCredsMeta(),
        csvFiles: listCsvFiles(),
        resetLogs,
        logs,
      });
      return;
    }

    if (req.method === "POST" && pathname === "/api/creds") {
      const body = await readJsonBody(req);
      const prev = readCredsRaw() || { username: "", password: "", totpSecret: "" };
      const username = typeof body.username === "string" && body.username.trim()
        ? body.username.trim()
        : prev.username;
      const password = typeof body.password === "string" && body.password.length > 0
        ? body.password
        : prev.password;
      const totpSecret = typeof body.totpSecret === "string" && body.totpSecret.trim().length > 0
        ? body.totpSecret.trim()
        : prev.totpSecret;
      if (!username || !password) {
        sendJson(res, 400, { ok: false, error: "Username dan password wajib diisi." });
        return;
      }
      const tmp = `${CREDS_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ username, password, totpSecret }, null, 2) + "\n", { mode: 0o600 });
      fs.renameSync(tmp, CREDS_FILE);
      pushLog("info", `Kredensial SSO diperbarui untuk username=${username}`);
      sendJson(res, 200, { ok: true, creds: getCredsMeta() });
      return;
    }

    if (req.method === "POST" && pathname === "/api/test-login") {
      const creds = readCredsRaw();
      if (!creds?.username || !creds?.password) {
        sendJson(res, 400, { ok: false, error: "Simpan kredensial SSO terlebih dahulu." });
        return;
      }
      try {
        const auth = await loginSsoHeadless({
          ...creds,
          onLog: (m) => pushLog("info", `[TestLogin] ${m}`),
        });
        saveTokenSafe(auth.accessToken);
        const nama = auth.userPrincipal?.nama || creds.username;
        pushLog("ok", `[TestLogin] Berhasil login SSO: ${nama}`);
        sendJson(res, 200, { ok: true, nama });
      } catch (e) {
        pushLog("error", `[TestLogin] Gagal: ${e?.message || e}`);
        sendJson(res, 400, { ok: false, error: String(e?.message || e) });
      }
      return;
    }

    if (req.method === "POST" && pathname === "/api/start") {
      const body = await readJsonBody(req);
      const out = startRunner(body);
      sendJson(res, out.ok ? 200 : 409, out);
      return;
    }

    if (req.method === "POST" && pathname === "/api/stop") {
      const out = stopRunner();
      sendJson(res, out.ok ? 200 : 409, out);
      return;
    }

    if (req.method === "POST" && pathname === "/api/logs/clear") {
      runtime.logs = [];
      runtime.seq = 0;
      sendJson(res, 200, { ok: true });
      return;
    }

    if (req.method === "GET" && pathname === "/api/csv/download") {
      const rawName = String(u.searchParams.get("file") || "");
      const safeName = path.basename(rawName);
      if (!safeName || safeName !== rawName || !/^audit_supervisi_ms_.*\.csv$/i.test(safeName)) {
        sendJson(res, 400, { ok: false, error: "Nama file tidak valid." });
        return;
      }
      const fullPath = path.join(DATA_DIR, safeName);
      if (!fs.existsSync(fullPath)) {
        sendJson(res, 404, { ok: false, error: "File tidak ditemukan." });
        return;
      }
      const isExcel = u.searchParams.get("excel") === "1";
      if (isExcel) {
        const raw = fs.readFileSync(fullPath, "utf8");
        const safeCsv = toExcelSafeCsv(raw);
        const dlName = safeName.replace(/\.csv$/i, "-excel.csv");
        res.writeHead(200, {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": `attachment; filename="${dlName}"`,
          "cache-control": "no-store",
        });
        res.end(safeCsv);
        return;
      }
      res.writeHead(200, {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${safeName}"`,
      });
      fs.createReadStream(fullPath).pipe(res);
      return;
    }

    sendJson(res, 404, { ok: false, error: "Not found" });
  } catch (err) {
    sendJson(res, 500, { ok: false, error: String(err?.message || err) });
  }
});

server.listen(OPTS.port, OPTS.host, () => {
  console.log(`Dashboard Auto Supervisi berjalan di http://${OPTS.host}:${OPTS.port}`);
  console.log(`Hanya dapat diakses dari komputer ini (127.0.0.1). Tekan Ctrl+C untuk keluar.`);
});

function shutdown(sig) {
  console.log(`\nMenerima ${sig}, menutup dashboard...`);
  if (runtime.running && runtime.child) {
    const child = runtime.child;
    try {
      child.kill("SIGTERM");
    } catch {
      // ignore
    }
    child.once("close", () => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref?.();
    return;
  }
  server.close(() => process.exit(0));
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
