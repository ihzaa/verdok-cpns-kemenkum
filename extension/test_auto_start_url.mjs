import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rulesEngineCode = fs.readFileSync(path.join(__dirname, "rules_engine.js"), "utf8");
const sidepanelCode = fs.readFileSync(path.join(__dirname, "sidepanel.js"), "utf8");
const sidepanelHtml = fs.readFileSync(path.join(__dirname, "sidepanel.html"), "utf8");
const RULES = JSON.parse(fs.readFileSync(path.join(__dirname, "rules_2026.json"), "utf8"));

class StubEl {
  constructor(tag, attrs = {}) {
    this.tagName = tag.toUpperCase();
    this.attrs = {};
    this.children = [];
    this.textContent = attrs.textContent || "";
    this.innerText = attrs.innerText || "";
    this._innerHTML = "";
    this.style = {};
    this.value = attrs.value || "";
    this.checked = Boolean(attrs.checked);
    this.options = [];
    this.listeners = {};
    this.classList = {
      _set: new Set((attrs.className || "").split(/\s+/).filter(Boolean)),
      contains(c) { return this._set.has(c); },
      add(c) { this._set.add(c); },
      remove(...cs) { for (const c of cs) this._set.delete(c); },
      toggle(c, force) {
        const next = typeof force === "boolean" ? force : !this._set.has(c);
        if (next) this._set.add(c);
        else this._set.delete(c);
        return next;
      },
    };
    for (const [k, v] of Object.entries(attrs)) {
      if (["textContent", "innerText", "className", "value", "checked"].includes(k)) continue;
      this.attrs[k] = String(v);
    }
  }
  get innerHTML() { return this._innerHTML; }
  set innerHTML(v) { this._innerHTML = String(v ?? ""); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  appendChild(ch) {
    this.children.push(ch);
    if (ch.tagName === "OPTION") this.options.push(ch);
    return ch;
  }
  addEventListener(evt, fn) {
    this.listeners[evt] = this.listeners[evt] || [];
    this.listeners[evt].push(fn);
  }
  async trigger(evt, payload = {}) {
    for (const fn of this.listeners[evt] || []) {
      await fn({ target: this, preventDefault() {}, ...payload });
    }
  }
}

function buildHarness({
  initialTabs = [{ id: 10, windowId: 1, active: true, url: "chrome://newtab/" }],
  serverStartUrl = "https://verifikasi-sscasn.bkn.go.id/portal/verification/Verifikator/2ebb3c23-e7db-11f1-961f-005056b4b9fa",
  serverOffline = false,
} = {}) {
  const elements = new Map();
  const getEl = (id) => {
    if (!elements.has(id)) {
      elements.set(id, new StubEl("div", { id }));
    }
    return elements.get(id);
  };
  const tabs = initialTabs.map((t) => ({ ...t }));
  const tabUpdateCalls = [];
  const runtimeMessages = [];
  const postPayloads = [];
  const storageState = {};
  const activeIntervals = new Map();
  let nextIntervalId = 1;

  const sandbox = {
    URL,
    Date,
    FormData: class {},
    File: class {},
    Uint8Array,
    ArrayBuffer,
    window: { RULES_2026: RULES },
    navigator: { clipboard: { writeText: async () => {} } },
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
        sendMessage: (msg) => {
          runtimeMessages.push(msg);
          return Promise.resolve({ ok: true });
        },
      },
      storage: {
        local: {
          get: (_k, cb) => cb?.({ ...storageState }),
          set: (obj) => Object.assign(storageState, obj),
          remove: (k) => { delete storageState[k]; },
        },
        onChanged: { addListener: () => {} },
      },
      tabs: {
        query: async (q = {}) =>
          tabs
            .filter((t) => (typeof q.active === "boolean" ? t.active === q.active : true))
            .map((t) => ({ ...t })),
        update: async (tabId, props = {}) => {
          tabUpdateCalls.push({ tabId, props: { ...props } });
          const target = tabs.find((t) => t.id === tabId);
          if (target && props.url) target.url = props.url;
          return target ? { ...target } : null;
        },
        create: async (opts = {}) => {
          const t = { id: 99, windowId: 1, active: Boolean(opts.active), url: opts.url || "" };
          tabs.push(t);
          return { ...t };
        },
        sendMessage: async (tabId) => ({
          ok: true,
          state: { pageType: "other", url: (tabs.find((t) => t.id === tabId) || tabs[0])?.url || "" },
        }),
        onActivated: { addListener: () => {} },
        onRemoved: { addListener: () => {} },
        onUpdated: { addListener: () => {} },
      },
      scripting: { executeScript: async () => {} },
    },
    fetch: async (url, init = {}) => {
      const u = String(url);
      if (u.includes("rules_2026.json")) return { ok: true, json: async () => RULES };
      if (u.endsWith("/health")) {
        if (serverOffline) throw new Error("offline");
        return { ok: true, json: async () => ({ status: "ok", warmed: true }) };
      }
      if (u.endsWith("/pelamar/status")) return { ok: true, json: async () => ({ loaded: false }) };
      if (u.endsWith("/config/auto-start-url")) {
        if (serverOffline) throw new Error("offline");
        if ((init.method || "GET").toUpperCase() === "POST") {
          const body = JSON.parse(init.body || "{}");
          postPayloads.push(body);
          serverStartUrl = body.start_url;
        }
        return {
          ok: true,
          json: async () => ({
            ok: true,
            start_url: serverStartUrl,
            file_path: "data/auto_start_url.json",
          }),
        };
      }
      return { ok: true, json: async () => ({ ok: true }) };
    },
    setTimeout,
    clearTimeout,
    setInterval: (fn) => {
      const id = nextIntervalId++;
      activeIntervals.set(id, fn);
      return id;
    },
    clearInterval: (id) => {
      activeIntervals.delete(id);
    },
    console,
    __VERDOK_SIDEPANEL_TEST__: true,
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(rulesEngineCode, sandbox);
  vm.runInContext(sidepanelCode, sandbox);
  const runAutoTick = async () => {
    for (const fn of activeIntervals.values()) {
      if (fn.name === "autoSltaTick") {
        await fn();
      }
    }
  };
  return { sandbox, getEl, tabs, tabUpdateCalls, runtimeMessages, postPayloads, storageState, runAutoTick };
}

