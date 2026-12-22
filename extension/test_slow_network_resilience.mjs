import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const apiHookSrc = fs.readFileSync(path.join(__dirname, "api_hook.js"), "utf8");
const contentSrc = fs.readFileSync(path.join(__dirname, "content.js"), "utf8");
const sidepanelSrc = fs.readFileSync(path.join(__dirname, "sidepanel.js"), "utf8");

function makeFakeXhrClass({ onSend } = {}) {
  return class FakeXHR {
    constructor() {
      this.readyState = 0;
      this.status = 0;
      this.statusText = "";
      this.responseText = "";
      this.response = null;
      this.responseType = "";
      this._listeners = new Map();
      this._headers = {};
    }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push(fn);
    }
    dispatchEvent(ev) {
      const fns = this._listeners.get(ev.type) || [];
      for (const fn of fns) fn.call(this, ev);
    }
    open(method, url) {
      this._method = method;
      this._url = url;
    }
    setRequestHeader(k, v) {
      this._headers[k] = v;
    }
    send(body) {
      this._body = body;
      if (onSend) onSend(this, body);
    }
    finish(status, bodyText) {
      this.readyState = 4;
      this.status = status;
      this.responseText = bodyText;
      this.response = this.responseType === "json" ? JSON.parse(bodyText || "null") : bodyText;
      this.dispatchEvent({ type: "loadend" });
    }
    abort() {
      this.readyState = 4;
      this.status = 0;
      this.dispatchEvent({ type: "abort" });
      this.dispatchEvent({ type: "loadend" });
    }
  };
}

function createApiHookHarness({ url, fetchImpl, onXhrSend, nowFn } = {}) {
  const posted = [];
  const winListeners = [];
  const FakeXHR = makeFakeXhrClass({ onSend: onXhrSend });
  const storage = new Map();
  const DateShim = nowFn
    ? class extends Date {
        static now() {
          return nowFn();
        }
      }
    : Date;
    const mockLs = {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => { storage.set(k, String(v)); mockLs[k] = String(v); },
      removeItem: (k) => { storage.delete(k); delete mockLs[k]; },
      key: (i) => Array.from(storage.keys())[i] ?? null,
      get length() { return storage.size; },
    };
    const sandbox = {
    console,
    URL,
    URLSearchParams,
    Date: DateShim,
    Math,
    JSON,
    Promise,
    Set,
    Map,
    WeakMap,
    Event: class Event { constructor(t) { this.type = t; } },
    ProgressEvent: class ProgressEvent { constructor(t, init) { this.type = t; Object.assign(this, init); } },
    CustomEvent: class CustomEvent { constructor(t, init) { this.type = t; this.detail = init?.detail; } },
    AbortController,
    Response,
    XMLHttpRequest: FakeXHR,
    setTimeout,
    clearTimeout,
    localStorage: mockLs,
    sessionStorage: {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    },
    fetch: fetchImpl || (async () => new Response("{}", { status: 200 })),
    window: null,
  };
  sandbox.window = {
    location: { href: url || "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026", search: "", hash: "" },
    localStorage: sandbox.localStorage,
    sessionStorage: sandbox.sessionStorage,
    fetch: sandbox.fetch,
    XMLHttpRequest: FakeXHR,
    addEventListener: (t, fn) => { if (t === "message") winListeners.push(fn); },
    postMessage: (msg) => posted.push(msg),
  };
  sandbox.self = sandbox.window;
  vm.createContext(sandbox);
  vm.runInContext(apiHookSrc, sandbox);
  const sendContent = (msg) => {
    for (const fn of winListeners) {
      fn({ source: sandbox.window, data: { source: "verdok-content", ...msg } });
    }
  };
  return { sandbox, posted, FakeXHR, sendContent };
}

