import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const apiHookCode = fs.readFileSync(path.join(__dirname, "api_hook.js"), "utf8");
const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "manifest.json"), "utf8"));
const sidepanelHtml = fs.readFileSync(path.join(__dirname, "sidepanel.html"), "utf8");

function createApiHookHarness({
  href = "https://verifikasi-sscasn.bkn.go.id/portal/verification/Verifikator/evt-2026",
  fetchImpl = async () => ({ ok: false, status: 400, text: async () => JSON.stringify({ message: "locked" }) }),
} = {}) {
  const messageListeners = [];
  const postedMessages = [];
  const fetchCalls = [];

  class FakeXHR {
    constructor() {
      this._listeners = {};
      this.readyState = 0;
      this.status = 0;
      this.statusText = "";
      this.responseText = "";
      this.response = "";
      this.responseType = "";
      this.responseURL = "";
      this._sent = false;
      this._sentBody = null;
      this._headers = {};
    }
    open(method, url) {
      this._method = method;
      this._url = url;
    }
    setRequestHeader(k, v) {
      this._headers[k] = v;
    }
    addEventListener(type, fn) {
      if (!this._listeners[type]) this._listeners[type] = [];
      this._listeners[type].push(fn);
    }
    dispatchEvent(ev) {
      const fns = this._listeners[ev.type] || [];
      for (const fn of fns) fn.call(this, ev);
    }
    send(body) {
      this._sent = true;
      this._sentBody = body;
    }
  }

  const win = {
    location: { href },
    localStorage: {
      getItem: () => null,
    },
    XMLHttpRequest: FakeXHR,
    Event: class Event {
      constructor(type) { this.type = type; }
    },
    ProgressEvent: class ProgressEvent {
      constructor(type, init = {}) { this.type = type; Object.assign(this, init); }
    },
    fetch: async (url, init) => {
      fetchCalls.push({ url, init });
      return fetchImpl(url, init);
    },
    addEventListener(type, fn) {
      if (type === "message") messageListeners.push(fn);
    },
    postMessage(data) {
      postedMessages.push(data);
    },
    setTimeout,
    clearTimeout,
  };
  win.window = win;

  const ctx = vm.createContext({
    window: win,
    localStorage: win.localStorage,
    XMLHttpRequest: FakeXHR,
    Event: win.Event,
    ProgressEvent: win.ProgressEvent,
    AbortController,
    setTimeout,
    clearTimeout,
    Date,
    Math,
    JSON,
    Set,
    Array,
    Object,
    String,
    Boolean,
    Number,
    RegExp,
    Promise,
    encodeURIComponent,
  });

  vm.runInContext(apiHookCode, ctx);

  function sendContentMsg(data) {
    for (const fn of messageListeners) {
      fn({ source: win, data: { source: "verdok-content", ...data } });
    }
  }

  function simulateFilterResponse(reqBody, resArray, authHeader = "Bearer fake-jwt-token") {
    const xhr = new FakeXHR();
    xhr.open("POST", "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/verifikator/filter");
    xhr.setRequestHeader("Authorization", authHeader);
    xhr.send(JSON.stringify(reqBody));
    xhr.status = 200;
    xhr.responseText = JSON.stringify(resArray);
    xhr.response = xhr.responseText;
    xhr.dispatchEvent(new win.Event("loadend"));
    return xhr;
  }

  return { win, FakeXHR, postedMessages, fetchCalls, sendContentMsg, simulateFilterResponse };
}

test("manifest.json registers api_hook.js in MAIN world at document_start and sidepanel.html exposes opt-in controls", () => {
  const mainScript = manifest.content_scripts.find((c) => Array.isArray(c.js) && c.js.includes("api_hook.js"));
  assert.ok(mainScript, "api_hook.js must be declared in manifest.json content_scripts");
  assert.equal(mainScript.world, "MAIN");
  assert.equal(mainScript.run_at, "document_start");

  assert.match(sidepanelHtml, /id="chkAutoApiDirect"/);
  assert.match(sidepanelHtml, /id="chkAutoRapidBurst"/);
  assert.match(sidepanelHtml, /id="inAutoPickOrder"/);
  assert.match(sidepanelHtml, /id="inAutoGenderFilter"/);
  assert.match(sidepanelHtml, /value="auto"[^>]*selected/);
  assert.doesNotMatch(sidepanelHtml, /id="chkAutoApiDirect"[^>]*\bchecked\b/);
  assert.doesNotMatch(sidepanelHtml, /id="chkAutoRapidBurst"[^>]*\bchecked\b/);
});

test("api_hook.js blocks auto-lock when filter request is NOT Formasi UMUM (byJenisFormasiId !== '1')", async () => {
  const h = createApiHookHarness();
  h.sendContentMsg({
    type: "VERDOK_API_SYNC_CONFIG",
    config: { enabled: true, mode: "slta", pickOrder: "top", allowAutoRefresh: true },
  });

  // byJenisFormasiId = "2" (Formasi Khusus) or omitted must NEVER trigger take-detail
  h.simulateFilterResponse(
    { byJabatanId: "abc", byJenisFormasiId: "2" },
    [{ id: "id-1", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "1001", pendaftarId: { nik: "1111111111111111", nama: "TEST" } }]
  );
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(h.fetchCalls.length, 0, "Must never call take-detail for non-UMUM filter");
});

test("api_hook.js skips locked card 1, wins card 2 (200 OK), stops without calling card 3, and replays cached 200 XHR to Angular", async () => {
  const detailPayload = JSON.stringify({ pendaftaran: { id: "id-2", noRegister: "1002" }, persyaratanDokumen: [] });
  const h = createApiHookHarness({
    fetchImpl: async (url) => {
      if (url.includes("/take-detail/id-1")) {
        return { ok: false, status: 400, text: async () => JSON.stringify({ message: "Pendaftar ini sedang diverifikasi oleh verifikator lain, WIBI" }) };
      }
      if (url.includes("/take-detail/id-2")) {
        return { ok: true, status: 200, text: async () => detailPayload };
      }
      throw new Error("Should not call card 3 after winning card 2!");
    },
  });

  h.sendContentMsg({
    type: "VERDOK_API_SYNC_CONFIG",
    config: { enabled: true, mode: "slta", pickOrder: "top", allowAutoRefresh: true },
  });

  h.simulateFilterResponse(
    { byJabatanId: "abc", byJenisFormasiId: "1" },
    [
      { id: "id-1", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "1001", pendaftarId: { nik: "1111111111111111", nama: "ONE" } },
      { id: "id-2", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "1002", pendaftarId: { nik: "2222222222222222", nama: "TWO" } },
      { id: "id-3", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "1003", pendaftarId: { nik: "3333333333333333", nama: "THREE" } },
    ]
  );

  await new Promise((r) => setTimeout(r, 80));
  assert.equal(h.fetchCalls.length, 2, "Must stop immediately after winning card 2 (zero double-lock)");
  const winMsg = h.postedMessages.find((m) => m.type === "VERDOK_API_LOCK_WON");
  assert.ok(winMsg, "Must emit VERDOK_API_LOCK_WON");
  assert.equal(winMsg.id, "id-2");
  assert.equal(winMsg.nik, "2222222222222222");

  // Simulate Angular HttpClient clicking the winner card -> XHR GET /take-detail/id-2
  const ngXhr = new h.FakeXHR();
  ngXhr.responseType = "text";
  let loadFired = false;
  ngXhr.addEventListener("load", () => { loadFired = true; });
  ngXhr.open("GET", "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/take-detail/id-2");
  ngXhr.send();

  assert.equal(ngXhr._sent, false, "Cached XHR must NOT send duplicate network request to BKN");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(loadFired, true, "Replayed XHR must fire load event for Angular HttpClient");
  assert.equal(ngXhr.status, 200);
  assert.equal(ngXhr.responseText, detailPayload);
});

test("api_hook.js respects bottom pickOrder and aborts auto-refresh on HTTP 429 rate-limit", async () => {
  const attempted = [];
  const h = createApiHookHarness({
    fetchImpl: async (url) => {
      attempted.push(url);
      return { ok: false, status: 429, text: async () => JSON.stringify({ message: "Too Many Requests" }) };
    },
  });

  h.sendContentMsg({
    type: "VERDOK_API_SYNC_CONFIG",
    config: { enabled: true, mode: "slta", pickOrder: "bottom", allowAutoRefresh: true },
  });

  h.simulateFilterResponse(
    { byJabatanId: "abc", byJenisFormasiId: "1" },
    [
      { id: "id-1", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "1001", pendaftarId: { nik: "1111111111111111", nama: "ONE" } },
      { id: "id-2", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "1002", pendaftarId: { nik: "2222222222222222", nama: "TWO" } },
    ]
  );

  await new Promise((r) => setTimeout(r, 60));
  assert.equal(attempted.length, 1, "Must abort batch immediately on HTTP 429");
  assert.match(attempted[0], /\/take-detail\/id-2$/, "bottom pickOrder must try last item first");
  const failMsg = h.postedMessages.find((m) => m.type === "VERDOK_API_ALL_FAILED");
  assert.ok(failMsg, "Must emit VERDOK_API_ALL_FAILED");
  assert.equal(failMsg.allowAutoRefresh, false, "Must disable auto-refresh on HTTP 429/401/403");
});

test("api_hook.js runs Direct API Loop without DOM refresh, uses 0ms step delay, and supports carrier XHR replay", async () => {
  const detailPayload = JSON.stringify({ pendaftaran: { id: "id-new", noRegister: "2001" }, persyaratanDokumen: [] });
  let filterFetchCount = 0;

  const h = createApiHookHarness({
    fetchImpl: async (url, init) => {
      if (url.includes("/verifikator/filter")) {
        filterFetchCount += 1;
        assert.equal(init.method, "POST");
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify([
              { id: "id-new", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "2001", pendaftarId: { nik: "9999999999999999", nama: "NEW" } },
            ]),
        };
      }
      if (url.includes("/take-detail/id-1")) {
        return { ok: false, status: 400, text: async () => JSON.stringify({ message: "Pendaftar ini sedang diverifikasi oleh verifikator lain, FRANSISKUS" }) };
      }
      if (url.includes("/take-detail/id-new")) {
        return { ok: true, status: 200, text: async () => detailPayload };
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    },
  });

  h.sendContentMsg({
    type: "VERDOK_API_SYNC_CONFIG",
    config: { enabled: true, mode: "slta", pickOrder: "top", allowAutoRefresh: true, pollDelayMs: 5, maxSweeps: 3 },
  });

  h.simulateFilterResponse(
    { byJabatanId: "abc", byJenisFormasiId: "1" },
    [{ id: "id-1", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "1001", pendaftarId: { nik: "1111111111111111", nama: "OLD" } }]
  );

  await new Promise((r) => setTimeout(r, 60));
  assert.equal(filterFetchCount, 1, "Must re-fetch POST /verifikator/filter directly without DOM refresh");
  const retryMsg = h.postedMessages.find((m) => m.type === "VERDOK_API_SWEEP_RETRY");
  assert.ok(retryMsg, "Must emit VERDOK_API_SWEEP_RETRY before sweep 2");
  assert.equal(retryMsg.sweep, 2);

  const winMsg = h.postedMessages.find((m) => m.type === "VERDOK_API_LOCK_WON");
  assert.ok(winMsg, "Must emit VERDOK_API_LOCK_WON on sweep 2");
  assert.equal(winMsg.id, "id-new");
  assert.equal(winMsg.viaDirectLoop, true);
  assert.equal(winMsg.sweep, 2);

  // Carrier click: Angular clicks an old rendered card (id-1), api_hook intercepts BEFORE origSend and replays id-new's 200 payload
  const carrierXhr = new h.FakeXHR();
  carrierXhr.responseType = "text";
  let loadFired = false;
  carrierXhr.addEventListener("load", () => { loadFired = true; });
  carrierXhr.open("GET", "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/take-detail/id-1");
  carrierXhr.send();

  assert.equal(carrierXhr._sent, false, "Carrier XHR must never reach BKN server");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(loadFired, true);
  assert.equal(carrierXhr.status, 200);
  assert.equal(carrierXhr.responseText, detailPayload);
});

