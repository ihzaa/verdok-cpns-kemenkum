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
