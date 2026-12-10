import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sidepanelCode = fs.readFileSync(path.join(__dirname, "sidepanel.js"), "utf8");
const rulesJson = JSON.parse(fs.readFileSync(path.join(__dirname, "rules_2026.json"), "utf8"));

function createStubElement(tagName) {
  return {
    tagName: tagName.toUpperCase(),
    className: "",
    textContent: "",
    title: "",
    style: {},
    children: [],
    listeners: {},
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    addEventListener(evt, fn) {
      this.listeners[evt] = fn;
    },
    querySelectorAll(className) {
      const target = className.replace(/^\./, "");
      const out = [];
      const walk = (node) => {
        for (const c of node.children || []) {
          const classes = (c.className || "").split(/\s+/).filter(Boolean);
          if (classes.includes(target)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    },
  };
}

function loadSidepanelHelpers() {
  const sandbox = {
    window: {},
    document: {
      getElementById: () => null,
      createElement: (tag) => createStubElement(tag),
      querySelectorAll: () => [],
    },
    chrome: {
      runtime: { getURL: (p) => p },
      storage: { local: { get: () => {}, set: () => {} } },
    },
    fetch: () => new Promise(() => {}),
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    performance: { now: () => 0 },
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(sidepanelCode, ctx);
  ctx.__setRules = (r) => {
    vm.runInContext("RULES = __rulesArg;", Object.assign(ctx, { __rulesArg: r }));
  };
  return ctx;
}

const sp = loadSidepanelHelpers();

test("splitFindingsForCard separates WARN/INFO/TMS into top alertItems and MS into bottom msItems", () => {
  assert.equal(typeof sp.splitFindingsForCard, "function");
  const sample = [
    { severity: "MS", title: "Scan Berwarna Terdeteksi" },
    { severity: "MS", title: "Jumlah Halaman: 2 halaman" },
    { severity: "INFO", title: "Info Tempat Lahir: Surat Lamaran vs e-KTP (Bukan Alasan TMS)" },
    { severity: "WARN", title: "Indikasi Tanda Tangan Bukan Tinta Hitam", tms_id: "2i" },
    { severity: "TMS", title: "Dokumen Hitam Putih", tms_id: "2d" },
    { severity: "MS", title: "Identitas Surat Lamaran Cocok dengan e-KTP" },
  ];

  const { alertItems, msItems } = sp.splitFindingsForCard(sample);
  assert.deepEqual(
    Array.from(alertItems, (f) => `${f.severity}:${f.title}`),
    [
      "TMS:Dokumen Hitam Putih",
      "WARN:Indikasi Tanda Tangan Bukan Tinta Hitam",
      "INFO:Info Tempat Lahir: Surat Lamaran vs e-KTP (Bukan Alasan TMS)",
    ]
  );
  assert.deepEqual(
    Array.from(msItems, (f) => `${f.severity}:${f.title}`),
    [
      "MS:Scan Berwarna Terdeteksi",
      "MS:Jumlah Halaman: 2 halaman",
      "MS:Identitas Surat Lamaran Cocok dengan e-KTP",
    ]
  );

  const emptyRes = sp.splitFindingsForCard(null);
  assert.equal(emptyRes.alertItems.length, 0);
  assert.equal(emptyRes.msItems.length, 0);
});

test("renderFindingCard renders 2 separate lists: alert list on top and MS list on bottom", () => {
  const card = sp.renderFindingCard({
    severity: "WARN",
    title: "4. Surat Lamaran & Pernyataan (2 hal) — WARN",
    findings: [
      { severity: "MS", title: "Scan Berwarna Terdeteksi", detail: "Warna OK" },
      { severity: "WARN", title: "Indikasi Tanda Tangan Bukan Tinta Hitam", detail: "Tinta biru" },
      { severity: "INFO", title: "Info Tempat Lahir: Surat Lamaran vs e-KTP (Bukan Alasan TMS)", detail: "Bukan TMS" },
      { severity: "MS", title: "e-Meterai Rp10.000 Terkonfirmasi", detail: "e-Meterai OK" },
    ],
  });

  const lists = card.querySelectorAll(".finding-list");
  assert.equal(lists.length, 2);
  assert.ok(lists[0].className.includes("finding-list-alert"));
  assert.ok(lists[1].className.includes("finding-list-ms"));

  assert.equal(lists[0].children.length, 2);
  assert.equal(lists[0].children[0].children[0].textContent, "WARN");
  assert.equal(lists[0].children[0].children[1].textContent, "Indikasi Tanda Tangan Bukan Tinta Hitam");
  assert.equal(lists[0].children[0].title, "Tinta biru");
  assert.equal(lists[0].children[1].children[0].textContent, "INFO");
  assert.equal(lists[0].children[1].children[1].textContent, "Info Tempat Lahir: Surat Lamaran vs e-KTP (Bukan Alasan TMS)");

  assert.equal(lists[1].children.length, 2);
  assert.equal(lists[1].children[0].children[0].textContent, "MS");
  assert.equal(lists[1].children[0].children[1].textContent, "Scan Berwarna Terdeteksi");
  assert.equal(lists[1].children[1].children[0].textContent, "MS");
  assert.equal(lists[1].children[1].children[1].textContent, "e-Meterai Rp10.000 Terkonfirmasi");
});

test("renderFindingCard omits empty list when only MS or only WARN/INFO findings exist", () => {
  const msOnlyCard = sp.renderFindingCard({
    severity: "MS",
    title: "2. e-KTP (1 hal) — MS",
    findings: [{ severity: "MS", title: "Identitas Cocok" }],
  });
  const msLists = msOnlyCard.querySelectorAll(".finding-list");
  assert.equal(msLists.length, 1);
  assert.ok(msLists[0].className.includes("finding-list-ms"));

  const warnOnlyCard = sp.renderFindingCard({
    severity: "WARN",
    title: "3. Daftar Nilai SLTA (1 hal) — WARN",
    findings: [{ severity: "WARN", title: "Cap Stempel Belum Terdeteksi" }],
  });
  const warnLists = warnOnlyCard.querySelectorAll(".finding-list");
  assert.equal(warnLists.length, 1);
  assert.ok(warnLists[0].className.includes("finding-list-alert"));
});

test("renderFindingCard falls back to plain detail text when findings array is absent or empty", () => {
  const plainCard = sp.renderFindingCard({
    severity: "MS",
    title: "1. USIA MS",
    detail: "Memenuhi syarat jenjang SLTA.",
  });
  const details = plainCard.querySelectorAll(".result-detail");
  assert.equal(details.length, 1);
  assert.equal(details[0].textContent, "Memenuhi syarat jenjang SLTA.");
  assert.equal(plainCard.querySelectorAll(".finding-list").length, 0);

  const emptyFindingsCard = sp.renderFindingCard({
    severity: "MS",
    title: "2. e-KTP (1 hal) — MS",
    findings: [],
    detail: "Selesai dipindai.",
  });
  assert.equal(emptyFindingsCard.querySelectorAll(".result-detail").length, 1);
  assert.equal(emptyFindingsCard.querySelectorAll(".result-detail")[0].textContent, "Selesai dipindai.");
});

test("renderDocCard uses structured findings instead of inline bullet-joined summaryDetail", () => {
  assert.doesNotMatch(sidepanelCode, /findings\.map\(\(f\)\s*=>\s*`\[\$\{f\.severity\}\] \$\{f\.title\}`\)\.join\(" • "\)/);
});

test("collectCardTmsIds prioritizes preferredTmsId (e.g. 3g over 3d) and deduplicates TMS/WARN ids", () => {
  assert.equal(typeof sp.collectCardTmsIds, "function");
  const findings = [
    { severity: "TMS", title: "Terdeteksi Scan Hitam-Putih / Fotokopi", tms_id: "3d" },
    { severity: "MS", title: "Judul Dokumen Sesuai (Daftar Nilai)", tms_id: "" },
    { severity: "WARN", title: "Cap Stempel Bagian Bawah Tidak Terdeteksi", tms_id: "3g" },
    { severity: "WARN", title: "Duplicate 3d", tms_id: "3d" },
  ];
  assert.deepEqual(Array.from(sp.collectCardTmsIds(findings, "3g")), ["3g", "3d"]);
  assert.deepEqual(Array.from(sp.collectCardTmsIds(findings, "")), ["3d", "3g"]);
  assert.deepEqual(Array.from(sp.collectCardTmsIds([], "")), []);
});

test("renderFindingCard renders primary [3g] message button first and secondary [3d] button row when tms_ids has multiple codes", () => {
  sp.__setRules(rulesJson);
  const card = sp.renderFindingCard({
    severity: "TMS",
    title: "3. Daftar Nilai SLTA (1 hal) — TMS",
    findings: [
      { severity: "TMS", title: "Terdeteksi Scan Hitam-Putih / Fotokopi", tms_id: "3d" },
      { severity: "WARN", title: "Cap Stempel Bagian Bawah Tidak Terdeteksi", tms_id: "3g" },
    ],
    tms_id: "3g",
    tms_ids: ["3g", "3d"],
  });

  const btns = card.querySelectorAll(".btn-copy");
  assert.equal(btns.length, 4);
  assert.equal(btns[0].textContent, "Salin TMS [3g]");
  assert.equal(btns[0].title, "TRANSKRIP / DAFTAR NILAI: TIDAK ADA PENGESAHAN / TIDAK ADA CAP BASAH");
  assert.equal(btns[1].textContent, "Isi ke Kotak TMS");
  assert.equal(btns[2].textContent, "Salin TMS [3d]");
  assert.equal(btns[3].textContent, "Isi [3d] ke Kotak TMS");
});

test("buildHighlightOverrides and applyClientOverridesToHighlights match backend category schema and preserve clean cache", () => {
  assert.equal(typeof sp.buildHighlightOverrides, "function");
  assert.equal(typeof sp.applyClientOverridesToHighlights, "function");

  const ktpOverrides = sp.buildHighlightOverrides({
    docType: "ktp",
    usiaChecks: [{ severity: "TMS", title: "USIA TMS (Terlalu Tua)", tms_id: "3o" }],
  });
  assert.ok(ktpOverrides.some((o) => o.category === "ttl" && o.severity === "TMS"), "must emit canonical category field");

  const origKtpHl = [
    { page: 0, category: "nik", label: "OK NIK", severity: "MS", bbox_norm: [0.2, 0.15, 0.7, 0.22], text: "320201" },
    { page: 0, category: "ttl", label: "OK TTL", severity: "MS", bbox_norm: [0.2, 0.34, 0.7, 0.41], text: "1990-01-01" },
  ];
  const merged = sp.applyClientOverridesToHighlights(origKtpHl, ktpOverrides);
  assert.equal(merged[1].severity, "TMS");
  assert.equal(origKtpHl[1].severity, "MS", "must NOT mutate original highlights array");

  const trOverrides = sp.buildHighlightOverrides({
    docType: "transkrip",
    usiaChecks: [{ severity: "WARN", title: "PERBEDAAN Tgl Lahir KTP vs Ijazah!" }],
    prodiCheck: { severity: "WARN", title: "PERLU KOMPULIR" },
    ipkCheck: { severity: "TMS", title: "IPK TMS" },
  });
  assert.ok(trOverrides.some((o) => o.category === "ttl" && o.severity === "WARN"));
  assert.ok(trOverrides.some((o) => o.category === "prodi" && o.severity === "WARN"));
  assert.ok(trOverrides.some((o) => o.category === "ipk" && o.severity === "TMS"));

  // Clean document whose highlights already match backend MS must emit [] so backend rendered cache hits!
  const cleanOverrides = sp.buildHighlightOverrides({
    docType: "surat_lamaran",
    ocrData: {
      doc_type: "surat_lamaran",
      cross_check: { fields: { nik: { status: "match" }, nama: { status: "match" }, tgl_lahir: { status: "match" } } },
      highlights: [
        { page: 0, category: "nik", severity: "MS", bbox_norm: [0.1, 0.1, 0.4, 0.2] },
        { page: 0, category: "nama", severity: "MS", bbox_norm: [0.1, 0.2, 0.4, 0.3] },
        { page: 0, category: "ttl", severity: "MS", bbox_norm: [0.1, 0.3, 0.4, 0.4] },
      ],
    },
  });
  assert.equal(cleanOverrides.length, 0, "clean doc already MS on backend should pass empty overrides for cache hit");
});

test("buildDocQuoteSummary formats concise quoted OCR snippets using backend butir_count schema", () => {
  assert.equal(typeof sp.buildDocQuoteSummary, "function");
  const slSummary = sp.buildDocQuoteSummary({
    doc_type: "surat_lamaran",
    checks: {
      tujuan_text: "Yth. Kepala Badan Pusat Statistik T.A. 2026",
      pernyataan_points: { butir_count: 11, extra_numbers: [] },
    },
    highlights: [{ severity: "TMS" }, { severity: "MS" }],
  });
  assert.match(slSummary, /Badan Pusat Statistik/);
  assert.match(slSummary, /11\/11/);
  assert.match(slSummary, /2 arsir/);

  const smpSummary = sp.buildDocQuoteSummary({
    doc_type: "transkrip_slta",
    checks: {
      non_slta_level: "SMP",
      title_ok: false,
      title_matched: "",
      bottom_stamp: true,
    },
    highlights: [{ severity: "TMS" }, { severity: "TMS" }],
  });
  assert.match(smpSummary, /BUKAN SLTA \(SMP\)/);
  assert.doesNotMatch(smpSummary, /Judul:/);
});
