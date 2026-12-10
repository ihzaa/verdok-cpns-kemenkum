# Inline Accreditation on S-1 Transcripts (Non-Absolute TMS 4a) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Treat inline accreditation notes printed inside S-1 transcripts (e.g., `"Terakreditasi"`, `"Akreditas BANPT"`, `"LAM-PT"`) as manual-check `WARN 4a` rather than absolute `TMS 4a`, and have **🎯 Cari TMS Cepat S-1** auto-skip 1-page transcripts that have no `TMS` finding while keeping `<5ms` zero-OCR skips for 2+ page PDFs.

**Architecture:** Keep `classify_transkrip_pages` strict (inline notes do not promote a transcript page into `akreditasi_pages`), add a dedicated `detect_inline_accreditation` detector in `ocr-server/s1_transkrip.py` that downgrades `4a` from `TMS` to `WARN` when inline accreditation text is present, disable the 1-page `4a` Tier-2 OCR bypass in `ocr-server/inspector.py`, highlight the inline line in yellow in `ocr-server/doc_highlighter.py`, and have `runS1TmsHuntProbe` in `extension/sidepanel.js` call existing `POST /analyze` only on 1-page PDFs (reusing `prefetchedTranskripOcr` on HIT and auto-skipping when zero `TMS` findings exist).

**Tech Stack:** Python 3.14 (`unittest`, PyMuPDF, RapidOCR/OpenVINO), Chrome Extension Vanilla JS (`node --test`), existing FastAPI `/pdf-page-count` & `/analyze` endpoints.

**Spec:** [docs/superpowers/specs/2026-12-10-inline-akreditasi-transkrip-design.md](../specs/2026-12-10-inline-akreditasi-transkrip-design.md)

## Global Constraints

- 100% lokal offline (`127.0.0.1:8765`), zero penyimpanan PDF pelamar ke disk.
- 100% manual submit di SSCASN (tidak pernah klik Submit atau mengisi textarea penolakan).
- Jangan mengubah aturan Formasi Khusus **Cum Laude**, aturan **SLTA**, atau menambah endpoint HTTP baru.
- Skip pelamar `2+` halaman di mode **🎯 Cari TMS Cepat S-1** harus tetap `<5ms` tanpa OCR.
- Fail-closed: keterangan akreditasi inline tidak pernah mengaktifkan Auto-Valid S-1 (`allow: false`) dan tidak pernah memicu Auto-TMS dropdown `4a`.
- Fail-safe: error/corrupt saat `/analyze` 1 halaman di Cari TMS Cepat S-1 harus jatuh ke `fallback_full` (tidak pernah skip diam-diam).
- Minimalkan perubahan: hanya sentuh file dan fungsi yang dibutuhkan spec.

## Review Focus

1. **1-page transcript with inline `"Terakreditasi"` AND a separate clear TMS (e.g., B&W `3d` / SKL `3f` / IPK `<2.75` `3j`)** — backend emits `WARN 4a` + `TMS 3d/3f/3j`; Hunt MUST still `hit` (never skip) and Auto-TMS dropdown MUST pick `3d/3f/3j` (never `4a`) (pinned in Task 1 & Task 3).
2. **OCR-typo / informal inline phrases (`"Akreditas Banpt"`, `"Terakredltasi B"`, `"Accredited"`)** — MUST trigger `akred_inline_detected=True` (`WARN 4a`), never false `TMS 4a` (pinned in Task 1).
3. **Course-name mention of `"Akreditasi"` (e.g., `"12 Manajemen Akreditasi Rumah Sakit 2 A"`) on a bare 1-page transcript** — MUST NOT false-match inline accreditation; MUST remain `TMS 4a` (pinned in Task 1).
4. **1-page PDF `/analyze` failure (HTTP 500/network error or `corrupt: true`) during S-1 Hunt** — MUST fall back to `fallback_full`, never auto-skip (pinned in Task 3).
5. **Stopping Auto S-1 while 1-page `/analyze` is in flight during Hunt** — MUST abort cleanly without `EXIT_DETAIL_TO_LIST`, without chime, and without running `runQuickS1Check` (pinned in Task 3).

---

### Task 1: Backend Inline Accreditation Detector & `WARN 4a` Rule

**Files:**
- Modify: `ocr-server/s1_transkrip.py:115-165,1627-1662,1813-1850`
- Test: `ocr-server/test_s1_transkrip.py`

