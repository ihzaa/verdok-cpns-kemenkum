import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rulesEngineCode = fs.readFileSync(path.join(__dirname, "rules_engine.js"), "utf8");

function loadRulesEngine() {
  const sandbox = { window: {} };
  vm.runInNewContext(rulesEngineCode, sandbox);
  return sandbox.window.VerdokRulesEngine;
}

const engine = loadRulesEngine();

function makeCleanInputs() {
  return {
    usiaChecks: [{ severity: "MS", title: "USIA MS — 21 thn", detail: "OK", tms_id: "" }],
    ktpData: {
      ok: true,
      cross_check: {
        has_mismatch: false,
        fields: {
          nik: { status: "match" },
          nama: { status: "match" },
          tgl_lahir: { status: "match" },
        },
      },
    },
    transkripData: {
      ok: true,
      corrupt: false,
      checks: {
        title_ok: true,
        title_matched: "Daftar Nilai",
        bottom_stamp: true,
        legalisir_detected: false,
      },
      cross_check: {
        has_mismatch: false,
        fields: {
          nama: { status: "match", doc: "ANGGITA LUSYANA SARI", ref: "ANGGITA LUSYANA SARI" },
          tgl_lahir: { status: "match", doc: "2002-08-13", ref: "2002-08-13" },
        },
      },
      findings: [
        { severity: "MS", title: "Scan Berwarna Terdeteksi", detail: "OK", tms_id: "" },
        { severity: "MS", title: "Judul Dokumen Sesuai (Daftar Nilai)", detail: "OK", tms_id: "" },
        { severity: "MS", title: "Cap Stempel Bagian Bawah Terdeteksi", detail: "OK", tms_id: "" },
        { severity: "MS", title: "Identitas Daftar Nilai SLTA Cocok dengan e-KTP", detail: "OK", tms_id: "" },
      ],
    },
    ktpRef: {
      nik: "3521015308020001",
      nama: "ANGGITA LUSYANA SARI",
      tgl_lahir: "2002-08-13",
    },
    sscasnIdentity: {
      tgl_lahir: "2002-08-13",
      tgl_lahir_ijazah: "2002-08-13",
    },
  };
}

test("allows auto-valid when title, bottom stamp, usia MS, identity match, and zero WARN/TMS", () => {
  const res = engine.evaluateTranskripAutoValid(makeCleanInputs());
  assert.equal(res.allow, true);
  assert.match(res.reason, /Daftar Nilai/i);
});

test("allows auto-valid on handwritten Daftar Nilai when nama matches and tgl_lahir is unreadable (no mismatch)", () => {
  const inp = makeCleanInputs();
  inp.transkripData.cross_check.fields.tgl_lahir.status = "unreadable";
  const res = engine.evaluateTranskripAutoValid(inp);
  assert.equal(res.allow, true);
});

test("blocks auto-valid when title_ok is false", () => {
  const inp = makeCleanInputs();
  inp.transkripData.checks.title_ok = false;
  const res = engine.evaluateTranskripAutoValid(inp);
  assert.equal(res.allow, false);
  assert.match(res.reason, /judul/i);
});

test("blocks auto-valid when bottom_stamp is false", () => {
  const inp = makeCleanInputs();
  inp.transkripData.checks.bottom_stamp = false;
  const res = engine.evaluateTranskripAutoValid(inp);
  assert.equal(res.allow, false);
  assert.match(res.reason, /stempel/i);
});

test("blocks auto-valid when legalisir_detected is true", () => {
  const inp = makeCleanInputs();
  inp.transkripData.checks.legalisir_detected = true;
  const res = engine.evaluateTranskripAutoValid(inp);
  assert.equal(res.allow, false);
  assert.match(res.reason, /legalisir/i);
});

test("blocks auto-valid when usia is TMS (TMS usia diinput di field Transkrip)", () => {
  const inp = makeCleanInputs();
  inp.usiaChecks = [{ severity: "TMS", title: "USIA TMS (Terlalu Tua)", detail: "", tms_id: "3q" }];
  const res = engine.evaluateTranskripAutoValid(inp);
  assert.equal(res.allow, false);
  assert.match(res.reason, /usia/i);
});

test("blocks auto-valid when Tgl Lahir KTP differs from Tgl Lahir Ijazah SSCASN", () => {
  const inp = makeCleanInputs();
  inp.sscasnIdentity.tgl_lahir_ijazah = "2002-08-14";
  const res = engine.evaluateTranskripAutoValid(inp);
  assert.equal(res.allow, false);
  assert.match(res.reason, /lahir/i);
});

test("blocks auto-valid when e-KTP vs SSCASN has mismatch", () => {
  const inp = makeCleanInputs();
  inp.ktpData.cross_check.has_mismatch = true;
  const res = engine.evaluateTranskripAutoValid(inp);
  assert.equal(res.allow, false);
  assert.match(res.reason, /e-KTP/i);
});

test("blocks auto-valid when Transkrip has any WARN or TMS finding (e.g. blurry or B&W)", () => {
  const inp = makeCleanInputs();
  inp.transkripData.findings.push({ severity: "WARN", title: "Potensi Dokumen Buram", tms_id: "3a" });
  const res = engine.evaluateTranskripAutoValid(inp);
  assert.equal(res.allow, false);
  assert.match(res.reason, /Buram/i);
});

test("blocks auto-valid when Transkrip identity mismatches e-KTP", () => {
  const inp = makeCleanInputs();
  inp.transkripData.cross_check.has_mismatch = true;
  const res = engine.evaluateTranskripAutoValid(inp);
  assert.equal(res.allow, false);
  assert.match(res.reason, /identitas/i);
});

