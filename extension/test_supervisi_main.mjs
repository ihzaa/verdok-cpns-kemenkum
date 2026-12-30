import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const EXT_DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname));
const readExt = (f) => fs.readFileSync(path.join(EXT_DIR, f), "utf8");

function makeButton(label, { disabled = false, cls = "" } = {}) {
  let clicked = 0;
  return {
    tagName: "BUTTON",
    innerText: label,
    textContent: label,
    className: cls,
    id: "",
    disabled,
    offsetParent: {},
    title: "",
    getAttribute(k) {
      if (k === "aria-disabled") return disabled ? "true" : "false";
      return "";
    },
    click() {
      clicked += 1;
    },
    get clicked() {
      return clicked;
    },
    closest() {
      return null;
    },
    classList: { contains: () => false, add() {}, remove() {}, toggle() {} },
  };
}

function makeRow({ nama, nik, noRegister = "", formasi, status, supervisi, hasCekUlang = true }) {
  const detailBtn = makeButton("DETAIL", { cls: "btn btn-text-dark" });
  const cekUlangBtn = hasCekUlang ? makeButton("CEK ULANG", { cls: "btn btn-text-danger" }) : null;
  const buttons = [detailBtn, cekUlangBtn].filter(Boolean);
  const regLine = noRegister ? `\nNomor Registrasi ${noRegister}` : "";
  const tds = [
    { innerText: "1", textContent: "1" },
    { innerText: `${nama}\n${nik}${regLine}`, textContent: `${nama}\n${nik}${regLine}` },
    { innerText: formasi, textContent: formasi },
    { innerText: status, textContent: status },
    { innerText: supervisi, textContent: supervisi },
    { innerText: buttons.map((b) => b.innerText).join("\n"), textContent: buttons.map((b) => b.innerText).join("\n") },
  ];
  const fullText = tds.map((t) => t.innerText).join(" | ");
  return {
    tagName: "TR",
    offsetParent: {},
    innerText: fullText,
    textContent: fullText,
    dataset: {},
    classList: { contains: () => false, add() {}, remove() {} },
    querySelectorAll(sel) {
      if (sel === "td") return tds;
      if (/button/i.test(sel)) return buttons;
      return [];
    },
    querySelector() {
      return null;
    },
    _detailBtn: detailBtn,
    _cekUlangBtn: cekUlangBtn,
  };
}

function loadApiHook({ href, fetchImpl }) {
  const posted = [];
  const winListeners = {};
  const storage = { auth: JSON.stringify({ accessToken: "tok-sup-123" }) };
  const fakeXhrProto = {
    open() {},
    setRequestHeader() {},
    send() {},
    addEventListener() {},
  };
  const sandbox = {
    window: null,
    location: { href, pathname: new URL(href).pathname, search: "", hash: "" },
    localStorage: {
      auth: JSON.stringify({ accessToken: "tok-sup-123" }),
      getItem: (k) => (k in storage ? storage[k] : null),
      setItem: (k, v) => {
        storage[k] = String(v);
      },
    },
    sessionStorage: {
      getItem: () => null,
      setItem() {},
    },
    XMLHttpRequest: function FakeXhr() {},
    fetch: fetchImpl,
    postMessage(msg) {
      posted.push(msg);
      if (msg?.source === "verdok-content") {
        for (const fn of winListeners.message || []) {
          fn({ source: sandbox.window, data: msg });
        }
      }
    },
    addEventListener(type, fn) {
      winListeners[type] = winListeners[type] || [];
      winListeners[type].push(fn);
    },
    removeEventListener() {},
    AbortController,
    URL,
    Date,
    RegExp,
    Map,
    Set,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Math,
    Promise,
    JSON,
    Symbol,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  };
  sandbox.XMLHttpRequest.prototype = fakeXhrProto;
  vm.createContext(sandbox);
  vm.runInContext("window = this;", sandbox);
  vm.runInContext(readExt("api_hook.js"), sandbox, { filename: "api_hook.js" });

  const emitFromContent = (msg) => {
    for (const fn of winListeners.message || []) {
      fn({ source: sandbox.window, data: { source: "verdok-content", ...msg } });
    }
  };
  return { posted, emitFromContent };
}

