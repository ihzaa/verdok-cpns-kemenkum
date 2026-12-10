import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const manifestJson = JSON.parse(fs.readFileSync(path.join(__dirname, "manifest.json"), "utf8"));
const rulesEngineCode = fs.readFileSync(path.join(__dirname, "rules_engine.js"), "utf8");
const sidepanelCode = fs.readFileSync(path.join(__dirname, "sidepanel.js"), "utf8");
const sidepanelHtml = fs.readFileSync(path.join(__dirname, "sidepanel.html"), "utf8");
const RULES = JSON.parse(fs.readFileSync(path.join(__dirname, "rules_2026.json"), "utf8"));

class StubEl {
  constructor(tag, attrs = {}) {
    this.tagName = tag.toUpperCase();
    this.nodeType = 1;
    this.attrs = {};
    this.children = [];
    this.childNodes = [];
    this.parentElement = null;
    this.innerText = attrs.innerText || "";
    this.textContent = attrs.textContent || attrs.innerText || "";
    this._innerHTML = "";
    this.offsetParent = attrs.hidden ? null : {};
    this.disabled = Boolean(attrs.disabled);
    this.hidden = Boolean(attrs.hiddenAttr);
    this.dataset = { ...(attrs.dataset || {}) };
    this.style = { ...(attrs.style || {}) };
    this.value = attrs.value || "";
    this.options = attrs.options || [];
    this.selectedIndex = 0;
    this.checked = Boolean(attrs.checked);
    this.listeners = {};
    this.classList = {
      _set: new Set((attrs.className || "").split(/\s+/).filter(Boolean)),
      contains(c) { return this._set.has(c); },
      add(c) { this._set.add(c); },
      remove(c) { this._set.delete(c); },
      toggle(c, force) {
        const has = this._set.has(c);
        const next = typeof force === "boolean" ? force : !has;
        if (next) this._set.add(c);
        else this._set.delete(c);
        return next;
      },
    };
    for (const [k, v] of Object.entries(attrs)) {
      if (["innerText", "textContent", "className", "hidden", "hiddenAttr", "disabled", "dataset", "style", "value", "options", "checked"].includes(k)) continue;
      this.attrs[k] = String(v);
    }
  }
  get id() { return this.attrs.id || ""; }
  set id(v) { this.attrs.id = String(v); }
  get className() { return Array.from(this.classList._set).join(" "); }
  set className(v) { this.classList._set = new Set(String(v || "").split(/\s+/).filter(Boolean)); }
  get innerHTML() { return this._innerHTML; }
  set innerHTML(v) {
    this._innerHTML = String(v ?? "");
    if (this._innerHTML === "") {
      this.children = [];
      this.childNodes = [];
      this.options = [];
    }
  }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  appendChild(ch) {
    ch.parentElement = this;
    this.children.push(ch);
    this.childNodes.push(ch);
    if (ch.tagName === "OPTION") {
      this.options.push(ch);
    }
    return ch;
  }
  prepend(ch) {
    ch.parentElement = this;
    this.children.unshift(ch);
    this.childNodes.unshift(ch);
    return ch;
  }
  replaceChildren(...nodes) {
    this.children = [];
    this.childNodes = [];
    this.options = [];
    for (const ch of nodes) {
      if (typeof ch === "string") {
        this.appendChild(new StubEl("#text", { textContent: ch }));
      } else if (ch) {
        this.appendChild(ch);
      }
    }
  }
  addEventListener(evt, fn) {
    this.listeners[evt] = this.listeners[evt] || [];
    this.listeners[evt].push(fn);
  }
  trigger(evt) {
    for (const fn of this.listeners[evt] || []) fn({ target: this });
  }
}

class MockFormData {
  constructor() { this.map = new Map(); }
  append(k, v) { this.map.set(k, v); }
  get(k) { return this.map.get(k); }
}

class MockFile {
  constructor(parts, name, opts = {}) {
    this.parts = parts;
    this.name = name;
    this.type = opts.type || "";
  }
}

