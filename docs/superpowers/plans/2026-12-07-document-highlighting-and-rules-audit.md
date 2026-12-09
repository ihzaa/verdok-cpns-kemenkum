# Document Visual Highlighting ("Arsir") & Comprehensive MS/TMS Rules Audit — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Audit and tighten MS/TMS validation across all CPNS Kemenkum 2026 document types while adding fast, non-blocking, RAM-only visual highlighting ("arsir stabilo") with ON/OFF toggles directly on SSCASN PDF viewers and e-KTP images plus quoted values in the Side Panel.

**Architecture:** The local Python OCR server reuses already-extracted `ocr_entries` (RapidOCR / PyMuPDF word boxes) and OpenCV detection bboxes to compute normalized highlight metadata (<10 ms) during `/analyze`, and renders translucent PyMuPDF highlights lazily on demand via `GET`/`POST /annotated-pdf/{token}` from a RAM-only LRU cache (max 24 entries, zero disk writes). The Chrome MV3 Side Panel renders findings/Auto-Valid immediately and fires non-blocking highlight requests to `content.js`, which swaps PDF viewer iframes to local annotated `blob:` URLs (preserving `dataset.verdokOriginalUrl`) with smart page framing & quick-jump pills, and overlays percentage-positioned highlight boxes onto the e-KTP `<img>`.

**Tech Stack:** Python 3.14, FastAPI, PyMuPDF (`pymupdf`), OpenCV, RapidOCR/OpenVINO, Chrome Extension Manifest V3 (Vanilla JS/CSS), `unittest`, `node --test`.

**Spec:** `/home/asus/Verif CPNS 2026/verdok-copilot/docs/superpowers/specs/2026-12-07-document-highlighting-and-rules-audit-design.md`

## Global Constraints
- 100% local & offline (`127.0.0.1:8765`), ZERO applicant files or annotated PDFs written to disk.
- 100% read-only on SSCASN: NEVER click `SUBMIT VERIFIKASI`, `SIMPAN DRAF`, fill TMS textarea, or auto-close PDF viewers.
- Zero extra OCR passes for highlighting; `/analyze` overhead < 10 ms; PyMuPDF render < 30 ms for a 2-page PDF; sidepanel highlighting MUST be non-blocking.
- Preserve `surat_lamaran_fields.py` (5 fields) and `checks.lamaran_fields` without duplicate `2f` findings.
- Highlight severity MUST match Side Panel finding severity 1:1 (`MS` green, `WARN` amber, `TMS` red, `INFO` blue).
- `2i` (TTD non-hitam HSV) and `5c` (Cum Laude non-A/Unggul) remain `WARN`; explicit `2g` (wrong agency / old Kemenkumham) is `TMS` with mandatory Tier-2 `verified_v5` recheck on scanned pages; unreadable addressee remains `WARN`.
- `getViewerBaseUrl(el)` MUST ALWAYS return the original SSCASN URL (`dataset.verdokOriginalUrl`), never the annotated `blob:` URL; every replaced `blob:` URL MUST be revoked via `URL.revokeObjectURL`.

