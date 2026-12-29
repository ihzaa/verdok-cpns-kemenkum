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
  initialSessionStorage = {},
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
  onSessionGet,
} = {}) {
  const elements = new Map();
  const getEl = (id) => {
    if (!elements.has(id)) {
      const tag =
        id === "inAutoSltaStandbyCount" || id === "inAutoS1Jabatan"
          ? "select"
          : id === "inAutoSltaPreBookCount"
          ? "input"
          : "div";
      const el = new StubEl(tag, { id });
      if (id === "chkSkipClosedApplicant") el.checked = true;
      if (id === "chkAutoValidTranskrip") el.checked = true;
      if (id === "chkAutoValidLamaran") el.checked = true;
      if (id === "chkAutoSelectTms") el.checked = true;
      if (id === "chkAutoHighlightDocs") el.checked = true;
      if (id === "chkAutoNotifSound") el.checked = true;
      if (id === "chkAutoSltaMultiTab") el.checked = false;
      if (id === "chkAutoSltaPreBook") el.checked = false;
      if (id === "inAutoSltaStandbyCount") {
        for (let n = 2; n <= 20; n++) {
          const val = String(n);
          el.appendChild(new StubEl("option", { value: val, textContent: `${val} tab` }));
        }
        el.value = "5";
      }
      if (id === "inAutoSltaPreBookCount") {
        el.type = "number";
        el.min = "6";
        el.max = "500";
        el.value = "6";
      }
      if (id === "sltaPreBookSuffix") {
        el.textContent = "pelamar (+1)";
      }
      if (id === "sltaMultiTabBadge") el.classList.add("hidden");
      if (id === "sltaPreBookBadge") el.classList.add("hidden");
      if (id === "btnClearPreBookBackup") el.classList.add("hidden");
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
  const runtimeOnMessage = makeEventRegistry();
  const tabCreateCalls = [];
  const tabRemoveCalls = [];
  const storageState = { ...initialStorage };
  const sessionStorageState = { ...initialSessionStorage };
  const storageListeners = [];
  const windowListeners = {};
  const documentListeners = {};
  const copiedTexts = [];
  const sentMessages = [];
  let documentVisibilityState = "visible";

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
      addEventListener: (evt, fn) => {
        windowListeners[evt] = windowListeners[evt] || [];
        windowListeners[evt].push(fn);
      },
    },
    navigator: {
      clipboard: {
        writeText: async (text) => {
          copiedTexts.push(String(text));
        },
      },
    },
    document: {
      getElementById: (id) => getEl(id),
      createElement: (tag) => new StubEl(tag),
      querySelectorAll: () => [],
      get visibilityState() { return documentVisibilityState; },
      addEventListener: (evt, fn) => {
        documentListeners[evt] = documentListeners[evt] || [];
        documentListeners[evt].push(fn);
      },
    },
    AbortSignal: { timeout: () => undefined },
    chrome: {
      runtime: {
        getURL: (p) => p,
        onMessage: runtimeOnMessage,
      },
      storage: {
        local: {
          get: (keys, cb) => {
            let out;
            if (!keys) {
              out = { ...storageState };
            } else if (Array.isArray(keys)) {
              out = {};
              for (const k of keys) {
                if (Object.prototype.hasOwnProperty.call(storageState, k)) {
                  out[k] = storageState[k];
                }
              }
            } else if (typeof keys === "string") {
              out = Object.prototype.hasOwnProperty.call(storageState, keys)
                ? { [keys]: storageState[keys] }
                : {};
            } else {
              out = { ...storageState };
            }
            if (typeof cb === "function") {
              cb(out);
              return undefined;
            }
            return Promise.resolve(out);
          },
          set: (obj, cb) => {
            const changes = {};
            for (const [k, v] of Object.entries(obj)) {
              changes[k] = { oldValue: storageState[k], newValue: v };
              storageState[k] = v;
            }
            for (const fn of storageListeners) fn(changes, "local");
            if (typeof cb === "function") {
              cb();
              return undefined;
            }
            return Promise.resolve();
          },
          remove: (keys, cb) => {
            const list = Array.isArray(keys) ? keys : [keys];
            const changes = {};
            for (const key of list) {
              if (Object.prototype.hasOwnProperty.call(storageState, key)) {
                changes[key] = { oldValue: storageState[key], newValue: undefined };
                delete storageState[key];
              }
            }
            if (Object.keys(changes).length > 0) {
              for (const fn of storageListeners) fn(changes, "local");
            }
            if (typeof cb === "function") {
              cb();
              return undefined;
            }
            return Promise.resolve();
          },
        },
        session: {
          get: async (keys) => {
            if (onSessionGet) return await onSessionGet(keys, sessionStorageState);
            if (!keys) return { ...sessionStorageState };
            const list = Array.isArray(keys) ? keys : [keys];
            const out = {};
            for (const k of list) {
              if (Object.prototype.hasOwnProperty.call(sessionStorageState, k)) {
                out[k] = sessionStorageState[k];
              }
            }
            return out;
          },
          set: async (obj) => {
            for (const [k, v] of Object.entries(obj || {})) {
              sessionStorageState[k] = v;
            }
          },
          remove: async (keys) => {
            const list = Array.isArray(keys) ? keys : [keys];
            for (const k of list) delete sessionStorageState[k];
          },
        },
        onChanged: { addListener: (fn) => storageListeners.push(fn) },
      },
      tabs: {
        create: async (opts = {}) => {
          tabCreateCalls.push({ ...opts });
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
            tabRemoveCalls.push(id);
            const idx = tabs.findIndex((t) => t.id === id);
            if (idx >= 0) {
              const [removed] = tabs.splice(idx, 1);
              if (onTabRemove) await onTabRemove(id, removed);
              onRemoved.emit(id, { windowId: removed.windowId, isWindowClosing: false });
            }
          }
        },
        sendMessage: async (tabId, msg) => {
          sentMessages.push({ tabId, msg });
          return onMessage ? onMessage(msg, tabId) : { ok: true };
        },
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
    setTimeout: (fn, ms) => {
      const t = setTimeout(fn, ms);
      if (ms >= 1000 && typeof t?.unref === "function") t.unref();
      return t;
    },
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
    tabCreateCalls,
    tabRemoveCalls,
    storageState,
    sessionStorageState,
    sentMessages,
    copiedTexts,
    ctx,
    evalInCtx: (expr) => vm.runInContext(expr, ctx),
    emitRuntimeMessage: (msg, sender = {}) => runtimeOnMessage.emit(msg, sender),
    emitTabActivated: (info) => onActivated.emit(info),
    emitTabRemoved: (tabId, info) => onRemoved.emit(tabId, info),
    emitTabUpdated: (tabId, changeInfo, tab) => onUpdated.emit(tabId, changeInfo, tab),
    emitWindowEvent: (evt) => {
      for (const fn of windowListeners[evt] || []) fn();
    },
    emitDocumentEvent: (evt, visState) => {
      if (visState) documentVisibilityState = visState;
      for (const fn of documentListeners[evt] || []) fn();
    },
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
  for (let n = 6; n <= 20; n++) {
    assert.match(sidepanelHtml, new RegExp(`<option[^>]*value="${n}"[^>]*>`, "i"));
  }
  assert.match(sidepanelHtml, /id="sltaMultiTabBadge"[^>]*class="[^"]*hidden/i);

  const h = buildSidepanelMultiTabHarness();
  await h.flush();

  assert.equal(h.getEl("chkAutoSltaMultiTab").checked, false, "chkAutoSltaMultiTab defaults to false");
  assert.equal(h.getEl("inAutoSltaStandbyCount").value, "5", "inAutoSltaStandbyCount defaults to 5");
  assert.equal(
    h.getEl("inAutoSltaStandbyCount").options.map((o) => o.value).join(","),
    "2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20",
    "Standby count select must contain options 2..20"
  );
  assert.equal(h.getEl("wrapSltaMultiTab").classList.contains("hidden"), false, "#wrapSltaMultiTab visible in SLTA mode");
  assert.equal(h.getEl("sltaMultiTabBadge").classList.contains("hidden"), true, "#sltaMultiTabBadge hidden while Multi-Tab is OFF");

  // Switching to S-1 mode keeps #wrapSltaMultiTab visible (multi-tab without booking) and hides #wrapSltaPreBook
  h.getEl("btnModeS1").trigger("click");
  await h.flush();
  assert.equal(h.getEl("wrapSltaMultiTab").classList.contains("hidden"), false, "#wrapSltaMultiTab must stay visible in S-1 mode");
  assert.equal(h.getEl("wrapSltaPreBook").classList.contains("hidden"), true, "#wrapSltaPreBook must remain hidden in S-1 mode");

  // Switching back to SLTA mode reveals #wrapSltaMultiTab and #wrapSltaPreBook
  h.getEl("btnModeSlta").trigger("click");
  await h.flush();
  assert.equal(h.getEl("wrapSltaMultiTab").classList.contains("hidden"), false, "#wrapSltaMultiTab visible again in SLTA mode");
  assert.equal(h.getEl("wrapSltaPreBook").classList.contains("hidden"), false, "#wrapSltaPreBook visible again in SLTA mode");
});

test("Multi-Tab Standby toggle and count persist to chrome.storage.local and clamp 2..20", async () => {
  const h = buildSidepanelMultiTabHarness();
  await h.flush();

  h.getEl("chkAutoSltaMultiTab").checked = true;
  h.getEl("chkAutoSltaMultiTab").trigger("change");

  h.getEl("inAutoSltaStandbyCount").value = "12";
  h.getEl("inAutoSltaStandbyCount").trigger("change");
  await h.flush();

  assert.equal(h.storageState.autoSltaMultiTab, true);
  assert.equal(h.storageState.autoSltaStandbyCount, 12);
  assert.equal(h.getEl("sltaMultiTabBadge").classList.contains("hidden"), false, "Badge shown when Multi-Tab ON in SLTA mode");

  // Clamping: 20 is valid, >20 clamps to 20, <2 clamps to 2
  h.getEl("inAutoSltaStandbyCount").value = "20";
  h.getEl("inAutoSltaStandbyCount").trigger("change");
  assert.equal(h.getEl("inAutoSltaStandbyCount").value, "20");
  assert.equal(h.storageState.autoSltaStandbyCount, 20);

  h.getEl("inAutoSltaStandbyCount").value = "21";
  h.getEl("inAutoSltaStandbyCount").trigger("change");
  assert.equal(h.getEl("inAutoSltaStandbyCount").value, "20");
  assert.equal(h.storageState.autoSltaStandbyCount, 20);

  h.getEl("inAutoSltaStandbyCount").value = "1";
  h.getEl("inAutoSltaStandbyCount").trigger("change");
  assert.equal(h.getEl("inAutoSltaStandbyCount").value, "2");
  assert.equal(h.storageState.autoSltaStandbyCount, 2);

  h.getEl("inAutoSltaStandbyCount").value = "12";
  h.getEl("inAutoSltaStandbyCount").trigger("change");
  assert.equal(h.storageState.autoSltaStandbyCount, 12);

  // Reload harness from saved storage
  const h2 = buildSidepanelMultiTabHarness({ initialStorage: { ...h.storageState } });
  await h2.flush();
  assert.equal(h2.getEl("chkAutoSltaMultiTab").checked, true);
  assert.equal(h2.getEl("inAutoSltaStandbyCount").value, "12");
  assert.equal(h2.getEl("sltaMultiTabBadge").classList.contains("hidden"), false);

  // Out-of-bounds storage values clamp 2..20 on reload
  const hHigh = buildSidepanelMultiTabHarness({ initialStorage: { autoSltaMultiTab: true, autoSltaStandbyCount: 99 } });
  await hHigh.flush();
  assert.equal(hHigh.getEl("inAutoSltaStandbyCount").value, "20");

  const hLow = buildSidepanelMultiTabHarness({ initialStorage: { autoSltaMultiTab: true, autoSltaStandbyCount: 0 } });
  await hLow.flush();
  assert.equal(hLow.getEl("inAutoSltaStandbyCount").value, "2");
});

function collectNodeText(el) {
  if (!el) return "";
  const own = el.textContent || el.innerText || "";
  const childText = (el.children || []).map(collectNodeText).join(" ");
  return `${own} ${childText}`.replace(/\s+/g, " ").trim();
}

function findButtons(el, predicate) {
  const out = [];
  const walk = (node) => {
    if (!node) return;
    if (node.tagName === "BUTTON" && predicate(node)) out.push(node);
    for (const ch of node.children || []) walk(ch);
  };
  walk(el);
  return out;
}

function makeApplicantFixtures({ tabBTgl = "2001-02-02" } = {}) {
  const tabAId = 303;
  const tabBId = 404;
  const dataByTab = {
    [tabAId]: {
      nik: "1111111111111111",
      no_register: "REG-1111",
      nama: "PELAMAR SATU",
      tempat_lahir_ktp: "JAKARTA",
      tgl_lahir_ktp: "2000-01-01",
      tempat_lahir_ijazah: "JAKARTA",
      tgl_lahir_ijazah: "2000-01-01",
      jabatan: "PENGADMINISTRASI PERKANTORAN",
      prodi: "SLTA SEDERAJAT",
      formasi: "Umum",
      docs: [
        { docType: "ktp", kind: "image", mode: "direct", url: "https://sscasn/ktp-a.jpg", label: "e-KTP Tab A" },
        { docType: "transkrip", kind: "pdf", mode: "modal_button", buttonText: "Transkrip A", label: "Daftar Nilai A" },
        { docType: "surat_lamaran", kind: "pdf", mode: "modal_button", buttonText: "Lamaran A", label: "Surat Lamaran A" },
      ],
    },
    [tabBId]: {
      nik: "2222222222222222",
      no_register: "REG-2222",
      nama: "PELAMAR DUA",
      tempat_lahir_ktp: "BANDUNG",
      tgl_lahir_ktp: tabBTgl,
      tempat_lahir_ijazah: "BANDUNG",
      tgl_lahir_ijazah: tabBTgl,
      jabatan: "PENGADMINISTRASI PERKANTORAN",
      prodi: "SLTA SEDERAJAT",
      formasi: "Umum",
      docs: [
        { docType: "ktp", kind: "image", mode: "direct", url: "https://sscasn/ktp-b.jpg", label: "e-KTP Tab B" },
        { docType: "transkrip", kind: "pdf", mode: "modal_button", buttonText: "Transkrip B", label: "Daftar Nilai B" },
        { docType: "surat_lamaran", kind: "pdf", mode: "modal_button", buttonText: "Lamaran B", label: "Surat Lamaran B" },
      ],
    },
  };
  return { tabAId, tabBId, dataByTab };
}

function buildMultiTabScanHarness({ tabBTgl = "2001-02-02", tabBTms = false } = {}) {
  const { tabAId, tabBId, dataByTab } = makeApplicantFixtures({ tabBTgl });
  const h = buildSidepanelMultiTabHarness({
    initialTabs: [
      {
        id: tabAId,
        windowId: 1,
        active: true,
        url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/detail/1111",
      },
      {
        id: tabBId,
        windowId: 1,
        active: false,
        url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/detail/2222",
      },
    ],
    onMessage: async (msg, tabId) => {
      const p = dataByTab[tabId];
      if (!p) return { ok: false, error: "unknown tab" };
      if (msg.type === "EXTRACT_SSCASN_DATA") return { ok: true, data: p };
      if (msg.type === "EXPAND_KTP_SECTION") {
        return { ok: true, expanded: true, ktpImgUrl: p.docs[0].url };
      }
      if (msg.type === "FETCH_DOC_BLOB") {
        const marker = Buffer.from(p.nik).toString("base64");
        return { ok: true, base64: marker, contentType: "image/jpeg", sourceUrl: msg.url };
      }
      if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") {
        const marker = Buffer.from(`${p.nik}:${msg.buttonText}`).toString("base64");
        return {
          ok: true,
          base64: marker,
          contentType: "application/pdf",
          sourceUrl: `blob:https://sscasn/${p.nik}/${encodeURIComponent(msg.buttonText)}`,
        };
      }
      if (msg.type === "SET_DOC_VALID") return { ok: true, toggled: true, alreadyValid: false };
      if (msg.type === "SET_SURAT_LAMARAN_VALID") return { ok: true, toggled: true, alreadyValid: false };
      if (msg.type === "SELECT_DOC_TMS_REASON") return { ok: true, selected: msg.optionText, alreadySelected: false };
      if (msg.type === "FILL_TMS_TEXTAREA") return { ok: true };
      return { ok: true };
    },
    onFetch: async (url, init) => {
      if (url.includes("/annotated-pdf/")) {
        return { ok: true, arrayBuffer: async () => new Uint8Array([37, 80, 68, 70]).buffer };
      }
      if (!url.endsWith("/analyze")) return { ok: true, json: async () => ({ ok: true }) };
      const dt = init.body.get("doc_type");
      const refRaw = init.body.get("reference_json");
      const ref = refRaw ? JSON.parse(refRaw) : {};
      const nik = ref.nik || "";
      const nama = ref.nama || "";
      const tgl = ref.tgl_lahir || "";
      const isTabB = nik === "2222222222222222";
      if (dt === "ktp") {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            doc_type: "ktp",
            page_count: 1,
            identity: { nik, nama, tgl_lahir: tgl },
            cross_check: { has_mismatch: false, fields: { nik: { status: "match" }, nama: { status: "match" }, tgl_lahir: { status: "match" } } },
            highlights: [{ category: "nik", severity: "MS", label: "OK NIK" }],
            findings: [{ severity: "MS", title: `e-KTP ${nik} Valid`, tms_id: "" }],
          }),
        };
      }
      if (dt === "transkrip_slta") {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            doc_type: "transkrip_slta",
            page_count: 1,
            annotated_pdf_id: `tok-${nik}-dn`,
            highlights: [{ category: "judul", severity: "MS", label: "OK", page: 0 }],
            identity: { nama, tgl_lahir: tgl },
            cross_check: { has_mismatch: false, fields: { nama: { status: "match" }, tgl_lahir: { status: "match" } } },
            checks: { title_ok: true, title_matched: "Daftar Nilai", bottom_stamp: true, legalisir_detected: false },
            findings: [{ severity: "MS", title: `Daftar Nilai ${nik} Lengkap`, tms_id: "" }],
          }),
        };
      }
      if (dt === "surat_lamaran") {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            doc_type: "surat_lamaran",
            page_count: 2,
            annotated_pdf_id: `tok-${nik}-sl`,
            highlights: [{ category: "tujuan", severity: isTabB && tabBTms ? "TMS" : "MS", label: "Tujuan", page: 0 }],
            identity: { nik, nama, tgl_lahir: tgl },
            cross_check: { has_mismatch: false, fields: { nik: { status: "match" }, nama: { status: "match" }, tgl_lahir: { status: "match" } } },
            checks: {
              tujuan_status: isTabB && tabBTms ? "tms" : "ms",
              pernyataan_points: { count: 11, butir_count: 11, status: "ms" },
              meterai_status: "ms",
              ttd_status: "ms",
            },
            surat_lamaran_auth: {
              eligible_auto_valid: !(isTabB && tabBTms),
              meterai: { confidence: "high" },
              signature: { confidence: "high", ink_color: "black" },
            },
            findings: isTabB && tabBTms
              ? [{ severity: "TMS", title: "Tujuan Surat Salah Instansi (Tab B)", detail: "Cek tujuan", tms_id: "2g" }]
              : [{ severity: "MS", title: `Surat Lamaran ${nik} Valid`, tms_id: "" }],
          }),
        };
      }
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });
  return { h, tabAId, tabBId };
}

