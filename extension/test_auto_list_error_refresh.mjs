import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const contentCode = fs.readFileSync(path.join(__dirname, "content.js"), "utf8");
const rulesEngineCode = fs.readFileSync(path.join(__dirname, "rules_engine.js"), "utf8");
const sidepanelCode = fs.readFileSync(path.join(__dirname, "sidepanel.js"), "utf8");
const RULES = JSON.parse(fs.readFileSync(path.join(__dirname, "rules_2026.json"), "utf8"));

class StubEl {
  constructor(tag, attrs = {}) {
    this.tagName = tag.toUpperCase();
    this.nodeType = 1;
    this.attrs = {};
    this.children = [];
    this.parentElement = null;
    this.innerText = attrs.innerText || "";
    this.textContent = attrs.textContent || attrs.innerText || "";
    this.offsetParent = attrs.hidden ? null : {};
    this.disabled = Boolean(attrs.disabled);
    this.hidden = Boolean(attrs.hiddenAttr);
    this.dataset = { ...(attrs.dataset || {}) };
    this.style = { ...(attrs.style || {}) };
    this.value = attrs.value || "";
    this.options = attrs.options || [];
    this.selectedIndex = 0;
    this.checked = Boolean(attrs.checked);
    this.clicks = 0;
    this.onClick = attrs.onClick || null;
    this.classList = {
      _set: new Set((attrs.className || "").split(/\s+/).filter(Boolean)),
      contains(c) { return this._set.has(c); },
      add(c) { this._set.add(c); },
      remove(c) { this._set.delete(c); },
      toggle(c, force) {
        const has = this._set.has(c);
        const next = typeof force === "boolean" ? force : !has;
        if (next) this._set.add(c);
        else this._set.delete(c);
        return next;
      },
    };
    for (const [k, v] of Object.entries(attrs)) {
      if (["innerText", "textContent", "className", "hidden", "hiddenAttr", "disabled", "dataset", "style", "onClick", "value", "options", "checked"].includes(k)) continue;
      this.attrs[k] = String(v);
    }
  }
  get id() { return this.attrs.id || ""; }
  set id(v) { this.attrs.id = String(v); }
  get className() { return Array.from(this.classList._set).join(" "); }
  set className(v) { this.classList._set = new Set(String(v || "").split(/\s+/).filter(Boolean)); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
  appendChild(ch) { ch.parentElement = this; this.children.push(ch); return ch; }
  prepend(ch) { ch.parentElement = this; this.children.unshift(ch); return ch; }
  scrollIntoView() {}
  dispatchEvent() {}
  click() {
    this.clicks += 1;
    if (this.onClick) this.onClick(this);
  }
  closest(selList) {
    const parts = selList.split(",").map((s) => s.trim()).filter(Boolean);
    let cur = this;
    while (cur) {
      for (const s of parts) {
        if (s === '[class*="verdok-"]' && cur.className.includes("verdok-")) return cur;
        if (s === ".verdok-formasi-badge" && cur.classList.contains("verdok-formasi-badge")) return cur;
        if (s === ".verdok-card-umum" && cur.classList.contains("verdok-card-umum")) return cur;
        if (s === ".verdok-card-khusus" && cur.classList.contains("verdok-card-khusus")) return cur;
        if (/^[a-z0-9-]+$/i.test(s) && cur.tagName === s.toUpperCase()) return cur;
        if (s === '[role="button"]' && cur.getAttribute("role") === "button") return cur;
        if (s === '[role="dialog"]' && cur.getAttribute("role") === "dialog") return cur;
        if (s === '[role="alertdialog"]' && cur.getAttribute("role") === "alertdialog") return cur;
      }
      cur = cur.parentElement;
    }
    return null;
  }
  contains(other) {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }
  querySelectorAll(selList) {
    const out = [];
    const matchSingle = (el, s) => {
      s = s.trim();
      if (!s) return false;
      if (/^[a-z0-9-]+$/i.test(s)) return el.tagName === s.toUpperCase();
      if (s === '[role="alert"]') return el.getAttribute("role") === "alert";
      if (s === '[role="alertdialog"]') return el.getAttribute("role") === "alertdialog";
      if (s === '[role="progressbar"]') return el.getAttribute("role") === "progressbar";
      if (s === 'a[role="button"]' || s === '[role="button"]') return el.getAttribute("role") === "button";
      if (s === ".toast-error") return el.classList.contains("toast-error");
      if (s === ".ngx-toastr") return el.classList.contains("ngx-toastr");
      if (s === ".alert-danger") return el.classList.contains("alert-danger");
      if (s === ".MuiCircularProgress-root") return el.classList.contains("MuiCircularProgress-root");
      if (s === ".MuiLinearProgress-root") return el.classList.contains("MuiLinearProgress-root");
      if (s === ".mat-progress-spinner") return el.classList.contains("mat-progress-spinner");
      if (s === ".mat-mdc-progress-spinner") return el.classList.contains("mat-mdc-progress-spinner");
      if (s === ".spinner-border") return el.classList.contains("spinner-border");
      if (s === '[class*="toast" i]') return /toast/i.test(el.className);
      if (s === '[class*="alert" i]') return /alert/i.test(el.className);
      return false;
    };
    const matchAny = (el) => selList.split(",").some((p) => matchSingle(el, p));
    const walk = (n) => {
      for (const ch of n.children) {
        if (matchAny(ch)) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

function createContentHarness(body, url, opts = {}) {
  let listener = null;
  let reloadCount = 0;
  let now = opts.initialNow || 100000;
  const observers = [];
  const sentRuntimeMessages = [];
  const docListeners = {};
  class MockDate extends Date {
    constructor(...args) {
      super(...(args.length ? args : [now]));
    }
    static now() { return now; }
  }
  const head = new StubEl("head");
  const doc = {
    body,
    head,
    title: "SSCASN Verifikator",
    createElement: (t) => new StubEl(t),
    contains: (el) => body.contains(el),
    getElementById: () => null,
    querySelector: (s) => body.querySelector(s),
    querySelectorAll: (s) => body.querySelectorAll(s),
    addEventListener: (evt, fn) => {
      docListeners[evt] = docListeners[evt] || [];
      docListeners[evt].push(fn);
    },
  };
  const win = {
    location: {
      href: url,
      reload: () => { reloadCount += 1; },
    },
    HTMLTextAreaElement: { prototype: {} },
    getComputedStyle: (el) => ({
      display: el.style?.display || "block",
      visibility: el.style?.visibility || "visible",
      opacity: el.style?.opacity || "1",
      position: el.style?.position || "static",
    }),
  };
  const sandbox = {
    Date: MockDate,
    window: win,
    document: doc,
    chrome: {
      storage: { local: { get(_k, cb) { cb({}); }, set() {}, remove() {} } },
      runtime: {
        onMessage: { addListener(fn) { listener = fn; } },
        sendMessage: (msg) => {
          sentRuntimeMessages.push(msg);
          if (opts.onRuntimeSendMessage) return Promise.resolve(opts.onRuntimeSendMessage(msg));
          return Promise.resolve({});
        },
      },
    },
    MutationObserver: class {
      constructor(cb) {
        this.cb = cb;
        this.active = false;
        observers.push(this);
      }
      observe() { this.active = true; }
      disconnect() { this.active = false; }
    },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    URL,
    Event: class {},
    MouseEvent: class {},
    KeyboardEvent: class {},
  };
  vm.runInNewContext(contentCode, sandbox);
  const dispatch = (msg) =>
    new Promise((resolve) => {
      let done = false;
      const ret = listener(msg, {}, (resp) => {
        done = true;
        resolve(resp);
      });
      if (!ret && !done) resolve(undefined);
    });
  return {
    dispatch,
    win,
    getReloadCount: () => reloadCount,
    sentRuntimeMessages,
    advanceMs: (ms) => { now += ms; },
    simulateClick: (target) => {
      const evt = { target, preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} };
      for (const fn of docListeners.click || []) fn(evt);
    },
    triggerMutations: (mutations) => {
      for (const obs of observers) {
        if (obs.active) obs.cb(mutations);
      }
    },
  };
}

function makeSltaCard(nik, reg = "3038128475552443") {
  const card = new StubEl("div", {
    className: "verdok-card-umum",
    innerText: `PELAMAR ${nik}\nPENGADMINISTRASI PERKANTORAN\nNIK: ${nik}\nNomor Registrasi: ${reg}\nVERIFIKASI`,
  });
  const btn = new StubEl("button", { innerText: "VERIFIKASI" });
  card.appendChild(btn);
  return { card, btn };
}

test("content.js roams across cards via excludeNiks, acks fading ERROR toast without false re-trigger on Card 2, and reports total vs available cards", async () => {
  const body = new StubEl("body", {
    innerText: "Filter Data: Status: BELUM_VERIFIKASI Jabatan: PENGADMINISTRASI PERKANTORAN Jenis Formasi: UMUM",
  });
  const refreshBtn = new StubEl("button", { innerText: "Refresh" });
  const c1 = makeSltaCard("3317106207030001", "3038128475552441");
  const c2 = makeSltaCard("3317106207030002", "3038128475552442");
  const c3 = makeSltaCard("3317106207030003", "3038128475552443");
  const toast1 = new StubEl("div", {
    className: "ngx-toastr toast-error",
    role: "alert",
    hidden: true, // simulates position:fixed offsetParent === null
    style: { position: "fixed" },
    innerText: "ERROR\nPendaftar ini sedang diverifikasi oleh verifikator lain, MUH. TAUFIQ HARDIYANTO UMAR",
  });
  body.appendChild(refreshBtn);
  body.appendChild(c1.card);
  body.appendChild(c2.card);
  body.appendChild(c3.card);
  body.appendChild(toast1);

  const { dispatch } = createContentHarness(
    body,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026"
  );

  // 1. State reports fixed toast + 3 cards
  const st1 = await dispatch({ type: "GET_SSCASN_PAGE_STATE", mode: "slta", excludeNiks: [] });
  assert.equal(st1.state.totalSltaCardCount, 3);
  assert.equal(st1.state.sltaCardCount, 3);
  assert.equal(st1.state.topApplicantNik, "3317106207030001");
  assert.match(st1.state.listError, /diverifikasi oleh verifikator lain/i);

  // 2. ACK_LIST_ERROR suppresses toast1 without clicking Refresh yet
  const ackResp = await dispatch({ type: "ACK_LIST_ERROR" });
  assert.equal(ackResp.ok, true);
  assert.equal(ackResp.acked, true);
  assert.equal(refreshBtn.clicks, 0);

  // 3. Passing excludeNiks=[NIK1] exposes Card 2 (NIK2) and clicks Card 2 instead of Card 1
  const st2 = await dispatch({
    type: "GET_SSCASN_PAGE_STATE",
    mode: "slta",
    excludeNiks: ["3317106207030001"],
  });
  assert.equal(st2.state.listError, "", "acked toast1 must stay suppressed while still fading");
  assert.equal(st2.state.totalSltaCardCount, 3);
  assert.equal(st2.state.sltaCardCount, 2);
  assert.equal(st2.state.topApplicantNik, "3317106207030002");

  const click2 = await dispatch({
    type: "CLICK_TOP_SLTA_VERIFIKASI",
    excludeNiks: ["3317106207030001"],
  });
  assert.equal(click2.ok, true);
  assert.equal(click2.nik, "3317106207030002");
  assert.equal(c1.btn.clicks, 0);
  assert.equal(c2.btn.clicks, 1);

  // 4. Even while toast1 is still in DOM, a brand-new toast2 for Card 2 IS detected!
  const toast2 = new StubEl("div", {
    className: "ngx-toastr toast-error",
    role: "alert",
    hidden: true,
    style: { position: "fixed" },
    innerText: "ERROR\nPendaftar ini sedang diverifikasi oleh verifikator lain, VERIFIKATOR B",
  });
  body.appendChild(toast2);
  const stAfterClick2 = await dispatch({
    type: "GET_SSCASN_PAGE_STATE",
    mode: "slta",
    excludeNiks: ["3317106207030001"],
  });
  assert.match(stAfterClick2.state.listError, /VERIFIKATOR B/i);

  // 5. When all 3 cards are in excludeNiks, sltaCardCount === 0 while totalSltaCardCount === 3
  const stAllSkipped = await dispatch({
    type: "GET_SSCASN_PAGE_STATE",
    mode: "slta",
    excludeNiks: ["3317106207030001", "3317106207030002", "3317106207030003"],
  });
  assert.equal(stAllSkipped.state.totalSltaCardCount, 3);
  assert.equal(stAllSkipped.state.sltaCardCount, 0);

  // 6. CLICK_SSCASN_REFRESH_BUTTON clicks Refresh cleanly
  const refResp = await dispatch({ type: "CLICK_SSCASN_REFRESH_BUTTON" });
  assert.equal(refResp.ok, true);
  assert.equal(refreshBtn.clicks, 1);
});

test("content.js CLICK_SSCASN_REFRESH_BUTTON is blocked on /detail pages", async () => {
  const body = new StubEl("body", {});
  const refreshBtn = new StubEl("button", { innerText: "Refresh" });
  body.appendChild(refreshBtn);

  const { dispatch } = createContentHarness(
    body,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026/detail"
  );
  const resp = await dispatch({ type: "CLICK_SSCASN_REFRESH_BUTTON" });
  assert.equal(resp.ok, false);
  assert.equal(refreshBtn.clicks, 0);
});

function buildAutoOrchestratorHarness({ onMessage, onFetch }) {
  const elements = new Map();
  const getEl = (id) => {
    if (!elements.has(id)) {
      const el = new StubEl("div", { id });
      el.innerHTML = "";
      el.listeners = {};
      el.addEventListener = (evt, fn) => {
        el.listeners[evt] = el.listeners[evt] || [];
        el.listeners[evt].push(fn);
      };
      elements.set(id, el);
    }
    return elements.get(id);
  };
  getEl("inFormasi").value = "Umum";
  getEl("chkAutoHighlightDocs").checked = false;

  let intervalCb = null;
  let intervalMs = 0;
  let now = 100000;
  let runtimeListener = null;
  class MockDate extends Date {
    constructor(...args) {
      super(...(args.length ? args : [now]));
    }
    static now() { return now; }
  }

  const sentMessages = [];
  const sandbox = {
    Date: MockDate,
    window: { RULES_2026: RULES },
    document: {
      getElementById: (id) => getEl(id),
      createElement: (tag) => {
        const el = new StubEl(tag);
        el.listeners = {};
        el.addEventListener = (evt, fn) => {
          el.listeners[evt] = el.listeners[evt] || [];
          el.listeners[evt].push(fn);
        };
        return el;
      },
      querySelectorAll: () => [],
    },
    AbortSignal: { timeout: () => undefined },
    chrome: {
      runtime: {
        getURL: (p) => p,
        onMessage: { addListener: (fn) => { runtimeListener = fn; } },
      },
      storage: { local: { get: (_k, cb) => cb?.({}), set: () => {} } },
      tabs: {
        query: async () => [{ id: 101, url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026" }],
        sendMessage: async (_tabId, msg) => {
          sentMessages.push(msg);
          return onMessage(msg);
        },
      },
      scripting: { executeScript: async () => {} },
    },
    fetch: async (url, init) => {
      if (onFetch) {
        const custom = await onFetch(url, init);
        if (custom !== undefined) return custom;
      }
      if (String(url).includes("rules_2026.json")) return { ok: true, json: async () => RULES };
      if (String(url).endsWith("/health")) return { ok: true, json: async () => ({ status: "ok", warmed: true, engine: "paddle" }) };
      if (String(url).endsWith("/pelamar/status")) return { ok: true, json: async () => ({ loaded: false }) };
      return { ok: true, json: async () => ({ ok: true }) };
    },
    setTimeout,
    clearTimeout,
    setInterval: (fn, ms) => {
      if (ms > 0 && ms < 1000) {
        intervalCb = fn;
        intervalMs = ms;
      }
      return 1;
    },
    clearInterval: () => { intervalCb = null; },
    performance: { now: () => 0 },
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(rulesEngineCode, ctx);
  vm.runInContext(sidepanelCode, ctx);

  return {
    getEl,
    sentMessages,
    getPollIntervalMs: () => intervalMs,
    sendRuntimeEvent: (msg) => { if (runtimeListener) runtimeListener(msg); },
    advanceMs: (ms) => { now += ms; },
    tick: async () => {
      if (intervalCb) await intervalCb();
    },
    startAuto: async () => {
      await new Promise((r) => setTimeout(r, 25));
      getEl("btnToggleAutoSlta").listeners.click[0]();
      await new Promise((r) => setTimeout(r, 15));
    },
  };
}

test("sidepanel.js Auto SLTA uses <=100ms polling and roams Card 1 -> Card 2 -> Card 3 in the same tick when locked", async () => {
  const pool = ["3317106207030001", "3317106207030002", "3317106207030003"];
  let activeToast = "";
  let onDetailNik = "";
  const clickedNiks = [];

  const h = buildAutoOrchestratorHarness({
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        if (onDetailNik) {
          return {
            ok: true,
            state: {
              pageType: "detail",
              detailReady: false,
              applicantKey: onDetailNik,
              isSltaDetail: true,
            },
          };
        }
        const excl = new Set(msg.excludeNiks || []);
        const avail = pool.filter((n) => !excl.has(n));
        return {
          ok: true,
          state: {
            pageType: "list",
            filterActive: true,
            totalSltaCardCount: pool.length,
            sltaCardCount: avail.length,
            topApplicantNik: avail[0] || "",
            listError: activeToast,
          },
        };
      }
      if (msg.type === "ACK_LIST_ERROR") {
        activeToast = "";
        return { ok: true, acked: true };
      }
      if (msg.type === "CLICK_TOP_SLTA_VERIFIKASI") {
        const excl = new Set(msg.excludeNiks || []);
        const target = pool.find((n) => !excl.has(n));
        clickedNiks.push(target);
        if (target === "3317106207030001" || target === "3317106207030002") {
          activeToast = "ERROR Pendaftar ini sedang diverifikasi oleh verifikator lain, MUH. TAUFIQ";
        } else if (target === "3317106207030003") {
          onDetailNik = target;
        }
        return { ok: true, nik: target };
      }
      return { ok: true };
    },
  });

  // Tick 1: tries Card 1 -> Card 1 triggers ERROR toast
  await h.startAuto();
  assert.ok(h.getPollIntervalMs() > 0 && h.getPollIntervalMs() <= 100, `expected <=100ms poll, got ${h.getPollIntervalMs()}`);
  assert.deepEqual(clickedNiks, ["3317106207030001"]);

  // Tick 2 (after 90ms): skips Card 1 AND immediately clicks Card 2 in the same tick!
  h.advanceMs(90);
  await h.tick();
  assert.equal(h.sentMessages.filter((m) => m.type === "CLICK_SSCASN_REFRESH_BUTTON").length, 0);
  assert.equal(h.sentMessages.filter((m) => m.type === "RELOAD_SSCASN_PAGE").length, 0);
  assert.deepEqual(clickedNiks, ["3317106207030001", "3317106207030002"]);

  // Tick 3 (after 90ms): skips Card 2 AND immediately clicks Card 3 -> opens /detail!
  h.advanceMs(90);
  await h.tick();
  assert.deepEqual(clickedNiks, ["3317106207030001", "3317106207030002", "3317106207030003"]);
  assert.equal(h.sentMessages.filter((m) => m.type === "CLICK_SSCASN_REFRESH_BUTTON").length, 0);
  assert.equal(h.sentMessages.filter((m) => m.type === "RELOAD_SSCASN_PAGE").length, 0);
});

test("sidepanel.js Auto SLTA always uses Refresh button across sweeps without periodic full page reload, and pauses after 1000 sweeps", async () => {
  const pool = ["3317100000000001", "3317100000000002"];
  let activeToast = "";

  const h = buildAutoOrchestratorHarness({
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        const excl = new Set(msg.excludeNiks || []);
        const avail = pool.filter((n) => !excl.has(n));
        return {
          ok: true,
          state: {
            pageType: "list",
            filterActive: true,
            totalSltaCardCount: pool.length,
            sltaCardCount: avail.length,
            topApplicantNik: avail[0] || "",
            listError: activeToast,
          },
        };
      }
      if (msg.type === "ACK_LIST_ERROR") {
        activeToast = "";
        return { ok: true, acked: true };
      }
      if (msg.type === "CLICK_TOP_SLTA_VERIFIKASI") {
        activeToast = "ERROR Pendaftar ini sedang diverifikasi oleh verifikator lain";
        const excl = new Set(msg.excludeNiks || []);
        const target = pool.find((n) => !excl.has(n));
        return { ok: true, nik: target };
      }
      if (msg.type === "CLICK_SSCASN_REFRESH_BUTTON") return { ok: true, method: "button" };
      if (msg.type === "RELOAD_SSCASN_PAGE") return { ok: true };
      return { ok: true };
    },
  });

  // Sweep 1: Card 1 fails -> same-tick skip & click Card 2 -> Card 2 fails -> clicks Refresh button!
  await h.startAuto(); // clicks Card 1
  h.advanceMs(90);
  await h.tick(); // skips Card 1 & clicks Card 2
  assert.equal(h.sentMessages.filter((m) => m.type === "CLICK_SSCASN_REFRESH_BUTTON").length, 0);
  h.advanceMs(90);
  await h.tick(); // Card 2 (last card) failed -> clicks Refresh button!
  assert.equal(h.sentMessages.filter((m) => m.type === "CLICK_SSCASN_REFRESH_BUTTON").length, 1);
  assert.equal(h.sentMessages.filter((m) => m.type === "RELOAD_SSCASN_PAGE").length, 0);

  // Sweeps 2..10: keep using Refresh button even on sweep 10 (NO periodic full page reload!)
  for (let s = 2; s <= 10; s++) {
    h.advanceMs(700);
    await h.tick(); // click Card 1
    h.advanceMs(90);
    await h.tick(); // skip Card 1 & click Card 2
    h.advanceMs(90);
    await h.tick(); // exhaust -> button refresh
  }
  assert.equal(h.sentMessages.filter((m) => m.type === "CLICK_SSCASN_REFRESH_BUTTON").length, 10);
  assert.equal(h.sentMessages.filter((m) => m.type === "RELOAD_SSCASN_PAGE").length, 0);

  // Sweeps 11..1001 -> continues well past 100 sweeps using Refresh button only and pauses after exceeding 1000 sweeps
  for (let s = 11; s <= 105; s++) {
    h.advanceMs(2900);
    await h.tick(); // click Card 1
    h.advanceMs(90);
    await h.tick(); // skip Card 1 & click Card 2
    h.advanceMs(90);
    await h.tick(); // exhaust -> sweep++
  }
  assert.match(h.getEl("btnToggleAutoSlta").textContent, /Stop Auto SLTA/i, "must keep running past 100 sweeps");
  assert.match(h.getEl("autoSltaStatus").textContent, /\(105\/1000\)/);
  assert.equal(h.sentMessages.filter((m) => m.type === "RELOAD_SSCASN_PAGE").length, 0);

  for (let s = 106; s <= 1001; s++) {
    h.advanceMs(2900);
    await h.tick(); // click Card 1
    h.advanceMs(90);
    await h.tick(); // skip Card 1 & click Card 2
    h.advanceMs(90);
    await h.tick(); // exhaust -> sweep++
  }
  assert.equal(h.sentMessages.filter((m) => m.type === "CLICK_SSCASN_REFRESH_BUTTON").length, 1000);
  assert.equal(h.sentMessages.filter((m) => m.type === "RELOAD_SSCASN_PAGE").length, 0);
  assert.match(h.getEl("autoSltaStatus").textContent, /dijeda: gagal mendapatkan pelamar setelah 1000x refresh/i);
  assert.match(h.getEl("btnToggleAutoSlta").textContent, /Mulai Auto SLTA/i);
});

test("content.js and sidepanel.js detect 'Data Tidak Ditemukan', re-refresh fast on refreshSettled, guard refreshPending, and claim when cards appear", async () => {
  // 1. content.js listEmptyState detection
  const emptyBody = new StubEl("body", {
    innerText:
      "Daftar Pelamar\nFilter Data: Status: BELUM_VERIFIKASI Jabatan: PENGADMINISTRASI PERKANTORAN Jenis Formasi: UMUM\n" +
      "Data Tidak Ditemukan\nPencarian dengan filter aktif tidak menemukan kecocokan pelamar.\nBersihkan Filter",
  });
  const { dispatch } = createContentHarness(
    emptyBody,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026"
  );
  const stEmpty = await dispatch({ type: "GET_SSCASN_PAGE_STATE", mode: "slta" });
  assert.equal(stEmpty.state.pageType, "list");
  assert.equal(stEmpty.state.filterActive, true);
  assert.equal(stEmpty.state.sltaCardCount, 0);
  assert.equal(stEmpty.state.listEmptyState, true);

  // When a card mounts, listEmptyState becomes false
  const c1 = makeSltaCard("3317106207030099");
  emptyBody.appendChild(c1.card);
  const stNonEmpty = await dispatch({ type: "GET_SSCASN_PAGE_STATE", mode: "slta" });
  assert.equal(stNonEmpty.state.sltaCardCount, 1);
  assert.equal(stNonEmpty.state.listEmptyState, false);

  // 2. sidepanel.js fast empty-state refresh: waits while refreshPending=true, immediately re-clicks on refreshSettled=true (<250ms), and opens card once data appears
  let phase = "empty_initial";
  const h = buildAutoOrchestratorHarness({
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        if (phase === "card_ready") {
          return {
            ok: true,
            state: {
              pageType: "list",
              filterActive: true,
              totalSltaCardCount: 1,
              sltaCardCount: 1,
              topApplicantNik: "3317106207030099",
              listEmptyState: false,
              listError: "",
              refreshPending: false,
              refreshSettled: true,
            },
          };
        }
        return {
          ok: true,
          state: {
            pageType: "list",
            filterActive: true,
            totalSltaCardCount: 0,
            sltaCardCount: 0,
            listEmptyState: true,
            listError: "",
            refreshPending: phase === "pending",
            refreshSettled: phase === "settled",
          },
        };
      }
      if (msg.type === "CLICK_SSCASN_REFRESH_BUTTON") return { ok: true, method: "button" };
      if (msg.type === "RELOAD_SSCASN_PAGE") return { ok: true };
      if (msg.type === "CLICK_TOP_SLTA_VERIFIKASI") return { ok: true, nik: "3317106207030099" };
      return { ok: true };
    },
  });

  // Tick 1: Data Tidak Ditemukan -> presses Refresh button (1/1000)
  await h.startAuto();
  assert.equal(h.sentMessages.filter((m) => m.type === "CLICK_SSCASN_REFRESH_BUTTON").length, 1);
  assert.match(h.getEl("autoSltaStatus").textContent, /Data Tidak Ditemukan.*menekan tombol Refresh \(1\/1000\)/i);

  // While refreshPending=true at 220ms -> does NOT double-click Refresh!
  phase = "pending";
  h.advanceMs(220);
  await h.tick();
  assert.equal(h.sentMessages.filter((m) => m.type === "CLICK_SSCASN_REFRESH_BUTTON").length, 1);

  // As soon as refreshSettled=true (still only ~220ms total, NO 1800ms sleep!) -> clicks Refresh again (2/1000), NOT reload!
  phase = "settled";
  await h.tick();
  assert.equal(h.sentMessages.filter((m) => m.type === "CLICK_SSCASN_REFRESH_BUTTON").length, 2);
  assert.equal(h.sentMessages.filter((m) => m.type === "RELOAD_SSCASN_PAGE").length, 0);

  // Card appears at 200ms -> clicks VERIFIKASI on NIK 3317106207030099!
  phase = "card_ready";
  h.advanceMs(200);
  await h.tick();
  assert.equal(h.sentMessages.filter((m) => m.type === "CLICK_TOP_SLTA_VERIFIKASI").length, 1);
});

test("sidepanel.js Auto SLTA roams on fast silent failure (2 failed clicks at 1000ms guard -> immediately clicks Card 2)", async () => {
  const pool = ["3317100000000010", "3317100000000011"];
  const clicked = [];

  const h = buildAutoOrchestratorHarness({
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        const excl = new Set(msg.excludeNiks || []);
        const avail = pool.filter((n) => !excl.has(n));
        return {
          ok: true,
          state: {
            pageType: "list",
            filterActive: true,
            totalSltaCardCount: pool.length,
            sltaCardCount: avail.length,
            topApplicantNik: avail[0] || "",
            listError: "",
          },
        };
      }
      if (msg.type === "CLICK_TOP_SLTA_VERIFIKASI") {
        const excl = new Set(msg.excludeNiks || []);
        const target = pool.find((n) => !excl.has(n));
        clicked.push(target);
        return { ok: true, nik: target };
      }
      return { ok: true };
    },
  });

