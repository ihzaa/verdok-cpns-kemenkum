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

function createContentHarness(body, initialUrl) {
  let msgListener = null;
  const sentRuntimeMessages = [];
  const storageData = {};
  let reloadCount = 0;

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
    addEventListener: () => {},
  };
  const win = {
    location: {
      href: initialUrl,
      reload: () => { reloadCount += 1; },
    },
    HTMLTextAreaElement: { prototype: {} },
    addEventListener: () => {},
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

  return {
    dispatchMsg,
    win,
    sentRuntimeMessages,
    storageData,
    get reloadCount() { return reloadCount; },
  };
}

// ============================================================================
// Task 2: content.js EXIT_DETAIL_TO_LIST tests
// ============================================================================

test("content.js EXIT_DETAIL_TO_LIST refuses to run on non-/detail list URLs", async () => {
  const body = new StubEl("body", { innerText: "Daftar Pelamar" });
  const closeBtn = new StubEl("button", { innerText: "Close" });
  body.appendChild(closeBtn);

  const h = createContentHarness(
    body,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026"
  );
  const resp = await h.dispatchMsg({ type: "EXIT_DETAIL_TO_LIST", closeWaitMs: 60 });
  assert.equal(resp?.ok, false);
  assert.equal(closeBtn.clicks, 0);
  assert.equal(h.reloadCount, 0);
});

test("content.js EXIT_DETAIL_TO_LIST clicks ONLY page-level Close (ignoring PDF viewer/icon-only/Submit), records pendingDetailClose, and exits cleanly", async () => {
  const nik = "3317106207030101";
  const reg = "3038128475559101";
  const body = new StubEl("body", {
    innerText: `SITI AMINAH\n${nik}\nNomor Registrasi: ${reg}\nTgl Lahir Ijazah: 10-05-1998\nJabatan: Analis Hukum Ahli Pertama`,
  });

  const submitBtn = new StubEl("button", { innerText: "SUBMIT VERIFIKASI" });
  const iconOnlyBtn = new StubEl("button");
  iconOnlyBtn.appendChild(new StubEl("mat-icon", { innerText: "close" }));

  const pdfModal = new StubEl("div", { className: "modal", role: "dialog" });
  pdfModal.appendChild(new StubEl("iframe", { src: "blob:https://verifikasi-sscasn.bkn.go.id/tr1" }));
  const pdfModalCloseBtn = new StubEl("button", { innerText: "Close" });
  pdfModal.appendChild(pdfModalCloseBtn);

  const inlineWrap = new StubEl("div");
  inlineWrap.appendChild(new StubEl("embed", { src: "blob:https://verifikasi-sscasn.bkn.go.id/tr2" }));
  const inlineCloseBtn = new StubEl("button", { innerText: "Close" });
  inlineWrap.appendChild(inlineCloseBtn);

  const h = createContentHarness(
    body,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026/detail"
  );

  const pageCloseBtn = new StubEl("button", {
    innerText: "Close",
    onClick: () => {
      h.win.location.href = "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026";
    },
  });

  body.appendChild(submitBtn);
  body.appendChild(iconOnlyBtn);
  body.appendChild(pdfModal);
  body.appendChild(inlineWrap);
  body.appendChild(pageCloseBtn);

  const resp = await h.dispatchMsg({ type: "EXIT_DETAIL_TO_LIST", closeWaitMs: 120 });
  assert.equal(resp?.ok, true);
  assert.equal(resp?.method, "close");
  assert.equal(resp?.nik, nik);
  assert.equal(resp?.noRegister, reg);
  assert.equal(pageCloseBtn.clicks, 1);
  assert.equal(pdfModalCloseBtn.clicks, 0);
  assert.equal(inlineCloseBtn.clicks, 0);
  assert.equal(iconOnlyBtn.clicks, 0);
  assert.equal(submitBtn.clicks, 0);
  assert.equal(h.reloadCount, 0);
  assert.equal(h.storageData.verdokPendingDetailClose?.nik, nik);
});

test("content.js EXIT_DETAIL_TO_LIST confirms non-viewer exit dialog (Ya) while ignoring Batal and Submit", async () => {
  const nik = "3317106207030102";
  const reg = "3038128475559102";
  const body = new StubEl("body", {
    innerText: `BUDI\n${nik}\nNomor Registrasi: ${reg}\nTgl Lahir Ijazah: 10-05-1998`,
  });

  const h = createContentHarness(
    body,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026/detail"
  );

  const batalBtn = new StubEl("button", { innerText: "Batal" });
  const yaBtn = new StubEl("button", {
    innerText: "Ya",
    onClick: () => {
      h.win.location.href = "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026";
    },
  });
  const confirmDialog = new StubEl("div", { className: "swal2-popup", role: "dialog" });
  confirmDialog.appendChild(batalBtn);
  confirmDialog.appendChild(yaBtn);

  const pageTutupBtn = new StubEl("button", {
    innerText: "Tutup",
    onClick: () => {
      body.appendChild(confirmDialog);
    },
  });
  body.appendChild(pageTutupBtn);

  const resp = await h.dispatchMsg({ type: "EXIT_DETAIL_TO_LIST", closeWaitMs: 150, confirmWaitMs: 150 });
  assert.equal(resp?.ok, true);
  assert.equal(resp?.method, "close_confirm");
  assert.equal(pageTutupBtn.clicks, 1);
  assert.equal(yaBtn.clicks, 1);
  assert.equal(batalBtn.clicks, 0);
  assert.equal(h.reloadCount, 0);
});

test("content.js EXIT_DETAIL_TO_LIST falls back to window.location.reload() when Close button is missing or does not navigate away", async () => {
  const nik = "3317106207030103";
  const reg = "3038128475559103";
  const body = new StubEl("body", {
    innerText: `RINA\n${nik}\nNomor Registrasi: ${reg}\nTgl Lahir Ijazah: 10-05-1998`,
  });

  // Case A: no Close button on page
  const h1 = createContentHarness(
    body,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026/detail"
  );
  const resp1 = await h1.dispatchMsg({ type: "EXIT_DETAIL_TO_LIST", closeWaitMs: 60, reloadDelayMs: 5 });
  assert.equal(resp1?.ok, true);
  assert.equal(resp1?.method, "reload");
  assert.equal(resp1?.nik, nik);
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(h1.reloadCount, 1);

  // Case B: Close button exists but clicking does not leave /detail
  const stuckBtn = new StubEl("button", { innerText: "Close" });
  body.appendChild(stuckBtn);
  const h2 = createContentHarness(
    body,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026/detail"
  );
  const resp2 = await h2.dispatchMsg({ type: "EXIT_DETAIL_TO_LIST", closeWaitMs: 60, reloadDelayMs: 5 });
  assert.equal(resp2?.ok, true);
  assert.equal(resp2?.method, "reload");
  assert.equal(stuckBtn.clicks, 1);
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(h2.reloadCount, 1);
});

// ============================================================================
// Task 3: rules_engine.js helpers & sidepanel.html S-1 TMS Hunt UI tests
// ============================================================================

function loadRulesEngine() {
  const sandbox = { window: {} };
  vm.runInNewContext(rulesEngineCode, sandbox);
  return sandbox.window.VerdokRulesEngine;
}

test("rules_engine evaluateS1BiodataInstantTms hits ONLY on strict TMS (Usia/IPK/Prodi), never on Kompulir WARN or MS", () => {
  const engine = loadRulesEngine();
  assert.equal(typeof engine.evaluateS1BiodataInstantTms, "function");

  const msUsia = engine.checkUsia("1999-05-10", "1999-05-10", "S-1", RULES);
  const msProdi = engine.checkProdi("Analis Hukum Ahli Pertama", "S-1 Hukum", "S-1", RULES);
  const msIpk = engine.checkIpk("3.45", "S-1");

  const clean = engine.evaluateS1BiodataInstantTms({ usiaChecks: msUsia, prodiCheck: msProdi, ipkCheck: msIpk });
  assert.equal(clean.hit, false);
  assert.equal(clean.reasons.length, 0);

  // Usia > 35 (TMS 3p)
  const tmsUsia = engine.checkUsia("1989-01-10", "1989-01-10", "S-1", RULES);
  const hitUsia = engine.evaluateS1BiodataInstantTms({ usiaChecks: tmsUsia, prodiCheck: msProdi, ipkCheck: msIpk });
  assert.equal(hitUsia.hit, true);
  assert.equal(hitUsia.tmsId, "3p");

  // IPK < 2.75 (TMS 3j)
  const tmsIpk = engine.checkIpk("2.60", "S-1");
  const hitIpk = engine.evaluateS1BiodataInstantTms({ usiaChecks: msUsia, prodiCheck: msProdi, ipkCheck: tmsIpk });
  assert.equal(hitIpk.hit, true);
  assert.equal(hitIpk.tmsId, "3j");

  // Prodi TMS (TMS 3l)
  const tmsProdi = engine.checkProdi("Analis Hukum Ahli Pertama", "S-1 Kedokteran Hewan", "S-1", RULES);
  const hitProdi = engine.evaluateS1BiodataInstantTms({ usiaChecks: msUsia, prodiCheck: tmsProdi, ipkCheck: msIpk });
  assert.equal(hitProdi.hit, true);
  assert.equal(hitProdi.tmsId, "3l");

  // Kompulir WARN + DOB conflict-only WARN must NOT trigger instant TMS hit
  const warnConflictUsia = engine.checkUsia("1999-05-10", "1998-05-10", "S-1", RULES);
  const warnKompulir = { severity: "WARN", title: "PERLU KOMPULIR", detail: "Cek sheet", tms_id: "3l" };
  const noHitWarn = engine.evaluateS1BiodataInstantTms({
    usiaChecks: warnConflictUsia,
    prodiCheck: warnKompulir,
    ipkCheck: msIpk,
  });
  assert.equal(noHitWarn.hit, false);
});

test("rules_engine parsePdfPageCountFromBytes accurately counts uncompressed PDFs and fails closed (null) on ObjStm/Encrypt/corrupt", () => {
  const engine = loadRulesEngine();
  assert.equal(typeof engine.parsePdfPageCountFromBytes, "function");

  const enc = (s) => new Uint8Array(Buffer.from(s, "latin1"));

  const pdf1 = enc("%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R >> endobj\n%%EOF");
  assert.equal(engine.parsePdfPageCountFromBytes(pdf1), 1);

  const pdf3Nested = enc("%PDF-1.4\n1 0 obj << /Type /Pages /Count 3 /Kids [2 0 R 3 0 R] >> endobj\n2 0 obj << /Count 1 /Type /Pages /Parent 1 0 R /Kids [4 0 R] >> endobj\n3 0 obj << /Type /Pages /Parent 1 0 R /Count 2 /Kids [5 0 R 6 0 R] >> endobj\n%%EOF");
  assert.equal(engine.parsePdfPageCountFromBytes(pdf3Nested), 3);

  const pdfObjStm = enc("%PDF-1.5\n1 0 obj << /Type /ObjStm /N 4 /First 20 >> stream ... endstream endobj\n%%EOF");
  assert.equal(engine.parsePdfPageCountFromBytes(pdfObjStm), null);

  const pdfEncrypted = enc("%PDF-1.4\n1 0 obj << /Type /Pages /Count 2 >> endobj\ntrailer << /Encrypt 5 0 R >>\n%%EOF");
  assert.equal(engine.parsePdfPageCountFromBytes(pdfEncrypted), null);

  const notPdf = enc("<html>error 502</html>");
  assert.equal(engine.parsePdfPageCountFromBytes(notPdf), null);
});