test("api_hook.js uses 0ms step delay, 60ms poll delay, 3s empty gender cooldown, and emits VERDOK_API_NEED_FILTER_CAPTURE when loop starts before any filter XHR", () => {
  assert.match(apiHookCode, /const\s+API_STEP_DELAY_MS\s*=\s*0\s*;/);
  assert.match(apiHookCode, /const\s+DEFAULT_API_POLL_DELAY_MS\s*=\s*60\s*;/);
  assert.match(apiHookCode, /const\s+EMPTY_GENDER_COOLDOWN_MS\s*=\s*3000\s*;/);

  const h = createApiHookHarness();
  h.sendContentMsg({
    type: "VERDOK_API_SYNC_CONFIG",
    config: { enabled: true, mode: "slta", pickOrder: "random", allowAutoRefresh: true },
  });
  h.sendContentMsg({ type: "VERDOK_API_START_LOOP" });

  const needCapture = h.postedMessages.find((m) => m.type === "VERDOK_API_NEED_FILTER_CAPTURE");
  assert.ok(needCapture, "Must request 1x filter capture when no UMUM filter request has been observed yet");
});

test("api_hook.js preserves active wonLockCache and replays [winningItem] on Refresh from empty DOM", async () => {
  const detailPayload = JSON.stringify({ pendaftaran: { id: "id-win", noRegister: "3001" }, persyaratanDokumen: [] });
  const winItem = { id: "id-win", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "3001", pendaftarId: { nik: "7777777777777777", nama: "WIN" } };
  const h = createApiHookHarness({
    fetchImpl: async (url) => {
      if (url.includes("/take-detail/id-win")) {
        return { ok: true, status: 200, text: async () => detailPayload };
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    },
  });

  h.sendContentMsg({
    type: "VERDOK_API_SYNC_CONFIG",
    config: { enabled: true, mode: "slta", pickOrder: "top", allowAutoRefresh: true },
  });
  h.simulateFilterResponse({ byJabatanId: "abc", byJenisFormasiId: "1" }, [winItem]);
  await new Promise((r) => setTimeout(r, 40));

  // If Angular sends POST /verifikator/filter while wonLockCache is active (e.g., empty-DOM Refresh),
  // api_hook replays [winningItem] at 0ms without hitting network or wiping wonLockCache.
  const refreshXhr = new h.FakeXHR();
  refreshXhr.responseType = "text";
  refreshXhr.open("POST", "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/verifikator/filter");
  refreshXhr.send(JSON.stringify({ byJabatanId: "abc", byJenisFormasiId: "1" }));
  assert.equal(refreshXhr._sent, false, "Refresh XHR during active win must be replayed locally");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(refreshXhr.status, 200);
  assert.deepEqual(JSON.parse(refreshXhr.responseText), [winItem]);

  // And wonLockCache is STILL intact for the subsequent GET /take-detail/id-win!
  const tdXhr = new h.FakeXHR();
  tdXhr.responseType = "text";
  tdXhr.open("GET", "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/take-detail/id-win");
  tdXhr.send();
  assert.equal(tdXhr._sent, false, "wonLockCache must survive filter replay");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(tdXhr.status, 200);
  assert.equal(tdXhr.responseText, detailPayload);
});

test("api_hook.js emits VERDOK_API_CARD_LOCKED with verifier name and responds to VERDOK_API_PING", async () => {
  const h = createApiHookHarness({
    fetchImpl: async () => ({
      ok: false,
      status: 400,
      text: async () =>
        JSON.stringify({
          message: "Pendaftar ini sedang diverifikasi oleh verifikator lain, FRANSISKUS KARBIYA ANOT PUTRA",
        }),
    }),
  });

  h.sendContentMsg({ type: "VERDOK_API_PING" });
  assert.ok(h.postedMessages.find((m) => m.type === "VERDOK_API_PONG"), "Must respond to VERDOK_API_PING");

  h.sendContentMsg({
    type: "VERDOK_API_SYNC_CONFIG",
    config: { enabled: true, mode: "slta", pickOrder: "top", allowAutoRefresh: false },
  });
  h.simulateFilterResponse(
    { byJabatanId: "abc", byJenisFormasiId: "1" },
    [{ id: "id-9", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "9001", pendaftarId: { nik: "9999999999999999", nama: "LOCKED" } }]
  );
  await new Promise((r) => setTimeout(r, 40));

  const lockEv = h.postedMessages.find((m) => m.type === "VERDOK_API_CARD_LOCKED");
  assert.ok(lockEv, "Must emit VERDOK_API_CARD_LOCKED when take-detail returns locker name");
  assert.equal(lockEv.nik, "9999999999999999");
  assert.equal(lockEv.lockedBy, "FRANSISKUS KARBIYA ANOT PUTRA");
});

test("api_hook.js runs isolated VERDOK_API_PRELOCK_RUN from a /detail tab without disturbing relay state", async () => {
  const detailPayload = JSON.stringify({ pendaftaran: { id: "id-pre-2", noRegister: "5002" }, persyaratanDokumen: [] });
  const h = createApiHookHarness({
    href: "https://verifikasi-sscasn.bkn.go.id/portal/verification/Verifikator/evt-2026/detail",
    fetchImpl: async (url, init) => {
      if (url.includes("/verifikator/filter")) {
        assert.equal(init.method, "POST");
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              status: "OK",
              data: [
                { id: "id-pre-1", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "5001", pendaftarId: { nik: "1111111111111111", nama: "EXCLUDED" } },
                { id: "id-pre-2", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "5002", pendaftarId: { nik: "2222222222222222", nama: "WINNER" } },
              ],
            }),
        };
      }
      if (url.includes("/take-detail/id-pre-2")) {
        return { ok: true, status: 200, text: async () => detailPayload };
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    },
  });
  h.win.localStorage.getItem = (k) => (k === "auth_session" ? JSON.stringify({ accessToken: "relay-jwt" }) : null);
  Object.defineProperty(h.win.localStorage, "auth_session", { value: "1", enumerable: true });

  h.sendContentMsg({
    type: "VERDOK_API_PRELOCK_RUN",
    requestId: "req-1",
    filterReq: {
      url: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/verifikator/filter",
      bodyText: JSON.stringify({ byJabatanId: "slta-uuid", byJenisFormasiId: "1" }),
      contentType: "application/json",
    },
    apiBase: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi",
    mode: "slta",
    pickOrder: "top",
    excludeNiks: ["1111111111111111"],
    excludeRegs: [],
    maxSweeps: 2,
    pollDelayMs: 5,
  });

  await new Promise((r) => setTimeout(r, 60));
  const res = h.postedMessages.find((m) => m.type === "VERDOK_API_PRELOCK_RESULT" && m.requestId === "req-1");
  assert.ok(res, "Must emit VERDOK_API_PRELOCK_RESULT");
  assert.equal(res.ok, true);
  assert.equal(res.id, "id-pre-2");
  assert.equal(res.nik, "2222222222222222");
  assert.equal(res.responseText, detailPayload);
  assert.deepEqual(JSON.parse(res.filterResponseTemplate), { status: "OK", data: [] });
});

test("api_hook.js installs pre-lock payload on new tab, replays wrapped single-item filter & 200 take-detail at 0ms, and deduplicates handoffId", async () => {
  const detailPayload = JSON.stringify({ pendaftaran: { id: "id-win-99", noRegister: "9900" }, persyaratanDokumen: [] });
  const winItem = { id: "id-win-99", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "9900", pendaftarId: { nik: "8888888888888888", nama: "PRELOCKED" } };
  const h = createApiHookHarness();

  const payload = {
    handoffId: "handoff-42",
    id: "id-win-99",
    nik: "8888888888888888",
    noRegister: "9900",
    nama: "PRELOCKED",
    winningItem: winItem,
    responseText: detailPayload,
    filterResponseTemplate: JSON.stringify({ status: "OK", data: [] }),
    ttlMs: 45000,
  };

  h.sendContentMsg({ type: "VERDOK_API_INSTALL_PRELOCK", payload });
  const winMsg = h.postedMessages.find((m) => m.type === "VERDOK_API_LOCK_WON" && m.preLocked === true);
  assert.ok(winMsg, "Must emit VERDOK_API_LOCK_WON with preLocked=true");

  // Ping exposes wonLockTarget for content.js startup recovery
  h.sendContentMsg({ type: "VERDOK_API_PING" });
  const pong = h.postedMessages.find((m) => m.type === "VERDOK_API_PONG");
  assert.equal(pong?.hasWonLock, true);
  assert.equal(pong?.wonLockTarget?.id, "id-win-99");
  assert.equal(pong?.wonLockTarget?.preLocked, true);

  // Angular's initial unfiltered POST /verifikator/filter is intercepted at 0ms and wrapped using filterResponseTemplate
  const initFilterXhr = new h.FakeXHR();
  initFilterXhr.responseType = "text";
  initFilterXhr.open("POST", "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/verifikator/filter");
  initFilterXhr.send(JSON.stringify({ byJabatanId: "", byJenisFormasiId: "" }));
  assert.equal(initFilterXhr._sent, false, "Initial POST /filter on pre-locked tab must not hit BKN server");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(initFilterXhr.status, 200);
  assert.deepEqual(JSON.parse(initFilterXhr.responseText), { status: "OK", data: [winItem] });

  // Clicking VERIFIKASI replays 200 take-detail at 0ms
  const tdXhr = new h.FakeXHR();
  tdXhr.responseType = "text";
  tdXhr.open("GET", "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/take-detail/id-win-99");
  tdXhr.send();
  assert.equal(tdXhr._sent, false, "take-detail on pre-locked tab must replay from cache");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(tdXhr.status, 200);
  assert.equal(tdXhr.responseText, detailPayload);

  // Re-sending same handoffId after consumption must NOT re-arm wonLockCache
  h.sendContentMsg({ type: "VERDOK_API_INSTALL_PRELOCK", payload });
  const pong2 = h.postedMessages.filter((m) => m.type === "VERDOK_API_PONG");
  h.sendContentMsg({ type: "VERDOK_API_PING" });
  const lastPong = h.postedMessages.filter((m) => m.type === "VERDOK_API_PONG").at(-1);
  assert.equal(pong2.length, 1);
  assert.equal(lastPong?.hasWonLock, false, "Consumed handoffId must never re-arm");
});