  await h.startAuto(); // Attempt 1 on Card 1
  h.advanceMs(1050);
  await h.tick(); // Attempt 2 on Card 1 (guard <=1000ms)
  h.advanceMs(1050);
  await h.tick(); // Still stuck on Card 1 -> skips Card 1 AND immediately clicks Card 2!
  assert.deepEqual(clicked, [
    "3317100000000010",
    "3317100000000010",
    "3317100000000011",
  ]);
  assert.equal(h.sentMessages.filter((m) => m.type === "CLICK_SSCASN_REFRESH_BUTTON").length, 0);
});

test("sidepanel.js does NOT trigger RELOAD_SSCASN_PAGE when Refresh button returns reason='disabled'", async () => {
  let refreshTries = 0;
  const h = buildAutoOrchestratorHarness({
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        return {
          ok: true,
          state: {
            pageType: "list",
            filterActive: true,
            totalSltaCardCount: 0,
            sltaCardCount: 0,
            listEmptyState: true,
            listError: "",
          },
        };
      }
      if (msg.type === "CLICK_SSCASN_REFRESH_BUTTON") {
        refreshTries += 1;
        if (refreshTries <= 2) {
          return { ok: false, reason: "disabled", error: "Tombol Refresh sedang memuat data." };
        }
        return { ok: true, method: "button", seq: 1 };
      }
      if (msg.type === "RELOAD_SSCASN_PAGE") return { ok: true };
      return { ok: true };
    },
  });

  await h.startAuto();
  assert.equal(h.sentMessages.filter((m) => m.type === "RELOAD_SSCASN_PAGE").length, 0);
  h.advanceMs(100);
  await h.tick();
  assert.equal(h.sentMessages.filter((m) => m.type === "RELOAD_SSCASN_PAGE").length, 0);
  h.advanceMs(100);
  await h.tick();
  assert.equal(h.sentMessages.filter((m) => m.type === "RELOAD_SSCASN_PAGE").length, 0);
  assert.match(h.getEl("autoSltaStatus").textContent, /\(1\/1000\)/);
});