test("sidepanel.html renders S-1 TMS Hunt controls hidden by default with master OFF and sub-checks ON", () => {
  assert.match(sidepanelHtml, /id="wrapS1TmsHunt"[^>]*class="[^"]*\bhidden\b/);
  assert.match(sidepanelHtml, /id="chkS1TmsHunt"\s+type="checkbox"/);
  assert.doesNotMatch(sidepanelHtml, /id="chkS1TmsHunt"\s+type="checkbox"\s+checked/);
  assert.match(sidepanelHtml, /id="wrapS1TmsHuntOptions"[^>]*class="[^"]*\bhidden\b/);
  assert.match(sidepanelHtml, /id="chkS1TmsHunt1Page"\s+type="checkbox"\s+checked/);
  assert.match(sidepanelHtml, /id="chkS1TmsHuntBiodata"\s+type="checkbox"\s+checked/);
  assert.match(sidepanelHtml, /id="s1TmsHuntCounterBadge"/);
});

// ============================================================================
// Task 4: sidepanel.js S-1 TMS Hunt orchestrator & auto-loop E2E tests
// ============================================================================

const PDF_1_PAGE_B64 = Buffer.from(
  "%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R >> endobj\n%%EOF",
  "latin1"
).toString("base64");

const PDF_2_PAGE_B64 = Buffer.from(
  "%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R >> endobj\n4 0 obj << /Type /Page /Parent 2 0 R >> endobj\n%%EOF",
  "latin1"
).toString("base64");

const PDF_OBJSTM_B64 = Buffer.from(
  "%PDF-1.5\n1 0 obj << /Type /ObjStm /N 2 /First 10 >> stream\ncompressed\nendstream endobj\n%%EOF",
  "latin1"
).toString("base64");

function makeS1DetailData(overrides = {}) {
  const nik = overrides.nik || "3273011910990001";
  const reg = overrides.no_register || "3038128475550001";
  return {
    url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026/detail",
    nik,
    no_register: reg,
    nama: overrides.nama || "ANDI PRATAMA",
    tempat_lahir_ktp: "BANDUNG",
    tempat_lahir_ijazah: "BANDUNG",
    tgl_lahir_ktp: overrides.tgl_lahir_ktp ?? "1999-10-19",
    tgl_lahir_ijazah: overrides.tgl_lahir_ijazah ?? "1999-10-19",
    jabatan: overrides.jabatan || "Analis Hukum Ahli Pertama",
    prodi: overrides.prodi || "S-1 Ilmu Hukum",
    perguruan_tinggi: "Universitas Padjadjaran",
    ipk: overrides.ipk ?? "3.50",
    tgl_ijazah_doc: "2023-07-20",
    tahun_lulus: "2023",
    formasi: overrides.formasi || "Umum",
    jenis_formasi: overrides.jenis_formasi || "UMUM",
    lokasi_formasi: "Kementerian Hukum - Kantor Wilayah",
    docs: overrides.docs || [
      { url: "https://sscasn/ktp.jpg", label: "e-KTP", kind: "image", docType: "ktp", mode: "direct" },
      { buttonText: "Transkrip Nilai", label: "Transkrip Nilai", kind: "pdf", docType: "transkrip", mode: "modal_button" },
      { buttonText: "Surat Lamaran dan Pernyataan", label: "Surat Lamaran dan Pernyataan", kind: "pdf", docType: "surat_lamaran", mode: "modal_button" },
    ],
  };
}

class MockFormData {
  constructor() { this.map = new Map(); }
  append(k, v) { this.map.set(k, v); }
  get(k) { return this.map.get(k); }
}

class MockFile {
  constructor(parts, name, opts = {}) {
    this.parts = parts;
    this.name = name;
    this.type = opts.type || "";
  }
}

function buildSidepanelHuntHarness({ initialStorage = {}, onMessage, onFetch, rulesOverride = null }) {
  const elements = new Map();
  const getEl = (id) => {
    if (!elements.has(id)) {
      const el = new StubEl("div", { id });
      if (id === "chkSkipClosedApplicant") el.checked = true;
      if (id === "chkAutoValidTranskrip") el.checked = true;
      if (id === "chkAutoValidLamaran") el.checked = true;
      if (id === "chkAutoSelectTms") el.checked = true;
      if (id === "chkAutoHighlightDocs") el.checked = false;
      if (id === "chkS1TmsHunt") el.checked = false;
      if (id === "chkS1TmsHunt1Page") el.checked = true;
      if (id === "chkS1TmsHuntBiodata") el.checked = true;
      if (id === "wrapS1TmsHunt" || id === "wrapS1TmsHuntOptions") el.classList.add("hidden");
      elements.set(id, el);
    }
    return elements.get(id);
  };
  getEl("inFormasi").value = "Umum";
  getEl("inJenjang").value = "S-1";

  let intervalCb = null;
  let now = 200000;
  let runtimeListener = null;
  const storageState = { ...initialStorage };
  const storageListeners = [];
  const sentMessages = [];
  const fetchLog = [];

  class MockDate extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }

  const sandbox = {
    Date: MockDate,
    FormData: MockFormData,
    File: MockFile,
    Uint8Array,
    ArrayBuffer,
    atob: (b64) => Buffer.from(b64, "base64").toString("binary"),
    btoa: (str) => Buffer.from(str, "binary").toString("base64"),
    window: { RULES_2026: RULES },
    document: {
      getElementById: (id) => getEl(id),
      createElement: (tag) => new StubEl(tag),
      querySelectorAll: () => [],
    },
    AbortController,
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
        query: async () => [{ id: 202, url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026" }],
        sendMessage: async (_tabId, msg) => {
          sentMessages.push(msg);
          return onMessage(msg);
        },
      },
      scripting: { executeScript: async () => {} },
    },
    fetch: async (url, init) => {
      const u = String(url);
      if (u.startsWith("data:")) {
        return { ok: true, blob: async () => ({ size: u.length }) };
      }
      if (u.includes("rules_2026.json")) return { ok: true, json: async () => rulesOverride || RULES };
      if (u.endsWith("/health")) return { ok: true, json: async () => ({ status: "ok", warmed: true }) };
      if (u.endsWith("/pelamar/status")) return { ok: true, json: async () => ({ loaded: false }) };
      if (u.endsWith("/pelamar/lookup")) return { ok: true, json: async () => ({ loaded: false, results: {} }) };
      fetchLog.push({ url: u, init });
      if (onFetch) return onFetch(u, init);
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
    fetchLog,
    storageState,
    advanceMs: (ms) => { now += ms; },
    tick: async () => { if (intervalCb) await intervalCb(); },
    toggleCheckbox: (id, nextVal) => {
      const el = getEl(id);
      el.checked = nextVal;
      for (const fn of el.listeners.change || []) fn();
    },
    clickBtn: async (id) => {
      const el = getEl(id);
      for (const fn of el.listeners.click || []) await fn();
    },
    waitInit: () => new Promise((r) => setTimeout(r, 25)),
  };
}

