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

  let statusText = "Status: BELUM_VERIFIKASI | Jenis Formasi: UMUM | Jabatan: Analis Hukum Ahli Pertama";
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

test("S-1 reconcilePreLockTabs skips, unlocks, closes D-IV tab and never re-opens the same applicant", async () => {
  const removedTabs = [];
  const sentToTabs = [];
  const preLockExcludeSnapshots = [];
  const d4Nik = "3171000000000099";
  const d4Reg = "REG-D4-99";
  const d4TabId = 202;

  let exitOk = true;
  const h = buildSidepanelHarness();
  await h.flush();

  // Wire custom tab mock behaviors
  const origSendMessage = h.ctx.chrome.tabs.sendMessage;
  const origRemove = h.ctx.chrome.tabs.remove;
  h.ctx.chrome.tabs.remove = async (tabId) => {
    removedTabs.push(tabId);
    return origRemove?.(tabId);
  };
  h.ctx.chrome.tabs.sendMessage = async (tabId, msg) => {
    sentToTabs.push({ tabId, msg });
    if (tabId === d4TabId && msg.type === "GET_SSCASN_PAGE_STATE") {
      return {
        ok: true,
        state: {
          pageType: "detail",
          detailReady: true,
          isS1Detail: false,
          applicantKey: d4Nik,
          nik: d4Nik,
          noRegister: d4Reg,
          pageData: {
            nik: d4Nik,
            no_register: d4Reg,
            prodi: "D-IV Sistem Informasi",
            jabatan: "Pranata Komputer Ahli Pertama",
            formasi: "Umum",
          },
        },
      };
    }
    if (tabId === d4TabId && msg.type === "EXIT_DETAIL_TO_LIST") {
      return exitOk ? { ok: true, method: "unlock_confirm" } : { ok: false, error: "Tombol tidak ditemukan" };
    }
    if (msg.type === "PRELOCK_ONE_SLTA_APPLICANT") {
      preLockExcludeSnapshots.push({
        excludeNiks: msg.excludeNiks || [],
        excludeRegs: msg.excludeRegs || [],
      });
      return {
        ok: true,
        id: "s1-fresh-1",
        nik: "3171000000000088",
        noRegister: "REG-S1-88",
        winningItem: { id: "s1-fresh-1" },
        responseText: '{"ok":true}',
      };
    }
    return origSendMessage(tabId, msg);
  };

  h.getEl("btnModeS1").trigger("click");
  await h.flush();
  h.getEl("inAutoS1Jabatan").value = "Pranata Komputer Ahli Pertama";
  h.getEl("inAutoS1Jabatan").trigger("change");
  await h.flush();

  // Save S-1 filter so Pre-Lock API is armed
  for (const fn of h.runtimeListeners) {
    fn(
      {
        type: "SSCASN_API_FILTER_CAPTURED",
        mode: "s1",
        targetJabatan: "Pranata Komputer Ahli Pertama",
        filterReq: {
          url: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/verifikator/filter-v2",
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

  // Start Auto S-1 then seed pool with 1 valid detail + 1 prelock D-IV tab
  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();

  preLockExcludeSnapshots.length = 0;
  sentToTabs.length = 0;
  h.ctx.tabPool.clear();
  h.ctx.activeRoamTabId = null;
  h.ctx.s1NonTargetSkippedNiks.clear();
  h.ctx.s1NonTargetSkippedRegs.clear();
  h.ctx.tabPool.set(101, { tabId: 101, role: "detail", mode: "s1", stage: "ready", nik: "3171000000000011", noRegister: "REG-11", applicantKey: "3171000000000011" });
  h.ctx.tabPool.set(d4TabId, { tabId: d4TabId, role: "prelock", mode: "s1", stage: "opening_detail", nik: d4Nik, noRegister: d4Reg, applicantKey: d4Nik, preLockCreatedAt: Date.now() });

  await h.ctx.reconcilePreLockTabs();
  await h.flush();

  assert.equal(h.ctx.s1NonTargetSkippedNiks.has(d4Nik), true, "D-IV NIK must be recorded in s1NonTargetSkippedNiks");
  assert.equal(h.ctx.s1NonTargetSkippedRegs.has(d4Reg), true, "D-IV noRegister must be recorded in s1NonTargetSkippedRegs");
  assert.ok(
    sentToTabs.some((x) => x.tabId === d4TabId && x.msg.type === "EXIT_DETAIL_TO_LIST" && x.msg.source === "s1_non_target"),
    "D-IV prelock tab must be unlocked via EXIT_DETAIL_TO_LIST"
  );
  assert.ok(removedTabs.includes(d4TabId), "D-IV prelock tab must be closed after successful unlock");
  assert.equal(h.ctx.tabPool.has(d4TabId), false, "closed D-IV tab must be removed from tabPool");
  const excl = h.ctx.getCombinedExcludeLists(null);
  assert.ok(excl.excludeNiks.includes(d4Nik), "getCombinedExcludeLists must exclude skipped D-IV NIK");
  assert.ok(excl.excludeRegs.includes(d4Reg), "getCombinedExcludeLists must exclude skipped D-IV noRegister");
  assert.ok(
    preLockExcludeSnapshots.length > 0 && preLockExcludeSnapshots.every((s) => s.excludeNiks.includes(d4Nik)),
    `refill PRELOCK_ONE_SLTA_APPLICANT must exclude skipped D-IV NIK (got ${JSON.stringify(preLockExcludeSnapshots)})`
  );

  // Stale bonus lock for the same skipped D-IV applicant must be ignored (no new tab!)
  const createdBeforeBonus = h.createdTabs.length;
  for (const fn of h.runtimeListeners) {
    fn(
      {
        type: "SSCASN_API_BONUS_LOCK_WON",
        mode: "s1",
        id: "d4-dup-id",
        nik: d4Nik,
        noRegister: d4Reg,
        winningItem: { id: "d4-dup-id" },
        responseText: '{"ok":true}',
      },
      { tab: { id: 101 } }
    );
  }
  await h.flush();
  assert.equal(h.createdTabs.length, createdBeforeBonus, "stale bonus lock for skipped D-IV must NOT open a tab");

  // Also test unlock failure path: must stay tracked in tabPool (no leaked slot / tab bomb)
  exitOk = false;
  removedTabs.length = 0;
  const d4Nik2 = "3171000000000077";
  const d4Reg2 = "REG-D4-77";
  h.ctx.tabPool.set(d4TabId, { tabId: d4TabId, role: "prelock", mode: "s1", stage: "opening_detail", nik: d4Nik2, noRegister: d4Reg2, applicantKey: d4Nik2, preLockCreatedAt: Date.now() });
  h.ctx.chrome.tabs.sendMessage = async (tabId, msg) => {
    if (tabId === d4TabId && msg.type === "GET_SSCASN_PAGE_STATE") {
      return {
        ok: true,
        state: { pageType: "detail", detailReady: true, isS1Detail: false, applicantKey: d4Nik2, nik: d4Nik2, noRegister: d4Reg2, pageData: { nik: d4Nik2, no_register: d4Reg2, prodi: "D-IV Teknik Informatika", formasi: "Umum" } },
      };
    }
    if (tabId === d4TabId && msg.type === "EXIT_DETAIL_TO_LIST") {
      return { ok: false, error: "Tombol tidak ditemukan" };
    }
    return { ok: true };
  };
  await h.ctx.reconcilePreLockTabs();
  await h.flush();
  assert.equal(h.ctx.s1NonTargetSkippedNiks.has(d4Nik2), true, "failed-unlock D-IV NIK must still be skipped");
  assert.equal(h.ctx.tabPool.get(d4TabId)?.role, "detail", "failed-unlock D-IV tab must stay tracked as detail");
  assert.equal(h.ctx.tabPool.get(d4TabId)?.stage, "error", "failed-unlock D-IV tab must be marked stage='error'");
  assert.equal(removedTabs.includes(d4TabId), false, "failed-unlock D-IV tab must NOT be closed while still locked");
});

test("S-1 parity: sidepanel keeps allowAutoRefresh=true after non-target skip (non-hunt) and api_hook filters/purges S-1 sharedReprobePool by targetJabatan", async () => {
  // 1) Verify sidepanel.js buildFastRoamPayload keeps allowAutoRefresh=true when non-hunt S-1 has skipped non-target NIKs
  const sidepanelSrc = fs.readFileSync(path.join(EXT_DIR, "sidepanel.js"), "utf8");
  assert.match(
    sidepanelSrc,
    /const canAutoRefresh =\s*autoSltaRefreshSweepCount \+ 1 <= AUTO_LIST_REFRESH_MAX_SWEEPS &&\s*!\(autoMode === "s1" && isAnyS1HuntActive\(\)\);/,
    "Non-hunt S-1 must keep API direct background loop active even after skipping a non-target D-IV applicant"
  );

  // 2) Verify api_hook.js never reprobes stale wrong-jabatan S-1 items after switching targetJabatan
  const filterUrl = "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/verifikator/filter-v2";
  const takenIds = [];
  let filterCallCount = 0;
  const h = createApiHookHarness({
    href: "https://verifikasi-sscasn.bkn.go.id/portal/verification/Verifikator/evt-2026/detail",
    fetchImpl: async (url) => {
      if (url.includes("/verifikator/filter")) {
        filterCallCount += 1;
        if (filterCallCount === 1) {
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify([
                { id: "s1-pk-1", formasi: "Pranata Komputer Ahli Pertama | Kanwil", noRegister: "5100", pendaftarId: { nik: "3171010101000100", nama: "PK1" } },
              ]),
          };
        }
        await new Promise((r) => setTimeout(r, 200));
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify([
              { id: "s1-ah-1", formasi: "Analis Hukum Ahli Pertama | Kanwil", noRegister: "5101", pendaftarId: { nik: "3171010101000101", nama: "AH1" } },
            ]),
        };
      }
      const id = url.split("/").pop();
      takenIds.push(id);
      return {
        ok: false,
        status: 500,
        text: async () => JSON.stringify({ message: "Pendaftar ini sedang diverifikasi oleh verifikator lain, TEST" }),
      };
    },
  });

  // Seed S-1 run for Pranata Komputer -> records s1-pk-1 into sharedReprobePool
  h.windowObj.postMessage({
    source: "verdok-content",
    type: "VERDOK_API_SYNC_CONFIG",
    config: { enabled: true, mode: "s1", targetJabatan: "Pranata Komputer Ahli Pertama", pickOrder: "top", genderFilter: "all", allowAutoRefresh: true },
  });
  h.windowObj.postMessage({
    source: "verdok-content",
    type: "VERDOK_API_PRELOCK_RUN",
    requestId: "req-s1-pk",
    filterReq: { url: filterUrl, bodyText: JSON.stringify({ byJenisFormasiId: "1", paginatedRequest: { tipeResult: "SHUFFLE", size: 10, page: 1 } }), contentType: "application/json" },
    apiBase: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi",
    mode: "s1",
    targetJabatan: "Pranata Komputer Ahli Pertama",
    pickOrder: "top",
    genderFilter: "all",
    maxSweeps: 1,
    maxWins: 2,
    pollDelayMs: 5,
  });
  await sleep(60);
  assert.ok(takenIds.includes("s1-pk-1"), "First run must seed and probe s1-pk-1");

  // Switch targetJabatan to Analis Hukum via SYNC_CONFIG -> must purge s1-pk-1 from sharedReprobePool!
  h.windowObj.postMessage({
    source: "verdok-content",
    type: "VERDOK_API_SYNC_CONFIG",
    config: { enabled: true, mode: "s1", targetJabatan: "Analis Hukum Ahli Pertama", pickOrder: "top", genderFilter: "all", allowAutoRefresh: true },
  });
  takenIds.length = 0;
  h.windowObj.postMessage({
    source: "verdok-content",
    type: "VERDOK_API_PRELOCK_RUN",
    requestId: "req-s1-ah",
    filterReq: { url: filterUrl, bodyText: JSON.stringify({ byJenisFormasiId: "1", paginatedRequest: { tipeResult: "SHUFFLE", size: 10, page: 1 } }), contentType: "application/json" },
    apiBase: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi",
    mode: "s1",
    targetJabatan: "Analis Hukum Ahli Pertama",
    pickOrder: "top",
    genderFilter: "all",
    maxSweeps: 1,
    maxWins: 2,
    pollDelayMs: 5,
  });
  await sleep(320);
  assert.equal(takenIds.includes("s1-pk-1"), false, "Must NOT reprobe stale Pranata Komputer ID after switching to Analis Hukum");
  assert.ok(takenIds.includes("s1-ah-1"), "Must lock new Analis Hukum ID");
});

test("api_hook.js skips nested pendidikan D-IV fields and removes won item from sharedReprobePool", async () => {
  const lockedIds = [];
  let filterCallCount = 0;
  const filterUrl = "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/verifikator/filter-v2";
  const h = createApiHookHarness({
    href: "https://verifikasi-sscasn.bkn.go.id/portal/verification/Verifikator/2ebb3c23-e7db-11f1-961f-005056b4b9fa",
    fetchImpl: async (url) => {
      if (String(url).includes("/filter")) {
        filterCallCount += 1;
        if (filterCallCount === 1) {
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify({
                data: [
                  {
                    id: "div-nested-1",
                    nik: "3171000000000101",
                    noRegister: "REG-N1",
                    jenisFormasi: "UMUM",
                    formasi: { nama: "Pranata Komputer Ahli Pertama", pendidikan: "D-IV Sistem Informasi" },
                  },
                  {
                    id: "div-nested-2",
                    nik: "3171000000000102",
                    noRegister: "REG-N2",
                    jenisFormasi: "UMUM",
                    jabatan: "Pranata Komputer Ahli Pertama",
                    pendaftarId: { pendidikan: "D4 Teknik Informatika" },
                  },
                  {
                    id: "s1-ok-1",
                    nik: "3171000000000103",
                    noRegister: "REG-N3",
                    jenisFormasi: "UMUM",
                    jabatan: "Pranata Komputer Ahli Pertama",
                    jenjangPendidikan: "S-1 Informatika",
                  },
                ],
              }),
          };
        }
        // Second sweep returns empty so reprobe pool would be the only source if s1-ok-1 wasn't evicted on win
        await sleep(35);
        return { ok: true, status: 200, text: async () => JSON.stringify({ data: [] }) };
      }
      if (String(url).includes("/take-detail/")) {
        const id = String(url).split("/take-detail/")[1];
        lockedIds.push(id);
        return { ok: true, status: 200, text: async () => JSON.stringify({ id, ok: true }) };
      }
      return { ok: false, status: 404, text: async () => "{}" };
    },
  });

  const runPreLock = (requestId) =>
    new Promise((resolve) => {
      h.windowObj.postMessage({
        source: "verdok-content",
        type: "VERDOK_API_PRELOCK_RUN",
        requestId,
        mode: "s1",
        targetJabatan: "Pranata Komputer Ahli Pertama",
        pickOrder: "top",
        genderFilter: "all",
        maxSweeps: 1,
        maxWins: 1,
        pollDelayMs: 0,
        filterReq: { url: filterUrl, bodyText: JSON.stringify({ byJenisFormasiId: "1" }), contentType: "application/json" },
        apiBase: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi",
      });
      const check = () => {
        const hit = h.emitted.find((e) => e.type === "VERDOK_API_PRELOCK_RESULT" && e.requestId === requestId);
        if (hit) resolve(hit);
        else setTimeout(check, 5);
      };
      check();
    });

  const r1 = await runPreLock("pl-test-1");
  assert.equal(r1.ok, true);
  assert.equal(r1.id, "s1-ok-1");
  assert.deepEqual(lockedIds, ["s1-ok-1"], "must skip nested D-IV items and lock only S-1");

  const r2 = await runPreLock("pl-test-2");
  assert.equal(r2.ok, false, "won item s1-ok-1 must be evicted from sharedReprobePool so second prelock cannot re-win it");
  assert.deepEqual(lockedIds, ["s1-ok-1"], "second prelock must not re-lock s1-ok-1 from sharedReprobePool");
});
