# Mode Cari TMS Cepat S-1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (inline execution with TDD and final whole-branch fresh review) to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an opt-in **Cari TMS Cepat S-1** hunting mode to `verdok-copilot` that focuses on Transkrip first (checking 1-page PDFs without OCR + instant 0ms biodata TMS), automatically closes and skips non-target applicants while looping through the SSCASN S-1 list, and stops to run the full secondary scan only when a target TMS is found.

**Architecture:** Add a lightweight PyMuPDF page-count endpoint (`POST /pdf-page-count`) in `ocr-server` paired with a conservative pure-JS fallback in `rules_engine.js` so the extension works immediately even before restarting `./start.sh`. Add a guarded `EXIT_DETAIL_TO_LIST` handler in `content.js` that uses existing `isDetailPageCloseButton` + confirmation dialog handling (with `location.reload()` fallback) while disarming fast-claim to prevent re-open races. Add S-1-only checkboxes in `sidepanel.html`/`sidepanel.css` and wire the fast-probe + auto-loop + blob-reuse flow inside `sidepanel.js`.

**Tech Stack:** Python 3.14 / FastAPI / PyMuPDF (`pymupdf`), Chrome Extension MV3 (vanilla JS/HTML/CSS), `unittest` (Python), `node --test` (JS).

**Spec:** `verdok-copilot/docs/superpowers/specs/2026-12-07-s1-tms-hunt-mode-design.md`

## Global Constraints

- 100% local & offline (`127.0.0.1:8765`), zero disk storage of applicant documents.
- NEVER click `SUBMIT VERIFIKASI`, `SIMPAN DRAF`, or auto-fill TMS textareas.
- Do NOT stop or disrupt the currently running OCR server during development; extension must gracefully handle HTTP 404 on `POST /pdf-page-count` before `./start.sh` is restarted.
- Zero regression on SLTA Umum mode, normal S-1 Umum mode (when `#chkS1TmsHunt` is OFF), manual `⚡ Mode Cepat S-1` clicks, and all existing Python + Extension tests.
- Fail-safe on errors: never silently skip an applicant when Transkrip fails to fetch or page count cannot be reliably determined.

## Review Focus

1. **Unrestarted OCR server (`POST /pdf-page-count` returns 404):** Extension falls back to conservative JS `/Pages` `/Count` parser for uncompressed PDFs and to `POST /analyze` for compressed/ambiguous PDFs (reusing the `/analyze` result on HIT) — never miscounts a 1-page PDF as `>= 2`.
2. **Re-open race after auto-closing a skipped applicant:** Both when `chkSkipClosedApplicant` is unchecked AND during the SPA transition back to list while `MutationObserver` fast-claim is watching, the just-skipped applicant's `nik` and `noRegister` are excluded immediately (`s1HuntSkippedNiks`/`s1HuntSkippedRegs` + `pendingDetailClose` + `disarmFastClaim()`).
3. **Dangerous button safety in `EXIT_DETAIL_TO_LIST`:** Refuses non-`/detail` URLs, ignores PDF viewer modal/inline `Close` buttons and icon-only close buttons, never clicks `SUBMIT VERIFIKASI` / `SIMPAN DRAF` / `Batal`, handles confirmation dialogs safely, and falls back to `location.reload()` when page Close is absent or doesn't exit.
4. **Mid-probe Stop/Uncheck & manual button safety:** Stopping Auto S-1 or unchecking `#chkS1TmsHunt` mid-probe aborts auto-close; clicking manual `⚡ Mode Cepat S-1` NEVER auto-closes; unchecking both sub-checkboxes pauses with a clear message instead of skipping every applicant.
5. **List exhaustion looping without infinite lockup:** When all visible cards on the list page have been skipped in S-1 TMS Hunt mode, Auto clicks SSCASN's **Refresh** button to fetch the next batch rather than pausing prematurely, while still respecting `AUTO_LIST_REFRESH_MAX_SWEEPS` and avoiding duplicate Transkrip downloads on HIT.

---

### Task 1: Backend Lightweight PDF Page Counter (`POST /pdf-page-count`)

**Files:**
- Modify: `verdok-copilot/ocr-server/inspector.py` (add `count_document_pages`)
- Modify: `verdok-copilot/ocr-server/main.py` (add `POST /pdf-page-count`)
- Create: `verdok-copilot/ocr-server/test_pdf_page_count.py`