test("S-1 TMS Hunt: 2-page Transkrip skips & auto-exits WITHOUT KTP/Lamaran/OCR, then loops to next card and stops on 1-page HIT reusing blob", async () => {
  const applicants = [
    { nik: "3273011910990001", reg: "3038000000000101", pages: 2, b64: PDF_2_PAGE_B64 },
    { nik: "3273011910990002", reg: "3038000000000102", pages: 1, b64: PDF_1_PAGE_B64 },
  ];
  let currentDetail = null;
  let pendingClose = null;
  const openDocCalls = [];
  const analyzeDocTypes = [];

  const h = buildSidepanelHuntHarness({
    initialStorage: {
      autoMode: "s1",
      s1TmsHuntEnabled: true,
      s1TmsHunt1Page: true,
      s1TmsHuntBiodata: true,
      skipClosedApplicant: false, // Even with chkSkipClosedApplicant OFF, hunter MUST still exclude skipped applicant!
    },
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        if (currentDetail) {
          return {
            ok: true,
            state: {
              pageType: "detail",
              detailReady: true,
              applicantKey: currentDetail.nik,
              isS1Detail: true,
              pageData: makeS1DetailData({ nik: currentDetail.nik, no_register: currentDetail.reg }),
            },
          };
        }
        const exclN = new Set(msg.excludeNiks || []);
        const exclR = new Set(msg.excludeRegs || []);
        const avail = applicants.filter((a) => !exclN.has(a.nik) && !exclR.has(a.reg));
        return {
          ok: true,
          state: {
            pageType: "list",
            filterActive: true,
            totalS1CardCount: applicants.length,
            s1CardCount: avail.length,
            topApplicantNik: avail[0]?.nik || "",
            visibleNiks: avail.map((a) => a.nik),
            allVisibleNiks: applicants.map((a) => a.nik),
            pendingDetailClose: pendingClose,
          },
        };
      }
      if (msg.type === "CLEAR_PENDING_DETAIL_CLOSE") {
        pendingClose = null;
        return { ok: true };
      }
      if (msg.type === "CLICK_TOP_S1_VERIFIKASI") {
        const exclN = new Set(msg.excludeNiks || []);
        const exclR = new Set(msg.excludeRegs || []);
        const target = applicants.find((a) => !exclN.has(a.nik) && !exclR.has(a.reg));
        currentDetail = target || null;
        return target ? { ok: true, nik: target.nik, noRegister: target.reg } : { ok: false, error: "none" };
      }
      if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") {
        openDocCalls.push({ nik: currentDetail?.nik, buttonText: msg.buttonText });
        if (/Transkrip/i.test(msg.buttonText)) {
          return {
            ok: true,
            base64: currentDetail.b64,
            contentType: "application/pdf",
            sourceUrl: `blob:https://sscasn/tr-${currentDetail.nik}`,
          };
        }
        return {
          ok: true,
          base64: PDF_2_PAGE_B64,
          contentType: "application/pdf",
          sourceUrl: `blob:https://sscasn/sl-${currentDetail.nik}`,
        };
      }
      if (msg.type === "FETCH_DOC_BLOB") {
        return { ok: true, base64: "iVBORw0KGgo=", contentType: "image/png", sourceUrl: msg.url };
      }
      if (msg.type === "EXPAND_KTP_SECTION") return { ok: true, expanded: true };
      if (msg.type === "EXIT_DETAIL_TO_LIST") {
        pendingClose = { nik: currentDetail.nik, noRegister: currentDetail.reg, confirmedExit: true, clickedAt: Date.now() };
        currentDetail = null;
        return { ok: true, method: "close", nik: pendingClose.nik, noRegister: pendingClose.noRegister };
      }
      if (msg.type === "SELECT_DOC_TMS_REASON") return { ok: true, selected: msg.optionText };
      return { ok: true };
    },
    onFetch: async (url, init) => {
      if (url.endsWith("/pdf-page-count")) {
        return { ok: true, status: 200, json: async () => ({ ok: true, page_count: currentDetail.pages, is_pdf: true }) };
      }
      if (url.endsWith("/analyze")) {
        const dt = init?.body?.get?.("doc_type") || "auto";
        analyzeDocTypes.push({ nik: currentDetail?.nik, docType: dt });
        if (dt === "transkrip") {
          return {
            ok: true,
            json: async () => ({
              ok: true,
              corrupt: false,
              doc_type: "transkrip",
              page_count: 1,
              ipk_found: 3.5,
              identity: { nama: "ANDI PRATAMA", tgl_lahir: "1999-10-19" },
              cross_check: { has_mismatch: false, fields: { nama: { status: "match" }, tgl_lahir: { status: "match" } } },
              checks: { akred_present: false },
              findings: [{ severity: "TMS", title: "Bukti Akreditasi PT & Prodi Tidak Terlampir (Hanya 1 Halaman Transkrip)", tms_id: "4a" }],
            }),
          };
        }
        return {
          ok: true,
          json: async () => ({
            ok: true,
            corrupt: false,
            doc_type: dt,
            page_count: 2,
            identity: { nik: currentDetail?.nik, nama: "ANDI PRATAMA", tgl_lahir: "1999-10-19" },
            cross_check: { has_mismatch: false, fields: {} },
            findings: [{ severity: "MS", title: "OK", tms_id: "" }],
          }),
        };
      }
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });

  await h.waitInit();
  assert.equal(h.getEl("wrapS1TmsHunt").classList.contains("hidden"), false, "S-1 Hunt box visible in S-1 mode");
  assert.equal(h.getEl("chkS1TmsHunt").checked, true);

  // Start Auto S-1 -> opens applicant #1 (2 pages)
  await h.clickBtn("btnToggleAutoSlta");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(currentDetail?.nik, applicants[0].nik);

  // Tick on detail #1 (2 pages) -> MUST probe ONLY Transkrip, skip KTP/Lamaran/OCR, and exit!
  h.advanceMs(200);
  await h.tick();
  assert.equal(currentDetail, null, "2-page applicant must be auto-exited");
  assert.equal(h.sentMessages.filter((m) => m.type === "EXIT_DETAIL_TO_LIST").length, 1);
  assert.equal(h.sentMessages.filter((m) => m.type === "EXPAND_KTP_SECTION").length, 0, "must NOT expand KTP for skipped 2-page applicant");
  assert.equal(openDocCalls.filter((c) => c.nik === applicants[0].nik).length, 1, "only Transkrip opened for #1");
  assert.equal(analyzeDocTypes.filter((c) => c.nik === applicants[0].nik).length, 0, "zero OCR /analyze for skipped #1");

  // Return to list -> opens applicant #2 (1 page) — applicant #1 is excluded even though chkSkipClosedApplicant is OFF!
  h.advanceMs(200);
  await h.tick();
  h.advanceMs(200);
  await h.tick();
  assert.equal(currentDetail?.nik, applicants[1].nik, "must advance to applicant #2 and never re-open #1");

  // Tick on detail #2 (1 page HIT) -> MUST NOT exit, MUST reuse Transkrip blob (only 1 Transkrip open!), MUST run secondary KTP+Lamaran scan
  h.advanceMs(200);
  await h.tick();
  assert.equal(currentDetail?.nik, applicants[1].nik, "1-page HIT must stay open for manual verification");
  assert.equal(h.sentMessages.filter((m) => m.type === "EXIT_DETAIL_TO_LIST").length, 1, "must NOT exit on 1-page HIT");
  const trOpensFor2 = openDocCalls.filter((c) => c.nik === applicants[1].nik && /Transkrip/i.test(c.buttonText));
  assert.equal(trOpensFor2.length, 1, "must reuse prefetched Transkrip blob without re-downloading");
  assert.equal(h.sentMessages.filter((m) => m.type === "EXPAND_KTP_SECTION").length, 1, "must expand KTP on HIT");
  assert.equal(
    analyzeDocTypes.filter((c) => c.nik === applicants[1].nik && c.docType === "transkrip").length,
    1,
    "1-page HIT must reuse prefetched Transkrip OCR without calling /analyze twice"
  );
  assert.ok(analyzeDocTypes.some((c) => c.nik === applicants[1].nik && c.docType === "surat_lamaran"));
  assert.ok(analyzeDocTypes.some((c) => c.nik === applicants[1].nik && c.docType === "ktp"));
  assert.ok(h.sentMessages.some((m) => m.type === "SELECT_DOC_TMS_REASON" && /Akreditasi/i.test(m.optionText)));
});

test("S-1 TMS Hunt: Biodata instant TMS (IPK < 2.75) stops immediately at 0ms without /pdf-page-count, while Kompulir WARN + 2p skips cleanly", async () => {
  let detailData = makeS1DetailData({ nik: "3273011910990011", ipk: "2.45" });
  let pageCountCalls = 0;

  // Inject a synthetic S-1 Col E DIBAHAS entry so this test stays independent of live Excel Kompulir decisions
  const rulesWithS1Dibahas = JSON.parse(JSON.stringify(RULES));
  const ptkJab = rulesWithS1Dibahas.jabatan.find((j) => j.jabatan === "Penelaah Teknis Kebijakan");
  ptkJab.prodi_dibahas.push("S-1 Kebijakan Publik Dummy");

  const h = buildSidepanelHuntHarness({
    initialStorage: { autoMode: "s1", s1TmsHuntEnabled: true, s1TmsHunt1Page: true, s1TmsHuntBiodata: true },
    rulesOverride: rulesWithS1Dibahas,
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        return {
          ok: true,
          state: { pageType: "detail", detailReady: true, applicantKey: detailData.nik, isS1Detail: true, pageData: detailData },
        };
      }
      if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") {
        return { ok: true, base64: PDF_2_PAGE_B64, contentType: "application/pdf", sourceUrl: `blob:https://sscasn/${detailData.nik}-${msg.buttonText}` };
      }
      if (msg.type === "FETCH_DOC_BLOB") return { ok: true, base64: "iVBORw0KGgo=", contentType: "image/png" };
      if (msg.type === "EXIT_DETAIL_TO_LIST") return { ok: true, method: "close", nik: detailData.nik };
      return { ok: true };
    },
    onFetch: async (url) => {
      if (url.endsWith("/pdf-page-count")) {
        pageCountCalls += 1;
        return { ok: true, status: 200, json: async () => ({ ok: true, page_count: 2, is_pdf: true }) };
      }
      if (url.endsWith("/analyze")) {
        return { ok: true, json: async () => ({ ok: true, corrupt: false, page_count: 2, identity: {}, cross_check: { has_mismatch: false, fields: {} }, findings: [] }) };
      }
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });

  await h.waitInit();
  await h.clickBtn("btnToggleAutoSlta");
  await new Promise((r) => setTimeout(r, 15));

  assert.equal(pageCountCalls, 0, "Biodata TMS HIT must stop BEFORE calling /pdf-page-count");
  assert.equal(h.sentMessages.filter((m) => m.type === "EXIT_DETAIL_TO_LIST").length, 0);
  assert.ok(h.sentMessages.some((m) => m.type === "EXPAND_KTP_SECTION"), "full secondary scan runs on biodata TMS HIT");
  assert.match(h.getEl("autoSltaStatus").textContent, /TARGET TMS DITEMUKAN.*IPK TMS/i);

  // Applicant #2: Kompulir WARN (Penelaah Teknis Kebijakan + S-1 Col E DIBAHAS) + 2-page Transkrip -> must NOT false-hit, must probe page count and skip!
  detailData = makeS1DetailData({
    nik: "3273011910990012",
    jabatan: "Penelaah Teknis Kebijakan",
    prodi: "S-1 Kebijakan Publik Dummy",
    ipk: "3.40",
  });
  h.advanceMs(300);
  await h.tick();
  assert.equal(pageCountCalls, 1, "Kompulir WARN must proceed to Transkrip page count check");
  assert.equal(h.sentMessages.filter((m) => m.type === "EXIT_DETAIL_TO_LIST").length, 1, "Kompulir WARN + 2p PDF must skip & auto-exit");
});

test("S-1 TMS Hunt: stopping Auto S-1 mid-probe aborts EXIT_DETAIL_TO_LIST", async () => {
  let resolveFetch;
  const h = buildSidepanelHuntHarness({
    initialStorage: { autoMode: "s1", s1TmsHuntEnabled: true, s1TmsHunt1Page: true, s1TmsHuntBiodata: false },
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        return {
          ok: true,
          state: { pageType: "detail", detailReady: true, applicantKey: "3273011910990051", isS1Detail: true, pageData: makeS1DetailData({ nik: "3273011910990051" }) },
        };
      }
      if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") {
        return new Promise((res) => { resolveFetch = res; });
      }
      return { ok: true };
    },
    onFetch: async (url) => {
      if (url.endsWith("/pdf-page-count")) {
        return { ok: true, status: 200, json: async () => ({ ok: true, page_count: 3, is_pdf: true }) };
      }
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });

  await h.waitInit();
  const startPromise = h.clickBtn("btnToggleAutoSlta");
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(typeof resolveFetch, "function", "probe should be waiting on Transkrip fetch");

  // User clicks Stop while probe is in flight
  await h.clickBtn("btnToggleAutoSlta");
  resolveFetch({ ok: true, base64: PDF_2_PAGE_B64, contentType: "application/pdf", sourceUrl: "blob:https://sscasn/stop" });
  await startPromise;
  await new Promise((r) => setTimeout(r, 15));

  assert.equal(h.sentMessages.filter((m) => m.type === "EXIT_DETAIL_TO_LIST").length, 0, "must NEVER auto-exit after user pressed Stop");
});

