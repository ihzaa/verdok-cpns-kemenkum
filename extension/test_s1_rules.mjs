import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rulesEngineCode = fs.readFileSync(path.join(__dirname, "rules_engine.js"), "utf8");
const RULES = JSON.parse(fs.readFileSync(path.join(__dirname, "rules_2026.json"), "utf8"));

function loadRulesEngine() {
  const sandbox = { window: {} };
  vm.runInNewContext(rulesEngineCode, sandbox);
  return sandbox.window.VerdokRulesEngine;
}

const engine = loadRulesEngine();

function makeCleanS1Inputs() {
  return {
    usiaChecks: [{ severity: "MS", title: "USIA MS — 27 thn", detail: "OK", tms_id: "" }],
    prodiCheck: { severity: "MS", title: 'Prodi MS — Cocok dengan "S-1 Ilmu Hukum"', detail: "OK", tms_id: "" },
    ipkCheck: { severity: "MS", title: "IPK MS (3.52 ≥ 2,75)", detail: "OK", tms_id: "" },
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
      ipk_found: 3.52,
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
      cross_check: {
        has_mismatch: false,
        fields: {
          nama: { status: "match", doc: "BUDI SANTOSO", ref: "BUDI SANTOSO" },
          tgl_lahir: { status: "match", doc: "1999-10-19", ref: "1999-10-19" },
        },
      },
      findings: [
        { severity: "MS", title: "Scan Berwarna Terdeteksi pada Transkrip", tms_id: "" },
        { severity: "MS", title: "IPK Transkrip Cocok dengan SSCASN (3.52 ≥ 2,75)", tms_id: "" },
        { severity: "MS", title: "Prodi di Transkrip Cocok (Ilmu Hukum)", tms_id: "" },
        { severity: "MS", title: "Judul Dokumen Sesuai (Transkrip Akademik)", tms_id: "" },
        { severity: "MS", title: "Cap Stempel Pengesahan Transkrip Terdeteksi", tms_id: "" },
        { severity: "MS", title: "Bukti Akreditasi PT & Prodi Terdeteksi dalam PDF", tms_id: "" },
        { severity: "MS", title: "Sumber Resmi Akreditasi Terdeteksi", tms_id: "" },
        { severity: "MS", title: "Masa Berlaku Akreditasi Mencakup Kelulusan (2024-07-24)", tms_id: "" },
        { severity: "MS", title: "Identitas Transkrip Nilai Cocok dengan e-KTP", tms_id: "" },
      ],
    },
    ktpRef: {
      nik: "3273011910990001",
      nama: "BUDI SANTOSO",
      tgl_lahir: "1999-10-19",
    },
    sscasnIdentity: {
      tgl_lahir: "1999-10-19",
      tgl_lahir_ijazah: "1999-10-19",
    },
  };
}

test("findJabatanRule and checkProdi match SSCASN short SPBE name and case-insensitive names", () => {
  assert.equal(typeof engine.findJabatanRule, "function");
  const spbe = engine.findJabatanRule(RULES, "Penata Kelola Informatika SPBE Ahli Pertama");
  assert.ok(spbe, "should match SPBE short SSCASN name");
  assert.match(spbe.jabatan, /SPBE/i);

  const penelaah = engine.findJabatanRule(RULES, "PENELAAH TEKNIS KEBIJAKAN");
  assert.ok(penelaah);
  assert.equal(penelaah.jabatan, "Penelaah Teknis Kebijakan");

  const prodiRes = engine.checkProdi("Penata Kelola Informatika SPBE Ahli Pertama", "S-1 Teknik Informatika", "S-1", RULES);
  assert.equal(prodiRes.severity, "MS");

  // Mixed S-1/D-IV position (Pranata Komputer): S-1 Sistem Informasi must match S-1 (NOT falsely hit D-IV first!)
  const prakomS1 = engine.checkProdi("Pranata Komputer Ahli Pertama", "S-1 Sistem Informasi", "S-1", RULES);
  assert.equal(prakomS1.severity, "MS");

  // Pure S-1 position (Analis Hukum): D-IV Hukum must still trigger TMS 3m (jenjang mismatch)
  const wrongJenjang = engine.checkProdi("Analis Hukum Ahli Pertama", "D-IV Hukum", "D-IV", RULES);
  assert.equal(wrongJenjang.severity, "TMS");
  assert.equal(wrongJenjang.tms_id, "3m");

  // Analis Hukum + S-1 Hukum Ekonomi Syariah is now officially decided TMS (Col F) in KOMPULIR KUALDIK
  const decidedTmsRes = engine.checkProdi("Analis Hukum Ahli Pertama", "S-1 Hukum Ekonomi Syariah", "S-1", RULES);
  assert.equal(decidedTmsRes.severity, "TMS");
  assert.equal(decidedTmsRes.tms_id, "3l");
  assert.equal(decidedTmsRes.kompulir_status, "tms");
  assert.match(decidedTmsRes.title, /Disepakati TMS.*Kompulir/i);

  // Penelaah Teknis Kebijakan + S-1 Manajemen Bisnis was moved Col E -> Col F (TMS) in 9 Dec 2026 KOMPULIR KUALDIK
  const decidedTms2 = engine.checkProdi("Penelaah Teknis Kebijakan", "S-1 Manajemen Bisnis", "S-1", RULES);
  assert.equal(decidedTms2.severity, "TMS");
  assert.equal(decidedTms2.tms_id, "3l");
  assert.equal(decidedTms2.kompulir_status, "tms");

  // Pranata Komputer + D-IV Teknologi Rekayasa Perangkat Lunak (Col E DIBAHAS as of 9 Dec 2026) stays WARN PERLU KOMPULIR
  const kompulirRes = engine.checkProdi("Pranata Komputer Ahli Pertama", "D-IV Teknologi Rekayasa Perangkat Lunak", "D-IV", RULES);
  assert.equal(kompulirRes.severity, "WARN");
  assert.equal(kompulirRes.kompulir_status, "dibahas");
  assert.match(kompulirRes.title, /KOMPULIR/i);
});

