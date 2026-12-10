import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const contentCode = fs.readFileSync(path.join(__dirname, "content.js"), "utf8");
const sidepanelCode = fs.readFileSync(path.join(__dirname, "sidepanel.js"), "utf8");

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
    toArray() {
      return Array.from(set);
    },
  };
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

      // Capture phase: document -> ... -> target
      for (let i = chain.length - 1; i >= 0; i--) {
        const node = chain[i];
        const list = (node._listeners?.[evt.type] || []).filter((l) => l.capture);
        for (const l of list) {
          l.fn.call(node, evt);
          if (evt._stopImmediate) return !evt.defaultPrevented;
        }
        if (evt._stopProp) return !evt.defaultPrevented;
      }
      // Bubble phase: target -> ... -> document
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
    scrollIntoView() {},
  };
  el._listeners = listeners;
  return el;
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

function buildDetailHarness({
  href = "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/123/detail",
  nik = "3209092611980002",
  noReg = "3038112421939209",
  nama = "BUDI SANTOSO",
  tglKtpDmy = "26-11-1998",
  tglIjazahDmy = "26-11-1998",
  jabatan = "PENGADMINISTRASI PERKANTORAN",
  prodi = "SLTA SEDERAJAT",
  transkripChecked = false,
  lamaranChecked = false,
} = {}) {
  let msgHandler = null;
  let submitCalls = 0;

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

  // Profile header + table fields
  const headerDiv = makeEl("div", {
    innerText: `#${noReg}\n${nama}\n${nik}\nCIREBON, Tgl Lahir Ijazah :${tglIjazahDmy} (28 Tahun 0 Bulan 11 Hari), Tgl Lahir KTP :${tglKtpDmy} (28 Tahun 0 Bulan 11 Hari) Pria`,
  });
  doc.body.appendChild(headerDiv);

  const makeRow = (labelText, valText) => {
    const tr = makeEl("tr");
    const td1 = makeEl("td", { textContent: labelText });
    const td2 = makeEl("td", { textContent: valText });
    // nextElementSibling support
    Object.defineProperty(td1, "nextElementSibling", { get: () => td2 });
    tr.appendChild(td1);
    tr.appendChild(td2);
    doc.body.appendChild(tr);
  };
  makeRow("Jabatan", jabatan);
  makeRow("Kualifikasi Pendidikan Pada Formasi", prodi);
  makeRow("Jenis Formasi", "UMUM");

  // Card 1: Transkrip / Daftar Nilai
  const trCard = makeEl("div", { className: "doc-card" });
  const trBtn = makeEl("button", { innerText: "Transkrip atau Daftar Nilai Asli" });
  const trLabel = makeEl("label", { innerText: "Valid" });
  const trCb = makeEl("input", { type: "checkbox", checked: transkripChecked });
  trLabel.appendChild(trCb);
  trCard.appendChild(trBtn);
  trCard.appendChild(trLabel);
  doc.body.appendChild(trCard);

  // Card 2: Surat Lamaran
  const slCard = makeEl("div", { className: "doc-card" });
  const slBtn = makeEl("button", { innerText: "Surat Lamaran dan Surat Pernyataan" });
  const slLabel = makeEl("label", { innerText: "Valid" });
  const slCb = makeEl("input", { type: "checkbox", checked: lamaranChecked });
  slLabel.appendChild(slCb);
  slCard.appendChild(slBtn);
  slCard.appendChild(slLabel);
  doc.body.appendChild(slCard);

  // Footer Submit
  const footer = makeEl("div", { className: "footer-actions" });
  const submitBtn = makeEl("button", {
    innerText: "SUBMIT VERIFIKASI",
    onDefaultClick: () => {
      submitCalls += 1;
    },
  });
  const submitSpan = makeEl("span", { innerText: "SUBMIT VERIFIKASI" });
  submitBtn.appendChild(submitSpan);
  footer.appendChild(submitBtn);
  doc.body.appendChild(footer);

  // Update body.innerText dynamically from children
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
      storage: { local: { get(_k, cb) { cb?.({}); } } },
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
    trCard,
    trBtn,
    trLabel,
    trCb,
    slCard,
    slBtn,
    slLabel,
    slCb,
    submitBtn,
    submitSpan,
    getSubmitCalls: () => submitCalls,
    setApplicant({ newHref, newNik, newTglKtp, newTglIjazah, newJabatan, newProdi }) {
      if (newHref) {
        sandbox.window.location.href = newHref;
        sandbox.location.href = newHref;
      }
      headerDiv.innerText = `#${noReg}\n${nama}\n${newNik || nik}\nCIREBON, Tgl Lahir Ijazah :${newTglIjazah || tglIjazahDmy} (x), Tgl Lahir KTP :${newTglKtp || tglKtpDmy} (x) Pria`;
      if (newJabatan !== undefined) {
        // update row
        const tds = doc.body.querySelectorAll("td");
        for (let i = 0; i < tds.length; i++) {
          if (tds[i].textContent === "Jabatan") tds[i + 1].textContent = newJabatan;
        }
      }
      if (newProdi !== undefined) {
        const tds = doc.body.querySelectorAll("td");
        for (let i = 0; i < tds.length; i++) {
          if (tds[i].textContent === "Kualifikasi Pendidikan Pada Formasi") tds[i + 1].textContent = newProdi;
        }
      }
    },
  };
}

