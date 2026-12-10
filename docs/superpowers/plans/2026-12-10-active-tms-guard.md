# Unified Active TMS Guard ("Tahan Aku") Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Generalize the SSCASN `/detail` active `"Tahan Aku"` guard from Usia-only to **all genuine `TMS` findings** (`severity === "TMS"` across Biodata, Transkrip/Akreditasi, Surat Lamaran, and Special Docs) so verifiers are warned by a unified sticky banner and stopped by a popup modal whenever trying to toggle an offending card `Valid` or click `SUBMIT VERIFIKASI` / `SIMPAN DRAF` before marking TMS cards `Tidak Valid`.

**Architecture:** `extension/rules_engine.js` exposes a pure `collectActiveTmsGuardItems` extractor mapping strict `TMS` items to document card kinds (`transkrip`, `surat_lamaran`, `akreditasi`, `disabilitas`, `oap`). `extension/sidepanel.js` pushes structured guard context (`SET_PAGE_TMS_GUARD_CONTEXT` with `replace` on full quick-checks and `merge_source` on biodata/single-doc scans, falling back/preserving `SET_PAGE_AGE_GUARD_CONTEXT` compatibility) across SLTA, S-1 (respecting `deferPageMutations`), Tab 1 manual verification, and Tab 2 `fromSscasnDoc` scans. `extension/content.js` merges DOM Usia checks with pushed TMS items into `evaluatePageTmsGuard`, displays one unified `#verdok-age-guard-banner`, intercepts offending card `Valid` toggles and `SUBMIT VERIFIKASI`/`SIMPAN DRAF` with `#verdok-age-guard-modal`, and guards both `setDocumentValid` and `setSuratLamaranValid`.

**Tech Stack:** Chrome Extension MV3 Vanilla JS (`rules_engine.js`, `content.js`, `sidepanel.js`), Node.js `node:test` (`test_*.mjs`).

**Spec:** [docs/superpowers/specs/2026-12-10-active-tms-guard-design.md](../specs/2026-12-10-active-tms-guard-design.md)

## Global Constraints
- Strictly **only genuine `TMS` findings** (`severity === "TMS"` + existing Age Guard DOM/OCR age-conflict check) trigger the guard; **never** trigger for `WARN` findings (e.g. `2f` Beda Penempatan, `3g` missing stamp WARN, `4b` accreditation WARN, `2b`/`3a` blur, `prodiOcrCheck` alone when `prodiCheck` is MS).
- Never trigger for failed downloads or PDF `corrupt: true` (`3b`/`2c`, Bahan Verdok Slide 7).
- Never block turning a toggle **OFF** (`Valid` → `Tidak Valid`), never block toggling a clean card (e.g. `Transkrip` MS while `Surat Lamaran` is `2g` TMS), and never click `SUBMIT`/`SIMPAN` or uncheck switches automatically.
- Respect `deferPageMutations: true` in S-1 Hunt mode (send guard context only when not deferred or inside `commitPageActions()`) and never send SSCASN tab locks from Tab 2 local drag-drop uploads (`!options?.fromSscasnDoc`).
- Preserve 100% backward compatibility with `test_age_guard.mjs`, `GET_PAGE_AGE_GUARD_STATUS`, `SET_PAGE_AGE_GUARD_CONTEXT`, `#verdok-age-guard-banner`, `#verdok-age-guard-modal`, `#verdok-age-btn-hold`, `#verdok-age-btn-override`, and `blockedByAgeGuard: true` on Transkrip age blocks.

## Review Focus
- **Multi-source / sequential scan preservation:** Scanning a single document in Tab 2 (`fromSscasnDoc`) or editing Tab 1 fields (`runVerification`) for the same applicant must use `merge_source` so it updates only its own source (`biodata` or `doc:<kind>`) without erasing active TMS items on other cards, while a full `Mode Cepat` check uses `replace` and an `applicantKey` change clears everything (including bypass keys).
- **Empty `applicantKey` on startup / unread tab:** `runVerification()` called during `init()` with empty `nik`/`no_register` must NOT send a context that wipes or attaches to an already-open applicant on the active tab, and `content.js` must not match an empty `ctxKey` against a non-empty page `applicantKey`.
- **Standalone vs merged `akreditasi` card mapping:** When an `akreditasi` TMS item arrives and the page has no separate `akreditasi` card (typical Formasi Umum), it must map to the `transkrip` card; when a dedicated `akreditasi` card exists, it must target `akreditasi` without blocking `transkrip`.
- **Mixed-card Submit guard:** If `Surat Lamaran` is TMS (`2g`) and left `Valid` while `Transkrip` was manually turned `Tidak Valid` (so `anyInvalid === true`), `SUBMIT VERIFIKASI` MUST still be held because the offending `Surat Lamaran` card is still `Valid`; conversely, once `Surat Lamaran` is `Tidak Valid` (even if `Transkrip` is `Valid`), Submit MUST proceed without popup.
- **SPA navigation & same-applicant re-entry:** Navigating away from `/detail` back to the list (and later reopening even the same applicant) must clear active modal/banner, bypass keys, and stale context so fresh state applies cleanly.