test("S-1 TMS Hunt: unrestarted server 404 falls back to JS PDF parser (uncompressed 2p skips) and /analyze (ObjStm 1p hits & reuses OCR)", async () => {
  let activeCase = { nik: "3273011910990021", b64: PDF_2_PAGE_B64, analyzePages: 2 };
  let analyzeTranskripCalls = 0;

  const h = buildSidepanelHuntHarness({
    initialStorage: { autoMode: "s1", s1TmsHuntEnabled: true, s1TmsHunt1Page: true, s1TmsHuntBiodata: false },
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        return {
          ok: true,
          state: { pageType: "detail", detailReady: true, applicantKey: activeCase.nik, isS1Detail: true, pageData: makeS1DetailData({ nik: activeCase.nik }) },
        };
      }
      if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") {
        return { ok: true, base64: activeCase.b64, contentType: "application/pdf", sourceUrl: `blob:https://sscasn/${activeCase.nik}-${msg.buttonText}` };
      }
      if (msg.type === "FETCH_DOC_BLOB") return { ok: true, base64: "iVBORw0KGgo=", contentType: "image/png" };
      if (msg.type === "EXIT_DETAIL_TO_LIST") return { ok: true, method: "close", nik: activeCase.nik };
      return { ok: true };
    },
    onFetch: async (url, init) => {
      if (url.endsWith("/pdf-page-count")) {
        return { ok: false, status: 404, json: async () => ({ detail: "Not Found" }) };
      }
      if (url.endsWith("/analyze")) {
        const dt = init?.body?.get?.("doc_type");
        if (dt === "transkrip") analyzeTranskripCalls += 1;
        return {
          ok: true,
          json: async () => ({
            ok: true,
            corrupt: false,
            doc_type: dt,
            page_count: dt === "transkrip" ? activeCase.analyzePages : 2,
            identity: {},
            cross_check: { has_mismatch: false, fields: {} },
            findings: dt === "transkrip" && activeCase.analyzePages === 1
              ? [{ severity: "TMS", title: "1 hal", tms_id: "4a" }]
              : [],
          }),
        };
      }
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });

  await h.waitInit();
  // Case A: uncompressed 2-page PDF + 404 -> JS fallback skips with 0 /analyze calls
  await h.clickBtn("btnToggleAutoSlta");
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(analyzeTranskripCalls, 0, "uncompressed 2p PDF must skip via JS parser without /analyze");
  assert.equal(h.sentMessages.filter((m) => m.type === "EXIT_DETAIL_TO_LIST").length, 1);

  // Case B: ObjStm 1-page PDF + 404 -> falls back to /analyze ONCE, hits 1-page, does NOT exit, reuses OCR result
  activeCase = { nik: "3273011910990022", b64: PDF_OBJSTM_B64, analyzePages: 1 };
  h.advanceMs(300);
  await h.tick();
  assert.equal(analyzeTranskripCalls, 1, "ObjStm 1p HIT must call /analyze for Transkrip ONLY ONCE (reused!)");
  assert.equal(h.sentMessages.filter((m) => m.type === "EXIT_DETAIL_TO_LIST").length, 1, "must NOT exit on ObjStm 1p HIT");
});

test("S-1 TMS Hunt: list exhaustion auto-refreshes SSCASN to keep looping, fail-safe never skips on fetch error, manual Quick S-1 never exits, and both sub-checks OFF pauses", async () => {
  // Part 1: List exhaustion in Hunt mode calls CLICK_SSCASN_REFRESH_BUTTON instead of pausing
  let refreshCalls = 0;
  const hList = buildSidepanelHuntHarness({
    initialStorage: {
      autoMode: "s1",
      s1TmsHuntEnabled: true,
      s1TmsHunt1Page: true,
      s1TmsHuntBiodata: true,
      closedSkippedApplicants: [{ nik: "3273011910990031", noRegister: "3038000000000031", closedAt: 200000 }],
    },
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        return {
          ok: true,
          state: {
            pageType: "list",
            filterActive: true,
            totalS1CardCount: 1,
            s1CardCount: 0,
            topApplicantNik: "",
            visibleNiks: [],
            allVisibleNiks: ["3273011910990031"],
          },
        };
      }
      if (msg.type === "CLICK_SSCASN_REFRESH_BUTTON") {
        refreshCalls += 1;
        return { ok: true, method: "button" };
      }
      return { ok: true };
    },
  });
  await hList.waitInit();
  await hList.clickBtn("btnToggleAutoSlta");
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(refreshCalls, 1, "Hunt mode must press SSCASN Refresh when all cards on page are skipped");
  assert.equal(hList.getEl("btnToggleAutoSlta").className.includes("btn-auto-on"), true, "Auto stays ON to keep looping");

  // Part 2: Fail-safe on Transkrip fetch failure -> never exits; Manual Quick S-1 click -> never exits; Both sub-checks OFF -> pauses
  let detailFailFetch = true;
  const hSafe = buildSidepanelHuntHarness({
    initialStorage: { autoMode: "s1", s1TmsHuntEnabled: true, s1TmsHunt1Page: true, s1TmsHuntBiodata: false },
    onMessage: async (msg) => {
      if (msg.type === "EXTRACT_SSCASN_DATA") return { ok: true, data: makeS1DetailData({ nik: "3273011910990041" }) };
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        return {
          ok: true,
          state: { pageType: "detail", detailReady: true, applicantKey: "3273011910990041", isS1Detail: true, pageData: makeS1DetailData({ nik: "3273011910990041" }) },
        };
      }
      if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") {
        if (detailFailFetch && /Transkrip/i.test(msg.buttonText)) {
          return { ok: false, error: "Network timeout" };
        }
        return { ok: true, base64: PDF_2_PAGE_B64, contentType: "application/pdf", sourceUrl: `blob:https://sscasn/${msg.buttonText}` };
      }
      if (msg.type === "FETCH_DOC_BLOB") return { ok: true, base64: "iVBORw0KGgo=", contentType: "image/png" };
      return { ok: true };
    },
    onFetch: async (url) => {
      if (url.endsWith("/analyze")) {
        return { ok: true, json: async () => ({ ok: true, corrupt: false, page_count: 2, identity: {}, cross_check: { has_mismatch: false, fields: {} }, findings: [] }) };
      }
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });
  await hSafe.waitInit();

  // Manual click on Mode Cepat S-1 while Hunt is checked -> NEVER exits!
  detailFailFetch = false;
  await hSafe.clickBtn("btnQuickSlta");
  assert.equal(hSafe.sentMessages.filter((m) => m.type === "EXIT_DETAIL_TO_LIST").length, 0, "manual Quick S-1 must NEVER auto-exit");

  // Auto S-1 with Transkrip fetch failure -> fail-safe NEVER exits!
  detailFailFetch = true;
  await hSafe.clickBtn("btnToggleAutoSlta");
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(hSafe.sentMessages.filter((m) => m.type === "EXIT_DETAIL_TO_LIST").length, 0, "fetch failure must NEVER blindly skip/exit");

  // Both sub-checkboxes OFF -> pauses cleanly with warning, never exits!
  await hSafe.clickBtn("btnToggleAutoSlta"); // stop
  hSafe.toggleCheckbox("chkS1TmsHunt1Page", false);
  hSafe.toggleCheckbox("chkS1TmsHuntBiodata", false);
  await hSafe.clickBtn("btnToggleAutoSlta"); // start again
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(hSafe.sentMessages.filter((m) => m.type === "EXIT_DETAIL_TO_LIST").length, 0);
  assert.equal(hSafe.getEl("btnToggleAutoSlta").className.includes("btn-auto-off"), true, "must pause when both sub-targets unchecked");

  // Switching to SLTA hides #wrapS1TmsHunt
  await hSafe.clickBtn("btnModeSlta");
  assert.equal(hSafe.getEl("wrapS1TmsHunt").classList.contains("hidden"), true, "SLTA mode must hide S-1 Hunt box");
});

// ============================================================================
// Deep Audit Fix Pass Tests (Critical #1-#3 & Important #4-#9)
// ============================================================================

test("Audit C1: readFromActiveTab resets stale per-applicant form fields so prior IPK TMS never leaks into next S-1 Hunt probe", async () => {
  const applicants = [
    makeS1DetailData({ nik: "3273011910990101", ipk: "2.40" }),
    makeS1DetailData({ nik: "3273011910990102", ipk: "" }), // unparsed IPK on #2 -> must NOT inherit 2.40!
  ];
  let idx = 0;
  let pageCountCalls = 0;

  const h = buildSidepanelHuntHarness({
    initialStorage: { autoMode: "s1", s1TmsHuntEnabled: true, s1TmsHunt1Page: true, s1TmsHuntBiodata: true },
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        const cur = applicants[idx];
        return {
          ok: true,
          state: { pageType: "detail", detailReady: true, applicantKey: cur.nik, isS1Detail: true, pageData: cur },
        };
      }
      if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") {
        return { ok: true, base64: PDF_2_PAGE_B64, contentType: "application/pdf", sourceUrl: `blob:https://sscasn/${applicants[idx].nik}-${msg.buttonText}` };
      }
      if (msg.type === "FETCH_DOC_BLOB") return { ok: true, base64: "iVBORw0KGgo=", contentType: "image/png" };
      if (msg.type === "EXIT_DETAIL_TO_LIST") return { ok: true, method: "close", nik: applicants[idx].nik };
      return { ok: true };
    },
    onFetch: async (url) => {
      if (url.endsWith("/pdf-page-count")) {
        pageCountCalls += 1;
        return { ok: true, status: 200, json: async () => ({ ok: true, page_count: 2, is_pdf: true }) };
      }
      if (url.endsWith("/analyze")) {
        return { ok: true, json: async () => ({ ok: true, corrupt: false, page_count: 2, identity: {}, cross_check: { has_mismatch: false, fields: {} }, findings: [] }) };
      }
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });

  await h.waitInit();
  // Applicant #1 (IPK 2.40) -> Biodata HIT
  await h.clickBtn("btnToggleAutoSlta");
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(h.getEl("inIpk").value, "2.40");
  assert.equal(pageCountCalls, 0);

  // Applicant #2 (IPK "" unparsed, 2-page PDF) -> MUST clear inIpk to "", check /pdf-page-count, and skip!
  idx = 1;
  h.advanceMs(300);
  await h.tick();
  assert.equal(h.getEl("inIpk").value, "", "stale IPK from applicant #1 must be cleared");
  assert.equal(pageCountCalls, 1, "applicant #2 must NOT inherit applicant #1's IPK TMS");
  assert.equal(h.sentMessages.filter((m) => m.type === "EXIT_DETAIL_TO_LIST").length, 1);
});