test("runQuickSltaCheck({ tabId, background: true }) scans background tab without mutating active tab UI or globals", async () => {
  const { h, tabAId, tabBId } = buildMultiTabScanHarness();
  await h.flush();

  // Foreground scan on active Tab A first so Tab A's UI & globals are populated
  const resA = await h.ctx.runQuickSltaCheck(null);
  await h.flush();
  assert.equal(resA.ok, true);
  assert.equal(h.getEl("inTglKtp").value, "2000-01-01");
  assert.equal(h.evalInCtx("CURRENT_SSCASN_IDENTITY.nik"), "1111111111111111");
  const tabASltaHtmlSnapshot = collectNodeText(h.getEl("sltaQuickResults"));
  assert.match(tabASltaHtmlSnapshot, /1111111111111111/);

  // Clear recorded messages before running background scan on Tab B
  h.sentMessages.length = 0;

  const progressUpdates = [];
  const resB = await h.ctx.runQuickSltaCheck(null, {
    tabId: tabBId,
    background: true,
    onProgress: (txt) => progressUpdates.push(txt),
  });
  await h.flush();

  assert.equal(resB.ok, true);
  assert.equal(resB.applicantKey, "2222222222222222");
  assert.ok(progressUpdates.length >= 1, "onProgress should receive background scan updates");

  // All SSCASN messages must target tabBId, NEVER tabAId
  const sentToTabA = h.sentMessages.filter((m) => m.tabId === tabAId);
  const sentToTabB = h.sentMessages.filter((m) => m.tabId === tabBId);
  assert.equal(sentToTabA.length, 0, "No SSCASN messages may be sent to active Tab A during background scan");
  for (const expectedType of [
    "EXTRACT_SSCASN_DATA",
    "EXPAND_KTP_SECTION",
    "OPEN_AND_FETCH_DOC_BUTTON",
    "FETCH_DOC_BLOB",
    "SET_DOC_VALID",
    "SET_SURAT_LAMARAN_VALID",
    "APPLY_KTP_HIGHLIGHTS",
    "APPLY_PDF_HIGHLIGHTS",
  ]) {
    assert.ok(
      sentToTabB.some((m) => m.msg.type === expectedType),
      `Expected ${expectedType} to be sent to tabB (${tabBId})`
    );
  }

  // Tab A UI & globals remain 100% untouched
  assert.equal(collectNodeText(h.getEl("sltaQuickResults")), tabASltaHtmlSnapshot);
  assert.equal(h.getEl("inTglKtp").value, "2000-01-01");
  assert.equal(h.evalInCtx("CURRENT_SSCASN_IDENTITY.nik"), "1111111111111111");

  // tabResultsCache contains Tab B entry with stage: "ready" and NIK 2222...
  const cacheMap = h.evalInCtx("tabResultsCache");
  assert.ok(cacheMap.has(tabBId), "tabResultsCache must store entry for tabB");
  const entryB = cacheMap.get(tabBId);
  assert.equal(entryB.stage, "ready");
  assert.equal(entryB.nik, "2222222222222222");
  assert.ok(Array.isArray(entryB.quickResultNodes) && entryB.quickResultNodes.length > 0);
});

test("hydrateSidePanelFromTabCache(tabId) restores cached cards, form fields, detected docs, and interactive listeners", async () => {
  const { h, tabAId, tabBId } = buildMultiTabScanHarness({ tabBTgl: "1985-03-04", tabBTms: true });
  await h.flush();

  await h.ctx.runQuickSltaCheck(null);
  await h.flush();
  await h.ctx.runQuickSltaCheck(null, { tabId: tabBId, background: true });
  await h.flush();

  // Switch active tab to Tab B and hydrate Side Panel from cache
  h.tabs[0].active = false;
  h.tabs[1].active = true;
  h.sentMessages.length = 0;

  const hydrated = h.ctx.hydrateSidePanelFromTabCache(tabBId);
  assert.equal(hydrated, true);

  // Side panel now reflects Tab B
  const resultsText = collectNodeText(h.getEl("sltaQuickResults"));
  assert.match(resultsText, /USIA TMS|2222222222222222|Tujuan Surat Salah Instansi/i);
  assert.doesNotMatch(resultsText, /1111111111111111/);
  assert.equal(h.getEl("inTglKtp").value, "1985-03-04");
  assert.equal(h.evalInCtx("CURRENT_SSCASN_IDENTITY.nik"), "2222222222222222");
  assert.equal(h.getEl("pageDocsSection").classList.contains("hidden"), false);
  const docsText = collectNodeText(h.getEl("pageDocsList"));
  assert.match(docsText, /Daftar Nilai B/);
  assert.match(docsText, /Surat Lamaran B/);

  // Interactive click listeners on restored cards still fire properly
  const copyBtns = findButtons(h.getEl("sltaQuickResults"), (b) => /Salin TMS \[3q\]/i.test(b.textContent));
  const fillBtns = findButtons(h.getEl("sltaQuickResults"), (b) => /Isi.*Kotak TMS/i.test(b.textContent));
  assert.ok(copyBtns.length >= 1, "Restored card must contain Salin TMS [3q] button");
  assert.ok(fillBtns.length >= 1, "Restored card must contain Isi ke Kotak TMS button");

  copyBtns[0].trigger("click");
  await h.flush();
  assert.ok(h.copiedTexts.length >= 1, "Clicking cached Salin TMS button must copy TMS text");
  assert.match(h.copiedTexts[0], /usia/i);

  fillBtns[0].trigger("click");
  await h.flush();
  const fillMsg = h.sentMessages.find((m) => m.tabId === tabBId && m.msg.type === "FILL_TMS_TEXTAREA");
  assert.ok(fillMsg, "Clicking cached Isi ke Kotak TMS button must send FILL_TMS_TEXTAREA to Tab B");

  // Uncached tab returns false, and resetActiveSidePanelResults clears UI
  assert.equal(h.ctx.hydrateSidePanelFromTabCache(99999), false);
  h.ctx.resetActiveSidePanelResults("Tab belum discan");
  assert.equal(h.getEl("sltaQuickResults").children.length, 0);
  assert.equal(h.getEl("verifResults").children.length, 0);
  assert.equal(h.getEl("formasiChecklist").children.length, 0);
  assert.equal(h.getEl("pageDocsSection").classList.contains("hidden"), true);
  assert.equal(h.getEl("pageStatus").textContent, "Tab belum discan");

  // Switching back to Tab A restores Tab A from cache cleanly
  h.tabs[0].active = true;
  h.tabs[1].active = false;
  assert.equal(h.ctx.hydrateSidePanelFromTabCache(tabAId), true);
  assert.equal(h.getEl("inTglKtp").value, "2000-01-01");
  assert.match(collectNodeText(h.getEl("sltaQuickResults")), /1111111111111111/);
});

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function buildOcrQueueHarness({ tabIds = [101, 102, 103], activeTabId = 303, activeTabUrl = "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026" } = {}) {
  const gates = {};
  const dataByTab = {};
  const nikByTab = {};
  const startedTabOrder = [];
  const inFlightTabs = new Set();
  let maxConcurrentTabs = 0;

  for (const tid of tabIds) {
    const suffix = String(tid).padStart(4, "0");
    const nik = `320101000000${suffix}`;
    nikByTab[tid] = nik;
    gates[tid] = createDeferred();
    dataByTab[tid] = {
      nik,
      no_register: `REG-${tid}`,
      nama: `PELAMAR TAB ${tid}`,
      tempat_lahir_ktp: "JAKARTA",
      tgl_lahir_ktp: "2000-01-01",
      tempat_lahir_ijazah: "JAKARTA",
      tgl_lahir_ijazah: "2000-01-01",
      jabatan: "PENGADMINISTRASI PERKANTORAN",
      prodi: "SLTA SEDERAJAT",
      formasi: "Umum",
      docs: [
        { docType: "ktp", kind: "image", mode: "direct", url: `https://sscasn/ktp-${tid}.jpg`, label: `e-KTP ${tid}` },
        { docType: "transkrip", kind: "pdf", mode: "modal_button", buttonText: `Transkrip ${tid}`, label: `Daftar Nilai ${tid}` },
        { docType: "surat_lamaran", kind: "pdf", mode: "modal_button", buttonText: `Lamaran ${tid}`, label: `Surat Lamaran ${tid}` },
      ],
    };
  }

  const tabByNik = Object.fromEntries(Object.entries(nikByTab).map(([tid, nik]) => [nik, Number(tid)]));

  const initialTabs = [
    {
      id: activeTabId,
      windowId: 1,
      active: true,
      url: activeTabUrl,
    },
    ...tabIds.map((tid) => ({
      id: tid,
      windowId: 1,
      active: false,
      url: `https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/detail/${tid}`,
    })),
  ];

  const h = buildSidepanelMultiTabHarness({
    initialTabs,
    initialStorage: { autoSltaMultiTab: true, autoSltaStandbyCount: 5 },
    onMessage: async (msg, tabId) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        return { ok: true, state: { pageType: "other" } };
      }
      const p = dataByTab[tabId];
      if (!p) return { ok: false, error: `Tab ${tabId} tidak ada` };
      if (msg.type === "EXTRACT_SSCASN_DATA") return { ok: true, data: p };
      if (msg.type === "EXPAND_KTP_SECTION") return { ok: true, expanded: true, ktpImgUrl: p.docs[0].url };
      if (msg.type === "FETCH_DOC_BLOB") {
        return { ok: true, base64: Buffer.from(p.nik).toString("base64"), contentType: "image/jpeg", sourceUrl: msg.url };
      }
      if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") {
        return {
          ok: true,
          base64: Buffer.from(`${p.nik}:${msg.buttonText}`).toString("base64"),
          contentType: "application/pdf",
          sourceUrl: `blob:https://sscasn/${p.nik}/${encodeURIComponent(msg.buttonText)}`,
        };
      }
      if (msg.type === "SET_DOC_VALID") return { ok: true, toggled: true, alreadyValid: false };
      if (msg.type === "SET_SURAT_LAMARAN_VALID") return { ok: true, toggled: true, alreadyValid: false };
      return { ok: true };
    },
    onFetch: async (url, init) => {
      if (url.includes("/annotated-pdf/")) {
        return { ok: true, arrayBuffer: async () => new Uint8Array([37, 80, 68, 70]).buffer };
      }
      if (!url.endsWith("/analyze")) return { ok: true, json: async () => ({ ok: true }) };
      const dt = init.body.get("doc_type");
      const refRaw = init.body.get("reference_json");
      const ref = refRaw ? JSON.parse(refRaw) : {};
      const nik = ref.nik || "";
      const nama = ref.nama || "";
      const tgl = ref.tgl_lahir || "";
      const tid = tabByNik[nik];

      if (dt === "ktp" && tid) {
        if (!startedTabOrder.includes(tid)) startedTabOrder.push(tid);
        inFlightTabs.add(tid);
        if (inFlightTabs.size > maxConcurrentTabs) maxConcurrentTabs = inFlightTabs.size;
        try {
          await gates[tid].promise;
        } finally {
          inFlightTabs.delete(tid);
        }
        return {
          ok: true,
          json: async () => ({
            ok: true,
            doc_type: "ktp",
            page_count: 1,
            identity: { nik, nama, tgl_lahir: tgl },
            cross_check: { has_mismatch: false, fields: { nik: { status: "match" }, nama: { status: "match" }, tgl_lahir: { status: "match" } } },
            highlights: [{ category: "nik", severity: "MS", label: "OK NIK" }],
            findings: [{ severity: "MS", title: `e-KTP ${nik} Valid`, tms_id: "" }],
          }),
        };
      }
      if (dt === "transkrip_slta") {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            doc_type: "transkrip_slta",
            page_count: 1,
            annotated_pdf_id: `tok-${nik}-dn`,
            highlights: [{ category: "judul", severity: "MS", label: "OK", page: 0 }],
            identity: { nama, tgl_lahir: tgl },
            cross_check: { has_mismatch: false, fields: { nama: { status: "match" }, tgl_lahir: { status: "match" } } },
            checks: { title_ok: true, title_matched: "Daftar Nilai", bottom_stamp: true, legalisir_detected: false },
            findings: [{ severity: "MS", title: `Daftar Nilai ${nik} Lengkap`, tms_id: "" }],
          }),
        };
      }
      if (dt === "surat_lamaran") {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            doc_type: "surat_lamaran",
            page_count: 2,
            annotated_pdf_id: `tok-${nik}-sl`,
            highlights: [{ category: "tujuan", severity: "MS", label: "Tujuan", page: 0 }],
            identity: { nik, nama, tgl_lahir: tgl },
            cross_check: { has_mismatch: false, fields: { nik: { status: "match" }, nama: { status: "match" }, tgl_lahir: { status: "match" } } },
            checks: {
              tujuan_status: "ms",
              pernyataan_points: { count: 11, butir_count: 11, status: "ms" },
              meterai_status: "ms",
              ttd_status: "ms",
            },
            surat_lamaran_auth: {
              eligible_auto_valid: true,
              meterai: { confidence: "high" },
              signature: { confidence: "high", ink_color: "black" },
            },
            findings: [{ severity: "MS", title: `Surat Lamaran ${nik} Valid`, tms_id: "" }],
          }),
        };
      }
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });

  const seedTabPool = () => {
    const pool = h.evalInCtx("tabPool");
    for (const tid of tabIds) {
      pool.set(tid, {
        tabId: tid,
        role: "detail",
        stage: "ocr_queued",
        nik: nikByTab[tid],
        noRegister: `REG-${tid}`,
        applicantKey: nikByTab[tid],
      });
    }
    h.evalInCtx(`currentActiveTabId = ${activeTabId}`);
    return pool;
  };

  return {
    h,
    gates,
    nikByTab,
    startedTabOrder,
    inFlightTabs,
    getMaxConcurrentTabs: () => maxConcurrentTabs,
    seedTabPool,
  };
}

test("enqueueSltaOcrTab processes background tabs serially (max 1 tab OCR running at a time)", async () => {
  const { h, gates, startedTabOrder, getMaxConcurrentTabs, seedTabPool } = buildOcrQueueHarness();
  await h.flush();
  const pool = seedTabPool();

  h.ctx.enqueueSltaOcrTab(101);
  h.ctx.enqueueSltaOcrTab(102);
  h.ctx.enqueueSltaOcrTab(103);
  await h.flush();

  // Only tab 101 is running; 102 and 103 remain queued
  assert.deepEqual(startedTabOrder, [101]);
  assert.equal(getMaxConcurrentTabs(), 1);
  assert.equal(h.evalInCtx("ocrRunningTabId"), 101);
  assert.equal(h.evalInCtx("ocrQueueRunning"), true);
  assert.deepEqual(Array.from(h.evalInCtx("ocrQueue")), [102, 103]);
  assert.equal(pool.get(101).stage, "ocr_running");
  assert.equal(pool.get(102).stage, "ocr_queued");
  assert.equal(pool.get(103).stage, "ocr_queued");

  // Resolve 101 -> 102 starts, 103 still queued
  gates[101].resolve();
  await h.flush();
  assert.deepEqual(startedTabOrder, [101, 102]);
  assert.equal(getMaxConcurrentTabs(), 1);
  assert.equal(h.evalInCtx("ocrRunningTabId"), 102);
  assert.deepEqual(Array.from(h.evalInCtx("ocrQueue")), [103]);
  assert.equal(pool.get(101).stage, "ready");
  assert.equal(pool.get(102).stage, "ocr_running");

  // Resolve 102 -> 103 starts
  gates[102].resolve();
  await h.flush();
  assert.deepEqual(startedTabOrder, [101, 102, 103]);
  assert.equal(getMaxConcurrentTabs(), 1);
  assert.equal(h.evalInCtx("ocrRunningTabId"), 103);
  assert.deepEqual(Array.from(h.evalInCtx("ocrQueue")), []);
  assert.equal(pool.get(102).stage, "ready");
  assert.equal(pool.get(103).stage, "ocr_running");

  // Resolve 103 -> queue drains cleanly
  gates[103].resolve();
  await h.flush();
  assert.equal(getMaxConcurrentTabs(), 1);
  assert.equal(h.evalInCtx("ocrRunningTabId"), null);
  assert.equal(h.evalInCtx("ocrQueueRunning"), false);
  assert.equal(pool.get(103).stage, "ready");
  const cache = h.evalInCtx("tabResultsCache");
  assert.equal(cache.get(101)?.stage, "ready");
  assert.equal(cache.get(102)?.stage, "ready");
  assert.equal(cache.get(103)?.stage, "ready");
});

test("promoteTabInOcrQueue moves newly activated tab ahead of queued background tabs", async () => {
  const { h, gates, nikByTab, startedTabOrder, seedTabPool } = buildOcrQueueHarness();
  await h.flush();
  seedTabPool();

  h.ctx.enqueueSltaOcrTab(101);
  h.ctx.enqueueSltaOcrTab(102);
  h.ctx.enqueueSltaOcrTab(103);
  await h.flush();

  assert.deepEqual(startedTabOrder, [101]);
  assert.deepEqual(Array.from(h.evalInCtx("ocrQueue")), [102, 103]);

  // User switches active tab to 103 while 101 is still running
  h.evalInCtx("currentActiveTabId = 103");
  h.ctx.promoteTabInOcrQueue(103);
  assert.deepEqual(Array.from(h.evalInCtx("ocrQueue")), [103, 102]);
  assert.equal(h.getEl("sltaLoader").classList.contains("hidden"), false);

  // Finish 101 -> 103 runs immediately BEFORE 102
  gates[101].resolve();
  await h.flush();
  assert.deepEqual(startedTabOrder, [101, 103]);
  assert.equal(h.evalInCtx("ocrRunningTabId"), 103);
  assert.deepEqual(Array.from(h.evalInCtx("ocrQueue")), [102]);

  // Finish 103 -> Side Panel hydrates with 103's results, then 102 runs in background
  gates[103].resolve();
  await h.flush();
  assert.equal(h.evalInCtx("CURRENT_SSCASN_IDENTITY.nik"), nikByTab[103]);
  assert.match(collectNodeText(h.getEl("sltaQuickResults")), new RegExp(nikByTab[103]));
  assert.equal(h.getEl("sltaLoader").classList.contains("hidden"), true);
  assert.deepEqual(startedTabOrder, [101, 103, 102]);

  // Finish 102 -> completes in background without overwriting active Tab 103 UI
  gates[102].resolve();
  await h.flush();
  assert.equal(h.evalInCtx("CURRENT_SSCASN_IDENTITY.nik"), nikByTab[103]);
  assert.match(collectNodeText(h.getEl("sltaQuickResults")), new RegExp(nikByTab[103]));
  assert.equal(h.evalInCtx("tabResultsCache").get(102)?.stage, "ready");
});