**Interfaces:**
- Produces: `inspector.count_document_pages(data: bytes, filename: str = "", content_type: str = "") -> dict[str, Any]` returning `{"ok": bool, "page_count": int, "is_pdf": bool, "corrupt"?: bool, "error"?: str}`.
- Produces: FastAPI `POST /pdf-page-count` accepting multipart `file: UploadFile` and returning the `count_document_pages` JSON dict.

- [ ] **Step 1: Write failing tests in `ocr-server/test_pdf_page_count.py`**
  Tests covering:
  - 1-page PDF → `ok=True, page_count=1, is_pdf=True`
  - 2-page PDF and 4-page PDF → `ok=True, page_count=2 / 4, is_pdf=True`
  - PNG/JPEG image bytes → `ok=True, page_count=1, is_pdf=False`
  - Empty bytes and corrupt PDF bytes → `ok=False, page_count=0, corrupt=True`
  - FastAPI `TestClient` `POST /pdf-page-count` returns HTTP 200 with exact `page_count` for 1-page and 3-page PDFs (without warming OCR engines).
- [ ] **Step 2: Run test to verify RED**
  Run: `cd "/home/asus/Verif CPNS 2026/verdok-copilot/ocr-server" && env -u PYTHONHOME -u PYTHONPATH .venv/bin/python -m unittest test_pdf_page_count.py -v`
  Expected: FAIL (`ImportError: cannot import name 'count_document_pages'`).
- [ ] **Step 3: Implement `count_document_pages` in `inspector.py` and `POST /pdf-page-count` in `main.py`**
  Use `pymupdf.open(stream=data, filetype="pdf")` for PDFs (detecting `%PDF` header, `.pdf` filename, or `application/pdf` content type), detect valid images via `cv2.imdecode` or `content_type.startswith("image/")` (returning `page_count=1`), and fail-closed (`ok=False, page_count=0, corrupt=True`) on empty/invalid bytes.
- [ ] **Step 4: Run test to verify GREEN**
  Run: `cd "/home/asus/Verif CPNS 2026/verdok-copilot/ocr-server" && env -u PYTHONHOME -u PYTHONPATH .venv/bin/python -m unittest test_pdf_page_count.py -v`
  Expected: PASS (all tests green).

---

### Task 2: Safe Detail Exit Handler in `content.js` (`EXIT_DETAIL_TO_LIST`)

**Files:**
- Modify: `verdok-copilot/extension/content.js` (add `exitDetailToList` and `EXIT_DETAIL_TO_LIST` message listener)
- Create: `verdok-copilot/extension/test_s1_tms_hunt.mjs` (content.js `EXIT_DETAIL_TO_LIST` test section)

**Interfaces:**
- Consumes: existing `isDetailPageUrl`, `isListPageUrl`, `disarmFastClaim`, `extractQuickDetailIdentity`, `persistPendingDetailClose`, `isDetailPageCloseButton`, `findEnclosingDialog`, `getActionButtonVisibleText`, `waitForCondition` in `content.js`.
- Produces: message `EXIT_DETAIL_TO_LIST` (optional `{ closeWaitMs, confirmWaitMs }`) returning `{ ok: boolean, method?: "close"|"close_confirm"|"reload", nik?: string, noRegister?: string, error?: string }`.

- [ ] **Step 1: Write failing tests in `extension/test_s1_tms_hunt.mjs` for `EXIT_DETAIL_TO_LIST`**
  Tests covering:
  - Blocked on non-`/detail` URLs (`ok: false`, no button clicked, no reload).
  - Clicks page-level `Close`/`Tutup` button (ignoring PDF viewer modal `Close`, inline viewer `Close`, icon-only `mat-icon`, and `SUBMIT VERIFIKASI`), records `pendingDetailClose`, disarms fast-claim, and returns `{ ok: true, method: "close", nik, noRegister }` when SPA transitions to list.
  - Clicks safe confirmation dialog `Ya` button (ignoring `Batal`/`SUBMIT`) when confirmation dialog appears after clicking `Close`, returning `{ ok: true, method: "close_confirm" }`.
  - Falls back to `window.location.reload()` when page `Close` button is missing or fails to exit `/detail`, returning `{ ok: true, method: "reload" }`.