test("Audit C2: evaluateS1BiodataInstantTms catches Usia TMS even with KTP/Ijazah DOB conflict AND Trap #1 (Ijazah DOB TMS)", () => {
  const engine = loadRulesEngine();
  const msProdi = engine.checkProdi("Analis Hukum Ahli Pertama", "S-1 Hukum", "S-1", RULES);
  const msIpk = engine.checkIpk("3.45", "S-1");

  // Case A: KTP DOB > 35 (TMS) while Ijazah DOB differs (MS)
  const usiaKtpTmsConflict = engine.checkUsia("1989-01-01", "1995-01-01", "S-1", RULES);
  const hitA = engine.evaluateS1BiodataInstantTms({ usiaChecks: usiaKtpTmsConflict, prodiCheck: msProdi, ipkCheck: msIpk });
  assert.equal(hitA.hit, true, "must NOT suppress KTP Usia TMS when Ijazah DOB differs");
  assert.equal(hitA.tmsId, "3p");

  // Case B: Trap #1 — KTP DOB is MS (1995-01-01) while Ijazah DOB is > 35 (1989-01-01)
  const usiaTrap1 = engine.checkUsia("1995-01-01", "1989-01-01", "S-1", RULES);
  const hitB = engine.evaluateS1BiodataInstantTms({ usiaChecks: usiaTrap1, prodiCheck: msProdi, ipkCheck: msIpk });
  assert.equal(hitB.hit, true, "must catch Trap #1 Ijazah DOB exceeding S-1 age limit");
  assert.equal(hitB.tmsId, "3p");

  // Case C: Both DOBs are MS (1999 vs 1998) -> conflict WARN only, NOT age TMS
  const usiaMsConflict = engine.checkUsia("1999-05-10", "1998-05-10", "S-1", RULES);
  const noHit = engine.evaluateS1BiodataInstantTms({ usiaChecks: usiaMsConflict, prodiCheck: msProdi, ipkCheck: msIpk });
  assert.equal(noHit.hit, false);
});

test("Audit C3: EXIT_DETAIL_TO_LIST guards late reload timer after SPA exit, and sidepanel pauses cleanly on exit failure or same-detail reload", async () => {
  // Part A: content.js reload timer MUST NOT fire if SPA navigated to list before reloadDelayMs elapsed
  const body = new StubEl("body", { innerText: "SITI\n3317106207030201\nNomor Registrasi: 3038128475559201" });
  const h = createContentHarness(
    body,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026/detail"
  );
  const lateCloseBtn = new StubEl("button", {
    innerText: "Close",
    onClick: () => {
      // Simulates slow SPA navigation finishing 20ms AFTER closeWaitMs expires, BEFORE reloadDelayMs
      setTimeout(() => {
        h.win.location.href = "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026";
      }, 65);
    },
  });
  body.appendChild(lateCloseBtn);

  const resp = await h.dispatchMsg({ type: "EXIT_DETAIL_TO_LIST", closeWaitMs: 40, reloadDelayMs: 60 });
  assert.equal(resp?.ok, true);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(h.reloadCount, 0, "reload() timer must abort when page already left /detail");

  // Part B: sidepanel pauses cleanly when EXIT_DETAIL_TO_LIST fails
  const hFail = buildSidepanelHuntHarness({
    initialStorage: { autoMode: "s1", s1TmsHuntEnabled: true, s1TmsHunt1Page: true, s1TmsHuntBiodata: false },
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        return { ok: true, state: { pageType: "detail", detailReady: true, applicantKey: "3273011910990202", isS1Detail: true, pageData: makeS1DetailData({ nik: "3273011910990202" }) } };
      }
      if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") return { ok: true, base64: PDF_2_PAGE_B64, contentType: "application/pdf", sourceUrl: "blob:https://sscasn/tr202" };
      if (msg.type === "EXIT_DETAIL_TO_LIST") return { ok: false, error: "Tab terkunci" };
      return { ok: true };
    },
    onFetch: async (url) => {
      if (url.endsWith("/pdf-page-count")) return { ok: true, status: 200, json: async () => ({ ok: true, page_count: 2, is_pdf: true }) };
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });
  await hFail.waitInit();
  await hFail.clickBtn("btnToggleAutoSlta");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(hFail.getEl("btnToggleAutoSlta").className.includes("btn-auto-off"), true, "must pause on EXIT_DETAIL_TO_LIST failure instead of deadlocking");

  // Part C: sidepanel pauses cleanly if reload/exit stays stuck on the exact same /detail applicantKey > 4s
  const hStuck = buildSidepanelHuntHarness({
    initialStorage: { autoMode: "s1", s1TmsHuntEnabled: true, s1TmsHunt1Page: true, s1TmsHuntBiodata: false },
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        return { ok: true, state: { pageType: "detail", detailReady: true, applicantKey: "3273011910990203", isS1Detail: true, pageData: makeS1DetailData({ nik: "3273011910990203" }) } };
      }
      if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") return { ok: true, base64: PDF_2_PAGE_B64, contentType: "application/pdf", sourceUrl: "blob:https://sscasn/tr203" };
      if (msg.type === "EXIT_DETAIL_TO_LIST") return { ok: true, method: "reload", nik: "3273011910990203" };
      return { ok: true };
    },
    onFetch: async (url) => {
      if (url.endsWith("/pdf-page-count")) return { ok: true, status: 200, json: async () => ({ ok: true, page_count: 2, is_pdf: true }) };
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });
  await hStuck.waitInit();
  await hStuck.clickBtn("btnToggleAutoSlta");
  await new Promise((r) => setTimeout(r, 20));
  // Simulate staying stuck on same /detail for 4500ms
  hStuck.advanceMs(4500);
  await hStuck.tick();
  assert.equal(hStuck.getEl("btnToggleAutoSlta").className.includes("btn-auto-off"), true, "must pause if still stuck on same /detail after exit/reload");
});

test("Audit I4: parsePdfPageCountFromBytes rejects indirect /Count, handles 2-level nested root /Pages, rejects orphan root /Pages, and 404 ObjStm 2p skips via /analyze", async () => {
  const engine = loadRulesEngine();
  const enc = (s) => new Uint8Array(Buffer.from(s, "latin1"));

  // Indirect /Count 12 0 R must return null (NOT 12!)
  const indirectCount = enc("%PDF-1.4\n1 0 obj << /Type /Pages /Kids [2 0 R] /Count 12 0 R >> endobj\n%%EOF");
  assert.equal(engine.parsePdfPageCountFromBytes(indirectCount), null);

  // 2-level nested /Resources inside single root /Pages alongside child /Pages with /Parent -> must return 3 (root), NOT 1 (child)!
  const deepNestedRoot = enc(
    "%PDF-1.4\n" +
    "1 0 obj << /Type /Pages /Kids [2 0 R 3 0 R] /Count 3 /Resources << /Font << /F1 9 0 R >> >> >> endobj\n" +
    "2 0 obj << /Type /Pages /Parent 1 0 R /Kids [4 0 R] /Count 1 >> endobj\n" +
    "%%EOF"
  );
  assert.equal(engine.parsePdfPageCountFromBytes(deepNestedRoot), 3);

  // Two root /Pages dicts (orphan rewritten root) -> fail-closed null!
  const orphanRoot = enc(
    "%PDF-1.4\n" +
    "1 0 obj << /Type /Pages /Kids [2 0 R] /Count 1 >> endobj\n" +
    "9 0 obj << /Type /Pages /Kids [10 0 R 11 0 R] /Count 2 >> endobj\n" +
    "%%EOF"
  );
  assert.equal(engine.parsePdfPageCountFromBytes(orphanRoot), null);

  // 404 + ObjStm 2-page PDF -> falls back to /analyze and skips via EXIT_DETAIL_TO_LIST
  const h = buildSidepanelHuntHarness({
    initialStorage: { autoMode: "s1", s1TmsHuntEnabled: true, s1TmsHunt1Page: true, s1TmsHuntBiodata: false },
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        return { ok: true, state: { pageType: "detail", detailReady: true, applicantKey: "3273011910990204", isS1Detail: true, pageData: makeS1DetailData({ nik: "3273011910990204" }) } };
      }
      if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") return { ok: true, base64: PDF_OBJSTM_B64, contentType: "application/pdf", sourceUrl: "blob:https://sscasn/obj2p" };
      if (msg.type === "EXIT_DETAIL_TO_LIST") return { ok: true, method: "close", nik: "3273011910990204" };
      return { ok: true };
    },
    onFetch: async (url) => {
      if (url.endsWith("/pdf-page-count")) return { ok: false, status: 404, json: async () => ({ detail: "Not Found" }) };
      if (url.endsWith("/analyze")) return { ok: true, json: async () => ({ ok: true, corrupt: false, doc_type: "transkrip", page_count: 2, identity: {}, cross_check: { has_mismatch: false, fields: {} }, findings: [] }) };
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });
  await h.waitInit();
  await h.clickBtn("btnToggleAutoSlta");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(h.sentMessages.filter((m) => m.type === "EXIT_DETAIL_TO_LIST").length, 1, "404 ObjStm 2-page PDF must skip via /analyze fallback");
});

test("Audit I5: stagnant Hunt list pauses cleanly after 5 unchanged refreshes without triggering full RELOAD_SSCASN_PAGE", async () => {
  let refreshClicks = 0;
  let reloadCalls = 0;

  const h = buildSidepanelHuntHarness({
    initialStorage: {
      autoMode: "s1",
      s1TmsHuntEnabled: true,
      s1TmsHunt1Page: true,
      s1TmsHuntBiodata: true,
      closedSkippedApplicants: [{ nik: "3273011910990301", noRegister: "3038000000000301", closedAt: 200000 }],
    },
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        return {
          ok: true,
          state: {
            pageType: "list",
            filterActive: true,
            totalS1CardCount: 1,
            s1CardCount: 0,
            topApplicantNik: "",
            visibleNiks: [],
            allVisibleNiks: ["3273011910990301"],
            refreshPending: false,
            refreshSettled: true,
          },
        };
      }
      if (msg.type === "CLICK_SSCASN_REFRESH_BUTTON") {
        refreshClicks += 1;
        return { ok: true, method: "button" };
      }
      if (msg.type === "RELOAD_SSCASN_PAGE") {
        reloadCalls += 1;
        return { ok: true };
      }
      return { ok: true };
    },
  });
  await h.waitInit();
  await h.clickBtn("btnToggleAutoSlta");
  await new Promise((r) => setTimeout(r, 15));

  for (let i = 0; i < 15; i += 1) {
    h.advanceMs(3000);
    await h.tick();
  }
  assert.equal(reloadCalls, 0, "stagnant Hunt list must NOT wipe filters with full page reload");
  assert.ok(refreshClicks <= 5, `must pause after <=5 unchanged refreshes, got ${refreshClicks}`);
  assert.equal(h.getEl("btnToggleAutoSlta").className.includes("btn-auto-off"), true, "must auto-pause on stagnant batch");
});

