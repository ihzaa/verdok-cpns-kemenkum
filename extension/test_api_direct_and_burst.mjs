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
