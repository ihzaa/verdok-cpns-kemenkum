import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const totpCode = fs.readFileSync(path.join(__dirname, "totp_helper.js"), "utf8");
const bgCode = fs.readFileSync(path.join(__dirname, "background.js"), "utf8");
const reloginCode = fs.readFileSync(path.join(__dirname, "sso_relogin.js"), "utf8");

function loadTotpHelper() {
  const sandbox = {
    console,
    URL,
    Uint8Array,
    crypto: globalThis.crypto,
    setTimeout,
    clearTimeout,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(totpCode, sandbox, { filename: "totp_helper.js" });
  return sandbox.VerdokTotp;
}

function makeMemoryStorage() {
  const store = Object.create(null);
  return {
    _store: store,
    get(keys, cb) {
      const out = {};
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) {
        if (Object.prototype.hasOwnProperty.call(store, k)) {
          out[k] = structuredClone(store[k]);
        }
      }
      if (cb) cb(out);
      return Promise.resolve(out);
    },
    set(obj, cb) {
      for (const [k, v] of Object.entries(obj || {})) {
        store[k] = structuredClone(v);
      }
      if (cb) cb();
      return Promise.resolve();
    },
    remove(keys, cb) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) {
        delete store[k];
      }
      if (cb) cb();
      return Promise.resolve();
    },
  };
}

