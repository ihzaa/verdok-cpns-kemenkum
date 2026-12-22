import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const EXT_DIR = path.resolve(import.meta.dirname);
const apiHookSrc = fs.readFileSync(path.join(EXT_DIR, "api_hook.js"), "utf8");
const contentSrc = fs.readFileSync(path.join(EXT_DIR, "content.js"), "utf8");
const rulesSrc = fs.readFileSync(path.join(EXT_DIR, "rules_engine.js"), "utf8");
const rulesJson = JSON.parse(fs.readFileSync(path.join(EXT_DIR, "rules_2026.json"), "utf8"));
const sidepanelHtml = fs.readFileSync(path.join(EXT_DIR, "sidepanel.html"), "utf8");
const sidepanelSrc = fs.readFileSync(path.join(EXT_DIR, "sidepanel.js"), "utf8");

function sleep(ms = 25) {
  return new Promise((r) => setTimeout(r, ms));
}

function createApiHookHarness({ href, fetchImpl }) {
  const listeners = new Map();
  const emitted = [];
  class FakeXHR {
    constructor() {
      this.listeners = new Map();
      this.responseType = "";
      this.status = 0;
      this.responseText = "";
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    dispatchEvent(ev) {
      const fns = this.listeners.get(ev.type) || [];
      for (const fn of fns) fn.call(this, ev);
    }
    open() {}
    setRequestHeader() {}
    send() {}
  }

  const windowObj = {
    location: { href },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    postMessage(data) {
      if (data?.source === "verdok-api-hook") {
        emitted.push(data);
        return;
      }
      const fns = listeners.get("message") || [];
      for (const fn of fns) {
        fn({ source: windowObj, data });
      }
    },
    fetch: fetchImpl,
  };
  const ctx = vm.createContext({
    window: windowObj,
    document: { readyState: "complete" },
    XMLHttpRequest: FakeXHR,
    fetch: fetchImpl,
    Event: class Event { constructor(type) { this.type = type; } },
    ProgressEvent: class ProgressEvent { constructor(type) { this.type = type; } },
    CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    localStorage: Object.defineProperty(
      { authState: JSON.stringify({ accessToken: "test-token" }) },
      "getItem",
      { value: function (k) { return this[k] ?? null; }, enumerable: false }
    ),
    sessionStorage: { getItem: () => null, length: 0, key: () => null },
    AbortController,
    URL,
    setTimeout,
    clearTimeout,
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
  });
  vm.runInContext(apiHookSrc, ctx);
  return { windowObj, emitted, FakeXHR };
}

test("api_hook.js S-1 mode matches standard & reversed jabatan, skips D-IV/SLTA, preserves SLTA, and clears stale filter on active mode switch", async () => {
  const lockedIds = [];
  const filterCalls = [];
  const s1FilterUrl = "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/verifikator/filter";
  const s1ReqBody = JSON.stringify({ byJenisFormasiId: "1", byJabatanId: "" });
  const h = createApiHookHarness({
    href: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/abc-123",
    fetchImpl: async (url, init) => {
      if (String(url).includes("/filter")) {
        filterCalls.push({ url: String(url), body: String(init?.body || "") });
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              data: [
                {
                  id: "div-1",
                  nik: "3171000000000001",
                  noRegister: "REG1",
                  jenisFormasi: "UMUM",
                  jabatan: "Pranata Komputer Ahli Pertama",
                  pendidikan: "D-IV Sistem Informasi",
                },
                {
                  id: "slta-1",
                  nik: "3171000000000002",
                  noRegister: "REG2",
                  jenisFormasi: "UMUM",
                  jabatan: "PENGADMINISTRASI PERKANTORAN",
                  pendidikan: "SLTA Sederajat",
                },
                {
                  id: "s1-rev-1",
                  nik: "3171000000000003",
                  noRegister: "REG3",
                  jenisFormasi: "UMUM",
                  namaFormasi: "Ahli Pertama - Analis Hukum",
                  pendidikan: "S-1 Ilmu Hukum",
                },
              ],
            }),
        };
      }
      if (String(url).includes("/take-detail/")) {
        const id = String(url).split("/take-detail/")[1];
        lockedIds.push(id);
        return { ok: true, status: 200, text: async () => JSON.stringify({ id, ok: true }) };
      }
      return { ok: false, status: 404, text: async () => "{}" };
    },
  });

  // First sync in S-1 mode installs sharedFilterReq and does NOT drop it
  h.windowObj.postMessage({
    source: "verdok-content",
    type: "VERDOK_API_SYNC_CONFIG",
    config: {
      enabled: true,
      mode: "s1",
      targetJabatan: "Analis Hukum Ahli Pertama",
      pickOrder: "top",
      genderFilter: "all",
      allowAutoRefresh: false,
      sharedFilterReq: { url: s1FilterUrl, bodyText: s1ReqBody, contentType: "application/json" },
    },
  });
  h.windowObj.postMessage({ source: "verdok-content", type: "VERDOK_API_START_LOOP" });
  await sleep(60);

  assert.deepEqual(lockedIds, ["s1-rev-1"], "must skip D-IV & SLTA and win reversed S-1 jabatan item");
  const won = h.emitted.find((e) => e.type === "VERDOK_API_LOCK_WON");
  assert.ok(won, "must emit VERDOK_API_LOCK_WON for S-1");
  assert.equal(won.id, "s1-rev-1");

  // Active mode switch back to SLTA without sharedFilterReq clears stale S-1 lastFilterReq
  h.windowObj.postMessage({
    source: "verdok-content",
    type: "VERDOK_API_SYNC_CONFIG",
    config: {
      enabled: true,
      mode: "slta",
      targetJabatan: "ALL_S1",
      pickOrder: "top",
      genderFilter: "all",
      allowAutoRefresh: false,
    },
  });
  h.emitted.length = 0;
  h.windowObj.postMessage({ source: "verdok-content", type: "VERDOK_API_PING" });
  const pong = h.emitted.find((e) => e.type === "VERDOK_API_PONG");
  assert.equal(pong?.hasFilterReq, false, "switching mode without sharedFilterReq must clear stale filter");
});