test("sidepanel.html has 1. Verifikasi | 2. Supervisi | 3. Template TMS with main API Direct + SLTA/S-1 Booking controls", () => {
  const html = readExt("sidepanel.html");
  assert.match(html, /data-tab="verif">1\. Verifikasi<\/button>/);
  assert.match(html, /data-tab="supervisi">2\. Supervisi<\/button>/);
  assert.match(html, /data-tab="tms">3\. Template TMS<\/button>/);
  assert.match(html, /id="supChkApiDirect"/);
  assert.match(html, /id="supApiDirectBadge"/);
  assert.match(html, /id="supChkMultiTab"/);
  assert.match(html, /id="supInStandbyCount"/);
  assert.match(html, /id="supChkPreBook"/);
  assert.match(html, /id="supInPreBookCount"/);
  assert.match(html, /id="supPreBookBadge"/);
  assert.match(html, /id="supInPickOrder"/);
  assert.match(html, /id="supBtnBackupPreBook"/);
  assert.match(html, /id="supBtnRestorePreBook"/);
  assert.match(html, /id="supBtnFreePreBook"/);
  assert.match(html, /id="supWrapPreBook" class="slta-multitab-row"/);
  assert.doesNotMatch(html, /id="supWrapPreBook"[^>]*hidden/);
});

test("background.js and sso_relogin.js support both Verifikator and Supervisor portals", () => {
  assert.match(readExt("background.js"), /verifikator\|supervisor/);
  assert.match(readExt("sso_relogin.js"), /verifikator\|supervisor/);
});

