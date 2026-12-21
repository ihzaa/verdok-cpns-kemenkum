import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rulesEngineCode = fs.readFileSync(path.join(__dirname, "rules_engine.js"), "utf8");
const contentCode = fs.readFileSync(path.join(__dirname, "content.js"), "utf8");
const sidepanelCode = fs.readFileSync(path.join(__dirname, "sidepanel.js"), "utf8");

function loadRulesEngine() {
  const sandbox = { window: {} };
  vm.runInNewContext(rulesEngineCode, sandbox);
  return sandbox.window.VerdokRulesEngine;
}

const engine = loadRulesEngine();

// --- 1. Rules Engine: Transkrip Auto-TMS Reason ---

test("evaluateTranskripAutoTmsReason maps SKL (3f), Standar Kompetensi Utama (3g), SKHUN (3o), Rapor (3v), and non-Indonesian SLTA (3w) to 'Transkrip Nilai tidak memenuhi persyaratan'", () => {
  const skl = engine.evaluateTranskripAutoTmsReason({
    transkripData: {
      ok: true,
      corrupt: false,
      findings: [
        { severity: "TMS", title: "Terdeteksi 'SKL / Sementara'", tms_id: "3f" },
        { severity: "MS", title: "Scan Berwarna Terdeteksi", tms_id: "" },
      ],
    },
  });
  assert.equal(skl.select, true);
  assert.equal(skl.tmsId, "3f");
  assert.equal(skl.optionText, "Transkrip Nilai tidak memenuhi persyaratan");

  const sku = engine.evaluateTranskripAutoTmsReason({
    transkripData: {
      ok: true,
      corrupt: false,
      findings: [{ severity: "TMS", title: "Terdeteksi 'Transkrip Standar Kompetensi Utama' (TMS 3g)", tms_id: "3g" }],
    },
  });
  assert.equal(sku.select, true);
  assert.equal(sku.tmsId, "3g");
  assert.equal(sku.optionText, "Transkrip Nilai tidak memenuhi persyaratan");

  const rapor = engine.evaluateTranskripAutoTmsReason({
    transkripData: {
      ok: true,
      corrupt: false,
      findings: [{ severity: "TMS", title: "Terdeteksi Rapor", tms_id: "3v" }],
    },
  });
  assert.equal(rapor.select, true);
  assert.equal(rapor.tmsId, "3v");
  assert.equal(rapor.optionText, "Transkrip Nilai tidak memenuhi persyaratan");

  const foreignLang = engine.evaluateTranskripAutoTmsReason({
    transkripData: {
      ok: true,
      corrupt: false,
      findings: [{ severity: "TMS", title: "Daftar Nilai SLTA bukan Bahasa Indonesia", tms_id: "3w" }],
    },
  });
  assert.equal(foreignLang.select, true);
  assert.equal(foreignLang.tmsId, "3w");
  assert.equal(foreignLang.optionText, "Transkrip Nilai tidak memenuhi persyaratan");

  const skhu = engine.evaluateTranskripAutoTmsReason({
    transkripData: {
      ok: true,
      corrupt: false,
      checks: { title_ok: false, skhu_detected: true, skhu_label: "SKHUN", bottom_stamp: false, grayscale_bottom_stamp: true },
      findings: [
        { severity: "TMS", title: "Terdeteksi Scan Hitam-Putih / Fotokopi", tms_id: "3d" },
        { severity: "TMS", title: "Terdeteksi 'SKHUN' — Bukan Transkrip / Daftar Nilai (TMS 3o)", tms_id: "3o" },
        { severity: "WARN", title: "Cap Stempel Bagian Bawah Tidak Terdeteksi", tms_id: "3i" },
      ],
    },
  });
  assert.equal(skhu.select, true);
  assert.equal(skhu.tmsId, "3o");
  assert.equal(skhu.optionText, "Transkrip Nilai tidak memenuhi persyaratan");
});

test("evaluateTranskripAutoTmsReason maps B&W/fotokopi (3d) to 'Dokumen tidak asli atau fotocopian'", () => {
  const res = engine.evaluateTranskripAutoTmsReason({
    transkripData: {
      ok: true,
      corrupt: false,
      findings: [{ severity: "TMS", title: "Terdeteksi Scan Hitam-Putih / Fotokopi", tms_id: "3d" }],
    },
  });
  assert.equal(res.select, true);
  assert.equal(res.tmsId, "3d");
  assert.equal(res.optionText, "Dokumen tidak asli atau fotocopian");
});