test("sidepanel.js uses cached OCR health on list ticks without blocking card claim", async () => {
  let healthCalls = 0;
  let blockHealth = false;
  const h = buildAutoOrchestratorHarness({
    onFetch: async (url) => {
      if (String(url).endsWith("/health")) {
        healthCalls += 1;
        if (blockHealth) throw new Error("slow/offline simulated");
        return { ok: true, json: async () => ({ status: "ok", warmed: true }) };
      }
      return undefined;
    },
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        return {
          ok: true,
          state: {
            pageType: "list",
            filterActive: true,
            totalSltaCardCount: 1,
            sltaCardCount: 1,
            topApplicantNik: "3317106207030077",
            listError: "",
          },
        };
      }
      if (msg.type === "CLICK_TOP_SLTA_VERIFIKASI") return { ok: true, nik: "3317106207030077" };
      return { ok: true };
    },
  });

  await h.startAuto(); // init() already verified OCR online
  const initialHealthCalls = healthCalls;
  blockHealth = true; // even after 20s cache expiry, hot list claim does NOT stall or stop!
  h.advanceMs(20000);
  await h.tick();
  assert.equal(h.sentMessages.filter((m) => m.type === "CLICK_TOP_SLTA_VERIFIKASI").length >= 2, true);
  // Wait microtasks for background refresh if kicked off, should still have allowed immediate click
  assert.match(h.getEl("btnToggleAutoSlta").textContent, /Stop Auto SLTA/i);
  assert.ok(initialHealthCalls >= 1);
});

