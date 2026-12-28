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

  // Pure S-1 position (Analis Hukum): D-IV Hukum must still trigger TMS 3p (jenjang mismatch per 14 Dec XLSX)
  const wrongJenjang = engine.checkProdi("Analis Hukum Ahli Pertama", "D-IV Hukum", "D-IV", RULES);
  assert.equal(wrongJenjang.severity, "TMS");
  assert.equal(wrongJenjang.tms_id, "3p");

  // Analis Hukum + S-1 Hukum Ekonomi Syariah is now officially MS (Col D) per PermenPANRB 19/2026 & 14 Dec KOMPULIR KUALDIK
  const syariahMsRes = engine.checkProdi("Analis Hukum Ahli Pertama", "S-1 Hukum Ekonomi Syariah", "S-1", RULES);
  assert.equal(syariahMsRes.severity, "MS");

  // Analis KI + S-1 Hukum Ekonomi Syariah is officially decided TMS 3n (PermenPANRB 19/2026)
  const kiSyariahTms = engine.checkProdi("Analis Kekayaan Intelektual Ahli Pertama", "S-1 Hukum Ekonomi Syariah", "S-1", RULES);
  assert.equal(kiSyariahTms.severity, "TMS");
  assert.equal(kiSyariahTms.tms_id, "3n");
  assert.equal(kiSyariahTms.kompulir_status, "tms");

  // Penelaah Teknis Kebijakan + S-1 Manajemen Bisnis is Col F (TMS 3m)
  const decidedTms2 = engine.checkProdi("Penelaah Teknis Kebijakan", "S-1 Manajemen Bisnis", "S-1", RULES);
  assert.equal(decidedTms2.severity, "TMS");
  assert.equal(decidedTms2.tms_id, "3m");
  assert.equal(decidedTms2.kompulir_status, "tms");

  // Pranata Komputer + D-IV Teknologi Rekayasa Perangkat Lunak (decided MS as of 18 Dec 2026)
  const trplMs = engine.checkProdi("Pranata Komputer Ahli Pertama", "D-IV Teknologi Rekayasa Perangkat Lunak", "D-IV", RULES);
  assert.equal(trplMs.severity, "MS");

  // Analis Hukum + S-1 Hukum Agama Hindu (moved to MS as of 22 Dec 2026)
  const hinduMs = engine.checkProdi("Analis Hukum Ahli Pertama", "S-1 Hukum Agama Hindu", "S-1", RULES);
  assert.equal(hinduMs.severity, "MS");

  // Analis Kekayaan Intelektual + S-1 Seni karawitan (Col E DIBAHAS as of 22 Dec 2026) stays WARN PERLU KOMPULIR
  const kompulirRes = engine.checkProdi("Analis Kekayaan Intelektual Ahli Pertama", "S-1 Seni karawitan", "S-1", RULES);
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
  kompulir.prodiCheck = { severity: "WARN", title: "PERLU KOMPULIR", tms_id: "3m" };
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
  assert.equal(tmsColF.tms_id, "3m");

  // 4. checkUsia: when KTP is MS (1998-12-01) but Ijazah is TMS (1998-11-20), WARN detail explicitly flags Ijazah age violation
  const usiaConflict = engine.checkUsia("1998-12-01", "1998-11-20", "SLTA", RULES);
  const conflictWarn = usiaConflict.find((u) => u.severity === "WARN");
  assert.ok(conflictWarn);
  assert.match(conflictWarn.detail, /Ijazah.*(?:melewati|melampaui|TMS)/i);
});

