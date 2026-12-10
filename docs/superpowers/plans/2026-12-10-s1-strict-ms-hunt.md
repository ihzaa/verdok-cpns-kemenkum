# Mode Cari Pasti MS S-1 (Strict Transkrip/Jurusan/IPK/Akreditasi + Gabungan Cari TMS) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an opt-in **✅ Cari Pasti MS S-1** hunting mode to `verdok-copilot` that runs a fail-fast staged OCR pipeline (strict on Biodata, Jabatan↔Prodi, IPK, exact Tanggal Lulus vs SS Akreditasi, strong inline accreditation = MS, non-S1 jenjang guard, and e-KTP; relaxed on Surat Lamaran by default with opt-in strict toggle), can be checked independently or simultaneously with **🎯 Cari TMS Cepat S-1**, and auto-skips ambiguous/non-target applicants without mutating SSCASN form state.

**Architecture:** Upgrade `ocr-server/s1_transkrip.py` and `ocr-server/doc_highlighter.py` to distinguish strong inline accreditation (`akred_inline_ms` → `MS` + green highlight, with anti-negation guard) from weak footer clues (`WARN 4a`), scope multi-row Bianglala accreditation tables, detect disguised non-S1 degree levels on transcripts, and expose exact graduation date + extra-page blur/sparsity checks. Add fail-closed strict MS evaluators in `extension/rules_engine.js`, add the green `#wrapS1MsHunt` checkbox panel + distinct `"ms_found"` chime in `extension/sidepanel.{html,css,js}`, and generalize the S-1 hunt orchestrator in `extension/sidepanel.js` with `deferPageMutations` + `commitPageActions()` so skipped applicants suffer zero SSCASN DOM mutations.

**Tech Stack:** Python 3.14 (`unittest`, PyMuPDF, RapidOCR/OpenVINO via `env -u PYTHONHOME -u PYTHONPATH .venv/bin/python`), Chrome Extension Manifest V3 Vanilla JS (`node --test`), existing FastAPI `/pdf-page-count` & `/analyze` endpoints.

**Spec:** [docs/superpowers/specs/2026-12-10-s1-strict-ms-hunt-design.md](../specs/2026-12-10-s1-strict-ms-hunt-design.md)

## Global Constraints

- 100% lokal offline (`127.0.0.1:8765`), zero penyimpanan file pelamar ke disk.
- 100% manual submit di SSCASN — tidak pernah klik `SUBMIT VERIFIKASI`, `SIMPAN DRAF`, atau mengisi textarea penolakan.
- Tidak pernah memutasi form SSCASN (`SET_DOC_VALID`, `SET_SURAT_LAMARAN_VALID`, `SELECT_TMS_REASON`, atau `APPLY_DOC_HIGHLIGHTS`) pada pelamar yang akhirnya di-skip.
- Tidak mengubah perilaku mode **SLTA Umum**, Formasi Khusus (**Cum Laude** / **Disabilitas** / **OAP**), atau kecepatan `<5ms` zero OCR untuk 2+ halaman saat hanya `#chkS1TmsHunt` yang dicentang.
- Fail-safe saat server OCR offline / network error: wajib **jeda (pause)** Auto S-1, tidak pernah auto-skip diam-diam.
- Graceful compatibility sebelum `./start.sh` di-restart: ekstensi menoleransi respons backend lama yang belum menyertakan field baru (`akred_inline_ms`, `akred_grad_exact`).
- Nol regresi pada seluruh unit test Python (`ocr-server/test_*.py`) dan JS (`extension/test_*.mjs`).

## Review Focus

