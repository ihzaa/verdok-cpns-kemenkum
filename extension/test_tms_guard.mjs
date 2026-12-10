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

function loadRulesEngine() {
  const sandbox = { window: {} };
  vm.runInNewContext(rulesEngineCode, sandbox);
  return sandbox.window.VerdokRulesEngine;
}

const engine = loadRulesEngine();

test("collectActiveTmsGuardItems extracts Surat Lamaran 2g TMS and ignores 2f/MS/INFO", () => {
  const items = engine.collectActiveTmsGuardItems({
    lamaranData: {
      ok: true,
      corrupt: false,
      doc_type: "surat_lamaran",
      findings: [
        {
          severity: "TMS",
          title: 'Tujuan Surat Salah Instansi: "Mahkamah Agung" (Wajib Kementerian Hukum RI)',
          detail: 'Terbaca instansi "Mahkamah Agung".',
          tms_id: "2g",
        },
        {
          severity: "WARN",
          title: 'Beda Penempatan: "PTP - MAHKAMAH AGUNG RI" != SSCASN "Kementerian Hukum - Kantor Wilayah"',
          detail: "Cek penempatan.",
          tms_id: "2f",
        },
        { severity: "MS", title: "Scan Berwarna Terdeteksi", tms_id: "" },
        { severity: "INFO", title: "Catatan info", tms_id: "" },
      ],
    },
  });

  assert.equal(items.length, 1);
  assert.equal(items[0].cardKind, "surat_lamaran");
  assert.equal(items[0].source, "doc:surat_lamaran");
  assert.equal(items[0].tmsId, "2g");
  assert.equal(items[0].title, 'Tujuan Surat Salah Instansi: "Mahkamah Agung" (Wajib Kementerian Hukum RI)');
  assert.ok(items[0].key);
});

test("collectActiveTmsGuardItems extracts Biodata TMS (usia, prodi 3l, ipk 3j) and ignores Biodata WARNs", () => {
  const items = engine.collectActiveTmsGuardItems({
    usiaChecks: [
      { severity: "TMS", title: "USIA TMS (Terlalu Tua)", detail: "36 thn", tms_id: "3q" },
      { severity: "WARN", title: "PERBEDAAN Tgl Lahir KTP vs Ijazah!", detail: "Cek", tms_id: "" },
    ],
    prodiCheck: { severity: "TMS", title: "Prodi Tidak Cocok", detail: "Tidak sesuai", tms_id: "3l" },
    ipkCheck: { severity: "TMS", title: "IPK TMS (2.50 < 2,75)", detail: "Kurang dari 2,75", tms_id: "3j" },
  });

  assert.equal(items.length, 3);
  assert.deepEqual(
    JSON.parse(JSON.stringify(items)).map((x) => ({ cardKind: x.cardKind, source: x.source, tmsId: x.tmsId })),
    [
      { cardKind: "transkrip", source: "biodata", tmsId: "3q" },
      { cardKind: "transkrip", source: "biodata", tmsId: "3l" },
      { cardKind: "transkrip", source: "biodata", tmsId: "3j" },
    ]
  );

  const warnOnly = engine.collectActiveTmsGuardItems({
    usiaChecks: [{ severity: "WARN", title: "PERBEDAAN Tgl Lahir KTP vs Ijazah!", tms_id: "" }],
    prodiCheck: { severity: "WARN", title: "Prodi Masuk Daftar Pembahasan (Kompulir)", tms_id: "" },
    ipkCheck: { severity: "MS", title: "IPK MS (3.20 >= 2,75)", tms_id: "" },
  });
  assert.equal(warnOnly.length, 0);
});

test("collectActiveTmsGuardItems maps Transkrip TMS (3d/3f/3t/4a/2m) and ignores WARN-only, !ok, and corrupt: true", () => {
  const trItems = engine.collectActiveTmsGuardItems({
    transkripData: {
      ok: true,
      corrupt: false,
      findings: [
        { severity: "TMS", title: "Terdeteksi 'SKL / Sementara'", tms_id: "3f" },
        { severity: "TMS", title: "Bukti Akreditasi PT & Prodi Tidak Terlampir", tms_id: "4a" },
        { severity: "WARN", title: "Cap Stempel Bagian Bawah Tidak Terdeteksi", tms_id: "3g" },
      ],
    },
  });
  assert.equal(trItems.length, 2);
  assert.deepEqual(
    JSON.parse(JSON.stringify(trItems)).map((x) => ({ cardKind: x.cardKind, source: x.source, tmsId: x.tmsId })),
    [
      { cardKind: "transkrip", source: "doc:transkrip", tmsId: "3f" },
      { cardKind: "transkrip", source: "doc:transkrip", tmsId: "4a" },
    ]
  );

  const warnOnlyTr = engine.collectActiveTmsGuardItems({
    transkripData: {
      ok: true,
      corrupt: false,
      findings: [
        { severity: "WARN", title: "Cap Stempel Bagian Bawah Tidak Terdeteksi", tms_id: "3g" },
        { severity: "WARN", title: "Masa Berlaku Akreditasi Perlu Dicek", tms_id: "4b" },
        { severity: "WARN", title: "Potensi Dokumen Buram", tms_id: "3a" },
      ],
    },
  });
  assert.equal(warnOnlyTr.length, 0);

  const corruptTr = engine.collectActiveTmsGuardItems({
    transkripData: {
      ok: false,
      corrupt: true,
      findings: [{ severity: "TMS", title: "File PDF Corrupt", tms_id: "3b" }],
    },
    lamaranData: {
      ok: true,
      corrupt: true,
      findings: [{ severity: "TMS", title: "File PDF Corrupt", tms_id: "2c" }],
    },
  });
  assert.equal(corruptTr.length, 0);
});

test("collectActiveTmsGuardItems handles single docData normalization, ktp ignore, and deduplication", () => {
  const disab = engine.collectActiveTmsGuardItems({
    docType: "disabilitas",
    docData: {
      ok: true,
      corrupt: false,
      findings: [
        { severity: "TMS", title: "Terdeteksi Penerbit Bukan RS/Faskes Pemerintah", tms_id: "6b" },
        { severity: "TMS", title: "Terdeteksi Penerbit Bukan RS/Faskes Pemerintah", tms_id: "6b" },
      ],
    },
  });
  assert.equal(disab.length, 1);
  assert.deepEqual(
    { cardKind: disab[0].cardKind, source: disab[0].source, tmsId: disab[0].tmsId },
    { cardKind: "disabilitas", source: "doc:disabilitas", tmsId: "6b" }
  );

  const sltaDoc = engine.collectActiveTmsGuardItems({
    docType: "transkrip_slta",
    docData: {
      ok: true,
      corrupt: false,
      findings: [{ severity: "TMS", title: "BUKAN SLTA! Terdeteksi Dokumen S-1", tms_id: "3n" }],
    },
  });
  assert.equal(sltaDoc.length, 1);
  assert.equal(sltaDoc[0].cardKind, "transkrip");
  assert.equal(sltaDoc[0].source, "doc:transkrip");

  const akredDoc = engine.collectActiveTmsGuardItems({
    docType: "akreditasi",
    docData: {
      ok: true,
      corrupt: false,
      findings: [{ severity: "TMS", title: "Akreditasi Tidak Sesuai", tms_id: "4d" }],
    },
  });
  assert.equal(akredDoc[0].cardKind, "akreditasi");

  const oapDoc = engine.collectActiveTmsGuardItems({
    docType: "oap",
    docData: {
      ok: true,
      corrupt: false,
      findings: [{ severity: "TMS", title: "Suket OAP Tidak Sesuai", tms_id: "8b" }],
    },
  });
  assert.equal(oapDoc[0].cardKind, "oap");

  const autoDoc = engine.collectActiveTmsGuardItems({
    docType: "auto",
    docData: {
      ok: true,
      corrupt: false,
      doc_type: "surat_lamaran",
      findings: [{ severity: "TMS", title: "Tujuan Salah", tms_id: "2g" }],
    },
  });
  assert.equal(autoDoc[0].cardKind, "surat_lamaran");
  assert.equal(autoDoc[0].source, "doc:surat_lamaran");

  const ktpDoc = engine.collectActiveTmsGuardItems({
    docType: "ktp",
    docData: {
      ok: true,
      corrupt: false,
      findings: [{ severity: "TMS", title: "Hypothetical KTP TMS", tms_id: "1a" }],
    },
  });
  assert.equal(ktpDoc.length, 0);
});

// --- 2. Content Script Unified TMS Guard DOM & Interaction Tests ---

function makeClassList(initial = []) {
  const set = new Set(initial);
  return {
    add(...items) {
      items.forEach((x) => set.add(x));
    },
    remove(...items) {
      items.forEach((x) => set.delete(x));
    },
    contains(x) {
      return set.has(x);
    },
    toggle(x, force) {
      if (force === undefined) {
        if (set.has(x)) {
          set.delete(x);
          return false;
        }
        set.add(x);
        return true;
      }
      if (force) set.add(x);
      else set.delete(x);
      return Boolean(force);
    },
  };
}

function matchesSelector(el, sel) {
  if (!el || !sel) return false;
  if (sel.startsWith("#")) return el.id === sel.slice(1);
  if (sel.startsWith(".")) return el.classList.contains(sel.slice(1));
  if (sel === 'input[type="checkbox"]') return el.tagName === "INPUT" && el.type === "checkbox";
  if (sel === '[role="switch"]') return el.getAttribute("role") === "switch";
  if (sel === '[role="button"]') return el.getAttribute("role") === "button";
  if (sel === "mat-slide-toggle") return el.tagName === "MAT-SLIDE-TOGGLE";
  if (sel === "button" || sel === "a" || sel === "label") return el.tagName === sel.toUpperCase();
  if (sel.startsWith("[")) {
    const m = sel.match(/^\[([^=\]]+)="([^"]+)"\]$/);
    if (m) return el.getAttribute(m[1]) === m[2];
  }
  return el.tagName === sel.toUpperCase();
}