---

### Task 1: Pure TMS Guard Item Extractor (`extension/rules_engine.js`)

**Files:**
- Modify: `extension/rules_engine.js`
- Test: `extension/test_tms_guard.mjs` (create initial rules-engine section)

**Interfaces:**
- Produces on `window.VerdokRulesEngine`:
  - `collectActiveTmsGuardItems({ usiaChecks = [], prodiCheck = null, ipkCheck = null, transkripData = null, lamaranData = null, docData = null, docType = "", source = "" } = {})`
  - Returns: `Array<{ key: string, source: string, cardKind: string, tmsId: string, title: string, detail: string }>`

- [ ] **Step 1: Write failing tests for `collectActiveTmsGuardItems` in `extension/test_tms_guard.mjs`**
  - Test Surat Lamaran `2g` TMS (`Tujuan Surat Salah Instansi: "Mahkamah Agung"`) + `WARN 2f` (`Beda Penempatan`) returns ONLY the `2g` item mapped to `cardKind: "surat_lamaran"`, `source: "doc:surat_lamaran"` (ignores `WARN 2f`).
  - Test Biodata `prodiCheck` (`TMS 3l`), `ipkCheck` (`TMS 3j`), and `usiaChecks` (`TMS 3p`) map to `cardKind: "transkrip"`, `source: "biodata"`, while `WARN` checks (e.g. Kompulir Col E, Usia DOB-mismatch WARN without TMS) return `[]`.
  - Test Transkrip findings (`3d`, `3f`, `3s`, `4a`, `2m`) map to `cardKind: "transkrip"`, `source: "doc:transkrip"`, while `WARN`-only (`3g`, `4b`, `3a`) and `corrupt: true` (`3b`/`2c`) return `[]`.
  - Test single-doc `docData` with `docType: "disabilitas"` (`TMS 6b`), `docType: "transkrip_slta"` (normalizes to `"transkrip"`), `docType: "akreditasi"`, `docType: "oap"`, `docType: "auto"` (`docData.doc_type: "surat_lamaran"`), and `docType: "ktp"` (returns `[]`), plus deduplication within the same source.

- [ ] **Step 2: Run test to verify it fails**
  - Run: `cd extension && node --test test_tms_guard.mjs`
  - Expected: FAIL (`engine.collectActiveTmsGuardItems is not a function`).

- [ ] **Step 3: Implement `collectActiveTmsGuardItems` in `extension/rules_engine.js`**
  - Normalize `docType` (`transkrip_slta` → `transkrip`, `auto` → `docData.doc_type`, ignore `ktp` or unknown).
  - Skip any `docData`/`transkripData`/`lamaranData` where `!d?.ok || d?.corrupt`.
  - Collect only items with `String(f?.severity || "").toUpperCase() === "TMS"` and deduplicate by `${source}|${cardKind}|${tmsId}|${title}`.
  - Export `collectActiveTmsGuardItems` on `window.VerdokRulesEngine`.

- [ ] **Step 4: Run test to verify it passes**
  - Run: `cd extension && node --test test_tms_guard.mjs test_age_guard.mjs`
  - Expected: PASS (0 failures).

- [ ] **Step 5: Commit Task 1**
  ```bash
  git add extension/rules_engine.js extension/test_tms_guard.mjs
  git commit -m "feat(rules): add collectActiveTmsGuardItems for strict TMS guard extraction"
  ```

---

### Task 2: Unified Active TMS Guard in SSCASN Page Script (`extension/content.js`)

**Files:**
- Modify: `extension/content.js:90-108, 1706-2156, 2566-2638, 4997-5029`
- Test: `extension/test_tms_guard.mjs` (append content.js DOM & interaction guard tests)

