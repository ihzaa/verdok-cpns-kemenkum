import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sidepanelCode = fs.readFileSync(path.join(__dirname, "sidepanel.js"), "utf8");
const sidepanelHtml = fs.readFileSync(path.join(__dirname, "sidepanel.html"), "utf8");

function createStubEl(id) {
  const classes = new Set();
  const children = [];
  const attrs = new Map();
  return {
    id,
    textContent: "",
    className: "",
    title: "",
    dataset: {},
    children,
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.get(k); },
    appendChild(child) { children.push(child); return child; },
    classList: {
      add(c) { classes.add(c); },
      remove(c) { classes.delete(c); },
      contains(c) { return classes.has(c); },
      toggle(c, force) {
        const next = typeof force === "boolean" ? force : !classes.has(c);
        if (next) classes.add(c);
        else classes.delete(c);
        return next;
      },
    },
    addEventListener() {},
  };
}

function loadSidepanelHarness() {
  const elements = new Map([
    ["dailyCounterDate", createStubEl("dailyCounterDate")],
    ["dailyCounterTotal", createStubEl("dailyCounterTotal")],
    ["dailyCounterMs", createStubEl("dailyCounterMs")],
    ["dailyCounterTms", createStubEl("dailyCounterTms")],
    ["dailyCounterMeta", createStubEl("dailyCounterMeta")],
    ["btnResetDailyCounter", createStubEl("btnResetDailyCounter")],
    ["btnToggleDailyLog", createStubEl("btnToggleDailyLog")],
    ["dailyCounterLogPanel", createStubEl("dailyCounterLogPanel")],
    ["dailyLogCount", createStubEl("dailyLogCount")],
    ["dailyLogList", createStubEl("dailyLogList")],
  ]);
  const storageData = {};
  const sandbox = {
    window: {},
    document: {
      getElementById: (id) => elements.get(id) || null,
      createElement: (tag) => createStubEl(tag),
      querySelectorAll: () => [],
    },
    chrome: {
      runtime: { getURL: (p) => p },
      storage: {
        local: {
          get: () => {},
          set: (obj) => Object.assign(storageData, obj),
        },
      },
    },
    fetch: () => new Promise(() => {}),
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    performance: { now: () => 0 },
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(sidepanelCode, ctx);
  return { sp: ctx, elements, storageData };
}

test("sidepanel.html includes the daily counter card in tab-verif", () => {
  assert.match(sidepanelHtml, /id="dailyCounterCard"/);
  assert.match(sidepanelHtml, /id="dailyCounterTotal"/);
  assert.match(sidepanelHtml, /id="dailyCounterMs"/);
  assert.match(sidepanelHtml, /id="dailyCounterTms"/);
  assert.doesNotMatch(sidepanelHtml, /id="dailyCounterWarn"/);
  assert.match(sidepanelHtml, /id="btnResetDailyCounter"/);
});

test("getDailyCounterDateKey uses local date components (no UTC shift)", () => {
  const { sp } = loadSidepanelHarness();
  const localMorning = new Date(2026, 11, 19, 0, 30, 0); // 19 Des 2026 00:30 local
  assert.equal(sp.getDailyCounterDateKey(localMorning), "2026-12-19");
  assert.equal(sp.formatDailyCounterDateLabel("2026-12-19"), "19 Des 2026");
});

test("recordDailyProcessed counts unique applicants, updates status in place, and persists", () => {
  const { sp, elements, storageData } = loadSidepanelHarness();
  const now = new Date(2026, 11, 19, 10, 0, 0);

  sp.recordDailyProcessed({ nik: "3201001", hasTms: false, hasWarn: false, mode: "slta" }, now);
  sp.recordDailyProcessed({ nik: "3201002", hasTms: true, hasWarn: false, mode: "slta" }, now);
  sp.recordDailyProcessed({ noRegister: "REG-3", hasTms: false, hasWarn: true, mode: "s1" }, now);

  // Re-scanning 3201001 should NOT increment total, and should update MS -> TMS
  const stats = sp.recordDailyProcessed({ nik: "3201001", hasTms: true, hasWarn: false, mode: "slta" }, now);

  assert.equal(stats.total, 3);
  assert.equal(stats.ms, 1);
  assert.equal(stats.tms, 2);
  assert.equal(stats.slta, 2);
  assert.equal(stats.s1, 1);

  assert.equal(elements.get("dailyCounterTotal").textContent, "3");
  assert.equal(elements.get("dailyCounterMs").textContent, "1 MS");
  assert.equal(elements.get("dailyCounterTms").textContent, "2 TMS");
  assert.equal(elements.get("dailyCounterMeta").textContent, "SLTA: 2 • S-1: 1");
  assert.equal(elements.get("dailyCounterMeta").classList.contains("hidden"), false);
  assert.equal(elements.get("btnResetDailyCounter").classList.contains("hidden"), false);

  assert.equal(storageData.dailyProcessedCounter.date, "2026-12-19");
  assert.equal(Object.keys(storageData.dailyProcessedCounter.items).length, 3);
});

test("date rollover archives previous day total into yesterday and resets counts to 0", () => {
  const { sp, elements } = loadSidepanelHarness();
  const day1 = new Date(2026, 11, 18, 23, 50, 0);
  const day2 = new Date(2026, 11, 19, 0, 5, 0);

  sp.recordDailyProcessed({ nik: "111", hasTms: false, hasWarn: false, mode: "slta" }, day1);
  sp.recordDailyProcessed({ nik: "222", hasTms: true, hasWarn: false, mode: "s1" }, day1);

  // Hydrate or render on the next local day
  const stats = sp.renderDailyCounter(day2);
  assert.equal(stats.total, 0);
  assert.equal(stats.yesterday.date, "2026-12-18");
  assert.equal(stats.yesterday.total, 2);
  assert.equal(elements.get("dailyCounterTotal").textContent, "0");
  assert.equal(elements.get("dailyCounterDate").textContent, "19 Des 2026");
  assert.equal(elements.get("dailyCounterMeta").textContent, "Kemarin: 2");
  assert.equal(elements.get("btnResetDailyCounter").classList.contains("hidden"), true);
});

test("loadDailyCounterFromStorage restores today's state and resetDailyCounter clears today only", () => {
  const { sp } = loadSidepanelHarness();
  const today = new Date(2026, 11, 19, 14, 0, 0);

  sp.loadDailyCounterFromStorage(
    {
      date: "2026-12-19",
      items: {
        "3201001": { status: "MS", mode: "slta", at: 1000 },
        "3201002": { status: "TMS", mode: "s1", at: 2000 },
        "3201003": { status: "WARN", mode: "slta", at: 3000 },
      },
      yesterday: { date: "2026-12-18", total: 15 },
    },
    today
  );

  let stats = sp.getDailyCounterStats(today);
  assert.equal(stats.total, 3);
  assert.equal(stats.ms, 2);
  assert.equal(stats.tms, 1);
  assert.equal(stats.yesterday.total, 15);

  stats = sp.resetDailyCounter(today);
  assert.equal(stats.total, 0);
  assert.equal(stats.yesterday.total, 15);
});

test("sidepanel.js only syncs counter via storage and does not count on OCR scan", () => {
  assert.doesNotMatch(sidepanelCode, /recordDailyProcessed\(\{/);
  assert.match(sidepanelCode, /chrome\?\.storage\?\.onChanged\?\.addListener/);
  assert.match(sidepanelCode, /changes\?\.\[DAILY_COUNTER_STORAGE_KEY\]/);
});

test("content.js records daily counter on SUBMIT VERIFIKASI and respects guard/cancel/close", () => {
  const contentCode = fs.readFileSync(path.join(__dirname, "content.js"), "utf8");
  const bgCode = fs.readFileSync(path.join(__dirname, "background.js"), "utf8");
  assert.match(contentCode, /const DAILY_COUNTER_STORAGE_KEY = "dailyProcessedCounter"/);
  assert.match(contentCode, /if \(\/\\bSUBMIT\\s\+VERIFIKASI\\b\/i\.test\(rawLabel\)\)/);
  assert.match(contentCode, /if \(evt\?\.defaultPrevented\) return;/);
  assert.match(contentCode, /status: docSummary\.anyInvalid \? "TMS" : "MS"/);
  assert.match(contentCode, /source: "submit"/);
  assert.match(contentCode, /VERDOK_DAILY_SUBMIT_COMMIT/);
  assert.match(contentCode, /reconcilePendingDetailSubmitFromStorage\(\);/);
  assert.match(contentCode, /clearPendingDetailSubmit\(\);/);
  assert.match(contentCode, /commitPendingDetailSubmitIfActive\(\);/);
  assert.match(bgCode, /if \(msg\?\.type === "VERDOK_DAILY_SUBMIT_COMMIT"\)/);
  assert.match(bgCode, /chrome\.storage\.local\.remove\("verdokPendingDetailSubmit"\)/);
});

test("sidepanel.html includes collapsible daily counter log controls", () => {
  assert.match(sidepanelHtml, /id="btnToggleDailyLog"/);
  assert.match(sidepanelHtml, /id="dailyCounterLogPanel"/);
  assert.match(sidepanelHtml, /id="dailyLogSearch"/);
  assert.match(sidepanelHtml, /id="dailyLogList"/);
  assert.match(sidepanelHtml, /id="btnExportDailyLog"/);
});

test("daily log sorts newest first, filters by status/query, renders rows, and builds CSV", () => {
  const { sp, elements } = loadSidepanelHarness();
  const t1 = new Date(2026, 11, 22, 8, 5, 3);
  const t2 = new Date(2026, 11, 22, 11, 34, 9);
  const t3 = new Date(2026, 11, 22, 11, 45, 59);

  sp.recordDailyProcessed({ nik: "3201000000000001", hasTms: false, mode: "slta" }, t1);
  sp.recordDailyProcessed({ nik: "3201000000000002", hasTms: true, mode: "s1" }, t2);
  sp.recordDailyProcessed({ nik: "3201000000000003", hasTms: false, mode: "slta" }, t3);

  assert.equal(sp.formatDailyLogTime(t1.getTime()), "08:05:03");
  assert.equal(sp.formatDailyLogTime(0), "—");

  const all = sp.getDailyCounterLogEntries({ filter: "ALL", query: "" }, t3);
  assert.deepEqual(
    Array.from(all, (r) => r.key),
    ["3201000000000003", "3201000000000002", "3201000000000001"]
  );

  const onlyTms = sp.getDailyCounterLogEntries({ filter: "TMS", query: "" }, t3);
  assert.equal(onlyTms.length, 1);
  assert.equal(onlyTms[0].key, "3201000000000002");

  const byTime = sp.getDailyCounterLogEntries({ filter: "ALL", query: "11:34" }, t3);
  assert.equal(byTime.length, 1);
  assert.equal(byTime[0].key, "3201000000000002");

  // Collapsed by default: no DOM rows rendered
  assert.equal(elements.get("dailyCounterLogPanel").classList.contains("hidden"), true);
  assert.equal(elements.get("dailyLogList").children.length, 0);

  // Expanding renders 3 rows newest first
  sp.setDailyLogOpen(true, t3);
  assert.equal(elements.get("dailyCounterLogPanel").classList.contains("hidden"), false);
  assert.equal(elements.get("btnToggleDailyLog").textContent, "Tutup Log");
  assert.equal(elements.get("btnToggleDailyLog").getAttribute("aria-expanded"), "true");
  assert.equal(elements.get("dailyLogList").children.length, 3);
  assert.equal(elements.get("dailyLogList").children[0].children[0].textContent, "3201000000000003");
  assert.equal(elements.get("dailyLogList").children[0].children[1].children[2].textContent, "11:45:59");
  assert.match(elements.get("dailyLogCount").textContent, /3 entri hari ini/);

  const csv = sp.buildDailyCounterCsv(all, "2026-12-22");
  assert.equal(
    csv,
    [
      "tanggal,jam,key,status,mode",
      "2026-12-22,11:45:59,3201000000000003,MS,SLTA",
      "2026-12-22,11:34:09,3201000000000002,TMS,S-1",
      "2026-12-22,08:05:03,3201000000000001,MS,SLTA",
    ].join("\r\n")
  );
});