function readNodeText(node) {
  if (!node) return "";
  if (!node.children || node.children.length === 0) {
    return String(node.innerText || node.textContent || "");
  }
  const own = node._html ? String(node.textContent || "") : "";
  const ch = node.children.map((c) => readNodeText(c)).join(" ");
  return [own, ch].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
}

function makeEl(tag, opts = {}) {
  const listeners = { click: [], keydown: [], change: [] };
  const attrs = new Map(Object.entries(opts.attrs || {}));
  const el = {
    tagName: tag.toUpperCase(),
    id: opts.id || "",
    type: opts.type || "",
    checked: Boolean(opts.checked),
    disabled: Boolean(opts.disabled),
    innerText: opts.innerText ?? opts.textContent ?? "",
    textContent: opts.textContent ?? opts.innerText ?? "",
    value: opts.value || "",
    dataset: { ...(opts.dataset || {}) },
    style: { ...(opts.style || {}) },
    className: opts.className || "",
    classList: makeClassList(opts.classes || (opts.className ? opts.className.split(/\s+/).filter(Boolean) : [])),
    children: [],
    parentElement: null,
    offsetParent: opts.hidden ? null : {},
    _document: null,
    _html: "",
    _scrollCalls: 0,
    set innerHTML(v) {
      this._html = String(v || "");
      this.textContent = this._html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      this.innerText = this.textContent;
      if (!this._html) this.children = [];
    },
    get innerHTML() {
      return this._html;
    },
    appendChild(child) {
      child.parentElement = this;
      const setDoc = (node, docRef) => {
        node._document = docRef;
        for (const c of node.children || []) setDoc(c, docRef);
      };
      if (this._document) setDoc(child, this._document);
      this.children.push(child);
      return child;
    },
    prepend(child) {
      child.parentElement = this;
      const setDoc = (node, docRef) => {
        node._document = docRef;
        for (const c of node.children || []) setDoc(c, docRef);
      };
      if (this._document) setDoc(child, this._document);
      this.children.unshift(child);
      return child;
    },
    remove() {
      if (this.parentElement) {
        this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
        this.parentElement = null;
      }
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === "id") this.id = String(v);
    },
    getAttribute(k) {
      if (k === "id" && this.id) return this.id;
      return attrs.has(k) ? attrs.get(k) : null;
    },
    addEventListener(type, fn, capture = false) {
      if (!listeners[type]) listeners[type] = [];
      listeners[type].push({ fn, capture: Boolean(capture) });
    },
    dispatchEvent(evt) {
      evt.target = evt.target || this;
      const chain = [];
      let cur = this;
      while (cur) {
        chain.push(cur);
        cur = cur.parentElement;
      }
      if (this._document) chain.push(this._document);
      for (let i = chain.length - 1; i >= 0; i--) {
        const node = chain[i];
        const list = (node._listeners?.[evt.type] || []).filter((l) => l.capture);
        for (const l of list) {
          l.fn.call(node, evt);
          if (evt._stopImmediate) return !evt.defaultPrevented;
        }
        if (evt._stopProp) return !evt.defaultPrevented;
      }
      for (let i = 0; i < chain.length; i++) {
        const node = chain[i];
        const list = (node._listeners?.[evt.type] || []).filter((l) => !l.capture);
        for (const l of list) {
          l.fn.call(node, evt);
          if (evt._stopImmediate) return !evt.defaultPrevented;
        }
        if (evt._stopProp) break;
      }
      return !evt.defaultPrevented;
    },
    click() {
      const evt = {
        type: "click",
        target: this,
        defaultPrevented: false,
        _stopProp: false,
        _stopImmediate: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {
          this._stopProp = true;
        },
        stopImmediatePropagation() {
          this._stopProp = true;
          this._stopImmediate = true;
        },
      };
      this.dispatchEvent(evt);
      if (!evt.defaultPrevented) {
        if (this.tagName === "INPUT" && this.type === "checkbox" && !this.disabled) {
          this.checked = !this.checked;
        } else if (this.tagName === "LABEL") {
          const innerCb = this.querySelector('input[type="checkbox"]');
          if (innerCb && !innerCb.disabled) {
            innerCb.checked = !innerCb.checked;
          }
        }
        if (typeof opts.onDefaultClick === "function") {
          opts.onDefaultClick(this);
        }
      }
    },
    closest(selector) {
      const parts = selector.split(",").map((s) => s.trim());
      let cur = this;
      while (cur) {
        for (const sel of parts) {
          if (matchesSelector(cur, sel)) return cur;
        }
        cur = cur.parentElement;
      }
      return null;
    },
    querySelectorAll(selector) {
      const out = [];
      const walk = (node) => {
        for (const ch of node.children || []) {
          if (selector.split(",").some((s) => matchesSelector(ch, s.trim()))) {
            out.push(ch);
          }
          walk(ch);
        }
      };
      walk(this);
      return out;
    },
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    },
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement;
      }
      return false;
    },
    focus() {},
    scrollIntoView() {
      this._scrollCalls += 1;
    },
  };
  el._listeners = listeners;
  return el;
}

function buildContentTmsHarness({
  href = "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026/detail",
  nik = "3214165102060003",
  noReg = "3038112421939999",
  nama = "WINDI SRI ASTUTI",
  tglKtpDmy = "13-02-2006",
  tglIjazahDmy = "13-02-2006",
  jabatan = "PENGADMINISTRASI PERKANTORAN",
  prodi = "SLTA SEDERAJAT",
  transkripChecked = false,
  lamaranChecked = false,
  extraCards = [], // e.g. [{ kind: "akreditasi", btnText: "Sertifikat Akreditasi", checked: false }, { kind: "disabilitas", btnText: "Surat Keterangan Disabilitas", checked: false }]
} = {}) {
  let msgHandler = null;
  let submitCalls = 0;
  let draftCalls = 0;

  const doc = {
    _listeners: { click: [], keydown: [] },
    title: "Verifikasi Pelamar",
    head: makeEl("head"),
    body: makeEl("body"),
    addEventListener(type, fn, capture = false) {
      if (!this._listeners[type]) this._listeners[type] = [];
      this._listeners[type].push({ fn, capture: Boolean(capture) });
    },
    getElementById(id) {
      const walk = (node) => {
        if (node.id === id) return node;
        for (const ch of node.children || []) {
          const found = walk(ch);
          if (found) return found;
        }
        return null;
      };
      return walk(this.head) || walk(this.body);
    },
    querySelectorAll(sel) {
      return [...this.head.querySelectorAll(sel), ...this.body.querySelectorAll(sel)];
    },
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    },
    createElement(tag) {
      const el = makeEl(tag);
      el._document = this;
      return el;
    },
    contains(el) {
      return this.body.contains(el) || this.head.contains(el);
    },
  };
  doc.head._document = doc;
  doc.body._document = doc;

  const headerDiv = makeEl("div", {
    innerText: `#${noReg}\n${nama}\n${nik}\nPURWAKARTA, Tgl Lahir Ijazah :${tglIjazahDmy} (20 Tahun), Tgl Lahir KTP :${tglKtpDmy} (20 Tahun) Perempuan`,
  });
  doc.body.appendChild(headerDiv);

  const makeRow = (labelText, valText) => {
    const tr = makeEl("tr");
    const td1 = makeEl("td", { textContent: labelText });
    const td2 = makeEl("td", { textContent: valText });
    Object.defineProperty(td1, "nextElementSibling", { get: () => td2 });
    tr.appendChild(td1);
    tr.appendChild(td2);
    doc.body.appendChild(tr);
  };
  makeRow("Jabatan", jabatan);
  makeRow("Kualifikasi Pendidikan Pada Formasi", prodi);
  makeRow("Jenis Formasi", "UMUM");

  const makeDocCard = (btnText, checked) => {
    const card = makeEl("div", { className: "doc-card" });
    const btn = makeEl("button", { innerText: btnText });
    const label = makeEl("label", { innerText: "Valid" });
    const cb = makeEl("input", { type: "checkbox", checked });
    label.appendChild(cb);
    card.appendChild(btn);
    card.appendChild(label);
    doc.body.appendChild(card);
    return { card, btn, label, cb };
  };

  const tr = makeDocCard("Transkrip atau Daftar Nilai Asli", transkripChecked);
  const sl = makeDocCard("Surat Lamaran dan Surat Pernyataan", lamaranChecked);
  const extras = {};
  for (const ex of extraCards) {
    extras[ex.kind] = makeDocCard(ex.btnText, Boolean(ex.checked));
  }

  const footer = makeEl("div", { className: "footer-actions" });
  const submitBtn = makeEl("button", {
    innerText: "SUBMIT VERIFIKASI",
    onDefaultClick: () => {
      submitCalls += 1;
    },
  });
  const submitSpan = makeEl("span", { innerText: "SUBMIT VERIFIKASI" });
  submitBtn.appendChild(submitSpan);
  const draftBtn = makeEl("button", {
    innerText: "SIMPAN DRAF",
    onDefaultClick: () => {
      draftCalls += 1;
    },
  });
  footer.appendChild(draftBtn);
  footer.appendChild(submitBtn);
  doc.body.appendChild(footer);

  Object.defineProperty(doc.body, "innerText", {
    get() {
      const parts = [];
      const walk = (n) => {
        if (n.id === "verdok-age-guard-banner" || n.id === "verdok-age-guard-modal") return;
        if (n.children.length === 0 && (n.innerText || n.textContent)) {
          parts.push(n.innerText || n.textContent);
        }
        for (const ch of n.children || []) walk(ch);
      };
      walk(this);
      return parts.join("\n");
    },
  });

  const sandbox = {
    window: { location: { href }, addEventListener() {} },
    document: doc,
    location: { href },
    chrome: {
      storage: { local: { get(_k, cb) { cb?.({}); }, set() {}, remove() {} } },
      runtime: {
        onMessage: {
          addListener(fn) {
            msgHandler = fn;
          },
        },
        sendMessage: async () => ({ ok: true }),
      },
    },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    URL: class {
      constructor(u) {
        this.href = u;
      }
      static revokeObjectURL() {}
    },
    KeyboardEvent: class {
      constructor(t, o = {}) {
        this.type = t;
        this.key = o.key || "";
      }
    },
    Event: class {
      constructor(t, o = {}) {
        this.type = t;
        Object.assign(this, o);
      }
    },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  };
  vm.runInNewContext(contentCode, sandbox);

  const dispatch = (msg) =>
    new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`Unhandled message: ${msg?.type}`)), 100);
      const handled = msgHandler(msg, {}, (resp) => {
        clearTimeout(t);
        resolve(resp);
      });
      if (!handled) {
        clearTimeout(t);
        reject(new Error(`Unhandled message: ${msg?.type}`));
      }
    });

  return {
    doc,
    sandbox,
    dispatch,
    trCard: tr.card,
    trBtn: tr.btn,
    trLabel: tr.label,
    trCb: tr.cb,
    slCard: sl.card,
    slBtn: sl.btn,
    slLabel: sl.label,
    slCb: sl.cb,
    extras,
    submitBtn,
    submitSpan,
    draftBtn,
    getSubmitCalls: () => submitCalls,
    getDraftCalls: () => draftCalls,
    setApplicant({ newHref, newNik, newNama = nama, newTglKtp = tglKtpDmy, newTglIjazah = tglIjazahDmy }) {
      if (newHref) {
        sandbox.window.location.href = newHref;
        sandbox.location.href = newHref;
      }
      headerDiv.innerText = `#${noReg}\n${newNama}\n${newNik || nik}\nPURWAKARTA, Tgl Lahir Ijazah :${newTglIjazah} (20 Tahun), Tgl Lahir KTP :${newTglKtp} (20 Tahun) Perempuan`;
    },
  };
}

