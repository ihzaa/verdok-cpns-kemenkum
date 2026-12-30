/**
 * Pure JS deterministic rule engine for CPNS Kemenkum 2026.
 * Mirrors Juknis Bab II (Batas Usia), Bab IV (Kriteria MS/TMS), Bab VI (Jabatan),
 * and Template Penolakan TMS + KOMPULIR KUALDIK.
 */

(typeof window !== "undefined" ? window : globalThis).VerdokRulesEngine = (function () {
  const CUTOFF_DATE = { year: 2026, month: 11, day: 27 }; // 27 November 2026

  function parseIsoDate(str) {
    if (!str) return null;
    const m = str.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return null;
    return { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
  }

  function calcExactAgeOnCutoff(dobIso) {
    const dob = parseIsoDate(dobIso);
    if (!dob) return null;
    let years = CUTOFF_DATE.year - dob.year;
    let months = CUTOFF_DATE.month - dob.month;
    let days = CUTOFF_DATE.day - dob.day;

    if (days < 0) {
      months -= 1;
      // Days in previous month (October 2026 has 31 days)
      const prevMonthDays = new Date(CUTOFF_DATE.year, CUTOFF_DATE.month - 1, 0).getDate();
      days += prevMonthDays;
    }
    if (months < 0) {
      years -= 1;
      months += 12;
    }
    return { years, months, days };
  }

  function checkUsia(tglKtpIso, tglIjazahIso, jenjang, rules) {
    const results = [];
    const spec = rules.batas_usia[jenjang] || rules.batas_usia["S-1"];

    // Trap #1 (Slide 9): Pelamar input manual Tgl Lahir Ijazah berbeda dengan KTP
    if (tglKtpIso && tglIjazahIso && tglKtpIso !== tglIjazahIso) {
      let ijazahAgeNote = "";
      if (tglIjazahIso < spec.min_tgl_lahir || tglIjazahIso > spec.max_tgl_lahir) {
        const ijAge = calcExactAgeOnCutoff(tglIjazahIso);
        const ijLabel = ijAge ? `${ijAge.years} thn ${ijAge.months} bln ${ijAge.days} hr` : tglIjazahIso;
        ijazahAgeNote = ` PERHATIAN: Tgl Lahir Ijazah (${tglIjazahIso} / ${ijLabel}) melampaui batas usia jenjang ${jenjang} (TMS)!`;
      }
      results.push({
        severity: "WARN",
        title: "PERBEDAAN Tgl Lahir KTP vs Ijazah!",
        detail: `KTP: ${tglKtpIso} vs Ijazah (inputan SSCASN): ${tglIjazahIso}. Cek langsung pada scan e-KTP & Transkrip/Ijazah asli!${ijazahAgeNote}`,
        tms_id: "",
      });
    }

    const effectiveDob = tglKtpIso || tglIjazahIso;
    if (!effectiveDob) {
      return [
        {
          severity: "INFO",
          title: "Tanggal Lahir Belum Diisi",
          detail: "Isi Tgl Lahir KTP/Ijazah atau klik 'Baca dari Halaman SSCASN'.",
          tms_id: "",
        },
      ];
    }

    const age = calcExactAgeOnCutoff(effectiveDob);
    const ageLabel = age ? `${age.years} thn ${age.months} bln ${age.days} hr` : "-";

    // Compare ISO date strings directly against official Juknis Bab II ranges
    if (effectiveDob < spec.min_tgl_lahir) {
      results.push({
        severity: "TMS",
        title: `USIA TMS (Terlalu Tua) — ${ageLabel} per 27 Nov 2026`,
        detail: `Jenjang ${jenjang} maksimal ${spec.max_tahun} thn (lahir minimal ${spec.min_tgl_lahir}). PENTING: Alasan TMS usia diinput di field TRANSKRIP NILAI / DAFTAR NILAI!`,
        tms_id: spec.tms_template_id,
      });
    } else if (effectiveDob > spec.max_tgl_lahir) {
      results.push({
        severity: "TMS",
        title: `USIA TMS (Belum 18 Tahun) — ${ageLabel} per 27 Nov 2026`,
        detail: `Minimal 18 thn per 27 Nov 2026 (lahir maksimal ${spec.max_tgl_lahir}). PENTING: Alasan TMS usia diinput di field TRANSKRIP NILAI / DAFTAR NILAI!`,
        tms_id: spec.tms_template_id,
      });
    } else {
      results.push({
        severity: "MS",
        title: `USIA MS — ${ageLabel} per 27 Nov 2026`,
        detail: `Memenuhi syarat jenjang ${jenjang} (${spec.min_tahun}–${spec.max_tahun} thn). Abaikan jika sistem SSCASN menampilkan lebih beberapa hari karena tanggal melamar.`,
        tms_id: "",
      });
    }

    return results;
  }

  const TEKNIK_ABBR_RE =
    /(?<![a-z.])(?:t|tek|tekn)(?:\s*\.\s*|\s+)(?=(?:informatika(?!\s+multimedia\s+digital\b)|sipil|mesin|elektro|industri|kimia|komputer|lingkungan|arsitektur|fisika|geologi|geofisika|geodesi|geomatika|pertambangan|perminyakan|metalurgi|material|nuklir|kelautan|perkapalan|penerbangan|dirgantara|aeronautika|pesawat|telekomunikasi|mekatronika|biomedis|biomedik|biosistem|bioproses|konstruksi|tekstil|tenaga|energi|pembangkit|perancangan|pengairan|otomasi|automasi|robotika|instrumentasi|planologi|multimedia|sistem|manufaktur|logistik|keselamatan|grafika|perkeretaapian|sumber\s*daya|kosmetik|bioenergi|transportasi|infrastruktur|kehutanan)\b)/gi;

  function expandProdiAbbreviations(str) {
    return String(str || "").replace(TEKNIK_ABBR_RE, "teknik ");
  }

  function normalizeProdi(str) {
    return expandProdiAbbreviations(
      (str || "")
        .toLowerCase()
        .replace(/['’`]/g, "")
        .replace(/\bsyarah\b/g, "syariah")
        .replace(/\bprogram\s+studi\b/g, " ")
        .replace(/\bprodi\b/g, " ")
        .replace(/\bprogram\s+(?=(?:sarjana|magister|diploma|strata|s-?[12]|d-?(?:iii|iv|3|4))\b)/g, " ")
        .replace(/\bsarjana\s+terapan\b/g, "d-iv")
        .replace(/\bsarjana\b/g, "s-1")
        .replace(/\bmagister\b/g, "s-2")
        .replace(/\bs1\b/g, "s-1")
        .replace(/\bs2\b/g, "s-2")
        .replace(/\bd3\b/g, "d-iii")
        .replace(/\bd-3\b/g, "d-iii")
        .replace(/\bd4\b/g, "d-iv")
        .replace(/\bd-4\b/g, "d-iv")
        .replace(/\bstrata\s*(?:1|satu)\b/g, "s-1")
        .replace(/\bstrata\s*(?:2|dua)\b/g, "s-2")
        .replace(/\bdiploma\s*(?:iii|3|tiga)\b/g, "d-iii")
        .replace(/\bdiploma\s*(?:iv|4|empat)\b/g, "d-iv")
        .replace(/&/g, " dan ")
        .replace(/\bsumber\s+daya\b/g, "sumberdaya")
        .replace(/\bagro\s+teknologi\b/g, "agroteknologi")
    )
      .replace(/[().,/"-]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function stripJenjangPrefix(normStr) {
    return normStr.replace(/^(?:(?:s 1|s 2|d iii|d iv|slta)(?:\s+|$))+/, "").trim();
  }

  function extractReqJenjang(p) {
    const s = String(p || "")
      .trim()
      .replace(/^(?:program\s+studi|prodi)\s+/i, "")
      .replace(/^program\s+(?=(?:sarjana|magister|diploma|strata|s-?[12]|d-?(?:iii|iv|3|4))\b)/i, "");
    if (/^sarjana\s+terapan\b/i.test(s)) return "D-IV";
    if (/^(?:s-?1|strata\s*(?:1|satu)|sarjana)\b/i.test(s)) return "S-1";
    if (/^(?:s-?2|strata\s*(?:2|dua)|magister)\b/i.test(s)) return "S-2";
    if (/^(?:d-?iii|d-?3|diploma\s*(?:iii|3|tiga))\b/i.test(s)) return "D-III";
    if (/^(?:d-?iv|d-?4|diploma\s*(?:iv|4|empat))\b/i.test(s)) return "D-IV";
    if (/^slta\b/i.test(s)) return "SLTA";
    return "";
  }

  const NON_ALT_PAREN_RE = /^(?:cek\b|s\.?[a-z.]+|m\.?[a-z.]+|thp|kpi|mmsi|m\.?m\.?p?\.?t?\.?|[a-z]\.[a-z.]+)$/i;

  function expandProdiMatchVariants(rawEntry, mode = "ms") {
    let entry = String(rawEntry || "").replace(/\s+/g, " ").trim().replace(/[ ,;]+$/, "");
    while (entry.endsWith("))") && (entry.match(/\)/g) || []).length > (entry.match(/\(/g) || []).length) {
      entry = entry.slice(0, -1);
    }
    const body = entry.replace(/^(?:S-?[12]|D-?(?:III|IV|3|4)|SLTA)\s+/i, "").trim();
    if (!body) return [];

    const rawForms = [body];
    const addUnique = (arr, val) => {
      const cleaned = String(val || "").trim().replace(/^[ ,;/]+|[ ,;/]+$/g, "");
      if (cleaned && !arr.includes(cleaned)) arr.push(cleaned);
    };

    // 1. Strip parenthetical notes/acronyms/degrees from official Excel labels
    //    (e.g. '(THP)', '(MMSI)', '(M.M.)', '(S.E.)', '(cek kembali gelar)')
    const parenContents = [];
    body.replace(/\(([^()]+)\)/g, (_, inner) => {
      parenContents.push(inner);
      return "";
    });
    const noParen = body.replace(/\s*\([^()]*\)/g, "").trim();
    addUnique(rawForms, noParen);
    for (const pc of parenContents) {
      const pcClean = pc.trim().replace(/^[ ,;.]+|[ ,;.]+$/g, "");
      if (
        pcClean.length >= 5 &&
        !pcClean.includes(".") &&
        !NON_ALT_PAREN_RE.test(pcClean) &&
        !/\b(?:cek|gelar|kembali)\b/i.test(pcClean)
      ) {
        addUnique(rawForms, pcClean);
      }
    }

    // 2. Phrase-level slash alternatives (e.g. 'Hukum Keluarga Islam / Ahwal Syakhshiyah')
    const expanded1 = [];
    for (const f of rawForms) {
      addUnique(expanded1, f);
      if (/\s\/\s|\s\/|\/\s/.test(f)) {
        for (const part of f.split(/\s*\/\s+/)) addUnique(expanded1, part);
        for (const part of f.split(/\s+\/\s*/)) addUnique(expanded1, part);
      }
    }

    // 3. Word-level slash alternatives (e.g. 'Teknik/Teknologi Industri Pertanian', 'Perairan/Perikanan')
    const expanded2 = [];
    for (const f of expanded1) {
      addUnique(expanded2, f);
      const m = f.match(/\b([A-Za-z]+)\/([A-Za-z]+)\b/);
      if (m && m.index !== undefined) {
        const pre = f.slice(0, m.index);
        const post = f.slice(m.index + m[0].length);
        addUnique(expanded2, `${pre}${m[1]}${post}`);
        addUnique(expanded2, `${pre}${m[2]}${post}`);
      }
    }

    // 4. Word-level 'atau' alternatives (e.g. 'Ilmu atau Sains Manajemen')
    const expanded3 = [];
    for (const f of expanded2) {
      addUnique(expanded3, f);
      const m = f.match(/\b([A-Za-z]+)\s+atau\s+([A-Za-z]+)\b/i);
      if (m && m.index !== undefined) {
        const pre = f.slice(0, m.index);
        const post = f.slice(m.index + m[0].length);
        addUnique(expanded3, `${pre}${m[1]}${post}`);
        addUnique(expanded3, `${pre}${m[2]}${post}`);
      }
    }

    // 5. Excel quirks: missing slash before Siyasah in HTN entries (both MS & TMS),
    //    plus TMS-specific comma-appended school names, campus notes "- di ...", and typos Bussiness/Konversi.
    const expanded4 = [...expanded3];
    for (const f of expanded3) {
      const mHtn = f.match(/^(Hukum Tata Negara)\s+(Siyasah\b.*)$/i);
      if (mHtn) {
        addUnique(expanded4, mHtn[1]);
        addUnique(expanded4, mHtn[2]);
      }
    }
    if (mode === "tms") {
      for (const f of expanded3) {
        if (f.includes(",")) {
          const head = f.split(",", 1)[0].trim();
          if (head.split(/\s+/).filter(Boolean).length >= 2) {
            addUnique(expanded4, head);
          }
        }
        if (/\s+-\s+di\b/i.test(f)) {
          addUnique(expanded4, f.replace(/\s+-\s+di\b.*$/i, "").trim());
        }
      }
      for (const f of [...expanded4]) {
        if (/\bbussiness\b/i.test(f)) {
          const fixedBiz = f.replace(/\bbussiness\b/gi, "Business");
          addUnique(expanded4, fixedBiz);
          if (/\bmaster\s+business\s+administration\b/i.test(fixedBiz)) {
            addUnique(expanded4, fixedBiz.replace(/\bmaster\s+business\s+administration\b/gi, "Master of Business Administration"));
          }
        }
        if (/\bkonversi\b/i.test(f)) {
          addUnique(expanded4, f.replace(/\bkonversi\b/gi, "Konvensi"));
        }
        if (/\bgeomatika\b/i.test(f)) {
          addUnique(expanded4, f.replace(/\bgeomatika\b/gi, "Geometika"));
        }
        if (/\bmekanisasi\b/i.test(f)) {
          addUnique(expanded4, f.replace(/\bmekanisasi\b/gi, "Mekanisme"));
        }
      }
    }

    const variants = [];
    for (const f of expanded4) {
      const nb = stripJenjangPrefix(normalizeProdi(f));
      if (!nb || /\bcek\s+kembali\b/.test(nb)) continue;
      if (!variants.includes(nb)) variants.push(nb);
    }
    return variants;
  }

  function normalizeJabatanName(str) {
    return String(str || "")
      .toLowerCase()
      .replace(/sistem\s+pemerintahan\s+berbasis\s+elektronik\s*\(\s*spbe\s*\)/g, "spbe")
      .replace(/sistem\s+pemerintahan\s+berbasis\s+elektronik/g, "spbe")
      .replace(/[().,/'"-]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function findJabatanRule(rules, jabatanName) {
    if (!rules || !Array.isArray(rules.jabatan) || !jabatanName) return null;
    const exact = rules.jabatan.find((j) => j.jabatan === jabatanName);
    if (exact) return exact;
    const target = normalizeJabatanName(jabatanName);
    if (!target) return null;
    return rules.jabatan.find((j) => normalizeJabatanName(j.jabatan) === target) || null;
  }

  function getS1JabatanList(rules) {
    if (!rules || !Array.isArray(rules.jabatan)) return [];
    return rules.jabatan.filter((j) =>
      Array.isArray(j.prodi_ms) && j.prodi_ms.some((p) => /^s-?1\b/i.test(String(p || "").trim()))
    );
  }

  function isS1Jabatan(rules, jabatanName) {
    const jab = findJabatanRule(rules, jabatanName);
    if (!jab) return false;
    return Array.isArray(jab.prodi_ms) && jab.prodi_ms.some((p) => /^s-?1\b/i.test(String(p || "").trim()));
  }

  function inferJenjangFromProdi(pendidikan) {
    const s = String(pendidikan || "").toUpperCase();
    if (!s.trim()) return "";
    if (/\bS-?2\b|MAGISTER|STRATA\s*(?:2|DUA)/.test(s)) return "S-2";
    if (/\bD-?IV\b|\bD-?4\b|DIPLOMA\s*(?:IV|4|EMPAT)|SARJANA\s+TERAPAN/.test(s)) return "D-IV";
    if (/\bD-?III\b|\bD-?3\b|DIPLOMA\s*(?:III|3|TIGA)/.test(s)) return "D-III";
    if (/\bSMA\b|\bSMK\b|\bSTM\b|\bSMU\b|\bMA\b|\bMAK\b|MADRASAH\s+ALIYAH|SEKOLAH\s+MENENGAH|\bPAKET\s*C\b|\bSLTA\b/.test(s)) return "SLTA";
    if (/\bS-?1\b|SARJANA|STRATA\s*(?:1|SATU)/.test(s)) return "S-1";
    return "";
  }

  // Official same-row nomenclature synonyms from Kepdirjendikti No. 96/B/KPT/2025 & Surat Dinas BKN No. 8625/B-KS.04.01/SD/K/2026
  const OFFICIAL_SAME_ROW_SYNONYM_GROUPS = [
    ["ilmu komunikasi", "sains komunikasi", "komunikasi"],
    ["ilmu hubungan internasional", "hubungan internasional"],
    ["ilmu politik", "sains politik"],
    ["ilmu pemerintahan", "studi pemerintahan"],
    ["agroekoteknologi", "agroteknologi"],
    ["ilmu perikanan", "sains perikanan", "perikanan"],
    ["ilmu ekonomi", "ekonomi"],
    ["ilmu akuntansi", "sains akuntansi", "akuntansi"],
    ["ilmu manajemen", "sains manajemen", "manajemen"],
    ["ilmu lingkungan", "sains lingkungan"],
    ["ilmu kelautan", "sains kelautan"],
    ["ilmu pangan", "sains pangan"],
    ["ilmu biomedis", "sains biomedis"],
    ["ilmu pertanian", "sains pertanian"],
    ["ilmu tanah", "sains tanah"],
    ["manajemen pajak", "administrasi pajak"],
    ["informatika medis", "informatika kesehatan"],
    ["ilmu komputer", "informatika", "ilmu informatika"],
    ["ilmu administrasi publik", "administrasi publik", "ilmu administrasi negara", "administrasi negara"],
  ];

  // Additional nomenclature groups accepted for cross-checking OCR vs SSCASN ONLY when BOTH sides are already MS on the jabatan
  const OFFICIAL_BOTH_MS_EQUIV_GROUPS = [
    [
      "bahasa inggris",
      "sastra inggris",
      "bahasa dan sastra inggris",
      "sastra dan bahasa inggris",
      "bahasa dan kebudayaan inggris",
    ],
    ["teknik informatika", "informatika", "ilmu informatika", "ilmu komputer"],
  ];

  // Kepdirjendikti No. 96/B/KPT/2025 Lampiran I hal. 19 (PDF hal. 22): "Rekayasa (masih bisa menggunakan kata TEKNIK)" (Akademik S-1/S-2)
  function getTeknikRekayasaCounterpart(bareNorm, jenjang = "") {
    const j = String(jenjang || "").trim().toUpperCase();
    if (j && j !== "S-1" && j !== "S-2") return "";
    const s = String(bareNorm || "").trim();
    if (/^rekayasa\s+\S/.test(s)) return s.replace(/^rekayasa\s+/, "teknik ");
    if (/^teknik\s+\S/.test(s)) return s.replace(/^teknik\s+/, "rekayasa ");
    return "";
  }

  function getOfficialNomenclatureCounterparts(bareNorm, jenjang = "") {
    const out = [];
    const add = (v) => {
      if (v && v !== bareNorm && !out.includes(v)) out.push(v);
    };
    const tr = getTeknikRekayasaCounterpart(bareNorm, jenjang);
    if (tr) add(tr);
    for (const grp of OFFICIAL_SAME_ROW_SYNONYM_GROUPS) {
      if (grp.includes(bareNorm)) {
        for (const item of grp) add(item);
      }
    }
    return out;
  }

  // Same-rumpun official prodi candidates from SK Dirdik Vokasi No. 27/D/M/2022 & Kepdirjendikti No. 96/B/KPT/2025
  // that are NOT yet decided MS/TMS in KOMPULIR KUALDIK -> WARN PERLU KOMPULIR (Surat BKN 8625/B-KS.04.01/SD/K/2026)
  // All entries match normalizeProdi() output (lowercase, no punctuation, 'sumber daya' -> 'sumberdaya')
  // and strictly match the official jenjang column (S for S-1, S.Tr for D-IV, D.Tiga for D-III).
  const OFFICIAL_RUMPUN_KOMPULIR_SPECS = [
    {
      jabRe: /pranata\s+komputer|penata\s+kelola\s+informatika/i,
      jenjang: "D-IV",
      source: "SK Dirdik Vokasi No. 27/D/M/2022",
      prodis: [
        // Sub-rumpun 8 Komputer (hal. 10-11, S.Tr)
        "keamanan sistem informasi",
        "keamanan sistem informasi keimigrasian",
        "kecerdasan buatan dan robotik",
        "rekayasa keamanan siber",
        "sistem informasi kota cerdas",
        "teknologi permainan",
        "teknologi rekayasa komputer grafis",
        "teknologi rekayasa multimedia",
        "teknologi rekayasa multimedia grafis",
        "teknologi rekayasa perangkat lunak",
        // Sub-rumpun Rekayasa Komputer & Telekomunikasi (hal. 22 & 27, S.Tr)
        "teknologi rekayasa jaringan",
        "teknologi rekayasa informatika industri",
        "teknologi rekayasa komputer",
        "teknologi rekayasa jaringan telekomunikasi",
        // Jejaring Keilmuan Multi/Inter/Transdisiplin (hal. 33, S.Tr)
        "sains data terapan",
        "sistem informasi bisnis",
        "sistem siber fisik",
      ],
    },
    {
      jabRe: /pranata\s+komputer|penata\s+kelola\s+informatika|analis\s+kekayaan\s+intelektual/i,
      jenjang: "S-1",
      source: "Kepdirjendikti No. 96/B/KPT/2025",
      prodis: [
        // Sub-rumpun 17 Komputer (hal. 10, S)
        "rekayasa perangkat lunak",
        "rekayasa sistem komputer",
        "sistem dan teknologi informasi",
        // Sub-rumpun 34 Rekayasa & Jejaring Keilmuan (hal. 21, 27-28, S)
        "sains data",
        "sains data spasial",
        "ilmu komputasi",
        "sains komputasi",
        "informatika medis",
        "informatika kesehatan",
        "teknik robotika dan kecerdasan buatan",
        "rekayasa robotika dan kecerdasan buatan",
      ],
    },
    {
      jabRe: /perancang\s+peraturan\s+perundang\s+undangan|analis\s+hukum|penyuluh\s+hukum/i,
      jenjang: "S-1",
      source: "Kepdirjendikti No. 96/B/KPT/2025",
      prodis: [
        // Sub-rumpun 47 Hukum (hal. 25, No. 527, S)
        "hukum syariah",
      ],
    },
    {
      jabRe: /pengolah\s+data\s+dan\s+informasi/i,
      jenjang: "D-III",
      source: "SK Dirdik Vokasi No. 27/D/M/2022",
      prodis: [
        // Sub-rumpun 8 Komputer, Rekayasa Komputer & Jejaring (hal. 10, 22, 33, D.Tiga)
        "teknologi informasi",
        "teknologi komputer",
        "teknologi komputer grafis",
        "rekayasa perangkat lunak aplikasi",
        "sistem informasi akuntansi",
        "perancangan permainan",
        "teknologi permainan",
        // Sub-rumpun 16 Manajemen, 18 Adm Bisnis, 19 Bisnis, 32 Sains Informasi (hal. 15-16, 30, D.Tiga)
        "administrasi perkantoran keimigrasian",
        "manajemen aset",
        "manajemen industri",
        "perbankan dan keuangan",
        "bisnis internasional",
        "koperasi",
        "kearsipan",
        "perpustakaan",
      ],
    },
    {
      jabRe: /penelaah\s+teknis\s+kebijakan/i,
      jenjang: "D-IV",
      source: "SK Dirdik Vokasi No. 27/D/M/2022",
      prodis: [
        // Sub-rumpun 15 Akuntansi (hal. 15, S.Tr)
        "akuntansi bisnis digital",
        "akuntansi perpajakan",
        "akuntansi lembaga keuangan syariah",
        // Sub-rumpun 3 Sosial, 4 Ekonomi, 16 Manajemen, 35 Urusan Publik (hal. 9, 15, 30, S.Tr)
        "analisis keuangan",
        "keuangan publik",
        "manajemen keuangan sektor publik",
        "manajemen aset sektor publik",
        "manajemen sumberdaya manusia sektor publik",
        "administrasi pemerintahan daerah",
        "studi kebijakan publik",
        "politik indonesia terapan",
      ],
    },
    {
      jabRe: /penelaah\s+teknis\s+kebijakan/i,
      jenjang: "S-1",
      source: "Kepdirjendikti No. 96/B/KPT/2025",
      prodis: [
        // Sub-rumpun 32 Ilmu/Sains Komunikasi (hal. 15, S)
        "hubungan masyarakat",
        "jurnalistik",
        "kajian film televisi dan media",
        "komunikasi pembangunan",
        "manajemen komunikasi",
        "periklanan",
        // Sub-rumpun 7 Ekonomi (hal. 7, S; Ekonomi Syariah & Ekonomi SDL tetap Col F TMS)
        "ekonomi koperasi",
        "ekonomi sumberdaya",
        "ekonomi keuangan dan perbankan",
        "ekonomi dan keuangan islam",
        "keuangan islam",
        // Sub-rumpun 28 Manajemen & 30 Administrasi Bisnis (hal. 14, S; Manajemen Bisnis/Pemasaran/Syariah tetap Col F TMS)
        "manajemen bisnis internasional",
        "manajemen pajak",
        "administrasi pajak",
        "manajemen retail",
        "administrasi bisnis",
        // Sub-rumpun 49 Urusan Publik & 6 Sosial (hal. 5-7, 26, S)
        "kebijakan pendidikan",
        "kesejahteraan sosial",
        "pembangunan sosial",
        "pembangunan wilayah",
        "sosiologi",
        "kriminologi",
        "studi pertahanan",
      ],
    },
    {
      jabRe: /analis\s+kekayaan\s+intelektual|penerjemah/i,
      jenjang: "S-1",
      source: "Kepdirjendikti No. 96/B/KPT/2025",
      prodis: ["linguistik terapan bahasa inggris", "kajian inggris"],
    },
    {
      jabRe: /analis\s+kekayaan\s+intelektual/i,
      jenjang: "S-1",
      source: "Kepdirjendikti No. 96/B/KPT/2025",
      prodis: [
        // Sub-rumpun 19 Matematika/Statistika (hal. 11, No. 211, S)
        "statistika terapan",
        // Sub-rumpun 26 Desain (hal. 13, S)
        "desain interaktif",
        "desain interior",
        "desain mode",
        // Sub-rumpun 1 Seni (hal. 1-2, S; Televisi dan Film tetap Col F TMS)
        "seni rupa",
        "kriya",
        "etnomusikologi",
        "seni intermedia",
        "seni pertunjukan",
        "seni karawitan",
        "fotografi",
        "konservasi seni",
        "sejarah seni",
        // Sub-rumpun 32 Ilmu/Sains Komunikasi (hal. 15, S; Manajemen Komunikasi sudah MS)
        "hubungan masyarakat",
        "jurnalistik",
        "komunikasi pembangunan",
        "periklanan",
        // Sub-rumpun 10 Kimia & 13 Biologi (hal. 8-9, S; Biologi Terapan sudah MS)
        "biokimia",
        "mikrobiologi",
        "entomologi",
        "biosains hewan",
        // Sub-rumpun 34 Rekayasa rumpun Mesin/Elektro (hal. 19-21, S; Tenaga Listrik/Telekomunikasi/Elektro Industri tetap Col F TMS)
        "rekayasa manufaktur",
        "teknik manufaktur",
        "rekayasa mekatronika",
        "teknik mekatronika",
        "rekayasa instrumentasi dan automasi",
        "teknik instrumentasi dan automasi",
        "rekayasa sistem energi",
        "teknik sistem energi",
        // Sub-rumpun 7 Ekonomi & 28 Manajemen (hal. 7, 14, S)
        "ekonomi koperasi",
        "ekonomi sumberdaya",
        "manajemen bisnis internasional",
        "manajemen pajak",
        "administrasi pajak",
        "manajemen retail",
      ],
    },
    {
      jabRe: /pemeriksa\s+desain\s+industri/i,
      jenjang: "S-1",
      source: "Kepdirjendikti No. 96/B/KPT/2025",
      prodis: [
        // Sub-rumpun 26 Desain (hal. 13, S; Desain Grafis sudah MS)
        "desain interaktif",
        "desain interior",
        "desain mode",
        // Sub-rumpun 1 Seni (hal. 1-2, S; Seni Murni sudah MS)
        "seni intermedia",
        "fotografi",
        "film",
        "film dan televisi",
        "konservasi seni",
        "sejarah seni",
      ],
    },
    {
      jabRe: /pemeriksa\s+paten/i,
      jenjang: "S-1",
      source: "Kepdirjendikti No. 96/B/KPT/2025",
      prodis: [
        // Sub-rumpun 34 Rekayasa (hal. 19-21, S; Teknik Geomatika/Geofisika, Rekayasa Hayati, Teknik Sistem Energi tetap Col F TMS)
        "rekayasa geofisika",
        "rekayasa geomatika",
        "rekayasa geodesi",
        "teknik geodesi",
        "rekayasa fisika",
        "teknik fisika",
        "rekayasa manufaktur",
        "teknik manufaktur",
        "rekayasa mekatronika",
        "teknik mekatronika",
        "rekayasa kimia",
        "teknik kimia",
        "rekayasa biosistem",
        "teknik biosistem",
        "rekayasa infrastruktur dan lingkungan",
        "teknik infrastruktur dan lingkungan",
        "rekayasa aeronautika",
        "teknik aeronautika",
        "rekayasa bioenergi dan kemurgi",
        "teknik bioenergi dan kemurgi",
        "rekayasa logistik",
        "teknik logistik",
        "rekayasa instrumentasi dan automasi",
        "teknik instrumentasi dan automasi",
        "rekayasa transportasi laut",
        "teknik transportasi laut",
        "rekayasa keselamatan",
        "teknik keselamatan",
        "rekayasa keselamatan kebakaran",
        "teknik keselamatan kebakaran",
        "rekayasa kosmetik",
        "teknik kosmetik",
        "rekayasa sumberdaya air",
        "teknik sumberdaya air",
        "rekayasa perkeretaapian",
        "teknik perkeretaapian",
        "teknik robotika dan kecerdasan buatan",
        "rekayasa robotika dan kecerdasan buatan",
        // Sub-rumpun 20 Pertanian & 21 Teknologi Pertanian (hal. 11-12, S)
        "ilmu pertanian",
        "sains pertanian",
        "agronomi",
        "ilmu tanah",
        "sains tanah",
        "mikrobiologi pertanian",
        "pemuliaan tanaman",
        "penyuluhan pertanian",
        "proteksi tanaman",
        "sosial ekonomi pertanian",
        "pertanian berkelanjutan",
        "ilmu pangan",
        "sains pangan",
        "teknologi pascapanen",
        // Sub-rumpun 22 Peternakan (hal. 12, S)
        "sains hewan",
        "nutrisi ternak",
        "nutrisi dan teknologi pakan ternak",
        "sosial ekonomi peternakan",
        "teknologi hasil peternakan",
        // Sub-rumpun 23 Perikanan (hal. 12-13, S; Akuakultur/MSP/THP tetap Col F TMS)
        "sumberdaya akuatik",
        "teknologi penangkapan ikan",
        "sosial ekonomi perikanan",
        // Sub-rumpun 11 Kebumian & 13 Biologi (hal. 9, S; Ilmu Kelautan & Teknik Geofisika tetap Col F TMS)
        "geologi",
        "oseanografi",
        "biologi terapan",
        "mikrobiologi",
        "entomologi",
        "biosains hewan",
        // Sub-rumpun 36 Kehutanan & Jejaring Keilmuan (hal. 22, 26, 28, S)
        "rekayasa kehutanan",
        "teknik kehutanan",
        "teknologi hasil hutan",
        "biokewirausahaan",
        "rekayasa tata kelola air terpadu",
        "teknik tata kelola air terpadu",
      ],
    },
  ];

  function findOfficialRumpunKompulirMatch(jabatanName, bareNorm, effJenjang) {
    if (!jabatanName || !bareNorm || !effJenjang) return null;
    const jNorm = normalizeJabatanName(jabatanName);
    const jenj = String(effJenjang || "").trim().toUpperCase();
    for (const spec of OFFICIAL_RUMPUN_KOMPULIR_SPECS) {
      if (spec.jenjang !== jenj) continue;
      if (!spec.jabRe.test(jNorm)) continue;
      if (spec.prodis.includes(bareNorm)) {
        return spec;
      }
    }
    return null;
  }

  function isHukumSynonymPair(prodiA, prodiB) {
    const a = stripJenjangPrefix(normalizeProdi(prodiA || ""));
    const b = stripJenjangPrefix(normalizeProdi(prodiB || ""));
    if (!a || !b || a === b) return false;
    return (a === "hukum" && b === "ilmu hukum") || (a === "ilmu hukum" && b === "hukum");
  }

  function isOfficialMsEquivalentPair(jabatanName, prodiA, prodiB, rules) {
    if (!jabatanName || !prodiA || !prodiB || !rules) return false;
    const jab = findJabatanRule(rules, jabatanName);
    if (!jab) return false;

    const bareA = stripJenjangPrefix(normalizeProdi(prodiA));
    const bareB = stripJenjangPrefix(normalizeProdi(prodiB));
    if (!bareA || !bareB || bareA === bareB) return false;

    const jA = extractReqJenjang(prodiA) || inferJenjangFromProdi(prodiA);
    const jB = extractReqJenjang(prodiB) || inferJenjangFromProdi(prodiB);
    if (jA && jB && jA !== jB) return false;

    // 1. Official S-1/S-2 Hukum <-> Ilmu Hukum synonym when BOTH are MS for this jabatan
    if (isHukumSynonymPair(prodiA, prodiB)) {
      const hasHukum = jab.prodi_ms.some((p) => {
        const pj = extractReqJenjang(p);
        if ((jA && pj && pj !== jA) || (jB && pj && pj !== jB)) return false;
        return stripJenjangPrefix(normalizeProdi(p)) === "hukum";
      });
      const hasIlmuHukum = jab.prodi_ms.some((p) => {
        const pj = extractReqJenjang(p);
        if ((jA && pj && pj !== jA) || (jB && pj && pj !== jB)) return false;
        return stripJenjangPrefix(normalizeProdi(p)) === "ilmu hukum";
      });
      if (hasHukum && hasIlmuHukum) return true;
    }

    // 2. Explicit KOMPULIR KUALDIK Col C <-> Col D ("Kualifikasi Pendidikan Diperbolehkan (MS)") mapping
    const eqMap = jab.prodi_ms_equivalents;
    if (eqMap && typeof eqMap === "object") {
      for (const [colC, colDList] of Object.entries(eqMap)) {
        if (!Array.isArray(colDList) || !colDList.length) continue;
        const groupMembers = [colC, ...colDList];
        const matchesMember = (bare, jIn, member) => {
          const mj = extractReqJenjang(member);
          if (jIn && mj && jIn !== mj) return false;
          return expandProdiMatchVariants(member, "ms").includes(bare);
        };
        const aInGroup = groupMembers.some((m) => matchesMember(bareA, jA, m));
        const bInGroup = groupMembers.some((m) => matchesMember(bareB, jB, m));
        if (aInGroup && bInGroup) return true;
      }
    }

    // 3. Official Kepdirjendikti No. 96/B/KPT/2025 & Surat Dinas BKN No. 8625/B-KS.04.01/SD/K/2026
    //    nomenclature pair ONLY when BOTH prodis are MS for this jabatan (same jenjang).
    const effJ = jA || jB || "";
    const isDirectOrOfficialMs = (bare, jIn) => {
      const variantsToCheck = [bare, ...getOfficialNomenclatureCounterparts(bare, jIn || effJ)];
      return jab.prodi_ms.some((p) => {
        const pj = extractReqJenjang(p);
        if (jIn && pj && pj !== jIn) return false;
        const msVars = expandProdiMatchVariants(p, "ms");
        return variantsToCheck.some((v) => msVars.includes(v));
      });
    };
    const bothMs = isDirectOrOfficialMs(bareA, jA || effJ) && isDirectOrOfficialMs(bareB, jB || effJ);
    if (bothMs) {
      if (getTeknikRekayasaCounterpart(bareA, effJ) === bareB) return true;
      for (const grp of [...OFFICIAL_SAME_ROW_SYNONYM_GROUPS, ...OFFICIAL_BOTH_MS_EQUIV_GROUPS]) {
        if (grp.includes(bareA) && grp.includes(bareB)) return true;
      }
    }

    return false;
  }

  function isS1UmumApplicant({ formasi = "", jenjang = "", jabatan = "", prodi = "" } = {}, rules = null) {
    const fNorm = String(formasi || "").trim().toLowerCase();
    if (fNorm && fNorm !== "umum") {
      return { ok: false, reason: `Formasi bukan Umum (${formasi}).` };
    }
    if (jabatan && rules && !isS1Jabatan(rules, jabatan)) {
      return { ok: false, reason: `Jabatan "${jabatan}" bukan jabatan S-1.` };
    }
    const effJenjang = String(jenjang || "").trim().toUpperCase() || inferJenjangFromProdi(prodi);
    if (effJenjang && effJenjang !== "S-1") {
      return { ok: false, reason: `Jenjang pendidikan bukan S-1 (${effJenjang}).` };
    }
    return { ok: true, reason: "Memenuhi kriteria pelamar S-1 Formasi Umum." };
  }

  function isPermenpan19HukumTms(jabatanName, prodiLabel) {
    const jNorm = normalizeJabatanName(jabatanName);
    const isKiOrMerek =
      jNorm.includes("analis kekayaan intelektual") ||
      jNorm.includes("pemeriksa merek");
    if (!isKiOrMerek) return false;
    const pNorm = stripJenjangPrefix(normalizeProdi(prodiLabel));
    return /\b(?:hukum|ahwal\s+syakhshiyah|jinayah|muamalah|siyasah|ilmu\s+falak|perbandingan\s+mah?zab|perbandingan\s+mazhab)\b/i.test(
      pNorm
    );
  }

  function checkProdi(jabatanName, prodiInput, jenjang, rules) {
    if (!jabatanName) {
      return {
        severity: "INFO",
        title: "Jabatan Belum Dipilih",
        detail: "Pilih jabatan yang dilamar untuk mengecek kesesuaian kualifikasi pendidikan.",
        tms_id: "",
      };
    }

    const jab = findJabatanRule(rules, jabatanName);
    if (!jab) {
      return {
        severity: "WARN",
        title: "Jabatan Tidak Ditemukan di Referensi",
        detail: "Cek Lampiran VI Juknis secara manual.",
        tms_id: "",
      };
    }

    // Special case: Pengadministrasi Perkantoran (SLTA/sederajat)
    if (jab.jabatan.toLowerCase().includes("pengadministrasi perkantoran")) {
      if (
        !prodiInput ||
        /\bsma\b|\bsmk\b|\bstm\b|\bsmu\b|\bma\b|\bmak\b|madrasah\s+aliyah|sekolah\s+menengah|\bpaket\s*c\b|\bslta\b|sederajat/i.test(
          prodiInput
        )
      ) {
        return {
          severity: "MS",
          title: "Kualifikasi SLTA / Sederajat Sesuai",
          detail: "Jabatan Pengadministrasi Perkantoran menerima SMA, SMK, STM, MA, MAK, Paket C (pelamar berijazah S-1 juga boleh melamar memakai ijazah SLTA yang sah).",
          tms_id: "",
        };
      }
    }

    if (!prodiInput || !prodiInput.trim()) {
      return {
        severity: "INFO",
        title: "Program Studi Belum Diisi",
        detail: `Ketik prodi pelamar (contoh: S-1 Hukum) untuk dicocokkan dengan ${jab.prodi_ms.length} prodi MS pada jabatan ini.`,
        tms_id: "",
      };
    }

    const reqJenjangIn = extractReqJenjang(prodiInput);
    const withJenjang = reqJenjangIn
      ? prodiInput
      : `${jenjang} ${prodiInput}`;
    const normInput = normalizeProdi(withJenjang);
    const normBare = stripJenjangPrefix(normInput);
    const normBareNoParen = stripJenjangPrefix(
      normalizeProdi(String(withJenjang || "").replace(/\s*\([^()]*\)/g, ""))
    );
    const effJenjang =
      reqJenjangIn ||
      String(jenjang || "").trim().toUpperCase() ||
      inferJenjangFromProdi(prodiInput);

    // 1. Exact / normalized match in prodi_ms (ALWAYS prefer exact jenjang+prodi match before bare-name fallback
    //    so mixed S-1/D-IV positions like Pranata Komputer & SPBE never match D-IV first for an S-1 applicant!
    //    NEVER strip parens from prodiInput here so 'S-1 Hukum (Syariah)' can never falsely pass as 'S-1 Hukum'.)
    const exactMsHit = jab.prodi_ms.find((p) => {
      const reqJ = extractReqJenjang(p);
      if (reqJ && effJenjang && reqJ !== effJenjang) return false;
      if (normalizeProdi(p) === normInput) return true;
      return normBare && expandProdiMatchVariants(p, "ms").includes(normBare);
    });
    if (exactMsHit) {
      return {
        severity: "MS",
        title: `Prodi MS — Cocok dengan "${exactMsHit}"`,
        detail: `Sesuai Pengumuman SEK.2-KP.02.01-326 / Kompulir Kualdik (MS) untuk jabatan ${jab.jabatan}.`,
        tms_id: "",
      };
    }

    // 2. Match in KOMPULIR KUALDIK Column F ("Kualifikasi Pendidikan Disepakati TMS")
    const tmsList = Array.isArray(jab.prodi_tms) ? jab.prodi_tms : [];
    const tmsHit = tmsList.find((p) => {
      const reqJ = extractReqJenjang(p);
      if (reqJ && effJenjang && reqJ !== effJenjang) return false;
      const np = normalizeProdi(p);
      if (np === normInput) return true;
      const variants = expandProdiMatchVariants(p, "tms");
      return (
        (normBare && variants.includes(normBare)) ||
        (normBareNoParen && variants.includes(normBareNoParen))
      );
    });
    if (tmsHit) {
      const usePermenpan19 =
        isPermenpan19HukumTms(jab.jabatan, tmsHit) ||
        isPermenpan19HukumTms(jab.jabatan, prodiInput);
      return {
        severity: "TMS",
        title: `Prodi Disepakati TMS (Kompulir Kualdik: "${tmsHit}")`,
        detail: usePermenpan19
          ? `"${prodiInput}" tercatat sebagai Kualifikasi Pendidikan Disepakati TMS pada ${jab.jabatan} — tidak sesuai PermenPANRB Nomor 19 Tahun 2026 tentang Jabatan Fungsional di Bidang Hukum (TMS 3n).`
          : `"${prodiInput}" tercatat sebagai Kualifikasi Pendidikan Disepakati TMS pada sheet KOMPULIR KUALDIK untuk ${jab.jabatan}.`,
        tms_id: usePermenpan19 ? "3n" : "3m",
        kompulir_status: "tms",
      };
    }

    // 3. Match in KOMPULIR KUALDIK ("Kualifikasi Pendidikan yang Akan Dibahas")
    //    Checked BEFORE bare-name jenjang mismatch (3p) so explicit Col E entries
    //    stay WARN PERLU KOMPULIR instead of premature TMS 3p.
    const GENERIC_PRODI_TOKENS = new Set(["ilmu", "teknik", "pendidikan", "studi"]);
    const dibahasPool = [
      ...(Array.isArray(jab.prodi_dibahas) ? jab.prodi_dibahas : []),
      ...(Array.isArray(jab.prodi_bpk_ref) ? jab.prodi_bpk_ref : []),
    ];
    const dibahasHit = dibahasPool.find((p) => {
      const reqJ = extractReqJenjang(p);
      if (reqJ && effJenjang && reqJ !== effJenjang) return false;
      if (!normBare) return false;
      const variants = expandProdiMatchVariants(p, "dibahas");
      for (const vBare of variants) {
        if (!vBare) continue;
        if (vBare === normBare || (normBareNoParen && vBare === normBareNoParen)) return true;
        if (normBare.length >= 4 && vBare.length >= 4) {
          const inTokens = normBare.split(" ").filter(Boolean);
          const pTokens = vBare.split(" ").filter(Boolean);
          const inSet = new Set(inTokens);
          const pSet = new Set(pTokens);
          const inNonGeneric = inTokens.some((t) => !GENERIC_PRODI_TOKENS.has(t));
          const pNonGeneric = pTokens.some((t) => !GENERIC_PRODI_TOKENS.has(t));
          if (inNonGeneric && inTokens.every((t) => pSet.has(t))) return true;
          if (pNonGeneric && pTokens.every((t) => inSet.has(t))) return true;
        }
      }
      return false;
    });
    if (dibahasHit) {
      return {
        severity: "WARN",
        title: `PERLU KOMPULIR — Masuk Daftar Dibahas ("${dibahasHit}")`,
        detail: "Prodi ini tercatat di sheet KOMPULIR KUALDIK (akan dibahas tim). Cek kesepakatan terbaru di spreadsheet https://bit.ly/3VYmJm6 sebelum menetapkan MS/TMS!",
        tms_id: "3m",
        kompulir_status: "dibahas",
      };
    }

    // 3b. Official direct nomenclature equivalence (Kepdirjendikti No. 96/B/KPT/2025 & Surat BKN No. 8625/B-KS.04.01/SD/K/2026)
    //     e.g., Rekayasa <-> Teknik (S-1/S-2, hal. 22), Sains Komunikasi <-> Ilmu Komunikasi/Komunikasi,
    //     Ilmu Hubungan Internasional <-> Hubungan Internasional, Agroekoteknologi <-> Agroteknologi.
    //     Checked AFTER prodi_tms (Col F) and prodi_dibahas (Col E) so explicit Kompulir decisions always win!
    if (normBare && !/\([^)]+\)/.test(String(prodiInput || ""))) {
      const counterparts = getOfficialNomenclatureCounterparts(normBare, effJenjang);
      if (counterparts.length > 0) {
        const officialEqHit = jab.prodi_ms.find((p) => {
          const reqJ = extractReqJenjang(p);
          if (reqJ && effJenjang && reqJ !== effJenjang) return false;
          const msVariants = expandProdiMatchVariants(p, "ms");
          return counterparts.some((c) => msVariants.includes(c));
        });
        if (officialEqHit) {
          return {
            severity: "MS",
            title: `Prodi MS — Padanan Resmi "${officialEqHit}" (Kepdirjendikti 96/2025 & BKN 8625/2026)`,
            detail: `"${prodiInput}" setara nomenklatur resmi dengan "${officialEqHit}" pada ${jab.jabatan} mengacu Kepdirjendikti No. 96/B/KPT/2025 & Surat Dinas BKN No. 8625/B-KS.04.01/SD/K/2026.`,
            tms_id: "",
          };
        }
      }
    }

    const usePermenpan19Fallback = isPermenpan19HukumTms(jab.jabatan, prodiInput);

    // 3c. Official SK Dirdik Vokasi No. 27/D/M/2022 & Kepdirjendikti No. 96/B/KPT/2025 same-rumpun Kompulir guard:
    //     Checked BEFORE bare-name jenjang mismatch (3p) when this jabatan accepts effJenjang (e.g. mixed S-1/D-IV
    //     Pranata Komputer 'S-1 Rekayasa Perangkat Lunak').
    if (!usePermenpan19Fallback && normBare && effJenjang && !/\([^)]+\)/.test(String(prodiInput || ""))) {
      const jabAcceptsJenjang = jab.prodi_ms.some((p) => {
        const pj = extractReqJenjang(p);
        return !pj || pj === effJenjang;
      });
      if (jabAcceptsJenjang) {
        const rumpunSpec = findOfficialRumpunKompulirMatch(jab.jabatan, normBare, effJenjang);
        if (rumpunSpec) {
          return {
            severity: "WARN",
            title: `PERLU KOMPULIR — Nomenklatur Resmi ${rumpunSpec.source} ("${prodiInput}")`,
            detail: `Prodi ini tercantum dalam ${rumpunSpec.source} pada rumpun sejenis untuk ${jab.jabatan}. Cek kesetaraan keilmuan sesuai Surat Dinas BKN No. 8625/B-KS.04.01/SD/K/2026 & sheet Kompulir Kualdik sebelum menetapkan MS/TMS.`,
            tms_id: "3m",
            kompulir_status: "bkn_8625_ref",
          };
        }
      }
    }

    // 4. Bare-name match in prodi_ms with wrong jenjang (e.g. D-IV Hukum on S-1-only Analis Hukum -> TMS 3p)
    const msHit = jab.prodi_ms.find((p) => {
      const npBare = stripJenjangPrefix(normalizeProdi(p));
      if (npBare === normBare) return true;
      return normBare && expandProdiMatchVariants(p, "ms").includes(normBare);
    });
    if (msHit) {
      const reqJenjang = extractReqJenjang(msHit);
      if (reqJenjang && effJenjang && reqJenjang !== effJenjang) {
        return {
          severity: "TMS",
          title: `Jenjang Tidak Sesuai (${effJenjang} vs syarat ${reqJenjang})`,
          detail: `Prodi cocok (${msHit}), tetapi jenjang pendidikan berbeda.`,
          tms_id: "3p",
        };
      }
      return {
        severity: "MS",
        title: `Prodi MS — Cocok dengan "${msHit}"`,
        detail: `Sesuai Pengumuman SEK.2-KP.02.01-326 / Kompulir Kualdik (MS) untuk jabatan ${jab.jabatan}.`,
        tms_id: "",
      };
    }

    return {
      severity: "TMS",
      title: `Prodi Tidak Cocok dengan Persyaratan Jabatan`,
      detail: usePermenpan19Fallback
        ? `"${prodiInput}" tidak sesuai kualifikasi pendidikan ${jab.jabatan} berdasarkan PermenPANRB Nomor 19 Tahun 2026 tentang Jabatan Fungsional di Bidang Hukum (TMS 3n).`
        : `"${prodiInput}" tidak ada dalam daftar prodi MS untuk ${jab.jabatan}. Jika serumpun/ragu, kompulir dulu ke sheet Kompulir Kualdik!`,
      tms_id: usePermenpan19Fallback ? "3n" : "3m",
    };
  }

  function checkIpk(ipkStr, jenjang) {
    if (jenjang === "SLTA") {
      return {
        severity: "MS",
        title: "IPK Tidak Berlaku (Jenjang SLTA/Sederajat)",
        detail: "Pastikan mengunggah Daftar Nilai / Transkrip Nilai / Transkrip Nilai Rapor / Semester asli (bukan buku rapor atau SKHUN/SKHU).",
        tms_id: "",
      };
    }
    if (!ipkStr || !ipkStr.trim()) {
      return {
        severity: "INFO",
        title: "IPK Belum Diisi",
        detail: "Minimal IPK 2,75 (skala 4,00) untuk D-III/D-IV/S-1/S-2.",
        tms_id: "",
      };
    }
    const val = parseFloat(ipkStr.replace(",", "."));
    if (Number.isNaN(val)) {
      return { severity: "WARN", title: "Format IPK Tidak Valid", detail: "Masukkan angka (misal 3.25).", tms_id: "" };
    }
    if (val < 2.75) {
      return {
        severity: "TMS",
        title: `IPK TMS (${val.toFixed(2)} < 2,75)`,
        detail: "IPK pelamar kurang dari batas minimal 2,75 (skala 4,00).",
        tms_id: "3k",
      };
    }
    return {
      severity: "MS",
      title: `IPK MS (${val.toFixed(2)} ≥ 2,75)`,
      detail: "Pastikan IPK pada SSCASN/PDDIKTI sama dengan Transkrip Nilai resmi yang diunggah.",
      tms_id: "",
    };
  }

  function checkCumLaudeDate(tglLulusIso, formasi) {
    if (formasi !== "Cum Laude" || !tglLulusIso) return null;
    if (tglLulusIso >= "2025-08-28") {
      return {
        severity: "WARN",
        title: "Lulusan ≥ 28 Agt 2025 — Wajib Dokumen Kriteria Predikat PT!",
        detail: "Sesuai Permendiktisaintek No. 39/2025, pelamar Cum Laude yang lulus mulai 28 Agustus 2025 WAJIB melampirkan dokumen kriteria predikat kelulusan yang ditetapkan PT.",
        tms_id: "5b",
      };
    }
    return {
      severity: "MS",
      title: "Lulusan Sebelum 28 Agt 2025 (Cum Laude)",
      detail: "Cukup pastikan predikat 'Dengan Pujian (Cum Laude)' tercantum jelas di transkrip + Akreditasi PT & Prodi keduanya A/Unggul (terpisah dari transkrip).",
      tms_id: "",
    };
  }

  function evaluateTranskripAutoValid({
    usiaChecks = [],
    ktpData = null,
    transkripData = null,
    ktpRef = {},
    sscasnIdentity = {},
  } = {}) {
    if (!transkripData || !transkripData.ok || transkripData.corrupt) {
      return { allow: false, reason: "Dokumen Transkrip/Daftar Nilai gagal dibaca atau corrupt." };
    }

    const usiaList = Array.isArray(usiaChecks) ? usiaChecks : [];
    const usiaBlocker = usiaList.find((u) => u.severity === "TMS" || u.severity === "WARN");
    if (usiaBlocker) {
      return {
        allow: false,
        reason: `Usia/Tanggal Lahir belum bersih (${usiaBlocker.title || "cek manual"}).`,
      };
    }
    if (!usiaList.some((u) => u.severity === "MS")) {
      return { allow: false, reason: "Status usia belum terkonfirmasi MS." };
    }

    if (
      ktpRef?.tgl_lahir &&
      sscasnIdentity?.tgl_lahir_ijazah &&
      ktpRef.tgl_lahir !== sscasnIdentity.tgl_lahir_ijazah
    ) {
      return {
        allow: false,
        reason: "Tanggal Lahir KTP berbeda dengan Tanggal Lahir Ijazah pada SSCASN.",
      };
    }

    if (ktpData?.cross_check?.has_mismatch) {
      return { allow: false, reason: "Identitas e-KTP berbeda dengan data SSCASN." };
    }

    const checks = transkripData.checks || {};
    if (checks.non_slta_level) {
      return {
        allow: false,
        reason: `Dokumen bukan jenjang SLTA — terdeteksi ${checks.non_slta_level} (TMS 3p).`,
      };
    }
    if (checks.legalisir_detected) {
      return { allow: false, reason: "Terdeteksi indikasi legalisir / fotokopi." };
    }
    if (checks.lost_doc_exception) {
      return {
        allow: false,
        reason: "Kondisi berkas hilang/rusak (legalisir + ket. kehilangan kepolisian + ket. pengganti sekolah) — wajib cek visual manual.",
      };
    }
    if (checks.skhu_detected) {
      return {
        allow: false,
        reason: `Dokumen ${checks.skhu_label || "SKHU/SKHUN"} tidak memenuhi syarat SLTA (wajib Transkrip / Daftar Nilai — TMS 3o).`,
      };
    }
    if (!checks.title_ok) {
      return { allow: false, reason: "Judul 'Transkrip Nilai / Daftar Nilai' belum terkonfirmasi." };
    }
    if (!checks.bottom_stamp) {
      return { allow: false, reason: "Cap stempel bagian bawah belum terdeteksi." };
    }

    const findings = Array.isArray(transkripData.findings) ? transkripData.findings : [];
    const findingBlocker = findings.find((f) => f.severity === "TMS" || f.severity === "WARN");
    if (findingBlocker) {
      return { allow: false, reason: findingBlocker.title || "Ada temuan TMS/WARN pada Transkrip." };
    }

    const trCc = transkripData.cross_check || {};
    if (trCc.has_mismatch) {
      return { allow: false, reason: "Identitas pada Transkrip berbeda dengan e-KTP." };
    }

    const hasRefIdentity = Boolean((ktpRef?.nama || "").trim() || (ktpRef?.tgl_lahir || "").trim());
    if (hasRefIdentity) {
      const namaSt = trCc.fields?.nama?.status || "";
      const tglSt = trCc.fields?.tgl_lahir?.status || "";
      if (namaSt !== "match" && tglSt !== "match") {
        return {
          allow: false,
          reason: "Nama dan Tanggal Lahir di Transkrip tidak terbaca OCR — cek visual dulu.",
        };
      }
    }

    return {
      allow: true,
      reason: `Judul ${checks.title_matched || "Transkrip/Daftar Nilai"} + cap stempel bawah + identitas & usia bersih.`,
    };
  }

  function parseIsoDateUtcMs(str) {
    const p = parseIsoDate(str);
    if (!p) return null;
    const ms = Date.UTC(p.year, p.month - 1, p.day);
    const d = new Date(ms);
    if (d.getUTCFullYear() !== p.year || d.getUTCMonth() !== p.month - 1 || d.getUTCDate() !== p.day) {
      return null;
    }
    return ms;
  }

  function validateS1UsiaAndDobClean(usiaChecks, tglKtp, tglIjazah) {
    const usiaList = Array.isArray(usiaChecks) ? usiaChecks : [];
    const usiaBlocker = usiaList.find((u) => {
      const sev = String(u?.severity || "").toUpperCase();
      return sev === "TMS" || sev === "WARN";
    });
    if (usiaBlocker) {
      return {
        ok: false,
        reason: `Usia/Tanggal Lahir S-1 belum bersih (${usiaBlocker.title || "cek manual"}).`,
      };
    }
    if (!usiaList.some((u) => String(u?.severity || "").toUpperCase() === "MS")) {
      return { ok: false, reason: "Status usia S-1 belum terkonfirmasi MS." };
    }
    const ktpDob = String(tglKtp || "").trim();
    const ijDob = String(tglIjazah || "").trim();
    if (ktpDob && ijDob && ktpDob !== ijDob) {
      return {
        ok: false,
        reason: "Tanggal Lahir KTP berbeda dengan Tanggal Lahir Ijazah pada SSCASN.",
      };
    }
    return { ok: true, reason: "" };
  }

  function evaluateS1TranskripAutoValid({
    usiaChecks = [],
    prodiCheck = null,
    prodiOcrCheck = null,
    ipkCheck = null,
    ktpData = null,
    transkripData = null,
    ktpRef = {},
    sscasnIdentity = {},
  } = {}) {
    if (!transkripData || !transkripData.ok || transkripData.corrupt) {
      return { allow: false, reason: "Dokumen Transkrip + Akreditasi gagal dibaca atau corrupt." };
    }

    const usiaOk = validateS1UsiaAndDobClean(usiaChecks, ktpRef?.tgl_lahir, sscasnIdentity?.tgl_lahir_ijazah);
    if (!usiaOk.ok) {
      return { allow: false, reason: usiaOk.reason };
    }

    if (ktpData?.cross_check?.has_mismatch) {
      return { allow: false, reason: "Identitas e-KTP berbeda dengan data SSCASN." };
    }

    if (!prodiCheck || prodiCheck.severity !== "MS") {
      return {
        allow: false,
        reason: `Kualifikasi Program Studi belum MS (${prodiCheck?.title || "cek manual/Kompulir"}).`,
      };
    }
    if (prodiOcrCheck && (prodiOcrCheck.severity === "TMS" || prodiOcrCheck.severity === "WARN")) {
      return {
        allow: false,
        reason: `Program Studi pada Transkrip belum MS (${prodiOcrCheck.title || "cek manual"}).`,
      };
    }

    if (!ipkCheck || ipkCheck.severity !== "MS") {
      return {
        allow: false,
        reason: `IPK SSCASN belum terkonfirmasi MS (${ipkCheck?.title || "minimal 2,75"}).`,
      };
    }

    const checks = transkripData.checks || {};
    if (checks.transkrip_missing) {
      return { allow: false, reason: "Transkrip Nilai tidak terlampir — hanya bukti Akreditasi (TMS 2o)." };
    }
    if (checks.standar_kompetensi_utama) {
      return { allow: false, reason: "Dokumen merupakan Transkrip Standar Kompetensi Utama (TMS 3g)." };
    }
    if (checks.transkrip_color === false) {
      return { allow: false, reason: "Halaman Transkrip terdeteksi hitam-putih/fotokopi (TMS 3d)." };
    }
    if (checks.legalisir_detected) {
      return { allow: false, reason: "Terdeteksi indikasi legalisir / fotokopi pada Transkrip." };
    }
    if (checks.lost_doc_exception) {
      return {
        allow: false,
        reason: "Kondisi berkas hilang/rusak (legalisir + ket. kehilangan kepolisian + ket. pengganti) — wajib cek visual manual.",
      };
    }
    if (checks.is_ptln) {
      return { allow: false, reason: "Lulusan PT Luar Negeri wajib cek manual penyetaraan ijazah, konversi IPK & akreditasi." };
    }
    if (checks.non_s1_jenjang_found) {
      return {
        allow: false,
        reason: `Terdeteksi penanda jenjang non-S-1 (${checks.non_s1_jenjang_found}) pada Transkrip (TMS 3p).`,
      };
    }
    if (!checks.title_ok) {
      return { allow: false, reason: "Judul 'Transkrip Nilai / Transkrip Akademik' belum terkonfirmasi." };
    }
    if (!checks.bottom_stamp && !checks.transkrip_tte && !checks.cap_basah_exempt_pt) {
      return { allow: false, reason: "Pengesahan (cap stempel / TTE) pada halaman Transkrip belum terdeteksi." };
    }

    const ocrIpk = typeof checks.ipk_found === "number" ? checks.ipk_found : transkripData.ipk_found;
    if (typeof ocrIpk !== "number" || Number.isNaN(ocrIpk) || ocrIpk < 2.75) {
      return { allow: false, reason: "IPK pada Transkrip belum terbaca atau kurang dari 2,75." };
    }
    if (checks.ipk_matches_ref === false) {
      return { allow: false, reason: "Angka IPK di Transkrip berbeda dengan inputan SSCASN (cek 3l)." };
    }
    if (checks.prodi_matches_ref === false) {
      return { allow: false, reason: "Program Studi di Transkrip berbeda dengan inputan SSCASN (cek visual)." };
    }

    // S-1 Formasi Umum accreditation checks:
    // 1) SS Akreditasi eksak, ATAU
    // 2) Keterangan Terakreditasi/Akreditasi inline kuat pada Transkrip, ATAU
    // 3) PTN resmi (tanpa SS/inline -> MS), ATAU
    // 4) PTS terverifikasi online via BAN-PT Bianglala / LAM
    const pageCount = Number(transkripData.page_count) || 1;
    const extraPageBlocked =
      pageCount >= 2 && (Boolean(checks.any_page_blurry) || Boolean(checks.has_sparse_extra_page));
    const akredInlineMsOk =
      !checks.akred_present && checks.akred_inline_ms === true && !extraPageBlocked;
    const akredInlineOverrideMs =
      checks.akred_present && checks.akred_inline_override_ms === true;
    const akredPtnMsOk =
      !checks.akred_present && !akredInlineMsOk && checks.akred_ptn_ms === true && !extraPageBlocked;
    const akredLookupMsOk =
      !checks.akred_present && !akredInlineMsOk && !akredPtnMsOk && checks.akred_lookup_ms === true && !extraPageBlocked;

    if (!checks.akred_present && !akredInlineMsOk && !akredPtnMsOk && !akredLookupMsOk) {
      if (
        (checks.akred_inline_ms === true || checks.akred_ptn_ms === true || checks.akred_lookup_ms === true) &&
        extraPageBlocked
      ) {
        return {
          allow: false,
          reason: "PDF 2+ halaman memiliki halaman tambahan buram/kosong — cek visual manual.",
        };
      }
      if (checks.akred_lookup_used && checks.akred_lookup_status && checks.akred_lookup_status !== "verified_ms") {
        return {
          allow: false,
          reason:
            checks.akred_lookup_status === "unaccredited_tms"
              ? "Hasil cek BAN-PT/LAM menunjukkan akreditasi PTS tidak terpenuhi saat kelulusan (TMS 4b)."
              : "PTS tanpa SS Akreditasi — cek manual di BAN-PT / LAM terlebih dahulu.",
        };
      }
      if (checks.akred_inline_detected) {
        return {
          allow: false,
          reason: "Hanya terdeteksi petunjuk akreditasi lemah/inline pada Transkrip — cek visual bukti akreditasi.",
        };
      }
      if (checks.pt_status === "pts") {
        return {
          allow: false,
          reason: "PTS tanpa SS/keterangan akreditasi inline — wajib cek akreditasi di BAN-PT / LAM.",
        };
      }
      return { allow: false, reason: "Bukti Akreditasi PT / Prodi belum terdeteksi dalam PDF." };
    }

    if (checks.akred_present) {
      const akredOnlineOverrideMs =
        checks.akred_lookup_ms === true ||
        checks.akred_ptn_ms === true ||
        akredInlineOverrideMs;
      if (!akredOnlineOverrideMs) {
        if (!checks.akred_pt_ok && !checks.akred_prodi_ok) {
          return { allow: false, reason: "Bukti Akreditasi Perguruan Tinggi (PT) maupun Program Studi belum terkonfirmasi." };
        }
        if (!checks.akred_source_ok) {
          return { allow: false, reason: "Sumber resmi BAN-PT / Bianglala / LAM-PT / PDDIKTI / Kementerian belum terkonfirmasi." };
        }
        if (checks.akred_grad_exact === false) {
          return {
            allow: false,
            reason: "Tanggal kelulusan eksak (tanggal-bulan-tahun) tidak terbaca untuk validasi masa berlaku Akreditasi.",
          };
        }
        if (checks.akred_multi_row_ambiguous) {
          return {
            allow: false,
            reason: "Tabel Akreditasi multi-baris belum terisolasi per Program Studi pelamar — cek visual manual.",
          };
        }
        if (!["valid", "jeda"].includes(checks.akred_validity)) {
          return {
            allow: false,
            reason:
              checks.akred_validity === "same_year"
                ? "Masa berlaku Akreditasi hanya sama tahun (tidak mencakup tanggal kelulusan — toleransi tahun sama dihapus pada Juknis 9 Des 2026)."
                : "Masa berlaku Akreditasi terhadap tanggal kelulusan belum terkonfirmasi.",
          };
        }
      }
      if (!akredInlineOverrideMs && checks.akred_pt_matches_ref === false) {
        return {
          allow: false,
          reason: "Nama Perguruan Tinggi pada bukti Akreditasi berbeda dengan riwayat pendidikan SSCASN (cek visual 4a).",
        };
      }
      if (!akredOnlineOverrideMs && checks.akred_pt_checked && checks.akred_pt_matches_ref !== true) {
        return {
          allow: false,
          reason: "Nama Perguruan Tinggi pada bukti Akreditasi belum terkonfirmasi cocok dengan SSCASN (cek visual 4a).",
        };
      }
      if (!akredInlineOverrideMs && checks.akred_prodi_matches_ref === false) {
        return {
          allow: false,
          reason: "Program Studi pada bukti Akreditasi berbeda dengan Prodi yang dilamar (cek visual 4d).",
        };
      }
      if (!akredOnlineOverrideMs && checks.akred_prodi_ok && checks.akred_prodi_checked && checks.akred_prodi_matches_ref !== true) {
        return {
          allow: false,
          reason: "Program Studi pada bukti Akreditasi belum terkonfirmasi cocok dengan Prodi yang dilamar (cek visual 4d).",
        };
      }
    }

    const findings = Array.isArray(transkripData.findings) ? transkripData.findings : [];
    const findingBlocker = findings.find((f) => f.severity === "TMS" || f.severity === "WARN");
    if (findingBlocker) {
      return { allow: false, reason: findingBlocker.title || "Ada temuan TMS/WARN pada Transkrip/Akreditasi." };
    }

    const trCc = transkripData.cross_check || {};
    if (trCc.has_mismatch) {
      return { allow: false, reason: "Identitas pada Transkrip berbeda dengan e-KTP." };
    }

    const hasRefIdentity = Boolean((ktpRef?.nama || "").trim() || (ktpRef?.tgl_lahir || "").trim());
    if (hasRefIdentity) {
      const namaSt = trCc.fields?.nama?.status || "";
      const tglSt = trCc.fields?.tgl_lahir?.status || "";
      if (namaSt !== "match" && tglSt !== "match") {
        return {
          allow: false,
          reason: "Nama dan Tanggal Lahir di Transkrip tidak terbaca OCR — cek visual dulu.",
        };
      }
    }

    const authLabel = checks.bottom_stamp
      ? "cap stempel"
      : checks.transkrip_tte
      ? "TTE/QR"
      : `toleransi tanpa cap basah (${checks.cap_basah_exempt_pt})`;
    let akredLabel;
    if (akredInlineMsOk || akredInlineOverrideMs) {
      akredLabel = "Akreditasi Inline (Transkrip)";
    } else if (akredPtnMsOk || (checks.akred_present && checks.akred_ptn_ms === true)) {
      akredLabel = `Akreditasi PTN (${checks.pt_matched_name || checks.pt_category || "Negeri"})`;
    } else if (akredLookupMsOk || (checks.akred_present && checks.akred_lookup_ms === true)) {
      akredLabel = `Akreditasi PTS Online (${checks.akred_lookup_source || "BAN-PT/LAM"})`;
    } else {
      const akredScope =
        checks.akred_pt_ok && checks.akred_prodi_ok
          ? "PT+Prodi"
          : checks.akred_pt_ok
          ? "PT (toleransi salah satu)"
          : "Prodi (toleransi salah satu)";
      const akredValNote = checks.akred_validity === "jeda" ? "jeda sah" : "berlaku";
      akredLabel = `Akreditasi ${akredScope} (${akredValNote})`;
    }
    return {
      allow: true,
      reason: `Transkrip (${checks.title_matched || "OK"}, ${authLabel}, IPK ${ocrIpk.toFixed(2)}) + Prodi MS + ${akredLabel} + identitas & usia S-1 bersih.`,
    };
  }

  function evaluateSuratLamaranAutoValid({
    lamaranData = null,
    ktpData = null,
    ktpRef = {},
  } = {}) {
    if (!lamaranData || !lamaranData.ok || lamaranData.corrupt) {
      return { allow: false, reason: "Dokumen Surat Lamaran gagal dibaca atau corrupt." };
    }
    if (lamaranData.doc_type && lamaranData.doc_type !== "surat_lamaran") {
      return { allow: false, reason: "Jenis dokumen bukan Surat Lamaran & Pernyataan." };
    }

    const auth = lamaranData.surat_lamaran_auth || null;
    if (!auth) {
      return { allow: false, reason: "Hasil verifikasi meterai & tanda tangan tidak tersedia (restart OCR server)." };
    }

    const findings = Array.isArray(lamaranData.findings) ? lamaranData.findings : [];
    const findingBlocker = findings.find((f) => f.severity === "TMS" || f.severity === "WARN");
    if (findingBlocker) {
      return { allow: false, reason: findingBlocker.title || "Ada temuan TMS/WARN pada Surat Lamaran." };
    }

    const lfCheck = lamaranData.checks?.lamaran_fields || null;
    if (lfCheck?.has_issue) {
      return {
        allow: false,
        reason: "Data formasi/pendidikan pada Surat Lamaran tidak sesuai SSCASN atau kosong (cek TMS 2f).",
      };
    }

    const tujuanStatus = lamaranData.checks?.tujuan_status || "";
    if (tujuanStatus && tujuanStatus !== "ms") {
      return {
        allow: false,
        reason: "Tujuan surat / instansi pada Surat Lamaran tidak sesuai Kementerian Hukum (cek TMS 2g).",
      };
    }

    const lmCc = lamaranData.cross_check || {};
    if (lmCc.has_mismatch) {
      return { allow: false, reason: "Identitas pada Surat Lamaran berbeda dengan e-KTP." };
    }

    if (ktpData?.cross_check?.has_mismatch) {
      // Allow only if Surat Lamaran itself matched NIK & Tgl Lahir cleanly and KTP mismatch was strictly OCR nama;
      // otherwise block fail-closed!
      const ktpFields = ktpData.cross_check.fields || {};
      const onlyNama =
        ktpFields.nama?.status === "mismatch" &&
        ktpFields.nik?.status !== "mismatch" &&
        ktpFields.tgl_lahir?.status !== "mismatch" &&
        lmCc.fields?.nama?.status === "match";
      if (!onlyNama) {
        return { allow: false, reason: "Identitas e-KTP berbeda dengan data SSCASN." };
      }
    }

    const hasRefIdentity = Boolean(
      (ktpRef?.nik || "").trim() || (ktpRef?.nama || "").trim() || (ktpRef?.tgl_lahir || "").trim()
    );
    if (hasRefIdentity) {
      const nikSt = lmCc.fields?.nik?.status || "";
      const namaSt = lmCc.fields?.nama?.status || "";
      const tglSt = lmCc.fields?.tgl_lahir?.status || "";
      if (nikSt !== "match" && namaSt !== "match" && tglSt !== "match") {
        return {
          allow: false,
          reason: "Identitas di Surat Lamaran tidak terbaca OCR untuk dicocokkan dengan e-KTP.",
        };
      }
    }

    const meterai = auth.meterai || {};
    const signature = auth.signature || {};

    if (meterai.confidence !== "high") {
      return { allow: false, reason: "Meterai tempel / e-Meterai Rp10.000 belum terkonfirmasi akurat." };
    }
    if (signature.ink_color === "non_black") {
      return { allow: false, reason: "Indikasi tanda tangan bukan tinta hitam (TMS 2i)." };
    }
    if (signature.confidence !== "high" || !["black", "digital"].includes(signature.ink_color)) {
      return { allow: false, reason: "Tanda tangan pelamar belum terkonfirmasi akurat." };
    }
    if (!auth.eligible_auto_valid) {
      const firstReason = Array.isArray(auth.block_reasons) && auth.block_reasons[0];
      return {
        allow: false,
        reason: firstReason || "Syarat lengkap Surat Lamaran belum seluruhnya terpenuhi.",
      };
    }

    const meteraiLabel = meterai.kind === "e_meterai" ? "e-Meterai Rp10.000" : "Meterai Tempel Rp10.000";
    const sigLabel = signature.kind === "tte" ? "TTE" : "TTD Basah (Tinta Hitam)";
    const fieldsSuffix = lfCheck?.checked ? " + 5 data formasi/pendidikan" : "";
    return {
      allow: true,
      reason: `${meteraiLabel} + ${sigLabel} + seluruh cek Surat Lamaran${fieldsSuffix} & identitas e-KTP bersih.`,
    };
  }

  const TRANSKRIP_TMS_OPTION_MAP = {
    "2o": "Transkrip Nilai tidak terlampir/terunggah",
    "2m": "Transkrip Nilai tidak terlampir/terunggah",
    "3f": "Transkrip Nilai tidak memenuhi persyaratan",
    "3g": "Transkrip Nilai tidak memenuhi persyaratan",
    "3o": "Transkrip Nilai tidak memenuhi persyaratan",
    "3v": "Transkrip Nilai tidak memenuhi persyaratan",
    "3w": "Transkrip Nilai tidak memenuhi persyaratan",
    "3d": "Dokumen tidak asli atau fotocopian",
    "3k": "IPK/Nilai tidak memenuhi syarat minimum instansi",
    "3m": "Transkrip Nilai tidak sesuai dengan kualifikasi pendidikan yang dipersyaratkan",
    "3n": "Transkrip Nilai tidak sesuai dengan kualifikasi pendidikan yang dipersyaratkan",
    "3p": "Transkrip Nilai tidak sesuai dengan kualifikasi pendidikan yang dipersyaratkan",
    "5a": "Transkrip Nilai tidak memenuhi persyaratan",
    "3q": "Transkrip Nilai tidak memenuhi persyaratan",
    "3r": "Transkrip Nilai tidak memenuhi persyaratan",
    "3s": "Transkrip Nilai tidak memenuhi persyaratan",
    "3e": "Transkrip tidak dibubuhi TTD/TTE pejabat yang berwenang",
    "3i": "Transkrip Nilai tidak memenuhi persyaratan",
    "4a": "Surat Akreditasi Perguruan Tinggi dan atau Program Studi tidak terlampir",
    "4b": "Surat Akreditasi Perguruan Tinggi dan atau Program Studi tidak sesuai persyaratan",
    "4c": "Surat Akreditasi Perguruan Tinggi dan atau Program Studi tidak sesuai persyaratan",
    "4d": "Surat Akreditasi Perguruan Tinggi dan atau Program Studi tidak sesuai persyaratan",
    "4f": "Surat Akreditasi Perguruan Tinggi dan atau Program Studi tidak sesuai persyaratan",
    "5c": "Surat Akreditasi Perguruan Tinggi dan atau Program Studi tidak sesuai persyaratan",
  };

  const TRANSKRIP_TMS_PRIORITY = [
    "2o",
    "2m",
    "3f",
    "3g",
    "3o",
    "3v",
    "3w",
    "3p",
    "3d",
    "3k",
    "3m",
    "3n",
    "5a",
    "3q",
    "3r",
    "3s",
    "3e",
    "3i",
    "4a",
    "4b",
    "4c",
    "4d",
    "4f",
    "5c",
  ];

  // Priority used on B&W/white-paper documents confirmed to have NO grayscale stamp & NO legalisir
  // (e.g. unstamped SMA Daftar Nilai where missing the only colored stamp makes color_ratio=0%):
  // promotes 3i ("Transkrip Nilai tidak memenuhi persyaratan") ahead of 3d ("Dokumen tidak asli atau fotocopian")
  // while keeping structural/eligibility TMS (2o/2m/3f/3g/3o/3v/3w/3k/3m/3n/3p/5a/3q/3r/3s/3e) above 3i.
  const TRANSKRIP_TMS_PRIORITY_UNSTAMPED = [
    "2o",
    "2m",
    "3f",
    "3g",
    "3o",
    "3v",
    "3w",
    "3k",
    "3m",
    "3n",
    "3p",
    "5a",
    "3q",
    "3r",
    "3s",
    "3e",
    "3i",
    "3d",
    "4a",
    "4b",
    "4c",
    "4d",
    "4f",
    "5c",
  ];

  const SURAT_LAMARAN_TMS_OPTION_MAP = {
    "2d": "Surat pernyataan tidak sesuai format yang disyaratkan",
    "2e": "Poin pada surat pernyataan ada yang dihapus / ditambah",
    "2f": "Surat pernyataan tidak sesuai format yang disyaratkan",
    "2g": "Surat pernyataan tidak sesuai format yang disyaratkan",
    "2h": "Surat pernyataan tidak sesuai format yang disyaratkan",
    "2i": "Surat pernyataan tidak sesuai format yang disyaratkan",
    "2j": "Surat pernyataan tidak sesuai format yang disyaratkan",
    "2k": "Penggunaan meterai berulang",
    "2b": "Dokumen tidak terbaca atau blur",
    "2a": "Surat pernyataan tidak terlampir/terunggah",
  };

  const SURAT_LAMARAN_TMS_PRIORITY = ["2e", "2k", "2b", "2a", "2d", "2f", "2g", "2h", "2i", "2j"];
  // Auto-select Alasan Tidak Valid on clear Surat Lamaran WARN findings emitted by OCR server
  // (halaman terpotong / poin kurang-lebih [2e], TTD tidak terdeteksi [2h], TTD non-hitam [2i], meterai hilang [2j]).
  // Real severity="TMS" findings still take priority over promoted WARNs; textarea remains 100% manual.
  const SURAT_LAMARAN_PROMOTED_WARN_IDS = new Set(["2e", "2h", "2i", "2j"]);
  const SURAT_LAMARAN_WARN_PRIORITY = ["2e", "2h", "2i", "2j"];

  function pickHighestPriorityTms(candidates, optionMap, priorityOrder) {
    const valid = candidates.filter((c) => {
      if (!c || String(c.severity || "").toUpperCase() !== "TMS") return false;
      const id = String(c.tms_id || "").trim().toLowerCase();
      return Boolean(id && optionMap[id]);
    });
    if (!valid.length) {
      return { select: false, optionText: "", tmsId: "", reason: "" };
    }
    valid.sort((a, b) => {
      const ia = priorityOrder.indexOf(String(a.tms_id || "").trim().toLowerCase());
      const ib = priorityOrder.indexOf(String(b.tms_id || "").trim().toLowerCase());
      return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
    });
    const chosen = valid[0];
    const tmsId = String(chosen.tms_id || "").trim().toLowerCase();
    return {
      select: true,
      optionText: optionMap[tmsId],
      tmsId,
      reason: chosen.title || chosen.detail || `TMS [${tmsId}]`,
    };
  }

  function evaluateTranskripAutoTmsReason({
    usiaChecks = [],
    transkripData = null,
    prodiCheck = null,
    ipkCheck = null,
  } = {}) {
    const candidates = [];
    const checks = transkripData?.checks || {};
    let preferMissingStampOverBw = false;

    // Ignore corrupt/download-error PDF findings (Bahan Verdok Slide 7: cek koneksi dulu, jangan auto-TMS)
    if (transkripData && transkripData.ok && !transkripData.corrupt && Array.isArray(transkripData.findings)) {
      const hasLegalisirFlag =
        Boolean(checks.legalisir_detected) ||
        transkripData.findings.some(
          (f) =>
            String(f?.tms_id || "").trim().toLowerCase() === "3d" &&
            /legalisir/i.test(String(f?.title || ""))
        );
      const allowMissingStamp3i =
        !checks.bottom_stamp &&
        !checks.transkrip_tte &&
        !checks.cap_basah_exempt_pt &&
        !checks.lost_doc_exception &&
        !checks.transkrip_missing &&
        !hasLegalisirFlag;

      for (const f of transkripData.findings) {
        if (!f || f.ocr_prodi_only) continue;
        const id = String(f.tms_id || "").trim().toLowerCase();
        const sev = String(f.severity || "").toUpperCase();
        if (allowMissingStamp3i && id === "3i" && sev === "WARN") {
          candidates.push({ ...f, severity: "TMS" });
        } else {
          candidates.push(f);
        }
      }

      if (allowMissingStamp3i && checks.grayscale_bottom_stamp === false) {
        preferMissingStampOverBw = true;
      }
    }

    if (prodiCheck && prodiCheck.severity === "TMS") {
      candidates.push(prodiCheck);
    }
    if (ipkCheck && ipkCheck.severity === "TMS") {
      candidates.push(ipkCheck);
    }

    // Usia TMS is entered on the Transkrip field (Juknis Bab II), ONLY when KTP vs Ijazah DOB has no conflict WARN
    const usiaList = Array.isArray(usiaChecks) ? usiaChecks : [];
    const hasDobConflictWarn = usiaList.some((u) => u && u.severity === "WARN");
    if (!hasDobConflictWarn) {
      for (const u of usiaList) {
        if (u && u.severity === "TMS") {
          candidates.push(u);
        }
      }
    }

    const priorityOrder = preferMissingStampOverBw
      ? TRANSKRIP_TMS_PRIORITY_UNSTAMPED
      : TRANSKRIP_TMS_PRIORITY;
    return pickHighestPriorityTms(candidates, TRANSKRIP_TMS_OPTION_MAP, priorityOrder);
  }

  function evaluateSuratLamaranAutoTmsReason({ lamaranData = null } = {}) {
    if (!lamaranData || !lamaranData.ok || lamaranData.corrupt) {
      return { select: false, optionText: "", tmsId: "", reason: "" };
    }
    if (lamaranData.doc_type && lamaranData.doc_type !== "surat_lamaran") {
      return { select: false, optionText: "", tmsId: "", reason: "" };
    }
    const findings = Array.isArray(lamaranData.findings) ? lamaranData.findings : [];
    const realTms = pickHighestPriorityTms(findings, SURAT_LAMARAN_TMS_OPTION_MAP, SURAT_LAMARAN_TMS_PRIORITY);
    if (realTms.select) {
      return realTms;
    }
    const promoted = findings
      .filter((f) => {
        if (!f || String(f.severity || "").toUpperCase() !== "WARN") return false;
        const id = String(f.tms_id || "").trim().toLowerCase();
        return SURAT_LAMARAN_PROMOTED_WARN_IDS.has(id);
      })
      .map((f) => ({ ...f, severity: "TMS" }));
    return pickHighestPriorityTms(promoted, SURAT_LAMARAN_TMS_OPTION_MAP, SURAT_LAMARAN_WARN_PRIORITY);
  }

  function evaluateS1BiodataInstantTms({ usiaChecks = [], prodiCheck = null, ipkCheck = null } = {}) {
    const hits = [];
    const usiaList = Array.isArray(usiaChecks) ? usiaChecks : [];

    for (const u of usiaList) {
      if (!u) continue;
      const sev = String(u.severity || "").toUpperCase();
      if (sev === "TMS") {
        hits.push({
          tmsId: String(u.tms_id || "3s").trim().toLowerCase(),
          reason: u.title || "Usia S-1 TMS",
        });
      } else if (
        sev === "WARN" &&
        /melampaui\s+batas\s+usia/i.test(`${u.title || ""} ${u.detail || ""}`)
      ) {
        hits.push({
          tmsId: "3s",
          reason: u.title || "Konflik Tgl Lahir melampaui batas usia S-1 (TMS)",
        });
      }
    }
    if (ipkCheck && String(ipkCheck.severity || "").toUpperCase() === "TMS") {
      hits.push({
        tmsId: String(ipkCheck.tms_id || "3k").trim().toLowerCase(),
        reason: ipkCheck.title || "IPK S-1 TMS (< 2,75)",
      });
    }
    if (prodiCheck && String(prodiCheck.severity || "").toUpperCase() === "TMS") {
      hits.push({
        tmsId: String(prodiCheck.tms_id || "3m").trim().toLowerCase(),
        reason: prodiCheck.title || "Prodi tidak sesuai jabatan",
      });
    }

    return {
      hit: hits.length > 0,
      tmsId: hits[0]?.tmsId || "",
      reasons: hits.map((h) => h.reason),
    };
  }

  const METERAI_PROBLEM_RE =
    /\b(?:berulang|ganda|duplikat|tidak\s+valid|invalid|warning|error|tms|palsu|batal|gagal|kadaluarsa|kedaluwarsa|tidak\s+sah|sudah\s+digunakan|pernah\s+dipakai)\b/i;

  function hasProblematicMeteraiInfo(meteraiInfo) {
    const text = String(meteraiInfo || "").trim();
    return Boolean(text && METERAI_PROBLEM_RE.test(text));
  }

  /**
   * Enforce strict identity cross-check (no mismatch, Nama confirmed match, optional NIK/DOB match).
   */
  function validateStrictIdentityCc(cc, { docLabel, requireNikOrDobMatch = false } = {}) {
    const obj = cc || {};
    if (obj.has_mismatch) {
      return { ok: false, reason: `Identitas pada ${docLabel} berbeda dengan referensi e-KTP/SSCASN.` };
    }
    const fields = obj.fields || {};
    const namaSt = fields.nama?.status || "";
    const nikSt = fields.nik?.status || "";
    const tglSt = fields.tgl_lahir?.status || "";
    if (namaSt === "mismatch" || nikSt === "mismatch" || tglSt === "mismatch") {
      return { ok: false, reason: `Identitas pada ${docLabel} berbeda dengan referensi e-KTP/SSCASN.` };
    }
    if (namaSt !== "match") {
      return { ok: false, reason: `Nama pada ${docLabel} wajib terbaca & cocok dengan e-KTP/SSCASN.` };
    }
    if (requireNikOrDobMatch && nikSt !== "match" && tglSt !== "match") {
      return {
        ok: false,
        reason: `NIK dan Tanggal Lahir pada ${docLabel} tidak terbaca/cocok dengan SSCASN.`,
      };
    }
    return { ok: true, reason: "" };
  }

  /**
   * 0ms biodata precheck for S-1 Strict MS hunting before opening any PDF.
   */
  function evaluateS1BiodataStrictMsPrecheck({
    usiaChecks = [],
    prodiCheck = null,
    ipkCheck = null,
    tglKtp = "",
    tglIjazah = "",
    jabatan = "",
    prodi = "",
    ipk = "",
  } = {}) {
    if (!String(jabatan || "").trim()) {
      return { ok: false, reason: "Jabatan pada SSCASN kosong." };
    }
    if (!String(prodi || "").trim()) {
      return { ok: false, reason: "Program Studi pada SSCASN kosong." };
    }
    const ipkRaw = String(ipk ?? "").trim();
    if (!ipkRaw) {
      return { ok: false, reason: "IPK pada SSCASN kosong." };
    }
    const ipkNum = /^\d+(?:[.,]\d+)?$/.test(ipkRaw) ? parseFloat(ipkRaw.replace(",", ".")) : NaN;
    if (Number.isNaN(ipkNum) || ipkNum < 2.75) {
      return { ok: false, reason: `IPK SSCASN (${ipkRaw}) belum memenuhi minimal 2,75.` };
    }

    const usiaOk = validateS1UsiaAndDobClean(usiaChecks, tglKtp, tglIjazah);
    if (!usiaOk.ok) {
      return usiaOk;
    }

    if (!prodiCheck || String(prodiCheck.severity || "").toUpperCase() !== "MS") {
      return {
        ok: false,
        reason: `Kualifikasi Program Studi SSCASN belum MS (${prodiCheck?.title || "perlu Kompulir/tidak sesuai"}).`,
      };
    }
    if (!ipkCheck || String(ipkCheck.severity || "").toUpperCase() !== "MS") {
      return {
        ok: false,
        reason: `IPK SSCASN belum terkonfirmasi MS (${ipkCheck?.title || "minimal 2,75"}).`,
      };
    }

    return { ok: true, reason: "Biodata S-1 (Usia, Prodi & IPK SSCASN) bersih MS." };
  }

  /**
   * Strict S-1 Transkrip + Akreditasi evaluator (Stage 3 fail-closed gate before KTP/Lamaran).
   */
  function evaluateS1StrictMsTranskrip({
    usiaChecks = [],
    prodiCheck = null,
    prodiOcrCheck = null,
    ipkCheck = null,
    transkripData = null,
    ktpRef = {},
    sscasnIdentity = {},
    tglLulusRef = "",
    tahunLulusRef = "",
    perguruanTinggiRef = "",
    strictProdiIpk = true,
  } = {}) {
    if (!transkripData || !transkripData.ok || transkripData.corrupt) {
      return { ok: false, reason: "Dokumen Transkrip + Akreditasi gagal dibaca atau corrupt." };
    }
    if (transkripData.doc_type && transkripData.doc_type !== "transkrip") {
      return { ok: false, reason: "Jenis dokumen bukan Transkrip Nilai S-1." };
    }

    const autoValid = evaluateS1TranskripAutoValid({
      usiaChecks,
      prodiCheck,
      prodiOcrCheck,
      ipkCheck,
      transkripData,
      ktpRef,
      sscasnIdentity,
    });
    if (!autoValid.allow) {
      return { ok: false, reason: autoValid.reason };
    }

    const checks = transkripData.checks || {};
    if (checks.non_s1_jenjang_found) {
      return {
        ok: false,
        reason: `Terdeteksi penanda jenjang non-S-1 (${checks.non_s1_jenjang_found}) pada Transkrip (TMS 3p).`,
      };
    }

    const idOk = validateStrictIdentityCc(transkripData.cross_check, {
      docLabel: "Transkrip",
      requireNikOrDobMatch: false,
    });
    if (!idOk.ok) {
      return idOk;
    }

    if (strictProdiIpk !== false) {
      const prodiFound = String(checks.prodi_found || "").trim();
      if (!prodiFound || checks.prodi_matches_ref !== true) {
        return {
          ok: false,
          reason: "Program Studi pada Transkrip wajib terbaca OCR dan cocok dengan SSCASN.",
        };
      }
      if (!prodiOcrCheck || String(prodiOcrCheck.severity || "").toUpperCase() !== "MS") {
        return {
          ok: false,
          reason: `Program Studi hasil OCR Transkrip belum MS (${prodiOcrCheck?.title || "cek manual"}).`,
        };
      }
      if (checks.ipk_matches_ref !== true) {
        return {
          ok: false,
          reason: "IPK pada Transkrip wajib terbaca OCR dan cocok dengan inputan SSCASN.",
        };
      }

      if (checks.akred_present) {
        const akredInlineOverrideMs = checks.akred_inline_override_ms === true;
        if (!akredInlineOverrideMs && !String(perguruanTinggiRef || "").trim()) {
          return {
            ok: false,
            reason: "Nama Perguruan Tinggi pada SSCASN kosong — wajib ada untuk memverifikasi Akreditasi.",
          };
        }
        const akredOnlineOverrideMs =
          checks.akred_lookup_ms === true ||
          checks.akred_ptn_ms === true ||
          akredInlineOverrideMs;
        if (!akredInlineOverrideMs && checks.akred_pt_matches_ref === false) {
          return {
            ok: false,
            reason: "Nama Perguruan Tinggi pada bukti Akreditasi berbeda dengan riwayat pendidikan SSCASN.",
          };
        }
        if (!akredInlineOverrideMs && checks.akred_prodi_matches_ref === false) {
          return {
            ok: false,
            reason: "Program Studi pada bukti Akreditasi berbeda dengan Prodi yang dilamar.",
          };
        }
        if (!akredOnlineOverrideMs) {
          if (checks.akred_pt_checked !== true || checks.akred_pt_matches_ref !== true) {
            return {
              ok: false,
              reason: "Nama Perguruan Tinggi pada bukti Akreditasi belum terkonfirmasi cocok dengan SSCASN.",
            };
          }
          if (checks.akred_multi_row_ambiguous) {
            return {
              ok: false,
              reason: "Tabel Akreditasi multi-baris belum terisolasi per Program Studi pelamar.",
            };
          }

          const gradDateFound = String(checks.grad_date_found || "").trim();
          const gradMs = parseIsoDateUtcMs(gradDateFound);
          const tglRefStr = String(tglLulusRef || "").trim();
          const tglRefMs = parseIsoDateUtcMs(tglRefStr);
          const akredGradUsed = String(checks.akred_grad_used || "").trim();
          const akredGradUsedMs = parseIsoDateUtcMs(akredGradUsed);
          const hasOcrGrad = /^\d{4}-\d{2}-\d{2}$/.test(gradDateFound) && gradMs !== null;
          const effectiveGradDate = hasOcrGrad
            ? gradDateFound
            : /^\d{4}-\d{2}-\d{2}$/.test(akredGradUsed) && akredGradUsedMs !== null
            ? akredGradUsed
            : /^\d{4}-\d{2}-\d{2}$/.test(tglRefStr) && tglRefMs !== null
            ? tglRefStr
            : "";
          const effectiveGradMs = parseIsoDateUtcMs(effectiveGradDate);
          if (!effectiveGradDate || effectiveGradMs === null || checks.akred_grad_exact === false) {
            return {
              ok: false,
              reason: "Tanggal Kelulusan/Yudisium maupun Tanggal Ijazah SSCASN eksak (YYYY-MM-DD) belum tersedia.",
            };
          }
          if (!Array.isArray(checks.akred_ranges) || checks.akred_ranges.length === 0) {
            return { ok: false, reason: "Rentang masa berlaku Akreditasi tidak terbaca OCR." };
          }
          if (!["valid", "jeda"].includes(checks.akred_validity)) {
            return { ok: false, reason: "Masa berlaku Akreditasi tidak mencakup tanggal kelulusan." };
          }

          const gradYear = Number(effectiveGradDate.slice(0, 4));
          const tahunMatch = String(tahunLulusRef || "").trim().match(/\b((?:19|20)\d{2})\b/);
          if (hasOcrGrad && tglRefStr && /^\d{4}-\d{2}-\d{2}$/.test(tglRefStr) && tglRefMs !== null) {
            const daysEarlier = (gradMs - tglRefMs) / 86400000;
            if (daysEarlier > 60) {
              return {
                ok: false,
                reason: `Tanggal Ijazah SSCASN (${tglRefStr}) lebih awal > 60 hari dari Tanggal Kelulusan OCR (${gradDateFound}).`,
              };
            }
          }
          const effRefYear = tahunMatch
            ? Number(tahunMatch[1])
            : tglRefMs !== null
            ? new Date(tglRefMs).getUTCFullYear()
            : null;
          if (effRefYear !== null && Math.abs(gradYear - effRefYear) > 1) {
            return {
              ok: false,
              reason: `Tahun kelulusan (${gradYear}) berselisih > 1 tahun dengan Tahun Lulus SSCASN (${effRefYear}).`,
            };
          }
        }
      } else {
        const pageCount = Number(transkripData.page_count) || 1;
        const hasAlternateAkredMs =
          checks.akred_inline_ms === true ||
          checks.akred_ptn_ms === true ||
          checks.akred_lookup_ms === true;
        if (!hasAlternateAkredMs) {
          return {
            ok: false,
            reason:
              checks.pt_status === "pts"
                ? "PTS tanpa SS Akreditasi — hasil cek BAN-PT/LAM belum terkonfirmasi MS."
                : "Bukti Akreditasi tidak terlampir dan tidak memenuhi pengecualian inline/PTN/BAN-PT.",
          };
        }
        if (pageCount >= 2 && (checks.any_page_blurry || checks.has_sparse_extra_page)) {
          return {
            ok: false,
            reason: "PDF 2+ halaman memiliki halaman tambahan buram/kosong.",
          };
        }
      }
    }

    return { ok: true, reason: autoValid.reason };
  }

  function findBlockingFinding(findings, severities = ["TMS", "WARN"]) {
    const list = Array.isArray(findings) ? findings : [];
    return list.find((f) => severities.includes(String(f?.severity || "").toUpperCase())) || null;
  }

  function evaluateStrictMsKtp(ktpData) {
    if (!ktpData || !ktpData.ok || ktpData.corrupt) {
      return { ok: false, reason: "Dokumen e-KTP gagal dibaca atau corrupt.", ktpNeedsVisualCheck: false };
    }
    if (ktpData.doc_type && ktpData.doc_type !== "ktp") {
      return { ok: false, reason: "Jenis dokumen bukan e-KTP.", ktpNeedsVisualCheck: false };
    }
    const ktpBlocker = findBlockingFinding(ktpData.findings, ["TMS", "WARN"]);
    if (ktpBlocker) {
      return {
        ok: false,
        reason: `e-KTP belum bersih (${ktpBlocker.title || "ada temuan TMS/WARN"}).`,
        ktpNeedsVisualCheck: false,
      };
    }
    const cc = ktpData.cross_check || {};
    const fields = cc.fields || {};
    if (
      cc.has_mismatch ||
      fields.nama?.status === "mismatch" ||
      fields.nik?.status === "mismatch" ||
      fields.tgl_lahir?.status === "mismatch"
    ) {
      return {
        ok: false,
        reason: "Identitas pada e-KTP berbeda dengan referensi SSCASN.",
        ktpNeedsVisualCheck: false,
      };
    }
    const namaMatched = fields.nama?.status === "match";
    const nikOrDobMatched = fields.nik?.status === "match" || fields.tgl_lahir?.status === "match";
    return {
      ok: true,
      reason: "",
      ktpNeedsVisualCheck: !(namaMatched && nikOrDobMatched),
    };
  }

  function evaluateStrictMsSuratLamaran({
    lamaranData,
    ktpData,
    ktpRef,
    sscasnIdentity,
    meteraiInfo,
    strictLamaran,
  }) {
    if (!lamaranData || !lamaranData.ok || lamaranData.corrupt) {
      return { ok: false, reason: "Dokumen Surat Lamaran gagal dibaca atau corrupt.", lamaranNeedsVisualCheck: false };
    }
    if (lamaranData.doc_type && lamaranData.doc_type !== "surat_lamaran") {
      return { ok: false, reason: "Jenis dokumen bukan Surat Lamaran & Pernyataan.", lamaranNeedsVisualCheck: false };
    }

    const lmFindings = Array.isArray(lamaranData.findings) ? lamaranData.findings : [];
    const lmTms = findBlockingFinding(lmFindings, ["TMS"]);
    if (lmTms) {
      return {
        ok: false,
        reason: `Surat Lamaran TMS (${lmTms.title || lmTms.tms_id || "tidak memenuhi syarat"}).`,
        lamaranNeedsVisualCheck: false,
      };
    }

    const lmCc = lamaranData.cross_check || {};
    const lmFields = lmCc.fields || {};
    if (
      lmCc.has_mismatch ||
      lmFields.nama?.status === "mismatch" ||
      lmFields.nik?.status === "mismatch" ||
      lmFields.tgl_lahir?.status === "mismatch"
    ) {
      return { ok: false, reason: "Identitas pada Surat Lamaran berbeda dengan e-KTP.", lamaranNeedsVisualCheck: false };
    }

    const lamaranAutoValid = evaluateSuratLamaranAutoValid({ lamaranData, ktpData, ktpRef });
    const lmWarn = findBlockingFinding(lmFindings, ["WARN"]);
    const meteraiProblem = hasProblematicMeteraiInfo(meteraiInfo);

    if (!strictLamaran) {
      const lamaranNeedsVisualCheck = !lamaranAutoValid.allow || Boolean(lmWarn) || meteraiProblem;
      return {
        ok: true,
        reason: lamaranNeedsVisualCheck
          ? "Biodata, e-KTP & Transkrip+Akreditasi S-1 ketat MS (Surat Lamaran perlu cek visual singkat)."
          : "Seluruh syarat S-1 (Biodata, e-KTP, Transkrip+Akreditasi & Surat Lamaran) bersih MS.",
        lamaranNeedsVisualCheck,
      };
    }

    if (!lamaranAutoValid.allow) {
      return {
        ok: false,
        reason: lamaranAutoValid.reason || "Surat Lamaran belum memenuhi syarat Auto-Valid penuh.",
        lamaranNeedsVisualCheck: false,
      };
    }
    if (lmWarn) {
      return {
        ok: false,
        reason: `Surat Lamaran masih memiliki WARN (${lmWarn.title || "cek visual"}).`,
        lamaranNeedsVisualCheck: false,
      };
    }

    const lmPageCount = Number(lamaranData.page_count) || 0;
    if (lmPageCount < 2) {
      return {
        ok: false,
        reason: `Surat Lamaran + Pernyataan wajib minimal 2 halaman (terbaca ${lmPageCount}).`,
        lamaranNeedsVisualCheck: false,
      };
    }

    const pts = lamaranData.checks?.pernyataan_points || null;
    if (!pts || typeof pts !== "object") {
      return {
        ok: false,
        reason: "Hasil deteksi 11 butir Surat Pernyataan tidak tersedia.",
        lamaranNeedsVisualCheck: false,
      };
    }
    if (!Array.isArray(pts.missing_numbers) || pts.missing_numbers.length > 0) {
      return {
        ok: false,
        reason: "Ada butir pernyataan yang hilang/tidak terbaca pada Surat Pernyataan.",
        lamaranNeedsVisualCheck: false,
      };
    }
    if (!Array.isArray(pts.extra_numbers) || pts.extra_numbers.length > 0) {
      return {
        ok: false,
        reason: "Terdeteksi poin tambahan di luar 11 butir baku Surat Pernyataan.",
        lamaranNeedsVisualCheck: false,
      };
    }
    const butirCount = Number(pts.butir_count);
    if (!Number.isFinite(butirCount) || butirCount < 10) {
      return {
        ok: false,
        reason: `Butir Surat Pernyataan terbaca ${Number.isFinite(butirCount) ? butirCount : 0}/11 (< 10).`,
        lamaranNeedsVisualCheck: false,
      };
    }

    const hasNikOrDobRef = Boolean(
      String(ktpRef?.nik || sscasnIdentity?.nik || "").trim() ||
        String(ktpRef?.tgl_lahir || sscasnIdentity?.tgl_lahir || "").trim()
    );
    const lmIdOk = validateStrictIdentityCc(lmCc, {
      docLabel: "Surat Lamaran",
      requireNikOrDobMatch:
        hasNikOrDobRef ||
        lmFields.nik?.status === "unreadable" ||
        lmFields.tgl_lahir?.status === "unreadable",
    });
    if (!lmIdOk.ok) {
      return { ok: false, reason: lmIdOk.reason, lamaranNeedsVisualCheck: false };
    }

    if (meteraiProblem) {
      return {
        ok: false,
        reason: `Terdeteksi catatan masalah meterai pada SSCASN (${String(meteraiInfo).trim()}).`,
        lamaranNeedsVisualCheck: false,
      };
    }

    return {
      ok: true,
      reason: "Seluruh syarat S-1 ketat (Biodata, e-KTP, Transkrip+Akreditasi & Surat Lamaran penuh) bersih MS.",
      lamaranNeedsVisualCheck: false,
    };
  }

  /**
   * Full Stage 4 Strict MS S-1 evaluator combining extra docs, e-KTP, Transkrip+Akreditasi, and Surat Lamaran.
   */
  function evaluateS1StrictMs({
    usiaChecks = [],
    prodiCheck = null,
    prodiOcrCheck = null,
    ipkCheck = null,
    ktpData = null,
    transkripData = null,
    lamaranData = null,
    ktpRef = {},
    sscasnIdentity = {},
    tglLulusRef = "",
    tahunLulusRef = "",
    perguruanTinggiRef = "",
    docFetchFailed = false,
    extraDocs = [],
    meteraiInfo = "",
    strictProdiIpk = true,
    strictLamaran = false,
  } = {}) {
    if (docFetchFailed) {
      return {
        ok: false,
        reason: "Ada dokumen yang gagal diunduh/diambil dari SSCASN.",
        lamaranNeedsVisualCheck: false,
        ktpNeedsVisualCheck: false,
      };
    }

    const extras = Array.isArray(extraDocs) ? extraDocs.filter(Boolean) : [];
    if (extras.length > 0) {
      const extraLabels = extras
        .map((d) => (typeof d === "string" ? d : d?.label || d?.buttonText || d?.docType || "dokumen tambahan"))
        .slice(0, 3)
        .join(", ");
      return {
        ok: false,
        reason: `Terdapat dokumen tambahan di halaman detail (${extraLabels}) — wajib cek manual.`,
        lamaranNeedsVisualCheck: false,
        ktpNeedsVisualCheck: false,
      };
    }

    const ktpEval = evaluateStrictMsKtp(ktpData);
    if (!ktpEval.ok) {
      return {
        ok: false,
        reason: ktpEval.reason,
        lamaranNeedsVisualCheck: false,
        ktpNeedsVisualCheck: false,
      };
    }

    const trEval = evaluateS1StrictMsTranskrip({
      usiaChecks,
      prodiCheck,
      prodiOcrCheck,
      ipkCheck,
      transkripData,
      ktpRef,
      sscasnIdentity,
      tglLulusRef,
      tahunLulusRef,
      perguruanTinggiRef,
      strictProdiIpk,
    });
    if (!trEval.ok) {
      return {
        ok: false,
        reason: trEval.reason,
        lamaranNeedsVisualCheck: false,
        ktpNeedsVisualCheck: false,
      };
    }

    const lmEval = evaluateStrictMsSuratLamaran({
      lamaranData,
      ktpData,
      ktpRef,
      sscasnIdentity,
      meteraiInfo,
      strictLamaran,
    });
    return {
      ...lmEval,
      ktpNeedsVisualCheck: Boolean(lmEval.ok && ktpEval.ktpNeedsVisualCheck),
    };
  }

  function extractTopLevelPdfDicts(raw) {
    const dicts = [];
    const len = raw.length;
    let i = 0;
    let depth = 0;
    let start = -1;

    while (i < len) {
      const ch = raw.charCodeAt(i);
      // Skip PDF comments (% ... \n)
      if (ch === 37 /* % */) {
        while (i < len && raw.charCodeAt(i) !== 10 && raw.charCodeAt(i) !== 13) i += 1;
        continue;
      }
      // Skip literal strings (...) with backslash escapes and balanced parentheses
      if (ch === 40 /* ( */ && depth > 0) {
        let pDepth = 1;
        i += 1;
        while (i < len && pDepth > 0) {
          const c = raw.charCodeAt(i);
          if (c === 92 /* \ */) {
            i += 2;
            continue;
          }
          if (c === 40) pDepth += 1;
          else if (c === 41) pDepth -= 1;
          i += 1;
        }
        continue;
      }
      // Handle << (dict open) vs <...> (hex string)
      if (ch === 60 /* < */) {
        if (i + 1 < len && raw.charCodeAt(i + 1) === 60) {
          if (depth === 0) start = i;
          depth += 1;
          i += 2;
          continue;
        }
        if (depth > 0) {
          i += 1;
          while (i < len && raw.charCodeAt(i) !== 62 /* > */) i += 1;
          i += 1;
          continue;
        }
      }
      if (ch === 62 /* > */ && i + 1 < len && raw.charCodeAt(i + 1) === 62) {
        if (depth > 0) {
          depth -= 1;
          i += 2;
          if (depth === 0 && start >= 0) {
            dicts.push(raw.slice(start, i));
            start = -1;
          }
          continue;
        }
      }
      i += 1;
    }
    return dicts;
  }

  function parsePdfPageCountFromBytes(input) {
    let bytes = null;
    if (input instanceof Uint8Array) {
      bytes = input;
    } else if (ArrayBuffer.isView(input)) {
      bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    } else if (input instanceof ArrayBuffer || Object.prototype.toString.call(input) === "[object ArrayBuffer]") {
      bytes = new Uint8Array(input);
    }
    if (!bytes || bytes.length < 16) return null;

    const chunkSize = 0x8000;
    const parts = [];
    for (let i = 0; i < bytes.length; i += chunkSize) {
      const sub = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
      parts.push(String.fromCharCode.apply(null, sub));
    }
    const raw = parts.join("");

    if (raw.slice(0, 1024).indexOf("%PDF-") === -1) return null;
    if (/\/ObjStm\b/.test(raw) || /\/Encrypt\b/.test(raw)) return null;
    const xrefMatches = raw.match(/\bstartxref\b/g);
    if (xrefMatches && xrefMatches.length > 1) return null;

    const dicts = extractTopLevelPdfDicts(raw);
    const rootCounts = [];
    for (const dict of dicts) {
      if (!/\/Type\s*\/Pages\b/.test(dict)) continue;
      // Only consider root /Pages nodes (child /Pages nodes have /Parent)
      if (/\/Parent\b/.test(dict)) continue;
      // Reject indirect /Count references like "/Count 12 0 R"
      const cm = dict.match(/\/Count\s+(\d+)\b(?!\s+\d+\s+R\b)/);
      if (!cm) return null;
      const n = parseInt(cm[1], 10);
      if (!Number.isFinite(n) || n < 1) return null;
      rootCounts.push(n);
    }
    // Fail-closed if 0 or >1 root /Pages nodes found (e.g. rewritten PDF with orphan /Pages)
    return rootCounts.length === 1 ? rootCounts[0] : null;
  }

  function normalizeTmsGuardCardKind(rawType, docData = null) {
    let dt = String(rawType || "").trim().toLowerCase();
    if (!dt || dt === "auto") {
      dt = String(docData?.doc_type || "").trim().toLowerCase();
    }
    if (dt === "transkrip" || dt === "transkrip_slta") return "transkrip";
    if (dt === "surat_lamaran") return "surat_lamaran";
    if (dt === "akreditasi" || dt === "disabilitas" || dt === "oap") return dt;
    return "";
  }

  function collectActiveTmsGuardItems({
    usiaChecks = [],
    prodiCheck = null,
    ipkCheck = null,
    transkripData = null,
    lamaranData = null,
    docData = null,
    docType = "",
    source = "",
  } = {}) {
    const items = [];
    const seen = new Set();

    const pushIfTms = (itemSource, cardKind, f) => {
      if (!f || !cardKind) return;
      if (String(f.severity || "").trim().toUpperCase() !== "TMS") return;
      const tmsId = String(f.tms_id || "").trim().toLowerCase();
      const title = String(f.title || f.detail || (tmsId ? `TMS ${tmsId.toUpperCase()}` : "Temuan TMS")).trim();
      const detail = String(f.detail || "").trim();
      const dedupeKey = `${itemSource}|${cardKind}|${tmsId}|${title.toLowerCase()}`;
      if (seen.has(dedupeKey)) return;
      seen.add(dedupeKey);
      items.push({
        key: dedupeKey,
        source: itemSource,
        cardKind,
        tmsId,
        title,
        detail,
      });
    };

    const bioSource = source || "biodata";
    const usiaList = Array.isArray(usiaChecks) ? usiaChecks : [];
    for (const u of usiaList) {
      pushIfTms(bioSource, "transkrip", u);
    }
    pushIfTms(bioSource, "transkrip", prodiCheck);
    pushIfTms(bioSource, "transkrip", ipkCheck);

    const pushDocFindings = (data, explicitType, defaultSource) => {
      if (!data || !data.ok || data.corrupt || !Array.isArray(data.findings)) return;
      const cardKind = normalizeTmsGuardCardKind(explicitType, data);
      if (!cardKind) return;
      const src = source || defaultSource || `doc:${cardKind}`;
      for (const f of data.findings) {
        if (f?.ocr_prodi_only) continue;
        pushIfTms(src, cardKind, f);
      }
    };

    pushDocFindings(transkripData, "transkrip", "doc:transkrip");
    pushDocFindings(lamaranData, "surat_lamaran", "doc:surat_lamaran");
    if (docData) {
      pushDocFindings(docData, docType, "");
    }

    return items;
  }

  // ==================== SUPERVISI CONCLUSION ENGINE ====================
  // Compares Verifikator decision (TMS/MS) against actual OCR + Juknis 2026 findings.
  // Returns { tone: "ok"|"koreksi"|"warn", action: "SETUJU"|"KOREKSI"|"CEK_MANUAL", headline, summary, details, recommendedNote, stats }.

  function supSplitReasonLines(alasanText, docReasons) {
    const rawParts = [];
    const seen = new Set();
    const pushPart = (s) => {
      const cleaned = String(s || "")
        .replace(/^\s*(?:[-•*]|\d+[.)])\s*/, "")
        .replace(/\s+/g, " ")
        .trim();
      if (!cleaned) return;
      // Filter out pure boilerplate header lines
      if (/^(?:alasan\s+tidak\s+lulus(?:\s+verifikasi)?|pesan\s*(?:\/\s*alasan)?\s*tms)\s*[:\-]?$/i.test(cleaned)) {
        return;
      }
      const key = cleaned.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      rawParts.push(cleaned);
    };

    const text = String(alasanText || "").trim();
    if (text) {
      for (const line of text.split(/\r?\n|;\s+/)) {
        pushPart(line);
      }
    }
    if (Array.isArray(docReasons)) {
      for (const dr of docReasons) {
        for (const line of String(dr || "").split(/\r?\n|;\s+/)) {
          pushPart(line);
        }
      }
    }
    return rawParts;
  }

  function supDetectDocScope(text) {
    const low = String(text || "").toLowerCase();
    const isLamaran = /\b(?:surat\s+lamaran|surat\s+pernyataan|e[\-\s]?meterai|meterai|menteri\s+hukum|nomenklatur\s+kementerian|butir[\-\s]*butir|11\s*butir|format\s+baku|tinta\s+hitam|pena\s+bertinta|ditandatangani\s+(?:oleh\s+)?pelamar)\b/.test(low);
    const isTranskrip = /\b(?:transkrip|transkip|daftar\s+nilai|skhun?|shun|\bskl\b|rapor|raport|\bipk\b|program\s+studi|prodi|kualifikasi\s+pendidikan|jenjang\s+pendidikan|cap\s+basah|stempel|kepala\s+sekolah|batas\s+usia|usia\s+pelamar|umur|akreditasi|ban[\-\s]*pt|bianglala|cum\s*laude|dengan\s+pujian|slta|sederajat)\b/.test(low);
    if (isLamaran && !isTranskrip) return "surat_lamaran";
    if (isTranskrip && !isLamaran) return "transkrip";
    if (isLamaran && isTranskrip) {
      // Tie-break by prefix before ":" (official template format: "<DOC>: <REASON>")
      const prefix = low.split(":")[0] || "";
      if (/lamaran|pernyataan|meterai/.test(prefix)) return "surat_lamaran";
      if (/transkrip|transkip|daftar\s+nilai|usia|akreditasi/.test(prefix)) return "transkrip";
    }
    return "any";
  }

  function supFindDocFinding(ocrData, pred) {
    const arr = Array.isArray(ocrData?.findings) ? ocrData.findings : [];
    for (const f of arr) {
      if (f && pred(f)) return f;
    }
    return null;
  }

  function parseSupervisiTmsClaims(alasanText, docReasons = []) {
    const lines = supSplitReasonLines(alasanText, docReasons);
    const claims = [];

    const rules = [
      {
        code: "only_akreditasi",
        tmsId: "2o",
        label: "Hanya Akreditasi (Tanpa Transkrip)",
        defaultScope: "transkrip",
        re: /hanya\s+(?:melampirkan\s+)?akreditasi|tanpa\s+transkri?p/i,
      },
      {
        code: "not_uploaded",
        tmsId: "2a/2m",
        label: "Dokumen Tidak Diunggah",
        defaultScope: "any",
        re: /(?:dokumen(?:\s+yang\s+dipersyaratkan)?\s+tidak\s+diunggah|belum\s+mengunggah|tidak\s+melampirkan\s+dokumen)/i,
      },
      {
        code: "corrupt",
        tmsId: "2c/3b",
        label: "File Corrupt / Tidak Bisa Dibuka",
        defaultScope: "any",
        re: /file\s+corrupt|korup|tidak\s+dapat\s+terbuka|tidak\s+bisa\s+dibuka|gagal\s+terbuka/i,
      },
      {
        code: "meterai_invalid",
        tmsId: "2k",
        label: "Meterai Palsu / Bekas / Duplikasi",
        defaultScope: "surat_lamaran",
        re: /meterai\s+palsu|bekas\s+pakai|duplikasi|qr\s+e[\-\s]?meterai\s+tidak\s+valid|e[\-\s]?meterai.*tidak\s+valid/i,
      },
      {
        code: "tte_invalid",
        tmsId: "2j2/3e2",
        label: "TTD Elektronik / Barcode Tidak Valid",
        defaultScope: "any",
        re: /(?:tanda\s+tangan\s+elektronik|tte|scan\s+ttd\s+barcode|barcode).*tidak\s+valid/i,
      },
      {
        code: "age_limit",
        tmsId: "3q/3r/3s",
        label: "Batas Usia",
        defaultScope: "transkrip",
        re: /batas\s+usia|usia\s+pelamar|melampaui\s+batas\s+usia|melebihi\s+(?:batas\s+)?usia|kurang\s+dari\s+18\s+tahun|(?:di\s*atas|lebih\s+dari|melebihi)\s+(?:28|30|35)\s+tahun|umur\s+(?:melebihi|lewat|kurang)/i,
      },
      {
        code: "no_stamp_pengesahan",
        tmsId: "3i/3e",
        label: "Tidak Ada Cap Stempel / Pengesahan",
        defaultScope: "transkrip",
        re: /tidak\s+ada\s+(?:pengesahan|cap\s+basah|cap|stempel|tanda\s+tangan\s+pejabat)|tanpa\s+(?:pengesahan|cap\s+basah|cap|stempel)|tidak\s+dibubuhi\s+(?:cap|stempel)|belum\s+disahkan|tidak\s+berstempel/i,
      },
      {
        code: "bw_photocopy",
        tmsId: "2d/3d",
        label: "Bukan Scan Asli Berwarna / Fotokopi / Hitam Putih",
        defaultScope: "any",
        re: /bukan\s+scan\s+asli\s+berwarna|tidak\s+berwarna|hitam[\s\-]*putih|black\s*(?:and|&)\s*white|grayscale|fotokop[iy]|foto\s+copy|legalisir|legalisasi/i,
      },
      {
        code: "skhu_skl_sementara",
        tmsId: "3o/3f",
        label: "Menggunakan SKHU / SKHUN / SKL / Sementara",
        defaultScope: "transkrip",
        re: /\bskhun?\b|\bshun\b|\bskl\b|surat\s+keterangan\s+lulus|transkri?p\s+nilai\s+sementara|daftar\s+nilai\s+sementara/i,
      },
      {
        code: "rapor_only",
        tmsId: "3v",
        label: "Hanya Nilai Rapor (Bukan Daftar Nilai Kelulusan)",
        defaultScope: "transkrip",
        re: /hanya\s+(?:melampirkan\s+|mengunggah\s+)?(?:nilai\s+)?rapo?rt?|bukan\s+daftar\s+nilai\s+kelulusan.*rapo?rt?|buku\s+rapo?rt?/i,
      },
      {
        code: "wrong_level",
        tmsId: "3p",
        label: "Jenjang Pendidikan Tidak Sesuai",
        defaultScope: "transkrip",
        re: /jenjang\s+pendidikan\s+tidak\s+sesuai|bukan\s+slta|bukan\s+s[\-\s]?1|d[\-\s]?iv\s+melamar/i,
      },
      {
        code: "no_meterai",
        tmsId: "2j",
        label: "Tidak Dibubuhi Meterai / e-Meterai Rp10.000",
        defaultScope: "surat_lamaran",
        re: /tidak\s+(?:dibubuhi|ada|menggunakan|terdapat)\s+(?:e[\-\s]?)?meterai|tanpa\s+(?:e[\-\s]?)?meterai|belum\s+(?:dibubuhi\s+)?(?:e[\-\s]?)?meterai|tidak\s+bermeterai/i,
      },
      {
        code: "non_black_ink",
        tmsId: "2i",
        label: "TTD Bukan Tinta Hitam",
        defaultScope: "surat_lamaran",
        re: /bukan\s+(?:menggunakan\s+)?(?:pena\s+(?:ber)?)?tinta\s+hitam|tinta\s+(?:biru|merah|hijau)|pulpen\s+biru|selain\s+tinta\s+hitam/i,
      },
      {
        code: "no_signature",
        tmsId: "2h",
        label: "Dokumen Tidak Ditandatangani Pelamar",
        defaultScope: "surat_lamaran",
        re: /tidak\s+ditandatangani|tidak\s+ada\s+(?:tanda\s+tangan|ttd)|tanpa\s+(?:tanda\s+tangan|ttd)|belum\s+ditandatangani/i,
      },
      {
        code: "wrong_addressee",
        tmsId: "2g",
        label: "Tujuan / Nomenklatur Kementerian Hukum RI Tidak Sesuai",
        defaultScope: "surat_lamaran",
        re: /tidak\s+ditujukan\s+kepada\s+menteri\s+hukum|nomenklatur\s+kementerian|tujuan\s+surat\s+tidak\s+sesuai|menteri\s+hukum\s+dan\s+ham|kemenkumham/i,
      },
      {
        code: "incomplete_points",
        tmsId: "2e",
        label: "Halaman Terpotong / Butir Pernyataan Tidak Lengkap",
        defaultScope: "surat_lamaran",
        re: /halaman\s+terpotong|butir[\-\s]*butir.*tidak\s+lengkap|pernyataan\s+tidak\s+lengkap|kurang\s+dari\s+11|hanya\s+1\s+halaman/i,
      },
      {
        code: "ipk_below_min",
        tmsId: "3k",
        label: "IPK Kurang dari 2,75",
        defaultScope: "transkrip",
        re: /(?:ipk|indeks\s+prestasi\s+kumulatif).*(?:kurang\s+dari|di\s*bawah|<)\s*2[.,]75|(?:ipk|indeks\s+prestasi\s+kumulatif).*tidak\s+memenuhi/i,
      },
      {
        code: "wrong_prodi",
        tmsId: "3m/3n",
        label: "Kualifikasi Pendidikan / Prodi Tidak Sesuai",
        defaultScope: "transkrip",
        re: /kualifikasi\s+pendidikan|nomenklatur\s+program\s+studi|(?:program\s+studi|prodi|jurusan)\s+tidak\s+sesuai/i,
      },
      {
        code: "name_mismatch",
        tmsId: "3j",
        label: "Nama Tidak Sama / Dokumen Orang Lain",
        defaultScope: "transkrip",
        re: /nama\s+yang\s+tertera.*tidak\s+sama|beda\s+nama|dokumen\s+orang\s+lain|nama\s+tidak\s+(?:sama|sesuai)/i,
      },
      {
        code: "blurry",
        tmsId: "2b/3a",
        label: "Dokumen Buram / Tidak Terbaca",
        defaultScope: "any",
        re: /sama\s+sekali\s+tidak\s+terbaca|buram|blur|tidak\s+jelas/i,
      },
      {
        code: "wrong_format",
        tmsId: "2f",
        label: "Format / Redaksional Surat Tidak Sesuai SSCASN 2026",
        defaultScope: "surat_lamaran",
        re: /format\s+baku|redaksional\s+diubah|tidak\s+sesuai\s+(?:dengan\s+)?format/i,
      },
      {
        code: "akreditasi",
        tmsId: "4a/4b",
        label: "Akreditasi PT / Prodi",
        defaultScope: "transkrip",
        re: /\bakreditasi\b|ban[\-\s]*pt|bianglala|masa\s+berlaku\s+akreditasi/i,
      },
    ];

    for (const rawLine of lines) {
      const detectedScope = supDetectDocScope(rawLine);
      const matchedInLine = [];
      for (const rule of rules) {
        if (!rule.re.test(rawLine)) continue;
        // Avoid matching generic "akreditasi" when "only_akreditasi" already matched
        if (rule.code === "akreditasi" && matchedInLine.some((c) => c.code === "only_akreditasi")) continue;
        // Avoid matching generic "no_meterai" when "meterai_invalid" already matched
        if (rule.code === "no_meterai" && matchedInLine.some((c) => c.code === "meterai_invalid")) continue;
        // Avoid matching generic "no_signature" when "tte_invalid" or "no_stamp_pengesahan" already matched
        if (
          rule.code === "no_signature" &&
          matchedInLine.some((c) => c.code === "tte_invalid" || c.code === "no_stamp_pengesahan")
        ) {
          continue;
        }
        // Avoid matching "bw_photocopy" solely on "cap basah" (already not in regex) or inside a pure lost/rusak note
        const scope = detectedScope !== "any" ? detectedScope : rule.defaultScope;
        matchedInLine.push({
          code: rule.code,
          tmsId: rule.tmsId,
          docScope: scope,
          label: rule.label,
          rawText: rawLine,
        });
      }
      if (matchedInLine.length > 0) {
        claims.push(...matchedInLine);
      } else {
        claims.push({
          code: "unknown_claim",
          tmsId: "",
          docScope: detectedScope,
          label: rawLine.length > 72 ? `${rawLine.slice(0, 69)}...` : rawLine,
          rawText: rawLine,
        });
      }
    }
    return claims;
  }

  function supPickScopedDoc(docs, scope) {
    if (scope === "surat_lamaran") return docs.surat_lamaran || null;
    if (scope === "transkrip") return docs.transkrip || null;
    return null;
  }

  function supEvaluateSingleClaim(claim, ctx) {
    const { docs, usiaChecks, prodiCheck, ipkCheck, jenjang, ocrOffline } = ctx;
    const targetKey =
      claim.docScope === "surat_lamaran"
        ? "surat_lamaran"
        : claim.docScope === "transkrip"
          ? "transkrip"
          : "";
    const targetDoc = targetKey ? docs[targetKey] : null;
    const docLabel = targetKey === "surat_lamaran" ? "Surat Lamaran" : targetKey === "transkrip" ? "Transkrip / Daftar Nilai" : "Dokumen";
    const ocr = targetDoc?.ocrData || null;
    const docReady = Boolean(targetDoc && targetDoc.status === "ok" && ocr);
    const makeRes = (status, reason) => ({
      code: claim.code,
      tmsId: claim.tmsId,
      docScope: claim.docScope,
      label: claim.label,
      rawText: claim.rawText,
      status, // "match" | "contradict" | "unverified"
      reason,
    });

    if (claim.code === "age_limit") {
      const tmsAge = (usiaChecks || []).find((u) => u && u.severity === "TMS");
      if (tmsAge) return makeRes("match", `Sesuai: ${tmsAge.title}`);
      const warnAge = (usiaChecks || []).find((u) => u && u.severity === "WARN");
      if (warnAge) return makeRes("unverified", `Perlu cek visual: ${warnAge.title}`);
      const msAge = (usiaChecks || []).find((u) => u && u.severity === "MS");
      if (msAge) return makeRes("contradict", `Tidak sesuai: ${msAge.title} (masih dalam batas usia!)`);
      return makeRes("unverified", "Tanggal lahir belum terbaca untuk menghitung usia.");
    }

    if (claim.code === "meterai_invalid" || claim.code === "tte_invalid" || claim.code === "blurry" || claim.code === "wrong_format" || claim.code === "unknown_claim") {
      return makeRes("unverified", "Perlu pemeriksaan visual manual oleh Supervisor.");
    }

    if (claim.code === "not_uploaded") {
      if (targetDoc?.status === "missing") {
        return makeRes("match", `Sesuai: ${docLabel} tidak ditemukan / belum diunggah.`);
      }
      if (docReady && Number(ocr.page_count || 1) >= 1) {
        return makeRes("contradict", `Tidak sesuai: ${docLabel} berhasil dibuka (${ocr.page_count || 1} halaman).`);
      }
      return makeRes("unverified", `${docLabel} belum dapat dipastikan keberadaannya.`);
    }

    if (claim.code === "corrupt") {
      if (ocr?.corrupt === true) {
        return makeRes("match", `Sesuai: ${docLabel} gagal dibuka / corrupt.`);
      }
      if (docReady && !ocr.corrupt && Number(ocr.page_count || 1) >= 1) {
        return makeRes("contradict", `Tidak sesuai: ${docLabel} terbuka normal & terbaca OCR (${ocr.page_count || 1} halaman).`);
      }
      if (targetDoc?.status === "failed") {
        return makeRes("unverified", `${docLabel} gagal diambil (${targetDoc.error || "coba scan ulang"}).`);
      }
      return makeRes("unverified", `${docLabel} belum di-OCR.`);
    }

    if (ocrOffline && !docReady && targetKey) {
      return makeRes("unverified", `OCR server offline — ${docLabel} belum diperiksa.`);
    }

    if (targetKey && !docReady) {
      if (targetDoc?.status === "skipped") {
        return makeRes("unverified", `${docLabel} tidak dicentang untuk OCR — centang & scan ulang.`);
      }
      if (targetDoc?.status === "failed") {
        return makeRes("unverified", `${docLabel} gagal diambil (${targetDoc.error || "error load"}).`);
      }
      return makeRes("unverified", `${docLabel} belum ter-OCR.`);
    }

    if (claim.code === "bw_photocopy") {
      const checkDoc = targetDoc || supPickScopedDoc(docs, claim.docScope);
      if (!checkDoc || checkDoc.status !== "ok" || !checkDoc.ocrData) {
        // When scope is "any", inspect any scanned document with B&W finding
        const anyDocs = [docs.transkrip, docs.surat_lamaran].filter((d) => d && d.status === "ok" && d.ocrData);
        if (anyDocs.length === 0) {
          return makeRes("unverified", "Dokumen belum di-OCR untuk cek warna / fotokopi.");
        }
        const bwHit = anyDocs.find(
          (d) =>
            d.ocrData.quality?.any_color === false ||
            supFindDocFinding(d.ocrData, (f) => f.severity === "TMS" && (f.tms_id === "3d" || f.tms_id === "2d"))
        );
        if (bwHit) {
          return makeRes("match", `Sesuai: ${bwHit.label || "Dokumen"} terdeteksi scan hitam-putih / fotokopi.`);
        }
        const legHit = anyDocs.find((d) =>
          supFindDocFinding(d.ocrData, (f) => /legalisir|fotokopi|hilang\/rusak/i.test(`${f.title || ""} ${f.detail || ""}`))
        );
        if (legHit) {
          return makeRes("unverified", `Ada indikasi legalisir/fotokopi pada ${legHit.label || "dokumen"} — cek visual.`);
        }
        return makeRes("unverified", "Cek visual warna dokumen & pastikan bukan fotokopi.");
      }

      const dOcr = checkDoc.ocrData;
      const qual = dOcr.quality || {};
      const bwTms = supFindDocFinding(
        dOcr,
        (f) => f.severity === "TMS" && (f.tms_id === "3d" || f.tms_id === "2d" || /hitam[\s\-]*putih/i.test(f.title || ""))
      );
      const legalisirWarn = supFindDocFinding(
        dOcr,
        (f) => f.severity === "WARN" && (f.tms_id === "3d" || f.tms_id === "2d" || /legalisir|fotokopi|hilang\/rusak/i.test(f.title || ""))
      );
      if (qual.any_color === false || bwTms) {
        const pct = typeof qual.max_color_ratio === "number" ? ` (${(qual.max_color_ratio * 100).toFixed(2)}% warna)` : "";
        return makeRes("match", `Sesuai: ${checkDoc.label || docLabel} terdeteksi scan hitam-putih / bukan berwarna${pct}.`);
      }
      if (legalisirWarn) {
        return makeRes("unverified", `Perlu cek visual: terdeteksi indikasi legalisir/fotokopi pada ${checkDoc.label || docLabel}.`);
      }
      const maxRatio = typeof qual.max_color_ratio === "number" ? qual.max_color_ratio : null;
      const hasStrongColorProof =
        (maxRatio !== null && maxRatio >= 0.02) ||
        Boolean(dOcr.checks?.bottom_stamp) ||
        Boolean(qual.any_bottom_stamp) ||
        (targetKey === "surat_lamaran" &&
          (Boolean(qual.any_meterai_patch) || dOcr.surat_lamaran_auth?.meterai?.confidence === "high"));
      if (qual.any_color === true && hasStrongColorProof) {
        const pct = maxRatio !== null ? ` (${(maxRatio * 100).toFixed(2)}% warna)` : "";
        const extra = dOcr.checks?.bottom_stamp || qual.any_bottom_stamp ? " + cap stempel berwarna" : "";
        return makeRes("contradict", `Tidak sesuai: ${checkDoc.label || docLabel} terdeteksi scan asli berwarna${pct}${extra}, tanpa indikasi legalisir.`);
      }
      if (qual.any_color === true) {
        const pct = maxRatio !== null ? ` (${(maxRatio * 100).toFixed(2)}% warna)` : "";
        return makeRes("unverified", `Rasio warna tipis${pct} — cek visual apakah asli berwarna atau fotokopi.`);
      }
      return makeRes("unverified", `Data warna ${checkDoc.label || docLabel} belum tersedia — cek visual.`);
    }

    if (claim.code === "skhu_skl_sementara") {
      const fMatch = supFindDocFinding(
        ocr,
        (f) => f.severity === "TMS" && (f.tms_id === "3o" || f.tms_id === "3f" || /skhu|skl|sementara/i.test(f.title || ""))
      );
      if (ocr.checks?.skhu_detected || fMatch) {
        return makeRes("match", `Sesuai: ${fMatch?.title || "Terdeteksi SKHU/SKHUN/SKL"}.`);
      }
      if (ocr.checks?.title_ok === true) {
        const titleTxt = ocr.checks?.title_matched ? ` "${ocr.checks.title_matched}"` : "";
        return makeRes("contradict", `Tidak sesuai: judul resmi${titleTxt} terbaca (bukan SKHU/SKL/Sementara).`);
      }
      return makeRes("unverified", "Judul dokumen Transkrip/Daftar Nilai belum terbaca jelas.");
    }

    if (claim.code === "rapor_only") {
      const fMatch = supFindDocFinding(ocr, (f) => f.severity === "TMS" && (f.tms_id === "3v" || /rapor/i.test(f.title || "")));
      if (fMatch) return makeRes("match", `Sesuai: ${fMatch.title}`);
      if (ocr.checks?.title_ok === true) {
        const titleTxt = ocr.checks?.title_matched ? ` "${ocr.checks.title_matched}"` : "";
        return makeRes("contradict", `Tidak sesuai: judul resmi${titleTxt} terdeteksi (bukan buku rapor).`);
      }
      return makeRes("unverified", "Jenis dokumen (rapor vs daftar nilai) perlu dicek visual.");
    }

    if (claim.code === "only_akreditasi") {
      const fMatch = supFindDocFinding(ocr, (f) => f.severity === "TMS" && f.tms_id === "2o");
      if (fMatch) return makeRes("match", `Sesuai: ${fMatch.title}`);
      if (ocr.checks?.title_ok === true) {
        return makeRes("contradict", "Tidak sesuai: dokumen Transkrip / Daftar Nilai terbaca (bukan akreditasi saja).");
      }
      return makeRes("unverified", "Periksa visual apakah Transkrip Nilai terlampir.");
    }

    if (claim.code === "wrong_level") {
      const fMatch = supFindDocFinding(ocr, (f) => f.severity === "TMS" && f.tms_id === "3p");
      if (ocr.checks?.non_slta_level || fMatch) {
        return makeRes("match", `Sesuai: ${fMatch?.title || `Terdeteksi jenjang ${ocr.checks.non_slta_level}`}.`);
      }
      if (jenjang === "SLTA" && ocr.doc_type === "transkrip_slta" && ocr.checks?.title_ok === true) {
        return makeRes("contradict", `Tidak sesuai: dokumen terdeteksi sebagai Daftar Nilai / Transkrip SLTA (${ocr.checks.title_matched || "resmi"}).`);
      }
      return makeRes("unverified", "Periksa visual kesesuaian jenjang pendidikan pada dokumen.");
    }

    if (claim.code === "no_stamp_pengesahan") {
      const hasColorStamp = Boolean(ocr.checks?.bottom_stamp || ocr.quality?.any_bottom_stamp);
      const hasQrTte = Boolean(ocr.checks?.transkrip_tte || ocr.quality?.any_qr);
      const fMsStamp = supFindDocFinding(
        ocr,
        (f) => f.severity === "MS" && /cap\s+stempel|barcode\s*\/\s*qr|tte\)/i.test(f.title || "")
      );
      if (hasColorStamp || hasQrTte || fMsStamp) {
        return makeRes(
          "contradict",
          `Tidak sesuai: ${hasQrTte ? "barcode/QR TTE resmi" : "cap stempel berwarna"} terdeteksi pada Transkrip/Daftar Nilai!`
        );
      }
      if (ocr.checks?.grayscale_bottom_stamp || ocr.quality?.any_grayscale_bottom_stamp) {
        return makeRes("unverified", "Terdeteksi bentuk stempel tapi abu-abu/hitam-putih — cek visual apakah cap asli atau fotokopi.");
      }
      return makeRes("unverified", "Cap stempel/TTE tidak terdeteksi OCR — wajib cek visual bagian bawah dokumen (bisa jadi pudar).");
    }

    if (claim.code === "no_meterai") {
      const mInfo = ocr.surat_lamaran_auth?.meterai || {};
      const fMs = supFindDocFinding(ocr, (f) => f.severity === "MS" && /meterai.*terkonfirmasi/i.test(f.title || ""));
      if (mInfo.confidence === "high" || fMs) {
        return makeRes("contradict", "Tidak sesuai: Meterai / e-Meterai Rp10.000 terkonfirmasi di zona penandatanganan!");
      }
      return makeRes("unverified", "Meterai belum terkonfirmasi otomatis — cek visual zona penandatanganan.");
    }

    if (claim.code === "no_signature") {
      const sInfo = ocr.surat_lamaran_auth?.signature || {};
      const fMs = supFindDocFinding(ocr, (f) => f.severity === "MS" && /tanda\s+tangan.*terkonfirmasi/i.test(f.title || ""));
      if (sInfo.confidence === "high" || fMs) {
        return makeRes("contradict", "Tidak sesuai: tanda tangan pelamar terkonfirmasi di zona penandatanganan!");
      }
      return makeRes("unverified", "Tanda tangan belum terkonfirmasi otomatis — cek visual.");
    }

    if (claim.code === "non_black_ink") {
      const sInfo = ocr.surat_lamaran_auth?.signature || {};
      if (sInfo.kind === "tte" || (sInfo.confidence === "high" && sInfo.ink_color === "black")) {
        return makeRes("contradict", `Tidak sesuai: ${sInfo.kind === "tte" ? "TTE resmi" : "tanda tangan tinta hitam"} terkonfirmasi.`);
      }
      if (sInfo.ink_color === "non_black") {
        return makeRes("unverified", "OCR mendeteksi indikasi tinta non-hitam — konfirmasi visual warna pena TTD.");
      }
      return makeRes("unverified", "Warna tinta tanda tangan perlu dikonfirmasi secara visual.");
    }

    if (claim.code === "wrong_addressee") {
      const fTms = supFindDocFinding(ocr, (f) => f.severity === "TMS" && f.tms_id === "2g");
      if (fTms) return makeRes("match", `Sesuai: ${fTms.title}`);
      const fMs = supFindDocFinding(ocr, (f) => f.severity === "MS" && /tujuan|menteri\s+hukum/i.test(f.title || ""));
      const fWarn = supFindDocFinding(ocr, (f) => f.severity === "WARN" && f.tms_id === "2g");
      if (fMs && !fWarn) {
        return makeRes("contradict", `Tidak sesuai: tujuan surat ke Menteri Hukum RI / Kementerian Hukum RI terkonfirmasi MS (${fMs.title}).`);
      }
      return makeRes("unverified", "Tujuan surat / nomenklatur perlu dicek visual.");
    }

    if (claim.code === "incomplete_points") {
      if (typeof ocr.page_count === "number" && ocr.page_count < 2) {
        return makeRes("match", `Sesuai: jumlah halaman hanya ${ocr.page_count} (wajib 2 halaman).`);
      }
      const fTms = supFindDocFinding(ocr, (f) => f.severity === "TMS" && f.tms_id === "2e");
      if (fTms) return makeRes("match", `Sesuai: ${fTms.title}`);
      const fMs = supFindDocFinding(ocr, (f) => f.severity === "MS" && /struktur\s+pernyataan\s+sscasn/i.test(f.title || ""));
      const fWarn = supFindDocFinding(ocr, (f) => f.severity === "WARN" && f.tms_id === "2e");
      if (Number(ocr.page_count || 0) >= 2 && fMs && !fWarn) {
        return makeRes("contradict", `Tidak sesuai: ${ocr.page_count} halaman & struktur 11 butir pernyataan terdeteksi MS.`);
      }
      return makeRes("unverified", "Kelengkapan halaman & 11 butir pernyataan perlu dicek visual.");
    }

    if (claim.code === "ipk_below_min") {
      const fTms = supFindDocFinding(ocr, (f) => f.severity === "TMS" && f.tms_id === "3k");
      if (ipkCheck?.severity === "TMS" || fTms) {
        return makeRes("match", `Sesuai: ${fTms?.title || ipkCheck?.title || "IPK < 2,75"}`);
      }
      const fMs = supFindDocFinding(ocr, (f) => f.severity === "MS" && /\bipk\b/i.test(f.title || ""));
      const ocrIpkNum = typeof ocr?.checks?.ipk_found === "number" ? ocr.checks.ipk_found : null;
      if (fMs || (ocrIpkNum !== null && ocrIpkNum >= 2.75)) {
        const proof = fMs?.title || `IPK Transkrip ${ocrIpkNum.toFixed(2)} ≥ 2,75`;
        return makeRes("contradict", `Tidak sesuai: ${proof}`);
      }
      const fUnreadable = supFindDocFinding(
        ocr,
        (f) => f.severity === "WARN" && /\bipk\b.*tidak\s+terbaca/i.test(f.title || "")
      );
      if (ipkCheck?.severity === "MS" && fUnreadable) {
        return makeRes(
          "unverified",
          `IPK SSCASN memenuhi ≥ 2,75 (${ipkCheck.title}), tetapi angka IPK pada Transkrip belum terbaca OCR — cek visual.`
        );
      }
      if (ipkCheck?.severity === "MS") {
        return makeRes("contradict", `Tidak sesuai: ${ipkCheck.title}`);
      }
      return makeRes("unverified", "Nilai IPK belum terbaca pasti.");
    }

    if (claim.code === "wrong_prodi") {
      const fTms = supFindDocFinding(ocr, (f) => f.severity === "TMS" && (f.tms_id === "3m" || f.tms_id === "3n"));
      if (prodiCheck?.severity === "TMS" || fTms) {
        return makeRes("match", `Sesuai: ${fTms?.title || prodiCheck?.title || "Prodi TMS"}`);
      }
      if (prodiCheck?.severity === "MS") {
        return makeRes("contradict", `Tidak sesuai: ${prodiCheck.title}`);
      }
      return makeRes("unverified", "Kesesuaian Prodi perlu dicek manual di Juknis 2026.");
    }

    if (claim.code === "name_mismatch") {
      const ccNama = ocr.cross_check?.fields?.nama?.status || "";
      if (ccNama === "mismatch") {
        return makeRes("match", "Sesuai: nama pada Transkrip berbeda dengan e-KTP.");
      }
      if (ccNama === "match") {
        return makeRes("contradict", "Tidak sesuai: nama pada Transkrip cocok dengan e-KTP.");
      }
      return makeRes("unverified", "Nama pada Transkrip vs e-KTP belum bisa dipastikan otomatis.");
    }

    if (claim.code === "akreditasi") {
      const fTms = supFindDocFinding(ocr, (f) => f.severity === "TMS" && /^4[a-f]$/i.test(f.tms_id || ""));
      if (fTms) return makeRes("match", `Sesuai: ${fTms.title}`);
      const fMs = supFindDocFinding(ocr, (f) => f.severity === "MS" && /akreditasi/i.test(f.title || ""));
      const fWarn = supFindDocFinding(ocr, (f) => f.severity === "WARN" && /^4[a-f]$/i.test(f.tms_id || ""));
      if (fMs && !fWarn) {
        return makeRes("contradict", `Tidak sesuai: ${fMs.title}`);
      }
      return makeRes("unverified", "Status akreditasi PT/Prodi perlu dicek manual (BAN-PT/LAM).");
    }

    return makeRes("unverified", "Perlu pemeriksaan visual manual.");
  }

  function evaluateSupervisiConclusion(input = {}) {
    const status = String(input.verifikatorStatus || "").trim().toUpperCase();
    const alasan = String(input.verifikatorAlasan || "").trim();
    const docReasons = Array.isArray(input.verifikatorDocReasons) ? input.verifikatorDocReasons : [];
    const jenjang = String(input.jenjang || "SLTA").trim() || "SLTA";
    const ocrOffline = Boolean(input.ocrOffline);
    const docs = input.docs || {};
    const usiaChecks = Array.isArray(input.usiaChecks) ? input.usiaChecks : [];
    const prodiCheck = input.prodiCheck || null;
    const ipkCheck = input.ipkCheck || null;
    const identityChecks = Array.isArray(input.identityChecks) ? input.identityChecks : [];

    // Gather all hard TMS / WARN across biodata + documents
    const allTms = [];
    const allWarn = [];
    const pushFinding = (f, sourceLabel) => {
      if (!f) return;
      const sev = String(f.severity || f.level || "").toUpperCase();
      const title = String(f.title || "").trim();
      if (!title) return;
      const entry = {
        source: sourceLabel,
        title: sourceLabel ? `${sourceLabel}: ${title}` : title,
        detail: String(f.detail || "").trim(),
        tmsId: String(f.tms_id || "").trim(),
      };
      if (sev === "TMS") allTms.push(entry);
      else if (sev === "WARN") allWarn.push(entry);
    };

    for (const u of usiaChecks) pushFinding(u, "Usia");
    if (prodiCheck) pushFinding(prodiCheck, "Prodi");
    if (ipkCheck) pushFinding(ipkCheck, "IPK");
    for (const ic of identityChecks) pushFinding(ic, "Identitas");

    const docEntries = [
      ["ktp", docs.ktp],
      ["transkrip", docs.transkrip],
      ["surat_lamaran", docs.surat_lamaran],
    ];
    const incompleteDocs = [];
    for (const [key, d] of docEntries) {
      if (!d) continue;
      const lbl = d.label || (key === "ktp" ? "e-KTP" : key === "transkrip" ? "Transkrip / Daftar Nilai" : "Surat Lamaran");
      if (d.status === "ok" && d.ocrData) {
        for (const f of d.ocrData.findings || []) pushFinding(f, lbl);
      } else if (d.status === "failed") {
        incompleteDocs.push(`${lbl} gagal diambil`);
      } else if (d.status === "skipped") {
        incompleteDocs.push(`${lbl} belum dicentang OCR`);
      } else if (d.status === "missing") {
        incompleteDocs.push(`${lbl} tidak ditemukan di halaman`);
      }
    }

    // Fallback flat findings if caller passed findings without raw ocrData
    if (!docs.ktp && !docs.transkrip && !docs.surat_lamaran && Array.isArray(input.findings)) {
      for (const f of input.findings) pushFinding(f, "");
    }

    if (status === "TMS") {
      const claims = parseSupervisiTmsClaims(alasan, docReasons);
      if (claims.length === 0) {
        return {
          tone: "warn",
          action: "CEK_MANUAL",
          headline: "⚠ CEK MANUAL — Pesan TMS Belum Terbaca",
          summary: "Keputusan verifikator TMS, tapi pesan alasannya kosong/belum terbaca. Cek visual dokumen sebelum SETUJU / KOREKSI.",
          details: allTms.map((t) => ({ status: "extra_tms", label: t.title, reason: t.detail, tmsId: t.tmsId })),
          recommendedNote: "Hasil review Supervisor: alasan TMS perlu diperjelas sesuai Juknis 2026.",
          stats: { matched: 0, contradicted: 0, unverified: 0, extraTms: allTms.length, extraWarn: allWarn.length },
        };
      }

      const evaluated = claims.map((c) =>
        supEvaluateSingleClaim(c, { docs, usiaChecks, prodiCheck, ipkCheck, jenjang, ocrOffline })
      );
      const matched = evaluated.filter((c) => c.status === "match");
      const contradicted = evaluated.filter((c) => c.status === "contradict");
      const unverified = evaluated.filter((c) => c.status === "unverified");
      const claimedIds = new Set(
        claims
          .flatMap((c) => String(c.tmsId || "").toLowerCase().split("/"))
          .map((s) => s.trim())
          .filter(Boolean)
      );
      const extraTms = allTms.filter((t) => !t.tmsId || !claimedIds.has(t.tmsId.toLowerCase()));

      const details = [
        ...evaluated,
        ...extraTms.map((t) => ({ status: "extra_tms", label: `Temuan TMS lain: ${t.title}`, reason: t.detail, tmsId: t.tmsId })),
      ];

      if (matched.length > 0 && contradicted.length === 0) {
        return {
          tone: "ok",
          action: "SETUJU",
          headline: "✓ BOLEH SETUJU — Pesan TMS Sesuai",
          summary:
            unverified.length > 0
              ? `${matched.length} alasan TMS terkonfirmasi sesuai (${unverified.length} lainnya perlu sekilas cek visual).`
              : `Alasan TMS verifikator terkonfirmasi sesuai dengan kondisi dokumen.`,
          details,
          recommendedNote: "",
          stats: { matched: matched.length, contradicted: 0, unverified: unverified.length, extraTms: extraTms.length, extraWarn: allWarn.length },
        };
      }

      if (contradicted.length > 0 && matched.length === 0 && unverified.length === 0) {
        const proofs = contradicted.map((c) => `${c.label} (${c.reason})`).join("; ");
        const extraTxt = extraTms.length > 0 ? ` Temuan lain: ${extraTms.map((t) => t.title).join("; ")}.` : "";
        return {
          tone: "koreksi",
          action: "KOREKSI",
          headline:
            extraTms.length > 0
              ? "⛔ KOREKSI — Alasan TMS Keliru (Ada TMS Lain)"
              : "⛔ KOREKSI — Pesan TMS Tidak Sesuai!",
          summary:
            extraTms.length > 0
              ? `Pesan TMS terbantah (${contradicted.length}), tetapi ditemukan TMS lain (${extraTms.length}).`
              : `Pesan TMS verifikator tidak sesuai dengan hasil pemeriksaan dokumen.`,
          details,
          recommendedNote: `Koreksi: Pesan TMS verifikator tidak sesuai kondisi dokumen — ${proofs}.${extraTxt}`.slice(0, 360),
          stats: { matched: 0, contradicted: contradicted.length, unverified: 0, extraTms: extraTms.length, extraWarn: allWarn.length },
        };
      }

      if (contradicted.length > 0) {
        const proofs = contradicted.map((c) => `${c.label} (${c.reason})`).join("; ");
        return {
          tone: "warn",
          action: "CEK_MANUAL",
          headline:
            matched.length > 0
              ? "⚠ CEK MANUAL — Alasan TMS Campur"
              : "⚠ CEK MANUAL — Sebagian Pesan TMS Terbantah",
          summary: `${matched.length} sesuai • ${contradicted.length} tidak sesuai • ${unverified.length} belum pasti. Cek visual lalu putuskan.`,
          details,
          recommendedNote: `Mohon verifikasi ulang: ${proofs}`.slice(0, 360),
          stats: { matched: matched.length, contradicted: contradicted.length, unverified: unverified.length, extraTms: extraTms.length, extraWarn: allWarn.length },
        };
      }

      return {
        tone: "warn",
        action: "CEK_MANUAL",
        headline: "⚠ CEK MANUAL — Pesan TMS Perlu Cek Visual",
        summary: `${unverified.length} alasan TMS belum bisa dibuktikan/dibantah otomatis oleh OCR. Pastikan visual sebelum SETUJU / KOREKSI.`,
        details,
        recommendedNote: `Mohon verifikasi ulang terkait: ${claims.map((c) => c.label).slice(0, 2).join("; ")}.`.slice(0, 320),
        stats: { matched: 0, contradicted: 0, unverified: unverified.length, extraTms: extraTms.length, extraWarn: allWarn.length },
      };
    }

    if (status === "MS") {
      if (allTms.length > 0) {
        const tmsNote = allTms.map((t) => t.title).slice(0, 3).join("; ");
        return {
          tone: "koreksi",
          action: "KOREKSI",
          headline: "⛔ KOREKSI — Seharusnya TMS (Bukan MS)!",
          summary: `Ditemukan ${allTms.length} temuan TMS pasti pada pelamar yang diloloskan MS.`,
          details: [
            ...allTms.map((t) => ({ status: "extra_tms", label: t.title, reason: t.detail, tmsId: t.tmsId })),
            ...allWarn.slice(0, 3).map((w) => ({ status: "extra_warn", label: w.title, reason: w.detail, tmsId: w.tmsId })),
          ],
          recommendedNote: `Koreksi: Seharusnya TMS — ${tmsNote}.`.slice(0, 360),
          stats: { matched: 0, contradicted: allTms.length, unverified: allWarn.length, extraTms: allTms.length, extraWarn: allWarn.length },
        };
      }

      if (ocrOffline || incompleteDocs.length > 0 || allWarn.length > 0) {
        const blockers = [];
        if (ocrOffline) blockers.push("OCR server offline");
        if (incompleteDocs.length > 0) blockers.push(incompleteDocs.join(", "));
        if (allWarn.length > 0) blockers.push(`${allWarn.length} peringatan WARN`);
        return {
          tone: "warn",
          action: "CEK_MANUAL",
          headline: "⚠ CEK MANUAL — Belum 100% Terkonfirmasi MS",
          summary: `Tidak ada TMS pasti, namun: ${blockers.join(" • ")}. Pastikan visual sebelum SETUJU.`,
          details: [
            ...incompleteDocs.map((txt) => ({ status: "unverified", label: txt, reason: "Belum terverifikasi penuh oleh OCR.", tmsId: "" })),
            ...allWarn.map((w) => ({ status: "extra_warn", label: w.title, reason: w.detail, tmsId: w.tmsId })),
          ],
          recommendedNote: allWarn.length > 0
            ? `Mohon verifikasi ulang: ${allWarn.map((w) => w.title).slice(0, 3).join("; ")}.`.slice(0, 320)
            : "Mohon cek ulang kesesuaian dokumen persyaratan pelamar sesuai Juknis 2026.",
          stats: { matched: 0, contradicted: 0, unverified: allWarn.length + incompleteDocs.length, extraTms: 0, extraWarn: allWarn.length },
        };
      }

      return {
        tone: "ok",
        action: "SETUJU",
        headline: "✓ BOLEH SETUJU — Benar-benar MS",
        summary: "Semua dokumen wajib, identitas & usia terkonfirmasi bersih tanpa TMS maupun WARN.",
        details: [{ status: "ok", label: "Seluruh dokumen & usia bersih", reason: "Tidak ditemukan temuan TMS/WARN pada e-KTP, Transkrip, maupun Surat Lamaran.", tmsId: "" }],
        recommendedNote: "",
        stats: { matched: 1, contradicted: 0, unverified: 0, extraTms: 0, extraWarn: 0 },
      };
    }

    return {
      tone: "warn",
      action: "CEK_MANUAL",
      headline: "⚠ CEK MANUAL — Keputusan Verifikator Belum Terbaca",
      summary: "Status MS/TMS verifikator tidak terdeteksi dari halaman. Periksa dokumen & keputusan verifikator secara manual.",
      details: allTms.map((t) => ({ status: "extra_tms", label: t.title, reason: t.detail, tmsId: t.tmsId })),
      recommendedNote: "Mohon verifikasi ulang dokumen pelamar sesuai Juknis 2026.",
      stats: { matched: 0, contradicted: 0, unverified: 0, extraTms: allTms.length, extraWarn: allWarn.length },
    };
  }


  return {
    calcExactAgeOnCutoff,
    checkUsia,
    checkProdi,
    checkIpk,
    checkCumLaudeDate,
    normalizeJabatanName,
    findJabatanRule,
    getS1JabatanList,
    isS1Jabatan,
    isS1UmumApplicant,
    isHukumSynonymPair,
    isOfficialMsEquivalentPair,
    expandProdiAbbreviations,
    expandProdiMatchVariants,
    evaluateTranskripAutoValid,
    evaluateS1TranskripAutoValid,
    evaluateSuratLamaranAutoValid,
    evaluateTranskripAutoTmsReason,
    evaluateSuratLamaranAutoTmsReason,
    evaluateS1BiodataInstantTms,
    evaluateS1BiodataStrictMsPrecheck,
    evaluateS1StrictMsTranskrip,
    evaluateS1StrictMs,
    evaluateSupervisiConclusion,
    collectActiveTmsGuardItems,
    parsePdfPageCountFromBytes,
  };
})();
