import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const EXT_DIR = path.resolve(import.meta.dirname);
const contentSrc = fs.readFileSync(path.join(EXT_DIR, "content.js"), "utf8");
const rulesSrc = fs.readFileSync(path.join(EXT_DIR, "rules_engine.js"), "utf8");
const rulesJson = JSON.parse(fs.readFileSync(path.join(EXT_DIR, "rules_2026.json"), "utf8"));
const sidepanelHtml = fs.readFileSync(path.join(EXT_DIR, "sidepanel.html"), "utf8");
const sidepanelSrc = fs.readFileSync(path.join(EXT_DIR, "sidepanel.js"), "utf8");

function sleep(ms = 25) {
  return new Promise((r) => setTimeout(r, ms));
}

function createEl(id = "", tag = "div") {
  const classes = new Set();
  const listeners = new Map();
  const el = {
    id,
    tagName: tag.toUpperCase(),
    value: "",
    checked: false,
    disabled: false,
    hidden: false,
    textContent: "",
    innerHTML: "",
    title: "",
    children: [],
    childNodes: [],
    options: [],
    dataset: {},
    classList: {
      add: (...cs) => cs.forEach((c) => c && classes.add(c)),
      remove: (...cs) => cs.forEach((c) => classes.delete(c)),
      toggle: (c, force) => {
        const want = force === undefined ? !classes.has(c) : Boolean(force);
        if (want) classes.add(c);
        else classes.delete(c);
        return want;
      },
      contains: (c) => classes.has(c),
    },
    addEventListener: (t, fn) => {
      if (!listeners.has(t)) listeners.set(t, []);
      listeners.get(t).push(fn);
    },
    trigger: (t, ev = {}) => {
      for (const fn of listeners.get(t) || []) fn(ev);
    },
    appendChild: (ch) => { el.children.push(ch); el.childNodes.push(ch); return ch; },
    prepend: (ch) => { el.children.unshift(ch); el.childNodes.unshift(ch); return ch; },
    replaceChildren: (...nodes) => { el.children = nodes.slice(); el.childNodes = nodes.slice(); },
    querySelector: () => null,
    querySelectorAll: () => [],
    setAttribute: () => {},
    getAttribute: () => null,
    removeAttribute: () => {},
    remove: () => {},
  };
  return el;
}