test("api_hook.js tracks real take-detail/filter XHR in-flight state, sets grace on 200 OK, and clears grace on 4xx", () => {
  let fakeNow = 500000;
  const activeXhrs = [];
  const h = createApiHookHarness({
    nowFn: () => fakeNow,
    onXhrSend: (xhr) => activeXhrs.push(xhr),
  });

  // 1) Slow take-detail XHR
  const tdXhr = new h.sandbox.XMLHttpRequest();
  tdXhr.open("GET", "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/take-detail/id-1");
  tdXhr.send();

  h.sendContent({ type: "VERDOK_API_PING" });
  const pongMid = h.posted.filter((m) => m.type === "VERDOK_API_PONG").at(-1);
  assert.equal(pongMid.inFlightTakeDetailCount, 1);

  // Finish with 409 locked -> count drops to 0 and grace is 0
  tdXhr.finish(409, JSON.stringify({ message: "Sedang diverifikasi oleh verifikator lain, BUDI" }));
  h.sendContent({ type: "VERDOK_API_PING" });
  const pong409 = h.posted.filter((m) => m.type === "VERDOK_API_PONG").at(-1);
  assert.equal(pong409.inFlightTakeDetailCount, 0);
  assert.equal(pong409.detailNavGraceUntil, 0);

  // 2) Slow take-detail XHR finishing 200 OK -> sets 12s detailNavGraceUntil
  const tdOk = new h.sandbox.XMLHttpRequest();
  tdOk.open("GET", "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/take-detail/id-2");
  tdOk.send();
  tdOk.finish(200, JSON.stringify({ ok: true }));
  h.sendContent({ type: "VERDOK_API_PING" });
  const pong200 = h.posted.filter((m) => m.type === "VERDOK_API_PONG").at(-1);
  assert.equal(pong200.inFlightTakeDetailCount, 0);
  assert.equal(pong200.detailNavGraceUntil, fakeNow + 12000);

  // 3) Sibling 409 after a 200 OK win in Rapid Burst must NOT wipe detailNavGraceUntil!
  const burstWin = new h.sandbox.XMLHttpRequest();
  const burstLose = new h.sandbox.XMLHttpRequest();
  burstWin.open("GET", "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/take-detail/id-win");
  burstLose.open("GET", "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/take-detail/id-lose");
  burstWin.send();
  burstLose.send();
  burstWin.finish(200, JSON.stringify({ ok: true }));
  burstLose.finish(409, JSON.stringify({ message: "Terkunci" }));
  h.sendContent({ type: "VERDOK_API_PING" });
  const pongBurst = h.posted.filter((m) => m.type === "VERDOK_API_PONG").at(-1);
  assert.equal(pongBurst.inFlightTakeDetailCount, 0);
  assert.equal(pongBurst.detailNavGraceUntil, fakeNow + 12000, "Sibling 409 must not erase 200 OK navigation grace");

  // 4) Real /filter XHR tracks inFlightFilterCount and never leaks on abort
  const filterXhr = new h.sandbox.XMLHttpRequest();
  filterXhr.open("POST", "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/verifikator/filter");
  filterXhr.send(JSON.stringify({ byJenisFormasiId: "1" }));
  h.sendContent({ type: "VERDOK_API_PING" });
  assert.equal(h.posted.filter((m) => m.type === "VERDOK_API_PONG").at(-1).inFlightFilterCount, 1);

  filterXhr.abort(); // fires both abort & loadend -> single-shot guard keeps count at 0
  h.sendContent({ type: "VERDOK_API_PING" });
  assert.equal(h.posted.filter((m) => m.type === "VERDOK_API_PONG").at(-1).inFlightFilterCount, 0);
});

test("api_hook.js cancels only the matching pre-lock requestId on VERDOK_API_PRELOCK_CANCEL", async () => {
  let aborted = false;
  const h = createApiHookHarness({
    fetchImpl: async (url, init) =>
      new Promise((_, reject) => {
        init?.signal?.addEventListener("abort", () => {
          aborted = true;
          reject(new Error("aborted"));
        });
      }),
  });
  h.sandbox.localStorage.setItem("auth", JSON.stringify({ accessToken: "tok-1" }));
  h.sendContent({
    type: "VERDOK_API_PRELOCK_RUN",
    requestId: "req-slow-1",
    filterReq: {
      url: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/verifikator/filter",
      bodyText: JSON.stringify({ byJenisFormasiId: "1" }),
      contentType: "application/json",
    },
    apiBase: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi",
  });

  // Wrong requestId must NOT abort req-slow-1
  h.sendContent({ type: "VERDOK_API_PRELOCK_CANCEL", requestId: "req-other" });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(aborted, false);

  // Matching requestId MUST abort req-slow-1
  h.sendContent({ type: "VERDOK_API_PRELOCK_CANCEL", requestId: "req-slow-1" });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(aborted, true);
});