test("evaluateTranskripAutoTmsReason for S-1 selects clear TMS (4a, 3k, 3m, 3n, 3p, 3s, 3d) and skips Kompulir/3l/4b WARN", () => {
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

  // S-1 Usia > 35 TMS 3s
  const usia3s = engine.evaluateTranskripAutoTmsReason({
    usiaChecks: [{ severity: "TMS", title: "USIA TMS (Terlalu Tua)", tms_id: "3s" }],
    transkripData: { ok: true, corrupt: false, findings: [] },
  });
  assert.equal(usia3s.select, true);
  assert.equal(usia3s.tmsId, "3s");

  // Kompulir Kualdik WARN + IPK mismatch 3l WARN + Akred expired 4b WARN -> MUST NOT auto-select TMS!
  const warnsOnly = engine.evaluateTranskripAutoTmsReason({
    prodiCheck: { severity: "WARN", title: "PERLU KOMPULIR", tms_id: "3m" },
    ipkCheck: { severity: "MS", title: "IPK MS", tms_id: "" },
    transkripData: {
      ok: true,
      corrupt: false,
      findings: [
        { severity: "WARN", title: "Beda IPK", tms_id: "3l" },
        { severity: "WARN", title: "Masa Berlaku Akreditasi Perlu Dicek", tms_id: "4b" },
      ],
    },
  });
  assert.equal(warnsOnly.select, false);

  // S-1 unstamped (neither bottom_stamp nor TTE) -> auto-selects 3i 'Transkrip Nilai tidak memenuhi persyaratan'
  const s1NoStamp = engine.evaluateTranskripAutoTmsReason({
    prodiCheck: { severity: "MS", title: "Prodi MS", tms_id: "" },
    ipkCheck: { severity: "MS", title: "IPK MS", tms_id: "" },
    transkripData: {
      ok: true,
      corrupt: false,
      checks: { bottom_stamp: false, grayscale_bottom_stamp: false, transkrip_tte: false, legalisir_detected: false },
      findings: [
        { severity: "TMS", title: "Transkrip Terdeteksi Scan Hitam-Putih / Fotokopi", tms_id: "3d" },
        { severity: "WARN", title: "Cap Stempel / TTE pada Halaman Transkrip Tidak Terdeteksi", tms_id: "3i" },
      ],
    },
  });
  assert.equal(s1NoStamp.select, true);
  assert.equal(s1NoStamp.tmsId, "3i");
  assert.equal(s1NoStamp.optionText, "Transkrip Nilai tidak memenuhi persyaratan");

  // S-1 with TTE present must NEVER trigger 3i
  const s1WithTte = engine.evaluateTranskripAutoTmsReason({
    transkripData: {
      ok: true,
      corrupt: false,
      checks: { bottom_stamp: false, transkrip_tte: true },
      findings: [{ severity: "WARN", title: "Cap Stempel / TTE pada Halaman Transkrip Tidak Terdeteksi", tms_id: "3i" }],
    },
  });
  assert.equal(s1WithTte.select, false);

  // Missing Transkrip (only Akreditasi uploaded -> TMS 2o) selects 'Transkrip Nilai tidak terlampir/terunggah',
  // takes priority over secondary defects, blocks 3i promotion, and blocks Auto-Valid fail-closed
  const missingTranskrip2o = engine.evaluateTranskripAutoTmsReason({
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
        { severity: "TMS", title: "Transkrip Nilai Tidak Terlampir (Hanya Bukti Akreditasi)", tms_id: "2o" },
        { severity: "WARN", title: "Masa Berlaku Akreditasi (Prodi) Tidak Terbaca Otomatis", tms_id: "" },
      ],
    },
  });
  assert.equal(missingTranskrip2o.select, true);
  assert.equal(missingTranskrip2o.tmsId, "2o");
  assert.equal(missingTranskrip2o.optionText, "Transkrip Nilai tidak terlampir/terunggah");

  const tpl2o = RULES.tms_templates.find((t) => t.id === "2o");
  assert.match(tpl2o?.alasan || "", /HANYA AKREDITASI/i);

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
      findings: [{ severity: "TMS", title: "Transkrip Nilai Tidak Terlampir (Hanya Bukti Akreditasi)", tms_id: "2o" }],
    },
  });
  assert.equal(missingAutoValid.allow, false);
  assert.match(missingAutoValid.reason, /2o|tidak terlampir/i);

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
  // 1. Decided Col D (MS) including 14 Dec 2026 decisions (PermenPANRB 19/2026 Hukum Islam, S-2 Kenotariatan, S-1 Agribisnis, D-III Manajemen SDM)
  const mustBeMs = [
    ["Dosen Asisten Ahli", "S-2 Kenotariatan", "S-2"],
    ["Widyaiswara Ahli Pertama", "S-2 Kenotariatan", "S-2"],
    ["Perancang Peraturan Perundang-undangan Ahli Pertama", "S-1 Hukum Ekonomi Syariah", "S-1"],
    ["Perancang Peraturan Perundang-undangan Ahli Pertama", "S-1 Muamalah", "S-1"],
    ["Perancang Peraturan Perundang-undangan Ahli Pertama", "S-1 Hukum Tata Negara", "S-1"],
    ["Perancang Peraturan Perundang-undangan Ahli Pertama", "S-1 Siyasah Syariyyah", "S-1"],
    ["Analis Hukum Ahli Pertama", "S-1 Hukum Keluarga Islam", "S-1"],
    ["Analis Hukum Ahli Pertama", "S-1 Ahwal Syakhshiyah", "S-1"],
    ["Analis Hukum Ahli Pertama", "S-1 Hukum Pidana Islam", "S-1"],
    ["Analis Hukum Ahli Pertama", "S-1 Jinayah", "S-1"],
    ["Analis Hukum Ahli Pertama", "S-1 Hukum Administrasi Negara", "S-1"],
    ["Penyuluh Hukum Ahli Pertama", "S-1 Hukum Ekonomi Syariah", "S-1"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Ilmu Ekonomi dan Studi Pembangunan", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Agribisnis", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Ilmu Biomedis", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Ilmu dan Teknologi Kelautan", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Teknik Sipil dan Lingkungan", "S-1"],
    ["Pranata Komputer Ahli Pertama", "D-IV Teknik Komputer dan Jaringan", "D-IV"],
    ["Penelaah Teknis Kebijakan", "S-1 Ilmu Ekonomi dan Studi Pembangunan", "S-1"],
    ["Pengolah Data dan Informasi", "D-III Manajemen SDM", "D-III"],
    ["Pengolah Data dan Informasi", "D-III Ilmu Administrasi Bisnis", "D-III"],
    ["Pengolah Data dan Informasi", "D-III Administrasi Keuangan & Perbankan", "D-III"],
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

  // 2. Decided Col F (TMS) including 14 Dec 2026 decisions (3m general vs 3n PermenPANRB 19/2026 for Analis KI & Pemeriksa Merek)
  const mustBeKompulirTms = [
    ["Widyaiswara Ahli Pertama", "S-2 Bisnis Administrasi", "S-2", "3m"],
    ["Widyaiswara Ahli Pertama", "S-2 Magister Manajemen Perguruan Tinggi", "S-2", "3m"],
    ["Widyaiswara Ahli Pertama", "S-2 Psikologi Profesi", "S-2", "3m"],
    ["Widyaiswara Ahli Pertama", "S-2 Psikologi Terapan", "S-2", "3m"],
    ["Widyaiswara Ahli Pertama", "S-2 Psikologi Sains", "S-2", "3m"],
    ["Perancang Peraturan Perundang-undangan Ahli Pertama", "S-1 Hukum Bisnis", "S-1", "3m"],
    ["Perancang Peraturan Perundang-undangan Ahli Pertama", "S-1 Ilmu Falak", "S-1", "3m"],
    ["Perancang Peraturan Perundang-undangan Ahli Pertama", "S-1 Perbandingan Mahzab", "S-1", "3m"],
    ["Analis Hukum Ahli Pertama", "S-1 Hukum Bisnis", "S-1", "3m"],
    ["Analis Hukum Ahli Pertama", "S-1 Ilmu Falak", "S-1", "3m"],
    ["Analis Hukum Ahli Pertama", "S-1 Perbandingan Mahzab", "S-1", "3m"],
    ["Penyuluh Hukum Ahli Pertama", "S-1 Hukum Bisnis", "S-1", "3m"],
    ["Penyuluh Hukum Ahli Pertama", "S-1 Ilmu Falak", "S-1", "3m"],
    ["Penyuluh Hukum Ahli Pertama", "S-1 Perbandingan Mahzab", "S-1", "3m"],
    ["Penyuluh Hukum Ahli Pertama", "S-1 Hukum Acara Peradilan dan Kekeluargaan", "S-1", "3m"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Hukum Keluarga Islam", "S-1", "3n"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Hukum Ekonomi Syariah", "S-1", "3n"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Hukum Administrasi Negara", "S-1", "3n"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Agroteknologi", "S-1", "3m"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Teknik Industri Pertanian", "S-1", "3m"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Teknologi Industri Pertanian", "S-1", "3m"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Ekonomi Sumberdaya dan Lingkungan", "S-1", "3m"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Ekonomi Keuangan dan Perbankan", "S-1", "3m"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Farmasi Klinis", "S-1", "3m"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Farmasi Klinis dan Komunitas", "S-1", "3m"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Manajemen Bisnis", "S-1", "3m"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Manajemen Pemasaran", "S-1", "3m"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Manajemen Pembangunan", "S-1", "3m"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Manajemen Bisnis Syariah", "S-1", "3m"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Manajemen Perusahaan", "S-1", "3m"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Pendidikan Bahasa Inggris", "S-1", "3m"],
    ["Pemeriksa Merek Ahli Pertama", "S-1 Ilmu Falak", "S-1", "3n"],
    ["Pemeriksa Merek Ahli Pertama", "S-1 Hukum Pidana Islam", "S-1", "3n"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Rekayasa Hayati", "S-1", "3m"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Sains dan Teknologi Farmasi", "S-1", "3m"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Farmasi Klinis", "S-1", "3m"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Farmasi Klinis dan Komunitas", "S-1", "3m"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Elektro Mekanika", "S-1", "3m"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Teknologi Hasil Perairan", "S-1", "3m"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Teknologi Hasil Perikanan", "S-1", "3m"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Budidaya Perairan", "S-1", "3m"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Akuakultur", "S-1", "3m"],
    ["Pemeriksa Desain Industri Ahli Pertama", "S-1 Pendidikan Seni Rupa", "S-1", "3m"],
    ["Penerjemah Ahli Pertama", "S-1 Bahasa Inggris Vokasi", "S-1", "3m"],
    ["Pranata Komputer Ahli Pertama", "S-1 Sistem Informasi Kelautan", "S-1", "3m"],
    ["Pranata Komputer Ahli Pertama", "D-IV Sistem Informasi Industri Otomotif", "D-IV", "3m"],
    ["Penelaah Teknis Kebijakan", "S-1 Manajemen Bisnis", "S-1", "3m"],
    ["Penelaah Teknis Kebijakan", "S-1 Manajemen Pemasaran", "S-1", "3m"],
    ["Penelaah Teknis Kebijakan", "S-1 Manajemen Bisnis Syariah", "S-1", "3m"],
    ["Penelaah Teknis Kebijakan", "S-1 Ekonomi Syariah", "S-1", "3m"],
    ["Pengolah Data dan Informasi", "D-III Administrasi Perpajakan", "D-III", "3m"],
    ["Pengolah Data dan Informasi", "D-III Administrasi Logistik", "D-III", "3m"],
    ["Pengolah Data dan Informasi", "D-III Akuntansi Perpajakan", "D-III", "3m"],
    ["Pengolah Data dan Informasi", "D-III Perpajakan", "D-III", "3m"],
    ["Pengolah Data dan Informasi", "D-III Perbankan Syariah", "D-III", "3m"],
    ["Pengolah Data dan Informasi", "D-III Manajemen Record dan Arsip", "D-III", "3m"],
    ["Pengolah Data dan Informasi", "D-III Manajemen Pemasaran", "D-III", "3m"],
  ];
  for (const [jab, prodi, jenj, expectedTmsId] of mustBeKompulirTms) {
    const r = engine.checkProdi(jab, prodi, jenj, RULES);
    assert.equal(r.severity, "TMS", `Expected TMS for ${jab} / ${prodi}`);
    assert.equal(r.tms_id, expectedTmsId, `Expected ${expectedTmsId} for ${jab} / ${prodi}, got ${r.tms_id}`);
    assert.equal(r.kompulir_status, "tms", `Expected explicit Col F kompulir_status='tms' for ${jab} / ${prodi}`);
  }

  // 3. Remaining Col E (DIBAHAS) entries as of 22 Dec 2026 (Hukum Agama Hindu moved to MS on 3 Hukum jabatan)
  const mustBeDibahas = [
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Seni karawitan", "S-1"],
  ];
  for (const [jab, prodi, jenj] of mustBeDibahas) {
    const r = engine.checkProdi(jab, prodi, jenj, RULES);
    assert.equal(r.severity, "WARN", `Expected WARN for ${jab} / ${prodi}`);
    assert.equal(r.kompulir_status, "dibahas");
  }
  for (const [jab, prodi, jenj] of [
    ["Perancang Peraturan Perundang-undangan Ahli Pertama", "S-1 Hukum Agama Hindu", "S-1"],
    ["Analis Hukum Ahli Pertama", "S-1 Hukum Agama Hindu", "S-1"],
    ["Penyuluh Hukum Ahli Pertama", "S-1 Hukum Agama Hindu", "S-1"],
    ["Perancang Peraturan Perundang-undangan Ahli Pertama", "S-1 Hukum Adat", "S-1"],
    ["Analis Hukum Ahli Pertama", "S-1 Hukum Adat", "S-1"],
    ["Penyuluh Hukum Ahli Pertama", "S-1 Hukum Adat", "S-1"],
  ]) {
    assert.equal(engine.checkProdi(jab, prodi, jenj, RULES).severity, "MS", `Expected MS for ${jab} / ${prodi}`);
  }
  for (const [jab, prodi, jenj] of [
    ["Pemeriksa Paten Ahli Pertama", "D-IV Teknik Tekstil", "D-IV"],
    ["Pemeriksa Paten Ahli Pertama", "D-IV Rekayasa Tekstil", "D-IV"],
  ]) {
    const r = engine.checkProdi(jab, prodi, jenj, RULES);
    assert.equal(r.severity, "TMS", `Expected TMS for ${jab} / ${prodi}`);
    assert.equal(r.tms_id, "3m");
    assert.equal(r.kompulir_status, "tms");
  }
  assert.equal(
    engine.checkProdi("Pranata Komputer Ahli Pertama", "D-IV Teknologi Rekayasa Perangkat Lunak", "D-IV", RULES).severity,
    "MS"
  );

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

  // Sarjana Terapan is D-IV, NEVER S-1 -> must trigger TMS 3p on S-1-only jabatan, and MS where D-IV is allowed
  const sarjanaTerapanS1 = engine.checkProdi(
    "Analis Kekayaan Intelektual Ahli Pertama",
    "Sarjana Terapan Teknik Mesin",
    "S-1",
    RULES
  );
  assert.equal(sarjanaTerapanS1.severity, "TMS");
  assert.equal(sarjanaTerapanS1.tms_id, "3p");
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
  assert.equal(tmsWithSarjana.tms_id, "3m");
  assert.equal(tmsWithSarjana.kompulir_status, "tms");

  // Magister = S-2 -> TMS 3p on S-1-only jabatan, MS on S-2 Widyaiswara
  const magisterOnS1 = engine.checkProdi("Analis Hukum Ahli Pertama", "Magister Hukum", "S-1", RULES);
  assert.equal(magisterOnS1.severity, "TMS");
  assert.equal(magisterOnS1.tms_id, "3p");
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
    assert.equal(r.tms_id, "3m");
    assert.equal(r.kompulir_status, "tms", `Expected kompulir_status='tms' for ${jab} / ${prodi}`);
  }
});

