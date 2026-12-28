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

test("content.js EXIT_DETAIL_TO_LIST clicks ONLY page-level 'Buka Kunci Verifikasi' (ignoring TUTUP/PDF viewer/icon-only/Submit), records pendingDetailClose, and exits cleanly", async () => {
  const nik = "3317106207030101";
  const reg = "3038128475559101";
  const body = new StubEl("body", {
    innerText: `SITI AMINAH\n${nik}\nNomor Registrasi: ${reg}\nTgl Lahir Ijazah: 10-05-1998\nJabatan: Analis Hukum Ahli Pertama`,
  });

  const submitBtn = new StubEl("button", { innerText: "SUBMIT VERIFIKASI" });
  const pageTutupBtn = new StubEl("button", { innerText: "TUTUP" });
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

  const pageUnlockBtn = new StubEl("button", {
    innerText: "Buka Kunci Verifikasi",
    onClick: () => {
      h.win.location.href = "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026";
    },
  });

  body.appendChild(submitBtn);
  body.appendChild(pageTutupBtn);
  body.appendChild(iconOnlyBtn);
  body.appendChild(pdfModal);
  body.appendChild(inlineWrap);
  body.appendChild(pageUnlockBtn);

  const resp = await h.dispatchMsg({ type: "EXIT_DETAIL_TO_LIST", buttonWaitMs: 60, closeWaitMs: 120 });
  assert.equal(resp?.ok, true);
  assert.equal(resp?.method, "unlock");
  assert.equal(resp?.nik, nik);
  assert.equal(resp?.noRegister, reg);
  assert.equal(pageUnlockBtn.clicks, 1);
  assert.equal(pageTutupBtn.clicks, 0);
  assert.equal(pdfModalCloseBtn.clicks, 0);
  assert.equal(inlineCloseBtn.clicks, 0);
  assert.equal(iconOnlyBtn.clicks, 0);
  assert.equal(submitBtn.clicks, 0);
  assert.equal(h.reloadCount, 0);
  assert.equal(h.storageData.verdokPendingDetailClose?.nik, nik);
});

test("content.js EXIT_DETAIL_TO_LIST confirms non-viewer unlock dialog (Ya / Ya, Buka Kunci + OK) while ignoring Batal and Submit", async () => {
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
  const okBtn = new StubEl("button", {
    innerText: "OK",
    onClick: () => {
      h.win.location.href = "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026";
    },
  });
  const successDialog = new StubEl("div", { className: "swal2-popup", role: "dialog" });
  successDialog.appendChild(okBtn);

  const yaBtn = new StubEl("button", {
    innerText: "Ya, Buka Kunci",
    onClick: () => {
      confirmDialog.hidden = true;
      body.appendChild(successDialog);
    },
  });
  const confirmDialog = new StubEl("div", { className: "swal2-popup", role: "dialog" });
  confirmDialog.appendChild(batalBtn);
  confirmDialog.appendChild(yaBtn);

  const pageTutupBtn = new StubEl("button", { innerText: "TUTUP" });
  const pageUnlockBtn = new StubEl("button", {
    onClick: () => {
      body.appendChild(confirmDialog);
    },
  });
  pageUnlockBtn.appendChild(new StubEl("i", { className: "fas fa-unlock" }));
  pageUnlockBtn.appendChild(new StubEl("span", { innerText: "Buka Kunci Verifikasi" }));
  body.appendChild(pageUnlockBtn);
  body.appendChild(pageTutupBtn);

  const resp = await h.dispatchMsg({ type: "EXIT_DETAIL_TO_LIST", buttonWaitMs: 60, closeWaitMs: 150, confirmWaitMs: 150 });
  assert.equal(resp?.ok, true);
  assert.equal(resp?.method, "unlock_confirm");
  assert.equal(pageUnlockBtn.clicks, 1);
  assert.equal(pageTutupBtn.clicks, 0);
  assert.equal(yaBtn.clicks, 1);
  assert.equal(okBtn.clicks, 1);
  assert.equal(batalBtn.clicks, 0);
  assert.equal(h.reloadCount, 0);
});

test("content.js EXIT_DETAIL_TO_LIST fails cleanly (NEVER clicking TUTUP or reload) when 'Buka Kunci Verifikasi' is missing or does not navigate away", async () => {
  const nik = "3317106207030103";
  const reg = "3038128475559103";
  const body = new StubEl("body", {
    innerText: `RINA\n${nik}\nNomor Registrasi: ${reg}\nTgl Lahir Ijazah: 10-05-1998`,
  });

  // Case A: only TUTUP exists (no Buka Kunci Verifikasi) -> must refuse to click TUTUP and refuse to reload
  const tutupOnlyBtn = new StubEl("button", { innerText: "TUTUP" });
  body.appendChild(tutupOnlyBtn);
  const h1 = createContentHarness(
    body,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026/detail"
  );
  const resp1 = await h1.dispatchMsg({ type: "EXIT_DETAIL_TO_LIST", buttonWaitMs: 40, closeWaitMs: 60 });
  assert.equal(resp1?.ok, false);
  assert.equal(tutupOnlyBtn.clicks, 0, "must NEVER click TUTUP");
  assert.equal(h1.reloadCount, 0, "must NEVER silently reload without unlocking");

  // Case B: Buka Kunci Verifikasi exists but clicking does not leave /detail -> fails cleanly without reload
  const stuckUnlockBtn = new StubEl("button", { innerText: "Buka Kunci Verifikasi" });
  body.appendChild(stuckUnlockBtn);
  const h2 = createContentHarness(
    body,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026/detail"
  );
  const resp2 = await h2.dispatchMsg({ type: "EXIT_DETAIL_TO_LIST", buttonWaitMs: 40, closeWaitMs: 60 });
  assert.equal(resp2?.ok, false);
  assert.equal(stuckUnlockBtn.clicks, 1);
  assert.equal(tutupOnlyBtn.clicks, 0);
  assert.equal(h2.reloadCount, 0);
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

  // Usia > 35 (TMS 3s)
  const tmsUsia = engine.checkUsia("1989-01-10", "1989-01-10", "S-1", RULES);
  const hitUsia = engine.evaluateS1BiodataInstantTms({ usiaChecks: tmsUsia, prodiCheck: msProdi, ipkCheck: msIpk });
  assert.equal(hitUsia.hit, true);
  assert.equal(hitUsia.tmsId, "3s");

  // IPK < 2.75 (TMS 3k)
  const tmsIpk = engine.checkIpk("2.60", "S-1");
  const hitIpk = engine.evaluateS1BiodataInstantTms({ usiaChecks: msUsia, prodiCheck: msProdi, ipkCheck: tmsIpk });
  assert.equal(hitIpk.hit, true);
  assert.equal(hitIpk.tmsId, "3k");

  // Prodi TMS (TMS 3m)
  const tmsProdi = engine.checkProdi("Analis Hukum Ahli Pertama", "S-1 Kedokteran Hewan", "S-1", RULES);
  const hitProdi = engine.evaluateS1BiodataInstantTms({ usiaChecks: msUsia, prodiCheck: tmsProdi, ipkCheck: msIpk });
  assert.equal(hitProdi.hit, true);
  assert.equal(hitProdi.tmsId, "3m");

  // Kompulir WARN + DOB conflict-only WARN must NOT trigger instant TMS hit
  const warnConflictUsia = engine.checkUsia("1999-05-10", "1998-05-10", "S-1", RULES);
  const warnKompulir = { severity: "WARN", title: "PERLU KOMPULIR", detail: "Cek sheet", tms_id: "3m" };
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

test("sidepanel.html renders S-1 TMS Hunt controls hidden by default with master OFF, Missing Transkrip ON, and other sub-checks OFF", () => {
  assert.match(sidepanelHtml, /id="wrapS1TmsHunt"[^>]*class="[^"]*\bhidden\b/);
  assert.match(sidepanelHtml, /id="chkS1TmsHunt"\s+type="checkbox"/);
  assert.doesNotMatch(sidepanelHtml, /id="chkS1TmsHunt"\s+type="checkbox"\s+checked/);
  assert.match(sidepanelHtml, /id="wrapS1TmsHuntOptions"[^>]*class="[^"]*\bhidden\b/);
  assert.match(sidepanelHtml, /id="chkS1TmsHuntMissingTranskrip"\s+type="checkbox"\s+checked/);
  assert.match(sidepanelHtml, /id="chkS1TmsHunt1Page"\s+type="checkbox"/);
  assert.doesNotMatch(sidepanelHtml, /id="chkS1TmsHunt1Page"\s+type="checkbox"\s+checked/);
  assert.match(sidepanelHtml, /id="chkS1TmsHuntBiodata"\s+type="checkbox"/);
  assert.doesNotMatch(sidepanelHtml, /id="chkS1TmsHuntBiodata"\s+type="checkbox"\s+checked/);
  assert.match(sidepanelHtml, /id="chkS1TmsHuntLamaran"\s+type="checkbox"/);
  assert.doesNotMatch(sidepanelHtml, /id="chkS1TmsHuntLamaran"\s+type="checkbox"\s+checked/);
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
    perguruan_tinggi: overrides.perguruan_tinggi ?? "Universitas Padjadjaran",
    ipk: overrides.ipk ?? "3.50",
    tgl_ijazah_doc: overrides.tgl_ijazah_doc ?? "2023-07-20",
    tahun_lulus: overrides.tahun_lulus ?? "2023",
    formasi: overrides.formasi || "Umum",
    jenis_formasi: overrides.jenis_formasi || "UMUM",
    lokasi_formasi: "Kementerian Hukum - Kantor Wilayah",
    meterai_info: overrides.meterai_info ?? "Berkas menggunakan meterai tempel",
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
      if (id === "chkAutoNotifSound") el.checked = true;
      if (id === "chkS1TmsHunt") el.checked = false;
      if (id === "chkS1TmsHuntMissingTranskrip") el.checked = true;
      if (id === "chkS1TmsHunt1Page") el.checked = false;
      if (id === "chkS1TmsHuntBiodata") el.checked = false;
      if (id === "chkS1TmsHuntLamaran") el.checked = false;
      if (id === "wrapS1TmsHunt" || id === "wrapS1TmsHuntOptions") el.classList.add("hidden");
      if (id === "chkS1MsHunt") el.checked = false;
      if (id === "chkS1MsHuntStrictProdiIpk") el.checked = true;
      if (id === "chkS1MsHuntStrictLamaran") el.checked = false;
      if (id === "wrapS1MsHunt" || id === "wrapS1MsHuntOptions") el.classList.add("hidden");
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
  const soundEvents = [];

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
    window: {
      RULES_2026: RULES,
      __VERDOK_ON_NOTIF_SOUND__: (evt) => soundEvents.push(evt),
    },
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
    soundEvents,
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
      s1TmsHuntMissingTranskrip: false,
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
    initialStorage: {
      autoMode: "s1",
      s1TmsHuntEnabled: true,
      s1TmsHuntMissingTranskrip: false,
      s1TmsHunt1Page: true,
      s1TmsHuntBiodata: false,
    },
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
    initialStorage: {
      autoMode: "s1",
      s1TmsHuntEnabled: true,
      s1TmsHuntMissingTranskrip: false,
      s1TmsHunt1Page: true,
      s1TmsHuntBiodata: false,
    },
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
      s1TmsHuntMissingTranskrip: false,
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
    initialStorage: {
      autoMode: "s1",
      s1TmsHuntEnabled: true,
      s1TmsHuntMissingTranskrip: false,
      s1TmsHunt1Page: true,
      s1TmsHuntBiodata: false,
    },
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

  // All sub-checkboxes OFF -> pauses cleanly with warning, never exits!
  await hSafe.clickBtn("btnToggleAutoSlta"); // stop
  hSafe.toggleCheckbox("chkS1TmsHuntMissingTranskrip", false);
  hSafe.toggleCheckbox("chkS1TmsHunt1Page", false);
  hSafe.toggleCheckbox("chkS1TmsHuntBiodata", false);
  hSafe.toggleCheckbox("chkS1TmsHuntLamaran", false);
  await hSafe.clickBtn("btnToggleAutoSlta"); // start again
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(hSafe.sentMessages.filter((m) => m.type === "EXIT_DETAIL_TO_LIST").length, 0);
  assert.equal(hSafe.getEl("btnToggleAutoSlta").className.includes("btn-auto-off"), true, "must pause when all sub-targets unchecked");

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
  assert.equal(hitA.tmsId, "3s");

  // Case B: Trap #1 — KTP DOB is MS (1995-01-01) while Ijazah DOB is > 35 (1989-01-01)
  const usiaTrap1 = engine.checkUsia("1995-01-01", "1989-01-01", "S-1", RULES);
  const hitB = engine.evaluateS1BiodataInstantTms({ usiaChecks: usiaTrap1, prodiCheck: msProdi, ipkCheck: msIpk });
  assert.equal(hitB.hit, true, "must catch Trap #1 Ijazah DOB exceeding S-1 age limit");
  assert.equal(hitB.tmsId, "3s");

  // Case C: Both DOBs are MS (1999 vs 1998) -> conflict WARN only, NOT age TMS
  const usiaMsConflict = engine.checkUsia("1999-05-10", "1998-05-10", "S-1", RULES);
  const noHit = engine.evaluateS1BiodataInstantTms({ usiaChecks: usiaMsConflict, prodiCheck: msProdi, ipkCheck: msIpk });
  assert.equal(noHit.hit, false);
});