**Interfaces:**
- Produces:
  - `detect_inline_accreditation(text: str) -> tuple[bool, str]` in `s1_transkrip.py` — returns `(detected, matched_line_snippet[:120])`.
  - `checks["akred_inline_detected"]: bool` and `checks["akred_inline_text"]: str` returned by `evaluate_s1_transkrip_document(...)`.
  - Finding contract when `formasi != "Cum Laude"` and `not akred_info["has_akred_doc"]`:
    - `akred_inline_detected == True` (any `page_count`) → `severity="WARN"`, `tms_id="" if transkrip_missing else "4a"`, title `"Ada Keterangan Akreditasi di Transkrip — Cek Manual (Bukan Mutlak TMS 4a)"`.
    - `akred_inline_detected == False` and `page_count <= 1` → `severity="TMS"`, `tms_id="4a"`, title `"Bukti Akreditasi PT & Prodi Tidak Terlampir (Hanya 1 Halaman Transkrip)"`.
    - `akred_inline_detected == False` and `page_count > 1` → `severity="WARN"`, `tms_id="" if transkrip_missing else "4a"`.

- [ ] **Step 1: Write failing tests in `ocr-server/test_s1_transkrip.py`**

Update `test_single_page_transkrip_with_inline_banpt_status_still_flags_tms_4a` (rename to `test_single_page_transkrip_with_inline_banpt_status_flags_warn_4a_not_tms`) so the real UPN 1-page transcript with `"Status : TERAKREDITASI Berdasarkan Keputusan BAN-PT No. 2533/SK/BAN-PT/Akred/S/VII/2019"` asserts:
- `res["checks"]["transkrip_pages"] == [0]` and `res["checks"]["akreditasi_pages"] == []`
- `res["checks"]["akred_present"] is False`
- `res["checks"]["akred_inline_detected"] is True`
- `"TERAKREDITASI"` in `res["checks"]["akred_inline_text"].upper()`
- `any(f["severity"] == "WARN" and f["tms_id"] == "4a" for f in res["findings"])`
- `not any(f["severity"] == "TMS" and f["tms_id"] == "4a" for f in res["findings"])`
- `not any(h["category"] == "page_banner" and h["severity"] == "TMS" and "4a" in h["label"].lower() for h in res.get("highlights") or [])`

Add new tests in `ocr-server/test_s1_transkrip.py`:
- `test_detect_inline_accreditation_variants_and_course_row_guard`:
  - Matches: `"Terakreditasi"`, `"Status : Terakreditasi B"`, `"Akreditas Banpt"`, `"Akreditasi BAN-PT No. 123/2020"`, `"Terakredltasi Unggul"`, `"Akreditasi Prodi : Baik Sekali"`, `"Akreditasi : A"`, `"SK LAM-PTKes No. 0123"`, `"Accredited A by BAN-PT"`.
  - Rejects: bare transcript text without accreditation, `"12 Manajemen Akreditasi Rumah Sakit 2 A"`, `"24. Akreditasi Puskesmas dan Klinik 2 B"`, `"31 Sistem Penjaminan Mutu dan Akreditasi 3 A"`.
- `test_single_page_inline_akred_with_bw_still_flags_tms_3d_and_warn_4a`:
  - 1-page grayscale transcript with `"Terakreditasi B"` produces `WARN 4a` (no `TMS 4a`), `TMS 3d`, and `checks["akred_inline_detected"] is True`.
- `test_single_page_course_mentioning_akreditasi_still_flags_tms_4a`:
  - 1-page colored transcript with course `"12 Manajemen Akreditasi Rumah Sakit 2 A"` and NO accreditation header/footer produces `checks["akred_inline_detected"] is False` and `TMS 4a`.
- `test_multipage_transkrip_with_inline_akred_and_no_cert_flags_warn_4a_inline`:
  - 2-page transcript (page 1 has `"Terakreditasi B"`, page 2 is grade continuation) produces `checks["akred_inline_detected"] is True`, `WARN 4a` mentioning bukan mutlak TMS, and no `TMS 4a`.

- [ ] **Step 2: Run targeted tests to verify they fail**