test("ALPAN (03-12-1998, SLTA) is MS per 27 Nov 2026: NOT blocked on toggle or SUBMIT", async () => {
  const h = buildDetailHarness({
    nik: "3209090312980002",
    nama: "ALPAN",
    tglKtpDmy: "03-12-1998",
    tglIjazahDmy: "03-12-1998",
    jabatan: "PENGADMINISTRASI PERKANTORAN",
    prodi: "SLTA SEDERAJAT",
    transkripChecked: false,
    lamaranChecked: true,
  });

  const guardRes = await h.dispatch({ type: "GET_PAGE_AGE_GUARD_STATUS" });
  assert.equal(guardRes.ok, true);
  assert.equal(guardRes.guard.blocked, false);
  assert.equal(h.doc.getElementById("verdok-age-guard-banner"), null);

  // User clicks Valid on Transkrip and then Submit -> both proceed smoothly
  h.trCb.click();
  assert.equal(h.trCb.checked, true);
  assert.equal(h.doc.getElementById("verdok-age-guard-modal"), null);

  h.submitBtn.click();
  assert.equal(h.getSubmitCalls(), 1);
  assert.equal(h.doc.getElementById("verdok-age-guard-modal"), null);
});

test("SLTA boundary: 27-11-1998 is MS, while 26-11-1998 (28 thn 1 hr) and 28-11-2008 (<18 thn) are blocked", async () => {
  const msBoundary = buildDetailHarness({
    tglKtpDmy: "27-11-1998",
    tglIjazahDmy: "27-11-1998",
  });
  const rMs = await msBoundary.dispatch({ type: "GET_PAGE_AGE_GUARD_STATUS" });
  assert.equal(rMs.guard.blocked, false);

  const tooOld = buildDetailHarness({
    tglKtpDmy: "26-11-1998",
    tglIjazahDmy: "26-11-1998",
  });
  const rOld = await tooOld.dispatch({ type: "GET_PAGE_AGE_GUARD_STATUS" });
  assert.equal(rOld.guard.blocked, true);
  assert.equal(rOld.guard.severity, "TMS");
  assert.equal(rOld.guard.tmsId, "3o");
  assert.equal(rOld.guard.jenjang, "SLTA");

  const tooYoung = buildDetailHarness({
    tglKtpDmy: "28-11-2008",
    tglIjazahDmy: "28-11-2008",
  });
  const rYoung = await tooYoung.dispatch({ type: "GET_PAGE_AGE_GUARD_STATUS" });
  assert.equal(rYoung.guard.blocked, true);
  assert.equal(rYoung.guard.severity, "TMS");
  assert.equal(rYoung.guard.tmsId, "3o");
});