test("Audit C3: EXIT_DETAIL_TO_LIST waits for delayed Buka Kunci Verifikasi without reload, and sidepanel pauses cleanly on exit failure or same-detail stall", async () => {
  // Part A: content.js waits for delayed Buka Kunci Verifikasi button and never triggers reload()
  const body = new StubEl("body", { innerText: "SITI\n3317106207030201\nNomor Registrasi: 3038128475559201" });
  const h = createContentHarness(
    body,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026/detail"
  );
  const delayedUnlockBtn = new StubEl("button", {
    innerText: "Buka Kunci Verifikasi",
    onClick: () => {
      setTimeout(() => {
        h.win.location.href = "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026";
      }, 25);
    },
  });
  setTimeout(() => body.appendChild(delayedUnlockBtn), 30);

  const resp = await h.dispatchMsg({ type: "EXIT_DETAIL_TO_LIST", buttonWaitMs: 150, closeWaitMs: 150 });
  assert.equal(resp?.ok, true);
  assert.equal(resp?.method, "unlock");
  assert.equal(delayedUnlockBtn.clicks, 1);
  assert.equal(h.reloadCount, 0, "must never call reload()");

  // Part B: sidepanel pauses cleanly when EXIT_DETAIL_TO_LIST fails
  const hFail = buildSidepanelHuntHarness({
    initialStorage: {
      autoMode: "s1",
      s1TmsHuntEnabled: true,
      s1TmsHuntMissingTranskrip: false,
      s1TmsHunt1Page: true,
      s1TmsHuntBiodata: false,
    },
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
    initialStorage: {
      autoMode: "s1",
      s1TmsHuntEnabled: true,
      s1TmsHuntMissingTranskrip: false,
      s1TmsHunt1Page: true,
      s1TmsHuntBiodata: false,
    },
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
    initialStorage: {
      autoMode: "s1",
      s1TmsHuntEnabled: true,
      s1TmsHuntMissingTranskrip: false,
      s1TmsHunt1Page: true,
      s1TmsHuntBiodata: false,
    },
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

test("Audit I6: content.js EXIT_DETAIL_TO_LIST handles 'Ya, Buka Kunci' dialog, ignores <canvas> PDF viewer modal, and clicks position:fixed Buka Kunci Verifikasi", async () => {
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

  // Sticky position:fixed page Buka Kunci Verifikasi button (offsetParent === null in real Chromium!)
  const fixedUnlockBtn = new StubEl("button", {
    innerText: "Buka Kunci Verifikasi",
    hidden: true, // simulates offsetParent === null
    style: { position: "fixed", display: "inline-flex", visibility: "visible" },
    onClick: () => {
      const dlg = new StubEl("div", { className: "swal2-popup", role: "dialog" });
      dlg.appendChild(new StubEl("button", { innerText: "Batal" }));
      const confirmBtn = new StubEl("button", {
        innerText: "Ya, Buka Kunci",
        onClick: () => {
          h.win.location.href = "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026";
        },
      });
      dlg.appendChild(confirmBtn);
      body.appendChild(dlg);
    },
  });
  body.appendChild(fixedUnlockBtn);

  const resp = await h.dispatchMsg({ type: "EXIT_DETAIL_TO_LIST", buttonWaitMs: 60, closeWaitMs: 120, confirmWaitMs: 120 });
  assert.equal(resp?.ok, true);
  assert.equal(resp?.method, "unlock_confirm");
  assert.equal(fixedUnlockBtn.clicks, 1);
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
    initialStorage: {
      autoMode: "s1",
      s1TmsHuntEnabled: true,
      s1TmsHuntMissingTranskrip: false,
      s1TmsHunt1Page: false,
      s1TmsHuntBiodata: false,
    },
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

test("S-1 TMS Hunt: 1-page Transkrip with inline Terakreditasi/BAN-PT AUTO-SKIPS silently; 1-page pasted SS Akreditasi WARN 4b auto-skips; 1-page inline + B&W (TMS 3d) hits & selects 3d; /analyze error falls back safely; mid-analyze stop aborts cleanly", async () => {
  // Case A: 1-page Transkrip with inline "Terakreditasi" (MS inline, zero TMS) -> AUTO-SKIPS silently without KTP/Lamaran!
  let activeDetail = {
    nik: "3273011910990701",
    reg: "3038000000000701",
    b64: PDF_1_PAGE_B64,
  };
  let analyzeCallsA = [];
  const hA = buildSidepanelHuntHarness({
    initialStorage: {
      autoMode: "s1",
      s1TmsHuntEnabled: true,
      s1TmsHuntMissingTranskrip: false,
      s1TmsHunt1Page: true,
      s1TmsHuntBiodata: false,
    },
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
      if (msg.type === "FETCH_DOC_BLOB") return { ok: true, base64: "iVBORw0KGgo=", contentType: "image/png" };
      if (msg.type === "EXPAND_KTP_SECTION") return { ok: true, expanded: true };
      if (msg.type === "SELECT_DOC_TMS_REASON") return { ok: true, selected: msg.optionText };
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
              checks: { akred_present: false, akred_inline_detected: true, akred_inline_ms: true, akred_inline_text: "Terakreditasi B BAN-PT", bottom_stamp: true, title_ok: true },
              findings: [
                { severity: "MS", title: "Scan Berwarna Terdeteksi pada Transkrip", tms_id: "" },
                { severity: "MS", title: "Keterangan Akreditasi Inline Terbaca di Transkrip (MS Akreditasi)", tms_id: "" },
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
            identity: { nik: "3273011910990701", nama: "ANDI PRATAMA", tgl_lahir: "1999-10-19" },
            cross_check: { has_mismatch: false, fields: {} },
            findings: [{ severity: "MS", title: "OK", tms_id: "" }],
          }),
        };
      }
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });
  await hA.waitInit();
  await hA.clickBtn("btnToggleAutoSlta");
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(activeDetail, null, "1-page inline accreditation transcript (MS) must auto-skip & exit in TMS Hunt!");
  assert.equal(hA.sentMessages.filter((m) => m.type === "EXIT_DETAIL_TO_LIST").length, 1);
  assert.equal(hA.sentMessages.filter((m) => m.type === "EXPAND_KTP_SECTION").length, 0);
  assert.deepEqual(analyzeCallsA, ["transkrip"]);
  assert.equal(hA.soundEvents.length, 0, "auto-skip on inline MS must stay silent");
  assert.equal(hA.sentMessages.some((m) => m.type === "SELECT_DOC_TMS_REASON"), false);

  // Case A2: 1-page PDF WITH pasted standalone SS Akreditasi (akred_present: true, WARN 4b only, zero TMS) -> auto-skips silently without KTP/Lamaran
  let activeDetailA2 = {
    nik: "3273011910990799",
    reg: "3038000000000799",
    b64: PDF_1_PAGE_B64,
  };
  let analyzeCallsA2 = [];
  const hA2 = buildSidepanelHuntHarness({
    initialStorage: {
      autoMode: "s1",
      s1TmsHuntEnabled: true,
      s1TmsHuntMissingTranskrip: false,
      s1TmsHunt1Page: true,
      s1TmsHuntBiodata: false,
    },
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        if (!activeDetailA2) return { ok: true, state: { pageType: "list", filterActive: true, s1CardCount: 0, totalS1CardCount: 0 } };
        return {
          ok: true,
          state: {
            pageType: "detail",
            detailReady: true,
            applicantKey: activeDetailA2.nik,
            isS1Detail: true,
            pageData: makeS1DetailData({ nik: activeDetailA2.nik, no_register: activeDetailA2.reg }),
          },
        };
      }
      if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") {
        return { ok: true, base64: activeDetailA2.b64, contentType: "application/pdf", sourceUrl: `blob:https://sscasn/${activeDetailA2.nik}-${msg.buttonText}` };
      }
      if (msg.type === "EXIT_DETAIL_TO_LIST") {
        const nik = activeDetailA2?.nik || "";
        activeDetailA2 = null;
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
        analyzeCallsA2.push(dt);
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
            checks: { akred_present: true, akred_inline_detected: false, bottom_stamp: true, title_ok: true },
            findings: [
              { severity: "MS", title: "Scan Berwarna Terdeteksi pada Transkrip", tms_id: "" },
              { severity: "WARN", title: "Masa Berlaku Akreditasi Perlu Dicek (4b)", tms_id: "4b" },
            ],
          }),
        };
      }
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });
  await hA2.waitInit();
  await hA2.clickBtn("btnToggleAutoSlta");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(activeDetailA2, null, "1-page pasted SS Akreditasi (zero TMS) must auto-skip & exit");
  assert.equal(hA2.sentMessages.filter((m) => m.type === "EXIT_DETAIL_TO_LIST").length, 1);
  assert.equal(hA2.sentMessages.filter((m) => m.type === "EXPAND_KTP_SECTION").length, 0);
  assert.deepEqual(analyzeCallsA2, ["transkrip"]);

  // Case B: 1-page Transkrip with inline "Terakreditasi" (TMS 4a) + Black-and-White (TMS 3d) -> HIT, reuses OCR once, selects TMS 3d (higher priority than 4a)
  let analyzeCallsB = [];
  let exitCallsB = 0;
  const hB = buildSidepanelHuntHarness({
    initialStorage: {
      autoMode: "s1",
      s1TmsHuntEnabled: true,
      s1TmsHuntMissingTranskrip: false,
      s1TmsHunt1Page: true,
      s1TmsHuntBiodata: false,
    },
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
    initialStorage: {
      autoMode: "s1",
      s1TmsHuntEnabled: true,
      s1TmsHuntMissingTranskrip: false,
      s1TmsHunt1Page: true,
      s1TmsHuntBiodata: false,
    },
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
    initialStorage: {
      autoMode: "s1",
      s1TmsHuntEnabled: true,
      s1TmsHuntMissingTranskrip: false,
      s1TmsHunt1Page: true,
      s1TmsHuntBiodata: false,
    },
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
    initialStorage: {
      autoMode: "s1",
      s1TmsHuntEnabled: true,
      s1TmsHuntMissingTranskrip: false,
      s1TmsHunt1Page: true,
      s1TmsHuntBiodata: false,
    },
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
            checks: { akred_present: true, akred_inline_detected: false },
            findings: [{ severity: "WARN", title: "Masa Berlaku Akreditasi Perlu Dicek (4b)", tms_id: "4b" }],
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

// ============================================================================
// Task 4 (MS Hunt): Fail-Fast Bertingkat Hunt Orchestrator & Deferred Mutations
// ============================================================================

function makeStrictKtpResp(nik, overrides = {}) {
  return {
    ok: true,
    corrupt: false,
    doc_type: "ktp",
    page_count: 1,
    identity: { nik, nama: "ANDI PRATAMA", tgl_lahir: "1999-10-19", tempat_lahir: "BANDUNG", ...(overrides.identity || {}) },
    cross_check: overrides.cross_check || {
      has_mismatch: false,
      fields: {
        nik: { status: "match" },
        nama: { status: "match" },
        tgl_lahir: { status: "match" },
      },
    },
    highlights: overrides.highlights || [{ page: 0, text: "ANDI PRATAMA", category: "identity", severity: "MS" }],
    findings: overrides.findings || [{ severity: "MS", title: "Identitas e-KTP Cocok dengan SSCASN", tms_id: "" }],
  };
}

function makeStrictTranskripResp(nik, overrides = {}) {
  const checksOverrides = overrides.checks || {};
  return {
    ok: true,
    corrupt: false,
    doc_type: "transkrip",
    page_count: overrides.page_count ?? 2,
    ipk_found: overrides.ipk_found ?? 3.5,
    annotated_pdf_id: overrides.annotated_pdf_id ?? "tr_tok_1",
    highlights: overrides.highlights || [{ page: 0, text: "Transkrip", category: "title", severity: "MS" }],
    identity: { nik, nama: "ANDI PRATAMA", tgl_lahir: "1999-10-19", ...(overrides.identity || {}) },
    cross_check: overrides.cross_check || {
      has_mismatch: false,
      fields: {
        nik: { status: "match" },
        nama: { status: "match" },
        tgl_lahir: { status: "match" },
      },
    },
    checks: {
      title_ok: true,
      title_matched: "Transkrip Nilai",
      bottom_stamp: true,
      transkrip_tte: false,
      transkrip_color: true,
      legalisir_detected: false,
      ipk_found: 3.5,
      ipk_matches_ref: true,
      prodi_found: "Ilmu Hukum",
      prodi_matches_ref: true,
      is_ptln: false,
      non_s1_jenjang_found: "",
      any_page_blurry: false,
      has_sparse_extra_page: false,
      grad_date_found: "2023-07-15",
      akred_grad_exact: true,
      akred_multi_row_ambiguous: false,
      akred_present: true,
      akred_pt_ok: true,
      akred_prodi_ok: true,
      akred_source_ok: true,
      akred_pt_checked: true,
      akred_pt_matches_ref: true,
      akred_prodi_checked: true,
      akred_prodi_matches_ref: true,
      akred_ranges: [["2020-01-01", "2025-01-01"]],
      akred_validity: "valid",
      ...checksOverrides,
    },
    findings: overrides.findings || [{ severity: "MS", title: "Transkrip Nilai + Akreditasi MS", tms_id: "" }],
  };
}

function makeStrictLamaranResp(nik, overrides = {}) {
  return {
    ok: true,
    corrupt: false,
    doc_type: "surat_lamaran",
    page_count: overrides.page_count ?? 2,
    annotated_pdf_id: overrides.annotated_pdf_id ?? "sl_tok_1",
    highlights: overrides.highlights || [{ page: 0, text: "Lamaran", category: "tujuan", severity: "MS" }],
    identity: { nik, nama: "ANDI PRATAMA", tgl_lahir: "1999-10-19", ...(overrides.identity || {}) },
    cross_check: overrides.cross_check || {
      has_mismatch: false,
      fields: {
        nik: { status: "match" },
        nama: { status: "match" },
        tgl_lahir: { status: "match" },
      },
    },
    checks: {
      tujuan_status: "ms",
      lamaran_fields: { checked: true, has_issue: false },
      pernyataan_points: {
        present_numbers: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
        missing_numbers: [],
        extra_numbers: [],
        butir_count: 11,
        complete: true,
      },
      ...(overrides.checks || {}),
    },
    surat_lamaran_auth: overrides.surat_lamaran_auth || {
      eligible_auto_valid: true,
      meterai: { confidence: "high", kind: "meterai_tempel", colored: true },
      signature: { confidence: "high", kind: "ttd_basah", ink_color: "black" },
      block_reasons: [],
    },
    findings: overrides.findings || [{ severity: "MS", title: "Surat Lamaran & Pernyataan MS", tms_id: "" }],
  };
}

test("MS-only Stage 1 (0ms biodata skip): Kompulir WARN, IPK < 2.75, or empty jabatan/prodi exits with source:'hunt' and ZERO PDF/OCR/mutations", async () => {
  const rulesWithS1Dibahas = JSON.parse(JSON.stringify(RULES));
  rulesWithS1Dibahas.jabatan.find((j) => j.jabatan === "Penelaah Teknis Kebijakan").prodi_dibahas.push("S-1 Kebijakan Publik Dummy");

  const cases = [
    { label: "Kompulir WARN", nik: "3273011910991001", jabatan: "Penelaah Teknis Kebijakan", prodi: "S-1 Kebijakan Publik Dummy", ipk: "3.50" },
    { label: "IPK < 2.75", nik: "3273011910991002", jabatan: "Analis Hukum Ahli Pertama", prodi: "S-1 Ilmu Hukum", ipk: "2.60" },
    { label: "Empty jabatan", nik: "3273011910991003", jabatan: " ", prodi: "S-1 Ilmu Hukum", ipk: "3.50" },
    { label: "Empty prodi", nik: "3273011910991004", jabatan: "Analis Hukum Ahli Pertama", prodi: " ", ipk: "3.50" },
  ];

  for (const c of cases) {
    let activeNik = c.nik;
    const h = buildSidepanelHuntHarness({
      initialStorage: { autoMode: "s1", s1TmsHuntEnabled: false, s1MsHuntEnabled: true },
      rulesOverride: rulesWithS1Dibahas,
      onMessage: async (msg) => {
        if (msg.type === "GET_SSCASN_PAGE_STATE") {
          if (!activeNik) return { ok: true, state: { pageType: "list", filterActive: true, s1CardCount: 0, totalS1CardCount: 0 } };
          return {
            ok: true,
            state: {
              pageType: "detail",
              detailReady: true,
              applicantKey: activeNik,
              isS1Detail: true,
              pageData: {
                ...makeS1DetailData({ nik: activeNik, ipk: c.ipk }),
                jabatan: c.jabatan,
                prodi: c.prodi,
              },
            },
          };
        }
        if (msg.type === "EXIT_DETAIL_TO_LIST") {
          const exited = activeNik;
          activeNik = "";
          return { ok: true, method: "close", nik: exited };
        }
        return { ok: true };
      },
      onFetch: async () => ({ ok: true, json: async () => ({ ok: true }) }),
    });

    await h.waitInit();
    await h.clickBtn("btnToggleAutoSlta");
    await new Promise((r) => setTimeout(r, 20));

    const exits = h.sentMessages.filter((m) => m.type === "EXIT_DETAIL_TO_LIST");
    assert.equal(exits.length, 1, `${c.label}: must auto-exit`);
    assert.equal(exits[0].source, "hunt", `${c.label}: must pass source:'hunt'`);
    assert.equal(h.sentMessages.filter((m) => m.type === "OPEN_AND_FETCH_DOC_BUTTON").length, 0, `${c.label}: zero doc button opens`);
    assert.equal(h.sentMessages.filter((m) => m.type === "SET_DOC_VALID").length, 0, `${c.label}: zero SET_DOC_VALID`);
    assert.equal(h.fetchLog.filter((f) => f.url.endsWith("/pdf-page-count") || f.url.endsWith("/analyze")).length, 0, `${c.label}: zero /pdf-page-count and /analyze`);
    assert.equal(h.soundEvents.length, 0, `${c.label}: must stay silent`);
  }
});

test("MS-only Stage 3 fail-fast skip: skips at Transkrip stage WITHOUT KTP/Lamaran/mutations on 6 failure modes", async () => {
  const cases = [
    {
      label: "missing prodi_found",
      nik: "3273011910991101",
      trOverride: { checks: { prodi_found: "", prodi_matches_ref: null } },
    },
    {
      label: "missing grad_date_found",
      nik: "3273011910991102",
      trOverride: { checks: { grad_date_found: "", akred_grad_exact: false } },
    },
    {
      label: "expired SS Akreditasi WARN 4b",
      nik: "3273011910991103",
      trOverride: {
        checks: { akred_validity: "expired" },
        findings: [{ severity: "WARN", title: "Masa Berlaku Akreditasi Tidak Mencakup Tanggal Kelulusan", tms_id: "4b" }],
      },
    },
    {
      label: "weak PDDIKTI inline clue (explicit false + pre-restart absent)",
      nik: "3273011910991104",
      trOverride: {
        page_count: 1,
        checks: { akred_present: false, akred_inline_detected: true, akred_inline_ms: undefined, akred_inline_text: "PDDIKTI" },
        findings: [{ severity: "WARN", title: "Ada Keterangan Akreditasi di Transkrip — Cek Manual (Bukan Mutlak TMS 4a)", tms_id: "4a" }],
      },
    },
    {
      label: "akred_multi_row_ambiguous: true",
      nik: "3273011910991105",
      trOverride: { checks: { akred_multi_row_ambiguous: true } },
    },
    {
      label: "non_s1_jenjang_found: D-IV",
      nik: "3273011910991106",
      trOverride: {
        checks: { non_s1_jenjang_found: "D-IV" },
        findings: [{ severity: "WARN", title: "Terdeteksi Jenjang Non-S-1 (D-IV) pada Transkrip", tms_id: "3p" }],
      },
    },
  ];

  for (const c of cases) {
    let activeNik = c.nik;
    const h = buildSidepanelHuntHarness({
      initialStorage: { autoMode: "s1", s1TmsHuntEnabled: false, s1MsHuntEnabled: true, autoHighlightDocs: true },
      onMessage: async (msg) => {
        if (msg.type === "GET_SSCASN_PAGE_STATE") {
          if (!activeNik) return { ok: true, state: { pageType: "list", filterActive: true, s1CardCount: 0, totalS1CardCount: 0 } };
          return {
            ok: true,
            state: {
              pageType: "detail",
              detailReady: true,
              applicantKey: activeNik,
              isS1Detail: true,
              pageData: makeS1DetailData({ nik: activeNik }),
            },
          };
        }
        if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") {
          return { ok: true, base64: PDF_2_PAGE_B64, contentType: "application/pdf", sourceUrl: `blob:https://sscasn/tr-${activeNik}` };
        }
        if (msg.type === "EXIT_DETAIL_TO_LIST") {
          activeNik = "";
          return { ok: true, method: "close", nik: c.nik };
        }
        return { ok: true };
      },
      onFetch: async (url) => {
        if (url.endsWith("/pdf-page-count")) {
          return { ok: true, status: 200, json: async () => ({ ok: true, page_count: c.trOverride.page_count ?? 2, is_pdf: true }) };
        }
        if (url.endsWith("/analyze")) {
          return { ok: true, json: async () => makeStrictTranskripResp(c.nik, c.trOverride) };
        }
        return { ok: true, json: async () => ({ ok: true }) };
      },
    });

    await h.waitInit();
    await h.clickBtn("btnToggleAutoSlta");
    await new Promise((r) => setTimeout(r, 25));

    const exits = h.sentMessages.filter((m) => m.type === "EXIT_DETAIL_TO_LIST");
    assert.equal(exits.length, 1, `${c.label}: must skip & auto-exit`);
    assert.equal(exits[0].source, "hunt", `${c.label}: source:'hunt'`);
    assert.equal(h.sentMessages.filter((m) => m.type === "EXPAND_KTP_SECTION").length, 0, `${c.label}: must NOT expand KTP`);
    const openCalls = h.sentMessages.filter((m) => m.type === "OPEN_AND_FETCH_DOC_BUTTON");
    assert.equal(openCalls.length, 1, `${c.label}: only Transkrip opened`);
    assert.match(openCalls[0].buttonText, /Transkrip/i);
    assert.equal(h.sentMessages.filter((m) => ["SET_DOC_VALID", "SET_SURAT_LAMARAN_VALID", "APPLY_KTP_HIGHLIGHTS", "APPLY_PDF_HIGHLIGHTS"].includes(m.type)).length, 0, `${c.label}: zero page mutations`);
    assert.equal(h.soundEvents.length, 0, `${c.label}: silent`);
  }
});

test("MS-only Stage 4 HIT (2-page SS Akreditasi + Kompulir Col C↔D pair + relaxed Surat Lamaran WARN) commits actions & plays ms_found", async () => {
  const nik = "3273011910991201";
  let transkripAnalyzeCalls = 0;

  const h = buildSidepanelHuntHarness({
    initialStorage: {
      autoMode: "s1",
      s1TmsHuntEnabled: false,
      s1MsHuntEnabled: true,
      s1MsHuntStrictProdiIpk: true,
      s1MsHuntStrictLamaran: false,
      autoHighlightDocs: true,
    },
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        return {
          ok: true,
          state: {
            pageType: "detail",
            detailReady: true,
            applicantKey: nik,
            isS1Detail: true,
            pageData: makeS1DetailData({ nik, prodi: "S-1 Ilmu Hukum", jabatan: "Analis Hukum Ahli Pertama" }),
          },
        };
      }
      if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") {
        const isTr = /Transkrip/i.test(msg.buttonText);
        return { ok: true, base64: PDF_2_PAGE_B64, contentType: "application/pdf", sourceUrl: `blob:https://sscasn/${isTr ? "tr" : "sl"}-${nik}` };
      }
      if (msg.type === "FETCH_DOC_BLOB") return { ok: true, base64: "iVBORw0KGgo=", contentType: "image/png", sourceUrl: msg.url };
      if (msg.type === "EXPAND_KTP_SECTION") return { ok: true, expanded: true };
      if (msg.type === "SET_DOC_VALID") return { ok: true, alreadyValid: false };
      if (msg.type === "SET_SURAT_LAMARAN_VALID") return { ok: true, alreadyValid: false };
      return { ok: true };
    },
    onFetch: async (url, init) => {
      if (url.endsWith("/pdf-page-count")) return { ok: true, status: 200, json: async () => ({ ok: true, page_count: 2, is_pdf: true }) };
      if (url.includes("/annotated-pdf/")) return { ok: true, arrayBuffer: async () => new Uint8Array([37, 80, 68, 70]).buffer };
      if (url.endsWith("/analyze")) {
        const dt = init?.body?.get?.("doc_type");
        if (dt === "transkrip") {
          transkripAnalyzeCalls += 1;
          // Kompulir Col C↔D official pair: SSCASN "S-1 Ilmu Hukum" vs OCR "Hukum" (server flags Beda Prodi WARN until reconcileS1TranskripOcr runs!)
          return {
            ok: true,
            json: async () =>
              makeStrictTranskripResp(nik, {
                checks: { prodi_found: "Hukum", prodi_matches_ref: false },
                findings: [{ severity: "WARN", title: "Beda Prodi: Hukum vs S-1 Ilmu Hukum", tms_id: "" }],
              }),
          };
        }
        if (dt === "ktp") return { ok: true, json: async () => makeStrictKtpResp(nik) };
        if (dt === "surat_lamaran") {
          return {
            ok: true,
            json: async () =>
              makeStrictLamaranResp(nik, {
                surat_lamaran_auth: {
                  eligible_auto_valid: false,
                  meterai: { confidence: "low", kind: "meterai_tempel", colored: true },
                  signature: { confidence: "high", kind: "ttd_basah", ink_color: "black" },
                  block_reasons: ["Meterai perlu cek visual"],
                },
                findings: [{ severity: "WARN", title: "Meterai Tempel Perlu Cek Visual", tms_id: "" }],
              }),
          };
        }
      }
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });

  await h.waitInit();
  await h.clickBtn("btnToggleAutoSlta");
  await new Promise((r) => setTimeout(r, 40));

  assert.equal(transkripAnalyzeCalls, 1, "Transkrip OCR reused between Stage 3 and Stage 4");
  assert.equal(h.sentMessages.filter((m) => m.type === "EXIT_DETAIL_TO_LIST").length, 0, "HIT Pasti MS must stay open");
  assert.equal(h.sentMessages.filter((m) => m.type === "SET_DOC_VALID").length, 1, "must auto-valid Transkrip on HIT");
  assert.equal(h.sentMessages.filter((m) => m.type === "SET_SURAT_LAMARAN_VALID").length, 0, "Lamaran has WARN so must NOT auto-valid Lamaran");
  assert.ok(h.sentMessages.some((m) => m.type === "APPLY_KTP_HIGHLIGHTS"), "must apply KTP highlights on HIT");
  assert.ok(h.sentMessages.some((m) => m.type === "APPLY_PDF_HIGHLIGHTS"), "must apply PDF highlights on HIT");
  assert.equal(h.soundEvents.length, 1);
  assert.equal(h.soundEvents[0].kind, "ms_found");
  assert.match(h.getEl("autoSltaStatus").textContent, /TARGET PASTI MS DITEMUKAN/i);
  assert.match(h.getEl("autoSltaStatus").textContent, /cek visual Surat Lamaran/i);
});

