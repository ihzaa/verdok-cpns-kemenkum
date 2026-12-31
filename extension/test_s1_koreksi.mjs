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

function loadRulesEngine() {
  const ctx = { window: {} };
  vm.runInNewContext(rulesEngineCode, ctx);
  return ctx.window.VerdokRulesEngine;
}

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
    this.checked = Boolean(attrs.checked);
    this.clicks = 0;
    this.classList = {
      _set: new Set((attrs.className || "").split(/\s+/).filter(Boolean)),
      contains(c) { return this._set.has(c); },
      add(c) { this._set.add(c); },
      remove(c) { this._set.delete(c); },
    };
    for (const [k, v] of Object.entries(attrs)) {
      if (["innerText", "textContent", "className", "hidden", "disabled", "dataset", "checked"].includes(k)) continue;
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
  click() { this.clicks += 1; }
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
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] || null;
  }
}

function loadContentHarness({ url, body }) {
  let listener = null;
  const document = {
    title: "SSCASN Verifikasi",
    body,
    documentElement: body,
    head: new StubEl("head"),
    createElement: (t) => new StubEl(t),
    getElementById: () => null,
    querySelectorAll: (s) => body.querySelectorAll(s),
    querySelector: (s) => body.querySelector(s),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const ctx = {
    window: {
      location: { href: url },
      addEventListener: () => {},
      removeEventListener: () => {},
      postMessage: () => {},
      getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1", position: "static" }),
    },
    document,
    MutationObserver: class { observe() {} disconnect() {} },
    URL,
    chrome: {
      runtime: {
        onMessage: { addListener: (fn) => { listener = fn; } },
        sendMessage: () => Promise.resolve({}),
      },
      storage: {
        local: { get: (_k, cb) => cb?.({}), set: () => {}, remove: () => {} },
      },
    },
    setTimeout,
    clearTimeout,
    console,
  };
  vm.runInNewContext(contentCode, ctx);
  const send = (msg) =>
    new Promise((resolve) => {
      listener(msg, {}, (resp) => resolve(resp));
    });
  return { send };
}

test("extractPageData ignores KOREKSI badge & date when scraping headerNama and scrapes koreksi_info", async () => {
  const bodyText = [
    "#3038119944482961 Verifikasi Administrasi",
    "RIZQI BAYU MUTADHO",
    "29-11-2026",
    "KOREKSI",
    "3578113103980004 -",
    "SURABAYA, Tgl Lahir Ijazah :31-03-1998 (28 Tahun 7 Bulan 29 Hari), Tgl Lahir KTP :31-03-1998 (28 Tahun 7 Bulan 29 Hari) Pria",
    "HASIL VERIFIKASI",
    "Verifikasi oleh IHZA AHMAD ABROR AMRULLAH 07-12-2026 10:22 TMS",
    "Alasan tidak lulus verifikasi :",
    "AKREDITASI: TIDAK MELAMPIRKAN BUKTI AKREDITASI PERGURUAN TINGGI DAN/ATAU PROGRAM STUDI PADA TAHUN KELULUSAN (HANYA MENGUNGGAH TRANSKRIP NILAI SAJA)",
    "Supervisi oleh MOHAMMAD AQSHAL FAKHRI 17-12-2026 05:52 Butuh Koreksi",
    "Alasan tidak lulus supervisi :",
    "tolong periksa lagi akreditasi (ini merupakan koreksi otomatis)",
  ].join("\n");

  const body = new StubEl("body", { innerText: bodyText });
  const badge = new StubEl("span", { innerText: "KOREKSI" });
  body.appendChild(badge);
  const trBtn = new StubEl("button", { innerText: "Transkrip Nilai" });
  body.appendChild(trBtn);

  const { send } = loadContentHarness({
    url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/Verifikator/detail/abc",
    body,
  });

  const resp = await send({ type: "EXTRACT_SSCASN_DATA" });
  assert.equal(resp.ok, true);
  assert.equal(resp.data.nama, "RIZQI BAYU MUTADHO");
  assert.equal(resp.data.koreksi_info.is_koreksi, true);
  assert.equal(resp.data.koreksi_info.is_koreksi_akreditasi, true);
  assert.match(resp.data.koreksi_info.alasan_supervisi, /koreksi otomatis/i);
  assert.match(resp.data.koreksi_info.alasan_verif_sebelumnya, /AKREDITASI/i);
});

test("extractPageData ignores compound status badges like SELESAI - MS / TMS and SUDAH - MS / TMS above NIK", async () => {
  const statusBadges = [
    "SELESAI - MS",
    "SELESAI - TMS",
    "SELESAI – MS",
    "SUDAH - MS",
    "SUDAH - TMS",
    "SELESAI MS",
    "TERVERIFIKASI - MS",
    "SUDAH DIVERIFIKASI - TMS",
    "SELESAI - MS (PERBAIKAN)",
    "SELESAI - BUTUH KOREKSI",
    "HASIL SUPERVISI - TMS",
    "DISETUJUI - MS",
    "DITOLAK - TMS",
    "RESET",
    "SIMPAN",
    "BELUM_VERIFIKASI",
  ];

  for (const badgeText of statusBadges) {
    const bodyText = [
      "#3038119944482999 Verifikasi Administrasi",
      "RIZKY NUR AYLA AZZURA PUTRI",
      "26-12-2026",
      badgeText,
      "1208196703080001 -",
      "PEMATANG SIANTAR, Tgl Lahir Ijazah :27-03-2008, Tgl Lahir KTP :27-03-2008 Perempuan",
    ].join("\n");
    const body = new StubEl("body", { innerText: bodyText });
    const { send } = loadContentHarness({
      url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/Verifikator/detail/selesai",
      body,
    });
    const resp = await send({ type: "EXTRACT_SSCASN_DATA" });
    assert.equal(resp.ok, true, `badge=${badgeText}`);
    assert.equal(resp.data.nama, "RIZKY NUR AYLA AZZURA PUTRI", `badge=${badgeText}`);
  }

  // Real applicant names containing status-like words or substrings must still pass
  for (const realName of ["SUDAHRI", "MUHAMMAD SELESAI", "MS. SARI DEWI", "SITI BARU PUTRI"]) {
    const bodyText = [
      "#3038119944482998 Verifikasi Administrasi",
      realName,
      "26-12-2026",
      "SELESAI - MS",
      "1208196703080001 -",
      "PEMATANG SIANTAR, Tgl Lahir Ijazah :27-03-2008, Tgl Lahir KTP :27-03-2008 Perempuan",
    ].join("\n");
    const body = new StubEl("body", { innerText: bodyText });
    const { send } = loadContentHarness({
      url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/Verifikator/detail/realname",
      body,
    });
    const resp = await send({ type: "EXTRACT_SSCASN_DATA" });
    assert.equal(resp.ok, true, `name=${realName}`);
    assert.equal(resp.data.nama, realName, `name=${realName}`);
  }

  // When a table field Nama KTP erroneously holds a status badge, fall back to headerNama
  {
    const bodyText = [
      "#3038119944482997 Verifikasi Administrasi",
      "RIZKY NUR AYLA AZZURA PUTRI",
      "26-12-2026",
      "SELESAI - TMS",
      "1208196703080001 -",
      "PEMATANG SIANTAR, Tgl Lahir Ijazah :27-03-2008, Tgl Lahir KTP :27-03-2008 Perempuan",
      "Nama KTP: SELESAI - TMS",
    ].join("\n");
    const body = new StubEl("body", { innerText: bodyText });
    const { send } = loadContentHarness({
      url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/Verifikator/detail/fallback",
      body,
    });
    const resp = await send({ type: "EXTRACT_SSCASN_DATA" });
    assert.equal(resp.ok, true);
    assert.equal(resp.data.nama, "RIZKY NUR AYLA AZZURA PUTRI");
  }
});

test("Mode Koreksi S-1 opens KOREKSI S-1 card directly without requiring filterActive and skips non-KOREKSI or SLTA", async () => {
  const body = new StubEl("body", { innerText: "Daftar Pelamar\nFilter Data: Klik di sini untuk memfilter data pelamar..." });
  const makeCard = ({ name, badgeText, formasi, nik, reg }) => {
    const card = new StubEl("div", {
      innerText: `${name}\n${badgeText || ""}\nFormasi Dilamar:\n${formasi}\nNIK:\n${nik}\nNomor Registrasi:\n${reg}\nVERIFIKASI`,
    });
    if (badgeText) card.appendChild(new StubEl("span", { innerText: badgeText }));
    const btn = new StubEl("button", { innerText: "VERIFIKASI" });
    card.appendChild(btn);
    body.appendChild(card);
    return { card, btn };
  };

  const cNonKoreksi = makeCard({
    name: "PELAMAR BIASA S1",
    badgeText: "",
    formasi: "Analis Kekayaan Intelektual Ahli Pertama | Kementerian Hukum",
    nik: "3326100101940001",
    reg: "3038117952854001",
  });
  const cSltaKoreksi = makeCard({
    name: "SLTA KOREKSI",
    badgeText: "KOREKSI",
    formasi: "Pengadministrasi Perkantoran | Kementerian Hukum",
    nik: "3326100101940002",
    reg: "3038117952854002",
  });
  const cKhususKoreksi = makeCard({
    name: "CUM LAUDE KOREKSI",
    badgeText: "KOREKSI",
    formasi: "⛔ KHUSUS Analis Kekayaan Intelektual Ahli Pertama | Kementerian Hukum",
    nik: "3326100101940003",
    reg: "3038117952854003",
  });
  cKhususKoreksi.card.classList.add("verdok-card-khusus");
  const cS1Koreksi = makeCard({
    name: "EDO TYAS HERILEKSONO",
    badgeText: "KOREKSI",
    formasi: "Analis Kekayaan Intelektual Ahli Pertama | Kementerian Hukum - Kantor Wilayah",
    nik: "3326100101940006",
    reg: "3038117952854009",
  });

  const { send } = loadContentHarness({
    url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/Verifikator/12345",
    body,
  });

  const stateResp = await send({
    type: "GET_SSCASN_PAGE_STATE",
    mode: "s1",
    targetJabatan: "ALL_S1",
    koreksiOnly: true,
  });
  assert.equal(stateResp.ok, true);
  assert.equal(stateResp.state.filterActive, true);
  assert.equal(stateResp.state.s1CardCount, 1);
  assert.equal(stateResp.state.topApplicantNik, "3326100101940006");

  const clickResp = await send({
    type: "CLICK_TOP_S1_VERIFIKASI",
    targetJabatan: "ALL_S1",
    koreksiOnly: true,
  });
  assert.equal(clickResp.ok, true);
  assert.equal(clickResp.nik, "3326100101940006");
  assert.equal(cS1Koreksi.btn.clicks, 1);
  assert.equal(cNonKoreksi.btn.clicks, 0);
  assert.equal(cSltaKoreksi.btn.clicks, 0);
  assert.equal(cKhususKoreksi.btn.clicks, 0);
});

test("sidepanel HTML and JS wire Mode Koreksi S-1 toggle and guarded Transkrip-focus skip logic", () => {
  assert.match(sidepanelHtml, /id="wrapS1KoreksiMode"/);
  assert.match(sidepanelHtml, /id="chkS1KoreksiMode"/);
  assert.match(sidepanelCode, /function isS1KoreksiModeActive\(/);
  assert.match(sidepanelCode, /koreksiInfo\.is_koreksi === true/);
  assert.match(sidepanelCode, /koreksiMentionsOtherDocs/);
  assert.match(sidepanelCode, /skipNonTranskripInKoreksi/);
  assert.match(sidepanelCode, /KOREKSI S-1 — Status Akreditasi/);
});

test("rules_engine aligns with Kepdirjendikti 96/B/KPT/2025, SK Dirdik Vokasi 27/D/M/2022, BKN 8625/2026, and PermenPANRB 19/2026", () => {
  const engine = loadRulesEngine();

  // 1. Kepdirjendikti 96/B/KPT/2025 hal. 22: Rekayasa <-> Teknik on S-1 academic positions
  for (const [jab, prodi] of [
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Rekayasa Mesin"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Rekayasa Komputer"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Rekayasa Mesin"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Rekayasa Industri"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Rekayasa Sipil"],
    ["Pranata Komputer Ahli Pertama", "S-1 Rekayasa Komputer"],
  ]) {
    const res = engine.checkProdi(jab, prodi, "S-1", RULES);
    assert.equal(res.severity, "MS", `Expected MS for ${jab} / ${prodi}, got ${res.severity}: ${res.title}`);
  }

  // 2. Surat Dinas BKN 8625/B-KS.04.01/SD/K/2026 explicit examples
  assert.equal(
    engine.checkProdi("Penelaah Teknis Kebijakan", "S-1 Sains Komunikasi", "S-1", RULES).severity,
    "MS"
  );
  assert.equal(
    engine.checkProdi("Penelaah Teknis Kebijakan", "S-1 Ilmu Hubungan Internasional", "S-1", RULES).severity,
    "MS"
  );
  assert.equal(
    engine.checkProdi("Pemeriksa Paten Ahli Pertama", "S-1 Agroekoteknologi", "S-1", RULES).severity,
    "MS"
  );

  // 3. Screenshot #2 regression (RIZQI BAYU MUTADHO): Bahasa dan Sastra Inggris <-> S-1 Sastra Inggris on Analis KI
  assert.equal(
    engine.isOfficialMsEquivalentPair(
      "Analis Kekayaan Intelektual Ahli Pertama",
      "BAHASA DAN SASTRA INGGRIS",
      "S-1 SASTRA INGGRIS",
      RULES
    ),
    true
  );
  assert.equal(
    engine.isOfficialMsEquivalentPair(
      "Analis Kekayaan Intelektual Ahli Pertama",
      "SAINS KOMUNIKASI",
      "S-1 ILMU KOMUNIKASI",
      RULES
    ),
    true
  );
  assert.equal(
    engine.isOfficialMsEquivalentPair(
      "Pemeriksa Paten Ahli Pertama",
      "REKAYASA MESIN",
      "S-1 TEKNIK MESIN",
      RULES
    ),
    true
  );

  // 4. Safety guards remain strict: explicit Col F TMS, PermenPANRB 19/2026 TMS 3n, wrong jenjang 3p, unrelated pairs
  assert.equal(
    engine.checkProdi("Pemeriksa Paten Ahli Pertama", "S-1 Rekayasa Hayati", "S-1", RULES).severity,
    "TMS"
  );
  const kiSyariah = engine.checkProdi("Analis Kekayaan Intelektual Ahli Pertama", "S-1 Hukum Ekonomi Syariah", "S-1", RULES);
  assert.equal(kiSyariah.severity, "TMS");
  assert.equal(kiSyariah.tms_id, "3n");
  assert.equal(
    engine.checkProdi("Analis Kekayaan Intelektual Ahli Pertama", "Sarjana Terapan Teknik Mesin", "S-1", RULES).tms_id,
    "3p"
  );
  assert.equal(
    engine.isOfficialMsEquivalentPair("Penelaah Teknis Kebijakan", "Ilmu Hukum", "S-1 Hukum", RULES),
    false
  );
  assert.equal(
    engine.isOfficialMsEquivalentPair("Analis Kekayaan Intelektual Ahli Pertama", "Desain Produk", "S-1 Desain Komunikasi Visual", RULES),
    false
  );

  // 5. SK Dirdik Vokasi 27/D/M/2022 & Kepdirjendikti 96/B/KPT/2025 same-rumpun Kompulir WARN guard
  const vokSiber = engine.checkProdi("Pranata Komputer Ahli Pertama", "D-IV Rekayasa Keamanan Siber", "D-IV", RULES);
  assert.equal(vokSiber.severity, "WARN");
  assert.equal(vokSiber.kompulir_status, "bkn_8625_ref");

  const vokPdi = engine.checkProdi("Pengolah Data dan Informasi", "D-III Teknologi Komputer", "D-III", RULES);
  assert.equal(vokPdi.severity, "WARN");
  assert.equal(vokPdi.kompulir_status, "bkn_8625_ref");

  const s1Rpl = engine.checkProdi("Pranata Komputer Ahli Pertama", "S-1 Rekayasa Perangkat Lunak", "S-1", RULES);
  assert.equal(s1Rpl.severity, "WARN");
  assert.equal(s1Rpl.kompulir_status, "bkn_8625_ref");

  // Wrong jenjang on S-1-only jabatan still TMS even if it is an official SK Vokasi prodi
  const vokOnS1Only = engine.checkProdi("Analis Kekayaan Intelektual Ahli Pertama", "D-IV Rekayasa Keamanan Siber", "D-IV", RULES);
  assert.equal(vokOnS1Only.severity, "TMS");

  // Auto-TMS dropdown must NEVER auto-select on WARN bkn_8625_ref
  const autoTmsWarn = engine.evaluateTranskripAutoTmsReason({
    prodiCheck: vokSiber,
    transkripData: { ok: true, corrupt: false, findings: [] },
  });
  assert.equal(autoTmsWarn.select, false);

  // 6. Full Kepdirjendikti 96/B/KPT/2025 & SK Dirdik Vokasi 27/D/M/2022 alignment regressions
  // Same-row synonym No. 472 Ilmu atau Sains Biomedis (S) -> MS on Pemeriksa Paten
  const patenBiomed = engine.checkProdi("Pemeriksa Paten Ahli Pertama", "S-1 Sains Biomedis", "S-1", RULES);
  assert.equal(patenBiomed.severity, "MS");

  // S-1 Ilmu Hukum on Penelaah Teknis Kebijakan stays TMS per Excel (not added to synonym/rumpun)
  const penelaahIlmuHukum = engine.checkProdi("Penelaah Teknis Kebijakan", "S-1 Ilmu Hukum", "S-1", RULES);
  assert.equal(penelaahIlmuHukum.severity, "TMS");
  assert.equal(penelaahIlmuHukum.tms_id, "3m");

  // S-1 Hukum Syariah (No. 527, S): WARN Kompulir on Perancang/Analis Hukum/Penyuluh Hukum, TMS 3n on Analis KI/Pemeriksa Merek
  for (const jab of [
    "Perancang Peraturan Perundang-undangan Ahli Pertama",
    "Analis Hukum Ahli Pertama",
    "Penyuluh Hukum Ahli Pertama",
  ]) {
    const res = engine.checkProdi(jab, "S-1 Hukum Syariah", "S-1", RULES);
    assert.equal(res.severity, "WARN", `Expected WARN for ${jab} / S-1 Hukum Syariah`);
    assert.equal(res.kompulir_status, "bkn_8625_ref");
  }
  for (const jab of ["Analis Kekayaan Intelektual Ahli Pertama", "Pemeriksa Merek Ahli Pertama"]) {
    const res = engine.checkProdi(jab, "S-1 Hukum Syariah", "S-1", RULES);
    assert.equal(res.severity, "TMS", `Expected TMS 3n for ${jab} / S-1 Hukum Syariah`);
    assert.equal(res.tms_id, "3n");
  }

  // Expanded S-1 & D-IV same-rumpun WARN Kompulir coverage across all relevant jabatan
  for (const [jab, prodi, jenj] of [
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Statistika Terapan", "S-1"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Desain Interior", "S-1"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Seni Rupa", "S-1"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Biokimia", "S-1"],
    ["Analis Kekayaan Intelektual Ahli Pertama", "S-1 Hubungan Masyarakat", "S-1"],
    ["Pemeriksa Desain Industri Ahli Pertama", "S-1 Desain Interior", "S-1"],
    ["Pemeriksa Desain Industri Ahli Pertama", "S-1 Fotografi", "S-1"],
    ["Penelaah Teknis Kebijakan", "S-1 Hubungan Masyarakat", "S-1"],
    ["Penelaah Teknis Kebijakan", "S-1 Ekonomi Koperasi", "S-1"],
    ["Penelaah Teknis Kebijakan", "S-1 Ekonomi Sumber Daya", "S-1"],
    ["Penelaah Teknis Kebijakan", "S-1 Administrasi Bisnis", "S-1"],
    ["Penelaah Teknis Kebijakan", "S-1 Kesejahteraan Sosial", "S-1"],
    ["Penelaah Teknis Kebijakan", "D-IV Akuntansi Perpajakan", "D-IV"],
    ["Penelaah Teknis Kebijakan", "D-IV Keuangan Publik", "D-IV"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Agronomi", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Sains Hewan", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Teknologi Pascapanen", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Rekayasa Sumber Daya Air", "S-1"],
    ["Pemeriksa Paten Ahli Pertama", "S-1 Teknik Robotika dan Kecerdasan Buatan", "S-1"],
    ["Pranata Komputer Ahli Pertama", "S-1 Informatika Medis", "S-1"],
    ["Pranata Komputer Ahli Pertama", "D-IV Kecerdasan Buatan dan Robotik", "D-IV"],
    ["Pranata Komputer Ahli Pertama", "D-IV Sistem Informasi Bisnis", "D-IV"],
    ["Pranata Komputer Ahli Pertama", "D-IV Sistem Siber-Fisik", "D-IV"],
    ["Penata Kelola Informatika Sistem Pemerintahan Berbasis Elektronik (SPBE) Ahli Pertama", "D-IV Teknologi Rekayasa Perangkat Lunak", "D-IV"],
    ["Penata Kelola Informatika Sistem Pemerintahan Berbasis Elektronik (SPBE) Ahli Pertama", "D-IV Teknologi Rekayasa Komputer", "D-IV"],
    ["Pengolah Data dan Informasi", "D-III Kearsipan", "D-III"],
    ["Pengolah Data dan Informasi", "D-III Manajemen Aset", "D-III"],
  ]) {
    const res = engine.checkProdi(jab, prodi, jenj, RULES);
    assert.equal(res.severity, "WARN", `Expected WARN for ${jab} / ${prodi}, got ${res.severity}: ${res.title}`);
    assert.equal(res.kompulir_status, "bkn_8625_ref", `Expected bkn_8625_ref for ${jab} / ${prodi}`);
  }

  // SK Vokasi wrong-jenjang entries removed from OFFICIAL_RUMPUN_KOMPULIR_SPECS must NOT trigger bkn_8625_ref
  for (const [jab, prodi, jenj, expectedTms] of [
    ["Pranata Komputer Ahli Pertama", "D-IV Rekayasa Teknologi Informasi", "D-IV", "3m"],
    ["Pranata Komputer Ahli Pertama", "D-IV Rekayasa Perangkat Lunak Aplikasi", "D-IV", "3m"],
    ["Penelaah Teknis Kebijakan", "D-IV Akuntansi", "D-IV", "3p"],
    ["Penelaah Teknis Kebijakan", "D-IV Administrasi Publik", "D-IV", "3p"],
    ["Penelaah Teknis Kebijakan", "D-IV Administrasi Keuangan Publik", "D-IV", "3m"],
    ["Pengolah Data dan Informasi", "D-III Analisis Keuangan", "D-III", "3m"],
    ["Pengolah Data dan Informasi", "D-III Akuntansi Bisnis Digital", "D-III", "3m"],
    ["Pengolah Data dan Informasi", "D-III Pengujian Perangkat Lunak", "D-III", "3m"],
    ["Pengolah Data dan Informasi", "D-III Manajemen Basis Data", "D-III", "3m"],
  ]) {
    const res = engine.checkProdi(jab, prodi, jenj, RULES);
    assert.equal(res.severity, "TMS", `Expected TMS for wrong-jenjang Vokasi entry ${jab} / ${prodi}, got ${res.severity}`);
    assert.equal(res.tms_id, expectedTms, `Expected ${expectedTms} for ${jab} / ${prodi}, got ${res.tms_id}`);
  }
});
