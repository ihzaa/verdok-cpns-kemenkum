# Auto-Pilih Alasan TMS Tanpa Cap Stempel (`3g`) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Automatically select `"Transkrip Nilai tidak memenuhi persyaratan"` and prioritize TMS template `3g` (`TRANSKRIP / DAFTAR NILAI: TIDAK ADA PENGESAHAN / TIDAK ADA CAP BASAH`) whenever a Transkrip / Daftar Nilai has no official stamp (both colored unstamped scans and white-paper/B&W scans with no grayscale stamp), while keeping genuine B&W photocopies that contain a grayscale stamp or legalisir text on `3d`.

**Architecture:** Add a fast (<3 ms) OpenCV grayscale circular/oval stamp detector (`detect_grayscale_bottom_stamp`) in `ocr-server/inspector.py` invoked only when `not is_color and not bottom_stamp` and surfaced via `checks.grayscale_bottom_stamp` in both SLTA (`inspector.py`) and S-1 (`s1_transkrip.py`). Update `extension/rules_engine.js` to remap `3g` → `"Transkrip Nilai tidak memenuhi persyaratan"`, allow guarded `3g` auto-selection, and prioritize `3g` over `3d` only when `grayscale_bottom_stamp === false && !legalisir_detected`. Update `extension/sidepanel.js` so document cards prioritize the resolved `tms_id` first and expose secondary `Salin TMS [id]` / `Isi [id] ke Kotak TMS` buttons when multiple distinct `tms_id` values exist.

**Tech Stack:** Python 3.14, OpenCV (`cv2`), NumPy, PyMuPDF (`pymupdf`), FastAPI/Uvicorn, Chrome MV3 JS, `unittest`, Node.js `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-07-missing-stamp-auto-tms-design.md`

## Global Constraints

- Exact SSCASN dropdown option text for `3g`: `"Transkrip Nilai tidak memenuhi persyaratan"`.
- Keep `3f` mapped to `"Transkrip tidak dibubuhi TTD/TTE pejabat yang berwenang"`.
- Exact TMS template text for `3g` (from `extension/rules_2026.json`): `"TRANSKRIP / DAFTAR NILAI: TIDAK ADA PENGESAHAN / TIDAK ADA CAP BASAH"`.
- Never auto-fill the SSCASN TMS textarea (`FILL_TMS_TEXTAREA` stays manual button click only), never click Submit, never auto-toggle Valid for TMS.
- Overhead of `detect_grayscale_bottom_stamp` must stay < 5 ms and only run when `not is_color and not bottom_stamp` on `transkrip_slta` / `transkrip` / `auto`.
- All new response fields (`grayscale_bottom_stamp`, `any_grayscale_bottom_stamp`) are additive and backward-compatible.

## Review Focus

- White-paper / B&W SLTA Daftar Nilai with table gridlines, black handwriting, and black signature (like *Dania Aldayanti*) MUST return `grayscale_bottom_stamp == False` so `3g` wins over `3d`.
- Genuine B&W photocopy of a stamped Daftar Nilai (circular or oval gray/black stamp overlapping signature or near `Kepala Sekolah`) MUST return `grayscale_bottom_stamp == True` so `3d` stays primary (`"Dokumen tidak asli atau fotocopian"`).
- B&W document with `legalisir_detected == True` MUST keep `3d` even if stamp is absent/faded; `lost_doc_exception == True` MUST block `3g` auto-select.
- S-1 Transkrip with valid TTE/QR (`transkrip_tte == True`, `bottom_stamp == False`) MUST NOT emit `3g` or auto-select `3g`.
- Existing callers/tests that omit `checks.grayscale_bottom_stamp` (i.e. `undefined`) MUST keep `3d` > `3g` priority and keep non-`3g` WARN-only findings (`3a`, `3d` legalisir WARN, `3k`, `4b`, `3l` Kompulir) from auto-selecting.

---

### Task 1: Grayscale Bottom Stamp Detector (`ocr-server/inspector.py` & `ocr-server/s1_transkrip.py`)

**Files:**
- Modify: `ocr-server/inspector.py` (`detect_grayscale_bottom_stamp`, `analyze_image_quality`, `_summarize_quality`, `_build_transkrip_checks`)
- Modify: `ocr-server/s1_transkrip.py` (`evaluate_s1_transkrip_document` checks & quality aggregation)
- Test: `ocr-server/test_identity.py`, `ocr-server/test_s1_transkrip.py`

**Interfaces:**
- Produces:
  - `detect_grayscale_bottom_stamp(gray: np.ndarray) -> bool` in `inspector.py`
  - `analyze_image_quality(...)` includes `"grayscale_bottom_stamp": bool`
  - `_summarize_quality(...)` includes `"any_grayscale_bottom_stamp": bool`
  - `checks["grayscale_bottom_stamp"]: bool` in both `transkrip_slta` (`_build_transkrip_checks`) and `transkrip` (`evaluate_s1_transkrip_document`)