test("getS1JabatanList returns exactly 11 S-1 jabatan and excludes SLTA, D-III, and S-2", () => {
  assert.equal(typeof engine.getS1JabatanList, "function");
  const list = engine.getS1JabatanList(RULES);
  assert.equal(list.length, 11);
  assert.equal(engine.isS1Jabatan(RULES, "Analis Hukum Ahli Pertama"), true);
  assert.equal(engine.isS1Jabatan(RULES, "Penata Kelola Informatika SPBE Ahli Pertama"), true);
  assert.equal(engine.isS1Jabatan(RULES, "Pranata Komputer Ahli Pertama"), true);
  assert.equal(engine.isS1Jabatan(RULES, "Pengadministrasi Perkantoran"), false);
  assert.equal(engine.isS1Jabatan(RULES, "Pengolah Data dan Informasi"), false);
  assert.equal(engine.isS1Jabatan(RULES, "Dosen Asisten Ahli"), false);
  assert.equal(engine.isS1Jabatan(RULES, "Widyaiswara Ahli Pertama"), false);
});

test("isS1UmumApplicant allows only Formasi Umum + S-1 jenjang + S-1 jabatan", () => {
  assert.equal(typeof engine.isS1UmumApplicant, "function");
  assert.equal(
    engine.isS1UmumApplicant({ formasi: "Umum", jenjang: "S-1", jabatan: "Analis Hukum Ahli Pertama", prodi: "S-1 Ilmu Hukum" }, RULES).ok,
    true
  );
  // Reject Formasi Khusus
  assert.equal(
    engine.isS1UmumApplicant({ formasi: "Cum Laude", jenjang: "S-1", jabatan: "Analis Hukum Ahli Pertama", prodi: "S-1 Ilmu Hukum" }, RULES).ok,
    false
  );
  assert.equal(
    engine.isS1UmumApplicant({ formasi: "Disabilitas", jenjang: "S-1", jabatan: "Analis Hukum Ahli Pertama", prodi: "S-1 Ilmu Hukum" }, RULES).ok,
    false
  );
  assert.equal(
    engine.isS1UmumApplicant({ formasi: "OAP", jenjang: "S-1", jabatan: "Analis Hukum Ahli Pertama", prodi: "S-1 Ilmu Hukum" }, RULES).ok,
    false
  );
  // Reject D-IV on mixed S-1/D-IV jabatan
  assert.equal(
    engine.isS1UmumApplicant({ formasi: "Umum", jenjang: "D-IV", jabatan: "Pranata Komputer Ahli Pertama", prodi: "D-IV Sistem Informasi" }, RULES).ok,
    false
  );
  // Reject SLTA / D-III / S-2
  assert.equal(
    engine.isS1UmumApplicant({ formasi: "Umum", jenjang: "SLTA", jabatan: "Pengadministrasi Perkantoran", prodi: "SMA IPA" }, RULES).ok,
    false
  );
});

test("evaluateS1TranskripAutoValid allows Juknis tolerances: PT-only, Prodi-only, TTE, jeda, and Hukum/Ilmu Hukum MS synonym (blocks same_year per 9 Dec 2026 Juknis)", () => {
  assert.equal(typeof engine.evaluateS1TranskripAutoValid, "function");
  const okCap = engine.evaluateS1TranskripAutoValid(makeCleanS1Inputs());
  assert.equal(okCap.allow, true);

  // TTE without colored stamp + jeda akreditasi tolerance -> ALLOWED!
  const inpTteJeda = makeCleanS1Inputs();
  inpTteJeda.transkripData.checks.bottom_stamp = false;
  inpTteJeda.transkripData.checks.transkrip_tte = true;
  inpTteJeda.transkripData.checks.akred_validity = "jeda";
  assert.equal(engine.evaluateS1TranskripAutoValid(inpTteJeda).allow, true);

  // Juknis Update Bab IV No. 4: Only Prodi accreditation attached -> ALLOWED for Formasi Umum!
  const prodiOnly = makeCleanS1Inputs();
  prodiOnly.transkripData.checks.akred_pt_ok = false;
  prodiOnly.transkripData.checks.akred_prodi_ok = true;
  assert.equal(engine.evaluateS1TranskripAutoValid(prodiOnly).allow, true);

  // Juknis Update Bab IV No. 4: Only PT accreditation attached -> ALLOWED for Formasi Umum!
  const ptOnly = makeCleanS1Inputs();
  ptOnly.transkripData.checks.akred_pt_ok = true;
  ptOnly.transkripData.checks.akred_prodi_ok = false;
  assert.equal(engine.evaluateS1TranskripAutoValid(ptOnly).allow, true);

  // Juknis 9 Dec 2026 removed 'Akreditasi masih pada tahun yang sama' -> same_year MUST BLOCK Auto-Valid!
  const sameYr = makeCleanS1Inputs();
  sameYr.transkripData.checks.akred_validity = "same_year";
  const sameYrRes = engine.evaluateS1TranskripAutoValid(sameYr);
  assert.equal(sameYrRes.allow, false);
  assert.match(sameYrRes.reason, /tahun/i);
});