**Interfaces:**
- Consumes: items of shape `{ key, source, cardKind, tmsId, title, detail }`
- Produces:
  - Message handlers:
    - `SET_PAGE_TMS_GUARD_CONTEXT` (`{ applicantKey, url, mode: "replace"|"merge_source", source, jenjang, hasUsiaTms, hasOcrUsiaWarn, ocrKtpDob, ocrTranskripDob, tmsItems }`) → `{ ok: true, guard }`
    - `GET_PAGE_TMS_GUARD_STATUS` → `{ ok: true, guard, docSummary }`
    - Existing `SET_PAGE_AGE_GUARD_CONTEXT` & `GET_PAGE_AGE_GUARD_STATUS` preserved (and `evaluatePageAgeGuard()` delegates to `evaluatePageTmsGuard()`, keeping all legacy age properties + adding `ageBlocked`, `items`, `affectedKinds`).
  - Per-card helpers: `getDocCardKindFromScope(scope)` supports `"transkrip"`, `"surat_lamaran"`, `"disabilitas"`, `"oap"`, `"akreditasi"`, `"other"`; `getAllDocCardValidSummary()` returns `{ totalCards, transkripValid, anyInvalid, cards, byKind }`.
  - Unified interaction & auto-valid guards: `handleTmsGuardInteraction`, `setDocumentValid` (returns `blockedByTmsGuard: true` + `blockedByAgeGuard: true` when age blocked), and `setSuratLamaranValid` (returns `blockedByTmsGuard: true` when `surat_lamaran` blocked).

- [ ] **Step 1: Write failing tests in `extension/test_tms_guard.mjs` for `content.js`**
  - Test screenshot scenario: `Surat Lamaran` has `2g` TMS (`Tujuan Surat Salah Instansi: "Mahkamah Agung"`) pushed via `SET_PAGE_TMS_GUARD_CONTEXT`, while Usia & Transkrip are MS (`transkripChecked: true`, `lamaranChecked: false`):
    - Sticky banner `#verdok-age-guard-banner` appears mentioning `Surat Lamaran` & `2g`.
    - Clicking `Valid` (`lamaranChecked: false -> true`) on `Surat Lamaran` (checkbox, label, and MDC `mat-slide-toggle` `role="switch"` + sibling label) is HELD and opens `#verdok-age-guard-modal`; clicking `#verdok-age-btn-hold` keeps it unchecked, clicking `#verdok-age-btn-override` allows toggling; turning OFF (`true -> false`) is NEVER blocked.
    - Clicking `SUBMIT VERIFIKASI` when `Surat Lamaran` is `Valid` (even if `Transkrip` was manually turned `Tidak Valid`!) is HELD with `#verdok-age-guard-modal`; once `Surat Lamaran` is `Tidak Valid` (even with `Transkrip` `Valid`), `SUBMIT VERIFIKASI` succeeds (`submitCalls === 1`).
  - Test clean card isolation: when only `Surat Lamaran` is `2g` TMS, clicking `Valid` on `Transkrip` is NOT blocked; when only `Transkrip` is `3d`/`3l`/`3j` TMS, clicking `Valid` on `Surat Lamaran` is NOT blocked.
  - Test `SET_SURAT_LAMARAN_VALID` and `SET_DOC_VALID` refuse when their respective card has active TMS (and `SET_DOC_VALID` still allows when only `Surat Lamaran` is TMS).
  - Test `merge_source` vs `replace`, `akreditasi` standalone card vs fallback to `transkrip`, `disabilitas` (`6b`) card, empty `ctxKey` never matching a non-empty `applicantKey`, applicant switch & leaving `/detail` clearing context/bypass keys, and new TMS addition clearing stale `submit` bypass.

- [ ] **Step 2: Run test to verify it fails**
  - Run: `cd extension && node --test test_tms_guard.mjs`
  - Expected: FAIL (`Unhandled message: SET_PAGE_TMS_GUARD_CONTEXT`).

- [ ] **Step 3: Implement Unified Active TMS Guard in `extension/content.js`**
  - Extend `getDocCardKindFromScope` and `getAllDocCardValidSummary` cleanly (handle button-text precedence before text fallback, expose `cards` and `byKind`, resolve `"akreditasi"` fallback to `"transkrip"` when no standalone `"akreditasi"` card exists).
  - Add `tmsGuardContext` + `mergeTmsGuardContext` + `clearTmsGuardState` (wired on applicant change and on non-`/detail` navigation in `refreshAgeGuardBanner` / `checkDetailCloseNavigation`).
  - Generalize `evaluatePageTmsGuard` (`evaluatePageAgeGuard` wraps/aliases it), `refreshAgeGuardBanner`, `showAgeGuardModal` (card-specific copy for `"toggle"` and multi-card list + scroll-to-first-offending-card for `"submit"`), `handleTmsGuardInteraction`, `setDocumentValid`, `setSuratLamaranValid`, and message listeners.