test("evaluateTranskripAutoTmsReason maps IPK < 2.75 (3k) and Prodi/Jenjang mismatch (3m/3n/3p)", () => {
  const ipkRes = engine.evaluateTranskripAutoTmsReason({
    transkripData: {
      ok: true,
      corrupt: false,
      findings: [{ severity: "TMS", title: "IPK Terbaca: 2.50 (< 2,75)", tms_id: "3k" }],
    },
  });
  assert.equal(ipkRes.select, true);
  assert.equal(ipkRes.optionText, "IPK/Nilai tidak memenuhi syarat minimum instansi");

  const prodiRes = engine.evaluateTranskripAutoTmsReason({
    transkripData: { ok: true, corrupt: false, findings: [] },
    prodiCheck: { severity: "TMS", title: "Prodi Tidak Cocok", tms_id: "3m" },
  });
  assert.equal(prodiRes.select, true);
  assert.equal(prodiRes.optionText, "Transkrip Nilai tidak sesuai dengan kualifikasi pendidikan yang dipersyaratkan");

  const prodi3n = engine.evaluateTranskripAutoTmsReason({
    transkripData: { ok: true, corrupt: false, findings: [] },
    prodiCheck: { severity: "TMS", title: "Prodi Tidak Sesuai PermenPANRB 19/2026", tms_id: "3n" },
  });
  assert.equal(prodi3n.select, true);
  assert.equal(prodi3n.tmsId, "3n");
  assert.equal(prodi3n.optionText, "Transkrip Nilai tidak sesuai dengan kualifikasi pendidikan yang dipersyaratkan");
});

test("evaluateTranskripAutoTmsReason maps clear Usia TMS (3q/3r/3s) when no DOB-mismatch WARN exists", () => {
  const clearUsia = engine.evaluateTranskripAutoTmsReason({
    usiaChecks: [{ severity: "TMS", title: "USIA TMS (Terlalu Tua)", tms_id: "3q" }],
    transkripData: { ok: true, corrupt: false, findings: [] },
  });
  assert.equal(clearUsia.select, true);
  assert.equal(clearUsia.tmsId, "3q");
  assert.equal(clearUsia.optionText, "Transkrip Nilai tidak memenuhi persyaratan");

  // When KTP DOB vs Ijazah DOB conflict exists, do NOT auto-select usia TMS
  const conflictUsia = engine.evaluateTranskripAutoTmsReason({
    usiaChecks: [
      { severity: "WARN", title: "PERBEDAAN Tgl Lahir KTP vs Ijazah!", tms_id: "" },
      { severity: "TMS", title: "USIA TMS (Terlalu Tua)", tms_id: "3q" },
    ],
    transkripData: { ok: true, corrupt: false, findings: [] },
  });
  assert.equal(conflictUsia.select, false);
});