- [ ] **Step 1: Write failing Python unit tests in `ocr-server/test_identity.py` and `ocr-server/test_s1_transkrip.py`**
  - Test `detect_grayscale_bottom_stamp` returns `False` on an unstamped B&W SLTA Daftar Nilai (table borders + printed text + handwritten signature strokes).
  - Test `detect_grayscale_bottom_stamp` returns `True` on a B&W photocopy with a circular gray stamp (including overlapping signature and partially faded ring) and on an oval gray stamp.
  - Test `analyze_bytes` on unstamped B&W SLTA PDF sets `checks["grayscale_bottom_stamp"] == False`, while stamped B&W SLTA PDF sets `checks["grayscale_bottom_stamp"] == True`.
  - Test `test_s1_transkrip.py`: B&W S-1 transkrip without stamp sets `checks["grayscale_bottom_stamp"] == False`; B&W S-1 transkrip with gray circular stamp sets `checks["grayscale_bottom_stamp"] == True`; S-1 transkrip with TTE keeps `3g` absent.
- [ ] **Step 2: Run tests to verify RED**
  - Run: `cd "/home/asus/Verif CPNS 2026/verdok-copilot/ocr-server" && uv run python -m unittest test_identity test_s1_transkrip -v`
  - Expected: FAIL (`ImportError` / missing `grayscale_bottom_stamp`).
- [ ] **Step 3: Implement `detect_grayscale_bottom_stamp` and wire into `analyze_image_quality`, `_summarize_quality`, `_build_transkrip_checks`, and `evaluate_s1_transkrip_document`**
  - Downscale `gray` to `sw <= 480`, crop lower half `y ∈ [0.46*sh, 0.98*sh]`, `x ∈ [0.02*sw, 0.98*sw]`.
  - Extract dark ink via adaptive local background subtraction + Otsu fallback, then subtract long horizontal/vertical straight lines (table borders) via morphological line openings.
  - Detect circular stamps via `cv2.HoughCircles` on smoothed ink mask + 36-sector polar angular ring coverage (`>= 0.67`), interior texture fill (`0.02..0.55`), and exterior sparsity check; add oval contour ellipse-fit fallback with `>= 0.72` perimeter sector coverage.
  - Call `detect_grayscale_bottom_stamp(gray)` inside `analyze_image_quality` only when `doc_type in ("transkrip_slta", "transkrip", "auto") and not is_color and not bottom_stamp`.
- [ ] **Step 4: Verify GREEN on Python tests + verify on real *Dania Aldayanti* screenshot**
  - Run full Python test suite (`unittest discover`) and confirm `detect_grayscale_bottom_stamp` returns `False` on *Dania Aldayanti* crop in < 5 ms.

---

### Task 2: Rules Engine Auto-TMS Mapping & `3g` vs `3d` Priority (`extension/rules_engine.js`)

**Files:**
- Modify: `extension/rules_engine.js` (`TRANSKRIP_TMS_OPTION_MAP`, `evaluateTranskripAutoTmsReason`)
- Test: `extension/test_auto_tms_dropdown.mjs`, `extension/test_s1_rules.mjs`

**Interfaces:**
- Consumes: `transkripData.checks.grayscale_bottom_stamp`, `transkripData.checks.bottom_stamp`, `transkripData.checks.transkrip_tte`, `transkripData.checks.legalisir_detected`, `transkripData.checks.lost_doc_exception`
- Produces: `evaluateTranskripAutoTmsReason(...) -> { select, optionText, tmsId, reason }` where `3g` maps to `"Transkrip Nilai tidak memenuhi persyaratan"`.

- [ ] **Step 1: Write failing JS tests in `extension/test_auto_tms_dropdown.mjs` and `extension/test_s1_rules.mjs`**
  - Colored scan with `WARN 3g` → `{ select: true, tmsId: "3g", optionText: "Transkrip Nilai tidak memenuhi persyaratan" }`.
  - B&W unstamped (`TMS 3d` + `WARN 3g`, `checks: { bottom_stamp: false, grayscale_bottom_stamp: false, legalisir_detected: false }`) → `{ select: true, tmsId: "3g", optionText: "Transkrip Nilai tidak memenuhi persyaratan" }`.
  - B&W photocopy with gray stamp (`TMS 3d` + `WARN 3g`, `checks: { bottom_stamp: false, grayscale_bottom_stamp: true }`) → `{ select: true, tmsId: "3d", optionText: "Dokumen tidak asli atau fotocopian" }`.
  - B&W with `legalisir_detected: true` → keeps `3d`.
  - `lost_doc_exception: true` or `bottom_stamp: true` or `transkrip_tte: true` → does NOT select `3g`.
  - Higher-priority TMS (`3e` SKL, `3s` Rapor, `3j` IPK, `4a` Akreditasi on S-1) vs `3g`: `3e`/`3s` win over `3g`; non-`3g` WARN-only (`3d` legalisir WARN, `3a` buram WARN, `3k`, `4b`, `3l` Kompulir) still return `select: false`.
  - `3f` still maps to `"Transkrip tidak dibubuhi TTD/TTE pejabat yang berwenang"`.