test("Screenshot 2g scenario: Surat Lamaran TMS guards Surat Lamaran Valid toggle & SUBMIT without blocking clean Transkrip", async () => {
  const h = buildContentTmsHarness({
    nik: "3214165102060003",
    transkripChecked: true,
    lamaranChecked: false,
  });

  const ctxRes = await h.dispatch({
    type: "SET_PAGE_TMS_GUARD_CONTEXT",
    applicantKey: "3214165102060003",
    mode: "replace",
    jenjang: "SLTA",
    tmsItems: [
      {
        key: "doc:surat_lamaran|surat_lamaran|2g|salah",
        source: "doc:surat_lamaran",
        cardKind: "surat_lamaran",
        tmsId: "2g",
        title: 'Tujuan Surat Salah Instansi: "Mahkamah Agung" (Wajib Kementerian Hukum RI)',
        detail: "Wajib Kementerian Hukum RI.",
      },
    ],
  });

  assert.equal(ctxRes.ok, true);
  assert.equal(ctxRes.guard.blocked, true);
  assert.equal(ctxRes.guard.ageBlocked, false);
  assert.ok(ctxRes.guard.affectedKinds.includes("surat_lamaran"));

  const banner = h.doc.getElementById("verdok-age-guard-banner");
  assert.ok(banner, "Sticky red banner must appear for non-age TMS");
  assert.match(banner.textContent, /Surat Lamaran/i);
  assert.match(banner.textContent, /2g/i);

  // Clean Transkrip card is NOT blocked when turning OFF or ON
  h.trCb.click();
  assert.equal(h.trCb.checked, false);
  h.trCb.click();
  assert.equal(h.trCb.checked, true);
  assert.equal(h.doc.getElementById("verdok-age-guard-modal"), null);

  // Attempting to mark Surat Lamaran Valid -> HELD by modal!
  h.slCb.click();
  assert.equal(h.slCb.checked, false);
  const toggleModal = h.doc.getElementById("verdok-age-guard-modal");
  assert.ok(toggleModal, "Modal must block toggling Surat Lamaran Valid");
  assert.match(readNodeText(toggleModal), /Surat Lamaran/i);
  assert.match(readNodeText(toggleModal), /Mahkamah Agung/);
  h.doc.getElementById("verdok-age-btn-hold").click();
  assert.equal(h.doc.getElementById("verdok-age-guard-modal"), null);

  // Explicit override on Surat Lamaran toggle allows toggling ON, yet SUBMIT VERIFIKASI is STILL HELD!
  h.slLabel.click();
  assert.ok(h.doc.getElementById("verdok-age-guard-modal"));
  h.doc.getElementById("verdok-age-btn-override").click();
  assert.equal(h.slCb.checked, true);

  // Even if Transkrip is turned Tidak Valid while offending Surat Lamaran is still Valid -> SUBMIT MUST STILL BE HELD!
  h.trCb.click();
  assert.equal(h.trCb.checked, false);
  h.submitSpan.click();
  assert.equal(h.getSubmitCalls(), 0, "Submit must be held while Surat Lamaran TMS card is Valid");
  assert.ok(h.doc.getElementById("verdok-age-guard-modal"));
  h.doc.getElementById("verdok-age-btn-hold").click();
  assert.ok(h.slCard._scrollCalls >= 1, "Hold on Submit must scroll to offending Surat Lamaran card");

  // Turning Surat Lamaran OFF (Valid -> Tidak Valid) is NEVER blocked
  h.slCb.click();
  assert.equal(h.slCb.checked, false);
  assert.equal(h.doc.getElementById("verdok-age-guard-modal"), null);

  // Re-check Transkrip Valid (MS), keep Surat Lamaran Tidak Valid (TMS) -> SUBMIT proceeds smoothly!
  h.trCb.click();
  assert.equal(h.trCb.checked, true);
  h.submitBtn.click();
  assert.equal(h.getSubmitCalls(), 1, "Submit must succeed once Surat Lamaran is Tidak Valid");
});

test("MDC mat-slide-toggle on Surat Lamaran blocks turning ON and allows turning OFF", async () => {
  const h = buildContentTmsHarness({ nik: "3214165102060004" });
  h.slLabel.remove();
  const matToggle = makeEl("mat-slide-toggle");
  let switchClicks = 0;
  const swBtn = makeEl("button", {
    attrs: { role: "switch", "aria-checked": "false" },
    onDefaultClick: (el) => {
      switchClicks += 1;
      el.setAttribute("aria-checked", el.getAttribute("aria-checked") === "true" ? "false" : "true");
    },
  });
  const mdcLabel = makeEl("label", {
    innerText: "Valid",
    onDefaultClick: () => swBtn.click(),
  });
  matToggle.appendChild(swBtn);
  matToggle.appendChild(mdcLabel);
  h.slCard.appendChild(matToggle);

  await h.dispatch({
    type: "SET_PAGE_TMS_GUARD_CONTEXT",
    applicantKey: "3214165102060004",
    mode: "replace",
    tmsItems: [
      {
        key: "doc:surat_lamaran|surat_lamaran|2g|salah",
        source: "doc:surat_lamaran",
        cardKind: "surat_lamaran",
        tmsId: "2g",
        title: "Tujuan Surat Salah Instansi",
        detail: "",
      },
    ],
  });

  mdcLabel.click();
  assert.equal(swBtn.getAttribute("aria-checked"), "false");
  assert.equal(switchClicks, 0);
  assert.ok(h.doc.getElementById("verdok-age-guard-modal"));
  h.doc.getElementById("verdok-age-btn-hold").click();

  swBtn.setAttribute("aria-checked", "true");
  mdcLabel.click();
  assert.equal(swBtn.getAttribute("aria-checked"), "false");
  assert.equal(h.doc.getElementById("verdok-age-guard-modal"), null);
});

