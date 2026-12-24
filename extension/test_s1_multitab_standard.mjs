import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const EXT_DIR = path.resolve(import.meta.dirname);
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
    dataset: {},
  };
  return el;
}

function buildHarness(initialStorage = {}) {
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
  const standBySel = add("inAutoSltaStandbyCount", "select", { value: "5" });
  for (let n = 2; n <= 20; n++) {
    const o = createEl("", "option");
    o.value = String(n);
    o.textContent = `${n} tab`;
    standBySel.options.push(o);
    standBySel.children.push(o);
  }
  add("btnModeSlta", "button");
  add("btnModeS1", "button");
  add("btnToggleAutoSlta", "button");
  add("inAutoS1Jabatan", "select", { value: "ALL_S1" });
  add("chkAutoSltaMultiTab", "input", { checked: false });
  add("wrapSltaMultiTab", "div");

  const storage = { ...initialStorage };
  const createdTabs = [];
  let nextTabId = 500;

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
      query: async () => [{ id: 101, windowId: 1, url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/abc" }],
      create: async (opts) => {
        const t = { id: nextTabId++, windowId: opts.windowId ?? 1, url: opts.url, active: opts.active };
        createdTabs.push(t);
        return t;
      },
      remove: async () => {},
      sendMessage: async () => ({ ok: true }),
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
    performance: { now: () => 100 },
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    Promise,
    JSON,
    Date,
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
    storage,
    createdTabs,
    flush: () => sleep(25),
  };
}

test("standard caps Multi-Tab strictly at max 10 tabs for both SLTA and S-1 with separate storage keys", async () => {
  const h = buildHarness({ autoSltaStandbyCount: 8, autoS1StandbyCount: 15 });
  await h.flush();

  // SLTA allows 8 (<= 10)
  assert.equal(h.ctx.getMaxStandbyTabs("slta"), 10);
  assert.equal(h.ctx.getStandbyTarget("slta"), 8);
  assert.equal(h.getEl("inAutoSltaStandbyCount").value, "8");

  // Switch to S-1 -> capped at 10, options > 10 hidden & disabled
  h.getEl("btnModeS1").trigger("click");
  await h.flush();
  assert.equal(h.getEl("wrapSltaMultiTab").classList.contains("hidden"), false, "Multi-Tab row visible in S-1");
  assert.equal(h.ctx.getMaxStandbyTabs("s1"), 10);
  assert.equal(h.ctx.getStandbyTarget("s1"), 10);
  assert.equal(h.ctx.clampStandbyTabCount(12, "s1"), 10);
  assert.equal(h.ctx.clampStandbyTabCount(1, "s1"), 2);
  assert.equal(h.getEl("inAutoSltaStandbyCount").value, "10");
  for (const opt of h.getEl("inAutoSltaStandbyCount").options) {
    const n = parseInt(opt.value, 10);
    assert.equal(opt.hidden, n > 10);
    assert.equal(opt.disabled, n > 10);
  }

  // Change S-1 dropdown to 6 -> saves autoS1StandbyCount without changing autoSltaStandbyCount
  h.getEl("inAutoSltaStandbyCount").value = "6";
  h.getEl("inAutoSltaStandbyCount").trigger("change");
  await h.flush();
  assert.equal(h.storage.autoS1StandbyCount, 6);
  assert.equal(h.storage.autoSltaStandbyCount, 8);

  // Switch back to SLTA -> restored to 8 and options > 10 stay blocked
  h.getEl("btnModeSlta").trigger("click");
  await h.flush();
  assert.equal(h.getEl("inAutoSltaStandbyCount").value, "8");
  for (const opt of h.getEl("inAutoSltaStandbyCount").options) {
    const n = parseInt(opt.value, 10);
    assert.equal(opt.hidden, n > 10);
    assert.equal(opt.disabled, n > 10);
  }
});

test("standard S-1 spawnNextStandbyListTab refuses to exceed 10 standby tabs", async () => {
  const h = buildHarness({ autoMode: "s1", autoSltaMultiTab: true, autoS1StandbyCount: 10 });
  await h.flush();

  h.getEl("chkAutoSltaMultiTab").checked = true;
  h.getEl("chkAutoSltaMultiTab").trigger("change");
  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();

  // Fill pool to 10 tabs
  for (let i = 1; i <= 10; i++) {
    h.ctx.tabPool.set(900 + i, { tabId: 900 + i, role: "detail", mode: "s1", stage: "ready", nik: `1000${i}` });
  }
  h.ctx.activeRoamTabId = null;
  const before = h.createdTabs.length;
  const spawned = await h.ctx.spawnNextStandbyListTab();
  assert.equal(spawned, null, "S-1 must NOT spawn an 11th tab in standard");
  assert.equal(h.createdTabs.length, before);
});