test("evaluateS1TranskripAutoValid blocks fail-closed when BOTH PT & Prodi missing, unverified/expired akred, Kompulir, IPK mismatch, B&W transkrip, lost_doc_exception, or PTLN", () => {
  // Neither PT nor Prodi accreditation confirmed -> BLOCKED!
  const neitherAkred = makeCleanS1Inputs();
  neitherAkred.transkripData.checks.akred_pt_ok = false;
  neitherAkred.transkripData.checks.akred_prodi_ok = false;
  assert.equal(engine.evaluateS1TranskripAutoValid(neitherAkred).allow, false);

  // Lost document exception requires manual visual verification of all 3 papers -> BLOCKED!
  const lostDoc = makeCleanS1Inputs();
  lostDoc.transkripData.checks.lost_doc_exception = true;
  assert.equal(engine.evaluateS1TranskripAutoValid(lostDoc).allow, false);

  // Unverified or expired accreditation validity
  const expiredAkred = makeCleanS1Inputs();
  expiredAkred.transkripData.checks.akred_validity = "expired_or_mismatch";
  assert.equal(engine.evaluateS1TranskripAutoValid(expiredAkred).allow, false);

  const unverifiedAkred = makeCleanS1Inputs();
  unverifiedAkred.transkripData.checks.akred_validity = "unverified";
  assert.equal(engine.evaluateS1TranskripAutoValid(unverifiedAkred).allow, false);

  // Kompulir Kualdik (WARN) blocks auto-valid
  const kompulir = makeCleanS1Inputs();
  kompulir.prodiCheck = { severity: "WARN", title: "PERLU KOMPULIR", tms_id: "3l" };
  assert.equal(engine.evaluateS1TranskripAutoValid(kompulir).allow, false);

  // IPK mismatch (3k) blocks auto-valid
  const ipkDiff = makeCleanS1Inputs();
  ipkDiff.transkripData.checks.ipk_matches_ref = false;
  assert.equal(engine.evaluateS1TranskripAutoValid(ipkDiff).allow, false);

  // Transkrip B&W (even if Akreditasi colored) blocks auto-valid
  const bwTr = makeCleanS1Inputs();
  bwTr.transkripData.checks.transkrip_color = false;
  assert.equal(engine.evaluateS1TranskripAutoValid(bwTr).allow, false);

  // PTLN blocks auto-valid for manual check
  const ptln = makeCleanS1Inputs();
  ptln.transkripData.checks.is_ptln = true;
  assert.equal(engine.evaluateS1TranskripAutoValid(ptln).allow, false);

  // Neither bottom_stamp nor TTE blocks auto-valid
  const noAuth = makeCleanS1Inputs();
  noAuth.transkripData.checks.bottom_stamp = false;
  noAuth.transkripData.checks.transkrip_tte = false;
  assert.equal(engine.evaluateS1TranskripAutoValid(noAuth).allow, false);

  // Defense-in-depth: akred_prodi_matches_ref === false blocks auto-valid even if findings are clean
  const akredProdiDiff = makeCleanS1Inputs();
  akredProdiDiff.transkripData.checks.akred_prodi_matches_ref = false;
  const akredProdiRes = engine.evaluateS1TranskripAutoValid(akredProdiDiff);
  assert.equal(akredProdiRes.allow, false);
  assert.match(akredProdiRes.reason, /prodi|akreditasi/i);

  // Defense-in-depth: akred_prodi_checked with null/unconfirmed prodi blocks fail-closed
  const akredProdiUnconfirmed = makeCleanS1Inputs();
  akredProdiUnconfirmed.transkripData.checks.akred_prodi_checked = true;
  akredProdiUnconfirmed.transkripData.checks.akred_prodi_matches_ref = null;
  assert.equal(engine.evaluateS1TranskripAutoValid(akredProdiUnconfirmed).allow, false);

  // Defense-in-depth: akred_pt_matches_ref === false (wrong campus on Akreditasi) blocks auto-valid
  const akredPtDiff = makeCleanS1Inputs();
  akredPtDiff.transkripData.checks.akred_pt_checked = true;
  akredPtDiff.transkripData.checks.akred_pt_matches_ref = false;
  const akredPtRes = engine.evaluateS1TranskripAutoValid(akredPtDiff);
  assert.equal(akredPtRes.allow, false);
  assert.match(akredPtRes.reason, /perguruan tinggi|akreditasi/i);

  // Defense-in-depth: akred_pt_checked with null/unconfirmed campus blocks fail-closed
  const akredPtUnconfirmed = makeCleanS1Inputs();
  akredPtUnconfirmed.transkripData.checks.akred_pt_checked = true;
  akredPtUnconfirmed.transkripData.checks.akred_pt_matches_ref = null;
  assert.equal(engine.evaluateS1TranskripAutoValid(akredPtUnconfirmed).allow, false);
});

test("checkProdi handles prodi_tms (Col F), jenjang guard on Kompulir, and strict SLTA regex; checkUsia flags TMS Ijazah DOB on conflict", () => {
  // 1. SLTA regex must NOT falsely match 'S-1 Agama' (trailing 'ma') and MUST match 'Madrasah Aliyah'
  const sltaAgama = engine.checkProdi("Pengadministrasi Perkantoran", "S-1 Agama", "S-1", RULES);
  assert.equal(sltaAgama.severity, "TMS");
  const sltaMadrasah = engine.checkProdi("Pengadministrasi Perkantoran", "Madrasah Aliyah", "SLTA", RULES);
  assert.equal(sltaMadrasah.severity, "MS");

  // 2. Kompulir dibahasHit must NOT swallow wrong jenjang (D-IV Informatika on Analis KI is TMS 3m/3l, NOT Kompulir!)
  const wrongJenjangKompulir = engine.checkProdi("Analis Kekayaan Intelektual Ahli Pertama", "D-IV Informatika", "D-IV", RULES);
  assert.equal(wrongJenjangKompulir.severity, "TMS");

  // 3. Explicit prodi_tms (Column F DISEPAKATI TMS) must return TMS 3l, NOT WARN!
  const mockRules = {
    ...RULES,
    jabatan: [
      {
        jabatan: "Analis Hukum Ahli Pertama",
        prodi_ms: ["S-1 Ilmu Hukum", "S-1 Hukum"],
        prodi_dibahas: ["S-1 Hukum Administrasi Negara"],
        prodi_tms: ["S-1 Ilmu Falak"],
        prodi_bpk_ref: [],
      },
    ],
  };
  const tmsColF = engine.checkProdi("Analis Hukum Ahli Pertama", "S-1 Ilmu Falak", "S-1", mockRules);
  assert.equal(tmsColF.severity, "TMS");
  assert.equal(tmsColF.tms_id, "3l");

  // 4. checkUsia: when KTP is MS (1998-12-01) but Ijazah is TMS (1998-11-20), WARN detail explicitly flags Ijazah age violation
  const usiaConflict = engine.checkUsia("1998-12-01", "1998-11-20", "SLTA", RULES);
  const conflictWarn = usiaConflict.find((u) => u.severity === "WARN");
  assert.ok(conflictWarn);
  assert.match(conflictWarn.detail, /Ijazah.*(?:melewati|melampaui|TMS)/i);
});