test("SET_DOC_VALID and SET_SURAT_LAMARAN_VALID defense-in-depth enforce per-card TMS blocks", async () => {
  const h = buildContentTmsHarness({ nik: "3214165102060005", transkripChecked: false, lamaranChecked: false });

  // Only Surat Lamaran is TMS -> SET_DOC_VALID on Transkrip succeeds, SET_SURAT_LAMARAN_VALID refuses!
  await h.dispatch({
    type: "SET_PAGE_TMS_GUARD_CONTEXT",
    applicantKey: "3214165102060005",
    mode: "replace",
    tmsItems: [
      {
        key: "doc:surat_lamaran|surat_lamaran|2g|salah",
        source: "doc:surat_lamaran",
        cardKind: "surat_lamaran",
        tmsId: "2g",
        title: "Tujuan Surat Salah Instansi",
        detail: "",
      },
    ],
  });

  const trResp = await h.dispatch({ type: "SET_DOC_VALID", buttonText: "Transkrip atau Daftar Nilai Asli" });
  assert.equal(trResp.ok, true);
  assert.equal(h.trCb.checked, true);

  const slResp = await h.dispatch({ type: "SET_SURAT_LAMARAN_VALID", buttonText: "Surat Lamaran dan Surat Pernyataan" });
  assert.equal(slResp.ok, false);
  assert.equal(slResp.blockedByTmsGuard, true);
  assert.equal(h.slCb.checked, false);

  // Now Transkrip also becomes TMS (e.g. IPK < 2.75 3j) -> SET_DOC_VALID refuses!
  const h2 = buildContentTmsHarness({ nik: "3214165102060006", transkripChecked: false, lamaranChecked: false });
  await h2.dispatch({
    type: "SET_PAGE_TMS_GUARD_CONTEXT",
    applicantKey: "3214165102060006",
    mode: "replace",
    tmsItems: [
      {
        key: "biodata|transkrip|3j|ipk",
        source: "biodata",
        cardKind: "transkrip",
        tmsId: "3j",
        title: "IPK TMS (2.40 < 2,75)",
        detail: "",
      },
    ],
  });
  const trBlocked = await h2.dispatch({ type: "SET_DOC_VALID", buttonText: "Transkrip atau Daftar Nilai Asli" });
  assert.equal(trBlocked.ok, false);
  assert.equal(trBlocked.blockedByTmsGuard, true);
  assert.equal(trBlocked.blockedByAgeGuard, false);
  assert.equal(h2.trCb.checked, false);

  // Clean Surat Lamaran still allowed by SET_SURAT_LAMARAN_VALID
  const slOk = await h2.dispatch({ type: "SET_SURAT_LAMARAN_VALID", buttonText: "Surat Lamaran dan Surat Pernyataan" });
  assert.equal(slOk.ok, true);
  assert.equal(h2.slCb.checked, true);
});

test("merge_source preserves other sources, akreditasi resolves standalone vs transkrip fallback, disabilitas 6b works, and empty/switch/list resets safely", async () => {
  // 1) merge_source & disabilitas + akreditasi standalone card
  const h = buildContentTmsHarness({
    nik: "3214165102060007",
    extraCards: [
      { kind: "akreditasi", btnText: "Sertifikat Akreditasi PT", checked: false },
      { kind: "disabilitas", btnText: "Surat Keterangan Disabilitas", checked: false },
    ],
  });

  await h.dispatch({
    type: "SET_PAGE_TMS_GUARD_CONTEXT",
    applicantKey: "3214165102060007",
    mode: "merge_source",
    source: "biodata",
    tmsItems: [{ key: "b1", source: "biodata", cardKind: "transkrip", tmsId: "3l", title: "Prodi TMS", detail: "" }],
  });
  await h.dispatch({
    type: "SET_PAGE_TMS_GUARD_CONTEXT",
    applicantKey: "3214165102060007",
    mode: "merge_source",
    source: "doc:disabilitas",
    tmsItems: [{ key: "d1", source: "doc:disabilitas", cardKind: "disabilitas", tmsId: "6b", title: "Klinik Swasta", detail: "" }],
  });
  await h.dispatch({
    type: "SET_PAGE_TMS_GUARD_CONTEXT",
    applicantKey: "3214165102060007",
    mode: "merge_source",
    source: "doc:akreditasi",
    tmsItems: [{ key: "a1", source: "doc:akreditasi", cardKind: "akreditasi", tmsId: "4d", title: "Akred Prodi Beda", detail: "" }],
  });

  // Empty applicantKey must NOT overwrite/match active applicant!
  await h.dispatch({
    type: "SET_PAGE_TMS_GUARD_CONTEXT",
    applicantKey: "",
    mode: "replace",
    tmsItems: [],
  });

  const st = await h.dispatch({ type: "GET_PAGE_TMS_GUARD_STATUS" });
  assert.equal(st.guard.blocked, true);
  assert.deepEqual(
    JSON.parse(JSON.stringify(st.guard.affectedKinds)).sort(),
    ["akreditasi", "disabilitas", "transkrip"]
  );

  // Disabilitas toggle is blocked; standalone akreditasi toggle is blocked
  h.extras.disabilitas.cb.click();
  assert.equal(h.extras.disabilitas.cb.checked, false);
  assert.ok(h.doc.getElementById("verdok-age-guard-modal"));
  h.doc.getElementById("verdok-age-btn-hold").click();

  h.extras.akreditasi.cb.click();
  assert.equal(h.extras.akreditasi.cb.checked, false);
  assert.ok(h.doc.getElementById("verdok-age-guard-modal"));
  h.doc.getElementById("verdok-age-btn-hold").click();

  // Bypass Submit when Transkrip is Valid (TMS), then sequential scan adds Surat Lamaran 2g (also Valid) -> submit bypass must reset!
  h.trCb.checked = true;
  h.draftBtn.click();
  assert.equal(h.getDraftCalls(), 0);
  h.doc.getElementById("verdok-age-btn-override").click();
  assert.equal(h.getDraftCalls(), 1);

  h.slCb.checked = true;
  await h.dispatch({
    type: "SET_PAGE_TMS_GUARD_CONTEXT",
    applicantKey: "3214165102060007",
    mode: "merge_source",
    source: "doc:surat_lamaran",
    tmsItems: [{ key: "s1", source: "doc:surat_lamaran", cardKind: "surat_lamaran", tmsId: "2g", title: "Salah Instansi", detail: "" }],
  });
  h.draftBtn.click();
  assert.equal(h.getDraftCalls(), 1, "Newly discovered TMS must invalidate previous submit bypass");
  assert.ok(h.doc.getElementById("verdok-age-guard-modal"));
  h.doc.getElementById("verdok-age-btn-hold").click();

  // Leaving /detail to list and reopening SAME applicant clears stale context & bypass!
  h.setApplicant({
    newHref: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026",
  });
  const listSt = await h.dispatch({ type: "GET_PAGE_TMS_GUARD_STATUS" });
  assert.equal(listSt.guard.blocked, false);
  assert.equal(h.doc.getElementById("verdok-age-guard-banner"), null);

  h.setApplicant({
    newHref: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026/detail",
    newNik: "3214165102060007",
  });
  const reenterSt = await h.dispatch({ type: "GET_PAGE_TMS_GUARD_STATUS" });
  assert.equal(reenterSt.guard.blocked, false, "Returning from list must start clean without stale context");

  // 2) Akreditasi TMS fallback to transkrip when NO standalone akreditasi card exists on page
  const hNoAkred = buildContentTmsHarness({ nik: "3214165102060008" });
  await hNoAkred.dispatch({
    type: "SET_PAGE_TMS_GUARD_CONTEXT",
    applicantKey: "3214165102060008",
    mode: "replace",
    tmsItems: [{ key: "a2", source: "doc:akreditasi", cardKind: "akreditasi", tmsId: "4a", title: "Akred Tidak Terlampir", detail: "" }],
  });
  const stFallback = await hNoAkred.dispatch({ type: "GET_PAGE_TMS_GUARD_STATUS" });
  assert.ok(stFallback.guard.affectedKinds.includes("transkrip"), "akreditasi TMS must fall back to transkrip card when standalone akreditasi card is absent");
  hNoAkred.trCb.click();
  assert.equal(hNoAkred.trCb.checked, false);
  assert.ok(hNoAkred.doc.getElementById("verdok-age-guard-modal"));
});

// --- 3. Sidepanel E2E Guard Sync Tests ---