test("content.js retries pre-locked winner card past 28.7s TTL gap and exposes takeDetailPending/filterPending", async () => {
  const timers = [];
  let nextTimerId = 1;
  let fakeNow = 1000000;
  let cardsNow = [];
  let clickedWinner = false;
  let msgHandler = null;
  const winListeners = [];
  const posted = [];

  let buttonsNow = [];
  const winnerBtn = {
    innerText: "VERIFIKASI",
    offsetParent: {},
    disabled: false,
    parentElement: null,
    getAttribute: () => "",
    click: () => { clickedWinner = true; },
  };
  const winnerCard = {
    offsetParent: {},
    parentElement: null,
    innerText: "NIK 3171010101000099\nNomor Registrasi REG-99\nPENGADMINISTRASI PERKANTORAN\nUMUM",
    dataset: { verdokIsUmum: "1" },
    classList: { contains: () => false },
    querySelectorAll: (sel) => (sel.includes("button") ? [winnerBtn] : []),
    querySelector: () => null,
  };
  winnerBtn.parentElement = winnerCard;

  const sandbox = {
    console,
    URL,
    Date: class extends Date { static now() { return fakeNow; } },
    Math,
    JSON,
    Promise,
    Set,
    Map,
    WeakMap,
    setTimeout: (fn, ms) => {
      const id = nextTimerId++;
      timers.push({ id, fn, at: fakeNow + (Number(ms) || 0) });
      return id;
    },
    clearTimeout: (id) => {
      const idx = timers.findIndex((t) => t.id === id);
      if (idx >= 0) timers.splice(idx, 1);
    },
    MutationObserver: class { observe() {} disconnect() {} },
    chrome: {
      runtime: {
        onMessage: { addListener: (fn) => { msgHandler = fn; } },
        sendMessage: () => Promise.resolve({}),
      },
      storage: { local: { get: (_, cb) => cb?.({}), set: () => {}, remove: () => {} } },
    },
    document: {
      readyState: "complete",
      body: { innerText: "", querySelectorAll: () => [], querySelector: () => null },
      getElementById: () => null,
      querySelectorAll: (sel) => (sel.includes("button") ? buttonsNow : []),
      querySelector: () => null,
      addEventListener: () => {},
      createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, setAttribute() {}, addEventListener() {} }),
      documentElement: { appendChild() {} },
    },
    window: null,
  };
  sandbox.window = {
    location: { href: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026" },
    addEventListener: (t, fn) => { if (t === "message") winListeners.push(fn); },
    postMessage: (m) => posted.push(m),
    getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }),
    innerWidth: 1280,
    innerHeight: 800,
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  };
  sandbox.self = sandbox.window;
  vm.createContext(sandbox);
  vm.runInContext(contentSrc, sandbox);

  const fireFromHook = (data) => {
    for (const fn of winListeners) fn({ source: sandbox.window, data: { source: "verdok-api-hook", ...data } });
  };
  const dispatch = (msg) => new Promise((resolve) => msgHandler(msg, {}, resolve));

  // Verify in-flight signals propagate via GET_SSCASN_PAGE_STATE
  fireFromHook({ type: "VERDOK_API_TAKE_DETAIL_STATE", inFlightTakeDetailCount: 1, lastTakeDetailStartAt: fakeNow, inFlightFilterCount: 1, lastFilterStartAt: fakeNow });
  const stPending = await dispatch({ type: "GET_SSCASN_PAGE_STATE", mode: "slta" });
  assert.equal(stPending.state.takeDetailPending, true);
  assert.equal(stPending.state.takeDetailInFlight, true);
  assert.equal(stPending.state.filterPending, true);
  assert.equal(stPending.state.refreshPending, true);

  // Clear in-flight state
  fireFromHook({ type: "VERDOK_API_TAKE_DETAIL_STATE", inFlightTakeDetailCount: 0, detailNavGraceUntil: 0, active: false, status: 409, ok: false });
  fireFromHook({ type: "VERDOK_API_FILTER_STATE", inFlightFilterCount: 0, active: false, status: 200, ok: true });

  // Win pre-locked applicant with empty DOM for 35 seconds (past the old 28.7s cap!)
  fireFromHook({
    type: "VERDOK_API_LOCK_WON",
    id: "win-99",
    nik: "3171010101000099",
    noRegister: "REG-99",
    viaDirectLoop: true,
    preLocked: true,
  });

  // Advance virtual clock in steps up to +35s while cards are still empty
  while (fakeNow < 1035000) {
    timers.sort((a, b) => a.at - b.at);
    const next = timers[0];
    if (!next || next.at > 1035000) break;
    timers.shift();
    fakeNow = next.at;
    next.fn();
  }
  assert.equal(clickedWinner, false, "Card not rendered yet at +35s");

  // Card finally mounts at +35s -> retry loop MUST still be alive and click VERIFIKASI!
  buttonsNow = [winnerBtn];
  while (fakeNow < 1036000 && !clickedWinner) {
    timers.sort((a, b) => a.at - b.at);
    const next = timers.shift();
    if (!next) break;
    fakeNow = next.at;
    next.fn();
  }
  assert.equal(clickedWinner, true, "Retry loop must stay alive at +35s and click winner card");

  // Verify PRELOCK_ONE_SLTA_APPLICANT timeout emits VERDOK_API_PRELOCK_CANCEL with matching requestId
  let timeoutRes = null;
  const relayPromise = dispatch({ type: "PRELOCK_ONE_SLTA_APPLICANT", timeoutMs: 4000 }).then((r) => { timeoutRes = r; });
  fakeNow += 4005;
  while (timers.length > 0) {
    timers.sort((a, b) => a.at - b.at);
    const next = timers[0];
    if (next.at > fakeNow) break;
    timers.shift();
    next.fn();
  }
  await relayPromise;
  assert.equal(timeoutRes?.code, "timeout");
  const cancelMsg = posted.find((m) => m.type === "VERDOK_API_PRELOCK_CANCEL" && m.requestId);
  assert.ok(cancelMsg, "Timeout must send VERDOK_API_PRELOCK_CANCEL with requestId");
});