- [ ] **Step 4: Run tests to verify they pass**
  - Run: `cd extension && node --test test_tms_guard.mjs test_age_guard.mjs test_surat_lamaran_auto_valid.mjs`
  - Expected: PASS (0 failures).

- [ ] **Step 5: Commit Task 2**
  ```bash
  git add extension/content.js extension/test_tms_guard.mjs
  git commit -m "feat(content): generalize active Tahan Aku guard to all genuine TMS cards and submit"
  ```

---

### Task 3: Wire Unified TMS Guard Context in Side Panel (`extension/sidepanel.js`)

**Files:**
- Modify: `extension/sidepanel.js:608-670, 1080-1165, 1780-1910, 2810-3140`
- Test: `extension/test_tms_guard.mjs` (append sidepanel E2E tests across SLTA, S-1, S-1 Hunt deferred mutations, Tab 1 `runVerification`, and Tab 2 `sendFileToOcr`)

**Interfaces:**
- Consumes: `window.VerdokRulesEngine.collectActiveTmsGuardItems` and `content.js` `SET_PAGE_TMS_GUARD_CONTEXT` (with `SET_PAGE_AGE_GUARD_CONTEXT` compatibility)
- Produces:
  - `pushTmsGuardContextToTab(tabId, opts)` (and `pushAgeGuardContextToTab` delegates cleanly while preserving `SET_PAGE_AGE_GUARD_CONTEXT` support)

- [ ] **Step 1: Write failing E2E tests in `extension/test_tms_guard.mjs` for `sidepanel.js`**
  - Test **SLTA `Mode Cepat` (screenshot reproduction)**: Transkrip MS (`Auto-Valid`) + Surat Lamaran TMS `2g` (`Mahkamah Agung`) + `WARN 2f` (`Beda Penempatan`): `sidepanel.js` pushes `SET_PAGE_TMS_GUARD_CONTEXT` (`mode: "replace"`) BEFORE `SET_DOC_VALID` and `SET_SURAT_LAMARAN_VALID`, containing ONLY `2g` on `surat_lamaran` (not `2f` WARN), allowing `SET_DOC_VALID` on Transkrip while guarding `Surat Lamaran`.
  - Test **S-1 `Mode Cepat`**:
    - Normal mode pushes `SET_PAGE_TMS_GUARD_CONTEXT` (`mode: "replace"`) with `prodiCheck` TMS (`3l`), `ipkCheck` TMS (`3j`), `transkripData` TMS (`4a`), and `lamaranData` TMS (`2g`) — while `prodiOcrCheck` TMS alone (when `prodiCheck` is MS) and `WARN` findings do NOT produce guard items.
    - `deferPageMutations: true` (S-1 Hunt skip path) sends ZERO `SET_PAGE_TMS_GUARD_CONTEXT` / `SET_PAGE_AGE_GUARD_CONTEXT` messages until `commitPageActions()` runs.
  - Test **Tab 1 `runVerification`**: skips pushing when `applicantKey` is empty (`init()`), and pushes `mode: "merge_source", source: "biodata"` when an applicant is loaded.
  - Test **Tab 2 `sendFileToOcr`**: when `options.fromSscasnDoc` is set (e.g. `surat_lamaran` `2g`, `disabilitas` `6b`, `transkrip` `3d`), pushes `mode: "merge_source", source: "doc:<kind>"` BEFORE `SET_SURAT_LAMARAN_VALID`; when local file dropped (`!options.fromSscasnDoc`), sends ZERO guard messages to the active tab.

- [ ] **Step 2: Run test to verify it fails**
  - Run: `cd extension && node --test test_tms_guard.mjs`
  - Expected: FAIL (`SET_PAGE_TMS_GUARD_CONTEXT` not sent / `tmsItems` missing).

