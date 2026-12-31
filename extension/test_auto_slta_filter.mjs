import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const EXT_DIR = path.dirname(fileURLToPath(import.meta.url));
const CONTENT_JS = fs.readFileSync(path.join(EXT_DIR, "content.js"), "utf8");
const RULES_ENGINE_JS = fs.readFileSync(path.join(EXT_DIR, "rules_engine.js"), "utf8");
const RULES_JSON = JSON.parse(fs.readFileSync(path.join(EXT_DIR, "rules_2026.json"), "utf8"));
const SIDEPANEL_JS = fs.readFileSync(path.join(EXT_DIR, "sidepanel.js"), "utf8");

class StubEl {
  constructor(tag = "div", props = {}) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parentElement = null;
    this.className = props.className || "";
    this.id = props.id || "";
    this.innerText = props.innerText || "";
    this.textContent = props.textContent ?? this.innerText;
    this.placeholder = props.placeholder || "";
    this.offsetParent = props.offsetParent === undefined ? {} : props.offsetParent;
    this.disabled = Boolean(props.disabled);
    this.dataset = {};
    this.attributes = {};
    if (props.name) this.attributes.name = props.name;
    this.clicks = 0;
    this.onClick = props.onClick || null;
    this.options = props.options || [];
    this.value = props.value || "";
    this.listeners = {};
    const clsSet = new Set(this.className.split(/\s+/).filter(Boolean));
    this.classList = {
      add: (...cs) => cs.forEach((c) => clsSet.add(c)),
      remove: (...cs) => cs.forEach((c) => clsSet.delete(c)),
      contains: (c) => clsSet.has(c),
    };
  }
  appendChild(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  prepend(child) {
    child.parentElement = this;
    this.children.unshift(child);
    return child;
  }
  getAttribute(k) {
    return this.attributes[k] ?? null;
  }
  setAttribute(k, v) {
    this.attributes[k] = String(v);
  }
  addEventListener(type, fn) {
    (this.listeners[type] ||= []).push(fn);
  }
  dispatchEvent(ev) {
    for (const fn of this.listeners[ev.type] || []) fn(ev);
    return true;
  }
  scrollIntoView() {}
  click() {
    this.clicks += 1;
    if (this.onClick) this.onClick(this);
  }
  closest() {
    return null;
  }
  querySelectorAll(sel) {
    const parts = sel.split(",").map((s) => s.trim()).filter(Boolean);
    const matches = (el) =>
      parts.some((p) => {
        if (p === "button") return el.tagName === "BUTTON";
        if (p === "a") return el.tagName === "A";
        if (p === "div") return el.tagName === "DIV";
        if (p === "input") return el.tagName === "INPUT";
        if (p === "span") return el.tagName === "SPAN";
        if (p === "select") return el.tagName === "SELECT";
        if (p === ":scope > .verdok-pelamar-badge") return false;
        return false;
      });
    const out = [];
    const walk = (node) => {
      for (const ch of node.children || []) {
        if (matches(ch)) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] || null;
  }
}

function makeCard({ nik, reg, jabatan, jenisFormasi }) {
  const txt =
    `Pelamar\nNIK: ${nik}\nNomor Registrasi: ${reg}\n` +
    `Jabatan: ${jabatan}\nJenis Formasi: ${jenisFormasi}\nVERIFIKASI`;
  const card = new StubEl("div", { innerText: txt });
  const btn = new StubEl("button", { innerText: "VERIFIKASI", textContent: "VERIFIKASI" });
  card.appendChild(btn);
  return { card, btn, txt };
}

function createContentHarness(body, url = "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026") {
  let msgHandler = null;
  const document = {
    body,
    documentElement: body,
    querySelectorAll: (sel) => body.querySelectorAll(sel),
    querySelector: (sel) => body.querySelector(sel),
    createElement: (tag) => new StubEl(tag),
    getElementById: () => null,
    dispatchEvent: () => true,
  };
  const ctx = {
    window: { location: { href: url } },
    document,
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    Event: class {
      constructor(type, opts = {}) {
        this.type = type;
        this.bubbles = Boolean(opts.bubbles);
      }
    },
    MouseEvent: class {
      constructor(type, opts = {}) {
        this.type = type;
        this.bubbles = Boolean(opts.bubbles);
      }
    },
    KeyboardEvent: class {
      constructor(type, opts = {}) {
        this.type = type;
        this.key = opts.key || "";
      }
    },
    chrome: {
      runtime: {
        onMessage: { addListener: (fn) => { msgHandler = fn; } },
        sendMessage: () => Promise.resolve(),
      },
      storage: { local: { get: async () => ({}), set: async () => {} } },
    },
    console,
    setTimeout,
    clearTimeout,
    Date,
    Promise,
  };
  vm.runInNewContext(CONTENT_JS, ctx, { filename: "content.js" });
  const dispatch = (msg) =>
    new Promise((resolve) => {
      msgHandler(msg, {}, resolve);
    });
  return { dispatch };
}

test("isSltaUmumFilterActive ignores Jabatan/Jenis Formasi text inside unfiltered applicant cards", async () => {
  const card1 = makeCard({
    nik: "3201010000000001",
    reg: "3008111899000001",
    jabatan: "PENGADMINISTRASI PERKANTORAN",
    jenisFormasi: "PENYANDANG DISABILITAS",
  });
  const card2 = makeCard({
    nik: "3201010000000002",
    reg: "3008111899000002",
    jabatan: "ANALIS HUKUM AHLI PERTAMA",
    jenisFormasi: "UMUM",
  });

  const body = new StubEl("body", {
    innerText: `Daftar Pelamar\n${card1.txt}\n${card2.txt}`,
  });
  body.appendChild(card1.card);
  body.appendChild(card2.card);

  const { dispatch } = createContentHarness(body);
  const stUnfiltered = await dispatch({ type: "GET_SSCASN_PAGE_STATE", mode: "slta" });
  assert.equal(stUnfiltered.ok, true);
  assert.equal(stUnfiltered.state.filterActive, false, "must NOT treat card text as active SLTA filter");

  // Missing Status: BELUM_VERIFIKASI must still keep filterActive false
  body.innerText =
    `Daftar Pelamar\nFilter Data: Jabatan: PENGADMINISTRASI PERKANTORAN Jenis Formasi: UMUM\n${card1.txt}`;
  const stNoStatus = await dispatch({ type: "GET_SSCASN_PAGE_STATE", mode: "slta" });
  assert.equal(stNoStatus.state.filterActive, false, "must require Status: BELUM_VERIFIKASI");

  // Also ensure card1 (DISABILITAS) is rejected by findVisibleSltaUmumCards even if filter chip appears
  body.innerText =
    `Daftar Pelamar\nFilter Data: Status: BELUM_VERIFIKASI Jabatan: PENGADMINISTRASI PERKANTORAN Jenis Formasi: UMUM\n${card1.txt}`;
  const stFiltered = await dispatch({ type: "GET_SSCASN_PAGE_STATE", mode: "slta" });
  assert.equal(stFiltered.state.filterActive, true);
  assert.equal(stFiltered.state.sltaCardCount, 0, "must reject non-UMUM card based on Jenis Formasi text");
});

test("APPLY_SLTA_UMUM_FILTER clicks innermost filter bar, selects Status BELUM_VERIFIKASI + Jabatan + Jenis Formasi, and returns ok:false if any fails", async () => {
  let outerClicks = 0;
  let innerClicks = 0;
  const body = new StubEl("body", { innerText: "Daftar Pelamar" });
  const outerWrapper = new StubEl("div", {
    id: "root",
    textContent: "Klik di sini untuk memfilter data pelamar",
    onClick: () => {
      outerClicks += 1;
    },
  });
  const innerFilterBar = new StubEl("div", {
    className: "filter-bar",
    textContent: "Klik di sini untuk memfilter data pelamar",
    onClick: () => {
      innerClicks += 1;
      const selStatus = new StubEl("select", {
        name: "status",
        options: [
          { value: "", text: "Semua Status" },
          { value: "BELUM_VERIFIKASI", text: "BELUM_VERIFIKASI" },
          { value: "MS", text: "MS" },
        ],
      });
      const selJab = new StubEl("select", {
        name: "jabatan",
        options: [
          { value: "", text: "Semua Jabatan" },
          { value: "1", text: "PENGADMINISTRASI PERKANTORAN" },
        ],
      });
      // Intentionally omit UMUM option to verify ok:false when Jenis Formasi fails
      const selJf = new StubEl("select", {
        name: "jenis_formasi",
        options: [{ value: "", text: "Semua Jenis Formasi" }],
      });
      outerWrapper.appendChild(selStatus);
      outerWrapper.appendChild(selJab);
      outerWrapper.appendChild(selJf);
    },
  });
  outerWrapper.appendChild(innerFilterBar);
  body.appendChild(outerWrapper);

  const { dispatch } = createContentHarness(body);
  const res = await dispatch({ type: "APPLY_SLTA_UMUM_FILTER" });
  assert.equal(outerClicks, 0, "must not click outer wrapper div");
  assert.equal(innerClicks, 1, "must click innermost filter bar");
  assert.ok(res && res.status && res.jabatan, `expected status & jabatan result, got: ${JSON.stringify(res)}`);
  assert.equal(res.status.ok, true);
  assert.equal(res.status.selected, "BELUM_VERIFIKASI");
  assert.equal(res.jabatan.ok, true);
  assert.equal(res.jenisFormasi.ok, false);
  assert.equal(res.ok, false, "must return ok:false when Jenis Formasi fails");
});

test("APPLY_SLTA_UMUM_FILTER opens Filter Data bar when chips already exist and selects Status BELUM_VERIFIKASI", async () => {
  let barClicks = 0;
  let applyClicks = 0;
  let selStatus = null;
  let selJab = null;
  let selJf = null;
  const body = new StubEl("body", {
    innerText: "Daftar Pelamar\nFilter Data: Jabatan: PENGADMINISTRASI PERKANTORAN Jenis Formasi: UMUM",
  });
  const filterBar = new StubEl("div", {
    className: "filter-bar",
    textContent: "Filter Data: Jabatan: PENGADMINISTRASI PERKANTORAN Jenis Formasi: UMUM",
  });
  const filterLabel = new StubEl("span", {
    textContent: "Filter Data:",
    onClick: () => {
      barClicks += 1;
      selStatus = new StubEl("select", {
        name: "status_verifikasi",
        options: [
          { value: "", text: "Semua Status" },
          { value: "BELUM_VERIFIKASI", text: "BELUM_VERIFIKASI" },
        ],
      });
      selJab = new StubEl("select", {
        name: "jabatan",
        options: [
          { value: "", text: "Semua Jabatan" },
          { value: "1", text: "PENGADMINISTRASI PERKANTORAN" },
        ],
      });
      selJf = new StubEl("select", {
        name: "jenis_formasi",
        options: [
          { value: "", text: "Semua Jenis Formasi" },
          { value: "1", text: "UMUM" },
        ],
      });
      const applyBtn = new StubEl("button", {
        textContent: "Terapkan",
        onClick: () => {
          applyClicks += 1;
        },
      });
      body.appendChild(selStatus);
      body.appendChild(selJab);
      body.appendChild(selJf);
      body.appendChild(applyBtn);
    },
  });
  filterBar.appendChild(filterLabel);
  body.appendChild(filterBar);

  const { dispatch } = createContentHarness(body);
  const res = await dispatch({ type: "APPLY_SLTA_UMUM_FILTER" });
  assert.equal(barClicks, 1, "must click Filter Data fallback when placeholder text is gone");
  assert.equal(res.ok, true);
  assert.equal(res.status.ok, true);
  assert.equal(selStatus.value, "BELUM_VERIFIKASI");
  assert.equal(selJab.value, "1");
  assert.equal(selJf.value, "1");
  assert.equal(applyClicks, 1);
  assert.match(res.message, /Status: BELUM_VERIFIKASI ✓/);
});

test("sidepanel.js retries APPLY_SLTA_UMUM_FILTER on ok:false and waits for pre-filter stale cards to settle", async () => {
  const elMap = new Map();
  const makeDomEl = (id) => {
    const listeners = {};
    const el = {
      id,
      value: "",
      textContent: "",
      innerHTML: "",
      checked: false,
      disabled: false,
      style: {},
      dataset: {},
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
      appendChild() {},
      click() { for (const fn of listeners.click || []) fn({ target: el }); },
      querySelector: () => null,
      querySelectorAll: () => [],
    };
    elMap.set(id, el);
    return el;
  };
  const ids = [
    "autoSltaStatus",
    "btnAutoSlta",
    "btnModeSlta",
    "btnModeS1",
    "autoModeTitle",
    "s1TargetWrap",
    "selS1Jabatan",
    "chkAutoSltaMultiTab",
    "inAutoSltaStandbyCount",
    "chkSkipClosedApplicant",
    "btnResetClosedApplicants",
    "closedApplicantsCount",
    "chkS1TmsHunt",
    "chkS1MsHunt",
  ];
  ids.forEach(makeDomEl);

  let applyAttempts = 0;
  let clickAttempts = 0;
  let filterChipActive = false;
  let cardsRefreshed = false;

  const ctx = {
    RULES: { jabatan: [], tms_templates: [], s1_rules: {} },
    document: {
      getElementById: (id) => elMap.get(id) || makeDomEl(id),
      createElement: () => makeDomEl("dyn"),
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
    },
    window: { addEventListener() {} },
    fetch: async () => ({ ok: true, json: async () => ({ ok: true, status: "ok", ...RULES_JSON }) }),
    chrome: {
      storage: { local: { get: async () => ({}), set: async () => {}, remove: async () => {} } },
      runtime: {
        onMessage: { addListener() {} },
        sendMessage: async () => ({ ok: true }),
        getURL: (p) => `chrome-extension://test/${p}`,
      },
      tabs: {
        query: async () => [{ id: 101, url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026" }],
        sendMessage: async (_tabId, msg) => {
          if (msg.type === "GET_SSCASN_PAGE_STATE") {
            const niks = cardsRefreshed ? ["3201010000000099"] : ["3201010000000001"];
            return {
              ok: true,
              state: {
                url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026",
                pageType: "list",
                filterActive: filterChipActive,
                sltaCardCount: 1,
                totalSltaCardCount: 1,
                topApplicantNik: niks[0],
                visibleNiks: niks,
                allVisibleNiks: niks,
                listError: "",
                listEmptyState: false,
                pendingDetailClose: null,
                autoClaimed: null,
                fastRoamEvents: [],
              },
            };
          }
          if (msg.type === "APPLY_SLTA_UMUM_FILTER") {
            applyAttempts += 1;
            if (applyAttempts === 1) {
              return { ok: false, message: "Panel belum siap" };
            }
            filterChipActive = true;
            return { ok: true, message: "OK" };
          }
          if (msg.type === "CLICK_TOP_SLTA_VERIFIKASI") {
            clickAttempts += 1;
            return { ok: true, nik: cardsRefreshed ? "3201010000000099" : "3201010000000001" };
          }
          return { ok: true };
        },
      },
    },
    Audio: class {
      play() { return Promise.resolve(); }
    },
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout,
    clearTimeout,
    AbortSignal,
    Date,
    console,
  };

  let scheduledTick = null;
  const ctxWithTimer = {
    ...ctx,
    globalThis: {},
    setInterval: (fn) => { scheduledTick = fn; return 1; },
  };
  ctxWithTimer.globalThis = ctxWithTimer;
  vm.runInNewContext(RULES_ENGINE_JS, ctxWithTimer, { filename: "rules_engine.js" });
  vm.runInNewContext(SIDEPANEL_JS, ctxWithTimer, { filename: "sidepanel.js" });
  await new Promise((r) => setTimeout(r, 40));

  // Start Auto SLTA via btnAutoSlta click (first tick hits APPLY_SLTA_UMUM_FILTER -> ok:false)
  elMap.get("btnToggleAutoSlta").click();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(applyAttempts, 1, `status=${elMap.get("autoSltaStatus").textContent}`);
  assert.equal(clickAttempts, 0);

  // Wait past 450ms retry cooldown, then run tick 2 -> retries APPLY_SLTA_UMUM_FILTER -> succeeds
  await new Promise((r) => setTimeout(r, 470));
  await scheduledTick();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(applyAttempts, 2, "must retry APPLY_SLTA_UMUM_FILTER after ok:false");
  assert.equal(clickAttempts, 0);

  // Tick 3 after 260ms while pre-filter NIK is still unchanged and within 1200ms settle window -> must NOT click stale card!
  await new Promise((r) => setTimeout(r, 270));
  await scheduledTick();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(clickAttempts, 0, "must wait for stale pre-filter cards to refresh");

  // Once filtered cards load (NIK changes), next tick claims the new card!
  cardsRefreshed = true;
  await scheduledTick();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(clickAttempts, 1, "must click filtered card once list updates");

  elMap.get("btnToggleAutoSlta").click();
});

test("findApplicantCards & isSltaUmumFilterActive work when only 1 card sits under a wrapper containing Filter Data", async () => {
  const body = new StubEl("body");
  const pageSection = new StubEl("div", { className: "list-page-section" });
  const headerBar = new StubEl("div", {
    innerText: "Daftar Pelamar\nFilter Data: Status: BELUM_VERIFIKASI Jabatan: PENGADMINISTRASI PERKANTORAN Jenis Formasi: UMUM",
  });
  const cardGrid = new StubEl("div", { className: "cards-grid" });
  const { card } = makeCard({
    nik: "3201010000000077",
    reg: "3008111899000077",
    jabatan: "PENGADMINISTRASI PERKANTORAN",
    jenisFormasi: "UMUM",
  });

  // Emulate real Chrome computed innerText on parent containers
  Object.defineProperty(cardGrid, "innerText", {
    get() {
      return cardGrid.children.map((c) => c.innerText || "").join("\n");
    },
  });
  Object.defineProperty(pageSection, "innerText", {
    get() {
      return pageSection.children.map((c) => c.innerText || "").join("\n");
    },
  });
  Object.defineProperty(body, "innerText", {
    get() {
      return body.children.map((c) => c.innerText || "").join("\n");
    },
  });

  cardGrid.appendChild(card);
  pageSection.appendChild(headerBar);
  pageSection.appendChild(cardGrid);
  body.appendChild(pageSection);

  const { dispatch } = createContentHarness(body);
  const st = await dispatch({ type: "GET_SSCASN_PAGE_STATE", mode: "slta" });
  assert.equal(st.ok, true);
  assert.equal(st.state.filterActive, true, "single card must NOT erase Filter Data bar");
  assert.equal(st.state.sltaCardCount, 1);
  assert.equal(st.state.topApplicantNik, "3201010000000077");
  assert.equal(
    pageSection.children.some((ch) => (ch.className || "").includes("verdok-pelamar-badge")),
    false,
    "badge must never be attached above Filter Data bar"
  );
});

test("sidepanel.js ignores SSCASN_FAST_ROAMED and SSCASN_FAST_CLAIMED from another Chrome window", async () => {
  const elMap = new Map();
  const makeDomEl = (id) => {
    const listeners = {};
    const el = {
      id,
      value: "",
      textContent: "",
      innerHTML: "",
      checked: false,
      disabled: false,
      style: {},
      dataset: {},
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
      appendChild() {},
      click() { for (const fn of listeners.click || []) fn({ target: el }); },
      querySelector: () => null,
      querySelectorAll: () => [],
    };
    elMap.set(id, el);
    return el;
  };
  [
    "autoSltaStatus",
    "btnToggleAutoSlta",
    "btnModeSlta",
    "btnModeS1",
    "autoModeTitle",
    "s1TargetWrap",
    "selS1Jabatan",
    "chkAutoSltaMultiTab",
    "inAutoSltaStandbyCount",
    "chkSkipClosedApplicant",
    "btnResetClosedApplicants",
    "closedApplicantsCount",
    "chkS1TmsHunt",
    "chkS1MsHunt",
  ].forEach(makeDomEl);

  let runtimeListener = null;
  const ctx = {
    RULES: { jabatan: [], tms_templates: [], s1_rules: {} },
    document: {
      getElementById: (id) => elMap.get(id) || makeDomEl(id),
      createElement: () => makeDomEl("dyn"),
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
    },
    window: { addEventListener() {} },
    fetch: async () => ({ ok: true, json: async () => ({ ok: true, status: "ok", ...RULES_JSON }) }),
    chrome: {
      storage: { local: { get: async () => ({}), set: async () => {}, remove: async () => {} } },
      runtime: {
        onMessage: { addListener: (fn) => { runtimeListener = fn; } },
        sendMessage: async () => ({ ok: true }),
        getURL: (p) => `chrome-extension://test/${p}`,
      },
      tabs: {
        query: async () => [
          {
            id: 101,
            windowId: 1,
            url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026",
          },
        ],
        sendMessage: async () => ({
          ok: true,
          state: {
            url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026",
            pageType: "list",
            filterActive: true,
            sltaCardCount: 0,
            totalSltaCardCount: 0,
            visibleNiks: [],
            allVisibleNiks: [],
            listError: "",
            listEmptyState: false,
            pendingDetailClose: null,
            autoClaimed: null,
            fastRoamEvents: [],
          },
        }),
      },
    },
    Audio: class { play() { return Promise.resolve(); } },
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout,
    clearTimeout,
    AbortSignal,
    Date,
    console,
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(RULES_ENGINE_JS, ctx, { filename: "rules_engine.js" });
  vm.runInNewContext(SIDEPANEL_JS, ctx, { filename: "sidepanel.js" });
  await new Promise((r) => setTimeout(r, 40));

  elMap.get("btnToggleAutoSlta").click();
  await new Promise((r) => setTimeout(r, 40));
  const statusBefore = elMap.get("autoSltaStatus").textContent;

  // Event from Window 2 (Auto S-1) must be ignored by Window 1 (Auto SLTA)
  runtimeListener(
    {
      id: "win2-roam-1",
      type: "SSCASN_FAST_ROAMED",
      action: "roamed",
      failedNik: "3201010000009999",
      nextNik: "3201010000008888",
      errorText: "Terkunci verifikator lain",
    },
    { tab: { id: 202, windowId: 2 } }
  );
  runtimeListener(
    { type: "SSCASN_FAST_CLAIMED", nik: "3201010000008888" },
    { tab: { id: 202, windowId: 2 } }
  );

  assert.equal(ctx.autoSltaSkippedNiks.has("3201010000009999"), false);
  assert.equal(elMap.get("autoSltaStatus").textContent, statusBefore);

  elMap.get("btnToggleAutoSlta").click();
});

test("Flexible status filter supports RESET and switching back to BELUM_VERIFIKASI (SLTA + sidepanel UI)", async () => {
  const html = fs.readFileSync(path.join(EXT_DIR, "sidepanel.html"), "utf8");
  assert.match(html, /id="inAutoStatusFilter"/);
  assert.match(html, /<option value="BELUM_VERIFIKASI">/);
  assert.match(html, /<option value="RESET">/);

  const body = new StubEl("body", { innerText: "" });
  const selStatus = new StubEl("select", {
    textContent: "RESET",
    options: [
      { value: "", text: "Semua Status" },
      { value: "BELUM_VERIFIKASI", text: "BELUM_VERIFIKASI" },
      { value: "RESET", text: "RESET" },
    ],
  });
  selStatus.value = "RESET";
  const statusWrap = new StubEl("div");
  statusWrap.appendChild(selStatus);

  const selJab = new StubEl("select", {
    name: "Jabatan",
    options: [
      { value: "", text: "Semua Jabatan" },
      { value: "pp", text: "PENGADMINISTRASI PERKANTORAN" },
    ],
  });
  const selJf = new StubEl("select", {
    name: "Jenis Formasi",
    options: [
      { value: "", text: "Semua Jenis Formasi" },
      { value: "umum", text: "UMUM" },
    ],
  });
  const applyBtn = new StubEl("button", { innerText: "Terapkan" });
  body.appendChild(statusWrap);
  body.appendChild(selJab);
  body.appendChild(selJf);
  body.appendChild(applyBtn);

  const { dispatch } = createContentHarness(body);

  // Apply RESET
  const resReset = await dispatch({ type: "APPLY_SLTA_UMUM_FILTER", statusFilter: "RESET" });
  assert.equal(resReset.ok, true);
  assert.equal(selStatus.value, "RESET");
  assert.equal(selJab.value, "pp");
  assert.equal(selJf.value, "umum");
  assert.match(resReset.message, /Status: RESET ✓/);

  // Filter active check must strictly match the chosen statusFilter
  body.innerText =
    "Daftar Pelamar\nFilter Data: Status: BELUM_VERIFIKASI Jabatan: PENGADMINISTRASI PERKANTORAN Jenis Formasi: UMUM";
  const stMismatch = await dispatch({
    type: "GET_SSCASN_PAGE_STATE",
    mode: "slta",
    statusFilter: "RESET",
  });
  assert.equal(stMismatch.state.filterActive, false, "BELUM_VERIFIKASI chip must not satisfy RESET");

  const blockedReset = await dispatch({
    type: "CLICK_TOP_SLTA_VERIFIKASI",
    statusFilter: "RESET",
  });
  assert.equal(blockedReset.ok, false);
  assert.match(blockedReset.error || "", /RESET/i);

  body.innerText =
    "Daftar Pelamar\nFilter Data: Status: RESET Jabatan: PENGADMINISTRASI PERKANTORAN Jenis Formasi: UMUM";
  const stMatch = await dispatch({
    type: "GET_SSCASN_PAGE_STATE",
    mode: "slta",
    statusFilter: "RESET",
  });
  assert.equal(stMatch.state.filterActive, true);

  // Switch back from RESET to BELUM_VERIFIKASI using RESET trigger label
  const resBack = await dispatch({ type: "APPLY_SLTA_UMUM_FILTER", statusFilter: "BELUM_VERIFIKASI" });
  assert.equal(resBack.ok, true);
  assert.equal(selStatus.value, "BELUM_VERIFIKASI");
  assert.match(resBack.message, /Status: BELUM_VERIFIKASI ✓/);
});

test("Flexible status filter supports KOREKSI (priority + BUTUH KOREKSI fallback) and custom status values", async () => {
  const html = fs.readFileSync(path.join(EXT_DIR, "sidepanel.html"), "utf8");
  assert.match(html, /<option value="KOREKSI">/);
  assert.match(html, /<option value="__CUSTOM__">/);
  assert.match(html, /id="inAutoStatusFilterCustom"/);

  // 1) Exact KOREKSI preferred even if BUTUH KOREKSI appears earlier
  const body = new StubEl("body", { innerText: "" });
  const selStatus = new StubEl("select", {
    textContent: "BELUM_VERIFIKASI",
    options: [
      { value: "", text: "Semua Status" },
      { value: "BELUM_VERIFIKASI", text: "BELUM_VERIFIKASI" },
      { value: "BUTUH_KOREKSI", text: "BUTUH KOREKSI" },
      { value: "KOREKSI", text: "KOREKSI" },
      { value: "PENDING_CEK", text: "PENDING CEK" },
    ],
  });
  selStatus.value = "BELUM_VERIFIKASI";
  const selJab = new StubEl("select", {
    name: "Jabatan",
    options: [{ value: "pp", text: "PENGADMINISTRASI PERKANTORAN" }],
  });
  const selJf = new StubEl("select", {
    name: "Jenis Formasi",
    options: [{ value: "umum", text: "UMUM" }],
  });
  body.appendChild(selStatus);
  body.appendChild(selJab);
  body.appendChild(selJf);
  body.appendChild(new StubEl("button", { innerText: "Terapkan" }));

  const { dispatch } = createContentHarness(body);

  const resKoreksi = await dispatch({ type: "APPLY_SLTA_UMUM_FILTER", statusFilter: "KOREKSI" });
  assert.equal(resKoreksi.ok, true);
  assert.equal(selStatus.value, "KOREKSI");
  assert.match(resKoreksi.message, /Status: KOREKSI ✓/);

  // Chip matching accepts KOREKSI & BUTUH KOREKSI, rejects BELUM_VERIFIKASI
  body.innerText =
    "Daftar Pelamar\nFilter Data: Status: BELUM_VERIFIKASI Jabatan: PENGADMINISTRASI PERKANTORAN Jenis Formasi: UMUM";
  const stMismatch = await dispatch({ type: "GET_SSCASN_PAGE_STATE", mode: "slta", statusFilter: "KOREKSI" });
  assert.equal(stMismatch.state.filterActive, false);

  body.innerText =
    "Daftar Pelamar\nFilter Data: Status: KOREKSI Jabatan: PENGADMINISTRASI PERKANTORAN Jenis Formasi: UMUM";
  const stMatch = await dispatch({ type: "GET_SSCASN_PAGE_STATE", mode: "slta", statusFilter: "KOREKSI" });
  assert.equal(stMatch.state.filterActive, true);

  body.innerText =
    "Daftar Pelamar\nFilter Data: Status: BUTUH KOREKSI Jabatan: PENGADMINISTRASI PERKANTORAN Jenis Formasi: UMUM";
  const stMatchButuh = await dispatch({ type: "GET_SSCASN_PAGE_STATE", mode: "slta", statusFilter: "KOREKSI" });
  assert.equal(stMatchButuh.state.filterActive, true);

  // 2) Custom status value (PENDING_CEK) matches option "PENDING CEK" & can switch back to BELUM_VERIFIKASI
  const resCustom = await dispatch({ type: "APPLY_SLTA_UMUM_FILTER", statusFilter: "pending cek" });
  assert.equal(resCustom.ok, true);
  assert.equal(selStatus.value, "PENDING_CEK");
  selStatus.textContent = "PENDING CEK";

  body.innerText =
    "Daftar Pelamar\nFilter Data: Status: PENDING CEK Jabatan: PENGADMINISTRASI PERKANTORAN Jenis Formasi: UMUM";
  const stCustom = await dispatch({ type: "GET_SSCASN_PAGE_STATE", mode: "slta", statusFilter: "PENDING_CEK" });
  assert.equal(stCustom.state.filterActive, true);

  const resBackFromCustom = await dispatch({ type: "APPLY_SLTA_UMUM_FILTER", statusFilter: "BELUM_VERIFIKASI" });
  assert.equal(resBackFromCustom.ok, true);
  assert.equal(selStatus.value, "BELUM_VERIFIKASI");

  // 3) Fallback to BUTUH KOREKSI when exact KOREKSI option is absent
  const body2 = new StubEl("body", { innerText: "" });
  const selStatus2 = new StubEl("select", {
    textContent: "BELUM_VERIFIKASI",
    options: [
      { value: "BELUM_VERIFIKASI", text: "BELUM_VERIFIKASI" },
      { value: "BUTUH_KOREKSI", text: "BUTUH KOREKSI" },
    ],
  });
  body2.appendChild(selStatus2);
  body2.appendChild(new StubEl("select", { name: "Jabatan", options: [{ value: "pp", text: "PENGADMINISTRASI PERKANTORAN" }] }));
  body2.appendChild(new StubEl("select", { name: "Jenis Formasi", options: [{ value: "umum", text: "UMUM" }] }));
  body2.appendChild(new StubEl("button", { innerText: "Terapkan" }));
  const { dispatch: dispatch2 } = createContentHarness(body2);
  const resFallback = await dispatch2({ type: "APPLY_SLTA_UMUM_FILTER", statusFilter: "KOREKSI" });
  assert.equal(resFallback.ok, true);
  assert.equal(selStatus2.value, "BUTUH_KOREKSI");
  assert.match(resFallback.message, /Status: BUTUH KOREKSI ✓/);
});