test("sidepanel.js reconcilePreLockTabs never closes a tab already on /detail (detailReady=false) past timeout", () => {
  // Structural verification matching exact guard order in reconcilePreLockTabs
  const fnStart = sidepanelSrc.indexOf("async function reconcilePreLockTabs()");
  assert.ok(fnStart >= 0, "reconcilePreLockTabs must exist");
  const nextFn = sidepanelSrc.indexOf("\n  function ", fnStart + 10);
  const nextAsyncFn = sidepanelSrc.indexOf("\n  async function ", fnStart + 10);
  const fnEnd = Math.min(nextFn > 0 ? nextFn : sidepanelSrc.length, nextAsyncFn > 0 ? nextAsyncFn : sidepanelSrc.length);
  const fnBody = sidepanelSrc.slice(fnStart, fnEnd);
  const detailCheckIdx = fnBody.indexOf('if (st.pageType === "detail")');
  const listTimeoutIdx = fnBody.indexOf("if (ageMs > effectiveTimeoutMs)");
  assert.ok(detailCheckIdx > 0 && listTimeoutIdx > 0, "Both detail check and effectiveTimeoutMs check must exist");
  assert.ok(detailCheckIdx < listTimeoutIdx, "reconcilePreLockTabs MUST check pageType === 'detail' BEFORE timeout eviction");
  assert.match(fnBody, /const networkBusy = Boolean\(st\.apiDirectBusy \|\| st\.takeDetailPending \|\| st\.filterPending\)/);
  assert.match(sidepanelSrc, /if \(st\.takeDetailPending\)/);
  assert.match(sidepanelSrc, /if \(st\.filterPending\)/);
  assert.match(sidepanelSrc, /const PRELOCK_TAB_TIMEOUT_MS = 90000;/);
});