Run: `"/home/asus/Verif CPNS 2026/verdok-copilot/ocr-server/.venv/bin/python" -m unittest ocr-server/test_s1_transkrip.py -v` (from `verdok-copilot/ocr-server`: `.venv/bin/python -m unittest test_s1_transkrip -v`)
Expected: FAIL on the new/updated assertions (`ImportError` for `detect_inline_accreditation` and `TMS 4a` instead of `WARN 4a`).

- [ ] **Step 3: Implement `detect_inline_accreditation` and update `evaluate_s1_transkrip_document` in `ocr-server/s1_transkrip.py`**

- Add `_INLINE_AKRED_STRONG_RE`, `_INLINE_AKRED_GRADE_LINE_RE`, and `_COURSE_ROW_PREFIX_RE` near `_AKRED_STANDALONE_DOC_RE` in `ocr-server/s1_transkrip.py`.
- Implement `detect_inline_accreditation(text: str) -> tuple[bool, str]` scanning non-empty lines of `text`:
  - Matches unmistakable inline accreditation clues (`ter[\s\-]*akred[il1]tas[il1]?`, `\baccredited\b`, `\baccreditation\s*(?:status|grade|rank|by|:)`, `\bban[\s\-]*pt\b`, `badan\s+akred[il1]tas[il1]\s+nasional`, `\blam[\s\-]*(?:ptkes|ptip|pt\b|dik|emba|infokom|teknik|sama|sppak|hukum|desain|komunikasi)\b`, `lembaga\s+akred[il1]tas[il1]\s+mandiri`, `\bpddikti\b`, `pangkalan\s+data\s+pendidikan\s+tinggi`, `bianglala`, `akred[il1]tas[il1]?\s+(?:institusi|perguruan\s+tinggi|program\s+studi|prodi|ban[\s\-]*pt|lam[\s\-]*\w+)`, `(?:status|peringkat|sk|no\.?|nomor|keputusan|sertifikat|surat\s+keterangan)\s+akred[il1]tas[il1]?`, `akred[il1]tas[il1]?\s*[:=\-–—]\s*(?:["'“”‘’]?\s*(?:unggul|baik(?:\s+sekali)?|[abc])\b|\d|sk\b|ban|lam)`).
  - Also matches `akred[il1]tas[il1]?\s+(?:["'“”‘’]?(?:unggul|baik(?:\s+sekali)?|[abc])["'“”‘’]?\b)` ONLY on lines that do NOT match numbered course-row structure (`^\s*\d{1,3}\s*[.)]?\s+` with trailing SKS/grade).
  - Returns `(True, cleaned_line[:120])` on first match, else `(False, "")`.
- In `evaluate_s1_transkrip_document`:
  - Compute `akred_inline_detected, akred_inline_text = (False, "") if transkrip_missing else detect_inline_accreditation(tr_text)`.
  - Inside `elif formasi != "Cum Laude":` when `not akred_info["has_akred_doc"]`:
    - If `akred_inline_detected`: emit `severity="WARN"`, `tms_id=ak_warn_4a`, title `"Ada Keterangan Akreditasi di Transkrip — Cek Manual (Bukan Mutlak TMS 4a)"`, detail referencing `akred_inline_text` and explaining it is not absolute TMS 4a and must be manually verified (baik 1 halaman maupun multi-halaman).
    - Else if `page_count <= 1`: keep existing `severity="TMS"`, `tms_id="4a"`, title `"Bukti Akreditasi PT & Prodi Tidak Terlampir (Hanya 1 Halaman Transkrip)"`.
    - Else (`page_count > 1`): keep existing `severity="WARN"`, `tms_id=ak_warn_4a`.
  - Export `"akred_inline_detected": akred_inline_detected` and `"akred_inline_text": akred_inline_text` in `checks`.

- [ ] **Step 4: Run `test_s1_transkrip` to verify it passes**

Run: `cd "/home/asus/Verif CPNS 2026/verdok-copilot/ocr-server" && .venv/bin/python -m unittest test_s1_transkrip -v`
Expected: ALL tests in `test_s1_transkrip.py` PASS.

- [ ] **Step 5: Commit**

```bash
git -C "/home/asus/Verif CPNS 2026/verdok-copilot" add ocr-server/s1_transkrip.py ocr-server/test_s1_transkrip.py
git -C "/home/asus/Verif CPNS 2026/verdok-copilot" commit -m "feat(ocr-server): treat inline accreditation notes on S-1 transcripts as WARN 4a instead of absolute TMS"
```

---

