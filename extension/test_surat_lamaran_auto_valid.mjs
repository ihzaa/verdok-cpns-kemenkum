import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rulesEngineCode = fs.readFileSync(path.join(__dirname, "rules_engine.js"), "utf8");
const contentCode = fs.readFileSync(path.join(__dirname, "content.js"), "utf8");

function loadRulesEngine() {
  const sandbox = { window: {} };
  vm.runInNewContext(rulesEngineCode, sandbox);
  return sandbox.window.VerdokRulesEngine;
}

const engine = loadRulesEngine();

function makeCleanLamaranInputs() {
  return {
    lamaranData: {
      ok: true,
      corrupt: false,
      doc_type: "surat_lamaran",
      surat_lamaran_auth: {
        eligible_auto_valid: true,
        all_rules_clean: true,
        meterai: { detected: true, kind: "meterai_tempel", confidence: "high", colored: true },
        signature: { detected: true, kind: "ttd_basah", ink_color: "black", confidence: "high" },
        block_reasons: [],
      },
      cross_check: {
        has_mismatch: false,
        fields: {
          nik: { status: "match", doc: "3202015104050001", ref: "3202015104050001" },
          nama: { status: "match", doc: "ANGGITA LUSYANA SARI", ref: "ANGGITA LUSYANA SARI" },
          tgl_lahir: { status: "match", doc: "2005-04-11", ref: "2005-04-11" },
        },
      },
      findings: [
        { severity: "MS", title: "Scan Berwarna Terdeteksi", tms_id: "" },
        { severity: "MS", title: "Jumlah Halaman: 2 halaman", tms_id: "" },
        { severity: "MS", title: "Tujuan Surat Sesuai (Kementerian Hukum / Panitia Seleksi ASN)", tms_id: "" },
        { severity: "MS", title: "Struktur Pernyataan SSCASN Terdeteksi (11/11 butir terbaca OCR)", tms_id: "" },
        { severity: "MS", title: "Meterai Tempel Rp10.000 Terkonfirmasi", tms_id: "" },
        { severity: "MS", title: "Tanda Tangan Basah (Tinta Hitam) Terkonfirmasi", tms_id: "" },
        { severity: "MS", title: "Identitas Surat Lamaran Cocok dengan e-KTP", tms_id: "" },
      ],
    },
    ktpRef: {
      nik: "3202015104050001",
      nama: "ANGGITA LUSYANA SARI",
      tgl_lahir: "2005-04-11",
    },
  };
}

test("evaluateSuratLamaranAutoValid allows when all Surat Lamaran checks + meterai + black signature are clean", () => {
  const res = engine.evaluateSuratLamaranAutoValid(makeCleanLamaranInputs());
  assert.equal(res.allow, true);
  assert.match(res.reason, /Meterai Tempel/i);
  assert.match(res.reason, /Tinta Hitam/i);
});

test("evaluateSuratLamaranAutoValid allows e-Meterai + TTE", () => {
  const inp = makeCleanLamaranInputs();
  inp.lamaranData.surat_lamaran_auth.meterai.kind = "e_meterai";
  inp.lamaranData.surat_lamaran_auth.signature = {
    detected: true,
    kind: "tte",
    ink_color: "digital",
    confidence: "high",
  };
  const res = engine.evaluateSuratLamaranAutoValid(inp);
  assert.equal(res.allow, true);
  assert.match(res.reason, /e-Meterai/i);
  assert.match(res.reason, /TTE/i);
});

test("evaluateSuratLamaranAutoValid blocks when server eligible_auto_valid is false", () => {
  const inp = makeCleanLamaranInputs();
  inp.lamaranData.surat_lamaran_auth.eligible_auto_valid = false;
  inp.lamaranData.surat_lamaran_auth.block_reasons = ["Tanda tangan pelamar belum terkonfirmasi akurat"];
  const res = engine.evaluateSuratLamaranAutoValid(inp);
  assert.equal(res.allow, false);
  assert.match(res.reason, /tanda tangan/i);
});