test("rules_engine.js exports evaluateSupervisiConclusion and main-specific expandProdiAbbreviations", () => {
  const sandbox = { window: {}, console, Date, RegExp, Map, Set, Array, Object, String, Number, Boolean, Math, JSON };
  sandbox.window = sandbox;
  vm.runInNewContext(readExt("rules_engine.js"), sandbox, { filename: "rules_engine.js" });
  const eng = sandbox.window.VerdokRulesEngine;
  assert.equal(typeof eng.expandProdiAbbreviations, "function");
  assert.equal(typeof eng.evaluateSupervisiConclusion, "function");
  const conc = eng.evaluateSupervisiConclusion({
    verifikatorStatus: "MS",
    verifikatorAlasan: "",
    jenjang: "SLTA",
    formasi: "Umum",
    usiaChecks: [],
    docs: {
      ktp: { status: "ok", ocrData: { findings: [] } },
      transkrip: { status: "ok", ocrData: { findings: [] } },
      surat_lamaran: { status: "ok", ocrData: { findings: [] } },
    },
    findings: [],
  });
  assert.equal(conc.action, "SETUJU");

  const tms3k =
    "TRANSKRIP NILAI: INDEKS PRESTASI KUMULATIF (IPK) PELAMAR LULUSAN S-2/S-1/D-IV/D-III KURANG DARI 2,75 (SKALA 4,00)";
  const concMatch = eng.evaluateSupervisiConclusion({
    verifikatorStatus: "TMS",
    verifikatorAlasan: tms3k,
    jenjang: "S-1",
    ipkCheck: { severity: "TMS", title: "IPK TMS (2.50 < 2,75)", tms_id: "3k" },
    docs: {
      ktp: { status: "ok", ocrData: { findings: [] } },
      transkrip: { status: "ok", ocrData: { findings: [{ severity: "TMS", title: "IPK Transkrip TMS: 2.50 (< 2,75)", tms_id: "3k" }] } },
      surat_lamaran: { status: "ok", ocrData: { findings: [] } },
    },
  });
  assert.equal(concMatch.action, "SETUJU");
  assert.equal(concMatch.details[0].code, "ipk_below_min");
  assert.equal(concMatch.details[0].status, "match");

  const concContradict = eng.evaluateSupervisiConclusion({
    verifikatorStatus: "TMS",
    verifikatorAlasan: tms3k,
    jenjang: "S-1",
    ipkCheck: { severity: "MS", title: "IPK MS (3.40 ≥ 2,75)", tms_id: "" },
    docs: {
      ktp: { status: "ok", ocrData: { findings: [] } },
      transkrip: { status: "ok", ocrData: { findings: [{ severity: "MS", title: "IPK Transkrip Cocok dengan SSCASN (3.40 ≥ 2,75)", tms_id: "" }] } },
      surat_lamaran: { status: "ok", ocrData: { findings: [] } },
    },
  });
  assert.equal(concContradict.action, "KOREKSI");
  assert.equal(concContradict.details[0].code, "ipk_below_min");
  assert.equal(concContradict.details[0].status, "contradict");

  const concUnreadable = eng.evaluateSupervisiConclusion({
    verifikatorStatus: "TMS",
    verifikatorAlasan: tms3k,
    jenjang: "S-1",
    ipkCheck: { severity: "MS", title: "IPK MS (3.10 ≥ 2,75)", tms_id: "" },
    docs: {
      ktp: { status: "ok", ocrData: { findings: [] } },
      transkrip: { status: "ok", ocrData: { findings: [{ severity: "WARN", title: "IPK Tidak Terbaca Otomatis pada Transkrip", tms_id: "" }] } },
      surat_lamaran: { status: "ok", ocrData: { findings: [] } },
    },
  });
  assert.equal(concUnreadable.action, "CEK_MANUAL");
  assert.equal(concUnreadable.details[0].code, "ipk_below_min");
  assert.equal(concUnreadable.details[0].status, "unverified");

  const concBedaIpkAboveMin = eng.evaluateSupervisiConclusion({
    verifikatorStatus: "TMS",
    verifikatorAlasan: tms3k,
    jenjang: "S-1",
    ipkCheck: { severity: "MS", title: "IPK MS (3.50 ≥ 2,75)", tms_id: "" },
    docs: {
      ktp: { status: "ok", ocrData: { findings: [] } },
      transkrip: {
        status: "ok",
        ocrData: {
          checks: { ipk_found: 3.15 },
          findings: [{ severity: "WARN", title: "Beda IPK: Transkrip 3.15 ≠ SSCASN 3.50", tms_id: "3l" }],
        },
      },
      surat_lamaran: { status: "ok", ocrData: { findings: [] } },
    },
  });
  assert.equal(concBedaIpkAboveMin.action, "KOREKSI");
  assert.equal(concBedaIpkAboveMin.details[0].code, "ipk_below_min");
  assert.equal(concBedaIpkAboveMin.details[0].status, "contradict");

  const neg3l = eng.evaluateSupervisiConclusion({
    verifikatorStatus: "TMS",
    verifikatorAlasan:
      "TRANSKRIP NILAI: TERDAPAT KETIDAKSESUAIAN DATA IPK PADA SSCASN/PDDIKTI DENGAN DOKUMEN TRANSKRIP NILAI RESMI YANG DIUNGGAH",
  });
  assert.notEqual(neg3l.details[0].code, "ipk_below_min");
});