test("evaluateTranskripAutoTmsReason for S-1 selects clear TMS (4a, 3j, 3l, 3p, 3d) and skips Kompulir/3k/4b WARN", () => {
  // Missing accreditation 1-page TMS 4a
  const noAkred = engine.evaluateTranskripAutoTmsReason({
    transkripData: {
      ok: true,
      corrupt: false,
      findings: [{ severity: "TMS", title: "Bukti Akreditasi Tidak Terlampir", tms_id: "4a" }],
    },
  });
  assert.equal(noAkred.select, true);
  assert.equal(noAkred.optionText, "Surat Akreditasi Perguruan Tinggi dan atau Program Studi tidak terlampir");

  // S-1 Usia > 35 TMS 3p
  const usia3p = engine.evaluateTranskripAutoTmsReason({
    usiaChecks: [{ severity: "TMS", title: "USIA TMS (Terlalu Tua)", tms_id: "3p" }],
    transkripData: { ok: true, corrupt: false, findings: [] },
  });
  assert.equal(usia3p.select, true);
  assert.equal(usia3p.tmsId, "3p");

  // Kompulir Kualdik WARN + IPK mismatch 3k WARN + Akred expired 4b WARN -> MUST NOT auto-select TMS!
  const warnsOnly = engine.evaluateTranskripAutoTmsReason({
    prodiCheck: { severity: "WARN", title: "PERLU KOMPULIR", tms_id: "3l" },
    ipkCheck: { severity: "MS", title: "IPK MS", tms_id: "" },
    transkripData: {
      ok: true,
      corrupt: false,
      findings: [
        { severity: "WARN", title: "Beda IPK", tms_id: "3k" },
        { severity: "WARN", title: "Masa Berlaku Akreditasi Perlu Dicek", tms_id: "4b" },
      ],
    },
  });
  assert.equal(warnsOnly.select, false);

  // S-1 unstamped (neither bottom_stamp nor TTE) -> auto-selects 3g 'Transkrip Nilai tidak memenuhi persyaratan'
  const s1NoStamp = engine.evaluateTranskripAutoTmsReason({
    prodiCheck: { severity: "MS", title: "Prodi MS", tms_id: "" },
    ipkCheck: { severity: "MS", title: "IPK MS", tms_id: "" },
    transkripData: {
      ok: true,
      corrupt: false,
      checks: { bottom_stamp: false, grayscale_bottom_stamp: false, transkrip_tte: false, legalisir_detected: false },
      findings: [
        { severity: "TMS", title: "Transkrip Terdeteksi Scan Hitam-Putih / Fotokopi", tms_id: "3d" },
        { severity: "WARN", title: "Cap Stempel / TTE pada Halaman Transkrip Tidak Terdeteksi", tms_id: "3g" },
      ],
    },
  });
  assert.equal(s1NoStamp.select, true);
  assert.equal(s1NoStamp.tmsId, "3g");
  assert.equal(s1NoStamp.optionText, "Transkrip Nilai tidak memenuhi persyaratan");

  // S-1 with TTE present must NEVER trigger 3g
  const s1WithTte = engine.evaluateTranskripAutoTmsReason({
    transkripData: {
      ok: true,
      corrupt: false,
      checks: { bottom_stamp: false, transkrip_tte: true },
      findings: [{ severity: "WARN", title: "Cap Stempel / TTE pada Halaman Transkrip Tidak Terdeteksi", tms_id: "3g" }],
    },
  });
  assert.equal(s1WithTte.select, false);

  // Missing Transkrip (only Akreditasi uploaded -> TMS 2m) selects 'Transkrip Nilai tidak terlampir/terunggah',
  // takes priority over secondary defects, blocks 3g promotion, and blocks Auto-Valid fail-closed
  const missingTranskrip2m = engine.evaluateTranskripAutoTmsReason({
    transkripData: {
      ok: true,
      corrupt: false,
      checks: {
        transkrip_missing: true,
        bottom_stamp: false,
        grayscale_bottom_stamp: false,
        transkrip_tte: false,
        akred_present: true,
      },
      findings: [
        { severity: "TMS", title: "Transkrip Nilai Tidak Terlampir (Hanya Bukti Akreditasi)", tms_id: "2m" },
        { severity: "WARN", title: "Masa Berlaku Akreditasi (Prodi) Tidak Terbaca Otomatis", tms_id: "" },
      ],
    },
  });
  assert.equal(missingTranskrip2m.select, true);
  assert.equal(missingTranskrip2m.tmsId, "2m");
  assert.equal(missingTranskrip2m.optionText, "Transkrip Nilai tidak terlampir/terunggah");

  const tpl2m = RULES.tms_templates.find((t) => t.id === "2m");
  assert.equal(tpl2m?.alasan, "TRANSKRIP / DAFTAR NILAI: DOKUMEN YANG DIPERSYARATKAN TIDAK DIUNGGAH");

  const missingAutoValid = engine.evaluateS1TranskripAutoValid({
    usiaChecks: [{ severity: "MS", title: "USIA MS", tms_id: "" }],
    prodiCheck: { severity: "MS", title: "Prodi MS", tms_id: "" },
    ipkCheck: { severity: "MS", title: "IPK MS", tms_id: "" },
    ktpRef: { nama: "BUDI SANTOSO", tgl_lahir: "1998-05-10" },
    transkripData: {
      ok: true,
      corrupt: false,
      doc_type: "transkrip",
      checks: { transkrip_missing: true, akred_present: true },
      findings: [{ severity: "TMS", title: "Transkrip Nilai Tidak Terlampir (Hanya Bukti Akreditasi)", tms_id: "2m" }],
    },
  });
  assert.equal(missingAutoValid.allow, false);
  assert.match(missingAutoValid.reason, /2m|tidak terlampir/i);

  // S-1 from 6 cap-basah-exempt PT (Juknis Bab V Poin 8) allows Auto-Valid without stamp/TTE
  const s1ExemptAutoValid = engine.evaluateS1TranskripAutoValid({
    usiaChecks: [{ severity: "MS", title: "USIA MS", tms_id: "" }],
    prodiCheck: { severity: "MS", title: "Prodi MS", tms_id: "" },
    ipkCheck: { severity: "MS", title: "IPK MS", tms_id: "" },
    ktpRef: { nama: "BUDI SANTOSO", tgl_lahir: "1998-05-10" },
    transkripData: {
      ok: true,
      corrupt: false,
      doc_type: "transkrip",
      checks: {
        title_ok: true,
        title_matched: "Transkrip Akademik",
        bottom_stamp: false,
        transkrip_tte: false,
        cap_basah_exempt_pt: "Universitas Padjadjaran",
        transkrip_color: true,
        ipk_found: 3.65,
        ipk_matches_ref: true,
        prodi_matches_ref: true,
        akred_present: true,
        akred_pt_ok: true,
        akred_prodi_ok: false,
        akred_source_ok: true,
        akred_validity: "valid",
        akred_pt_checked: true,
        akred_pt_matches_ref: true,
      },
      findings: [
        { severity: "MS", title: "Toleransi Tanpa Cap Basah (Universitas Padjadjaran)", tms_id: "" },
      ],
      cross_check: {
        has_mismatch: false,
        fields: { nama: { status: "match" }, tgl_lahir: { status: "match" } },
      },
    },
  });
  assert.equal(s1ExemptAutoValid.allow, true);
  assert.match(s1ExemptAutoValid.reason, /toleransi tanpa cap basah \(Universitas Padjadjaran\)/i);
});