- [ ] **Step 2: Run test to verify RED**
  Run: `cd "/home/asus/Verif CPNS 2026/verdok-copilot/extension" && node --test test_s1_tms_hunt.mjs`
  Expected: FAIL (unhandled `EXIT_DETAIL_TO_LIST` returns `undefined`).
- [ ] **Step 3: Implement `exitDetailToList()` and `EXIT_DETAIL_TO_LIST` message handler in `content.js`**
- [ ] **Step 4: Run test to verify GREEN**
  Run: `cd "/home/asus/Verif CPNS 2026/verdok-copilot/extension" && node --test test_s1_tms_hunt.mjs`
  Expected: PASS.

---

### Task 3: Pure Rules/Fallback Helpers + S-1 TMS Hunt UI (`rules_engine.js`, `sidepanel.html`, `sidepanel.css`)

**Files:**
- Modify: `verdok-copilot/extension/rules_engine.js` (add `evaluateS1BiodataInstantTms` and `parsePdfPageCountFromBytes`)
- Modify: `verdok-copilot/extension/sidepanel.html` (add `#wrapS1TmsHunt`, `#chkS1TmsHunt`, `#wrapS1TmsHuntOptions`, `#chkS1TmsHunt1Page`, `#chkS1TmsHuntBiodata`, `#s1TmsHuntCounterBadge`)
- Modify: `verdok-copilot/extension/sidepanel.css` (compact styling for `.s1-hunt-box`, `.s1-hunt-sub`)
- Modify: `verdok-copilot/extension/test_s1_tms_hunt.mjs` (add rules & HTML tests)

**Interfaces:**
- Produces: `window.VerdokRulesEngine.evaluateS1BiodataInstantTms({ usiaChecks, prodiCheck, ipkCheck }) -> { hit: boolean, reasons: string[], tmsId: string }`
- Produces: `window.VerdokRulesEngine.parsePdfPageCountFromBytes(bytes: Uint8Array) -> number | null`
- Produces: DOM IDs `#wrapS1TmsHunt`, `#chkS1TmsHunt`, `#wrapS1TmsHuntOptions`, `#chkS1TmsHunt1Page`, `#chkS1TmsHuntBiodata`, `#s1TmsHuntCounterBadge`.

- [ ] **Step 1: Write failing tests in `extension/test_s1_tms_hunt.mjs`**
  Tests covering:
  - `evaluateS1BiodataInstantTms`: hits on Usia TMS (`3p`), IPK TMS (`3j`), Prodi TMS (`3l`/`3m`); does NOT hit on Kompulir `WARN`, DOB conflict-only `WARN`, `MS`, or `INFO`.
  - `parsePdfPageCountFromBytes`: returns `1` for 1-page uncompressed PDF, `3` for 3-page uncompressed PDF, `2` when root `/Pages` has child `/Pages` nodes (returns max `/Count`), and returns `null` (fail-closed) when PDF contains `/ObjStm`, `/Encrypt`, or no readable `/Type /Pages` `/Count`.
  - `sidepanel.html`: renders `#wrapS1TmsHunt` (class `hidden` by default), `#chkS1TmsHunt` (unchecked by default), `#chkS1TmsHunt1Page` (checked by default), `#chkS1TmsHuntBiodata` (checked by default).
- [ ] **Step 2: Run test to verify RED**
  Run: `cd "/home/asus/Verif CPNS 2026/verdok-copilot/extension" && node --test test_s1_tms_hunt.mjs`
  Expected: FAIL.
- [ ] **Step 3: Implement helpers in `rules_engine.js` and checkboxes/styles in `sidepanel.html` & `sidepanel.css`**
- [ ] **Step 4: Run test to verify GREEN**
  Run: `cd "/home/asus/Verif CPNS 2026/verdok-copilot/extension" && node --test test_s1_tms_hunt.mjs`
  Expected: PASS.

---

### Task 4: S-1 TMS Hunt Orchestrator & Auto-Loop Integration (`sidepanel.js`)

**Files:**
- Modify: `verdok-copilot/extension/sidepanel.js`
- Modify: `verdok-copilot/extension/test_s1_tms_hunt.mjs` (full end-to-end orchestrator + fallback + safety tests)