test("api_hook.js Supervisor pre-lock books SLTA and S-1 via /supervisi-take-detail, unlocks via /free-supervisi, never calls /supervise", async () => {
  const calledUrls = [];
  const supervisorItems = [
    {
      id: "sup-done-1",
      nik: "1111111111111111",
      nama: "SUDAH DONE",
      jabatanNama: "PENGADMINISTRASI PERKANTORAN",
      jenisFormasiId: "1",
      statusVerifikasi: "FINISH_MS",
      isSudahSupervisi: true,
    },
    {
      id: "sup-slta-tms",
      nik: "2222222222222222",
      nama: "SLTA TMS",
      jabatanNama: "PENGADMINISTRASI PERKANTORAN",
      jenisFormasiId: "1",
      statusVerifikasi: "FINISH_TMS",
      isSudahSupervisi: false,
    },
    {
      id: "sup-slta-ms",
      nik: "3333333333333333",
      nama: "SLTA MS",
      jabatanNama: "PENGADMINISTRASI PERKANTORAN",
      jenisFormasiId: "1",
      statusVerifikasi: "FINISH_MS",
      isSudahSupervisi: false,
    },
    {
      id: "sup-s1-ms",
      nik: "4444444444444444",
      nama: "S1 ANALIS",
      jabatanNama: "Analis Kekayaan Intelektual Ahli Pertama",
      pendidikanNama: "S-1 ILMU HUKUM",
      jenisFormasiId: "1",
      statusVerifikasi: "FINISH_MS",
      isSudahSupervisi: false,
    },
  ];

  const fetchImpl = async (url) => {
    const u = String(url);
    calledUrls.push(u);
    if (u.includes("/supervisor/filter")) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ content: supervisorItems, totalElements: supervisorItems.length }),
      };
    }
    if (u.includes("/supervisi-take-detail/")) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true, id: u.split("/").pop() }),
      };
    }
    if (u.includes("/free-supervisi/")) {
      return {
        ok: true,
        status: 200,
        text: async () => "OK",
      };
    }
    throw new Error(`Unexpected URL called: ${u}`);
  };

  const { posted, emitFromContent } = loadApiHook({
    href: "https://verifikasi-sscasn.bkn.go.id/portal/verification/Supervisor/abc-123",
    fetchImpl,
  });

  const supFilterReq = {
    url: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/supervisor/filter",
    bodyText: JSON.stringify({ byJenisFormasiId: "1", byStatusVerifikasi: "FINISH_MS" }),
    contentType: "application/json",
  };

  // 1. Pre-book SLTA FINISH_MS
  emitFromContent({
    type: "VERDOK_API_PRELOCK_RUN",
    requestId: "req_slta",
    isSupervisor: true,
    mode: "slta",
    statusFilter: "FINISH_MS",
    pickOrder: "top",
    filterReq: supFilterReq,
    apiBase: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi",
    maxSweeps: 1,
    maxWins: 1,
    pollDelayMs: 0,
  });
  await new Promise((r) => setTimeout(r, 40));
  const sltaRes = posted.find((m) => m.type === "VERDOK_API_PRELOCK_RESULT" && m.requestId === "req_slta");
  assert.ok(sltaRes?.ok, `SLTA prelock should succeed: ${JSON.stringify(sltaRes)}`);
  assert.equal(sltaRes.id, "sup-slta-ms");
  assert.equal(sltaRes.isSupervisor, true);
  assert.equal(sltaRes.statusFilter, "FINISH_MS");

  // 2. Pre-book S-1 FINISH_MS
  emitFromContent({
    type: "VERDOK_API_PRELOCK_RUN",
    requestId: "req_s1",
    isSupervisor: true,
    mode: "s1",
    targetJabatan: "Analis Kekayaan Intelektual Ahli Pertama",
    statusFilter: "FINISH_MS",
    pickOrder: "top",
    filterReq: supFilterReq,
    apiBase: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi",
    maxSweeps: 1,
    maxWins: 1,
    pollDelayMs: 0,
  });
  await new Promise((r) => setTimeout(r, 40));
  const s1Res = posted.find((m) => m.type === "VERDOK_API_PRELOCK_RESULT" && m.requestId === "req_s1");
  assert.ok(s1Res?.ok, `S-1 prelock should succeed: ${JSON.stringify(s1Res)}`);
  assert.equal(s1Res.id, "sup-s1-ms");
  assert.equal(s1Res.mode, "s1");
  assert.equal(s1Res.isSupervisor, true);

  // 3. Explicit unlock uses /free-supervisi/{id}
  emitFromContent({
    type: "VERDOK_API_UNLOCK_ONE",
    requestId: "req_ul",
    id: "sup-slta-ms",
    apiBase: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi",
    isSupervisor: true,
  });
  await new Promise((r) => setTimeout(r, 40));
  const ulRes = posted.find((m) => m.type === "VERDOK_API_UNLOCK_RESULT" && m.requestId === "req_ul");
  assert.ok(ulRes?.ok);
  assert.ok(calledUrls.some((u) => u.endsWith("/free-supervisi/sup-slta-ms")));

  // 4. Reject verifikator filter payload on supervisor pre-lock
  emitFromContent({
    type: "VERDOK_API_PRELOCK_RUN",
    requestId: "req_cross",
    isSupervisor: true,
    mode: "slta",
    filterReq: {
      url: "https://api-rekrutmen.bkn.go.id/verifikasi/api/verifikasi/verifikator/filter-v2",
      bodyText: JSON.stringify({ byJenisFormasiId: "1" }),
      contentType: "application/json",
    },
  });
  await new Promise((r) => setTimeout(r, 20));
  const crossRes = posted.find((m) => m.type === "VERDOK_API_PRELOCK_RESULT" && m.requestId === "req_cross");
  assert.equal(crossRes?.ok, false);
  assert.equal(crossRes?.code, "no_filter_req");

  // Safety checks: NEVER called /take-detail/, /free/, or /supervise
  assert.equal(calledUrls.some((u) => /\/take-detail\//.test(u)), false);
  assert.equal(calledUrls.some((u) => /\/free\//.test(u)), false);
  assert.equal(calledUrls.some((u) => /\/supervise(?:[/?#]|$)/.test(u)), false);
});

test("content.js clicks Supervisor CEK ULANG carrier on VERDOK_API_LOCK_WON and emits SUP_API_LOCK_CLICKED", async () => {
  const listeners = [];
  const winListeners = {};
  const sentToRuntime = [];
  const row = makeRow({
    nama: "PELAMAR SUP",
    nik: "3333333333333333",
    noRegister: "3004111122223333",
    formasi: "PENGADMINISTRASI PERKANTORAN",
    status: "SELESAI - MS",
    supervisi: "BELUM",
  });
  const href = "https://verifikasi-sscasn.bkn.go.id/portal/verification/Supervisor/2ebb3c23-e7db-11f1-961f-005056b4b9fa";
  const sandbox = {
    window: null,
    document: {
      title: "SSC-ASN | Supervisor",
      body: { innerText: row.innerText, appendChild() {} },
      documentElement: {},
      head: { appendChild() {} },
      getElementById: () => null,
      createElement: () => ({
        setAttribute() {},
        appendChild() {},
        addEventListener() {},
        classList: { add() {}, remove() {}, contains: () => false },
        style: {},
      }),
      querySelectorAll(sel) {
        if (/tbody tr/.test(sel)) return [row];
        if (/button/i.test(sel)) return [row._detailBtn, row._cekUlangBtn];
        return [];
      },
      querySelector() {
        return null;
      },
      addEventListener() {},
    },
    location: { href, pathname: new URL(href).pathname, search: "", hash: "" },
    chrome: {
      runtime: {
        onMessage: { addListener: (fn) => listeners.push(fn) },
        sendMessage: async (m) => {
          sentToRuntime.push(m);
          return {};
        },
      },
      storage: { local: { get: (_k, cb) => cb?.({}), set() {}, remove() {} }, onChanged: { addListener() {} } },
    },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    Event: class {
      constructor(t) {
        this.type = t;
      }
    },
    postMessage() {},
    addEventListener(type, fn) {
      winListeners[type] = winListeners[type] || [];
      winListeners[type].push(fn);
    },
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    URL,
    Date,
    RegExp,
    Map,
    Set,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Math,
    Promise,
    JSON,
  };
  sandbox.getComputedStyle = () => ({ display: "block", visibility: "visible", opacity: "1" });
  vm.createContext(sandbox);
  vm.runInContext("window = this;", sandbox);
  vm.runInContext(readExt("content.js"), sandbox, { filename: "content.js" });

  for (const fn of winListeners.message || []) {
    fn({
      source: sandbox.window,
      data: {
        source: "verdok-api-hook",
        type: "VERDOK_API_LOCK_WON",
        isSupervisor: true,
        id: "sup-slta-ms",
        nik: "9999999999999999",
        noRegister: "",
        nama: "NEW CARRIER TARGET",
        viaDirectLoop: true,
        preLocked: true,
      },
    });
  }
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(row._cekUlangBtn.clicked, 1);
  assert.equal(row._detailBtn.clicked, 0);
  assert.ok(sentToRuntime.some((m) => m.type === "SUP_API_LOCK_CLICKED" && m.id === "sup-slta-ms"));
});

test("sidepanel.js routes Supervisor bonus locks exclusively to Tab 2 and isolates Tab 1", () => {
  const sp = readExt("sidepanel.js");
  assert.match(sp, /SSCASN_API_BONUS_LOCK_WON"\s*&&\s*autoSltaEnabled\s*&&\s*!msg\?\.isSupervisor/);
  assert.match(sp, /SSCASN_API_BONUS_LOCK_WON"\s*&&\s*msg\?\.isSupervisor\s*===\s*true/);
  assert.match(sp, /globalThis\.supFreeAllPreBook\s*=\s*supFreeAllPreBook/);
  assert.match(sp, /globalThis\.supEnsurePreBookPump\s*=\s*supEnsurePreBookPump/);
  assert.match(sp, /\$?\("supWrapPreBook"\)\?\.classList\.remove\("hidden"\)/);
});

test("sidepanel.html has dedicated Upload List NIK row separate from Booking Cadangan", () => {
  const html = readExt("sidepanel.html");
  assert.match(html, /id="supWrapNikImport"/);
  assert.match(html, /id="supBtnUploadNikFile"/);
  assert.match(html, /id="supBtnRunNikImport"/);
  assert.match(html, /id="supBtnClearNikList"/);
  assert.match(html, /id="supNikFileInput"/);
  const preBookIdx = html.indexOf('id="supWrapPreBookBackup"');
  const nikImportIdx = html.indexOf('id="supWrapNikImport"');
  assert.ok(preBookIdx > 0 && nikImportIdx > preBookIdx, "Upload List NIK row must sit in its own row outside Booking");
});

test("api_hook.js handles VERDOK_API_LOOKUP_BY_NIK using byNik and extracts rekrutmenId from URL", async () => {
  const fetchCalls = [];
  const hook = loadApiHook({
    href: "https://verifikasi-sscasn.bkn.go.id/portal/verification/Supervisor/2ebb3c23-e7db-11f1-961f-005056b4b9fa",
    fetchImpl: async (url, init) => {
      fetchCalls.push({ url: String(url), body: JSON.parse(String(init?.body || "{}")) });
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify({
            totalElements: 1,
            content: [
              {
                id: "00000000-0000-4000-8000-000000000001",
                noRegister: "9000000000000001",
                statusVerifikasi: "FINISH",
                formasi: "PENGADMINISTRASI PERKANTORAN | Kementerian Hukum - Unit Utama",
                pendaftarId: { nik: "3201000000000001", nama: "PELAMAR CONTOH SATU" },
              },
            ],
          });
        },
      };
    },
  });

  hook.emitFromContent({
    type: "VERDOK_API_LOOKUP_BY_NIK",
    requestId: "nk-test-1",
    isSupervisor: true,
    niks: ["3201000000000001", "not-a-nik"],
  });
  await new Promise((r) => setTimeout(r, 25));

  assert.equal(fetchCalls.length, 1);
  assert.match(fetchCalls[0].url, /\/supervisor\/filter$/);
  assert.equal(fetchCalls[0].body.byNik, "3201000000000001");
  assert.equal(fetchCalls[0].body.rekrutmenId, "2ebb3c23-e7db-11f1-961f-005056b4b9fa");
  assert.equal(fetchCalls[0].body.byRekrutmenId, "2ebb3c23-e7db-11f1-961f-005056b4b9fa");
  assert.equal(fetchCalls[0].body.byJenisPengadaanId, "2");

  const res = hook.posted.find((m) => m.type === "VERDOK_API_LOOKUP_BY_NIK_RESULT" && m.requestId === "nk-test-1");
  assert.ok(res, "Must emit VERDOK_API_LOOKUP_BY_NIK_RESULT");
  assert.equal(res.ok, true);
  assert.equal(res.results.length, 1);
  assert.equal(res.results[0].found, true);
  assert.equal(res.results[0].id, "00000000-0000-4000-8000-000000000001");
  assert.equal(res.results[0].nama, "PELAMAR CONTOH SATU");
  assert.match(res.results[0].filterResponseTemplate || "", /"content":\[\]/);
});

test("api_hook.js replays Spring Page object (never bare array) on Supervisor filter even when template is '[]'", () => {
  const apiHook = readExt("api_hook.js");
  assert.match(apiHook, /function buildSupervisorPageFallback\(winningItem\)/);
  assert.match(apiHook, /isSupervisor \? buildSupervisorPageFallback\(winningItem\) : JSON\.stringify\(\[winningItem\]\)/);
  assert.match(apiHook, /isSupervisorFilterUrl\(url\) \|\| Boolean\(wonLockCache\.isSupervisor\) \|\| isSupervisorPage\(\)/);
});

test("sidepanel.js parses TXT/CSV/JSON NIK lists safely and prioritizes manualNikImport in queue", () => {
  const sp = readExt("sidepanel.js");
  // Extract just the CSV/NIK parser functions into a clean VM to test all formats directly
  const start = sp.indexOf("function supSplitCsvLine(");
  const end = sp.indexOf("function supIsNikAlreadyActive(");
  assert.ok(start > 0 && end > start, "Parser functions must exist in sidepanel.js");
  const parserCtx = vm.createContext({ Set, Array, Object, String, JSON, RegExp });
  vm.runInContext(sp.slice(start, end), parserCtx);

  // 1. Plain TXT with duplicates and invalid lines
  const txtRes = parserCtx.supParseNikListText("NIK\n3201000000000001\n3201000000000002\n3201000000000001\ninvalid123");
  assert.deepEqual(Array.from(txtRes.niks), ["3201000000000001", "3201000000000002"]);
  assert.equal(txtRes.duplicateCount, 1);
  assert.equal(txtRes.invalidCount, 1);

  // 2. Multi-column audit CSV with both noRegister (16 digits) and nik (16 digits) + Excel ="..." wrapper
  const csv = [
    "timestamp,worker,id,noRegister,nik,nama",
    '2026-12-28,1,uuid-1,="9000000000000001",="3201000000000001",CONTOH_A',
    '2026-12-28,1,uuid-2,\'9000000000000002,\'3201000000000002,CONTOH_B',
  ].join("\n");
  const csvRes = parserCtx.supParseNikListText(csv);
  assert.deepEqual(Array.from(csvRes.niks), ["3201000000000001", "3201000000000002"]);
  assert.equal(csvRes.invalidCount, 0);

  // 3. JSON array of strings and objects
  const jsonRes = parserCtx.supParseNikListText(JSON.stringify(["3201000000000001", { nik: "3201000000000003" }]));
  assert.deepEqual(Array.from(jsonRes.niks), ["3201000000000001", "3201000000000003"]);

  // 4. Verify priority queue & auto-booking hooks exist
  assert.match(sp, /\(b\.manualNikImport \? 1 : 0\) - \(a\.manualNikImport \? 1 : 0\)/);
  assert.match(sp, /if \(item\.manualNikImport\) return true;/);
  assert.match(sp, /supCountPendingNiks\(\) > 0/);
  assert.match(sp, /void supProcessNikImportBatch\(\{ source: "manual" \}\)/);

  // 5. Verify MAIN-world pre-lock injection, retry/re-queue, Refresh grace, and skippedRegs clearing
  assert.match(sp, /async function supDeliverPreLockPayloadToTab/);
  assert.match(sp, /world:\s*"MAIN"/);
  assert.match(sp, /verdok-prelock-inject/);
  assert.match(sp, /if \(prev\?\.preLockPayload\)/);
  assert.match(sp, /const guardMs = entry\.preLockPayload \? 25000 : SUP_OPENING_GUARD_MS;/);
  assert.match(sp, /supSkippedRegs\.delete\(lr\.noRegister\)/);
  assert.match(sp, /btnRun\.textContent = pending > 0 \? "Proses" : "Re-Book"/);
  assert.match(sp, /function supLoadNikFileClearSkips\(/);
  const contentJs = readExt("content.js");
  assert.match(contentJs, /target\.preLocked && target\.refreshedForCarrier && preLockWaitAge < 3500/);
  const apiHook = readExt("api_hook.js");
  assert.match(apiHook, /isValidUmumFilterReq\(payload\.filterReq, payloadIsSup\)/);
  // 6. Verify Supervisor highlight lookup supports Lihat:: links and supScanTab detects S-1 even when supMode='slta'
  assert.match(contentJs, /function findPdfViewerForHighlight[\s\S]*?findSupervisorRowLihatLink\(lihatMatch\[1\]\)/);
  assert.match(sp, /const isS1ApplicantByData =/);
  assert.match(sp, /\(!isS1ApplicantByData && supMode === "slta"\)/);
});