1. **Multi-row Bianglala table where Row 1 (other Prodi) has valid 2020–2025 range while Row 2 (applicant's Prodi) has expired 2015–2020 range** — backend MUST scope ranges to the applicant's Prodi row (or flag `akred_multi_row_ambiguous=True`), so neither `evaluateS1TranskripAutoValid` nor `evaluateS1StrictMsTranskrip` passes it (pinned in Task 1 & Task 2).
2. **Transcript containing `"Belum Terakreditasi"` / `"Tidak Terakreditasi"` OR bare `"PDDIKTI"` verification footer without accreditation statement** — negated phrases MUST stay `TMS 4a` on 1-page PDFs (never inline MS/WARN); bare `"PDDIKTI"` footer MUST remain `WARN 4a` (`akred_inline_detected=True`, `akred_inline_ms=False`) and be auto-skipped in Cari Pasti MS (pinned in Task 1 & Task 2).
3. **2-page PDF with inline `"Terakreditasi B"` on Page 1 and a blurry/blank/unreadable Page 2** — `has_sparse_extra_page` / `any_page_blurry` MUST downgrade to `WARN 4a` and block strict MS instead of hiding an unreadable accreditation page behind inline MS (pinned in Task 1 & Task 2).
4. **Stage 4 skip in Cari Pasti MS (Transkrip passed Stage 3, then e-KTP mismatches or Surat Lamaran hits TMS/strict-WARN)** — `runQuickS1Check(..., { deferPageMutations: true })` MUST send ZERO `SET_DOC_VALID`, `SET_SURAT_LAMARAN_VALID`, `SELECT_TMS_REASON`, or `APPLY_DOC_HIGHLIGHTS` messages before closing via `EXIT_DETAIL_TO_LIST` (pinned in Task 4).
5. **Combined TMS + MS Hunt when applicant has Kompulir `WARN` Prodi (not biodata TMS, not biodata MS) + 1-page plain Transkrip (`TMS 4a`) vs 2-page Transkrip** — 1-page plain MUST still HIT TMS (`"tms_found"`), while 2-page MUST skip in `<5ms` zero OCR (pinned in Task 4).

---

### Task 1: Backend Strict MS Signals, Inline Accreditation MS & Highlighter (`ocr-server`)

**Files:**
- Modify: `ocr-server/s1_transkrip.py:109-185,525-545,1045-1267,1323-1898`
- Modify: `ocr-server/doc_highlighter.py:870-905`
- Test: `ocr-server/test_s1_transkrip.py`, `ocr-server/test_doc_highlighter.py`

**Interfaces:**
- Produces:
  - `detect_inline_accreditation_strength(text: str) -> tuple[bool, bool, str]` in `s1_transkrip.py` — returns `(is_strong_ms, is_any_detected, matched_line[:120])`.
  - `detect_inline_accreditation(text: str) -> tuple[bool, str]` — backward-compatible wrapper returning `(is_any_detected, snippet)` while honoring anti-negation guard (`tidak/belum/non terakreditasi`).
  - `detect_non_s1_jenjang(text: str) -> str` in `s1_transkrip.py` — returns `"D-III" | "D-IV" | "S-2" | ""`.
  - New `checks` keys from `evaluate_s1_transkrip_document(...)`:
    - `akred_inline_ms: bool`
    - `akred_grad_used: str` (`"YYYY-MM-DD"` / `"YYYY"` / `""`)
    - `akred_grad_exact: bool`
    - `akred_multi_row_ambiguous: bool`
    - `non_s1_jenjang_found: str`
    - `any_page_blurry: bool`
    - `has_sparse_extra_page: bool`
  - Finding contract (non-Cum Laude, `not akred_info["has_akred_doc"]`):
    - `akred_inline_ms and not (page_count >= 2 and (any_page_blurry or has_sparse_extra_page))` → `severity="MS"`, `tms_id=""`, title `"Keterangan Akreditasi Inline Terbaca di Transkrip (MS Akreditasi)"`.
    - `akred_inline_detected` (weak clue like bare `"PDDIKTI"`, or inline MS with blurry/sparse extra page) → `severity="WARN"`, `tms_id=ak_warn_4a`, title `"Ada Keterangan Akreditasi di Transkrip — Cek Manual (Bukan Mutlak TMS 4a)"`.
    - Otherwise `page_count <= 1` → `severity="TMS"`, `tms_id="4a"`; `page_count > 1` → `severity="WARN"`, `tms_id=ak_warn_4a`.
  - `doc_highlighter.py`: emits green `severity="MS"`, `category="akred_inline"`, `label="MS Akred Inline"` when `checks.akred_inline_ms` produced MS (no `4a` `WARN`/`TMS`), and keeps yellow `severity="WARN"`, `label="CEK Akred Inline (4a)"` when `WARN 4a` is present.

- [ ] **Step 1: Write/update failing tests in `ocr-server/test_s1_transkrip.py` and `ocr-server/test_doc_highlighter.py`**

Update existing inline-accreditation tests in `ocr-server/test_s1_transkrip.py` (around lines 1275–1385) and `ocr-server/test_doc_highlighter.py` (around lines 650–675) to assert:
- Strong inline statements (`"Status : TERAKREDITASI Berdasarkan Keputusan BAN-PT..."`, `"Terakreditasi B"`) set `checks["akred_inline_ms"] is True`, `checks["akred_inline_detected"] is True`, emit `severity == "MS"` (no `4a` `WARN`/`TMS`), and highlight in green (`severity == "MS"`, `"MS Akred Inline"`).
- Add new tests in `ocr-server/test_s1_transkrip.py`:
  - `test_inline_akred_negation_and_weak_pddikti_clue`:
    - `"Status: Belum Terakreditasi"` / `"Tidak Terakreditasi"` → `detect_inline_accreditation_strength` returns `(False, False, "")`; on 1-page PDF emits `TMS 4a`.
    - `"Cek keaslian ijazah di laman PDDIKTI"` (no accreditation phrase) → `detect_inline_accreditation_strength` returns `(False, True, ...)`; on 1-page PDF sets `akred_inline_detected=True`, `akred_inline_ms=False`, emits `WARN 4a` (NOT MS, NOT TMS 4a).
  - `test_multipage_inline_akred_with_sparse_or_blurry_page2_downgrades_to_warn`:
    - 2-page PDF with `"Terakreditasi B"` on Page 1 and nearly empty Page 2 (`""` / `"..."`) sets `checks["has_sparse_extra_page"] is True`, emits `WARN 4a` (not MS).
  - `test_bianglala_multirow_table_isolates_applicant_prodi_or_flags_ambiguous`:
    - Bianglala table with Row 1 `"Teknik Mesin | S1 | B | 2020-01-01 s.d. 2025-01-01"` and Row 2 `"Teknik Informatika | S1 | B | 2015-01-01 s.d. 2020-01-01"`, applicant `ref_prodi="S-1 Teknik Informatika"`, `tgl_lulus="2023-07-15"` → MUST NOT return `validity_status == "valid"` (returns `"expired_or_mismatch"` via row-scoped match or sets `akred_multi_row_ambiguous=True`).
    - When applicant's own row in multi-row table IS valid (`2020-01-01 s.d. 2025-01-01`) and uniquely isolated → returns `validity_status == "valid"` and `akred_multi_row_ambiguous is False`.
  - `test_grad_date_exact_flag_and_extra_labels`:
    - `extract_graduation_date_from_transkrip("Lulus pada tanggal : 14 Agustus 2023")` → `"2023-08-14"`.
    - `extract_graduation_date_from_transkrip("Graduated on: 20 July 2024")` → `"2024-07-20"`.
    - When only `tahun_lulus="2023"` (no `grad_date_found` and no `tgl_lulus`) → `checks["akred_grad_exact"] is False`, `checks["akred_grad_used"] == "2023"`.
    - When `grad_date_found="2023-08-14"` → `checks["akred_grad_exact"] is True`, `checks["akred_grad_used"] == "2023-08-14"`.
  - `test_detect_non_s1_jenjang_on_transcript`:
    - Transcript containing `"Program Diploma IV (D-IV) / Sarjana Terapan"` or `"Diploma III (D-III)"` or `"Program Magister (S-2)"` without S-1 marker sets `checks["non_s1_jenjang_found"]` non-empty and emits `WARN` with `tms_id="3m"`.
    - Normal `"Program Sarjana (S-1)"` transcript has `checks["non_s1_jenjang_found"] == ""`.
- Add test in `ocr-server/test_doc_highlighter.py`:
  - `test_weak_pddikti_inline_clue_highlights_yellow_warn_4a`: weak `"PDDIKTI"` footer still produces yellow `severity="WARN"`, `"CEK Akred Inline (4a)"`.

- [ ] **Step 2: Run targeted Python tests to verify they fail**

Run: `cd "/home/asus/Verif CPNS 2026/verdok-copilot/ocr-server" && env -u PYTHONHOME -u PYTHONPATH .venv/bin/python -m unittest test_s1_transkrip test_doc_highlighter -v`
Expected: FAIL (`ImportError` for `detect_inline_accreditation_strength` / `detect_non_s1_jenjang` and `WARN` instead of `MS`).

- [ ] **Step 3: Implement backend updates in `ocr-server/s1_transkrip.py` and `ocr-server/doc_highlighter.py`**

In `ocr-server/s1_transkrip.py`:
- Extend `_GRAD_LABEL_RE` to include `lulus\s+pada\s+tanggal` and `graduated\s+(?:on|date)`.
- Split inline regexes into:
  - `_INLINE_AKRED_NEGATION_RE`: matches `\b(?:tidak|belum|bukan|non[\s\-]*)\s*(?:ter[\s\-]*akred[il1]tas[il1]?|akred[il1]tas[il1]?)\b` (case-insensitive).
  - `_INLINE_AKRED_MS_STRONG_RE`: explicit accreditation statements (`\bter[\s\-]*akred[il1]tas[il1]?\b`, `\baccredited\b`, `\baccreditation\s*(?:status|grade|rank|by|:)`, `\bakred[il1]tas[il1]?\s+(?:institusi|perguruan\s+tinggi|program\s+studi|prodi|ban[\s\-]*pt|lam[\s\-]*\w+)\b`, `\b(?:status|peringkat|sk|no\.?|nomor|keputusan|sertifikat|surat\s+keterangan)\s+akred[il1]tas[il1]?\b`, `\bakred[il1]tas[il1]?\s*[:=\-–—]\s*(?:["'“”‘’(]?\s*(?:unggul|baik(?:\s+sekali)?|[abc])\b|\d|sk\b|no\.?|nomor\b|peringkat\b|status\b|sertifikat\b|ban|lam)`, `\bakred[il1]tas[il1]?\s*[:=\-–—]?\s*\(\s*(?:unggul|baik(?:\s+sekali)?|[abc])\s*\)`, `\b(?:sk|keputusan|no\.?|nomor)[^\n]{0,40}(?:ban[\s\-]*pt|lam[\s\-]*(?:ptkes|ptip|pt\b|dik|emba|infokom|teknik|sama|sppak|hukum|desain|komunikasi))\b`) — plus `_INLINE_AKRED_GRADE_LINE_RE` on non-course rows.
  - `_INLINE_AKRED_WEAK_CLUE_RE`: standalone agency/portal clues (`\bban[\s\-]*pt\b`, `badan\s+akred[il1]tas[il1]\s+nasional`, `\blam[\s\-]*(?:ptkes|ptip|pt\b|dik|emba|infokom|teknik|sama|sppak|hukum|desain|komunikasi)\b`, `lembaga\s+akred[il1]tas[il1]\s+mandiri`, `\bpddikti\b`, `pangkalan\s+data\s+pendidikan\s+tinggi`, `bianglala`).
  - Note: `"Akreditas Banpt"` / `"Akreditasi BAN-PT"` matches `_INLINE_AKRED_MS_STRONG_RE` (`akreditas[i]? + ban-pt`), while bare `"Cek di PDDIKTI"` only matches `_INLINE_AKRED_WEAK_CLUE_RE`.
- Implement `detect_inline_accreditation_strength(text: str) -> tuple[bool, bool, str]`:
  - Scans unwrapped lines (handling `ter-\nakreditasi` and wrapped label lines), skipping any line matching `_INLINE_AKRED_NEGATION_RE`.
  - Returns `(True, True, snippet)` if any line matches strong MS; else `(False, True, snippet)` if any line matches weak clue; else `(False, False, "")`.
  - Keep `detect_inline_accreditation(text)` returning `(any_detected, snippet)`.
- Implement `detect_non_s1_jenjang(text: str) -> str`:
  - Returns `""` if text contains strong S-1 markers (`\bs[\-\s]?1\b`, `\bstrata[\s\-]*(?:1|satu|i)\b`, `\bprogram\s+sarjana\b(?!\s+terapan)`, `\bjenjang\s*[:\-]?\s*sarjana\b(?!\s+terapan)`).
  - Otherwise checks explicit non-S1 markers: `Diploma IV` / `D-IV` / `Sarjana Terapan` / `S\.Tr\.` → `"D-IV"`; `Diploma III` / `D-III` / `Ahli Madya` / `A\.Md\.` → `"D-III"`; `Magister` / `S-2` / `Strata 2` → `"S-2"`; else `""`.
- In `analyze_accreditation`:
  - Add row-scoping helper for multi-row Prodi tables: when a Prodi page has `>= 2` distinct extracted date ranges and either `len(akred_prodi_candidates) != 1` or multiple table rows contain ranges:
    - Find lines matching `ref_prodi` (via `_norm_prodi_core` + Hukum/Ilmu Hukum synonym); extract ranges from matched line (or ±1 adjacent line when range wraps onto next line).
    - If matched-row ranges are found and unambiguous, use ONLY those ranges for `prodi_ranges` on that page (never mix other prodis' ranges!).
    - If multiple distinct ranges exist on a multi-row Prodi page and cannot be scoped to the applicant's Prodi row, set `akred_multi_row_ambiguous = True`.
  - Return `"akred_grad_exact": bool(grad_iso)` and `"akred_multi_row_ambiguous": akred_multi_row_ambiguous`.
- In `evaluate_s1_transkrip_document`:
  - Compute `any_page_blurry` (any page in `pages_info` has `quality.is_blurry`) and `has_sparse_extra_page` (`page_count >= 2` and any non-accreditation page index has `< 40` non-whitespace chars).
  - Run `non_s1_jenjang_found = "" if transkrip_missing else detect_non_s1_jenjang(tr_text)`; when non-empty, append `WARN` (`tms_id="3m"`, title `f"Terdeteksi Jenjang Non-S-1 ({non_s1_jenjang_found}) pada Transkrip"`).
  - Use `detect_inline_accreditation_strength(tr_text)` for `(akred_inline_ms, akred_inline_detected, akred_inline_text)`.
  - In `elif formasi != "Cum Laude":` when `not akred_info["has_akred_doc"]`:
    - If `akred_inline_ms and not (page_count >= 2 and (any_page_blurry or has_sparse_extra_page))` → emit `MS` finding (`tms_id=""`, title `"Keterangan Akreditasi Inline Terbaca di Transkrip (MS Akreditasi)"`).
    - Else if `akred_inline_detected` → emit `WARN` finding (`tms_id=ak_warn_4a`, title `"Ada Keterangan Akreditasi di Transkrip — Cek Manual (Bukan Mutlak TMS 4a)"`).
    - Else keep existing `TMS 4a` (1 page) / `WARN 4a` (>1 page).
  - Export all 7 new keys in `checks`.
- In `ocr-server/doc_highlighter.py`:
  - Update the `akred_inline` highlight block (`lines 879–902`):
    - If `chk.get("akred_inline_ms") and not ak_pages and formasi != "Cum Laude" and not any(f.get("tms_id") == "4a" for f in f_list)` → highlight matching row with `severity="MS"`, `category="akred_inline"`, `label="MS Akred Inline"`.
    - Else if `chk.get("akred_inline_detected") and not ak_pages and formasi != "Cum Laude" and any(f.get("tms_id") == "4a" for f in f_list)` → keep `severity="WARN"`, `label="CEK Akred Inline (4a)"`.

- [ ] **Step 4: Run full Python test suite to verify all tests pass**

Run: `cd "/home/asus/Verif CPNS 2026/verdok-copilot/ocr-server" && env -u PYTHONHOME -u PYTHONPATH .venv/bin/python -m unittest discover -s . -p "test_*.py" -v`
Expected: ALL Python tests PASS (zero regressions).

- [ ] **Step 5: Commit**

```bash
git -C "/home/asus/Verif CPNS 2026/verdok-copilot" add ocr-server/s1_transkrip.py ocr-server/doc_highlighter.py ocr-server/test_s1_transkrip.py ocr-server/test_doc_highlighter.py
git -C "/home/asus/Verif CPNS 2026/verdok-copilot" commit -m "feat(ocr-server): treat strong inline accreditation as MS, scope multi-row Bianglala, and add strict MS checks"
```

---

### Task 2: Extension Strict MS Evaluators & Auto-Valid Alignment (`extension/rules_engine.js`)

**Files:**
- Modify: `extension/rules_engine.js:691-874,1200-1333`
- Test: `extension/test_s1_rules.mjs`

**Interfaces:**
- Consumes: `checks` contract from Task 1 (`akred_inline_ms`, `akred_inline_detected`, `akred_grad_exact`, `akred_multi_row_ambiguous`, `non_s1_jenjang_found`, `any_page_blurry`, `has_sparse_extra_page`, `grad_date_found`, `prodi_found`, `prodi_matches_ref`, `ipk_matches_ref`, `akred_pt_checked`, `akred_pt_matches_ref`, `akred_prodi_checked`, `akred_prodi_matches_ref`, `akred_ranges`, `akred_validity`).
- Produces (exported on `window.VerdokRulesEngine`):
  - Updated `evaluateS1TranskripAutoValid(args) -> { allow: boolean, reason: string }`
  - `evaluateS1BiodataStrictMsPrecheck({ usiaChecks, prodiCheck, ipkCheck, tglKtp, tglIjazah, jabatan, prodi, ipk }) -> { ok: boolean, reason: string }`
  - `evaluateS1StrictMsTranskrip({ usiaChecks, prodiCheck, prodiOcrCheck, ipkCheck, transkripData, ktpRef, sscasnIdentity, tglLulusRef, tahunLulusRef, perguruanTinggiRef, strictProdiIpk }) -> { ok: boolean, reason: string }`
  - `evaluateS1StrictMs({ usiaChecks, prodiCheck, prodiOcrCheck, ipkCheck, ktpData, transkripData, lamaranData, ktpRef, sscasnIdentity, tglLulusRef, tahunLulusRef, perguruanTinggiRef, docFetchFailed, extraDocs, meteraiInfo, strictProdiIpk, strictLamaran }) -> { ok: boolean, reason: string, lamaranNeedsVisualCheck: boolean }`

- [ ] **Step 1: Write/update failing tests in `extension/test_s1_rules.mjs`**

- Update existing test at lines 751–815:
  - Strong inline accreditation (`akred_inline_ms: true`, `MS` finding) → `evaluateS1TranskripAutoValid` returns `allow: true` (when all other checks clean), and `evaluateTranskripAutoTmsReason` returns `select: false`.
  - Weak inline clue (`akred_inline_detected: true`, `akred_inline_ms: false`, `WARN 4a`) → `evaluateS1TranskripAutoValid` returns `allow: false` and `evaluateTranskripAutoTmsReason` returns `select: false` (still selects `3d` when B&W).
- Add unit tests in `extension/test_s1_rules.mjs`:
  - `evaluateS1TranskripAutoValid` blocks:
    - `akred_grad_exact === false` on SS accreditation (year-only fallback blocked).
    - `akred_multi_row_ambiguous === true`.
    - `non_s1_jenjang_found: "D-IV"`.
    - 2-page inline MS with `has_sparse_extra_page: true` or `any_page_blurry: true`.
  - `evaluateS1BiodataStrictMsPrecheck`:
    - Passes on clean Usia MS, Prodi MS, IPK ≥ 2.75, non-empty `jabatan`/`prodi`/`ipk`, matching `tglKtp`/`tglIjazah`.
    - Rejects empty `jabatan`/`prodi`/`ipk`, Kompulir `WARN` prodi, Usia TMS/conflict, IPK < 2.75.
  - `evaluateS1StrictMsTranskrip`:
    - Passes on clean 2-page SS Akreditasi (`prodi_found` + `prodi_matches_ref: true` + `prodiOcrCheck: MS`, `ipk_matches_ref: true`, `grad_date_found: "2023-07-15"` consistent with `tahunLulusRef: "2023"`, `akred_pt_checked: true`, `akred_pt_matches_ref: true`, `akred_ranges: [["2020-01-01","2025-01-01"]]`, `akred_validity: "valid"`, `nama: "match"`).
    - Passes on 1-page strong inline MS (`akred_present: false`, `akred_inline_ms: true`) when Jabatan↔Prodi, IPK, cap/TTE, color, Nama all match.
    - Rejects every loophole:
      - `prodi_found: ""` / `prodi_matches_ref: null` (OCR didn't read Prodi!)
      - `ipk_matches_ref: null` (OCR didn't match IPK!)
      - `grad_date_found: ""` when `akred_present: true` (exact graduation date not read by OCR!)
      - `grad_date_found: "2020-05-01"` vs `tahunLulusRef: "2023"` (year discrepancy > 1!)
      - `tglLulusRef: "2023-01-01"` vs `grad_date_found: "2023-08-15"` (Ijazah > 60 days earlier than Yudisium!)
      - `perguruanTinggiRef: ""` or `akred_pt_checked: false` when `akred_present: true`
      - `akred_multi_row_ambiguous: true`
      - `non_s1_jenjang_found: "D-III"`
      - Transkrip `nama` status `"unreadable"` even when `tgl_lahir` is `"match"` (AND identity rule!).
      - Weak inline clue (`akred_inline_ms: false`, `akred_inline_detected: true`).
  - `evaluateS1StrictMs`:
    - Default (`strictLamaran: false`): PASSES with `lamaranNeedsVisualCheck: true` when Transkrip+Akred+e-KTP are strict MS and Surat Lamaran has `WARN` (meterai/TTD/butir) with zero `TMS` and no identity mismatch.
    - Default (`strictLamaran: false`): REJECTS when Surat Lamaran has `TMS` (`2g`/`2a`) OR `cross_check.has_mismatch: true` OR `corrupt: true`.
    - Opt-in (`strictLamaran: true`): REJECTS Surat Lamaran with `WARN`, `< 10` `pernyataan_points.butir_count`, missing/extra points, unreadable Nama, or problem `meteraiInfo`; PASSES when full strict Surat Lamaran passes (`lamaranNeedsVisualCheck: false`).
    - REJECTS `docFetchFailed: true`, non-empty `extraDocs`, missing/corrupt `ktpData`, KTP `has_mismatch: true`, KTP `nama` unreadable (even if NIK matches), or KTP where only `nama` matched while both NIK & `tgl_lahir` unreadable.

- [ ] **Step 2: Run `test_s1_rules.mjs` to verify it fails**

Run: `node "/home/asus/Verif CPNS 2026/verdok-copilot/extension/test_s1_rules.mjs"`
Expected: FAIL (`evaluateS1BiodataStrictMsPrecheck is not a function`, etc.).

- [ ] **Step 3: Implement updates & new evaluators in `extension/rules_engine.js`**

- Update `evaluateS1TranskripAutoValid`:
  - Reject if `checks.non_s1_jenjang_found` is non-empty.
  - Determine `akredInlineMsOk = !checks.akred_present && checks.akred_inline_ms === true && !((transkripData.page_count || 1) >= 2 && (checks.any_page_blurry || checks.has_sparse_extra_page))`.
  - When `checks.akred_present`: keep existing checks + reject `checks.akred_grad_exact === false` and `checks.akred_multi_row_ambiguous === true`.
  - When `!checks.akred_present && !akredInlineMsOk`: reject with existing/clear reason (blocking weak inline clues and 2-page blurry/sparse cases).
  - Adjust `akredLabel` in return reason to `"Akreditasi Inline (Transkrip)"` when `akredInlineMsOk`.
- Implement `evaluateS1BiodataStrictMsPrecheck`, `evaluateS1StrictMsTranskrip`, and `evaluateS1StrictMs` following the exact contracts and loophole guards in the spec.
- Export all three in the return object of `window.VerdokRulesEngine`.

- [ ] **Step 4: Run JS rules tests (and full JS test suite) to verify pass**

Run: `node "/home/asus/Verif CPNS 2026/verdok-copilot/extension/test_s1_rules.mjs" && node "/home/asus/Verif CPNS 2026/verdok-copilot/extension/test_rules_engine.mjs"`
Expected: ALL tests PASS.

- [ ] **Step 5: Commit**

```bash
git -C "/home/asus/Verif CPNS 2026/verdok-copilot" add extension/rules_engine.js extension/test_s1_rules.mjs
git -C "/home/asus/Verif CPNS 2026/verdok-copilot" commit -m "feat(extension): add strict S-1 MS evaluators and align Auto-Valid with inline MS & exact grad date"
```

---

### Task 3: Sidepanel UI, Storage Persistence & MS Sound Chime (`extension/sidepanel.{html,css,js}`)

**Files:**
- Modify: `extension/sidepanel.html:106-123`
- Modify: `extension/sidepanel.css:500-515`
- Modify: `extension/sidepanel.js:2880-3060,3444-3545,4290-4335,4455-4475,4744-4925`
- Test: `extension/test_auto_notif_sound.mjs`

**Interfaces:**
- Produces:
  - HTML elements: `#wrapS1MsHunt`, `#chkS1MsHunt` (default unchecked), `#s1MsHuntCounterBadge`, `#wrapS1MsHuntOptions`, `#chkS1MsHuntStrictProdiIpk` (default checked), `#chkS1MsHuntStrictLamaran` (default unchecked).
  - Storage keys: `s1MsHuntEnabled`, `s1MsHuntStrictProdiIpk`, `s1MsHuntStrictLamaran`.
  - Helpers in `sidepanel.js`:
    - `isS1MsHuntActive() -> boolean`
    - `isAnyS1HuntActive() -> boolean`
    - `getS1MsHuntTargets() -> { strictProdiIpk: boolean, strictLamaran: boolean }`
  - `scheduleTlingChime(ctx, kind)` supports `kind === "ms_found"` (bright E6 → G#6 → B6 triad, distinct from `"tms_found"` C6 → E6 → G6 and `"found"` D6 → A6).
  - List-roaming exclusion, persistent exclude NIKs, `buildFastRoamPayload`, batch exhaustion auto-refresh, and non-S1 detail auto-skip all check `isAnyS1HuntActive()`.

- [ ] **Step 1: Write failing tests in `extension/test_auto_notif_sound.mjs`**

- Assert `sidepanel.html` has `#wrapS1MsHunt`, `#chkS1MsHunt` (unchecked by default), `#s1MsHuntCounterBadge`, `#wrapS1MsHuntOptions`, `#chkS1MsHuntStrictProdiIpk` (checked by default), `#chkS1MsHuntStrictLamaran` (unchecked by default).
- Add tests verifying:
  - `scheduleTlingChime` / `playNotifSound("ms_found")` triggers a distinct 3-note triad (different frequencies from `"tms_found"`).
  - `#lblAutoNotifSound` updates dynamically for all 4 combinations: neither ON, TMS-only, MS-only, and both TMS+MS ON.
  - Clicking `#btnTestNotifSound` plays `"tms_found"` when TMS Hunt is ON, `"ms_found"` when MS Hunt is ON (and TMS Hunt is OFF), and `"found"` when neither is ON.
  - Switching `autoMode` to `"slta"` hides `#wrapS1MsHunt` and makes `isS1MsHuntActive()` false.

- [ ] **Step 2: Run `test_auto_notif_sound.mjs` to verify it fails**

Run: `node "/home/asus/Verif CPNS 2026/verdok-copilot/extension/test_auto_notif_sound.mjs"`
Expected: FAIL on missing `#chkS1MsHunt` / `"ms_found"` assertions.

- [ ] **Step 3: Implement UI, CSS, persistence, sound chime & list-level hunt hooks**

- In `extension/sidepanel.html`: add `#wrapS1MsHunt` (`.s1-hunt-box.s1-ms-hunt-box.hidden`) directly below `#wrapS1TmsHunt` with `#chkS1MsHunt`, `#s1MsHuntCounterBadge`, `#wrapS1MsHuntOptions`, `#chkS1MsHuntStrictProdiIpk` (`checked`), and `#chkS1MsHuntStrictLamaran` (unchecked).
- In `extension/sidepanel.css`: add `.s1-ms-hunt-box { background: #f2fbf6; border-color: #5bb98c; }`.
- In `extension/sidepanel.js`:
  - Add `"ms_found"` note triad (`E6=1318.51`, `G#6=1661.22`, `B6=1975.53`) in `scheduleTlingChime`.
  - Add state vars `s1MsHuntEnabled = false`, `s1MsHuntStrictProdiIpk = true`, `s1MsHuntStrictLamaran = false`.
  - Add `isS1MsHuntActive()`, `isAnyS1HuntActive()`, `getS1MsHuntTargets()`.
  - Update `renderS1TmsHuntUi()` to toggle `#wrapS1MsHunt`, `#wrapS1MsHuntOptions`, `#s1MsHuntCounterBadge`, and `#lblAutoNotifSound` for all 4 combinations.
  - Wire `chrome.storage.local.get` + `change` listeners for `#chkS1MsHunt`, `#chkS1MsHuntStrictProdiIpk`, `#chkS1MsHuntStrictLamaran`; when `#chkS1TmsHunt` or `#chkS1MsHunt` turns ON (expanding target set) or when both become OFF, clear `s1HuntSkippedNiks`, `s1HuntSkippedRegs`, `s1HuntSkippedCount` so previously skipped applicants can be re-evaluated against the new target.
  - Replace list-plumbing checks (`getCombinedExcludeLists`, `getPersistentExcludeNiks`, `buildFastRoamPayload`, batch exhaustion auto-refresh, non-S1 detail auto-skip) from `isS1TmsHuntActive()` to `isAnyS1HuntActive()`.

- [ ] **Step 4: Run `test_auto_notif_sound.mjs` and `test_s1_tms_hunt.mjs` to verify pass**

Run: `node "/home/asus/Verif CPNS 2026/verdok-copilot/extension/test_auto_notif_sound.mjs" && node "/home/asus/Verif CPNS 2026/verdok-copilot/extension/test_s1_tms_hunt.mjs"`
Expected: ALL tests PASS.

- [ ] **Step 5: Commit**

```bash
git -C "/home/asus/Verif CPNS 2026/verdok-copilot" add extension/sidepanel.html extension/sidepanel.css extension/sidepanel.js extension/test_auto_notif_sound.mjs
git -C "/home/asus/Verif CPNS 2026/verdok-copilot" commit -m "feat(extension): add Cari Pasti MS S-1 UI checkboxes, storage persistence, and distinct MS chime"
```

---

### Task 4: Fail-Fast Bertingkat Hunt Orchestrator & Deferred Page Mutations (`extension/sidepanel.js`)

**Files:**
- Modify: `extension/sidepanel.js:848-860,2103-2845,3070-3355,3960-4035,4488-4585,4675-4685`
- Test: `extension/test_s1_tms_hunt.mjs`, `extension/test_auto_notif_sound.mjs`

**Interfaces:**
- Consumes:
  - `evaluateS1BiodataStrictMsPrecheck`, `evaluateS1StrictMsTranskrip`, `evaluateS1StrictMs` from Task 2 (`rules_engine.js`).
  - `isS1TmsHuntActive`, `isS1MsHuntActive`, `isAnyS1HuntActive`, `getS1TmsHuntTargets`, `getS1MsHuntTargets`, `"ms_found"` chime from Task 3 (`sidepanel.js`).
- Produces:
  - `reconcileS1TranskripOcr({ transkripData, jabatan, prodi, prodiCheck }) -> { prodiOcrFound, prodiOcrCheck }` shared between `runQuickS1Check` and Stage 3 hunt probe (handles Kompulir Col C↔D official MS pair reconciliation AND graceful pre-restart inline-MS reconciliation when `akred_inline_ms` is absent from an older server).
  - `runQuickS1Check(prefetchedData, opts)` accepts `opts.deferPageMutations` (boolean, default `false`) and returns `{ ok, hasTms, hasWarn, docFetchFailed, strictMsEval, commitPageActions, elapsedSec, applicantKey }`.
  - `runS1TmsHuntProbe(tabId, st)` upgraded to the unified 3-stage Fail-Fast probe returning actions `"hit"` (`hitType: "tms"`), `"verify_ms_full"`, `"skip"`, `"skip_non_s1"`, `"fallback_full"`, `"pause"`, or `"aborted"`, with Stage 4 handled in `autoSltaTick`.

- [ ] **Step 1: Write failing end-to-end tests in `extension/test_s1_tms_hunt.mjs` and `extension/test_auto_notif_sound.mjs`**

Add comprehensive tests in `extension/test_s1_tms_hunt.mjs`:
1. **MS-only Stage 1 (0 ms biodata skip):** Kompulir `WARN` prodi or IPK `< 2.75` or empty `jabatan`/`prodi` → immediately calls `EXIT_DETAIL_TO_LIST` (`source: "hunt"`) with ZERO `OPEN_AND_FETCH_DOC_BUTTON`, ZERO `/pdf-page-count`, ZERO `/analyze`, ZERO `SET_DOC_VALID`.
2. **MS-only Stage 3 fail-fast skip:** 2-page Transkrip where OCR fails to read Prodi (`prodi_found: ""`), OR fails to read `grad_date_found`, OR SS Akreditasi expired (`WARN 4b`), OR weak `"PDDIKTI"` inline clue (`akred_inline_ms: false`), OR `akred_multi_row_ambiguous: true`, OR `non_s1_jenjang_found: "D-IV"` → calls `EXIT_DETAIL_TO_LIST` (`source: "hunt"`) WITHOUT ever calling `EXPAND_KTP_SECTION` or fetching Surat Lamaran PDF or sending `SET_DOC_VALID`/`APPLY_DOC_HIGHLIGHTS`!
3. **MS-only Stage 4 HIT (2-page SS Akreditasi + relaxed Surat Lamaran WARN):** Stage 3 passes → Stage 4 fetches e-KTP + Surat Lamaran (Surat Lamaran has meterai `WARN`, zero `TMS`, no mismatch; `strictLamaran` default OFF) → **HIT Pasti MS**! Asserts `commitPageActions()` ran (`SET_DOC_VALID` sent for Transkrip, highlights applied), does NOT exit detail, status mentions `TARGET PASTI MS DITEMUKAN` & visual check for Surat Lamaran, and `"ms_found"` chime fires!
4. **MS-only Stage 4 HIT on 1-page Transkrip with strong inline accreditation (`akred_inline_ms: true`):** Stage 2 does NOT skip 1-page when MS Hunt is ON → Stage 3 OCR confirms strong inline MS + Prodi/IPK/cap/color/Nama clean → Stage 4 KTP clean + Lamaran clean → **HIT Pasti MS**!
5. **MS-only skip on 1-page plain Transkrip (`TMS 4a`):** Stage 3 finds `TMS 4a` → MS-only auto-skips without opening KTP/Lamaran!
6. **MS-only Stage 4 skip (deferred mutations guard!):** Stage 3 passes, then in Stage 4 e-KTP mismatches OR Surat Lamaran has `TMS 2g` OR `strictLamaran: true` with Surat Lamaran `WARN` → calls `EXIT_DETAIL_TO_LIST` (`source: "hunt"`) with **ZERO** `SET_DOC_VALID`, **ZERO** `SET_SURAT_LAMARAN_VALID`, **ZERO** `SELECT_TMS_REASON`, **ZERO** `APPLY_DOC_HIGHLIGHTS`, and **SILENT** (no chime)!
7. **Combined TMS + MS mode (all 7 sub-cases):**
   - Biodata TMS → HIT TMS (`"tms_found"`).
   - 1-page plain Transkrip → HIT TMS (`"tms_found"`).
   - 2-page Transkrip B&W (`TMS 3d`) → HIT TMS (`"tms_found"`).
   - 2-page Transkrip `WARN` (akreditasi ragu) → auto-skip silently!
   - 2-page strict MS → HIT MS (`"ms_found"`).
   - Biodata Kompulir `WARN` + 1-page plain Transkrip → still catches HIT TMS (`4a`, `"tms_found"`)!
   - Biodata Kompulir `WARN` + 2-page Transkrip → skips `<5ms` zero OCR!
8. **OCR server offline / network failure during MS Hunt:** `/pdf-page-count` or `/analyze` throws network error / HTTP 503 → **PAUSES** Auto S-1 (`stopAutoSlta`), never silently skips!
9. **Stop mid-flight during Stage 3 or Stage 4:** aborts active fetch controller(s), sends ZERO `EXIT_DETAIL_TO_LIST`, ZERO `SET_DOC_VALID`, ZERO chimes.
10. **Extra doc button guard & toggling MS Hunt ON after TMS-only skips:** unknown extra modal button (`Disabilitas` / `Akta`) skips in MS-only; turning `#chkS1MsHunt` ON resets `s1HuntSkipped*` so previously skipped 2-page cards can be evaluated for MS.

Add combined-mode sound test in `extension/test_auto_notif_sound.mjs`:
- Verifies combined TMS+MS mode plays `"tms_found"` on TMS HIT, `"ms_found"` on MS HIT, and stays completely silent on skips.

- [ ] **Step 2: Run `test_s1_tms_hunt.mjs` and `test_auto_notif_sound.mjs` to verify new tests fail**

Run: `node "/home/asus/Verif CPNS 2026/verdok-copilot/extension/test_s1_tms_hunt.mjs"`
Expected: FAIL on the new MS Hunt & combined-mode tests.

- [ ] **Step 3: Implement unified Fail-Fast pipeline & `deferPageMutations` in `extension/sidepanel.js`**

- Store `meterai_info: d.meterai_info || ""` in `CURRENT_APPLICANT_META` inside `readFromActiveTab` (and clear it in `btnReset`).
- Return `isNetworkOrServerError: boolean` from `countTranskripPagesFast` and `analyzeTranskripForHunt` (true on fetch throw / HTTP 5xx / timeout; false on corrupt PDF) so Stage 2 & Stage 3 cleanly distinguish server offline (`pause`) from document corrupt (`fallback_full` in TMS-only, `skip` in MS-only).
- Extract `reconcileS1TranskripOcr({ transkripData, jabatan, prodi, prodiCheck })`:
  - Reconciles `prodi_matches_ref` & `akred_prodi_matches_ref` via `isOfficialMsEquivalentPair` (existing logic moved out of `runQuickS1Check` so both paths share it).
  - Adds graceful pre-restart inline-MS reconciliation: if `transkripData?.checks && !transkripData.checks.akred_present && transkripData.checks.akred_inline_detected && typeof transkripData.checks.akred_inline_ms !== "boolean"`, inspect `akred_inline_text` with the same strong non-negated inline regex (excluding bare `PDDIKTI`) and if strong (and not 2+ page blurry/sparse), promote `akred_inline_ms = true` and upgrade the legacy `WARN 4a` inline finding to `MS` so the extension works seamlessly even before `./start.sh` restarts.
- Update `runQuickS1Check(prefetchedData = null, opts = {})`:
  - Support `opts.deferPageMutations = false` and track active AbortControllers in a module-level `s1ActiveAbortCtrls` Set (aborted on `stopAutoSlta()` / `startAutoSlta()`).
  - Collect extra modal docs (`DETECTED_PAGE_DOCS.filter((d) => d.mode === "modal_button" && !["transkrip", "surat_lamaran"].includes(d.docType))`).
  - Compute `strictMsEval = window.VerdokRulesEngine?.evaluateS1StrictMs?.({ ... })` using `getS1MsHuntTargets()`, `tglLulusVal`, `tahunLulusVal`, `perguruanTinggiVal`, `CURRENT_APPLICANT_META.meterai_info`, `extraDocs`.
  - Wrap DOM mutations (`SET_DOC_VALID`, `SET_SURAT_LAMARAN_VALID`, `tryAutoSelectTmsReason` for Transkrip & Lamaran, and `applyVisualHighlightsAsync`) into an async `commitPageActions()` function:
    - When `!opts.deferPageMutations` (normal Mode Cepat S-1 & TMS Hunt HIT): await `commitPageActions()` inline immediately (100% unchanged behavior).
    - When `opts.deferPageMutations` (Stage 4 of MS Hunt): do NOT execute `commitPageActions()` yet; return it in the summary object alongside `strictMsEval`.
- Upgrade `runS1TmsHuntProbe(tabId, st)` to support `tmsOn`, `msOn`, or both:
  - Stage 1 (0 ms):
    - If `tmsOn && !want1Page && !wantBiodata` → `pause`.
    - If `tmsOn && wantBiodata && bioTms.hit` → `hit` (`hitType: "tms"`).
    - If `msOn`: check `extraDocs` and `evaluateS1BiodataStrictMsPrecheck(...)`. If failed:
      - If `!tmsOn || !want1Page` → `skip` (0 ms!).
      - Else set `canStillBeMs = false` and continue ONLY for 1-page TMS check.
  - Stage 2 (~5 ms):
    - Fetch `docTranskrip` + `countTranskripPagesFast` (distinguish network/5xx server errors → `pause` vs corrupt PDF: `fallback_full` when `tmsOn && !msOn`, `skip` when `msOn && !tmsOn` or corrupt).
    - If `tmsOn && !msOn` OR (`msOn && !canStillBeMs`): run existing 1-page vs 2+ page `<5ms` skip logic!
    - If `msOn && canStillBeMs`: both 1-page and 2+ page proceed to Stage 3!
  - Stage 3 (Transkrip-only OCR):
    - Call `analyzeTranskripForHunt` (reusing `countRes.prefetchedOcrData` if already fetched). On network/server error → `pause`; on corrupt → `fallback_full` if `tmsOn` else `skip`.
    - Run `reconcileS1TranskripOcr(...)`.
    - If `tmsOn` and any finding has `severity === "TMS"` → return `action: "hit"`, `hitType: "tms"`, `prefetchedTranskripBlob`, `prefetchedTranskripOcr`.
    - Evaluate `evaluateS1StrictMsTranskrip(...)`:
      - If `!trMsEval.ok` → return `action: "skip"`, `skipReason: trMsEval.reason`.
      - If `trMsEval.ok` → return `action: "verify_ms_full"`, `prefetchedTranskripBlob`, `prefetchedTranskripOcr`, `nik`, `noRegister`, `nama`.
- Update `autoSltaTick` detail handler (`if (isS1 && isAnyS1HuntActive())`):
  - Handle `probe.action === "verify_ms_full"`:
    - Call `runQuickS1Check(st.pageData || null, { prefetchedTranskripBlob, prefetchedTranskripOcr, deferPageMutations: true })`.
    - Guard abort (`if (!autoSltaEnabled || !isAnyS1HuntActive()) return;`).
    - If `!summary?.ok`: if server offline/network error → `stopAutoSlta(...)`; else skip.
    - If `summary.strictMsEval?.ok`:
      - `triggerAutoNotifSound("ms_found", st.applicantKey || summary.applicantKey || st.url || "detail")`.
      - `await summary.commitPageActions?.()`.
      - Set `autoSltaHandledDetailKey` + green status (`✅ TARGET PASTI MS DITEMUKAN...`, adding `(cek visual Surat Lamaran)` when `strictMsEval.lamaranNeedsVisualCheck`).
    - Else if `isS1TmsHuntActive() && summary.hasTms`:
      - `triggerAutoNotifSound("tms_found", ...)`.
      - `await summary.commitPageActions?.()`.
      - Set `autoSltaHandledDetailKey` + TMS status.
    - Else:
      - Do NOT call `commitPageActions()`.
      - Record skip (`s1HuntSkippedNiks`/`Regs`, `s1HuntSkippedCount += 1`, `renderS1TmsHuntUi()`), set skip status with `summary.strictMsEval?.reason`, send `EXIT_DETAIL_TO_LIST` (`source: "hunt"`), set `s1HuntPendingExit` + cooldown.

- [ ] **Step 4: Run ALL extension & Python test suites to verify zero regressions**

Run:
```bash
cd "/home/asus/Verif CPNS 2026/verdok-copilot/extension" && for f in test_*.mjs; do echo "=== $f ==="; node "$f" || exit 1; done
cd "/home/asus/Verif CPNS 2026/verdok-copilot/ocr-server" && env -u PYTHONHOME -u PYTHONPATH .venv/bin/python -m unittest discover -s . -p "test_*.py" -v
```
Expected: 100% of JS test files and 100% of Python tests PASS.

- [ ] **Step 5: Commit**

```bash
git -C "/home/asus/Verif CPNS 2026/verdok-copilot" add extension/sidepanel.js extension/test_s1_tms_hunt.mjs extension/test_auto_notif_sound.mjs
git -C "/home/asus/Verif CPNS 2026/verdok-copilot" commit -m "feat(extension): implement fail-fast S-1 Strict MS Hunt pipeline with combined TMS mode and deferred mutations"
```