test("MS-only and Combined TMS+MS HIT Pasti MS on 1-page Transkrip with strong inline accreditation (including stale pre-restart TMS 4a / WARN 4a responses)", async () => {
  for (const variant of [
    { label: "new backend inline MS", checks: { akred_inline_ms: true, akred_inline_text: "Terakreditasi Unggul BAN-PT" }, findings: [{ severity: "MS", title: "Keterangan Akreditasi Inline Terbaca di Transkrip (MS Akreditasi)", tms_id: "" }] },
    { label: "pre-restart Dec-14 forced TMS 4a", checks: { akred_inline_ms: false, akred_inline_text: "Akreditasi A BAN-PT" }, findings: [{ severity: "TMS", title: "Bukti Akreditasi Tidak Terlampir — Ket. di Transkrip TMS (4a)", tms_id: "4a" }] },
    { label: "pre-restart legacy WARN 4a", checks: { akred_inline_ms: undefined, akred_inline_text: "Status Akreditasi :\nTerakreditasi B" }, findings: [{ severity: "WARN", title: "Ada Keterangan Akreditasi di Transkrip — Cek Manual (Bukan Mutlak TMS 4a)", tms_id: "4a" }] },
  ]) {
    let nikMs = "3273011910991301";
    const hMs = buildSidepanelHuntHarness({
      initialStorage: { autoMode: "s1", s1TmsHuntEnabled: false, s1MsHuntEnabled: true },
      onMessage: async (msg) => {
        if (msg.type === "GET_SSCASN_PAGE_STATE") {
          if (!nikMs) return { ok: true, state: { pageType: "list", filterActive: true, s1CardCount: 0, totalS1CardCount: 0 } };
          return { ok: true, state: { pageType: "detail", detailReady: true, applicantKey: nikMs, isS1Detail: true, pageData: makeS1DetailData({ nik: nikMs }) } };
        }
        if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") {
          const isTr = /Transkrip/i.test(msg.buttonText);
          return { ok: true, base64: isTr ? PDF_1_PAGE_B64 : PDF_2_PAGE_B64, contentType: "application/pdf", sourceUrl: `blob:https://sscasn/${isTr ? "tr" : "sl"}-${nikMs}` };
        }
        if (msg.type === "FETCH_DOC_BLOB") return { ok: true, base64: "iVBORw0KGgo=", contentType: "image/png", sourceUrl: msg.url };
        if (msg.type === "EXPAND_KTP_SECTION") return { ok: true, expanded: true };
        if (msg.type === "SET_DOC_VALID") return { ok: true, changed: true };
        if (msg.type === "EXIT_DETAIL_TO_LIST") { nikMs = ""; return { ok: true, method: "close" }; }
        return { ok: true };
      },
      onFetch: async (url, init) => {
        if (url.endsWith("/pdf-page-count")) return { ok: true, status: 200, json: async () => ({ ok: true, page_count: 1, is_pdf: true }) };
        if (url.endsWith("/analyze")) {
          const dt = init?.body?.get?.("doc_type");
          if (dt === "transkrip") {
            return {
              ok: true,
              json: async () =>
                makeStrictTranskripResp("3273011910991301", {
                  page_count: 1,
                  checks: { akred_present: false, akred_inline_detected: true, ...variant.checks },
                  findings: variant.findings,
                }),
            };
          }
          if (dt === "ktp") return { ok: true, json: async () => makeStrictKtpResp("3273011910991301") };
          if (dt === "surat_lamaran") return { ok: true, json: async () => makeStrictLamaranResp("3273011910991301") };
        }
        return { ok: true, json: async () => ({ ok: true }) };
      },
    });

    await hMs.waitInit();
    await hMs.clickBtn("btnToggleAutoSlta");
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(hMs.sentMessages.filter((m) => m.type === "EXIT_DETAIL_TO_LIST").length, 0, `${variant.label}: MS-only must HIT Pasti MS on strong inline akred`);
    assert.equal(hMs.soundEvents[0]?.kind, "ms_found", `${variant.label}: plays ms_found`);
    assert.ok(hMs.sentMessages.some((m) => m.type === "SET_DOC_VALID" && /Transkrip/i.test(String(m.buttonText || ""))), `${variant.label}: must auto-set Valid on Transkrip`);

    // Combined TMS + MS mode must HIT Pasti MS (never TMS 4a!)
    const hComb = buildSidepanelHuntHarness({
      initialStorage: { autoMode: "s1", s1TmsHuntEnabled: true, s1TmsHunt1Page: true, s1TmsHuntBiodata: false, s1MsHuntEnabled: true },
      onMessage: async (msg) => {
        if (msg.type === "GET_SSCASN_PAGE_STATE") {
          return { ok: true, state: { pageType: "detail", detailReady: true, applicantKey: "3273011910991302", isS1Detail: true, pageData: makeS1DetailData({ nik: "3273011910991302" }) } };
        }
        if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") {
          const isTr = /Transkrip/i.test(msg.buttonText);
          return { ok: true, base64: isTr ? PDF_1_PAGE_B64 : PDF_2_PAGE_B64, contentType: "application/pdf", sourceUrl: `blob:https://sscasn/${isTr ? "tr" : "sl"}-1302` };
        }
        if (msg.type === "FETCH_DOC_BLOB") return { ok: true, base64: "iVBORw0KGgo=", contentType: "image/png", sourceUrl: msg.url };
        if (msg.type === "EXPAND_KTP_SECTION") return { ok: true, expanded: true };
        if (msg.type === "SET_DOC_VALID") return { ok: true, changed: true };
        if (msg.type === "SELECT_DOC_TMS_REASON") return { ok: true, selected: msg.optionText };
        return { ok: true };
      },
      onFetch: async (url, init) => {
        if (url.endsWith("/pdf-page-count")) return { ok: true, status: 200, json: async () => ({ ok: true, page_count: 1, is_pdf: true }) };
        if (url.endsWith("/analyze")) {
          const dt = init?.body?.get?.("doc_type");
          if (dt === "transkrip") {
            return {
              ok: true,
              json: async () =>
                makeStrictTranskripResp("3273011910991302", {
                  page_count: 1,
                  checks: { akred_present: false, akred_inline_detected: true, ...variant.checks },
                  findings: variant.findings,
                }),
            };
          }
          if (dt === "ktp") return { ok: true, json: async () => makeStrictKtpResp("3273011910991302") };
          if (dt === "surat_lamaran") return { ok: true, json: async () => makeStrictLamaranResp("3273011910991302") };
        }
        return { ok: true, json: async () => ({ ok: true }) };
      },
    });

    await hComb.waitInit();
    await hComb.clickBtn("btnToggleAutoSlta");
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(hComb.sentMessages.filter((m) => m.type === "EXIT_DETAIL_TO_LIST").length, 0, `${variant.label}: combined must HIT Pasti MS`);
    assert.ok(hComb.sentMessages.some((m) => m.type === "SET_DOC_VALID" && /Transkrip/i.test(String(m.buttonText || ""))), `${variant.label}: must set Valid`);
    assert.equal(hComb.soundEvents[0]?.kind, "ms_found", `${variant.label}: plays ms_found`);
    assert.equal(hComb.sentMessages.some((m) => m.type === "SELECT_DOC_TMS_REASON"), false, `${variant.label}: must NOT select TMS 4a`);
  }
});