function makeEventRegistry() {
  const listeners = [];
  return {
    _listeners: listeners,
    addListener(fn) {
      if (typeof fn === "function" && !listeners.includes(fn)) listeners.push(fn);
    },
    removeListener(fn) {
      const idx = listeners.indexOf(fn);
      if (idx >= 0) listeners.splice(idx, 1);
    },
    emit(...args) {
      for (const fn of listeners.slice()) fn(...args);
    },
  };
}

function buildSidepanelMultiTabHarness({
  initialStorage = {},
  initialTabs = [
    {
      id: 303,
      windowId: 1,
      active: true,
      url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026",
    },
  ],
  onMessage,
  onFetch,
  onTabCreate,
  onTabRemove,
} = {}) {
  const elements = new Map();
  const getEl = (id) => {
    if (!elements.has(id)) {
      const tag = id === "inAutoSltaStandbyCount" || id === "inAutoS1Jabatan" ? "select" : "div";
      const el = new StubEl(tag, { id });
      if (id === "chkSkipClosedApplicant") el.checked = true;
      if (id === "chkAutoValidTranskrip") el.checked = true;
      if (id === "chkAutoValidLamaran") el.checked = true;
      if (id === "chkAutoSelectTms") el.checked = true;
      if (id === "chkAutoHighlightDocs") el.checked = true;
      if (id === "chkAutoNotifSound") el.checked = true;
      if (id === "chkAutoSltaMultiTab") el.checked = false;
      if (id === "inAutoSltaStandbyCount") {
        for (const val of ["2", "3", "4", "5"]) {
          el.appendChild(new StubEl("option", { value: val, textContent: `${val} tab` }));
        }
        el.value = "5";
      }
      if (id === "sltaMultiTabBadge") el.classList.add("hidden");
      if (id === "chkS1TmsHunt") el.checked = false;
      if (id === "chkS1TmsHunt1Page") el.checked = true;
      if (id === "chkS1TmsHuntBiodata") el.checked = true;
      if (id === "wrapS1TmsHunt" || id === "wrapS1TmsHuntOptions") el.classList.add("hidden");
      if (id === "chkS1MsHunt") el.checked = false;
      if (id === "chkS1MsHuntStrictProdiIpk") el.checked = true;
      if (id === "chkS1MsHuntStrictLamaran") el.checked = false;
      if (id === "wrapS1MsHunt" || id === "wrapS1MsHuntOptions") el.classList.add("hidden");
      elements.set(id, el);
    }
    return elements.get(id);
  };
  getEl("inFormasi").value = "Umum";
  getEl("inJenjang").value = "SLTA";

  let intervalCb = null;
  let now = 300000;
  let nextTabId = 400;
  const tabs = initialTabs.map((t) => ({ ...t }));
  const onActivated = makeEventRegistry();
  const onRemoved = makeEventRegistry();
  const onUpdated = makeEventRegistry();
  const storageState = { ...initialStorage };
  const storageListeners = [];

  class MockDate extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }

  const sandbox = {
    Date: MockDate,
    FormData: MockFormData,
    File: MockFile,
    Uint8Array,
    ArrayBuffer,
    atob: (b64) => Buffer.from(b64, "base64").toString("binary"),
    btoa: (str) => Buffer.from(str, "binary").toString("base64"),
    window: {
      RULES_2026: RULES,
    },
    document: {
      getElementById: (id) => getEl(id),
      createElement: (tag) => new StubEl(tag),
      querySelectorAll: () => [],
      addEventListener: () => {},
    },
    AbortSignal: { timeout: () => undefined },
    chrome: {
      runtime: {
        getURL: (p) => p,
        onMessage: { addListener: () => {} },
      },
      storage: {
        local: {
          get: (_k, cb) => cb?.({ ...storageState }),
          set: (obj) => {
            const changes = {};
            for (const [k, v] of Object.entries(obj)) {
              changes[k] = { oldValue: storageState[k], newValue: v };
              storageState[k] = v;
            }
            for (const fn of storageListeners) fn(changes, "local");
          },
          remove: (key) => {
            delete storageState[key];
          },
        },
        onChanged: { addListener: (fn) => storageListeners.push(fn) },
      },
      tabs: {
        create: async (opts = {}) => {
          const custom = onTabCreate ? await onTabCreate(opts) : null;
          const tab = custom || {
            id: nextTabId++,
            windowId: opts.windowId || 1,
            active: Boolean(opts.active),
            url: opts.url || "",
          };
          if (tab.active) {
            for (const existing of tabs) {
              if (existing.windowId === tab.windowId) existing.active = false;
            }
          }
          tabs.push(tab);
          if (tab.active) {
            onActivated.emit({ tabId: tab.id, windowId: tab.windowId });
          }
          return { ...tab };
        },
        query: async (q = {}) => {
          return tabs
            .filter((t) => {
              if (typeof q.active === "boolean" && t.active !== q.active) return false;
              if (typeof q.windowId === "number" && t.windowId !== q.windowId) return false;
              return true;
            })
            .map((t) => ({ ...t }));
        },
        remove: async (tabIds) => {
          const ids = Array.isArray(tabIds) ? tabIds : [tabIds];
          for (const id of ids) {
            const idx = tabs.findIndex((t) => t.id === id);
            if (idx >= 0) {
              const [removed] = tabs.splice(idx, 1);
              if (onTabRemove) await onTabRemove(id, removed);
              onRemoved.emit(id, { windowId: removed.windowId, isWindowClosing: false });
            }
          }
        },
        sendMessage: async (tabId, msg) => (onMessage ? onMessage(msg, tabId) : { ok: true }),
        onActivated,
        onRemoved,
        onUpdated,
      },
      scripting: { executeScript: async () => {} },
    },
    fetch: async (url, init) => {
      const u = String(url);
      if (u.startsWith("data:")) return { ok: true, blob: async () => ({ size: u.length }) };
      if (u.includes("rules_2026.json")) return { ok: true, json: async () => RULES };
      if (u.endsWith("/health")) return { ok: true, json: async () => ({ status: "ok", warmed: true }) };
      if (u.endsWith("/pelamar/status")) return { ok: true, json: async () => ({ loaded: false }) };
      if (u.endsWith("/pelamar/lookup")) return { ok: true, json: async () => ({ loaded: false, results: {} }) };
      if (onFetch) return onFetch(u, init);
      return { ok: true, json: async () => ({ ok: true }) };
    },
    setTimeout,
    clearTimeout,
    setInterval: (fn, ms) => {
      if (ms > 0 && ms < 1000) intervalCb = fn;
      return 1;
    },
    clearInterval: () => { intervalCb = null; },
    performance: { now: () => 0 },
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(rulesEngineCode, ctx);
  vm.runInContext(sidepanelCode, ctx);

  const flush = () => new Promise((r) => setTimeout(r, 20));
  return {
    getEl,
    tabs,
    storageState,
    emitTabActivated: (info) => onActivated.emit(info),
    emitTabRemoved: (tabId, info) => onRemoved.emit(tabId, info),
    emitTabUpdated: (tabId, changeInfo, tab) => onUpdated.emit(tabId, changeInfo, tab),
    advanceMs: (ms) => { now += ms; },
    tick: async () => {
      if (intervalCb) await intervalCb();
      await flush();
    },
    flush,
  };
}