test("evaluateTranskripAutoTmsReason auto-selects 'Transkrip Nilai tidak memenuhi persyaratan' for missing stamp (3i) and distinguishes B&W photocopies (3d)", () => {
  // 1. Colored scan without bottom stamp (WARN 3i) -> auto-select 3i
  const coloredNoStamp = engine.evaluateTranskripAutoTmsReason({
    usiaChecks: [{ severity: "MS", title: "USIA MS", tms_id: "" }],
    transkripData: {
      ok: true,
      corrupt: false,
      checks: { bottom_stamp: false, grayscale_bottom_stamp: false, legalisir_detected: false, lost_doc_exception: false },
      findings: [
        { severity: "MS", title: "Scan Berwarna Terdeteksi", tms_id: "" },
        { severity: "WARN", title: "Cap Stempel Bagian Bawah Tidak Terdeteksi", tms_id: "3i" },
      ],
    },
  });
  assert.equal(coloredNoStamp.select, true);
  assert.equal(coloredNoStamp.tmsId, "3i");
  assert.equal(coloredNoStamp.optionText, "Transkrip Nilai tidak memenuhi persyaratan");

  // 2. White-paper/B&W unstamped Daftar Nilai (TMS 3d + WARN 3i, grayscale_bottom_stamp=false) -> prioritizes 3i over 3d!
  const bwUnstamped = engine.evaluateTranskripAutoTmsReason({
    usiaChecks: [{ severity: "MS", title: "USIA MS", tms_id: "" }],
    transkripData: {
      ok: true,
      corrupt: false,
      checks: { bottom_stamp: false, grayscale_bottom_stamp: false, legalisir_detected: false, lost_doc_exception: false },
      findings: [
        { severity: "TMS", title: "Terdeteksi Scan Hitam-Putih / Fotokopi", tms_id: "3d" },
        { severity: "WARN", title: "Cap Stempel Bagian Bawah Tidak Terdeteksi", tms_id: "3i" },
      ],
    },
  });
  assert.equal(bwUnstamped.select, true);
  assert.equal(bwUnstamped.tmsId, "3i");
  assert.equal(bwUnstamped.optionText, "Transkrip Nilai tidak memenuhi persyaratan");

  // 3. Genuine B&W photocopy WITH grayscale stamp (TMS 3d + WARN 3i, grayscale_bottom_stamp=true) -> keeps 3d!
  const bwStamped = engine.evaluateTranskripAutoTmsReason({
    usiaChecks: [{ severity: "MS", title: "USIA MS", tms_id: "" }],
    transkripData: {
      ok: true,
      corrupt: false,
      checks: { bottom_stamp: false, grayscale_bottom_stamp: true, legalisir_detected: false, lost_doc_exception: false },
      findings: [
        { severity: "TMS", title: "Terdeteksi Scan Hitam-Putih / Fotokopi", tms_id: "3d" },
        { severity: "WARN", title: "Cap Stempel Bagian Bawah Tidak Terdeteksi", tms_id: "3i" },
      ],
    },
  });
  assert.equal(bwStamped.select, true);
  assert.equal(bwStamped.tmsId, "3d");
  assert.equal(bwStamped.optionText, "Dokumen tidak asli atau fotocopian");

  // 4. B&W with legalisir detected -> keeps 3d even if grayscale_bottom_stamp=false
  const bwLegalisir = engine.evaluateTranskripAutoTmsReason({
    transkripData: {
      ok: true,
      corrupt: false,
      checks: { bottom_stamp: false, grayscale_bottom_stamp: false, legalisir_detected: true, lost_doc_exception: false },
      findings: [
        { severity: "TMS", title: "Terdeteksi Scan Hitam-Putih / Fotokopi", tms_id: "3d" },
        { severity: "WARN", title: "Terdeteksi Indikasi Legalisir / Fotokopi", tms_id: "3d" },
        { severity: "WARN", title: "Cap Stempel Bagian Bawah Tidak Terdeteksi", tms_id: "3i" },
      ],
    },
  });
  assert.equal(bwLegalisir.select, true);
  assert.equal(bwLegalisir.tmsId, "3d");

  // 5. Lost/damaged doc exception blocks 3i auto-select (must be visual manual check)
  const lostDoc = engine.evaluateTranskripAutoTmsReason({
    transkripData: {
      ok: true,
      corrupt: false,
      checks: { bottom_stamp: false, grayscale_bottom_stamp: false, legalisir_detected: true, lost_doc_exception: true },
      findings: [{ severity: "WARN", title: "Cap Stempel Bagian Bawah Tidak Terdeteksi", tms_id: "3i" }],
    },
  });
  assert.equal(lostDoc.select, false);

  // 6. 3e (missing TTD/TTE per 8 Dec 2026 Excel swap) maps to 'Transkrip tidak dibubuhi TTD/TTE pejabat yang berwenang'
  const missingTtd = engine.evaluateTranskripAutoTmsReason({
    transkripData: {
      ok: true,
      corrupt: false,
      findings: [{ severity: "TMS", title: "Tidak ada TTD", tms_id: "3e" }],
    },
  });
  assert.equal(missingTtd.select, true);
  assert.equal(missingTtd.tmsId, "3e");
  assert.equal(missingTtd.optionText, "Transkrip tidak dibubuhi TTD/TTE pejabat yang berwenang");

  // 7. 6 PT exempt from cap basah (Juknis Bab V Poin 8) must NEVER auto-select 3i
  const exemptPt = engine.evaluateTranskripAutoTmsReason({
    transkripData: {
      ok: true,
      corrupt: false,
      checks: {
        bottom_stamp: false,
        grayscale_bottom_stamp: false,
        transkrip_tte: false,
        cap_basah_exempt_pt: "Universitas Telkom",
      },
      findings: [{ severity: "WARN", title: "Cap Stempel Bagian Bawah Tidak Terdeteksi", tms_id: "3i" }],
    },
  });
  assert.equal(exemptPt.select, false);
});

test("evaluateTranskripAutoTmsReason does NOT select on non-3i WARN-only, legalisir WARN, MS-only, or corrupt PDF (3b)", () => {
  const warnOnly = engine.evaluateTranskripAutoTmsReason({
    usiaChecks: [{ severity: "MS", title: "USIA MS", tms_id: "" }],
    transkripData: {
      ok: true,
      corrupt: false,
      findings: [
        { severity: "WARN", title: "Terdeteksi Indikasi Legalisir / Fotokopi", tms_id: "3d" },
        { severity: "WARN", title: "Cap Stempel Bagian Bawah Tidak Terdeteksi", tms_id: "3i" },
        { severity: "WARN", title: "Potensi Dokumen Buram", tms_id: "3a" },
      ],
    },
  });
  assert.equal(warnOnly.select, false);

  const blurOnly = engine.evaluateTranskripAutoTmsReason({
    usiaChecks: [{ severity: "MS", title: "USIA MS", tms_id: "" }],
    transkripData: {
      ok: true,
      corrupt: false,
      findings: [{ severity: "WARN", title: "Potensi Dokumen Buram", tms_id: "3a" }],
    },
  });
  assert.equal(blurOnly.select, false);

  const corruptPdf = engine.evaluateTranskripAutoTmsReason({
    transkripData: {
      ok: false,
      corrupt: true,
      findings: [
        { severity: "TMS", title: "File PDF Corrupt", tms_id: "3b" },
        { severity: "WARN", title: "Cap Stempel Bagian Bawah Tidak Terdeteksi", tms_id: "3i" },
      ],
    },
  });
  assert.equal(corruptPdf.select, false);
});