### Task 2: Tier-2 Precision OCR Guard on 1-Page `4a` & Inline Accreditation PDF Highlight

**Files:**
- Modify: `ocr-server/inspector.py:3033-3036,3081-3086,3158-3161`
- Modify: `ocr-server/doc_highlighter.py:12-16,870-885`
- Test: `ocr-server/test_audit_log.py:269-283`, `ocr-server/test_doc_highlighter.py`

**Interfaces:**
- Consumes: `detect_inline_accreditation(text: str) -> tuple[bool, str]` and `checks["akred_inline_detected"]` / `checks["akred_inline_text"]` from Task 1.
- Produces:
  - `_needs_precision_recheck(...)` returns `True` for scanned 1-page `transkrip` with `TMS 4a` regardless of `mean_score` / `min_boxes`.
  - `build_document_highlights(...)` emits a `WARN` highlight with `category="akred_inline"` and `label="CEK Akred Inline (4a)"` on the inline accreditation row (or bottom fallback box if row not matched) when `checks.akred_inline_detected` is True and `ak_pages` is empty.

- [ ] **Step 1: Write failing tests in `ocr-server/test_audit_log.py` and `ocr-server/test_doc_highlighter.py`**

- In `ocr-server/test_audit_log.py` (`test_point3_tier2_pruning_preserves_accuracy_invariants`, Case 4): update the assertion on crisp 1-page S-1 Transkrip with `TMS 4a` from `assertFalse` to `assertTrue` (because small `"Terakreditasi"` / `"BAN-PT"` text must be double-checked by Tier-2 before declaring `TMS 4a`).
- In `ocr-server/test_doc_highlighter.py`: add `test_s1_single_page_inline_akred_highlights_warn_row_not_red_4a_banner` verifying a 1-page S-1 Transkrip containing `"Status : TERAKREDITASI Berdasarkan Keputusan BAN-PT..."`:
  - Emits a `WARN` highlight with `category == "akred_inline"`, `"Akred Inline"` in `label`, and `"TERAKREDITASI"` in `text` on page `0`.
  - Emits NO `TMS` `page_banner` with `"4a"` in `label`.
  - Lists page `1` in `highlight_alert_pages`.

- [ ] **Step 2: Run targeted tests to verify they fail**

Run: `cd "/home/asus/Verif CPNS 2026/verdok-copilot/ocr-server" && .venv/bin/python -m unittest test_audit_log test_doc_highlighter -v`
Expected: FAIL on Case 4 in `test_audit_log` and on the new highlight test in `test_doc_highlighter`.

- [ ] **Step 3: Update `ocr-server/inspector.py` and `ocr-server/doc_highlighter.py`**

- In `ocr-server/inspector.py`:
  - Remove `_skip_tier2_for_1page_sharp_4a` and keep `"4a"` unconditionally in `tms_recheck_ids` inside both `_needs_precision_recheck` and `_diagnose_precision_recheck_reasons` (updating the comment to note 1-page scanned transcripts MUST escalate to Tier-2 so small inline `"Terakreditasi"` notes are never missed).
- In `ocr-server/doc_highlighter.py`:
  - Import `detect_inline_accreditation` from `s1_transkrip`.
  - In the `elif doc_type == "transkrip":` branch, right after `f_4a_tms` banner handling, add `if chk.get("akred_inline_detected") and not ak_pages:` to highlight the first row in `tr_pages` where `detect_inline_accreditation(r["text"])[0]` is True with `severity="WARN"`, `category="akred_inline"`, `label="CEK Akred Inline (4a)"` (with fallback bottom box `[0.05, 0.93, 0.95, 0.98]` if no individual row matched).

- [ ] **Step 4: Run all Python tests to verify zero regressions**

Run: `cd "/home/asus/Verif CPNS 2026/verdok-copilot/ocr-server" && .venv/bin/python -m unittest discover -s . -p "test_*.py" -v`
Expected: ALL Python test files PASS.

- [ ] **Step 5: Commit**

```bash
git -C "/home/asus/Verif CPNS 2026/verdok-copilot" add ocr-server/inspector.py ocr-server/doc_highlighter.py ocr-server/test_audit_log.py ocr-server/test_doc_highlighter.py
git -C "/home/asus/Verif CPNS 2026/verdok-copilot" commit -m "feat(ocr-server): enforce Tier-2 recheck on 1-page 4a and highlight inline accreditation WARN"
```

---