test("end-to-end content.js + sidepanel.js: MutationObserver claims new card right after Refresh without double-clicking", async () => {
  const body = new StubEl("body", {
    innerText: "Filter Data: Status: BELUM_VERIFIKASI Jabatan: PENGADMINISTRASI PERKANTORAN Jenis Formasi: UMUM\nData Tidak Ditemukan",
  });
  const refreshBtn = new StubEl("button", { innerText: "Refresh" });
  body.appendChild(refreshBtn);

  let ch;
  const h = buildAutoOrchestratorHarness({
    onMessage: async (msg) => ch.dispatch(msg),
  });
  ch = createContentHarness(
    body,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026",
    {
      onRuntimeSendMessage: (msg) => {
        if (msg?.type === "SSCASN_FAST_CLAIMED") h.sendRuntimeEvent(msg);
        return {};
      },
    }
  );

  // Tick 1: sidepanel sees Data Tidak Ditemukan -> clicks Refresh (1/1000) and arms MutationObserver
  await h.startAuto();
  assert.equal(refreshBtn.clicks, 1);

  // SSCASN renders card at t=+50ms -> MutationObserver immediately clicks VERIFIKASI!
  const newNik = "3317106207030888";
  const cNew = makeSltaCard(newNik, "3038128475558888");
  body.innerText = "Filter Data: Status: BELUM_VERIFIKASI Jabatan: PENGADMINISTRASI PERKANTORAN Jenis Formasi: UMUM";
  body.appendChild(cNew.card);
  ch.advanceMs(50);
  h.advanceMs(50);
  ch.triggerMutations([{ type: "childList", addedNodes: [cNew.card] }]);
  assert.equal(cNew.btn.clicks, 1, "MutationObserver must claim card immediately");

  // Next poll tick sees autoClaimed from content.js and does NOT click VERIFIKASI a second time!
  ch.advanceMs(150);
  h.advanceMs(150);
  await h.tick();
  assert.equal(cNew.btn.clicks, 1, "sidepanel tick must NOT double-click already auto-claimed card");
  assert.match(h.getEl("autoSltaStatus").textContent, new RegExp(newNik));
});

test("content.js CLICK_SSCASN_REFRESH_BUTTON supports icon-prefixed labels and distinguishes disabled vs missing", async () => {
  const body = new StubEl("body", {
    innerText: "Filter Data: Status: BELUM_VERIFIKASI Jabatan: PENGADMINISTRASI PERKANTORAN Jenis Formasi: UMUM",
  });
  const refreshBtn = new StubEl("button", { innerText: "refresh Refresh", disabled: true });
  body.appendChild(refreshBtn);

  const h = createContentHarness(
    body,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026"
  );

  // Disabled button returns reason: "disabled" instead of "missing"
  const rDisabled = await h.dispatch({ type: "CLICK_SSCASN_REFRESH_BUTTON" });
  assert.equal(rDisabled.ok, false);
  assert.equal(rDisabled.reason, "disabled");
  assert.equal(refreshBtn.clicks, 0);

  // Enabled icon-prefixed Refresh button clicks cleanly and returns seq
  refreshBtn.disabled = false;
  const rOk = await h.dispatch({ type: "CLICK_SSCASN_REFRESH_BUTTON" });
  assert.equal(rOk.ok, true);
  assert.equal(rOk.method, "button");
  assert.equal(typeof rOk.seq, "number");
  assert.equal(refreshBtn.clicks, 1);

  // When no Refresh button exists, reason is "missing"
  body.children = [];
  const rMissing = await h.dispatch({ type: "CLICK_SSCASN_REFRESH_BUTTON" });
  assert.equal(rMissing.ok, false);
  assert.equal(rMissing.reason, "missing");
});

test("content.js tracks refreshPending -> refreshSettled across loading transitions and DOM mutations", async () => {
  const body = new StubEl("body", {
    innerText: "Filter Data: Status: BELUM_VERIFIKASI Jabatan: PENGADMINISTRASI PERKANTORAN Jenis Formasi: UMUM\nData Tidak Ditemukan",
  });
  let loading = false;
  const refreshBtn = new StubEl("button", {
    innerText: "Refresh",
    onClick: (btn) => {
      loading = true;
      btn.disabled = true;
    },
  });
  body.appendChild(refreshBtn);

  const h = createContentHarness(
    body,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026"
  );

  const clickRes = await h.dispatch({ type: "CLICK_SSCASN_REFRESH_BUTTON" });
  assert.equal(clickRes.ok, true);

  // While disabled/loading: refreshPending === true, refreshSettled === false
  const stLoading = await h.dispatch({ type: "GET_SSCASN_PAGE_STATE", mode: "slta" });
  assert.equal(stLoading.state.refreshPending, true);
  assert.equal(stLoading.state.refreshSettled, false);

  // Once loading finishes (button re-enabled) and mutation occurs: refreshPending === false, refreshSettled === true
  loading = false;
  refreshBtn.disabled = false;
  h.advanceMs(120);
  h.triggerMutations([{ type: "childList", addedNodes: [new StubEl("div", { innerText: "Data Tidak Ditemukan" })] }]);

  const stDone = await h.dispatch({ type: "GET_SSCASN_PAGE_STATE", mode: "slta" });
  assert.equal(stDone.state.refreshPending, false);
  assert.equal(stDone.state.refreshSettled, true);
});