test("MS-only Stage 3 skip on pre-restart fallback (akred_inline_ms: undefined) with empty/in-progress/course-row inline text", async () => {
  const bogusInlineTexts = [
    "Akreditasi Program Studi : Dalam Proses",
    "Status Akreditasi :",
    "Akreditasi Program Studi :",
    "Status Akreditasi :\nIPK : 3.50",
    "Status Akreditasi :\n1. Hukum Pidana 4 A",
    "Accreditation : Pending",
    "12 Sistem Akreditasi Perguruan Tinggi 2 A",
    "12 Manajemen Akreditasi Rumah Sakit 2 A",
  ];
  for (const inlineText of bogusInlineTexts) {
    let nik = "3273011910991399";
    const h = buildSidepanelHuntHarness({
      initialStorage: { autoMode: "s1", s1TmsHuntEnabled: false, s1MsHuntEnabled: true, autoHighlightDocs: true },
      onMessage: async (msg) => {
        if (msg.type === "GET_SSCASN_PAGE_STATE") {
          if (!nik) return { ok: true, state: { pageType: "list", filterActive: true, s1CardCount: 0, totalS1CardCount: 0 } };
          return { ok: true, state: { pageType: "detail", detailReady: true, applicantKey: nik, isS1Detail: true, pageData: makeS1DetailData({ nik }) } };
        }
        if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") {
          return { ok: true, base64: PDF_1_PAGE_B64, contentType: "application/pdf", sourceUrl: `blob:https://sscasn/tr-${nik}` };
        }
        if (msg.type === "EXIT_DETAIL_TO_LIST") {
          nik = "";
          return { ok: true, method: "close" };
        }
        return { ok: true };
      },
      onFetch: async (url) => {
        if (url.endsWith("/pdf-page-count")) return { ok: true, status: 200, json: async () => ({ ok: true, page_count: 1, is_pdf: true }) };
        if (url.endsWith("/analyze")) {
          return {
            ok: true,
            json: async () =>
              makeStrictTranskripResp("3273011910991399", {
                page_count: 1,
                checks: { akred_present: false, akred_inline_detected: true, akred_inline_ms: undefined, akred_inline_text: inlineText },
                findings: [{ severity: "WARN", title: "Ada Keterangan Akreditasi di Transkrip — Cek Manual (Bukan Mutlak TMS 4a)", tms_id: "4a" }],
              }),
          };
        }
        return { ok: true, json: async () => ({ ok: true }) };
      },
    });

    await h.waitInit();
    await h.clickBtn("btnToggleAutoSlta");
    await new Promise((r) => setTimeout(r, 25));

    const exits = h.sentMessages.filter((m) => m.type === "EXIT_DETAIL_TO_LIST");
    assert.equal(exits.length, 1, `${inlineText}: pre-restart fallback must skip cleanly at Stage 3`);
    assert.equal(exits[0].source, "hunt", `${inlineText}: source:'hunt'`);
    assert.equal(h.sentMessages.filter((m) => m.type === "EXPAND_KTP_SECTION").length, 0, `${inlineText}: must NOT open KTP`);
    assert.equal(h.sentMessages.filter((m) => m.type === "SET_DOC_VALID").length, 0, `${inlineText}: zero mutations`);
    assert.equal(h.soundEvents.length, 0, `${inlineText}: must stay silent`);
  }
});

test("MS-only skip on 1-page plain Transkrip (TMS 4a) auto-skips WITHOUT opening KTP/Lamaran", async () => {
  let nik = "3273011910991401";
  const h = buildSidepanelHuntHarness({
    initialStorage: { autoMode: "s1", s1TmsHuntEnabled: false, s1MsHuntEnabled: true },
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        if (!nik) return { ok: true, state: { pageType: "list", filterActive: true, s1CardCount: 0, totalS1CardCount: 0 } };
        return { ok: true, state: { pageType: "detail", detailReady: true, applicantKey: nik, isS1Detail: true, pageData: makeS1DetailData({ nik }) } };
      }
      if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") return { ok: true, base64: PDF_1_PAGE_B64, contentType: "application/pdf", sourceUrl: `blob:https://sscasn/tr-${nik}` };
      if (msg.type === "EXIT_DETAIL_TO_LIST") { nik = ""; return { ok: true, method: "close" }; }
      return { ok: true };
    },
    onFetch: async (url) => {
      if (url.endsWith("/pdf-page-count")) return { ok: true, status: 200, json: async () => ({ ok: true, page_count: 1, is_pdf: true }) };
      if (url.endsWith("/analyze")) {
        return {
          ok: true,
          json: async () =>
            makeStrictTranskripResp("3273011910991401", {
              page_count: 1,
              checks: { akred_present: false, akred_inline_detected: false },
              findings: [{ severity: "TMS", title: "Bukti Akreditasi PT & Prodi Tidak Terlampir (Hanya 1 Halaman Transkrip)", tms_id: "4a" }],
            }),
        };
      }
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });

  await h.waitInit();
  await h.clickBtn("btnToggleAutoSlta");
  await new Promise((r) => setTimeout(r, 25));

  assert.equal(h.sentMessages.filter((m) => m.type === "EXIT_DETAIL_TO_LIST").length, 1);
  assert.equal(h.sentMessages.filter((m) => m.type === "EXPAND_KTP_SECTION").length, 0);
  assert.equal(h.sentMessages.filter((m) => m.type === "SET_DOC_VALID").length, 0);
  assert.equal(h.soundEvents.length, 0);
});

