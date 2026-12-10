import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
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
    this.innerHTML = "";
    this.offsetParent = attrs.hidden ? null : {};
    this.disabled = Boolean(attrs.disabled);
    this.hidden = Boolean(attrs.hiddenAttr);
    this.dataset = { ...(attrs.dataset || {}) };
    this.style = { ...(attrs.style || {}) };
    this.value = attrs.value || "";
    this.options = attrs.options || [];
    this.selectedIndex = 0;
    this.checked = Boolean(attrs.checked);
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
      if (["innerText", "textContent", "className", "hidden", "hiddenAttr", "disabled", "dataset", "style", "value", "options", "checked"].includes(k)) continue;
      this.attrs[k] = String(v);
    }
  }
  get id() { return this.attrs.id || ""; }
  set id(v) { this.attrs.id = String(v); }
  get className() { return Array.from(this.classList._set).join(" "); }
  set className(v) { this.classList._set = new Set(String(v || "").split(/\s+/).filter(Boolean)); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  appendChild(ch) {
    ch.parentElement = this;
    this.children.push(ch);
    this.childNodes.push(ch);
    return ch;
  }
  prepend(ch) {
    ch.parentElement = this;
    this.children.unshift(ch);
    this.childNodes.unshift(ch);
    return ch;
  }
  addEventListener(evt, fn) {
    this.listeners[evt] = this.listeners[evt] || [];
    this.listeners[evt].push(fn);
  }
  trigger(evt) {
    for (const fn of this.listeners[evt] || []) fn({ target: this });
  }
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

class FakeAudioContext {
  constructor() {
    this.state = "suspended";
    this.currentTime = 1.0;
    this.destination = {};
    this.resumedCount = 0;
    this.oscillators = [];
  }
  resume() {
    this.resumedCount += 1;
    this.state = "running";
    return Promise.resolve();
  }
  createOscillator() {
    const osc = {
      type: "sine",
      frequency: { setValueAtTime: (f, t) => { osc._freq = f; osc._t0 = t; } },
      connect: () => {},
      start: (t) => { osc.startedAt = t; },
      stop: (t) => { osc.stoppedAt = t; },
    };
    this.oscillators.push(osc);
    return osc;
  }
  createGain() {
    return {
      gain: {
        setValueAtTime: () => {},
        exponentialRampToValueAtTime: () => {},
      },
      connect: () => {},
    };
  }
}

function buildSidepanelSoundHarness({ initialStorage = {}, onMessage, onFetch }) {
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
      if (id === "chkS1TmsHunt1Page") el.checked = true;
      if (id === "chkS1TmsHuntBiodata") el.checked = true;
      if (id === "wrapS1TmsHunt" || id === "wrapS1TmsHuntOptions") el.classList.add("hidden");
      elements.set(id, el);
    }
    return elements.get(id);
  };
  getEl("inFormasi").value = "Umum";
  getEl("inJenjang").value = "SLTA";

  let intervalCb = null;
  let now = 300000;
  const storageState = { ...initialStorage };
  const storageListeners = [];
  const soundEvents = [];
  const audioContexts = [];

  class TrackedAudioContext extends FakeAudioContext {
    constructor() {
      super();
      audioContexts.push(this);
    }
  }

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
      AudioContext: TrackedAudioContext,
      __VERDOK_ON_NOTIF_SOUND__: (evt) => soundEvents.push(evt),
    },
    document: {
      getElementById: (id) => getEl(id),
      createElement: (tag) => new StubEl(tag),
      querySelectorAll: () => [],
      addEventListener: () => {},
    },
    AbortSignal: { timeout: () => undefined },
    chrome: {
      runtime: {
        getURL: (p) => p,
        onMessage: { addListener: () => {} },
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
            delete storageState[key];
          },
        },
        onChanged: { addListener: (fn) => storageListeners.push(fn) },
      },
      tabs: {
        query: async () => [{ id: 303, url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026" }],
        sendMessage: async (_tabId, msg) => onMessage(msg),
      },
      scripting: { executeScript: async () => {} },
    },
    fetch: async (url, init) => {
      const u = String(url);
      if (u.startsWith("data:")) return { ok: true, blob: async () => ({ size: u.length }) };
      if (u.includes("rules_2026.json")) return { ok: true, json: async () => RULES };
      if (u.endsWith("/health")) return { ok: true, json: async () => ({ status: "ok", warmed: true }) };
      if (u.endsWith("/pelamar/status")) return { ok: true, json: async () => ({ loaded: false }) };
      if (u.endsWith("/pelamar/lookup")) return { ok: true, json: async () => ({ loaded: false, results: {} }) };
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

  const flush = () => new Promise((r) => setTimeout(r, 20));
  return {
    getEl,
    soundEvents,
    audioContexts,
    storageState,
    advanceMs: (ms) => { now += ms; },
    tick: async () => {
      if (intervalCb) await intervalCb();
      await flush();
    },
    flush,
  };
}

function makeCleanAnalyzeResp(docType) {
  return {
    ok: true,
    doc_type: docType,
    corrupt: false,
    page_count: docType === "transkrip" ? 2 : 1,
    findings: [],
    extracted_identity: {},
    cross_check: { has_mismatch: false, fields: [] },
  };
}

test("sidepanel.html exposes Auto sound notification checkbox (default checked) and Test button", () => {
  assert.match(sidepanelHtml, /id="chkAutoNotifSound"[^>]*checked/i);
  assert.match(sidepanelHtml, /id="btnTestNotifSound"/i);
  assert.match(sidepanelHtml, /id="lblAutoNotifSound"/i);
});

test("Auto SLTA Umum plays 'tling' ONCE when detail page opens, does not repeat on poll ticks, and respects mute", async () => {
  let pageState = {
    pageType: "detail",
    detailReady: true,
    isSltaDetail: true,
    isS1Detail: false,
    applicantKey: "3271000000003001",
    url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026/detail",
    pageData: {
      nik: "3271000000003001",
      no_register: "3004000000003001",
      nama: "BUDI SLTA",
      formasi: "Umum",
      jenjang: "SLTA",
      jabatan: "Pengadministrasi Perkantoran",
      prodi: "SLTA/SMA SEDERAJAT",
      tgl_lahir_ktp: "2002-05-10",
      tgl_lahir_ijazah: "2002-05-10",
      documents: [],
    },
  };

  const h = buildSidepanelSoundHarness({
    onMessage: (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") return { ok: true, state: pageState };
      if (msg.type === "EXTRACT_PAGE_DATA") return { ok: true, data: pageState.pageData };
      if (msg.type === "EXPAND_KTP_ACCORDION") return { ok: true };
      return { ok: true };
    },
    onFetch: async (url) => {
      if (url.endsWith("/analyze")) return { ok: true, json: async () => makeCleanAnalyzeResp("transkrip_slta") };
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });

  await h.flush();
  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();

  assert.equal(h.soundEvents.length, 1, "Auto SLTA must chime ONCE when detail opens");
  assert.equal(h.soundEvents[0].kind, "found");
  assert.equal(h.soundEvents[0].detailKey, "3271000000003001");
  assert.ok(h.audioContexts[0]?.oscillators.length >= 4, "Should schedule Web Audio bell oscillators");

  // Extra poll ticks on same applicant -> no duplicate sound
  h.advanceMs(200);
  await h.tick();
  h.advanceMs(200);
  await h.tick();
  assert.equal(h.soundEvents.length, 1, "Must NOT repeat sound for same SLTA applicant");

  // Back to list -> then open applicant #2 -> chimes once again
  pageState = {
    pageType: "list",
    filterActive: true,
    sltaCardCount: 0,
    totalSltaCardCount: 0,
  };
  h.advanceMs(200);
  await h.tick();

  pageState = {
    pageType: "detail",
    detailReady: true,
    isSltaDetail: true,
    isS1Detail: false,
    applicantKey: "3271000000003002",
    url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026/detail",
    pageData: {
      nik: "3271000000003002",
      no_register: "3004000000003002",
      nama: "SITI SLTA",
      formasi: "Umum",
      jenjang: "SLTA",
      jabatan: "Pengadministrasi Perkantoran",
      prodi: "SLTA/SMA SEDERAJAT",
      tgl_lahir_ktp: "2001-03-10",
      tgl_lahir_ijazah: "2001-03-10",
      documents: [],
    },
  };
  h.advanceMs(200);
  await h.tick();
  assert.equal(h.soundEvents.length, 2, "Must chime once for second SLTA applicant");
  assert.equal(h.soundEvents[1].detailKey, "3271000000003002");

  // Mute checkbox -> applicant #3 stays silent
  h.getEl("chkAutoNotifSound").checked = false;
  h.getEl("chkAutoNotifSound").trigger("change");
  pageState = { pageType: "list", filterActive: true, sltaCardCount: 0, totalSltaCardCount: 0 };
  h.advanceMs(200);
  await h.tick();

  pageState = {
    pageType: "detail",
    detailReady: true,
    isSltaDetail: true,
    isS1Detail: false,
    applicantKey: "3271000000003003",
    pageData: {
      nik: "3271000000003003",
      formasi: "Umum",
      jenjang: "SLTA",
      jabatan: "Pengadministrasi Perkantoran",
      prodi: "SLTA/SMA SEDERAJAT",
      tgl_lahir_ktp: "2001-03-10",
      tgl_lahir_ijazah: "2001-03-10",
      documents: [],
    },
  };
  h.advanceMs(200);
  await h.tick();
  assert.equal(h.soundEvents.length, 2, "Muted Auto SLTA must NOT play sound");
});

test("Auto S-1 Umum (WITHOUT Cari TMS) plays 'tling' when detail opens, while WITH Cari TMS plays ONLY when TMS is found", async () => {
  let currentDetail = null;
  let pdfPageCountResp = { ok: true, page_count: 2 };
  let analyzeFindings = [];
  let pageState = null;

  const makeS1Detail = ({ nik, ipk = "3.45", hasTranskrip = true }) => ({
    pageType: "detail",
    detailReady: true,
    isSltaDetail: false,
    isS1Detail: true,
    applicantKey: nik,
    url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026/detail",
    pageData: {
      url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/evt-2026/detail",
      nik,
      no_register: `3004${nik.slice(4)}`,
      nama: `PELAMAR ${nik.slice(-4)}`,
      tempat_lahir_ktp: "BANDUNG",
      tempat_lahir_ijazah: "BANDUNG",
      formasi: "Umum",
      jenis_formasi: "UMUM",
      lokasi_formasi: "Kementerian Hukum - Kantor Wilayah",
      jabatan: "Analis Hukum Ahli Pertama",
      prodi: "S-1 Ilmu Hukum",
      perguruan_tinggi: "Universitas Padjadjaran",
      ipk,
      tgl_lahir_ktp: "1998-06-15",
      tgl_lahir_ijazah: "1998-06-15",
      tgl_ijazah_doc: "2023-07-20",
      tahun_lulus: "2023",
      docs: hasTranskrip
        ? [
            { url: "https://sscasn/ktp.jpg", label: "e-KTP", kind: "image", docType: "ktp", mode: "direct" },
            { buttonText: "Transkrip Nilai", label: "Transkrip Nilai", kind: "pdf", docType: "transkrip", mode: "modal_button" },
            { buttonText: "Surat Lamaran dan Pernyataan", label: "Surat Lamaran dan Pernyataan", kind: "pdf", docType: "surat_lamaran", mode: "modal_button" },
          ]
        : [],
    },
  });

  const h = buildSidepanelSoundHarness({
    initialStorage: { autoMode: "s1", s1TmsHuntEnabled: false },
    onMessage: (msg) => {
      if (msg.type === "GET_SSCASN_PAGE_STATE") return { ok: true, state: pageState };
      if (msg.type === "EXTRACT_PAGE_DATA") return { ok: true, data: currentDetail?.pageData || {} };
      if (msg.type === "OPEN_AND_FETCH_DOC_BUTTON" || msg.type === "FETCH_DOC_BLOB") {
        return { ok: true, base64: Buffer.from("%PDF-1.4\n").toString("base64"), contentType: "application/pdf" };
      }
      if (msg.type === "EXIT_DETAIL_TO_LIST") {
        pageState = { pageType: "list", filterActive: true, s1CardCount: 0, totalS1CardCount: 0 };
        return { ok: true, method: "close" };
      }
      return { ok: true };
    },
    onFetch: async (url) => {
      if (url.endsWith("/pdf-page-count")) {
        if (pdfPageCountResp.status && pdfPageCountResp.status !== 200) {
          return { ok: false, status: pdfPageCountResp.status, json: async () => ({}) };
        }
        return { ok: true, json: async () => pdfPageCountResp };
      }
      if (url.endsWith("/analyze")) {
        return {
          ok: true,
          json: async () => ({
            ...makeCleanAnalyzeResp("transkrip"),
            findings: analyzeFindings,
          }),
        };
      }
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });

  await h.flush();
  h.getEl("inJenjang").value = "S-1";
  currentDetail = makeS1Detail({ nik: "3271000000004001", ipk: "3.50" });
  pageState = currentDetail;
  assert.match(h.getEl("lblAutoNotifSound").innerHTML, /halaman verif terbuka/i);

  h.getEl("btnToggleAutoSlta").trigger("click");
  await h.flush();
  assert.equal(h.soundEvents.length, 1, "Normal Auto S-1 must chime when detail opens");
  assert.equal(h.soundEvents[0].kind, "found");
  assert.equal(h.soundEvents[0].detailKey, "3271000000004001");

  // Enable Cari TMS Cepat S-1!
  h.getEl("chkS1TmsHunt").checked = true;
  h.getEl("chkS1TmsHunt").trigger("change");
  assert.match(h.getEl("lblAutoNotifSound").innerHTML, /ketemu target.*TMS/i);

  // Return to list
  pageState = { pageType: "list", filterActive: true, s1CardCount: 0, totalS1CardCount: 0 };
  h.advanceMs(200);
  await h.tick();

  // Case 2: S-1 TMS Hunt ON + clean 2-page Transkrip applicant (skipped) -> NO SOUND!
  pdfPageCountResp = { ok: true, page_count: 2 };
  currentDetail = makeS1Detail({ nik: "3271000000004002", ipk: "3.55" });
  pageState = currentDetail;
  h.advanceMs(200);
  await h.tick();
  assert.equal(h.soundEvents.length, 1, "S-1 TMS Hunt skip (non-TMS 2-page) must stay SILENT");

  // Case 3: S-1 TMS Hunt ON + Biodata instant TMS (IPK 2.40 < 2.75) -> CHIMES "tms_found" ONCE!
  currentDetail = makeS1Detail({ nik: "3271000000004003", ipk: "2.40" });
  pageState = currentDetail;
  h.advanceMs(300);
  await h.tick();
  assert.equal(h.soundEvents.length, 2, "S-1 TMS Hunt Biodata TMS hit must chime!");
  assert.equal(h.soundEvents[1].kind, "tms_found");
  assert.equal(h.soundEvents[1].detailKey, "3271000000004003");

  // Return to list
  pageState = { pageType: "list", filterActive: true, s1CardCount: 0, totalS1CardCount: 0 };
  h.advanceMs(200);
  await h.tick();

  // Case 4: S-1 TMS Hunt ON + bare 1-page Transkrip HIT (TMS 4a) -> CHIMES "tms_found" ONCE!
  pdfPageCountResp = { ok: true, page_count: 1 };
  analyzeFindings = [{ severity: "TMS", title: "Bukti Akreditasi PT & Prodi Tidak Terlampir (Hanya 1 Halaman Transkrip)", detail: "TMS 4a", tms_id: "4a" }];
  currentDetail = makeS1Detail({ nik: "3271000000004004", ipk: "3.60" });
  pageState = currentDetail;
  h.advanceMs(200);
  await h.tick();
  assert.equal(h.soundEvents.length, 3, "S-1 TMS Hunt bare 1-page Transkrip TMS 4a hit must chime!");
  assert.equal(h.soundEvents[2].kind, "tms_found");
  assert.equal(h.soundEvents[2].detailKey, "3271000000004004");

  // Return to list
  pageState = { pageType: "list", filterActive: true, s1CardCount: 0, totalS1CardCount: 0 };
  h.advanceMs(200);
  await h.tick();

  // Case 4b: S-1 TMS Hunt ON + 1-page Transkrip with inline Terakreditasi/BAN-PT (WARN 4a, zero TMS) -> SKIPS SILENTLY!
  pdfPageCountResp = { ok: true, page_count: 1 };
  analyzeFindings = [{ severity: "WARN", title: "Ada Keterangan Akreditasi di Transkrip — Cek Manual (Bukan Mutlak TMS 4a)", detail: "WARN 4a", tms_id: "4a" }];
  currentDetail = makeS1Detail({ nik: "3271000000004044", ipk: "3.60" });
  pageState = currentDetail;
  h.advanceMs(200);
  await h.tick();
  assert.equal(h.soundEvents.length, 3, "S-1 TMS Hunt 1-page inline accreditation (WARN 4a) skip must stay SILENT!");
  assert.equal(pageState.pageType, "list", "S-1 TMS Hunt 1-page inline accreditation must auto-exit to list");

  // Return to list
  pageState = { pageType: "list", filterActive: true, s1CardCount: 0, totalS1CardCount: 0 };
  h.advanceMs(200);
  await h.tick();

  // Case 5: S-1 TMS Hunt ON + fallback_full with NO TMS -> STAYS SILENT!
  pdfPageCountResp = { status: 500 };
  analyzeFindings = [];
  currentDetail = makeS1Detail({ nik: "3271000000004005", ipk: "3.60" });
  pageState = currentDetail;
  h.advanceMs(200);
  await h.tick();
  assert.equal(h.soundEvents.length, 3, "S-1 TMS Hunt fallback_full with NO TMS must stay SILENT");

  // Return to list
  pageState = { pageType: "list", filterActive: true, s1CardCount: 0, totalS1CardCount: 0 };
  h.advanceMs(200);
  await h.tick();

  // Case 6: S-1 TMS Hunt ON + fallback_full WITH TMS -> CHIMES "tms_found" ONCE!
  pdfPageCountResp = { status: 500 };
  analyzeFindings = [{ severity: "TMS", title: "Akreditasi tidak ada", detail: "TMS 4a", tms_id: "4a" }];
  currentDetail = makeS1Detail({ nik: "3271000000004006", ipk: "3.60" });
  pageState = currentDetail;
  h.advanceMs(200);
  await h.tick();
  assert.equal(h.soundEvents.length, 4, "S-1 TMS Hunt fallback_full WITH TMS must chime!");
  assert.equal(h.soundEvents[3].kind, "tms_found");
  assert.equal(h.soundEvents[3].detailKey, "3271000000004006");

  // Case 7: Manual test button plays tms_found when hunt is checked, and found when unchecked
  h.getEl("btnTestNotifSound").trigger("click");
  assert.equal(h.soundEvents.length, 5);
  assert.equal(h.soundEvents[4].kind, "tms_found");

  h.getEl("chkS1TmsHunt").checked = false;
  h.getEl("chkS1TmsHunt").trigger("change");
  h.getEl("btnTestNotifSound").trigger("click");
  assert.equal(h.soundEvents.length, 6);
  assert.equal(h.soundEvents[5].kind, "found");
});