// --- 2. Rules Engine: Surat Lamaran Auto-TMS Reason ---

test("evaluateSuratLamaranAutoTmsReason maps TMS findings (2d, 2e, 2k, 2b) and promoted WARNs (2e, 2h, 2i, 2j), while ignoring non-promoted WARN/corrupt", () => {
  const bw = engine.evaluateSuratLamaranAutoTmsReason({
    lamaranData: {
      ok: true,
      corrupt: false,
      findings: [{ severity: "TMS", title: "Terdeteksi Scan Hitam-Putih / Fotokopi", tms_id: "2d" }],
    },
  });
  assert.equal(bw.select, true);
  assert.equal(bw.tmsId, "2d");
  assert.equal(bw.optionText, "Surat pernyataan tidak sesuai format yang disyaratkan");

  const poin = engine.evaluateSuratLamaranAutoTmsReason({
    lamaranData: {
      ok: true,
      corrupt: false,
      findings: [{ severity: "TMS", title: "Butir tidak lengkap", tms_id: "2e" }],
    },
  });
  assert.equal(poin.select, true);
  assert.equal(poin.optionText, "Poin pada surat pernyataan ada yang dihapus / ditambah");

  // Missing TTD (WARN 2h) -> tidak sesuai format
  const missingTtd = engine.evaluateSuratLamaranAutoTmsReason({
    lamaranData: {
      ok: true,
      corrupt: false,
      findings: [{ severity: "WARN", title: "Tanda Tangan Pelamar Tidak Terdeteksi / Kurang Jelas", tms_id: "2h" }],
    },
  });
  assert.equal(missingTtd.select, true);
  assert.equal(missingTtd.tmsId, "2h");
  assert.equal(missingTtd.optionText, "Surat pernyataan tidak sesuai format yang disyaratkan");

  // Missing meterai (WARN 2j) -> tidak sesuai format
  const missingMeterai = engine.evaluateSuratLamaranAutoTmsReason({
    lamaranData: {
      ok: true,
      corrupt: false,
      findings: [{ severity: "WARN", title: "Meterai / e-Meterai Belum Terkonfirmasi Akurat", tms_id: "2j" }],
    },
  });
  assert.equal(missingMeterai.select, true);
  assert.equal(missingMeterai.tmsId, "2j");
  assert.equal(missingMeterai.optionText, "Surat pernyataan tidak sesuai format yang disyaratkan");

  // Non-black ink TTD (WARN 2i) -> tidak sesuai format
  const nonBlackInk = engine.evaluateSuratLamaranAutoTmsReason({
    lamaranData: {
      ok: true,
      corrupt: false,
      findings: [{ severity: "WARN", title: "Indikasi Tanda Tangan Bukan Tinta Hitam", tms_id: "2i" }],
    },
  });
  assert.equal(nonBlackInk.select, true);
  assert.equal(nonBlackInk.tmsId, "2i");
  assert.equal(nonBlackInk.optionText, "Surat pernyataan tidak sesuai format yang disyaratkan");

  // Truncated / missing points (WARN 2e) -> Poin dihapus/ditambah, prioritized over 2h/2i/2j WARN
  const truncatedAndNoAuth = engine.evaluateSuratLamaranAutoTmsReason({
    lamaranData: {
      ok: true,
      corrupt: false,
      findings: [
        { severity: "WARN", title: "Meterai / e-Meterai Belum Terkonfirmasi Akurat", tms_id: "2j" },
        { severity: "WARN", title: "Indikasi Tanda Tangan Bukan Tinta Hitam", tms_id: "2i" },
        { severity: "WARN", title: "Tanda Tangan Pelamar Tidak Terdeteksi / Kurang Jelas", tms_id: "2h" },
        { severity: "WARN", title: "Hanya 4/11 Butir Pernyataan Terbaca", tms_id: "2e" },
      ],
    },
  });
  assert.equal(truncatedAndNoAuth.select, true);
  assert.equal(truncatedAndNoAuth.tmsId, "2e");
  assert.equal(truncatedAndNoAuth.optionText, "Poin pada surat pernyataan ada yang dihapus / ditambah");

  const onePage = engine.evaluateSuratLamaranAutoTmsReason({
    lamaranData: {
      ok: true,
      corrupt: false,
      findings: [{ severity: "WARN", title: "Jumlah Halaman Hanya 1", tms_id: "2e" }],
    },
  });
  assert.equal(onePage.select, true);
  assert.equal(onePage.tmsId, "2e");
  assert.equal(onePage.optionText, "Poin pada surat pernyataan ada yang dihapus / ditambah");

  // Real TMS always outranks promoted WARNs
  const realTmsWins = engine.evaluateSuratLamaranAutoTmsReason({
    lamaranData: {
      ok: true,
      corrupt: false,
      findings: [
        { severity: "WARN", title: "Hanya 4/11 Butir Pernyataan Terbaca", tms_id: "2e" },
        { severity: "TMS", title: "Meterai duplikat", tms_id: "2k" },
      ],
    },
  });
  assert.equal(realTmsWins.select, true);
  assert.equal(realTmsWins.tmsId, "2k");
  assert.equal(realTmsWins.optionText, "Penggunaan meterai berulang");

  // Non-promoted WARNs (2b blur, 2f field cross-check, 2g unreadable tujuan) must NOT auto-select
  const otherWarnOnly = engine.evaluateSuratLamaranAutoTmsReason({
    lamaranData: {
      ok: true,
      corrupt: false,
      findings: [
        { severity: "WARN", title: "Potensi Dokumen Buram", tms_id: "2b" },
        { severity: "WARN", title: "Beda Penempatan: Surat Lamaran vs SSCASN", tms_id: "2f" },
        { severity: "WARN", title: "Tujuan Surat Tidak Terbaca", tms_id: "2g" },
      ],
    },
  });
  assert.equal(otherWarnOnly.select, false);

  const corrupt = engine.evaluateSuratLamaranAutoTmsReason({
    lamaranData: {
      ok: false,
      corrupt: true,
      findings: [{ severity: "TMS", title: "File PDF Corrupt", tms_id: "2c" }],
    },
  });
  assert.equal(corrupt.select, false);
});