**Interfaces:**
- Consumes: `POST /pdf-page-count` (Task 1), `EXIT_DETAIL_TO_LIST` (Task 2), `evaluateS1BiodataInstantTms`, `parsePdfPageCountFromBytes`, and UI checkbox IDs (Task 3).
- Produces: Complete S-1 TMS Hunt mode integrated into `autoSltaTick`, `runQuickS1Check(prefetchedData, opts)`, `updateAutoSltaUi`, `getCombinedExcludeLists`, `clearAllClosedSkippedApplicants`, and `chrome.storage.local` persistence (`s1TmsHuntEnabled`, `s1TmsHunt1Page`, `s1TmsHuntBiodata`).

- [ ] **Step 1: Write failing end-to-end tests in `extension/test_s1_tms_hunt.mjs`**
  Tests covering:
  1. **2-page Transkrip MISS → Skip & Auto-Close without touching KTP or Surat Lamaran:** On `/detail`, verifies `EXPAND_KTP_SECTION` is NOT called, Surat Lamaran button is NOT clicked, `/analyze` is NOT called, `POST /pdf-page-count` IS called, `EXIT_DETAIL_TO_LIST` IS called, applicant NIK+noRegister are excluded on list (even when `chkSkipClosedApplicant` is unchecked!), and next applicant is opened automatically.
  2. **1-page Transkrip HIT → Stop loop & run full secondary scan reusing Transkrip blob:** Verifies `EXIT_DETAIL_TO_LIST` is NOT called, `OPEN_AND_FETCH_DOC_BUTTON` for Transkrip is called ONLY ONCE (blob reused!), then KTP + Surat Lamaran + `/analyze` run and loop stops on that applicant.
  3. **Biodata instant TMS HIT (IPK < 2.75 / Usia > 35 / Prodi TMS):** Stops immediately without calling `/pdf-page-count`, runs full `runQuickS1Check`, and does NOT trigger on Kompulir `WARN`.
  4. **Unrestarted server 404 fallback:** When `/pdf-page-count` returns 404, uncompressed 2-page PDF skips via JS parser; compressed `/ObjStm` PDF falls back to `/analyze` (skipping on 2-page, stopping & reusing OCR result on 1-page).
  5. **Fail-safe on Transkrip fetch failure / corrupt PDF:** Never calls `EXIT_DETAIL_TO_LIST`; falls back to normal `runQuickS1Check` so no TMS is silently skipped.
  6. **List exhaustion auto-Refresh in Hunt Mode:** When all cards on current list page have been skipped by the hunter, calls `CLICK_SSCASN_REFRESH_BUTTON` (looping) instead of pausing, while normal mode (hunt OFF) still pauses as before.
  7. **Safety guards:**
     - Manual click on `btnQuickSlta` NEVER calls `EXIT_DETAIL_TO_LIST` even when `#chkS1TmsHunt` is checked.
     - Both sub-checkboxes unchecked → pauses Auto S-1 with clear message, never skips.
     - Turning Auto OFF mid-probe aborts `EXIT_DETAIL_TO_LIST`.
     - Switching to SLTA mode hides `#wrapS1TmsHunt` and never triggers S-1 hunt on SLTA.
     - Persistence of `s1TmsHuntEnabled`, `s1TmsHunt1Page`, `s1TmsHuntBiodata` via `chrome.storage.local`.
- [ ] **Step 2: Run test to verify RED**
  Run: `cd "/home/asus/Verif CPNS 2026/verdok-copilot/extension" && node --test test_s1_tms_hunt.mjs`
  Expected: FAIL.
- [ ] **Step 3: Implement S-1 TMS Hunt orchestrator in `sidepanel.js`**
- [ ] **Step 4: Run new & full test suites (Extension + Python) to verify GREEN**
  Run:
  - `cd "/home/asus/Verif CPNS 2026/verdok-copilot/extension" && node --test *.mjs`
  - `cd "/home/asus/Verif CPNS 2026/verdok-copilot/ocr-server" && env -u PYTHONHOME -u PYTHONPATH .venv/bin/python -m unittest discover -s . -p "test_*.py" -v`
  Expected: 100% PASS, 0 failures.

---

### Task 5: Deep Whole-Change Audit & Fresh Reviewer Pass

- [ ] Dispatch a fresh `research` / reviewer subagent (using `code-reviewer.md`) to audit every modified file against the Spec, Global Constraints, and Review Focus.
- [ ] Triage and fix any Critical or Important findings via TDD (RED→GREEN), re-run the full Python + Extension test suites, and verify zero regressions and live OCR server still untouched.