test("content.js resetHandledListErrorState clears bodyFallbackSuppressedSig so identical bodyText error on Card 2 is caught", async () => {
  const body = new StubEl("body", {
    innerText:
      "Filter Data: Status: BELUM_VERIFIKASI Jabatan: PENGADMINISTRASI PERKANTORAN Jenis Formasi: UMUM\n" +
      "ERROR\nPendaftar ini sedang diverifikasi oleh verifikator lain",
  });
  const c1 = makeSltaCard("3317106207030001", "3038128475552441");
  const c2 = makeSltaCard("3317106207030002", "3038128475552442");
  body.appendChild(c1.card);
  body.appendChild(c2.card);

  const h = createContentHarness(
    body,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026"
  );

  // Card 1 triggers bodyText fallback error, ACK suppresses it
  const st1 = await h.dispatch({ type: "GET_SSCASN_PAGE_STATE", mode: "slta" });
  assert.match(st1.state.listError, /diverifikasi oleh verifikator lain/i);
  await h.dispatch({ type: "ACK_LIST_ERROR" });

  // Clicking Card 2 resets handled error state including bodyFallbackSuppressedSig
  const click2 = await h.dispatch({
    type: "CLICK_TOP_SLTA_VERIFIKASI",
    excludeNiks: ["3317106207030001"],
  });
  assert.equal(click2.ok, true);

  // Identical bodyText error for Card 2 within 3.5s must still be reported!
  h.advanceMs(200);
  const st2 = await h.dispatch({
    type: "GET_SSCASN_PAGE_STATE",
    mode: "slta",
    excludeNiks: ["3317106207030001"],
  });
  assert.match(st2.state.listError, /diverifikasi oleh verifikator lain/i);
});

test("content.js consults pelamarCache synchronously before badgeDashboardCards stamps dataset.verdokIsUmum", async () => {
  const khususNik = "3317106207030088";
  const umumNik = "3317106207030089";
  const body = new StubEl("body", {
    innerText: "Filter Data: Status: BELUM_VERIFIKASI Jabatan: PENGADMINISTRASI PERKANTORAN Jenis Formasi: UMUM",
  });
  const initialCard = new StubEl("div", {
    innerText: `PELAMAR KHUSUS\nPENGADMINISTRASI PERKANTORAN\nNIK: ${khususNik}\nNomor Registrasi: 3038128475558888\nVERIFIKASI`,
  });
  initialCard.appendChild(new StubEl("button", { innerText: "VERIFIKASI" }));
  body.appendChild(initialCard);

  const h = createContentHarness(
    body,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026",
    {
      onRuntimeSendMessage: (msg) => {
        if (msg.type === "LOOKUP_PELAMAR") {
          return {
            ok: true,
            loaded: true,
            results: {
              [khususNik]: { jabatan: "PENGADMINISTRASI PERKANTORAN", pendidikan: "SLTA", is_umum: false, jenis_formasi: "PUTRA/PUTRI PAPUA" },
            },
          };
        }
        return {};
      },
    }
  );

  // Populate pelamarCache via REFRESH_DASHBOARD_BADGES
  await h.dispatch({ type: "REFRESH_DASHBOARD_BADGES", hideKhusus: false });

  // Simulate React re-rendering fresh unbadged cards (no dataset.verdokIsUmum yet!)
  body.children = [];
  const freshKhusus = new StubEl("div", {
    innerText: `PELAMAR KHUSUS\nPENGADMINISTRASI PERKANTORAN\nNIK: ${khususNik}\nNomor Registrasi: 3038128475558888\nVERIFIKASI`,
  });
  freshKhusus.appendChild(new StubEl("button", { innerText: "VERIFIKASI" }));
  const freshUmum = new StubEl("div", {
    innerText: `PELAMAR UMUM\nPENGADMINISTRASI PERKANTORAN\nNIK: ${umumNik}\nNomor Registrasi: 3038128475558889\nVERIFIKASI`,
  });
  freshUmum.appendChild(new StubEl("button", { innerText: "VERIFIKASI" }));
  body.appendChild(freshKhusus);
  body.appendChild(freshUmum);

  const st = await h.dispatch({ type: "GET_SSCASN_PAGE_STATE", mode: "slta" });
  assert.equal(st.state.sltaCardCount, 1);
  assert.equal(st.state.topApplicantNik, umumNik);
});

test("content.js MutationObserver fast-claims newly mounted eligible card immediately after Refresh (emptyState)", async () => {
  const body = new StubEl("body", {
    innerText: "Filter Data: Status: BELUM_VERIFIKASI Jabatan: PENGADMINISTRASI PERKANTORAN Jenis Formasi: UMUM\nData Tidak Ditemukan",
  });
  const refreshBtn = new StubEl("button", { innerText: "Refresh" });
  body.appendChild(refreshBtn);

  const h = createContentHarness(
    body,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026"
  );

  const refRes = await h.dispatch({
    type: "CLICK_SSCASN_REFRESH_BUTTON",
    armFastClaim: {
      enabled: true,
      mode: "slta",
      excludeNiks: [],
      excludeRegs: [],
      emptyState: true,
    },
  });
  assert.equal(refRes.ok, true);

  // SSCASN renders a new SLTA Umum card in DOM -> MutationObserver clicks VERIFIKASI immediately!
  const newNik = "3317106207030077";
  const cNew = makeSltaCard(newNik, "3038128475557777");
  body.innerText = "Filter Data: Status: BELUM_VERIFIKASI Jabatan: PENGADMINISTRASI PERKANTORAN Jenis Formasi: UMUM";
  body.appendChild(cNew.card);
  h.advanceMs(60);
  h.triggerMutations([{ type: "childList", addedNodes: [cNew.card] }]);

  assert.equal(cNew.btn.clicks, 1, "MutationObserver must click VERIFIKASI immediately without waiting for poll");
  assert.equal(
    h.sentRuntimeMessages.filter((m) => m.type === "SSCASN_FAST_CLAIMED").length,
    1
  );

  // Additional mutation must NOT double-click
  h.triggerMutations([{ type: "childList", addedNodes: [new StubEl("div")] }]);
  assert.equal(cNew.btn.clicks, 1);

  // Next GET_SSCASN_PAGE_STATE reports autoClaimed once, then clears it
  const st1 = await h.dispatch({ type: "GET_SSCASN_PAGE_STATE", mode: "slta" });
  assert.equal(st1.state.autoClaimed?.ok, true);
  assert.equal(st1.state.autoClaimed?.nik, newNik);
  const st2 = await h.dispatch({ type: "GET_SSCASN_PAGE_STATE", mode: "slta" });
  assert.equal(st2.state.autoClaimed, null);
});

test("content.js fast-claim skips stale previousNiks mid-refresh while claiming brand-new NIK immediately", async () => {
  const oldNik = "3317106207030001";
  const newNik = "3317106207030099";
  const body = new StubEl("body", {
    innerText: "Filter Data: Status: BELUM_VERIFIKASI Jabatan: PENGADMINISTRASI PERKANTORAN Jenis Formasi: UMUM",
  });
  const refreshBtn = new StubEl("button", {
    innerText: "Refresh",
    onClick: (btn) => { btn.disabled = true; },
  });
  const cOld = makeSltaCard(oldNik, "3038128475550001");
  body.appendChild(refreshBtn);
  body.appendChild(cOld.card);

  const h = createContentHarness(
    body,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026"
  );

  await h.dispatch({
    type: "CLICK_SSCASN_REFRESH_BUTTON",
    armFastClaim: {
      enabled: true,
      mode: "slta",
      previousNiks: [oldNik],
      emptyState: false,
    },
  });

  // While Refresh is pending (disabled === true), stale cOld still in DOM must NOT be re-clicked
  h.advanceMs(50);
  h.triggerMutations([{ type: "childList", addedNodes: [new StubEl("div")] }]);
  assert.equal(cOld.btn.clicks, 0);

  // A brand-new card (newNik) arrives even while loading finishes -> claimed immediately!
  const cNew = makeSltaCard(newNik, "3038128475550099");
  body.prepend(cNew.card);
  h.triggerMutations([{ type: "childList", addedNodes: [cNew.card] }]);
  assert.equal(cNew.btn.clicks, 1);
  assert.equal(cOld.btn.clicks, 0);
});