## Review Focus
1. **Rotated / upside-down PDF pages (`/Rotate` 90/180/270 and 180°-rotated scans):** Highlights and Meterai/TTD bboxes must land on the exact visual text/stamp positions, not mirrored or offset.
2. **Page-1 lampiran numbering vs Page-2 11-point Surat Pernyataan:** Numbered attachments on Page 1 (`1. Scan Transkrip...`, `2. Surat pernyataan...`) must NEVER be misclassified as Surat Pernyataan points `#1..#11`, while genuine 11-point statements starting on Page 1 bottom or Page 2 top must all be detected and highlighted cleanly (`#1..#11`, plus `#12+` / missing-point detection).
3. **Multi-row Bianglala accreditation tables vs single-prodi wrong-prodi certificates:** A Bianglala table listing 5 programs (one of which matches the applicant's Prodi) must NOT falsely trigger `akred_prodi_matches_ref = False`; only a single-prodi certificate/page naming a clearly unrelated Prodi triggers `WARN 4a`.
4. **SSCASN duplicate-viewer protection & memory leaks across repeated scans:** Swapping `iframe.src` to an annotated `blob:` URL must NEVER break `excludeUrls`, `applyPdfViewerPreset` MutationObserver loops, or leak object URLs when moving across dozens of applicants.
5. **Client-side override mismatch & server eviction fallback:** If `/annotated-pdf/{token}` returns `404` (evicted/restarted) or offline, the extension must silently keep the original PDF viewer functional with zero user-facing errors.

---

### Task 1: Surat Lamaran Strict Addressee (`Tujuan Surat`), 11-Point Statement Audit & Full-Page Auth Bboxes

**Files:**
- Modify: `ocr-server/surat_lamaran_auth.py`
- Modify: `ocr-server/inspector.py`
- Test: `ocr-server/test_identity.py`, `ocr-server/test_surat_lamaran_auth.py`

**Interfaces:**
- Produces:
  - `extract_surat_lamaran_tujuan(page_texts: list[str], full_text: str) -> dict[str, Any]` returning `{"tujuan_lines": list[str], "tujuan_text": str, "body_instansi_text": str, "tujuan_page": int}`
  - `evaluate_surat_lamaran_tujuan(tujuan_info: dict[str, Any], full_text: str) -> dict[str, Any]` returning `{"status": "ms"|"tms_old_name"|"tms_wrong_agency"|"warn_unreadable", "tujuan_text": str, "body_instansi_text": str, "wrong_agency": str, "finding": dict[str, str]}`
  - `extract_surat_pernyataan_points(page_texts: list[str], full_text: str) -> dict[str, Any]` returning `{"present_numbers": list[int], "missing_numbers": list[int], "extra_numbers": list[int], "matched_phrases": int, "butir_count": int, "complete": bool}`
  - `verify_surat_lamaran_auth(...)` adds `signing_page_index: int`, `meterai_bbox_norm: list[float] | None`, `signature_bbox_norm: list[float] | None`, `roi_bbox_norm: list[float] | None` (un-flipped to original page visual coords when `is_rotated_180=True`), preserved by `finalize_surat_lamaran_auth`.
  - `analyze_bytes(...)` for `surat_lamaran` populates `checks["tujuan_text"]`, `checks["tujuan_status"]`, `checks["body_instansi_text"]`, `checks["pernyataan_points"]` alongside existing `checks["lamaran_fields"]`.

- [ ] **Step 1: Write failing tests for strict addressee (`2g`), 11-point statement (`2e`), and auth full-page normalized bboxes**
  - In `test_identity.py`: test exact BPS screenshot text (`Yth. Kepala Badan Pusat Statistik T.A. 2026 c.q. Ketua Panitia Seleksi Pengadaan ASN`) → `TMS 2g`; `Kementerian Hukum dan HAM / Kemenkumham` → `TMS 2g`; valid `Yth. Menteri Hukum RI` / `Kementerian Hukum T.A. 2026` → `MS` with quoted text; body contradiction (`Yth. Menteri Hukum` but body `di lingkungan Badan Pusat Statistik`) → `TMS 2g`; unreadable text → `WARN 2g`; Page-1 lampiran `1. Scan Transkrip` + `2. Surat pernyataan` NOT counted as pernyataan points; missing point `#11` or skipped `#9` or added `#12` → `WARN 2e`; Tier-2 recheck triggered for `TMS 2g`.
  - In `test_surat_lamaran_auth.py`: assert `signing_page_index`, `meterai_bbox_norm`, `signature_bbox_norm`, `roi_bbox_norm` are normalized `[0..1]` valid rectangles on upright AND 180°-rotated pages.
- [ ] **Step 2: Run tests to verify RED**
  - Run: `cd ocr-server && .venv/bin/python -m unittest test_identity.py test_surat_lamaran_auth.py -v`
  - Expected: FAIL on new assertions.
- [ ] **Step 3: Implement strict addressee, 11-point statement validation, and un-flipped full-page auth bboxes**
  - Implement `extract_surat_lamaran_tujuan`, `evaluate_surat_lamaran_tujuan`, `extract_surat_pernyataan_points` in `inspector.py`, wire into `inspect_document_rules`, `_needs_precision_recheck`, and `analyze_bytes` `checks`.
  - Update `surat_lamaran_auth.py` to compute and un-flip `meterai_bbox_norm`, `signature_bbox_norm`, `roi_bbox_norm`, and `signing_page_index`.
- [ ] **Step 4: Run tests to verify GREEN**
  - Run: `cd ocr-server && .venv/bin/python -m unittest discover -s . -p "test_*.py"`
  - Expected: All tests PASS.

---

### Task 2: Audit Upgrades for SLTA Stamp Bbox, S-1 Akreditasi Prodi Cross-Check, Disabilitas (`6c`/`6d`), and OAP (`8b`/`8e`)

**Files:**
- Modify: `ocr-server/inspector.py`
- Modify: `ocr-server/s1_transkrip.py`
- Test: `ocr-server/test_identity.py`, `ocr-server/test_s1_transkrip.py`

**Interfaces:**
- Produces:
  - `detect_bottom_stamp_bbox_from_hsv(hsv: np.ndarray) -> tuple[bool, list[float] | None]` (and `analyze_image_quality` includes `"bottom_stamp_bbox": list[float] | None`).
  - `analyze_accreditation(..., ref_prodi: str = "")` & `evaluate_s1_transkrip_document(...)` add `akred_prodi_found`, `akred_prodi_matches_ref`, `akred_grades`, `akred_sources_found` to `checks` and emit `WARN 4a` on single-prodi mismatch (allowing `Hukum`/`Ilmu Hukum` synonym and multi-row Bianglala tables containing `ref_prodi`).
  - `inspect_document_rules` for `disabilitas` checks issuer (`6b`), physical disability vs non-physical (`6c`), independence/assistive device (`6d`).
  - `inspect_document_rules` for `oap` checks Disdukcapil vs midwife/RS (`8d`), OAP authority (`8b`), Papuan parental lineage wording (`8b`), and applicant/parent name consistency across pages (`8e`).

- [ ] **Step 1: Write failing tests for stamp bbox, Akreditasi Prodi mismatch (vs multi-row Bianglala allow), Disabilitas `6c`/`6d`, and OAP `8b`/`8e`**
- [ ] **Step 2: Run tests to verify RED**
  - Run: `cd ocr-server && .venv/bin/python -m unittest test_identity.py test_s1_transkrip.py -v`
  - Expected: FAIL on new assertions.
- [ ] **Step 3: Implement changes in `inspector.py` and `s1_transkrip.py`**
- [ ] **Step 4: Run full Python test suite to verify GREEN**
  - Run: `cd ocr-server && .venv/bin/python -m unittest discover -s . -p "test_*.py"`
  - Expected: All tests PASS.

---

### Task 3: Document Highlighter Engine (`ocr-server/doc_highlighter.py`) + Lazy RAM-Only Annotated PDF Cache & API (`inspector.py`, `main.py`)

**Files:**
- Create: `ocr-server/doc_highlighter.py`
- Modify: `ocr-server/inspector.py`, `ocr-server/main.py`
- Create: `ocr-server/test_doc_highlighter.py`

**Interfaces:**
- Consumes: Task 1 (`tujuan_text`, `tujuan_status`, `pernyataan_points`, `lamaran_fields`, `surat_lamaran_auth` full-page bboxes), Task 2 (`bottom_stamp_bbox`, `akred_*`, Disabilitas/OAP findings).
- Produces:
  - `build_document_highlights(doc_type, pages_info, page_texts, findings, identity, cross_check, checks, surat_lamaran_auth, formasi, reference) -> tuple[list[dict[str, Any]], list[int], int]`
  - `render_annotated_pdf(pdf_bytes: bytes, highlights: list[dict[str, Any]], overrides: list[dict[str, Any]] | None = None) -> bytes`
  - `get_annotated_pdf_bytes(token: str, overrides: list[dict[str, Any]] | None = None) -> bytes | None` in `inspector.py` (RAM-only LRU max 24).
  - `/analyze` response adds `highlights`, `highlight_alert_pages`, `highlight_target_page`, `annotated_pdf_id`.
  - FastAPI endpoints `GET /annotated-pdf/{token}` and `POST /annotated-pdf/{token}` in `main.py`.

- [ ] **Step 1: Write failing tests in `ocr-server/test_doc_highlighter.py`**
  - Cover all 7 doc types (`ktp`, `surat_lamaran` including BPS wrong agency + 5 `lamaran_fields` + all `#1..#11` points + `#12` extra + meterai/TTD, `transkrip_slta`, `transkrip`, `akreditasi`, `disabilitas`, `oap`).
  - Cover `render_annotated_pdf` on normal PDF, `/Rotate` 90/180/270 PDFs, client severity overrides (`ttl` → `TMS`), latency < 100 ms (target < 30 ms), zero disk writes, and `GET`/`POST /annotated-pdf/{token}` + `404` on unknown token.
- [ ] **Step 2: Run tests to verify RED**
  - Run: `cd ocr-server && .venv/bin/python -m unittest test_doc_highlighter.py -v`
  - Expected: FAIL (`ModuleNotFoundError: No module named 'doc_highlighter'`).
- [ ] **Step 3: Implement `ocr-server/doc_highlighter.py`, wire into `inspector.py` and `main.py`**
- [ ] **Step 4: Run full Python test suite to verify GREEN**
  - Run: `cd ocr-server && .venv/bin/python -m unittest discover -s . -p "test_*.py"`
  - Expected: All tests PASS.

---

### Task 4: Defense-in-Depth Guards in `extension/rules_engine.js`

**Files:**
- Modify: `extension/rules_engine.js`
- Test: `extension/test_surat_lamaran_auto_valid.mjs`, `extension/test_s1_rules.mjs`

**Interfaces:**
- Consumes: `checks.tujuan_status` (Task 1), `checks.akred_prodi_matches_ref` (Task 2).
- Produces: Defense-in-depth blocks in `evaluateSuratLamaranAutoValid` and `evaluateS1TranskripAutoValid`.

- [ ] **Step 1: Write failing tests in `test_surat_lamaran_auto_valid.mjs` and `test_s1_rules.mjs`**
- [ ] **Step 2: Run tests to verify RED**
  - Run: `cd extension && node --test test_surat_lamaran_auto_valid.mjs test_s1_rules.mjs`
  - Expected: FAIL on new guard assertions.
- [ ] **Step 3: Implement guards in `extension/rules_engine.js`**
- [ ] **Step 4: Run all extension tests to verify GREEN**
  - Run: `cd extension && node --test test_*.mjs`
  - Expected: All tests PASS.

---

### Task 5: Visual Highlight Overlay, Smart Page Framing & Toggle Pill in `extension/content.js`

**Files:**
- Modify: `extension/content.js`
- Create: `extension/test_doc_highlights.mjs`

**Interfaces:**
- Consumes: Message contracts from `sidepanel.js`:
  - `APPLY_PDF_HIGHLIGHTS`: `{ buttonText, sourceUrl, docType, annotatedBase64, targetPage, alertPages, highlightCount, alertCount }`
  - `APPLY_KTP_HIGHLIGHTS`: `{ highlights, ktpImgUrl }`
  - `CLEAR_DOC_HIGHLIGHTS`: `{}`
- Produces:
  - Non-intrusive PDF highlight viewer swap (preserving `dataset.verdokOriginalUrl` for `getViewerBaseUrl`, revoking old `dataset.verdokAnnotatedUrl`, smart fragment hash, `🎨 Arsir: ON (N) | Asli` pill + clickable `alertPages` quick-jump buttons).
  - Percentage-positioned `<img>` highlight overlay for e-KTP + `🎨 Arsir KTP: ON | Asli` toggle pill.
  - MutationObserver compatibility (preset scanner skips already-highlighted viewers).

- [ ] **Step 1: Write failing tests in `extension/test_doc_highlights.mjs`**
  - Test Surat Lamaran Hal-1 alert auto-jumps to `#navpanes=0&page=1&view=FitH` + pill has `Hal 2`; Hal-1 clean keeps `#navpanes=0&page=999&view=FitH,9999` + pill has `Hal 1`.
  - Test Transkrip keeps `#navpanes=0&page=1&view=Fit` + pill renders clickable quick-jump button for `alertPages: [2]`.
  - Test `Arsir: ON / Asli` toggle swaps between `annotatedUrl` and `originalUrl`; `getViewerBaseUrl()` ALWAYS returns `originalUrl`; re-applying revokes old `blob:` URL; MutationObserver does not clobber active highlight.
  - Test `APPLY_KTP_HIGHLIGHTS` mounts percentage overlay boxes + toggle ON/OFF + cleanup on re-apply.
- [ ] **Step 2: Run test to verify RED**
  - Run: `cd extension && node --test test_doc_highlights.mjs`
  - Expected: FAIL.
- [ ] **Step 3: Implement handlers, pill UI, and KTP overlay in `extension/content.js`**
- [ ] **Step 4: Run all extension tests to verify GREEN**
  - Run: `cd extension && node --test test_*.mjs`
  - Expected: All tests PASS.

---

### Task 6: Non-Blocking Sidepanel Integration & Quoted OCR Values (`extension/sidepanel.html`, `sidepanel.css`, `sidepanel.js`)

**Files:**
- Modify: `extension/sidepanel.html`, `extension/sidepanel.css`, `extension/sidepanel.js`
- Test: `extension/test_sidepanel_findings_list.mjs`, `extension/test_auto_s1.mjs`

**Interfaces:**
- Consumes: `/analyze` (`highlights`, `highlight_alert_pages`, `highlight_target_page`, `annotated_pdf_id`), `POST /annotated-pdf/{token}`, `content.js` (`APPLY_PDF_HIGHLIGHTS`, `APPLY_KTP_HIGHLIGHTS`).
- Produces:
  - Checkbox `#chkAutoHighlightDocs` (default checked, persisted in `chrome.storage.local`).
  - Non-blocking `applyVisualHighlightsAsync(...)` wired into `runQuickSltaCheck`, `runQuickS1Check`, and `sendFileToOcr` (Tab 2), with silent fallback on `404`/offline.
  - Client-side severity overrides for e-KTP `ttl` (Usia TMS/WARN) and Transkrip `ttl`/`prodi` (Usia TMS, Prodi TMS/Kompulir).

- [ ] **Step 1: Write failing tests for client-side override builder & non-blocking highlight dispatch + 404 resilience**
- [ ] **Step 2: Run tests to verify RED**
  - Run: `cd extension && node --test test_sidepanel_findings_list.mjs test_auto_s1.mjs`
  - Expected: FAIL.
- [ ] **Step 3: Implement checkbox, styles, and non-blocking highlight dispatcher in `sidepanel.html`, `sidepanel.css`, `sidepanel.js`**
- [ ] **Step 4: Run full extension test suite to verify GREEN**
  - Run: `cd extension && node --test test_*.mjs`
  - Expected: All tests PASS.

---

### Task 7: Independent Final Audit (Fresh Code Reviewer), Live OCR Server Restart & End-to-End Verification

- [ ] **Step 1: Dispatch fresh `research` reviewer subagent to audit ALL changed/new files against spec, Global Constraints, and Review Focus**
- [ ] **Step 2: Fix any Critical/Important findings with TDD RED→GREEN and re-run full test suites**
- [ ] **Step 3: Restart live local OCR server (`127.0.0.1:8765`, replacing Dec 6 `PID 710983`) and verify `/health` + live synthetic BPS & valid PDF `/analyze` + `/annotated-pdf/{token}` latency & accuracy**
- [ ] **Step 4: Run complete Python & Extension suites fresh and report exact pass counts**