### Task 3: Extension S-1 TMS Hunt 1-Page Auto-Skip on Inline Accreditation & UI Label

**Files:**
- Modify: `extension/sidepanel.js:3068-3141,3197-3274,4419-4435`
- Modify: `extension/sidepanel.html:112-115`
- Test: `extension/test_s1_tms_hunt.mjs`, `extension/test_auto_notif_sound.mjs`, `extension/test_s1_rules.mjs`

**Interfaces:**
- Consumes: `POST /analyze` response fields `{ ok, corrupt, page_count, checks: { akred_inline_detected, ... }, findings: [{ severity, title, tms_id }] }` from Task 1.
- Produces:
  - `analyzeTranskripForHunt(blobResp, s1TranskripRef)` helper in `extension/sidepanel.js` returning `{ ok, ocrData, error }`.
  - `runS1TmsHuntProbe` 1-page branch:
    - `countRes.pageCount >= 2` → unchanged `<5ms` zero-OCR `{ action: "skip", pageCount, nik, noRegister, nama }`.
    - `countRes.pageCount <= 1` → uses `countRes.prefetchedOcrData` if present, else calls `analyzeTranskripForHunt(trBlobResp, s1TranskripRef)`:
      - If `!autoSltaEnabled || !isS1TmsHuntActive()` after `await` → `{ action: "aborted" }`.
      - If `!ocrRes.ok` or `!ocrRes.ocrData?.ok` or `ocrRes.ocrData?.corrupt` → `{ action: "fallback_full", reason: ocrRes.error || ... }`.
      - If `ocrData.findings` contains any finding with `severity === "TMS"` → `{ action: "hit", hitReason: tmsFinding.title || "Transkrip 1 halaman tanpa akreditasi (TMS 4a)", prefetchedTranskripBlob: trBlobResp, prefetchedTranskripOcr: ocrData }`.
      - Else (zero `TMS` findings, e.g., `WARN 4a` from inline `"Terakreditasi"` / `"BAN-PT"`) → `{ action: "skip", pageCount: Number(ocrData.page_count) || countRes.pageCount, skipReason: ocrData.checks?.akred_inline_detected ? "Transkrip 1 hal ada ket. akreditasi inline" : "Transkrip 1 hal bukan mutlak TMS", nik, noRegister, nama }`.
  - Skip status banner in `sidepanel.js` displays `probe.skipReason` when present.

- [ ] **Step 1: Write failing tests in `extension/test_s1_tms_hunt.mjs`, `extension/test_auto_notif_sound.mjs`, and `extension/test_s1_rules.mjs`**

- In `extension/test_s1_tms_hunt.mjs`:
  - Update existing 1-page HIT test (`2-page Transkrip skips & auto-exits ...`) to also verify `analyzeDocTypes.filter(c => c.nik === applicants[1].nik && c.docType === "transkrip").length === 1` (proving `prefetchedTranskripOcr` is reused without calling `/analyze` twice on HIT!).
  - Add `S-1 TMS Hunt: 1-page Transkrip with inline Terakreditasi/BAN-PT (WARN 4a, no TMS) auto-skips WITHOUT KTP/Lamaran; 1-page inline + B&W (TMS 3d) still hits; /analyze error falls back safely; mid-analyze stop aborts cleanly`:
    - Case A: 1-page PDF where `/analyze` returns `checks: { akred_present: false, akred_inline_detected: true }`, `findings: [{ severity: "WARN", tms_id: "4a", title: "Ada Keterangan Akreditasi di Transkrip..." }]` → auto-skips (`EXIT_DETAIL_TO_LIST`), zero KTP/Lamaran fetch/OCR, status shows inline akreditasi skip reason.
    - Case B: 1-page PDF where `/analyze` returns `WARN 4a` (inline) + `TMS 3d` (hitam-putih) → stays open (`HIT`), calls `/analyze` for Transkrip ONCE (reused), selects TMS 3d dropdown (NOT 4a).
    - Case C: 1-page PDF where `/analyze` returns HTTP 500 or `corrupt: true` → does NOT auto-skip, falls back to `fallback_full`.
    - Case D: Stopping Auto S-1 while 1-page `/analyze` is pending → aborts cleanly with zero `EXIT_DETAIL_TO_LIST`, zero KTP/Lamaran calls.
