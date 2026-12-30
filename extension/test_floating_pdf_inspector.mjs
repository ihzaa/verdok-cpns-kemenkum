import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const contentCode = fs.readFileSync(path.join(__dirname, "content.js"), "utf8");
const RULES = JSON.parse(fs.readFileSync(path.join(__dirname, "rules_2026.json"), "utf8"));

class StubElement {
  constructor(tagName, attrs = {}) {
    this.tagName = tagName.toUpperCase();
    this.nodeType = 1;
    this.attrs = {};
    for (const [k, v] of Object.entries(attrs)) {
      if (["innerText", "textContent", "className", "value", "disabled"].includes(k)) continue;
      this.attrs[k] = String(v);
    }
    this.children = [];
    this.parentElement = null;
    this.innerText = attrs.innerText || "";
    this.textContent = attrs.textContent || attrs.innerText || "";
    this.value = attrs.value || "";
    this.disabled = Boolean(attrs.disabled);
    this.offsetParent = {};
    this.dataset = {};
    this.style = {};
    this.listeners = {};
    this._rect = { left: 820, top: 78, width: 368, height: 420, right: 1188, bottom: 498 };
    this.classList = {
      _set: new Set((attrs.className || "").split(/\s+/).filter(Boolean)),
      contains(c) {
        return this._set.has(c);
      },
      add(...cs) {
        cs.forEach((c) => c && this._set.add(c));
      },
      remove(...cs) {
        cs.forEach((c) => c && this._set.delete(c));
      },
    };
  }

  get id() {
    return this.attrs.id || "";
  }
  set id(v) {
    this.attrs.id = String(v);
  }
  get className() {
    return Array.from(this.classList._set).join(" ");
  }
  set className(v) {
    this.classList._set = new Set(String(v || "").split(/\s+/).filter(Boolean));
  }
  get innerHTML() {
    return "";
  }
  set innerHTML(v) {
    if (v === "") this.children = [];
  }