test("api_hook.js auto-rotates byJenisKelamin ('' -> '1' -> '2') when all cards in sweep 1 are locked", async () => {
  const detailPayload = JSON.stringify({ pendaftaran: { id: "id-f1", noRegister: "6002" }, persyaratanDokumen: [] });
  const seenFilterBodies = [];

  const h = createApiHookHarness({
    fetchImpl: async (url, init) => {
      if (url.includes("/verifikator/filter")) {
        const parsed = JSON.parse(init.body);
        seenFilterBodies.push(parsed);
        if (parsed.byJenisKelamin === "1") {
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify([
                { id: "id-m1", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "6001", pendaftarId: { nik: "1807111808060002", nama: "MALE" } },
              ]),
          };
        }
        if (parsed.byJenisKelamin === "2") {
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify([
                { id: "id-f1", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "6002", pendaftarId: { nik: "7171084202070007", nama: "FEMALE" } },
              ]),
          };
        }
      }
      if (url.includes("/take-detail/id-f1")) {
        return { ok: true, status: 200, text: async () => detailPayload };
      }
      return {
        ok: false,
        status: 400,
        text: async () => JSON.stringify({ message: "Pendaftar ini sedang diverifikasi oleh verifikator lain, NOVITA RUMAPEA" }),
      };
    },
  });

  h.sendContentMsg({
    type: "VERDOK_API_SYNC_CONFIG",
    config: { enabled: true, mode: "slta", pickOrder: "top", genderFilter: "auto", allowAutoRefresh: true, pollDelayMs: 5, maxSweeps: 5 },
  });

  h.simulateFilterResponse(
    { byJabatanId: "abc", byJenisFormasiId: "1" },
    [{ id: "id-base", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "6000", pendaftarId: { nik: "3216026110010006", nama: "BASE" } }]
  );

  await new Promise((r) => setTimeout(r, 80));
  assert.equal(seenFilterBodies.length, 2, "Must rotate to Laki-laki ('1') then Perempuan ('2')");
  assert.equal(seenFilterBodies[0].byJenisKelamin, "1");
  assert.equal(seenFilterBodies[1].byJenisKelamin, "2");
  assert.equal(seenFilterBodies[0].byJenisFormasiId, "1");
  assert.equal(seenFilterBodies[1].byJenisFormasiId, "1");

  const winMsg = h.postedMessages.find((m) => m.type === "VERDOK_API_LOCK_WON");
  assert.ok(winMsg, "Must win lock on rotated Perempuan slice");
  assert.equal(winMsg.id, "id-f1");
  assert.equal(winMsg.genderSlice, "2");
});

test("api_hook.js skips empty gender slice during auto-rotation and wins on the next gender", async () => {
  const detailPayload = JSON.stringify({ pendaftaran: { id: "id-f2", noRegister: "6102" }, persyaratanDokumen: [] });
  const seenGenders = [];

  const h = createApiHookHarness({
    fetchImpl: async (url, init) => {
      if (url.includes("/verifikator/filter")) {
        const parsed = JSON.parse(init.body);
        seenGenders.push(parsed.byJenisKelamin || "");
        if (parsed.byJenisKelamin === "1") {
          return { ok: true, status: 200, text: async () => "[]" };
        }
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify([
              { id: "id-f2", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "6102", pendaftarId: { nik: "7371135005050001", nama: "ATIKA" } },
            ]),
        };
      }
      if (url.includes("/take-detail/id-f2")) {
        return { ok: true, status: 200, text: async () => detailPayload };
      }
      return {
        ok: false,
        status: 400,
        text: async () => JSON.stringify({ message: "Pendaftar ini sedang diverifikasi oleh verifikator lain, WIDIARTO" }),
      };
    },
  });

  h.sendContentMsg({
    type: "VERDOK_API_SYNC_CONFIG",
    config: { enabled: true, mode: "slta", pickOrder: "top", genderFilter: "auto", allowAutoRefresh: true, pollDelayMs: 5, maxSweeps: 5 },
  });

  h.simulateFilterResponse(
    { byJabatanId: "abc", byJenisFormasiId: "1" },
    [{ id: "id-b1", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "6101", pendaftarId: { nik: "6472046410990001", nama: "HELMINA" } }]
  );

  await new Promise((r) => setTimeout(r, 80));
  assert.deepEqual(seenGenders, ["1", "2"]);
  const winMsg = h.postedMessages.find((m) => m.type === "VERDOK_API_LOCK_WON");
  assert.equal(winMsg?.id, "id-f2");
  assert.equal(winMsg?.genderSlice, "2");
});

test("api_hook.js respects explicit genderFilter ('1' filters initialList by NIK & forces payload; 'all' keeps payload untouched)", async () => {
  const detailPayload = JSON.stringify({ pendaftaran: { id: "id-m-win", noRegister: "6202" }, persyaratanDokumen: [] });
  const attemptedTakeDetails = [];
  const filterPayloads = [];

  const h = createApiHookHarness({
    fetchImpl: async (url, init) => {
      if (url.includes("/verifikator/filter")) {
        filterPayloads.push(JSON.parse(init.body));
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify([
              { id: "id-m-win", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "6202", pendaftarId: { nik: "1807111808060002", nama: "MALE WIN" } },
            ]),
        };
      }
      attemptedTakeDetails.push(url);
      if (url.includes("/take-detail/id-m-win")) {
        return { ok: true, status: 200, text: async () => detailPayload };
      }
      return {
        ok: false,
        status: 400,
        text: async () => JSON.stringify({ message: "Pendaftar ini sedang diverifikasi oleh verifikator lain, RAHMAT" }),
      };
    },
  });

  h.sendContentMsg({
    type: "VERDOK_API_SYNC_CONFIG",
    config: { enabled: true, mode: "slta", pickOrder: "top", genderFilter: "1", allowAutoRefresh: true, pollDelayMs: 5, maxSweeps: 3 },
  });

  // initialList has ONLY a female applicant (NIK day 42 > 40) -> must skip her and fetch byJenisKelamin="1" on sweep 2
  h.simulateFilterResponse(
    { byJabatanId: "abc", byJenisFormasiId: "1" },
    [{ id: "id-female-skip", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "6201", pendaftarId: { nik: "7171084202070007", nama: "NAYLA" } }]
  );

  await new Promise((r) => setTimeout(r, 80));
  assert.equal(attemptedTakeDetails.some((u) => u.includes("id-female-skip")), false, "Must skip female NIK when genderFilter='1'");
  assert.equal(filterPayloads.length, 1);
  assert.equal(filterPayloads[0].byJenisKelamin, "1");
  assert.equal(h.postedMessages.find((m) => m.type === "VERDOK_API_LOCK_WON")?.id, "id-m-win");

  // Also test genderFilter='all' leaves byJenisKelamin untouched (omitted)
  const allPayloads = [];
  const hAll = createApiHookHarness({
    fetchImpl: async (url, init) => {
      if (url.includes("/verifikator/filter")) {
        allPayloads.push(JSON.parse(init.body));
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify([
              { id: "id-any", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "6209", pendaftarId: { nik: "1807111808060002", nama: "ANY" } },
            ]),
        };
      }
      if (url.includes("/take-detail/id-any")) {
        return { ok: true, status: 200, text: async () => detailPayload };
      }
      return {
        ok: false,
        status: 400,
        text: async () => JSON.stringify({ message: "Pendaftar ini sedang diverifikasi oleh verifikator lain, RAHMAT" }),
      };
    },
  });
  hAll.sendContentMsg({
    type: "VERDOK_API_SYNC_CONFIG",
    config: { enabled: true, mode: "slta", pickOrder: "top", genderFilter: "all", allowAutoRefresh: true, pollDelayMs: 5, maxSweeps: 3 },
  });
  hAll.simulateFilterResponse(
    { byJabatanId: "abc", byJenisFormasiId: "1" },
    [{ id: "id-lock-1", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "6208", pendaftarId: { nik: "7171084202070007", nama: "LOCKED" } }]
  );
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(allPayloads.length, 1);
  assert.equal("byJenisKelamin" in allPayloads[0], false, "genderFilter='all' must not inject byJenisKelamin");
});

test("api_hook.js skips recently locked card IDs on subsequent sweeps so fresh cards are tried first without wasted HTTP calls", async () => {
  const detailPayload = JSON.stringify({ pendaftaran: { id: "id-fresh", noRegister: "7003" }, persyaratanDokumen: [] });
  const takeDetailCalls = [];

  const h = createApiHookHarness({
    fetchImpl: async (url) => {
      if (url.includes("/verifikator/filter")) {
        // Sweep 2 returns the SAME 2 locked cards plus 1 fresh card at the end
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify([
              { id: "id-lock-a", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "7001", pendaftarId: { nik: "1111111111111111", nama: "A" } },
              { id: "id-lock-b", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "7002", pendaftarId: { nik: "2222222222222222", nama: "B" } },
              { id: "id-fresh", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "7003", pendaftarId: { nik: "3333333333333333", nama: "FRESH" } },
            ]),
        };
      }
      takeDetailCalls.push(url);
      if (url.includes("/take-detail/id-fresh")) {
        return { ok: true, status: 200, text: async () => detailPayload };
      }
      return {
        ok: false,
        status: 400,
        text: async () => JSON.stringify({ message: "Pendaftar ini sedang diverifikasi oleh verifikator lain, NOVITA" }),
      };
    },
  });

  h.sendContentMsg({
    type: "VERDOK_API_SYNC_CONFIG",
    config: { enabled: true, mode: "slta", pickOrder: "top", genderFilter: "all", allowAutoRefresh: true, pollDelayMs: 5, maxSweeps: 3 },
  });

  h.simulateFilterResponse(
    { byJabatanId: "abc", byJenisFormasiId: "1" },
    [
      { id: "id-lock-a", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "7001", pendaftarId: { nik: "1111111111111111", nama: "A" } },
      { id: "id-lock-b", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "7002", pendaftarId: { nik: "2222222222222222", nama: "B" } },
    ]
  );

  await new Promise((r) => setTimeout(r, 80));
  assert.equal(takeDetailCalls.length, 3, "Must NOT re-try cooling locked cards on sweep 2 when a fresh card exists");
  assert.match(takeDetailCalls[0], /\/take-detail\/id-lock-a$/);
  assert.match(takeDetailCalls[1], /\/take-detail\/id-lock-b$/);
  assert.match(takeDetailCalls[2], /\/take-detail\/id-fresh$/);
  assert.equal(h.postedMessages.find((m) => m.type === "VERDOK_API_LOCK_WON")?.id, "id-fresh");
});

test("api_hook.js VERDOK_API_PRELOCK_RUN rotates byJenisKelamin and skips recently locked cards across sweeps", async () => {
  const detailPayload = JSON.stringify({ pendaftaran: { id: "id-pre-fresh", noRegister: "8002" }, persyaratanDokumen: [] });
  const prelockFilterGenders = [];
  const prelockTakeCalls = [];

  const h = createApiHookHarness({
    href: "https://verifikasi-sscasn.bkn.go.id/portal/verification/Verifikator/evt-2026/detail",
    fetchImpl: async (url, init) => {
      if (url.includes("/verifikator/filter")) {
        const parsed = JSON.parse(init.body);
        prelockFilterGenders.push(parsed.byJenisKelamin || "");
        if (!parsed.byJenisKelamin) {
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify([
                { id: "id-pre-locked", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "8001", pendaftarId: { nik: "1807111808060002", nama: "LOCKED" } },
              ]),
          };
        }
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify([
              { id: "id-pre-locked", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "8001", pendaftarId: { nik: "1807111808060002", nama: "LOCKED" } },
              { id: "id-pre-fresh", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "8002", pendaftarId: { nik: "1807111808060003", nama: "FRESH" } },
            ]),
        };
      }
      prelockTakeCalls.push(url);
      if (url.includes("/take-detail/id-pre-fresh")) {
        return { ok: true, status: 200, text: async () => detailPayload };
      }
      return {
        ok: false,
        status: 400,
        text: async () => JSON.stringify({ message: "Pendaftar ini sedang diverifikasi oleh verifikator lain, IQBHAL" }),
      };
    },
  });
  h.win.localStorage.getItem = (k) => (k === "auth_session" ? JSON.stringify({ accessToken: "relay-jwt" }) : null);
  Object.defineProperty(h.win.localStorage, "auth_session", { value: "1", enumerable: true });

  h.sendContentMsg({
    type: "VERDOK_API_PRELOCK_RUN",
    requestId: "req-rot-1",
    filterReq: {
      url: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/verifikator/filter",
      bodyText: JSON.stringify({ byJabatanId: "slta-uuid", byJenisFormasiId: "1" }),
      contentType: "application/json",
    },
    apiBase: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi",
    mode: "slta",
    pickOrder: "top",
    genderFilter: "auto",
    excludeNiks: [],
    excludeRegs: [],
    maxSweeps: 4,
    pollDelayMs: 5,
  });

  await new Promise((r) => setTimeout(r, 80));
  assert.deepEqual(prelockFilterGenders, ["", "1"], "Pre-lock must rotate from '' to '1' after sweep 1 fails");
  assert.equal(prelockTakeCalls.length, 2, "Pre-lock must skip cooling id-pre-locked on sweep 2");
  assert.match(prelockTakeCalls[1], /\/take-detail\/id-pre-fresh$/);
  const res = h.postedMessages.find((m) => m.type === "VERDOK_API_PRELOCK_RESULT" && m.requestId === "req-rot-1");
  assert.equal(res?.ok, true);
  assert.equal(res?.id, "id-pre-fresh");
  assert.equal(res?.genderSlice, "1");
});