test("content.js MutationObserver fast-claim respects unhandled listError, pendingDetailClose, excludeNiks, STOP_FAST_CLAIM, and /detail", async () => {
  const body = new StubEl("body", {
    innerText: "Filter Data: Status: BELUM_VERIFIKASI Jabatan: PENGADMINISTRASI PERKANTORAN Jenis Formasi: UMUM",
  });
  const c1 = makeSltaCard("3317106207030001", "3038128475550001");
  const c2 = makeSltaCard("3317106207030002", "3038128475550002");
  const c3 = makeSltaCard("3317106207030003", "3038128475550003");
  const toast = new StubEl("div", {
    className: "toast-error",
    role: "alert",
    innerText: "ERROR Pendaftar ini sedang diverifikasi oleh verifikator lain",
  });
  body.appendChild(c1.card);
  body.appendChild(toast);

  const h = createContentHarness(
    body,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026"
  );

  // Simulate user clicking Close on detail for c1 (sets pendingDetailClose on /detail -> return to list)
  // First verify armed observer blocks on unhandled listError
  await h.dispatch({
    type: "ARM_FAST_CLAIM",
    mode: "slta",
    excludeNiks: ["3317106207030001"],
  });

  // Unhandled toast blocks fast-claim even when Card 2 mounts
  body.appendChild(c2.card);
  h.triggerMutations([{ type: "childList", addedNodes: [c2.card] }]);
  assert.equal(c2.btn.clicks, 0);

  // STOP_FAST_CLAIM disarms observer so acking toast does NOT auto-click c2
  await h.dispatch({ type: "ACK_LIST_ERROR" });
  await h.dispatch({ type: "STOP_FAST_CLAIM" });
  h.triggerMutations([{ type: "childList", addedNodes: [new StubEl("div")] }]);
  assert.equal(c2.btn.clicks, 0);

  // Re-arming when armed with excludeNiks=[c1] and no unhandled error DOES claim c2!
  await h.dispatch({
    type: "ARM_FAST_CLAIM",
    mode: "slta",
    excludeNiks: ["3317106207030001"],
  });
  h.triggerMutations([{ type: "childList", addedNodes: [new StubEl("div")] }]);
  assert.equal(c2.btn.clicks, 1, "armed observer must claim c2 once toast is acked");

  // Switching to /detail -> /detail blocks & disarms; clicking Close records pendingDetailClose so returning to list skips c1 and claims c2 instead
  await h.dispatch({ type: "ARM_FAST_CLAIM", mode: "slta", excludeNiks: [] });
  h.win.location.href = "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026/detail";
  body.innerText = "BUDI\n3317106207030001\nNomor Registrasi: 3038128475550001\nJabatan: PENGADMINISTRASI PERKANTORAN";
  const closeBtn = new StubEl("button", { innerText: "Close" });
  body.appendChild(closeBtn);
  h.triggerMutations([{ type: "childList", addedNodes: [c3.card] }]);
  assert.equal(c3.btn.clicks, 0);

  // User clicks Close on /detail -> navigates back to list -> armed fast-claim MUST skip c1 (pendingDetailClose) and open c2!
  h.simulateClick(closeBtn);
  h.win.location.href = "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026";
  body.children = [c1.card, c2.card];
  c2.btn.clicks = 0;
  body.innerText = "Filter Data: Status: BELUM_VERIFIKASI Jabatan: PENGADMINISTRASI PERKANTORAN Jenis Formasi: UMUM";
  await h.dispatch({ type: "ARM_FAST_CLAIM", mode: "slta", excludeNiks: [] });
  h.triggerMutations([{ type: "childList", addedNodes: [c1.card, c2.card] }]);
  assert.equal(c1.btn.clicks, 0, "pendingDetailClose must prevent MutationObserver from re-opening closed card c1");
  assert.equal(c2.btn.clicks, 1, "MutationObserver must open next non-closed card c2");
});

test("content.js GET_SSCASN_PAGE_STATE({ autoClaim: true }) claims top S-1 card in single roundtrip", async () => {
  const s1Nik = "3317106207030555";
  const body = new StubEl("body", {
    innerText: "Filter Data: Status: BELUM_VERIFIKASI Jabatan: Analis Hukum Ahli Pertama Jenis Formasi: UMUM",
  });
  const c1 = new StubEl("div", {
    className: "verdok-card-umum",
    innerText: `PELAMAR S1\nAnalis Hukum Ahli Pertama\nS-1 Hukum\nNIK: ${s1Nik}\nNomor Registrasi: 3038128475550555\nVERIFIKASI`,
  });
  const btn = new StubEl("button", { innerText: "VERIFIKASI" });
  c1.appendChild(btn);
  body.appendChild(c1);

  const h = createContentHarness(
    body,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026"
  );

  const st = await h.dispatch({
    type: "GET_SSCASN_PAGE_STATE",
    mode: "s1",
    targetJabatan: "Analis Hukum Ahli Pertama",
    autoClaim: true,
    excludeNiks: [],
    excludeRegs: [],
  });
  assert.equal(btn.clicks, 1);
  assert.equal(st.state.autoClaimed?.ok, true);
  assert.equal(st.state.autoClaimed?.nik, s1Nik);
});

test("Audit C1: E2E 3-card roaming preserves allVisibleNiks so mid-refresh MutationObserver/poll does NOT re-click stale NIK1", async () => {
  const nik1 = "3317106207030001";
  const nik2 = "3317106207030002";
  const nik3 = "3317106207030003";
  const body = new StubEl("body", {
    innerText: "Filter Data: Status: BELUM_VERIFIKASI Jabatan: PENGADMINISTRASI PERKANTORAN Jenis Formasi: UMUM",
  });
  let toastSeq = 0;
  const makeLockingCard = (nik, reg) => {
    const c = makeSltaCard(nik, reg);
    c.btn.onClick = () => {
      toastSeq += 1;
      const t = new StubEl("div", {
        className: "ngx-toastr toast-error",
        role: "alert",
        innerText: `ERROR Pendaftar ini sedang diverifikasi oleh verifikator lain (#${toastSeq})`,
      });
      body.appendChild(t);
    };
    return c;
  };
  const c1 = makeLockingCard(nik1, "3038128475550001");
  const c2 = makeLockingCard(nik2, "3038128475550002");
  const c3 = makeLockingCard(nik3, "3038128475550003");
  const refreshBtn = new StubEl("button", {
    innerText: "Refresh",
    onClick: (btn) => { btn.disabled = true; },
  });
  body.appendChild(refreshBtn);
  body.appendChild(c1.card);
  body.appendChild(c2.card);
  body.appendChild(c3.card);

  let ch;
  const h = buildAutoOrchestratorHarness({
    onMessage: async (msg) => ch.dispatch(msg),
  });
  ch = createContentHarness(
    body,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026",
    {
      onRuntimeSendMessage: (msg) => {
        if (msg?.type === "SSCASN_FAST_CLAIMED") h.sendRuntimeEvent(msg);
        return {};
      },
    }
  );

  // Sweep 1: NIK1 -> lock (400ms) -> NIK2 -> lock (400ms) -> NIK3 -> lock (400ms) -> clicks Refresh!
  await h.startAuto();
  assert.equal(c1.btn.clicks, 1);
  ch.advanceMs(400); h.advanceMs(400);
  await h.tick(); // skips NIK1, clicks NIK2
  assert.equal(c2.btn.clicks, 1);
  ch.advanceMs(400); h.advanceMs(400);
  await h.tick(); // skips NIK2, clicks NIK3
  assert.equal(c3.btn.clicks, 1);
  ch.advanceMs(400); h.advanceMs(400);
  await h.tick(); // NIK3 fails -> clicks Refresh! (elapsed 1200ms > 900ms guard)
  assert.equal(refreshBtn.clicks, 1);

  // While Refresh is pending (disabled=true) and stale cards remain in DOM:
  // MutationObserver and 200ms poll tick MUST NOT re-click NIK1, NIK2, or NIK3!
  ch.advanceMs(100); h.advanceMs(100);
  ch.triggerMutations([{ type: "childList", addedNodes: [new StubEl("div", { className: "spinner-border" })] }]);
  assert.equal(c1.btn.clicks, 1, "C1: MutationObserver must NOT re-click stale NIK1 mid-refresh");

  ch.advanceMs(120); h.advanceMs(120);
  await h.tick();
  assert.equal(c1.btn.clicks, 1, "C1: sidepanel tick at +220ms must NOT re-click stale NIK1 mid-refresh");
  assert.equal(c2.btn.clicks, 1);
  assert.equal(c3.btn.clicks, 1);
});

test("Audit C2a: E2E Close on /detail -> return to list with MutationObserver never re-opens closed card during 50ms commit window", async () => {
  const nik1 = "3317106207030011";
  const nik2 = "3317106207030012";
  const reg1 = "3038128475550011";
  const reg2 = "3038128475550012";
  const body = new StubEl("body", {
    innerText: "Filter Data: Status: BELUM_VERIFIKASI Jabatan: PENGADMINISTRASI PERKANTORAN Jenis Formasi: UMUM",
  });
  const c1 = makeSltaCard(nik1, reg1);
  const c2 = makeSltaCard(nik2, reg2);
  let detailOpen = false;
  c1.btn.onClick = () => {
    detailOpen = true;
    ch.win.location.href = "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026/detail";
    body.innerText = `BUDI\n${nik1}\nNomor Registrasi: ${reg1}\nJabatan: PENGADMINISTRASI PERKANTORAN`;
  };
  const closeBtn = new StubEl("button", { innerText: "Close" });
  body.appendChild(c1.card);
  body.appendChild(c2.card);

  let ch;
  const h = buildAutoOrchestratorHarness({
    onMessage: async (msg) => ch.dispatch(msg),
  });
  ch = createContentHarness(
    body,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026",
    {
      onRuntimeSendMessage: (msg) => {
        if (msg?.type === "SSCASN_DETAIL_CLOSE_CLICKED" || msg?.type === "SSCASN_FAST_CLAIMED") {
          h.sendRuntimeEvent(msg);
        }
        return {};
      },
    }
  );

  await h.startAuto();
  assert.equal(c1.btn.clicks, 1);
  assert.equal(detailOpen, true);

  // User views /detail for 1200ms, clicks Close BEFORE OCR finishes (autoSltaHandledDetailKey === ""), and returns to list!
  ch.advanceMs(1200); h.advanceMs(1200);
  body.appendChild(closeBtn);
  ch.simulateClick(closeBtn);
  ch.win.location.href = "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026";
  body.innerText = "Filter Data: Status: BELUM_VERIFIKASI Jabatan: PENGADMINISTRASI PERKANTORAN Jenis Formasi: UMUM";
  body.children = [c1.card, c2.card];
  c1.btn.clicks = 0;

  // Tick 1 commits pendingClose & starts 50ms cooldown; MutationObserver fires during that 50ms window!
  ch.advanceMs(100); h.advanceMs(100);
  await h.tick();
  ch.triggerMutations([{ type: "childList", addedNodes: [new StubEl("div")] }]);
  assert.equal(c1.btn.clicks, 0, "C2a: MutationObserver must NOT re-open just-closed card nik1 during post-close window");

  // Next tick opens c2 instead!
  ch.advanceMs(90); h.advanceMs(90);
  await h.tick();
  assert.equal(c1.btn.clicks, 0);
  assert.equal(c2.btn.clicks, 1);
});