test("blocks auto-valid when BOTH nama and tgl_lahir are unreadable on Transkrip", () => {
  const inp = makeCleanInputs();
  inp.transkripData.cross_check.fields.nama.status = "unreadable";
  inp.transkripData.cross_check.fields.tgl_lahir.status = "unreadable";
  const res = engine.evaluateTranskripAutoValid(inp);
  assert.equal(res.allow, false);
  assert.match(res.reason, /tidak terbaca/i);
});

test("blocks auto-valid when transkripData is missing or corrupt", () => {
  const inp = makeCleanInputs();
  inp.transkripData = null;
  const res = engine.evaluateTranskripAutoValid(inp);
  assert.equal(res.allow, false);
});

test("blocks auto-valid when checks.non_slta_level is detected (e.g. SMP) even if findings were clean", () => {
  const inp = makeCleanInputs();
  inp.transkripData.checks.non_slta_level = "SMP";
  const res = engine.evaluateTranskripAutoValid(inp);
  assert.equal(res.allow, false);
  assert.match(res.reason, /bukan.*slta|smp/i);
});

test("blocks auto-valid when checks.skhu_detected is true even if title_ok mocked true (SKHU/SKHUN TMS 3o)", () => {
  const inp = makeCleanInputs();
  inp.transkripData.checks.skhu_detected = true;
  inp.transkripData.checks.skhu_label = "SKHUN";
  const res = engine.evaluateTranskripAutoValid(inp);
  assert.equal(res.allow, false);
  assert.match(res.reason, /TMS 3o/i);
});

const contentCode = fs.readFileSync(path.join(__dirname, "content.js"), "utf8");

function loadContentWithStubDom({ href, buttons, cardCheckboxes, cardButtons = [] }) {
  let listener = null;
  const card = {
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

test("SET_DOC_VALID toggles unchecked Transkrip checkbox to Valid once", async () => {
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
  const btn = { innerText: "Transkrip atau Daftar Nilai Asli serta ...", offsetParent: {} };
  const dispatch = loadContentWithStubDom({
    href: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/123/detail",
    buttons: [btn],
    cardCheckboxes: [cb],
  });
  const resp = await dispatch({ type: "SET_DOC_VALID", buttonText: btn.innerText });
  assert.equal(resp?.ok, true);
  assert.equal(resp?.toggled, true);
  assert.equal(resp?.alreadyValid, false);
  assert.equal(cb.checked, true);
  assert.equal(clicks, 1);
});

test("SET_DOC_VALID does NOT click when Transkrip checkbox is already Valid", async () => {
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
  const btn = { innerText: "Transkrip atau Daftar Nilai Asli serta ...", offsetParent: {} };
  const dispatch = loadContentWithStubDom({
    href: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/123/detail",
    buttons: [btn],
    cardCheckboxes: [cb],
  });
  const resp = await dispatch({ type: "SET_DOC_VALID", buttonText: btn.innerText });
  assert.equal(resp?.ok, true);
  assert.equal(resp?.alreadyValid, true);
  assert.equal(cb.checked, true);
  assert.equal(clicks, 0);
});

test("SET_DOC_VALID blocks non-Transkrip buttons and non-detail URLs", async () => {
  let clicks = 0;
  const cb = { checked: false, disabled: false, click() { clicks += 1; }, closest() { return null; } };
  const btn = { innerText: "Surat Lamaran dan Pernyataan", offsetParent: {} };
  const dispatchDetail = loadContentWithStubDom({
    href: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/123/detail",
    buttons: [btn],
    cardCheckboxes: [cb],
  });
  const r1 = await dispatchDetail({ type: "SET_DOC_VALID", buttonText: btn.innerText });
  assert.equal(r1?.ok, false);
  assert.equal(clicks, 0);

  const btnTr = { innerText: "Transkrip atau Daftar Nilai Asli", offsetParent: {} };
  const dispatchList = loadContentWithStubDom({
    href: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/123",
    buttons: [btnTr],
    cardCheckboxes: [cb],
  });
  const r2 = await dispatchList({ type: "SET_DOC_VALID", buttonText: btnTr.innerText });
  assert.equal(r2?.ok, false);
  assert.equal(clicks, 0);
});

test("SET_DOC_VALID aborts safely if card has >1 checkbox or contains SUBMIT button", async () => {
  let clicks = 0;
  const cb1 = { checked: false, disabled: false, click() { clicks += 1; }, closest() { return null; } };
  const cb2 = { checked: false, disabled: false, click() { clicks += 1; }, closest() { return null; } };
  const btn = { innerText: "Transkrip atau Daftar Nilai Asli", offsetParent: {} };

  const dispatchMulti = loadContentWithStubDom({
    href: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/123/detail",
    buttons: [btn],
    cardCheckboxes: [cb1, cb2],
  });
  const r1 = await dispatchMulti({ type: "SET_DOC_VALID", buttonText: btn.innerText });
  assert.equal(r1?.ok, false);
  assert.equal(clicks, 0);

  const dispatchSubmit = loadContentWithStubDom({
    href: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/123/detail",
    buttons: [btn],
    cardCheckboxes: [cb1],
    cardButtons: [{ innerText: "SUBMIT VERIFIKASI" }],
  });
  const r2 = await dispatchSubmit({ type: "SET_DOC_VALID", buttonText: btn.innerText });
  assert.equal(r2?.ok, false);
  assert.equal(clicks, 0);
});