// --- 3. Content Script: Angular Material <mat-select> automation ---

function makeMatSelectHarness({
  href = "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/123/detail",
  buttonText = "Transkrip atau Daftar Nilai Asli serta ...",
  cardText = "Transkrip nilai asli...",
  toggleChecked = false,
  selectId = "mat-select-380",
  initialSelectedText = "-- Pilih Alasan --",
  optionTexts = [
    "-- Pilih Alasan --",
    " Transkrip Nilai tidak terlampir/terunggah ",
    " Dokumen tidak asli atau fotocopian ",
    " Transkrip Nilai tidak memenuhi persyaratan ",
    " Transkrip tidak dibubuhi TTD/TTE pejabat\u00a0yang\u00a0berwenang ",
  ],
  extraCardButtons = [],
  includeTextarea = true,
} = {}) {
  let listener = null;
  let openPanel = null;
  let triggerClicks = 0;
  let toggleClicks = 0;
  let escapePressed = false;
  let textareaTouched = false;

  const valueTextSpan = { textContent: initialSelectedText };
  const matSelect = {
    tagName: "MAT-SELECT",
    id: selectId,
    offsetParent: {},
    disabled: false,
    classList: { contains: () => false },
    getAttribute(attr) {
      if (attr === "role") return "combobox";
      if (attr === "aria-disabled") return "false";
      if (attr === "aria-controls") return openPanel ? `${selectId}-panel` : null;
      return null;
    },
    scrollIntoView() {},
    querySelector(sel) {
      if (sel.includes(".mat-select-trigger")) return triggerEl;
      if (sel.includes(".mat-select-value-text")) return valueTextSpan;
      return null;
    },
    get textContent() {
      return valueTextSpan.textContent;
    },
    click() {
      triggerEl.click();
    },
  };

  const optionEls = optionTexts.map((rawText, idx) => {
    const span = { textContent: rawText };
    return {
      tagName: "MAT-OPTION",
      id: `mat-option-${idx}`,
      offsetParent: {},
      get textContent() {
        return rawText;
      },
      getAttribute(attr) {
        if (attr === "role") return "option";
        if (attr === "aria-disabled") return "false";
        return null;
      },
      querySelector(sel) {
        if (sel.includes(".mat-option-text")) return span;
        return null;
      },
      click() {
        valueTextSpan.textContent = rawText.trim();
        openPanel = null;
      },
    };
  });

  const panelObj = {
    id: `${selectId}-panel`,
    offsetParent: {},
    getAttribute(attr) {
      if (attr === "role") return "listbox";
      return null;
    },
    querySelectorAll(sel) {
      if (sel.includes("mat-option") || sel.includes('[role="option"]')) return optionEls;
      return [];
    },
    dispatchEvent(ev) {
      if (ev?.key === "Escape") {
        escapePressed = true;
        openPanel = null;
      }
    },
  };

  const triggerEl = {
    offsetParent: {},
    click() {
      triggerClicks += 1;
      openPanel = panelObj;
    },
  };

  const checkbox = {
    checked: toggleChecked,
    disabled: false,
    click() {
      toggleClicks += 1;
      this.checked = !this.checked;
    },
    closest() {
      return null;
    },
  };

  const docBtn = {
    innerText: buttonText,
    offsetParent: {},
  };

  const card = {
    innerText: cardText,
    parentElement: null,
    querySelectorAll(sel) {
      if (sel.includes('input[type="checkbox"]')) return [checkbox];
      if (sel.includes('[role="switch"]')) return [];
      if (sel === "button") return [docBtn, ...extraCardButtons];
      if (sel.includes("mat-select") || sel.includes('[role="combobox"]')) return [matSelect];
      return [];
    },
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    },
  };
  docBtn.parentElement = card;
  const body = { innerText: "" };
  card.parentElement = body;

  const textarea = includeTextarea
    ? {
        _val: "",
        get value() {
          return this._val;
        },
        set value(v) {
          textareaTouched = true;
          this._val = v;
        },
        dispatchEvent() {
          textareaTouched = true;
        },
        scrollIntoView() {},
      }
    : null;

  const doc = {
    body,
    head: { appendChild() {} },
    title: "Verifikasi",
    contains(el) {
      return el === openPanel;
    },
    getElementById(id) {
      if (openPanel && openPanel.id === id) return openPanel;
      return null;
    },
    querySelector(sel) {
      if (sel === "textarea") return textarea;
      if (sel.includes("cdk-overlay-backdrop")) return null;
      if (openPanel && (sel.includes("mat-select-panel") || sel.includes('[role="listbox"]'))) return openPanel;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === "button") return [docBtn];
      if (openPanel && (sel.includes("mat-select-panel") || sel.includes('[role="listbox"]'))) return [openPanel];
      return [];
    },
    dispatchEvent(ev) {
      if (ev?.key === "Escape") {
        escapePressed = true;
        openPanel = null;
      }
    },
  };

  const sandbox = {
    window: { location: { href }, HTMLTextAreaElement: { prototype: {} } },
    document: doc,
    chrome: {
      storage: { local: { get(_k, cb) { cb({}); } } },
      runtime: {
        onMessage: { addListener(fn) { listener = fn; } },
        sendMessage() { return Promise.resolve({}); },
      },
    },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    URL,
    Event: class {
      constructor(type) { this.type = type; }
    },
    MouseEvent: class {
      constructor(type) { this.type = type; }
    },
    KeyboardEvent: class {
      constructor(type, opts = {}) { this.type = type; this.key = opts.key; }
    },
  };

  vm.runInNewContext(contentCode, sandbox);
  const dispatch = (msg) =>
    new Promise((resolve) => {
      let responded = false;
      const ret = listener(msg, {}, (resp) => {
        responded = true;
        resolve(resp);
      });
      if (!ret && !responded) resolve(undefined);
    });

  return {
    dispatch,
    getState: () => ({
      selectedText: valueTextSpan.textContent,
      triggerClicks,
      toggleClicks,
      escapePressed,
      textareaTouched,
      panelOpen: Boolean(openPanel),
    }),
  };
}