function buildSidepanelGuardHarness({
  tabUrl = "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026/detail",
  initialStorage = {},
  pageData = null,
  onMessage = null,
  onFetch = null,
} = {}) {
  const elements = new Map();
  const makeSpEl = (id = "", tag = "div") => {
    const el = makeEl(tag, { id });
    el.listeners = {};
    el.options = [];
    el.addEventListener = (evt, fn) => {
      el.listeners[evt] = el.listeners[evt] || [];
      el.listeners[evt].push(fn);
    };
    el.click = () => {
      for (const fn of el.listeners.click || []) fn({ target: el });
    };
    return el;
  };
  const getEl = (id) => {
    if (!elements.has(id)) {
      const el = makeSpEl(id);
      if (id === "chkAutoValidTranskrip") el.checked = true;
      if (id === "chkAutoValidLamaran") el.checked = true;
      if (id === "chkAutoSelectTms") el.checked = true;
      if (id === "chkAutoHighlightDocs") el.checked = false;
      if (id === "chkSkipClosedApplicant") el.checked = true;
      if (id === "chkAutoNotifSound") el.checked = false;
      if (id === "chkS1TmsHunt") el.checked = false;
      if (id === "chkS1TmsHunt1Page") el.checked = true;
      if (id === "chkS1TmsHuntBiodata") el.checked = true;
      if (id === "chkS1MsHunt") el.checked = false;
      if (id === "chkS1MsHuntStrictProdiIpk") el.checked = true;
      if (id === "chkS1MsHuntStrictLamaran") el.checked = false;
      if (id === "inFormasi") el.value = "Umum";
      if (id === "inJenjang") el.value = "SLTA";
      elements.set(id, el);
    }
    return elements.get(id);
  };

  class MockFormData {
    constructor() { this.map = new Map(); }
    append(k, v) { this.map.set(k, v); }
    get(k) { return this.map.get(k); }
  }
  class MockFile {
    constructor(parts, name, opts = {}) { this.parts = parts; this.name = name; this.type = opts.type || ""; }
  }

  let intervalCb = null;
  const sentMessages = [];
  const analyzeCalls = [];
  const storageState = { ...initialStorage };

  const sandbox = {
    FormData: MockFormData,
    File: MockFile,
    Uint8Array,
    ArrayBuffer,
    atob: (b64) => Buffer.from(b64, "base64").toString("binary"),
    btoa: (str) => Buffer.from(str, "binary").toString("base64"),
    window: { RULES_2026: RULES },
    document: {
      getElementById: (id) => getEl(id),
      createElement: (tag) => makeSpEl("", tag),
      querySelectorAll: () => [],
    },
    AbortController,
    AbortSignal: { timeout: () => undefined },
    chrome: {
      runtime: { getURL: (p) => p, onMessage: { addListener: () => {} } },
      storage: {
        local: { get: (_k, cb) => cb?.({ ...storageState }), set: (o) => Object.assign(storageState, o), remove: (k) => delete storageState[k] },
        onChanged: { addListener: () => {} },
      },
      tabs: {
        query: async () => [{ id: 88, url: tabUrl }],
        sendMessage: async (_tabId, msg) => {
          sentMessages.push(msg);
          if (onMessage) {
            const custom = await onMessage(msg);
            if (custom !== undefined) return custom;
          }
          if (msg.type === "GET_SSCASN_PAGE_STATE") {
            return {
              ok: true,
              state: {
                pageType: "detail",
                detailReady: true,
                applicantKey: pageData?.nik || pageData?.no_register || "",
                isS1Detail: true,
                isSltaDetail: true,
                pageData,
              },
            };
          }
          if (msg.type === "EXTRACT_SSCASN_DATA") return { ok: true, data: pageData };
          if (msg.type === "EXPAND_KTP_SECTION") return { ok: true, expanded: true, ktpImgUrl: "https://verifikasi-sscasn.bkn.go.id/ktp.jpg" };
          if (msg.type === "FETCH_DOC_BLOB") return { ok: true, base64: "R1BL", contentType: "image/jpeg" };
          if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") {
            const tag = encodeURIComponent(msg.buttonText || "doc");
            return {
              ok: true,
              base64: "JVBERi0xLjQ=",
              contentType: "application/pdf",
              sourceUrl: `blob:https://verifikasi-sscasn.bkn.go.id/${tag}`,
            };
          }
          if (msg.type === "SET_DOC_VALID") return { ok: true, toggled: true, alreadyValid: false };
          if (msg.type === "SET_SURAT_LAMARAN_VALID") return { ok: true, toggled: true, alreadyValid: false };
          if (msg.type === "SELECT_DOC_TMS_REASON") return { ok: true, selected: msg.optionText, alreadySelected: false };
          if (msg.type === "EXIT_DETAIL_TO_LIST") return { ok: true, method: "button" };
          return { ok: true };
        },
      },
      scripting: { executeScript: async () => {} },
      },
    fetch: async (url, init) => {
      const u = String(url);
      if (u.startsWith("data:")) return { ok: true, blob: async () => ({ size: u.length }) };
      if (u.includes("rules_2026.json")) return { ok: true, json: async () => RULES };
      if (u.endsWith("/health")) return { ok: true, json: async () => ({ status: "ok", warmed: true, engine: "paddle" }) };
      if (u.endsWith("/pelamar/status")) return { ok: true, json: async () => ({ loaded: false }) };
      if (u.endsWith("/pelamar/lookup")) return { ok: true, json: async () => ({ loaded: false, results: {} }) };
      if (onFetch) {
        const custom = await onFetch(u, init);
        if (custom !== undefined) return custom;
      }
      if (u.endsWith("/analyze")) {
        const dt = init?.body?.get?.("doc_type");
        analyzeCalls.push(dt);
        return { ok: true, json: async () => ({ ok: true, doc_type: dt, page_count: 1, findings: [] }) };
      }
      return { ok: true, json: async () => ({ ok: true }) };
    },
    setTimeout,
    clearTimeout,
    setInterval: (fn, ms) => {
      if (ms > 0 && ms < 1000) intervalCb = fn;
      return 1;
    },
    clearInterval: () => { intervalCb = null; },
    performance: { now: () => 100 },
  };

  vm.runInNewContext(rulesEngineCode, sandbox);
  vm.runInNewContext(sidepanelCode, sandbox);

  return {
    getEl,
    sentMessages,
    analyzeCalls,
    waitInit: () => new Promise((r) => setTimeout(r, 30)),
    tick: async () => {
      if (intervalCb) await intervalCb();
    },
  };
}

test("sidepanel Mode Cepat SLTA pushes SET_PAGE_TMS_GUARD_CONTEXT (2g only, not 2f WARN) BEFORE SET_DOC_VALID", async () => {
  const pageData = {
    nik: "3214165102060003",
    no_register: "3038112421939999",
    nama: "WINDI SRI ASTUTI",
    tgl_lahir_ktp: "2006-02-13",
    tgl_lahir_ijazah: "2006-02-13",
    jabatan: "PENGADMINISTRASI PERKANTORAN",
    prodi: "SLTA SEDERAJAT",
    formasi: "Umum",
    docs: [
      { docType: "transkrip", mode: "modal_button", buttonText: "Transkrip atau Daftar Nilai Asli", label: "Transkrip" },
      { docType: "surat_lamaran", mode: "modal_button", buttonText: "Surat Lamaran dan Surat Pernyataan", label: "Surat Lamaran" },
    ],
  };

  const h = buildSidepanelGuardHarness({
    pageData,
    onFetch: async (url, init) => {
      if (!url.endsWith("/analyze")) return undefined;
      const dt = init.body.get("doc_type");
      if (dt === "ktp") {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            doc_type: "ktp",
            page_count: 1,
            identity: { nik: "3214165102060003", nama: "WINDI SRI ASTUTI", tgl_lahir: "2006-02-13" },
            cross_check: { has_mismatch: false, fields: { nik: { status: "match" }, nama: { status: "match" }, tgl_lahir: { status: "match" } } },
            findings: [{ severity: "MS", title: "OCR e-KTP Terbaca", tms_id: "" }],
          }),
        };
      }
      if (dt === "transkrip_slta") {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            doc_type: "transkrip_slta",
            page_count: 1,
            identity: { nama: "WINDI SRI ASTUTI", tgl_lahir: "2006-02-13" },
            cross_check: { has_mismatch: false, fields: { nama: { status: "match" }, tgl_lahir: { status: "match" } } },
            checks: { title_ok: true, title_matched: "Transkrip Nilai", bottom_stamp: true, legalisir_detected: false },
            findings: [{ severity: "MS", title: "Scan Berwarna Terdeteksi", tms_id: "" }],
          }),
        };
      }
      if (dt === "surat_lamaran") {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            doc_type: "surat_lamaran",
            page_count: 2,
            identity: { nik: "3214165102060003", nama: "WINDI SRI ASTUTI", tgl_lahir: "2006-02-13" },
            cross_check: { has_mismatch: false, fields: { nik: { status: "match" }, nama: { status: "match" }, tgl_lahir: { status: "match" } } },
            checks: { tujuan_status: "tms" },
            surat_lamaran_auth: { eligible_auto_valid: false, meterai: { confidence: "high", kind: "e_meterai" }, signature: { confidence: "high", kind: "wet", ink_color: "black" } },
            findings: [
              { severity: "TMS", title: 'Tujuan Surat Salah Instansi: "Mahkamah Agung" (Wajib Kementerian Hukum RI)', tms_id: "2g" },
              { severity: "WARN", title: 'Beda Penempatan: "PTP - MAHKAMAH AGUNG RI"', tms_id: "2f" },
            ],
          }),
        };
      }
      return undefined;
    },
  });

  await h.waitInit();
  // init() must NOT have pushed any guard context when applicantKey was empty
  assert.equal(
    h.sentMessages.some((m) => m.type === "SET_PAGE_TMS_GUARD_CONTEXT" || m.type === "SET_PAGE_AGE_GUARD_CONTEXT"),
    false,
    "init() with empty applicantKey must not push guard context"
  );

  await h.getEl("btnQuickSlta").listeners.click[0]();

  const tmsMsgIdx = h.sentMessages.findIndex((m) => m.type === "SET_PAGE_TMS_GUARD_CONTEXT" && m.mode === "replace");
  const docValidIdx = h.sentMessages.findIndex((m) => m.type === "SET_DOC_VALID");
  assert.ok(tmsMsgIdx >= 0, "Mode Cepat SLTA must send SET_PAGE_TMS_GUARD_CONTEXT with mode='replace'");
  assert.ok(docValidIdx > tmsMsgIdx, "SET_PAGE_TMS_GUARD_CONTEXT must arrive BEFORE SET_DOC_VALID");

  const tmsMsg = h.sentMessages[tmsMsgIdx];
  assert.equal(tmsMsg.applicantKey, "3214165102060003");
  assert.deepEqual(
    JSON.parse(JSON.stringify(tmsMsg.tmsItems)).map((x) => ({ cardKind: x.cardKind, tmsId: x.tmsId })),
    [{ cardKind: "surat_lamaran", tmsId: "2g" }]
  );
  assert.equal(h.sentMessages.some((m) => m.type === "SET_SURAT_LAMARAN_VALID"), false);
});