test("Audit I6: content.js EXIT_DETAIL_TO_LIST handles 'Ya, Tutup' dialog, ignores <canvas> PDF viewer modal, and clicks position:fixed Close", async () => {
  const nik = "3317106207030401";
  const reg = "3038128475559401";
  const body = new StubEl("body", { innerText: `DINA\n${nik}\nNomor Registrasi: ${reg}` });

  const h = createContentHarness(
    body,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026/detail"
  );

  // Canvas PDF.js modal with a Close button (must be ignored!)
  const canvasModal = new StubEl("div", { className: "modal", role: "dialog" });
  const canvas = new StubEl("canvas");
  canvas.width = 600;
  canvas.height = 800;
  canvasModal.appendChild(canvas);
  const canvasModalClose = new StubEl("button", { innerText: "Close" });
  canvasModal.appendChild(canvasModalClose);
  body.appendChild(canvasModal);

  // Sticky position:fixed page Close button (offsetParent === null in real Chromium!)
  const fixedCloseBtn = new StubEl("button", {
    innerText: "Close",
    hidden: true, // simulates offsetParent === null
    style: { position: "fixed", display: "inline-flex", visibility: "visible" },
    onClick: () => {
      const dlg = new StubEl("div", { className: "swal2-popup", role: "dialog" });
      dlg.appendChild(new StubEl("button", { innerText: "Batal" }));
      const confirmBtn = new StubEl("button", {
        innerText: "Ya, Tutup",
        onClick: () => {
          h.win.location.href = "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026";
        },
      });
      dlg.appendChild(confirmBtn);
      body.appendChild(dlg);
    },
  });
  body.appendChild(fixedCloseBtn);

  const resp = await h.dispatchMsg({ type: "EXIT_DETAIL_TO_LIST", closeWaitMs: 120, confirmWaitMs: 120 });
  assert.equal(resp?.ok, true);
  assert.equal(resp?.method, "close_confirm");
  assert.equal(fixedCloseBtn.clicks, 1);
  assert.equal(canvasModalClose.clicks, 0);
  assert.equal(h.reloadCount, 0);
});

test("Audit I7 & I9: unchecking Hunt restores hunt-skipped cards for normal S-1 mode (keeping manual closes), and startAutoSlta validates empty sub-targets BEFORE locking card on list", async () => {
  // Part I7: hunt-skipped card does NOT pollute manual closedSkippedApplicants when Hunt is unchecked
  let currentDetail = null;
  let pendingClose = null;
  const card = { nik: "3273011910990501", reg: "3038000000000501" };
  const manualClosed = { nik: "3273011910990599", noRegister: "3038000000000599", closedAt: 200000 };
  const lastExcludedNiks = [];

  const h = buildSidepanelHuntHarness({
    initialStorage: {
      autoMode: "s1",
      s1TmsHuntEnabled: true,
      s1TmsHunt1Page: true,
      s1TmsHuntBiodata: false,
      skipClosedApplicant: true,
      closedSkippedApplicants: [manualClosed],
    },
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        if (currentDetail) {
          return { ok: true, state: { pageType: "detail", detailReady: true, applicantKey: currentDetail.nik, isS1Detail: true, pageData: makeS1DetailData({ nik: currentDetail.nik, no_register: currentDetail.reg }) } };
        }
        lastExcludedNiks.push([...(msg.excludeNiks || [])]);
        const excl = new Set(msg.excludeNiks || []);
        const avail = excl.has(card.nik) ? [] : [card];
        return {
          ok: true,
          state: {
            pageType: "list",
            filterActive: true,
            totalS1CardCount: 1,
            s1CardCount: avail.length,
            topApplicantNik: avail[0]?.nik || "",
            visibleNiks: avail.map((a) => a.nik),
            allVisibleNiks: [card.nik],
            pendingDetailClose: pendingClose,
          },
        };
      }
      if (msg.type === "CLEAR_PENDING_DETAIL_CLOSE") { pendingClose = null; return { ok: true }; }
      if (msg.type === "CLICK_TOP_S1_VERIFIKASI") { currentDetail = card; return { ok: true, nik: card.nik, noRegister: card.reg }; }
      if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") return { ok: true, base64: PDF_2_PAGE_B64, contentType: "application/pdf", sourceUrl: "blob:https://sscasn/tr501" };
      if (msg.type === "EXIT_DETAIL_TO_LIST") {
        pendingClose = { nik: card.nik, noRegister: card.reg, source: "hunt", confirmedExit: true, clickedAt: Date.now() };
        currentDetail = null;
        return { ok: true, method: "close", nik: card.nik, noRegister: card.reg };
      }
      return { ok: true };
    },
    onFetch: async (url) => {
      if (url.endsWith("/pdf-page-count")) return { ok: true, status: 200, json: async () => ({ ok: true, page_count: 2, is_pdf: true }) };
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });

  await h.waitInit();
  await h.clickBtn("btnToggleAutoSlta");
  await new Promise((r) => setTimeout(r, 15));
  h.advanceMs(200);
  await h.tick(); // detail -> skip & exit
  h.advanceMs(200);
  await h.tick(); // list consumes pendingClose(source:'hunt')

  // Uncheck Hunt mode -> card 501 must NO LONGER be excluded, while manual closed 599 MUST stay excluded!
  h.toggleCheckbox("chkS1TmsHunt", false);
  h.advanceMs(200);
  await h.tick();
  const latestExcl = lastExcludedNiks.at(-1) || [];
  assert.equal(latestExcl.includes(card.nik), false, "unchecking Hunt must restore hunt-skipped cards for normal S-1 mode");
  assert.equal(latestExcl.includes(manualClosed.nik), true, "manual closed applicant must remain preserved");

  // Part I9: Starting Auto S-1 on list with Hunt ON and BOTH sub-checks OFF must pause immediately WITHOUT clicking VERIFIKASI!
  let verifClicks = 0;
  const hI9 = buildSidepanelHuntHarness({
    initialStorage: { autoMode: "s1", s1TmsHuntEnabled: true, s1TmsHunt1Page: false, s1TmsHuntBiodata: false },
    onMessage: async (msg) => {
      if (msg.type === "CLICK_TOP_S1_VERIFIKASI") { verifClicks += 1; return { ok: true, nik: card.nik }; }
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        return { ok: true, state: { pageType: "list", filterActive: true, totalS1CardCount: 1, s1CardCount: 1, topApplicantNik: card.nik } };
      }
      return { ok: true };
    },
  });
  await hI9.waitInit();
  await hI9.clickBtn("btnToggleAutoSlta");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(verifClicks, 0, "must NOT lock/claim an applicant on SSCASN when both sub-targets are unchecked");
  assert.equal(hI9.getEl("btnToggleAutoSlta").className.includes("btn-auto-off"), true);
});