test("1-page S-1 Transkrip inline accreditation: strong inline MS allows Auto-Valid (no 4a); weak clue blocks Auto-Valid without 4a; B&W still selects 3d", () => {
  const usiaChecks = engine.checkUsia("1999-10-19", "1999-10-19", "S-1", RULES);
  const prodiCheck = engine.checkProdi("Analis Hukum Ahli Pertama", "S-1 Ilmu Hukum", "S-1", RULES);
  const prodiOcrCheck = engine.checkProdi("Analis Hukum Ahli Pertama", "Ilmu Hukum", "S-1", RULES);
  const ipkCheck = engine.checkIpk("3.55", "S-1");
  const ktpRef = { nik: "3273011910990001", nama: "BUDI SANTOSO", tgl_lahir: "1999-10-19" };

  // 1. Strong inline "Status : TERAKREDITASI BAN-PT" (akred_inline_ms: true) -> Auto-Valid ALLOWED, never selects TMS 4a!
  const inline1pTrData = {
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
      prodi_found: "Ilmu Hukum",
      prodi_matches_ref: true,
      akred_present: false,
      akred_inline_detected: true,
      akred_inline_ms: true,
      akred_inline_text: "Status : TERAKREDITASI BAN-PT",
    },
    findings: [
      { severity: "MS", title: "Scan Berwarna Terdeteksi pada Transkrip", tms_id: "" },
      { severity: "MS", title: "Keterangan Akreditasi Inline Terbaca di Transkrip (MS Akreditasi)", tms_id: "" },
    ],
  };

  const inlineAutoValid = engine.evaluateS1TranskripAutoValid({
    usiaChecks,
    prodiCheck,
    prodiOcrCheck,
    ipkCheck,
    transkripData: inline1pTrData,
    ktpRef,
    sscasnIdentity: { tgl_lahir_ijazah: "1999-10-19" },
  });
  assert.equal(inlineAutoValid.allow, true, "Strong inline accreditation MS MUST allow Auto-Valid");
  assert.match(inlineAutoValid.reason, /Akreditasi Inline/i);

  const inlineAutoTms = engine.evaluateTranskripAutoTmsReason({
    usiaChecks,
    prodiCheck,
    ipkCheck,
    transkripData: inline1pTrData,
  });
  assert.equal(inlineAutoTms.select, false, "1-page strong inline accreditation MS must NOT auto-select TMS 4a");

  // 2. Weak inline clue (akred_inline_ms: false, WARN 4a) -> Auto-Valid BLOCKED, no 4a dropdown
  const weakInlineWarn = {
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
      akred_inline_ms: false,
      akred_inline_text: "Cek keaslian pada laman PDDIKTI",
    },
    findings: [
      { severity: "MS", title: "Scan Berwarna Terdeteksi pada Transkrip", tms_id: "" },
      { severity: "WARN", title: "Ada Keterangan Akreditasi di Transkrip — Cek Manual (Bukan Mutlak TMS 4a)", tms_id: "4a" },
    ],
  };

  assert.equal(
    engine.evaluateS1TranskripAutoValid({
      usiaChecks,
      prodiCheck,
      ipkCheck,
      transkripData: weakInlineWarn,
      ktpRef,
      sscasnIdentity: { tgl_lahir_ijazah: "1999-10-19" },
    }).allow,
    false
  );
  assert.equal(
    engine.evaluateTranskripAutoTmsReason({
      usiaChecks,
      prodiCheck,
      ipkCheck,
      transkripData: weakInlineWarn,
    }).select,
    false
  );

  // When combined with genuine B&W TMS 3d, auto-selects 3d
  const inlineBwData = {
    ...inline1pTrData,
    checks: { ...inline1pTrData.checks, transkrip_color: false, bottom_stamp: false, grayscale_bottom_stamp: true },
    findings: [
      { severity: "TMS", title: "Transkrip Terdeteksi Scan Hitam-Putih / Fotokopi", tms_id: "3d" },
      { severity: "MS", title: "Keterangan Akreditasi Inline Terbaca di Transkrip (MS Akreditasi)", tms_id: "" },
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

test("evaluateS1TranskripAutoValid blocks akred_grad_exact === false, akred_multi_row_ambiguous, non_s1_jenjang_found, and blurry/sparse 2p inline", () => {
  // 1. Explicit akred_grad_exact === false (year-only fallback) blocks SS accreditation
  const yearOnly = makeCleanS1Inputs();
  yearOnly.transkripData.checks.akred_grad_exact = false;
  yearOnly.transkripData.checks.akred_grad_used = "2023";
  const yearOnlyRes = engine.evaluateS1TranskripAutoValid(yearOnly);
  assert.equal(yearOnlyRes.allow, false);
  assert.match(yearOnlyRes.reason, /tanggal|kelulusan|eksak/i);

  // Explicit akred_grad_exact === true still passes
  const exactGrad = makeCleanS1Inputs();
  exactGrad.transkripData.checks.akred_grad_exact = true;
  assert.equal(engine.evaluateS1TranskripAutoValid(exactGrad).allow, true);

  // 2. Multi-row Bianglala ambiguous blocks Auto-Valid
  const ambig = makeCleanS1Inputs();
  ambig.transkripData.checks.akred_multi_row_ambiguous = true;
  const ambigRes = engine.evaluateS1TranskripAutoValid(ambig);
  assert.equal(ambigRes.allow, false);
  assert.match(ambigRes.reason, /multi-baris|program studi|ambig/i);

  // 3. Disguised non-S1 jenjang on Transkrip blocks Auto-Valid
  const nonS1 = makeCleanS1Inputs();
  nonS1.transkripData.checks.non_s1_jenjang_found = "D-IV";
  const nonS1Res = engine.evaluateS1TranskripAutoValid(nonS1);
  assert.equal(nonS1Res.allow, false);
  assert.match(nonS1Res.reason, /D-IV|non-S-?1|jenjang/i);

  // 4. 2-page PDF with strong inline MS: clean page 2 PASSES, sparse/blurry page 2 BLOCKS
  const make2PageInline = (overrides = {}) => {
    const inp = makeCleanS1Inputs();
    inp.transkripData.page_count = 2;
    inp.transkripData.checks = {
      ...inp.transkripData.checks,
      akred_present: false,
      akred_pt_ok: false,
      akred_prodi_ok: false,
      akred_source_ok: false,
      akred_validity: "unverified",
      akred_inline_ms: true,
      akred_inline_detected: true,
      any_page_blurry: false,
      has_sparse_extra_page: false,
      ...overrides,
    };
    inp.transkripData.findings = [
      { severity: "MS", title: "Scan Berwarna Terdeteksi pada Transkrip", tms_id: "" },
    ];
    return inp;
  };
  assert.equal(engine.evaluateS1TranskripAutoValid(make2PageInline()).allow, true);
  assert.equal(engine.evaluateS1TranskripAutoValid(make2PageInline({ has_sparse_extra_page: true })).allow, false);
  assert.equal(engine.evaluateS1TranskripAutoValid(make2PageInline({ any_page_blurry: true })).allow, false);
});

test("evaluateS1BiodataStrictMsPrecheck validates 0ms SSCASN strict MS readiness and blocks gaps/Kompulir/TMS", () => {
  assert.equal(typeof engine.evaluateS1BiodataStrictMsPrecheck, "function");

  const msUsia = engine.checkUsia("1999-10-19", "1999-10-19", "S-1", RULES);
  const msProdi = engine.checkProdi("Analis Hukum Ahli Pertama", "S-1 Ilmu Hukum", "S-1", RULES);
  const msIpk = engine.checkIpk("3.52", "S-1");

  const clean = engine.evaluateS1BiodataStrictMsPrecheck({
    usiaChecks: msUsia,
    prodiCheck: msProdi,
    ipkCheck: msIpk,
    tglKtp: "1999-10-19",
    tglIjazah: "1999-10-19",
    jabatan: "Analis Hukum Ahli Pertama",
    prodi: "S-1 Ilmu Hukum",
    ipk: "3.52",
  });
  assert.equal(clean.ok, true);

  // Comma decimal IPK also works
  assert.equal(
    engine.evaluateS1BiodataStrictMsPrecheck({
      usiaChecks: msUsia,
      prodiCheck: msProdi,
      ipkCheck: engine.checkIpk("2,75", "S-1"),
      tglKtp: "1999-10-19",
      tglIjazah: "1999-10-19",
      jabatan: "Analis Hukum Ahli Pertama",
      prodi: "S-1 Ilmu Hukum",
      ipk: "2,75",
    }).ok,
    true
  );

  // Rejects empty jabatan / prodi / ipk
  assert.equal(
    engine.evaluateS1BiodataStrictMsPrecheck({
      usiaChecks: msUsia,
      prodiCheck: msProdi,
      ipkCheck: msIpk,
      tglKtp: "1999-10-19",
      tglIjazah: "1999-10-19",
      jabatan: "",
      prodi: "S-1 Ilmu Hukum",
      ipk: "3.52",
    }).ok,
    false
  );
  assert.equal(
    engine.evaluateS1BiodataStrictMsPrecheck({
      usiaChecks: msUsia,
      prodiCheck: msProdi,
      ipkCheck: msIpk,
      tglKtp: "1999-10-19",
      tglIjazah: "1999-10-19",
      jabatan: "Analis Hukum Ahli Pertama",
      prodi: "   ",
      ipk: "3.52",
    }).ok,
    false
  );
  assert.equal(
    engine.evaluateS1BiodataStrictMsPrecheck({
      usiaChecks: msUsia,
      prodiCheck: msProdi,
      ipkCheck: msIpk,
      tglKtp: "1999-10-19",
      tglIjazah: "1999-10-19",
      jabatan: "Analis Hukum Ahli Pertama",
      prodi: "S-1 Ilmu Hukum",
      ipk: "",
    }).ok,
    false
  );

  // Rejects Kompulir WARN prodi & Prodi TMS
  const kompulirProdi = engine.checkProdi("Analis Kekayaan Intelektual Ahli Pertama", "S-1 Seni karawitan", "S-1", RULES);
  assert.equal(kompulirProdi.severity, "WARN");
  assert.equal(kompulirProdi.kompulir_status, "dibahas");
  assert.equal(
    engine.evaluateS1BiodataStrictMsPrecheck({
      usiaChecks: msUsia,
      prodiCheck: kompulirProdi,
      ipkCheck: msIpk,
      tglKtp: "1999-10-19",
      tglIjazah: "1999-10-19",
      jabatan: "Analis Kekayaan Intelektual Ahli Pertama",
      prodi: "S-1 Seni karawitan",
      ipk: "3.52",
    }).ok,
    false
  );

  // Rejects Usia TMS & KTP/Ijazah DOB conflict
  const tmsUsia = engine.checkUsia("1985-01-01", "1985-01-01", "S-1", RULES);
  assert.equal(
    engine.evaluateS1BiodataStrictMsPrecheck({
      usiaChecks: tmsUsia,
      prodiCheck: msProdi,
      ipkCheck: msIpk,
      tglKtp: "1985-01-01",
      tglIjazah: "1985-01-01",
      jabatan: "Analis Hukum Ahli Pertama",
      prodi: "S-1 Ilmu Hukum",
      ipk: "3.52",
    }).ok,
    false
  );
  const conflictUsia = engine.checkUsia("1999-10-19", "1999-10-20", "S-1", RULES);
  assert.equal(
    engine.evaluateS1BiodataStrictMsPrecheck({
      usiaChecks: conflictUsia,
      prodiCheck: msProdi,
      ipkCheck: msIpk,
      tglKtp: "1999-10-19",
      tglIjazah: "1999-10-20",
      jabatan: "Analis Hukum Ahli Pertama",
      prodi: "S-1 Ilmu Hukum",
      ipk: "3.52",
    }).ok,
    false
  );
  // Explicit tglKtp !== tglIjazah rejected even if usiaChecks mocked MS
  assert.equal(
    engine.evaluateS1BiodataStrictMsPrecheck({
      usiaChecks: msUsia,
      prodiCheck: msProdi,
      ipkCheck: msIpk,
      tglKtp: "1999-10-19",
      tglIjazah: "1999-10-20",
      jabatan: "Analis Hukum Ahli Pertama",
      prodi: "S-1 Ilmu Hukum",
      ipk: "3.52",
    }).ok,
    false
  );

  // Rejects IPK < 2.75
  assert.equal(
    engine.evaluateS1BiodataStrictMsPrecheck({
      usiaChecks: msUsia,
      prodiCheck: msProdi,
      ipkCheck: engine.checkIpk("2.74", "S-1"),
      tglKtp: "1999-10-19",
      tglIjazah: "1999-10-19",
      jabatan: "Analis Hukum Ahli Pertama",
      prodi: "S-1 Ilmu Hukum",
      ipk: "2.74",
    }).ok,
    false
  );
});

function makeStrictMsTranskripInputs() {
  const base = makeCleanS1Inputs();
  base.prodiOcrCheck = { severity: "MS", title: 'Prodi MS — Cocok dengan "S-1 Ilmu Hukum"', tms_id: "" };
  base.transkripData.page_count = 2;
  base.transkripData.checks = {
    ...base.transkripData.checks,
    grad_date_found: "2023-07-15",
    akred_grad_used: "2023-07-15",
    akred_grad_exact: true,
    akred_multi_row_ambiguous: false,
    non_s1_jenjang_found: "",
    any_page_blurry: false,
    has_sparse_extra_page: false,
    akred_pt_checked: true,
    akred_pt_matches_ref: true,
    akred_prodi_checked: true,
    akred_prodi_matches_ref: true,
    akred_ranges: [["2020-01-01", "2025-01-01"]],
    akred_validity: "valid",
  };
  return {
    ...base,
    tglLulusRef: "2023-08-01",
    tahunLulusRef: "2023",
    perguruanTinggiRef: "Universitas Padjadjaran",
    strictProdiIpk: true,
  };
}

test("evaluateS1StrictMsTranskrip passes on clean SS Akreditasi AND strong inline accreditation, while closing every loophole", () => {
  assert.equal(typeof engine.evaluateS1StrictMsTranskrip, "function");

  // 1. Clean 2-page SS Akreditasi (valid & jeda)
  assert.equal(engine.evaluateS1StrictMsTranskrip(makeStrictMsTranskripInputs()).ok, true);
  const jedaInp = makeStrictMsTranskripInputs();
  jedaInp.transkripData.checks.akred_validity = "jeda";
  assert.equal(engine.evaluateS1StrictMsTranskrip(jedaInp).ok, true);

  // Valid SSCASN graduation consistency: Yudisium 2023-07-15 vs Ijazah 2023-06-01 (44 days earlier <= 60) -> PASS
  const within60 = makeStrictMsTranskripInputs();
  within60.tglLulusRef = "2023-06-01";
  assert.equal(engine.evaluateS1StrictMsTranskrip(within60).ok, true);

  // 2. 1-page strong inline accreditation (akred_inline_ms: true) MUST PASS (both strictProdiIpk true & false)!
  const inlineMs = makeStrictMsTranskripInputs();
  inlineMs.transkripData.page_count = 1;
  inlineMs.transkripData.checks = {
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
    non_s1_jenjang_found: "",
    any_page_blurry: false,
    has_sparse_extra_page: false,
    akred_present: false,
    akred_inline_ms: true,
    akred_inline_detected: true,
  };
  inlineMs.transkripData.findings = [
    { severity: "MS", title: "Scan Berwarna Terdeteksi pada Transkrip", tms_id: "" },
    { severity: "MS", title: "Keterangan Akreditasi Inline Terbaca di Transkrip (MS Akreditasi)", tms_id: "" },
  ];
  assert.equal(engine.evaluateS1StrictMsTranskrip(inlineMs).ok, true);
  const inlineRelaxed = { ...inlineMs, strictProdiIpk: false };
  assert.equal(engine.evaluateS1StrictMsTranskrip(inlineRelaxed).ok, true);

  // 2b. 1-page PTN without SS & without inline (akred_ptn_ms: true) MUST PASS Auto-Valid & Strict MS Hunt!
  const ptnMs = makeStrictMsTranskripInputs();
  ptnMs.transkripData.page_count = 1;
  ptnMs.transkripData.checks = {
    ...inlineMs.transkripData.checks,
    akred_inline_ms: false,
    akred_inline_detected: false,
    pt_status: "ptn",
    pt_matched_name: "Universitas Gadjah Mada",
    pt_category: "PTN",
    akred_ptn_ms: true,
    akred_lookup_ms: false,
  };
  ptnMs.transkripData.findings = [
    { severity: "MS", title: "Scan Berwarna Terdeteksi pada Transkrip", tms_id: "" },
    { severity: "MS", title: "Perguruan Tinggi Negeri (PTN: Universitas Gadjah Mada) — MS Akreditasi", tms_id: "" },
  ];
  const ptnStrict = engine.evaluateS1StrictMsTranskrip(ptnMs);
  assert.equal(ptnStrict.ok, true, ptnStrict.reason);
  assert.match(ptnStrict.reason, /Akreditasi PTN/i);

  // 2c. 1-page PTS without SS verified online via BAN-PT/LAM (akred_lookup_ms: true) MUST PASS!
  const ptsLookupMs = makeStrictMsTranskripInputs();
  ptsLookupMs.transkripData.page_count = 1;
  ptsLookupMs.transkripData.checks = {
    ...inlineMs.transkripData.checks,
    akred_inline_ms: false,
    akred_inline_detected: false,
    pt_status: "pts",
    akred_ptn_ms: false,
    akred_lookup_used: true,
    akred_lookup_status: "verified_ms",
    akred_lookup_ms: true,
    akred_lookup_source: "BAN-PT Bianglala (PT & Prodi/LAM)",
  };
  ptsLookupMs.transkripData.findings = [
    { severity: "MS", title: "Scan Berwarna Terdeteksi pada Transkrip", tms_id: "" },
    { severity: "MS", title: "Akreditasi PTS Terverifikasi Online — BAN-PT Bianglala (PT & Prodi/LAM) (MS)", tms_id: "" },
  ];
  const ptsLookupRes = engine.evaluateS1StrictMsTranskrip(ptsLookupMs);
  assert.equal(ptsLookupRes.ok, true, ptsLookupRes.reason);
  assert.match(ptsLookupRes.reason, /BAN-PT/i);

  // 2d. 1-page PTS without SS where lookup needs manual check MUST BLOCK Auto-Valid & Strict MS Hunt!
  const ptsManual = makeStrictMsTranskripInputs();
  ptsManual.transkripData.page_count = 1;
  ptsManual.transkripData.checks = {
    ...ptsLookupMs.transkripData.checks,
    akred_lookup_status: "manual_check",
    akred_lookup_ms: false,
  };
  ptsManual.transkripData.findings = [
    { severity: "MS", title: "Scan Berwarna Terdeteksi pada Transkrip", tms_id: "" },
    { severity: "WARN", title: "PTS Tanpa SS Akreditasi — Cek Manual di BAN-PT / LAM", tms_id: "4a" },
  ];
  assert.equal(engine.evaluateS1StrictMsTranskrip(ptsManual).ok, false);

  // 2e. Attached SS with same_year validity overridden by online BAN-PT/LAM verified_ms MUST PASS
  // (as long as attached SS does not explicitly mismatch PT/Prodi ref and findings have no WARN/TMS)
  const sameYearOnlineMs = makeStrictMsTranskripInputs();
  sameYearOnlineMs.transkripData.checks.akred_present = true;
  sameYearOnlineMs.transkripData.checks.akred_validity = "same_year";
  sameYearOnlineMs.transkripData.checks.akred_lookup_used = true;
  sameYearOnlineMs.transkripData.checks.akred_lookup_status = "verified_ms";
  sameYearOnlineMs.transkripData.checks.akred_lookup_ms = true;
  sameYearOnlineMs.transkripData.checks.akred_lookup_source = "BAN-PT Bianglala (Prodi/LAM)";
  sameYearOnlineMs.transkripData.findings = [
    { severity: "MS", title: "Scan Berwarna Terdeteksi pada Transkrip", tms_id: "" },
    { severity: "MS", title: "Akreditasi Valid via Cek Online — BAN-PT Bianglala (Prodi/LAM) (2026-08-24)", tms_id: "" },
  ];
  const sameYearOnlineRes = engine.evaluateS1StrictMsTranskrip(sameYearOnlineMs);
  assert.equal(sameYearOnlineRes.ok, true, sameYearOnlineRes.reason);
  assert.match(sameYearOnlineRes.reason, /BAN-PT/i);

  // Explicit PT mismatch MUST still block even when akred_lookup_ms is true
  const sameYearWrongPt = structuredClone(sameYearOnlineMs);
  sameYearWrongPt.transkripData.checks.akred_pt_matches_ref = false;
  assert.equal(engine.evaluateS1StrictMsTranskrip(sameYearWrongPt).ok, false);

  // 3. Reject every loophole!
  // a) OCR didn't read Prodi / prodi_matches_ref: null
  const noProdiFound = makeStrictMsTranskripInputs();
  noProdiFound.transkripData.checks.prodi_found = "";
  noProdiFound.transkripData.checks.prodi_matches_ref = null;
  assert.equal(engine.evaluateS1StrictMsTranskrip(noProdiFound).ok, false);

  // b) OCR didn't match IPK (ipk_matches_ref: null)
  const noIpkMatch = makeStrictMsTranskripInputs();
  noIpkMatch.transkripData.checks.ipk_matches_ref = null;
  assert.equal(engine.evaluateS1StrictMsTranskrip(noIpkMatch).ok, false);

  // c) Exact graduation date fallback to SSCASN Tanggal Ijazah when OCR grad_date_found is empty
  const fallbackGradDate = makeStrictMsTranskripInputs();
  fallbackGradDate.transkripData.checks.grad_date_found = "";
  fallbackGradDate.transkripData.checks.akred_grad_exact = true;
  fallbackGradDate.tglLulusRef = "2023-07-20";
  assert.equal(engine.evaluateS1StrictMsTranskrip(fallbackGradDate).ok, true);

  // c2) Reject when BOTH OCR grad_date_found and SSCASN exact date are missing, or akred_grad_exact is false
  const noGradDateAtAll = makeStrictMsTranskripInputs();
  noGradDateAtAll.transkripData.checks.grad_date_found = "";
  noGradDateAtAll.transkripData.checks.akred_grad_used = "";
  noGradDateAtAll.tglLulusRef = "";
  assert.equal(engine.evaluateS1StrictMsTranskrip(noGradDateAtAll).ok, false);

  const nonExactGradDate = makeStrictMsTranskripInputs();
  nonExactGradDate.transkripData.checks.grad_date_found = "";
  nonExactGradDate.transkripData.checks.akred_grad_exact = false;
  assert.equal(engine.evaluateS1StrictMsTranskrip(nonExactGradDate).ok, false);

  // d) Empty akred_ranges when akred_present: true
  const noRanges = makeStrictMsTranskripInputs();
  noRanges.transkripData.checks.akred_ranges = [];
  assert.equal(engine.evaluateS1StrictMsTranskrip(noRanges).ok, false);

  // e) Year discrepancy > 1 between grad_date_found and tahunLulusRef
  const yearMismatch = makeStrictMsTranskripInputs();
  yearMismatch.transkripData.checks.grad_date_found = "2020-05-01";
  yearMismatch.tahunLulusRef = "2023";
  assert.equal(engine.evaluateS1StrictMsTranskrip(yearMismatch).ok, false);

  // f) SSCASN tglLulusRef > 60 days earlier than OCR Yudisium grad_date_found
  const ijazahTooEarly = makeStrictMsTranskripInputs();
  ijazahTooEarly.tglLulusRef = "2023-01-01";
  ijazahTooEarly.transkripData.checks.grad_date_found = "2023-08-15";
  assert.equal(engine.evaluateS1StrictMsTranskrip(ijazahTooEarly).ok, false);

  // g) Empty perguruanTinggiRef or akred_pt_checked: false when akred_present: true
  const noPtRef = makeStrictMsTranskripInputs();
  noPtRef.perguruanTinggiRef = "";
  assert.equal(engine.evaluateS1StrictMsTranskrip(noPtRef).ok, false);

  const ptUnchecked = makeStrictMsTranskripInputs();
  ptUnchecked.transkripData.checks.akred_pt_checked = false;
  assert.equal(engine.evaluateS1StrictMsTranskrip(ptUnchecked).ok, false);

  // h) akred_multi_row_ambiguous: true
  const multiRowAmbig = makeStrictMsTranskripInputs();
  multiRowAmbig.transkripData.checks.akred_multi_row_ambiguous = true;
  assert.equal(engine.evaluateS1StrictMsTranskrip(multiRowAmbig).ok, false);

  // i) non_s1_jenjang_found: "D-III"
  const nonS1D3 = makeStrictMsTranskripInputs();
  nonS1D3.transkripData.checks.non_s1_jenjang_found = "D-III";
  assert.equal(engine.evaluateS1StrictMsTranskrip(nonS1D3).ok, false);

  // j) Transkrip nama status "unreadable" even when tgl_lahir is "match" (AND identity rule)
  const namaUnreadable = makeStrictMsTranskripInputs();
  namaUnreadable.transkripData.cross_check.fields.nama.status = "unreadable";
  namaUnreadable.transkripData.cross_check.fields.tgl_lahir.status = "match";
  assert.equal(engine.evaluateS1StrictMsTranskrip(namaUnreadable).ok, false);

  // k) Weak inline clue (akred_inline_ms: false, akred_inline_detected: true)
  const weakInline = makeStrictMsTranskripInputs();
  weakInline.transkripData.page_count = 1;
  weakInline.transkripData.checks = {
    ...weakInline.transkripData.checks,
    akred_present: false,
    akred_inline_ms: false,
    akred_inline_detected: true,
  };
  weakInline.transkripData.findings = [
    { severity: "WARN", title: "Ada Keterangan Akreditasi di Transkrip — Cek Manual", tms_id: "4a" },
  ];
  assert.equal(engine.evaluateS1StrictMsTranskrip(weakInline).ok, false);

  // l) 2-page inline MS with sparse or blurry extra page rejected
  const sparse2pInline = makeStrictMsTranskripInputs();
  sparse2pInline.transkripData.page_count = 2;
  sparse2pInline.transkripData.checks = {
    ...sparse2pInline.transkripData.checks,
    akred_present: false,
    akred_inline_ms: true,
    akred_inline_detected: true,
    has_sparse_extra_page: true,
  };
  assert.equal(engine.evaluateS1StrictMsTranskrip(sparse2pInline).ok, false);

  const blurry2pInline = makeStrictMsTranskripInputs();
  blurry2pInline.transkripData.page_count = 2;
  blurry2pInline.transkripData.checks = {
    ...blurry2pInline.transkripData.checks,
    akred_present: false,
    akred_inline_ms: true,
    akred_inline_detected: true,
    any_page_blurry: true,
  };
  assert.equal(engine.evaluateS1StrictMsTranskrip(blurry2pInline).ok, false);

  // m) Boundary: 60 days earlier passes, 61 days earlier rejects; ±1 year passes
  const exactly60 = makeStrictMsTranskripInputs();
  exactly60.transkripData.checks.grad_date_found = "2023-07-15";
  exactly60.tglLulusRef = "2023-05-16";
  assert.equal(engine.evaluateS1StrictMsTranskrip(exactly60).ok, true);

  const days61 = makeStrictMsTranskripInputs();
  days61.transkripData.checks.grad_date_found = "2023-07-15";
  days61.tglLulusRef = "2023-05-15";
  assert.equal(engine.evaluateS1StrictMsTranskrip(days61).ok, false);

  const plus1Year = makeStrictMsTranskripInputs();
  plus1Year.transkripData.checks.grad_date_found = "2023-12-20";
  plus1Year.tahunLulusRef = "2024";
  plus1Year.tglLulusRef = "2024-01-15";
  assert.equal(engine.evaluateS1StrictMsTranskrip(plus1Year).ok, true);

  // n) strictProdiIpk: false relaxes OCR Prodi/IPK/grad_date/PT requirement while keeping strict identity & Auto-Valid guards
  const relaxedOcr = makeStrictMsTranskripInputs();
  relaxedOcr.strictProdiIpk = false;
  relaxedOcr.prodiOcrCheck = null;
  relaxedOcr.perguruanTinggiRef = "";
  relaxedOcr.transkripData.checks.prodi_found = "";
  relaxedOcr.transkripData.checks.prodi_matches_ref = null;
  relaxedOcr.transkripData.checks.ipk_matches_ref = null;
  relaxedOcr.transkripData.checks.grad_date_found = "";
  relaxedOcr.transkripData.checks.akred_pt_checked = false;
  relaxedOcr.transkripData.checks.akred_pt_matches_ref = null;
  assert.equal(engine.evaluateS1StrictMsTranskrip(relaxedOcr).ok, true);

  const relaxedStillChecksNama = makeStrictMsTranskripInputs();
  relaxedStillChecksNama.strictProdiIpk = false;
  relaxedStillChecksNama.transkripData.cross_check.fields.nama.status = "unreadable";
  assert.equal(engine.evaluateS1StrictMsTranskrip(relaxedStillChecksNama).ok, false);
});

function makeStrictMsAllInputs(overrides = {}) {
  const trInputs = makeStrictMsTranskripInputs();
  return {
    ...trInputs,
    ktpData: {
      ok: true,
      corrupt: false,
      doc_type: "ktp",
      cross_check: {
        has_mismatch: false,
        fields: {
          nik: { status: "match" },
          nama: { status: "match" },
          tgl_lahir: { status: "match" },
        },
      },
      findings: [{ severity: "MS", title: "Identitas e-KTP Cocok dengan SSCASN", tms_id: "" }],
    },
    lamaranData: {
      ok: true,
      corrupt: false,
      doc_type: "surat_lamaran",
      page_count: 2,
      checks: {
        tujuan_status: "ms",
        pernyataan_points: {
          present_numbers: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
          missing_numbers: [],
          extra_numbers: [],
          butir_count: 11,
          complete: true,
        },
        lamaran_fields: { checked: true, has_issue: false },
      },
      surat_lamaran_auth: {
        eligible_auto_valid: true,
        meterai: { confidence: "high", kind: "meterai_tempel", colored: true },
        signature: { confidence: "high", kind: "ttd_basah", ink_color: "black" },
        block_reasons: [],
      },
      cross_check: {
        has_mismatch: false,
        fields: {
          nik: { status: "match" },
          nama: { status: "match" },
          tgl_lahir: { status: "match" },
        },
      },
      findings: [{ severity: "MS", title: "Surat Lamaran & Pernyataan MS", tms_id: "" }],
    },
    docFetchFailed: false,
    extraDocs: [],
    meteraiInfo: "Berkas menggunakan meterai tempel",
    strictLamaran: false,
    ...overrides,
  };
}

test("evaluateS1StrictMs handles default relaxed Surat Lamaran, opt-in strictLamaran, KTP AND identity, docFetchFailed, and extraDocs", () => {
  assert.equal(typeof engine.evaluateS1StrictMs, "function");

  // 1. Fully clean passes with lamaranNeedsVisualCheck: false
  const cleanAll = engine.evaluateS1StrictMs(makeStrictMsAllInputs());
  assert.equal(cleanAll.ok, true);
  assert.equal(cleanAll.lamaranNeedsVisualCheck, false);

  // 2. Default (strictLamaran: false): PASSES with lamaranNeedsVisualCheck: true when Surat Lamaran has WARN (meterai/TTD/butir)
  const warnLamaran = makeStrictMsAllInputs();
  warnLamaran.lamaranData.surat_lamaran_auth.eligible_auto_valid = false;
  warnLamaran.lamaranData.surat_lamaran_auth.meterai.confidence = "low";
  warnLamaran.lamaranData.findings.push({
    severity: "WARN",
    title: "Meterai Tempel Perlu Cek Visual",
    tms_id: "",
  });
  const relaxedPass = engine.evaluateS1StrictMs(warnLamaran);
  assert.equal(relaxedPass.ok, true);
  assert.equal(relaxedPass.lamaranNeedsVisualCheck, true);

  // 3. Default (strictLamaran: false): REJECTS when Surat Lamaran has TMS (2g / 2a), cross_check mismatch, or corrupt
  const tms2g = makeStrictMsAllInputs();
  tms2g.lamaranData.findings.push({ severity: "TMS", title: "Tujuan Salah Instansi", tms_id: "2g" });
  assert.equal(engine.evaluateS1StrictMs(tms2g).ok, false);

  const tms2a = makeStrictMsAllInputs();
  tms2a.lamaranData.findings.push({ severity: "TMS", title: "Surat Pernyataan Tidak Terlampir", tms_id: "2a" });
  assert.equal(engine.evaluateS1StrictMs(tms2a).ok, false);

  const lmMismatch = makeStrictMsAllInputs();
  lmMismatch.lamaranData.cross_check.has_mismatch = true;
  assert.equal(engine.evaluateS1StrictMs(lmMismatch).ok, false);

  const lmCorrupt = makeStrictMsAllInputs();
  lmCorrupt.lamaranData.corrupt = true;
  assert.equal(engine.evaluateS1StrictMs(lmCorrupt).ok, false);

  // 4. Opt-in (strictLamaran: true): PASSES when full strict Surat Lamaran passes
  const strictClean = engine.evaluateS1StrictMs(makeStrictMsAllInputs({ strictLamaran: true }));
  assert.equal(strictClean.ok, true);
  assert.equal(strictClean.lamaranNeedsVisualCheck, false);

  // Opt-in (strictLamaran: true) also allows butir_count === 10 + nama match + tgl_lahir match (nik unreadable)
  const strictButir10 = makeStrictMsAllInputs({ strictLamaran: true });
  strictButir10.lamaranData.checks.pernyataan_points.butir_count = 10;
  strictButir10.lamaranData.cross_check.fields.nik.status = "unreadable";
  assert.equal(engine.evaluateS1StrictMs(strictButir10).ok, true);

  // Opt-in (strictLamaran: true): REJECTS WARN, <10 butir, missing/extra points, unreadable Nama, or problem meteraiInfo
  const strictWarn = makeStrictMsAllInputs({ strictLamaran: true });
  strictWarn.lamaranData.surat_lamaran_auth.eligible_auto_valid = false;
  strictWarn.lamaranData.findings.push({ severity: "WARN", title: "Meterai Perlu Cek", tms_id: "" });
  assert.equal(engine.evaluateS1StrictMs(strictWarn).ok, false);

  const strictLowButir = makeStrictMsAllInputs({ strictLamaran: true });
  strictLowButir.lamaranData.checks.pernyataan_points.butir_count = 9;
  assert.equal(engine.evaluateS1StrictMs(strictLowButir).ok, false);

  const strictMissingPt = makeStrictMsAllInputs({ strictLamaran: true });
  strictMissingPt.lamaranData.checks.pernyataan_points.missing_numbers = [8];
  assert.equal(engine.evaluateS1StrictMs(strictMissingPt).ok, false);

  const strictExtraPt = makeStrictMsAllInputs({ strictLamaran: true });
  strictExtraPt.lamaranData.checks.pernyataan_points.extra_numbers = [12];
  assert.equal(engine.evaluateS1StrictMs(strictExtraPt).ok, false);

  const strictPage1 = makeStrictMsAllInputs({ strictLamaran: true });
  strictPage1.lamaranData.page_count = 1;
  assert.equal(engine.evaluateS1StrictMs(strictPage1).ok, false);

  const strictLmNamaUnreadable = makeStrictMsAllInputs({ strictLamaran: true });
  strictLmNamaUnreadable.lamaranData.cross_check.fields.nama.status = "unreadable";
  assert.equal(engine.evaluateS1StrictMs(strictLmNamaUnreadable).ok, false);

  for (const badMeterai of [
    "Berkas menggunakan meterai berulang",
    "Berkas menggunakan meterai tidak valid",
    "Berkas menggunakan meterai ganda / duplikat",
  ]) {
    assert.equal(
      engine.evaluateS1StrictMs(makeStrictMsAllInputs({ strictLamaran: true, meteraiInfo: badMeterai })).ok,
      false,
      `strictLamaran must reject meteraiInfo="${badMeterai}"`
    );
  }

  // 5. Rejects docFetchFailed, extraDocs, missing/corrupt ktpData, KTP mismatch, KTP nama unreadable, KTP only-nama-matched
  assert.equal(engine.evaluateS1StrictMs(makeStrictMsAllInputs({ docFetchFailed: true })).ok, false);
  assert.equal(
    engine.evaluateS1StrictMs(
      makeStrictMsAllInputs({ extraDocs: [{ docType: "disabilitas", label: "Surat Disabilitas" }] })
    ).ok,
    false
  );
  assert.equal(engine.evaluateS1StrictMs(makeStrictMsAllInputs({ ktpData: null })).ok, false);

  const ktpCorrupt = makeStrictMsAllInputs();
  ktpCorrupt.ktpData.corrupt = true;
  assert.equal(engine.evaluateS1StrictMs(ktpCorrupt).ok, false);

  const ktpMismatch = makeStrictMsAllInputs();
  ktpMismatch.ktpData.cross_check.has_mismatch = true;
  assert.equal(engine.evaluateS1StrictMs(ktpMismatch).ok, false);

  // Unreadable e-KTP preview (no mismatch, no WARN/TMS) passes with ktpNeedsVisualCheck: true
  const ktpNamaUnreadable = makeStrictMsAllInputs();
  ktpNamaUnreadable.ktpData.cross_check.fields.nama.status = "unreadable";
  const ktpNamaUnreadableRes = engine.evaluateS1StrictMs(ktpNamaUnreadable);
  assert.equal(ktpNamaUnreadableRes.ok, true);
  assert.equal(ktpNamaUnreadableRes.ktpNeedsVisualCheck, true);

  const ktpOnlyNama = makeStrictMsAllInputs();
  ktpOnlyNama.ktpData.cross_check.fields.nik.status = "unreadable";
  ktpOnlyNama.ktpData.cross_check.fields.tgl_lahir.status = "unreadable";
  const ktpOnlyNamaRes = engine.evaluateS1StrictMs(ktpOnlyNama);
  assert.equal(ktpOnlyNamaRes.ok, true);
  assert.equal(ktpOnlyNamaRes.ktpNeedsVisualCheck, true);

  // Explicit field mismatch on e-KTP STILL rejects even if has_mismatch flag is false
  const ktpFieldMismatch = makeStrictMsAllInputs();
  ktpFieldMismatch.ktpData.cross_check.has_mismatch = false;
  ktpFieldMismatch.ktpData.cross_check.fields.nik.status = "mismatch";
  assert.equal(engine.evaluateS1StrictMs(ktpFieldMismatch).ok, false);

  // KTP with nama match + NIK match (tgl_lahir unreadable) passes with ktpNeedsVisualCheck: false
  const ktpNamaAndNik = makeStrictMsAllInputs();
  ktpNamaAndNik.ktpData.cross_check.fields.tgl_lahir.status = "unreadable";
  const ktpNamaAndNikRes = engine.evaluateS1StrictMs(ktpNamaAndNik);
  assert.equal(ktpNamaAndNikRes.ok, true);
  assert.equal(ktpNamaAndNikRes.ktpNeedsVisualCheck, false);
});

test("14 Dec 2026 XLSX & PermenPANRB 19/2026 sync: shifted TMS IDs (2o, 3g-3w, 8d-8g), batas_usia, and new KOMPULIR KUALDIK entries", () => {
  // 1. Every tms_template ID must be unique and Group 3/8 IDs must reflect 14 Dec 2026 XLSX
  const ids = RULES.tms_templates.map((t) => t.id);
  assert.equal(new Set(ids).size, ids.length, "RULES.tms_templates must have zero duplicate IDs");

  const tpl2o = RULES.tms_templates.find((t) => t.id === "2o");
  const tpl3g = RULES.tms_templates.find((t) => t.id === "3g");
  const tpl3i = RULES.tms_templates.find((t) => t.id === "3i");
  const tpl3k = RULES.tms_templates.find((t) => t.id === "3k");
  const tpl3m = RULES.tms_templates.find((t) => t.id === "3m");
  const tpl3n = RULES.tms_templates.find((t) => t.id === "3n");
  const tpl3o = RULES.tms_templates.find((t) => t.id === "3o");
  const tpl3p = RULES.tms_templates.find((t) => t.id === "3p");
  const tpl3q = RULES.tms_templates.find((t) => t.id === "3q");
  const tpl3r = RULES.tms_templates.find((t) => t.id === "3r");
  const tpl3s = RULES.tms_templates.find((t) => t.id === "3s");
  const tpl3t = RULES.tms_templates.find((t) => t.id === "3t");
  const tpl3u = RULES.tms_templates.find((t) => t.id === "3u");
  const tpl3v = RULES.tms_templates.find((t) => t.id === "3v");
  const tpl3w = RULES.tms_templates.find((t) => t.id === "3w");
  const tpl6c = RULES.tms_templates.find((t) => t.id === "6c");
  const tpl6d = RULES.tms_templates.find((t) => t.id === "6d");
  const tpl6f = RULES.tms_templates.find((t) => t.id === "6f");
  const tpl6g = RULES.tms_templates.find((t) => t.id === "6g");
  const tpl7e = RULES.tms_templates.find((t) => t.id === "7e");
  const tpl8c = RULES.tms_templates.find((t) => t.id === "8c");
  const tpl8f = RULES.tms_templates.find((t) => t.id === "8f");
  const tpl8g = RULES.tms_templates.find((t) => t.id === "8g");

  assert.match(tpl2o?.alasan || "", /HANYA AKREDITASI/i);
  assert.match(tpl3g?.alasan || "", /STANDAR KOMPETENSI UTAMA/i);
  assert.match(tpl3i?.alasan || "", /CAP BASAH/i);
  assert.match(tpl3k?.alasan || "", /KURANG DARI 2,75/i);
  assert.match(tpl3m?.alasan || "", /KUALIFIKASI PENDIDIKAN.*SEK\.2-KP\.02\.01-326/i);
  assert.match(tpl3n?.alasan || "", /PERMENPAN RB NOMOR 19 TAHUN 2026/i);
  assert.match(tpl3o?.alasan || "", /SKHUN\/SHUN/i);
  assert.match(tpl3p?.alasan || "", /JENJANG PENDIDIKAN TIDAK SESUAI/i);
  assert.match(tpl3q?.alasan || "", /SLTA\/SEDERAJAT.*28 TAHUN/i);
  assert.match(tpl3r?.alasan || "", /D-III.*30 TAHUN/i);
  assert.match(tpl3s?.alasan || "", /S-1.*35 TAHUN/i);
  assert.match(tpl3t?.alasan || "", /PERGURUAN TINGGI LUAR NEGERI/i);
  assert.match(tpl3u?.alasan || "", /SEKOLAH LUAR NEGERI \(SLTA\)/i);
  assert.match(tpl3v?.alasan || "", /HANYA NILAI RAPOR/i);
  assert.match(tpl3w?.alasan || "", /TIDAK DALAM BAHASA INDONESIA/i);
  assert.match(tpl6c?.alasan || "", /CAP BASAH.*NAMA DOKTER/i);
  assert.match(tpl6d?.alasan || "", /BUKAN MERUPAKAN PENYANDANG DISABILITAS FISIK/i);
  assert.match(tpl6f?.alasan || "", /KEMANDIRIAN PELAKSANAAN PEKERJAAN/i);
  assert.match(tpl6g?.alasan || "", /TIDAK MENERANGKAN SECARA JELAS JENIS KEDISABILITASAN/i);
  assert.match(tpl7e?.alasan || "", /TIDAK HANYA MEMILIKI JENIS DISABILITAS FISIK/i);
  assert.equal(tpl8c?.dokumen, "SURAT KETERANGAN OAP");
  assert.match(tpl8c?.alasan || "", /CAP BASAH/i);
  assert.match(tpl8f?.alasan || "", /DISDUKCAPIL/i);
  assert.match(tpl8g?.alasan || "", /NAMA ORANG TUA/i);

  assert.equal(RULES.batas_usia.SLTA.tms_template_id, "3q");
  assert.equal(RULES.batas_usia["D-III"].tms_template_id, "3r");
  assert.equal(RULES.batas_usia["S-1"].tms_template_id, "3s");

  // 2. New KOMPULIR KUALDIK entries
  const rWidyTms = engine.checkProdi("Widyaiswara Ahli Pertama", "S-2 Manajemen Administrasi", "S-2", RULES);
  assert.equal(rWidyTms.severity, "TMS");
  assert.equal(rWidyTms.kompulir_status, "tms");

  // Decided TMS in 18 Dec 2026 KOMPULIR KUALDIK (previously Col E dibahas)
  const rKiTk = engine.checkProdi("Analis Kekayaan Intelektual Ahli Pertama", "S-1 Teknik Kimia", "S-1", RULES);
  assert.equal(rKiTk.severity, "TMS");
  assert.equal(rKiTk.tms_id, "3m");
  assert.equal(rKiTk.kompulir_status, "tms");

  // Decided TMS in Row 94 stays TMS even when repeated in Row 93 Col E
  const rKiFarm = engine.checkProdi("Analis Kekayaan Intelektual Ahli Pertama", "S-1 Farmasi Klinis", "S-1", RULES);
  assert.equal(rKiFarm.severity, "TMS");
  assert.equal(rKiFarm.kompulir_status, "tms");

  // Pemeriksa Paten new Col D MS (including Agribisnis) + official equivalents + Col E dibahas
  for (const okPaten of ["S-1 Teknologi Hasil Ternak", "S-1 Rekayasa Pertanian", "S-1 Agribisnis"]) {
    const r = engine.checkProdi("Pemeriksa Paten Ahli Pertama", okPaten, "S-1", RULES);
    assert.equal(r.severity, "MS", okPaten);
  }
  assert.equal(
    engine.isOfficialMsEquivalentPair("Pemeriksa Paten Ahli Pertama", "Teknologi Hasil Ternak", "S-1 Peternakan", RULES),
    true
  );
  assert.equal(
    engine.isOfficialMsEquivalentPair("Pemeriksa Paten Ahli Pertama", "Rekayasa Pertanian", "S-1 Teknik Pertanian", RULES),
    true
  );

  // 18 Dec 2026 decisions on formerly Col E dibahas entries
  for (const [jab, prodi, jenj] of [
    ["Pemeriksa Paten Ahli Pertama", "S-1 Rekayasa Nanoteknologi", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Ilmu Kelautan", "S-1"],
  ]) {
    const r = engine.checkProdi(jab, prodi, jenj, RULES);
    assert.equal(r.severity, "TMS", `${jab} / ${prodi}`);
    assert.equal(r.tms_id, "3m", `${jab} / ${prodi}`);
    assert.equal(r.kompulir_status, "tms", `${jab} / ${prodi}`);
  }
  for (const [jab, prodi, jenj] of [
    ["Pemeriksa Paten Ahli Pertama", "S-1 Teknik Pesawat Udara", "S-1"],
    ["Pemeriksa Desain Industri Ahli Pertama", "S-1 Desain Grafis", "S-1"],
    ["Pemeriksa Desain Industri Ahli Pertama", "S-1 Seni Murni", "S-1"],
    ["Pranata Komputer Ahli Pertama", "D-IV Teknologi Rekayasa Multimedia", "D-IV"],
    ["Pranata Komputer Ahli Pertama", "D-IV Teknik Informatika Multimedia", "D-IV"],
    ["Pranata Komputer Ahli Pertama", "S-1 Sistem dan Teknologi Informasi", "S-1"],
  ]) {
    const r = engine.checkProdi(jab, prodi, jenj, RULES);
    assert.equal(r.severity, "MS", `${jab} / ${prodi}`);
  }

  // 3. Auto-TMS dropdown maps shifted codes accurately (2o, 3g, 3n, 3o SKHUN, 3p Jenjang, 3s Usia S-1, 3v Rapor, 3w Non-Indo)
  for (const [tid, expectedOption] of [
    ["2o", "Transkrip Nilai tidak terlampir/terunggah"],
    ["3g", "Transkrip Nilai tidak memenuhi persyaratan"],
    ["3n", "Transkrip Nilai tidak sesuai dengan kualifikasi pendidikan yang dipersyaratkan"],
    ["3o", "Transkrip Nilai tidak memenuhi persyaratan"],
    ["3p", "Transkrip Nilai tidak sesuai dengan kualifikasi pendidikan yang dipersyaratkan"],
    ["3v", "Transkrip Nilai tidak memenuhi persyaratan"],
    ["3w", "Transkrip Nilai tidak memenuhi persyaratan"],
  ]) {
    const r = engine.evaluateTranskripAutoTmsReason({
      transkripData: { ok: true, corrupt: false, findings: [{ severity: "TMS", title: `TMS ${tid}`, tms_id: tid }] },
    });
    assert.equal(r.select, true, tid);
    assert.equal(r.tmsId, tid);
    assert.equal(r.optionText, expectedOption, tid);
  }
  const rUsiaS1 = engine.evaluateTranskripAutoTmsReason({
    usiaChecks: [{ severity: "TMS", title: "USIA TMS", tms_id: "3s" }],
    transkripData: { ok: true, corrupt: false, findings: [] },
  });
  assert.equal(rUsiaS1.select, true);
  assert.equal(rUsiaS1.tmsId, "3s");
});

test("18 Dec 2026 KOMPULIR KUALDIK sync: newly decided MS, TMS, typo variants, S-1 prefix guard & remaining dibahas", () => {
  // 1. Newly decided MS across 7 jabatan
  const newMsCases = [
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Manajemen Komunikasi", "S-1"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Biologi Terapan", "S-1"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Seni Rupa Murni", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Teknik Mesin dan Biosistem", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Manajemen Rekayasa", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Teknik Pesawat Udara", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Rekayasa Minyak dan Gas", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Teknik Minyak dan Gas", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Nutrisi dan Teknologi Pakan", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Teknokimia Nuklir", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Perikanan Tangkap", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Perikanan Budidaya", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Agribisnis Perikanan", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Teknik Konstruksi Perkapalan", "S-1"],
    ["Pemeriksa Desain Industri Ahli Pertama", "S-1 Desain Grafis", "S-1"],
    ["Pemeriksa Desain Industri Ahli Pertama", "S-1 Seni Murni", "S-1"],
    ["Pranata Komputer Ahli Pertama", "D-IV Teknologi Rekayasa Multimedia", "D-IV"],
    ["Pranata Komputer Ahli Pertama", "D-IV Teknologi Rekayasa Perangkat Lunak", "D-IV"],
    ["Pranata Komputer Ahli Pertama", "D-IV Teknik Informatika Multimedia", "D-IV"],
    ["Pranata Komputer Ahli Pertama", "S-1 Sistem dan Teknologi Informasi", "S-1"],
    ["Penata Kelola Informatika Sistem Pemerintahan Berbasis Elektronik (SPBE) Ahli Pertama", "D-IV Sistem Informasi Industri Otomotif", "D-IV"],
    ["Penelaah Teknis Kebijakan", "S-1 Manajemen dan Kebijakan Publik", "S-1"],
    ["Penelaah Teknis Kebijakan", "S-1 Ilmu Komunikasi Islam", "S-1"],
    ["Pengolah Data dan Informasi", "D-III Keuangan Publik", "D-III"],
  ];
  for (const [jab, prodi, jenj] of newMsCases) {
    const r = engine.checkProdi(jab, prodi, jenj, RULES);
    assert.equal(r.severity, "MS", `Expected MS for ${jab} / ${prodi}, got ${r.severity}: ${r.title}`);
  }

  // Inherited S-1 prefix on 'S-1 Ilmu Komunikasi Islam' blocks wrong jenjang (D-III -> TMS 3p)
  const wrongJenjIki = engine.checkProdi("Penelaah Teknis Kebijakan", "D-III Ilmu Komunikasi Islam", "D-III", RULES);
  assert.equal(wrongJenjIki.severity, "TMS");
  assert.equal(wrongJenjIki.tms_id, "3p");

  // 2. Newly decided TMS (including normalized typo variants Geometika/Geomatika & Mekanisme/Mekanisasi)
  const newTmsCases = [
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Teknik Elektro Industri", "S-1"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Teknik Kimia", "S-1"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Televisi dan Film", "S-1"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Komunikasi dan Pengembangan Masyarakat", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Rekayasa Nanoteknologi", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "D-IV Teknik Tekstil", "D-IV"],
    ["Pemeriksa Paten Ahli Pertama", "D-IV Rekayasa Tekstil", "D-IV"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Teknik Geomatika", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Teknik Geometika", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Teknik Geofisika", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Ilmu Kelautan", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Mekanisasi Pertanian", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Mekanisme Pertanian", "S-1"],
    ["Pranata Komputer Ahli Pertama", "S-1 Sistem Telekomunikasi", "S-1"],
  ];
  for (const [jab, prodi, jenj] of newTmsCases) {
    const r = engine.checkProdi(jab, prodi, jenj, RULES);
    assert.equal(r.severity, "TMS", `Expected TMS for ${jab} / ${prodi}, got ${r.severity}: ${r.title}`);
    assert.equal(r.tms_id, "3m", `Expected 3m for ${jab} / ${prodi}`);
    assert.equal(r.kompulir_status, "tms", `Expected kompulir_status='tms' for ${jab} / ${prodi}`);
  }

  // 3. Only S-1 Seni karawitan remains in prodi_dibahas (Analis KI) as of 22 Dec 2026
  const jabsWithDibahas = RULES.jabatan.filter((j) => Array.isArray(j.prodi_dibahas) && j.prodi_dibahas.length > 0);
  assert.equal(jabsWithDibahas.length, 1);
  assert.equal(jabsWithDibahas[0].jabatan, "Analis Kekayaan Intelektual Ahli Pertama");
  assert.deepEqual(jabsWithDibahas[0].prodi_dibahas, ["S-1 Seni karawitan"]);

  // 4. 22 Dec 2026 XLSX additions: clean IDs for blank-sub-letter TTD/barcode rows (no "2"/"3"/"32")
  const tpl2j2 = RULES.tms_templates.find((t) => t.id === "2j2");
  const tpl3e2 = RULES.tms_templates.find((t) => t.id === "3e2");
  const tpl3i2 = RULES.tms_templates.find((t) => t.id === "3i2");
  assert.equal(tpl2j2?.group, "2");
  assert.equal(tpl2j2?.dokumen, "SURAT LAMARAN DAN SURAT PERNYATAAN (TTD ELEKTRONIK)");
  assert.match(tpl2j2?.alasan || "", /TANDA TANGAN ELEKTRONIK TIDAK VALID/i);
  assert.equal(tpl3e2?.group, "3");
  assert.match(tpl3e2?.alasan || "", /TANDA TANGAN ELEKTRONIK TIDAK VALID/i);
  assert.equal(tpl3i2?.group, "3");
  assert.match(tpl3i2?.alasan || "", /SCAN TTD BARCODE.*TIDAK VALID/i);
  for (const badId of ["2", "3", "32"]) {
    assert.equal(RULES.tms_templates.some((t) => t.id === badId), false, `Must not emit ambiguous TMS ID ${badId}`);
  }

  // 5. 22 Dec 2026 KOMPULIR KUALDIK updates & Agro Teknologi dedup
  assert.equal(engine.checkProdi("Widyaiswara Ahli Pertama", "S-2 Informatika", "S-2", RULES).severity, "MS");
  assert.equal(engine.checkProdi("Analis Kekayaan Intelektual Ahli Pertama", "S-1 Teknik Mesin dan Biosistem", "S-1", RULES).severity, "MS");
  assert.equal(engine.checkProdi("Pemeriksa Paten Ahli Pertama", "S-1 Agro Teknologi", "S-1", RULES).severity, "MS");
  for (const [jab, prodi] of [
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Etnomusikologi"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Hukum Agama Hindu"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Manajemen Dakwah"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Sendratasik"],
    ["Pemeriksa Merek Ahli Pertama", "S-1 Hukum Agama Hindu"],
  ]) {
    const r = engine.checkProdi(jab, prodi, "S-1", RULES);
    assert.equal(r.severity, "TMS", `Expected TMS for ${jab} / ${prodi}`);
    assert.equal(r.kompulir_status, "tms");
  }
});

test("checkProdi understands unambiguous T./Tek./Tekn. abbreviations as Teknik without false positives", () => {
  for (const abbr of [
    "T. Informatika",
    "T.Informatika",
    "T Informatika",
    "Tek. Informatika",
    "Tekn. Informatika",
    "S-1 T. Informatika",
  ]) {
    const r = engine.checkProdi("Pranata Komputer Ahli Pertama", abbr, "S-1", RULES);
    assert.equal(r.severity, "MS", `Expected MS for ${abbr}, got ${r.severity}: ${r.title}`);
  }
  const rDiv = engine.checkProdi("Pranata Komputer Ahli Pertama", "D-IV T. Informatika", "D-IV", RULES);
  assert.equal(rDiv.severity, "MS");

  // Must still reject unrelated, ambiguous (Teknologi), initials, wrong jabatan, and paren qualifiers
  for (const [jab, prodi] of [
    ["Pranata Komputer Ahli Pertama", "T. Mesin"],
    ["Pranata Komputer Ahli Pertama", "T. Pangan"],
    ["Pranata Komputer Ahli Pertama", "T. Informasi"],
    ["Pranata Komputer Ahli Pertama", "T. Pertanian"],
    ["Pranata Komputer Ahli Pertama", "T.I."],
    ["Pranata Komputer Ahli Pertama", "S.T. Informatika"],
    ["Pranata Komputer Ahli Pertama", "T. Informatika (Syariah)"],
    ["Analis Hukum Ahli Pertama", "T. Informatika"],
  ]) {
    const r = engine.checkProdi(jab, prodi, "S-1", RULES);
    assert.equal(r.severity, "TMS", `Expected TMS for ${jab} / ${prodi}, got ${r.severity}: ${r.title}`);
  }

  // Official MS equivalence also works through abbreviation expansion
  assert.equal(
    engine.isOfficialMsEquivalentPair("Pranata Komputer Ahli Pertama", "T. Informatika", "S-1 Ilmu Komputer", RULES),
    true
  );
});

test("evaluateS1TranskripAutoValid and evaluateS1StrictMsTranskrip allow inline Terakreditasi override even when attached akred page is incomplete/mismatched", () => {
  const makeOverrideInputs = (overrideFlag) => {
    const inp = makeCleanS1Inputs();
    inp.perguruanTinggiRef = "";
    inp.prodiOcrCheck = { severity: "MS", title: "Prodi OCR MS", detail: "OK", tms_id: "" };
    inp.transkripData.page_count = 2;
    inp.transkripData.checks = {
      ...inp.transkripData.checks,
      akred_present: true,
      akred_pt_ok: false,
      akred_prodi_ok: false,
      akred_source_ok: false,
      akred_grad_exact: false,
      akred_validity: "expired_or_mismatch",
      akred_pt_checked: true,
      akred_pt_matches_ref: false,
      akred_prodi_checked: true,
      akred_prodi_matches_ref: false,
      akred_inline_detected: true,
      akred_inline_ms: true,
      akred_inline_override_ms: overrideFlag,
      akred_inline_text: "TERAKREDITASI BAN-PT NO.453/SK/BAN-PT/AKRED/PT/XII/2018",
    };
    inp.transkripData.findings = [
      { severity: "MS", title: "Scan Berwarna Terdeteksi pada Transkrip", tms_id: "" },
      { severity: "MS", title: "Keterangan Akreditasi Inline Terbaca di Transkrip (MS Akreditasi)", tms_id: "" },
    ];
    return inp;
  };

  const allowed = engine.evaluateS1TranskripAutoValid(makeOverrideInputs(true));
  assert.equal(allowed.allow, true, allowed.reason);
  assert.match(allowed.reason, /Akreditasi Inline/i);

  const strictAllowed = engine.evaluateS1StrictMsTranskrip({
    ...makeOverrideInputs(true),
    strictProdiIpk: true,
  });
  assert.equal(strictAllowed.ok, true, strictAllowed.reason);

  const blocked = engine.evaluateS1TranskripAutoValid(makeOverrideInputs(false));
  assert.equal(blocked.allow, false);
  const strictBlocked = engine.evaluateS1StrictMsTranskrip({
    ...makeOverrideInputs(false),
    strictProdiIpk: true,
  });
  assert.equal(strictBlocked.ok, false);
});