test("SELECT_DOC_TMS_REASON selects Transkrip <mat-option> via CDK panel without touching toggle or textarea", async () => {
  const h = makeMatSelectHarness();
  const resp = await h.dispatch({
    type: "SELECT_DOC_TMS_REASON",
    docKind: "transkrip",
    buttonText: "Transkrip atau Daftar Nilai Asli serta ...",
    optionText: "Transkrip Nilai tidak memenuhi persyaratan",
  });
  const st = h.getState();
  assert.equal(resp?.ok, true);
  assert.equal(resp?.alreadySelected, false);
  assert.equal(st.selectedText, "Transkrip Nilai tidak memenuhi persyaratan");
  assert.equal(st.triggerClicks, 1);
  assert.equal(st.toggleClicks, 0);
  assert.equal(st.textareaTouched, false);
  assert.equal(st.panelOpen, false);
});

test("SELECT_DOC_TMS_REASON normalizes &nbsp; in mat-option text", async () => {
  const h = makeMatSelectHarness();
  const resp = await h.dispatch({
    type: "SELECT_DOC_TMS_REASON",
    docKind: "transkrip",
    buttonText: "Transkrip atau Daftar Nilai Asli serta ...",
    optionText: "Transkrip tidak dibubuhi TTD/TTE pejabat yang berwenang",
  });
  assert.equal(resp?.ok, true);
  assert.match(h.getState().selectedText, /pejabat\s+yang\s+berwenang/i);
});