test("content.js captures S-1 filter separately from SLTA, pings hook when missing, and emits mode='s1'", async () => {
  const sentMessages = [];
  const postedMessages = [];
  const msgListeners = [];
  const winListeners = new Map();

  let statusText = "Jenis Formasi: UMUM | Jabatan: Analis Hukum Ahli Pertama";
  const bodyEl = {
    innerText: statusText,
    textContent: statusText,
    querySelectorAll: () => [],
    querySelector: () => null,
  };
  const docEl = {
    readyState: "complete",
    body: bodyEl,
    documentElement: { innerText: statusText },
    querySelectorAll: () => [],
    querySelector: () => null,
    addEventListener: () => {},
    createElement: () => ({ style: {}, classList: { add() {}, remove() {}, contains: () => false }, appendChild() {}, remove() {}, setAttribute() {}, innerText: "" }),
  };
  const winObj = {
    location: { href: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/abc-123" },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    postMessage(data) {
      if (data?.source === "verdok-content") {
        postedMessages.push(data);
        return;
      }
      for (const fn of winListeners.get("message") || []) {
        fn({ source: winObj, data });
      }
    },
    getComputedStyle: () => ({ display: "block", visibility: "visible" }),
  };
  const chromeMock = {
    runtime: {
      sendMessage: (msg) => {
        sentMessages.push(msg);
        return Promise.resolve({ ok: true });
      },
      onMessage: {
        addListener: (fn) => msgListeners.push(fn),
      },
    },
    storage: {
      local: {
        get: (_k, cb) => cb?.({}),
        set: () => {},
        remove: () => {},
      },
    },
  };
  const ctx = vm.createContext({
    window: winObj,
    document: docEl,
    chrome: chromeMock,
    MutationObserver: class { observe() {} disconnect() {} },
    navigator: {},
    fetch: async () => ({ ok: true, json: async () => ({}) }),
    URL,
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
  });
  vm.runInContext(contentSrc, ctx);

  const callMsg = (msg) =>
    new Promise((resolve) => {
      for (const fn of msgListeners) {
        fn(msg, {}, (resp) => resolve(resp));
      }
    });

  await sleep(270);
  postedMessages.length = 0;
  const st1 = await callMsg({
    type: "GET_SSCASN_PAGE_STATE",
    mode: "s1",
    targetJabatan: "Analis Hukum Ahli Pertama",
    autoClaim: false,
    armFastRoam: { enabled: true, mode: "s1", targetJabatan: "Analis Hukum Ahli Pertama", apiDirect: true },
  });
  assert.equal(st1.ok, true);
  assert.equal(st1.state.filterActive, true);
  assert.ok(
    postedMessages.some((m) => m.type === "VERDOK_API_PING"),
    "S-1 list state must ping api_hook when lastCapturedS1Filter is empty"
  );

  const filterReq = {
    url: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/verifikator/filter",
    bodyText: JSON.stringify({ byJenisFormasiId: "1" }),
    contentType: "application/json",
  };
  winObj.postMessage({
    source: "verdok-api-hook",
    type: "VERDOK_API_FILTER_CAPTURED",
    filterReq,
    apiBase: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi",
    filterResponseTemplate: '{"data":[]}',
  });
  await sleep(10);

  const capturedMsg = sentMessages.find((m) => m.type === "SSCASN_API_FILTER_CAPTURED");
  assert.ok(capturedMsg, "must emit SSCASN_API_FILTER_CAPTURED for S-1");
  assert.equal(capturedMsg.mode, "s1");
  assert.equal(capturedMsg.targetJabatan, "Analis Hukum Ahli Pertama");

  const st2 = await callMsg({
    type: "GET_SSCASN_PAGE_STATE",
    mode: "s1",
    targetJabatan: "Analis Hukum Ahli Pertama",
    autoClaim: false,
  });
  assert.ok(st2.state.capturedS1Filter, "GET_SSCASN_PAGE_STATE(s1) must expose capturedS1Filter");
  assert.equal(st2.state.capturedSltaFilter, undefined, "S-1 state must not leak capturedSltaFilter");
});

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