  setAttribute(k, v) {
    this.attrs[k] = String(v);
  }
  getAttribute(k) {
    return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null;
  }
  appendChild(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  remove() {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
    this.parentElement = null;
  }
  addEventListener(type, fn) {
    if (!this.listeners[type]) this.listeners[type] = [];
    this.listeners[type].push(fn);
  }
  dispatchEvent(ev) {
    const fns = this.listeners[ev?.type] || [];
    for (const fn of fns) fn(ev);
    return true;
  }
  click() {
    this.dispatchEvent({ type: "click", target: this, preventDefault() {}, stopPropagation() {} });
  }
  getBoundingClientRect() {
    return { ...this._rect };
  }
  closest(selector) {
    let cur = this;
    while (cur) {
      if (selector === "button" && cur.tagName === "BUTTON") return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  querySelectorAll(selector) {
    const results = [];
    const walk = (node) => {
      for (const ch of node.children || []) {
        if (matchesSimpleSelector(ch, selector)) results.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return results;
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
}

function matchesSimpleSelector(el, selector) {
  const parts = selector.split(",").map((s) => s.trim());
  return parts.some((sel) => {
    if (sel.startsWith("#")) return el.id === sel.slice(1);
    if (sel.startsWith(".")) return el.classList.contains(sel.slice(1));
    const attrMatch = sel.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
    if (attrMatch) {
      const val = el.getAttribute(attrMatch[1]);
      return attrMatch[2] === undefined ? val !== null : val === attrMatch[2];
    }
    return el.tagName === sel.toUpperCase();
  });
}

function createHarness(url = "https://operator-sscasn.bkn.go.id/portal/verification/verifikator/abc/detail") {
  const head = new StubElement("head");
  const body = new StubElement("body");
  const textarea = new StubElement("textarea", { value: "" });
  body.appendChild(textarea);

  let copiedText = "";
  const localStorageMap = new Map();
  const winListeners = {};
  let messageHandler = null;

  const document = {
    head,
    body,
    createElement: (tag) => new StubElement(tag),
    getElementById: (id) => body.querySelector(`#${id}`) || head.querySelector(`#${id}`),
    querySelector: (sel) => body.querySelector(sel),
    querySelectorAll: (sel) => body.querySelectorAll(sel),
  };

  class FakeEvent {
    constructor(type, opts = {}) {
      this.type = type;
      this.bubbles = Boolean(opts.bubbles);
    }
  }

  const windowObj = {
    location: { href: url },
    innerWidth: 1366,
    innerHeight: 768,
    HTMLTextAreaElement: { prototype: {} },
    localStorage: {
      getItem: (k) => (localStorageMap.has(k) ? localStorageMap.get(k) : null),
      setItem: (k, v) => localStorageMap.set(k, String(v)),
    },
    addEventListener: (type, fn) => {
      if (!winListeners[type]) winListeners[type] = [];
      winListeners[type].push(fn);
    },
    removeEventListener: (type, fn) => {
      if (!winListeners[type]) return;
      winListeners[type] = winListeners[type].filter((f) => f !== fn);
    },
  };

  const sandbox = {
    window: windowObj,
    document,
    navigator: {
      clipboard: {
        writeText: async (txt) => {
          copiedText = txt;
        },
      },
    },
    Event: FakeEvent,
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    URL: { createObjectURL: () => "blob:mock", revokeObjectURL: () => {} },
    chrome: {
      runtime: {
        onMessage: {
          addListener: (fn) => {
            messageHandler = fn;
          },
        },
        sendMessage: () => {},
      },
      storage: { local: { get: () => {}, set: () => {}, remove: () => {} } },
    },
    console,
  };

  vm.runInNewContext(contentCode, sandbox);

  const sendMessage = (msg) =>
    new Promise((resolve) => {
      messageHandler(msg, {}, (resp) => resolve(resp));
    });

  return {
    window: windowObj,
    document,
    body,
    textarea,
    sendMessage,
    getCopiedText: () => copiedText,
    localStorageMap,
    winListeners,
    chrome: sandbox.chrome,
  };
}

test("Floating inspector renders TMS -> WARN -> OK with OK collapsed by default and merges biodata into transkrip", async () => {
  const h = createHarness();
  const resp = await h.sendMessage({
    type: "UPDATE_FLOATING_INSPECTOR",
    applicantKey: "3201010101950001",
    jenjang: "SLTA",
    formasi: "Umum",
    mode: "replace",
    biodataFindings: [
      { severity: "TMS", title: "USIA TMS SLTA", detail: "Usia > 28 thn", tms_id: "3q" },
    ],
    docs: {
      transkrip: {
        docType: "transkrip_slta",
        findings: [
          { severity: "WARN", title: "Stempel samar", detail: "Periksa visual stempel" },
          { severity: "MS", title: "Scan Berwarna Terdeteksi", detail: "Berwarna asli" },
        ],
      },
      surat_lamaran: {
        docType: "surat_lamaran",
        findings: [
          { severity: "MS", title: "11 Butir Lengkap", detail: "Sesuai format" },
        ],
      },
    },
    tmsTemplates: RULES.tms_templates,
  });

  assert.equal(resp.ok, true);
  assert.equal(resp.activeDocKind, "transkrip");

  const card = h.document.getElementById("verdok-pdf-inspector");
  assert.ok(card, "Floating inspector card should be mounted");

  const groups = card.querySelectorAll("[data-verdok-fi-group]");
  assert.deepEqual(
    groups.map((g) => g.getAttribute("data-verdok-fi-group")),
    ["TMS", "WARN", "OK"]
  );
  assert.equal(groups[0].classList.contains("is-collapsed"), false, "TMS should be expanded by default");
  assert.equal(groups[1].classList.contains("is-collapsed"), false, "WARN should be expanded by default");
  assert.equal(groups[2].classList.contains("is-collapsed"), true, "OK/MS should be collapsed by default");

  // Toggle OK group open
  groups[2].querySelector(".verdok-fi-group-head").click();
  const updatedGroups = h.document.getElementById("verdok-pdf-inspector").querySelectorAll("[data-verdok-fi-group]");
  assert.equal(updatedGroups[2].classList.contains("is-collapsed"), false, "OK/MS should expand on click");
});

test("TMS finding Copy & Append buttons resolve template text and append with newline to textarea", async () => {
  const h = createHarness();
  await h.sendMessage({
    type: "UPDATE_FLOATING_INSPECTOR",
    applicantKey: "3201010101950002",
    jenjang: "SLTA",
    formasi: "Umum",
    mode: "replace",
    biodataFindings: [
      { severity: "TMS", title: "USIA TMS SLTA", detail: "Usia > 28 thn", tms_id: "3q" },
    ],
    docs: {
      transkrip: {
        docType: "transkrip_slta",
        findings: [
          { severity: "TMS", title: "Mengunggah SKHU/SKHUN", detail: "Bukan Daftar Nilai", tms_id: "3o" },
        ],
      },
    },
    tmsTemplates: RULES.tms_templates,
  });

  const tpl3q = RULES.tms_templates.find((t) => t.id === "3q").alasan;
  const tpl3o = RULES.tms_templates.find((t) => t.id === "3o").alasan;

  const card = h.document.getElementById("verdok-pdf-inspector");
  const copyBtns = card.querySelectorAll('[data-verdok-fi-tms-action="copy"]');
  const appendBtns = card.querySelectorAll('[data-verdok-fi-tms-action="append"]');
  assert.equal(copyBtns.length, 2);
  assert.equal(appendBtns.length, 2);

  copyBtns[0].click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(h.getCopiedText(), tpl3q);

  appendBtns[0].click();
  assert.equal(h.textarea.value, tpl3q);

  appendBtns[1].click();
  assert.equal(h.textarea.value, `${tpl3q}\n${tpl3o}`);
});

test("Template TMS tab filters contextually by active PDF doc, searches, and appends with newline", async () => {
  const h = createHarness();
  await h.sendMessage({
    type: "UPDATE_FLOATING_INSPECTOR",
    applicantKey: "3201010101950003",
    jenjang: "SLTA",
    formasi: "Umum",
    mode: "replace",
    docs: {
      transkrip: { docType: "transkrip_slta", findings: [{ severity: "MS", title: "OK" }] },
      surat_lamaran: { docType: "surat_lamaran", findings: [{ severity: "MS", title: "OK" }] },
    },
    tmsTemplates: RULES.tms_templates,
  });

  // Switch to Template tab on Transkrip
  const card = h.document.getElementById("verdok-pdf-inspector");
  card.querySelector('[data-verdok-fi-tab="template"]').click();
  const trCards = h.document.getElementById("verdok-pdf-inspector").querySelectorAll("[data-verdok-fi-tpl-id]");
  assert.ok(trCards.length > 0);
  const groupById = new Map(RULES.tms_templates.map((t) => [t.id, String(t.group)]));
  assert.ok(
    trCards.every((el) => groupById.get(el.getAttribute("data-verdok-fi-tpl-id")) === "3"),
    "Transkrip SLTA should only show group 3 templates"
  );

  // Switch active doc to Surat Lamaran
  h.document.getElementById("verdok-pdf-inspector").querySelector('[data-verdok-fi-doc="surat_lamaran"]').click();
  const slCards = h.document.getElementById("verdok-pdf-inspector").querySelectorAll("[data-verdok-fi-tpl-id]");
  assert.ok(slCards.length > 0);
  assert.ok(
    slCards.every((el) => el.getAttribute("data-verdok-fi-tpl-id").startsWith("2")),
    "Surat Lamaran should only show group 2 templates"
  );

  // Pre-fill textarea and click first Surat Lamaran template -> must prepend newline
  h.textarea.value = "Alasan sebelumnya";
  const firstId = slCards[0].getAttribute("data-verdok-fi-tpl-id");
  const expectedAlasan = RULES.tms_templates.find((t) => t.id === firstId).alasan;
  slCards[0].click();
  assert.equal(h.textarea.value, `Alasan sebelumnya\n${expectedAlasan}`);
});

test("WARN finding Copy & Append buttons resolve template text (or title/detail fallback) and append to textarea", async () => {
  const h = createHarness();
  await h.sendMessage({
    type: "UPDATE_FLOATING_INSPECTOR",
    applicantKey: "3201010101950004",
    jenjang: "SLTA",
    formasi: "Umum",
    mode: "replace",
    docs: {
      surat_lamaran: {
        docType: "surat_lamaran",
        findings: [
          {
            severity: "WARN",
            title: "Poin Pernyataan Tidak Lengkap (10/11 — Poin #5 tidak terbaca)",
            detail: "Periksa visual apakah butir #5 terhapus/terpotong atau sekadar terlewat OCR (TMS 2e).",
            tms_id: "2e",
          },
          {
            severity: "WARN",
            title: "Tanda tangan kurang jelas",
            detail: "Periksa visual tanda tangan di bagian bawah.",
          },
        ],
      },
    },
    tmsTemplates: RULES.tms_templates,
  });

  const tpl2e = RULES.tms_templates.find((t) => t.id === "2e").alasan;

  const card = h.document.getElementById("verdok-pdf-inspector");
  const warnGroup = card.querySelector('[data-verdok-fi-group="WARN"]');
  assert.ok(warnGroup, "WARN group should be rendered");

  const copyBtns = warnGroup.querySelectorAll('[data-verdok-fi-tms-action="copy"]');
  const appendBtns = warnGroup.querySelectorAll('[data-verdok-fi-tms-action="append"]');
  assert.equal(copyBtns.length, 2);
  assert.equal(appendBtns.length, 2);

  copyBtns[0].click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(h.getCopiedText(), tpl2e);

  appendBtns[0].click();
  assert.equal(h.textarea.value, tpl2e);

  appendBtns[1].click();
  assert.equal(
    h.textarea.value,
    `${tpl2e}\nTanda tangan kurang jelas — Periksa visual tanda tangan di bagian bawah.`
  );
});

test("Floating inspector displays applicant Nama and formatted Tanggal Lahir (and Ijazah diff badge only when different)", async () => {
  const h = createHarness();
  await h.sendMessage({
    type: "UPDATE_FLOATING_INSPECTOR",
    applicantKey: "3201011405010001",
    applicantNama: "BUDI SANTOSO",
    applicantTglLahir: "2001-05-14",
    applicantTglLahirIjazah: "2001-05-14",
    jenjang: "SLTA",
    formasi: "Umum",
    mode: "replace",
    docs: {
      transkrip: { docType: "transkrip_slta", findings: [{ severity: "MS", title: "OK" }] },
    },
    tmsTemplates: RULES.tms_templates,
  });

  let card = h.document.getElementById("verdok-pdf-inspector");
  let appBar = card.querySelector("[data-verdok-fi-applicant]");
  assert.ok(appBar, "Applicant info strip should be rendered");
  assert.equal(appBar.querySelector('[data-verdok-fi-applicant-field="nama"]').textContent, "BUDI SANTOSO");
  assert.equal(appBar.querySelector('[data-verdok-fi-applicant-field="tgl_lahir"]').textContent, "14 Mei 2001");
  assert.equal(appBar.querySelector(".verdok-fi-applicant-diff"), null, "No diff badge when KTP and Ijazah DOB match");

  // Different KTP vs Ijazah DOB -> renders Ijazah diff badge
  await h.sendMessage({
    type: "UPDATE_FLOATING_INSPECTOR",
    applicantKey: "3201011405010002",
    applicantNama: "SITI AMINAH",
    applicantTglLahir: "2000-08-05",
    applicantTglLahirIjazah: "2000-08-06",
    jenjang: "SLTA",
    formasi: "Umum",
    mode: "replace",
    docs: {
      transkrip: { docType: "transkrip_slta", findings: [{ severity: "MS", title: "OK" }] },
    },
    tmsTemplates: RULES.tms_templates,
  });

  card = h.document.getElementById("verdok-pdf-inspector");
  appBar = card.querySelector("[data-verdok-fi-applicant]");
  assert.equal(appBar.querySelector('[data-verdok-fi-applicant-field="nama"]').textContent, "SITI AMINAH");
  assert.equal(appBar.querySelector('[data-verdok-fi-applicant-field="tgl_lahir"]').textContent, "5 Agustus 2000");
  assert.equal(appBar.querySelector(".verdok-fi-applicant-diff")?.textContent, "Ijazah: 6 Agustus 2000");
});

test("Floating inspector falls back to extracting Nama and Tanggal Lahir from SSCASN detail page DOM", async () => {
  const h = createHarness();
  h.body.innerText = [
    "ANDI PRATAMA",
    "3201012109990003",
    "BANDUNG, Tgl Lahir Ijazah: 21-09-1999",
    "Tgl Lahir KTP: 21-09-1999",
  ].join("\n");

  await h.sendMessage({
    type: "UPDATE_FLOATING_INSPECTOR",
    applicantKey: "3201012109990003",
    jenjang: "SLTA",
    formasi: "Umum",
    mode: "replace",
    docs: {
      transkrip: { docType: "transkrip_slta", findings: [{ severity: "MS", title: "OK" }] },
    },
    tmsTemplates: RULES.tms_templates,
  });

  const card = h.document.getElementById("verdok-pdf-inspector");
  const appBar = card.querySelector("[data-verdok-fi-applicant]");
  assert.ok(appBar, "Applicant info strip should fall back to DOM extraction");
  assert.equal(appBar.querySelector('[data-verdok-fi-applicant-field="nama"]').textContent, "ANDI PRATAMA");
  assert.equal(appBar.querySelector('[data-verdok-fi-applicant-field="tgl_lahir"]').textContent, "21 September 1999");
  assert.equal(card.querySelector("[data-verdok-fi-prodi-box]"), null, "Manual Prodi box must stay hidden for SLTA");
});

test("Floating inspector manual Prodi checker re-evaluates TMS/MS/Kompulir via background and replaces stale Prodi MS", async () => {
  const h = createHarness();
  const rulesEngineCode = fs.readFileSync(path.join(__dirname, "rules_engine.js"), "utf8");
  const engCtx = { window: {} };
  vm.createContext(engCtx);
  vm.runInContext(rulesEngineCode, engCtx);
  const engine = engCtx.window.VerdokRulesEngine;

  // Wire chrome.runtime.sendMessage to mirror background.js CHECK_MANUAL_PRODI
  const prevSend = h.chrome.runtime.sendMessage;
  h.chrome.runtime.sendMessage = (msg, cb) => {
    if (msg?.type === "CHECK_MANUAL_PRODI") {
      const result = engine.checkProdi(msg.jabatan, msg.prodi, msg.jenjang || "S-1", RULES);
      const resp = { ok: true, prodi: msg.prodi, jabatan: msg.jabatan, jenjang: msg.jenjang || "S-1", result };
      if (typeof cb === "function") cb(resp);
      return Promise.resolve(resp);
    }
    return prevSend ? prevSend(msg, cb) : undefined;
  };

  await h.sendMessage({
    type: "UPDATE_FLOATING_INSPECTOR",
    applicantKey: "3201011405010099",
    jabatan: "Analis Kekayaan Intelektual Ahli Pertama",
    jenjang: "S-1",
    formasi: "Umum",
    prodiOcrFound: "",
    prodiOcrChecked: true,
    mode: "replace",
    biodataFindings: [{ severity: "MS", title: 'Prodi MS — Cocok dengan "S-1 Hukum"', detail: "SSCASN" }],
    docs: {
      transkrip: { docType: "transkrip", findings: [{ severity: "MS", title: "Scan Berwarna Terdeteksi" }] },
    },
    tmsTemplates: RULES.tms_templates,
  });

  let card = h.document.getElementById("verdok-pdf-inspector");
  let prodiBox = card.querySelector("[data-verdok-fi-prodi-box]");
  assert.ok(prodiBox, "Manual Prodi box must render for S-1 transkrip");
  assert.ok(prodiBox.classList.contains("is-missing"), "Missing OCR Prodi must highlight box");

  // Type 'Hukum Ekonomi Syariah' and submit -> TMS 3n, replaces stale 'Prodi MS'
  const input = card.querySelector("[data-verdok-fi-prodi-input]");
  input.value = "Hukum Ekonomi Syariah";
  input.dispatchEvent({ type: "input", target: input });
  card.querySelector("[data-verdok-fi-prodi-submit]").click();
  await new Promise((r) => setTimeout(r, 15));

  card = h.document.getElementById("verdok-pdf-inspector");
  assert.equal(card.querySelector('[data-verdok-fi-prodi-result="TMS"]')?.textContent.includes("[3n]"), true);
  assert.ok(card.querySelector('[data-verdok-fi-group="TMS"]'), "TMS group must appear for manual TMS Prodi");
  const okItems = card.querySelector('[data-verdok-fi-group="OK"]')?.querySelectorAll(".verdok-fi-item-title") || [];
  assert.equal(
    okItems.some((el) => /Prodi MS/i.test(el.textContent)),
    false,
    "Stale SSCASN Prodi MS must be replaced by manual verdict"
  );

  // Clear manual override restores original state
  card.querySelector("[data-verdok-fi-prodi-clear]").click();
  card = h.document.getElementById("verdok-pdf-inspector");
  assert.equal(card.querySelector('[data-verdok-fi-group="TMS"]'), null);
});

test("Floating inspector stays hidden on Supervisor (/Supervisor/.../detail) pages", async () => {
  const supUrl = "https://verifikasi-sscasn.bkn.go.id/portal/verification/Supervisor/2ebb3c23-e7db-11f1-961f-005056b4b9fa/detail";
  const h = createHarness(supUrl);

  const updResp = await h.sendMessage({
    type: "UPDATE_FLOATING_INSPECTOR",
    applicantKey: "3201010101950001",
    jenjang: "S-1",
    formasi: "Umum",
    mode: "replace",
    biodataFindings: [{ severity: "TMS", title: "Prodi TMS", detail: "Contoh", tms_id: "3n" }],
    docs: {
      transkrip: { docType: "transkrip", findings: [{ severity: "MS", title: "Scan Berwarna" }] },
    },
    tmsTemplates: RULES.tms_templates,
  });
  assert.equal(updResp.ok, true);
  assert.ok(h.document.getElementById("verdok-pdf-inspector"));

  const openResp = await h.sendMessage({
    type: "OPEN_FLOATING_INSPECTOR",
    docKind: "transkrip",
    tab: "rincian",
  });
  assert.equal(openResp.ok, true);
  assert.ok(h.document.getElementById("verdok-pdf-inspector"));

  // Also verify SPA navigation from Verifikator detail -> Supervisor detail keeps floating card active
  const h2 = createHarness("https://verifikasi-sscasn.bkn.go.id/portal/verification/Verifikator/evt-1/detail");
  const vResp = await h2.sendMessage({
    type: "UPDATE_FLOATING_INSPECTOR",
    applicantKey: "3201010101950001",
    jenjang: "S-1",
    mode: "replace",
    docs: {
      transkrip: { docType: "transkrip", findings: [{ severity: "MS", title: "Scan Berwarna" }] },
    },
  });
  assert.equal(vResp.ok, true);
  assert.ok(h2.document.getElementById("verdok-pdf-inspector"));

  h2.window.location.href = supUrl;
  for (const fn of h2.winListeners.popstate || []) fn();
  assert.ok(h2.document.getElementById("verdok-pdf-inspector"));

  // Regression: ageGuard / MutationObserver must NOT wipe floating inspector on Supervisor detail pages
  const contentSrc = fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), "content.js"), "utf8");
  assert.doesNotMatch(contentSrc, /isSupervisorPageUrl\(url\)\s*&&\s*\(floatingInspectorState\.applicantKey/);
  assert.doesNotMatch(contentSrc, /sltaSideBySideEnabled\s*&&\s*!isSupervisorPageUrl\(\)/);
});

test("Floating inspector shows complete S-1 details (formasi, lokasi, jurusan, kampus, IPK, lulus, OCR diffs)", async () => {
  const h = createHarness();
  await h.sendMessage({
    type: "UPDATE_FLOATING_INSPECTOR",
    applicantKey: "3201014604030001",
    applicantNama: "SECILIA KARUNIA KAREN",
    applicantTglLahir: "2003-04-06",
    jenjang: "S-1",
    formasi: "Umum",
    jenisFormasi: "Umum",
    jabatan: "Pranata Komputer Ahli Pertama",
    lokasiFormasi: "Kanwil Kemenkum Jawa Barat",
    prodi: "S-1 Teknik Informatika",
    prodiOcrFound: "Sistem Informasi",
    prodiOcrChecked: true,
    perguruanTinggi: "Universitas Indonesia",
    ipk: "2.65",
    ipkOcrFound: "3.40",
    tglLulus: "2024-08-12",
    tglLulusOcr: "2024-08-15",
    akredRanges: [["2021-05-01", "2026-05-01"], ["2020-03-10", "2025-03-10"]],
    akredValidity: "valid",
    akredGrades: ["Unggul"],
    akredChecked: true,
    mode: "replace",
    docs: {
      transkrip: { docType: "transkrip", findings: [{ severity: "MS", title: "Scan Berwarna" }] },
    },
    tmsTemplates: RULES.tms_templates,
  });

  let card = h.document.getElementById("verdok-pdf-inspector");
  let appBar = card.querySelector("[data-verdok-fi-applicant]");
  assert.ok(appBar.querySelector("[data-verdok-fi-applicant-s1]"), "S-1 separator & extra block must render");
  assert.equal(appBar.querySelector('[data-verdok-fi-applicant-field="formasi"]').children[0].textContent, "Pranata Komputer Ahli Pertama");
  assert.equal(appBar.querySelector('[data-verdok-fi-applicant-field="jenis_formasi"]').textContent, "Umum");
  assert.equal(appBar.querySelector('[data-verdok-fi-applicant-field="lokasi_formasi"]').textContent, "Kanwil Kemenkum Jawa Barat");
  assert.equal(appBar.querySelector('[data-verdok-fi-applicant-field="prodi"]').children[0].textContent, "S-1 Teknik Informatika");
  assert.equal(appBar.querySelector('[data-verdok-fi-applicant-field="prodi_ocr"]').textContent, "OCR: Sistem Informasi");
  assert.equal(appBar.querySelector('[data-verdok-fi-applicant-field="perguruan_tinggi"]').textContent, "Universitas Indonesia");
  assert.equal(appBar.querySelector(".verdok-fi-applicant-ipk").textContent, "2.65");
  assert.ok(appBar.querySelector(".verdok-fi-applicant-ipk").classList.contains("is-tms"), "IPK < 2.75 must be flagged is-tms");
  assert.equal(appBar.querySelector('[data-verdok-fi-applicant-field="ipk_ocr"]').textContent, "OCR: 3.40");
  assert.equal(appBar.querySelector('[data-verdok-fi-applicant-field="tgl_lulus"]').children[0].textContent, "12 Agustus 2024");
  assert.equal(appBar.querySelector('[data-verdok-fi-applicant-field="tgl_lulus_ocr"]').textContent, "OCR: 15 Agustus 2024");
  const rangeEls = appBar.querySelectorAll('[data-verdok-fi-applicant-field="akred_range"]');
  assert.equal(rangeEls.length, 2);
  assert.equal(rangeEls[0].textContent, "1 Mei 2021 – 1 Mei 2026");
  assert.ok(rangeEls[0].classList.contains("is-ms"));
  assert.equal(rangeEls[1].textContent, "10 Mar 2020 – 10 Mar 2025");
  assert.equal(appBar.querySelector('[data-verdok-fi-applicant-field="akred_meta"]').textContent, "Unggul");

  // Matching prodi & IPK >= 2.75 -> no OCR diff badges, IPK marked is-ms, Cum Laude chip tone, OCR-only grad date, expired akred range
  await h.sendMessage({
    type: "UPDATE_FLOATING_INSPECTOR",
    applicantKey: "3201014604030002",
    applicantNama: "DEWI LESTARI",
    applicantTglLahir: "2002-01-10",
    jenjang: "S-1",
    formasi: "Cum Laude",
    jabatan: "Analis Hukum Ahli Pertama",
    prodi: "S-1 Ilmu Hukum",
    prodiOcrFound: "ILMU HUKUM",
    prodiOcrChecked: true,
    ipk: "3.85",
    ipkOcrFound: "3.85",
    tglLulusOcr: "2024-09-20",
    tahunLulus: "2024",
    akredRanges: [["2018-01-01", "2023-01-01"]],
    akredValidity: "expired_or_mismatch",
    akredSourceTag: "BAN-PT/LAM",
    akredChecked: true,
    mode: "replace",
    docs: {
      transkrip: { docType: "transkrip", findings: [{ severity: "MS", title: "Scan Berwarna" }] },
    },
    tmsTemplates: RULES.tms_templates,
  });

  card = h.document.getElementById("verdok-pdf-inspector");
  appBar = card.querySelector("[data-verdok-fi-applicant]");
  assert.equal(appBar.querySelector('[data-verdok-fi-applicant-field="jenis_formasi"]').textContent, "Cum Laude");
  assert.ok(appBar.querySelector('[data-verdok-fi-applicant-field="jenis_formasi"]').classList.contains("is-cumlaude"));
  assert.equal(appBar.querySelector('[data-verdok-fi-applicant-field="prodi_ocr"]'), null, "Matching prodi must hide OCR diff badge");
  assert.ok(appBar.querySelector(".verdok-fi-applicant-ipk").classList.contains("is-ms"), "IPK >= 2.75 must be marked is-ms");
  assert.equal(appBar.querySelector('[data-verdok-fi-applicant-field="ipk_ocr"]'), null, "Matching IPK must hide OCR diff badge");
  assert.equal(appBar.querySelector('[data-verdok-fi-applicant-field="tgl_lulus"]').children[0].textContent, "20 September 2024");
  assert.equal(appBar.querySelector('[data-verdok-fi-applicant-field="tgl_lulus_src"]').textContent, "(OCR)");
  const expRange = appBar.querySelector('[data-verdok-fi-applicant-field="akred_range"]');
  assert.equal(expRange.textContent, "1 Jan 2018 – 1 Jan 2023");
  assert.ok(expRange.classList.contains("is-tms"));
  assert.equal(appBar.querySelector('[data-verdok-fi-applicant-field="akred_meta"]').textContent, "BAN-PT/LAM");
  assert.equal(appBar.querySelector('[data-verdok-fi-applicant-field="lokasi_formasi"]'), null);
  assert.equal(appBar.querySelector('[data-verdok-fi-applicant-field="perguruan_tinggi"]'), null);

  // PTN otomatis MS (without attached range)
  await h.sendMessage({
    type: "UPDATE_FLOATING_INSPECTOR",
    applicantKey: "3201014604030003",
    applicantNama: "ANDI PTN",
    applicantTglLahir: "2001-03-04",
    jenjang: "S-1",
    formasi: "Umum",
    akredPtnMs: true,
    akredChecked: true,
    mode: "replace",
    docs: {
      transkrip: { docType: "transkrip", findings: [{ severity: "MS", title: "Scan Berwarna" }] },
    },
    tmsTemplates: RULES.tms_templates,
  });
  appBar = h.document.getElementById("verdok-pdf-inspector").querySelector("[data-verdok-fi-applicant]");
  const ptnBadge = appBar.querySelector('[data-verdok-fi-applicant-field="akred_range"]');
  assert.equal(ptnBadge.textContent, "PTN (MS Otomatis)");
  assert.ok(ptnBadge.classList.contains("is-ms"));
});

test("Floating inspector S-1 card falls back to SSCASN DOM fields when omitted from message", async () => {
  const h = createHarness();
  h.body.innerText = [
    "RINA WIJAYA",
    "3201014505020004",
    "JAKARTA, Tgl Lahir Ijazah: 05-05-2002",
    "Tgl Lahir KTP: 05-05-2002",
    "Jabatan : Analis Kekayaan Intelektual Ahli Pertama",
    "Jenis Formasi : Umum",
    "Lokasi Formasi : Kanwil Kemenkum DKI Jakarta",
    "Pendidikan : S-1 Hukum",
    "Perguruan Tinggi : Universitas Padjadjaran",
    "IPK : 3,52",
    "Tahun Lulus : 2024",
  ].join("\n");

  await h.sendMessage({
    type: "UPDATE_FLOATING_INSPECTOR",
    applicantKey: "3201014505020004",
    applicantNama: "RINA WIJAYA",
    applicantTglLahir: "2002-05-05",
    jenjang: "S-1",
    mode: "replace",
    docs: {
      transkrip: { docType: "transkrip", findings: [{ severity: "MS", title: "OK" }] },
    },
    tmsTemplates: RULES.tms_templates,
  });

  const appBar = h.document.getElementById("verdok-pdf-inspector").querySelector("[data-verdok-fi-applicant]");
  assert.ok(appBar.querySelector("[data-verdok-fi-applicant-s1]"));
  assert.equal(appBar.querySelector(".verdok-fi-applicant-ipk").textContent, "3.52");
  assert.ok(appBar.querySelector(".verdok-fi-applicant-ipk").classList.contains("is-ms"));
});

test("Floating inspector keeps SLTA applicant strip compact without S-1 extra rows", async () => {
  const h = createHarness();
  await h.sendMessage({
    type: "UPDATE_FLOATING_INSPECTOR",
    applicantKey: "3201010101050001",
    applicantNama: "BUDI SLTA",
    applicantTglLahir: "2005-01-01",
    jenjang: "SLTA",
    jabatan: "Penjaga Tahanan",
    prodi: "SLTA/Sederajat",
    mode: "replace",
    docs: {
      transkrip: { docType: "transkrip_slta", findings: [{ severity: "MS", title: "OK" }] },
    },
    tmsTemplates: RULES.tms_templates,
  });

  const appBar = h.document.getElementById("verdok-pdf-inspector").querySelector("[data-verdok-fi-applicant]");
  assert.equal(appBar.querySelector("[data-verdok-fi-applicant-s1]"), null);
  assert.equal(appBar.querySelector('[data-verdok-fi-applicant-field="formasi"]'), null);
  assert.equal(appBar.querySelector('[data-verdok-fi-applicant-field="prodi"]'), null);
  assert.equal(appBar.querySelector('[data-verdok-fi-applicant-field="ipk"]'), null);
  assert.equal(appBar.querySelector('[data-verdok-fi-applicant-field="banpt"]'), null);
});

test("Floating inspector BAN-PT row auto-checks dates & grad-date match WITHOUT button or grades", async () => {
  const h = createHarness();
  let lookupCount = 0;
  let lastLookupMsg = null;
  h.chrome.runtime.sendMessage = (msg, cb) => {
    if (msg?.type === "LOOKUP_BANPT_DATES") {
      lookupCount += 1;
      lastLookupMsg = msg;
      cb({
        ok: true,
        lookup: {
          status: "verified_ms",
          source: "BAN-PT Bianglala (PT & Prodi/LAM)",
          kode_pt: "201020",
          matched_pt: "Universitas Islam Negeri Imam Bonjol Padang",
          matched_prodi: "57201 - S-1 Sistem Informasi",
          pt_rows: [{ tgl_sk: "2022-12-06", kedaluwarsa: "2027-12-06", peringkat: "Baik", aktif: "Ya" }],
          prodi_rows: [{ tgl_sk: "2023-05-01", kedaluwarsa: "2028-05-01", peringkat: "Baik Sekali", aktif: "Ya" }],
          links: [{ label: "Bianglala BAN-PT", url: "https://service.banpt.or.id/bianglala/bianglala.php" }],
        },
      });
    }
  };

  // 1. Auto-triggers LOOKUP_BANPT_DATES with NO button click, even when PDF already has a red range
  await h.sendMessage({
    type: "UPDATE_FLOATING_INSPECTOR",
    applicantKey: "1301015408040001",
    applicantNama: "RIRIN AFIFAH",
    applicantTglLahir: "2004-08-14",
    jenjang: "S-1",
    formasi: "Umum",
    prodi: "S-1 SISTEM INFORMASI",
    perguruanTinggi: "Universitas Islam Negeri Imam Bonjol Padang",
    tglLulus: "2026-07-29",
    tglLulusOcr: "2004-08-14",
    akredRanges: [["2022-12-06", "2027-12-06"]],
    akredValidity: "expired_or_mismatch",
    akredGrades: ["Baik"],
    akredChecked: true,
    mode: "replace",
    docs: {
      transkrip: { docType: "transkrip", findings: [{ severity: "WARN", title: "Cek" }] },
    },
    tmsTemplates: RULES.tms_templates,
  });

  let banptRow = h.document.getElementById("verdok-pdf-inspector").querySelector('[data-verdok-fi-applicant-field="banpt"]');
  assert.ok(banptRow, "BAN-PT row must appear when perguruanTinggi is known");
  assert.equal(banptRow.querySelector('[data-verdok-fi-applicant-field="banpt_check_btn"]'), null, "Must NOT render manual button");
  assert.equal(banptRow.querySelector('[data-verdok-fi-applicant-field="banpt_status"]').textContent, "Mengecek BAN-PT…");
  assert.equal(
    banptRow.querySelector('[data-verdok-fi-applicant-field="banpt_query"]').textContent,
    "Dicari: Universitas Islam Negeri Imam Bonjol Padang · S-1 SISTEM INFORMASI"
  );

  await new Promise((r) => setTimeout(r, 10));

  assert.equal(lookupCount, 1, "Auto-lookup must run once per applicant");
  assert.equal(lastLookupMsg.perguruanTinggi, "Universitas Islam Negeri Imam Bonjol Padang");
  assert.equal(lastLookupMsg.tglLulus, "2026-07-29");
  banptRow = h.document.getElementById("verdok-pdf-inspector").querySelector('[data-verdok-fi-applicant-field="banpt"]');
  assert.equal(banptRow.querySelector('[data-verdok-fi-applicant-field="banpt_prodi_name"]').textContent, "S-1 Sistem Informasi");
  assert.equal(banptRow.querySelector('[data-verdok-fi-applicant-field="banpt_prodi_code"]').textContent, "(57201)");
  assert.equal(
    banptRow.querySelector('[data-verdok-fi-applicant-field="banpt_pt_name"]').textContent,
    "Universitas Islam Negeri Imam Bonjol Padang"
  );
  assert.equal(banptRow.querySelector('[data-verdok-fi-applicant-field="banpt_pt_code"]').textContent, "(201020)");
  const rangeEls = banptRow.querySelectorAll('[data-verdok-fi-applicant-field="banpt_range"]');
  assert.equal(rangeEls.length, 2);
  assert.equal(rangeEls[0].textContent, "1 Mei 2023 – 1 Mei 2028");
  assert.equal(rangeEls[1].textContent, "6 Des 2022 – 6 Des 2027");
  const verdict = banptRow.querySelector('[data-verdok-fi-applicant-field="banpt_verdict"]');
  assert.equal(verdict.textContent, "✓ Sesuai tgl lulus");
  assert.ok(verdict.classList.contains("is-ms"), "Must evaluate against SSCASN tglLulus (2026-07-29), not wrong OCR DOB");
  const collectText = (el) =>
    [el?.textContent || "", ...(el?.children || []).map(collectText)].filter(Boolean).join(" ");
  assert.ok(!/baik|unggul|sekali/i.test(collectText(banptRow)), "BAN-PT row must NOT display accreditation grades");
  assert.equal(banptRow.querySelector('[data-verdok-fi-applicant-field="banpt_link"]').href, "https://service.banpt.or.id/bianglala/bianglala.php");

  // 2. Backend lookup pushed directly via UPDATE_FLOATING_INSPECTOR must NOT trigger a second HTTP call
  await h.sendMessage({
    type: "UPDATE_FLOATING_INSPECTOR",
    applicantKey: "1301015408040002",
    applicantNama: "PTS EXPIRED",
    jenjang: "S-1",
    perguruanTinggi: "Universitas Swasta Contoh",
    tglLulus: "2026-07-29",
    akredLookupUsed: true,
    akredLookupStatus: "manual_check",
    akredLookupKodePt: "031099",
    akredLookupMatchedPt: "Universitas Swasta Contoh",
    akredLookupMatchedProdi: "74201 - S-1 Ilmu Hukum",
    akredLookupProdiRows: [{ tgl_sk: "2019-01-10", kedaluwarsa: "2024-01-10", peringkat: "B", aktif: "Tidak" }],
    akredLookupPtRows: [],
    mode: "replace",
    docs: {
      transkrip: { docType: "transkrip", findings: [{ severity: "WARN", title: "Cek" }] },
    },
    tmsTemplates: RULES.tms_templates,
  });

  await new Promise((r) => setTimeout(r, 10));
  assert.equal(lookupCount, 1, "Must NOT re-query BAN-PT when backend already provided lookup");

  banptRow = h.document.getElementById("verdok-pdf-inspector").querySelector('[data-verdok-fi-applicant-field="banpt"]');
  assert.equal(banptRow.querySelector('[data-verdok-fi-applicant-field="banpt_prodi_name"]').textContent, "S-1 Ilmu Hukum");
  assert.equal(banptRow.querySelector('[data-verdok-fi-applicant-field="banpt_prodi_code"]').textContent, "(74201)");
  assert.equal(banptRow.querySelector('[data-verdok-fi-applicant-field="banpt_pt_name"]').textContent, "Universitas Swasta Contoh");
  assert.equal(banptRow.querySelector('[data-verdok-fi-applicant-field="banpt_pt_code"]').textContent, "(031099)");
  assert.equal(banptRow.querySelector('[data-verdok-fi-applicant-field="banpt_range"]').textContent, "10 Jan 2019 – 10 Jan 2024");
  const warnVerdict = banptRow.querySelector('[data-verdok-fi-applicant-field="banpt_verdict"]');
  assert.equal(warnVerdict.textContent, "⚠ Cek pembaruan");
  assert.ok(warnVerdict.classList.contains("is-warn"));
  assert.ok(!/\b[ABC]\b/.test(collectText(banptRow)), "Must NOT display grade letter");

  // 3. not_found clearly displays searched campus & prodi
  await h.sendMessage({
    type: "UPDATE_FLOATING_INSPECTOR",
    applicantKey: "1301015408040003",
    applicantNama: "KAMPUS TIDAK KETEMU",
    jenjang: "S-1",
    prodi: "S-1 TEKNIK INFORMATIKA",
    perguruanTinggi: "Sekolah Tinggi Contoh Nusantara",
    tglLulus: "2025-11-27",
    akredLookupUsed: true,
    akredLookupStatus: "not_found",
    akredLookupProdiRows: [],
    akredLookupPtRows: [],
    mode: "replace",
    docs: {
      transkrip: { docType: "transkrip", findings: [{ severity: "WARN", title: "Cek" }] },
    },
    tmsTemplates: RULES.tms_templates,
  });

  banptRow = h.document.getElementById("verdok-pdf-inspector").querySelector('[data-verdok-fi-applicant-field="banpt"]');
  assert.equal(banptRow.querySelector('[data-verdok-fi-applicant-field="banpt_verdict"]').textContent, "Tidak ditemukan");
  assert.equal(banptRow.querySelector('[data-verdok-fi-applicant-field="banpt_pt_name"]').textContent, "Sekolah Tinggi Contoh Nusantara");
  assert.equal(banptRow.querySelector('[data-verdok-fi-applicant-field="banpt_prodi_name"]').textContent, "S-1 TEKNIK INFORMATIKA");
  assert.match(collectText(banptRow), /tidak ditemukan di BAN-PT/);
});

test("Floating inspector Cek Ulang button triggers VERDOK_TRIGGER_QUICK_RECHECK with busy state and toast feedback", async () => {
  const h = createHarness();
  const sentMessages = [];
  let pendingCb = null;
  h.chrome.runtime.sendMessage = (msg, cb) => {
    sentMessages.push(msg);
    if (msg?.type === "VERDOK_TRIGGER_QUICK_RECHECK") {
      pendingCb = cb;
    }
  };

  await h.sendMessage({
    type: "UPDATE_FLOATING_INSPECTOR",
    applicantKey: "3201011405010099",
    applicantNama: "HUSNUL HOTIMAH",
    applicantTglLahir: "2000-04-29",
    jenjang: "S-1",
    formasi: "Umum",
    jabatan: "Pranata Komputer Ahli Pertama",
    mode: "replace",
    docs: {
      transkrip: { docType: "transkrip", findings: [{ severity: "MS", title: "OK" }] },
    },
    tmsTemplates: RULES.tms_templates,
  });

  let btn = h.document.getElementById("verdok-pdf-inspector").querySelector('[data-verdok-fi-action="recheck"]');
  assert.ok(btn, "Cek Ulang button must render inside the applicant bar");
  assert.equal(btn.textContent, "↻ Cek Ulang");
  assert.equal(btn.disabled, false);

  // Click starts recheck and enters busy state
  btn.click();
  assert.equal(sentMessages.length, 1);
  assert.deepEqual({ ...sentMessages[0] }, {
    type: "VERDOK_TRIGGER_QUICK_RECHECK",
    applicantKey: "3201011405010099",
    jenjang: "S-1",
    modeHint: "s1",
  });
  assert.equal(btn.disabled, true);
  assert.equal(btn.textContent, "⟳ Cek...");

  // Duplicate click while busy must be ignored
  btn.click();
  assert.equal(sentMessages.length, 1, "Must not send duplicate recheck while busy");

  // Same-applicant replace update mid-scan must keep button busy
  await h.sendMessage({
    type: "UPDATE_FLOATING_INSPECTOR",
    applicantKey: "3201011405010099",
    applicantNama: "HUSNUL HOTIMAH",
    applicantTglLahir: "2000-04-29",
    jenjang: "S-1",
    formasi: "Umum",
    mode: "replace",
    docs: {
      transkrip: { docType: "transkrip", findings: [{ severity: "WARN", title: "Re-scanned" }] },
    },
    tmsTemplates: RULES.tms_templates,
  });
  btn = h.document.getElementById("verdok-pdf-inspector").querySelector('[data-verdok-fi-action="recheck"]');
  assert.equal(btn.disabled, true, "Same-applicant refresh during recheck must stay busy");
  assert.equal(btn.textContent, "⟳ Cek...");

  // Resolve callback -> re-enables button and shows success toast
  pendingCb({ ok: true, mode: "s1" });
  btn = h.document.getElementById("verdok-pdf-inspector").querySelector('[data-verdok-fi-action="recheck"]');
  assert.equal(btn.disabled, false);
  assert.equal(btn.textContent, "↻ Cek Ulang");
  const toast = h.document.getElementById("verdok-pdf-inspector").querySelector(".verdok-fi-toast");
  assert.equal(toast.textContent, "✓ Cek & arsir ulang selesai.");

  // Switching to SLTA sends modeHint: "slta" and handles error response
  await h.sendMessage({
    type: "UPDATE_FLOATING_INSPECTOR",
    applicantKey: "3201011405010100",
    applicantNama: "BUDI SLTA",
    applicantTglLahir: "2002-01-01",
    jenjang: "SLTA",
    formasi: "Umum",
    mode: "replace",
    docs: {
      transkrip: { docType: "transkrip_slta", findings: [{ severity: "MS", title: "OK" }] },
    },
    tmsTemplates: RULES.tms_templates,
  });
  btn = h.document.getElementById("verdok-pdf-inspector").querySelector('[data-verdok-fi-action="recheck"]');
  btn.click();
  assert.equal(sentMessages.length, 2);
  assert.equal(sentMessages[1].modeHint, "slta");
  pendingCb({ ok: false, reason: "busy", error: "Pengecekan sedang berjalan." });
  assert.equal(btn.disabled, false);
  assert.equal(btn.textContent, "↻ Cek Ulang");
  const warnToast = h.document.getElementById("verdok-pdf-inspector").querySelector(".verdok-fi-toast");
  assert.equal(warnToast.textContent, "Cek sedang berjalan, tunggu sebentar...");
  assert.ok(warnToast.classList.contains("is-warn"));
});

test("floating inspector shows Begalan dari info when detail page is SELESAI - MS / TMS", async () => {
  // 1. Finished MS case (matches SSCASN screenshot)
  const hMs = createHarness();
  hMs.document.body.innerText = [
    "#3038126325094582 Verifikasi Administrasi",
    "REGINA RIANDANI",
    "27-12-2026",
    "SELESAI - MS",
    "1502025508020006 - MERANGIN, Tgl Lahir Ijazah :15-08-2002 (24 Tahun 4 Bulan 12 Hari), Tgl Lahir KTP :15-08-2002 (24 Tahun 4 Bulan 12 Hari)",
    "Wanita",
    "HASIL VERIFIKASI",
    "Verifikasi oleh FIONA ANANOVA ALEXANDRA 27-12-2026 15:32 MS",
    "Belum dilakukan supervisi",
  ].join("\n");

  const extractResp = await hMs.sendMessage({ type: "EXTRACT_SSCASN_DATA" });
  assert.equal(extractResp.ok, true);
  assert.deepEqual({ ...extractResp.data.verif_info }, {
    is_selesai: true,
    status_badge: "SELESAI - MS",
    oleh: "FIONA ANANOVA ALEXANDRA",
    waktu: "27-12-2026 15:32",
    hasil: "MS",
  });

  await hMs.sendMessage({
    type: "UPDATE_FLOATING_INSPECTOR",
    applicantKey: "1502025508020006",
    applicantNama: "REGINA RIANDANI",
    applicantTglLahir: "2002-08-15",
    jenjang: "SLTA",
    formasi: "Umum",
    mode: "replace",
    docs: {
      transkrip: { docType: "transkrip_slta", findings: [{ severity: "MS", title: "OK" }] },
    },
    tmsTemplates: RULES.tms_templates,
  });

  const cardMs = hMs.document.getElementById("verdok-pdf-inspector");
  const begalanBoxMs = cardMs.querySelector('[data-verdok-fi-applicant-field="begalan_info"]');
  assert.ok(begalanBoxMs, "Must render begalan_info banner for SELESAI - MS");
  assert.ok(begalanBoxMs.classList.contains("is-ms"));
  assert.equal(
    begalanBoxMs.querySelector(".verdok-fi-begalan-text").textContent,
    "Begalan dari FIONA ANANOVA ALEXANDRA 27-12-2026 15:32"
  );
  const statusMs = begalanBoxMs.querySelector('[data-verdok-fi-applicant-field="begalan_status"]');
  assert.ok(statusMs);
  assert.equal(statusMs.textContent, "MS");
  assert.ok(statusMs.classList.contains("is-ms"));

  // 2. Finished TMS case (without calling EXTRACT_SSCASN_DATA first — live DOM fallback)
  const hTms = createHarness();
  hTms.document.body.innerText = [
    "#3038126325099999 Verifikasi Administrasi",
    "BUDI SANTOSO",
    "27-12-2026",
    "SELESAI - TMS",
    "3201011405010099 - BANDUNG, Tgl Lahir Ijazah :14-05-2001",
    "HASIL VERIFIKASI",
    "Verifikasi oleh AHMAD FAUZI 27-12-2026 16:10 TMS",
    "Belum dilakukan supervisi",
  ].join("\n");

  await hTms.sendMessage({
    type: "UPDATE_FLOATING_INSPECTOR",
    applicantKey: "3201011405010099",
    applicantNama: "BUDI SANTOSO",
    applicantTglLahir: "2001-05-14",
    jenjang: "SLTA",
    formasi: "Umum",
    mode: "replace",
    docs: {
      transkrip: { docType: "transkrip_slta", findings: [{ severity: "TMS", title: "Tidak valid" }] },
    },
    tmsTemplates: RULES.tms_templates,
  });

  const begalanBoxTms = hTms.document
    .getElementById("verdok-pdf-inspector")
    .querySelector('[data-verdok-fi-applicant-field="begalan_info"]');
  assert.ok(begalanBoxTms, "Must render begalan_info banner for SELESAI - TMS");
  assert.ok(begalanBoxTms.classList.contains("is-tms"));
  assert.equal(
    begalanBoxTms.querySelector(".verdok-fi-begalan-text").textContent,
    "Begalan dari AHMAD FAUZI 27-12-2026 16:10"
  );
  assert.equal(
    begalanBoxTms.querySelector('[data-verdok-fi-applicant-field="begalan_status"]').textContent,
    "TMS"
  );

  // 3. Fallback when badge exists without parseable Verifikasi oleh line
  const hFallback = createHarness();
  hFallback.document.body.innerText = [
    "#3038126325098888 Verifikasi Administrasi",
    "SITI AMINAH",
    "27-12-2026",
    "SELESAI - MS",
  ].join("\n");
  await hFallback.sendMessage({
    type: "UPDATE_FLOATING_INSPECTOR",
    applicantKey: "3201011405018888",
    applicantNama: "SITI AMINAH",
    applicantTglLahir: "2000-01-01",
    jenjang: "SLTA",
    formasi: "Umum",
    mode: "replace",
    docs: {
      transkrip: { docType: "transkrip_slta", findings: [{ severity: "MS", title: "OK" }] },
    },
    tmsTemplates: RULES.tms_templates,
  });
  const begalanFallback = hFallback.document
    .getElementById("verdok-pdf-inspector")
    .querySelector('[data-verdok-fi-applicant-field="begalan_info"]');
  assert.ok(begalanFallback, "Must still render fallback notice when SELESAI - MS badge exists");
  assert.equal(
    begalanFallback.querySelector(".verdok-fi-begalan-text").textContent,
    "Begalan dari (SELESAI - MS)"
  );
  assert.equal(
    begalanFallback.querySelector('[data-verdok-fi-applicant-field="begalan_status"]').textContent,
    "MS"
  );
});

test("floating inspector hides Begalan dari info on KOREKSI and fresh unverified pages", async () => {
  // 1. KOREKSI page must NOT show Begalan dari
  const hKor = createHarness();
  hKor.document.body.innerText = [
    "#3038119944482961 Verifikasi Administrasi",
    "RIZQI BAYU MUTADHO",
    "29-11-2026",
    "KOREKSI",
    "3578113103980004 - SURABAYA, Tgl Lahir Ijazah :31-03-1998",
    "HASIL VERIFIKASI",
    "Verifikasi oleh IHZA AHMAD ABROR AMRULLAH 07-12-2026 10:22 TMS",
    "Supervisi oleh MOHAMMAD AQSHAL FAKHRI 17-12-2026 05:52 Butuh Koreksi",
    "Alasan tidak lulus supervisi : tolong periksa lagi",
  ].join("\n");
  await hKor.sendMessage({
    type: "UPDATE_FLOATING_INSPECTOR",
    applicantKey: "3578113103980004",
    applicantNama: "RIZQI BAYU MUTADHO",
    applicantTglLahir: "1998-03-31",
    jenjang: "S-1",
    formasi: "Umum",
    mode: "replace",
    docs: {
      transkrip: { docType: "transkrip", findings: [{ severity: "WARN", title: "Cek" }] },
    },
    tmsTemplates: RULES.tms_templates,
  });
  assert.equal(
    hKor.document.getElementById("verdok-pdf-inspector").querySelector('[data-verdok-fi-applicant-field="begalan_info"]'),
    null,
    "Must NOT render begalan_info on KOREKSI pages"
  );

  // 2. Fresh unverified page must NOT show Begalan dari
  const hFresh = createHarness();
  hFresh.document.body.innerText = [
    "#3038119944481111 Verifikasi Administrasi",
    "PELAMAR BARU",
    "27-12-2026",
    "3578113103990001 - JAKARTA, Tgl Lahir Ijazah :01-01-2000",
    "HASIL VERIFIKASI",
    "Belum dilakukan verifikasi",
  ].join("\n");
  await hFresh.sendMessage({
    type: "UPDATE_FLOATING_INSPECTOR",
    applicantKey: "3578113103990001",
    applicantNama: "PELAMAR BARU",
    applicantTglLahir: "2000-01-01",
    jenjang: "SLTA",
    formasi: "Umum",
    mode: "replace",
    docs: {
      transkrip: { docType: "transkrip_slta", findings: [{ severity: "MS", title: "OK" }] },
    },
    tmsTemplates: RULES.tms_templates,
  });
  assert.equal(
    hFresh.document.getElementById("verdok-pdf-inspector").querySelector('[data-verdok-fi-applicant-field="begalan_info"]'),
    null,
    "Must NOT render begalan_info on unverified pages"
  );
});

test("floating inspector parses multiline, colon, dot-time, and spaced DOM child nodes for Begalan dari", async () => {
  // 1. Multiline innerText (Angular flex/block divs split across lines)
  const hMulti = createHarness();
  hMulti.document.body.innerText = [
    "#3038126325094582 Verifikasi Administrasi",
    "FARHAN MAULANA",
    "27-12-2026",
    "SELESAI - MS",
    "3201013003070001 - JAKARTA, Tgl Lahir Ijazah :30-03-2007",
    "HASIL VERIFIKASI",
    "Verifikasi oleh",
    "FIONA ANANOVA ALEXANDRA",
    "27-12-2026",
    "15:32",
    "MS",
    "Belum dilakukan supervisi",
  ].join("\n");
  await hMulti.sendMessage({
    type: "UPDATE_FLOATING_INSPECTOR",
    applicantKey: "3201013003070001",
    applicantNama: "FARHAN MAULANA",
    applicantTglLahir: "2007-03-30",
    jenjang: "SLTA",
    formasi: "Umum",
    mode: "replace",
    docs: { transkrip: { docType: "transkrip_slta", findings: [{ severity: "MS", title: "OK" }] } },
    tmsTemplates: RULES.tms_templates,
  });
  const boxMulti = hMulti.document
    .getElementById("verdok-pdf-inspector")
    .querySelector('[data-verdok-fi-applicant-field="begalan_info"]');
  assert.ok(boxMulti);
  assert.equal(
    boxMulti.querySelector(".verdok-fi-begalan-text").textContent,
    "Begalan dari FIONA ANANOVA ALEXANDRA 27-12-2026 15:32"
  );
  assert.equal(boxMulti.querySelector('[data-verdok-fi-applicant-field="begalan_status"]').textContent, "MS");

  // 2. innerText omits Verifikasi oleh, while sibling DOM child nodes contain it without spaces
  const hDom = createHarness();
  hDom.document.body.innerText = [
    "#3038126325094582 Verifikasi Administrasi",
    "FARHAN MAULANA",
    "SELESAI - MS",
  ].join("\n");
  const hasilWrap = hDom.document.createElement("div");
  const makeTextEl = (tag, text) => {
    const el = hDom.document.createElement(tag);
    el.textContent = text;
    return el;
  };
  hasilWrap.appendChild(makeTextEl("span", "Verifikasi oleh"));
  hasilWrap.appendChild(makeTextEl("strong", "FIONA ANANOVA ALEXANDRA"));
  hasilWrap.appendChild(makeTextEl("span", "27/12/2026 15.32"));
  hasilWrap.appendChild(makeTextEl("span", "Memenuhi Syarat"));
  hDom.document.body.appendChild(hasilWrap);

  await hDom.sendMessage({
    type: "UPDATE_FLOATING_INSPECTOR",
    applicantKey: "3201013003070002",
    applicantNama: "FARHAN MAULANA",
    applicantTglLahir: "2007-03-30",
    jenjang: "SLTA",
    formasi: "Umum",
    mode: "replace",
    docs: { transkrip: { docType: "transkrip_slta", findings: [{ severity: "MS", title: "OK" }] } },
    tmsTemplates: RULES.tms_templates,
  });
  const boxDom = hDom.document
    .getElementById("verdok-pdf-inspector")
    .querySelector('[data-verdok-fi-applicant-field="begalan_info"]');
  assert.ok(boxDom);
  assert.equal(
    boxDom.querySelector(".verdok-fi-begalan-text").textContent,
    "Begalan dari FIONA ANANOVA ALEXANDRA 27/12/2026 15.32"
  );
  assert.equal(boxDom.querySelector('[data-verdok-fi-applicant-field="begalan_status"]').textContent, "MS");

  // 3. SELESAI - TMS multiline + Alasan tidak lulus verifikasi (no KOREKSI)
  const hTmsMulti = createHarness();
  hTmsMulti.document.body.innerText = [
    "#3038126325091111 Verifikasi Administrasi",
    "ISMAIL",
    "27-12-2026",
    "SELESAI - TMS",
    "3201011503050001 - JAKARTA, Tgl Lahir Ijazah :15-03-2005",
    "HASIL VERIFIKASI",
    "Verifikasi oleh :",
    "AHMAD FAUZI",
    "27-12-2026 16.45 WIB",
    "TMS",
    "Alasan tidak lulus verifikasi :",
    "Dokumen tidak terbaca",
    "Belum dilakukan supervisi",
  ].join("\n");
  await hTmsMulti.sendMessage({
    type: "UPDATE_FLOATING_INSPECTOR",
    applicantKey: "3201011503050001",
    applicantNama: "ISMAIL",
    applicantTglLahir: "2005-03-15",
    jenjang: "SLTA",
    formasi: "Umum",
    mode: "replace",
    docs: { transkrip: { docType: "transkrip_slta", findings: [{ severity: "TMS", title: "Cek" }] } },
    tmsTemplates: RULES.tms_templates,
  });
  const boxTmsMulti = hTmsMulti.document
    .getElementById("verdok-pdf-inspector")
    .querySelector('[data-verdok-fi-applicant-field="begalan_info"]');
  assert.ok(boxTmsMulti);
  assert.ok(boxTmsMulti.classList.contains("is-tms"));
  assert.equal(
    boxTmsMulti.querySelector(".verdok-fi-begalan-text").textContent,
    "Begalan dari AHMAD FAUZI 27-12-2026 16.45 WIB"
  );
  assert.equal(boxTmsMulti.querySelector('[data-verdok-fi-applicant-field="begalan_status"]').textContent, "TMS");
});

test("floating inspector treats T. Informatika OCR as matching S-1 TEKNIK INFORMATIKA", async () => {
  const hMatch = createHarness();
  await hMatch.sendMessage({
    type: "UPDATE_FLOATING_INSPECTOR",
    applicantKey: "3201011503050099",
    applicantNama: "RENDI HARDIANSYAH",
    applicantTglLahir: "1993-07-30",
    jenjang: "S-1",
    formasi: "Umum",
    jabatan: "Pranata Komputer Ahli Pertama",
    prodi: "S-1 TEKNIK INFORMATIKA",
    prodiOcrFound: "T. Informatika",
    mode: "replace",
    docs: {
      transkrip: {
        docType: "transkrip",
        checks: {
          prodi_found: "T. Informatika",
          prodi_matches_ref: true,
        },
        findings: [{ severity: "MS", title: 'Prodi di Transkrip Cocok (T. Informatika)' }],
      },
    },
    tmsTemplates: RULES.tms_templates,
  });
  const diffMatch = hMatch.document
    .getElementById("verdok-pdf-inspector")
    .querySelector('[data-verdok-fi-applicant-field="prodi_ocr"]');
  assert.equal(diffMatch, null, "Must NOT show OCR diff warning badge when T. Informatika matches S-1 TEKNIK INFORMATIKA");

  const hDiff = createHarness();
  await hDiff.sendMessage({
    type: "UPDATE_FLOATING_INSPECTOR",
    applicantKey: "3201011503050098",
    applicantNama: "RENDI HARDIANSYAH",
    applicantTglLahir: "1993-07-30",
    jenjang: "S-1",
    formasi: "Umum",
    jabatan: "Pranata Komputer Ahli Pertama",
    prodi: "S-1 TEKNIK INFORMATIKA",
    prodiOcrFound: "T. Mesin",
    mode: "replace",
    docs: {
      transkrip: {
        docType: "transkrip",
        checks: {
          prodi_found: "T. Mesin",
          prodi_matches_ref: false,
        },
        findings: [{ severity: "WARN", title: 'Beda Prodi: Transkrip "T. Mesin" vs SSCASN "S-1 TEKNIK INFORMATIKA"' }],
      },
    },
    tmsTemplates: RULES.tms_templates,
  });
  const diffBadge = hDiff.document
    .getElementById("verdok-pdf-inspector")
    .querySelector('[data-verdok-fi-applicant-field="prodi_ocr"]');
  assert.ok(diffBadge, "Must still show OCR diff badge for genuinely different T. Mesin");
  assert.equal(diffBadge.textContent, "OCR: T. Mesin");
});