test("api_hook.js never deadlocks batchRunning after early URL exit, hung fetch abort, or forceEnable/forceRestart", async () => {
  let hungAborted = false;
  let takeAttempt = 0;
  const h = createApiHookHarness({
    fetchImpl: async (url, init) => {
      if (url.includes("/verifikator/filter")) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify([
              { id: "id-recover-1", formasi: "PENGADMINISTRASI PERKANTORAN | Unit Utama", noRegister: "9001", pendaftarId: { nik: "1806042608050002", nama: "JAELANI" } },
            ]),
        };
      }
      takeAttempt += 1;
      if (takeAttempt === 1) {
        return await new Promise((resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            hungAborted = true;
            reject(new Error("aborted"));
          });
        });
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ pendaftaran: { id: "id-recover-1", noRegister: "9001" }, persyaratanDokumen: [] }),
      };
    },
  });

  h.sendContentMsg({
    type: "VERDOK_API_SYNC_CONFIG",
    config: {
      enabled: true,
      mode: "slta",
      pickOrder: "top",
      genderFilter: "all",
      pollDelayMs: 5,
      maxSweeps: 2,
      sharedFilterReq: {
        url: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/verifikator/filter",
        bodyText: JSON.stringify({ byStatus: "BELUM_VERIFIKASI", byJabatanId: "slta-uuid", byJenisFormasiId: "1" }),
        contentType: "application/json",
      },
    },
  });
  h.win.localStorage.getItem = (k) => (k === "auth_session" ? JSON.stringify({ accessToken: "jwt-tok" }) : null);
  Object.defineProperty(h.win.localStorage, "auth_session", { value: "1", enumerable: true });

  // 1) Start a batch whose first take-detail fetch hangs forever
  h.sendContentMsg({ type: "VERDOK_API_START_LOOP" });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(takeAttempt, 1, "First take-detail must be in flight");

  // 2) Cancel or forceRestart must abort the hung fetch and let the next loop win cleanly
  h.sendContentMsg({ type: "VERDOK_API_START_LOOP", forceRestart: true, forceEnable: true });
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(hungAborted, true, "Hung fetch must be aborted by AbortController on forceRestart");
  assert.equal(takeAttempt, 2, "Second batch must start cleanly after cancelling hung batch");
  const won = h.postedMessages.find((m) => m.type === "VERDOK_API_LOCK_WON");
  assert.equal(won?.id, "id-recover-1");

  // 3) Even if config.enabled is false, forceEnable: true on VERDOK_API_START_LOOP re-enables and starts cleanly
  h.sendContentMsg({ type: "VERDOK_API_SYNC_CONFIG", config: { enabled: false, mode: "slta" } });
  h.sendContentMsg({ type: "VERDOK_API_PING" });
  const pongAfterDisable = h.postedMessages.filter((m) => m.type === "VERDOK_API_PONG").at(-1);
  assert.equal(pongAfterDisable?.batchRunning, false, "batchRunning must be false after disable/cancel");
});

test("content.js detects missing api_hook after 600ms (without resetting ping timer) and cancels orphaned batchRunning on PONG", async () => {
  const contentSrc = fs.readFileSync(path.join(__dirname, "content.js"), "utf8");
  const posted = [];
  const winListeners = [];
  let msgHandler = null;
  let fakeNow = 100000;
  const origNow = Date.now;

  const makeEl = (tag, opts = {}) => ({
    tagName: tag.toUpperCase(),
    className: "",
    id: "",
    innerText: opts.innerText || "",
    textContent: opts.innerText || "",
    offsetParent: {},
    dataset: {},
    disabled: false,
    classList: { contains: () => false, add: () => {}, remove: () => {} },
    querySelector: () => null,
    querySelectorAll: () => [],
    getAttribute: () => "",
    closest: () => null,
    click: () => {},
  });

  const body = makeEl("body", {
    innerText:
      "Daftar Pelamar\nFilter Data: Status: BELUM_VERIFIKASI Jabatan: PENGADMINISTRASI PERKANTORAN Jenis Formasi: UMUM",
  });

  const sandbox = {
    console,
    Date: Object.assign(function (...a) { return new Date(...a); }, { now: () => fakeNow }),
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    MutationObserver: class { observe() {} disconnect() {} },
    window: null,
    document: {
      body,
      documentElement: body,
      readyState: "complete",
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: () => null,
      addEventListener: () => {},
      dispatchEvent: () => {},
    },
    chrome: {
      runtime: {
        onMessage: { addListener: (fn) => { msgHandler = fn; } },
        sendMessage: () => Promise.resolve({}),
      },
      storage: {
        local: {
          get: (_k, cb) => cb?.({}),
          set: () => {},
          remove: () => {},
        },
        onChanged: { addListener: () => {} },
      },
    },
  };
  sandbox.window = {
    location: { href: "https://verifikasi-sscasn.bkn.go.id/portal/verification/Verifikator/evt-2026" },
    addEventListener: (ev, fn) => { if (ev === "message") winListeners.push(fn); },
    postMessage: (data) => posted.push(data),
    document: sandbox.document,
  };
  sandbox.self = sandbox.window;
  sandbox.globalThis = sandbox;

  try {
    vm.runInNewContext(contentSrc, sandbox, { filename: "content.js" });
    const dispatch = (msg) =>
      new Promise((resolve) => {
        msgHandler(msg, {}, resolve);
      });

    // Simulate repeated polling every 260ms when NO api_hook responds (previously reset timer every 250ms!)
    const r1 = await dispatch({ type: "CLICK_TOP_SLTA_VERIFIKASI", apiDirect: true });
    assert.equal(r1.apiDirect, true);
    assert.equal(r1.apiHookMissing, false);

    fakeNow += 300;
    await dispatch({ type: "CLICK_TOP_SLTA_VERIFIKASI", apiDirect: true });

    fakeNow += 350; // total 650ms since first ping, even though pingApiHook ran again at +300ms
    const r3 = await dispatch({ type: "CLICK_TOP_SLTA_VERIFIKASI", apiDirect: true });
    assert.equal(r3.apiHookMissing, true, "Must detect missing api_hook after 600ms despite 250ms ping cadence");
    assert.match(r3.error, /Hook API belum aktif/i);

    // Now simulate an orphaned api_hook responding PONG with batchRunning=true while content.js is idle
    const cancelCountBefore = posted.filter((m) => m.type === "VERDOK_API_CANCEL").length;
    for (const fn of winListeners) {
      fn({
        source: sandbox.window,
        data: { source: "verdok-api-hook", type: "VERDOK_API_PONG", batchRunning: true },
      });
    }
    const cancelCountAfter = posted.filter((m) => m.type === "VERDOK_API_CANCEL").length;
    assert.equal(
      cancelCountAfter,
      cancelCountBefore + 1,
      "Must send VERDOK_API_CANCEL when PONG reports orphaned batchRunning=true while content.js is idle"
    );
  } finally {
    Date.now = origNow;
  }
});

test("api_hook.js VERDOK_API_PRELOCK_RUN races up to min(4, maxWins) locks in parallel and returns all wins in wins[]", async () => {
  let inFlight = 0;
  let peakInFlight = 0;
  const takeOrder = [];

  const h = createApiHookHarness({
    href: "https://verifikasi-sscasn.bkn.go.id/portal/verification/Verifikator/evt-2026/detail",
    fetchImpl: async (url) => {
      if (url.includes("/verifikator/filter")) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify([
              { id: "p-1", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "9101", pendaftarId: { nik: "1111111111111101", nama: "SATU" } },
              { id: "p-2", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "9102", pendaftarId: { nik: "1111111111111102", nama: "DUA" } },
              { id: "p-3", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "9103", pendaftarId: { nik: "1111111111111103", nama: "TIGA" } },
              { id: "p-4", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "9104", pendaftarId: { nik: "1111111111111104", nama: "EMPAT" } },
            ]),
        };
      }
      inFlight += 1;
      if (inFlight > peakInFlight) peakInFlight = inFlight;
      takeOrder.push(url);
      await new Promise((r) => setTimeout(r, 15));
      inFlight -= 1;
      if (url.includes("/take-detail/p-2") || url.includes("/take-detail/p-3") || url.includes("/take-detail/p-4")) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ pendaftaran: { id: url.split("/").pop() }, persyaratanDokumen: [] }),
        };
      }
      return {
        ok: false,
        status: 400,
        text: async () => JSON.stringify({ message: "Pendaftar ini sedang diverifikasi oleh verifikator lain, BUDI" }),
      };
    },
  });
  h.win.localStorage.getItem = (k) => (k === "auth_session" ? JSON.stringify({ accessToken: "relay-jwt" }) : null);
  Object.defineProperty(h.win.localStorage, "auth_session", { value: "1", enumerable: true });

  h.sendContentMsg({
    type: "VERDOK_API_PRELOCK_RUN",
    requestId: "req-par-1",
    filterReq: {
      url: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/verifikator/filter",
      bodyText: JSON.stringify({ byStatus: "BELUM_VERIFIKASI", byJabatanId: "slta-uuid", byJenisFormasiId: "1" }),
      contentType: "application/json",
    },
    apiBase: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi",
    mode: "slta",
    pickOrder: "top",
    genderFilter: "all",
    excludeNiks: [],
    excludeRegs: [],
    maxSweeps: 3,
    maxWins: 3,
    pollDelayMs: 5,
  });

  await new Promise((r) => setTimeout(r, 90));
  assert.equal(peakInFlight, 3, "Must launch exactly min(4, maxWins) = 3 take-detail calls concurrently");
  const res = h.postedMessages.find((m) => m.type === "VERDOK_API_PRELOCK_RESULT" && m.requestId === "req-par-1");
  assert.equal(res?.ok, true);
  assert.equal(Array.isArray(res?.wins), true);
  assert.ok(res.wins.length >= 2 && res.wins.length <= 3, "Must return all parallel winners without ever exceeding maxWins");
  assert.ok(res.wins.some((w) => w.id === "p-2"));
  assert.ok(res.wins.some((w) => w.id === "p-3"));
});

