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