function buildSidepanelHarness(initialStorage = {}) {
  const els = new Map();
  const add = (id, tag = "div", extra = {}) => {
    const el = createEl(id, tag);
    Object.assign(el, extra);
    els.set(id, el);
    return el;
  };
  for (const m of sidepanelHtml.matchAll(/id="([^"]+)"/g)) {
    if (!els.has(m[1])) add(m[1], "div");
  }
  const sel = add("inAutoSltaStandbyCount", "select", { value: "4" });
  for (let n = 2; n <= 4; n++) {
    const o = createEl("", "option");
    o.value = String(n);
    o.textContent = `${n} tab`;
    sel.options.push(o);
    sel.children.push(o);
  }
  add("btnModeSlta", "button");
  add("btnModeS1", "button");
  add("btnToggleAutoSlta", "button");
  add("inAutoS1Jabatan", "select", { value: "ALL_S1" });
  add("chkAutoSltaMultiTab", "input", { checked: false });

  const storage = { ...initialStorage };
  const createdTabs = [];
  const removedTabs = [];
  const sentMessages = [];
  const tabState = new Map();
  let nextTabId = 500;
  let now = 10000;

  const listUrl = "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/abc";
  const FakeDate = class extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  };

  const chromeMock = {
    runtime: {
      sendMessage: async () => ({ ok: true }),
      onMessage: { addListener: () => {} },
      getURL: (p) => `chrome-extension://test/${p}`,
      getManifest: () => ({ version: "1.0.0" }),
    },
    storage: {
      local: {
        get: (keys, cb) => {
          const out = {};
          const list = Array.isArray(keys) ? keys : Object.keys(storage);
          for (const k of list) if (k in storage) out[k] = storage[k];
          cb?.(out);
        },
        set: (obj) => Object.assign(storage, obj),
        remove: (k) => { delete storage[k]; },
      },
    },
    tabs: {
      query: async () => [{ id: 101, windowId: 1, url: listUrl }],
      create: async (opts) => {
        const t = { id: nextTabId++, windowId: opts.windowId ?? 1, url: opts.url, active: opts.active };
        createdTabs.push(t);
        tabState.set(t.id, { pageType: "list", filterActive: false });
        return t;
      },
      remove: async (tid) => { removedTabs.push(tid); tabState.delete(tid); },
      sendMessage: async (tid, msg) => {
        sentMessages.push({ tid, msg });
        if (msg.type === "GET_SSCASN_PAGE_STATE") {
          return { ok: true, state: tabState.get(tid) || { pageType: "list", filterActive: false } };
        }
        if (msg.type === "APPLY_SLTA_UMUM_FILTER") {
          const cur = tabState.get(tid) || { pageType: "list" };
          tabState.set(tid, { ...cur, filterActive: true });
          return { ok: true };
        }
        return { ok: true };
      },
    },
    scripting: { executeScript: async () => [] },
    windows: { getCurrent: async () => ({ id: 1 }) },
  };

  const docMock = {
    getElementById: (id) => els.get(id) || null,
    createElement: (tag) => createEl("", tag),
    addEventListener: () => {},
    querySelectorAll: () => [],
    querySelector: () => null,
    body: createEl("body", "body"),
  };

  const ctx = vm.createContext({
    document: docMock,
    window: { addEventListener: () => {}, location: { href: "" }, VerdokRulesEngine: null },
    chrome: chromeMock,
    fetch: async (url) => {
      if (String(url).includes("rules_2026.json")) return { ok: true, json: async () => rulesJson };
      return { ok: true, json: async () => ({ status: "ok", ok: true }) };
    },
    performance: { now: () => now },
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    Promise,
    JSON,
    Date: FakeDate,
    Math,
    Object,
    Array,
    RegExp,
    String,
    Number,
    Boolean,
    Map,
    Set,
    Error,
    console,
    URL,
    FormData,
    AbortController,
    AbortSignal,
    atob,
    btoa,
  });
  ctx.window.document = docMock;
  ctx.globalThis = ctx;
  vm.runInContext(rulesSrc, ctx);
  vm.runInContext(sidepanelSrc, ctx);

  return {
    ctx,
    getEl: (id) => els.get(id),
    createdTabs,
    removedTabs,
    sentMessages,
    tabState,
    advanceMs: (ms) => { now += ms; },
    flush: () => sleep(25),
  };
}

test("content.js skips recently locked cards and falls back to oldest lock when all cards are locked", () => {
  assert.match(contentSrc, /const LOCKED_SKIP_TTL_MS = 10 \* 1000;/);
  assert.match(contentSrc, /function prioritizeUnlockedCards\(cards\)/);
  assert.match(contentSrc, /return prioritizeUnlockedCards\(filtered\);/);

  // Extract pure prioritizeUnlockedCards + fake lockedCardInfoByKey to verify behavior directly
  const m = contentSrc.match(/function prioritizeUnlockedCards\(cards\) \{[\s\S]*?\n  \}/);
  assert.ok(m, "prioritizeUnlockedCards must exist in content.js");
  let now = 50000;
  const locked = new Map([
    ["1111111111111111", { lockedBy: "ANDI", at: now - 2000 }], // fresh lock (2s ago)
    ["2222222222222222", { lockedBy: "SITI", at: now - 8000 }], // older fresh lock (8s ago)
    ["3333333333333333", { lockedBy: "BUDI", at: now - 15000 }], // expired lock skip (15s ago)
  ]);
  const ctx = vm.createContext({
    Date: { now: () => now },
    LOCKED_SKIP_TTL_MS: 10000,
    lockedCardInfoByKey: locked,
    getLockedCardRecord: (nik, reg) => locked.get(nik) || locked.get(reg) || null,
  });
  vm.runInContext(m[0], ctx);

  const cards = [
    { nik: "1111111111111111", noRegister: "1" },
    { nik: "2222222222222222", noRegister: "2" },
    { nik: "3333333333333333", noRegister: "3" },
    { nik: "4444444444444444", noRegister: "4" },
  ];
  const res1 = ctx.prioritizeUnlockedCards(cards);
  assert.deepEqual(
    Array.from(res1, (c) => c.nik),
    ["3333333333333333", "4444444444444444"],
    "Must skip fresh locks (<10s) and keep expired/unlocked cards"
  );

  // When ALL cards are freshly locked, sort oldest lock first
  const allLocked = [
    { nik: "1111111111111111", noRegister: "1" },
    { nik: "2222222222222222", noRegister: "2" },
  ];
  const res2 = ctx.prioritizeUnlockedCards(allLocked);
  assert.deepEqual(
    Array.from(res2, (c) => c.nik),
    ["2222222222222222", "1111111111111111"],
    "Must try oldest lock first when all visible cards are locked"
  );
});