test("api_hook.js runDirectLockBatch with maxExtraWins races in parallel and emits VERDOK_API_BONUS_LOCK_WON for sibling wins", async () => {
  let inFlight = 0;
  let peakInFlight = 0;

  const h = createApiHookHarness({
    fetchImpl: async (url) => {
      inFlight += 1;
      if (inFlight > peakInFlight) peakInFlight = inFlight;
      const isWin2 = url.includes("/take-detail/b-2");
      const isWin3 = url.includes("/take-detail/b-3");
      await new Promise((r) => setTimeout(r, isWin2 ? 10 : isWin3 ? 30 : 20));
      inFlight -= 1;
      if (isWin2 || isWin3) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ pendaftaran: { id: url.split("/").pop() }, persyaratanDokumen: [] }),
        };
      }
      return {
        ok: false,
        status: 400,
        text: async () => JSON.stringify({ message: "Pendaftar ini sedang diverifikasi oleh verifikator lain, SARI" }),
      };
    },
  });

  h.sendContentMsg({
    type: "VERDOK_API_SYNC_CONFIG",
    config: {
      enabled: true,
      mode: "slta",
      pickOrder: "top",
      genderFilter: "all",
      allowAutoRefresh: true,
      pollDelayMs: 5,
      maxSweeps: 2,
      maxExtraWins: 2,
    },
  });

  h.simulateFilterResponse(
    { byStatus: "BELUM_VERIFIKASI", byJabatanId: "abc", byJenisFormasiId: "1" },
    [
      { id: "b-1", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "9201", pendaftarId: { nik: "2222222222222201", nama: "ONE" } },
      { id: "b-2", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "9202", pendaftarId: { nik: "2222222222222202", nama: "TWO" } },
      { id: "b-3", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "9203", pendaftarId: { nik: "2222222222222203", nama: "THREE" } },
      { id: "b-4", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "9204", pendaftarId: { nik: "2222222222222204", nama: "FOUR" } },
    ]
  );

  // Immediately simulate Tab 1 navigating to /detail right after first win (~18ms)
  await new Promise((r) => setTimeout(r, 18));
  const primaryWin = h.postedMessages.find((m) => m.type === "VERDOK_API_LOCK_WON");
  assert.equal(primaryWin?.id, "b-2", "First 200 OK (b-2) must immediately emit VERDOK_API_LOCK_WON");
  h.sendContentMsg({ type: "VERDOK_API_SYNC_CONFIG", config: { enabled: false, mode: "slta" } });
  h.sendContentMsg({ type: "VERDOK_API_CANCEL" });

  await new Promise((r) => setTimeout(r, 40));
  assert.equal(peakInFlight, 3, "Must race 1 + maxExtraWins = 3 candidates concurrently");
  const bonusWin = h.postedMessages.find((m) => m.type === "VERDOK_API_BONUS_LOCK_WON");
  assert.ok(bonusWin, "Sibling in-flight 200 OK (b-3) must survive /detail handoff and emit VERDOK_API_BONUS_LOCK_WON");
  assert.equal(bonusWin.id, "b-3");
  assert.equal(bonusWin.nik, "2222222222222203");
});

test("content.js keeps 12s API batch watchdog alive on VERDOK_API_CARD_LOCKED and relays VERDOK_API_BONUS_LOCK_WON", async () => {
  const contentSrc = fs.readFileSync(path.join(__dirname, "content.js"), "utf8");
  const posted = [];
  const runtimeMessages = [];
  const winListeners = [];
  let msgHandler = null;
  let fakeNow = 200000;
  const origNow = Date.now;

  const makeEl = (tag, opts = {}) => ({
    tagName: tag.toUpperCase(),
    className: "",
    id: "",
    innerText: opts.innerText || "",
    textContent: opts.innerText || "",
    offsetParent: {},
    dataset: {},
    disabled: false,
    classList: { contains: () => false, add: () => {}, remove: () => {} },
    querySelector: () => null,
    querySelectorAll: () => [],
    getAttribute: () => "",
    closest: () => null,
    click: () => {},
  });
  const body = makeEl("body", {
    innerText:
      "Daftar Pelamar\nFilter Data: Status: BELUM_VERIFIKASI Jabatan: PENGADMINISTRASI PERKANTORAN Jenis Formasi: UMUM",
  });

  const sandbox = {
    console,
    Date: Object.assign(function (...a) { return new Date(...a); }, { now: () => fakeNow }),
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    MutationObserver: class { observe() {} disconnect() {} },
    window: null,
    document: {
      body,
      documentElement: body,
      readyState: "complete",
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: () => null,
      addEventListener: () => {},
      dispatchEvent: () => {},
    },
    chrome: {
      runtime: {
        onMessage: { addListener: (fn) => { msgHandler = fn; } },
        sendMessage: (m) => {
          runtimeMessages.push(m);
          return Promise.resolve({});
        },
      },
      storage: {
        local: { get: (_k, cb) => cb?.({}), set: () => {}, remove: () => {} },
        onChanged: { addListener: () => {} },
      },
    },
  };
  sandbox.window = {
    location: { href: "https://verifikasi-sscasn.bkn.go.id/portal/verification/Verifikator/evt-2026" },
    addEventListener: (ev, fn) => { if (ev === "message") winListeners.push(fn); },
    postMessage: (data) => posted.push(data),
    document: sandbox.document,
  };
  sandbox.self = sandbox.window;
  sandbox.globalThis = sandbox;

  const fireFromHook = (data) => {
    for (const fn of winListeners) {
      fn({ source: sandbox.window, data: { source: "verdok-api-hook", ...data } });
    }
  };

  try {
    vm.runInNewContext(contentSrc, sandbox, { filename: "content.js" });
    const dispatch = (msg) => new Promise((resolve) => msgHandler(msg, {}, resolve));

    fireFromHook({ type: "VERDOK_API_BATCH_START", sweep: 1, maxSweeps: 60 });
    fakeNow += 8000;
    fireFromHook({ type: "VERDOK_API_CARD_LOCKED", id: "x1", nik: "1111111111111111", lockedBy: "ANDI", message: "Sedang diverifikasi oleh verifikator lain, ANDI" });
    fakeNow += 8000; // 16s since start, but only 8s since last card activity -> must STILL be busy, NOT cancelled!

    const st = await dispatch({ type: "GET_SSCASN_PAGE_STATE", mode: "slta" });
    assert.equal(st.state.apiDirectBusy, true, "Live batch receiving VERDOK_API_CARD_LOCKED must NOT be cancelled at 12s");
    assert.equal(posted.filter((m) => m.type === "VERDOK_API_CANCEL").length, 0);

    fireFromHook({
      type: "VERDOK_API_BONUS_LOCK_WON",
      id: "bonus-9",
      nik: "3333333333333309",
      noRegister: "9909",
      nama: "BONUS",
      winningItem: { id: "bonus-9" },
      responseText: "{\"ok\":true}",
    });
    const relayed = runtimeMessages.find((m) => m.type === "SSCASN_API_BONUS_LOCK_WON");
    assert.ok(relayed, "Must relay VERDOK_API_BONUS_LOCK_WON to sidepanel via chrome.runtime.sendMessage");
    assert.equal(relayed.id, "bonus-9");
    assert.equal(relayed.nik, "3333333333333309");
  } finally {
    Date.now = origNow;
  }
});

test("api_hook.js prioritizes brand-new unseen applicant IDs ahead of previously seen IDs (even on top/random order)", async () => {
  const detailPayload = JSON.stringify({ pendaftaran: { id: "id-brand-new", noRegister: "9503" }, persyaratanDokumen: [] });
  const takeDetailOrder = [];
  let filterCalls = 0;

  const hNoCooldown = createApiHookHarness({
    fetchImpl: async (url) => {
      if (url.includes("/verifikator/filter")) {
        filterCalls += 1;
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify([
              { id: "id-old-1", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "9501", pendaftarId: { nik: "1111111111111101", nama: "OLD1" } },
              { id: "id-old-2", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "9502", pendaftarId: { nik: "1111111111111102", nama: "OLD2" } },
              { id: "id-brand-new", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "9503", pendaftarId: { nik: "1111111111111103", nama: "NEW" } },
            ]),
        };
      }
      takeDetailOrder.push(url);
      if (url.includes("/take-detail/id-brand-new")) {
        return { ok: true, status: 200, text: async () => detailPayload };
      }
      // HTTP 500 does NOT trigger recentLockedIds cooldown, proving ordering is purely from unseen priority!
      return {
        ok: false,
        status: 500,
        text: async () => JSON.stringify({ message: "Server busy" }),
      };
    },
  });
  hNoCooldown.sendContentMsg({
    type: "VERDOK_API_SYNC_CONFIG",
    config: { enabled: true, mode: "slta", pickOrder: "top", genderFilter: "all", allowAutoRefresh: true, pollDelayMs: 5, maxSweeps: 3 },
  });
  hNoCooldown.simulateFilterResponse(
    { byStatus: "BELUM_VERIFIKASI", byJabatanId: "abc", byJenisFormasiId: "1" },
    [
      { id: "id-old-1", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "9501", pendaftarId: { nik: "1111111111111101", nama: "OLD1" } },
      { id: "id-old-2", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "9502", pendaftarId: { nik: "1111111111111102", nama: "OLD2" } },
    ]
  );

  await new Promise((r) => setTimeout(r, 80));
  assert.equal(filterCalls, 1);
  assert.equal(takeDetailOrder.length, 3, "Sweep 2 must shoot brand-new id-brand-new FIRST without retrying old IDs");
  assert.match(takeDetailOrder[0], /\/take-detail\/id-old-1$/);
  assert.match(takeDetailOrder[1], /\/take-detail\/id-old-2$/);
  assert.match(takeDetailOrder[2], /\/take-detail\/id-brand-new$/);
  assert.equal(hNoCooldown.postedMessages.find((m) => m.type === "VERDOK_API_LOCK_WON")?.id, "id-brand-new");
});