test("MS-only Stage 4 skip (deferred mutations guard!): KTP mismatch, Lamaran TMS 2g, or strictLamaran WARN skips with ZERO mutations and SILENT", async () => {
  const cases = [
    {
      label: "e-KTP mismatch",
      strictLamaran: false,
      ktpOverride: {
        cross_check: { has_mismatch: true, fields: { nik: { status: "match" }, nama: { status: "mismatch" }, tgl_lahir: { status: "match" } } },
        findings: [{ severity: "WARN", title: "Nama e-KTP Berbeda dengan SSCASN", tms_id: "" }],
      },
      lamaranOverride: {},
    },
    {
      label: "Surat Lamaran TMS 2g",
      strictLamaran: false,
      ktpOverride: {},
      lamaranOverride: {
        checks: { tujuan_status: "tms" },
        surat_lamaran_auth: { eligible_auto_valid: false, meterai: { confidence: "high", kind: "meterai_tempel", colored: true }, signature: { confidence: "high", kind: "ttd_basah", ink_color: "black" }, block_reasons: ["TMS 2g"] },
        findings: [{ severity: "TMS", title: "Tujuan Surat Salah Instansi", tms_id: "2g" }],
      },
    },
    {
      label: "strictLamaran: true with Surat Lamaran WARN",
      strictLamaran: true,
      ktpOverride: {},
      lamaranOverride: {
        surat_lamaran_auth: { eligible_auto_valid: false, meterai: { confidence: "low", kind: "meterai_tempel", colored: true }, signature: { confidence: "high", kind: "ttd_basah", ink_color: "black" }, block_reasons: ["Meterai WARN"] },
        findings: [{ severity: "WARN", title: "Meterai Perlu Cek Visual", tms_id: "" }],
      },
    },
  ];

  for (const c of cases) {
    let nik = "3273011910991501";
    const h = buildSidepanelHuntHarness({
      initialStorage: {
        autoMode: "s1",
        s1TmsHuntEnabled: false,
        s1MsHuntEnabled: true,
        s1MsHuntStrictLamaran: c.strictLamaran,
        autoValidTranskrip: true,
        autoValidSuratLamaran: true,
        autoSelectTmsReason: true,
        autoHighlightDocs: true,
      },
      onMessage: async (msg) => {
        if (msg.type === "GET_SSCASN_PAGE_STATE") {
          if (!nik) return { ok: true, state: { pageType: "list", filterActive: true, s1CardCount: 0, totalS1CardCount: 0 } };
          return { ok: true, state: { pageType: "detail", detailReady: true, applicantKey: nik, isS1Detail: true, pageData: makeS1DetailData({ nik }) } };
        }
        if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") {
          const isTr = /Transkrip/i.test(msg.buttonText);
          return { ok: true, base64: PDF_2_PAGE_B64, contentType: "application/pdf", sourceUrl: `blob:https://sscasn/${isTr ? "tr" : "sl"}-${nik}` };
        }
        if (msg.type === "FETCH_DOC_BLOB") return { ok: true, base64: "iVBORw0KGgo=", contentType: "image/png", sourceUrl: msg.url };
        if (msg.type === "EXPAND_KTP_SECTION") return { ok: true, expanded: true };
        if (msg.type === "EXIT_DETAIL_TO_LIST") { nik = ""; return { ok: true, method: "close" }; }
        return { ok: true };
      },
      onFetch: async (url, init) => {
        if (url.endsWith("/pdf-page-count")) return { ok: true, status: 200, json: async () => ({ ok: true, page_count: 2, is_pdf: true }) };
        if (url.includes("/annotated-pdf/")) return { ok: true, arrayBuffer: async () => new Uint8Array([37, 80, 68, 70]).buffer };
        if (url.endsWith("/analyze")) {
          const dt = init?.body?.get?.("doc_type");
          if (dt === "transkrip") return { ok: true, json: async () => makeStrictTranskripResp("3273011910991501") };
          if (dt === "ktp") return { ok: true, json: async () => makeStrictKtpResp("3273011910991501", c.ktpOverride) };
          if (dt === "surat_lamaran") return { ok: true, json: async () => makeStrictLamaranResp("3273011910991501", c.lamaranOverride) };
        }
        return { ok: true, json: async () => ({ ok: true }) };
      },
    });

    await h.waitInit();
    await h.clickBtn("btnToggleAutoSlta");
    await new Promise((r) => setTimeout(r, 35));

    const exits = h.sentMessages.filter((m) => m.type === "EXIT_DETAIL_TO_LIST");
    assert.equal(exits.length, 1, `${c.label}: must auto-exit`);
    assert.equal(exits[0].source, "hunt");
    for (const forbidden of ["SET_DOC_VALID", "SET_SURAT_LAMARAN_VALID", "SELECT_DOC_TMS_REASON", "APPLY_KTP_HIGHLIGHTS", "APPLY_PDF_HIGHLIGHTS"]) {
      assert.equal(h.sentMessages.filter((m) => m.type === forbidden).length, 0, `${c.label}: must send ZERO ${forbidden} before commitPageActions`);
    }
    assert.equal(h.soundEvents.length, 0, `${c.label}: must stay silent`);
  }
});

test("Combined TMS + MS mode handles all 7 sub-cases accurately", async () => {
  const rulesWithS1Dibahas = JSON.parse(JSON.stringify(RULES));
  rulesWithS1Dibahas.jabatan.find((j) => j.jabatan === "Penelaah Teknis Kebijakan").prodi_dibahas.push("S-1 Kebijakan Publik Dummy");

  const runSubcase = async ({ nik, pageOverrides = {}, pages = 2, trResp = null, lamaranResp = null }) => {
    let curNik = nik;
    let analyzeCalls = 0;
    let pageCountCalls = 0;
    const h = buildSidepanelHuntHarness({
      initialStorage: {
        autoMode: "s1",
        s1TmsHuntEnabled: true,
        s1TmsHuntMissingTranskrip: false,
        s1TmsHunt1Page: true,
        s1TmsHuntBiodata: true,
        s1MsHuntEnabled: true,
      },
      rulesOverride: rulesWithS1Dibahas,
      onMessage: async (msg) => {
        if (msg.type === "GET_SSCASN_PAGE_STATE") {
          if (!curNik) return { ok: true, state: { pageType: "list", filterActive: true, s1CardCount: 0, totalS1CardCount: 0 } };
          return {
            ok: true,
            state: { pageType: "detail", detailReady: true, applicantKey: curNik, isS1Detail: true, pageData: makeS1DetailData({ nik: curNik, ...pageOverrides }) },
          };
        }
        if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") {
          const isTr = /Transkrip/i.test(msg.buttonText);
          return { ok: true, base64: isTr && pages === 1 ? PDF_1_PAGE_B64 : PDF_2_PAGE_B64, contentType: "application/pdf", sourceUrl: `blob:https://sscasn/${isTr ? "tr" : "sl"}-${nik}` };
        }
        if (msg.type === "FETCH_DOC_BLOB") return { ok: true, base64: "iVBORw0KGgo=", contentType: "image/png", sourceUrl: msg.url };
        if (msg.type === "EXIT_DETAIL_TO_LIST") { curNik = ""; return { ok: true, method: "close", nik }; }
        return { ok: true };
      },
      onFetch: async (url, init) => {
        if (url.endsWith("/pdf-page-count")) { pageCountCalls += 1; return { ok: true, status: 200, json: async () => ({ ok: true, page_count: pages, is_pdf: true }) }; }
        if (url.endsWith("/analyze")) {
          analyzeCalls += 1;
          const dt = init?.body?.get?.("doc_type");
          if (dt === "transkrip") return { ok: true, json: async () => trResp || makeStrictTranskripResp(nik, { page_count: pages }) };
          if (dt === "ktp") return { ok: true, json: async () => makeStrictKtpResp(nik) };
          if (dt === "surat_lamaran") return { ok: true, json: async () => lamaranResp || makeStrictLamaranResp(nik) };
        }
        return { ok: true, json: async () => ({ ok: true }) };
      },
    });
    await h.waitInit();
    await h.clickBtn("btnToggleAutoSlta");
    await new Promise((r) => setTimeout(r, 35));
    return {
      exits: h.sentMessages.filter((m) => m.type === "EXIT_DETAIL_TO_LIST").length,
      sounds: h.soundEvents.slice(),
      analyzeCalls,
      pageCountCalls,
      status: h.getEl("autoSltaStatus").textContent,
    };
  };

  // 1) Biodata TMS -> HIT TMS
  const r1 = await runSubcase({ nik: "3273011910991601", pageOverrides: { ipk: "2.30" } });
  assert.equal(r1.exits, 0);
  assert.equal(r1.pageCountCalls, 0);
  assert.equal(r1.sounds[0]?.kind, "tms_found");

  // 2) 1-page plain Transkrip -> HIT TMS
  const r2 = await runSubcase({
    nik: "3273011910991602",
    pages: 1,
    trResp: makeStrictTranskripResp("3273011910991602", {
      page_count: 1,
      checks: { akred_present: false, akred_inline_detected: false },
      findings: [{ severity: "TMS", title: "Bukti Akreditasi Tidak Terlampir (1 hal)", tms_id: "4a" }],
    }),
  });
  assert.equal(r2.exits, 0);
  assert.equal(r2.sounds[0]?.kind, "tms_found");

  // 3) 2-page Transkrip B&W (TMS 3d) -> HIT TMS
  const r3 = await runSubcase({
    nik: "3273011910991603",
    pages: 2,
    trResp: makeStrictTranskripResp("3273011910991603", {
      checks: { transkrip_color: false },
      findings: [{ severity: "TMS", title: "Transkrip Terdeteksi Scan Hitam-Putih / Fotokopi", tms_id: "3d" }],
    }),
  });
  assert.equal(r3.exits, 0);
  assert.equal(r3.sounds[0]?.kind, "tms_found");

  // 4) 2-page Transkrip WARN (akreditasi ragu) -> auto-skip silently!
  const r4 = await runSubcase({
    nik: "3273011910991604",
    pages: 2,
    trResp: makeStrictTranskripResp("3273011910991604", {
      checks: { akred_validity: "expired" },
      findings: [{ severity: "WARN", title: "Akreditasi kedaluwarsa (4b)", tms_id: "4b" }],
    }),
  });
  assert.equal(r4.exits, 1);
  assert.equal(r4.sounds.length, 0);

  // 5) 2-page strict MS -> HIT MS
  const r5 = await runSubcase({ nik: "3273011910991605", pages: 2 });
  assert.equal(r5.exits, 0);
  assert.equal(r5.sounds[0]?.kind, "ms_found");

  // 6) Biodata Kompulir WARN + 1-page plain Transkrip -> still catches HIT TMS (4a)!
  const r6 = await runSubcase({
    nik: "3273011910991606",
    pages: 1,
    pageOverrides: { jabatan: "Penelaah Teknis Kebijakan", prodi: "S-1 Kebijakan Publik Dummy" },
    trResp: makeStrictTranskripResp("3273011910991606", {
      page_count: 1,
      checks: { akred_present: false, akred_inline_detected: false },
      findings: [{ severity: "TMS", title: "Bukti Akreditasi Tidak Terlampir (1 hal)", tms_id: "4a" }],
    }),
  });
  assert.equal(r6.exits, 0);
  assert.equal(r6.sounds[0]?.kind, "tms_found");

  // 7) Biodata Kompulir WARN + 2-page Transkrip -> skips <5ms zero OCR!
  const r7 = await runSubcase({
    nik: "3273011910991607",
    pages: 2,
    pageOverrides: { jabatan: "Penelaah Teknis Kebijakan", prodi: "S-1 Kebijakan Publik Dummy" },
  });
  assert.equal(r7.exits, 1);
  assert.equal(r7.pageCountCalls, 1);
  assert.equal(r7.analyzeCalls, 0, "Kompulir WARN + 2p in combined mode must skip with ZERO OCR");
  assert.equal(r7.sounds.length, 0);
});

test("OCR server offline / HTTP 503 during MS Hunt PAUSES Auto S-1 across Stage 2, 3, and 4 (never silently skips!)", async () => {
  const failureModes = [
    { label: "Stage 2 /pdf-page-count network throw", failAt: "count_throw" },
    { label: "Stage 2 /pdf-page-count HTTP 503", failAt: "count_503" },
    { label: "Stage 3 /analyze network throw", failAt: "tr_throw" },
    { label: "Stage 3 /analyze HTTP 503", failAt: "tr_503" },
    { label: "Stage 4 /analyze Surat Lamaran HTTP 503", failAt: "sl_503" },
  ];

  for (const fm of failureModes) {
    const nik = "3273011910991701";
    const h = buildSidepanelHuntHarness({
      initialStorage: { autoMode: "s1", s1TmsHuntEnabled: false, s1MsHuntEnabled: true },
      onMessage: async (msg) => {
        if (msg.type === "GET_SSCASN_PAGE_STATE") {
          return { ok: true, state: { pageType: "detail", detailReady: true, applicantKey: nik, isS1Detail: true, pageData: makeS1DetailData({ nik }) } };
        }
        if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") {
          const isTr = /Transkrip/i.test(msg.buttonText);
          return { ok: true, base64: PDF_2_PAGE_B64, contentType: "application/pdf", sourceUrl: `blob:https://sscasn/${isTr ? "tr" : "sl"}-${nik}` };
        }
        if (msg.type === "FETCH_DOC_BLOB") return { ok: true, base64: "iVBORw0KGgo=", contentType: "image/png", sourceUrl: msg.url };
        if (msg.type === "EXPAND_KTP_SECTION") return { ok: true, expanded: true };
        return { ok: true };
      },
      onFetch: async (url, init) => {
        if (url.endsWith("/pdf-page-count")) {
          if (fm.failAt === "count_throw") throw new TypeError("Failed to fetch");
          if (fm.failAt === "count_503") return { ok: false, status: 503, json: async () => ({ detail: "Service Unavailable" }) };
          return { ok: true, status: 200, json: async () => ({ ok: true, page_count: 2, is_pdf: true }) };
        }
        if (url.endsWith("/analyze")) {
          const dt = init?.body?.get?.("doc_type");
          if (dt === "transkrip") {
            if (fm.failAt === "tr_throw") throw new TypeError("ECONNREFUSED");
            if (fm.failAt === "tr_503") return { ok: false, status: 503, json: async () => ({ detail: "503" }) };
            return { ok: true, json: async () => makeStrictTranskripResp(nik) };
          }
          if (dt === "ktp") return { ok: true, json: async () => makeStrictKtpResp(nik) };
          if (dt === "surat_lamaran") {
            if (fm.failAt === "sl_503") return { ok: false, status: 503, json: async () => ({ detail: "503" }) };
            return { ok: true, json: async () => makeStrictLamaranResp(nik) };
          }
        }
        return { ok: true, json: async () => ({ ok: true }) };
      },
    });

    await h.waitInit();
    await h.clickBtn("btnToggleAutoSlta");
    await new Promise((r) => setTimeout(r, 35));

    assert.equal(h.getEl("btnToggleAutoSlta").className.includes("btn-auto-off"), true, `${fm.label}: must pause Auto S-1`);
    assert.equal(h.sentMessages.filter((m) => m.type === "EXIT_DETAIL_TO_LIST").length, 0, `${fm.label}: must NEVER skip/exit`);
    assert.equal(h.sentMessages.filter((m) => m.type === "SET_DOC_VALID").length, 0, `${fm.label}: zero mutations`);
    assert.equal(h.soundEvents.length, 0);
  }
});