test("SELECT_DOC_TMS_REASON selects Surat Lamaran <mat-option> cleanly", async () => {
  const h = makeMatSelectHarness({
    buttonText: "Surat Lamaran dan Surat Pernyataan",
    cardText: "Surat Lamaran dan Surat Pernyataan sesuai format",
    selectId: "mat-select-382",
    optionTexts: [
      "-- Pilih Alasan --",
      " Poin pada surat pernyataan ada yang dihapus / ditambah ",
      " Surat pernyataan tidak sesuai format yang disyaratkan ",
      " Surat pernyataan tidak terlampir/terunggah ",
      " Penggunaan meterai berulang ",
      " Dokumen tidak terbaca atau blur ",
      " Posisi tanda tangan pada meterai tidak sesuai ",
    ],
  });
  const resp = await h.dispatch({
    type: "SELECT_DOC_TMS_REASON",
    docKind: "surat_lamaran",
    buttonText: "Surat Lamaran dan Surat Pernyataan",
    optionText: "Surat pernyataan tidak sesuai format yang disyaratkan",
  });
  assert.equal(resp?.ok, true);
  assert.equal(h.getState().selectedText, "Surat pernyataan tidak sesuai format yang disyaratkan");
  assert.equal(h.getState().textareaTouched, false);
});

test("SELECT_DOC_TMS_REASON is idempotent when option already chosen, and preserves manual choice when different option is chosen", async () => {
  const hSame = makeMatSelectHarness({
    initialSelectedText: "Transkrip Nilai tidak memenuhi persyaratan",
  });
  const r1 = await hSame.dispatch({
    type: "SELECT_DOC_TMS_REASON",
    docKind: "transkrip",
    buttonText: "Transkrip atau Daftar Nilai Asli serta ...",
    optionText: "Transkrip Nilai tidak memenuhi persyaratan",
  });
  assert.equal(r1?.ok, true);
  assert.equal(r1?.alreadySelected, true);
  assert.equal(hSame.getState().triggerClicks, 0);

  const hManual = makeMatSelectHarness({
    initialSelectedText: "Dokumen tidak asli atau fotocopian",
  });
  const r2 = await hManual.dispatch({
    type: "SELECT_DOC_TMS_REASON",
    docKind: "transkrip",
    buttonText: "Transkrip atau Daftar Nilai Asli serta ...",
    optionText: "Transkrip Nilai tidak memenuhi persyaratan",
  });
  assert.equal(r2?.ok, false);
  assert.equal(r2?.skipped, true);
  assert.equal(hManual.getState().triggerClicks, 0);
  assert.equal(hManual.getState().selectedText, "Dokumen tidak asli atau fotocopian");
});

test("SELECT_DOC_TMS_REASON refuses when toggle is already Valid, closes overlay if option missing, and blocks unsafe contexts", async () => {
  const hValid = makeMatSelectHarness({ toggleChecked: true });
  const rValid = await hValid.dispatch({
    type: "SELECT_DOC_TMS_REASON",
    docKind: "transkrip",
    buttonText: "Transkrip atau Daftar Nilai Asli serta ...",
    optionText: "Transkrip Nilai tidak memenuhi persyaratan",
  });
  assert.equal(rValid?.ok, false);
  assert.equal(hValid.getState().triggerClicks, 0);
  assert.equal(hValid.getState().toggleClicks, 0);

  const hMissing = makeMatSelectHarness();
  const rMissing = await hMissing.dispatch({
    type: "SELECT_DOC_TMS_REASON",
    docKind: "transkrip",
    buttonText: "Transkrip atau Daftar Nilai Asli serta ...",
    optionText: "Opsi Yang Tidak Ada",
  });
  assert.equal(rMissing?.ok, false);
  assert.equal(hMissing.getState().escapePressed, true);
  assert.equal(hMissing.getState().panelOpen, false);

  const hListUrl = makeMatSelectHarness({
    href: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/123",
  });
  const rList = await hListUrl.dispatch({
    type: "SELECT_DOC_TMS_REASON",
    docKind: "transkrip",
    buttonText: "Transkrip atau Daftar Nilai Asli serta ...",
    optionText: "Transkrip Nilai tidak memenuhi persyaratan",
  });
  assert.equal(rList?.ok, false);

  const hSubmit = makeMatSelectHarness({
    extraCardButtons: [{ innerText: "SUBMIT VERIFIKASI" }],
  });
  const rSubmit = await hSubmit.dispatch({
    type: "SELECT_DOC_TMS_REASON",
    docKind: "transkrip",
    buttonText: "Transkrip atau Daftar Nilai Asli serta ...",
    optionText: "Transkrip Nilai tidak memenuhi persyaratan",
  });
  assert.equal(rSubmit?.ok, false);
});