test("sidepanel Mode Cepat S-1 pushes Prodi/IPK/Transkrip/Lamaran TMS (ignoring prodiOcrCheck-only & WARNs) and respects deferPageMutations", async () => {
  const baseS1Page = {
    nik: "3273011910990001",
    no_register: "3038112421930001",
    nama: "BUDI SANTOSO",
    tgl_lahir_ktp: "1999-10-19",
    tgl_lahir_ijazah: "1999-10-19",
    jabatan: "Analis Hukum Ahli Pertama",
    prodi: "S-1 Hukum",
    ipk: "3.50",
    formasi: "Umum",
    docs: [
      { docType: "transkrip", mode: "modal_button", buttonText: "Transkrip atau Daftar Nilai Asli", label: "Transkrip" },
      { docType: "surat_lamaran", mode: "modal_button", buttonText: "Surat Lamaran dan Surat Pernyataan", label: "Surat Lamaran" },
    ],
  };

  // Part A: Normal Mode Cepat S-1 where SSCASN prodiCheck is MS ('S-1 Hukum'), OCR prodi_found is 'Hukum Ekonomi Syariah' (NOT pushed!),
  // while Transkrip has 4a TMS and Lamaran has 2g TMS
  const hNormal = buildSidepanelGuardHarness({
    pageData: baseS1Page,
    onFetch: async (url, init) => {
      if (!url.endsWith("/analyze")) return undefined;
      const dt = init.body.get("doc_type");
      if (dt === "ktp") {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            doc_type: "ktp",
            identity: { nik: "3273011910990001", nama: "BUDI SANTOSO", tgl_lahir: "1999-10-19" },
            cross_check: { has_mismatch: false, fields: { nik: { status: "match" }, nama: { status: "match" }, tgl_lahir: { status: "match" } } },
            findings: [{ severity: "MS", title: "KTP OK", tms_id: "" }],
          }),
        };
      }
      if (dt === "transkrip") {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            doc_type: "transkrip",
            page_count: 1,
            ipk_found: 3.5,
            identity: { nama: "BUDI SANTOSO", tgl_lahir: "1999-10-19" },
            cross_check: { has_mismatch: false, fields: { nama: { status: "match" }, tgl_lahir: { status: "match" } } },
            checks: {
              title_ok: true,
              bottom_stamp: true,
              transkrip_color: true,
              prodi_found: "Hukum Ekonomi Syariah",
              prodi_matches_ref: false,
              ipk_found: 3.5,
              ipk_matches_ref: true,
              akred_present: false,
            },
            findings: [
              { severity: "TMS", title: "Bukti Akreditasi PT & Prodi Tidak Terlampir", tms_id: "4a" },
              { severity: "WARN", title: "Beda Prodi: Hukum Ekonomi Syariah", tms_id: "3k" },
            ],
          }),
        };
      }
      if (dt === "surat_lamaran") {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            doc_type: "surat_lamaran",
            page_count: 2,
            identity: { nik: "3273011910990001", nama: "BUDI SANTOSO", tgl_lahir: "1999-10-19" },
            cross_check: { has_mismatch: false, fields: { nik: { status: "match" }, nama: { status: "match" }, tgl_lahir: { status: "match" } } },
            checks: { tujuan_status: "tms" },
            surat_lamaran_auth: { eligible_auto_valid: false, meterai: { confidence: "high", kind: "e_meterai" }, signature: { confidence: "high", kind: "wet", ink_color: "black" } },
            findings: [{ severity: "TMS", title: "Tujuan Surat Salah Instansi", tms_id: "2g" }],
          }),
        };
      }
      return undefined;
    },
  });

  await hNormal.waitInit();
  hNormal.getEl("btnModeS1").listeners.click[0]();
  await hNormal.getEl("btnQuickSlta").listeners.click[0]();

  const replaceMsg = hNormal.sentMessages.find((m) => m.type === "SET_PAGE_TMS_GUARD_CONTEXT" && m.mode === "replace");
  assert.ok(replaceMsg, "Mode Cepat S-1 must send SET_PAGE_TMS_GUARD_CONTEXT");
  assert.deepEqual(
    JSON.parse(JSON.stringify(replaceMsg.tmsItems)).map((x) => ({ cardKind: x.cardKind, tmsId: x.tmsId })),
    [
      { cardKind: "transkrip", tmsId: "4a" },
      { cardKind: "surat_lamaran", tmsId: "2g" },
    ]
  );

  // Part B: S-1 MS Hunt skip path (deferPageMutations: true, Lamaran 2g causes skip) must send ZERO guard messages!
  const hHuntSkip = buildSidepanelGuardHarness({
    initialStorage: { autoMode: "s1", s1TmsHuntEnabled: false, s1MsHuntEnabled: true },
    pageData: baseS1Page,
    onFetch: async (url, init) => {
      if (url.endsWith("/pdf-page-count")) return { ok: true, json: async () => ({ ok: true, page_count: 2, is_pdf: true }) };
      if (!url.endsWith("/analyze")) return undefined;
      const dt = init.body.get("doc_type");
      if (dt === "transkrip") {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            doc_type: "transkrip",
            page_count: 2,
            ipk_found: 3.5,
            identity: { nama: "BUDI SANTOSO", tgl_lahir: "1999-10-19" },
            cross_check: { has_mismatch: false, fields: { nama: { status: "match" }, tgl_lahir: { status: "match" } } },
            checks: {
              title_ok: true,
              bottom_stamp: true,
              transkrip_color: true,
              prodi_found: "Ilmu Hukum",
              prodi_matches_ref: true,
              ipk_found: 3.5,
              ipk_matches_ref: true,
              grad_date_found: "2023-07-15",
              akred_grad_exact: true,
              akred_present: true,
              akred_pt_ok: true,
              akred_prodi_ok: true,
              akred_pt_checked: true,
              akred_pt_matches_ref: true,
              akred_prodi_checked: true,
              akred_prodi_matches_ref: true,
              akred_source_ok: true,
              akred_validity: "valid",
              akred_ranges: [["2020-01-01", "2025-01-01"]],
            },
            findings: [{ severity: "MS", title: "Transkrip & Akred OK", tms_id: "" }],
          }),
        };
      }
      if (dt === "ktp") {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            doc_type: "ktp",
            identity: { nik: "3273011910990001", nama: "BUDI SANTOSO", tgl_lahir: "1999-10-19" },
            cross_check: { has_mismatch: false, fields: { nik: { status: "match" }, nama: { status: "match" }, tgl_lahir: { status: "match" } } },
            findings: [{ severity: "MS", title: "KTP OK", tms_id: "" }],
          }),
        };
      }
      if (dt === "surat_lamaran") {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            doc_type: "surat_lamaran",
            page_count: 2,
            identity: { nik: "3273011910990001", nama: "BUDI SANTOSO", tgl_lahir: "1999-10-19" },
            cross_check: { has_mismatch: false, fields: { nik: { status: "match" }, nama: { status: "match" }, tgl_lahir: { status: "match" } } },
            checks: { tujuan_status: "tms" },
            surat_lamaran_auth: { eligible_auto_valid: false, meterai: { confidence: "high", kind: "e_meterai" }, signature: { confidence: "high", kind: "wet", ink_color: "black" } },
            findings: [{ severity: "TMS", title: "Tujuan Surat Salah Instansi", tms_id: "2g" }],
          }),
        };
      }
      return undefined;
    },
  });

  await hHuntSkip.waitInit();
  hHuntSkip.getEl("btnToggleAutoSlta").listeners.click[0]();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(
    hHuntSkip.sentMessages.some((m) => m.type === "SET_PAGE_TMS_GUARD_CONTEXT" || m.type === "SET_PAGE_AGE_GUARD_CONTEXT"),
    false,
    "S-1 Hunt skip with deferPageMutations must NOT push guard context on skipped applicant"
  );
  assert.ok(hHuntSkip.sentMessages.some((m) => m.type === "EXIT_DETAIL_TO_LIST"));
});