test("manifest.json declares tabs permission and sidepanel.html exposes Multi-Tab SLTA controls (default OFF, count 5)", async () => {
  assert.ok(Array.isArray(manifestJson.permissions), "manifest.permissions must be an array");
  assert.ok(manifestJson.permissions.includes("tabs"), 'manifest.json must declare "tabs" permission');

  assert.match(sidepanelHtml, /id="wrapSltaMultiTab"/i);
  assert.match(sidepanelHtml, /id="chkAutoSltaMultiTab"/i);
  assert.doesNotMatch(sidepanelHtml, /id="chkAutoSltaMultiTab"[^>]*\bchecked\b/i, "Multi-Tab Standby checkbox must default to unchecked");
  assert.match(sidepanelHtml, /id="inAutoSltaStandbyCount"/i);
  assert.match(sidepanelHtml, /<option[^>]*value="2"[^>]*>/i);
  assert.match(sidepanelHtml, /<option[^>]*value="3"[^>]*>/i);
  assert.match(sidepanelHtml, /<option[^>]*value="4"[^>]*>/i);
  assert.match(sidepanelHtml, /<option[^>]*value="5"[^>]*selected[^>]*>/i);
  assert.match(sidepanelHtml, /id="sltaMultiTabBadge"[^>]*class="[^"]*hidden/i);

  const h = buildSidepanelMultiTabHarness();
  await h.flush();

  assert.equal(h.getEl("chkAutoSltaMultiTab").checked, false, "chkAutoSltaMultiTab defaults to false");
  assert.equal(h.getEl("inAutoSltaStandbyCount").value, "5", "inAutoSltaStandbyCount defaults to 5");
  assert.equal(
    h.getEl("inAutoSltaStandbyCount").options.map((o) => o.value).join(","),
    "2,3,4,5",
    "Standby count select must contain options 2..5"
  );
  assert.equal(h.getEl("wrapSltaMultiTab").classList.contains("hidden"), false, "#wrapSltaMultiTab visible in SLTA mode");
  assert.equal(h.getEl("sltaMultiTabBadge").classList.contains("hidden"), true, "#sltaMultiTabBadge hidden while Multi-Tab is OFF");

  // Switching to S-1 mode hides #wrapSltaMultiTab
  h.getEl("btnModeS1").trigger("click");
  await h.flush();
  assert.equal(h.getEl("wrapSltaMultiTab").classList.contains("hidden"), true, "#wrapSltaMultiTab must be hidden in S-1 mode");

  // Switching back to SLTA mode reveals #wrapSltaMultiTab
  h.getEl("btnModeSlta").trigger("click");
  await h.flush();
  assert.equal(h.getEl("wrapSltaMultiTab").classList.contains("hidden"), false, "#wrapSltaMultiTab visible again in SLTA mode");
});

