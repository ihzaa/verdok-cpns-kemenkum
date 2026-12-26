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

function loadBackgroundHarness(opts = {}) {
  const localStore = opts.localStore || makeMemoryStorage();
  const sessionStore = opts.sessionStore || makeMemoryStorage();
  const tabUpdates = [];
  const tabReloads = [];
  const broadcasts = [];
  const tabMap = opts.tabsById || null;
  const FakeDate = opts.DateCtor || Date;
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
    Date: FakeDate,
    navigator: opts.navigator || { onLine: true },
    crypto: globalThis.crypto,
    VerdokTotp: totpHelper,
    fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
    chrome: {
      sidePanel: { setPanelBehavior: () => Promise.resolve() },
      storage: { local: localStore, session: sessionStore },
      tabs: {
        ...(tabMap
          ? {
              get(tabId, cb) {
                const t = tabMap[tabId] || null;
                if (cb) cb(t);
                return Promise.resolve(t);
              },
            }
          : {}),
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

test("background.js auto-clears rate_limit block after 5m, keeps auth block halted, and resets attempts on manual Relogin", async () => {
  let fakeNow = 1_700_000_000_000;
  class FakeDate extends Date {
    static now() {
      return fakeNow;
    }
  }
  const h = loadBackgroundHarness({ DateCtor: FakeDate });
  await h.dispatch({
    type: "SSO_RELOGIN_SAVE_CONFIG",
    enabled: true,
    storageMode: "local",
    username: "199501012020121001",
    password: "secret-password",
    totpSecret: "JBSWY3DPEHPK3PXP",
  });

  // Trigger 3 failed/expired relogin attempts within 5 minutes
  for (let i = 0; i < 3; i += 1) {
    const step = await h.dispatch(
      { type: "SSO_RELOGIN_REQUEST_STEP", step: "login_page", url: "https://verifikasi-sscasn.bkn.go.id/auth/login" },
      { tab: { id: 10, url: "https://verifikasi-sscasn.bkn.go.id/auth/login" } }
    );
    assert.equal(step.action, "click_sso");
    // Advance past 90s lock TTL so the next cycle starts fresh without completing
    fakeNow += 95 * 1000;
  }

  // 4th trigger hits rate_limit block
  const blocked = await h.dispatch(
    { type: "SSO_RELOGIN_REQUEST_STEP", step: "otp", stepKey: "exec-1", url: "https://sso-siasn.bkn.go.id/auth/realms/public-siasn/login-actions/authenticate" },
    { tab: { id: 10, url: "https://sso-siasn.bkn.go.id/auth/realms/public-siasn/login-actions/authenticate" } }
  );
  assert.equal(blocked.action, "blocked");
  const stBlocked = await h.dispatch({ type: "SSO_RELOGIN_GET_STATE" });
  assert.equal(stBlocked.runtime.blockedKind, "rate_limit");
  assert.ok(stBlocked.runtime.lastAttemptReason);

  // Manual Relogin resets attempts budget (does NOT immediately re-block on 4th try)
  const manual = await h.dispatch({ type: "SSO_RELOGIN_TRIGGER_NOW", tabId: 10 });
  assert.equal(manual.ok, true);
  const stAfterManual = await h.dispatch({ type: "SSO_RELOGIN_GET_STATE" });
  assert.equal(stAfterManual.runtime.blockedReason, "");
  assert.equal(stAfterManual.runtime.recentAttempts, 1);

  // Exhaust rate limit again and verify auto-clear after 5m cooldown
  fakeNow += 95 * 1000;
  for (let i = 0; i < 2; i += 1) {
    const step = await h.dispatch(
      { type: "SSO_RELOGIN_REQUEST_STEP", step: "login_page", url: "https://verifikasi-sscasn.bkn.go.id/auth/login" },
      { tab: { id: 10, url: "https://verifikasi-sscasn.bkn.go.id/auth/login" } }
    );
    assert.equal(step.action, "click_sso");
    fakeNow += 95 * 1000;
  }
  const blocked2 = await h.dispatch(
    { type: "SSO_RELOGIN_REQUEST_STEP", step: "otp", stepKey: "exec-2", url: "https://sso-siasn.bkn.go.id/auth/realms/public-siasn/login-actions/authenticate" },
    { tab: { id: 10, url: "https://sso-siasn.bkn.go.id/auth/realms/public-siasn/login-actions/authenticate" } }
  );
  assert.equal(blocked2.action, "blocked");

  // After 5m+1s, rate_limit auto-clears and OTP proceeds
  fakeNow += 5 * 60 * 1000 + 1000;
  const resumed = await h.dispatch(
    { type: "SSO_RELOGIN_REQUEST_STEP", step: "otp", stepKey: "exec-3", url: "https://sso-siasn.bkn.go.id/auth/realms/public-siasn/login-actions/authenticate" },
    { tab: { id: 10, url: "https://sso-siasn.bkn.go.id/auth/realms/public-siasn/login-actions/authenticate" } }
  );
  assert.equal(resumed.action, "fill_otp");

  // Hard Keycloak auth error NEVER auto-clears even after 1 hour
  await h.dispatch(
    { type: "SSO_RELOGIN_REPORT_ERROR", reason: "Invalid username or password." },
    { tab: { id: 10, url: "https://sso-siasn.bkn.go.id/auth/realms/public-siasn/login-actions/authenticate" } }
  );
  fakeNow += 60 * 60 * 1000;
  const stillBlocked = await h.dispatch(
    { type: "SSO_RELOGIN_REQUEST_STEP", step: "credentials", stepKey: "exec-4", url: "https://sso-siasn.bkn.go.id/auth/realms/public-siasn/login-actions/authenticate" },
    { tab: { id: 10, url: "https://sso-siasn.bkn.go.id/auth/realms/public-siasn/login-actions/authenticate" } }
  );
  assert.equal(stillBlocked.action, "blocked");
  assert.match(stillBlocked.reason, /Invalid username or password/);
});

test("background.js ignores abort/offline status=0, collapses simultaneous network blips, and dedupes interleaved 502s", async () => {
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

  // Aborted XHR/fetch reported as status=0 must be ignored
  const aborted = await h.dispatch(
    {
      type: "SSO_RELOGIN_API_SIGNAL",
      status: 0,
      url: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/verifikator/filter",
      message: "The user aborted a request.",
    },
    { tab: { id: 10, url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-1" } }
  );
  assert.equal(aborted.ignored, true);
  assert.equal(h.tabUpdates.length, 0);

  // Two simultaneous status=0 network errors on different endpoints count as 1 (not instant relogin)
  const net1 = await h.dispatch(
    {
      type: "SSO_RELOGIN_API_SIGNAL",
      status: 0,
      url: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/verifikator/filter",
      message: "Failed to fetch",
    },
    { tab: { id: 10, url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-1" } }
  );
  assert.equal(net1.counted, 1);
  const net2 = await h.dispatch(
    {
      type: "SSO_RELOGIN_API_SIGNAL",
      status: 0,
      url: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/take-detail/abc",
      message: "network error",
    },
    { tab: { id: 10, url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-1" } }
  );
  assert.equal(net2.deduped, true);
  assert.equal(h.tabUpdates.length, 0);

  // Reset on 200, then test interleaved real HTTP 502 dedupe for same URL
  await h.dispatch({ type: "SSO_RELOGIN_API_OK", url: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/verifikator/filter" });
  const u1 = "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/verifikator/filter";
  const u2 = "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/take-detail/1";
  h.fireWebRequest({ tabId: 10, type: "xmlhttprequest", statusCode: 502, url: u1 });
  await new Promise((r) => setTimeout(r, 15));
  const dup1 = await h.dispatch(
    { type: "SSO_RELOGIN_API_SIGNAL", status: 502, url: u1 },
    { tab: { id: 10, url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-1" } }
  );
  assert.equal(dup1.deduped, true);
  assert.equal(h.tabUpdates.length, 0);

  // 2nd distinct URL triggers relogin
  h.fireWebRequest({ tabId: 10, type: "xmlhttprequest", statusCode: 502, url: u2 });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(h.tabUpdates.length, 1);

  // Null tabId 401 must skip without burning an attempt
  const h2 = loadBackgroundHarness();
  await h2.dispatch({
    type: "SSO_RELOGIN_SAVE_CONFIG",
    enabled: true,
    storageMode: "local",
    username: "199501012020121001",
    password: "secret-password",
    totpSecret: "JBSWY3DPEHPK3PXP",
  });
  h2.fireWebRequest({
    tabId: -1,
    type: "xmlhttprequest",
    statusCode: 401,
    url: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/verifikator/filter",
  });
  await new Promise((r) => setTimeout(r, 20));
  const stNull = await h2.dispatch({ type: "SSO_RELOGIN_GET_STATE" });
  assert.equal(stNull.runtime.recentAttempts, 0);
  assert.equal(stNull.runtime.active, false);
});

test("background.js prevents premature completion without token, refreshes lock TTL on SSO steps, and redirects waiting login tabs", async () => {
  let fakeNow = 1_700_000_000_000;
  class FakeDate extends Date {
    static now() {
      return fakeNow;
    }
  }
  const listUrl = "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-1";
  const h = loadBackgroundHarness({
    DateCtor: FakeDate,
    tabsById: {
      10: { id: 10, url: "https://verifikasi-sscasn.bkn.go.id/auth/login" },
      22: { id: 22, url: "https://verifikasi-sscasn.bkn.go.id/auth/login" },
    },
  });
  await h.dispatch({
    type: "SSO_RELOGIN_SAVE_CONFIG",
    enabled: true,
    storageMode: "local",
    autoReturnToList: true,
    username: "199501012020121001",
    password: "secret-password",
    totpSecret: "JBSWY3DPEHPK3PXP",
  });
  await h.dispatch(
    { type: "SSO_RELOGIN_REMEMBER_LIST_URL", url: listUrl },
    { tab: { id: 10, url: listUrl } }
  );

  // Tab 10 starts, Tab 22 waits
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

  // Slow credentials step at +60s refreshes startedAt
  fakeNow += 60 * 1000;
  const credsStep = await h.dispatch(
    { type: "SSO_RELOGIN_REQUEST_STEP", step: "credentials", stepKey: "c1", url: "https://sso-siasn.bkn.go.id/auth/realms/public-siasn/login-actions/authenticate" },
    { tab: { id: 10, url: "https://sso-siasn.bkn.go.id/auth/realms/public-siasn/login-actions/authenticate" } }
  );
  assert.equal(credsStep.action, "fill_credentials");

  // Slow OTP step at +120s total (60s after credentials) keeps lock alive and does NOT count as 2nd attempt
  fakeNow += 60 * 1000;
  const otpStep = await h.dispatch(
    { type: "SSO_RELOGIN_REQUEST_STEP", step: "otp", stepKey: "o1", url: "https://sso-siasn.bkn.go.id/auth/realms/public-siasn/login-actions/authenticate" },
    { tab: { id: 10, url: "https://sso-siasn.bkn.go.id/auth/realms/public-siasn/login-actions/authenticate" } }
  );
  assert.equal(otpStep.action, "fill_otp");
  const stMid = await h.dispatch({ type: "SSO_RELOGIN_GET_STATE" });
  assert.equal(stMid.runtime.recentAttempts, 1);

  // Landing on /portal/... with NO token and NO 2xx OIDC exchange must NOT complete prematurely
  const noTok = await h.dispatch(
    { type: "SSO_RELOGIN_REQUEST_STEP", step: "post_login_check", url: "https://verifikasi-sscasn.bkn.go.id/portal/dashboard", hasAuthToken: false },
    { tab: { id: 10, url: "https://verifikasi-sscasn.bkn.go.id/portal/dashboard" } }
  );
  assert.equal(noTok.action, "none");
  assert.equal(h.tabUpdates.length, 0);
  assert.equal(h.tabReloads.length, 0);

  // Failed token exchange (400) must NOT mark oidcTokenAt
  h.fireWebRequest({
    tabId: 10,
    type: "xmlhttprequest",
    statusCode: 400,
    url: "https://sso-siasn.bkn.go.id/auth/realms/public-siasn/protocol/openid-connect/token",
  });
  await new Promise((r) => setTimeout(r, 15));
  const stillNoTok = await h.dispatch(
    { type: "SSO_RELOGIN_REQUEST_STEP", step: "post_login_check", url: "https://verifikasi-sscasn.bkn.go.id/portal/dashboard", hasAuthToken: false },
    { tab: { id: 10, url: "https://verifikasi-sscasn.bkn.go.id/portal/dashboard" } }
  );
  assert.equal(stillNoTok.action, "none");

  // 2xx OIDC token exchange completes and navigates waiting /auth/login tab directly to listUrl (no reload cascade)
  h.fireWebRequest({
    tabId: 10,
    type: "xmlhttprequest",
    statusCode: 200,
    url: "https://sso-siasn.bkn.go.id/auth/realms/public-siasn/protocol/openid-connect/token",
  });
  await new Promise((r) => setTimeout(r, 15));
  const done = await h.dispatch(
    { type: "SSO_RELOGIN_REQUEST_STEP", step: "post_login_check", url: "https://verifikasi-sscasn.bkn.go.id/portal/dashboard", hasAuthToken: false },
    { tab: { id: 10, url: "https://verifikasi-sscasn.bkn.go.id/portal/dashboard" } }
  );
  assert.equal(done.action, "return_to_list");
  assert.equal(h.tabReloads.length, 0);
  assert.deepEqual(h.tabUpdates, [{ tabId: 22, url: listUrl }]);
});

test("background.js ensureRuntimeLoaded serializes concurrent MV3 wake-up calls", async () => {
  let resolveGet = null;
  const sessionStore = {
    _store: {
      verdokAutoReloginRuntime: {
        active: true,
        ownerTabId: 10,
        startedAt: Date.now(),
        phase: "credentials_submitted",
        attempts: [Date.now()],
        waitingTabIds: [],
        blockedReason: "",
      },
    },
    get(keys, cb) {
      const list = Array.isArray(keys) ? keys : [keys];
      if (list.includes("verdokAutoReloginRuntime") && !resolveGet) {
        return new Promise((resolve) => {
          resolveGet = () => {
            const out = { verdokAutoReloginRuntime: structuredClone(this._store.verdokAutoReloginRuntime) };
            if (cb) cb(out);
            resolve(out);
          };
        });
      }
      const out = {};
      for (const k of list) {
        if (Object.prototype.hasOwnProperty.call(this._store, k)) {
          out[k] = structuredClone(this._store[k]);
        }
      }
      if (cb) cb(out);
      return Promise.resolve(out);
    },
    set(obj, cb) {
      Object.assign(this._store, structuredClone(obj));
      if (cb) cb();
      return Promise.resolve();
    },
    remove(_k, cb) {
      if (cb) cb();
      return Promise.resolve();
    },
  };
  const h = loadBackgroundHarness({ sessionStore });
  const p1 = h.dispatch({ type: "SSO_RELOGIN_GET_STATE" });
  const p2 = h.dispatch({ type: "SSO_RELOGIN_GET_STATE" });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(typeof resolveGet, "function");
  resolveGet();
  const [s1, s2] = await Promise.all([p1, p2]);
  assert.equal(s1.runtime.active, true);
  assert.equal(s2.runtime.active, true);
  assert.equal(s1.runtime.ownerTabId, 10);
  assert.equal(s2.runtime.ownerTabId, 10);
  assert.equal(s2.runtime.recentAttempts, 1);
});