test("api_hook.js raises MAX_LOCK_CONCURRENCY to 10, drains same /filter wave after first win, uses 6s race timeout, 900ms lock cooldown, and skips all-backend-locked gender slices", async () => {
  assert.match(apiHookCode, /const\s+MAX_LOCK_CONCURRENCY\s*=\s*10\s*;/);
  assert.match(apiHookCode, /const\s+POST_FIRST_WIN_DRAIN_MS\s*=\s*450\s*;/);
  assert.match(apiHookCode, /const\s+TAKE_DETAIL_RACE_TIMEOUT_MS\s*=\s*6000\s*;/);
  assert.match(apiHookCode, /const\s+LOCKED_ID_COOLDOWN_MS\s*=\s*900\s*;/);
  assert.match(apiHookCode, /const\s+COOLING_RETRY_SWEEPS\s*=\s*2\s*;/);
  assert.match(apiHookCode, /const\s+NO_ELIGIBLE_GENDER_COOLDOWN_MS\s*=\s*1500\s*;/);

  // Verify up to 10 concurrent locks AND draining remaining candidates on the same /filter wave after first win
  let inFlight = 0;
  let peakInFlight = 0;
  let filterCalls = 0;
  const h = createApiHookHarness({
    href: "https://verifikasi-sscasn.bkn.go.id/portal/verification/Verifikator/evt-2026/detail",
    fetchImpl: async (url) => {
      if (url.includes("/verifikator/filter")) {
        filterCalls += 1;
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify(
              Array.from({ length: 12 }, (_, idx) => ({
                id: `c-${idx + 1}`,
                formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil",
                noRegister: `960${idx + 1}`,
                pendaftarId: { nik: `31710101010000${idx + 10}`, nama: `C${idx + 1}` },
              }))
            ),
        };
      }
      inFlight += 1;
      if (inFlight > peakInFlight) peakInFlight = inFlight;
      // c-1 wins early; c-2..c-4 fail locked so c-11..c-12 must be drained from the SAME /filter wave
      const isLocked = /\/take-detail\/c-(?:2|3|4)$/.test(url);
      const delayMs = url.endsWith("/c-1") ? 5 : 20;
      await new Promise((r) => setTimeout(r, delayMs));
      inFlight -= 1;
      if (isLocked) {
        return {
          ok: false,
          status: 400,
          text: async () => JSON.stringify({ message: "Pendaftar ini sedang diverifikasi oleh verifikator lain, FRANSISKUS" }),
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ pendaftaran: { id: url.split("/").pop() }, persyaratanDokumen: [] }),
      };
    },
  });
  h.win.localStorage.getItem = (k) => (k === "auth_session" ? JSON.stringify({ accessToken: "relay-jwt" }) : null);
  Object.defineProperty(h.win.localStorage, "auth_session", { value: "1", enumerable: true });

  h.sendContentMsg({
    type: "VERDOK_API_PRELOCK_RUN",
    requestId: "req-par-10",
    filterReq: {
      url: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/verifikator/filter",
      bodyText: JSON.stringify({ byStatus: "BELUM_VERIFIKASI", byJabatanId: "slta-uuid", byJenisFormasiId: "1" }),
      contentType: "application/json",
    },
    apiBase: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi",
    mode: "slta",
    pickOrder: "top",
    genderFilter: "all",
    maxSweeps: 2,
    maxWins: 10,
    pollDelayMs: 5,
  });

  await new Promise((r) => setTimeout(r, 120));
  assert.equal(peakInFlight, 10, "Must launch up to MAX_LOCK_CONCURRENCY = 10 take-detail calls concurrently");
  assert.equal(filterCalls, 1, "Must drain remaining free cards (c-11, c-12) without a second /filter round-trip");
  const res = h.postedMessages.find((m) => m.type === "VERDOK_API_PRELOCK_RESULT" && m.requestId === "req-par-10");
  assert.equal(res?.ok, true);
  assert.equal(res?.wins?.length, 9, "Must win all 9 free cards (c-1, c-5..c-12) from the single /filter wave");
  assert.ok(res.wins.some((w) => w.id === "c-11"));
  assert.ok(res.wins.some((w) => w.id === "c-12"));

  // Verify auto-rotation skips a gender slice whose cards are all already backend-locked
  const seenGenders = [];
  const hSkip = createApiHookHarness({
    fetchImpl: async (url, init) => {
      if (url.includes("/verifikator/filter")) {
        const parsed = JSON.parse(init.body);
        const g = parsed.byJenisKelamin || "";
        seenGenders.push(g);
        if (g === "1") {
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify([
                {
                  id: "m-locked-backend",
                  formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil",
                  noRegister: "9701",
                  verifikatorNama: "FRANSISKUS KARBIYA ANOT PUTRA",
                  pendaftarId: { nik: "1807111808060002", nama: "LOCKED MALE" },
                },
              ]),
          };
        }
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify([
              {
                id: "all-locked-1",
                formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil",
                noRegister: "9702",
                pendaftarId: { nik: "7171084202070007", nama: "LOCKED" },
              },
            ]),
        };
      }
      return {
        ok: false,
        status: 400,
        text: async () => JSON.stringify({ message: "Pendaftar ini sedang diverifikasi oleh verifikator lain, ALIFIA" }),
      };
    },
  });
  hSkip.sendContentMsg({
    type: "VERDOK_API_SYNC_CONFIG",
    config: { enabled: true, mode: "slta", pickOrder: "top", genderFilter: "auto", allowAutoRefresh: true, pollDelayMs: 5, maxSweeps: 5 },
  });
  hSkip.simulateFilterResponse(
    { byStatus: "BELUM_VERIFIKASI", byJabatanId: "abc", byJenisFormasiId: "1" },
    [{ id: "init-1", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "9700", pendaftarId: { nik: "3216026110010006", nama: "INIT" } }]
  );

  await new Promise((r) => setTimeout(r, 120));
  assert.equal(seenGenders[0], "1");
  assert.equal(seenGenders[1], "2");
  // Gender "1" had only backend-locked cards, so subsequent rotation must skip "1" while in 1.5s cooldown!
  assert.equal(seenGenders.filter((g) => g === "1").length, 1, "All-backend-locked gender slice '1' must be skipped while cooling");
});

test("api_hook.js recognizes BKN HTTP 500 lock error, deduplicates concurrent /filter calls, and catches released locks during slow /filter", async () => {
  // 1) HTTP 500 with BKN lock message must trigger markRecentlyLocked (cooldown skip)
  const lock500Calls = [];
  const h500 = createApiHookHarness({
    fetchImpl: async (url) => {
      if (url.includes("/verifikator/filter")) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify([
              { id: "id-500-lock", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "9801", pendaftarId: { nik: "1111111111111111", nama: "LOCK500" } },
              { id: "id-500-free", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "9802", pendaftarId: { nik: "2222222222222222", nama: "FREE500" } },
            ]),
        };
      }
      lock500Calls.push(url);
      if (url.includes("/take-detail/id-500-free")) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ pendaftaran: { id: "id-500-free" }, persyaratanDokumen: [] }) };
      }
      return {
        ok: false,
        status: 500,
        text: async () => JSON.stringify({ success: false, message: "Pendaftar ini sedang diverifikasi oleh verifikator lain, FRANSISKUS KARBIYA ANOT PUTRA", mapData: null }),
      };
    },
  });
  h500.sendContentMsg({
    type: "VERDOK_API_SYNC_CONFIG",
    config: { enabled: true, mode: "slta", pickOrder: "top", genderFilter: "all", allowAutoRefresh: true, pollDelayMs: 5, maxSweeps: 3 },
  });
  h500.simulateFilterResponse(
    { byStatus: "BELUM_VERIFIKASI", byJabatanId: "abc", byJenisFormasiId: "1" },
    [{ id: "id-500-lock", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "9801", pendaftarId: { nik: "1111111111111111", nama: "LOCK500" } }]
  );
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(lock500Calls.length, 2, "HTTP 500 BKN lock message must cool down id-500-lock so sweep 2 jumps straight to id-500-free");
  assert.match(lock500Calls[0], /id-500-lock$/);
  assert.match(lock500Calls[1], /id-500-free$/);
  assert.equal(h500.postedMessages.find((m) => m.type === "VERDOK_API_LOCK_WON")?.id, "id-500-free");

  // 2) Concurrent identical POST /filter calls (runDirectLockBatch + runBackgroundPreLock) share 1 network request
  let filterNetworkCount = 0;
  const hDedupe = createApiHookHarness({
    fetchImpl: async (url) => {
      if (url.includes("/verifikator/filter")) {
        filterNetworkCount += 1;
        await new Promise((r) => setTimeout(r, 60));
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify([
              { id: "id-d-win", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "9811", pendaftarId: { nik: "3333333333333311", nama: "DEDUPE" } },
            ]),
        };
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ pendaftaran: { id: "id-d-win" }, persyaratanDokumen: [] }) };
    },
  });
  hDedupe.win.localStorage.getItem = (k) => (k === "auth_session" ? JSON.stringify({ accessToken: "jwt-d" }) : null);
  Object.defineProperty(hDedupe.win.localStorage, "auth_session", { value: "1", enumerable: true });
  const sharedFilter = {
    url: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/verifikator/filter",
    bodyText: JSON.stringify({ byStatus: "BELUM_VERIFIKASI", byJabatanId: "abc", byJenisFormasiId: "1" }),
    contentType: "application/json",
  };
  hDedupe.sendContentMsg({
    type: "VERDOK_API_SYNC_CONFIG",
    config: { enabled: true, mode: "slta", pickOrder: "top", genderFilter: "all", allowAutoRefresh: true, pollDelayMs: 5, maxSweeps: 2, sharedFilterReq: sharedFilter },
  });
  hDedupe.sendContentMsg({ type: "VERDOK_API_START_LOOP" });
  hDedupe.sendContentMsg({
    type: "VERDOK_API_PRELOCK_RUN",
    requestId: "req-dedupe-1",
    filterReq: sharedFilter,
    apiBase: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi",
    mode: "slta",
    pickOrder: "top",
    genderFilter: "all",
    maxSweeps: 2,
    pollDelayMs: 5,
  });
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(filterNetworkCount, 1, "Concurrent identical POST /filter calls must be deduplicated into 1 network request");

  // 3) During slow POST /filter (~600ms), background re-probe catches released lock before /filter returns
  let slowFilterFinished = false;
  let tdAttempts = 0;
  let wonBeforeFilterFinished = false;
  const hReprobe = createApiHookHarness({
    fetchImpl: async (url) => {
      if (url.includes("/verifikator/filter")) {
        await new Promise((r) => setTimeout(r, 600));
        slowFilterFinished = true;
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify([
              { id: "id-reprobe-1", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "9821", pendaftarId: { nik: "4444444444444421", nama: "REP" } },
            ]),
        };
      }
      tdAttempts += 1;
      if (tdAttempts >= 2) {
        if (!slowFilterFinished) wonBeforeFilterFinished = true;
        return { ok: true, status: 200, text: async () => JSON.stringify({ pendaftaran: { id: "id-reprobe-1" }, persyaratanDokumen: [] }) };
      }
      return {
        ok: false,
        status: 500,
        text: async () => JSON.stringify({ success: false, message: "Pendaftar ini sedang diverifikasi oleh verifikator lain, ALIFIA" }),
      };
    },
  });
  hReprobe.sendContentMsg({
    type: "VERDOK_API_SYNC_CONFIG",
    config: { enabled: true, mode: "slta", pickOrder: "top", genderFilter: "all", allowAutoRefresh: true, pollDelayMs: 5, maxSweeps: 3 },
  });
  hReprobe.simulateFilterResponse(
    { byStatus: "BELUM_VERIFIKASI", byJabatanId: "abc", byJenisFormasiId: "1" },
    [{ id: "id-reprobe-1", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "9821", pendaftarId: { nik: "4444444444444421", nama: "REP" } }]
  );
  await new Promise((r) => setTimeout(r, 340));
  assert.equal(wonBeforeFilterFinished, true, "Background re-probe must win released card BEFORE slow 600ms POST /filter resolves");
  assert.equal(hReprobe.postedMessages.find((m) => m.type === "VERDOK_API_LOCK_WON")?.id, "id-reprobe-1");
});

test("api_hook.js keeps rolling reprobe pool across gender slices and cools thin (1-2 item) gender slices", async () => {
  assert.match(apiHookCode, /const\s+THIN_GENDER_THRESHOLD\s*=\s*2\s*;/);
  assert.match(apiHookCode, /const\s+THIN_GENDER_COOLDOWN_MS\s*=\s*6000\s*;/);
  assert.match(apiHookCode, /const\s+REPROBE_POOL_TTL_MS\s*=\s*30000\s*;/);

  const filterGenders = [];
  const reprobedIdsDuringSlowSlice = [];
  let slowSliceActive = false;

  const h = createApiHookHarness({
    href: "https://verifikasi-sscasn.bkn.go.id/portal/verification/Verifikator/evt-2026/detail",
    fetchImpl: async (url, init) => {
      if (url.includes("/verifikator/filter")) {
        const parsed = JSON.parse(init.body);
        const g = parsed.byJenisKelamin || "";
        filterGenders.push(g);
        if (g === "") {
          // Return 3 cards so '' is NOT thin
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify([
                { id: "pool-a", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "9901", pendaftarId: { nik: "3171010101000001", nama: "A" } },
                { id: "pool-b", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "9902", pendaftarId: { nik: "3171010101000002", nama: "B" } },
                { id: "pool-c", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "9903", pendaftarId: { nik: "3171010101000003", nama: "C" } },
              ]),
          };
        }
        if (g === "1") {
          // Thin slice: only 1 card -> should be cooled for 6s after checking
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify([
                { id: "male-only-1", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "9904", pendaftarId: { nik: "3171010101000004", nama: "M1" } },
              ]),
          };
        }
        // Slice '2' is slow (350ms) so waitForFilterWithReprobe runs — must STILL reprobe pool-a..c, not just male-only-1!
        slowSliceActive = true;
        await new Promise((r) => setTimeout(r, 350));
        slowSliceActive = false;
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify([
              { id: "pool-a", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "9901", pendaftarId: { nik: "3171010101000001", nama: "A" } },
              { id: "pool-b", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "9902", pendaftarId: { nik: "3171010101000002", nama: "B" } },
              { id: "pool-c", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "9903", pendaftarId: { nik: "3171010101000003", nama: "C" } },
            ]),
        };
      }
      const id = url.split("/").pop();
      if (slowSliceActive) reprobedIdsDuringSlowSlice.push(id);
      return {
        ok: false,
        status: 500,
        text: async () => JSON.stringify({ success: false, message: "Pendaftar ini sedang diverifikasi oleh verifikator lain, FRANSISKUS" }),
      };
    },
  });
  h.win.localStorage.getItem = (k) => (k === "auth_session" ? JSON.stringify({ accessToken: "relay-jwt" }) : null);
  Object.defineProperty(h.win.localStorage, "auth_session", { value: "1", enumerable: true });

  h.sendContentMsg({
    type: "VERDOK_API_PRELOCK_RUN",
    requestId: "req-pool-1",
    filterReq: {
      url: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/verifikator/filter",
      bodyText: JSON.stringify({ byJabatanId: "slta-uuid", byJenisFormasiId: "1" }),
      contentType: "application/json",
    },
    apiBase: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi",
    mode: "slta",
    pickOrder: "top",
    genderFilter: "auto",
    maxSweeps: 5,
    maxWins: 5,
    pollDelayMs: 5,
  });

  await new Promise((r) => setTimeout(r, 900));
  assert.ok(reprobedIdsDuringSlowSlice.includes("pool-a"), "Rolling reprobe pool must keep pool-a even after thin '1' slice");
  assert.ok(reprobedIdsDuringSlowSlice.includes("male-only-1"), "Rolling reprobe pool must include male-only-1 too");
  assert.equal(filterGenders.filter((g) => g === "1").length, 1, "Thin '1' gender slice must be cooled down instead of re-fetched across 5 sweeps");
});