test("Closing a tab mid-OCR or while queued removes it cleanly without calling stopAutoSlta", async () => {
  // Case A: closing tab mid-OCR whose promise rejects, plus closing a queued tab
  {
    const { h, gates, startedTabOrder, seedTabPool } = buildOcrQueueHarness();
    await h.flush();

    h.getEl("btnToggleAutoSlta").trigger("click");
    await h.flush();
    assert.equal(h.evalInCtx("autoSltaEnabled"), true);
    const pool = seedTabPool();

    h.ctx.enqueueSltaOcrTab(101);
    h.ctx.enqueueSltaOcrTab(102);
    h.ctx.enqueueSltaOcrTab(103);
    await h.flush();
    assert.deepEqual(startedTabOrder, [101]);

    // Remove queued tab 103 before it starts
    h.ctx.removeTabFromOcrQueue(103);
    pool.delete(103);
    assert.deepEqual(Array.from(h.evalInCtx("ocrQueue")), [102]);

    // Close running tab 101 mid-OCR, then reject its pending fetch
    h.ctx.removeTabFromOcrQueue(101);
    pool.delete(101);
    gates[101].reject(new Error("No tab with id: 101"));
    await h.flush();

    assert.equal(h.evalInCtx("autoSltaEnabled"), true, "Closing tab mid-OCR must NOT pause Auto SLTA");
    assert.equal(h.evalInCtx("tabResultsCache").has(101), false, "Closed tab 101 must not leave stale cache entry");
    assert.deepEqual(startedTabOrder, [101, 102]);

    gates[102].resolve();
    await h.flush();
    assert.equal(h.evalInCtx("autoSltaEnabled"), true);
    assert.equal(h.evalInCtx("tabResultsCache").get(102)?.stage, "ready");
    assert.equal(h.evalInCtx("tabResultsCache").has(103), false);
    assert.deepEqual(startedTabOrder, [101, 102]);

    h.getEl("btnToggleAutoSlta").trigger("click");
    await h.flush();
  }

  // Case B: closing tab mid-OCR whose promise resolves late with valid data discards stale result
  {
    const { h, gates, startedTabOrder, seedTabPool } = buildOcrQueueHarness({ tabIds: [101, 102] });
    await h.flush();

    h.getEl("btnToggleAutoSlta").trigger("click");
    await h.flush();
    assert.equal(h.evalInCtx("autoSltaEnabled"), true);
    const pool = seedTabPool();

    h.ctx.enqueueSltaOcrTab(101);
    h.ctx.enqueueSltaOcrTab(102);
    await h.flush();
    assert.deepEqual(startedTabOrder, [101]);

    h.ctx.removeTabFromOcrQueue(101);
    pool.delete(101);
    gates[101].resolve();
    await h.flush();

    assert.equal(h.evalInCtx("autoSltaEnabled"), true, "Late resolution of closed tab must NOT pause Auto SLTA");
    assert.equal(h.evalInCtx("tabResultsCache").has(101), false, "Late resolution of closed tab must be discarded from tabResultsCache");
    assert.deepEqual(startedTabOrder, [101, 102]);

    gates[102].resolve();
    await h.flush();
    assert.equal(h.evalInCtx("tabResultsCache").get(102)?.stage, "ready");

    h.getEl("btnToggleAutoSlta").trigger("click");
    await h.flush();
  }
});

test("Promoted running tab hides #sltaLoader when background OCR fails mid-flight", async () => {
  const extractGate = createDeferred();
  const h = buildSidepanelMultiTabHarness({
    initialTabs: [
      { id: 303, windowId: 1, active: true, url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026" },
      { id: 101, windowId: 1, active: false, url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/detail/101" },
    ],
    initialStorage: { autoSltaMultiTab: true, autoSltaStandbyCount: 5 },
    onMessage: async (msg, tabId) => {
      if (msg.type === "EXTRACT_SSCASN_DATA" && tabId === 101) {
        return extractGate.promise;
      }
      return { ok: true };
    },
  });
  await h.flush();

  const pool = h.evalInCtx("tabPool");
  pool.set(101, { tabId: 101, role: "detail", stage: "ocr_queued", nik: "3201010000000101" });
  h.evalInCtx("currentActiveTabId = 303");

  // Start tab 101 as background OCR (runQuickSltaCheck has local loader = null)
  h.ctx.enqueueSltaOcrTab(101);
  await h.flush();
  assert.equal(h.evalInCtx("ocrRunningTabId"), 101);

  // User switches to tab 101 while its background OCR is running -> promote shows #sltaLoader
  h.evalInCtx("currentActiveTabId = 101");
  h.ctx.promoteTabInOcrQueue(101);
  assert.equal(h.getEl("sltaLoader").classList.contains("hidden"), false, "promoteTabInOcrQueue must show #sltaLoader for active running tab");

  // Background OCR fails mid-flight -> #sltaLoader must be hidden, not stuck visible
  extractGate.resolve({ ok: false, error: "Gagal ekstrak biodata" });
  await h.flush();

  assert.equal(pool.get(101).stage, "error");
  assert.equal(h.evalInCtx("ocrRunningTabId"), null);
  assert.equal(h.getEl("sltaLoader").classList.contains("hidden"), true, "#sltaLoader must be hidden when promoted active tab errors mid-OCR");
});

function buildPoolOrchestratorHarness({
  listUrl = "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026",
  windowId = 7,
  standbyCount = 5,
  holdOcr = false,
  applicants: customApplicants = null,
  onTabRemove = null,
} = {}) {
  const applicants = customApplicants || [
    { nik: "3201010000000001", no_register: "990001", nama: "PELAMAR A" },
    { nik: "3201010000000002", no_register: "990002", nama: "PELAMAR B" },
    { nik: "3201010000000003", no_register: "990003", nama: "PELAMAR C" },
    { nik: "3201010000000004", no_register: "990004", nama: "PELAMAR D" },
    { nik: "3201010000000005", no_register: "990005", nama: "PELAMAR E" },
    { nik: "3201010000000006", no_register: "990006", nama: "PELAMAR F" },
  ];
  const tabPhase = new Map([[303, { pageType: "list" }]]);
  const ocrGates = new Map();
  const stateRequests = [];
  const clickRequests = [];
  const stopFastClaimTabs = [];

  const makePageData = (a) => ({
    nik: a.nik,
    no_register: a.no_register,
    nama: a.nama,
    tempat_lahir_ktp: "JAKARTA",
    tgl_lahir_ktp: "2000-01-01",
    tempat_lahir_ijazah: "JAKARTA",
    tgl_lahir_ijazah: "2000-01-01",
    jabatan: "PENGADMINISTRASI PERKANTORAN",
    prodi: "SLTA SEDERAJAT",
    formasi: "Umum",
    docs: [
      { docType: "ktp", kind: "image", mode: "direct", url: `https://sscasn/ktp-${a.nik}.jpg`, label: `e-KTP ${a.nik}` },
      { docType: "transkrip", kind: "pdf", mode: "modal_button", buttonText: `Transkrip ${a.nik}`, label: `Daftar Nilai ${a.nik}` },
      { docType: "surat_lamaran", kind: "pdf", mode: "modal_button", buttonText: `Lamaran ${a.nik}`, label: `Surat Lamaran ${a.nik}` },
    ],
  });

  const h = buildSidepanelMultiTabHarness({
    initialTabs: [
      {
        id: 303,
        windowId,
        active: true,
        url: listUrl,
      },
    ],
    initialStorage: { autoSltaMultiTab: true, autoSltaStandbyCount: standbyCount },
    onTabCreate: async (opts) => {
      const id = 400 + tabPhase.size;
      tabPhase.set(id, { pageType: "list" });
      return {
        id,
        windowId: opts.windowId ?? windowId,
        active: Boolean(opts.active),
        url: opts.url || listUrl,
      };
    },
    onTabRemove,
    onMessage: async (msg, tabId) => {
      if (msg.type === "STOP_FAST_CLAIM") {
        stopFastClaimTabs.push(tabId);
        return { ok: true };
      }
      const phase = tabPhase.get(tabId) || { pageType: "list" };
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        stateRequests.push({ tabId, msg });
        if (phase.pageType === "detail") {
          const a = phase.applicant;
          return {
            ok: true,
            state: {
              pageType: "detail",
              url: `${listUrl}/detail`,
              detailReady: true,
              isSltaDetail: true,
              applicantKey: a.nik,
              pageData: makePageData(a),
            },
          };
        }
        const exNiks = new Set(msg.excludeNiks || []);
        const exRegs = new Set(msg.excludeRegs || []);
        const remaining = applicants.filter((a) => !exNiks.has(a.nik) && !exRegs.has(a.no_register));
        return {
          ok: true,
          state: {
            pageType: "list",
            url: listUrl,
            filterActive: true,
            sltaCardCount: remaining.length,
            totalSltaCardCount: applicants.length,
            visibleNiks: remaining.map((a) => a.nik),
            allVisibleNiks: applicants.map((a) => a.nik),
            topApplicantNik: remaining[0]?.nik || "",
          },
        };
      }
      if (msg.type === "CLICK_TOP_SLTA_VERIFIKASI") {
        clickRequests.push({ tabId, msg });
        const exNiks = new Set(msg.excludeNiks || []);
        const exRegs = new Set(msg.excludeRegs || []);
        const remaining = applicants.filter((a) => !exNiks.has(a.nik) && !exRegs.has(a.no_register));
        const picked = remaining[0];
        if (!picked) return { ok: false, error: "Semua pelamar dikecualikan" };
        tabPhase.set(tabId, { pageType: "detail", applicant: picked });
        if (holdOcr) ocrGates.set(tabId, createDeferred());
        return { ok: true, nik: picked.nik };
      }
      if (msg.type === "EXTRACT_SSCASN_DATA") {
        const a = phase.applicant || applicants[0];
        return { ok: true, data: makePageData(a) };
      }
      if (msg.type === "EXPAND_KTP_SECTION") {
        const gate = ocrGates.get(tabId);
        if (gate) await gate.promise;
        const a = phase.applicant || applicants[0];
        return { ok: true, expanded: true, ktpImgUrl: `https://sscasn/ktp-${a.nik}.jpg` };
      }
      if (msg.type === "FETCH_DOC_BLOB") {
        return { ok: true, base64: Buffer.from("ktp").toString("base64"), contentType: "image/jpeg", sourceUrl: msg.url };
      }
      if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") {
        return {
          ok: true,
          base64: Buffer.from("pdf").toString("base64"),
          contentType: "application/pdf",
          sourceUrl: `blob:https://sscasn/${tabId}/${encodeURIComponent(msg.buttonText || "doc")}`,
        };
      }
      if (msg.type === "SET_DOC_VALID" || msg.type === "SET_SURAT_LAMARAN_VALID") {
        return { ok: true, toggled: true, alreadyValid: false };
      }
      return { ok: true };
    },
    onFetch: async (url, init) => {
      if (url.includes("/annotated-pdf/")) {
        return { ok: true, arrayBuffer: async () => new Uint8Array([37, 80, 68, 70]).buffer };
      }
      if (!url.endsWith("/analyze")) return { ok: true, json: async () => ({ ok: true }) };
      const dt = init.body.get("doc_type");
      const refRaw = init.body.get("reference_json");
      const ref = refRaw ? JSON.parse(refRaw) : {};
      const nik = ref.nik || "";
      const nama = ref.nama || "";
      const tgl = ref.tgl_lahir || "";
      if (dt === "ktp") {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            doc_type: "ktp",
            page_count: 1,
            identity: { nik, nama, tgl_lahir: tgl },
            cross_check: { has_mismatch: false, fields: { nik: { status: "match" }, nama: { status: "match" }, tgl_lahir: { status: "match" } } },
            highlights: [{ category: "nik", severity: "MS", label: "OK NIK" }],
            findings: [{ severity: "MS", title: `e-KTP ${nik} Valid`, tms_id: "" }],
          }),
        };
      }
      if (dt === "transkrip_slta") {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            doc_type: "transkrip_slta",
            page_count: 1,
            annotated_pdf_id: `tok-${nik}-dn`,
            highlights: [{ category: "judul", severity: "MS", label: "OK", page: 0 }],
            identity: { nama, tgl_lahir: tgl },
            cross_check: { has_mismatch: false, fields: { nama: { status: "match" }, tgl_lahir: { status: "match" } } },
            checks: { title_ok: true, title_matched: "Daftar Nilai", bottom_stamp: true, legalisir_detected: false },
            findings: [{ severity: "MS", title: `Daftar Nilai ${nik} Lengkap`, tms_id: "" }],
          }),
        };
      }
      if (dt === "surat_lamaran") {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            doc_type: "surat_lamaran",
            page_count: 2,
            annotated_pdf_id: `tok-${nik}-sl`,
            highlights: [{ category: "tujuan", severity: "MS", label: "Tujuan", page: 0 }],
            identity: { nik, nama, tgl_lahir: tgl },
            cross_check: { has_mismatch: false, fields: { nik: { status: "match" }, nama: { status: "match" }, tgl_lahir: { status: "match" } } },
            checks: {
              tujuan_status: "ms",
              pernyataan_points: { count: 11, butir_count: 11, status: "ms" },
              meterai_status: "ms",
              ttd_status: "ms",
            },
            surat_lamaran_auth: {
              eligible_auto_valid: true,
              meterai: { confidence: "high" },
              signature: { confidence: "high", ink_color: "black" },
            },
            findings: [{ severity: "MS", title: `Surat Lamaran ${nik} Valid`, tms_id: "" }],
          }),
        };
      }
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });

  return {
    h,
    listUrl,
    windowId,
    applicants,
    tabPhase,
    ocrGates,
    stateRequests,
    clickRequests,
    stopFastClaimTabs,
  };
}

test("Opening detail #1 on active tab immediately spawns background tab #2 (active: false) and stops spawning at maxStandbyTabs = 5", async () => {
  const { h, listUrl, windowId, ocrGates } = buildPoolOrchestratorHarness({ holdOcr: true });
  await h.flush();

  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();

  // Tick 1 (via startAutoSlta) claimed NIK A on Tab 303; advance cooldown and tick so Tab 303 reports detailReady
  h.advanceMs(200);
  await h.tick();

  assert.equal(h.tabCreateCalls.length, 1, "chrome.tabs.create must be called once after Tab 1 reaches detail");
  assert.deepEqual(h.tabCreateCalls[0], {
    url: listUrl,
    active: false,
    windowId,
  });

  const pool = h.evalInCtx("tabPool");
  const tab2Id = h.tabs[1].id;
  assert.equal(h.evalInCtx("activeRoamTabId"), tab2Id, "Tab 2 becomes activeRoamTabId");
  assert.equal(pool.size, 2);
  assert.equal(pool.get(303).role, "detail");
  assert.ok(
    pool.get(303).stage === "ocr_queued" || pool.get(303).stage === "ocr_running",
    "Tab 1 enters OCR queue/running while Tab 2 starts roaming"
  );
  assert.equal(pool.get(tab2Id).role, "list");
  assert.equal(pool.get(tab2Id).stage, "roaming");

  // Resolve Tab 1 OCR, then continue through Tabs 2..5
  ocrGates.get(303)?.resolve();
  for (let i = 2; i <= 5; i++) {
    h.advanceMs(200);
    await h.tick(); // claims on Tab i
    h.advanceMs(200);
    await h.tick(); // Tab i reaches detailReady
    const tabId = h.tabs[i - 1].id;
    ocrGates.get(tabId)?.resolve();
    await h.flush();
  }

  assert.equal(pool.size, 5, "tabPool stops growing at maxStandbyTabs = 5");
  assert.equal(h.tabCreateCalls.length, 4, "chrome.tabs.create total calls = 4 (Tabs 2..5)");
  assert.equal(h.evalInCtx("activeRoamTabId"), null, "No activeRoamTabId once 5 standby detail tabs are reached");

  // Extra ticks must NOT spawn Tab 6
  h.advanceMs(200);
  await h.tick();
  assert.equal(h.tabCreateCalls.length, 4, "No additional background tab may spawn at tabPool.size === 5");
  assert.equal(pool.size, 5);

  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();
});

test("Cross-tab NIK exclusion prevents Tab 2 from clicking NIK A even if NIK A remains visible on SSCASN list", async () => {
  const { h, stateRequests, clickRequests, ocrGates } = buildPoolOrchestratorHarness({ holdOcr: true });
  await h.flush();

  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();

  // Tab 1 (303) reaches detail for NIK A (3201010000000001 / 990001) and spawns Tab 2
  h.advanceMs(200);
  await h.tick();
  const tab2Id = h.evalInCtx("activeRoamTabId");
  assert.ok(tab2Id && tab2Id !== 303);

  stateRequests.length = 0;
  clickRequests.length = 0;

  // Tick on Tab 2
  h.advanceMs(200);
  await h.tick();

  const tab2StateReq = stateRequests.find((r) => r.tabId === tab2Id);
  const tab2ClickReq = clickRequests.find((r) => r.tabId === tab2Id);
  assert.ok(tab2StateReq, "GET_SSCASN_PAGE_STATE must be sent to Tab 2");
  assert.ok(tab2ClickReq, "CLICK_TOP_SLTA_VERIFIKASI must be sent to Tab 2");
  assert.ok(
    tab2StateReq.msg.excludeNiks.includes("3201010000000001"),
    "GET_SSCASN_PAGE_STATE excludeNiks must include Tab 1 NIK"
  );
  assert.ok(
    tab2StateReq.msg.excludeRegs.includes("990001"),
    "GET_SSCASN_PAGE_STATE excludeRegs must include Tab 1 noRegister"
  );
  assert.ok(
    tab2ClickReq.msg.excludeNiks.includes("3201010000000001"),
    "CLICK_TOP_SLTA_VERIFIKASI excludeNiks must include Tab 1 NIK"
  );
  assert.ok(
    tab2ClickReq.msg.excludeRegs.includes("990001"),
    "CLICK_TOP_SLTA_VERIFIKASI excludeRegs must include Tab 1 noRegister"
  );

  ocrGates.get(303)?.resolve();
  ocrGates.get(tab2Id)?.resolve();
  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();
});

test("Only 1 tab roams at a time and stale fast-claim/roam messages from non-roaming tabs are ignored", async () => {
  const { h, stateRequests, ocrGates } = buildPoolOrchestratorHarness({ holdOcr: true });
  await h.flush();

  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();

  // Tab 1 (303) reaches detail -> Tab 2 becomes activeRoamTabId
  h.advanceMs(200);
  await h.tick();
  const tab2Id = h.evalInCtx("activeRoamTabId");
  assert.ok(tab2Id && tab2Id !== 303);

  stateRequests.length = 0;

  // Stale SSCASN_FAST_ROAMED and SSCASN_FAST_CLAIMED from Tab 1 (303) while Tab 2 is roaming
  h.emitRuntimeMessage(
    {
      type: "SSCASN_FAST_ROAMED",
      id: "stale-roam-1",
      action: "roamed",
      failedNik: "3201010000000099",
      nextNik: "3201010000000088",
      errorText: "sedang diverifikasi oleh verifikator lain",
    },
    { tab: { id: 303 } }
  );
  assert.equal(
    h.evalInCtx("autoSltaSkippedNiks.has('3201010000000099')"),
    false,
    "Stale SSCASN_FAST_ROAMED from non-roaming Tab 1 must be ignored"
  );

  const statusBefore = h.getEl("autoSltaStatus").textContent;
  h.emitRuntimeMessage(
    { type: "SSCASN_FAST_CLAIMED", nik: "3201010000000099" },
    { tab: { id: 303 } }
  );
  assert.equal(
    h.getEl("autoSltaStatus").textContent,
    statusBefore,
    "Stale SSCASN_FAST_CLAIMED from non-roaming Tab 1 must be ignored"
  );

  // Valid SSCASN_FAST_ROAMED from activeRoamTabId (Tab 2) IS processed
  h.emitRuntimeMessage(
    {
      type: "SSCASN_FAST_ROAMED",
      id: "valid-roam-2",
      action: "roamed",
      failedNik: "3201010000000002",
      nextNik: "3201010000000003",
      errorText: "sedang diverifikasi oleh verifikator lain",
    },
    { tab: { id: tab2Id } }
  );
  assert.equal(
    h.evalInCtx("autoSltaSkippedNiks.has('3201010000000002')"),
    true,
    "SSCASN_FAST_ROAMED from activeRoamTabId must be processed"
  );

  // Next tick only polls Tab 2 (1 roaming tab at a time)
  h.advanceMs(1200);
  await h.tick();
  const polledTabIds = Array.from(new Set(stateRequests.map((r) => r.tabId)));
  assert.deepEqual(polledTabIds, [tab2Id], "Only activeRoamTabId may be polled for list roaming");

  ocrGates.get(303)?.resolve();
  ocrGates.get(tab2Id)?.resolve();
  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();
});