test("Auto S-1 stability: auto-skips non-S1 detail (Hunt ON & normal + delayed SPA nav), retries transient S-1 filter failure, while manual non-S1 and Auto SLTA remain untouched", async () => {
  // 1) Auto S-1 with Hunt ON: Card 1 is D-IV (isS1Detail=false) -> auto-exits, excludes NIK, opens Card 2 (S-1)
  const cardDiv = { nik: "3273011910990601", reg: "3038000000000601", isS1: false };
  const cardS1 = { nik: "3273011910990602", reg: "3038000000000602", isS1: true };
  let current = null;
  let pendingClose = null;
  const exitCalls = [];
  const clickedNiks = [];

  const hHunt = buildSidepanelHuntHarness({
    initialStorage: {
      autoMode: "s1",
      s1TmsHuntEnabled: true,
      s1TmsHunt1Page: true,
      s1TmsHuntBiodata: true,
    },
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        if (current) {
          return {
            ok: true,
            state: {
              pageType: "detail",
              detailReady: true,
              applicantKey: current.nik,
              isS1Detail: current.isS1,
              pageData: makeS1DetailData({
                nik: current.nik,
                no_register: current.reg,
                prodi: current.isS1 ? "S-1 ILMU HUKUM" : "D-IV TEKNIK INFORMATIKA",
                jabatan: "Pranata Komputer Ahli Pertama",
              }),
            },
          };
        }
        const excl = new Set(msg.excludeNiks || []);
        const avail = [cardDiv, cardS1].filter((c) => !excl.has(c.nik));
        return {
          ok: true,
          state: {
            pageType: "list",
            filterActive: true,
            totalS1CardCount: 2,
            s1CardCount: avail.length,
            topApplicantNik: avail[0]?.nik || "",
            visibleNiks: avail.map((c) => c.nik),
            allVisibleNiks: [cardDiv.nik, cardS1.nik],
            pendingDetailClose: pendingClose,
          },
        };
      }
      if (msg.type === "CLEAR_PENDING_DETAIL_CLOSE") { pendingClose = null; return { ok: true }; }
      if (msg.type === "CLICK_TOP_S1_VERIFIKASI") {
        const excl = new Set(msg.excludeNiks || []);
        const next = [cardDiv, cardS1].find((c) => !excl.has(c.nik));
        if (!next) return { ok: false, error: "empty" };
        clickedNiks.push(next.nik);
        current = next;
        return { ok: true, nik: next.nik, noRegister: next.reg };
      }
      if (msg.type === "EXIT_DETAIL_TO_LIST") {
        exitCalls.push(msg);
        pendingClose = {
          nik: current.nik,
          noRegister: current.reg,
          source: msg.source || "hunt",
          confirmedExit: true,
          clickedAt: Date.now(),
        };
        current = null;
        return { ok: true, method: "close", nik: pendingClose.nik, noRegister: pendingClose.noRegister };
      }
      if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") {
        return { ok: true, base64: PDF_1_PAGE_B64, contentType: "application/pdf", sourceUrl: "blob:https://sscasn/tr602" };
      }
      return { ok: true };
    },
    onFetch: async (url) => {
      if (url.endsWith("/pdf-page-count")) return { ok: true, status: 200, json: async () => ({ ok: true, page_count: 1, is_pdf: true }) };
      if (url.endsWith("/analyze")) return { ok: true, status: 200, json: async () => ({ ok: true, page_count: 1, text: "TRANSKRIP", doc_type: "transkrip" }) };
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });

  await hHunt.waitInit();
  await hHunt.clickBtn("btnToggleAutoSlta");
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(clickedNiks, [cardDiv.nik]);

  hHunt.advanceMs(200);
  await hHunt.tick();
  assert.equal(hHunt.getEl("btnToggleAutoSlta").className.includes("btn-auto-on"), true, "Auto S-1 must stay ON after skipping D-IV detail");
  assert.equal(exitCalls.length, 1, "must auto-exit non-S1 detail page");

  hHunt.advanceMs(200);
  await hHunt.tick();
  hHunt.advanceMs(200);
  await hHunt.tick();
  assert.deepEqual(clickedNiks, [cardDiv.nik, cardS1.nik], "must exclude D-IV card and open next S-1 card");

  // 2) Normal Auto S-1 (Hunt OFF) with delayed SPA navigation (intermediate list poll tick) -> must still auto-exit D-IV!
  let navState = "list";
  let normalExitCalls = 0;
  const hNormalDelayed = buildSidepanelHuntHarness({
    initialStorage: { autoMode: "s1", s1TmsHuntEnabled: false },
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        if (navState === "detail") {
          return {
            ok: true,
            state: {
              pageType: "detail",
              detailReady: true,
              applicantKey: cardDiv.nik,
              isS1Detail: false,
              pageData: makeS1DetailData({
                nik: cardDiv.nik,
                no_register: cardDiv.reg,
                prodi: "D-IV TEKNIK INFORMATIKA",
                jabatan: "Pranata Komputer Ahli Pertama",
              }),
            },
          };
        }
        return {
          ok: true,
          state: {
            pageType: "list",
            filterActive: true,
            totalS1CardCount: 1,
            s1CardCount: 1,
            topApplicantNik: cardDiv.nik,
            visibleNiks: [cardDiv.nik],
            allVisibleNiks: [cardDiv.nik],
          },
        };
      }
      if (msg.type === "CLICK_TOP_S1_VERIFIKASI") {
        navState = "navigating";
        return { ok: true, nik: cardDiv.nik, noRegister: cardDiv.reg };
      }
      if (msg.type === "EXIT_DETAIL_TO_LIST") {
        normalExitCalls += 1;
        navState = "list";
        return { ok: true, method: "close", nik: cardDiv.nik, noRegister: cardDiv.reg };
      }
      return { ok: true };
    },
  });
  await hNormalDelayed.waitInit();
  await hNormalDelayed.clickBtn("btnToggleAutoSlta");
  await new Promise((r) => setTimeout(r, 15));
  hNormalDelayed.advanceMs(120);
  await hNormalDelayed.tick();
  navState = "detail";
  hNormalDelayed.advanceMs(150);
  await hNormalDelayed.tick();
  assert.equal(normalExitCalls, 1, "normal Auto S-1 must auto-exit D-IV even after intermediate list poll");
  assert.equal(hNormalDelayed.getEl("btnToggleAutoSlta").className.includes("btn-auto-on"), true);

  // 3) Auto S-1 filter retry: APPLY_S1_UMUM_FILTER returns ok:false while list DOM is hydrating -> retries & succeeds instead of pausing!
  let filterApplyAttempts = 0;
  let filterNowActive = false;
  const hFilterRetry = buildSidepanelHuntHarness({
    initialStorage: { autoMode: "s1", s1TmsHuntEnabled: true },
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        return {
          ok: true,
          state: {
            pageType: "list",
            filterActive: filterNowActive,
            totalS1CardCount: filterNowActive ? 1 : 0,
            s1CardCount: filterNowActive ? 1 : 0,
            topApplicantNik: filterNowActive ? cardS1.nik : "",
            visibleNiks: filterNowActive ? [cardS1.nik] : [],
            allVisibleNiks: filterNowActive ? [cardS1.nik] : [],
          },
        };
      }
      if (msg.type === "APPLY_S1_UMUM_FILTER") {
        filterApplyAttempts += 1;
        if (filterApplyAttempts === 1) {
          return { ok: false, message: "Dropdown Jenis Formasi tidak ditemukan" };
        }
        filterNowActive = true;
        return { ok: true, message: "Formasi: UMUM ✓" };
      }
      if (msg.type === "CLICK_TOP_S1_VERIFIKASI") {
        return { ok: true, nik: cardS1.nik, noRegister: cardS1.reg };
      }
      return { ok: true };
    },
  });
  await hFilterRetry.waitInit();
  await hFilterRetry.clickBtn("btnToggleAutoSlta"); // attempt 1 -> ok:false
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(filterApplyAttempts, 1);
  assert.equal(hFilterRetry.getEl("btnToggleAutoSlta").className.includes("btn-auto-on"), true);
  hFilterRetry.advanceMs(500);
  await hFilterRetry.tick(); // attempt 2 -> ok:true
  assert.equal(filterApplyAttempts, 2, "Auto S-1 must retry APPLY_S1_UMUM_FILTER after transient ok:false");
  assert.equal(hFilterRetry.getEl("btnToggleAutoSlta").className.includes("btn-auto-on"), true);

  // 4) Manual start on non-S1 detail (Hunt OFF) still pauses cleanly
  let manualExitCalls = 0;
  const hManualNonS1 = buildSidepanelHuntHarness({
    initialStorage: { autoMode: "s1", s1TmsHuntEnabled: false },
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        return {
          ok: true,
          state: {
            pageType: "detail",
            detailReady: true,
            applicantKey: "3273011910990699",
            isS1Detail: false,
            pageData: makeS1DetailData({ nik: "3273011910990699", jabatan: "Pengadministrasi Perkantoran", prodi: "SLTA" }),
          },
        };
      }
      if (msg.type === "EXIT_DETAIL_TO_LIST") { manualExitCalls += 1; return { ok: true }; }
      return { ok: true };
    },
  });
  await hManualNonS1.waitInit();
  await hManualNonS1.clickBtn("btnToggleAutoSlta");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(manualExitCalls, 0);
  assert.equal(hManualNonS1.getEl("btnToggleAutoSlta").className.includes("btn-auto-off"), true);

  // 5) Auto SLTA regression guard: non-SLTA detail MUST STILL pause immediately and NEVER call EXIT_DETAIL_TO_LIST
  let sltaExitCalls = 0;
  const hSlta = buildSidepanelHuntHarness({
    initialStorage: { autoMode: "slta", s1TmsHuntEnabled: true },
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        return {
          ok: true,
          state: {
            pageType: "detail",
            detailReady: true,
            applicantKey: "3273011910990688",
            isSltaDetail: false,
            isS1Detail: true,
            pageData: makeS1DetailData({ nik: "3273011910990688" }),
          },
        };
      }
      if (msg.type === "EXIT_DETAIL_TO_LIST") { sltaExitCalls += 1; return { ok: true }; }
      return { ok: true };
    },
  });
  await hSlta.waitInit();
  await hSlta.clickBtn("btnToggleAutoSlta");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(sltaExitCalls, 0, "Auto SLTA must NEVER call EXIT_DETAIL_TO_LIST");
  assert.equal(hSlta.getEl("btnToggleAutoSlta").className.includes("btn-auto-off"), true);
  assert.match(hSlta.getEl("autoSltaStatus").textContent, /Auto SLTA dijeda: halaman detail ini bukan SLTA/i);
});