test("MS Hunt Stop mid-flight during Stage 3 or Stage 4 aborts active fetches immediately with zero exit/mutations/chimes", async () => {
  // Part A: Hung Stage 3 /analyze (2-page Transkrip)
  let stage3Signals = [];
  let stage3Calls = 0;
  const hS3 = buildSidepanelHuntHarness({
    initialStorage: { autoMode: "s1", s1TmsHuntEnabled: false, s1MsHuntEnabled: true },
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        return { ok: true, state: { pageType: "detail", detailReady: true, applicantKey: "3273011910991801", isS1Detail: true, pageData: makeS1DetailData({ nik: "3273011910991801" }) } };
      }
      if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") return { ok: true, base64: PDF_2_PAGE_B64, contentType: "application/pdf", sourceUrl: "blob:https://sscasn/tr1801" };
      return { ok: true };
    },
    onFetch: async (url, init) => {
      if (url.endsWith("/pdf-page-count")) return { ok: true, status: 200, json: async () => ({ ok: true, page_count: 2, is_pdf: true }) };
      if (url.endsWith("/analyze")) {
        stage3Calls += 1;
        stage3Signals.push(init?.signal || null);
        if (stage3Calls === 1) {
          return new Promise((_res, rej) => {
            init?.signal?.addEventListener("abort", () => rej(new Error("AbortError")));
          });
        }
        return { ok: true, json: async () => makeStrictTranskripResp("3273011910991801") };
      }
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });
  await hS3.waitInit();
  await hS3.clickBtn("btnToggleAutoSlta");
  await new Promise((r) => setTimeout(r, 15));
  assert.ok(stage3Signals[0], "Stage 3 /analyze must receive AbortSignal");
  assert.equal(stage3Signals[0].aborted, false);
  await hS3.clickBtn("btnToggleAutoSlta"); // Stop mid Stage 3!
  assert.equal(stage3Signals[0].aborted, true, "Stop must abort Stage 3 /analyze immediately");
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(hS3.sentMessages.filter((m) => m.type === "EXIT_DETAIL_TO_LIST").length, 0);
  assert.equal(hS3.sentMessages.filter((m) => m.type === "SET_DOC_VALID").length, 0);
  assert.equal(hS3.soundEvents.length, 0);

  // Part B: Hung Stage 4 /analyze (Surat Lamaran)
  let slSignal = null;
  const hS4 = buildSidepanelHuntHarness({
    initialStorage: { autoMode: "s1", s1TmsHuntEnabled: false, s1MsHuntEnabled: true },
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        return { ok: true, state: { pageType: "detail", detailReady: true, applicantKey: "3273011910991802", isS1Detail: true, pageData: makeS1DetailData({ nik: "3273011910991802" }) } };
      }
      if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") {
        const isTr = /Transkrip/i.test(msg.buttonText);
        return { ok: true, base64: PDF_2_PAGE_B64, contentType: "application/pdf", sourceUrl: `blob:https://sscasn/${isTr ? "tr" : "sl"}-1802` };
      }
      if (msg.type === "FETCH_DOC_BLOB") return { ok: true, base64: "iVBORw0KGgo=", contentType: "image/png", sourceUrl: msg.url };
      return { ok: true };
    },
    onFetch: async (url, init) => {
      if (url.endsWith("/pdf-page-count")) return { ok: true, status: 200, json: async () => ({ ok: true, page_count: 2, is_pdf: true }) };
      if (url.endsWith("/analyze")) {
        const dt = init?.body?.get?.("doc_type");
        if (dt === "transkrip") return { ok: true, json: async () => makeStrictTranskripResp("3273011910991802") };
        if (dt === "ktp") return { ok: true, json: async () => makeStrictKtpResp("3273011910991802") };
        if (dt === "surat_lamaran") {
          slSignal = init?.signal || null;
          return new Promise((_res, rej) => {
            init?.signal?.addEventListener("abort", () => rej(new Error("AbortError")));
          });
        }
      }
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });
  await hS4.waitInit();
  await hS4.clickBtn("btnToggleAutoSlta");
  await new Promise((r) => setTimeout(r, 25));
  assert.ok(slSignal, "Stage 4 Surat Lamaran /analyze must receive AbortSignal");
  assert.equal(slSignal.aborted, false);
  await hS4.clickBtn("btnToggleAutoSlta"); // Stop mid Stage 4!
  assert.equal(slSignal.aborted, true, "Stop must abort Stage 4 /analyze immediately");
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(hS4.sentMessages.filter((m) => m.type === "EXIT_DETAIL_TO_LIST").length, 0);
  assert.equal(hS4.sentMessages.filter((m) => m.type === "SET_DOC_VALID").length, 0);
  assert.equal(hS4.sentMessages.filter((m) => m.type === "SET_SURAT_LAMARAN_VALID").length, 0);
  assert.equal(hS4.soundEvents.length, 0);
});

test("MS Hunt extra doc button guard (0ms skip) & toggling MS Hunt ON or unchecking strict options clears s1HuntSkipped*", async () => {
  // Part A: Extra doc button (Disabilitas / Akta) skips at 0ms in MS-only
  let nikExtra = "3273011910991901";
  const hExtra = buildSidepanelHuntHarness({
    initialStorage: { autoMode: "s1", s1TmsHuntEnabled: false, s1MsHuntEnabled: true },
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        if (!nikExtra) return { ok: true, state: { pageType: "list", filterActive: true, s1CardCount: 0, totalS1CardCount: 0 } };
        const pd = makeS1DetailData({ nik: nikExtra });
        pd.docs.push({ buttonText: "Surat Keterangan Disabilitas", label: "Surat Keterangan Disabilitas", kind: "pdf", docType: "disabilitas", mode: "modal_button" });
        return { ok: true, state: { pageType: "detail", detailReady: true, applicantKey: nikExtra, isS1Detail: true, pageData: pd } };
      }
      if (msg.type === "EXIT_DETAIL_TO_LIST") { nikExtra = ""; return { ok: true, method: "close" }; }
      return { ok: true };
    },
  });
  await hExtra.waitInit();
  await hExtra.clickBtn("btnToggleAutoSlta");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(hExtra.sentMessages.filter((m) => m.type === "EXIT_DETAIL_TO_LIST").length, 1);
  assert.equal(hExtra.sentMessages.filter((m) => m.type === "OPEN_AND_FETCH_DOC_BUTTON").length, 0, "extra doc must skip at 0ms before PDF fetch");

  // Part B: 2-page card skipped in TMS-only -> turning MS Hunt ON clears s1HuntSkipped* so same card is evaluated for MS -> HIT MS!
  // Then after skipping another card in MS-only, unchecking chkS1MsHuntStrictProdiIpk clears s1HuntSkipped* so it's re-checked!
  const card2p = { nik: "3273011910991902", reg: "3038000000001902" };
  let cur = null;
  let pendingClose = null;
  let lastExcluded = [];
  const hToggle = buildSidepanelHuntHarness({
    initialStorage: { autoMode: "s1", s1TmsHuntEnabled: true, s1TmsHunt1Page: true, s1TmsHuntBiodata: false, s1MsHuntEnabled: false },
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        if (cur) {
          return { ok: true, state: { pageType: "detail", detailReady: true, applicantKey: cur.nik, isS1Detail: true, pageData: makeS1DetailData({ nik: cur.nik, no_register: cur.reg }) } };
        }
        lastExcluded = msg.excludeNiks || [];
        const avail = lastExcluded.includes(card2p.nik) ? [] : [card2p];
        return {
          ok: true,
          state: {
            pageType: "list",
            filterActive: true,
            totalS1CardCount: 1,
            s1CardCount: avail.length,
            topApplicantNik: avail[0]?.nik || "",
            visibleNiks: avail.map((a) => a.nik),
            allVisibleNiks: [card2p.nik],
            pendingDetailClose: pendingClose,
          },
        };
      }
      if (msg.type === "CLEAR_PENDING_DETAIL_CLOSE") { pendingClose = null; return { ok: true }; }
      if (msg.type === "CLICK_TOP_S1_VERIFIKASI") { cur = card2p; return { ok: true, nik: cur.nik, noRegister: cur.reg }; }
      if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") {
        const isTr = /Transkrip/i.test(msg.buttonText);
        return { ok: true, base64: PDF_2_PAGE_B64, contentType: "application/pdf", sourceUrl: `blob:https://sscasn/${isTr ? "tr" : "sl"}-${cur.nik}` };
      }
      if (msg.type === "FETCH_DOC_BLOB") return { ok: true, base64: "iVBORw0KGgo=", contentType: "image/png", sourceUrl: msg.url };
      if (msg.type === "EXIT_DETAIL_TO_LIST") {
        pendingClose = { nik: cur.nik, noRegister: cur.reg, source: "hunt", confirmedExit: true, clickedAt: Date.now() };
        cur = null;
        return { ok: true, method: "close" };
      }
      return { ok: true };
    },
    onFetch: async (url, init) => {
      if (url.endsWith("/pdf-page-count")) return { ok: true, status: 200, json: async () => ({ ok: true, page_count: 2, is_pdf: true }) };
      if (url.endsWith("/analyze")) {
        const dt = init?.body?.get?.("doc_type");
        if (dt === "transkrip") return { ok: true, json: async () => makeStrictTranskripResp(card2p.nik, { checks: { prodi_found: "", prodi_matches_ref: null } }) };
        if (dt === "ktp") return { ok: true, json: async () => makeStrictKtpResp(card2p.nik) };
        if (dt === "surat_lamaran") return { ok: true, json: async () => makeStrictLamaranResp(card2p.nik) };
      }
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });

  await hToggle.waitInit();
  await hToggle.clickBtn("btnToggleAutoSlta"); // opens card2p in TMS-only
  await new Promise((r) => setTimeout(r, 15));
  hToggle.advanceMs(200);
  await hToggle.tick(); // skips 2-page card in TMS-only
  hToggle.advanceMs(200);
  await hToggle.tick(); // back on list: card2p is excluded
  assert.equal(lastExcluded.includes(card2p.nik), true);

  // Turn MS Hunt ON -> must clear s1HuntSkipped* so card2p is re-evaluated!
  hToggle.toggleCheckbox("chkS1MsHunt", true);
  assert.equal(hToggle.getEl("s1MsHuntCounterBadge").classList.contains("hidden"), true);
  hToggle.advanceMs(200);
  await hToggle.tick();
  assert.equal(lastExcluded.includes(card2p.nik), false, "toggling MS Hunt ON must clear skipped set");
  assert.equal(cur?.nik, card2p.nik, "card2p re-opened for MS Hunt");

  // Card2p skips in MS-only because prodi_found="" under strictProdiIpk=true
  hToggle.advanceMs(200);
  await hToggle.tick();
  hToggle.advanceMs(200);
  await hToggle.tick(); // back on list: card2p excluded again
  assert.equal(lastExcluded.includes(card2p.nik), true);

  // Relax strictProdiIpk (uncheck) while MS Hunt is ON -> clears skipped set so card2p can pass!
  hToggle.toggleCheckbox("chkS1MsHuntStrictProdiIpk", false);
  hToggle.advanceMs(200);
  await hToggle.tick();
  assert.equal(lastExcluded.includes(card2p.nik), false, "unchecking strictProdiIpk while MS Hunt ON must clear skipped set");
  assert.equal(cur?.nik, card2p.nik);

  hToggle.advanceMs(200);
  await hToggle.tick(); // Now strictProdiIpk=false -> Stage 3 + Stage 4 PASS -> HIT MS!
  assert.equal(hToggle.soundEvents.at(-1)?.kind, "ms_found");
});