test("D-III (max 30) and S-1 (max 35) limits are respected via prodi/jabatan", async () => {
  const d3Old = buildDetailHarness({
    tglKtpDmy: "26-11-1996",
    tglIjazahDmy: "26-11-1996",
    jabatan: "Pengolah Data dan Informasi",
    prodi: "D-III Administrasi Perkantoran",
  });
  const rD3 = await d3Old.dispatch({ type: "GET_PAGE_AGE_GUARD_STATUS" });
  assert.equal(rD3.guard.blocked, true);
  assert.equal(rD3.guard.tmsId, "3p");

  const s1Ok = buildDetailHarness({
    tglKtpDmy: "26-11-1996",
    tglIjazahDmy: "26-11-1996",
    jabatan: "Analis Hukum Ahli Pertama",
    prodi: "S-1 Ilmu Hukum",
  });
  const rS1Ok = await s1Ok.dispatch({ type: "GET_PAGE_AGE_GUARD_STATUS" });
  assert.equal(rS1Ok.guard.blocked, false);

  const s1Old = buildDetailHarness({
    tglKtpDmy: "26-11-1991",
    tglIjazahDmy: "26-11-1991",
    jabatan: "Analis Hukum Ahli Pertama",
    prodi: "S-1 Ilmu Hukum",
  });
  const rS1Old = await s1Old.dispatch({ type: "GET_PAGE_AGE_GUARD_STATUS" });
  assert.equal(rS1Old.guard.blocked, true);
  assert.equal(rS1Old.guard.tmsId, "3q");
});

test("Manual click on Transkrip Valid toggle (checkbox or label) is HELD when age is TMS; hold keeps unchecked, override allows", async () => {
  const h = buildDetailHarness({
    tglKtpDmy: "20-11-1998",
    tglIjazahDmy: "20-11-1998",
    transkripChecked: false,
    lamaranChecked: false,
  });

  // 1. User clicks Transkrip Valid checkbox -> BLOCKED + modal appears
  h.trCb.click();
  assert.equal(h.trCb.checked, false, "Transkrip checkbox must stay unchecked when held");
  const modal = h.doc.getElementById("verdok-age-guard-modal");
  assert.ok(modal, "Age guard modal must be shown");

  // 2. User clicks Tahan & Batalkan -> modal closes, checkbox still false
  const holdBtn = h.doc.getElementById("verdok-age-btn-hold");
  assert.ok(holdBtn);
  holdBtn.click();
  assert.equal(h.doc.getElementById("verdok-age-guard-modal"), null);
  assert.equal(h.trCb.checked, false);

  // 3. Clicking Surat Lamaran Valid is NOT blocked (since age TMS is entered on Transkrip)
  h.slCb.click();
  assert.equal(h.slCb.checked, true);
  assert.equal(h.doc.getElementById("verdok-age-guard-modal"), null);

  // 4. Clicking Transkrip label triggers modal again; clicking override allows Valid
  h.trLabel.click();
  assert.equal(h.trCb.checked, false);
  const overrideBtn = h.doc.getElementById("verdok-age-btn-override");
  assert.ok(overrideBtn);
  overrideBtn.click();
  assert.equal(h.trCb.checked, true, "Explicit override must allow toggling");
  assert.equal(h.doc.getElementById("verdok-age-guard-modal"), null);

  // 5. Turning OFF an already-checked toggle is NEVER blocked
  h.trCb.click();
  assert.equal(h.trCb.checked, false);
});

test("SUBMIT VERIFIKASI is HELD when age is TMS and Transkrip is Valid, and ALLOWED once Transkrip is Tidak Valid", async () => {
  const h = buildDetailHarness({
    tglKtpDmy: "15-10-1998",
    tglIjazahDmy: "15-10-1998",
    transkripChecked: true,
    lamaranChecked: true,
  });

  // Clicking inner span of SUBMIT VERIFIKASI while Transkrip is Valid -> HELD!
  h.submitSpan.click();
  assert.equal(h.getSubmitCalls(), 0, "Submit must be blocked when age is TMS and Transkrip is Valid");
  assert.ok(h.doc.getElementById("verdok-age-guard-modal"), "Submit hold modal must appear");

  // Close modal with Tahan button
  h.doc.getElementById("verdok-age-btn-hold").click();
  assert.equal(h.getSubmitCalls(), 0);

  // Now verifier marks Transkrip as Tidak Valid (uncheck)
  h.trCb.click();
  assert.equal(h.trCb.checked, false);

  // Now SUBMIT VERIFIKASI is allowed to submit the TMS decision!
  h.submitBtn.click();
  assert.equal(h.getSubmitCalls(), 1, "Submit must be allowed once Transkrip is marked Tidak Valid");
});