test("api_hook.js sets FILTER_LOOP_TIMEOUT_MS=5000, unblocks /filter immediately when reprobe hangs, forwards late reprobe win as bonus lock, and emits PRELOCK_PROGRESS", async () => {
  assert.match(apiHookCode, /const\s+FILTER_LOOP_TIMEOUT_MS\s*=\s*5000\s*;/);

  // 1) Non-blocking waitForFilterWithReprobe + late reprobe win forwarded as VERDOK_API_BONUS_LOCK_WON
  let filterCall = 0;
  let resolveSlowReprobe = null;
  const freshWonAt = { ts: 0 };
  const h = createApiHookHarness({
    href: "https://verifikasi-sscasn.bkn.go.id/portal/verification/Verifikator/evt-2026/detail",
    fetchImpl: async (url) => {
      if (url.includes("/verifikator/filter")) {
        filterCall += 1;
        if (filterCall === 1) {
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify([
                { id: "old-hang", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "7001", pendaftarId: { nik: "3171010101000011", nama: "OLD" } },
              ]),
          };
        }
        // Second /filter resolves in 180ms (long enough for 100ms reprobe to start, way faster than slow reprobe!)
        await new Promise((r) => setTimeout(r, 180));
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify([
              { id: "new-fast", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "7002", pendaftarId: { nik: "3171010101000012", nama: "NEW" } },
            ]),
        };
      }
      if (url.endsWith("/old-hang")) {
        // First sweep fails locked immediately; second sweep (reprobe) hangs until manually released AFTER /filter resolves
        if (filterCall === 1) {
          return {
            ok: false,
            status: 500,
            text: async () => JSON.stringify({ message: "Pendaftar ini sedang diverifikasi oleh verifikator lain, FRANSISKUS" }),
          };
        }
        return await new Promise((resolve) => {
          resolveSlowReprobe = () =>
            resolve({ ok: true, status: 200, text: async () => JSON.stringify({ ok: true, id: "old-hang" }) });
        });
      }
      if (url.endsWith("/new-fast")) {
        freshWonAt.ts = Date.now();
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, id: "new-fast" }) };
      }
      return { ok: false, status: 500, text: async () => JSON.stringify({ message: "locked" }) };
    },
  });
  h.win.localStorage.getItem = (k) => (k === "auth_session" ? JSON.stringify({ accessToken: "relay-jwt" }) : null);
  Object.defineProperty(h.win.localStorage, "auth_session", { value: "1", enumerable: true });

  const startTs = Date.now();
  h.sendContentMsg({
    type: "VERDOK_API_PRELOCK_RUN",
    requestId: "req-nonblock-1",
    progressId: "plp-test-1",
    filterReq: {
      url: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/verifikator/filter",
      bodyText: JSON.stringify({ byJabatanId: "slta-uuid", byJenisFormasiId: "1" }),
      contentType: "application/json",
    },
    apiBase: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi",
    mode: "slta",
    pickOrder: "top",
    genderFilter: "all",
    maxSweeps: 3,
    maxWins: 5,
    pollDelayMs: 10,
  });

  await new Promise((r) => setTimeout(r, 320));
  assert.ok(typeof resolveSlowReprobe === "function", "Slow reprobe on old-hang must still be in flight");
  const prelockRes = h.postedMessages.find((m) => m.type === "VERDOK_API_PRELOCK_RESULT" && m.requestId === "req-nonblock-1");
  assert.equal(prelockRes?.ok, true, "Must win new-fast WITHOUT waiting for hung old-hang reprobe");
  assert.equal(prelockRes?.id, "new-fast");
  assert.ok(freshWonAt.ts - startTs < 450, `Expected fast win (<450ms), got ${freshWonAt.ts - startTs}ms`);

  const progressMsgs = h.postedMessages.filter((m) => m.type === "VERDOK_API_PRELOCK_PROGRESS" && m.requestId === "req-nonblock-1");
  assert.ok(progressMsgs.length >= 2, "Must emit VERDOK_API_PRELOCK_PROGRESS per sweep");
  assert.equal(progressMsgs[0].progressId, "plp-test-1");
  assert.equal(progressMsgs[0].sweep, 1);
  assert.equal(progressMsgs[0].maxSweeps, 3);
  assert.equal(progressMsgs[0].totalCards, 1);
  assert.equal(progressMsgs[0].eligibleCards, 1);

  // Release the hung reprobe late -> MUST forward as VERDOK_API_BONUS_LOCK_WON (zero orphan lock!)
  resolveSlowReprobe();
  await new Promise((r) => setTimeout(r, 40));
  const bonus = h.postedMessages.find((m) => m.type === "VERDOK_API_BONUS_LOCK_WON" && m.id === "old-hang");
  assert.ok(bonus, "Late 200 OK from non-blocking reprobe must be emitted as VERDOK_API_BONUS_LOCK_WON");
});

test("content.js forwards VERDOK_API_PRELOCK_PROGRESS only for active pendingPreLockResolvers and sidepanel.js handles SSCASN_API_PRELOCK_PROGRESS", () => {
  const contentSrc = fs.readFileSync(path.join(__dirname, "content.js"), "utf8");
  const sidepanelSrc = fs.readFileSync(path.join(__dirname, "sidepanel.js"), "utf8");
  assert.match(contentSrc, /VERDOK_API_PRELOCK_PROGRESS/);
  assert.match(contentSrc, /if\s*\(!reqId\s*\|\|\s*!pendingPreLockResolvers\.has\(reqId\)\)\s*return;/);
  assert.match(contentSrc, /type:\s*"SSCASN_API_PRELOCK_PROGRESS"/);
  assert.match(sidepanelSrc, /msg\?\.type === "SSCASN_API_PRELOCK_PROGRESS" && autoSltaEnabled && preLockPumpRunning/);
  assert.match(sidepanelSrc, /String\(msg\.progressId \|\| ""\) !== activePreLockProgressId/);
  assert.match(sidepanelSrc, /preLockLastFailureReason/);
});

test("api_hook.js dynamic Auto JK stays on ALL when paginatedRequest.size=10 returns <9 cards, and auto-rotates to L/P once >=9 cards return", async () => {
  assert.match(apiHookCode, /const\s+DYNAMIC_GENDER_SPLIT_THRESHOLD\s*=\s*9\s*;/);
  const seenGenders = [];
  let phase = "small";

  const makeItems = (n, prefix) =>
    Array.from({ length: n }, (_, i) => ({
      id: `${prefix}-${i + 1}`,
      formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil",
      noRegister: `8${i + 1}`,
      pendaftarId: { nik: `31710101010000${String(i + 1).padStart(2, "0")}`, nama: `${prefix}${i + 1}` },
    }));

  const h = createApiHookHarness({
    href: "https://verifikasi-sscasn.bkn.go.id/portal/verification/Verifikator/evt-2026/detail",
    fetchImpl: async (url, init) => {
      if (url.includes("/verifikator/filter")) {
        const parsed = JSON.parse(init.body);
        const g = parsed.byJenisKelamin || "";
        seenGenders.push(g);
        if (phase === "small") {
          // Only 6 cards (< 9) -> must keep polling "" (ALL), never split into "1" or "2"
          if (seenGenders.length === 3) phase = "full";
          return { ok: true, status: 200, text: async () => JSON.stringify(makeItems(6, "small")) };
        }
        // Now 9 cards (>= 9) -> must immediately rotate to "1" and "2"!
        if (g === "2") {
          return { ok: true, status: 200, text: async () => JSON.stringify(makeItems(1, "win-f")) };
        }
        return { ok: true, status: 200, text: async () => JSON.stringify(makeItems(9, "full")) };
      }
      if (url.includes("/win-f-1")) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, id: "win-f-1" }) };
      }
      return {
        ok: false,
        status: 500,
        text: async () => JSON.stringify({ message: "Pendaftar ini sedang diverifikasi oleh verifikator lain, FRANSISKUS" }),
      };
    },
  });
  h.win.localStorage.getItem = (k) => (k === "auth_session" ? JSON.stringify({ accessToken: "relay-jwt" }) : null);
  Object.defineProperty(h.win.localStorage, "auth_session", { value: "1", enumerable: true });

  h.sendContentMsg({
    type: "VERDOK_API_PRELOCK_RUN",
    requestId: "req-dyn-jk",
    filterReq: {
      url: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/verifikator/filter-v2",
      bodyText: JSON.stringify({
        byJabatanId: "slta-uuid",
        byJenisFormasiId: "1",
        paginatedRequest: { tipeResult: "SHUFFLE", size: 10, page: 1 },
      }),
      contentType: "application/json",
    },
    apiBase: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi",
    mode: "slta",
    pickOrder: "top",
    genderFilter: "auto",
    maxSweeps: 8,
    maxWins: 5,
    pollDelayMs: 5,
  });

  await new Promise((r) => setTimeout(r, 350));
  assert.deepEqual(seenGenders.slice(0, 4), ["", "", "", ""], "While ALL returns 6 (<9), sweeps must stay on ALL without splitting");
  assert.ok(seenGenders.includes("1") && seenGenders.includes("2"), `Once ALL returns 9 (>=9), must resume rotating L/P (got: ${seenGenders.join(",")})`);
  const res = h.postedMessages.find((m) => m.type === "VERDOK_API_PRELOCK_RESULT" && m.requestId === "req-dyn-jk");
  assert.equal(res?.ok, true);
  assert.equal(res?.id, "win-f-1");
});