test("Audit C2b: E2E silent-fail guard keeps fastClaim disarmed across 950ms mutation and skip to Card 2", async () => {
  const nik1 = "3317106207030021";
  const nik2 = "3317106207030022";
  const body = new StubEl("body", {
    innerText: "Filter Data: Status: BELUM_VERIFIKASI Jabatan: PENGADMINISTRASI PERKANTORAN Jenis Formasi: UMUM",
  });
  const c1 = makeSltaCard(nik1, "3038128475550021");
  const c2 = makeSltaCard(nik2, "3038128475550022");
  body.appendChild(c1.card);
  body.appendChild(c2.card);

  let ch;
  const h = buildAutoOrchestratorHarness({
    onMessage: async (msg) => ch.dispatch(msg),
  });
  ch = createContentHarness(
    body,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026",
    {
      onRuntimeSendMessage: (msg) => {
        if (msg?.type === "SSCASN_FAST_CLAIMED") h.sendRuntimeEvent(msg);
        return {};
      },
    }
  );

  // Attempt 1 on Card 1
  await h.startAuto();
  assert.equal(c1.btn.clicks, 1);

  // At +950ms (inside 1000ms silent-click guard!), sidepanel polls and DOM mutates -> must NOT fire extra click before 1000ms!
  ch.advanceMs(950); h.advanceMs(950);
  await h.tick();
  ch.triggerMutations([{ type: "childList", addedNodes: [new StubEl("div")] }]);
  assert.equal(c1.btn.clicks, 1, "C2b: must not click again before 1000ms guard expires");

  // At +1050ms: Attempt 2 on Card 1
  ch.advanceMs(100); h.advanceMs(100);
  await h.tick();
  assert.equal(c1.btn.clicks, 2);

  // At +950ms after Attempt 2: still inside 1000ms guard
  ch.advanceMs(950); h.advanceMs(950);
  await h.tick();
  ch.triggerMutations([{ type: "childList", addedNodes: [new StubEl("div")] }]);
  assert.equal(c1.btn.clicks, 2, "C2b: must not click 3rd time before 1000ms guard expires");

  // At +1050ms after Attempt 2: skips Card 1 & opens Card 2 ONCE; subsequent mutation does NOT re-click Card 1 or Card 2!
  ch.advanceMs(100); h.advanceMs(100);
  await h.tick();
  ch.triggerMutations([{ type: "childList", addedNodes: [new StubEl("div")] }]);
  assert.equal(c1.btn.clicks, 2, "C2b: must not re-click skipped Card 1 after CLICK_TOP_SLTA_VERIFIKASI");
  assert.equal(c2.btn.clicks, 1, "C2b: must click Card 2 exactly once");
});

test("Audit C3: disabled Refresh button does NOT arm fastClaim without autoSltaSkippedNiks", async () => {
  const nik1 = "3317106207030031";
  const body = new StubEl("body", {
    innerText: "Filter Data: Status: BELUM_VERIFIKASI Jabatan: PENGADMINISTRASI PERKANTORAN Jenis Formasi: UMUM",
  });
  const c1 = makeSltaCard(nik1, "3038128475550031");
  c1.btn.onClick = () => {
    body.appendChild(
      new StubEl("div", {
        className: "ngx-toastr toast-error",
        role: "alert",
        innerText: "ERROR Pendaftar ini sedang diverifikasi oleh verifikator lain",
      })
    );
  };
  const refreshBtn = new StubEl("button", { innerText: "Refresh", disabled: true });
  body.appendChild(refreshBtn);
  body.appendChild(c1.card);

  let ch;
  const h = buildAutoOrchestratorHarness({
    onMessage: async (msg) => ch.dispatch(msg),
  });
  ch = createContentHarness(
    body,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026"
  );

  await h.startAuto(); // clicks c1 -> locked
  assert.equal(c1.btn.clicks, 1);

  ch.advanceMs(1100); h.advanceMs(1100);
  await h.tick(); // exhausts c1 -> tries CLICK_SSCASN_REFRESH_BUTTON -> disabled!

  // Refresh button enables without refreshing cards (refreshTrack is null) -> MutationObserver must NOT re-click locked c1!
  refreshBtn.disabled = false;
  ch.triggerMutations([{ type: "attributes", target: refreshBtn }]);
  assert.equal(c1.btn.clicks, 1, "C3: disabled Refresh must not arm fastClaim without skipped NIKs");
});

test("Audit I1: slow Refresh (>650ms loading) still guards stale cards while refreshPending=true at t=700ms", async () => {
  const nik1 = "3317106207030041";
  const body = new StubEl("body", {
    innerText: "Filter Data: Status: BELUM_VERIFIKASI Jabatan: PENGADMINISTRASI PERKANTORAN Jenis Formasi: UMUM",
  });
  const c1 = makeSltaCard(nik1, "3038128475550041");
  c1.btn.onClick = () => {
    body.appendChild(
      new StubEl("div", {
        className: "ngx-toastr toast-error",
        role: "alert",
        innerText: "ERROR Pendaftar ini sedang diverifikasi oleh verifikator lain",
      })
    );
  };
  const refreshBtn = new StubEl("button", {
    innerText: "Refresh",
    onClick: (btn) => { btn.disabled = true; },
  });
  body.appendChild(refreshBtn);
  body.appendChild(c1.card);

  let ch;
  const h = buildAutoOrchestratorHarness({
    onMessage: async (msg) => ch.dispatch(msg),
  });
  ch = createContentHarness(
    body,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026"
  );

  await h.startAuto();
  assert.equal(c1.btn.clicks, 1);
  ch.advanceMs(500); h.advanceMs(500);
  await h.tick(); // clicks Refresh (disabled=true)
  assert.equal(refreshBtn.clicks, 1);

  // At t=+660ms (>650ms autoSltaAwaitingRefreshUntil), cards temporarily unmount while Refresh is STILL loading (disabled=true)
  body.children = [refreshBtn];
  ch.advanceMs(660); h.advanceMs(660);
  await h.tick();

  // At t=+760ms (<1500ms), stale c1 remounts while Refresh is STILL loading (disabled=true) -> must NOT claim stale c1!
  body.appendChild(c1.card);
  ch.advanceMs(100); h.advanceMs(100);
  await h.tick();
  assert.equal(c1.btn.clicks, 1, "I1: must not claim stale c1 at 760ms while refreshPending is still true");

  // Once Refresh finishes at t=+1000ms (disabled=false), sweep 2 tries c1 cleanly!
  refreshBtn.disabled = false;
  ch.advanceMs(300); h.advanceMs(300);
  await h.tick();
  assert.equal(c1.btn.clicks, 2);
});

test("Audit I2: slow filter activation does not pause prematurely within 2 seconds at 80ms polling", async () => {
  const h = buildAutoOrchestratorHarness({
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        return {
          ok: true,
          state: {
            pageType: "list",
            filterActive: false,
            sltaCardCount: 0,
            totalSltaCardCount: 0,
            listError: "",
          },
        };
      }
      return { ok: true };
    },
  });

  await h.startAuto(); // applies filter
  // Simulate 25 ticks at 80ms = 2000ms (previously stopped at 20 ticks = 1.77s!)
  for (let i = 0; i < 25; i++) {
    h.advanceMs(100);
    await h.tick();
  }
  assert.match(h.getEl("btnToggleAutoSlta").textContent, /Stop Auto SLTA/i, "I2: must still be waiting at 2.5s");

  // After >6000ms total wait without filter becoming active, pauses cleanly
  for (let i = 0; i < 45; i++) {
    h.advanceMs(100);
    await h.tick();
  }
  assert.match(h.getEl("autoSltaStatus").textContent, /filter.*tidak kunjung aktif/i);
});