test("sidepanel Tab 1 runVerification merges biodata TMS and Tab 2 sendFileToOcr guards only fromSscasnDoc (never local drop)", async () => {
  const pageData = {
    nik: "3273011910990099",
    no_register: "3038112421930099",
    nama: "SARI INDAH",
    tgl_lahir_ktp: "1999-10-19",
    tgl_lahir_ijazah: "1999-10-19",
    jabatan: "Analis Hukum Ahli Pertama",
    prodi: "S-1 Teknik Sipil",
    ipk: "2.40",
    formasi: "Disabilitas",
    docs: [
      { kind: "pdf", docType: "disabilitas", mode: "modal_button", buttonText: "Surat Keterangan Disabilitas", label: "Suket Disabilitas" },
      { kind: "pdf", docType: "surat_lamaran", mode: "modal_button", buttonText: "Surat Lamaran dan Surat Pernyataan", label: "Surat Lamaran" },
    ],
  };

  let nextOcrResp = {
    ok: true,
    doc_type: "disabilitas",
    page_count: 1,
    findings: [{ severity: "TMS", title: "Terdeteksi Penerbit Bukan RS/Faskes Pemerintah", tms_id: "6b" }],
  };

  const h = buildSidepanelGuardHarness({
    pageData,
    onFetch: async (url) => {
      if (url.endsWith("/analyze")) return { ok: true, json: async () => nextOcrResp };
      return undefined;
    },
  });

  await h.waitInit();

  // 1) Read page -> runVerification pushes biodata TMS (3l Prodi + 3j IPK) with mode: 'merge_source', source: 'biodata'
  await h.getEl("btnReadPage").listeners.click[0]();
  await new Promise((r) => setTimeout(r, 10));
  const bioMsg = h.sentMessages.find((m) => m.type === "SET_PAGE_TMS_GUARD_CONTEXT" && m.source === "biodata");
  assert.ok(bioMsg, "runVerification must push biodata TMS items when applicant is loaded");
  assert.equal(bioMsg.mode, "merge_source");
  assert.deepEqual(
    JSON.parse(JSON.stringify(bioMsg.tmsItems)).map((x) => ({ cardKind: x.cardKind, tmsId: x.tmsId })),
    [
      { cardKind: "transkrip", tmsId: "3l" },
      { cardKind: "transkrip", tmsId: "3j" },
    ]
  );

  // 2) Local drag-and-drop in Tab 2 -> ZERO guard messages pushed to SSCASN tab!
  h.sentMessages.length = 0;
  const dz = h.getEl("dropZone");
  await dz.listeners.drop[0]({
    preventDefault() {},
    dataTransfer: { files: [{ name: "local_test.pdf", type: "application/pdf" }] },
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(
    h.sentMessages.some((m) => m.type === "SET_PAGE_TMS_GUARD_CONTEXT" || m.type === "SET_PAGE_AGE_GUARD_CONTEXT"),
    false,
    "Local file drop must NEVER lock active SSCASN tab"
  );

  // 3) Click Scan OCR on detected SSCASN Disabilitas doc -> sends merge_source doc:disabilitas
  const docsList = h.getEl("pageDocsList");
  assert.equal(docsList.children.length, 2);
  const disabScanBtn = docsList.children[0].children.find((c) => c.tagName === "BUTTON" || c.textContent === "Scan OCR");
  await disabScanBtn.listeners.click[0]();
  const disabMsg = h.sentMessages.find((m) => m.type === "SET_PAGE_TMS_GUARD_CONTEXT" && m.source === "doc:disabilitas");
  assert.ok(disabMsg, "Scanning SSCASN doc from Tab 2 must push merge_source for doc:disabilitas");
  assert.equal(disabMsg.mode, "merge_source");
  assert.deepEqual(
    JSON.parse(JSON.stringify(disabMsg.tmsItems)).map((x) => ({ cardKind: x.cardKind, tmsId: x.tmsId })),
    [{ cardKind: "disabilitas", tmsId: "6b" }]
  );

  // 4) Click Scan OCR on detected SSCASN Surat Lamaran (2g) -> pushes doc:surat_lamaran BEFORE SET_SURAT_LAMARAN_VALID (if attempted)
  h.sentMessages.length = 0;
  nextOcrResp = {
    ok: true,
    doc_type: "surat_lamaran",
    page_count: 2,
    checks: { tujuan_status: "tms" },
    surat_lamaran_auth: { eligible_auto_valid: false, meterai: { confidence: "high", kind: "e_meterai" }, signature: { confidence: "high", kind: "wet", ink_color: "black" } },
    findings: [{ severity: "TMS", title: "Tujuan Surat Salah Instansi", tms_id: "2g" }],
  };
  const slScanBtn = docsList.children[1].children.find((c) => c.tagName === "BUTTON" || c.textContent === "Scan OCR");
  await slScanBtn.listeners.click[0]();
  const slMsg = h.sentMessages.find((m) => m.type === "SET_PAGE_TMS_GUARD_CONTEXT" && m.source === "doc:surat_lamaran");
  assert.ok(slMsg, "Scanning SSCASN Surat Lamaran from Tab 2 must push merge_source for doc:surat_lamaran");
  assert.equal(slMsg.tmsItems[0].tmsId, "2g");
});

// --- 4. Full-Stack Live-Wire Integration Tests ---

function buildWiredLiveExtension({ contentOpts = {}, onAnalyze }) {
  const c = buildContentTmsHarness(contentOpts);
  const slSelect = makeEl("select", { value: "" });
  slSelect.options = [
    { value: "", text: "-- Pilih Alasan --" },
    { value: "fmt", text: "Surat pernyataan tidak sesuai format yang disyaratkan" },
  ];
  slSelect.selectedIndex = 0;
  c.slCard.appendChild(slSelect);

  const wireMsgTypes = new Set([
    "EXTRACT_SSCASN_DATA",
    "SET_PAGE_TMS_GUARD_CONTEXT",
    "SET_PAGE_AGE_GUARD_CONTEXT",
    "SET_DOC_VALID",
    "SET_SURAT_LAMARAN_VALID",
    "SELECT_DOC_TMS_REASON",
  ]);

  const sp = buildSidepanelGuardHarness({
    onMessage: async (msg) => {
      if (wireMsgTypes.has(msg.type)) {
        return c.dispatch(msg);
      }
      return undefined;
    },
    onFetch: async (url, init) => {
      if (!url.endsWith("/analyze")) return undefined;
      return onAnalyze(init.body.get("doc_type"));
    },
  });

  return { c, sp, slSelect };
}

test("Full-Stack Live Wire (Screenshot 2g): Transkrip auto-Valid, Lamaran auto-TMS dropdown, banner & per-card/submit guards active", async () => {
  const { c, sp, slSelect } = buildWiredLiveExtension({
    contentOpts: {
      nik: "3214165102060003",
      noReg: "3038112421939999",
      nama: "WINDI SRI ASTUTI",
      tglKtpDmy: "13-02-2006",
      tglIjazahDmy: "13-02-2006",
      jabatan: "PENGADMINISTRASI PERKANTORAN",
      prodi: "SLTA SEDERAJAT",
      transkripChecked: false,
      lamaranChecked: false,
    },
    onAnalyze: async (dt) => {
      if (dt === "ktp") {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            doc_type: "ktp",
            page_count: 1,
            identity: { nik: "3214165102060003", nama: "WINDI SRI ASTUTI", tgl_lahir: "2006-02-13" },
            cross_check: { has_mismatch: false, fields: { nik: { status: "match" }, nama: { status: "match" }, tgl_lahir: { status: "match" } } },
            findings: [{ severity: "MS", title: "OCR e-KTP Terbaca", tms_id: "" }],
          }),
        };
      }
      if (dt === "transkrip_slta") {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            doc_type: "transkrip_slta",
            page_count: 1,
            identity: { nama: "WINDI SRI ASTUTI", tgl_lahir: "2006-02-13" },
            cross_check: { has_mismatch: false, fields: { nama: { status: "match" }, tgl_lahir: { status: "match" } } },
            checks: { title_ok: true, title_matched: "Transkrip Nilai", bottom_stamp: true, legalisir_detected: false },
            findings: [{ severity: "MS", title: "Scan Berwarna Terdeteksi", tms_id: "" }],
          }),
        };
      }
      if (dt === "surat_lamaran") {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            doc_type: "surat_lamaran",
            page_count: 2,
            identity: { nik: "3214165102060003", nama: "WINDI SRI ASTUTI", tgl_lahir: "2006-02-13" },
            cross_check: { has_mismatch: false, fields: { nik: { status: "match" }, nama: { status: "match" }, tgl_lahir: { status: "match" } } },
            checks: { tujuan_status: "tms" },
            surat_lamaran_auth: { eligible_auto_valid: false, meterai: { confidence: "high", kind: "e_meterai" }, signature: { confidence: "high", kind: "wet", ink_color: "black" } },
            findings: [
              { severity: "TMS", title: 'Tujuan Surat Salah Instansi: "Mahkamah Agung" (Wajib Kementerian Hukum RI)', tms_id: "2g" },
              { severity: "WARN", title: 'Beda Penempatan: "PTP - MAHKAMAH AGUNG RI"', tms_id: "2f" },
            ],
          }),
        };
      }
      return undefined;
    },
  });

  await sp.waitInit();
  await sp.getEl("btnQuickSlta").listeners.click[0]();

  // 1) Transkrip auto-toggled Valid via real content.js; Surat Lamaran stayed Tidak Valid & selected TMS dropdown
  assert.equal(c.trCb.checked, true, "Clean Transkrip SLTA should auto-toggle Valid through live content.js");
  assert.equal(c.slCb.checked, false, "TMS Surat Lamaran must stay Tidak Valid");
  assert.equal(slSelect.value, "fmt", "Surat Lamaran dropdown should auto-select 2g format option");

  // 2) Sticky banner active on content DOM
  const banner = c.doc.getElementById("verdok-age-guard-banner");
  assert.ok(banner, "Sticky guard banner must appear on SSCASN detail page");
  assert.match(readNodeText(banner), /2G|Surat Lamaran/i);

  // 3) Clicking Surat Lamaran Valid is HELD by modal (then dismissed with Tahan)
  c.slCb.click();
  assert.equal(c.slCb.checked, false, "Manual Valid click on TMS Surat Lamaran must be HELD");
  const holdModal = c.doc.getElementById("verdok-age-guard-modal");
  assert.ok(holdModal);
  c.doc.getElementById("verdok-age-btn-hold").click();
  assert.equal(c.doc.getElementById("verdok-age-guard-modal"), null);

  // 4) SUBMIT VERIFIKASI is ALLOWED when Surat Lamaran is Tidak Valid (even though Transkrip is Valid!)
  c.submitBtn.click();
  assert.equal(c.getSubmitCalls(), 1, "SUBMIT VERIFIKASI must proceed once TMS Surat Lamaran stays Tidak Valid");

  // 5) If verifier overrides Surat Lamaran to Valid without Submit override, SUBMIT VERIFIKASI is HELD again
  c.slCb.click();
  c.doc.getElementById("verdok-age-btn-override").click();
  assert.equal(c.slCb.checked, true, "Override should allow toggle after confirmation");

  c.submitBtn.click();
  assert.equal(c.getSubmitCalls(), 1, "SUBMIT VERIFIKASI must be HELD when TMS Surat Lamaran is Valid");
  assert.ok(c.doc.getElementById("verdok-age-guard-modal"), "Submit hold modal must appear when TMS card is Valid");
});