test("S-1 TMS Hunt default (Tanpa Transkrip Nilai ON, 1-page & Biodata OFF): hits 2p & 1p akreditasi-only (TMS 2o), skips normal 2p transkrip & non-2o 1p TMS, and skips /pdf-page-count round-trip", async () => {
  const cases = [
    {
      nik: "3273011910992001",
      pages: 2,
      ipk: "3.50",
      b64: PDF_2_PAGE_B64,
      expected: "skip",
      ocr: {
        ok: true,
        doc_type: "transkrip",
        page_count: 2,
        checks: { transkrip_missing: false, transkrip_color: true, akred_present: true, akred_validity: "valid" },
        findings: [],
      },
    },
    {
      nik: "3273011910992002",
      pages: 1,
      ipk: "3.50",
      b64: PDF_1_PAGE_B64,
      expected: "skip",
      ocr: {
        ok: true,
        doc_type: "transkrip",
        page_count: 1,
        checks: { transkrip_missing: false, transkrip_color: false, akred_present: false },
        findings: [{ severity: "TMS", title: "Transkrip Terdeteksi Scan Hitam-Putih / Fotokopi", tms_id: "3d" }],
      },
    },
    {
      nik: "3273011910992003",
      pages: 2,
      ipk: "2.20", // Biodata TMS must NOT stop when chkS1TmsHuntBiodata is OFF (default)
      b64: PDF_2_PAGE_B64,
      expected: "hit_2o",
      ocr: {
        ok: true,
        doc_type: "transkrip",
        page_count: 2,
        checks: { transkrip_missing: true, akred_present: true, transkrip_pages: [], akreditasi_pages: [0, 1] },
        findings: [{ severity: "TMS", title: "Transkrip Nilai Tidak Terlampir (Hanya Bukti Akreditasi)", tms_id: "2o" }],
      },
    },
    {
      nik: "3273011910992004",
      pages: 1,
      ipk: "3.50",
      b64: PDF_1_PAGE_B64,
      expected: "hit_2o",
      ocr: {
        ok: true,
        doc_type: "transkrip",
        page_count: 1,
        checks: { transkrip_missing: true, akred_present: true, transkrip_pages: [], akreditasi_pages: [0] },
        findings: [{ severity: "TMS", title: "Transkrip Nilai Tidak Terlampir (Hanya Bukti Akreditasi)", tms_id: "2o" }],
      },
    },
  ];

  for (const tc of cases) {
    let curNik = tc.nik;
    let pageCountCalls = 0;
    let analyzeTranskripCalls = 0;
    let exitCount = 0;
    const h = buildSidepanelHuntHarness({
      initialStorage: { autoMode: "s1", s1TmsHuntEnabled: true }, // relies strictly on new defaults!
      onMessage: async (msg) => {
        if (msg.type === "GET_SSCASN_PAGE_STATE") {
          if (!curNik) return { ok: true, state: { pageType: "list", filterActive: true, s1CardCount: 0, totalS1CardCount: 0 } };
          return {
            ok: true,
            state: {
              pageType: "detail",
              detailReady: true,
              applicantKey: curNik,
              isS1Detail: true,
              pageData: makeS1DetailData({ nik: tc.nik, ipk: tc.ipk }),
            },
          };
        }
        if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") {
          return { ok: true, base64: tc.b64, contentType: "application/pdf", sourceUrl: `blob:https://sscasn/${tc.nik}-${msg.buttonText}` };
        }
        if (msg.type === "FETCH_DOC_BLOB") return { ok: true, base64: "iVBORw0KGgo=", contentType: "image/png", sourceUrl: msg.url };
        if (msg.type === "EXIT_DETAIL_TO_LIST") {
          exitCount += 1;
          curNik = "";
          return { ok: true, method: "close", nik: tc.nik };
        }
        return { ok: true };
      },
      onFetch: async (url, init) => {
        if (url.endsWith("/pdf-page-count")) {
          pageCountCalls += 1;
          return { ok: true, status: 200, json: async () => ({ ok: true, page_count: tc.pages, is_pdf: true }) };
        }
        if (url.endsWith("/analyze")) {
          const dt = init?.body?.get?.("doc_type");
          if (dt === "transkrip") {
            analyzeTranskripCalls += 1;
            return { ok: true, json: async () => tc.ocr };
          }
          if (dt === "ktp") return { ok: true, json: async () => makeStrictKtpResp(tc.nik) };
          if (dt === "surat_lamaran") return { ok: true, json: async () => makeStrictLamaranResp(tc.nik) };
        }
        return { ok: true, json: async () => ({ ok: true }) };
      },
    });

    await h.waitInit();
    assert.equal(h.getEl("chkS1TmsHuntMissingTranskrip").checked, true);
    assert.equal(h.getEl("chkS1TmsHunt1Page").checked, false);
    assert.equal(h.getEl("chkS1TmsHuntBiodata").checked, false);

    await h.clickBtn("btnToggleAutoSlta");
    await new Promise((r) => setTimeout(r, 35));

    assert.equal(pageCountCalls, 0, `${tc.nik}: missing-transkrip-only mode should skip /pdf-page-count round-trip`);
    assert.equal(analyzeTranskripCalls, 1, `${tc.nik}: must analyze Transkrip once (reusing OCR on HIT)`);

    if (tc.expected === "skip") {
      assert.equal(exitCount, 1, `${tc.nik}: must auto-exit non-target applicant`);
      assert.equal(h.soundEvents.length, 0, `${tc.nik}: must NOT chime on skip`);
    } else {
      assert.equal(exitCount, 0, `${tc.nik}: must stop on missing-transkrip (akreditasi-only) HIT`);
      assert.equal(h.soundEvents[0]?.kind, "tms_found", `${tc.nik}: must chime tms_found on HIT`);
      assert.match(h.getEl("autoSltaStatus").textContent, /Transkrip Nilai Tidak Terlampir|Hanya Bukti Akreditasi/i);
    }
  }
});

test("S-1 TMS Hunt + MS Hunt combined with default Tanpa Transkrip Nilai ON checks 2p missing-transkrip even when biodata fails MS precheck and ignores non-transkrip KTP/Lamaran TMS", async () => {
  // Case A: Biodata fails MS precheck (Kompulir WARN) + 2-page PDF is akreditasi-only -> MUST HIT TMS 2o!
  let curNik = "3273011910992101";
  let exits = 0;
  const hHit = buildSidepanelHuntHarness({
    initialStorage: {
      autoMode: "s1",
      s1TmsHuntEnabled: true,
      s1MsHuntEnabled: true,
    },
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        if (!curNik) return { ok: true, state: { pageType: "list", filterActive: true, s1CardCount: 0, totalS1CardCount: 0 } };
        return {
          ok: true,
          state: {
            pageType: "detail",
            detailReady: true,
            applicantKey: curNik,
            isS1Detail: true,
            pageData: makeS1DetailData({ nik: curNik, ipk: "3.50", prodi: "S-1 Kebijakan Tidak Dikenal" }),
          },
        };
      }
      if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") {
        return { ok: true, base64: PDF_2_PAGE_B64, contentType: "application/pdf", sourceUrl: `blob:https://sscasn/${curNik}-${msg.buttonText}` };
      }
      if (msg.type === "FETCH_DOC_BLOB") return { ok: true, base64: "iVBORw0KGgo=", contentType: "image/png", sourceUrl: msg.url };
      if (msg.type === "EXIT_DETAIL_TO_LIST") { exits += 1; curNik = ""; return { ok: true, method: "close" }; }
      return { ok: true };
    },
    onFetch: async (url, init) => {
      if (url.endsWith("/pdf-page-count")) return { ok: true, status: 200, json: async () => ({ ok: true, page_count: 2, is_pdf: true }) };
      if (url.endsWith("/analyze")) {
        const dt = init?.body?.get?.("doc_type");
        if (dt === "transkrip") {
          return {
            ok: true,
            json: async () => ({
              ok: true,
              doc_type: "transkrip",
              page_count: 2,
              checks: { transkrip_missing: true, akred_present: true, transkrip_pages: [], akreditasi_pages: [0, 1] },
              findings: [{ severity: "TMS", title: "Transkrip Nilai Tidak Terlampir (Hanya Bukti Akreditasi)", tms_id: "2o" }],
            }),
          };
        }
        if (dt === "ktp") return { ok: true, json: async () => makeStrictKtpResp(curNik) };
        if (dt === "surat_lamaran") return { ok: true, json: async () => makeStrictLamaranResp(curNik) };
      }
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });
  await hHit.waitInit();
  await hHit.clickBtn("btnToggleAutoSlta");
  await new Promise((r) => setTimeout(r, 35));
  assert.equal(exits, 0, "must NOT skip 2p akreditasi-only applicant even when biodata failed MS precheck");
  assert.equal(hHit.soundEvents[0]?.kind, "tms_found");

  // Case B: Transkrip passes strict MS, but Surat Lamaran has TMS -> with ONLY wantMissingTranskrip ON, must skip silently!
  let curNikB = "3273011910992102";
  let exitsB = 0;
  const hSkip = buildSidepanelHuntHarness({
    initialStorage: {
      autoMode: "s1",
      s1TmsHuntEnabled: true,
      s1MsHuntEnabled: true,
    },
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        if (!curNikB) return { ok: true, state: { pageType: "list", filterActive: true, s1CardCount: 0, totalS1CardCount: 0 } };
        return {
          ok: true,
          state: {
            pageType: "detail",
            detailReady: true,
            applicantKey: curNikB,
            isS1Detail: true,
            pageData: makeS1DetailData({ nik: curNikB, ipk: "3.50" }),
          },
        };
      }
      if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") {
        return { ok: true, base64: PDF_2_PAGE_B64, contentType: "application/pdf", sourceUrl: `blob:https://sscasn/${curNikB}-${msg.buttonText}` };
      }
      if (msg.type === "FETCH_DOC_BLOB") return { ok: true, base64: "iVBORw0KGgo=", contentType: "image/png", sourceUrl: msg.url };
      if (msg.type === "EXIT_DETAIL_TO_LIST") { exitsB += 1; curNikB = ""; return { ok: true, method: "close" }; }
      return { ok: true };
    },
    onFetch: async (url, init) => {
      if (url.endsWith("/pdf-page-count")) return { ok: true, status: 200, json: async () => ({ ok: true, page_count: 2, is_pdf: true }) };
      if (url.endsWith("/analyze")) {
        const dt = init?.body?.get?.("doc_type");
        if (dt === "transkrip") return { ok: true, json: async () => makeStrictTranskripResp(curNikB, { page_count: 2 }) };
        if (dt === "ktp") return { ok: true, json: async () => makeStrictKtpResp(curNikB) };
        if (dt === "surat_lamaran") {
          return {
            ok: true,
            json: async () =>
              makeStrictLamaranResp(curNikB, {
                findings: [{ severity: "TMS", title: "Surat Lamaran Tidak Sesuai Format", tms_id: "5a" }],
              }),
          };
        }
      }
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });
  await hSkip.waitInit();
  await hSkip.clickBtn("btnToggleAutoSlta");
  await new Promise((r) => setTimeout(r, 35));
  assert.equal(exitsB, 1, "must skip non-transkrip Lamaran TMS when only Tanpa Transkrip Nilai is enabled");
  assert.equal(hSkip.soundEvents.length, 0);
});

test("S-1 TMS Hunt fallback_full: when initial Transkrip probe fails transiently, successful full scan auto-unlocks non-target 3p Transkrip (no freeze) and still stops on TMS 2o", async () => {
  // Case A: probe /analyze fails once (e.g. abort/timeout), fallback_full succeeds with 3p real Transkrip -> MUST auto-unlock (EXIT_DETAIL_TO_LIST) with zero mutations!
  let curNikA = "3273011910992201";
  let trCallsA = 0;
  let exitsA = 0;
  const hA = buildSidepanelHuntHarness({
    initialStorage: {
      autoMode: "s1",
      s1TmsHuntEnabled: true,
      s1TmsHuntMissingTranskrip: true,
      s1TmsHunt1Page: false,
      s1TmsHuntBiodata: true,
    },
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        if (!curNikA) return { ok: true, state: { pageType: "list", filterActive: true, s1CardCount: 0, totalS1CardCount: 0 } };
        return {
          ok: true,
          state: {
            pageType: "detail",
            detailReady: true,
            applicantKey: curNikA,
            isS1Detail: true,
            pageData: makeS1DetailData({ nik: curNikA, ipk: "2.75" }),
          },
        };
      }
      if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") {
        return { ok: true, base64: PDF_2_PAGE_B64, contentType: "application/pdf", sourceUrl: `blob:https://sscasn/${curNikA}-${msg.buttonText}` };
      }
      if (msg.type === "FETCH_DOC_BLOB") return { ok: true, base64: "iVBORw0KGgo=", contentType: "image/png", sourceUrl: msg.url };
      if (msg.type === "EXIT_DETAIL_TO_LIST") { exitsA += 1; curNikA = ""; return { ok: true, method: "unlock", nik: "3273011910992201" }; }
      return { ok: true };
    },
    onFetch: async (url, init) => {
      if (url.endsWith("/analyze")) {
        const dt = init?.body?.get?.("doc_type");
        if (dt === "transkrip") {
          trCallsA += 1;
          if (trCallsA === 1) {
            throw new Error("This operation was aborted");
          }
          return {
            ok: true,
            json: async () => ({
              ok: true,
              doc_type: "transkrip",
              page_count: 3,
              checks: { transkrip_missing: false, transkrip_color: true, akred_present: true, akred_validity: "valid" },
              findings: [{ severity: "WARN", title: "IPK Tidak Terbaca Otomatis pada Transkrip" }],
            }),
          };
        }
        if (dt === "ktp") return { ok: true, json: async () => makeStrictKtpResp(curNikA) };
        if (dt === "surat_lamaran") return { ok: true, json: async () => makeStrictLamaranResp(curNikA) };
      }
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });
  await hA.waitInit();
  await hA.clickBtn("btnToggleAutoSlta");
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(exitsA, 1, "fallback_full confirming 3p Transkrip is present MUST auto-unlock via Buka Kunci Verifikasi");
  assert.equal(hA.soundEvents.length, 0, "must stay silent when skipping non-target after fallback_full");
  assert.equal(hA.sentMessages.some((m) => m.type === "SET_DOC_VALID_STATUS"), false, "must NOT mutate SSCASN page when skipping");

  // Case B: probe /analyze fails once, fallback_full succeeds with akreditasi-only (TMS 2o) -> MUST HIT & chime tms_found!
  let curNikB = "3273011910992202";
  let trCallsB = 0;
  let exitsB2 = 0;
  const hB = buildSidepanelHuntHarness({
    initialStorage: {
      autoMode: "s1",
      s1TmsHuntEnabled: true,
      s1TmsHuntMissingTranskrip: true,
      s1TmsHunt1Page: false,
      s1TmsHuntBiodata: true,
    },
    onMessage: async (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") {
        if (!curNikB) return { ok: true, state: { pageType: "list", filterActive: true, s1CardCount: 0, totalS1CardCount: 0 } };
        return {
          ok: true,
          state: {
            pageType: "detail",
            detailReady: true,
            applicantKey: curNikB,
            isS1Detail: true,
            pageData: makeS1DetailData({ nik: curNikB, ipk: "3.50" }),
          },
        };
      }
      if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") {
        return { ok: true, base64: PDF_2_PAGE_B64, contentType: "application/pdf", sourceUrl: `blob:https://sscasn/${curNikB}-${msg.buttonText}` };
      }
      if (msg.type === "FETCH_DOC_BLOB") return { ok: true, base64: "iVBORw0KGgo=", contentType: "image/png", sourceUrl: msg.url };
      if (msg.type === "EXIT_DETAIL_TO_LIST") { exitsB2 += 1; curNikB = ""; return { ok: true, method: "unlock", nik: curNikB }; }
      return { ok: true };
    },
    onFetch: async (url, init) => {
      if (url.endsWith("/analyze")) {
        const dt = init?.body?.get?.("doc_type");
        if (dt === "transkrip") {
          trCallsB += 1;
          if (trCallsB === 1) {
            throw new Error("This operation was aborted");
          }
          return {
            ok: true,
            json: async () => ({
              ok: true,
              doc_type: "transkrip",
              page_count: 2,
              checks: { transkrip_missing: true, akred_present: true, transkrip_pages: [], akreditasi_pages: [0, 1] },
              findings: [{ severity: "TMS", title: "Transkrip Nilai Tidak Terlampir (Hanya Bukti Akreditasi)", tms_id: "2o" }],
            }),
          };
        }
        if (dt === "ktp") return { ok: true, json: async () => makeStrictKtpResp(curNikB) };
        if (dt === "surat_lamaran") return { ok: true, json: async () => makeStrictLamaranResp(curNikB) };
      }
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });
  await hB.waitInit();
  await hB.clickBtn("btnToggleAutoSlta");
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(exitsB2, 0, "fallback_full finding TMS 2o MUST stop (not unlock)");
  assert.equal(hB.soundEvents[0]?.kind, "tms_found");
  assert.match(hB.getEl("autoSltaStatus").textContent, /TARGET TMS DITEMUKAN.*Hanya Bukti Akreditasi/i);
});