test("KOMPULIR KUALDIK update (9 Dec 2026): decided MS (Col D), decided TMS (Col F), pending DIBAHAS (Col E), variants, 4d/4e sync, and Col C<->D equivalence guards", () => {
  // 1. Decided Col D (MS) including 9 Dec 2026 decisions + typo fix (Pubik -> Publik)
  const mustBeMs = [
    ["Widyaiswara Ahli Pertama", "S-2 Magister Manajemen", "S-2"],
    ["Widyaiswara Ahli Pertama", "S-2 Magister Manajemen Sistem Informasi", "S-2"],
    ["Widyaiswara Ahli Pertama", "S-2 Manajemen dan Kebijakan Publik", "S-2"],
    ["Widyaiswara Ahli Pertama", "S-2 Politik dan Pemerintahan", "S-2"],
    ["Widyaiswara Ahli Pertama", "S-2 Sains Manajemen", "S-2"],
    ["Widyaiswara Ahli Pertama", "S-2 Teknik Informatika", "S-2"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Ilmu Ekonomi", "S-1"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Rekayasa Elektro", "S-1"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Komunikasi", "S-1"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Penciptaan Musik", "S-1"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Desain Produk", "S-1"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Manajemen Ekonomi", "S-1"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Bahasa dan Kebudayaan Inggris", "S-1"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Elektro Mekanika", "S-1"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Teknik Perancangan dan Konstruksi Mesin", "S-1"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Informatika", "S-1"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Bahasa dan Sastra Inggris", "S-1"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Sastra dan Bahasa Inggris", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Teknobiologi", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Teknik Biomedik", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Teknik Penerbangan", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Teknologi Hasil Pertanian", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Teknik Industri Pertanian", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Teknologi Industri Pertanian", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Agroteknologi", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Rekayasa Tekstil", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Teknologi Produksi Ternak", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Ilmu dan Teknologi Pangan", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Ilmu Perikanan", "S-1"],
    ["Pemeriksa Desain Industri Ahli Pertama", "S-1 Desain Produk Industri", "S-1"],
    ["Pemeriksa Desain Industri Ahli Pertama", "S-1 Kriya Seni", "S-1"],
    ["Penerjemah Ahli Pertama", "S-1 Bahasa dan Sastra Inggris", "S-1"],
    ["Pranata Komputer Ahli Pertama", "D-IV Rekayasa Perangkat Lunak", "D-IV"],
    ["Pranata Komputer Ahli Pertama", "S-1 Sistem Komputer", "S-1"],
    ["Penata Kelola Informatika Sistem Pemerintahan Berbasis Elektronik (SPBE) Ahli Pertama", "S-1 Informatika", "S-1"],
    ["Penata Kelola Informatika Sistem Pemerintahan Berbasis Elektronik (SPBE) Ahli Pertama", "S-1 Sistem Komputer", "S-1"],
    ["Penelaah Teknis Kebijakan", "S-1 Ekonomi Manajemen", "S-1"],
    ["Penelaah Teknis Kebijakan", "S-1 Ilmu Administrasi Publik", "S-1"],
    ["Penelaah Teknis Kebijakan", "S-1 Komunikasi", "S-1"],
    ["Penelaah Teknis Kebijakan", "S-1 Politik dan Pemerintahan", "S-1"],
    ["Penelaah Teknis Kebijakan", "D-IV Akuntansi Keuangan", "D-IV"],
    ["Pengolah Data dan Informasi", "D-III Teknik Informatika", "D-III"],
    ["Pengolah Data dan Informasi", "D-III Keuangan dan Perbankan", "D-III"],
    ["Pengolah Data dan Informasi", "D-III Komputerisasi Akuntansi", "D-III"],
    ["Pengolah Data dan Informasi", "D-III Sistem Informasi", "D-III"],
    ["Pengolah Data dan Informasi", "D-III Teknik Komputer", "D-III"],
    ["Pengolah Data dan Informasi", "D-III Manajemen", "D-III"],
    ["Pengolah Data dan Informasi", "D-III Ilmu Administrasi Niaga", "D-III"],
  ];
  for (const [jab, prodi, jenj] of mustBeMs) {
    const r = engine.checkProdi(jab, prodi, jenj, RULES);
    assert.equal(r.severity, "MS", `Expected MS for ${jab} / ${prodi}, got ${r.severity}: ${r.title}`);
  }

  // SPBE bugfix: Penelaah Teknis Kebijakan prodi (e.g. S-1 Hukum) must NOT be MS for SPBE
  assert.equal(
    engine.checkProdi(
      "Penata Kelola Informatika Sistem Pemerintahan Berbasis Elektronik (SPBE) Ahli Pertama",
      "S-1 Hukum",
      "S-1",
      RULES
    ).severity,
    "TMS"
  );

  // Pengadministrasi Perkantoran policy note ('Jika hanya melampirkan SKHUN diperbolehkan') must NOT pollute prodi_ms
  const sltaJab = engine.findJabatanRule(RULES, "Pengadministrasi Perkantoran");
  assert.ok(sltaJab);
  assert.deepEqual(sltaJab.prodi_ms, ["SLTA/sederajat"]);

  // 2. Decided Col F (TMS) including 9 Dec 2026 decisions + typo fix (S-1 nologi/S-1 Teknologi -> S-1 Agroteknologi)
  const mustBeKompulirTms = [
    ["Dosen Asisten Ahli", "S-2 Kenotariatan", "S-2"],
    ["Widyaiswara Ahli Pertama", "S-2 Kenotariatan", "S-2"],
    ["Widyaiswara Ahli Pertama", "S-2 Bisnis Administrasi", "S-2"],
    ["Widyaiswara Ahli Pertama", "S-2 Magister Manajemen Perguruan Tinggi", "S-2"],
    ["Widyaiswara Ahli Pertama", "S-2 Psikologi Profesi", "S-2"],
    ["Widyaiswara Ahli Pertama", "S-2 Psikologi Terapan", "S-2"],
    ["Widyaiswara Ahli Pertama", "S-2 Psikologi Sains", "S-2"],
    ["Perancang Peraturan Perundang-undangan Ahli Pertama", "S-1 Hukum Ekonomi Syariah", "S-1"],
    ["Perancang Peraturan Perundang-undangan Ahli Pertama", "S-1 Hukum Tata Negara", "S-1"],
    ["Perancang Peraturan Perundang-undangan Ahli Pertama", "S-1 Hukum Bisnis", "S-1"],
    ["Analis Hukum Ahli Pertama", "S-1 Hukum Keluarga Islam", "S-1"],
    ["Analis Hukum Ahli Pertama", "S-1 Ahwal Syakhshiyah", "S-1"],
    ["Analis Hukum Ahli Pertama", "S-1 Hukum Pidana Islam", "S-1"],
    ["Analis Hukum Ahli Pertama", "S-1 Hukum Administrasi Negara", "S-1"],
    ["Penyuluh Hukum Ahli Pertama", "S-1 Hukum Bisnis", "S-1"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Agroteknologi", "S-1"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Teknik Industri Pertanian", "S-1"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Teknologi Industri Pertanian", "S-1"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Ekonomi Sumberdaya dan Lingkungan", "S-1"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Ekonomi Keuangan dan Perbankan", "S-1"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Farmasi Klinis", "S-1"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Farmasi Klinis dan Komunitas", "S-1"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Manajemen Bisnis", "S-1"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Manajemen Pemasaran", "S-1"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Manajemen Pembangunan", "S-1"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Manajemen Bisnis Syariah", "S-1"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Manajemen Perusahaan", "S-1"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Pendidikan Bahasa Inggris", "S-1"],
    ["Pemeriksa Merek Ahli Pertama", "S-1 Ilmu Falak", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Sains dan Teknologi Farmasi", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Farmasi Klinis", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Farmasi Klinis dan Komunitas", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Elektro Mekanika", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Teknologi Hasil Perairan", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Teknologi Hasil Perikanan", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Budidaya Perairan", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Akuakultur", "S-1"],
    ["Pemeriksa Desain Industri Ahli Pertama", "S-1 Pendidikan Seni Rupa", "S-1"],
    ["Penerjemah Ahli Pertama", "S-1 Bahasa Inggris Vokasi", "S-1"],
    ["Pranata Komputer Ahli Pertama", "S-1 Sistem Informasi Kelautan", "S-1"],
    ["Pranata Komputer Ahli Pertama", "D-IV Sistem Informasi Industri Otomotif", "D-IV"],
    ["Penelaah Teknis Kebijakan", "S-1 Manajemen Bisnis", "S-1"],
    ["Penelaah Teknis Kebijakan", "S-1 Manajemen Pemasaran", "S-1"],
    ["Penelaah Teknis Kebijakan", "S-1 Manajemen Bisnis Syariah", "S-1"],
    ["Penelaah Teknis Kebijakan", "S-1 Ekonomi Syariah", "S-1"],
    ["Pengolah Data dan Informasi", "D-III Administrasi Perpajakan", "D-III"],
    ["Pengolah Data dan Informasi", "D-III Administrasi Logistik", "D-III"],
    ["Pengolah Data dan Informasi", "D-III Akuntansi Perpajakan", "D-III"],
    ["Pengolah Data dan Informasi", "D-III Perpajakan", "D-III"],
    ["Pengolah Data dan Informasi", "D-III Perbankan Syariah", "D-III"],
    ["Pengolah Data dan Informasi", "D-III Manajemen Record dan Arsip", "D-III"],
    ["Pengolah Data dan Informasi", "D-III Manajemen Pemasaran", "D-III"],
  ];
  for (const [jab, prodi, jenj] of mustBeKompulirTms) {
    const r = engine.checkProdi(jab, prodi, jenj, RULES);
    assert.equal(r.severity, "TMS", `Expected TMS for ${jab} / ${prodi}`);
    assert.equal(r.tms_id, "3l");
    assert.equal(r.kompulir_status, "tms", `Expected explicit Col F kompulir_status='tms' for ${jab} / ${prodi}`);
  }

  // 3. Remaining Col E (DIBAHAS) entries as of 9 Dec 2026
  const mustBeDibahas = [
    ["Pemeriksa Paten Ahli Pertama", "D-IV Teknik Tekstil", "D-IV"],
    ["Pemeriksa Paten Ahli Pertama", "D-IV Rekayasa Tekstil", "D-IV"],
    ["Pranata Komputer Ahli Pertama", "D-IV Teknologi Rekayasa Perangkat Lunak", "D-IV"],
  ];
  for (const [jab, prodi, jenj] of mustBeDibahas) {
    const r = engine.checkProdi(jab, prodi, jenj, RULES);
    assert.equal(r.severity, "WARN", `Expected WARN for ${jab} / ${prodi}`);
    assert.equal(r.kompulir_status, "dibahas");
  }

  // 3b. Official 9 Dec 2026 TMS 4d (Akreditasi Prodi mismatch) & 4e (Akreditasi blur/corrupt) sync
  const tpl4d = RULES.tms_templates.find((t) => t.id === "4d");
  const tpl4e = RULES.tms_templates.find((t) => t.id === "4e");
  assert.match(tpl4d?.alasan || "", /PROGRAM STUDI ANTARA AKREDITASI/i);
  assert.match(tpl4e?.alasan || "", /TIDAK TERBACA \/ BURAM \/ FILE CORRUPT/i);
  const auto4d = engine.evaluateTranskripAutoTmsReason({
    transkripData: { ok: true, corrupt: false, findings: [{ severity: "TMS", title: "Prodi Akreditasi Berbeda", tms_id: "4d" }] },
  });
  assert.equal(auto4d.select, true);
  assert.equal(auto4d.tmsId, "4d");
  assert.equal(auto4d.optionText, "Surat Akreditasi Perguruan Tinggi dan atau Program Studi tidak sesuai persyaratan");
  const auto4e = engine.evaluateTranskripAutoTmsReason({
    transkripData: { ok: true, corrupt: false, findings: [{ severity: "TMS", title: "Akreditasi Buram", tms_id: "4e" }] },
  });
  assert.equal(auto4e.select, false, "4e is now blur/corrupt and must NOT auto-select TMS");

  // 4. Safety guards: never strip parens from input on MS, never pollute dibahas with '(cek kembali gelar)', strict Col C<->D pairs
  assert.equal(engine.checkProdi("Analis Hukum Ahli Pertama", "S-1 Hukum (Syariah)", "S-1", RULES).severity, "TMS");
  assert.equal(engine.checkProdi("Widyaiswara Ahli Pertama", "S-2 Gelar", "S-2", RULES).severity, "TMS");
  assert.equal(
    engine.isOfficialMsEquivalentPair("Pemeriksa Paten Ahli Pertama", "Teknologi Hasil Pertanian", "S-1 Teknologi Pertanian", RULES),
    true
  );
  assert.equal(
    engine.isOfficialMsEquivalentPair("Pemeriksa Paten Ahli Pertama", "Teknologi Industri Pertanian", "S-1 Teknologi Pertanian", RULES),
    true
  );
  assert.equal(
    engine.isOfficialMsEquivalentPair("Pemeriksa Paten Ahli Pertama", "Teknologi Industri Pertanian", "S-1 Teknik Pertanian", RULES),
    true
  );
  // Analis KI S-1 Desain Produk is Col D under S-1 Desain Produk Industri (NOT under S-1 Desain Komunikasi Visual!)
  assert.equal(
    engine.isOfficialMsEquivalentPair("Analis Kekayaan Intelektual Ahli Pertama", "Desain Produk", "S-1 Desain Produk Industri", RULES),
    true
  );
  assert.equal(
    engine.isOfficialMsEquivalentPair("Analis Kekayaan Intelektual Ahli Pertama", "Desain Produk", "S-1 Desain Komunikasi Visual", RULES),
    false
  );
  // Unrelated MS prodis on same jabatan must NOT reconcile!
  assert.equal(
    engine.isOfficialMsEquivalentPair("Analis Kekayaan Intelektual Ahli Pertama", "Teknik Mesin", "S-1 Hukum", RULES),
    false
  );
  // Penelaah Teknis Kebijakan only lists S-1 Hukum (not S-1 Ilmu Hukum) -> must NOT reconcile!
  assert.equal(
    engine.isOfficialMsEquivalentPair("Penelaah Teknis Kebijakan", "Ilmu Hukum", "S-1 Hukum", RULES),
    false
  );
});

test("checkProdi normalizes Sarjana/Program Sarjana/Strata/Magister prefixes while rejecting Sarjana Terapan (D-IV) on S-1 jabatan", () => {
  const engine = loadRulesEngine();

  // Real regression case: Universitas Udayana transcript writes "Program Studi : Sarjana Teknik Mesin"
  for (const label of [
    "Sarjana Teknik Mesin",
    "Program Sarjana Teknik Mesin",
    "Program Studi Sarjana Teknik Mesin",
    "Sarjana (S-1) Teknik Mesin",
    "Strata 1 Teknik Mesin",
    "Strata Satu Teknik Mesin",
  ]) {
    const res = engine.checkProdi("Analis Kekayaan Intelektual Ahli Pertama", label, "S-1", RULES);
    assert.equal(res.severity, "MS", `Expected MS for "${label}", got ${res.severity}: ${res.title}`);
    assert.match(res.title, /S-1 Teknik Mesin/i);
  }

  // Sarjana Terapan is D-IV, NEVER S-1 -> must trigger TMS 3m on S-1-only jabatan, and MS where D-IV is allowed
  const sarjanaTerapanS1 = engine.checkProdi(
    "Analis Kekayaan Intelektual Ahli Pertama",
    "Sarjana Terapan Teknik Mesin",
    "S-1",
    RULES
  );
  assert.equal(sarjanaTerapanS1.severity, "TMS");
  assert.equal(sarjanaTerapanS1.tms_id, "3m");
  assert.match(sarjanaTerapanS1.title, /D-IV.*S-1/i);

  const sarjanaTerapanDiv = engine.checkProdi(
    "Penelaah Teknis Kebijakan",
    "Sarjana Terapan Akuntansi Keuangan",
    "D-IV",
    RULES
  );
  assert.equal(sarjanaTerapanDiv.severity, "MS");

  // Kompulir Col F TMS still caught with "Sarjana " prefix
  const tmsWithSarjana = engine.checkProdi(
    "Analis Kekayaan Intelektual Ahli Pertama",
    "Sarjana Pendidikan Vokasional Teknik Mesin",
    "S-1",
    RULES
  );
  assert.equal(tmsWithSarjana.severity, "TMS");
  assert.equal(tmsWithSarjana.tms_id, "3l");
  assert.equal(tmsWithSarjana.kompulir_status, "tms");

  // Magister = S-2 -> TMS 3m on S-1-only jabatan, MS on S-2 Widyaiswara
  const magisterOnS1 = engine.checkProdi("Analis Hukum Ahli Pertama", "Magister Hukum", "S-1", RULES);
  assert.equal(magisterOnS1.severity, "TMS");
  assert.equal(magisterOnS1.tms_id, "3m");
  const magisterOnS2 = engine.checkProdi("Widyaiswara Ahli Pertama", "Magister Hukum", "S-2", RULES);
  assert.equal(magisterOnS2.severity, "MS");

  // inferJenjangFromProdi distinguishes Sarjana Terapan (D-IV) from Sarjana (S-1)
  assert.equal(engine.isS1UmumApplicant({ formasi: "Umum", prodi: "Sarjana Terapan Teknik Mesin" }, RULES).ok, false);
  assert.equal(engine.isS1UmumApplicant({ formasi: "Umum", prodi: "Sarjana Teknik Mesin" }, RULES).ok, true);

  // Official Col C <-> Col D equivalence works when OCR prodi carries "Sarjana " prefix
  assert.equal(
    engine.isOfficialMsEquivalentPair(
      "Analis Kekayaan Intelektual Ahli Pertama",
      "Sarjana Teknik Perancangan dan Konstruksi Mesin",
      "S-1 Teknik Mesin",
      RULES
    ),
    true
  );
  assert.equal(
    engine.isOfficialMsEquivalentPair("Analis Hukum Ahli Pertama", "Sarjana Ilmu Hukum", "S-1 Hukum", RULES),
    true
  );

  // Kompulir Col F Excel typo/campus-note resilience (R27 Widyaiswara MBA & R243 Pengolah Data Konversi/Konvensi)
  for (const [jab, prodi, jenj] of [
    ["Widyaiswara Ahli Pertama", "S-2 Master Business Administration", "S-2"],
    ["Widyaiswara Ahli Pertama", "S-2 Master of Business Administration", "S-2"],
    ["Widyaiswara Ahli Pertama", "S-2 Master Bussiness Administration", "S-2"],
    ["Pengolah Data dan Informasi", "D-III Manajemen Bisnis Konvensi dan Perhelatan", "D-III"],
    ["Pengolah Data dan Informasi", "D-III Manajemen Bisnis Konversi dan Perhelatan", "D-III"],
  ]) {
    const r = engine.checkProdi(jab, prodi, jenj, RULES);
    assert.equal(r.severity, "TMS", `Expected TMS for ${jab} / ${prodi}`);
    assert.equal(r.tms_id, "3l");
    assert.equal(r.kompulir_status, "tms", `Expected kompulir_status='tms' for ${jab} / ${prodi}`);
  }
});

test("1-page S-1 Transkrip with inline accreditation (WARN 4a) stays fail-closed: blocks Auto-Valid and does NOT auto-select TMS 4a dropdown (still selects 3d if B&W)", () => {
  const usiaChecks = engine.checkUsia("1999-10-19", "1999-10-19", "S-1", RULES);
  const prodiCheck = engine.checkProdi("Analis Hukum Ahli Pertama", "S-1 Ilmu Hukum", "S-1", RULES);
  const ipkCheck = engine.checkIpk("3.55", "S-1");
  const ktpRef = { nik: "3273011910990001", nama: "BUDI SANTOSO", tgl_lahir: "1999-10-19" };

  const inlineTrData = {
    ok: true,
    corrupt: false,
    page_count: 1,
    ipk_found: 3.55,
    cross_check: { has_mismatch: false, fields: { nama: { status: "match" }, tgl_lahir: { status: "match" } } },
    checks: {
      transkrip_color: true,
      title_ok: true,
      title_matched: "Transkrip Akademik",
      bottom_stamp: true,
      ipk_found: 3.55,
      ipk_matches_ref: true,
      prodi_matches_ref: true,
      akred_present: false,
      akred_inline_detected: true,
      akred_inline_text: "Status : TERAKREDITASI BAN-PT",
    },
    findings: [
      { severity: "MS", title: "Scan Berwarna Terdeteksi pada Transkrip", tms_id: "" },
      { severity: "WARN", title: "Ada Keterangan Akreditasi di Transkrip — Cek Manual (Bukan Mutlak TMS 4a)", tms_id: "4a" },
    ],
  };

  const autoValid = engine.evaluateS1TranskripAutoValid({
    usiaChecks,
    prodiCheck,
    ipkCheck,
    transkripData: inlineTrData,
    ktpRef,
    sscasnIdentity: { tgl_lahir_ijazah: "1999-10-19" },
  });
  assert.equal(autoValid.allow, false, "Inline accreditation WARN 4a must NEVER auto-validate");

  const autoTms = engine.evaluateTranskripAutoTmsReason({
    usiaChecks,
    prodiCheck,
    ipkCheck,
    transkripData: inlineTrData,
  });
  assert.equal(autoTms.select, false, "Inline accreditation WARN 4a must NEVER auto-select TMS 4a dropdown");

  // When combined with genuine B&W TMS 3d, auto-selects 3d (not 4a)
  const inlineBwData = {
    ...inlineTrData,
    checks: { ...inlineTrData.checks, transkrip_color: false, bottom_stamp: false, grayscale_bottom_stamp: true },
    findings: [
      { severity: "TMS", title: "Transkrip Terdeteksi Scan Hitam-Putih / Fotokopi", tms_id: "3d" },
      { severity: "WARN", title: "Ada Keterangan Akreditasi di Transkrip — Cek Manual (Bukan Mutlak TMS 4a)", tms_id: "4a" },
    ],
  };
  const autoTmsBw = engine.evaluateTranskripAutoTmsReason({
    usiaChecks,
    prodiCheck,
    ipkCheck,
    transkripData: inlineBwData,
  });
  assert.equal(autoTmsBw.select, true);
  assert.equal(autoTmsBw.tmsId, "3d");
});
