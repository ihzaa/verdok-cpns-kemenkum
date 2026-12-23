import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const __dirname = path.dirname(new URL(import.meta.url).pathname);
const observerCode = fs.readFileSync(path.join(__dirname, "api_hook.js"), "utf8");
const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "manifest.json"), "utf8"));

function createHarness(initialHref = "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/abc123") {
  const postedMessages = [];
  const sessionStore = new Map();
  const realXhrCalls = [];
  const realFetchCalls = [];

  class FakeXHR {
    constructor() {
      this._listeners = {};
      this.status = 0;
      this.responseType = "";
      this.response = null;
      this.responseText = "";
    }
    addEventListener(type, fn) {
      if (!this._listeners[type]) this._listeners[type] = [];
      this._listeners[type].push(fn);
    }
    dispatchEvent(ev) {
      for (const fn of this._listeners[ev.type] || []) fn.call(this, ev);
    }
    open(method, url) {
      this._method = method;
      this._url = url;
    }
    send(body) {
      realXhrCalls.push({ xhr: this, method: this._method, url: this._url, body });
    }
  }

  const parsedUrl = new URL(initialHref);
  const win = {
    location: {
      href: initialHref,
      search: parsedUrl.search,
      hash: parsedUrl.hash,
    },
    sessionStorage: {
      getItem: (k) => (sessionStore.has(k) ? sessionStore.get(k) : null),
      setItem: (k, v) => sessionStore.set(k, String(v)),
      removeItem: (k) => sessionStore.delete(k),
    },
    postMessage: (msg) => {
      postedMessages.push(msg);
    },
    fetch: async (url, init) => {
      realFetchCalls.push({ url: String(url), init });
      return new Response("{}", { status: 200 });
    },
    addEventListener: () => {},
  };

  const ctx = vm.createContext({
    window: win,
    XMLHttpRequest: FakeXHR,
    Response,
    Event,
    URL,
    JSON,
    Date,
    Object,
    Array,
    String,
    Number,
    Boolean,
    RegExp,
    Math,
    Promise,
    console,
    setTimeout,
    clearTimeout,
  });

  vm.runInContext(observerCode, ctx);
  return { win, FakeXHR, postedMessages, sessionStore, realXhrCalls, realFetchCalls };
}

test("manifest.json loads observer script in MAIN world at document_start", () => {
  const mainScript = manifest.content_scripts.find(
    (c) => Array.isArray(c.js) && c.js.includes("api_hook.js")
  );
  assert.ok(mainScript, "api_hook.js must be declared in manifest.json content_scripts");
  assert.equal(mainScript.world, "MAIN");
  assert.equal(mainScript.run_at, "document_start");
});

test("captures OIDC callback timestamp and error before router strips URL", () => {
  const h = createHarness(
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/abc#state=s1&code=c1&error=access_denied"
  );
  assert.ok(Number(h.sessionStore.get("__verdokOidcCallbackAt")) > 0);
  assert.equal(h.sessionStore.get("__verdokOidcError"), "access_denied");
});

test("observes XHR filter items for lock badges and take-detail failures without initiating requests", () => {
  const h = createHarness();
  const filterXhr = new h.FakeXHR();
  filterXhr.open("POST", "https://verifikasi-sscasn.bkn.go.id/verifikasi/api/verifikasi/verifikator/filter-v2");
  filterXhr.send("{}");
  assert.equal(h.realXhrCalls.length, 1);
  assert.equal(h.realFetchCalls.length, 0);

  filterXhr.status = 200;
  filterXhr.responseText = JSON.stringify({
    data: [
      { id: "row-1", noRegister: "1001", pendaftarId: { nik: "1111111111111111", nama: "BUDI" }, verifikatorNama: "SITI" },
      { id: "row-2", noRegister: "1002", pendaftarId: { nik: "2222222222222222", nama: "ANI" } },
    ],
  });
  filterXhr.dispatchEvent(new Event("loadend"));

  const batchLock = h.postedMessages.find((m) => m.type === "VERDOK_API_CARDS_LOCKED");
  assert.ok(batchLock);
  assert.equal(batchLock.items.length, 1);
  assert.equal(batchLock.items[0].lockedBy, "SITI");

  const tdXhr = new h.FakeXHR();
  tdXhr.open("GET", "https://verifikasi-sscasn.bkn.go.id/verifikasi/api/verifikasi/take-detail/row-2");
  tdXhr.send();
  tdXhr.status = 400;
  tdXhr.responseText = JSON.stringify({ message: "Sedang diverifikasi oleh verifikator lain, ANDI" });
  tdXhr.dispatchEvent(new Event("loadend"));

  const singleLock = h.postedMessages.find((m) => m.type === "VERDOK_API_CARD_LOCKED");
  assert.ok(singleLock);
  assert.equal(singleLock.nik, "2222222222222222");
  assert.equal(singleLock.lockedBy, "ANDI");
  assert.equal(h.realFetchCalls.length, 0);
});

test("forwards 401/502 auth signals and subsequent 200 recovery", () => {
  const h = createHarness();
  const tdXhr = new h.FakeXHR();
  tdXhr.open("GET", "https://verifikasi-sscasn.bkn.go.id/verifikasi/api/verifikasi/take-detail/row-9");
  tdXhr.send();
  tdXhr.status = 502;
  tdXhr.responseText = "Bad Gateway";
  tdXhr.dispatchEvent(new Event("loadend"));

  const issue = h.postedMessages.find((m) => m.type === "VERDOK_API_AUTH_ISSUE");
  assert.ok(issue);
  assert.equal(issue.status, 502);

  const okXhr = new h.FakeXHR();
  okXhr.open("POST", "https://verifikasi-sscasn.bkn.go.id/verifikasi/api/verifikasi/verifikator/filter");
  okXhr.send("{}");
  okXhr.status = 200;
  okXhr.responseText = "[]";
  okXhr.dispatchEvent(new Event("loadend"));

  const okMsg = h.postedMessages.find((m) => m.type === "VERDOK_API_AUTH_OK");
  assert.ok(okMsg);
});