- In `extension/test_auto_notif_sound.mjs`:
  - Update Case 4 (1-page bare Transkrip HIT) so `analyzeFindings` has `TMS 4a` during Case 4 (verifying chime still plays once for genuine 1-page TMS 4a).
  - Add Case 4b: 1-page Transkrip with inline `"Terakreditasi"` (`WARN 4a`, zero `TMS`) → auto-skips AND stays **SILENT** (no chime!).
- In `extension/test_s1_rules.mjs`:
  - Add test confirming `evaluateS1TranskripAutoValid` returns `allow: false` and `evaluateTranskripAutoTmsReason` returns `select: false` when a 1-page Transkrip has `checks.akred_inline_detected: true` and `WARN 4a` (and selects `3d` when `WARN 4a` + `TMS 3d`).

- [ ] **Step 2: Run targeted JS tests to verify they fail**

Run: `cd "/home/asus/Verif CPNS 2026/verdok-copilot/extension" && node --test test_s1_tms_hunt.mjs test_auto_notif_sound.mjs test_s1_rules.mjs`
Expected: FAIL on the new 1-page inline-accreditation skip and silent-chime assertions.

- [ ] **Step 3: Update `extension/sidepanel.js` and `extension/sidepanel.html`**

- In `extension/sidepanel.js`:
  - Extract/add `analyzeTranskripForHunt(blobResp, s1TranskripRef)` (reusing the same `base64ToFile` + `FormData` + `POST /analyze` payload as `countTranskripPagesFast`'s fallback) returning `{ ok, ocrData, error }`.
  - In `runS1TmsHuntProbe` when `countRes.pageCount <= 1`:
    - If `countRes.prefetchedOcrData` exists, use it; otherwise set status `"🎯 Transkrip 1 hal: mengecek apakah ada keterangan Terakreditasi/BAN-PT..."` and `await analyzeTranskripForHunt(trBlobResp, s1TranskripRef)`.
    - Re-check `if (!autoSltaEnabled || !isS1TmsHuntActive()) return { action: "aborted" };`.
    - On `!ocrRes.ok || !ocrData?.ok || ocrData.corrupt`, return `{ action: "fallback_full", reason: ocrRes.error || "Gagal cek isi Transkrip 1 halaman." }`.
    - Check `const tmsFinding = (ocrData.findings || []).find((f) => String(f?.severity || "").toUpperCase() === "TMS");`.
    - If `tmsFinding`, return `{ action: "hit", hitReason: tmsFinding.title || "Transkrip 1 halaman polos tanpa akreditasi (TMS 4a)", prefetchedTranskripBlob: trBlobResp, prefetchedTranskripOcr: ocrData }`.
    - Else return `{ action: "skip", pageCount: Number(ocrData.page_count) || countRes.pageCount, skipReason: ocrData.checks?.akred_inline_detected ? "Transkrip 1 hal ada ket. akreditasi inline" : "Transkrip 1 hal bukan mutlak TMS", nik, noRegister, nama }`.
  - In the Hunt `probe?.action === "skip"` handler (around line 4427), display `probe.skipReason || (probe.pageCount ? \`Transkrip ${probe.pageCount} hal\` : "Biodata bukan TMS")`.
- In `extension/sidepanel.html`:
  - Update the 1-page checkbox label copy to: `Transkrip <b>1 halaman polos</b> (auto-skip jika 2+ hal atau ada ket. Terakreditasi/BAN-PT • fokus TMS 4a)`.

- [ ] **Step 4: Run ALL extension JS tests & ALL Python tests to verify everything passes**

Run:
```bash
cd "/home/asus/Verif CPNS 2026/verdok-copilot/extension" && node --test test_*.mjs
cd "/home/asus/Verif CPNS 2026/verdok-copilot/ocr-server" && .venv/bin/python -m unittest discover -s . -p "test_*.py" -v
```
Expected: ALL JS test suites and ALL Python test suites PASS with 0 failures.

- [ ] **Step 5: Commit**

```bash
git -C "/home/asus/Verif CPNS 2026/verdok-copilot" add extension/sidepanel.js extension/sidepanel.html extension/test_s1_tms_hunt.mjs extension/test_auto_notif_sound.mjs extension/test_s1_rules.mjs
git -C "/home/asus/Verif CPNS 2026/verdok-copilot" commit -m "feat(extension): auto-skip 1-page S-1 transcripts with inline accreditation in TMS Hunt mode"
```