test("stopAutoSlta stops roaming and clears unstarted ocrQueue while preserving tabResultsCache", async () => {
  const { h, stopFastClaimTabs } = buildPoolOrchestratorHarness({ holdOcr: false });
  await h.flush();

  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();

  // Advance until 3 tabs are ready in tabResultsCache and Tab 4 is queued while Tab 5 is roaming
  for (let i = 1; i <= 3; i++) {
    h.advanceMs(200);
    await h.tick();
    await h.flush();
    if (i < 3) {
      h.advanceMs(200);
      await h.tick();
    }
  }
  const cache = h.evalInCtx("tabResultsCache");
  assert.equal(cache.size, 3, "3 tabs must be ready in tabResultsCache before stopping");

  // Seed an unstarted item in ocrQueue to ensure stopAutoSlta clears unstarted queue items
  const pool = h.evalInCtx("tabPool");
  const queuedTabId = 499;
  pool.set(queuedTabId, {
    tabId: queuedTabId,
    role: "detail",
    stage: "ocr_queued",
    nik: "3201010000000499",
    noRegister: "990499",
    applicantKey: "3201010000000499",
  });
  h.evalInCtx("ocrQueue.push(499)");
  assert.ok(h.evalInCtx("ocrQueue.length") >= 1);
  assert.notEqual(h.evalInCtx("activeRoamTabId"), null);

  stopFastClaimTabs.length = 0;
  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();

  assert.equal(h.evalInCtx("autoSltaEnabled"), false, "autoSltaEnabled must be false after stopAutoSlta");
  assert.equal(h.evalInCtx("activeRoamTabId"), null, "activeRoamTabId must be cleared after stopAutoSlta");
  assert.equal(h.evalInCtx("ocrQueue.length"), 0, "unstarted ocrQueue must be cleared after stopAutoSlta");
  assert.equal(cache.size, 3, "tabResultsCache ready entries must be preserved after stopAutoSlta");
  assert.ok(stopFastClaimTabs.length >= 1, "STOP_FAST_CLAIM must be sent to tabPool tabs");
});

async function fillStandbyPoolReady(h, count = 5) {
  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();
  for (let i = 1; i <= count; i++) {
    h.advanceMs(200);
    await h.tick();
    await h.flush();
    if (i < count) {
      h.advanceMs(200);
      await h.tick();
    }
  }
  await h.flush();
}

test("Closing Tab 1 (tabs.onRemoved) activates Tab 2 with instant cached Side Panel results and spawns replacement Tab 6", async () => {
  const { h, listUrl, windowId } = buildPoolOrchestratorHarness({ holdOcr: false });
  await h.flush();

  await fillStandbyPoolReady(h, 5);
  const pool = h.evalInCtx("tabPool");
  const cache = h.evalInCtx("tabResultsCache");
  assert.equal(pool.size, 5);
  assert.equal(cache.size, 5);

  const tab1Id = h.tabs[0].id;
  const tab2Id = h.tabs[1].id;
  assert.equal(tab1Id, 303);
  assert.equal(h.evalInCtx("CURRENT_SSCASN_IDENTITY.nik"), "3201010000000001");

  h.tabCreateCalls.length = 0;
  h.sentMessages.length = 0;

  // Simulate user closing Tab 1 and Chrome activating Tab 2
  h.tabs.splice(0, 1);
  h.emitTabRemoved(tab1Id, { windowId, isWindowClosing: false });
  h.tabs[0].active = true;
  h.emitTabActivated({ tabId: tab2Id, windowId });
  await h.flush();

  assert.equal(pool.has(tab1Id), false, "tabPool must drop closed Tab 1");
  assert.equal(cache.has(tab1Id), false, "tabResultsCache must drop closed Tab 1");
  assert.equal(h.evalInCtx("CURRENT_SSCASN_IDENTITY.nik"), "3201010000000002", "Side Panel immediately restores Tab 2 biodata");
  const panelText = collectNodeText(h.getEl("sltaQuickResults"));
  assert.match(panelText, /3201010000000002/, "Side Panel immediately restores Tab 2 cached cards");
  assert.doesNotMatch(panelText, /3201010000000001/);
  assert.equal(h.getEl("sltaLoader").classList.contains("hidden"), true);

  const reExtractedTab2 = h.sentMessages.some((m) => m.tabId === tab2Id && m.msg.type === "EXTRACT_SSCASN_DATA");
  assert.equal(reExtractedTab2, false, "Activating cached Tab 2 must NOT re-run OCR/extract");

  assert.equal(h.tabCreateCalls.length, 1, "Closing Tab 1 must spawn replacement Tab 6");
  assert.deepEqual(h.tabCreateCalls[0], { url: listUrl, active: false, windowId });
  assert.equal(pool.size, 5, "Replacement Tab 6 brings tabPool.size back to 5");
  const tab6Id = h.evalInCtx("activeRoamTabId");
  assert.ok(tab6Id && tab6Id !== tab1Id && tab6Id !== tab2Id);
  assert.equal(pool.get(tab6Id)?.role, "list");
  assert.equal(pool.get(tab6Id)?.stage, "roaming");

  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();
});

test("Tab returning from /detail to /list after Submit auto-closes when tabPool.size > 1", async () => {
  const { h, listUrl, windowId, tabPhase, stateRequests } = buildPoolOrchestratorHarness({ holdOcr: false });
  await h.flush();

  await fillStandbyPoolReady(h, 5);
  const pool = h.evalInCtx("tabPool");
  const cache = h.evalInCtx("tabResultsCache");
  assert.equal(pool.size, 5);
  assert.equal(pool.get(303)?.role, "detail");

  h.tabCreateCalls.length = 0;
  h.tabRemoveCalls.length = 0;
  stateRequests.length = 0;

  // Tab 1 (303) returns from /detail to /list after Submit (no pending Close)
  tabPhase.set(303, { pageType: "list" });
  h.advanceMs(200);
  await h.tick();

  const tab1Poll = stateRequests.find((r) => r.tabId === 303);
  assert.ok(tab1Poll, "reconcileDetailTabsReturnedToList must check detail tab passively");
  assert.equal(tab1Poll.msg.autoClaim, false, "Detail tab reconciliation must NEVER send autoClaim: true");
  assert.equal(tab1Poll.msg.armFastRoam?.enabled, false, "Detail tab reconciliation must NEVER arm fast roam");

  assert.ok(h.tabRemoveCalls.includes(303), "chrome.tabs.remove(303) must be called when returning to /list");
  assert.equal(pool.has(303), false, "Tab 1 must be removed from tabPool");
  assert.equal(cache.has(303), false, "Tab 1 must be removed from tabResultsCache");
  assert.equal(h.tabCreateCalls.length, 1, "Replacement background list tab must spawn");
  assert.deepEqual(h.tabCreateCalls[0], { url: listUrl, active: false, windowId });
  assert.equal(pool.size, 5, "tabPool.size returns to 5 after replacement spawns");

  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();
});

test("Tab returning from /detail to /list after SSCASN Close button commits NIK to closedSkippedApplicants BEFORE chrome.tabs.remove", async () => {
  const customApplicants = [
    { nik: "3201019999990001", no_register: "999901", nama: "PELAMAR CLOSE" },
    { nik: "3201010000000002", no_register: "990002", nama: "PELAMAR B" },
    { nik: "3201010000000003", no_register: "990003", nama: "PELAMAR C" },
    { nik: "3201010000000004", no_register: "990004", nama: "PELAMAR D" },
    { nik: "3201010000000005", no_register: "990005", nama: "PELAMAR E" },
    { nik: "3201010000000006", no_register: "990006", nama: "PELAMAR F" },
  ];
  let committedBeforeRemove = false;
  let clearPendingBeforeRemove = false;
  let refH = null;

  const { h, tabPhase, stateRequests, clickRequests } = buildPoolOrchestratorHarness({
    holdOcr: false,
    applicants: customApplicants,
    onTabRemove: async (tabId) => {
      if (tabId === 303 && refH) {
        const stored = refH.storageState.closedSkippedApplicants || [];
        committedBeforeRemove = stored.some((x) => x.nik === "3201019999990001");
        clearPendingBeforeRemove = refH.sentMessages.some(
          (m) => m.tabId === 303 && m.msg.type === "CLEAR_PENDING_DETAIL_CLOSE"
        );
      }
    },
  });
  refH = h;
  await h.flush();

  await fillStandbyPoolReady(h, 5);
  assert.equal(h.evalInCtx("tabPool").size, 5);

  // User clicks Close in SSCASN on Tab 1 (303)
  h.emitRuntimeMessage(
    {
      type: "SSCASN_DETAIL_CLOSE_CLICKED",
      nik: "3201019999990001",
      noRegister: "999901",
      nama: "PELAMAR CLOSE",
      applicantKey: "3201019999990001",
      confirmedExit: true,
    },
    { tab: { id: 303 } }
  );

  tabPhase.set(303, { pageType: "list" });
  h.tabRemoveCalls.length = 0;
  h.tabCreateCalls.length = 0;
  stateRequests.length = 0;
  clickRequests.length = 0;

  h.advanceMs(200);
  await h.tick();

  assert.ok(h.tabRemoveCalls.includes(303), "chrome.tabs.remove(303) must be called");
  assert.equal(committedBeforeRemove, true, "NIK 3201019999990001 must be committed to closedSkippedApplicants BEFORE chrome.tabs.remove");
  assert.equal(clearPendingBeforeRemove, true, "CLEAR_PENDING_DETAIL_CLOSE must be sent BEFORE chrome.tabs.remove");

  const tab6Id = h.evalInCtx("activeRoamTabId");
  assert.ok(tab6Id && tab6Id !== 303);

  // Subsequent roaming on replacement Tab 6 must exclude 3201019999990001
  h.advanceMs(200);
  await h.tick();
  const tab6StateReq = stateRequests.find((r) => r.tabId === tab6Id);
  const tab6ClickReq = clickRequests.find((r) => r.tabId === tab6Id);
  assert.ok(tab6StateReq?.msg.excludeNiks.includes("3201019999990001"), "excludeNiks on subsequent roaming must include closed NIK");
  assert.ok(tab6ClickReq?.msg.excludeNiks.includes("3201019999990001"), "CLICK_TOP_SLTA_VERIFIKASI excludeNiks must include closed NIK");

  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();
});

test("Sole tab guard: detail tab returning to /list when tabPool.size === 1 is NOT closed and resumes roaming", async () => {
  const { h, tabPhase, clickRequests } = buildPoolOrchestratorHarness({ holdOcr: false, standbyCount: 2 });
  await h.flush();

  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();

  // Tab 1 (303) reaches detailReady and spawns Tab 2
  h.advanceMs(200);
  await h.tick();
  await h.flush();

  const pool = h.evalInCtx("tabPool");
  const tab2Id = h.evalInCtx("activeRoamTabId");
  assert.ok(tab2Id && tab2Id !== 303);

  // Reduce pool to sole Tab 1 (303)
  pool.delete(tab2Id);
  h.evalInCtx("activeRoamTabId = null");
  const tab2Idx = h.tabs.findIndex((t) => t.id === tab2Id);
  if (tab2Idx >= 0) h.tabs.splice(tab2Idx, 1);
  assert.equal(pool.size, 1);
  assert.equal(pool.get(303)?.role, "detail");

  h.tabRemoveCalls.length = 0;
  clickRequests.length = 0;

  // Sole Tab 1 returns from /detail to /list
  tabPhase.set(303, { pageType: "list" });
  h.advanceMs(200);
  await h.tick();

  assert.equal(h.tabRemoveCalls.length, 0, "Sole tab guard must NEVER call chrome.tabs.remove when tabPool.size === 1");
  assert.equal(h.tabs.some((t) => t.id === 303), true, "Sole tab 303 must remain open");
  assert.equal(clickRequests.some((r) => r.tabId === 303), true, "Sole tab 303 resumes roaming and clicks next applicant");
  assert.ok(
    h.evalInCtx("activeRoamTabId") === 303 || pool.get(303)?.role === "detail",
    "Tab 303 becomes activeRoamTabId (and claims next applicant)"
  );

  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();
});

test("Switching to Mode S-1 prevents handleMultiTabActivated from hydrating cached SLTA results into Side Panel", async () => {
  const { h, windowId } = buildPoolOrchestratorHarness({ holdOcr: false, standbyCount: 2 });
  await h.flush();

  await fillStandbyPoolReady(h, 2);
  const cache = h.evalInCtx("tabResultsCache");
  const tab2Id = h.tabs[1].id;
  assert.equal(cache.get(303)?.stage, "ready");
  assert.equal(cache.get(tab2Id)?.stage, "ready");

  // Switch to S-1 mode (stops Auto SLTA while cached SLTA tabs remain in tabResultsCache)
  h.getEl("btnModeS1").trigger("click");
  await h.flush();

  h.ctx.resetActiveSidePanelResults("Mode S-1 siap");
  h.getEl("inJenjang").value = "S-1";
  h.evalInCtx("CURRENT_SSCASN_IDENTITY.nik = '9999999999999999'");

  // Activating previously-cached SLTA Tab 2 while in S-1 mode must NOT hydrate SLTA cache
  h.tabs[0].active = false;
  h.tabs[1].active = true;
  h.emitTabActivated({ tabId: tab2Id, windowId });
  await h.flush();

  assert.equal(
    h.evalInCtx("CURRENT_SSCASN_IDENTITY.nik"),
    "9999999999999999",
    "Mode S-1 must not be overwritten by cached SLTA identity on tab activation"
  );
  assert.equal(h.getEl("inJenjang").value, "S-1", "inJenjang must remain S-1");
  assert.equal(h.getEl("pageStatus").textContent, "Mode S-1 siap");
  assert.doesNotMatch(collectNodeText(h.getEl("sltaQuickResults")), /3201010000000002/);

  // Switching back to SLTA mode re-enables instant cache hydration on tab activation
  h.getEl("btnModeSlta").trigger("click");
  await h.flush();
  h.emitTabActivated({ tabId: tab2Id, windowId });
  await h.flush();
  assert.equal(h.evalInCtx("CURRENT_SSCASN_IDENTITY.nik"), "3201010000000002");
  assert.match(collectNodeText(h.getEl("sltaQuickResults")), /3201010000000002/);
});

// ===== Final-review fix wave =====