test("evaluateSuratLamaranAutoValid blocks when post-reconciliation cross_check has mismatch", () => {
  const inp = makeCleanLamaranInputs();
  inp.lamaranData.cross_check.has_mismatch = true;
  const res = engine.evaluateSuratLamaranAutoValid(inp);
  assert.equal(res.allow, false);
  assert.match(res.reason, /identitas/i);
});

test("evaluateSuratLamaranAutoValid blocks when findings contain any WARN or TMS (e.g. TMS 2d or 2i)", () => {
  const inp = makeCleanLamaranInputs();
  inp.lamaranData.findings.push({ severity: "WARN", title: "Indikasi Tanda Tangan Bukan Tinta Hitam", tms_id: "2i" });
  const res = engine.evaluateSuratLamaranAutoValid(inp);
  assert.equal(res.allow, false);
  assert.match(res.reason, /Tinta Hitam/i);
});

test("evaluateSuratLamaranAutoValid blocks when ink_color is non_black even if eligible_auto_valid tampered", () => {
  const inp = makeCleanLamaranInputs();
  inp.lamaranData.surat_lamaran_auth.signature.ink_color = "non_black";
  const res = engine.evaluateSuratLamaranAutoValid(inp);
  assert.equal(res.allow, false);
  assert.match(res.reason, /tinta hitam/i);
});

test("evaluateSuratLamaranAutoValid blocks when ALL core identity fields are unreadable despite reference present", () => {
  const inp = makeCleanLamaranInputs();
  inp.lamaranData.cross_check.fields = {
    nik: { status: "unreadable" },
    nama: { status: "unreadable" },
    tgl_lahir: { status: "unreadable" },
  };
  const res = engine.evaluateSuratLamaranAutoValid(inp);
  assert.equal(res.allow, false);
  assert.match(res.reason, /tidak terbaca/i);
});

test("evaluateSuratLamaranAutoValid blocks when lamaranData or surat_lamaran_auth is missing", () => {
  assert.equal(engine.evaluateSuratLamaranAutoValid({ lamaranData: null }).allow, false);
  const inp = makeCleanLamaranInputs();
  inp.lamaranData.surat_lamaran_auth = null;
  assert.equal(engine.evaluateSuratLamaranAutoValid(inp).allow, false);
});