function loadBackgroundHarness() {
  const localStore = makeMemoryStorage();
  const sessionStore = makeMemoryStorage();
  const tabUpdates = [];
  const tabReloads = [];
  const broadcasts = [];
  let msgListener = null;
  let webRequestListener = null;

  const totpHelper = loadTotpHelper();
  const sandbox = {
    console,
    URL,
    atob,
    Uint8Array,
    Blob,
    FormData,
    AbortController,
    setTimeout,
    clearTimeout,
    Date,
    crypto: globalThis.crypto,
    VerdokTotp: totpHelper,
    fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
    chrome: {
      sidePanel: { setPanelBehavior: () => Promise.resolve() },
      storage: { local: localStore, session: sessionStore },
      tabs: {
        update(tabId, info, cb) {
          tabUpdates.push({ tabId, ...info });
          if (cb) cb();
          return Promise.resolve();
        },
        reload(tabId, _opts, cb) {
          tabReloads.push(tabId);
          if (cb) cb();
          return Promise.resolve();
        },
        query(_q, cb) {
          const tabs = [{ id: 10, url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-1" }];
          if (cb) cb(tabs);
          return Promise.resolve(tabs);
        },
        onRemoved: { addListener() {} },
      },
      webRequest: {
        onCompleted: {
          addListener(fn) {
            webRequestListener = fn;
          },
        },
      },
      runtime: {
        sendMessage(msg) {
          broadcasts.push(msg);
          return Promise.resolve();
        },
        onMessage: {
          addListener(fn) {
            msgListener = fn;
          },
        },
      },
    },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(bgCode, sandbox, { filename: "background.js" });

  function dispatch(msg, sender = {}) {
    return new Promise((resolve) => {
      let done = false;
      const keepOpen = msgListener(msg, sender, (resp) => {
        if (!done) {
          done = true;
          resolve(resp);
        }
      });
      if (!keepOpen && !done) {
        done = true;
        resolve(undefined);
      }
    });
  }

  return {
    dispatch,
    fireWebRequest: (details) => webRequestListener(details),
    localStore,
    sessionStore,
    tabUpdates,
    tabReloads,
    broadcasts,
  };
}

test("VerdokTotp matches RFC 6238 SHA-1 test vector and parses otpauth:// URIs", async () => {
  const totp = loadTotpHelper();
  // RFC 6238 test secret "12345678901234567890" -> Base32 "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"
  // At T = 59s -> 8-digit = 94287082, 6-digit = 287082
  const r1 = await totp.generateTotp("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", 59 * 1000);
  assert.equal(r1.ok, true);
  assert.equal(r1.code, "287082");
  assert.equal(r1.remainingSec, 1);

  const uri = "otpauth://totp/SSO%20MyASN:199501012020121001?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=BKN";
  const parsed = totp.extractTotpParams(uri);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.secret, "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
  assert.equal(parsed.issuer, "BKN");
  assert.equal(parsed.account, "199501012020121001");

  const bad = totp.extractTotpParams("not-valid-base32!!!");
  assert.equal(bad.ok, false);
});

test("VerdokTotp.generateTotpSafe waits across 30s boundary when remainingSec <= minRemainingSec", async () => {
  const totp = loadTotpHelper();
  let fakeNow = 59 * 1000; // 1s remaining before boundary at 60s
  const sleeps = [];
  const res = await totp.generateTotpSafe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", {
    minRemainingSec: 3,
    nowFn: () => fakeNow,
    sleepFn: async (ms) => {
      sleeps.push(ms);
      fakeNow += ms;
    },
  });
  assert.equal(res.ok, true);
  assert.equal(sleeps.length, 1);
  assert.ok(sleeps[0] >= 1000);
  assert.equal(res.remainingSec, 30);
});

test("background.js stores creds in local by default, migrates to session, and enforces strict origin isolation", async () => {
  const h = loadBackgroundHarness();
  const saved = await h.dispatch({
    type: "SSO_RELOGIN_SAVE_CONFIG",
    enabled: true,
    storageMode: "local",
    username: "199501012020121001",
    password: "secret-password",
    totpSecret: "JBSWY3DPEHPK3PXP",
  });
  assert.equal(saved.ok, true);
  assert.equal(saved.credsSummary.complete, true);
  assert.ok(h.localStore._store.verdokAutoReloginCreds, "must store in local by default");
  assert.equal(h.sessionStore._store.verdokAutoReloginCreds, undefined);

  // Switch to session mode -> migrates and wipes local
  const migrated = await h.dispatch({
    type: "SSO_RELOGIN_SAVE_CONFIG",
    enabled: true,
    storageMode: "session",
  });
  assert.equal(migrated.ok, true);
  assert.equal(h.localStore._store.verdokAutoReloginCreds, undefined);
  assert.ok(h.sessionStore._store.verdokAutoReloginCreds);

  // Unrelated host is rejected
  const evil = await h.dispatch(
    { type: "SSO_RELOGIN_REQUEST_STEP", step: "credentials", url: "https://evil.bkn.go.id/phish" },
    { tab: { id: 99, url: "https://evil.bkn.go.id/phish" } }
  );
  assert.equal(evil.action, "none");
  assert.equal(evil.username, undefined);
  assert.equal(evil.password, undefined);

  // verifikasi-sscasn.bkn.go.id /auth/login gets click_sso with ZERO credentials
  const loginStep = await h.dispatch(
    { type: "SSO_RELOGIN_REQUEST_STEP", step: "login_page", url: "https://verifikasi-sscasn.bkn.go.id/auth/login" },
    { tab: { id: 10, url: "https://verifikasi-sscasn.bkn.go.id/auth/login" } }
  );
  assert.equal(loginStep.action, "click_sso");
  assert.equal(loginStep.password, undefined);

  // Another tab requesting login while tab 10 owns mutex must wait
  const tab2 = await h.dispatch(
    { type: "SSO_RELOGIN_REQUEST_STEP", step: "login_page", url: "https://verifikasi-sscasn.bkn.go.id/auth/login" },
    { tab: { id: 11, url: "https://verifikasi-sscasn.bkn.go.id/auth/login" } }
  );
  assert.equal(tab2.action, "wait_other_tab");

  // sso-siasn.bkn.go.id OTP step receives only 6-digit code, NEVER raw totpSecret
  const otpStep = await h.dispatch(
    { type: "SSO_RELOGIN_REQUEST_STEP", step: "otp", stepKey: "exec-1", url: "https://sso-siasn.bkn.go.id/auth/realms/public-siasn/login-actions/authenticate" },
    { tab: { id: 10, url: "https://sso-siasn.bkn.go.id/auth/realms/public-siasn/login-actions/authenticate" } }
  );
  assert.equal(otpStep.action, "fill_otp");
  assert.match(otpStep.code, /^\d{6}$/);
  assert.equal(otpStep.totpSecret, undefined);
});

test("background.js triggers relogin on consecutive 502 (and resets on 200) and halts on Keycloak error", async () => {
  const h = loadBackgroundHarness();
  await h.dispatch({
    type: "SSO_RELOGIN_SAVE_CONFIG",
    enabled: true,
    storageMode: "local",
    autoReloginOn502: true,
    username: "199501012020121001",
    password: "secret-password",
    totpSecret: "JBSWY3DPEHPK3PXP",
  });

  // 1st 502 should NOT immediately navigate
  h.fireWebRequest({
    tabId: 10,
    type: "xmlhttprequest",
    statusCode: 502,
    url: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/verifikator/filter",
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(h.tabUpdates.length, 0);

  // HTTP 200 resets counter
  h.fireWebRequest({
    tabId: 10,
    type: "xmlhttprequest",
    statusCode: 200,
    url: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/verifikator/filter",
  });
  await new Promise((r) => setTimeout(r, 20));

  // Two consecutive 502s (same URL reported by webRequest + api_hook counts as 1; 2nd URL triggers)
  h.fireWebRequest({
    tabId: 10,
    type: "xmlhttprequest",
    statusCode: 502,
    url: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/verifikator/filter",
  });
  await new Promise((r) => setTimeout(r, 20));
  // Duplicate signal from api_hook for the same failed URL must be deduplicated
  const dup = await h.dispatch(
    {
      type: "SSO_RELOGIN_API_SIGNAL",
      status: 502,
      url: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/verifikator/filter",
    },
    { tab: { id: 10, url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-1" } }
  );
  assert.equal(dup.deduped, true);
  assert.equal(h.tabUpdates.length, 0);

  // Second consecutive 502 on another endpoint triggers navigation to /auth/login
  h.fireWebRequest({
    tabId: 10,
    type: "xmlhttprequest",
    statusCode: 502,
    url: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/verifikator/detail",
  });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(h.tabUpdates.length, 1);
  assert.equal(h.tabUpdates[0].url, "https://verifikasi-sscasn.bkn.go.id/auth/login");

  // Keycloak error halts auto-relogin cleanly
  await h.dispatch({
    type: "SSO_RELOGIN_REPORT_ERROR",
    reason: "Invalid username or password.",
  });
  const blocked = await h.dispatch(
    { type: "SSO_RELOGIN_REQUEST_STEP", step: "credentials", url: "https://sso-siasn.bkn.go.id/auth/realms/public-siasn/login-actions/authenticate" },
    { tab: { id: 10, url: "https://sso-siasn.bkn.go.id/auth/realms/public-siasn/login-actions/authenticate" } }
  );
  assert.equal(blocked.action, "blocked");
  assert.match(blocked.reason, /Invalid username or password/);
});

test("sso_relogin.js never interrupts OIDC #state=...&code=... callback on /auth/login", async () => {
  const sentMsgs = [];
  let btnClicked = false;
  const fakeBtn = {
    innerText: "Masuk dengan SSO MyASN",
    disabled: false,
    offsetParent: {},
    getBoundingClientRect: () => ({ width: 120, height: 36 }),
    click() {
      btnClicked = true;
    },
  };
  const fakeDoc = {
    body: { appendChild() {} },
    getElementById: () => null,
    createElement: () => ({ style: {}, textContent: "" }),
    querySelector: (sel) => (sel.includes("btn-login-sso") ? fakeBtn : null),
    querySelectorAll: () => [],
  };
  const sandbox = {
    console,
    document: fakeDoc,
    Event: class { constructor(t) { this.type = t; } },
    setTimeout: (fn) => { fn(); return 1; },
    setInterval: () => 1,
    chrome: {
      runtime: {
        sendMessage(msg, cb) {
          sentMsgs.push(msg);
          if (cb) cb({ ok: true, action: "click_sso" });
        },
      },
    },
    window: {
      location: {
        hostname: "verifikasi-sscasn.bkn.go.id",
        pathname: "/auth/login",
        search: "",
        hash: "#state=abc&session_state=def&code=xyz",
        href: "https://verifikasi-sscasn.bkn.go.id/auth/login#state=abc&session_state=def&code=xyz",
      },
      addEventListener() {},
      getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }),
    },
  };
  vm.runInNewContext(reloginCode, sandbox, { filename: "sso_relogin.js" });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(btnClicked, false, "Must NOT click SSO login during OIDC callback");
  assert.equal(
    sentMsgs.some((m) => m.type === "SSO_RELOGIN_REQUEST_STEP" && m.step === "login_page"),
    false
  );
});

test("background.js never double-clicks SSO when returning to /auth/login after keycloak-js strips #code=", async () => {
  const h = loadBackgroundHarness();
  await h.dispatch({
    type: "SSO_RELOGIN_SAVE_CONFIG",
    enabled: true,
    storageMode: "local",
    username: "199501012020121001",
    password: "secret-password",
    totpSecret: "JBSWY3DPEHPK3PXP",
  });

  // 1st visit to /auth/login clicks SSO once
  const step1 = await h.dispatch(
    { type: "SSO_RELOGIN_REQUEST_STEP", step: "login_page", url: "https://verifikasi-sscasn.bkn.go.id/auth/login" },
    { tab: { id: 10, url: "https://verifikasi-sscasn.bkn.go.id/auth/login" } }
  );
  assert.equal(step1.action, "click_sso");

  // Returning to /auth/login after keycloak-js strips #state=...&code=... must WAIT, NOT click again!
  const step2 = await h.dispatch(
    { type: "SSO_RELOGIN_REQUEST_STEP", step: "login_page", url: "https://verifikasi-sscasn.bkn.go.id/auth/login" },
    { tab: { id: 10, url: "https://verifikasi-sscasn.bkn.go.id/auth/login" } }
  );
  assert.equal(step2.action, "wait_callback");

  // Visiting "/" before Angular routes must NOT prematurely complete relogin
  const rootCheck = await h.dispatch(
    { type: "SSO_RELOGIN_REQUEST_STEP", step: "post_login_check", url: "https://verifikasi-sscasn.bkn.go.id/", hasAuthToken: false },
    { tab: { id: 10, url: "https://verifikasi-sscasn.bkn.go.id/" } }
  );
  assert.equal(rootCheck.action, "none");

  // Landing on /portal/... completes relogin cleanly
  const portalCheck = await h.dispatch(
    { type: "SSO_RELOGIN_REQUEST_STEP", step: "post_login_check", url: "https://verifikasi-sscasn.bkn.go.id/portal/dashboard", hasAuthToken: true },
    { tab: { id: 10, url: "https://verifikasi-sscasn.bkn.go.id/portal/dashboard" } }
  );
  assert.equal(portalCheck.action, "completed");
});

test("background.js ignores SSO_RELOGIN_REPORT_ERROR when disabled and rolls back missing SSO button", async () => {
  const h = loadBackgroundHarness();
  // Disabled by default -> error report from manual login must be ignored
  const ignored = await h.dispatch(
    { type: "SSO_RELOGIN_REPORT_ERROR", reason: "Invalid username or password." },
    { tab: { id: 10, url: "https://sso-siasn.bkn.go.id/auth/realms/public-siasn/login-actions/authenticate" } }
  );
  assert.equal(ignored.ignored, true);
  const stateAfterIgnored = await h.dispatch({ type: "SSO_RELOGIN_GET_STATE" });
  assert.equal(stateAfterIgnored.runtime.blockedReason, "");

  // Enable and test SSO button missing rollback
  await h.dispatch({
    type: "SSO_RELOGIN_SAVE_CONFIG",
    enabled: true,
    storageMode: "local",
    username: "199501012020121001",
    password: "secret-password",
    totpSecret: "JBSWY3DPEHPK3PXP",
  });
  const first = await h.dispatch(
    { type: "SSO_RELOGIN_REQUEST_STEP", step: "login_page", url: "https://verifikasi-sscasn.bkn.go.id/auth/login" },
    { tab: { id: 10, url: "https://verifikasi-sscasn.bkn.go.id/auth/login" } }
  );
  assert.equal(first.action, "click_sso");

  // Button not yet rendered -> rollback phase so retry clicks cleanly
  await h.dispatch(
    { type: "SSO_RELOGIN_SSO_BTN_MISSING" },
    { tab: { id: 10, url: "https://verifikasi-sscasn.bkn.go.id/auth/login" } }
  );
  const retry = await h.dispatch(
    { type: "SSO_RELOGIN_REQUEST_STEP", step: "login_page", url: "https://verifikasi-sscasn.bkn.go.id/auth/login" },
    { tab: { id: 10, url: "https://verifikasi-sscasn.bkn.go.id/auth/login" } }
  );
  assert.equal(retry.action, "click_sso");
});

test("background.js reloads waiting tabs immediately when owner tab completes relogin", async () => {
  const h = loadBackgroundHarness();
  await h.dispatch({
    type: "SSO_RELOGIN_SAVE_CONFIG",
    enabled: true,
    storageMode: "local",
    username: "199501012020121001",
    password: "secret-password",
    totpSecret: "JBSWY3DPEHPK3PXP",
  });
  const owner = await h.dispatch(
    { type: "SSO_RELOGIN_REQUEST_STEP", step: "login_page", url: "https://verifikasi-sscasn.bkn.go.id/auth/login" },
    { tab: { id: 10, url: "https://verifikasi-sscasn.bkn.go.id/auth/login" } }
  );
  assert.equal(owner.action, "click_sso");

  const waiter = await h.dispatch(
    { type: "SSO_RELOGIN_REQUEST_STEP", step: "login_page", url: "https://verifikasi-sscasn.bkn.go.id/auth/login" },
    { tab: { id: 22, url: "https://verifikasi-sscasn.bkn.go.id/auth/login" } }
  );
  assert.equal(waiter.action, "wait_other_tab");

  // Simulate OIDC token exchange completing on owner tab
  h.fireWebRequest({
    tabId: 10,
    type: "xmlhttprequest",
    statusCode: 200,
    url: "https://sso-siasn.bkn.go.id/auth/realms/public-siasn/protocol/openid-connect/token",
  });
  await new Promise((r) => setTimeout(r, 20));

  const done = await h.dispatch(
    { type: "SSO_RELOGIN_REQUEST_STEP", step: "post_login_check", url: "https://verifikasi-sscasn.bkn.go.id/portal/dashboard", hasAuthToken: true },
    { tab: { id: 10, url: "https://verifikasi-sscasn.bkn.go.id/portal/dashboard" } }
  );
  assert.equal(done.action, "completed");
  assert.deepEqual(h.tabReloads, [22]);
});