function buildActiveOcrFailHarness({ failExtract = false } = {}) {
  const extractGate = createDeferred();
  const h = buildSidepanelMultiTabHarness({
    initialTabs: [
      { id: 303, windowId: 1, active: true, url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026" },
      { id: 101, windowId: 1, active: false, url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/detail/101" },
    ],
    initialStorage: { autoSltaMultiTab: true, autoSltaStandbyCount: 5 },
    onMessage: async (msg, tabId) => {
      if (msg.type === "EXTRACT_SSCASN_DATA" && tabId === 101) return extractGate.promise;
      return { ok: true };
    },
  });
  return { h, extractGate };
}

test("Fix1: closed active tab finishing OCR does not write cache or hydrate the live panel", async () => {
  const { h, gates, nikByTab, seedTabPool } = buildOcrQueueHarness({ tabIds: [101] });
  await h.flush();
  const pool = seedTabPool();
  h.evalInCtx("currentActiveTabId = 101");
  h.ctx.enqueueSltaOcrTab(101);
  await h.flush();
  assert.equal(h.evalInCtx("ocrRunningTabId"), 101);

  pool.delete(101);
  h.ctx.removeTabFromOcrQueue(101);
  gates[101].resolve();
  await h.flush();
  await h.flush();

  assert.equal(h.evalInCtx("tabResultsCache").has(101), false, "closed tab must not leave a cache entry");
  assert.doesNotMatch(collectNodeText(h.getEl("sltaQuickResults")), new RegExp(nikByTab[101]));
  assert.notEqual(h.evalInCtx("CURRENT_SSCASN_IDENTITY.nik"), nikByTab[101]);
});

test("Fix1: active-tab OCR runs in background mode and hydrates only after success while open", async () => {
  const { h, gates, nikByTab, seedTabPool } = buildOcrQueueHarness({ tabIds: [101] });
  await h.flush();
  const pool = seedTabPool();
  h.evalInCtx("currentActiveTabId = 101");
  h.getEl("pageStatus").textContent = "sentinel";
  h.ctx.enqueueSltaOcrTab(101);
  await h.flush();
  assert.equal(h.getEl("pageStatus").textContent, "sentinel", "OCR must not write live panel mid-run");
  gates[101].resolve();
  await h.flush();
  await h.flush();
  assert.equal(pool.get(101).stage, "ready");
  assert.equal(h.evalInCtx("CURRENT_SSCASN_IDENTITY.nik"), nikByTab[101]);
});

test("Fix2: OCR failure on open active tab surfaces an error in #pageStatus", async () => {
  const { h, extractGate } = buildActiveOcrFailHarness();
  await h.flush();
  const pool = h.evalInCtx("tabPool");
  pool.set(101, { tabId: 101, role: "detail", stage: "ocr_queued", nik: "3201010000000101" });
  h.evalInCtx("currentActiveTabId = 101");
  h.ctx.enqueueSltaOcrTab(101);
  await h.flush();
  extractGate.resolve({ ok: false, error: "Gagal ekstrak biodata" });
  await h.flush();
  await h.flush();
  assert.equal(pool.get(101).stage, "error");
  assert.match(h.getEl("pageStatus").textContent, /Gagal/);
  assert.doesNotMatch(h.getEl("pageStatus").textContent, /sedang berjalan/);
});

test("Fix3: multi-tab does not pause as 'semua kartu sudah di-Close' when visible cards are held in tabPool", async () => {
  const { h } = buildPoolOrchestratorHarness({
    standbyCount: 3,
    applicants: [{ nik: "3201010000000001", no_register: "990001", nama: "PELAMAR A" }],
  });
  await h.flush();
  h.evalInCtx("closedSkippedApplicants.set('9999999999999999', { nik: '9999999999999999', noRegister: '', nama: 'X', closedAt: Date.now() })");
  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();
  for (let i = 0; i < 6; i++) {
    h.advanceMs(200);
    await h.tick();
    await h.flush();
  }
  assert.equal(h.evalInCtx("autoSltaEnabled"), true, "must not stop while visible cards are in pool");
  assert.doesNotMatch(h.getEl("autoSltaStatus")?.textContent || "", /sudah pernah di-Close/);
  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();
});

test("Fix4: clearSltaOcrQueue resets ocr_queued entries and activation does not show a stuck loader", async () => {
  const { h, seedTabPool } = buildOcrQueueHarness({ tabIds: [101, 102] });
  await h.flush();
  const pool = seedTabPool();
  h.evalInCtx("ocrQueue.length = 0");
  h.ctx.clearSltaOcrQueue();
  assert.equal(pool.get(101).stage, "idle");
  assert.equal(pool.get(102).stage, "idle");

  // Stale ocr_queued entry not in queue and not running -> no loader
  pool.get(101).stage = "ocr_queued";
  h.getEl("sltaLoader").classList.add("hidden");
  h.ctx.handleMultiTabActivated({ tabId: 101, windowId: 1 });
  assert.equal(h.getEl("sltaLoader").classList.contains("hidden"), true, "loader must stay hidden when tab is not queued/running");
});

test("Fix5: autoSltaTick refreshes standbyListUrl from the roaming list tab URL", async () => {
  const listUrl = "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-NEW";
  const { h } = buildPoolOrchestratorHarness({ listUrl });
  await h.flush();
  h.tabs[0].url = "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-OLD";
  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();
  h.advanceMs(200);
  await h.tick();
  await h.flush();
  assert.equal(h.evalInCtx("standbyListUrl"), listUrl);
  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();
});

test("Fix6: spawn after Stop removes the just-created tab; create failure returns null", async () => {
  const gate = createDeferred();
  let createCount = 0;
  let failNext = false;
  const { h } = buildPoolOrchestratorHarness({ standbyCount: 3 });
  await h.flush();
  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();
  assert.ok(h.evalInCtx("standbyListUrl"));
  h.evalInCtx("activeRoamTabId = null");

  // Create failure
  const origCreate = h.ctx.chrome.tabs.create;
  h.ctx.chrome.tabs.create = async (...a) => { if (failNext) throw new Error("boom"); createCount += 1; await gate.promise; return origCreate(...a); };
  failNext = true;
  assert.equal(await h.ctx.spawnNextStandbyListTab(), null);
  failNext = false;

  h.tabRemoveCalls.length = 0;
  const p = h.ctx.spawnNextStandbyListTab();
  await h.flush();
  h.getEl("btnToggleAutoSlta").trigger("click"); // Stop -> epoch bump
  await h.flush();
  gate.resolve();
  const res = await p;
  await h.flush();
  assert.equal(res, null);
  assert.equal(createCount, 1);
  assert.ok(h.tabRemoveCalls.length >= 1, "orphan tab created after Stop must be removed");
  assert.equal(h.evalInCtx("activeRoamTabId"), null);
});

test("Standby Multi-Tab supports flexible target up to max 20 tabs", async () => {
  const applicants = Array.from({ length: 21 }, (_, idx) => ({
    nik: `32010100000000${String(idx + 1).padStart(2, "0")}`,
    no_register: `9900${String(idx + 1).padStart(2, "0")}`,
    nama: `PELAMAR ${idx + 1}`,
  }));
  const { h, ocrGates } = buildPoolOrchestratorHarness({
    holdOcr: true,
    standbyCount: 20,
    applicants,
  });
  await h.flush();

  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();

  for (let i = 1; i <= 20; i++) {
    h.advanceMs(200);
    await h.tick(); // detailReady on Tab i -> spawns Tab i+1 (if < 20)
    const tabId = h.tabs[i - 1].id;
    ocrGates.get(tabId)?.resolve();
    await h.flush();
    if (i < 20) {
      h.advanceMs(200);
      await h.tick(); // claims on Tab i+1
    }
  }

  const pool = h.evalInCtx("tabPool");
  assert.equal(pool.size, 20, "tabPool grows up to maxStandbyTabs = 20");
  assert.equal(h.tabCreateCalls.length, 19, "chrome.tabs.create total calls = 19 (Tabs 2..20)");
  assert.equal(h.evalInCtx("activeRoamTabId"), null, "No activeRoamTabId once 20 standby detail tabs are reached");

  // Extra tick must NOT spawn Tab 21
  h.advanceMs(200);
  await h.tick();
  assert.equal(h.tabCreateCalls.length, 19, "No additional background tab may spawn at tabPool.size === 20");
  assert.equal(pool.size, 20);

  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();
});

test("Changing inAutoSltaStandbyCount live while running spawns extra tab when raised and holds pool when lowered", async () => {
  const { h, ocrGates } = buildPoolOrchestratorHarness({ holdOcr: true, standbyCount: 2 });
  await h.flush();

  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();

  // Fill 2/2
  h.advanceMs(200);
  await h.tick();
  ocrGates.get(303)?.resolve();
  await h.flush();

  h.advanceMs(200);
  await h.tick();
  h.advanceMs(200);
  await h.tick();
  const tab2Id = h.tabs[1].id;
  ocrGates.get(tab2Id)?.resolve();
  await h.flush();

  const pool = h.evalInCtx("tabPool");
  assert.equal(pool.size, 2);
  assert.equal(h.tabCreateCalls.length, 1);
  assert.equal(h.evalInCtx("activeRoamTabId"), null);

  // Raise target live from 2 -> 4: immediately spawns Tab 3
  h.getEl("inAutoSltaStandbyCount").value = "4";
  h.getEl("inAutoSltaStandbyCount").trigger("change");
  await h.flush();

  assert.equal(h.tabCreateCalls.length, 2, "Raising target live immediately spawns replacement standby tab");
  assert.equal(pool.size, 3);
  const tab3Id = h.tabs[2].id;
  assert.equal(h.evalInCtx("activeRoamTabId"), tab3Id);

  // Lower target live from 4 -> 2 while pool has 3 tabs: does not close tabs, stops spawning further
  h.getEl("inAutoSltaStandbyCount").value = "2";
  h.getEl("inAutoSltaStandbyCount").trigger("change");
  await h.flush();

  assert.equal(h.tabRemoveCalls.length, 0, "Lowering target live must not close existing tabs");
  assert.equal(pool.size, 3);

  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();
});

test("Booking Take-Detail UI defaults, supports flexible custom counts above 30, and enforces min/max bounds", async () => {
  assert.match(sidepanelHtml, /id="wrapSltaPreBook"/i);
  assert.match(sidepanelHtml, /id="chkAutoSltaPreBook"/i);
  assert.doesNotMatch(
    sidepanelHtml,
    /id="chkAutoSltaPreBook"[^>]*\bchecked\b/i,
    "Booking Take-Detail checkbox must default to unchecked"
  );
  assert.match(sidepanelHtml, /id="inAutoSltaPreBookCount"[^>]*type="number"/i);
  assert.match(sidepanelHtml, /id="sltaPreBookSuffix"/i);

  const h = buildSidepanelMultiTabHarness();
  await h.flush();

  assert.equal(h.getEl("chkAutoSltaPreBook").checked, false);
  assert.equal(h.getEl("inAutoSltaPreBookCount").value, "6", "Default Booking count is 6 when Multi-Tab is 5");
  assert.equal(h.getEl("sltaPreBookSuffix").textContent, "pelamar (+1)");
  assert.equal(h.getEl("wrapSltaPreBook").classList.contains("hidden"), false, "Visible in SLTA mode");

  // Switching to S-1 hides #wrapSltaPreBook
  h.getEl("btnModeS1").trigger("click");
  await h.flush();
  assert.equal(h.getEl("wrapSltaPreBook").classList.contains("hidden"), true, "Hidden in S-1 mode");

  h.getEl("btnModeSlta").trigger("click");
  await h.flush();
  assert.equal(h.getEl("wrapSltaPreBook").classList.contains("hidden"), false);

  // Raising Multi-Tab from 5 -> 10 forces Booking input min to 11 and bumps value 6 -> 11
  h.getEl("inAutoSltaStandbyCount").value = "10";
  h.getEl("inAutoSltaStandbyCount").trigger("change");
  await h.flush();

  const bookInput = h.getEl("inAutoSltaPreBookCount");
  assert.equal(bookInput.value, "11", "Booking count auto-bumped to standby + 1");
  assert.equal(bookInput.min, "11", "Minimum input value must be standby + 1");
  assert.equal(bookInput.max, "500", "Maximum input value is 500");
  assert.equal(h.getEl("sltaPreBookSuffix").textContent, "pelamar (+1)");
  assert.equal(h.storageState.autoSltaPreBookCount, 11);

  // Custom flexible counts above the old 30 cap (e.g. 50, 120) work without clamping to 30
  bookInput.value = "50";
  bookInput.trigger("input");
  assert.equal(h.getEl("sltaPreBookSuffix").textContent, "pelamar (+40)", "Live input updates (+N) suffix");
  bookInput.trigger("change");
  await h.flush();
  assert.equal(bookInput.value, "50");
  assert.equal(h.storageState.autoSltaPreBookCount, 50);

  // Typing intermediate partial value (e.g. "1" while building "100") must not snap value mid-keystroke
  bookInput.value = "1";
  bookInput.trigger("input");
  assert.equal(bookInput.value, "1", "Must not overwrite input value during partial typing");
  bookInput.value = "120";
  bookInput.trigger("change");
  await h.flush();
  assert.equal(bookInput.value, "120");
  assert.equal(h.getEl("sltaPreBookSuffix").textContent, "pelamar (+110)");
  assert.equal(h.storageState.autoSltaPreBookCount, 120);

  // Upper bound clamps at 500
  bookInput.value = "999";
  bookInput.trigger("change");
  await h.flush();
  assert.equal(bookInput.value, "500");
  assert.equal(h.storageState.autoSltaPreBookCount, 500);

  // Storage clamp: invalid Booking count <= Multi-Tab count is clamped to standby + 1
  const hLow = buildSidepanelMultiTabHarness({
    initialStorage: { autoSltaMultiTab: true, autoSltaStandbyCount: 7, autoSltaPreBook: true, autoSltaPreBookCount: 5 },
  });
  await hLow.flush();
  assert.equal(hLow.getEl("inAutoSltaPreBookCount").value, "8", "Stored Booking <= Multi-Tab must clamp to standby + 1");
  assert.equal(hLow.getEl("sltaPreBookSuffix").textContent, "pelamar (+1)");

  // Storage preserves custom count > 30
  const hHigh = buildSidepanelMultiTabHarness({
    initialStorage: { autoSltaMultiTab: true, autoSltaStandbyCount: 10, autoSltaPreBook: true, autoSltaPreBookCount: 65 },
  });
  await hHigh.flush();
  assert.equal(hHigh.getEl("inAutoSltaPreBookCount").value, "65");
  assert.equal(hHigh.getEl("sltaPreBookSuffix").textContent, "pelamar (+55)");
});

test("Booking Take-Detail streams large targets in chunks of <= 10 wins per relay call", async () => {
  let preLockCallSeq = 0;
  const maxWinsPerCall = [];
  const h = buildSidepanelMultiTabHarness({
    initialTabs: [
      {
        id: 303,
        windowId: 1,
        active: true,
        url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026/detail",
      },
    ],
    initialStorage: {
      autoSltaMultiTab: true,
      autoSltaStandbyCount: 2,
      autoSltaPreBook: true,
      autoSltaPreBookCount: 27,
      autoApiDirect: true,
      verdokCapturedSltaFilter: {
        filterVersion: 2,
        filterReq: {
          url: "https://verifikasi-sscasn.bkn.go.id/api/verifikasi/filter",
          bodyText: JSON.stringify({ byJenisFormasiId: "1" }),
          contentType: "application/json",
        },
        apiBase: "https://verifikasi-sscasn.bkn.go.id/api/verifikasi",
        filterResponseTemplate: "[]",
        listUrl: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026",
        capturedAt: 300000,
      },
    },
    onMessage: async (msg, _tabId) => {
      if (msg?.type === "PRELOCK_ONE_SLTA_APPLICANT") {
        const count = Number(msg.maxWins) || 1;
        maxWinsPerCall.push(count);
        const wins = [];
        for (let i = 0; i < count; i++) {
          preLockCallSeq += 1;
          const idx = preLockCallSeq;
          wins.push({
            id: `bulk-${idx}`,
            nik: `317101010200${String(idx).padStart(4, "0")}`,
            noRegister: `BULK-${idx}`,
            nama: `Bulk ${idx}`,
            winningItem: { id: `bulk-${idx}`, nik: `317101010200${String(idx).padStart(4, "0")}` },
            responseText: JSON.stringify({ ok: true, id: `bulk-${idx}` }),
          });
        }
        return { ok: true, wins };
      }
      if (msg?.type === "GET_SSCASN_PAGE_STATE") {
        return { ok: true, state: { pageType: "detail", detailReady: true, isSltaDetail: true } };
      }
      return { ok: true };
    },
  });
  await h.flush();

  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();

  h.evalInCtx(`
    tabPool.set(303, { tabId: 303, role: "detail", stage: "ready", nik: "3171010101000000", noRegister: "REG-0", applicantKey: "3171010101000000" });
    activeRoamTabId = null;
  `);
  await h.evalInCtx("pumpStandbyApiPreLock()");
  await h.flush();

  assert.equal(h.evalInCtx("tabPool").size, 2, "Open standby tabs stay capped at 2");
  assert.equal(h.evalInCtx("preBookQueue").length, 25, "Reserve queue fills to 27 - 2 = 25");
  assert.ok(maxWinsPerCall.length >= 3, "26 slots must stream across multiple relay calls");
  assert.ok(maxWinsPerCall.every((n) => n <= 10), `Every batch must stay <= 10 wins (got ${JSON.stringify(maxWinsPerCall)})`);

  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();
});

test("Booking Take-Detail pre-books reserve applicants and instantly replaces a closed tab", async () => {
  let preLockCallSeq = 0;
  const preLockCalls = [];
  const h = buildSidepanelMultiTabHarness({
    initialTabs: [
      {
        id: 303,
        windowId: 1,
        active: true,
        url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026/detail",
      },
    ],
    initialStorage: {
      autoSltaMultiTab: true,
      autoSltaStandbyCount: 2,
      autoSltaPreBook: true,
      autoSltaPreBookCount: 4,
      autoApiDirect: true,
      verdokCapturedSltaFilter: {
        filterVersion: 2,
        filterReq: {
          url: "https://verifikasi-sscasn.bkn.go.id/api/verifikasi/filter",
          bodyText: JSON.stringify({ byJenisFormasiId: "1" }),
          contentType: "application/json",
        },
        apiBase: "https://verifikasi-sscasn.bkn.go.id/api/verifikasi",
        filterResponseTemplate: "[]",
        listUrl: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026",
        capturedAt: 300000,
      },
    },
    onMessage: async (msg, tabId) => {
      if (msg?.type === "PRELOCK_ONE_SLTA_APPLICANT") {
        preLockCalls.push({ tabId, maxWins: msg.maxWins, excludeNiks: msg.excludeNiks });
        const wins = [];
        for (let i = 0; i < (msg.maxWins || 1); i++) {
          preLockCallSeq += 1;
          const idx = preLockCallSeq;
          wins.push({
            id: `app-${idx}`,
            nik: `317101010100000${idx}`,
            noRegister: `REG-${idx}`,
            nama: `Pelamar ${idx}`,
            winningItem: { id: `app-${idx}`, nik: `317101010100000${idx}` },
            responseText: JSON.stringify({ ok: true, id: `app-${idx}` }),
          });
        }
        return { ok: true, wins };
      }
      if (msg?.type === "GET_SSCASN_PAGE_STATE") {
        return { ok: true, state: { pageType: "detail", detailReady: true, isSltaDetail: true } };
      }
      return { ok: true };
    },
  });
  await h.flush();

  // Start Auto SLTA so anchorMultiTabPoolFromActiveTab sets standbyListUrl and anchors tab 303
  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();

  // Mark tab 303 ready in pool and release activeRoamTabId so pumpStandbyApiPreLock fills 2 open tabs + 2 booked reserve (total 4)
  h.evalInCtx(`
    tabPool.set(303, { tabId: 303, role: "detail", stage: "ready", nik: "3171010101000000", noRegister: "REG-0", applicantKey: "3171010101000000" });
    activeRoamTabId = null;
  `);
  await h.evalInCtx("pumpStandbyApiPreLock()");
  await h.flush();

  const pool = h.evalInCtx("tabPool");
  const queue = h.evalInCtx("preBookQueue");
  assert.equal(pool.size, 2, "Open standby tabs stay capped at Multi-Tab count (2)");
  assert.equal(queue.length, 2, "Extra booked take-detail applicants wait in preBookQueue (2 reserve)");
  assert.equal(h.tabCreateCalls.length, 1, "Only 1 extra tab created to reach 2 open tabs");

  // Booked NIKs must be included in exclude lists so they are never double-locked
  const excl = h.evalInCtx("getPoolExcludedApplicants(null)");
  assert.ok(excl.excludeNiks.includes(queue[0].nik), "Booked applicant #1 NIK is excluded from future locks");
  assert.ok(excl.excludeNiks.includes(queue[1].nik), "Booked applicant #2 NIK is excluded from future locks");

  // Now simulate Tab 2 closing (user finished verifying) -> replacement tab opens INSTANTLY from preBookQueue!
  const callsBeforeClose = preLockCalls.length;
  const closedTabId = Array.from(pool.keys()).find((id) => id !== 303);
  const nextBookedNik = queue[0].nik;
  h.emitTabRemoved(closedTabId, { windowId: 1, isWindowClosing: false });
  await h.flush();

  assert.equal(pool.size, 2, "Closed tab is immediately replaced to keep 2 open standby tabs");
  assert.equal(h.tabCreateCalls.length, 2, "Replacement tab created immediately from preBookQueue");
  const replacementEntry = Array.from(pool.values()).find((e) => e.nik === nextBookedNik);
  assert.ok(replacementEntry, "Replacement tab uses the pre-booked applicant from preBookQueue");
  assert.ok(preLockCalls.length >= callsBeforeClose + 1, "Background pump refills the booking reserve after drain");

  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();
  assert.equal(h.evalInCtx("preBookQueue").length, 2, "Stopping Auto SLTA preserves preBookQueue within 30m");
  assert.ok(h.sessionStorageState.verdokPreBookQueueV1?.items?.length === 2, "Queue flushed to chrome.storage.session on Stop");
});

test("Booking Take-Detail persists compactly in chrome.storage.session, hydrates within 30m, and drops expired entries", async () => {
  const h1 = buildSidepanelMultiTabHarness({
    initialStorage: {
      autoSltaMultiTab: true,
      autoSltaStandbyCount: 2,
      autoSltaPreBook: true,
      autoSltaPreBookCount: 6,
    },
  });
  await h1.flush();

  assert.equal(h1.evalInCtx("PREBOOK_LOCK_DURATION_MS"), 30 * 60 * 1000, "Lock duration must be 30 minutes");
  const sharedTpl = JSON.stringify({ data: [{ id: "template-placeholder" }] });
  const sharedFilterReq = {
    url: "https://verifikasi-sscasn.bkn.go.id/api/verifikasi/filter",
    bodyText: JSON.stringify({ byJenisFormasiId: "1" }),
    contentType: "application/json",
  };
  for (let i = 1; i <= 3; i += 1) {
    h1.evalInCtx(`enqueuePreBookedWin(${JSON.stringify({
      id: `p-${i}`,
      nik: `317101010300000${i}`,
      noRegister: `PRE-${i}`,
      nama: `Pre ${i}`,
      winningItem: { id: `p-${i}`, nik: `317101010300000${i}` },
      responseText: JSON.stringify({ ok: true, id: `p-${i}` }),
      filterResponseTemplate: sharedTpl,
      filterReq: sharedFilterReq,
      apiBase: "https://verifikasi-sscasn.bkn.go.id/api/verifikasi",
    })})`);
  }
  await h1.evalInCtx("flushPreBookQueueStorage()");

  const saved = h1.sessionStorageState.verdokPreBookQueueV1;
  assert.ok(saved && saved.v === 1, "Snapshot saved with version 1");
  assert.equal(saved.items.length, 3);
  assert.equal(saved.templates.length, 1, "Shared filterResponseTemplate is deduplicated once");
  assert.equal(saved.filterReqs.length, 1, "Shared filterReq is deduplicated once");

  // Items older than 10m but under 30m must NOT be pruned
  h1.advanceMs(15 * 60 * 1000);
  assert.equal(h1.evalInCtx("prunePreBookQueue()"), 0, "15-minute-old bookings must remain kept");
  assert.equal(h1.evalInCtx("preBookQueue").length, 3);

  // Hydrate into a fresh side panel instance with the saved session snapshot
  const h2 = buildSidepanelMultiTabHarness({
    initialStorage: {
      autoSltaMultiTab: true,
      autoSltaStandbyCount: 2,
      autoSltaPreBook: true,
      autoSltaPreBookCount: 6,
    },
    initialSessionStorage: { verdokPreBookQueueV1: saved },
  });
  await h2.flush();
  assert.equal(h2.evalInCtx("preBookQueue").length, 3, "Fresh side panel restores 30m-valid bookings");
  assert.equal(h2.evalInCtx("preBookQueue")[0].filterResponseTemplate, sharedTpl, "Template reconstructed properly");

  // Advancing past 30m while stopped prunes expired bookings
  h2.advanceMs(31 * 60 * 1000);
  assert.equal(h2.evalInCtx("prunePreBookQueue()"), 3, "Stopped mode prunes items strictly past 30 minutes");
  assert.equal(h2.evalInCtx("preBookQueue").length, 0);
});

test("Booking Take-Detail proactively renews at 26m via unlock->claim (skipUnlock after unlock), preserves item on unlock 504, and drops after failed take retries", async () => {
  const reclaimCalls = [];
  let failMode = "ok";
  const h = buildSidepanelMultiTabHarness({
    initialTabs: [
      {
        id: 303,
        windowId: 1,
        active: true,
        url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026/detail",
      },
    ],
    initialStorage: {
      autoSltaMultiTab: true,
      autoSltaStandbyCount: 2,
      autoSltaPreBook: true,
      autoSltaPreBookCount: 6,
      autoApiDirect: true,
      verdokCapturedSltaFilter: {
        filterVersion: 2,
        filterReq: {
          url: "https://verifikasi-sscasn.bkn.go.id/api/verifikasi/filter",
          bodyText: JSON.stringify({ byJenisFormasiId: "1" }),
          contentType: "application/json",
        },
        apiBase: "https://verifikasi-sscasn.bkn.go.id/api/verifikasi",
        filterResponseTemplate: "[]",
        listUrl: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026",
        capturedAt: 300000,
      },
    },
    onMessage: async (msg) => {
      if (msg?.type === "RECLAIM_PREBOOK_APPLICANTS") {
        reclaimCalls.push(msg.items.map((x) => ({ id: x.id, skipUnlock: Boolean(x.skipUnlock) })));
        if (failMode === "ok") {
          return {
            ok: true,
            results: msg.items.map((it) => ({
              id: it.id,
              ok: true,
              stage: "take",
              unlocked: true,
              status: 200,
              text: JSON.stringify({ ok: true, reclaimed: true, id: it.id }),
              message: "",
              isFatal: false,
              isTransient: false,
              isLocked: false,
            })),
          };
        }
        if (failMode === "unlock_504") {
          return {
            ok: true,
            results: msg.items.map((it) => ({
              id: it.id,
              ok: false,
              stage: "unlock",
              unlocked: false,
              status: 504,
              text: "",
              message: "Gateway Timeout",
              isFatal: false,
              isTransient: true,
              isLocked: false,
            })),
          };
        }
        return {
          ok: true,
          results: msg.items.map((it) => ({
            id: it.id,
            ok: false,
            stage: "take",
            unlocked: true,
            status: 400,
            text: "",
            message: "Sedang diverifikasi",
            isFatal: false,
            isTransient: false,
            isLocked: true,
          })),
        };
      }
      if (msg?.type === "GET_SSCASN_PAGE_STATE") {
        return { ok: true, state: { pageType: "detail", detailReady: true, isSltaDetail: true } };
      }
      return { ok: true };
    },
  });
  await h.flush();

  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();
  h.evalInCtx(`
    tabPool.set(303, { tabId: 303, role: "detail", stage: "ready", nik: "3171010101000000", noRegister: "REG-0", applicantKey: "3171010101000000" });
    tabPool.set(304, { tabId: 304, role: "detail", stage: "ready", nik: "3171010101000001", noRegister: "REG-1", applicantKey: "3171010101000001" });
    activeRoamTabId = null;
    enqueuePreBookedWin({
      id: "rc-1",
      nik: "3171010104000001",
      noRegister: "RC-1",
      nama: "Reclaim 1",
      winningItem: { id: "rc-1", nik: "3171010104000001" },
      responseText: JSON.stringify({ ok: true, id: "rc-1" }),
      apiBase: "https://verifikasi-sscasn.bkn.go.id/api/verifikasi",
    });
  `);

  const originalBookedAt = h.evalInCtx("preBookQueue[0].bookedAt");
  assert.equal(h.evalInCtx("PREBOOK_RENEW_AT_MS"), 26 * 60 * 1000, "Proactive renew triggers at 26 minutes");

  // 1) Unlock 504 at 26m keeps item safely without incrementing drop attempts
  failMode = "unlock_504";
  h.advanceMs(26 * 60 * 1000);
  assert.equal(await h.evalInCtx("reclaimDuePreBookItems()"), 0);
  assert.deepEqual(JSON.parse(JSON.stringify(reclaimCalls[0])), [{ id: "rc-1", skipUnlock: false }], "At 26m must run /free first (skipUnlock=false)");
  assert.equal(h.evalInCtx("preBookQueue").length, 1);
  assert.equal(h.evalInCtx("preBookQueue[0].reclaimAttempts"), 0, "Unlock failure must not consume take retry budget");
  assert.equal(h.evalInCtx("preBookQueue[0].unlockedPendingReclaim"), false);

  // 2) Retry unlock->claim succeeds with 200 OK and refreshes bookedAt & responseText
  failMode = "ok";
  h.advanceMs(2100);
  const renewed = await h.evalInCtx("reclaimDuePreBookItems()");
  assert.equal(renewed, 1, "Due booking must be renewed at 26m via unlock->claim");
  assert.equal(h.evalInCtx("preBookQueue").length, 1);
  assert.ok(h.evalInCtx("preBookQueue[0].bookedAt") > originalBookedAt, "bookedAt updated after 200 OK renew");
  assert.match(h.evalInCtx("preBookQueue[0].responseText"), /"reclaimed":true/, "responseText refreshed");
  assert.equal(h.evalInCtx("preBookQueue[0].unlockedPendingReclaim"), false);

  // 3) If take fails after unlock succeeds, item becomes unlockedPendingReclaim so next retry skips /free
  failMode = "locked";
  h.advanceMs(26 * 60 * 1000);
  await h.evalInCtx("reclaimDuePreBookItems()");
  assert.equal(h.evalInCtx("preBookQueue").length, 1);
  assert.equal(h.evalInCtx("preBookQueue[0].unlockedPendingReclaim"), true, "Must remember /free already succeeded");
  h.advanceMs(200);
  await h.evalInCtx("reclaimDuePreBookItems()");
  assert.deepEqual(JSON.parse(JSON.stringify(reclaimCalls[reclaimCalls.length - 1])), [{ id: "rc-1", skipUnlock: true }], "Retry after unlock must skip /free");
  assert.equal(h.evalInCtx("preBookQueue").length, 1, "Kept after 2nd failed attempt");
  h.advanceMs(200);
  await h.evalInCtx("reclaimDuePreBookItems()");
  assert.equal(h.evalInCtx("preBookQueue").length, 0, "Dropped after 3rd failed take attempt");

  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();
});

test("drainPreBookQueueToStandbyTabs skips expired entries awaiting reclaim and re-queues on tab creation failure", async () => {
  let failCreate = true;
  const h = buildSidepanelMultiTabHarness({
    initialTabs: [
      {
        id: 303,
        windowId: 1,
        active: true,
        url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026/detail",
      },
    ],
    initialStorage: {
      autoSltaMultiTab: true,
      autoSltaStandbyCount: 2,
      autoSltaPreBook: true,
      autoSltaPreBookCount: 6,
      autoApiDirect: true,
    },
    onTabCreate: async () => {
      if (failCreate) throw new Error("tab create failed");
      return null;
    },
  });
  await h.flush();

  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();

  h.evalInCtx(`
    tabPool.set(303, { tabId: 303, role: "detail", stage: "ready", nik: "3171010101000000", noRegister: "REG-0", applicantKey: "3171010101000000" });
    activeRoamTabId = null;
    enqueuePreBookedWin({
      id: "old-1",
      nik: "3171010105000001",
      noRegister: "OLD-1",
      nama: "Old 1",
      winningItem: { id: "old-1", nik: "3171010105000001" },
      responseText: JSON.stringify({ ok: true, id: "old-1" }),
    });
    preBookQueue[0].bookedAt = Date.now() - (30 * 60 * 1000 + 200);
    enqueuePreBookedWin({
      id: "fresh-1",
      nik: "3171010105000002",
      noRegister: "FRESH-1",
      nama: "Fresh 1",
      winningItem: { id: "fresh-1", nik: "3171010105000002" },
      responseText: JSON.stringify({ ok: true, id: "fresh-1" }),
    });
  `);

  // tabs.create fails -> fresh-1 must NOT be lost, old-1 stays untouched for reclaim
  const openedFail = await h.evalInCtx("drainPreBookQueueToStandbyTabs()");
  assert.equal(openedFail, 0);
  assert.equal(h.evalInCtx("preBookQueue").length, 2, "Failed tab creation must preserve queued applicant");

  // tabs.create succeeds -> fresh-1 opens, old-1 stays in queue awaiting reclaim
  failCreate = false;
  const openedOk = await h.evalInCtx("drainPreBookQueueToStandbyTabs()");
  assert.equal(openedOk, 1);
  assert.equal(h.evalInCtx("preBookQueue").length, 1);
  assert.equal(h.evalInCtx("preBookQueue[0].id"), "old-1", "Expired item skipped during drain so reclaim can renew it");

  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();
});

test("Starting Auto SLTA on a list tab immediately drains existing preBookQueue into standby tabs", async () => {
  const h = buildSidepanelMultiTabHarness({
    initialTabs: [
      {
        id: 303,
        url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/abc-123",
        active: true,
        windowId: 1,
      },
    ],
    initialStorage: {
      autoSltaMultiTab: true,
      autoSltaStandbyCount: 4,
      autoSltaPreBook: true,
      autoSltaPreBookCount: 10,
      autoApiDirect: true,
    },
    onMessage: async (_tabId, msg) => {
      if (msg?.type === "GET_SSCASN_PAGE_STATE") {
        return {
          ok: true,
          state: {
            pageType: "list",
            url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/abc-123",
            visibleNiks: [],
          },
        };
      }
      return { ok: true };
    },
  });
  await h.flush();

  h.evalInCtx(`
    for (let i = 1; i <= 5; i += 1) {
      enqueuePreBookedWin({
        id: "queued-" + i,
        nik: "317101010900000" + i,
        noRegister: "Q-" + i,
        nama: "Queued " + i,
        winningItem: { id: "queued-" + i, nik: "317101010900000" + i },
        responseText: JSON.stringify({ ok: true, id: "queued-" + i }),
      });
    }
  `);
  assert.equal(h.evalInCtx("preBookQueue").length, 5);

  // Start Auto SLTA while on the list page (activeRoamTabId becomes 303)
  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();

  assert.equal(h.evalInCtx("activeRoamTabId"), 303, "Anchored list tab remains activeRoamTabId");
  assert.equal(h.tabCreateCalls.length, 3, "3 background standby tabs opened immediately from preBookQueue");
  assert.equal(h.evalInCtx("tabPool").size, 4, "Pool fills to target (1 list + 3 prelock)");
  assert.equal(h.evalInCtx("preBookQueue").length, 2, "Remaining 2 reserve applicants stay queued");

  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();
});

test("checkOcrHealth retries transient TimeoutError before failing and distinguishes timeout from offline", async () => {
  let healthMode = "ok";
  let healthCalls = 0;
  const h = buildSidepanelMultiTabHarness();
  await h.flush();

  const origFetch = h.evalInCtx("fetch");
  h.ctx.fetch = async (url, init) => {
    if (String(url).endsWith("/health")) {
      healthCalls += 1;
      if (healthMode === "ok") {
        return { ok: true, status: 200, json: async () => ({ status: "ok", warmed: true }) };
      }
      if (healthMode === "flaky_timeout") {
        if (healthCalls === 1) {
          const err = new Error("timed out");
          err.name = "TimeoutError";
          throw err;
        }
        return { ok: true, status: 200, json: async () => ({ status: "ok", warmed: true }) };
      }
      const err = new Error("timed out");
      err.name = "TimeoutError";
      throw err;
    }
    return origFetch(url, init);
  };

  assert.equal(await h.evalInCtx("checkOcrHealth(true)"), true);
  assert.equal(h.evalInCtx("lastOcrOnline"), true);

  // Single transient timeout should succeed on retry without going offline
  healthMode = "flaky_timeout";
  healthCalls = 0;
  assert.equal(await h.evalInCtx("checkOcrHealth(true)"), true);
  assert.equal(healthCalls, 2, "checkOcrHealth should retry once after TimeoutError");
  assert.equal(h.evalInCtx("lastOcrOnline"), true);
  assert.equal(h.evalInCtx("lastOcrErrorKind"), "");

  // Persistent timeout should report 'timeout' / 'sibuk/timeout', not 'offline (jalankan ./start.sh)'
  healthMode = "always_timeout";
  healthCalls = 0;
  assert.equal(await h.evalInCtx("checkOcrHealth(true)"), false);
  assert.equal(healthCalls, 2);
  assert.equal(h.evalInCtx("lastOcrErrorKind"), "timeout");
  assert.match(h.evalInCtx("formatOcrUnavailableMessage()"), /sibuk\/timeout/i);
  assert.doesNotMatch(h.evalInCtx("formatOcrUnavailableMessage()"), /jalankan \.\/start\.sh/i);
  assert.match(h.getEl("ocrBadge").textContent, /Sibuk\/Timeout/i);
});

test("Booking Take-Detail backup/restore/clear buttons persist to chrome.storage.local and preserve valid items", async () => {
  assert.match(sidepanelHtml, /id="wrapSltaPreBookBackup"/i);
  assert.match(sidepanelHtml, /id="sltaPreBookBackupInfo"/i);
  assert.match(sidepanelHtml, /id="btnBackupPreBook"/i);
  assert.match(sidepanelHtml, /id="btnRestorePreBook"/i);
  assert.match(sidepanelHtml, /id="btnClearPreBookBackup"/i);

  const h1 = buildSidepanelMultiTabHarness({
    initialStorage: {
      autoSltaMultiTab: true,
      autoSltaStandbyCount: 2,
      autoSltaPreBook: true,
      autoSltaPreBookCount: 6,
    },
  });
  await h1.flush();

  // Initially no backup exists
  assert.match(h1.getEl("sltaPreBookBackupInfo").textContent, /belum ada/i);
  assert.equal(h1.getEl("btnClearPreBookBackup").classList.contains("hidden"), true);

  // Backup row stays visible in both S-1 and SLTA modes (for Backup/Restore File)
  h1.getEl("btnModeS1").trigger("click");
  await h1.flush();
  assert.equal(h1.getEl("wrapSltaPreBookBackup").classList.contains("hidden"), false);
  h1.getEl("btnModeSlta").trigger("click");
  await h1.flush();
  assert.equal(h1.getEl("wrapSltaPreBookBackup").classList.contains("hidden"), false);

  // Clicking Backup with empty queue fails gracefully without writing empty backup
  h1.getEl("btnBackupPreBook").trigger("click");
  await h1.flush();
  assert.equal(h1.storageState.verdokPreBookBackup, undefined);
  assert.match(h1.getEl("sltaPreBookBackupInfo").textContent, /tidak ada cadangan/i);

  // Enqueue 3 applicants (1 will be >30m old by restore time)
  h1.evalInCtx(`enqueuePreBookedWin(${JSON.stringify({
    id: "bk-old",
    nik: "3171010104000001",
    noRegister: "BK-1",
    nama: "Old",
    winningItem: { id: "bk-old" },
    responseText: JSON.stringify({ ok: true, id: "bk-old" }),
    apiBase: "https://verifikasi-sscasn.bkn.go.id/api/verifikasi",
  })})`);
  h1.advanceMs(20 * 60 * 1000);
  for (let i = 2; i <= 3; i += 1) {
    h1.evalInCtx(`enqueuePreBookedWin(${JSON.stringify({
      id: `bk-${i}`,
      nik: `317101010400000${i}`,
      noRegister: `BK-${i}`,
      nama: `Backup ${i}`,
      winningItem: { id: `bk-${i}` },
      responseText: JSON.stringify({ ok: true, id: `bk-${i}` }),
      apiBase: "https://verifikasi-sscasn.bkn.go.id/api/verifikasi",
    })})`);
  }

  // Click Backup button
  h1.getEl("btnBackupPreBook").trigger("click");
  await h1.flush();
  const backup = h1.storageState.verdokPreBookBackup;
  assert.ok(backup && backup.v === 1);
  assert.equal(backup.items.length, 3);
  assert.equal(h1.getEl("btnClearPreBookBackup").classList.contains("hidden"), false);
  assert.match(h1.getEl("sltaPreBookBackupInfo").textContent, /Backup OK: 3 cadangan/i);

  // Clicking Backup when queue is empty MUST NOT overwrite existing backup
  h1.evalInCtx("clearPreBookQueue({ persist: false })");
  h1.getEl("btnBackupPreBook").trigger("click");
  await h1.flush();
  assert.equal(h1.storageState.verdokPreBookBackup.items.length, 3);

  // Simulate browser restart: fresh sidepanel with empty session storage and saved local backup
  const nowAfterRestart = backup.savedAt + 12 * 60 * 1000;
  const h3 = buildSidepanelMultiTabHarness({
    initialStorage: {
      autoSltaMultiTab: true,
      autoSltaStandbyCount: 2,
      autoSltaPreBook: true,
      autoSltaPreBookCount: 6,
      verdokPreBookBackup: backup,
    },
    initialSessionStorage: {},
  });
  await h3.flush();
  h3.advanceMs(nowAfterRestart - h3.evalInCtx("Date.now()"));
  await h3.evalInCtx("refreshPreBookBackupSummary()");
  await h3.flush();
  assert.equal(h3.evalInCtx("preBookQueue").length, 0);
  assert.match(h3.getEl("sltaPreBookBackupInfo").textContent, /Backup: 2\/3 aktif/i);
  assert.equal(h3.getEl("btnClearPreBookBackup").classList.contains("hidden"), false);

  // Pre-seed bk-2 to verify Restore deduplicates and reports skipped counts
  h3.evalInCtx(`enqueuePreBookedWin(${JSON.stringify({
    id: "bk-2",
    nik: "3171010104000002",
    noRegister: "BK-2",
    nama: "Backup 2",
    winningItem: { id: "bk-2" },
    responseText: JSON.stringify({ ok: true, id: "bk-2" }),
    apiBase: "https://verifikasi-sscasn.bkn.go.id/api/verifikasi",
  })})`);
  assert.equal(h3.evalInCtx("preBookQueue").length, 1);

  h3.getEl("btnRestorePreBook").trigger("click");
  await h3.flush();
  assert.equal(h3.evalInCtx("preBookQueue").length, 2, "Restores bk-3 while skipping expired bk-old and duplicate bk-2");
  assert.deepEqual(
    Array.from(h3.evalInCtx("preBookQueue.map((x) => x.id)").sort()),
    ["bk-2", "bk-3"]
  );
  assert.equal(h3.sessionStorageState.verdokPreBookQueueV1?.items?.length, 2, "Restored queue flushed to chrome.storage.session");
  assert.match(h3.getEl("sltaPreBookBadge").textContent, /\(2\/4 cadangan\)/);
  assert.match(h3.getEl("sltaPreBookBackupInfo").textContent, /Restore OK: 1 dimuat \(1 >30 mnt, 1 sudah ada\)/i);

  // Clicking Hapus removes backup from chrome.storage.local
  h3.getEl("btnClearPreBookBackup").trigger("click");
  await h3.flush();
  assert.equal(h3.storageState.verdokPreBookBackup, undefined);
  assert.equal(h3.getEl("btnClearPreBookBackup").classList.contains("hidden"), true);
  assert.match(h3.getEl("sltaPreBookBackupInfo").textContent, /belum ada/i);

  // Storage quota/lastError on Backup surfaces error cleanly
  h3.ctx.chrome.storage.local.set = (_obj, cb) => {
    h3.ctx.chrome.runtime.lastError = { message: "QUOTA_BYTES exceeded" };
    cb?.();
    delete h3.ctx.chrome.runtime.lastError;
  };
  h3.getEl("btnBackupPreBook").trigger("click");
  await h3.flush();
  assert.match(h3.getEl("sltaPreBookBackupInfo").textContent, /Gagal backup: QUOTA_BYTES exceeded/i);
});

test("Untouched empty side panel does NOT wipe verdokPreBookQueueV1 on beforeunload/visibilitychange", async () => {
  const h = buildSidepanelMultiTabHarness({
    initialStorage: {
      autoSltaMultiTab: true,
      autoSltaStandbyCount: 2,
      autoSltaPreBook: true,
      autoSltaPreBookCount: 6,
    },
    initialSessionStorage: {},
  });
  await h.flush();

  const externalSnapshot = {
    v: 1,
    savedAt: h.evalInCtx("Date.now()"),
    templates: ["[]"],
    filterReqs: [],
    items: [
      {
        id: "ext-1",
        nik: "3171010105000001",
        noRegister: "EXT-1",
        nama: "External 1",
        winningItem: { id: "ext-1" },
        responseText: JSON.stringify({ ok: true, id: "ext-1" }),
        t: 0,
        f: -1,
        apiBase: "https://verifikasi-sscasn.bkn.go.id/api/verifikasi",
        bookedAt: h.evalInCtx("Date.now()"),
        reclaimAttempts: 0,
        nextReclaimAt: 0,
        unlockedPendingReclaim: false,
      },
    ],
  };

  // Simulate another context (e.g., service worker restore) populating chrome.storage.session
  // while this side panel still has an empty, untouched in-memory preBookQueue
  h.sessionStorageState.verdokPreBookQueueV1 = externalSnapshot;

  h.emitDocumentEvent("visibilitychange", "hidden");
  h.emitWindowEvent("beforeunload");
  await h.flush();

  assert.equal(
    h.sessionStorageState.verdokPreBookQueueV1?.items?.length,
    1,
    "visibilitychange/beforeunload on untouched empty side panel must preserve session snapshot"
  );

  // Also ensure an in-flight initial load (preBookStorageLoaded === false) never deletes session storage
  let resolveSlowGet;
  const hSlow = buildSidepanelMultiTabHarness({
    initialStorage: {
      autoSltaMultiTab: true,
      autoSltaStandbyCount: 2,
      autoSltaPreBook: true,
      autoSltaPreBookCount: 6,
    },
    initialSessionStorage: { verdokPreBookQueueV1: externalSnapshot },
    onSessionGet: () =>
      new Promise((resolve) => {
        resolveSlowGet = resolve;
      }),
  });
  await hSlow.flush();
  assert.equal(typeof resolveSlowGet, "function", "Initial loadPreBookQueueFromStorage should be waiting on session.get");
  hSlow.emitWindowEvent("beforeunload");
  hSlow.emitDocumentEvent("visibilitychange", "hidden");
  await hSlow.flush();
  assert.equal(
    hSlow.sessionStorageState.verdokPreBookQueueV1?.items?.length,
    1,
    "Unloaded side panel must not delete verdokPreBookQueueV1 on unload"
  );
  resolveSlowGet({ verdokPreBookQueueV1: externalSnapshot });
  await hSlow.flush();
  assert.equal(hSlow.evalInCtx("preBookQueue").length, 1);

  // Legitimate clearPreBookQueue() DOES remove verdokPreBookQueueV1 from chrome.storage.session
  hSlow.evalInCtx("clearPreBookQueue({ persist: true })");
  await hSlow.flush();
  assert.equal(hSlow.sessionStorageState.verdokPreBookQueueV1, undefined);
});

test("Manual Backup/Restore includes open standby tabs (prelock, reconciled detail, live detail, untracked detail) alongside preBookQueue", async () => {
  const detailUrlBase = "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026";
  const anchorTime = 60 * 60 * 1000 + 300000; // > 1 hour after epoch so negative offsets never happen
  const initialTabs = [
    { id: 401, windowId: 1, active: false, url: `${detailUrlBase}/detail` }, // prelock tab with preLockPayload
    { id: 402, windowId: 1, active: false, url: `${detailUrlBase}/detail` }, // prelock -> detail reconciled tab
    { id: 403, windowId: 1, active: true, url: `${detailUrlBase}/detail` },  // detail tab without bookingSnapshot (anchor)
    { id: 404, windowId: 1, active: false, url: `${detailUrlBase}/detail` }, // untracked open SLTA detail tab (e.g. after reload)
    { id: 405, windowId: 1, active: false, url: `${detailUrlBase}/detail` }, // S-1 tab -> must skip
    { id: 406, windowId: 1, active: false, url: `${detailUrlBase}/detail` }, // open SLTA tab without lock payload
    { id: 407, windowId: 1, active: false, url: `${detailUrlBase}/detail` }, // pendingDetailCloseByTab -> must skip
    { id: 408, windowId: 1, active: false, url: `${detailUrlBase}/detail` }, // closedSkippedApplicants -> must skip
    { id: 409, windowId: 1, active: false, url: `${detailUrlBase}` },        // list tab -> ignore
  ];

  const h = buildSidepanelMultiTabHarness({
    initialStorage: {
      autoSltaMultiTab: true,
      autoSltaStandbyCount: 12,
      autoSltaPreBook: true,
      autoSltaPreBookCount: 300,
      skipClosedApplicant: true,
      closedSkippedApplicants: [
        { nik: "3171010106000008", noRegister: "REG-8", nama: "Closed 8", closedAt: anchorTime },
      ],
    },
    initialTabs,
    onMessage: (msg, tabId) => {
      if (msg?.type === "GET_SSCASN_PAGE_STATE" && tabId === 402) {
        return {
          ok: true,
          state: {
            pageType: "detail",
            detailReady: true,
            isSltaDetail: true,
            applicantKey: "3171010106000002",
            nik: "3171010106000002",
            noRegister: "REG-2",
            url: `${detailUrlBase}/detail`,
            pageData: { nik: "3171010106000002", no_register: "REG-2", nama: "Detail 2", docs: [] },
          },
        };
      }
      if (msg?.type === "GET_DETAIL_LOCK_SNAPSHOT") {
        if (tabId === 403) {
          return {
            ok: true,
            isDetail: true,
            isSltaDetail: true,
            isS1Detail: false,
            pageMeta: { nik: "3171010106000003", noRegister: "REG-3", nama: "Anchor 3" },
            snapshot: {
              id: "tab-anchor-3",
              winningItem: { id: "tab-anchor-3", nik: "3171010106000003" },
              responseText: JSON.stringify({ ok: true, id: "tab-anchor-3" }),
              filterResponseTemplate: JSON.stringify({ data: [] }),
              filterReq: { url: "https://api/filter", bodyText: "{\"byJenisFormasiId\":\"1\"}" },
              apiBase: "https://verifikasi-sscasn.bkn.go.id/api/verifikasi",
              bookedAt: anchorTime - 4 * 60 * 1000,
              mode: "slta",
            },
          };
        }
        if (tabId === 404) {
          return {
            ok: true,
            isDetail: true,
            isSltaDetail: true,
            isS1Detail: false,
            pageMeta: { nik: "3171010106000004", noRegister: "REG-4", nama: "Untracked 4" },
            snapshot: {
              id: "tab-untracked-4",
              winningItem: { id: "tab-untracked-4" },
              responseText: JSON.stringify({ ok: true, id: "tab-untracked-4" }),
              apiBase: "https://verifikasi-sscasn.bkn.go.id/api/verifikasi",
              bookedAt: anchorTime - 2 * 60 * 1000,
              mode: "slta",
            },
          };
        }
        if (tabId === 405) {
          return {
            ok: true,
            isDetail: true,
            isSltaDetail: false,
            isS1Detail: true,
            pageMeta: { nik: "3171010106000005", noRegister: "REG-5", nama: "S1 Tab" },
            snapshot: {
              id: "tab-s1-5",
              winningItem: { id: "tab-s1-5" },
              responseText: JSON.stringify({ ok: true, id: "tab-s1-5" }),
              apiBase: "https://verifikasi-sscasn.bkn.go.id/api/verifikasi",
              bookedAt: anchorTime,
              mode: "s1",
            },
          };
        }
        if (tabId === 406) {
          return {
            ok: true,
            isDetail: true,
            isSltaDetail: true,
            isS1Detail: false,
            pageMeta: { nik: "3171010106000006", noRegister: "REG-6", nama: "NoPayload 6" },
            snapshot: null,
          };
        }
        if (tabId === 408) {
          return {
            ok: true,
            isDetail: true,
            isSltaDetail: true,
            isS1Detail: false,
            pageMeta: { nik: "3171010106000008", noRegister: "REG-8", nama: "Closed 8" },
            snapshot: {
              id: "tab-closed-8",
              winningItem: { id: "tab-closed-8" },
              responseText: JSON.stringify({ ok: true, id: "tab-closed-8" }),
              bookedAt: anchorTime,
              mode: "slta",
            },
          };
        }
      }
      return { ok: true };
    },
  });
  h.advanceMs(60 * 60 * 1000);
  await h.flush();

  const baseNow = h.evalInCtx("Date.now()");
  const tab1BookedAt = baseNow - 15 * 60 * 1000;
  const tab2BookedAt = baseNow - 10 * 60 * 1000;

  // Enable Auto SLTA briefly to test reconcilePreLockTabs preserving bookingSnapshot + original bookedAt
  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();
  h.evalInCtx(`
    tabPool.clear();
    tabPool.set(401, {
      tabId: 401,
      role: "prelock",
      mode: "slta",
      stage: "opening_detail",
      nik: "3171010106000001",
      noRegister: "REG-1",
      applicantKey: "3171010106000001",
      bookedAt: ${tab1BookedAt},
      preLockPayload: {
        handoffId: "h-401",
        id: "tab-prelock-1",
        nik: "3171010106000001",
        noRegister: "REG-1",
        nama: "Prelock 1",
        winningItem: { id: "tab-prelock-1" },
        responseText: JSON.stringify({ ok: true, id: "tab-prelock-1" }),
        filterResponseTemplate: JSON.stringify({ data: [] }),
        filterReq: { url: "https://api/filter", bodyText: "{\\"byJenisFormasiId\\":\\"1\\"}" },
        apiBase: "https://verifikasi-sscasn.bkn.go.id/api/verifikasi",
        bookedAt: ${tab1BookedAt},
      },
      preLockCreatedAt: ${baseNow - 1000},
    });
    tabPool.set(402, {
      tabId: 402,
      role: "prelock",
      mode: "slta",
      stage: "opening_detail",
      nik: "3171010106000002",
      noRegister: "REG-2",
      applicantKey: "3171010106000002",
      bookedAt: ${tab2BookedAt},
      preLockPayload: {
        handoffId: "h-402",
        id: "tab-detail-2",
        nik: "3171010106000002",
        noRegister: "REG-2",
        nama: "Detail 2",
        winningItem: { id: "tab-detail-2" },
        responseText: JSON.stringify({ ok: true, id: "tab-detail-2" }),
        filterResponseTemplate: JSON.stringify({ data: [] }),
        filterReq: { url: "https://api/filter", bodyText: "{\\"byJenisFormasiId\\":\\"1\\"}" },
        apiBase: "https://verifikasi-sscasn.bkn.go.id/api/verifikasi",
        bookedAt: ${tab2BookedAt},
      },
      preLockCreatedAt: ${baseNow - 1000},
    });
    tabPool.set(403, {
      tabId: 403,
      role: "detail",
      mode: "slta",
      stage: "ready",
      nik: "3171010106000003",
      noRegister: "REG-3",
      applicantKey: "3171010106000003",
    });
    tabPool.set(999, {
      tabId: 999,
      role: "detail",
      mode: "slta",
      stage: "ready",
      nik: "3171010106000999",
      noRegister: "REG-999",
      applicantKey: "3171010106000999",
      bookingSnapshot: {
        id: "stale-closed-999",
        nik: "3171010106000999",
        noRegister: "REG-999",
        nama: "Stale 999",
        winningItem: { id: "stale-closed-999" },
        responseText: JSON.stringify({ ok: true, id: "stale-closed-999" }),
        bookedAt: ${baseNow},
        source: "open_tab",
      },
    });
    pendingDetailCloseByTab.set(407, { nik: "3171010106000007", noRegister: "REG-7", clickedAt: ${baseNow} });
  `);
  await h.evalInCtx("reconcilePreLockTabs()");
  await h.flush();
  assert.equal(h.evalInCtx("tabPool.get(402).role"), "detail");
  assert.equal(h.evalInCtx("tabPool.get(402).bookingSnapshot?.id"), "tab-detail-2");
  assert.equal(h.evalInCtx("tabPool.get(402).bookingSnapshot?.bookedAt"), tab2BookedAt);

  // Stop Auto SLTA (tabPool stays populated) and enqueue 1 unique reserve + 1 duplicate of open tab 401
  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();
  h.evalInCtx(`
    preBookQueue.push({
      id: "tab-prelock-1",
      nik: "3171010106000001",
      noRegister: "REG-1",
      nama: "Prelock 1 Dup",
      winningItem: { id: "tab-prelock-1" },
      responseText: JSON.stringify({ ok: true, id: "tab-prelock-1" }),
      filterResponseTemplate: "[]",
      filterReq: null,
      apiBase: "https://verifikasi-sscasn.bkn.go.id/api/verifikasi",
      bookedAt: ${baseNow},
      reclaimAttempts: 0,
      nextReclaimAt: 0,
      unlockedPendingReclaim: false,
    });
    enqueuePreBookedWin({
      id: "q-reserve-1",
      nik: "3171010106000010",
      noRegister: "REG-10",
      nama: "Reserve 10",
      winningItem: { id: "q-reserve-1" },
      responseText: JSON.stringify({ ok: true, id: "q-reserve-1" }),
      apiBase: "https://verifikasi-sscasn.bkn.go.id/api/verifikasi",
    });
  `);

  const resBackup = await h.evalInCtx("backupPreBookQueueToLocal()");
  await h.flush();
  assert.equal(resBackup.ok, true);
  assert.equal(resBackup.openTabCount, 4, "Includes 401(prelock), 402(reconciled detail), 403(anchor detail), 404(untracked detail)");
  assert.equal(resBackup.queueCount, 1, "Deduplicates tab-prelock-1 and keeps q-reserve-1");
  assert.equal(resBackup.skippedNoPayload, 1, "Reports open SLTA tab 406 lacking lock payload");
  assert.match(h.getEl("sltaPreBookBackupInfo").textContent, /Backup OK: 5 \(4 tab \+ 1 cadangan, 1 tab tanpa data\)/i);

  // Anchor tab 403 now has bookingSnapshot cached
  assert.equal(h.evalInCtx("tabPool.get(403).bookingSnapshot?.id"), "tab-anchor-3");

  const saved = h.storageState.verdokPreBookBackup;
  assert.equal(saved.openTabCount, 4);
  assert.equal(saved.items.length, 5);
  assert.deepEqual(
    Array.from(saved.items, (x) => x.id),
    ["tab-prelock-1", "tab-detail-2", "tab-anchor-3", "tab-untracked-4", "q-reserve-1"],
    "Sorted oldest bookedAt first"
  );
  assert.equal(saved.items.filter((x) => x.source === "open_tab").length, 4);
  assert.equal(saved.templates.length, 2, "Templates deduplicated across open tabs and queue");

  // Restore while tabs are still open deduplicates via tabPool (401 prelock, 402/403 bookingSnapshot.id) and preBookQueue
  const resDupRestore = await h.evalInCtx("restorePreBookQueueFromLocal()");
  await h.flush();
  assert.equal(resDupRestore.skippedDuplicate, 4, "Skips 401, 402, 403 (via bookingSnapshot.id) and q-reserve-1");
  assert.equal(resDupRestore.restored, 1, "Only untracked tab 404 (not in tabPool) is not excluded by in-memory pool");

  // Simulate Chrome restart: empty tabPool & preBookQueue, advance 18m so tab-prelock-1 (age 33m) expires
  const hRestart = buildSidepanelMultiTabHarness({
    initialStorage: {
      autoSltaMultiTab: true,
      autoSltaStandbyCount: 4,
      autoSltaPreBook: false, // Even with Booking unchecked, restored open tabs drain when Multi-Tab starts/runs
      verdokPreBookBackup: saved,
    },
    initialSessionStorage: {},
    initialTabs: [{ id: 501, windowId: 1, active: true, url: detailUrlBase }],
  });
  await hRestart.flush();
  hRestart.advanceMs(baseNow + 18 * 60 * 1000 - hRestart.evalInCtx("Date.now()"));
  await hRestart.evalInCtx("refreshPreBookBackupSummary()");
  assert.match(hRestart.getEl("sltaPreBookBackupInfo").textContent, /Backup: 4\/5 aktif \(3 tab\)/i);

  const resRestore = await hRestart.evalInCtx("restorePreBookQueueFromLocal()");
  await hRestart.flush();
  assert.equal(resRestore.ok, true);
  assert.equal(resRestore.restored, 4);
  assert.equal(resRestore.restoredOpenTabs, 3);
  assert.equal(resRestore.skippedExpired, 1);
  assert.match(hRestart.getEl("sltaPreBookBackupInfo").textContent, /Restore OK: 4 dimuat \(3 tab \+ 1 cadangan, 1 >30 mnt\)/i);
  assert.equal(
    hRestart.sessionStorageState.verdokPreBookQueueV1.items.some((x) => "source" in x),
    false,
    "chrome.storage.session format remains free of backup-only source field"
  );

  // Starting Auto SLTA (with Booking unchecked!) drains restored tabs immediately into standby tabs
  hRestart.getEl("btnToggleAutoSlta").trigger("click");
  await hRestart.flush();
  await hRestart.flush();
  assert.equal(hRestart.tabCreateCalls.length, 3, "Opens 3 restored tabs (plus 1 anchor tab = 4 standby target)");
  assert.equal(hRestart.evalInCtx("preBookQueue").length, 1, "1 remaining item stays queued");
  assert.equal(
    hRestart.evalInCtx("tabPool.get(400)?.bookedAt"),
    tab2BookedAt,
    "Spawned prelock tab preserves original bookedAt from backup"
  );
});

test("Backup works with open tabs when preBookQueue is empty, and refuses to overwrite when open tabs lack payload", async () => {
  const detailUrl = "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026/detail";
  const h = buildSidepanelMultiTabHarness({
    initialStorage: {
      autoSltaMultiTab: true,
      autoSltaStandbyCount: 5,
      autoSltaPreBook: false,
    },
    initialTabs: [{ id: 601, windowId: 1, active: true, url: detailUrl }],
    onMessage: (msg, tabId) => {
      if (msg?.type === "GET_DETAIL_LOCK_SNAPSHOT" && tabId === 601) {
        return {
          ok: true,
          isDetail: true,
          isSltaDetail: true,
          isS1Detail: false,
          pageMeta: { nik: "3171010107000001", noRegister: "ONLY-1", nama: "Only Tab" },
          snapshot: {
            id: "only-tab-1",
            winningItem: { id: "only-tab-1" },
            responseText: JSON.stringify({ ok: true, id: "only-tab-1" }),
            apiBase: "https://verifikasi-sscasn.bkn.go.id/api/verifikasi",
            bookedAt: 300000,
            mode: "slta",
          },
        };
      }
      return { ok: true };
    },
  });
  await h.flush();
  assert.equal(h.evalInCtx("preBookQueue").length, 0);

  const okRes = await h.evalInCtx("backupPreBookQueueToLocal()");
  await h.flush();
  assert.equal(okRes.ok, true);
  assert.equal(okRes.openTabCount, 1);
  assert.equal(okRes.queueCount, 0);
  assert.equal(h.storageState.verdokPreBookBackup.items.length, 1);
  assert.match(h.getEl("sltaPreBookBackupInfo").textContent, /Backup OK: 1 \(1 tab\)/i);

  // When an open tab has no payload and queue is empty, existing backup MUST NOT be overwritten
  const hNoPayload = buildSidepanelMultiTabHarness({
    initialStorage: {
      autoSltaMultiTab: true,
      autoSltaStandbyCount: 5,
      verdokPreBookBackup: h.storageState.verdokPreBookBackup,
    },
    initialTabs: [{ id: 701, windowId: 1, active: true, url: detailUrl }],
    onMessage: (msg) => {
      if (msg?.type === "GET_DETAIL_LOCK_SNAPSHOT") {
        return { ok: true, isDetail: true, isSltaDetail: true, isS1Detail: false, pageMeta: {}, snapshot: null };
      }
      return { ok: true };
    },
  });
  await hNoPayload.flush();
  const failRes = await hNoPayload.evalInCtx("backupPreBookQueueToLocal()");
  await hNoPayload.flush();
  assert.equal(failRes.ok, false);
  assert.equal(failRes.skippedNoPayload, 1);
  assert.equal(hNoPayload.storageState.verdokPreBookBackup.items[0].id, "only-tab-1");
  assert.match(hNoPayload.getEl("sltaPreBookBackupInfo").textContent, /1 tab terbuka belum punya data lock/i);
});

test("Booking Take-Detail Restore File imports JSON snapshots, validates errors, and Backup downloads JSON safely", async () => {
  assert.match(sidepanelHtml, /id="btnRestorePreBookFile"/i);
  assert.match(sidepanelHtml, /id="preBookBackupFileInput"/i);
  assert.match(sidepanelHtml, /type="file"\s+accept="\.json,application\/json"/i);

  const h = buildSidepanelMultiTabHarness({
    initialStorage: {
      autoSltaMultiTab: true,
      autoSltaStandbyCount: 2,
      autoSltaPreBook: true,
      autoSltaPreBookCount: 6,
    },
    initialSessionStorage: {},
  });
  await h.flush();

  const fileInput = h.getEl("preBookBackupFileInput");
  let clickCount = 0;
  fileInput.click = () => { clickCount += 1; };
  fileInput.value = "old.json";
  h.getEl("btnRestorePreBookFile").trigger("click");
  assert.equal(clickCount, 1, "Restore File button opens file picker");
  assert.equal(fileInput.value, "", "Clears previous input value before opening picker");

  const makeJsonFile = (content, name = "backup.json") => ({
    name,
    type: "application/json",
    text: async () => (typeof content === "string" ? content : JSON.stringify(content)),
  });

  // Invalid JSON
  fileInput.files = [makeJsonFile("{not-json")];
  fileInput.trigger("change");
  await h.flush();
  assert.equal(fileInput.value, "", "Resets file input value after selection");
  assert.match(h.getEl("sltaPreBookBackupInfo").textContent, /bukan JSON valid/i);
  assert.equal(h.evalInCtx("preBookQueue").length, 0);

  // Invalid schema
  fileInput.files = [makeJsonFile({ v: 2, items: [] })];
  fileInput.trigger("change");
  await h.flush();
  assert.match(h.getEl("sltaPreBookBackupInfo").textContent, /Format file tidak valid/i);

  // Empty items array
  fileInput.files = [makeJsonFile({ v: 1, items: [] })];
  fileInput.trigger("change");
  await h.flush();
  assert.match(h.getEl("sltaPreBookBackupInfo").textContent, /kosong/i);

  // Read error
  fileInput.files = [{ name: "err.json", text: async () => { throw new Error("disk error"); } }];
  fileInput.trigger("change");
  await h.flush();
  assert.match(h.getEl("sltaPreBookBackupInfo").textContent, /Gagal baca file: disk error/i);

  // Valid snapshot (with UTF-8 BOM, 1 open tab fresh, 1 queue fresh, 1 expired, 1 invalid, 1 duplicate)
  const now = h.evalInCtx("Date.now()");
  h.evalInCtx(`enqueuePreBookedWin(${JSON.stringify({
    id: "file-dup-1",
    nik: "3171010108000001",
    noRegister: "F-DUP",
    nama: "Dup",
    winningItem: { id: "file-dup-1" },
    responseText: JSON.stringify({ ok: true, id: "file-dup-1" }),
    apiBase: "https://verifikasi-sscasn.bkn.go.id/api/verifikasi",
  })})`);

  const snapshot = {
    v: 1,
    savedAt: now,
    openTabCount: 1,
    templates: [JSON.stringify({ data: [] })],
    filterReqs: [
      {
        url: "https://verifikasi-sscasn.bkn.go.id/api/verifikasi/filter",
        bodyText: "{}",
        contentType: "application/json",
      },
    ],
    items: [
      {
        id: "file-tab-1",
        nik: "3171010108000002",
        noRegister: "F-TAB-1",
        nama: "Tab Satu",
        winningItem: { id: "file-tab-1" },
        responseText: JSON.stringify({ ok: true, id: "file-tab-1" }),
        t: 0,
        f: 0,
        apiBase: "https://verifikasi-sscasn.bkn.go.id/api/verifikasi",
        bookedAt: now - 60 * 1000,
        source: "open_tab",
      },
      {
        id: "file-q-2",
        nik: "3171010108000003",
        noRegister: "F-Q-2",
        nama: "Queue Dua",
        winningItem: { id: "file-q-2" },
        responseText: JSON.stringify({ ok: true, id: "file-q-2" }),
        t: 0,
        f: 0,
        apiBase: "https://verifikasi-sscasn.bkn.go.id/api/verifikasi",
        bookedAt: now - 30 * 1000,
      },
      {
        id: "file-dup-1",
        nik: "3171010108000001",
        noRegister: "F-DUP",
        nama: "Dup",
        winningItem: { id: "file-dup-1" },
        responseText: JSON.stringify({ ok: true, id: "file-dup-1" }),
        t: 0,
        f: 0,
        apiBase: "https://verifikasi-sscasn.bkn.go.id/api/verifikasi",
        bookedAt: now - 20 * 1000,
      },
      {
        id: "file-old-3",
        nik: "3171010108000004",
        noRegister: "F-OLD",
        nama: "Old",
        winningItem: { id: "file-old-3" },
        responseText: JSON.stringify({ ok: true, id: "file-old-3" }),
        t: 0,
        f: -1,
        apiBase: "https://verifikasi-sscasn.bkn.go.id/api/verifikasi",
        bookedAt: now - 35 * 60 * 1000,
      },
      {
        id: "file-bad-4",
        nik: "3171010108000005",
      },
    ],
  };

  fileInput.files = [makeJsonFile(`\uFEFF${JSON.stringify(snapshot)}`)];
  fileInput.trigger("change");
  await h.flush();

  assert.equal(h.evalInCtx("preBookQueue").length, 3, "Loads file-tab-1 and file-q-2 alongside existing file-dup-1");
  assert.deepEqual(
    Array.from(h.evalInCtx("preBookQueue.map((x) => x.id)").sort()),
    ["file-dup-1", "file-q-2", "file-tab-1"]
  );
  assert.equal(h.sessionStorageState.verdokPreBookQueueV1?.items?.length, 3, "Flushes restored file items to session storage");
  assert.equal(h.storageState.verdokPreBookBackup, undefined, "Does not overwrite local backup slot when restoring from file");
  assert.equal(h.getEl("btnClearPreBookBackup").classList.contains("hidden"), true, "Keeps local Hapus button hidden when local backup does not exist");
  assert.match(
    h.getEl("sltaPreBookBackupInfo").textContent,
    /Restore file OK: 2 dimuat \(1 tab \+ 1 cadangan, 1 >30 mnt, 1 sudah ada, 1 tidak valid\)/i
  );

  // Wrapped chrome.storage.local export format { verdokPreBookBackup: { v: 1, ... } }
  const wrappedRes = await h.evalInCtx(`restorePreBookQueueFromFile(${JSON.stringify({
    name: "wrapped.json",
  })})`);
  assert.equal(wrappedRes.ok, false);
  fileInput.files = [
    makeJsonFile({
      verdokPreBookBackup: {
        v: 1,
        savedAt: now,
        templates: [],
        filterReqs: [],
        items: [
          {
            id: "file-wrap-5",
            nik: "3171010108000006",
            noRegister: "F-WRAP-5",
            nama: "Wrap Five",
            winningItem: { id: "file-wrap-5" },
            responseText: JSON.stringify({ ok: true, id: "file-wrap-5" }),
            t: 0,
            f: -1,
            apiBase: "https://verifikasi-sscasn.bkn.go.id/api/verifikasi",
            bookedAt: now - 10 * 1000,
          },
        ],
      },
    }),
  ];
  fileInput.trigger("change");
  await h.flush();
  assert.equal(h.evalInCtx("preBookQueue").length, 4);
  assert.match(h.getEl("sltaPreBookBackupInfo").textContent, /Restore file OK: 1 dimuat/i);

  // Backup triggers JSON download when Blob, URL.createObjectURL, and document.createElement are available
  let downloadedAnchor = null;
  let capturedBlobText = "";
  const origBlob = h.ctx.Blob;
  const origURL = h.ctx.URL;
  const origCreateEl = h.ctx.document.createElement;
  h.ctx.Blob = class MockBlob {
    constructor(parts, opts) {
      this.parts = parts;
      this.type = opts?.type || "";
      capturedBlobText = parts.join("");
    }
  };
  h.ctx.URL = {
    createObjectURL: () => "blob:mock-backup",
    revokeObjectURL: () => {},
  };
  h.ctx.document.createElement = (tag) => {
    const el = new StubEl(tag);
    el.click = () => { downloadedAnchor = el; };
    el.remove = () => {};
    return el;
  };
  const bkRes = await h.evalInCtx("backupPreBookQueueToLocal()");
  await h.flush();
  h.ctx.Blob = origBlob;
  h.ctx.URL = origURL;
  h.ctx.document.createElement = origCreateEl;

  assert.equal(bkRes.ok, true);
  assert.ok(bkRes.downloadedFile && /^verdok-prebook-backup-\d{8}-\d{6}\.json$/.test(bkRes.downloadedFile));
  assert.equal(downloadedAnchor?.download, bkRes.downloadedFile);
  const parsedDownload = JSON.parse(capturedBlobText);
  assert.equal(parsedDownload.v, 1);
  assert.equal(parsedDownload.items.length, 4);
});

test("Booking Take-Detail Restore File supports simple [{id, nama, nik, no_register}] list via live take-detail (skipUnlock)", async () => {
  const relayCalls = [];
  let mode = "normal";
  const h = buildSidepanelMultiTabHarness({
    initialStorage: {
      autoSltaMultiTab: true,
      autoSltaStandbyCount: 2,
      autoSltaPreBook: true,
      autoSltaPreBookCount: 6,
    },
    initialSessionStorage: {},
    initialTabs: [
      {
        id: 801,
        windowId: 1,
        active: true,
        url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026",
      },
    ],
    onMessage: (msg, tabId) => {
      if (msg?.type === "RECLAIM_PREBOOK_APPLICANTS") {
        relayCalls.push({ tabId, items: msg.items });
        if (mode === "no_auth") {
          return { ok: false, code: "no_auth", error: "Token Authorization belum tersedia." };
        }
        return {
          ok: true,
          results: msg.items.map((it) => {
            if (it.id === "simp-locked") {
              return { id: it.id, ok: false, isLocked: true, status: 400, message: "terkunci verifikator lain" };
            }
            if (it.id === "simp-fail") {
              return { id: it.id, ok: false, isLocked: false, isFatal: false, status: 500, message: "error" };
            }
            return {
              id: it.id,
              ok: true,
              status: 200,
              text: JSON.stringify({ data: { id: it.id, live: true } }),
            };
          }),
        };
      }
      return { ok: true };
    },
  });
  await h.flush();

  const fileInput = h.getEl("preBookBackupFileInput");
  const makeJsonFile = (content) => ({
    name: "pelamar.json",
    type: "application/json",
    text: async () => (typeof content === "string" ? content : JSON.stringify(content)),
  });

  // Pre-seed 1 duplicate
  h.evalInCtx(`enqueuePreBookedWin(${JSON.stringify({
    id: "simp-dup",
    nik: "3603171610000099",
    noRegister: "3038114435489999",
    nama: "Already Active",
    winningItem: { id: "simp-dup" },
    responseText: JSON.stringify({ data: { id: "simp-dup" } }),
    apiBase: "https://verifikasi-sscasn.bkn.go.id/api/verifikasi",
  })})`);

  // Test no_auth cleanly reports error without pushing fake items
  mode = "no_auth";
  fileInput.files = [
    makeJsonFile([
      { id: "simp-auth", nama: "Auth Test", nik: "3603171610000001", no_register: "3038114435480001" },
    ]),
  ];
  fileInput.trigger("change");
  await h.flush();
  assert.equal(h.evalInCtx("preBookQueue").length, 1);
  assert.match(h.getEl("sltaPreBookBackupInfo").textContent, /Token SSCASN belum siap/i);

  // Test mixed simple list: 2 ok, 1 locked, 1 failed, 1 dup (in pool), 1 dup (in file), 1 invalid (no id)
  mode = "normal";
  relayCalls.length = 0;
  fileInput.files = [
    makeJsonFile([
      {
        id: "d3b6d825-8a75-4a5e-92b3-293834d96688",
        nama: "JAKA PUTRA",
        nik: "3603171610000004",
        no_register: "3038114435480387",
      },
      {
        id: "dc76ef2d-31f0-413f-a46b-138cac0e85db",
        nama: "SETHU RAMEN",
        nik: "1271211801020002",
        no_register: "3038116354763044",
      },
      {
        id: "d3b6d825-8a75-4a5e-92b3-293834d96688",
        nama: "JAKA PUTRA DUP",
        nik: "3603171610000004",
        no_register: "3038114435480387",
      },
      { id: "simp-dup", nama: "Already Active", nik: "3603171610000099", no_register: "3038114435489999" },
      { id: "simp-locked", nama: "Locked", nik: "1206081706981001", no_register: "3038110470415800" },
      { id: "simp-fail", nama: "Fail", nik: "1409061211000002", no_register: "3038110705457791" },
      { nama: "Missing ID", nik: "1311011611010002", no_register: "3038116195785388" },
    ]),
  ];
  fileInput.trigger("change");
  await h.flush();

  assert.equal(relayCalls.length, 1);
  assert.equal(relayCalls[0].tabId, 801);
  assert.equal(
    relayCalls[0].items.every((it) => it.skipUnlock === true),
    true,
    "Simple restore must use skipUnlock: true so /free is never called"
  );
  assert.equal(h.evalInCtx("preBookQueue").length, 3, "Adds 2 real live-fetched items alongside simp-dup");
  const jaka = h.evalInCtx("preBookQueue.find((x) => x.id === 'd3b6d825-8a75-4a5e-92b3-293834d96688')");
  assert.equal(jaka.nama, "JAKA PUTRA");
  assert.equal(jaka.nik, "3603171610000004");
  assert.equal(jaka.noRegister, "3038114435480387");
  assert.equal(JSON.parse(jaka.responseText).data.live, true, "Stores real take-detail responseText");
  assert.equal(jaka.winningItem.pendaftarId.nama, "JAKA PUTRA");
  assert.equal(h.sessionStorageState.verdokPreBookQueueV1?.items?.length, 3);
  assert.match(
    h.getEl("sltaPreBookBackupInfo").textContent,
    /Restore file OK: 2 dimuat \(1 terkunci lain, 1 gagal, 2 sudah ada, 1 tidak valid\)/i
  );
  assert.equal(h.getEl("sltaPreBookBackupDetail").classList.contains("hidden"), false);
  assert.match(h.getEl("sltaPreBookBackupDetail").textContent, /Locked: terkunci verifikator lain/i);
  assert.match(h.getEl("sltaPreBookBackupDetail").textContent, /Fail: HTTP 500 — error/i);

  // Empty array reports empty cleanly
  fileInput.files = [makeJsonFile([])];
  fileInput.trigger("change");
  await h.flush();
  assert.match(h.getEl("sltaPreBookBackupInfo").textContent, /kosong/i);
});

test("Manually restored S-1 item is NOT auto-unlocked/closed in SLTA mode and drains in S-1 mode", async () => {
  const exitCalls = [];
  const h = buildSidepanelMultiTabHarness({
    initialStorage: {
      autoSltaMultiTab: true,
      autoSltaStandbyCount: 2,
      autoSltaPreBook: false,
    },
    initialSessionStorage: {},
    initialTabs: [
      {
        id: 901,
        windowId: 1,
        active: true,
        url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026",
      },
    ],
    onMessage: (msg, tabId) => {
      if (msg?.type === "EXIT_DETAIL_TO_LIST") {
        exitCalls.push(tabId);
        return { ok: true };
      }
      if (msg?.type === "GET_SSCASN_PAGE_STATE" && tabId === 902) {
        return {
          ok: true,
          state: {
            url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026/detail",
            pageType: "detail",
            detailReady: true,
            isSltaDetail: false,
            isS1Detail: true,
            applicantKey: "1206081706981001",
            pageData: {
              nik: "1206081706981001",
              no_register: "3038110470415800",
              nama: "TAUFIK HIDAYAT",
              formasi: "Umum",
              jabatan: "PENATA LAYANAN OPERASIONAL",
              prodi: "S-1 HUKUM",
            },
          },
        };
      }
      return { ok: true };
    },
  });
  await h.flush();

  // Case 1: manualRestore item opened under SLTA mode must NOT be unlocked/closed when detected as S-1
  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();
  h.evalInCtx(`
    tabPool.clear();
    tabPool.set(902, {
      tabId: 902,
      role: "prelock",
      mode: "slta",
      stage: "loading_detail",
      nik: "1206081706981001",
      noRegister: "3038110470415800",
      applicantKey: "1206081706981001",
      bookedAt: Date.now(),
      preLockCreatedAt: Date.now(),
      preLockPayload: {
        id: "fb318212-510b-4c7f-bc46-58804320564d",
        nik: "1206081706981001",
        noRegister: "3038110470415800",
        nama: "TAUFIK HIDAYAT",
        winningItem: { id: "fb318212-510b-4c7f-bc46-58804320564d" },
        responseText: '{"ok":true}',
        bookedAt: Date.now(),
        mode: "slta",
        manualRestore: true,
      },
    });
  `);
  await h.evalInCtx("reconcilePreLockTabs()");
  await h.flush();

  assert.equal(exitCalls.length, 0, "Must NEVER call EXIT_DETAIL_TO_LIST for manualRestore item");
  assert.equal(h.tabRemoveCalls.length, 0, "Must NEVER auto-close tab for manualRestore item");
  assert.equal(h.evalInCtx("tabPool.get(902)?.role"), "detail");
  assert.equal(h.evalInCtx("tabPool.get(902)?.mode"), "s1", "Switches promoted tab mode to s1 when detected as S-1");
  assert.match(h.getEl("autoSltaStatus").textContent, /dibiarkan terbuka/i);

  // Case 2: Starting Auto in S-1 mode drains preBookQueue item tagged mode: 's1'
  const hS1 = buildSidepanelMultiTabHarness({
    initialStorage: {
      autoMode: "s1",
      autoSltaMultiTab: true,
      autoSltaStandbyCount: 2,
      autoSltaPreBook: false,
    },
    initialSessionStorage: {},
    initialTabs: [
      {
        id: 911,
        windowId: 1,
        active: true,
        url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026",
      },
    ],
  });
  await hS1.flush();
  hS1.evalInCtx(`
    standbyListUrl = "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026";
    preBookQueue.push({
      id: "fb318212-510b-4c7f-bc46-58804320564d",
      nik: "1206081706981001",
      noRegister: "3038110470415800",
      nama: "TAUFIK HIDAYAT",
      winningItem: { id: "fb318212-510b-4c7f-bc46-58804320564d" },
      responseText: '{"ok":true}',
      filterResponseTemplate: "[]",
      filterReq: null,
      apiBase: "https://verifikasi-sscasn.bkn.go.id/api/verifikasi",
      bookedAt: Date.now(),
      mode: "s1",
      manualRestore: true,
    });
  `);
  hS1.getEl("btnToggleAutoSlta").trigger("click");
  await hS1.flush();
  await hS1.flush();
  assert.equal(hS1.tabCreateCalls.length, 1, "Opens restored S-1 applicant tab immediately when Auto S-1 starts");
  assert.equal(hS1.evalInCtx("tabPool.get(400)?.mode"), "s1");
  assert.equal(hS1.evalInCtx("tabPool.get(400)?.preLockPayload?.manualRestore"), true);
});