test("sidepanel.html contains Auto Start URL form controls", () => {
  assert.match(sidepanelHtml, /id="autoStartUrlForm"/);
  assert.match(sidepanelHtml, /id="inAutoStartUrl"/);
  assert.match(sidepanelHtml, /id="btnSaveAutoStartUrl"/);
  assert.match(sidepanelHtml, /id="btnGrabAutoStartUrl"/);
  assert.match(sidepanelHtml, /id="btnOpenAutoStartUrl"/);
  assert.match(sidepanelHtml, /id="autoStartUrlHint"/);
});

test("loads start URL from local server JSON and saves form submission back to JSON", async () => {
  const h = buildHarness();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(
    h.getEl("inAutoStartUrl").value,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/Verifikator/2ebb3c23-e7db-11f1-961f-005056b4b9fa"
  );

  h.getEl("inAutoStartUrl").value = "11111111-2222-3333-4444-555555555555";
  await h.getEl("autoStartUrlForm").trigger("submit");
  assert.equal(h.postPayloads.length, 1);
  assert.equal(
    h.postPayloads[0].start_url,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/Verifikator/11111111-2222-3333-4444-555555555555"
  );
  assert.equal(
    h.storageState.autoStartUrl,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/Verifikator/11111111-2222-3333-4444-555555555555"
  );
});

test("Mulai Auto navigates non-SSCASN active tab directly to saved autoStartUrl", async () => {
  const h = buildHarness({
    initialTabs: [{ id: 10, windowId: 1, active: true, url: "chrome://newtab/" }],
  });
  await new Promise((r) => setTimeout(r, 20));
  await h.getEl("btnToggleAutoSlta").trigger("click");
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(h.tabUpdateCalls.length, 1);
  assert.equal(h.tabUpdateCalls[0].tabId, 10);
  assert.equal(
    h.tabUpdateCalls[0].props.url,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/Verifikator/2ebb3c23-e7db-11f1-961f-005056b4b9fa"
  );
});

test("Mulai Auto never redirects away from /auth/login or /detail", async () => {
  const h = buildHarness({
    initialTabs: [
      {
        id: 11,
        windowId: 1,
        active: true,
        url: "https://verifikasi-sscasn.bkn.go.id/auth/login",
      },
    ],
  });
  await new Promise((r) => setTimeout(r, 20));
  await h.getEl("btnToggleAutoSlta").trigger("click");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(h.tabUpdateCalls.length, 0);
});

test("Opening a new tab while Auto is active does NOT redirect the new tab to SSCASN", async () => {
  const startUrl =
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/Verifikator/2ebb3c23-e7db-11f1-961f-005056b4b9fa";
  const h = buildHarness({
    initialTabs: [{ id: 10, windowId: 1, active: true, url: startUrl }],
    serverStartUrl: startUrl,
  });
  await new Promise((r) => setTimeout(r, 20));
  await h.getEl("btnToggleAutoSlta").trigger("click");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(h.tabUpdateCalls.length, 0);

  // User opens a new tab to visit another website while Auto is still active
  h.tabs[0].active = false;
  h.tabs.push({ id: 20, windowId: 1, active: true, url: "chrome://newtab/" });
  await h.runAutoTick();
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(h.tabUpdateCalls.length, 0, "New tab must not be redirected to SSCASN");
  assert.equal(h.tabs[1].url, "chrome://newtab/");
  assert.equal(h.getEl("autoSltaStatus").textContent, "Menunggu tab portal Verifikator SSCASN aktif...");

  // User navigates the new tab to another website
  h.tabs[1].url = "https://www.google.com/";
  await h.runAutoTick();
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(h.tabUpdateCalls.length, 0, "Non-SSCASN tab must not be redirected to SSCASN");
  assert.equal(h.tabs[1].url, "https://www.google.com/");

  // Even visiting a different *.bkn.go.id website must not be hijacked
  h.tabs[1].url = "https://www.bkn.go.id/";
  await h.runAutoTick();
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(h.tabUpdateCalls.length, 0, "Other bkn.go.id host must not be redirected to SSCASN");
  assert.equal(h.tabs[1].url, "https://www.bkn.go.id/");
});

test("Opening a second new tab right after Mulai Auto started on newtab does NOT redirect the second tab", async () => {
  const h = buildHarness({
    initialTabs: [{ id: 10, windowId: 1, active: true, url: "chrome://newtab/" }],
  });
  await new Promise((r) => setTimeout(r, 20));
  await h.getEl("btnToggleAutoSlta").trigger("click");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(h.tabUpdateCalls.length, 1);
  assert.equal(h.tabUpdateCalls[0].tabId, 10);

  // User immediately opens another new tab to go to another site
  h.tabs[0].active = false;
  h.tabs.push({ id: 21, windowId: 1, active: true, url: "chrome://newtab/" });
  await h.runAutoTick();
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(h.tabUpdateCalls.length, 1, "Only the initial tab should be navigated once");
  assert.equal(h.tabs[1].url, "chrome://newtab/");
});