test("maintainWarmStandbyListTab pre-warms 1 filtered tab without claiming and promotes instantly", async () => {
  const h = buildSidepanelHarness({ autoSltaMultiTab: true, autoSltaStandbyCount: 4 });
  await h.flush();

  h.getEl("chkAutoSltaMultiTab").checked = true;
  h.getEl("chkAutoSltaMultiTab").trigger("change");
  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();

  // Initial tick already anchored tab 101 AND pre-warmed 1 background tab (total = 2 <= 4)
  assert.equal(h.ctx.activeRoamTabId, 101);
  await h.ctx.maintainWarmStandbyListTab();
  assert.equal(h.createdTabs.length, 1);
  const warmId = h.createdTabs[0].id;
  assert.equal(h.ctx.warmListTabId, warmId);
  assert.equal(h.ctx.tabPool.size, 2);
  assert.equal(h.ctx.tabPool.get(warmId).stage, "warming");

  // Calling again before interval does NOT spawn another tab or poll
  const msgCountBefore = h.sentMessages.length;
  await h.ctx.maintainWarmStandbyListTab();
  assert.equal(h.createdTabs.length, 1);
  assert.equal(h.sentMessages.length, msgCountBefore);

  // After interval: checks state (autoClaim: false) and applies filter once
  h.advanceMs(1500);
  await h.ctx.maintainWarmStandbyListTab();
  const warmMsgs = h.sentMessages.filter((x) => x.tid === warmId);
  assert.equal(warmMsgs.some((x) => x.msg.type === "GET_SSCASN_PAGE_STATE" && x.msg.autoClaim === false), true);
  assert.equal(warmMsgs.some((x) => x.msg.type === "APPLY_SLTA_UMUM_FILTER"), true);

  // Next interval: filter is now active -> marked warm_ready and never polled again
  h.advanceMs(1500);
  await h.ctx.maintainWarmStandbyListTab();
  assert.equal(h.ctx.tabPool.get(warmId).stage, "warm_ready");
  const afterReadyMsgs = h.sentMessages.filter((x) => x.tid === warmId).length;
  h.advanceMs(5000);
  await h.ctx.maintainWarmStandbyListTab();
  assert.equal(h.sentMessages.filter((x) => x.tid === warmId).length, afterReadyMsgs);

  // When active tab moves to /detail, triggerStandbySlotFill promotes warmId with ZERO new tab create
  h.ctx.tabPool.set(101, { tabId: 101, role: "detail", stage: "ready", nik: "1001" });
  h.ctx.activeRoamTabId = null;
  const promoted = await h.ctx.triggerStandbySlotFill();
  assert.equal(promoted, warmId);
  assert.equal(h.ctx.activeRoamTabId, warmId);
  assert.equal(h.ctx.warmListTabId, null);
  assert.equal(h.createdTabs.length, 1, "Must promote warm tab without calling chrome.tabs.create");

  // Strict max 4 cap: with 3 detail + 1 active roaming tab, must NOT warm a 5th tab
  h.ctx.tabPool.set(901, { tabId: 901, role: "detail", stage: "ready", nik: "9001" });
  h.ctx.tabPool.set(902, { tabId: 902, role: "detail", stage: "ready", nik: "9002" });
  assert.equal(h.ctx.tabPool.size, 4);
  const resAtCap = await h.ctx.maintainWarmStandbyListTab();
  assert.equal(resAtCap, null);
  assert.equal(h.createdTabs.length, 1, "Must NOT exceed max 4 tabs when pre-warming");
});