test("Audit M1 & M2: badge child <span> mutations do not prematurely settle refresh, and MDC disabled Refresh is detected", async () => {
  const body = new StubEl("body", {
    innerText: "Filter Data: Status: BELUM_VERIFIKASI Jabatan: PENGADMINISTRASI PERKANTORAN Jenis Formasi: UMUM",
  });
  const refreshBtn = new StubEl("button", { innerText: "Refresh" });
  const mdcDisabledBtn = new StubEl("button", { innerText: "Refresh", className: "mat-mdc-button-disabled" });
  body.appendChild(refreshBtn);

  const h = createContentHarness(
    body,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026"
  );

  // M1: Click refresh, advance 100ms, then inject a <span> inside .verdok-formasi-badge (own badge mutation)
  await h.dispatch({ type: "CLICK_SSCASN_REFRESH_BUTTON" });
  const badgeWrap = new StubEl("div", { className: "verdok-formasi-badge verdok-umum" });
  const innerSpan = new StubEl("span", { innerText: "UMUM" });
  badgeWrap.appendChild(innerSpan);
  body.appendChild(badgeWrap);
  h.advanceMs(100);
  h.triggerMutations([{ type: "childList", target: badgeWrap, addedNodes: [innerSpan] }]);
  const stAfterOwnBadge = await h.dispatch({ type: "GET_SSCASN_PAGE_STATE", mode: "slta" });
  assert.equal(stAfterOwnBadge.state.refreshSettled, false, "M1: own badge inner span must not mark refreshSettled");

  // M2: Button with mat-mdc-button-disabled class must report reason: "disabled"
  body.children = [mdcDisabledBtn];
  const rMdc = await h.dispatch({ type: "CLICK_SSCASN_REFRESH_BUTTON" });
  assert.equal(rMdc.ok, false);
  assert.equal(rMdc.reason, "disabled", "M2: mat-mdc-button-disabled must be treated as disabled");
});

test("Fast Roaming (#1 & #2): MutationObserver roams Card 1 -> Card 2 -> Card 3 -> Refresh -> New Card 4 in-page with 0 poll ticks and no 1050ms stale guard block", async () => {
  const nik1 = "3317106207030101";
  const nik2 = "3317106207030102";
  const nik3 = "3317106207030103";
  const nik4 = "3317106207030104";
  const body = new StubEl("body", {
    innerText: "Filter Data: Status: BELUM_VERIFIKASI Jabatan: PENGADMINISTRASI PERKANTORAN Jenis Formasi: UMUM",
  });
  const c1 = makeSltaCard(nik1, "3038128475550101");
  const c2 = makeSltaCard(nik2, "3038128475550102");
  const c3 = makeSltaCard(nik3, "3038128475550103");
  const refreshBtn = new StubEl("button", {
    innerText: "Refresh",
    onClick: (btn) => { btn.disabled = true; },
  });
  body.appendChild(refreshBtn);
  body.appendChild(c1.card);
  body.appendChild(c2.card);
  body.appendChild(c3.card);

  const roamEvents = [];
  let ch;
  const h = buildAutoOrchestratorHarness({
    onMessage: async (msg) => ch.dispatch(msg),
  });
  ch = createContentHarness(
    body,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026",
    {
      onRuntimeSendMessage: (msg) => {
        if (msg?.type === "SSCASN_FAST_ROAMED") {
          roamEvents.push(msg);
          h.sendRuntimeEvent(msg);
        } else if (msg?.type === "SSCASN_FAST_CLAIMED") {
          h.sendRuntimeEvent(msg);
        }
        return {};
      },
    }
  );

  // Start Auto SLTA -> claims Card 1 at t=0
  await h.startAuto();
  assert.equal(c1.btn.clicks, 1);
  assert.equal(c2.btn.clicks, 0);

  // t=50ms (0 sidepanel poll ticks!): lock toast #1 arrives -> MutationObserver immediately clicks Card 2!
  ch.advanceMs(50);
  h.advanceMs(50);
  const t1 = new StubEl("div", {
    className: "ngx-toastr toast-error",
    role: "alert",
    innerText: "ERROR Pendaftar ini sedang diverifikasi oleh verifikator lain, ALIFIA ELSA SALSABILAH",
  });
  body.appendChild(t1);
  ch.triggerMutations([{ type: "childList", addedNodes: [t1] }]);
  assert.equal(c2.btn.clicks, 1, "Card 2 must be clicked immediately inside MutationObserver without waiting for poll");
  assert.equal(c1.btn.clicks, 1);

  // t=100ms (still 0 poll ticks!): identical-text lock toast #2 arrives as new element -> immediately clicks Card 3!
  ch.advanceMs(50);
  h.advanceMs(50);
  const t2 = new StubEl("div", {
    className: "ngx-toastr toast-error",
    role: "alert",
    innerText: "ERROR Pendaftar ini sedang diverifikasi oleh verifikator lain, ALIFIA ELSA SALSABILAH",
  });
  body.appendChild(t2);
  ch.triggerMutations([{ type: "childList", addedNodes: [t2] }]);
  assert.equal(c3.btn.clicks, 1, "Card 3 must be clicked immediately on identical-text stacked toast");

  // t=150ms (still 0 poll ticks!): lock toast #3 arrives -> all cards exhausted -> immediately clicks Refresh in-page!
  ch.advanceMs(50);
  h.advanceMs(50);
  const t3 = new StubEl("div", {
    className: "ngx-toastr toast-error",
    role: "alert",
    innerText: "ERROR Pendaftar ini sudah selesai diverifikasi oleh verifikator lain, ALIFIA ELSA SALSABILAH",
  });
  body.appendChild(t3);
  ch.triggerMutations([{ type: "childList", addedNodes: [t3] }]);
  assert.equal(refreshBtn.clicks, 1, "Refresh button must be clicked immediately in-page when all cards exhausted");

  // Mid-refresh mutation with stale cards still present must NOT re-click c1/c2/c3
  ch.advanceMs(50);
  h.advanceMs(50);
  ch.triggerMutations([{ type: "childList", addedNodes: [new StubEl("div", { className: "spinner-border" })] }]);
  assert.equal(c1.btn.clicks, 1);
  assert.equal(c2.btn.clicks, 1);
  assert.equal(c3.btn.clicks, 1);

  // t=300ms (well under old 1050ms FAST_CLAIM_CLICK_GUARD_MS!): Refresh returns brand-new Card 4 -> claimed immediately!
  ch.advanceMs(100);
  h.advanceMs(100);
  refreshBtn.disabled = false;
  const c4 = makeSltaCard(nik4, "3038128475550104");
  body.children = [refreshBtn, c4.card];
  ch.triggerMutations([{ type: "childList", addedNodes: [c4.card] }]);
  assert.equal(c4.btn.clicks, 1, "#2: New Card 4 must be claimed at t=300ms without being blocked by 1050ms click guard");

  // Verify fast-roam events emitted cleanly (roamed -> roamed -> refreshed)
  assert.deepEqual(
    roamEvents.map((e) => e.action),
    ["roamed", "roamed", "refreshed"]
  );

  // Next sidepanel poll tick syncs state cleanly without double-clicking c4
  ch.advanceMs(250);
  h.advanceMs(250);
  await h.tick();
  assert.equal(c4.btn.clicks, 1, "sidepanel poll must NOT double-click Card 4 already claimed via fast-claim");
});

test("Fast Claim Guard Reset (#2) & STOP_FAST_CLAIM disarms fast-roaming cleanly", async () => {
  const nik1 = "3317106207030201";
  const nik2 = "3317106207030202";
  const nikNew = "3317106207030209";
  const body = new StubEl("body", {
    innerText: "Filter Data: Status: BELUM_VERIFIKASI Jabatan: PENGADMINISTRASI PERKANTORAN Jenis Formasi: UMUM",
  });
  const refreshBtn = new StubEl("button", { innerText: "Refresh" });
  const c1 = makeSltaCard(nik1, "3038128475550201");
  const c2 = makeSltaCard(nik2, "3038128475550202");
  body.appendChild(refreshBtn);
  body.appendChild(c1.card);
  body.appendChild(c2.card);

  const h = createContentHarness(
    body,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026"
  );

  // Click c1 at t=0 (sets fastClaimClickGuardUntil = +1050ms)
  await h.dispatch({
    type: "GET_SSCASN_PAGE_STATE",
    mode: "slta",
    autoClaim: true,
    armFastRoam: { enabled: true, mode: "slta", excludeNiks: [], persistentExcludeNiks: [], allowAutoRefresh: true },
  });
  assert.equal(c1.btn.clicks, 1);

  // Refresh at t=150ms resets fastClaimClickGuardUntil so new card at t=250ms (<1050ms) claims instantly
  h.advanceMs(150);
  const refRes = await h.dispatch({
    type: "CLICK_SSCASN_REFRESH_BUTTON",
    armFastClaim: { enabled: true, mode: "slta", previousNiks: [nik1, nik2], emptyState: false },
  });
  assert.equal(refRes.ok, true);

  h.advanceMs(100); // total 250ms < 1050ms
  const cNew = makeSltaCard(nikNew, "3038128475550209");
  body.children = [refreshBtn, cNew.card, c2.card];
  h.triggerMutations([{ type: "childList", addedNodes: [cNew.card] }]);
  assert.equal(cNew.btn.clicks, 1, "Refresh must reset fastClaimClickGuardUntil so cNew claims at t=250ms");

  // STOP_FAST_CLAIM disarms fast-roaming -> subsequent lock toast must NOT auto-click c2
  await h.dispatch({ type: "STOP_FAST_CLAIM" });
  const toast = new StubEl("div", {
    className: "ngx-toastr toast-error",
    role: "alert",
    innerText: "ERROR Pendaftar ini sedang diverifikasi oleh verifikator lain",
  });
  body.appendChild(toast);
  h.triggerMutations([{ type: "childList", addedNodes: [toast] }]);
  assert.equal(c2.btn.clicks, 0, "STOP_FAST_CLAIM must disarm in-page fast-roaming");
});
