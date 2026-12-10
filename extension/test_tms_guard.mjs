import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const contentCode = fs.readFileSync(path.join(__dirname, "content.js"), "utf8");
const rulesEngineCode = fs.readFileSync(path.join(__dirname, "rules_engine.js"), "utf8");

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
      { severity: "TMS", title: "USIA TMS (Terlalu Tua)", detail: "36 thn", tms_id: "3p" },
      { severity: "WARN", title: "PERBEDAAN Tgl Lahir KTP vs Ijazah!", detail: "Cek", tms_id: "" },
    ],
    prodiCheck: { severity: "TMS", title: "Prodi Tidak Cocok", detail: "Tidak sesuai", tms_id: "3l" },
    ipkCheck: { severity: "TMS", title: "IPK TMS (2.50 < 2,75)", detail: "Kurang dari 2,75", tms_id: "3j" },
  });

  assert.equal(items.length, 3);
  assert.deepEqual(
    JSON.parse(JSON.stringify(items)).map((x) => ({ cardKind: x.cardKind, source: x.source, tmsId: x.tmsId })),
    [
      { cardKind: "transkrip", source: "biodata", tmsId: "3p" },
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

test("collectActiveTmsGuardItems maps Transkrip TMS (3d/3f/3s/4a/2m) and ignores WARN-only, !ok, and corrupt: true", () => {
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
      findings: [{ severity: "TMS", title: "BUKAN SLTA! Terdeteksi Dokumen S-1", tms_id: "3m" }],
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
