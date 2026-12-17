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
const sidepanelHtml = fs.readFileSync(path.join(__dirname, "sidepanel.html"), "utf8");
const RULES = JSON.parse(fs.readFileSync(path.join(__dirname, "rules_2026.json"), "utf8"));

class StubEl {
  constructor(tag, attrs = {}) {
    this.tagName = tag.toUpperCase();
    this.nodeType = 1;
    this.attrs = {};
    this.children = [];
    this.childNodes = [];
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
    this.listeners = {};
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
      if ([
        "innerText", "textContent", "className", "hidden", "hiddenAttr",
        "disabled", "dataset", "style", "onClick", "value", "options", "checked",
      ].includes(k)) continue;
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
  appendChild(ch) {
    ch.parentElement = this;
    if (ch.nodeType === 1) this.children.push(ch);
    this.childNodes.push(ch);
    return ch;
  }
  prepend(ch) {
    ch.parentElement = this;
    if (ch.nodeType === 1) this.children.unshift(ch);
    this.childNodes.unshift(ch);
    return ch;
  }
  addEventListener(evt, fn) {
    this.listeners[evt] = this.listeners[evt] || [];
    this.listeners[evt].push(fn);
  }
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
        if (matchesStubSelector(cur, s)) return cur;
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
    const parts = selList.split(",").map((s) => s.trim()).filter(Boolean);
    const walk = (n) => {
      for (const ch of n.children || []) {
        if (parts.some((p) => matchesStubSelector(ch, p))) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

function matchesStubSelector(el, s) {
  if (!el || el.nodeType !== 1 || !s) return false;
  if (s.startsWith("#")) return el.id === s.slice(1);
  if (s.startsWith(".")) return el.classList.contains(s.slice(1));
  if (/^[a-z0-9-]+$/i.test(s)) return el.tagName === s.toUpperCase();
  if (s === 'a[role="button"]' || s === '[role="button"]') return el.getAttribute("role") === "button";
  if (s === '[role="dialog"]') return el.getAttribute("role") === "dialog";
  if (s === '[role="alertdialog"]') return el.getAttribute("role") === "alertdialog";
  if (s === '[role="alert"]') return el.getAttribute("role") === "alert";
  if (s === '[class*="verdok-"]') return el.className.includes("verdok-");
  return false;
}

function makeTextNode(text) {
  return { nodeType: 3, nodeValue: text, textContent: text };
}

function createContentHarness(body, initialUrl) {
  let msgListener = null;
  const docListeners = {};
  const winListeners = {};
  const sentRuntimeMessages = [];
  const storageData = {};

  const head = new StubEl("head");
  const doc = {
    body,
    head,
    title: "SSCASN Verifikator",
    createElement: (t) => new StubEl(t),
    contains: (el) => body.contains(el),
    getElementById: (id) => body.querySelector(`#${id}`),
    querySelector: (s) => body.querySelector(s),
    querySelectorAll: (s) => body.querySelectorAll(s),
    addEventListener: (evt, fn) => {
      docListeners[evt] = docListeners[evt] || [];
      docListeners[evt].push(fn);
    },
  };
  const win = {
    location: { href: initialUrl, reload: () => {} },
    HTMLTextAreaElement: { prototype: {} },
    addEventListener: (evt, fn) => {
      winListeners[evt] = winListeners[evt] || [];
      winListeners[evt].push(fn);
    },
    getComputedStyle: (el) => ({
      display: el.style?.display || "block",
      visibility: el.style?.visibility || "visible",
      opacity: el.style?.opacity || "1",
      position: el.style?.position || "static",
    }),
  };
  const sandbox = {
    window: win,
    document: doc,
    chrome: {
      storage: {
        local: {
          get(_k, cb) { cb?.({ ...storageData }); },
          set(obj) { Object.assign(storageData, obj); },
          remove(key) { delete storageData[key]; },
        },
      },
      runtime: {
        onMessage: { addListener(fn) { msgListener = fn; } },
        sendMessage(msg) {
          sentRuntimeMessages.push(msg);
          return Promise.resolve({ ok: true });
        },
      },
    },
    MutationObserver: class { observe() {} disconnect() {} },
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

  const dispatchMsg = (msg) =>
    new Promise((resolve) => {
      let done = false;
      const ret = msgListener(msg, {}, (resp) => {
        done = true;
        resolve(resp);
      });
      if (!ret && !done) resolve(undefined);
    });

  const simulateClick = (target) => {
    const evt = {
      target,
      preventDefault() {},
      stopPropagation() {},
      stopImmediatePropagation() {},
    };
    for (const fn of docListeners.click || []) fn(evt);
  };

  return {
    dispatchMsg,
    simulateClick,
    win,
    sentRuntimeMessages,
    storageData,
    fireWindowEvent: (evt) => {
      for (const fn of winListeners[evt] || []) fn({});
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

test("sidepanel.html renders chkSkipClosedApplicant (checked by default) alongside count badge and Reset button", () => {
  assert.match(sidepanelHtml, /id="chkSkipClosedApplicant"\s+type="checkbox"\s+checked/);
  assert.match(sidepanelHtml, /id="closedSkippedCountBadge"/);
  assert.match(sidepanelHtml, /id="btnResetClosedSkipped"/);
});

test("content.js detects page-level Close/Tutup on /detail, ignores PDF viewer/icon-only closes, clears on Submit, and passes confirmedExit on return to list", async () => {
  const nik = "3317106207030001";
  const reg = "3038128475552441";
  const body = new StubEl("body", {
    innerText: `BUDI SANTOSO\n${nik}\nNomor Registrasi: ${reg}\nTgl Lahir Ijazah: 10-05-2000\nJabatan: PENGADMINISTRASI PERKANTORAN`,
  });

  // Page-level Close & Submit buttons
  const pageCloseBtn = new StubEl("button", { innerText: "Close" });
  const pageTutupBtn = new StubEl("button", { innerText: "Tutup" });
  const submitBtn = new StubEl("button", { innerText: "SUBMIT VERIFIKASI" });

  // Icon-only Angular Material close button (<button><mat-icon>close</mat-icon></button>)
  const iconOnlyCloseBtn = new StubEl("button");
  const matIcon = new StubEl("mat-icon", { innerText: "close" });
  iconOnlyCloseBtn.appendChild(matIcon);

  // PDF viewer modal with a footer "Close" button
  const pdfModal = new StubEl("div", { className: "modal", role: "dialog" });
  pdfModal.appendChild(new StubEl("iframe", { src: "blob:https://verifikasi-sscasn.bkn.go.id/doc1" }));
  const pdfModalCloseBtn = new StubEl("button", { innerText: "Close" });
  pdfModal.appendChild(pdfModalCloseBtn);

  // Inline viewer wrapper with a "Close" button
  const inlineViewerWrap = new StubEl("div");
  inlineViewerWrap.appendChild(new StubEl("embed", { src: "blob:https://verifikasi-sscasn.bkn.go.id/doc2" }));
  const inlineCloseBtn = new StubEl("button", { innerText: "Close" });
  inlineViewerWrap.appendChild(inlineCloseBtn);

  body.appendChild(pageCloseBtn);
  body.appendChild(pageTutupBtn);
  body.appendChild(submitBtn);
  body.appendChild(iconOnlyCloseBtn);
  body.appendChild(pdfModal);
  body.appendChild(inlineViewerWrap);

  const h = createContentHarness(
    body,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026/detail"
  );

  // 1. Icon-only mat-icon close, modal PDF Close, and inline viewer Close must be ignored
  h.simulateClick(matIcon);
  h.simulateClick(pdfModalCloseBtn);
  h.simulateClick(inlineCloseBtn);
  assert.equal(h.sentRuntimeMessages.length, 0);
  assert.equal(h.storageData.verdokPendingDetailClose, undefined);

  // 2. Clicking page-level Close records pending close + sends SSCASN_DETAIL_CLOSE_CLICKED
  h.simulateClick(pageCloseBtn);
  assert.equal(h.sentRuntimeMessages.length, 1);
  assert.equal(h.sentRuntimeMessages[0].type, "SSCASN_DETAIL_CLOSE_CLICKED");
  assert.equal(h.sentRuntimeMessages[0].nik, nik);
  assert.equal(h.sentRuntimeMessages[0].noRegister, reg);
  assert.equal(h.storageData.verdokPendingDetailClose?.nik, nik);

  // 3. Clicking SUBMIT VERIFIKASI clears pending close
  h.simulateClick(submitBtn);
  assert.equal(h.sentRuntimeMessages.at(-1).type, "SSCASN_DETAIL_CLOSE_CLEARED");
  assert.equal(h.storageData.verdokPendingDetailClose, undefined);

  // 4. Clicking Tutup with confirmation dialog Batal -> clears; Ya -> keeps & confirms on SPA exit to list
  h.simulateClick(pageTutupBtn);
  assert.equal(h.storageData.verdokPendingDetailClose?.nik, nik);

  const confirmDialog = new StubEl("div", { className: "swal2-popup" });
  const batalBtn = new StubEl("button", { innerText: "Batal" });
  const yaBtn = new StubEl("button", { innerText: "Ya" });
  confirmDialog.appendChild(batalBtn);
  confirmDialog.appendChild(yaBtn);
  body.appendChild(confirmDialog);

  h.simulateClick(batalBtn);
  assert.equal(h.storageData.verdokPendingDetailClose, undefined);

  h.simulateClick(pageCloseBtn);
  h.simulateClick(yaBtn);
  assert.equal(h.storageData.verdokPendingDetailClose?.confirmedByDialog, true);

  // Navigate to list page (SPA)
  h.win.location.href = "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026";
  body.innerText = "Filter Data: Status: BELUM_VERIFIKASI Jabatan: PENGADMINISTRASI PERKANTORAN Jenis Formasi: UMUM";
  const stList = await h.dispatchMsg({ type: "GET_SSCASN_PAGE_STATE", mode: "slta" });
  assert.equal(stList.state.pageType, "list");
  assert.equal(stList.state.pendingDetailClose?.nik, nik);
  assert.equal(stList.state.pendingDetailClose?.confirmedExit, true);

  // Clear pending close
  await h.dispatchMsg({ type: "CLEAR_PENDING_DETAIL_CLOSE" });
  const stAfterClear = await h.dispatchMsg({ type: "GET_SSCASN_PAGE_STATE", mode: "slta" });
  assert.equal(stAfterClear.state.pendingDetailClose, null);
});

test("content.js button with <mat-icon>close</mat-icon> + visible 'Close' text IS recognized, and excludeRegs filters cards", async () => {
  const nik = "3317106207030055";
  const reg = "3038128475559999";
  const body = new StubEl("body", {
    innerText: `Filter Data: Status: BELUM_VERIFIKASI Jabatan: PENGADMINISTRASI PERKANTORAN Jenis Formasi: UMUM\n${nik}\nNomor Registrasi: ${reg}`,
  });

  const btnWithIconAndText = new StubEl("button");
  btnWithIconAndText.appendChild(new StubEl("mat-icon", { innerText: "close" }));
  btnWithIconAndText.appendChild(makeTextNode(" Close "));
  body.appendChild(btnWithIconAndText);

  const h = createContentHarness(
    body,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026/detail"
  );
  h.simulateClick(btnWithIconAndText);
  assert.equal(h.sentRuntimeMessages.length, 1);
  assert.equal(h.sentRuntimeMessages[0].nik, nik);

  // Now check excludeRegs on list page
  h.win.location.href = "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026";
  const c1 = makeSltaCard(nik, reg);
  const c2 = makeSltaCard("3317106207030056", "3038128475559998");
  body.appendChild(c1.card);
  body.appendChild(c2.card);

  const st = await h.dispatchMsg({
    type: "GET_SSCASN_PAGE_STATE",
    mode: "slta",
    excludeNiks: [],
    excludeRegs: [reg],
  });
  assert.equal(st.state.totalSltaCardCount, 2);
  assert.equal(st.state.sltaCardCount, 1);
  assert.equal(st.state.topApplicantNik, "3317106207030056");
});

function buildSidepanelHarness({ initialStorage = {}, onMessage, onFetch }) {
  const elements = new Map();
  const getEl = (id) => {
    if (!elements.has(id)) {
      const el = new StubEl("div", { id });
      if (id === "chkSkipClosedApplicant") el.checked = true;
      elements.set(id, el);
    }
    return elements.get(id);
  };
  getEl("inFormasi").value = "Umum";
  getEl("chkAutoHighlightDocs").checked = false;

  let intervalCb = null;
  let now = 100000;
  let runtimeListener = null;
  const storageState = { ...initialStorage };
  const storageListeners = [];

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
      createElement: (tag) => new StubEl(tag),
      querySelectorAll: () => [],
    },
    AbortSignal: { timeout: () => undefined },
    chrome: {
      runtime: {
        getURL: (p) => p,
        onMessage: { addListener: (fn) => { runtimeListener = fn; } },
      },
      storage: {
        local: {
          get: (_k, cb) => cb?.({ ...storageState }),
          set: (obj) => {
            const changes = {};
            for (const [k, v] of Object.entries(obj)) {
              changes[k] = { oldValue: storageState[k], newValue: v };
              storageState[k] = v;
            }
            for (const fn of storageListeners) fn(changes, "local");
          },
          remove: (key) => {
            const oldValue = storageState[key];
            delete storageState[key];
            for (const fn of storageListeners) fn({ [key]: { oldValue, newValue: undefined } }, "local");
          },
        },
        onChanged: { addListener: (fn) => storageListeners.push(fn) },
      },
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
      if (String(url).includes("rules_2026.json")) return { ok: true, json: async () => RULES };
      if (String(url).endsWith("/health")) return { ok: true, json: async () => ({ status: "ok", warmed: true, engine: "paddle" }) };
      if (String(url).endsWith("/pelamar/status")) return { ok: true, json: async () => ({ loaded: false }) };
      if (onFetch) return onFetch(url, init);
      return { ok: true, json: async () => ({ ok: true }) };
    },
    setTimeout,
    clearTimeout,
    setInterval: (fn, ms) => {
      if (ms > 0 && ms < 1000) intervalCb = fn;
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
    storageState,
    advanceMs: (ms) => { now += ms; },
    tick: async () => { if (intervalCb) await intervalCb(); },
    sendRuntimeEvent: (msg) => { if (runtimeListener) runtimeListener(msg); },
    toggleCheckbox: (id, nextVal) => {
      const el = getEl(id);
      el.checked = nextVal;
      for (const fn of el.listeners.change || []) fn();
    },
    clickBtn: (id) => {
      const el = getEl(id);
      for (const fn of el.listeners.click || []) fn();
    },
    startAuto: async () => {
      await new Promise((r) => setTimeout(r, 25));
      getEl("btnToggleAutoSlta").listeners.click[0]();
      await new Promise((r) => setTimeout(r, 15));
    },
  };
}

test("sidepanel.js skips closed applicant permanently across detail visits & refresh sweeps, pauses when all cards closed, and allows uncheck/Reset", async () => {
  const pool = [
    { nik: "3317106207030001", reg: "3038000000000001" },
    { nik: "3317106207030002", reg: "3038000000000002" },
    { nik: "3317106207030003", reg: "3038000000000003" },
  ];
  let detailNik = "";
  let pendingClose = null;
  let activeToast = "";
  const clickedNiks = [];

  let lockCard3Once = true;

  const h = buildSidepanelHarness({
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        if (detailNik) {
          return {
            ok: true,
            state: {
              pageType: "detail",
              detailReady: false,
              applicantKey: detailNik,
              isSltaDetail: true,
            },
          };
        }
        const exclNiks = new Set(msg.excludeNiks || []);
        const exclRegs = new Set(msg.excludeRegs || []);
        const avail = pool.filter((c) => !exclNiks.has(c.nik) && !exclRegs.has(c.reg));
        return {
          ok: true,
          state: {
            pageType: "list",
            filterActive: true,
            totalSltaCardCount: pool.length,
            sltaCardCount: avail.length,
            topApplicantNik: avail[0]?.nik || "",
            listError: activeToast,
            pendingDetailClose: pendingClose,
          },
        };
      }
      if (msg.type === "CLEAR_PENDING_DETAIL_CLOSE") {
        pendingClose = null;
        return { ok: true };
      }
      if (msg.type === "ACK_LIST_ERROR") {
        activeToast = "";
        return { ok: true, acked: true };
      }
      if (msg.type === "CLICK_SSCASN_REFRESH_BUTTON") return { ok: true, method: "button" };
      if (msg.type === "CLICK_TOP_SLTA_VERIFIKASI") {
        const exclNiks = new Set(msg.excludeNiks || []);
        const exclRegs = new Set(msg.excludeRegs || []);
        const target = pool.find((c) => !exclNiks.has(c.nik) && !exclRegs.has(c.reg));
        clickedNiks.push(target.nik);
        if (target.nik === "3317106207030003" && lockCard3Once) {
          lockCard3Once = false;
          activeToast = "ERROR Pendaftar ini sedang diverifikasi oleh verifikator lain";
        } else {
          detailNik = target.nik;
        }
        return { ok: true, nik: target.nik, noRegister: target.reg };
      }
      return { ok: true };
    },
  });

  // 1. Auto opens Card 1 (NIK1)
  await h.startAuto();
  assert.deepEqual(clickedNiks, ["3317106207030001"]);

  // 2. While on Card 1 detail, user clicks Close -> returns to list
  pendingClose = {
    nik: "3317106207030001",
    noRegister: "3038000000000001",
    nama: "PELAMAR 1",
    clickedAt: 100000,
    confirmedExit: true,
  };
  detailNik = "";

  // Tick commits NIK1 to closed list WITHOUT re-clicking NIK1!
  h.advanceMs(350);
  await h.tick();
  assert.deepEqual(clickedNiks, ["3317106207030001"]);
  assert.equal(h.getEl("closedSkippedCountBadge").textContent, "(1 dilewati)");
  assert.equal(h.getEl("closedSkippedCountBadge").classList.contains("hidden"), false);
  assert.equal(h.getEl("btnResetClosedSkipped").classList.contains("hidden"), false);
  assert.equal(h.storageState.closedSkippedApplicants.length, 1);

  // 3. Next tick opens Card 2 (NIK2), skipping NIK1!
  h.advanceMs(200);
  await h.tick();
  assert.deepEqual(clickedNiks, ["3317106207030001", "3317106207030002"]);

  // Tick on Card 2 detail (triggers resetAutoListErrorState) must NOT clear closedSkippedApplicants
  h.advanceMs(350);
  await h.tick();
  assert.equal(h.storageState.closedSkippedApplicants.length, 1);

  // 4. User closes Card 2 as well -> returns to list -> commits NIK2 -> tries Card 3 (locked) -> refreshes -> STILL skips NIK1 & NIK2!
  pendingClose = {
    nik: "3317106207030002",
    noRegister: "3038000000000002",
    clickedAt: 101000,
    confirmedExit: true,
  };
  detailNik = "";
  h.advanceMs(350);
  await h.tick(); // commits NIK2
  assert.equal(h.getEl("closedSkippedCountBadge").textContent, "(2 dilewati)");

  h.advanceMs(200);
  await h.tick(); // clicks Card 3 -> triggers locked toast
  assert.deepEqual(clickedNiks, ["3317106207030001", "3317106207030002", "3317106207030003"]);

  h.advanceMs(350);
  await h.tick(); // sees error on last available card -> clicks Refresh button
  assert.equal(h.sentMessages.filter((m) => m.type === "CLICK_SSCASN_REFRESH_BUTTON").length, 1);

  // After Refresh, Card 3 is tried again (NOT Card 1 or Card 2!) and opens Card 3 detail
  h.advanceMs(1500);
  await h.tick();
  assert.deepEqual(clickedNiks, [
    "3317106207030001",
    "3317106207030002",
    "3317106207030003",
    "3317106207030003",
  ]);
  assert.equal(detailNik, "3317106207030003");

  // 5. If Card 3 is also closed -> all 3 cards closed -> keeps running and refreshes instead of pausing
  pendingClose = {
    nik: "3317106207030003",
    noRegister: "3038000000000003",
    clickedAt: 103000,
    confirmedExit: true,
  };
  detailNik = "";
  h.advanceMs(400);
  await h.tick(); // commits NIK3
  h.advanceMs(200);
  await h.tick(); // cardCount === 0, totalCardCount === 3 -> clicks Refresh and stays running!
  assert.match(h.getEl("autoSltaStatus").textContent, /sudah pernah di-Close/i);
  assert.doesNotMatch(h.getEl("btnToggleAutoSlta").textContent, /Mulai Auto SLTA/i);
  assert.equal(h.sentMessages.filter((m) => m.type === "CLICK_SSCASN_REFRESH_BUTTON").length, 2);

  // 6. Unchecking chkSkipClosedApplicant lets Card 1 be opened again while still running
  h.toggleCheckbox("chkSkipClosedApplicant", false);
  h.advanceMs(1500);
  await h.tick();
  assert.equal(clickedNiks.at(-1), "3317106207030001");

  // 7. Re-checking & clicking Reset clears closedSkippedApplicants -> Card 1 can still be opened
  detailNik = "";
  h.clickBtn("btnToggleAutoSlta"); // stop
  h.toggleCheckbox("chkSkipClosedApplicant", true);
  h.clickBtn("btnResetClosedSkipped");
  assert.equal(h.getEl("closedSkippedCountBadge").classList.contains("hidden"), true);
  assert.equal(h.storageState.closedSkippedApplicants.length, 0);
  await h.startAuto();
  assert.equal(clickedNiks.at(-1), "3317106207030001");
});

test("sidepanel.js restores persisted closedSkippedApplicants & verdokPendingDetailClose from chrome.storage.local", async () => {
  const pool = [
    { nik: "3317106207030011", reg: "3038000000000011" },
    { nik: "3317106207030012", reg: "3038000000000012" },
    { nik: "3317106207030013", reg: "3038000000000013" },
  ];
  const clickedNiks = [];
  const h = buildSidepanelHarness({
    initialStorage: {
      skipClosedApplicant: true,
      closedSkippedApplicants: [
        { nik: "3317106207030011", noRegister: "3038000000000011", nama: "LAMA", closedAt: 99000 },
      ],
      verdokPendingDetailClose: {
        nik: "3317106207030012",
        noRegister: "3038000000000012",
        clickedAt: 99500,
        confirmedExit: true,
      },
    },
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        const exclNiks = new Set(msg.excludeNiks || []);
        const avail = pool.filter((c) => !exclNiks.has(c.nik));
        return {
          ok: true,
          state: {
            pageType: "list",
            filterActive: true,
            totalSltaCardCount: pool.length,
            sltaCardCount: avail.length,
            topApplicantNik: avail[0]?.nik || "",
            listError: "",
          },
        };
      }
      if (msg.type === "CLICK_TOP_SLTA_VERIFIKASI") {
        const exclNiks = new Set(msg.excludeNiks || []);
        const target = pool.find((c) => !exclNiks.has(c.nik));
        clickedNiks.push(target.nik);
        return { ok: true, nik: target.nik };
      }
      return { ok: true };
    },
  });

  // First tick commits pending verdokPendingDetailClose (0012), next tick opens 0013 directly!
  await h.startAuto();
  assert.equal(clickedNiks.length, 0);
  assert.equal(h.getEl("closedSkippedCountBadge").textContent, "(2 dilewati)");
  h.advanceMs(200);
  await h.tick();
  assert.deepEqual(clickedNiks, ["3317106207030013"]);
});