test("Multi-Tab Standby toggle and count persist to chrome.storage.local and clamp 2..5", async () => {
  const h = buildSidepanelMultiTabHarness();
  await h.flush();

  h.getEl("chkAutoSltaMultiTab").checked = true;
  h.getEl("chkAutoSltaMultiTab").trigger("change");

  h.getEl("inAutoSltaStandbyCount").value = "4";
  h.getEl("inAutoSltaStandbyCount").trigger("change");
  await h.flush();

  assert.equal(h.storageState.autoSltaMultiTab, true);
  assert.equal(h.storageState.autoSltaStandbyCount, 4);
  assert.equal(h.getEl("sltaMultiTabBadge").classList.contains("hidden"), false, "Badge shown when Multi-Tab ON in SLTA mode");

  // Clamping: >5 clamps to 5, <2 clamps to 2
  h.getEl("inAutoSltaStandbyCount").value = "9";
  h.getEl("inAutoSltaStandbyCount").trigger("change");
  assert.equal(h.getEl("inAutoSltaStandbyCount").value, "5");
  assert.equal(h.storageState.autoSltaStandbyCount, 5);

  h.getEl("inAutoSltaStandbyCount").value = "1";
  h.getEl("inAutoSltaStandbyCount").trigger("change");
  assert.equal(h.getEl("inAutoSltaStandbyCount").value, "2");
  assert.equal(h.storageState.autoSltaStandbyCount, 2);

  h.getEl("inAutoSltaStandbyCount").value = "4";
  h.getEl("inAutoSltaStandbyCount").trigger("change");
  assert.equal(h.storageState.autoSltaStandbyCount, 4);

  // Reload harness from saved storage
  const h2 = buildSidepanelMultiTabHarness({ initialStorage: { ...h.storageState } });
  await h2.flush();
  assert.equal(h2.getEl("chkAutoSltaMultiTab").checked, true);
  assert.equal(h2.getEl("inAutoSltaStandbyCount").value, "4");
  assert.equal(h2.getEl("sltaMultiTabBadge").classList.contains("hidden"), false);

  // Out-of-bounds storage values clamp 2..5 on reload
  const hHigh = buildSidepanelMultiTabHarness({ initialStorage: { autoSltaMultiTab: true, autoSltaStandbyCount: 99 } });
  await hHigh.flush();
  assert.equal(hHigh.getEl("inAutoSltaStandbyCount").value, "5");

  const hLow = buildSidepanelMultiTabHarness({ initialStorage: { autoSltaMultiTab: true, autoSltaStandbyCount: 0 } });
  await hLow.flush();
  assert.equal(hLow.getEl("inAutoSltaStandbyCount").value, "2");
});
