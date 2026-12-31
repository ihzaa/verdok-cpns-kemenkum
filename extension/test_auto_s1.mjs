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
    this.parentElement = null;
    this.innerText = attrs.innerText || "";
    this.textContent = attrs.textContent || attrs.innerText || "";
    this.offsetParent = attrs.hidden ? null : {};
    this.disabled = Boolean(attrs.disabled);
    this.dataset = { ...(attrs.dataset || {}) };
    this.style = {};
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
    };
    for (const [k, v] of Object.entries(attrs)) {
      if (["innerText", "textContent", "className", "hidden", "disabled", "dataset", "onClick", "value", "options", "checked"].includes(k)) continue;
      this.attrs[k] = String(v);
    }
  }
  get id() { return this.attrs.id || ""; }
  set id(v) { this.attrs.id = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  appendChild(ch) { ch.parentElement = this; this.children.push(ch); return ch; }
  prepend(ch) { ch.parentElement = this; this.children.unshift(ch); return ch; }
  scrollIntoView() {}
  dispatchEvent() {}
  click() {
    this.clicks += 1;
    if (this.onClick) this.onClick(this);
  }
  closest() { return null; }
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
      if (s === '[role="combobox"]') return el.getAttribute("role") === "combobox";
      if (s === '[aria-haspopup="listbox"]') return el.getAttribute("aria-haspopup") === "listbox";
      if (s === '[role="listbox"] [role="option"]' || s === '[role="option"]') return el.getAttribute("role") === "option";
      if (s === 'input[type="checkbox"]') return el.tagName === "INPUT" && el.getAttribute("type") === "checkbox";
      if (s === '[role="switch"]') return el.getAttribute("role") === "switch";
      if (s === "iframe[src]") return el.tagName === "IFRAME" && el.getAttribute("src") !== null;
      if (s === "embed[src]") return el.tagName === "EMBED" && el.getAttribute("src") !== null;
      if (s === "object[data]") return el.tagName === "OBJECT" && el.getAttribute("data") !== null;
      if (s === "a[href]") return el.tagName === "A" && el.getAttribute("href") !== null;
      if (s === 'img[alt*="KTP" i]') return el.tagName === "IMG" && /ktp/i.test(el.getAttribute("alt") || "");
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

function createContentHarness(body, url) {
  let listener = null;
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
  };
  const sandbox = {
    window: { location: { href: url }, HTMLTextAreaElement: { prototype: {} } },
    document: doc,
    chrome: {
      storage: { local: { get(_k, cb) { cb({}); } } },
      runtime: {
        onMessage: { addListener(fn) { listener = fn; } },
        sendMessage: () => Promise.resolve({}),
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
  const dispatch = (msg) =>
    new Promise((resolve) => {
      let done = false;
      const ret = listener(msg, {}, (resp) => {
        done = true;
        resolve(resp);
      });
      if (!ret && !done) resolve(undefined);
    });
  return { dispatch };
}

function makeListCard({ nik, reg, jabatan, pendidikan, isKhusus = false }) {
  const card = new StubEl("div", {
    className: isKhusus ? "verdok-card-khusus" : "verdok-card-umum",
    dataset: {
      verdokJabatan: jabatan,
      verdokPendidikan: pendidikan,
      verdokIsUmum: isKhusus ? "0" : "1",
    },
    innerText: `${isKhusus ? "⛔ KHUSUS: LULUSAN TERBAIK" : "🟢 UMUM"} • ${pendidikan}\nNIK: ${nik}\nNomor Registrasi: ${reg}\nJabatan: ${jabatan}\nVERIFIKASI`,
  });
  const btn = new StubEl("button", { innerText: "VERIFIKASI" });
  card.appendChild(btn);
  return { card, btn };
}

test("content.js GET_SSCASN_PAGE_STATE(mode='s1') and CLICK_TOP_S1_VERIFIKASI skip SLTA, D-IV, S-2, and Khusus cards and open top S-1 Umum card", async () => {
  const body = new StubEl("body", {
    innerText: "Filter Aktif: Status: BELUM_VERIFIKASI Jenis Formasi: UMUM",
  });
  const slta = makeListCard({
    nik: "3201010101020001",
    reg: "3004111111111111",
    jabatan: "PENGADMINISTRASI PERKANTORAN",
    pendidikan: "SLTA/SEDERAJAT",
  });
  const divMixed = makeListCard({
    nik: "3201010101990002",
    reg: "3004111111111112",
    jabatan: "Pranata Komputer Ahli Pertama",
    pendidikan: "D-IV Sistem Informasi",
  });
  const s1Khusus = makeListCard({
    nik: "3201010101990003",
    reg: "3004111111111113",
    jabatan: "Analis Hukum Ahli Pertama",
    pendidikan: "S-1 Ilmu Hukum",
    isKhusus: true,
  });
  const s1Umum = makeListCard({
    nik: "3201010101990004",
    reg: "3004111111111114",
    jabatan: "Analis Hukum Ahli Pertama",
    pendidikan: "S-1 Ilmu Hukum",
  });
  const s1Spbe = makeListCard({
    nik: "3201010101990005",
    reg: "3004111111111115",
    jabatan: "Penata Kelola Informatika SPBE Ahli Pertama",
    pendidikan: "S-1 Teknik Informatika",
  });

  [slta, divMixed, s1Khusus, s1Umum, s1Spbe].forEach((x) => body.appendChild(x.card));

  const { dispatch } = createContentHarness(
    body,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026"
  );

  // ALL_S1 mode: should find ONLY the 2 S-1 Umum cards (s1Umum + s1Spbe), skipping SLTA, D-IV, and Khusus!
  const stAll = await dispatch({
    type: "GET_SSCASN_PAGE_STATE",
    mode: "s1",
    targetJabatan: "ALL_S1",
  });
  assert.equal(stAll.ok, true);
  assert.equal(stAll.state.pageType, "list");
  assert.equal(stAll.state.filterActive, true);
  assert.equal(stAll.state.s1CardCount, 2);

  // Clicking top S-1 card opens s1Umum (NOT slta, NOT divMixed, NOT s1Khusus!)
  const clickAll = await dispatch({
    type: "CLICK_TOP_S1_VERIFIKASI",
    targetJabatan: "ALL_S1",
  });
  assert.equal(clickAll.ok, true);
  assert.equal(clickAll.nik, "3201010101990004");
  assert.equal(s1Umum.btn.clicks, 1);
  assert.equal(slta.btn.clicks, 0);
  assert.equal(divMixed.btn.clicks, 0);
  assert.equal(s1Khusus.btn.clicks, 0);

  // Specific Jabatan mode: SPBE filter not active yet -> filterActive MUST be false & click blocked!
  const stSpbeBefore = await dispatch({
    type: "GET_SSCASN_PAGE_STATE",
    mode: "s1",
    targetJabatan: "Penata Kelola Informatika Sistem Pemerintahan Berbasis Elektronik (SPBE) Ahli Pertama",
  });
  assert.equal(stSpbeBefore.state.filterActive, false);
  const blockedClick = await dispatch({
    type: "CLICK_TOP_S1_VERIFIKASI",
    targetJabatan: "Penata Kelola Informatika Sistem Pemerintahan Berbasis Elektronik (SPBE) Ahli Pertama",
  });
  assert.equal(blockedClick.ok, false);

  // When Status: BELUM_VERIFIKASI is missing, filterActive MUST be false & click blocked!
  body.innerText = "Filter Aktif: Jabatan: Penata Kelola Informatika SPBE Ahli Pertama Jenis Formasi: UMUM";
  const stSpbeNoStatus = await dispatch({
    type: "GET_SSCASN_PAGE_STATE",
    mode: "s1",
    targetJabatan: "Penata Kelola Informatika Sistem Pemerintahan Berbasis Elektronik (SPBE) Ahli Pertama",
  });
  assert.equal(stSpbeNoStatus.state.filterActive, false);
  const blockedNoStatus = await dispatch({
    type: "CLICK_TOP_S1_VERIFIKASI",
    targetJabatan: "Penata Kelola Informatika Sistem Pemerintahan Berbasis Elektronik (SPBE) Ahli Pertama",
  });
  assert.equal(blockedNoStatus.ok, false);
  assert.match(blockedNoStatus.error || "", /BELUM_VERIFIKASI/i);

  // When SSCASN chip shows Status: BELUM_VERIFIKASI + short SPBE name + UMUM, filterActive becomes true and opens s1Spbe!
  body.innerText = "Filter Aktif: Status: BELUM_VERIFIKASI Jabatan: Penata Kelola Informatika SPBE Ahli Pertama Jenis Formasi: UMUM";
  const stSpbeAfter = await dispatch({
    type: "GET_SSCASN_PAGE_STATE",
    mode: "s1",
    targetJabatan: "Penata Kelola Informatika Sistem Pemerintahan Berbasis Elektronik (SPBE) Ahli Pertama",
  });
  assert.equal(stSpbeAfter.state.filterActive, true);
  assert.equal(stSpbeAfter.state.s1CardCount, 1);

  const clickSpbe = await dispatch({
    type: "CLICK_TOP_S1_VERIFIKASI",
    targetJabatan: "Penata Kelola Informatika Sistem Pemerintahan Berbasis Elektronik (SPBE) Ahli Pertama",
  });
  assert.equal(clickSpbe.ok, true);
  assert.equal(clickSpbe.nik, "3201010101990005");
  assert.equal(s1Spbe.btn.clicks, 1);
});

test("content.js APPLY_S1_UMUM_FILTER selects Status BELUM_VERIFIKASI + target S-1 jabatan + UMUM (and resets non-S1 jabatan on ALL_S1)", async () => {
  const body = new StubEl("body", { innerText: "" });

  const statusSelect = new StubEl("select", {
    name: "status_verifikasi",
    options: [
      { value: "", text: "Semua Status" },
      { value: "BELUM_VERIFIKASI", text: "BELUM_VERIFIKASI" },
      { value: "SELESAI", text: "SELESAI" },
    ],
  });
  const jabSelect = new StubEl("select", {
    name: "Jabatan",
    options: [
      { value: "", text: "Semua Jabatan" },
      { value: "slta", text: "PENGADMINISTRASI PERKANTORAN" },
      { value: "ah", text: "Analis Hukum Ahli Pertama" },
      { value: "spbe", text: "Penata Kelola Informatika SPBE Ahli Pertama" },
    ],
  });
  const jfSelect = new StubEl("select", {
    name: "Jenis Formasi",
    options: [
      { value: "", text: "Semua Jenis Formasi" },
      { value: "umum", text: "UMUM" },
      { value: "cl", text: "LULUSAN TERBAIK" },
    ],
  });
  const applyBtn = new StubEl("button", { innerText: "Terapkan" });
  body.appendChild(statusSelect);
  body.appendChild(jabSelect);
  body.appendChild(jfSelect);
  body.appendChild(applyBtn);

  const { dispatch } = createContentHarness(
    body,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026"
  );

  const r1 = await dispatch({
    type: "APPLY_S1_UMUM_FILTER",
    targetJabatan: "Penata Kelola Informatika Sistem Pemerintahan Berbasis Elektronik (SPBE) Ahli Pertama",
  });
  assert.equal(r1.ok, true);
  assert.equal(statusSelect.value, "BELUM_VERIFIKASI");
  assert.equal(r1.status?.ok, true);
  assert.match(r1.message, /Status: BELUM_VERIFIKASI ✓/);
  assert.equal(jabSelect.value, "spbe");
  assert.equal(jfSelect.value, "umum");
  assert.equal(applyBtn.clicks, 1);

  // Switch to ALL_S1 when Jabatan was previously locked to SLTA -> resets Jabatan to Semua + Status BELUM_VERIFIKASI + UMUM!
  statusSelect.value = "";
  jabSelect.value = "slta";
  body.innerText = "Jabatan: PENGADMINISTRASI PERKANTORAN Jenis Formasi: UMUM";
  const r2 = await dispatch({
    type: "APPLY_S1_UMUM_FILTER",
    targetJabatan: "ALL_S1",
  });
  assert.equal(r2.ok, true);
  assert.equal(statusSelect.value, "BELUM_VERIFIKASI");
  assert.equal(jabSelect.value, "");
  assert.equal(jfSelect.value, "umum");

  // Missing Status dropdown must return ok:false
  const bodyNoStatus = new StubEl("body", { innerText: "" });
  const jabOnly = new StubEl("select", {
    name: "Jabatan",
    options: [
      { value: "", text: "Semua Jabatan" },
      { value: "ah", text: "Analis Hukum Ahli Pertama" },
    ],
  });
  const jfOnly = new StubEl("select", {
    name: "Jenis Formasi",
    options: [
      { value: "", text: "Semua Jenis Formasi" },
      { value: "umum", text: "UMUM" },
    ],
  });
  bodyNoStatus.appendChild(jabOnly);
  bodyNoStatus.appendChild(jfOnly);
  const { dispatch: dispatchNoStatus } = createContentHarness(
    bodyNoStatus,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026"
  );
  const rFail = await dispatchNoStatus({
    type: "APPLY_S1_UMUM_FILTER",
    targetJabatan: "Analis Hukum Ahli Pertama",
  });
  assert.equal(rFail.ok, false);
  assert.equal(rFail.status?.ok, false);
  assert.equal(rFail.jabatan?.ok, true);
  assert.equal(rFail.jenisFormasi?.ok, true);
});

test("sidepanel.html & sidepanel.js expose SLTA/S-1 mode switcher, target S-1 jabatan dropdown, global highlight toggle, and S-1 quick/auto wiring without auto-submit", () => {
  assert.match(sidepanelHtml, /id="btnModeSlta"/);
  assert.match(sidepanelHtml, /id="btnModeS1"/);
  assert.match(sidepanelHtml, /id="inAutoS1Jabatan"/);
  assert.match(sidepanelHtml, /id="chkAutoHighlightDocs"[^>]*checked/);

  assert.match(sidepanelCode, /async function runQuickS1Check/);
  assert.match(sidepanelCode, /async function applyVisualHighlightsAsync/);
  assert.match(sidepanelCode, /APPLY_PDF_HIGHLIGHTS/);
  assert.match(sidepanelCode, /APPLY_KTP_HIGHLIGHTS/);
  assert.match(sidepanelCode, /evaluateS1TranskripAutoValid/);
  assert.match(sidepanelCode, /APPLY_S1_UMUM_FILTER/);
  assert.match(sidepanelCode, /CLICK_TOP_S1_VERIFIKASI/);
  assert.match(sidepanelCode, /findJabatanRule/);
  assert.match(sidepanelCode, /isS1UmumApplicant/);

  // Must preserve autoClose: false and never auto-call FILL_TMS_TEXTAREA inside quick/auto checks
  assert.doesNotMatch(sidepanelCode, /autoClose\s*:\s*true/);
});

test("End-to-end Mode Cepat S-1 passes rich S-1 reference_json, auto-toggles Valid on clean S-1 Umum, rejects Cum Laude/D-IV, and auto-selects TMS dropdown on IPK < 2.75", async () => {
  const buildSidepanelE2E = ({ pageData, excelRec, ocrTranskripResp, ocrLamaranResp }) => {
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
        el.classList.toggle = (cls, force) => {
          const has = el.classList.contains(cls);
          const next = typeof force === "boolean" ? force : !has;
          if (next) el.classList.add(cls);
          else el.classList.remove(cls);
          return next;
        };
        elements.set(id, el);
      }
      return elements.get(id);
    };
    getEl("inFormasi").value = "Umum";
    getEl("inJenjang").value = "S-1";
    getEl("chkAutoValidTranskrip").checked = true;
    getEl("chkAutoValidLamaran").checked = true;
    getEl("chkAutoSelectTms").checked = true;

    const sentMessages = [];
    const analyzeCalls = [];

    class StubFormData {
      constructor() { this.map = new Map(); }
      append(k, v) { this.map.set(k, v); }
      get(k) { return this.map.get(k); }
    }
    class StubFile {
      constructor(parts, name, opts = {}) { this.parts = parts; this.name = name; this.type = opts.type || ""; }
    }

    const spSandbox = {
      window: {},
      document: {
        getElementById: getEl,
        createElement: (tag) => {
          const el = new StubEl(tag);
          el.innerHTML = "";
          el.listeners = {};
          el.addEventListener = (evt, fn) => {
            el.listeners[evt] = el.listeners[evt] || [];
            el.listeners[evt].push(fn);
          };
          return el;
        },
        querySelectorAll: () => [],
      },
      FormData: StubFormData,
      File: StubFile,
      AbortSignal: { timeout: () => undefined },
      chrome: {
        runtime: { getURL: (p) => p },
        storage: { local: { get: (_k, cb) => cb && cb({}), set: () => {} } },
        tabs: {
          query: async () => [{ id: 88, url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/123/detail" }],
          sendMessage: async (_tabId, msg) => {
            sentMessages.push(msg);
            if (msg.type === "EXTRACT_SSCASN_DATA") return { ok: true, data: pageData };
            if (msg.type === "EXPAND_KTP_SECTION") return { ok: true, expanded: true, ktpImgUrl: "https://verifikasi-sscasn.bkn.go.id/ktp.jpg" };
            if (msg.type === "FETCH_DOC_BLOB") return { ok: true, base64: "R1BL", contentType: "image/jpeg" };
            if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON") {
              const isTr = /Transkrip/i.test(msg.buttonText || "");
              return {
                ok: true,
                base64: "JVBERi0xLjQ=",
                contentType: "application/pdf",
                sourceUrl: isTr ? "blob:https://verifikasi-sscasn.bkn.go.id/tr-s1" : "blob:https://verifikasi-sscasn.bkn.go.id/sl-s1",
              };
            }
            if (msg.type === "SET_DOC_VALID" || msg.type === "SET_SURAT_LAMARAN_VALID") {
              return { ok: true, toggled: true, alreadyValid: false };
            }
            if (msg.type === "SELECT_DOC_TMS_REASON") {
              return { ok: true, selected: msg.optionText, alreadySelected: false };
            }
            return { ok: true };
          },
        },
        scripting: { executeScript: async () => {} },
      },
      fetch: async (url, init = {}) => {
        if (url === "rules_2026.json") return { ok: true, json: async () => RULES };
        if (String(url).startsWith("data:")) return { ok: true, blob: async () => ({ size: 10 }) };
        if (String(url).endsWith("/health")) return { ok: true, json: async () => ({ warmed: true }) };
        if (String(url).endsWith("/pelamar/status")) return { ok: true, json: async () => ({ loaded: true, umum: 100, khusus: 2 }) };
        if (String(url).endsWith("/pelamar/lookup")) {
          return { ok: true, json: async () => ({ results: excelRec ? { [excelRec.nik]: excelRec } : {} }) };
        }
        if (String(url).endsWith("/analyze")) {
          const dt = init.body?.get("doc_type");
          const refRaw = init.body?.get("reference_json") || "{}";
          analyzeCalls.push({ doc_type: dt, reference: JSON.parse(refRaw) });
          if (dt === "ktp") {
            return {
              ok: true,
              json: async () => ({
                ok: true,
                doc_type: "ktp",
                page_count: 1,
                identity: { nik: "3273011910990001", nama: "BUDI SANTOSO", tgl_lahir: "1999-10-19" },
                cross_check: { has_mismatch: false, fields: { nik: { status: "match" }, nama: { status: "match" }, tgl_lahir: { status: "match" } } },
                findings: [{ severity: "MS", title: "OCR e-KTP Terbaca", tms_id: "" }],
              }),
            };
          }
          if (dt === "transkrip" || dt === "transkrip_slta") return { ok: true, json: async () => ocrTranskripResp };
          if (dt === "surat_lamaran") return { ok: true, json: async () => ocrLamaranResp };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      },
      setTimeout,
      clearTimeout,
      setInterval: () => 0,
      clearInterval: () => {},
      performance: { now: () => 100 },
    };

    vm.runInNewContext(rulesEngineCode, spSandbox);
    vm.runInNewContext(sidepanelCode, spSandbox);
    return { getEl, sentMessages, analyzeCalls };
  };

  const basePageData = {
    nik: "3273011910990001",
    nama: "BUDI SANTOSO",
    tgl_lahir_ktp: "1999-10-19",
    tgl_lahir_ijazah: "1999-10-19",
    jabatan: "Analis Hukum Ahli Pertama",
    jenis_formasi: "UMUM",
    lokasi_formasi: "Kementerian Hukum - Kantor Wilayah",
    prodi: "S-1 Ilmu Hukum",
    perguruan_tinggi: "Universitas Padjadjaran",
    ipk: "3.52",
    tgl_ijazah_doc: "2024-07-24",
    tahun_lulus: "2024",
    formasi: "Umum",
    docs: [
      { docType: "transkrip", mode: "modal_button", buttonText: "Transkrip atau Daftar Nilai Asli", label: "Transkrip" },
      { docType: "surat_lamaran", mode: "modal_button", buttonText: "Surat Lamaran sesuai format SSCASN", label: "Surat Lamaran" },
    ],
  };
  const baseExcelRec = {
    nik: "3273011910990001",
    nama_ktp: "BUDI SANTOSO",
    jenis_formasi: "UMUM",
    jabatan: "Analis Hukum Ahli Pertama",
    pendidikan: "S-1 Ilmu Hukum",
    ipk: "3.52",
    tgl_ijazah: "2024-07-24",
    tahun_lulus: "2024",
    tgl_lahir_ktp: "1999-10-19",
    tgl_lahir_ijazah: "1999-10-19",
  };
  const cleanTranskrip = {
    ok: true,
    corrupt: false,
    doc_type: "transkrip",
    page_count: 3,
    ipk_found: 3.52,
    identity: { nama: "BUDI SANTOSO", tgl_lahir: "1999-10-19" },
    cross_check: { has_mismatch: false, fields: { nama: { status: "match" }, tgl_lahir: { status: "match" } } },
    checks: {
      title_ok: true,
      title_matched: "Transkrip Akademik",
      bottom_stamp: true,
      transkrip_tte: false,
      transkrip_color: true,
      legalisir_detected: false,
      ipk_found: 3.52,
      ipk_matches_ref: true,
      prodi_found: "Ilmu Hukum",
      prodi_matches_ref: true,
      is_ptln: false,
      akred_present: true,
      akred_pt_ok: true,
      akred_prodi_ok: true,
      akred_source_ok: true,
      akred_validity: "valid",
    },
    findings: [{ severity: "MS", title: "Semua Bersih", tms_id: "" }],
  };
  const cleanLamaran = {
    ok: true,
    corrupt: false,
    doc_type: "surat_lamaran",
    page_count: 2,
    identity: { nik: "3273011910990001", nama: "BUDI SANTOSO", tgl_lahir: "1999-10-19" },
    cross_check: { has_mismatch: false, fields: { nik: { status: "match" }, nama: { status: "match" }, tgl_lahir: { status: "match" } } },
    surat_lamaran_auth: {
      eligible_auto_valid: true,
      meterai: { confidence: "high", kind: "e_meterai" },
      signature: { confidence: "high", kind: "wet", ink_color: "black" },
    },
    findings: [{ severity: "MS", title: "Surat Lamaran OK", tms_id: "" }],
  };

  // Case 1: Clean S-1 Umum -> expands KTP, sends rich S-1 reference_json, keeps viewers open, auto-toggles BOTH Valid!
  const c1 = buildSidepanelE2E({
    pageData: basePageData,
    excelRec: baseExcelRec,
    ocrTranskripResp: cleanTranskrip,
    ocrLamaranResp: cleanLamaran,
  });
  await new Promise((r) => setTimeout(r, 25));
  // Switch to S-1 mode
  c1.getEl("btnModeS1").listeners.click[0]();
  assert.equal(c1.getEl("inAutoS1Jabatan").children.length, 12, "1 ALL_S1 + 11 S-1 jabatan");
  await c1.getEl("btnQuickSlta").listeners.click[0]();

  const trCall = c1.analyzeCalls.find((x) => x.doc_type === "transkrip");
  assert.ok(trCall, "must call /analyze with doc_type='transkrip'");
  assert.equal(trCall.reference.ipk, "3.52");
  assert.equal(trCall.reference.prodi, "S-1 Ilmu Hukum");
  assert.equal(trCall.reference.perguruan_tinggi, "Universitas Padjadjaran");
  assert.equal(trCall.reference.tgl_lulus, "2024-07-24");
  assert.equal(trCall.reference.tahun_lulus, "2024");
  const slCall = c1.analyzeCalls.find((x) => x.doc_type === "surat_lamaran");
  assert.ok(slCall, "must call /analyze with doc_type='surat_lamaran'");
  assert.equal(slCall.reference.pendidikan, "S-1 Ilmu Hukum");
  assert.equal(slCall.reference.perguruan_tinggi, "Universitas Padjadjaran");
  assert.equal(slCall.reference.jenis_kebutuhan, "Umum");
  assert.equal(slCall.reference.jabatan, "Analis Hukum Ahli Pertama");
  assert.equal(slCall.reference.penempatan, "Kementerian Hukum - Kantor Wilayah");
  assert.ok(c1.sentMessages.some((m) => m.type === "EXPAND_KTP_SECTION"));
  assert.ok(c1.sentMessages.some((m) => m.type === "SET_DOC_VALID"));
  assert.ok(c1.sentMessages.some((m) => m.type === "SET_SURAT_LAMARAN_VALID"));
  assert.ok(c1.sentMessages.filter((m) => m.type === "OPEN_AND_FETCH_DOC_BUTTON").every((m) => m.autoClose === false));
  assert.equal(c1.sentMessages.some((m) => m.type === "FILL_TMS_TEXTAREA"), false);

  // Case 2: Cum Laude (Formasi Khusus) -> blocked BEFORE OCR & NEVER toggles Valid!
  const c2 = buildSidepanelE2E({
    pageData: { ...basePageData, formasi: "Cum Laude" },
    excelRec: { ...baseExcelRec, jenis_formasi: "LULUSAN TERBAIK" },
    ocrTranskripResp: cleanTranskrip,
    ocrLamaranResp: cleanLamaran,
  });
  await new Promise((r) => setTimeout(r, 25));
  c2.getEl("btnModeS1").listeners.click[0]();
  await c2.getEl("btnQuickSlta").listeners.click[0]();
  assert.equal(c2.analyzeCalls.length, 0, "must NOT scan Cum Laude in Mode Cepat S-1 Umum");
  assert.equal(c2.sentMessages.some((m) => m.type === "SET_DOC_VALID"), false);

  // Case 3: Clear IPK TMS (2.50 < 2.75) -> auto-selects dropdown reason, NEVER toggles Valid, NEVER fills textarea!
  const c3 = buildSidepanelE2E({
    pageData: { ...basePageData, ipk: "2.50" },
    excelRec: { ...baseExcelRec, ipk: "2.50" },
    ocrTranskripResp: {
      ...cleanTranskrip,
      ipk_found: 2.5,
      checks: { ...cleanTranskrip.checks, ipk_found: 2.5 },
      findings: [{ severity: "TMS", title: "IPK Transkrip TMS: 2.50 (< 2,75)", tms_id: "3k" }],
    },
    ocrLamaranResp: cleanLamaran,
  });
  await new Promise((r) => setTimeout(r, 25));
  c3.getEl("btnModeS1").listeners.click[0]();
  await c3.getEl("btnQuickSlta").listeners.click[0]();
  assert.equal(c3.sentMessages.some((m) => m.type === "SET_DOC_VALID"), false);
  const tmsSelectMsg = c3.sentMessages.find((m) => m.type === "SELECT_DOC_TMS_REASON" && m.docKind === "transkrip");
  assert.ok(tmsSelectMsg, "must auto-select Transkrip TMS dropdown for IPK < 2.75");
  assert.equal(tmsSelectMsg.optionText, "IPK/Nilai tidak memenuhi syarat minimum instansi");
  assert.equal(c3.sentMessages.some((m) => m.type === "FILL_TMS_TEXTAREA"), false);

  // Case 4: Analis KI where SSCASN says 'S-1 Hukum' and Transkrip OCR says 'Ilmu Hukum' (both MS in rules_2026.json!) -> reconciles MS & allows Auto-Valid!
  const c4 = buildSidepanelE2E({
    pageData: {
      ...basePageData,
      jabatan: "Analis Kekayaan Intelektual Ahli Pertama",
      prodi: "S-1 Hukum",
    },
    excelRec: {
      ...baseExcelRec,
      jabatan: "Analis Kekayaan Intelektual Ahli Pertama",
      pendidikan: "S-1 HUKUM",
    },
    ocrTranskripResp: {
      ...cleanTranskrip,
      checks: {
        ...cleanTranskrip.checks,
        prodi_found: "Ilmu Hukum",
        prodi_matches_ref: false,
      },
      findings: [
        { severity: "MS", title: "Scan Berwarna Terdeteksi pada Transkrip", tms_id: "" },
        { severity: "WARN", title: 'Beda Prodi: Transkrip "Ilmu Hukum" vs SSCASN "S-1 HUKUM"', tms_id: "3m" },
      ],
    },
    ocrLamaranResp: cleanLamaran,
  });
  await new Promise((r) => setTimeout(r, 25));
  c4.getEl("btnModeS1").listeners.click[0]();
  await c4.getEl("btnQuickSlta").listeners.click[0]();
  assert.ok(c4.sentMessages.some((m) => m.type === "SET_DOC_VALID"), "Ilmu Hukum <-> S-1 Hukum on Analis KI must allow Auto-Valid");

  // Case 5: Mode Cepat SLTA passes tahun_lulus to /analyze on clean Daftar Nilai (Auto-Valid),
  // while SKHUN/SKHU (TMS 3f) blocks Auto-Valid and auto-selects TMS 3f!
  const c5 = buildSidepanelE2E({
    pageData: {
      ...basePageData,
      jabatan: "PENGADMINISTRASI PERKANTORAN",
      prodi: "SLTA SEDERAJAT",
      tahun_lulus: "2019",
      tgl_ijazah_doc: "2019-05-13",
    },
    excelRec: {
      ...baseExcelRec,
      jabatan: "PENGADMINISTRASI PERKANTORAN",
      pendidikan: "SLTA SEDERAJAT",
      tahun_lulus: "2019",
      tgl_ijazah: "2019-05-13",
    },
    ocrTranskripResp: {
      ok: true,
      corrupt: false,
      doc_type: "transkrip_slta",
      page_count: 1,
      identity: { nama: "BUDI SANTOSO", tgl_lahir: "1999-10-19" },
      cross_check: { has_mismatch: false, fields: { nama: { status: "match" }, tgl_lahir: { status: "match" } } },
      checks: { title_ok: true, title_matched: "Daftar Nilai", bottom_stamp: true, legalisir_detected: false },
      findings: [{ severity: "MS", title: "Judul Dokumen Sesuai (Daftar Nilai)", tms_id: "" }],
    },
    ocrLamaranResp: cleanLamaran,
  });
  await new Promise((r) => setTimeout(r, 25));
  await c5.getEl("btnQuickSlta").listeners.click[0]();
  const sltaCall = c5.analyzeCalls.find((x) => x.doc_type === "transkrip_slta");
  assert.ok(sltaCall, "must call /analyze with transkrip_slta");
  assert.equal(sltaCall.reference.tahun_lulus, "2019", "SLTA quick check must pass tahun_lulus");
  assert.ok(c5.sentMessages.some((m) => m.type === "SET_DOC_VALID"), "clean Daftar Nilai SLTA must auto-toggle Valid");

  const c5Skhu = buildSidepanelE2E({
    pageData: {
      ...basePageData,
      jabatan: "PENGADMINISTRASI PERKANTORAN",
      prodi: "SLTA SEDERAJAT",
      tahun_lulus: "2019",
      tgl_ijazah_doc: "2019-05-13",
    },
    excelRec: {
      ...baseExcelRec,
      jabatan: "PENGADMINISTRASI PERKANTORAN",
      pendidikan: "SLTA SEDERAJAT",
      tahun_lulus: "2019",
      tgl_ijazah: "2019-05-13",
    },
    ocrTranskripResp: {
      ok: true,
      corrupt: false,
      doc_type: "transkrip_slta",
      page_count: 1,
      identity: { nama: "BUDI SANTOSO", tgl_lahir: "1999-10-19" },
      cross_check: { has_mismatch: false, fields: { nama: { status: "match" }, tgl_lahir: { status: "match" } } },
      checks: { title_ok: false, skhu_detected: true, skhu_label: "SKHUN", bottom_stamp: true, legalisir_detected: false },
      findings: [{ severity: "TMS", title: "Terdeteksi 'SKHUN' — Bukan Transkrip / Daftar Nilai (TMS 3o)", tms_id: "3o" }],
    },
    ocrLamaranResp: cleanLamaran,
  });
  await new Promise((r) => setTimeout(r, 25));
  await c5Skhu.getEl("btnQuickSlta").listeners.click[0]();
  assert.equal(c5Skhu.sentMessages.some((m) => m.type === "SET_DOC_VALID"), false, "SKHUN must NEVER auto-toggle Valid");
  const skhuTmsMsg = c5Skhu.sentMessages.find((m) => m.type === "SELECT_DOC_TMS_REASON" && m.docKind === "transkrip");
  assert.ok(skhuTmsMsg, "SKHUN must auto-select TMS reason 3o");
  assert.equal(skhuTmsMsg.optionText, "Transkrip Nilai tidak memenuhi persyaratan");

  // Case 6: Pemeriksa Paten where SSCASN says 'S-1 TEKNOLOGI PERTANIAN' and Transkrip + Akred Prodi say 'Teknologi Hasil Pertanian'
  // (officially decided MS Col D under S-1 Teknologi Pertanian!) -> reconciles BOTH Transkrip & Akred Prodi and allows Auto-Valid!
  const c6 = buildSidepanelE2E({
    pageData: {
      ...basePageData,
      jabatan: "Pemeriksa Paten Ahli Pertama",
      prodi: "S-1 Teknologi Pertanian",
    },
    excelRec: {
      ...baseExcelRec,
      jabatan: "Pemeriksa Paten Ahli Pertama",
      pendidikan: "S-1 TEKNOLOGI PERTANIAN",
    },
    ocrTranskripResp: {
      ...cleanTranskrip,
      checks: {
        ...cleanTranskrip.checks,
        prodi_found: "Teknologi Hasil Pertanian",
        prodi_matches_ref: false,
        akred_prodi_checked: true,
        akred_prodi_found: "Teknologi Hasil Pertanian",
        akred_prodi_matches_ref: false,
      },
      findings: [
        { severity: "MS", title: "Scan Berwarna Terdeteksi pada Transkrip", tms_id: "" },
        { severity: "WARN", title: 'Beda Prodi: Transkrip "Teknologi Hasil Pertanian" vs SSCASN "S-1 TEKNOLOGI PERTANIAN"', tms_id: "3m" },
        { severity: "WARN", title: 'Prodi pada Akreditasi Berbeda: "Teknologi Hasil Pertanian" vs SSCASN "S-1 TEKNOLOGI PERTANIAN"', tms_id: "4a" },
      ],
    },
    ocrLamaranResp: cleanLamaran,
  });
  await new Promise((r) => setTimeout(r, 25));
  c6.getEl("btnModeS1").listeners.click[0]();
  await c6.getEl("btnQuickSlta").listeners.click[0]();
  assert.ok(
    c6.sentMessages.some((m) => m.type === "SET_DOC_VALID"),
    "Pemeriksa Paten Col C (S-1 Teknologi Pertanian) <-> Col D (Teknologi Hasil Pertanian) must reconcile & allow Auto-Valid"
  );

  // Case 7: Analis KI where SSCASN says 'S-1 HUKUM' and Transkrip OCR says 'Hukum Ekonomi Syariah' (Col F DISEPAKATI TMS 3n PermenPANRB 19/2026)
  // -> promotes Beda Prodi finding to decisive TMS 3n, blocks Auto-Valid, and does NOT falsely auto-select TMS dropdown from OCR alone
  const c7 = buildSidepanelE2E({
    pageData: {
      ...basePageData,
      jabatan: "Analis Kekayaan Intelektual Ahli Pertama",
      prodi: "S-1 Hukum",
    },
    excelRec: {
      ...baseExcelRec,
      jabatan: "Analis Kekayaan Intelektual Ahli Pertama",
      pendidikan: "S-1 HUKUM",
    },
    ocrTranskripResp: {
      ...cleanTranskrip,
      checks: {
        ...cleanTranskrip.checks,
        prodi_found: "Hukum Ekonomi Syariah",
        prodi_matches_ref: false,
      },
      findings: [
        { severity: "MS", title: "Scan Berwarna Terdeteksi pada Transkrip", tms_id: "" },
        { severity: "WARN", title: 'Beda Prodi: Transkrip "Hukum Ekonomi Syariah" vs SSCASN "S-1 HUKUM"', tms_id: "3m" },
      ],
    },
    ocrLamaranResp: cleanLamaran,
  });
  await new Promise((r) => setTimeout(r, 25));
  c7.getEl("btnModeS1").listeners.click[0]();
  await c7.getEl("btnQuickSlta").listeners.click[0]();
  assert.equal(c7.sentMessages.some((m) => m.type === "SET_DOC_VALID"), false, "Col F TMS on Transkrip OCR must block Auto-Valid");
  assert.equal(
    c7.sentMessages.some((m) => m.type === "SELECT_DOC_TMS_REASON" && m.docKind === "transkrip"),
    false,
    "OCR-only prodi mismatch must stay human-verified before selecting TMS dropdown"
  );

  // Case 8: Pemeriksa Desain Industri where SSCASN says 'S-1 DESAIN KOMUNIKASI VISUAL' and Transkrip + Akred say 'Seni Rupa'
  // (S-1 Seni Rupa IS MS for Pemeriksa Desain Industri!) -> reconciles BOTH findings to decisive MS and allows Auto-Valid!
  const c8 = buildSidepanelE2E({
    pageData: {
      ...basePageData,
      jabatan: "Pemeriksa Desain Industri Ahli Pertama",
      prodi: "S-1 DESAIN KOMUNIKASI VISUAL",
    },
    excelRec: {
      ...baseExcelRec,
      jabatan: "Pemeriksa Desain Industri Ahli Pertama",
      pendidikan: "S-1 DESAIN KOMUNIKASI VISUAL",
    },
    ocrTranskripResp: {
      ...cleanTranskrip,
      checks: {
        ...cleanTranskrip.checks,
        prodi_found: "Seni Rupa",
        prodi_matches_ref: false,
        akred_prodi_checked: true,
        akred_prodi_found: "Seni Rupa",
        akred_prodi_matches_ref: false,
      },
      findings: [
        { severity: "MS", title: "Scan Berwarna Terdeteksi pada Transkrip", tms_id: "" },
        { severity: "WARN", title: 'Beda Prodi: Transkrip "Seni Rupa" vs SSCASN "S-1 DESAIN KOMUNIKASI VISUAL"', tms_id: "3m" },
        { severity: "WARN", title: 'Prodi pada Akreditasi Berbeda: "Seni Rupa" vs SSCASN "S-1 DESAIN KOMUNIKASI VISUAL"', tms_id: "4d" },
      ],
    },
    ocrLamaranResp: cleanLamaran,
  });
  await new Promise((r) => setTimeout(r, 25));
  c8.getEl("btnModeS1").listeners.click[0]();
  await c8.getEl("btnQuickSlta").listeners.click[0]();
  assert.ok(
    c8.sentMessages.some((m) => m.type === "SET_DOC_VALID"),
    "Pemeriksa Desain Industri with Transkrip 'Seni Rupa' (MS) vs SSCASN DKV must reconcile to MS and allow Auto-Valid"
  );

  // Case 9: Analis Kekayaan Intelektual where SSCASN says 'S-1 Hukum' and Transkrip says 'Seni karawitan'
  // (matches Kompulir Col E 'S-1 Seni karawitan') -> blocks Auto-Valid and surfaces explicit Kompulir WARN (not generic Beda Prodi)
  const c9 = buildSidepanelE2E({
    pageData: {
      ...basePageData,
      jabatan: "Analis Kekayaan Intelektual Ahli Pertama",
      prodi: "S-1 Hukum",
    },
    excelRec: {
      ...baseExcelRec,
      jabatan: "Analis Kekayaan Intelektual Ahli Pertama",
      pendidikan: "S-1 Hukum",
    },
    ocrTranskripResp: {
      ...cleanTranskrip,
      checks: {
        ...cleanTranskrip.checks,
        prodi_found: "Seni karawitan",
        prodi_matches_ref: false,
      },
      findings: [
        { severity: "MS", title: "Scan Berwarna Terdeteksi pada Transkrip", tms_id: "" },
        { severity: "WARN", title: 'Beda Prodi: Transkrip "Seni karawitan" vs SSCASN "S-1 Hukum"', tms_id: "3m" },
      ],
    },
    ocrLamaranResp: cleanLamaran,
  });
  await new Promise((r) => setTimeout(r, 25));
  c9.getEl("btnModeS1").listeners.click[0]();
  await c9.getEl("btnQuickSlta").listeners.click[0]();
  assert.equal(
    c9.sentMessages.some((m) => m.type === "SET_DOC_VALID"),
    false,
    "Analis Kekayaan Intelektual with Transkrip 'Seni karawitan' (Kompulir Dibahas) must block Auto-Valid"
  );

  // Case 10: SPBE where SSCASN says 'S-1 Teknik Informatika' (MS) and OCR reads minor typo 'Teknik Infomatika'
  // with prodi_matches_ref=true -> must NOT emit false TMS on main panel, must stay MS on floating card, and must allow Auto-Valid!
  const collectText = (el) => {
    if (!el) return "";
    return [el.textContent || "", ...(el.children || []).map(collectText)].join(" ");
  };
  const c10 = buildSidepanelE2E({
    pageData: {
      ...basePageData,
      jabatan: "Penata Kelola Informatika Sistem Pemerintahan Berbasis Elektronik (SPBE) Ahli Pertama",
      prodi: "S-1 Teknik Informatika",
    },
    excelRec: {
      ...baseExcelRec,
      jabatan: "Penata Kelola Informatika Sistem Pemerintahan Berbasis Elektronik (SPBE) Ahli Pertama",
      pendidikan: "S-1 Teknik Informatika",
    },
    ocrTranskripResp: {
      ...cleanTranskrip,
      checks: {
        ...cleanTranskrip.checks,
        prodi_found: "Teknik Infomatika",
        prodi_matches_ref: true,
      },
      findings: [
        { severity: "MS", title: "Scan Berwarna Terdeteksi pada Transkrip", tms_id: "" },
        { severity: "MS", title: "Prodi di Transkrip Cocok (Teknik Infomatika)", tms_id: "" },
      ],
    },
    ocrLamaranResp: cleanLamaran,
  });
  await new Promise((r) => setTimeout(r, 25));
  c10.getEl("btnModeS1").listeners.click[0]();
  await c10.getEl("btnQuickSlta").listeners.click[0]();
  const c10Text = collectText(c10.getEl("sltaQuickResults"));
  assert.equal(
    /OCR Prodi Transkrip|Prodi Tidak Cocok/i.test(c10Text),
    false,
    "Minor OCR typo ('Teknik Infomatika') with prodi_matches_ref=true must NOT emit false TMS in main panel"
  );
  const c10Inspector = c10.sentMessages.filter((m) => m.type === "UPDATE_FLOATING_INSPECTOR" && m.mode === "replace").pop();
  assert.ok(c10Inspector, "Mode Cepat S-1 must send UPDATE_FLOATING_INSPECTOR");
  assert.equal(
    (c10Inspector.biodataFindings || []).some((f) => f.severity === "TMS"),
    false,
    "Floating inspector biodataFindings must stay MS for minor OCR typo"
  );
  assert.ok(
    c10.sentMessages.some((m) => m.type === "SET_DOC_VALID"),
    "Minor OCR typo ('Teknik Infomatika') matched to MS SSCASN Prodi must still allow Auto-Valid"
  );

  // Case 11: Main panel <-> floating card sync when SSCASN prodi is empty (prodi_matches_ref=null)
  // and OCR Transkrip reads a TMS prodi ('Hukum Ekonomi Syariah' on Analis KI) -> BOTH main panel and floating inspector show TMS 3n!
  const c11 = buildSidepanelE2E({
    pageData: {
      ...basePageData,
      jabatan: "Analis Kekayaan Intelektual Ahli Pertama",
      prodi: "",
    },
    excelRec: {
      ...baseExcelRec,
      jabatan: "Analis Kekayaan Intelektual Ahli Pertama",
      pendidikan: "",
    },
    ocrTranskripResp: {
      ...cleanTranskrip,
      checks: {
        ...cleanTranskrip.checks,
        prodi_found: "Hukum Ekonomi Syariah",
        prodi_matches_ref: null,
      },
      findings: [{ severity: "MS", title: "Scan Berwarna Terdeteksi pada Transkrip", tms_id: "" }],
    },
    ocrLamaranResp: cleanLamaran,
  });
  await new Promise((r) => setTimeout(r, 25));
  c11.getEl("btnModeS1").listeners.click[0]();
  await c11.getEl("btnQuickSlta").listeners.click[0]();
  const c11Inspector = c11.sentMessages.filter((m) => m.type === "UPDATE_FLOATING_INSPECTOR" && m.mode === "replace").pop();
  assert.ok(c11Inspector, "Mode Cepat S-1 must send UPDATE_FLOATING_INSPECTOR");
  assert.ok(
    (c11Inspector.biodataFindings || []).some(
      (f) => f.severity === "TMS" && f.tms_id === "3n" && /Hukum Ekonomi Syariah/i.test(f.title || "")
    ),
    "Floating inspector must stay synced with main panel when standalone prodiOcrCheck is TMS"
  );
  const c11Guard = c11.sentMessages.filter((m) => m.type === "SET_PAGE_TMS_GUARD_CONTEXT" && m.mode === "replace").pop();
  assert.equal(
    (c11Guard?.tmsItems || []).some((it) => it.tmsId === "3n"),
    false,
    "Page TMS Guard must still ignore OCR-only Prodi TMS without human verification"
  );
});

test("content.js extractPageData does not misclassify Umum applicant as Khusus from explanatory bodyText", async () => {
  const body = new StubEl("body", {
    innerText:
      "BUDI SANTOSO\n3273011910990001\nTgl Lahir KTP: 19-10-1999\nTgl Lahir Ijazah: 19-10-1999\n" +
      "Jenis Formasi: UMUM\n" +
      "Status: Bukan Penyandang Disabilitas\n" +
      "Transkrip Nilai + Akreditasi (kecuali pelamar Lulusan Terbaik / Cum Laude terpisah)",
  });
  const { dispatch } = createContentHarness(
    body,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026/detail"
  );
  const resp = await dispatch({ type: "EXTRACT_SSCASN_DATA" });
  assert.equal(resp.ok, true);
  assert.equal(resp.data.formasi, "Umum");
});

test("applyVisualHighlightsAsync dispatches KTP + annotated PDF highlights non-blockingly and survives 404/network failure silently", async () => {
  const sentMessages = [];
  const postCalls = [];
  let chkEnabled = true;

  const sandbox = {
    window: {},
    document: {
      getElementById: (id) => (id === "chkAutoHighlightDocs" ? { checked: chkEnabled } : null),
      createElement: (tag) => new StubEl(tag),
      querySelectorAll: () => [],
    },
    AbortSignal: { timeout: () => undefined },
    Uint8Array,
    btoa: (s) => Buffer.from(s, "binary").toString("base64"),
    chrome: {
      runtime: { getURL: (p) => p },
      storage: { local: { get: () => {}, set: () => {} } },
      tabs: {
        sendMessage: async (_tabId, msg) => {
          sentMessages.push(msg);
          return { ok: true };
        },
      },
      scripting: { executeScript: async () => {} },
    },
    fetch: async (url, init = {}) => {
      if (String(url).includes("/annotated-pdf/tok-ok")) {
        postCalls.push({ url, body: JSON.parse(init.body || "{}") });
        const bytes = Buffer.from("%PDF-1.4 ANNOTATED");
        return {
          ok: true,
          status: 200,
          arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
        };
      }
      if (String(url).includes("/annotated-pdf/tok-404")) {
        return { ok: false, status: 404 };
      }
      if (String(url).includes("/annotated-pdf/tok-err")) {
        throw new Error("connection refused");
      }
      return new Promise(() => {});
    },
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    performance: { now: () => 0 },
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(sidepanelCode, ctx);

  // 1. Happy path (real 0-based page + bbox_norm + category schema) + 404 + network error all in one batch!
  await ctx.applyVisualHighlightsAsync({
    tabId: 77,
    jobs: [
      {
        kind: "ktp",
        ktpImgUrl: "https://verifikasi-sscasn.bkn.go.id/ktp.jpg",
        ocrData: {
          highlights: [{ page: 0, category: "ttl", label: "OK TTL", severity: "MS", bbox_norm: [0.2, 0.3, 0.6, 0.4], text: "1990-01-01" }],
        },
        overrides: [{ category: "ttl", severity: "TMS", label: "Usia TMS!" }],
      },
      {
        kind: "pdf",
        buttonText: "Surat Lamaran sesuai format SSCASN",
        sourceUrl: "blob:https://verifikasi-sscasn.bkn.go.id/sl-1",
        docType: "surat_lamaran",
        ocrData: {
          doc_type: "surat_lamaran",
          annotated_pdf_id: "tok-ok",
          highlight_target_page: 0,
          highlight_alert_pages: [2],
          highlights: [
            { page: 0, category: "tujuan_surat", label: "OK Tujuan", severity: "MS", bbox_norm: [0.1, 0.1, 0.5, 0.2] },
            { page: 1, category: "meterai", label: "CEK Meterai (2j)", severity: "WARN", bbox_norm: [0.5, 0.7, 0.8, 0.9] },
          ],
        },
        overrides: [],
      },
      {
        kind: "pdf",
        buttonText: "Transkrip atau Daftar Nilai Asli",
        sourceUrl: "blob:https://verifikasi-sscasn.bkn.go.id/tr-404",
        docType: "transkrip",
        ocrData: {
          doc_type: "transkrip",
          annotated_pdf_id: "tok-404",
          highlights: [{ page: 0, category: "ipk", severity: "MS", bbox_norm: [0.1, 0.5, 0.3, 0.6] }],
        },
      },
      {
        kind: "pdf",
        buttonText: "Dokumen Offline",
        sourceUrl: "blob:https://verifikasi-sscasn.bkn.go.id/tr-err",
        docType: "transkrip",
        ocrData: {
          doc_type: "transkrip",
          annotated_pdf_id: "tok-err",
          highlights: [{ page: 0, category: "ipk", severity: "MS", bbox_norm: [0.1, 0.5, 0.3, 0.6] }],
        },
      },
    ],
  });

  const ktpMsg = sentMessages.find((m) => m.type === "APPLY_KTP_HIGHLIGHTS");
  assert.ok(ktpMsg, "must dispatch APPLY_KTP_HIGHLIGHTS");
  assert.equal(ktpMsg.highlights[0].severity, "TMS", "client override must elevate KTP TTL to TMS");

  const pdfMsg = sentMessages.find((m) => m.type === "APPLY_PDF_HIGHLIGHTS");
  assert.ok(pdfMsg, "must dispatch APPLY_PDF_HIGHLIGHTS for tok-ok");
  // C2 regression: Page-1 clean + Page-2 WARN (page: 1 zero-based) MUST yield alertPages=[2] and targetPage=0 (stay on Page 2 bottom!)
  assert.deepEqual(Array.from(pdfMsg.alertPages), [2], "0-based page: 1 MUST map to 1-based Hal 2, NOT Hal 1");
  assert.equal(pdfMsg.targetPage, 0, "clean Page 1 with Page-2 alert must keep targetPage=0 (bottom of Page 2)");
  assert.equal(Buffer.from(pdfMsg.annotatedBase64, "base64").toString(), "%PDF-1.4 ANNOTATED");
  assert.equal(postCalls.length, 1);

  // 2. When global toggle #chkAutoHighlightDocs is OFF, zero messages sent!
  sentMessages.length = 0;
  chkEnabled = false;
  await ctx.applyVisualHighlightsAsync({
    tabId: 77,
    jobs: [
      {
        kind: "ktp",
        ktpImgUrl: "https://verifikasi-sscasn.bkn.go.id/ktp.jpg",
        ocrData: { highlights: [{ page: 0, category: "nik", severity: "MS", bbox_norm: [0.2, 0.1, 0.6, 0.2] }] },
      },
    ],
  });
  assert.equal(sentMessages.length, 0, "must do nothing when chkAutoHighlightDocs is unchecked");
});

test("content.js GET_SSCASN_PAGE_STATE and CLICK_TOP_S1_VERIFIKASI recognize SSCASN truncated Jabatan filter chips (e.g. Pemeriksa Desain Industri Ahl...)", async () => {
  const body = new StubEl("body", {
    innerText:
      "Daftar Pelamar\nFilter Data: Status: BELUM_VERIFIKASI Jabatan: Pemeriksa Desain Industri Ahl... Jenis Formasi: UMUM",
  });
  const desainCard = makeListCard({
    nik: "6472052310040001",
    reg: "3008111899451935",
    jabatan: "Pemeriksa Desain Industri Ahli Pertama",
    pendidikan: "S-1 DESAIN PRODUK",
  });
  body.appendChild(desainCard.card);

  const { dispatch } = createContentHarness(
    body,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026"
  );

  const stDesain = await dispatch({
    type: "GET_SSCASN_PAGE_STATE",
    mode: "s1",
    targetJabatan: "Pemeriksa Desain Industri Ahli Pertama",
  });
  assert.equal(stDesain.ok, true);
  assert.equal(stDesain.state.filterActive, true);
  assert.equal(stDesain.state.s1CardCount, 1);

  const clickDesain = await dispatch({
    type: "CLICK_TOP_S1_VERIFIKASI",
    targetJabatan: "Pemeriksa Desain Industri Ahli Pertama",
  });
  assert.equal(clickDesain.ok, true);
  assert.equal(clickDesain.nik, "6472052310040001");
  assert.equal(desainCard.btn.clicks, 1);

  // Mismatched truncated chip must STILL be rejected!
  const stWrong = await dispatch({
    type: "GET_SSCASN_PAGE_STATE",
    mode: "s1",
    targetJabatan: "Analis Kekayaan Intelektual Ahli Pertama",
  });
  assert.equal(stWrong.state.filterActive, false);

  // Unicode ellipsis and close icon on same line for Perancang & SPBE long names
  body.innerText =
    "Filter Data: Status: BELUM_VERIFIKASI Jabatan: Perancang Peraturan Perundang… × Jenis Formasi: UMUM";
  const stPerancang = await dispatch({
    type: "GET_SSCASN_PAGE_STATE",
    mode: "s1",
    targetJabatan: "Perancang Peraturan Perundang-undangan Ahli Pertama",
  });
  assert.equal(stPerancang.state.filterActive, true);

  body.innerText =
    "Filter Data: Status: BELUM_VERIFIKASI Jabatan: Penata Kelola Informatika Sis... Jenis Formasi: UMUM";
  const stSpbeLong = await dispatch({
    type: "GET_SSCASN_PAGE_STATE",
    mode: "s1",
    targetJabatan:
      "Penata Kelola Informatika Sistem Pemerintahan Berbasis Elektronik (SPBE) Ahli Pertama",
  });
  assert.equal(stSpbeLong.state.filterActive, true);

  body.innerText =
    "Filter Data: Status: BELUM_VERIFIKASI Jabatan: Penata Kelola Informatika SPB... Jenis Formasi: UMUM";
  const stSpbeShort = await dispatch({
    type: "GET_SSCASN_PAGE_STATE",
    mode: "s1",
    targetJabatan:
      "Penata Kelola Informatika Sistem Pemerintahan Berbasis Elektronik (SPBE) Ahli Pertama",
  });
  assert.equal(stSpbeShort.state.filterActive, true);
});

test("content.js S-1 filter supports statusFilter RESET and blocks BELUM_VERIFIKASI mismatch", async () => {
  const body = new StubEl("body", { innerText: "" });
  const statusSelect = new StubEl("select", {
    name: "status_verifikasi",
    options: [
      { value: "", text: "Semua Status" },
      { value: "BELUM_VERIFIKASI", text: "BELUM_VERIFIKASI" },
      { value: "RESET", text: "RESET" },
    ],
  });
  const jabSelect = new StubEl("select", {
    name: "Jabatan",
    options: [
      { value: "", text: "Semua Jabatan" },
      { value: "ah", text: "Analis Hukum Ahli Pertama" },
    ],
  });
  const jfSelect = new StubEl("select", {
    name: "Jenis Formasi",
    options: [
      { value: "", text: "Semua Jenis Formasi" },
      { value: "umum", text: "UMUM" },
    ],
  });
  const applyBtn = new StubEl("button", { innerText: "Terapkan" });
  body.appendChild(statusSelect);
  body.appendChild(jabSelect);
  body.appendChild(jfSelect);
  body.appendChild(applyBtn);

  const { dispatch } = createContentHarness(
    body,
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026"
  );

  const r1 = await dispatch({
    type: "APPLY_S1_UMUM_FILTER",
    targetJabatan: "Analis Hukum Ahli Pertama",
    statusFilter: "RESET",
  });
  assert.equal(r1.ok, true);
  assert.equal(statusSelect.value, "RESET");
  assert.match(r1.message, /Status: RESET ✓/);

  body.innerText =
    "Filter Data: Status: BELUM_VERIFIKASI Jabatan: Analis Hukum Ahli Pertama Jenis Formasi: UMUM";
  const stMismatch = await dispatch({
    type: "GET_SSCASN_PAGE_STATE",
    mode: "s1",
    targetJabatan: "Analis Hukum Ahli Pertama",
    statusFilter: "RESET",
  });
  assert.equal(stMismatch.state.filterActive, false);

  body.innerText =
    "Filter Data: Status: RESET Jabatan: Analis Hukum Ahli Pertama Jenis Formasi: UMUM";
  const stMatch = await dispatch({
    type: "GET_SSCASN_PAGE_STATE",
    mode: "s1",
    targetJabatan: "Analis Hukum Ahli Pertama",
    statusFilter: "RESET",
  });
  assert.equal(stMatch.state.filterActive, true);
});