test("SELECT_DOC_TMS_REASON matches both 'Transkrip Nilai tidak terlampir/terunggah' and short 'Transkrip Nilai tidak terlampir' without colliding with Akreditasi option", async () => {
  const hFull = makeMatSelectHarness({
    optionTexts: [
      "-- Pilih Alasan --",
      " Surat Akreditasi Perguruan Tinggi dan atau Program Studi tidak terlampir ",
      " Transkrip Nilai tidak terlampir/terunggah ",
      " Transkrip Nilai tidak memenuhi persyaratan ",
    ],
  });
  const rFull = await hFull.dispatch({
    type: "SELECT_DOC_TMS_REASON",
    docKind: "transkrip",
    buttonText: "Transkrip atau Daftar Nilai Asli serta ...",
    optionText: "Transkrip Nilai tidak terlampir/terunggah",
  });
  assert.equal(rFull?.ok, true);
  assert.equal(rFull?.selected, "Transkrip Nilai tidak terlampir/terunggah");

  const hShort = makeMatSelectHarness({
    optionTexts: [
      "-- Pilih Alasan --",
      " Surat Akreditasi Perguruan Tinggi dan atau Program Studi tidak terlampir ",
      " Transkrip Nilai tidak terlampir ",
      " Transkrip Nilai tidak memenuhi persyaratan ",
    ],
  });
  const rShort = await hShort.dispatch({
    type: "SELECT_DOC_TMS_REASON",
    docKind: "transkrip",
    buttonText: "Transkrip atau Daftar Nilai Asli serta ...",
    optionText: "Transkrip Nilai tidak terlampir/terunggah",
  });
  assert.equal(rShort?.ok, true);
  assert.equal(rShort?.selected, "Transkrip Nilai tidak terlampir");
  assert.equal(hShort.getState().textareaTouched, false);

  // Must NOT match 'Surat Akreditasi ... tidak terlampir' when Transkrip option is absent
  const hNoTranskripOpt = makeMatSelectHarness({
    optionTexts: [
      "-- Pilih Alasan --",
      " Surat Akreditasi Perguruan Tinggi dan atau Program Studi tidak terlampir ",
    ],
  });
  const rNoMatch = await hNoTranskripOpt.dispatch({
    type: "SELECT_DOC_TMS_REASON",
    docKind: "transkrip",
    buttonText: "Transkrip atau Daftar Nilai Asli serta ...",
    optionText: "Transkrip Nilai tidak terlampir/terunggah",
  });
  assert.equal(rNoMatch?.ok, false);
});

test("SELECT_DOC_TMS_REASON treats 'Pilih Alasan' (without dashes) as placeholder and auto-selects", async () => {
  const h = makeMatSelectHarness({ initialSelectedText: "Pilih Alasan" });
  const resp = await h.dispatch({
    type: "SELECT_DOC_TMS_REASON",
    docKind: "transkrip",
    buttonText: "Transkrip atau Daftar Nilai Asli serta ...",
    optionText: "Transkrip Nilai tidak memenuhi persyaratan",
  });
  const st = h.getState();
  assert.equal(resp?.ok, true);
  assert.equal(resp?.alreadySelected, false);
  assert.equal(st.selectedText, "Transkrip Nilai tidak memenuhi persyaratan");
  assert.equal(st.triggerClicks, 1);
  assert.equal(st.textareaTouched, false);
});

// --- 4. Sidepanel wiring verification ---

test("sidepanel.js wires SELECT_DOC_TMS_REASON guarded by chkAutoSelectTms and never auto-calls FILL_TMS_TEXTAREA", () => {
  assert.match(sidepanelCode, /SELECT_DOC_TMS_REASON/);
  assert.match(sidepanelCode, /evaluateTranskripAutoTmsReason/);
  assert.match(sidepanelCode, /evaluateSuratLamaranAutoTmsReason/);
  assert.match(sidepanelCode, /chkAutoSelectTms/);
  // FILL_TMS_TEXTAREA should only ever appear inside fillTmsInPage (manual button click)
  const fillCalls = sidepanelCode.match(/FILL_TMS_TEXTAREA/g) || [];
  assert.equal(fillCalls.length, 1);
});