test("SET_DOC_VALID refuses to auto-toggle Transkrip Valid when age is TMS (defense-in-depth)", async () => {
  const h = buildDetailHarness({
    tglKtpDmy: "10-11-1998",
    tglIjazahDmy: "10-11-1998",
    transkripChecked: false,
  });
  const resp = await h.dispatch({
    type: "SET_DOC_VALID",
    buttonText: "Transkrip atau Daftar Nilai Asli",
  });
  assert.equal(resp.ok, false);
  assert.equal(resp.blockedByAgeGuard, true);
  assert.equal(h.trCb.checked, false);
});

test("Conflict DOB (KTP MS 1999 vs Ijazah TMS 1998-11-20) and OCR age context hold only for matching applicant", async () => {
  const h = buildDetailHarness({
    nik: "3209090105990001",
    tglKtpDmy: "01-05-1999",
    tglIjazahDmy: "20-11-1998",
    transkripChecked: false,
  });
  const rConflict = await h.dispatch({ type: "GET_PAGE_AGE_GUARD_STATUS" });
  assert.equal(rConflict.guard.blocked, true);
  assert.equal(rConflict.guard.severity, "CONFLICT_TMS");

  // Clean applicant on SSCASN, then sidepanel pushes OCR DOB TMS context
  const hClean = buildDetailHarness({
    nik: "3209090105990002",
    tglKtpDmy: "01-05-1999",
    tglIjazahDmy: "01-05-1999",
    transkripChecked: false,
  });
  await hClean.dispatch({
    type: "SET_PAGE_AGE_GUARD_CONTEXT",
    applicantKey: "3209090105990002",
    jenjang: "SLTA",
    ocrTranskripDob: "1998-11-20",
    hasOcrUsiaWarn: true,
  });
  const rOcrWarn = await hClean.dispatch({ type: "GET_PAGE_AGE_GUARD_STATUS" });
  assert.equal(rOcrWarn.guard.blocked, true);

  // Navigate to a DIFFERENT applicant -> stale OCR context must NOT leak!
  hClean.setApplicant({
    newNik: "3209090105000003",
    newTglKtp: "01-05-2000",
    newTglIjazah: "01-05-2000",
  });
  const rNext = await hClean.dispatch({ type: "GET_PAGE_AGE_GUARD_STATUS" });
  assert.equal(rNext.guard.blocked, false);
});

test("MDC mat-slide-toggle (button role=switch + sibling label) blocks turning ON and allows turning OFF via label", () => {
  const h = buildDetailHarness({
    tglKtpDmy: "20-11-1998",
    tglIjazahDmy: "20-11-1998",
    transkripChecked: false,
  });
  // Replace checkbox with MDC mat-slide-toggle structure inside trCard
  h.trLabel.remove();
  const matToggle = makeEl("mat-slide-toggle");
  let mdcSwitchClicks = 0;
  const swBtn = makeEl("button", {
    attrs: { role: "switch", "aria-checked": "false" },
    onDefaultClick: (el) => {
      mdcSwitchClicks += 1;
      const cur = el.getAttribute("aria-checked") === "true";
      el.setAttribute("aria-checked", cur ? "false" : "true");
    },
  });
  const mdcLabel = makeEl("label", {
    innerText: "Valid",
    onDefaultClick: () => swBtn.click(),
  });
  matToggle.appendChild(swBtn);
  matToggle.appendChild(mdcLabel);
  h.trCard.appendChild(matToggle);

  // Turning ON via sibling label -> HELD!
  mdcLabel.click();
  assert.equal(swBtn.getAttribute("aria-checked"), "false");
  assert.equal(mdcSwitchClicks, 0);
  assert.ok(h.doc.getElementById("verdok-age-guard-modal"));
  h.doc.getElementById("verdok-age-btn-hold").click();

  // Suppose card was already Valid (aria-checked="true"): turning OFF via sibling label must NEVER be blocked!
  swBtn.setAttribute("aria-checked", "true");
  mdcLabel.click();
  assert.equal(swBtn.getAttribute("aria-checked"), "false");
  assert.equal(h.doc.getElementById("verdok-age-guard-modal"), null);
});

test("sidepanel.js wires SET_PAGE_AGE_GUARD_CONTEXT and inferJenjang jabatan fallback", () => {
  assert.match(sidepanelCode, /SET_PAGE_AGE_GUARD_CONTEXT/);
  assert.match(sidepanelCode, /function\s+inferJenjang\s*\(\s*pendidikan\s*,\s*jabatan\s*=\s*""\s*\)/);
});