test("api_hook.js handles VERDOK_API_RECLAIM_PREBOOK via GET /free/{id} -> 0ms GET /take-detail/{id} without calling /filter", async () => {
  const filterHits = [];
  const callLog = [];
  let transientOnce = true;
  const h = createApiHookHarness({
    href: "https://verifikasi-sscasn.bkn.go.id/portal/verification/Verifikator/evt-2026/detail",
    fetchImpl: async (url) => {
      if (url.includes("/filter")) {
        filterHits.push(url);
        return { ok: true, status: 200, text: async () => "[]" };
      }
      const isFree = url.includes("/free/");
      const id = url.split("/").pop();
      callLog.push(`${isFree ? "free" : "take"}:${id}`);
      if (isFree) {
        if (id === "rc-free-504") {
          return { ok: false, status: 504, text: async () => "Gateway Timeout" };
        }
        return { ok: true, status: 200, text: async () => "OK" };
      }
      if (id === "rc-ok") {
        if (transientOnce) {
          transientOnce = false;
          return { ok: false, status: 504, text: async () => "Transient blip" };
        }
        return { ok: true, status: 200, text: async () => JSON.stringify({ id: "rc-ok", renewed: true }) };
      }
      if (id === "rc-skip") {
        return { ok: true, status: 200, text: async () => JSON.stringify({ id: "rc-skip", skipped: true }) };
      }
      if (id === "rc-lock") {
        return {
          ok: false,
          status: 500,
          text: async () => JSON.stringify({ message: "Pendaftar ini sedang diverifikasi oleh verifikator lain" }),
        };
      }
      return { ok: false, status: 429, text: async () => JSON.stringify({ message: "Too many requests" }) };
    },
  });
  h.win.localStorage.getItem = (k) => (k === "auth_session" ? JSON.stringify({ accessToken: "relay-jwt" }) : null);
  Object.defineProperty(h.win.localStorage, "auth_session", { value: "1", enumerable: true });

  h.sendContentMsg({
    type: "VERDOK_API_RECLAIM_PREBOOK",
    requestId: "rc-req-1",
    apiBase: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi",
    concurrency: 1,
    items: [
      { id: "rc-ok", winningItem: { id: "rc-ok" } },
      { id: "rc-free-504", winningItem: { id: "rc-free-504" } },
      { id: "rc-skip", winningItem: { id: "rc-skip" }, skipUnlock: true },
      { id: "rc-lock", winningItem: { id: "rc-lock" } },
      { id: "rc-429", winningItem: { id: "rc-429" } },
    ],
  });

  await new Promise((r) => setTimeout(r, 180));
  assert.equal(filterHits.length, 0, "Direct reclaim must never call /filter");
  assert.deepEqual(
    callLog,
    [
      "free:rc-ok",
      "take:rc-ok",
      "take:rc-ok",
      "free:rc-free-504",
      "take:rc-skip",
      "free:rc-lock",
      "take:rc-lock",
      "free:rc-429",
      "take:rc-429",
    ],
    "Must call /free -> /take-detail in order, fast-retry transient take-detail without re-free, skip /take-detail on /free failure, and honor skipUnlock"
  );
  const res = h.postedMessages.find((m) => m.type === "VERDOK_API_RECLAIM_RESULT" && m.requestId === "rc-req-1");
  assert.equal(res?.ok, true);
  assert.equal(res.results.length, 5);
  const byId = Object.fromEntries(res.results.map((r) => [r.id, r]));
  assert.equal(byId["rc-ok"].ok, true);
  assert.equal(byId["rc-ok"].unlocked, true);
  assert.match(byId["rc-ok"].text, /"renewed":true/);
  assert.equal(byId["rc-free-504"].ok, false);
  assert.equal(byId["rc-free-504"].stage, "unlock");
  assert.equal(byId["rc-free-504"].unlocked, false);
  assert.equal(byId["rc-skip"].ok, true);
  assert.equal(byId["rc-lock"].ok, false);
  assert.equal(byId["rc-lock"].unlocked, true);
  assert.equal(byId["rc-lock"].isLocked, true);
  assert.equal(byId["rc-429"].isFatal, true);
  assert.equal(byId["rc-429"].unlocked, true);
});

test("api_hook.js evicts 'sudah selesai diverifikasi' (HTTP 409) from sharedReprobePool and skips it on subsequent sweeps while continuing to reprobe live locked IDs", async () => {
  const hitsById = Object.create(null);
  let liveLockedHits = 0;
  let filterCall = 0;

  const h = createApiHookHarness({
    href: "https://verifikasi-sscasn.bkn.go.id/portal/verification/Verifikator/evt-2026/detail",
    fetchImpl: async (url) => {
      if (url.includes("/verifikator/filter")) {
        filterCall += 1;
        if (filterCall >= 2) {
          await new Promise((r) => setTimeout(r, 260));
        }
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify([
              { id: "dead-done-1", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "9001", pendaftarId: { nik: "3171010101000201", nama: "DEAD" } },
              { id: "live-lock-1", formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil", noRegister: "9002", pendaftarId: { nik: "3171010101000202", nama: "LIVE" } },
            ]),
        };
      }
      const id = url.split("/").pop();
      hitsById[id] = (hitsById[id] || 0) + 1;
      if (id === "dead-done-1") {
        return {
          ok: false,
          status: 409,
          text: async () => JSON.stringify({ message: "Pendaftar ini sudah selesai diverifikasi oleh verifikator lain, EDI SARNOTO" }),
        };
      }
      liveLockedHits += 1;
      if (liveLockedHits >= 4) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, id: "live-lock-1" }) };
      }
      return {
        ok: false,
        status: 409,
        text: async () => JSON.stringify({ message: "Pendaftar ini sedang diverifikasi oleh verifikator lain, WIDIARTO" }),
      };
    },
  });
  h.win.localStorage.getItem = (k) => (k === "auth_session" ? JSON.stringify({ accessToken: "relay-jwt" }) : null);
  Object.defineProperty(h.win.localStorage, "auth_session", { value: "1", enumerable: true });

  h.sendContentMsg({
    type: "VERDOK_API_PRELOCK_RUN",
    requestId: "req-evict-done",
    filterReq: {
      url: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/verifikator/filter-v2",
      bodyText: JSON.stringify({
        byJabatanId: "slta-uuid",
        byJenisFormasiId: "1",
        paginatedRequest: { tipeResult: "SHUFFLE", size: 10, page: 1 },
      }),
      contentType: "application/json",
    },
    apiBase: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi",
    mode: "slta",
    pickOrder: "top",
    genderFilter: "auto",
    maxSweeps: 4,
    maxWins: 5,
    pollDelayMs: 5,
  });

  await new Promise((r) => setTimeout(r, 420));
  assert.equal(hitsById["dead-done-1"], 1, `Finished applicant must be probed only ONCE and evicted (got ${hitsById["dead-done-1"]})`);
  assert.ok(hitsById["live-lock-1"] >= 4, `Live locked applicant must keep being reprobed until won (got ${hitsById["live-lock-1"]})`);
  const res = h.postedMessages.find((m) => m.type === "VERDOK_API_PRELOCK_RESULT" && m.requestId === "req-evict-done");
  assert.equal(res?.ok, true);
  assert.equal(res?.id, "live-lock-1");
});

test("api_hook.js captures lastDetailLock on prelock replay and real take-detail XHR 200, and answers VERDOK_API_GET_DETAIL_LOCK", async () => {
  const h = createApiHookHarness();
  const origBookedAt = Date.now() - 12 * 60 * 1000;
  const filterReq = {
    url: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/verifikator/filter-v2",
    bodyText: JSON.stringify({ byJabatanId: "slta-uuid", byJenisFormasiId: "1" }),
    contentType: "application/json",
  };
  const winItem = {
    id: "dl-prelock-1",
    noRegister: "REG-DL-1",
    pendaftarId: { nik: "3171010108000001", nama: "PRELOCK DL" },
  };
  const tdBody = JSON.stringify({ ok: true, id: "dl-prelock-1" });

  // 1. Pre-lock payload replay preserves original bookedAt, winningItem, filterReq, apiBase, mode
  h.sendContentMsg({
    type: "VERDOK_API_INSTALL_PRELOCK",
    payload: {
      handoffId: "h-dl-1",
      id: "dl-prelock-1",
      nik: "3171010108000001",
      noRegister: "REG-DL-1",
      nama: "PRELOCK DL",
      winningItem: winItem,
      responseText: tdBody,
      filterResponseTemplate: JSON.stringify({ data: [] }),
      filterReq,
      apiBase: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi",
      bookedAt: origBookedAt,
      mode: "slta",
    },
  });
  const replayXhr = new h.FakeXHR();
  replayXhr.open("GET", "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/take-detail/dl-prelock-1");
  replayXhr.send(null);
  await new Promise((r) => setTimeout(r, 20));

  const capturedReplay = h.postedMessages.find((m) => m.type === "VERDOK_API_DETAIL_LOCK_CAPTURED");
  assert.ok(capturedReplay?.snapshot, "Emits VERDOK_API_DETAIL_LOCK_CAPTURED on replay");
  assert.equal(capturedReplay.snapshot.id, "dl-prelock-1");
  assert.equal(capturedReplay.snapshot.bookedAt, origBookedAt);
  assert.equal(capturedReplay.snapshot.responseText, tdBody);
  assert.equal(capturedReplay.snapshot.winningItem.id, "dl-prelock-1");
  assert.equal(capturedReplay.snapshot.filterReq.url, filterReq.url);

  // Query via VERDOK_API_GET_DETAIL_LOCK returns the cached snapshot
  h.sendContentMsg({ type: "VERDOK_API_GET_DETAIL_LOCK", requestId: "req-dl-1" });
  const queried1 = h.postedMessages.find((m) => m.type === "VERDOK_API_DETAIL_LOCK_RESULT" && m.requestId === "req-dl-1");
  assert.equal(queried1?.snapshot?.id, "dl-prelock-1");

  // 2. Real /filter 200 on /list clears previous lastDetailLock and caches full item in rawItemById
  const filterXhr = new h.FakeXHR();
  filterXhr.open("POST", filterReq.url);
  filterXhr.setRequestHeader("Content-Type", "application/json");
  filterXhr.send(filterReq.bodyText);
  const realItem = {
    id: "dl-dom-2",
    noRegister: "REG-DL-2",
    formasi: "PENGADMINISTRASI PERKANTORAN | Kanwil",
    pendaftarId: { nik: "3171010108000002", nama: "DOM DL" },
  };
  filterXhr.status = 200;
  filterXhr.responseType = "json";
  filterXhr.response = { data: [realItem] };
  filterXhr.dispatchEvent({ type: "loadend" });

  h.sendContentMsg({ type: "VERDOK_API_GET_DETAIL_LOCK", requestId: "req-dl-cleared" });
  const queriedCleared = h.postedMessages.find(
    (m) => m.type === "VERDOK_API_DETAIL_LOCK_RESULT" && m.requestId === "req-dl-cleared"
  );
  assert.equal(queriedCleared?.snapshot, null, "Clears stale detail lock when a fresh /filter 200 arrives on /list");

  // 3. Real take-detail XHR 200 resolves full winningItem from rawItemById
  // Also start a stale /filter XHR BEFORE take-detail wins; resolving it afterwards must NOT erase the newer lock.
  const staleFilterXhr = new h.FakeXHR();
  staleFilterXhr.open("POST", filterReq.url);
  staleFilterXhr.setRequestHeader("Content-Type", "application/json");
  staleFilterXhr.send(filterReq.bodyText);
  await new Promise((r) => setTimeout(r, 5));

  const tdXhr = new h.FakeXHR();
  tdXhr.open("GET", "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/take-detail/dl-dom-2");
  tdXhr.send(null);
  tdXhr.status = 200;
  tdXhr.responseType = "json";
  tdXhr.response = { ok: true, id: "dl-dom-2", detail: "loaded" };
  tdXhr.dispatchEvent({ type: "loadend" });

  staleFilterXhr.status = 200;
  staleFilterXhr.responseType = "json";
  staleFilterXhr.response = { data: [realItem] };
  staleFilterXhr.dispatchEvent({ type: "loadend" });

  h.sendContentMsg({ type: "VERDOK_API_GET_DETAIL_LOCK", requestId: "req-dl-2" });
  const queried2 = h.postedMessages.find((m) => m.type === "VERDOK_API_DETAIL_LOCK_RESULT" && m.requestId === "req-dl-2");
  assert.equal(queried2?.snapshot?.id, "dl-dom-2");
  assert.equal(queried2?.snapshot?.nik, "3171010108000002");
  assert.equal(queried2?.snapshot?.winningItem?.formasi, "PENGADMINISTRASI PERKANTORAN | Kanwil");
  assert.equal(queried2?.snapshot?.responseText, JSON.stringify({ ok: true, id: "dl-dom-2", detail: "loaded" }));
});