- [ ] **Step 2: Run tests to verify RED**
  - Run: `node --test "/home/asus/Verif CPNS 2026/verdok-copilot/extension/test_auto_tms_dropdown.mjs" "/home/asus/Verif CPNS 2026/verdok-copilot/extension/test_s1_rules.mjs"`
  - Expected: FAIL on new `3g` assertions.
- [ ] **Step 3: Implement mapping & guarded `3g` evaluation in `extension/rules_engine.js`**
  - Update `TRANSKRIP_TMS_OPTION_MAP["3g"] = "Transkrip Nilai tidak memenuhi persyaratan"`.
  - In `evaluateTranskripAutoTmsReason`:
    - When `transkripData?.ok && !transkripData.corrupt`: if `!checks.bottom_stamp && !checks.transkrip_tte && !checks.lost_doc_exception`, promote any `3g` finding (`severity === "WARN"`) to an eligible candidate.
    - When `checks.grayscale_bottom_stamp === false && !checks.legalisir_detected` (and no finding is a legalisir `3d`), use priority order placing `"3g"` immediately before `"3d"` (after `"3e"`, `"3s"`); otherwise keep standard `TRANSKRIP_TMS_PRIORITY` (`"3d"` before `"3g"`).
- [ ] **Step 4: Run tests to verify GREEN**
  - Run: `node --test "/home/asus/Verif CPNS 2026/verdok-copilot/extension/test_auto_tms_dropdown.mjs" "/home/asus/Verif CPNS 2026/verdok-copilot/extension/test_s1_rules.mjs"`
  - Expected: PASS.

---

### Task 3: Side Panel Primary & Multi-TMS Message Buttons (`extension/sidepanel.js`)

**Files:**
- Modify: `extension/sidepanel.js` (`collectCardTmsIds`, `renderFindingCard`, SLTA & S-1 `renderDocCard` callers)
- Test: `extension/test_sidepanel_findings_list.mjs`, `extension/test_auto_tms_dropdown.mjs`

**Interfaces:**
- Consumes: `evalTrTms.tmsId` from `evaluateTranskripAutoTmsReason`
- Produces:
  - `collectCardTmsIds(findings, preferredTmsId = "") -> string[]`
  - `renderFindingCard({ ..., tms_id, tms_ids })` renders primary `Salin TMS [id]` + `Isi ke Kotak TMS` row first, and secondary `Salin TMS [id]` + `Isi [id] ke Kotak TMS` rows for additional unique `tms_id`s.

- [ ] **Step 1: Write failing JS tests in `extension/test_sidepanel_findings_list.mjs`**
  - Test `collectCardTmsIds` puts `preferredTmsId` (`"3g"`) ahead of `"3d"` and deduplicates IDs.
  - Test `renderFindingCard` with `tms_ids: ["3g", "3d"]` renders primary `Salin TMS [3g]` + `Isi ke Kotak TMS` first (with `3g` template text) and secondary `Salin TMS [3d]` + `Isi [3d] ke Kotak TMS` second, while still keeping single-`tms_id` cards identical.
- [ ] **Step 2: Run test to verify RED**
  - Run: `node --test "/home/asus/Verif CPNS 2026/verdok-copilot/extension/test_sidepanel_findings_list.mjs"`
  - Expected: FAIL (`collectCardTmsIds` not defined).
- [ ] **Step 3: Implement `collectCardTmsIds`, update `renderFindingCard`, and wire `preferredTmsId` in Mode Cepat SLTA & Mode Cepat S-1 `renderDocCard`**
  - Compute `evalTrTms` right before `renderDocCard(dnRes, ...)` (SLTA) and `renderDocCard(trRes, ...)` (S-1) and pass `evalTrTms?.select ? evalTrTms.tmsId : ""` as `preferredTmsId`.
  - Keep `FILL_TMS_TEXTAREA` strictly manual button click only (never auto-called).
- [ ] **Step 4: Run full test suites (all Python + all JS) and restart live OCR server**
  - Run all Python tests: `cd "/home/asus/Verif CPNS 2026/verdok-copilot/ocr-server" && uv run python -m unittest discover -p "test_*.py" -v`
  - Run all JS tests: `node --test "/home/asus/Verif CPNS 2026/verdok-copilot/extension"/test_*.mjs`
  - Restart `ocr-server` on `127.0.0.1:8765` and verify `/health` + live `/analyze` on *Dania Aldayanti* crop.