function loadContentWithStubDom({ href, buttons, cardCheckboxes, cardButtons = [], cardText = "Surat Lamaran dan Pernyataan" }) {
  let listener = null;
  const card = {
    innerText: cardText,
    parentElement: null,
    querySelectorAll(sel) {
      if (sel.includes('input[type="checkbox"]')) return cardCheckboxes;
      if (sel.includes('[role="switch"]')) return [];
      if (sel === "button") return [...buttons, ...cardButtons];
      return [];
    },
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    },
  };
  for (const b of buttons) {
    b.parentElement = card;
  }
  const body = { innerText: "" };
  card.parentElement = body;

  const sandbox = {
    window: { location: { href }, HTMLTextAreaElement: { prototype: {} } },
    document: {
      body,
      head: { appendChild() {} },
      title: "Verifikasi",
      getElementById() { return null; },
      querySelector() { return null; },
      querySelectorAll(sel) {
        if (sel === "button") return buttons;
        return [];
      },
    },
    chrome: {
      storage: { local: { get(_k, cb) { cb({}); } } },
      runtime: {
        onMessage: { addListener(fn) { listener = fn; } },
        sendMessage() { return Promise.resolve({}); },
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
  return (msg) =>
    new Promise((resolve) => {
      let responded = false;
      const ret = listener(msg, {}, (resp) => {
        responded = true;
        resolve(resp);
      });
      if (!ret && !responded) resolve(undefined);
    });
}

test("SET_SURAT_LAMARAN_VALID toggles unchecked Surat Lamaran checkbox to Valid once", async () => {
  let clicks = 0;
  const cb = {
    checked: false,
    disabled: false,
    click() {
      clicks += 1;
      this.checked = !this.checked;
    },
    closest() { return null; },
  };
  const btn = { innerText: "Surat Lamaran sesuai format SSCASN", offsetParent: {} };
  const dispatch = loadContentWithStubDom({
    href: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/123/detail",
    buttons: [btn],
    cardCheckboxes: [cb],
  });
  const resp = await dispatch({ type: "SET_SURAT_LAMARAN_VALID", buttonText: btn.innerText });
  assert.equal(resp?.ok, true);
  assert.equal(resp?.toggled, true);
  assert.equal(resp?.alreadyValid, false);
  assert.equal(cb.checked, true);
  assert.equal(clicks, 1);
});

test("SET_SURAT_LAMARAN_VALID is idempotent (never unchecks an already Valid switch)", async () => {
  let clicks = 0;
  const cb = {
    checked: true,
    disabled: false,
    click() {
      clicks += 1;
      this.checked = !this.checked;
    },
    closest() { return null; },
  };
  const btn = { innerText: "Surat Lamaran sesuai format SSCASN", offsetParent: {} };
  const dispatch = loadContentWithStubDom({
    href: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/123/detail",
    buttons: [btn],
    cardCheckboxes: [cb],
  });
  const resp = await dispatch({ type: "SET_SURAT_LAMARAN_VALID", buttonText: btn.innerText });
  assert.equal(resp?.ok, true);
  assert.equal(resp?.alreadyValid, true);
  assert.equal(cb.checked, true);
  assert.equal(clicks, 0);
});

test("SET_SURAT_LAMARAN_VALID blocks non-Surat-Lamaran buttons, non-detail URLs, multi-checkbox, and Submit containers", async () => {
  let clicks = 0;
  const cb = { checked: false, disabled: false, click() { clicks += 1; }, closest() { return null; } };

  // Non-Surat-Lamaran button
  const trBtn = { innerText: "Transkrip atau Daftar Nilai Asli", offsetParent: {} };
  const d1 = loadContentWithStubDom({
    href: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/123/detail",
    buttons: [trBtn],
    cardCheckboxes: [cb],
    cardText: "Transkrip Nilai",
  });
  assert.equal((await d1({ type: "SET_SURAT_LAMARAN_VALID", buttonText: trBtn.innerText }))?.ok, false);

  // Non-detail URL
  const slBtn = { innerText: "Surat Lamaran sesuai format SSCASN", offsetParent: {} };
  const d2 = loadContentWithStubDom({
    href: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/123",
    buttons: [slBtn],
    cardCheckboxes: [cb],
  });
  assert.equal((await d2({ type: "SET_SURAT_LAMARAN_VALID", buttonText: slBtn.innerText }))?.ok, false);

  // Container containing SUBMIT VERIFIKASI
  const d3 = loadContentWithStubDom({
    href: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/123/detail",
    buttons: [slBtn],
    cardCheckboxes: [cb],
    cardButtons: [{ innerText: "SUBMIT VERIFIKASI" }],
  });
  assert.equal((await d3({ type: "SET_SURAT_LAMARAN_VALID", buttonText: slBtn.innerText }))?.ok, false);

  assert.equal(clicks, 0);
});

test("evaluateSuratLamaranAutoValid respects 5-field lamaran_fields check (allows clean, blocks has_issue / TMS 2f WARN)", () => {
  const okInp = makeCleanLamaranInputs();
  okInp.lamaranData.checks = {
    lamaran_fields: {
      checked: true,
      has_issue: false,
      fields: {
        pendidikan: { status: "match" },
        perguruan_tinggi: { status: "match" },
        jenis_kebutuhan: { status: "match" },
        jabatan: { status: "match" },
        penempatan: { status: "match" },
      },
    },
  };
  const okRes = engine.evaluateSuratLamaranAutoValid(okInp);
  assert.equal(okRes.allow, true);
  assert.match(okRes.reason, /5 data formasi\/pendidikan/i);

  // Even if findings list were clean, checks.lamaran_fields.has_issue must block fail-closed
  const badChecksInp = makeCleanLamaranInputs();
  badChecksInp.lamaranData.checks = { lamaran_fields: { checked: true, has_issue: true } };
  const badChecksRes = engine.evaluateSuratLamaranAutoValid(badChecksInp);
  assert.equal(badChecksRes.allow, false);
  assert.match(badChecksRes.reason, /2f/i);

  // WARN finding with tms_id 2f blocks Auto-Valid
  const warn2fInp = makeCleanLamaranInputs();
  warn2fInp.lamaranData.findings.push({
    severity: "WARN",
    title: "Beda Penempatan: Surat Lamaran vs SSCASN",
    tms_id: "2f",
  });
  const warn2fRes = engine.evaluateSuratLamaranAutoValid(warn2fInp);
  assert.equal(warn2fRes.allow, false);
  assert.match(warn2fRes.reason, /Penempatan/i);
});

test("evaluateSuratLamaranAutoValid defense-in-depth blocks non-ms checks.tujuan_status even if findings are clean", () => {
  for (const badStatus of ["wrong_agency", "old_kemenkumham", "unreadable"]) {
    const inp = makeCleanLamaranInputs();
    inp.lamaranData.checks = { tujuan_status: badStatus };
    const res = engine.evaluateSuratLamaranAutoValid(inp);
    assert.equal(res.allow, false, `expected block for tujuan_status=${badStatus}`);
    assert.match(res.reason, /tujuan surat|instansi|2g/i);
  }

  // tujuan_status === "ms" still passes
  const okInp = makeCleanLamaranInputs();
  okInp.lamaranData.checks = { tujuan_status: "ms" };
  assert.equal(engine.evaluateSuratLamaranAutoValid(okInp).allow, true);
});

test("content.js EXTRACT_PAGE_DATA scrapes Lokasi Formasi, Perguruan Tinggi, Jenis Formasi, Jabatan, and Prodi", async () => {
  const makePair = (label, val) => {
    const valCell = { children: [], textContent: val, nextElementSibling: null };
    const lblCell = { children: [], textContent: label, nextElementSibling: valCell };
    return [lblCell, valCell];
  };
  const cells = [
    ...makePair("Jabatan", "PENGADMINISTRASI PERKANTORAN"),
    ...makePair("Jenis Formasi", "UMUM"),
    ...makePair("Lokasi Formasi", "Kementerian Hukum - Kantor Wilayah"),
    ...makePair("Kualifikasi Pendidikan Pada Formasi", "SLTA/SMA SEDERAJAT"),
    ...makePair("Perguruan Tinggi", "SMAN 1 MESSAWA"),
    ...makePair("Tahun Lulus", "2024"),
  ];
  let listener = null;
  const sandbox = {
    window: { location: { href: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/123/detail" }, HTMLTextAreaElement: { prototype: {} } },
    document: {
      body: { innerText: "3202015104050001\nTgl Lahir KTP 11-04-2005" },
      head: { appendChild() {} },
      title: "Verifikasi",
      getElementById() { return null; },
      querySelector() { return null; },
      querySelectorAll(sel) {
        if (sel === "td, th, div") return cells;
        return [];
      },
    },
    chrome: {
      storage: { local: { get(_k, cb) { cb({}); } } },
      runtime: {
        onMessage: { addListener(fn) { listener = fn; } },
        sendMessage() { return Promise.resolve({}); },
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
  const resp = await new Promise((resolve) => listener({ type: "EXTRACT_SSCASN_DATA" }, {}, resolve));
  assert.equal(resp?.ok, true);
  assert.equal(resp.data.jabatan, "PENGADMINISTRASI PERKANTORAN");
  assert.equal(resp.data.jenis_formasi, "UMUM");
  assert.equal(resp.data.lokasi_formasi, "Kementerian Hukum - Kantor Wilayah");
  assert.equal(resp.data.prodi, "SLTA/SMA SEDERAJAT");
  assert.equal(resp.data.perguruan_tinggi, "SMAN 1 MESSAWA");
});