function buildSidepanelHarness() {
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
  add("inFormasi", "select", { value: "Umum" });
  add("inJenjang", "select", { value: "S-1" });
  add("chkAutoSltaMultiTab", "input", { checked: true });
  add("chkAutoSltaPreBook", "input", { checked: true });
  add("chkAutoApiDirect", "input", { checked: true });
  add("wrapSltaMultiTab", "div");
  add("wrapSltaPreBook", "div");

  const storage = { autoMode: "s1", autoSltaMultiTab: true, autoSltaStandbyCount: 3, autoSltaPreBook: true, autoSltaPreBookCount: 8, autoApiDirect: true };
  const sentToTabs = [];
  const createdTabs = [];
  let nextTabId = 200;
  const runtimeListeners = [];

  const chromeMock = {
    runtime: {
      sendMessage: async () => ({ ok: true }),
      onMessage: { addListener: (fn) => runtimeListeners.push(fn) },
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
      sendMessage: async (tabId, msg) => {
        sentToTabs.push({ tabId, msg });
        if (msg.type === "PRELOCK_ONE_SLTA_APPLICANT") {
          return {
            ok: true,
            id: `p-${nextTabId}`,
            nik: `31710000000000${nextTabId}`,
            noRegister: `REG-${nextTabId}`,
            winningItem: { id: `p-${nextTabId}` },
            responseText: '{"ok":true}',
          };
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
    sentToTabs,
    createdTabs,
    runtimeListeners,
    flush: () => sleep(25),
  };
}

test("sidepanel main enables S-1 Multi-Tab WITHOUT Booking and uses mode='s1' for Pre-Lock API", async () => {
  const h = buildSidepanelHarness();
  await h.flush();

  h.getEl("btnModeS1").trigger("click");
  await h.flush();

  assert.equal(h.getEl("wrapSltaMultiTab").classList.contains("hidden"), false, "Multi-Tab row visible in S-1");
  assert.equal(h.getEl("wrapSltaPreBook").classList.contains("hidden"), true, "Booking row hidden in S-1");

  // Save S-1 filter via runtime message
  for (const fn of h.runtimeListeners) {
    fn(
      {
        type: "SSCASN_API_FILTER_CAPTURED",
        mode: "s1",
        targetJabatan: "ALL_S1",
        filterReq: {
          url: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/verifikator/filter",
          bodyText: JSON.stringify({ byJenisFormasiId: "1" }),
          contentType: "application/json",
        },
        apiBase: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi",
        filterResponseTemplate: '{"data":[]}',
        listUrl: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/abc",
      },
      { tab: { id: 101 } }
    );
  }
  await h.flush();

  // Start Auto S-1 with multi-tab ON and Pre-Book checked -> Pre-Book MUST stay inactive in S-1
  h.ctx.tabPool.clear();
  h.ctx.preBookQueue.length = 0;
  h.ctx.tabPool.set(101, { tabId: 101, role: "detail", mode: "s1", stage: "ocr_queued", nik: "111", noRegister: "R1" });
  h.ctx.activeRoamTabId = null;

  // Manually trigger slot fill via toggle + message (simulating autoSltaEnabled=true)
  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();

  const preLockCalls = h.sentToTabs.filter((x) => x.msg.type === "PRELOCK_ONE_SLTA_APPLICANT");
  if (preLockCalls.length > 0) {
    assert.equal(preLockCalls[0].msg.mode, "s1", "Pre-Lock must use mode='s1' in S-1 mode");
  }
  assert.equal(h.ctx.preBookQueue.length, 0, "S-1 must NEVER enqueue into preBookQueue");
});

test("api_hook.js captures POST /verifikator/filter-v2, emits VERDOK_API_FILTER_CAPTURED, and locks S-1 applicants", async () => {
  const lockedIds = [];
  const filterV2Url = "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/verifikator/filter-v2";
  const reqBody = JSON.stringify({
    byJenisFormasiId: "1",
    byJenisPengadaanId: "2",
    rekrutmenId: "2ebb3c23-e7db-11f1-961f-005056b4b9fa",
    byRekrutmenId: "2ebb3c23-e7db-11f1-961f-005056b4b9fa",
    paginatedRequest: { tipeResult: "SHUFFLE", size: 10, page: 1 },
  });
  const h = createApiHookHarness({
    href: "https://verifikasi-sscasn.bkn.go.id/portal/verification/Verifikator/2ebb3c23-e7db-11f1-961f-005056b4b9fa",
    fetchImpl: async (url) => {
      if (String(url).includes("/take-detail/")) {
        const id = String(url).split("/").pop();
        lockedIds.push(id);
        return { ok: true, status: 200, text: async () => JSON.stringify({ id }) };
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    },
  });

  h.windowObj.postMessage({
    source: "verdok-content",
    type: "VERDOK_API_SYNC_CONFIG",
    config: { enabled: true, mode: "s1", targetJabatan: "ALL_S1", pickOrder: "top", genderFilter: "all", allowAutoRefresh: false },
  });

  const xhr = new h.FakeXHR();
  xhr.open("POST", filterV2Url);
  xhr.setRequestHeader("Content-Type", "application/json");
  xhr.status = 200;
  xhr.responseType = "json";
  xhr.response = [
    {
      id: "id-v2-widy",
      pendaftarId: { nama: "WIDY", nik: "3171000000000091" },
      formasi: "Widyaiswara Ahli Pertama | Kementerian Hukum - Unit Utama",
      noRegister: "REG-V2-1",
      statusVerifikasi: "UNVERIF",
    },
    {
      id: "id-v2-ptk",
      pendaftarId: { nama: "DIAH", nik: "3674045206970001" },
      formasi: "PENELAAH TEKNIS KEBIJAKAN | Kementerian Hukum - Unit Utama",
      noRegister: "REG-V2-2",
      statusVerifikasi: "UNVERIF",
    },
  ];
  xhr.send(reqBody);
  xhr.dispatchEvent(new Event("loadend"));
  await sleep(60);

  const captured = h.emitted.find((m) => m.type === "VERDOK_API_FILTER_CAPTURED");
  assert.ok(captured, "Must capture POST /verifikator/filter-v2");
  assert.equal(captured.filterReq.url, filterV2Url);
  assert.deepEqual(lockedIds, ["id-v2-ptk"], "Must skip Widyaiswara and lock S-1 applicant from filter-v2");
  const won = h.emitted.find((m) => m.type === "VERDOK_API_LOCK_WON");
  assert.ok(won, "Must emit VERDOK_API_LOCK_WON");
  assert.equal(won.id, "id-v2-ptk");

  // Also ensure VERDOK_API_PING reports the captured filter-v2 request
  h.windowObj.postMessage({ source: "verdok-content", type: "VERDOK_API_PING" });
  const pong = [...h.emitted].reverse().find((m) => m.type === "VERDOK_API_PONG");
  assert.equal(pong?.hasFilterReq, true);
  assert.equal(pong?.filterReq?.url, filterV2Url);
});