test("S-1 TMS Hunt Lamaran-only: hits TTD missing (2h), blue/non-black ink (2i), missing meterai (2j), format/point TMS (2e) WITHOUT touching Transkrip, and skips clean Lamaran", async () => {
  const cases = [
    {
      nik: "3273011910993001",
      name: "clean_skip",
      expected: "skip",
      slOcr: makeStrictLamaranResp("3273011910993001"),
    },
    {
      nik: "3273011910993002",
      name: "missing_ttd_2h",
      expected: "hit",
      matchText: /Tanda Tangan Pelamar Tidak Terdeteksi/i,
      slOcr: makeStrictLamaranResp("3273011910993002", {
        findings: [{ severity: "WARN", title: "Tanda Tangan Pelamar Tidak Terdeteksi / Kurang Jelas", tms_id: "2h" }],
      }),
    },
    {
      nik: "3273011910993003",
      name: "blue_ink_2i",
      expected: "hit",
      matchText: /Tinta Biru/i,
      slOcr: makeStrictLamaranResp("3273011910993003", {
        surat_lamaran_auth: { signature: { detected: true, kind: "ttd_basah", ink_color: "non_black", is_blue_ink: true, blue_ink_ratio: 0.72, confidence: "low" } },
        findings: [{ severity: "WARN", title: "Indikasi Tanda Tangan Bukan Tinta Hitam", tms_id: "2i" }],
      }),
    },
    {
      nik: "3273011910993006",
      name: "gray_non_blue_2i_skip",
      expected: "skip",
      slOcr: makeStrictLamaranResp("3273011910993006", {
        surat_lamaran_auth: { signature: { detected: true, kind: "ttd_basah", ink_color: "non_black", is_blue_ink: false, blue_ink_ratio: 0.02, confidence: "low" } },
        findings: [{ severity: "WARN", title: "Indikasi Tanda Tangan Bukan Tinta Hitam", tms_id: "2i" }],
      }),
    },
    {
      nik: "3273011910993004",
      name: "missing_meterai_2j",
      expected: "hit",
      matchText: /Meterai/i,
      slOcr: makeStrictLamaranResp("3273011910993004", {
        findings: [{ severity: "WARN", title: "Meterai / e-Meterai Belum Terkonfirmasi Akurat", tms_id: "2j" }],
      }),
    },
    {
      nik: "3273011910993005",
      name: "points_tms_2e",
      expected: "hit",
      matchText: /Poin Surat Pernyataan/i,
      slOcr: makeStrictLamaranResp("3273011910993005", {
        findings: [{ severity: "TMS", title: "Poin Surat Pernyataan Tidak Lengkap (TMS 2e)", tms_id: "2e" }],
      }),
    },
  ];

  for (const tc of cases) {
    let curNik = tc.nik;
    let trAnalyzeCalls = 0;
    let slAnalyzeCalls = 0;
    let trOpenCalls = 0;
    let exits = 0;
    const h = buildSidepanelHuntHarness({
      initialStorage: {
        autoMode: "s1",
        s1TmsHuntEnabled: true,
        s1TmsHuntMissingTranskrip: false,
        s1TmsHunt1Page: false,
        s1TmsHuntBiodata: false,
        s1TmsHuntLamaran: true,
      },
      onMessage: async (msg) => {
        if (msg.type === "GET_SSCASN_PAGE_STATE") {
          if (!curNik) return { ok: true, state: { pageType: "list", filterActive: true, s1CardCount: 0, totalS1CardCount: 0 } };
          return {
            ok: true,
            state: {
              pageType: "detail",
              detailReady: true,
              applicantKey: curNik,
              isS1Detail: true,
              pageData: makeS1DetailData({ nik: tc.nik }),
            },
          };
        }
        if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") {
          if (/Transkrip/i.test(msg.buttonText)) trOpenCalls += 1;
          return {
            ok: true,
            base64: PDF_2_PAGE_B64,
            contentType: "application/pdf",
            sourceUrl: `blob:https://sscasn/${tc.nik}-${msg.buttonText}`,
          };
        }
        if (msg.type === "FETCH_DOC_BLOB") return { ok: true, base64: "iVBORw0KGgo=", contentType: "image/png", sourceUrl: msg.url };
        if (msg.type === "EXIT_DETAIL_TO_LIST") {
          exits += 1;
          curNik = "";
          return { ok: true, method: "unlock", nik: tc.nik };
        }
        return { ok: true };
      },
      onFetch: async (url, init) => {
        if (url.endsWith("/analyze")) {
          const dt = init?.body?.get?.("doc_type");
          if (dt === "transkrip") {
            trAnalyzeCalls += 1;
            return { ok: true, json: async () => makeStrictTranskripResp(tc.nik, { page_count: 2 }) };
          }
          if (dt === "surat_lamaran") {
            slAnalyzeCalls += 1;
            return { ok: true, json: async () => tc.slOcr };
          }
          if (dt === "ktp") return { ok: true, json: async () => makeStrictKtpResp(tc.nik) };
        }
        return { ok: true, json: async () => ({ ok: true }) };
      },
    });
    await h.waitInit();
    await h.clickBtn("btnToggleAutoSlta");
    await new Promise((r) => setTimeout(r, 40));

    assert.equal(slAnalyzeCalls, 1, `${tc.name}: must analyze Surat Lamaran exactly once (reusing OCR on HIT)`);
    if (tc.expected === "skip") {
      assert.equal(trOpenCalls, 0, `${tc.name}: Lamaran-only skip must NOT open Transkrip`);
      assert.equal(trAnalyzeCalls, 0, `${tc.name}: Lamaran-only skip must NOT OCR Transkrip`);
      assert.equal(exits, 1, `${tc.name}: clean Lamaran must auto-unlock`);
      assert.equal(h.soundEvents.length, 0, `${tc.name}: clean Lamaran skip must stay silent`);
    } else {
      assert.equal(exits, 0, `${tc.name}: must stop on Lamaran TMS HIT`);
      assert.equal(h.soundEvents[0]?.kind, "tms_found", `${tc.name}: must chime tms_found`);
      assert.match(h.getEl("autoSltaStatus").textContent, tc.matchText);
    }
  }
});

test("S-1 TMS Hunt combined Missing Transkrip + Lamaran: hits 2o early without opening Lamaran, hits blue-ink Lamaran after clean 2p Transkrip reusing both OCRs, and skips when both clean", async () => {
  const runCase = async ({ nik, trOcr, slOcr }) => {
    let curNik = nik;
    let trAnalyze = 0;
    let slAnalyze = 0;
    let exits = 0;
    const h = buildSidepanelHuntHarness({
      initialStorage: {
        autoMode: "s1",
        s1TmsHuntEnabled: true,
        s1TmsHuntMissingTranskrip: true,
        s1TmsHunt1Page: false,
        s1TmsHuntBiodata: false,
        s1TmsHuntLamaran: true,
      },
      onMessage: async (msg) => {
        if (msg.type === "GET_SSCASN_PAGE_STATE") {
          if (!curNik) return { ok: true, state: { pageType: "list", filterActive: true, s1CardCount: 0, totalS1CardCount: 0 } };
          return {
            ok: true,
            state: {
              pageType: "detail",
              detailReady: true,
              applicantKey: curNik,
              isS1Detail: true,
              pageData: makeS1DetailData({ nik }),
            },
          };
        }
        if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") {
          return { ok: true, base64: PDF_2_PAGE_B64, contentType: "application/pdf", sourceUrl: `blob:https://sscasn/${nik}-${msg.buttonText}` };
        }
        if (msg.type === "FETCH_DOC_BLOB") return { ok: true, base64: "iVBORw0KGgo=", contentType: "image/png", sourceUrl: msg.url };
        if (msg.type === "EXIT_DETAIL_TO_LIST") { exits += 1; curNik = ""; return { ok: true, method: "unlock", nik }; }
        return { ok: true };
      },
      onFetch: async (url, init) => {
        if (url.endsWith("/analyze")) {
          const dt = init?.body?.get?.("doc_type");
          if (dt === "transkrip") { trAnalyze += 1; return { ok: true, json: async () => trOcr }; }
          if (dt === "surat_lamaran") { slAnalyze += 1; return { ok: true, json: async () => slOcr }; }
          if (dt === "ktp") return { ok: true, json: async () => makeStrictKtpResp(nik) };
        }
        return { ok: true, json: async () => ({ ok: true }) };
      },
    });
    await h.waitInit();
    await h.clickBtn("btnToggleAutoSlta");
    await new Promise((r) => setTimeout(r, 40));
    return { trAnalyze, slAnalyze, exits, sounds: h.soundEvents.slice(), status: h.getEl("autoSltaStatus").textContent };
  };

  // 1) Transkrip missing (2o) -> HIT Transkrip directly without double OCR
  const r2o = await runCase({
    nik: "3273011910993101",
    trOcr: {
      ok: true,
      doc_type: "transkrip",
      page_count: 2,
      checks: { transkrip_missing: true, akred_present: true, transkrip_pages: [], akreditasi_pages: [0, 1] },
      findings: [{ severity: "TMS", title: "Transkrip Nilai Tidak Terlampir (Hanya Bukti Akreditasi)", tms_id: "2o" }],
    },
    slOcr: makeStrictLamaranResp("3273011910993101"),
  });
  assert.equal(r2o.exits, 0);
  assert.equal(r2o.trAnalyze, 1);
  assert.equal(r2o.sounds[0]?.kind, "tms_found");
  assert.match(r2o.status, /Hanya Bukti Akreditasi/i);

  // 2) Clean 2p Transkrip + blue-ink Lamaran -> HIT Lamaran, reusing BOTH OCRs (1 each!)
  const rBlue = await runCase({
    nik: "3273011910993102",
    trOcr: makeStrictTranskripResp("3273011910993102", { page_count: 2 }),
    slOcr: makeStrictLamaranResp("3273011910993102", {
      surat_lamaran_auth: { signature: { detected: true, kind: "ttd_basah", ink_color: "non_black", is_blue_ink: true, blue_ink_ratio: 0.65, confidence: "low" } },
      findings: [{ severity: "WARN", title: "Indikasi Tanda Tangan Bukan Tinta Hitam", tms_id: "2i" }],
    }),
  });
  assert.equal(rBlue.exits, 0);
  assert.equal(rBlue.trAnalyze, 1);
  assert.equal(rBlue.slAnalyze, 1);
  assert.equal(rBlue.sounds[0]?.kind, "tms_found");
  assert.match(rBlue.status, /Tinta Biru/i);

  // 3) Both clean -> auto-unlock silently
  const rClean = await runCase({
    nik: "3273011910993103",
    trOcr: makeStrictTranskripResp("3273011910993103", { page_count: 2 }),
    slOcr: makeStrictLamaranResp("3273011910993103"),
  });
  assert.equal(rClean.exits, 1);
  assert.equal(rClean.sounds.length, 0);
});