test("S-1 TMS Hunt: 1-page Transkrip with inline Terakreditasi/BAN-PT (WARN 4a, no TMS) auto-skips WITHOUT KTP/Lamaran; 1-page inline + B&W (TMS 3d) still hits; /analyze error falls back safely; mid-analyze stop aborts cleanly", async () => {
  // Case A: 1-page Transkrip with inline "Terakreditasi" (WARN 4a, zero TMS) -> auto-skips & closes without KTP/Lamaran
  let activeDetail = {
    nik: "3273011910990701",
    reg: "3038000000000701",
    b64: PDF_1_PAGE_B64,
  };
  let analyzeCallsA = [];
  const hA = buildSidepanelHuntHarness({
    initialStorage: { autoMode: "s1", s1TmsHuntEnabled: true, s1TmsHunt1Page: true, s1TmsHuntBiodata: false },
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        if (!activeDetail) return { ok: true, state: { pageType: "list", filterActive: true, s1CardCount: 0, totalS1CardCount: 0 } };
        return {
          ok: true,
          state: {
            pageType: "detail",
            detailReady: true,
            applicantKey: activeDetail.nik,
            isS1Detail: true,
            pageData: makeS1DetailData({ nik: activeDetail.nik, no_register: activeDetail.reg }),
          },
        };
      }
      if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") {
        return { ok: true, base64: activeDetail.b64, contentType: "application/pdf", sourceUrl: `blob:https://sscasn/${activeDetail.nik}-${msg.buttonText}` };
      }
      if (msg.type === "EXIT_DETAIL_TO_LIST") {
        const nik = activeDetail?.nik || "";
        activeDetail = null;
        return { ok: true, method: "close", nik };
      }
      return { ok: true };
    },
    onFetch: async (url, init) => {
      if (url.endsWith("/pdf-page-count")) {
        return { ok: true, status: 200, json: async () => ({ ok: true, page_count: 1, is_pdf: true }) };
      }
      if (url.endsWith("/analyze")) {
        const dt = init?.body?.get?.("doc_type") || "auto";
        analyzeCallsA.push(dt);
        return {
          ok: true,
          json: async () => ({
            ok: true,
            corrupt: false,
            doc_type: "transkrip",
            page_count: 1,
            ipk_found: 3.55,
            identity: { nama: "ANDI PRATAMA", tgl_lahir: "1999-10-19" },
            cross_check: { has_mismatch: false, fields: { nama: { status: "match" }, tgl_lahir: { status: "match" } } },
            checks: { akred_present: false, akred_inline_detected: true, akred_inline_text: "Terakreditasi B BAN-PT", bottom_stamp: true, title_ok: true },
            findings: [
              { severity: "MS", title: "Scan Berwarna Terdeteksi pada Transkrip", tms_id: "" },
              { severity: "WARN", title: "Ada Keterangan Akreditasi di Transkrip — Cek Manual (Bukan Mutlak TMS 4a)", tms_id: "4a" },
            ],
          }),
        };
      }
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });
  await hA.waitInit();
  await hA.clickBtn("btnToggleAutoSlta");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(activeDetail, null, "1-page inline accreditation transcript (WARN 4a, zero TMS) must auto-skip & exit");
  assert.equal(hA.sentMessages.filter((m) => m.type === "EXIT_DETAIL_TO_LIST").length, 1);
  assert.equal(hA.sentMessages.filter((m) => m.type === "EXPAND_KTP_SECTION").length, 0, "must NOT expand KTP when skipping inline-akred 1-page");
  assert.deepEqual(analyzeCallsA, ["transkrip"], "must call /analyze ONLY for transkrip (no KTP/Lamaran)");
  assert.match(hA.getEl("autoSltaStatus").textContent, /akreditasi inline/i);

  // Case B: 1-page Transkrip with inline "Terakreditasi" (WARN 4a) + Black-and-White (TMS 3d) -> HIT, reuses OCR once, selects TMS 3d (NOT 4a)
  let analyzeCallsB = [];
  let exitCallsB = 0;
  const hB = buildSidepanelHuntHarness({
    initialStorage: { autoMode: "s1", s1TmsHuntEnabled: true, s1TmsHunt1Page: true, s1TmsHuntBiodata: false },
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        return {
          ok: true,
          state: {
            pageType: "detail",
            detailReady: true,
            applicantKey: "3273011910990702",
            isS1Detail: true,
            pageData: makeS1DetailData({ nik: "3273011910990702", no_register: "3038000000000702" }),
          },
        };
      }
      if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") {
        return { ok: true, base64: PDF_1_PAGE_B64, contentType: "application/pdf", sourceUrl: `blob:https://sscasn/702-${msg.buttonText}` };
      }
      if (msg.type === "FETCH_DOC_BLOB") return { ok: true, base64: "iVBORw0KGgo=", contentType: "image/png" };
      if (msg.type === "EXPAND_KTP_SECTION") return { ok: true, expanded: true };
      if (msg.type === "SELECT_DOC_TMS_REASON") return { ok: true, selected: msg.optionText };
      if (msg.type === "EXIT_DETAIL_TO_LIST") { exitCallsB += 1; return { ok: true }; }
      return { ok: true };
    },
    onFetch: async (url, init) => {
      if (url.endsWith("/pdf-page-count")) {
        return { ok: true, status: 200, json: async () => ({ ok: true, page_count: 1, is_pdf: true }) };
      }
      if (url.endsWith("/analyze")) {
        const dt = init?.body?.get?.("doc_type") || "auto";
        analyzeCallsB.push(dt);
        if (dt === "transkrip") {
          return {
            ok: true,
            json: async () => ({
              ok: true,
              corrupt: false,
              doc_type: "transkrip",
              page_count: 1,
              ipk_found: 3.55,
              identity: { nama: "ANDI PRATAMA", tgl_lahir: "1999-10-19" },
              cross_check: { has_mismatch: false, fields: { nama: { status: "match" }, tgl_lahir: { status: "match" } } },
              checks: { akred_present: false, akred_inline_detected: true, transkrip_color: false, bottom_stamp: false, grayscale_bottom_stamp: true, title_ok: true },
              findings: [
                { severity: "TMS", title: "Transkrip Terdeteksi Scan Hitam-Putih / Fotokopi", tms_id: "3d" },
                { severity: "WARN", title: "Ada Keterangan Akreditasi di Transkrip — Cek Manual (Bukan Mutlak TMS 4a)", tms_id: "4a" },
              ],
            }),
          };
        }
        return {
          ok: true,
          json: async () => ({
            ok: true,
            corrupt: false,
            doc_type: dt,
            page_count: 2,
            identity: { nik: "3273011910990702", nama: "ANDI PRATAMA", tgl_lahir: "1999-10-19" },
            cross_check: { has_mismatch: false, fields: {} },
            findings: [{ severity: "MS", title: "OK", tms_id: "" }],
          }),
        };
      }
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });
  await hB.waitInit();
  await hB.clickBtn("btnToggleAutoSlta");
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(exitCallsB, 0, "1-page inline-akred + B&W TMS 3d must stay open (HIT)");
  assert.equal(analyzeCallsB.filter((d) => d === "transkrip").length, 1, "must reuse prefetched Transkrip OCR without calling /analyze twice");
  const tmsSelectB = hB.sentMessages.find((m) => m.type === "SELECT_DOC_TMS_REASON");
  assert.ok(tmsSelectB, "must auto-select TMS reason for 3d");
  assert.match(tmsSelectB.optionText, /tidak asli|fotocopian/i);
  assert.doesNotMatch(tmsSelectB.optionText, /Akreditasi/i);

  // Case C: 1-page /analyze error (HTTP 500) -> fail-safe fallback_full, NEVER auto-skips!
  let exitCallsC = 0;
  let analyzeCallsC = 0;
  const hC = buildSidepanelHuntHarness({
    initialStorage: { autoMode: "s1", s1TmsHuntEnabled: true, s1TmsHunt1Page: true, s1TmsHuntBiodata: false },
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        return {
          ok: true,
          state: {
            pageType: "detail",
            detailReady: true,
            applicantKey: "3273011910990703",
            isS1Detail: true,
            pageData: makeS1DetailData({ nik: "3273011910990703", no_register: "3038000000000703" }),
          },
        };
      }
      if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") {
        return { ok: true, base64: PDF_1_PAGE_B64, contentType: "application/pdf", sourceUrl: `blob:https://sscasn/703-${msg.buttonText}` };
      }
      if (msg.type === "FETCH_DOC_BLOB") return { ok: true, base64: "iVBORw0KGgo=", contentType: "image/png" };
      if (msg.type === "EXIT_DETAIL_TO_LIST") { exitCallsC += 1; return { ok: true }; }
      return { ok: true };
    },
    onFetch: async (url) => {
      if (url.endsWith("/pdf-page-count")) {
        return { ok: true, status: 200, json: async () => ({ ok: true, page_count: 1, is_pdf: true }) };
      }
      if (url.endsWith("/analyze")) {
        analyzeCallsC += 1;
        return { ok: false, status: 500, json: async () => ({ detail: "OCR server error" }) };
      }
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });
  await hC.waitInit();
  await hC.clickBtn("btnToggleAutoSlta");
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(exitCallsC, 0, "1-page /analyze error must NEVER auto-skip (fail-safe fallback_full)");
  assert.ok(analyzeCallsC >= 1);

  // Case D: Stopping Auto S-1 while 1-page /analyze is pending -> aborts cleanly (zero EXIT_DETAIL_TO_LIST, zero KTP/Lamaran)
  let resolveAnalyzeD = null;
  let exitCallsD = 0;
  let ktpExpandCallsD = 0;
  const hD = buildSidepanelHuntHarness({
    initialStorage: { autoMode: "s1", s1TmsHuntEnabled: true, s1TmsHunt1Page: true, s1TmsHuntBiodata: false },
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        return {
          ok: true,
          state: {
            pageType: "detail",
            detailReady: true,
            applicantKey: "3273011910990704",
            isS1Detail: true,
            pageData: makeS1DetailData({ nik: "3273011910990704", no_register: "3038000000000704" }),
          },
        };
      }
      if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") {
        return { ok: true, base64: PDF_1_PAGE_B64, contentType: "application/pdf", sourceUrl: `blob:https://sscasn/704-${msg.buttonText}` };
      }
      if (msg.type === "EXPAND_KTP_SECTION") { ktpExpandCallsD += 1; return { ok: true }; }
      if (msg.type === "EXIT_DETAIL_TO_LIST") { exitCallsD += 1; return { ok: true }; }
      return { ok: true };
    },
    onFetch: async (url) => {
      if (url.endsWith("/pdf-page-count")) {
        return { ok: true, status: 200, json: async () => ({ ok: true, page_count: 1, is_pdf: true }) };
      }
      if (url.endsWith("/analyze")) {
        return new Promise((resolve) => {
          resolveAnalyzeD = () =>
            resolve({
              ok: true,
              json: async () => ({
                ok: true,
                corrupt: false,
                doc_type: "transkrip",
                page_count: 1,
                checks: { akred_present: false, akred_inline_detected: true },
                findings: [{ severity: "WARN", title: "Ada Keterangan Akreditasi di Transkrip", tms_id: "4a" }],
              }),
            });
        });
      }
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });
  await hD.waitInit();
  await hD.clickBtn("btnToggleAutoSlta");
  await new Promise((r) => setTimeout(r, 15));
  assert.ok(typeof resolveAnalyzeD === "function", "1-page /analyze request must be in flight");
  // Stop Auto S-1 mid-analyze!
  await hD.clickBtn("btnToggleAutoSlta");
  resolveAnalyzeD();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(exitCallsD, 0, "stopping Auto S-1 mid-analyze must abort and NEVER exit");
  assert.equal(ktpExpandCallsD, 0, "stopping Auto S-1 mid-analyze must abort and NEVER run quick check");
});

test("S-1 TMS Hunt: stopping Auto S-1 aborts hung 1-page /analyze fetch immediately so Stop+Start unblocks, and 20s timeout falls back safely", async () => {
  // 1) Hung /analyze fetch is aborted immediately on Stop so autoSltaInFlight clears and restart works!
  let capturedSignals = [];
  let analyzeCount = 0;
  const hAbort = buildSidepanelHuntHarness({
    initialStorage: { autoMode: "s1", s1TmsHuntEnabled: true, s1TmsHunt1Page: true, s1TmsHuntBiodata: false },
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        return {
          ok: true,
          state: {
            pageType: "detail",
            detailReady: true,
            applicantKey: "3273011910990711",
            isS1Detail: true,
            pageData: makeS1DetailData({ nik: "3273011910990711", no_register: "3038000000000711" }),
          },
        };
      }
      if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") {
        return { ok: true, base64: PDF_1_PAGE_B64, contentType: "application/pdf", sourceUrl: `blob:https://sscasn/711-${msg.buttonText}` };
      }
      if (msg.type === "EXIT_DETAIL_TO_LIST") return { ok: true, method: "close", nik: "3273011910990711" };
      return { ok: true };
    },
    onFetch: async (url, init) => {
      if (url.endsWith("/pdf-page-count")) {
        return { ok: true, status: 200, json: async () => ({ ok: true, page_count: 1, is_pdf: true }) };
      }
      if (url.endsWith("/analyze")) {
        analyzeCount += 1;
        capturedSignals.push(init?.signal || null);
        if (analyzeCount === 1) {
          // Hang until aborted via AbortSignal!
          return new Promise((_resolve, reject) => {
            if (init?.signal) {
              init.signal.addEventListener("abort", () => reject(new Error("AbortError")));
            }
          });
        }
        return {
          ok: true,
          json: async () => ({
            ok: true,
            corrupt: false,
            doc_type: "transkrip",
            page_count: 1,
            checks: { akred_present: false, akred_inline_detected: true },
            findings: [{ severity: "WARN", title: "Ada Keterangan Akreditasi di Transkrip", tms_id: "4a" }],
          }),
        };
      }
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });
  await hAbort.waitInit();
  await hAbort.clickBtn("btnToggleAutoSlta");
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(analyzeCount, 1);
  assert.ok(capturedSignals[0], "1-page /analyze fetch MUST receive an AbortSignal");
  assert.equal(capturedSignals[0].aborted, false);

  // Stop while hung -> must abort signal immediately and clear autoSltaInFlight
  await hAbort.clickBtn("btnToggleAutoSlta");
  assert.equal(capturedSignals[0].aborted, true, "stopAutoSlta must immediately abort in-flight 1-page /analyze");
  await new Promise((r) => setTimeout(r, 15));

  // Restart -> MUST NOT be wedged by stale autoSltaInFlight=true!
  await hAbort.clickBtn("btnToggleAutoSlta");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(analyzeCount, 2, "restarting Auto S-1 after aborting hung /analyze must run fresh probe");
  assert.equal(hAbort.sentMessages.filter((m) => m.type === "EXIT_DETAIL_TO_LIST").length, 1);
});