- [ ] **Step 3: Implement `pushTmsGuardContextToTab` and wire all 4 call sites in `extension/sidepanel.js`**
  - Implement `pushTmsGuardContextToTab(tabId, opts)` using `window.VerdokRulesEngine.collectActiveTmsGuardItems(...)` to build `tmsItems`, skipping push when `applicantKey` is empty during `merge_source` (e.g. `init()`), and routing via `SET_PAGE_TMS_GUARD_CONTEXT` (while keeping `pushAgeGuardContextToTab` delegating and maintaining `SET_PAGE_AGE_GUARD_CONTEXT` compatibility).
  - Wire in `runVerification` (`mode: "merge_source", source: "biodata"`, passing `applicantKey: CURRENT_SSCASN_IDENTITY?.nik || CURRENT_APPLICANT_META?.no_register || ""`, `prodiCheck`, `ipkCheck`, `usiaChecks`).
  - Wire in `runQuickSltaCheck` (`await pushTmsGuardContextToTab(tab.id, { mode: "replace", ... })` with `usiaChecks`, `transkripData`, `lamaranData` BEFORE `SET_DOC_VALID` & `SET_SURAT_LAMARAN_VALID`).
  - Wire in `runQuickS1Check` (`commitTmsGuard` awaited BEFORE `commitTranskripPageActions()` and `commitLamaranPageActions()`, both in normal flow and inside `commitPageActions()` when `deferPageMutations` is true).
  - Wire in `sendFileToOcr` (`if (fromDoc?.mode && options?.tabId && data?.ok && !data?.corrupt)` -> `await pushTmsGuardContextToTab(..., { mode: "merge_source", source: "doc:" + normalizedKind, docData: data, docType: effectiveDocType })` BEFORE `SET_SURAT_LAMARAN_VALID`).

- [ ] **Step 4: Run tests to verify they pass**
  - Run: `cd extension && node --test test_tms_guard.mjs`
  - Expected: PASS (0 failures).

- [ ] **Step 5: Commit Task 3**
  ```bash
  git add extension/sidepanel.js extension/test_tms_guard.mjs
  git commit -m "feat(sidepanel): sync unified TMS guard context across SLTA, S-1, and doc scans"
  ```

---

### Task 4: Full-Stack Extension Integration + Regression Verification

**Files:**
- Test: `extension/test_tms_guard.mjs` (add end-to-end `sidepanel.js` + `content.js` live-wire harness test reproducing screenshot case `2g` & multi-TMS case)

**Interfaces:**
- Verifies complete flow: `sidepanel.js` -> `SET_PAGE_TMS_GUARD_CONTEXT` -> `content.js` DOM banner, toggle blocking, `SUBMIT VERIFIKASI` blocking, and `SELECT_DOC_TMS_REASON` compatibility.

- [ ] **Step 1: Write failing/integration E2E test wiring real `rules_engine.js` + `sidepanel.js` + `content.js` in `extension/test_tms_guard.mjs`**
  - Wire `sidepanel.js` `tabs.sendMessage` directly into `content.js` `msgHandler` on a real SSCASN `/detail` DOM harness.
  - Run `Mode Cepat SLTA` with Transkrip MS + Surat Lamaran `2g` (`Mahkamah Agung`) + `WARN 2f`:
    - Verify `Transkrip` auto-toggles to `Valid` (`trCb.checked === true`).
    - Verify `Surat Lamaran` stays `Tidak Valid` (`slCb.checked === false`) AND its dropdown is auto-selected (`Surat pernyataan tidak sesuai format yang disyaratkan`).
    - Verify sticky banner `#verdok-age-guard-banner` is shown.
    - Verify clicking `Surat Lamaran` `Valid` is HELD by modal `#verdok-age-guard-modal`.
    - Verify clicking `SUBMIT VERIFIKASI` is ALLOWED once `Surat Lamaran` is `Tidak Valid` (even though `Transkrip` is `Valid`!).
    - Verify if `Surat Lamaran` is force-set `Valid` (or bypassed via `override`) and `SUBMIT VERIFIKASI` is clicked (without Submit bypass), `SUBMIT VERIFIKASI` is HELD by modal.
  - Also test **WARN-only applicant** (e.g. `WARN 2f` + `WARN 4b` + `WARN 3g`) and **corrupt PDF (`3b`/`2c`)** produce zero banner and zero modal blocks.

- [ ] **Step 2: Run full extension test suite**
  - Run: `cd extension && node --test test_*.mjs`
  - Expected: ALL test files and cases PASS (0 failures, 0 regressions across all 18 test files).

- [ ] **Step 3: Commit Task 4**
  ```bash
  git add extension/test_tms_guard.mjs
  git commit -m "test(extension): add end-to-end active TMS guard integration tests"
  ```