test("Full-Stack Live Wire: WARN-only and corrupt:true PDFs produce zero banner and zero modal blocks", async () => {
  // Part A: WARN-only (2f + 3g + 4b)
  const warnRun = buildWiredLiveExtension({
    contentOpts: {
      nik: "3214165102060088",
      noReg: "3038112421930088",
      nama: "RINA WARN",
      tglKtpDmy: "13-02-2006",
      tglIjazahDmy: "13-02-2006",
      jabatan: "PENGADMINISTRASI PERKANTORAN",
      prodi: "SLTA SEDERAJAT",
    },
    onAnalyze: async (dt) => {
      if (dt === "ktp") {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            doc_type: "ktp",
            identity: { nik: "3214165102060088", nama: "RINA WARN", tgl_lahir: "2006-02-13" },
            cross_check: { has_mismatch: false, fields: { nik: { status: "match" }, nama: { status: "match" }, tgl_lahir: { status: "match" } } },
            findings: [{ severity: "MS", title: "KTP OK", tms_id: "" }],
          }),
        };
      }
      if (dt === "transkrip_slta") {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            doc_type: "transkrip_slta",
            page_count: 1,
            identity: { nama: "RINA WARN", tgl_lahir: "2006-02-13" },
            cross_check: { has_mismatch: false, fields: { nama: { status: "match" }, tgl_lahir: { status: "match" } } },
            findings: [
              { severity: "WARN", title: "Cap Stempel Bagian Bawah Tidak Terdeteksi", tms_id: "3g" },
              { severity: "WARN", title: "Cek visual akreditasi", tms_id: "4b" },
            ],
          }),
        };
      }
      if (dt === "surat_lamaran") {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            doc_type: "surat_lamaran",
            page_count: 2,
            identity: { nik: "3214165102060088", nama: "RINA WARN", tgl_lahir: "2006-02-13" },
            cross_check: { has_mismatch: false, fields: { nik: { status: "match" }, nama: { status: "match" }, tgl_lahir: { status: "match" } } },
            findings: [{ severity: "WARN", title: "Beda Penempatan", tms_id: "2f" }],
          }),
        };
      }
      return undefined;
    },
  });

  await warnRun.sp.waitInit();
  await warnRun.sp.getEl("btnQuickSlta").listeners.click[0]();

  assert.equal(warnRun.c.doc.getElementById("verdok-age-guard-banner"), null, "WARN-only must NOT show guard banner");
  warnRun.c.slCb.click();
  assert.equal(warnRun.c.slCb.checked, true, "WARN-only Surat Lamaran Valid click must not be blocked");
  assert.equal(warnRun.c.doc.getElementById("verdok-age-guard-modal"), null);
  warnRun.c.submitBtn.click();
  assert.equal(warnRun.c.getSubmitCalls(), 1, "WARN-only SUBMIT VERIFIKASI must proceed immediately");

  // Part B: corrupt: true (3b/2c)
  const corruptRun = buildWiredLiveExtension({
    contentOpts: {
      nik: "3214165102060077",
      noReg: "3038112421930077",
      nama: "DODI CORRUPT",
      tglKtpDmy: "13-02-2006",
      tglIjazahDmy: "13-02-2006",
      jabatan: "PENGADMINISTRASI PERKANTORAN",
      prodi: "SLTA SEDERAJAT",
    },
    onAnalyze: async (dt) => {
      if (dt === "ktp") {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            doc_type: "ktp",
            identity: { nik: "3214165102060077", nama: "DODI CORRUPT", tgl_lahir: "2006-02-13" },
            cross_check: { has_mismatch: false, fields: { nik: { status: "match" }, nama: { status: "match" }, tgl_lahir: { status: "match" } } },
            findings: [{ severity: "MS", title: "KTP OK", tms_id: "" }],
          }),
        };
      }
      if (dt === "transkrip_slta") {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            corrupt: true,
            doc_type: "transkrip_slta",
            page_count: 1,
            findings: [{ severity: "TMS", title: "File PDF Corrupt / Tidak Bisa Dibuka", tms_id: "3b" }],
          }),
        };
      }
      if (dt === "surat_lamaran") {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            corrupt: true,
            doc_type: "surat_lamaran",
            page_count: 1,
            findings: [{ severity: "TMS", title: "File PDF Corrupt / Tidak Bisa Dibuka", tms_id: "2c" }],
          }),
        };
      }
      return undefined;
    },
  });

  await corruptRun.sp.waitInit();
  await corruptRun.sp.getEl("btnQuickSlta").listeners.click[0]();

  assert.equal(corruptRun.c.doc.getElementById("verdok-age-guard-banner"), null, "corrupt:true must NEVER show guard banner");
  corruptRun.c.trCb.click();
  corruptRun.c.slCb.click();
  assert.equal(corruptRun.c.trCb.checked, true);
  assert.equal(corruptRun.c.slCb.checked, true);
  assert.equal(corruptRun.c.doc.getElementById("verdok-age-guard-modal"), null);
  corruptRun.c.submitBtn.click();
  assert.equal(corruptRun.c.getSubmitCalls(), 1, "corrupt:true SUBMIT VERIFIKASI must proceed immediately");
});

test("Audit fixes: content.js deduplicates S-1 Usia 3q cleanly and Tab 2 sendFileToOcr fails-closed on legacy 1-page inline MS", async () => {
  // 1) content.js evaluatePageTmsGuard deduplicates S-1 3q usia while keeping non-age 3n (Jenjang)
  const h = buildContentTmsHarness({
    nik: "3214165102060091",
    tglKtpDmy: "26-11-1990",
    tglIjazahDmy: "26-11-1990",
    jabatan: "Analis Hukum Ahli Pertama",
    prodi: "S-1 Ilmu Hukum",
  });
  const ctxRes = await h.dispatch({
    type: "SET_PAGE_TMS_GUARD_CONTEXT",
    applicantKey: "3214165102060091",
    mode: "replace",
    jenjang: "S-1",
    hasUsiaTms: true,
    tmsItems: [
      { key: "bio|transkrip|3q|usia", source: "biodata", cardKind: "transkrip", tmsId: "3q", title: "USIA TMS (Terlalu Tua)", detail: "" },
    ],
  });
  assert.equal(ctxRes.guard.blocked, true);
  assert.equal(ctxRes.guard.tmsId, "3q");
  assert.equal(ctxRes.guard.items.length, 1, "S-1 3q biodata item must deduplicate cleanly against ageBlocked");
  assert.doesNotMatch(ctxRes.guard.headline, /\+\s*1 TMS Lain/);

  // Adding 3n (Jenjang) + usia keeps 3n distinct even if ageBlocked is true
  const ctxWith3n = await h.dispatch({
    type: "SET_PAGE_TMS_GUARD_CONTEXT",
    applicantKey: "3214165102060091",
    mode: "merge_source",
    source: "biodata",
    tmsItems: [
      { key: "bio|transkrip|3q|usia", source: "biodata", cardKind: "transkrip", tmsId: "3q", title: "USIA TMS (Terlalu Tua)", detail: "" },
      { key: "bio|transkrip|3n|usia_mismatch", source: "biodata", cardKind: "transkrip", tmsId: "3n", title: "Jenjang D-IV Usia Sekolah Berbeda", detail: "" },
    ],
  });
  assert.equal(ctxWith3n.guard.items.length, 2, "3n is Jenjang (not Usia) so must never be swallowed");

  // 2) Tab 2 manual Scan OCR reconciles legacy 1-page S-1 MS Akreditasi Inline -> TMS 4a BEFORE guard push & render
  const w = buildWiredLiveExtension({
    contentOpts: {
      nik: "3214165102060092",
      noReg: "3038112421930092",
      nama: "BUDI INLINE",
      tglKtpDmy: "19-10-1999",
      tglIjazahDmy: "19-10-1999",
      jabatan: "Analis Hukum Ahli Pertama",
      prodi: "S-1 Ilmu Hukum",
    },
    onAnalyze: async (dt) => {
      if (dt === "transkrip" || dt === "auto") {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            doc_type: "transkrip",
            page_count: 1,
            checks: {
              title_ok: true,
              bottom_stamp: true,
              ipk_found: 3.55,
              ipk_matches_ref: true,
              prodi_found: "Ilmu Hukum",
              prodi_matches_ref: true,
              akred_present: false,
              akred_inline_detected: true,
              akred_inline_ms: true,
              akred_inline_text: "Terakreditasi A BAN-PT",
            },
            findings: [
              { severity: "MS", title: "Keterangan Akreditasi Inline Terbaca di Transkrip (MS Akreditasi)", detail: "", tms_id: "" },
            ],
          }),
        };
      }
      return undefined;
    },
  });
  await w.sp.waitInit();
  await w.sp.getEl("btnReadPage").listeners.click[0]();
  const docsList = w.sp.getEl("pageDocsList");
  const trRow = docsList.children.find((r) => /Transkrip/i.test(r.children?.[0]?.textContent || r.textContent || ""));
  assert.ok(trRow, "Transkrip card must appear in pageDocsList");
  const trScanBtn = trRow.children.find((c) => c.tagName === "BUTTON" || c.textContent === "Scan OCR");
  await trScanBtn.listeners.click[0]();

  const ocrCardsHtml = (w.sp.getEl("ocrResults").children || [])
    .map((ch) => readNodeText(ch))
    .join("\n");
  assert.match(
    ocrCardsHtml,
    /TMS|4a/i,
    `Tab 2 scan must show reconciled TMS 4a finding (status=${w.sp.getEl("ocrStatus").textContent}, calls=${JSON.stringify(w.sp.analyzeCalls)}, msgs=${JSON.stringify(w.sp.sentMessages.map((m) => m.type))})`
  );
  const trSt = await w.c.dispatch({ type: "GET_PAGE_TMS_GUARD_STATUS" });
  assert.equal(trSt.guard.blocked, true, "Tab 2 manual scan of legacy 1p inline akred must still lock Transkrip Valid card via TMS 4a");
  assert.ok(trSt.guard.items.some((it) => it.tmsId === "4a"));
});
