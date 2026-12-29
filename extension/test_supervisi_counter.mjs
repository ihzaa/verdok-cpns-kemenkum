import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sidepanelCode = fs.readFileSync(path.join(__dirname, "sidepanel.js"), "utf8");
const sidepanelHtml = fs.readFileSync(path.join(__dirname, "sidepanel.html"), "utf8");
const contentCode = fs.readFileSync(path.join(__dirname, "content.js"), "utf8");
const backgroundCode = fs.readFileSync(path.join(__dirname, "background.js"), "utf8");

function createStubEl(id) {
  const classes = new Set();
  const children = [];
  const attrs = new Map();
  const listeners = new Map();
  return {
    id,
    textContent: "",
    className: "",
    title: "",
    value: "",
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
    addEventListener(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    dispatchEvent(ev) {
      for (const fn of listeners.get(ev?.type) || []) fn(ev);
    },
  };
}

function loadSupervisiCounterHarness() {
  const marker = "// ==================== TAB 2: SUPERVISI CONTROLLER ====================";
  const idx = sidepanelCode.indexOf(marker);
  assert.ok(idx >= 0, "Supervisi controller marker must exist");
  const supCode = sidepanelCode.slice(idx);

  const elements = new Map([
    ["tab-supervisi", createStubEl("tab-supervisi")],
    ["supDailyCounterCard", createStubEl("supDailyCounterCard")],
    ["supDailyCounterDate", createStubEl("supDailyCounterDate")],
    ["supDailyCounterTotal", createStubEl("supDailyCounterTotal")],
    ["supDailyCounterSetuju", createStubEl("supDailyCounterSetuju")],
    ["supDailyCounterKoreksi", createStubEl("supDailyCounterKoreksi")],
    ["supDailyCounterMeta", createStubEl("supDailyCounterMeta")],
    ["supBtnResetDailyCounter", createStubEl("supBtnResetDailyCounter")],
    ["supBtnToggleDailyLog", createStubEl("supBtnToggleDailyLog")],
    ["supDailyCounterLogPanel", createStubEl("supDailyCounterLogPanel")],
    ["supDailyLogSearch", createStubEl("supDailyLogSearch")],
    ["supDailyLogCount", createStubEl("supDailyLogCount")],
    ["supDailyLogList", createStubEl("supDailyLogList")],
    ["supBtnExportDailyLog", createStubEl("supBtnExportDailyLog")],
  ]);
  const storageData = {};
  const onChangedListeners = [];
  const sandbox = {
    $: (id) => elements.get(id) || null,
    RULES: { jabatan: [] },
    OCR_SERVER: "http://127.0.0.1:8765",
    showToast: () => {},
    document: {
      addEventListener() {},
      createElement: (tag) => createStubEl(tag),
      querySelectorAll: () => [],
    },
    window: {},
    chrome: {
      runtime: { onMessage: { addListener() {} } },
      tabs: { query: async () => [], onRemoved: { addListener() {} }, onActivated: { addListener() {} } },
      storage: {
        local: {
          get: (_k, cb) => cb?.({ ...storageData }),
          set: (obj) => Object.assign(storageData, obj),
        },
        onChanged: {
          addListener: (fn) => onChangedListeners.push(fn),
        },
      },
    },
    URL, Date, RegExp, Map, Set, Array, Object, String, Number, Boolean, Math, Promise, JSON,
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => {}, console,
  };
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(supCode, ctx);
  return { sp: ctx, elements, storageData, onChangedListeners };
}

function makeContentNode(tag = "DIV", props = {}) {
  const children = [];
  const attrs = new Map();
  const classes = new Set((props.className || "").split(/\s+/).filter(Boolean));
  const listeners = new Map();
  const node = {
    tagName: tag.toUpperCase(),
    nodeType: 1,
    id: props.id || "",
    innerText: props.innerText || "",
    textContent: props.textContent ?? props.innerText ?? "",
    value: props.value || "",
    disabled: Boolean(props.disabled),
    readOnly: Boolean(props.readOnly),
    hidden: Boolean(props.hidden),
    offsetParent: props.offsetParent === undefined ? {} : props.offsetParent,
    parentElement: null,
    dataset: { ...(props.dataset || {}) },
    style: { ...(props.style || {}) },
    children,
    childNodes: children,
    classList: {
      add: (...cs) => cs.forEach((c) => classes.add(c)),
      remove: (...cs) => cs.forEach((c) => classes.delete(c)),
      contains: (c) => classes.has(c),
      toggle: (c, f) => (f === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : f ? classes.add(c) : classes.delete(c)),
    },
    get className() { return [...classes].join(" "); },
    set className(v) { classes.clear(); String(v || "").split(/\s+/).filter(Boolean).forEach((c) => classes.add(c)); },
    appendChild(ch) {
      ch.parentElement = node;
      children.push(ch);
      return ch;
    },
    remove() {
      if (node.parentElement) {
        const idx = node.parentElement.children.indexOf(node);
        if (idx >= 0) node.parentElement.children.splice(idx, 1);
      }
      node.parentElement = null;
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === "id") node.id = String(v);
      if (k === "class") node.className = String(v);
    },
    getAttribute(k) {
      if (k === "id") return node.id;
      if (k === "class") return node.className;
      return attrs.get(k) ?? null;
    },
    hasAttribute(k) { return attrs.has(k); },
    addEventListener(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    closest(sel) {
      const parts = String(sel || "").split(",").map((s) => s.trim()).filter(Boolean);
      let cur = node;
      while (cur) {
        if (parts.some((p) => matchSimple(cur, p))) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    querySelectorAll(sel) {
      const out = [];
      const parts = sel.split(",").map((s) => s.trim());
      const walk = (n) => {
        for (const ch of n.children || []) {
          if (parts.some((p) => matchSimple(ch, p))) out.push(ch);
          walk(ch);
        }
      };
      walk(node);
      return out;
    },
    querySelector(sel) { return node.querySelectorAll(sel)[0] || null; },
  };
  if (props.role) node.setAttribute("role", props.role);
  return node;
}

function matchSimple(el, sel) {
  if (!el || !sel) return false;
  const s = sel.trim();
  if (s === "button") return el.tagName === "BUTTON";
  if (s === "a") return el.tagName === "A";
  if (s === "textarea") return el.tagName === "TEXTAREA";
  if (s === '[role="dialog"]') return el.getAttribute?.("role") === "dialog";
  if (s === '[role="alertdialog"]') return el.getAttribute?.("role") === "alertdialog";
  if (s === '[role="button"]') return el.getAttribute?.("role") === "button";
  if (s === ".modal.show") return el.classList.contains("modal") && el.classList.contains("show");
  if (s === ".cdk-overlay-pane") return el.classList.contains("cdk-overlay-pane");
  if (s === ".mat-dialog-container") return el.classList.contains("mat-dialog-container");
  if (s === ".mat-mdc-dialog-container") return el.classList.contains("mat-mdc-dialog-container");
  if (s === ".swal2-popup") return el.classList.contains("swal2-popup");
  if (s === ".swal-modal") return el.classList.contains("swal-modal");
  if (s === ".p-dialog") return el.classList.contains("p-dialog");
  if (s === ".p-confirmdialog") return el.classList.contains("p-confirmdialog");
  if (s.startsWith("#")) return el.id === s.slice(1);
  if (s.startsWith(".")) return el.classList.contains(s.slice(1));
  return false;
}

function loadSupervisorContent({ href, bodyText, sharedSession = new Map(), sharedStorage = {}, commits = [] }) {
  const docCapture = new Map();
  const winListeners = new Map();
  const runtimeListeners = [];
  const body = makeContentNode("BODY", { innerText: bodyText });
  const loc = { href, pathname: new URL(href).pathname, search: "", hash: "" };

  const sessionStorage = {
    getItem: (k) => (sharedSession.has(k) ? sharedSession.get(k) : null),
    setItem: (k, v) => sharedSession.set(k, String(v)),
    removeItem: (k) => sharedSession.delete(k),
  };

  const sandbox = {
    window: null,
    document: {
      title: "SSC-ASN | Supervisor",
      body,
      documentElement: makeContentNode("HTML"),
      head: makeContentNode("HEAD"),
      getElementById: (id) => body.querySelector(`#${id}`),
      createElement: (tag) => makeContentNode(tag),
      querySelector: (sel) => body.querySelector(sel),
      querySelectorAll: (sel) => body.querySelectorAll(sel),
      contains: (n) => {
        let cur = n;
        while (cur) { if (cur === body) return true; cur = cur.parentElement; }
        return false;
      },
      addEventListener: (ev, fn, capture) => {
        if (capture) {
          if (!docCapture.has(ev)) docCapture.set(ev, []);
          docCapture.get(ev).push(fn);
        }
      },
    },
    location: loc,
    sessionStorage,
    chrome: {
      runtime: {
        onMessage: { addListener: (fn) => runtimeListeners.push(fn) },
        sendMessage: async (msg) => {
          if (msg?.type === "VERDOK_SUP_DAILY_SUBMIT_COMMIT") {
            commits.push(msg.entry);
            return { ok: true, key: msg.entry.applicantKey || msg.entry.nik, status: msg.entry.status };
          }
          if (msg?.type === "SSCASN_DETAIL_CLOSE_CLICKED") {
            commits.push({ _closeClicked: true, ...msg });
            return { ok: true };
          }
          return { ok: true };
        },
      },
      storage: {
        local: {
          get: (keys, cb) => {
            const out = {};
            for (const k of Array.isArray(keys) ? keys : [keys]) out[k] = sharedStorage[k];
            cb?.(out);
          },
          set: (obj) => Object.assign(sharedStorage, obj),
          remove: (k) => { delete sharedStorage[k]; },
        },
        onChanged: { addListener() {} },
      },
    },
    MutationObserver: class { observe() {} disconnect() {} },
    Event: class { constructor(t) { this.type = t; } },
    console, setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => {},
    URL, Date, RegExp, Map, Set, Array, Object, String, Number, Boolean, Math, Promise, JSON,
  };
  sandbox.window = sandbox;
  sandbox.window.location = loc;
  sandbox.window.sessionStorage = sessionStorage;
  sandbox.window.addEventListener = (ev, fn) => {
    if (!winListeners.has(ev)) winListeners.set(ev, []);
    winListeners.get(ev).push(fn);
  };
  sandbox.window.getComputedStyle = () => ({ display: "block", visibility: "visible", opacity: "1", position: "fixed" });

  vm.runInNewContext(contentCode, sandbox, { filename: "content.js" });

  const click = (el, extra = {}) => {
    const evt = { target: el, defaultPrevented: false, ...extra };
    for (const fn of docCapture.get("click") || []) fn(evt);
  };
  const keydown = (el, key, extra = {}) => {
    const evt = { target: el, key, defaultPrevented: false, ...extra };
    for (const fn of docCapture.get("keydown") || []) fn(evt);
  };
  const fireWin = (ev) => {
    for (const fn of winListeners.get(ev) || []) fn({});
  };
  const sendMsg = (msg) =>
    new Promise((resolve) => {
      for (const fn of runtimeListeners) fn(msg, {}, resolve);
    });

  return { body, loc, click, keydown, fireWin, sendMsg, sharedSession, sharedStorage, commits };
}

test("sidepanel.html includes Supervisi daily counter card and collapsible log controls", () => {
  assert.match(sidepanelHtml, /id="supDailyCounterCard"/);
  assert.match(sidepanelHtml, /id="supDailyCounterTotal"/);
  assert.match(sidepanelHtml, /id="supDailyCounterSetuju"/);
  assert.match(sidepanelHtml, /id="supDailyCounterKoreksi"/);
  assert.match(sidepanelHtml, /id="supBtnResetDailyCounter"/);
  assert.match(sidepanelHtml, /id="supBtnToggleDailyLog"/);
  assert.match(sidepanelHtml, /id="supDailyCounterLogPanel"/);
  assert.match(sidepanelHtml, /id="supDailyLogSearch"/);
  assert.match(sidepanelHtml, /id="supDailyLogList"/);
  assert.match(sidepanelHtml, /id="supBtnExportDailyLog"/);
  assert.match(sidepanelHtml, /data-sup-filter="SETUJU"/);
  assert.match(sidepanelHtml, /data-sup-filter="KOREKSI"/);
  // Filter buttons must NOT share Tab 1 .daily-log-filter selector
  const supBlock = sidepanelHtml.slice(sidepanelHtml.indexOf('id="supDailyCounterCard"'));
  assert.doesNotMatch(supBlock.slice(0, supBlock.indexOf("</section>")), /class="[^"]*(?:^|\s)daily-log-filter(?:\s|")/);
});

test("sidepanel.js Supervisi counter only syncs via storage and never counts on OCR scan", () => {
  const marker = "// ==================== TAB 2: SUPERVISI CONTROLLER ====================";
  const supCode = sidepanelCode.slice(sidepanelCode.indexOf(marker));
  assert.doesNotMatch(supCode, /recordSupDailyProcessed\(\{/);
  assert.match(supCode, /SUP_DAILY_COUNTER_STORAGE_KEY\s*=\s*"dailySupProcessedCounter"/);
  assert.match(supCode, /changes\?\.\[SUP_DAILY_COUNTER_STORAGE_KEY\]/);
});

test("recordSupDailyProcessed counts unique applicants, updates SETUJU->KOREKSI, preserves verifStatus, rolls over, and resets", () => {
  const { sp, elements, storageData } = loadSupervisiCounterHarness();
  const day1 = new Date(2026, 11, 28, 23, 50, 0);
  const day2 = new Date(2026, 11, 29, 9, 15, 0);

  sp.recordSupDailyProcessed({ nik: "3201001", status: "SETUJU", mode: "slta", verifStatus: "MS" }, day1);
  sp.recordSupDailyProcessed({ nik: "3201002", status: "KOREKSI", mode: "s1", verifStatus: "TMS" }, day1);
  // Update in place with empty verifStatus -> preserves previous verifStatus
  const s1 = sp.recordSupDailyProcessed({ nik: "3201001", status: "KOREKSI", mode: "slta", verifStatus: "" }, day1);
  assert.equal(s1.total, 2);
  assert.equal(s1.setuju, 0);
  assert.equal(s1.koreksi, 2);
  assert.equal(storageData.dailySupProcessedCounter.items["3201001"].verifStatus, "MS");
  assert.equal(elements.get("supDailyCounterTotal").textContent, "2");
  assert.equal(elements.get("supDailyCounterSetuju").textContent, "0 SETUJU");
  assert.equal(elements.get("supDailyCounterKoreksi").textContent, "2 KOREKSI");
  assert.equal(elements.get("supDailyCounterMeta").textContent, "SLTA: 1 • S-1: 1");
  assert.equal(elements.get("supBtnResetDailyCounter").classList.contains("hidden"), false);

  // Invalid status ignored
  const afterInvalid = sp.recordSupDailyProcessed({ nik: "3201999", status: "UNKNOWN", mode: "slta" }, day1);
  assert.equal(afterInvalid.total, 2);

  // Date rollover archives yesterday
  const rolled = sp.renderSupDailyCounter(day2);
  assert.equal(rolled.total, 0);
  assert.equal(rolled.yesterday.date, "2026-12-28");
  assert.equal(rolled.yesterday.total, 2);
  assert.equal(elements.get("supDailyCounterDate").textContent, "29 Des 2026");
  assert.equal(elements.get("supDailyCounterMeta").textContent, "Kemarin: 2");
  assert.equal(elements.get("supBtnResetDailyCounter").classList.contains("hidden"), true);

  // Reset clears today only and preserves yesterday
  sp.recordSupDailyProcessed({ nik: "3201003", status: "SETUJU", mode: "slta", verifStatus: "MS" }, day2);
  const reset = sp.resetSupDailyCounter(day2);
  assert.equal(reset.total, 0);
  assert.equal(reset.yesterday.total, 2);
});

test("Supervisi daily log sorts newest first, filters by status/query/verif, renders rows, and builds safe CSV", () => {
  const { sp, elements } = loadSupervisiCounterHarness();
  const t1 = new Date(2026, 11, 29, 8, 5, 3);
  const t2 = new Date(2026, 11, 29, 10, 22, 11);
  const t3 = new Date(2026, 11, 29, 14, 0, 59);

  sp.recordSupDailyProcessed({ nik: "3201000000000001", status: "SETUJU", mode: "slta", verifStatus: "MS" }, t1);
  sp.recordSupDailyProcessed({ nik: "3201000000000002", status: "KOREKSI", mode: "s1", verifStatus: "TMS" }, t2);
  sp.recordSupDailyProcessed({ nik: "3201000000000003", status: "SETUJU", mode: "s1", verifStatus: "TMS" }, t3);

  const all = sp.getSupDailyLogEntries({ filter: "ALL", query: "" }, t3);
  assert.deepEqual(Array.from(all, (r) => r.key), ["3201000000000003", "3201000000000002", "3201000000000001"]);
  assert.equal(sp.getSupDailyLogEntries({ filter: "KOREKSI", query: "" }, t3).length, 1);
  assert.equal(sp.getSupDailyLogEntries({ filter: "ALL", query: "v:tms" }, t3).length, 2);
  assert.equal(sp.getSupDailyLogEntries({ filter: "ALL", query: "10:22" }, t3).length, 1);

  assert.equal(elements.get("supDailyCounterLogPanel").classList.contains("hidden"), true);
  assert.equal(elements.get("supDailyLogList").children.length, 0);

  sp.setSupDailyLogOpen(true, t3);
  assert.equal(elements.get("supDailyCounterLogPanel").classList.contains("hidden"), false);
  assert.equal(elements.get("supBtnToggleDailyLog").textContent, "Tutup Log");
  assert.equal(elements.get("supDailyLogList").children.length, 3);
  assert.equal(elements.get("supDailyLogList").children[0].children[0].textContent, "3201000000000003");
  assert.match(elements.get("supDailyLogCount").textContent, /3 entri hari ini/);

  const csv = sp.buildSupDailyCounterCsv(all, "2026-12-29");
  assert.equal(
    csv,
    [
      "tanggal,jam,key,status,verifikator,mode",
      "2026-12-29,14:00:59,3201000000000003,SETUJU,TMS,S-1",
      "2026-12-29,10:22:11,3201000000000002,KOREKSI,TMS,S-1",
      "2026-12-29,08:05:03,3201000000000001,SETUJU,MS,SLTA",
    ].join("\r\n")
  );
  // Formula injection protection
  const evilCsv = sp.buildSupDailyCounterCsv([{ key: "=CMD", status: "SETUJU", verifStatus: "", mode: "slta", at: t1.getTime() }], "2026-12-29");
  assert.match(evilCsv, /'=CMD/);
});

test("content.js SETUJU flow: confirm commits once, cancel/escape/tab-close do NOT commit, uses per-tab sessionStorage", async () => {
  const LIST_URL = "https://verifikasi-sscasn.bkn.go.id/portal/verification/Supervisor/2ebb3c23-e7db-11f1-961f-005056b4b9fa";
  const DETAIL_URL = `${LIST_URL}/detail`;
  const BODY = "Nama\nBUDI SANTOSO\n3201123456780001\nTgl Lahir Ijazah 01-01-2000\nPENGADMINISTRASI PERKANTORAN\nSELESAI - MS";

  // 1. SETUJU -> Batal -> NO commit
  {
    const h = loadSupervisorContent({ href: DETAIL_URL, bodyText: BODY });
    const setujuBtn = makeContentNode("BUTTON", { innerText: "SETUJU" });
    h.body.appendChild(setujuBtn);
    h.click(setujuBtn);
    assert.equal(h.sharedStorage.verdokPendingSupSubmit, undefined, "must NOT write pending submit to global storage");
    assert.ok(h.sharedSession.has("__verdokPendingSupSubmit"));
    const dlg = makeContentNode("DIV", { role: "dialog" });
    const batalBtn = makeContentNode("BUTTON", { innerText: "Batal" });
    dlg.appendChild(batalBtn);
    h.body.appendChild(dlg);
    h.click(batalBtn);
    assert.equal(h.commits.length, 0);
    assert.equal(h.sharedSession.has("__verdokPendingSupSubmit"), false);
  }

  // 2. SETUJU -> Escape on open modal -> navigate to list -> NO commit
  {
    const h = loadSupervisorContent({ href: DETAIL_URL, bodyText: BODY });
    const setujuBtn = makeContentNode("BUTTON", { innerText: "SETUJU" });
    h.body.appendChild(setujuBtn);
    h.click(setujuBtn);
    const dlg = makeContentNode("DIV", { role: "dialog" });
    dlg.appendChild(makeContentNode("BUTTON", { innerText: "Ya, Setuju" }));
    h.body.appendChild(dlg);
    h.keydown(dlg, "Escape");
    assert.equal(h.sharedSession.has("__verdokPendingSupSubmit"), false);
    h.loc.href = LIST_URL;
    await h.sendMsg({ type: "SUP_GET_PAGE_STATE" });
    assert.equal(h.commits.length, 0);
  }

  // 3. SETUJU -> modal open -> tab close (beforeunload/pagehide) -> NO commit
  {
    const h = loadSupervisorContent({ href: DETAIL_URL, bodyText: BODY });
    const setujuBtn = makeContentNode("BUTTON", { innerText: "SETUJU" });
    h.body.appendChild(setujuBtn);
    h.click(setujuBtn);
    h.fireWin("beforeunload");
    h.fireWin("pagehide");
    assert.equal(h.commits.length, 0);
  }

  // 4. SETUJU -> Ya, Setuju -> commits once (no double count on list navigation)
  {
    const h = loadSupervisorContent({ href: DETAIL_URL, bodyText: BODY });
    const setujuBtn = makeContentNode("BUTTON", { innerText: "SETUJU" });
    h.body.appendChild(setujuBtn);
    h.click(setujuBtn);
    const dlg = makeContentNode("DIV", { role: "dialog" });
    const yaBtn = makeContentNode("BUTTON", { innerText: "Ya, Setuju" });
    dlg.appendChild(yaBtn);
    h.body.appendChild(dlg);
    h.click(yaBtn);
    await new Promise((r) => setTimeout(r, 15));
    h.loc.href = LIST_URL;
    await h.sendMsg({ type: "SUP_GET_PAGE_STATE" });
    assert.equal(h.commits.length, 1);
    assert.equal(h.commits[0].status, "SETUJU");
    assert.equal(h.commits[0].nik, "3201123456780001");
    assert.equal(h.commits[0].verifStatus, "MS");
    assert.equal(h.commits[0].mode, "slta");
  }

  // 5. SETUJU modal-less redirect to list (same-tab sessionStorage persists) -> commits SETUJU
  {
    const sharedSession = new Map();
    const commits = [];
    const hDetail = loadSupervisorContent({ href: DETAIL_URL, bodyText: BODY, sharedSession, commits });
    const setujuBtn = makeContentNode("BUTTON", { innerText: "SETUJU" });
    hDetail.body.appendChild(setujuBtn);
    hDetail.click(setujuBtn);
    loadSupervisorContent({ href: LIST_URL, bodyText: "", sharedSession, commits });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(commits.length, 1);
    assert.equal(commits[0].status, "SETUJU");
  }

  // 6. Cross-tab isolation: Tab 2 on list page sees NOTHING from Tab 1's pending SETUJU
  {
    const sharedStorage = {};
    const commits = [];
    const tab1 = loadSupervisorContent({ href: DETAIL_URL, bodyText: BODY, sharedSession: new Map(), sharedStorage, commits });
    const setujuBtn = makeContentNode("BUTTON", { innerText: "SETUJU" });
    tab1.body.appendChild(setujuBtn);
    tab1.click(setujuBtn);
    const tab2 = loadSupervisorContent({ href: LIST_URL, bodyText: "", sharedSession: new Map(), sharedStorage, commits });
    await tab2.sendMsg({ type: "SUP_GET_PAGE_STATE" });
    assert.equal(commits.length, 0, "Tab 2 on list page MUST NOT commit Tab 1's unconfirmed SETUJU");
  }
});

test("content.js KOREKSI flow: opening modal alone, empty note, cancel, or server error never commit; valid submit commits accurately", async () => {
  const LIST_URL = "https://verifikasi-sscasn.bkn.go.id/portal/verification/Supervisor/2ebb3c23-e7db-11f1-961f-005056b4b9fa";
  const DETAIL_URL = `${LIST_URL}/detail`;
  const BODY = "Nama\nSITI AMINAH\n3201999988880002\nTgl Lahir Ijazah 05-05-1999\nAnalis Hukum Ahli Pertama\nSELESAI - TMS";

  // 1. Opening KOREKSI (e.g. via "Tulis ke Keterangan") and closing/leaving/navigating -> NO commit
  {
    const h = loadSupervisorContent({ href: DETAIL_URL, bodyText: BODY });
    const koreksiBtn = makeContentNode("BUTTON", { innerText: "KOREKSI" });
    h.body.appendChild(koreksiBtn);
    h.click(koreksiBtn);
    h.fireWin("beforeunload");
    h.loc.href = LIST_URL;
    await h.sendMsg({ type: "SUP_GET_PAGE_STATE" });
    assert.equal(h.commits.length, 0, "opening KOREKSI modal without submitting must NOT count");
  }

  // 2. KOREKSI modal with EMPTY textarea -> clicking Kirim -> NO commit
  {
    const h = loadSupervisorContent({ href: DETAIL_URL, bodyText: BODY });
    const koreksiBtn = makeContentNode("BUTTON", { innerText: "KOREKSI" });
    h.body.appendChild(koreksiBtn);
    h.click(koreksiBtn);
    const dlg = makeContentNode("DIV", { role: "dialog" });
    const ta = makeContentNode("TEXTAREA", { value: "   " });
    const kirimBtn = makeContentNode("BUTTON", { innerText: "Kirim" });
    dlg.appendChild(ta);
    dlg.appendChild(kirimBtn);
    h.body.appendChild(dlg);
    h.click(kirimBtn);
    await new Promise((r) => setTimeout(r, 1950));
    assert.equal(h.commits.length, 0, "empty Catatan Koreksi must NOT commit");
  }

  // 3. KOREKSI modal filled -> Kirim clicked -> modal STAYS open (server/validation error) -> NO commit
  {
    const h = loadSupervisorContent({ href: DETAIL_URL, bodyText: BODY });
    const koreksiBtn = makeContentNode("BUTTON", { innerText: "KOREKSI" });
    h.body.appendChild(koreksiBtn);
    h.click(koreksiBtn);
    const dlg = makeContentNode("DIV", { role: "dialog" });
    const ta = makeContentNode("TEXTAREA", { value: "Transkrip kurang jelas" });
    const kirimBtn = makeContentNode("BUTTON", { innerText: "Kirim" });
    dlg.appendChild(ta);
    dlg.appendChild(kirimBtn);
    h.body.appendChild(dlg);
    h.click(kirimBtn);
    await new Promise((r) => setTimeout(r, 1950));
    assert.equal(h.commits.length, 0, "modal still open after Kirim must NOT commit");
  }

  // 4. KOREKSI modal filled -> Kirim -> modal closes (stays on detail) -> commits KOREKSI
  {
    const h = loadSupervisorContent({ href: DETAIL_URL, bodyText: BODY });
    const koreksiBtn = makeContentNode("BUTTON", { innerText: "KOREKSI" });
    h.body.appendChild(koreksiBtn);
    h.click(koreksiBtn);
    const dlg = makeContentNode("DIV", { role: "dialog" });
    const ta = makeContentNode("TEXTAREA", { value: "Prodi tidak sesuai" });
    const kirimBtn = makeContentNode("BUTTON", { innerText: "Kirim" });
    dlg.appendChild(ta);
    dlg.appendChild(kirimBtn);
    h.body.appendChild(dlg);
    h.click(kirimBtn);
    dlg.remove(); // SSCASN closed modal on 200 OK
    await new Promise((r) => setTimeout(r, 1950));
    assert.equal(h.commits.length, 1);
    assert.equal(h.commits[0].status, "KOREKSI");
    assert.equal(h.commits[0].nik, "3201999988880002");
    assert.equal(h.commits[0].verifStatus, "TMS");
    assert.equal(h.commits[0].mode, "s1");
  }

  // 5. KOREKSI modal filled -> Kirim -> immediate redirect to list -> commits KOREKSI once
  {
    const sharedSession = new Map();
    const commits = [];
    const h = loadSupervisorContent({ href: DETAIL_URL, bodyText: BODY, sharedSession, commits });
    const koreksiBtn = makeContentNode("BUTTON", { innerText: "KOREKSI" });
    h.body.appendChild(koreksiBtn);
    h.click(koreksiBtn);
    const dlg = makeContentNode("DIV", { role: "dialog" });
    dlg.appendChild(makeContentNode("TEXTAREA", { value: "Lampiran salah" }));
    const kirimBtn = makeContentNode("BUTTON", { innerText: "Simpan" });
    dlg.appendChild(kirimBtn);
    h.body.appendChild(dlg);
    h.click(kirimBtn);
    loadSupervisorContent({ href: LIST_URL, bodyText: "", sharedSession, commits });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(commits.length, 1);
    assert.equal(commits[0].status, "KOREKSI");
  }

  // 6. KOREKSI modal filled -> Kirim -> 2nd confirm modal opens -> Batal -> NO commit
  {
    const h = loadSupervisorContent({ href: DETAIL_URL, bodyText: BODY });
    const koreksiBtn = makeContentNode("BUTTON", { innerText: "KOREKSI" });
    h.body.appendChild(koreksiBtn);
    h.click(koreksiBtn);
    const dlg1 = makeContentNode("DIV", { role: "dialog" });
    dlg1.appendChild(makeContentNode("TEXTAREA", { value: "Perlu cek ulang" }));
    const kirimBtn = makeContentNode("BUTTON", { innerText: "Kirim" });
    dlg1.appendChild(kirimBtn);
    h.body.appendChild(dlg1);
    h.click(kirimBtn);
    dlg1.remove();
    const dlg2 = makeContentNode("DIV", { role: "alertdialog" });
    const batal2 = makeContentNode("BUTTON", { innerText: "Batal" });
    dlg2.appendChild(batal2);
    h.body.appendChild(dlg2);
    h.click(batal2);
    await new Promise((r) => setTimeout(r, 1950));
    assert.equal(h.commits.length, 0);
  }

  // 7. KOREKSI modal filled -> Kirim -> 2nd confirm modal opens -> Ya -> commits immediately
  {
    const h = loadSupervisorContent({ href: DETAIL_URL, bodyText: BODY });
    const koreksiBtn = makeContentNode("BUTTON", { innerText: "KOREKSI" });
    h.body.appendChild(koreksiBtn);
    h.click(koreksiBtn);
    const dlg1 = makeContentNode("DIV", { role: "dialog" });
    dlg1.appendChild(makeContentNode("TEXTAREA", { value: "Perlu cek ulang" }));
    const kirimBtn = makeContentNode("BUTTON", { innerText: "Kirim" });
    dlg1.appendChild(kirimBtn);
    h.body.appendChild(dlg1);
    h.click(kirimBtn);
    dlg1.remove();
    const dlg2 = makeContentNode("DIV", { role: "alertdialog" });
    const ya2 = makeContentNode("BUTTON", { innerText: "Ya" });
    dlg2.appendChild(ya2);
    h.body.appendChild(dlg2);
    h.click(ya2);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(h.commits.length, 1);
    assert.equal(h.commits[0].status, "KOREKSI");
  }

  // 8. Clicking Tutup INSIDE modal must NOT emit SSCASN_DETAIL_CLOSE_CLICKED
  {
    const h = loadSupervisorContent({ href: DETAIL_URL, bodyText: BODY });
    const koreksiBtn = makeContentNode("BUTTON", { innerText: "KOREKSI" });
    h.body.appendChild(koreksiBtn);
    h.click(koreksiBtn);
    const dlg = makeContentNode("DIV", { role: "dialog" });
    const tutupBtn = makeContentNode("BUTTON", { innerText: "Tutup" });
    dlg.appendChild(tutupBtn);
    h.body.appendChild(dlg);
    h.click(tutupBtn);
    assert.equal(h.commits.length, 0);
  }
});

test("background.js serializes concurrent VERDOK_SUP_DAILY_SUBMIT_COMMIT calls without losing entries", async () => {
  const store = {};
  const listeners = [];
  const sandbox = {
    chrome: {
      storage: {
        local: {
          get: async (keys) => {
            await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 12)));
            const out = {};
            for (const k of Array.isArray(keys) ? keys : [keys]) out[k] = store[k];
            return out;
          },
          set: async (obj) => {
            await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 12)));
            Object.assign(store, JSON.parse(JSON.stringify(obj)));
          },
          remove: async (k) => { delete store[k]; },
        },
        onChanged: { addListener() {} },
      },
      runtime: {
        onMessage: { addListener: (fn) => listeners.push(fn) },
        onInstalled: { addListener() {} },
        onStartup: { addListener() {} },
      },
      action: { onClicked: { addListener() {} } },
      sidePanel: { setPanelBehavior: async () => {}, open: async () => {} },
      tabs: { onRemoved: { addListener() {} }, onUpdated: { addListener() {} }, query: async () => [] },
      windows: { onRemoved: { addListener() {} } },
      alarms: { create() {}, onAlarm: { addListener() {} } },
    },
    fetch: async () => ({ ok: false }),
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => {},
    console, URL, Date, RegExp, Map, Set, Array, Object, String, Number, Boolean, Math, Promise, JSON,
    AbortController, FormData, Blob, Uint8Array, atob,
  };
  vm.runInNewContext(backgroundCode, sandbox, { filename: "background.js" });

  const send = (entry) =>
    new Promise((resolve) => {
      for (const fn of listeners) fn({ type: "VERDOK_SUP_DAILY_SUBMIT_COMMIT", entry }, {}, resolve);
    });

  const results = await Promise.all([
    send({ nik: "3201000000000001", status: "SETUJU", mode: "slta", verifStatus: "MS" }),
    send({ nik: "3201000000000002", status: "KOREKSI", mode: "s1", verifStatus: "TMS" }),
    send({ nik: "3201000000000003", status: "SETUJU", mode: "s1", verifStatus: "MS" }),
    send({ nik: "3201000000000004", status: "KOREKSI", mode: "slta", verifStatus: "TMS" }),
    send({ nik: "3201000000000005", status: "INVALID", mode: "slta" }),
  ]);

  assert.equal(results[4].ok, false);
  assert.equal(results[4].reason, "invalid_status");
  assert.equal(Object.keys(store.dailySupProcessedCounter.items).length, 4);
  assert.equal(store.dailySupProcessedCounter.items["3201000000000001"].status, "SETUJU");
  assert.equal(store.dailySupProcessedCounter.items["3201000000000002"].status, "KOREKSI");
  assert.equal(store.dailySupProcessedCounter.items["3201000000000003"].verifStatus, "MS");
  assert.equal(store.dailySupProcessedCounter.items["3201000000000004"].mode, "slta");
});
