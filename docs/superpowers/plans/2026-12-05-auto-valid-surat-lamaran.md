# Auto-Valid Surat Lamaran & Color Detection Fix Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix false-positive B&W (`TMS 2d`) on white Surat Lamaran documents containing a vivid colored meterai/e-meterai, implement high-precision fast (<50 ms) meterai/e-meterai + black-ink/TTE signature verification with a fail-closed holistic gate, and auto-toggle the SSCASN Surat Lamaran `Valid` switch only when 100% clean and verified.

**Architecture:** `ocr-server/inspector.py` becomes the single source of truth: it fixes localized vivid-color detection in `analyze_image_quality`, preserves page-level OCR/PyMuPDF word boxes + PDF `/Sig` metadata without extra full-page OCR passes, runs `verify_surat_lamaran_auth` on an OCR-anchored signature ROI, and returns a structured `surat_lamaran_auth` payload with `eligible_auto_valid`. The Chrome extension (`content.js`, `sidepanel.js`, `sidepanel.html`) adds a strictly scoped one-way `SET_SURAT_LAMARAN_VALID` toggle (OFF → ON only, card #2 only, never touching Submit or other cards) governed by a persistent Side Panel checkbox (default ON).

**Tech Stack:** Python 3.14, FastAPI, PyMuPDF (`pymupdf`), OpenCV (`cv2`), NumPy, RapidOCR OpenVINO, Chrome Extension Manifest V3 (vanilla JS/HTML/CSS).

**Spec:** `docs/superpowers/specs/2026-12-05-auto-valid-surat-lamaran-design.md`

## Global Constraints

- 100% local offline using existing stack (`pymupdf`, `cv2`, `numpy`, `rapidocr` OpenVINO) — zero new packages, zero new ML models, zero external API calls.
- Zero false-positive auto-Valid (fail-closed): `eligible_auto_valid` is `True` ONLY if ALL Surat Lamaran checks pass with zero `TMS` and zero `WARN` (color, sharp/non-corrupt, ≥2 pages, Kemenkum target, ≥6/11 pernyataan items, zero e-KTP identity mismatch) AND meterai/e-meterai `confidence == "high"` AND signature `confidence == "high"` with black ink or TTE.
- Overhead target: `< 50 ms` added to `analyze_bytes(..., doc_type="surat_lamaran")` without degrading the ~1.5s Mode Cepat SLTA pipeline.
- Extension action `SET_SURAT_LAMARAN_VALID` is strictly one-way (OFF → ON only, idempotent if already ON), restricted to `/detail` URL and card #2 Surat Lamaran (`input[type="checkbox"]`), never touches `SUBMIT VERIFIKASI`, `SIMPAN DRAF`, `TUTUP`, or other document cards, and never triggers on local drag-drop files in Tab 2.
- Zero applicant files persisted to disk (RAM-only SHA-256 LRU cache preserved).

## Review Focus

1. **Small vivid pink/purple e-meterai on crisp white digital A4/F4 page (user's live bug):** whole-page `color_ratio (S>30)` drops below `0.0035` even though meterai is bright magenta → must classify `is_color = True` (no `TMS 2d`), while genuine grayscale photocopy with gray meterai remains `is_color = False` (`TMS 2d`).
2. **Unsigned physical Meterai Tempel with dark black left hologram strip:** masking only colored stamp pixels leaves the black hologram strip exposed, risking a false-positive signature → full rectangular stamp envelope (colored body + adjacent dark hologram band) must be masked before signature stroke extraction; unsigned meterai must return `signature.detected == False` and `eligible_auto_valid == False`.
3. **RapidOCR reading cursive signature strokes as garbage characters (e.g., `"RM"`, `"Jmul"`):** blindly masking all OCR boxes in ROI would erase the signature itself → mask ONLY printed template anchors (`Hormat saya`, `(NAMA)`, above/below bands) and meterai envelope, never arbitrary strokes inside the open signature canvas.
4. **Blue/red ballpoint pen signature (Juknis TMS `2i`):** black-ink threshold alone could accept dark blue ink → HSV ink-color check on signature strokes outside meterai must detect non-black pen ink, emit `WARN` (`tms_id: "2i"`), and block `eligible_auto_valid`.
5. **Embedded-text digital PDF (e-Meterai) where OCR is skipped (`needs_ocr=False`) and 180° upside-down scans:** embedded PDFs have no RapidOCR boxes, so PyMuPDF `page.get_text("words")` scaled to render DPI must supply anchor boxes (and last page of `surat_lamaran` renders at 150 DPI for crisp QR/ROI analysis); upside-down scans must escalate to Tier-2 and re-run auth on the upright image.

---

### Task 1: Fix Localized Vivid Color Detection (`TMS 2d` False-Positive Bug)

**Files:**
- Modify: `ocr-server/inspector.py:331-380`
- Test: `ocr-server/test_surat_lamaran_auth.py` (create)

**Interfaces:**
- Consumes: `analyze_image_quality(bgr, doc_type, run_qr)` and `inspect_document_rules(...)` in `ocr-server/inspector.py`.
- Produces: updated `analyze_image_quality` returning `has_vivid_cluster: bool` and accurate `is_color: bool` (`color_ratio >= 0.0035 or has_vivid_cluster`), propagated through `_summarize_quality`.

- [ ] **Step 1: Write failing tests in `ocr-server/test_surat_lamaran_auth.py` reproducing the live B&W false-positive bug**

Add `TestColorDetectionFix` with tests:
- `test_white_page_with_small_pink_emeterai_is_color`: A4/F4 pure white image (`2480x1754` / `2339x1654`) with black text + a small `140x140` pink/magenta e-meterai (~0.24% colored pixels overall) → `analyze_image_quality` returns `is_color == True`, `has_vivid_cluster == True`, and `inspect_document_rules("surat_lamaran", ...)` has NO `TMS 2d`.
- `test_genuine_bw_photocopy_with_gray_meterai_stays_tms_2d`: A4 grayscale/noisy scan with gray photocopied meterai + slight JPEG noise → `is_color == False`, `has_vivid_cluster == False`, and `inspect_document_rules` emits `TMS` with `tms_id == "2d"`.
- `test_scattered_single_pixel_chroma_noise_stays_not_color`: B&W image with 120 isolated random 1px colored speckles (not clustered) → `has_vivid_cluster == False`, `is_color == False`.

- [ ] **Step 2: Run tests to verify RED**

Run: `"/home/asus/Verif CPNS 2026/verdok-copilot/ocr-server/.venv/bin/python" -m unittest test_surat_lamaran_auth.TestColorDetectionFix -v`
Expected: `test_white_page_with_small_pink_emeterai_is_color` FAILS (`is_color` is `False`).

- [ ] **Step 3: Implement `_has_vivid_color_cluster(sat, val) -> bool` and update `analyze_image_quality` in `ocr-server/inspector.py`**

Fast-path: only execute connected-component clustering on `vivid = (sat > 60) & (val > 45)` when `color_ratio < 0.0035` and `vivid.sum() >= 35`. Dilate `3x3`, find connected components, and check if any component contains at least `max(35, int(sh * sw * 0.00022))` raw vivid pixels (with mean saturation ≥ 75 on raw vivid pixels in that cluster) and compact area. Set `is_color = color_ratio >= 0.0035 or has_vivid_cluster`.

- [ ] **Step 4: Run tests to verify GREEN**

Run: `"/home/asus/Verif CPNS 2026/verdok-copilot/ocr-server/.venv/bin/python" -m unittest test_surat_lamaran_auth.TestColorDetectionFix test_identity -v`
Expected: ALL PASS.

---

### Task 2: PDF Signature Metadata, Anchor Boxes, and High-Precision `verify_surat_lamaran_auth`

**Files:**
- Modify: `ocr-server/inspector.py` (`_render_pdf_pages`, `_ocr_pages_parallel`, `inspect_document_rules`, `_needs_precision_recheck`, `analyze_bytes`, plus new helpers `_inspect_pdf_signatures`, `_extract_pymupdf_word_entries`, `verify_surat_lamaran_auth`, `_compute_surat_lamaran_auto_valid`)
- Test: `ocr-server/test_surat_lamaran_auth.py`

**Interfaces:**
- Consumes: `pages_info` (now carrying `ocr_entries` / PyMuPDF word entries + `pdf_sig_info`), `quality_summary`, `base_findings`, `cross_check`, `reference`.
- Produces:
  - `verify_surat_lamaran_auth(pages_info, full_text, pdf_sig_info, applicant_name="") -> dict[str, Any]` returning:
    ```python
    {
        "meterai": {"detected": bool, "kind": str, "confidence": str, "colored": bool, "bbox": list | None, "evidence": list[str]},
        "signature": {"detected": bool, "kind": str, "ink_color": str, "confidence": str, "evidence": list[str]},
        "roi_anchored": bool,
        "auth_ms": float,
    }
    ```
  - `_finalize_surat_lamaran_auth(auth_raw, detected_type, findings, cross_check, has_reference) -> dict[str, Any]` adding `eligible_auto_valid: bool`, `all_rules_clean: bool`, `block_reasons: list[str]`.
  - `analyze_bytes(...)` includes `"surat_lamaran_auth"` in response (including on RAM cache hits, recomputing `eligible_auto_valid` against the active `reference`/`cross_check`!).

- [ ] **Step 1: Write comprehensive failing tests in `ocr-server/test_surat_lamaran_auth.py`**

Add `TestSuratLamaranAuth` covering all positive, adversarial, Review Focus, and real-screenshot scenarios:
- Positive (MUST set `eligible_auto_valid == True`):
  1. `test_valid_meterai_tempel_and_black_signature_eligible` (2-page scanned PDF with Rp10.000 meterai tempel: left dark hologram + pink/orange Garuda + "METERAI TEMPEL 10000" + black cursive wet signature overlapping right edge + matching reference).
  2. `test_valid_emeterai_qr_and_black_signature_eligible` (2-page digital embedded-text PDF with QR code + pink/magenta Peruri frame + "METERAI ELEKTRONIK 10000" + black signature beside it + matching reference).
  3. `test_valid_emeterai_and_tte_digital_eligible` (2-page digital PDF with e-meterai + separate TTE badge/2nd QR + matching reference).
  4. `test_upside_down_valid_surat_lamaran_escalates_and_passes` (180° rotated valid 2-page scan → Tier-2 corrects orientation and passes!).
  5. `test_real_screenshot_1_meterai_tempel_and_signature` & `test_real_screenshot_2_pink_meterai_and_signature` (direct visual verification on real page-2 crops from the user's two uploaded SSCASN screenshots if present on disk — confirms `meterai.confidence == "high"`, `signature.confidence == "high"`, `signature.ink_color == "black"`, and `is_color == True`!).
- Adversarial Negative (MUST set `eligible_auto_valid == False` — ZERO false positives!):
  6. `test_unsigned_meterai_tempel_with_black_hologram_rejected` (meterai tempel with dark hologram strip, NO signature → `signature.detected == False`, `eligible_auto_valid == False`).
  7. `test_signature_without_meterai_rejected` (black signature only, NO meterai → `meterai.detected == False`, `eligible_auto_valid == False`).
  8. `test_neither_meterai_nor_signature_rejected`.
  9. `test_blue_pen_signature_rejected_with_tms_2i_warn` (meterai tempel + blue ballpoint pen signature → `ink_color == "non_black"`, `WARN` with `tms_id == "2i"`, `eligible_auto_valid == False`).
  10. `test_plain_blue_office_stamp_not_accepted_as_meterai` (blue circular/rect stamp + black signature, no meterai → `eligible_auto_valid == False`).
  11. `test_bw_photocopy_with_gray_meterai_and_signature_rejected` (B&W scan → `TMS 2d`, `eligible_auto_valid == False`).
  12. `test_single_page_missing_pernyataan_rejected` (only 1 page with meterai+sig → `WARN 2e`, `eligible_auto_valid == False`).
  13. `test_identity_mismatch_vs_ktp_blocks_auto_valid` (valid meterai+sig, but wrong DOB/NIK vs e-KTP reference → `eligible_auto_valid == False`, including on cache hit with updated reference!).
  14. `test_tiny_dot_or_horizontal_line_not_accepted_as_signature` (meterai + stray dot or underline → `signature.detected == False`, `eligible_auto_valid == False`).
- Latency benchmark test:
  15. `test_auth_verification_overhead_under_50ms` (verifies `surat_lamaran_auth["auth_ms"] < 50.0` on warm engine).

- [ ] **Step 2: Run tests to verify RED**

Run: `"/home/asus/Verif CPNS 2026/verdok-copilot/ocr-server/.venv/bin/python" -m unittest test_surat_lamaran_auth -v`
Expected: FAIL (`verify_surat_lamaran_auth` / `surat_lamaran_auth` missing).

- [ ] **Step 3: Implement PDF signature inspection, word/OCR box retention, `verify_surat_lamaran_auth`, rule updates, and cache-safe `eligible_auto_valid` in `ocr-server/inspector.py`**

Key implementation rules:
- In `_render_pdf_pages`:
  - Inspect PDF `/Sig` annotations/widgets & Peruri/TTE raw signatures once per PDF (`<2ms`).
  - For `doc_type == "surat_lamaran"`, render the last page at `base_dpi` (150 DPI) even if embedded text exists, and extract PyMuPDF `page.get_text("words")` scaled to rendered pixels when `has_valid_embedded` is True.
- In `_ocr_pages_parallel`: return per-page OCR `entries` alongside reconstructed text (no extra OCR!).
- In `verify_surat_lamaran_auth`:
  - Anchor signature ROI between `"Hormat saya"`/`"Yang membuat pernyataan"` and `"(NAMA)"` using OCR/PyMuPDF boxes on the target page (handling upright and 180°-rotated pages).
  - Detect e-Meterai (Peruri `/Sig` + ROI QR + OCR `METERAI`/`ELEKTRONIK`/`10000`/`SEPULUH`) and Meterai Tempel Rp10.000 (rectangular candidate with Rp10.000 pink/magenta/violet/orange-gold palette + guilloche texture + dark hologram envelope + optional fast crop OCR on the small stamp box if full-page OCR didn't already confirm text).
  - Mask printed template anchors (NEVER arbitrary cursive boxes inside the open gap) and the full meterai envelope (including left dark hologram strip).
  - Detect wet signature strokes (paper-relative adaptive ink threshold, noise & line filtering, span/area/fill-ratio/curvilinear checks) + HSV ink-color verification (reject blue/red pen as `non_black` → `WARN 2i`), OR TTE digital signature (non-Peruri `/Sig` / 2nd QR / TTE text block).
  - If colored meterai is confirmed, ensure `quality_summary["any_color"] = True`.
  - Update `inspect_document_rules("surat_lamaran", ...)` to emit rich `MS`/`WARN` findings for meterai (`2j`), signature (`2h`), and ink color (`2i`) using `auth_raw`.
  - Compute `eligible_auto_valid` fail-closed gate (zero `TMS`, zero `WARN`, `cross_check` clean, `meterai.confidence == "high"`, `signature.confidence == "high"`, `signature.ink_color in ("black", "digital")`).
  - Ensure Tier-2 precision recheck triggers if `surat_lamaran` scan appears rotated (no anchor found & low boxes/score) and re-runs `verify_surat_lamaran_auth` on upright Tier-2 image!

- [ ] **Step 4: Run full Python test suite to verify GREEN and check latency**

Run: `"/home/asus/Verif CPNS 2026/verdok-copilot/ocr-server/.venv/bin/python" -m unittest test_identity test_surat_lamaran_auth -v`
Expected: ALL PASS, `auth_ms < 50.0`.

---

### Task 3: Safe One-Way Auto-Valid Toggle in Chrome Extension

**Files:**
- Modify: `extension/content.js`
- Modify: `extension/sidepanel.html`
- Modify: `extension/sidepanel.js`
- Test: Node.js syntax check + unit test script for decision gate & DOM toggle safety guards (`extension/test_auto_valid_gate.mjs` or inline node test)

**Interfaces:**
- Consumes: `lamaranData.surat_lamaran_auth` from `POST /analyze` (`{ eligible_auto_valid, meterai, signature, block_reasons }`) and `lamaranData.cross_check`.
- Produces:
  - `content.js` message handler `SET_SURAT_LAMARAN_VALID` returning `{ ok: boolean, checked?: boolean, alreadyChecked?: boolean, error?: string }`.
  - `sidepanel.html` persistent checkbox `#chkAutoValidLamaran` (default checked, stored under `chrome.storage.local.autoValidSuratLamaran`).
  - `sidepanel.js` helper `shouldAutoCheckSuratLamaran(ocrData, toggleEnabled)` and `maybeAutoCheckSuratLamaran(tabId, ocrData)` invoked at end of `runQuickSltaCheck()` (after any `refChanged` reconciliation!) and on direct SSCASN page scan (`scanPageDoc`) for `surat_lamaran` (NEVER on local file drop).

- [ ] **Step 1: Write failing JS unit test for the extension auto-valid decision gate**

Create a lightweight node verification test verifying:
- `shouldAutoCheckSuratLamaran` returns `true` ONLY when `toggleEnabled === true`, `ocrData.ok === true`, `ocrData.doc_type === "surat_lamaran"`, `ocrData.surat_lamaran_auth.eligible_auto_valid === true`, `!ocrData.cross_check?.has_mismatch`, and zero `TMS`/`WARN` findings in `ocrData.findings`.
- Returns `false` when toggle is OFF, when reconciled `cross_check.has_mismatch` becomes `true`, when any `WARN`/`TMS` exists, or when `surat_lamaran_auth` is missing/ineligible.

- [ ] **Step 2: Run JS unit test to verify RED**

Run: `node ...`
Expected: FAIL before implementation.

- [ ] **Step 3: Implement `SET_SURAT_LAMARAN_VALID` in `extension/content.js`, toggle in `extension/sidepanel.html`, and integration in `extension/sidepanel.js`**

Safety guards in `content.js`:
- Require URL matches `/portal/verification/verifikator/.../detail`.
- Locate Surat Lamaran button (`/Surat\s+Lamaran|Surat\s+Pernyataan/i`) → `findCardContainerForButton(btn)`.
- Assert card text matches `/Surat\s+Lamaran/i`, contains exactly 1 `input[type="checkbox"]`, and is not disabled.
- If `checkbox.checked` is already `true`, return `{ ok: true, checked: true, alreadyChecked: true }` without clicking.
- Click checkbox (with React/MUI wrapper fallback if state didn't flip after 50ms) and verify `checkbox.checked === true`.
- Update Side Panel card #4 / status with clear transparent indicator (`✅ Switch "Valid" Surat Lamaran dicentang otomatis (...)` or `⏸ Switch Valid belum dicentang: ...`).

- [ ] **Step 4: Run JS syntax checks and unit tests to verify GREEN**

Run: `node --check extension/content.js && node --check extension/sidepanel.js && node ...`
Expected: exit 0, all assertions pass.

---

### Task 4: End-to-End Verification, Server Restart & Live Health Check

**Files:**
- Verify: `ocr-server/inspector.py`, `ocr-server/test_identity.py`, `ocr-server/test_surat_lamaran_auth.py`, `extension/content.js`, `extension/sidepanel.js`, `extension/sidepanel.html`

- [ ] **Step 1: Run FULL Python test suite (existing + new) + latency summary**

Run: `"/home/asus/Verif CPNS 2026/verdok-copilot/ocr-server/.venv/bin/python" -m unittest discover -s "/home/asus/Verif CPNS 2026/verdok-copilot/ocr-server" -p "test_*.py" -v`
Expected: 100% PASS, 0 failures, 0 errors.

- [ ] **Step 2: Run JS syntax checks + extension unit tests**

Run: `node --check` on all modified extension JS files + gate unit tests.
Expected: exit 0.

- [ ] **Step 3: Restart local OCR server cleanly and verify live `/health` and `/analyze`**

Restart via detached `start.sh` so the running server on `127.0.0.1:8765` picks up all `inspector.py` improvements immediately, then curl `/health` to confirm `status: "ok", warmed: true`.
