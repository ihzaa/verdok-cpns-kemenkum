# Auto SLTA Multi-Tab Standby (5 Tab + Pre-Scan OCR Background) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Menambahkan mode **Standby Multi-Tab (maks 5 tab)** pada Auto SLTA di `verdok-copilot` agar begitu 1 tab membuka halaman `/detail` SLTA tanpa bentrok, ekstensi langsung membuka tab list baru di background (melewati NIK yang sudah terbuka di tab lain) sambil menjalankan pre-scan OCR serial dan menyimpan cache hasil per tab untuk perpindahan instan saat tab ditutup atau diganti.

**Architecture:** `sidepanel.js` mengelola `tabPool` dan `tabResultsCache` dalam `standbyWindowId` dengan maksimal 1 tab aktif *roaming* (`activeRoamTabId`) pada satu waktu, antrean pre-scan OCR serial berprioritas tab aktif (`ocrQueue`), serta pemulihan cache Side Panel instan pada `chrome.tabs.onActivated` dan isi-ulang otomatis pada `chrome.tabs.onRemoved` maupun auto-close pasca-Submit/Close. `readFromActiveTab` dan `runQuickSltaCheck` diparameterisasi dengan `tabId` dan konteks terisolasi agar logika verifikasi/aturan/arsir existing tetap 100% utuh.

**Tech Stack:** Chrome Extension Manifest V3 (`manifest.json`, `sidepanel.html`, `sidepanel.css`, `sidepanel.js`), Node `node:test` + `vm` (`extension/test_auto_slta_multitab.mjs`).

**Spec:** [2026-12-10-auto-slta-multi-tab-standby-design.md](file:///home/asus/Verif%20CPNS%202026/verdok-copilot/docs/superpowers/specs/2026-12-10-auto-slta-multi-tab-standby-design.md)

## Global Constraints
- Hanya berlaku untuk ekstensi `verdok-copilot` pada Mode **Auto SLTA** (`autoMode === "slta"`); tidak mengubah `slta-auto-verif` (Lite) maupun mengaktifkan multi-tab pada Mode S-1 (`autoMode === "s1"`).
- **TIDAK PERNAH** mengubah aturan verifikasi, perhitungan skor, logika auto-centang `Valid`, template TMS, atau arsir stabilo pada `runQuickSltaCheck()`.
- **TIDAK PERNAH** mengklik `SUBMIT VERIFIKASI`, `SIMPAN DRAF`, atau mengubah tombol keputusan akhir SSCASN.
- **TIDAK PERNAH** membuka tab list baru dengan `active: true` (selalu `active: false` di background agar fokus verifikator tidak terganggu).
- Maksimal **1 tab list** yang aktif *roaming* (`activeRoamTabId`) pada satu waktu; target standby dalam `standbyWindowId` rentang `2..5` (default `5`).
- Antrean OCR background berjalan **serial (1 tab per giliran)** ke `http://127.0.0.1:8765` agar 2 fast + 1 precision OpenVINO worker di `ocr-server` tidak jenuh; tab yang sedang aktif diprioritaskan.
- `manifest.json` menambahkan permission `"tabs"` bersama `"sidePanel"`, `"activeTab"`, `"scripting"`, `"storage"`.

## Review Focus
1. **Tab 2 mengklik NIK yang sedang terbuka di Tab 1:** Jika NIK A masih tampil di daftar SSCASN saat Tab 2 masuk `/list`, `getCombinedExcludeLists()` wajib menyertakan semua `nik`/`noRegister` yang berada di `tabPool` (selain `activeRoamTabId`) sehingga Tab 2 langsung melompati NIK A. → *Diuji di Task 4.*
2. **Tab ditutup pengguna (`Ctrl+W`) di tengah proses OCR atau `sendTabMessageSafe`:** Penutupan tab mid-flight tidak boleh melempar error ke UI atau memanggil `stopAutoSlta()`; entri harus dibersihkan dari `tabPool`, `ocrQueue`, dan `tabResultsCache`, lalu memicu tab pengganti jika kuota `< maxStandbyTabs`. → *Diuji di Task 3 & Task 5.*
3. **Tab `/detail` kembali ke `/list` melalui tombol `Close` SSCASN vs `Submit`:** Auto-close (`chrome.tabs.remove`) wajib meng-commit `pendingDetailCloseByTab.get(tabId)` ke `closedSkippedApplicants` lebih dulu agar pelamar yang di-Close tidak dibuka ulang, dan wajib dibatalkan bila `tabPool.size <= 1` (penjaga tab tunggal). → *Diuji di Task 5.*
4. **Pre-scan OCR background menimpa tampilan Side Panel tab aktif:** Saat `runQuickSltaCheck` berjalan untuk tab background (`tabId !== currentActiveTabId`), `#sltaQuickResults`, `#pageStatus`, input biodata, dan `CURRENT_SSCASN_IDENTITY` tab aktif tidak boleh berubah sampai pengguna berpindah ke tab tersebut. → *Diuji di Task 2.*
5. **Dua tab list roaming bersamaan atau banjir worker OCR:** Hanya `activeRoamTabId` yang boleh mengirim `autoClaim`/`armFastRoam` dan memproses `SSCASN_FAST_CLAIMED`/`SSCASN_FAST_ROAMED`; background OCR wajib memproses tepat 1 tab per waktu dengan promosi prioritas saat `tabs.onActivated`. → *Diuji di Task 3 & Task 4.*

---

### Task 1: Manifest `"tabs"` Permission & Multi-Tab Standby UI Controls

**Files:**
- Modify: `verdok-copilot/extension/manifest.json:6-11`
- Modify: `verdok-copilot/extension/sidepanel.html:99-106`
- Modify: `verdok-copilot/extension/sidepanel.css:480-516`
- Modify: `verdok-copilot/extension/sidepanel.js:3214-3259, 4475-4542, 5433-5522, 5588-5602`
- Create: `verdok-copilot/extension/test_auto_slta_multitab.mjs`

**Interfaces:**
- Consumes: `autoMode`, `updateAutoSltaUi()`, `chrome.storage.local` initialization in `verdok-copilot/extension/sidepanel.js`.
- Produces:
  - State variables inside `init()`: `autoSltaMultiTabEnabled` (boolean, default `false`), `autoSltaStandbyTarget` (integer clamped `2..5`, default `5`).
  - Helpers inside `init()`: `isMultiTabSltaActive() -> boolean`, `clampStandbyTabCount(val) -> number`.
  - DOM elements: `#wrapSltaMultiTab`, `#chkAutoSltaMultiTab`, `#inAutoSltaStandbyCount`, `#sltaMultiTabBadge`.

- [ ] **Step 1: Create `verdok-copilot/extension/test_auto_slta_multitab.mjs` with harness & failing Task 1 tests**

Membuat test file ESM menggunakan `node:test` + `vm` (pola `test_auto_notif_sound.mjs`, dengan `StubEl` mendukung `innerHTML` reset children, `replaceChildren`, `options`, serta mock `chrome.tabs` dengan `create`, `query`, `remove`, `sendMessage`, `onActivated`, `onRemoved`) dan tambahkan 2 tes awal:
1. `manifest.json declares tabs permission and sidepanel.html exposes Multi-Tab SLTA controls (default OFF, count 5)` — asserts `manifest.permissions.includes("tabs")`, `#chkAutoSltaMultiTab` exists (unchecked by default), `#inAutoSltaStandbyCount` has options `2..5` with `"5"`, and `#wrapSltaMultiTab` is hidden when switching to `btnModeS1`.
2. `Multi-Tab Standby toggle and count persist to chrome.storage.local and clamp 2..5` — toggles `#chkAutoSltaMultiTab` + `#inAutoSltaStandbyCount`, verifies `chrome.storage.local` receives `{ autoSltaMultiTab: true, autoSltaStandbyCount: 4 }`, and reloads harness from storage verifying restored UI state.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test "verdok-copilot/extension/test_auto_slta_multitab.mjs"`
Expected: FAIL (`manifest.json` missing `"tabs"`, `#chkAutoSltaMultiTab` not found).

- [ ] **Step 3: Update `manifest.json`, `sidepanel.html`, `sidepanel.css`, and `sidepanel.js` UI/storage bindings**

- `manifest.json`: add `"tabs"` to `"permissions"`.
- `sidepanel.html` inside `#autoSltaCard` (right after `.notif-sound-row` at line 105): add `#wrapSltaMultiTab` (`.slta-multitab-row`) containing checkbox `#chkAutoSltaMultiTab` ("⚡ <b>Standby Multi-Tab</b>"), `<select id="inAutoSltaStandbyCount">` (`2`, `3`, `4`, `5` selected), and `<span id="sltaMultiTabBadge" class="hidden">`.
- `sidepanel.css`: add compact `.slta-multitab-row` styling matching `.notif-sound-row` / `.skip-closed-row`.
- `sidepanel.js`:
  - Declare `autoSltaMultiTabEnabled = false`, `autoSltaStandbyTarget = 5`, `clampStandbyTabCount(v)` (clamped `2..5`, default `5`), `isMultiTabSltaActive()` (`autoMode === "slta" && autoSltaMultiTabEnabled`).
  - Update `updateAutoSltaUi()` to toggle `.hidden` on `#wrapSltaMultiTab` (`autoMode !== "slta"`) and render `#sltaMultiTabBadge`.
  - Load/save `autoSltaMultiTab` and `autoSltaStandbyCount` in `chrome.storage.local.get` + `change` listeners.

- [ ] **Step 4: Run test to verify Task 1 passes**

Run: `node --test "verdok-copilot/extension/test_auto_slta_multitab.mjs"`
Expected: PASS (2/2 tests).

- [ ] **Step 5: Commit**

```bash
git -C "verdok-copilot" add extension/manifest.json extension/sidepanel.html extension/sidepanel.css extension/sidepanel.js extension/test_auto_slta_multitab.mjs
git -C "verdok-copilot" commit -m "feat(slta-multitab): add tabs permission and standby multi-tab UI controls"
```

---

### Task 2: Tab-Scoped `readFromActiveTab` / `runQuickSltaCheck` & Per-Tab Result Cache (`tabResultsCache`)

**Files:**
- Modify: `verdok-copilot/extension/sidepanel.js:726-782, 902-1095, 1649-2320`
- Modify: `verdok-copilot/extension/test_auto_slta_multitab.mjs`

**Interfaces:**
- Consumes: `tabId` targets from chrome tabs / Task 3 / Task 4.
- Produces:
  - `readFromActiveTab(prefetchedData = null, opts = {})` supporting `opts.tabId` & `opts.targetCtx` (when `opts.targetCtx` is provided, writes identity/meta/docs/verif nodes to `opts.targetCtx` instead of mutating live active-tab Side Panel DOM/globals unless `opts.syncActivePanel` is true).
  - `runQuickSltaCheck(prefetchedData = null, opts = {})` supporting `opts = { tabId: number|null, background: boolean, onProgress: (text: string) => void }`: uses `opts.tabId` for all `chrome.tabs.sendMessage` / `pushTmsGuardContextToTab` / `applyVisualHighlightsAsync`, renders cards to a detached container when `background: true`, stores `TabScanCacheEntry` in `tabResultsCache` (`Map<number, TabScanCacheEntry>`), and returns `{ ok, ..., applicantKey, cacheEntry }`.
  - `tabResultsCache` (`Map<number, TabScanCacheEntry>`): `{ tabId, stage, applicantKey, nik, noRegister, pageStatusText, formSnapshot, detectedDocs, quickResultNodes, verifResultNodes, checklistNodes, summary, errorText, updatedAt }`.
  - `hydrateSidePanelFromTabCache(tabId)` -> `boolean` (restores DOM nodes via `replaceChildNodes` preserving click listeners, form values, `CURRENT_SSCASN_IDENTITY`, `CURRENT_APPLICANT_META`, `DETECTED_PAGE_DOCS`, `renderDetectedPageDocs()`, `#pageStatus`; returns `false` if not ready).
  - `resetActiveSidePanelResults(statusText)` (clears `#sltaQuickResults`, `#verifResults`, `#formasiChecklist`, `#pageDocsSection` when switching to a `/list` or unscanned tab).

- [ ] **Step 1: Add failing tests for Task 2 in `test_auto_slta_multitab.mjs`**

Tambahkan 2 tes:
1. `runQuickSltaCheck({ tabId, background: true }) scans background tab without mutating active tab UI or globals` — active tab A has NIK `1111...` displayed in `#sltaQuickResults` and `#inTglKtp`; run `runQuickSltaCheck(null, { tabId: tabB, background: true })` (mocking `EXTRACT_SSCASN_DATA`, `EXPAND_KTP_SECTION`, `OPEN_AND_FETCH_DOC_BUTTON`, `FETCH_DOC_BLOB`, `SET_DOC_VALID`, `APPLY_DOC_HIGHLIGHTS`, and OCR responses for NIK `2222...`); assert:
   - All SSCASN messages (`EXPAND_KTP_SECTION`, `OPEN_AND_FETCH_DOC_BUTTON`, `SET_DOC_VALID`, `APPLY_DOC_HIGHLIGHTS`) were sent to `tabB` (not `tabA`).
   - Tab A's `#sltaQuickResults`, `#inTglKtp`, and `CURRENT_SSCASN_IDENTITY` remain 100% untouched.
   - `tabResultsCache` contains `tabB` with `stage: "ready"` and NIK `2222...`.
2. `hydrateSidePanelFromTabCache(tabId) restores cached cards, form fields, detected docs, and interactive listeners` — calls `hydrateSidePanelFromTabCache(tabB)` (or simulates tab switch helper), asserts `#sltaQuickResults` shows Tab B's verdict & cards, `#inTglKtp` updates to Tab B's DOB, `#pageDocsList` shows Tab B's docs, and clicking a cached TMS copy/fill button inside the restored card still fires properly.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test "verdok-copilot/extension/test_auto_slta_multitab.mjs"`
Expected: FAIL (`runQuickSltaCheck` reads `active: true` tab and writes directly to `$("sltaQuickResults")`).

- [ ] **Step 3: Implement tab-scoped context isolation, `tabResultsCache`, `hydrateSidePanelFromTabCache`, and `resetActiveSidePanelResults` in `sidepanel.js`**

- Add `replaceChildNodes(el, nodes)` helper (clears `el.innerHTML = ""` and `el.children.length = 0` safely if `replaceChildren` is missing in test stubs, or calls `el.replaceChildren(...nodes)`).
- Parameterize `runVerification(opts = {})` to support optional `opts.targetCtx` (reads form fields from `opts.targetCtx.formSnapshot` and writes `#verifResults`/`#formasiChecklist` nodes into `opts.targetCtx.verifResultNodes` & `opts.targetCtx.checklistNodes` instead of live DOM when `opts.targetCtx` is set).
- Parameterize `readFromActiveTab(prefetchedData = null, opts = {})`:
  - Resolve `targetTabId = opts.tabId || null` (only query `{ active: true, currentWindow: true }` when `!targetTabId`).
  - When `opts.targetCtx` is passed (isolated/background mode), populate `opts.targetCtx.identity`, `opts.targetCtx.meta`, `opts.targetCtx.formSnapshot`, `opts.targetCtx.detectedDocs`, `opts.targetCtx.pageStatusText` and invoke `runVerification({ skipGuardSync: Boolean(opts?.skipGuardSync), tabId: targetTabId, targetCtx: opts.targetCtx })` without touching live DOM inputs or module globals.
- Parameterize `runQuickSltaCheck(prefetchedData = null, opts = {})`:
  - When `opts?.background` (or explicit `opts?.tabId`), create an isolated `tabCtx` and an offscreen container (`document.createElement("div")`), pass `tabId` to every `sendTabMessageSafe` / `chrome.tabs.sendMessage` / `pushTmsGuardContextToTab` / `applyVisualHighlightsAsync`, keep all existing OCR/rules/Auto-Valid/TMS/highlight logic untouched, save `{ tabId, stage: "ready", ..., quickResultNodes: Array.from(out.children), verifResultNodes, checklistNodes, formSnapshot, detectedDocs, identity, meta, pageStatusText, summary }` into `tabResultsCache`, and if `tabId === currentActiveTabId` call `hydrateSidePanelFromTabCache(tabId)`.
  - Ensure interactive listeners on cards created via `renderFindingCard` are preserved by moving the actual DOM elements via `replaceChildNodes` (do NOT serialize/deserialize `innerHTML`).
  - When called normally (`!opts?.tabId && !opts?.background`), behavior remains 100% identical (and also caches the active tab's result in `tabResultsCache`).

- [ ] **Step 4: Run test to verify Task 2 passes**

Run: `node --test "verdok-copilot/extension/test_auto_slta_multitab.mjs"`
Expected: PASS (4/4 tests).

- [ ] **Step 5: Commit**

```bash
git -C "verdok-copilot" add extension/sidepanel.js extension/test_auto_slta_multitab.mjs
git -C "verdok-copilot" commit -m "feat(slta-multitab): isolate per-tab quick check execution and result cache"
```

---

### Task 3: Serial Background OCR Queue with Active-Tab Priority & Closed-Tab Safety

**Files:**
- Modify: `verdok-copilot/extension/sidepanel.js` (inside `init()`, right before/around `startAutoSlta`)
- Modify: `verdok-copilot/extension/test_auto_slta_multitab.mjs`

**Interfaces:**
- Consumes: `runQuickSltaCheck(prefetchedData, { tabId, background, onProgress })`, `hydrateSidePanelFromTabCache(tabId)`, `tabPool`, `tabResultsCache`.
- Produces:
  - `ocrQueue` (`number[]`), `ocrRunningTabId` (`number|null`), `ocrQueueRunning` (`boolean`).
  - `enqueueSltaOcrTab(tabId, { prioritize = false, pageData = null } = {})`
  - `promoteTabInOcrQueue(tabId)`
  - `removeTabFromOcrQueue(tabId)`
  - `clearSltaOcrQueue()`
  - `processNextOcrQueueItem()` (async serial loop: at most 1 tab running OCR at a time; skips closed/untracked tabs; catches closed-tab errors without pausing `autoSltaEnabled`).

- [ ] **Step 1: Add failing tests for Task 3 in `test_auto_slta_multitab.mjs`**

Tambahkan 3 tes:
1. `enqueueSltaOcrTab processes background tabs serially (max 1 tab OCR running at a time)` — enqueue 3 tabs `[101, 102, 103]` using deferred OCR fetch promises; assert `101` starts first while `102` and `103` remain queued (`maxConcurrentTabs === 1`), then `102`, then `103`.
2. `promoteTabInOcrQueue moves newly activated tab ahead of queued background tabs` — while `101` is running and `[102, 103]` are queued, call `promoteTabInOcrQueue(103)` (simulating user switching to tab `103`); assert `103` runs immediately after `101` finishes, before `102`, and hydrates active Side Panel upon completion.
3. `Closing a tab mid-OCR or while queued removes it cleanly without calling stopAutoSlta` — enqueue `[101, 102]`, close `101` while its OCR promise is still pending (`removeTabFromOcrQueue(101)` + remove from `tabPool`); resolve/reject `101`'s mock call; assert `autoSltaEnabled` remains `true`, `tabResultsCache` does not store stale `101` result, and `102` proceeds cleanly.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test "verdok-copilot/extension/test_auto_slta_multitab.mjs"`
Expected: FAIL (`enqueueSltaOcrTab` not defined / OCR runs unordered).

- [ ] **Step 3: Implement serial OCR queue in `sidepanel.js`**

- Add `ocrQueue`, `ocrRunningTabId`, `ocrPendingPageData` (`Map<tabId, pageData>`).
- `enqueueSltaOcrTab(tabId, { prioritize = false, pageData = null } = {})`:
  - Ignore if `ocrRunningTabId === tabId` or `tabResultsCache.get(tabId)?.stage === "ready"`.
  - Store `pageData` if provided; deduplicate in `ocrQueue`; push to front if `prioritize` else back.
  - Set `tabPool` entry stage to `"ocr_queued"` (if present) and trigger `void processNextOcrQueueItem()`.
- `promoteTabInOcrQueue(tabId)`: move `tabId` to index `0` if in `ocrQueue`, and update live loader if `ocrRunningTabId === tabId`.
- `processNextOcrQueueItem()`:
  - Loop while `ocrQueue.length > 0 && !ocrRunningTabId`:
    - Pop `nextTabId = ocrQueue.shift()`; verify tab still exists in `tabPool` (or is `currentActiveTabId` during single-tab); if removed, continue.
    - Set `ocrRunningTabId = nextTabId`, update pool stage to `"ocr_running"`, update `#sltaMultiTabBadge` / status.
    - Call `await runQuickSltaCheck(pageData, { tabId: nextTabId, background: nextTabId !== currentActiveTabId, onProgress })`.
    - Inside `finally` / after await: check if `nextTabId` was removed while OCR was in flight; if removed, discard cache entry & skip UI updates; if OCR failed due to server offline (`!summary?.ok && /offline/i`), pause gracefully via `stopAutoSlta`; otherwise if `nextTabId === currentActiveTabId`, hydrate Side Panel.
    - Clear `ocrRunningTabId = null` and loop to next item.

- [ ] **Step 4: Run test to verify Task 3 passes**

Run: `node --test "verdok-copilot/extension/test_auto_slta_multitab.mjs"`
Expected: PASS (7/7 tests).

- [ ] **Step 5: Commit**

```bash
git -C "verdok-copilot" add extension/sidepanel.js extension/test_auto_slta_multitab.mjs
git -C "verdok-copilot" commit -m "feat(slta-multitab): add serial background OCR queue with active-tab priority"
```

---

### Task 4: Multi-Tab Pool Orchestrator (`tabPool`, Single `activeRoamTabId`, Cross-Tab NIK Exclusion, Background Tab Spawn)

**Files:**
- Modify: `verdok-copilot/extension/sidepanel.js:4043-4085, 4544-5313, 5403-5431`
- Modify: `verdok-copilot/extension/test_auto_slta_multitab.mjs`

**Interfaces:**
- Consumes: `isMultiTabSltaActive()`, `autoSltaStandbyTarget`, `enqueueSltaOcrTab()`, `clearSltaOcrQueue()`, `tabResultsCache`.
- Produces:
  - `standbyWindowId` (`number|null`), `standbyListUrl` (`string`), `tabPool` (`Map<number, TabPoolEntry>`), `activeRoamTabId` (`number|null`), `pendingDetailCloseByTab` (`Map<number, PendingCloseEntry>`).
  - `deriveListUrlFromDetail(url: string) -> string`
  - `getPoolExcludedApplicants(roamingTabId: number|null) -> { excludeNiks: string[], excludeRegs: string[] }` merged into `getCombinedExcludeLists(roamingTabId)`.
  - `spawnNextStandbyListTab() -> Promise<number|null>` (creates `chrome.tabs.create({ url: standbyListUrl, active: false, windowId: standbyWindowId })` only when `autoSltaEnabled && isMultiTabSltaActive() && tabPool.size < autoSltaStandbyTarget && activeRoamTabId === null`).

- [ ] **Step 1: Add failing tests for Task 4 in `test_auto_slta_multitab.mjs`**

Tambahkan 4 tes:
1. `Opening detail #1 on active tab immediately spawns background tab #2 (active: false) and stops spawning at maxStandbyTabs = 5` — start Auto SLTA with Multi-Tab ON on Tab 1 (`/list`); Tab 1 claims NIK A and transitions to `/detail` (`detailReady: true, isSltaDetail: true`); assert:
   - `chrome.tabs.create` is called once with `{ url: listUrl, active: false, windowId }`.
   - Tab 2 becomes `activeRoamTabId` while Tab 1 enters `ocrQueue`.
   - Repeating through Tab 2..5 stops spawning once `tabPool.size === 5` (`tabs.create` total calls = 4).
2. `Cross-tab NIK exclusion prevents Tab 2 from clicking NIK A even if NIK A remains visible on SSCASN list` — while Tab 1 holds NIK `3201010000000001` (`noRegister: "990001"`), inspect `GET_SSCASN_PAGE_STATE` and `CLICK_TOP_SLTA_VERIFIKASI` payloads sent to Tab 2; assert `excludeNiks` includes `"3201010000000001"` and `excludeRegs` includes `"990001"`.
3. `Only 1 tab roams at a time and stale fast-claim/roam messages from non-roaming tabs are ignored` — simulate `SSCASN_FAST_ROAMED` from Tab 1 while Tab 2 is `activeRoamTabId`; assert Tab 1's event is ignored and does not mutate Tab 2's roam state.
4. `stopAutoSlta stops roaming and clears unstarted ocrQueue while preserving tabResultsCache` — stop Auto SLTA when 3 tabs are ready in `tabResultsCache` and 1 is queued; assert `autoSltaEnabled === false`, `activeRoamTabId === null`, `ocrQueue.length === 0`, and `tabResultsCache.size === 3`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test "verdok-copilot/extension/test_auto_slta_multitab.mjs"`
Expected: FAIL (`chrome.tabs.create` never called, `excludeNiks` lacks Tab 1's NIK).

- [ ] **Step 3: Implement `tabPool` orchestrator, cross-tab NIK exclusion, tab-scoped runtime messages, and background tab spawning in `sidepanel.js`**

- Add `deriveListUrlFromDetail(url)` (strips `/detail...` back to `/portal/verification/verifikator/<id>`).
- Update `getCombinedExcludeLists(forTabId = null)` so when `isMultiTabSltaActive()`, it merges every `entry.nik` and `entry.noRegister` in `tabPool` where `entry.tabId !== forTabId` into `{ excludeNiks, excludeRegs }`.
- Update `chrome.runtime.onMessage.addListener((msg, sender) => ...)`:
  - For `SSCASN_DETAIL_CLOSE_CLICKED` / `SSCASN_DETAIL_CLOSE_CLEARED`: store/clear per `sender?.tab?.id` in `pendingDetailCloseByTab` (plus `pendingClosedApplicant` for single-tab fallback).
  - For `SSCASN_FAST_CLAIMED` / `SSCASN_FAST_ROAMED`: if `isMultiTabSltaActive()` and `sender?.tab?.id !== activeRoamTabId`, ignore.
- Update `startAutoSlta()`:
  - When `isMultiTabSltaActive()`: asynchronously anchor `standbyWindowId` & `currentActiveTabId` from current active tab; clear `tabPool` / `tabResultsCache` / `pendingDetailCloseByTab`; register active tab in `tabPool` (if `/list`, save `standbyListUrl = tab.url` and set `activeRoamTabId = tab.id`; if `/detail`, derive `standbyListUrl` and let `autoSltaTick` handle it).
- Update `stopAutoSlta(reasonText)`:
  - Clear `activeRoamTabId`, stop `STOP_FAST_CLAIM` on all `tabPool` tabs, call `clearSltaOcrQueue()`, **keep `tabResultsCache`** intact so ready standby tabs remain inspectable.
- Update `autoSltaTick()`:
  - Keep existing single-tab branch 100% untouched when `!isMultiTabSltaActive()`.
  - In multi-tab branch:
    - Target `roamTabId = activeRoamTabId`: if `roamTabId !== null`, poll `roamTabId` with `GET_SSCASN_PAGE_STATE` (`excludeNiks` / `excludeRegs` from `getCombinedExcludeLists(roamTabId)`).
    - If `st.pageType === "list"`: run the existing list filter/claim/roam/error-refresh logic targeted at `roamTabId` (note: if `!ensureOcrOnlineFast()`, call `stopAutoSlta`).
    - If `st.pageType === "detail" && st.detailReady`:
      - If `!st.isSltaDetail`: `stopAutoSlta("Auto SLTA dijeda: halaman detail ini bukan SLTA Pengadministrasi Perkantoran Umum.")`.
      - If `st.isSltaDetail`: record `{ role: "detail", stage: "ocr_queued", nik, noRegister, applicantKey }` in `tabPool`, play `"found"` sound once (`triggerAutoNotifSound`), enqueue `enqueueSltaOcrTab(roamTabId, { prioritize: roamTabId === currentActiveTabId, pageData: st.pageData || null })`, clear `activeRoamTabId = null`, reset transient list roam counters (`resetTransientListRoamState()`), and call `await spawnNextStandbyListTab()`.
    - When `activeRoamTabId === null` and `tabPool.size < autoSltaStandbyTarget`: call `await spawnNextStandbyListTab()`.

- [ ] **Step 4: Run test to verify Task 4 passes**

Run: `node --test "verdok-copilot/extension/test_auto_slta_multitab.mjs"`
Expected: PASS (11/11 tests).

- [ ] **Step 5: Commit**

```bash
git -C "verdok-copilot" add extension/sidepanel.js extension/test_auto_slta_multitab.mjs
git -C "verdok-copilot" commit -m "feat(slta-multitab): orchestrate 5-tab standby pool with cross-tab NIK exclusion"
```

---

### Task 5: Tab Lifecycle Listeners (`onActivated`, `onRemoved`, `detail -> list` Auto-Close) & Full Regression Suite

**Files:**
- Modify: `verdok-copilot/extension/sidepanel.js` (register `chrome.tabs.onActivated`, `chrome.tabs.onRemoved`, plus `detail -> list` reconciliation in `autoSltaTick`)
- Modify: `verdok-copilot/extension/test_auto_slta_multitab.mjs`

**Interfaces:**
- Consumes: `tabPool`, `tabResultsCache`, `pendingDetailCloseByTab`, `hydrateSidePanelFromTabCache`, `resetActiveSidePanelResults`, `promoteTabInOcrQueue`, `removeTabFromOcrQueue`, `spawnNextStandbyListTab`, `commitClosedApplicant`.
- Produces:
  - `handleMultiTabActivated(activeInfo)` wired to `chrome.tabs.onActivated`.
  - `handleMultiTabRemoved(tabId)` wired to `chrome.tabs.onRemoved`.
  - `reconcileDetailTabsReturnedToList()` executed during `autoSltaTick` (and `tabs.onUpdated` when URL leaves `/detail` in `standbyWindowId`) so any `role === "detail"` tab that returned to `/list` commits `pendingDetailClose` and auto-closes (`chrome.tabs.remove`) when `tabPool.size > 1`.

- [ ] **Step 1: Add failing tests for Task 5 in `test_auto_slta_multitab.mjs`**

Tambahkan 4 tes:
1. `Closing Tab 1 (tabs.onRemoved) activates Tab 2 with instant cached Side Panel results and spawns replacement Tab 6` — 5 tabs ready (`tabPool.size === 5`), close Tab 1 and fire `onActivated(Tab 2)`; assert Side Panel immediately restores Tab 2's cached cards/biodata, `tabPool` drops Tab 1, and `chrome.tabs.create` opens replacement background list tab bringing `tabPool.size` back to 5.
2. `Tab returning from /detail to /list after Submit auto-closes when tabPool.size > 1` — Tab 1 (`role: "detail"`, `tabPool.size === 5`) reports `pageType: "list"` (no pending Close); assert `chrome.tabs.remove(tab1)` is called, Tab 1 is removed from `tabPool`/`tabResultsCache`, and replacement tab spawns.
3. `Tab returning from /detail to /list after SSCASN Close button commits NIK to closedSkippedApplicants BEFORE chrome.tabs.remove` — Tab 1 receives `SSCASN_DETAIL_CLOSE_CLICKED` for NIK `3201019999990001` then returns to `/list`; assert `3201019999990001` is added to `closedSkippedApplicants` (`excludeNiks` for subsequent roaming) AND `chrome.tabs.remove(tab1)` is called.
4. `Sole tab guard: detail tab returning to /list when tabPool.size === 1 is NOT closed and resumes roaming` — only 1 tab in `tabPool`, returns to `/list`; assert `chrome.tabs.remove` is NOT called and Tab 1 becomes `activeRoamTabId` again.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test "verdok-copilot/extension/test_auto_slta_multitab.mjs"`
Expected: FAIL (`onActivated` does not restore cache; `detail -> list` does not auto-close; `onRemoved` does not respawn).

- [ ] **Step 3: Implement `onActivated`, `onRemoved`, `onUpdated`, and `detail -> list` auto-close reconciliation in `sidepanel.js`**

- `handleMultiTabActivated({ tabId, windowId })`:
  - Ignore if `standbyWindowId !== null && windowId !== standbyWindowId`.
  - Update `currentActiveTabId = tabId`.
  - If `tabResultsCache.get(tabId)?.stage === "ready"`: call `hydrateSidePanelFromTabCache(tabId)` and hide `#sltaLoader`.
  - Else if `tabPool.get(tabId)?.stage === "ocr_queued"` or `"ocr_running"`: call `promoteTabInOcrQueue(tabId)` and show `#sltaLoader` ("⏳ Pre-scan OCR Tab ini sedang berjalan...").
  - Else if `tabPool.get(tabId)?.role === "list"`: call `resetActiveSidePanelResults("Tab ini sedang mencari pelamar SLTA berikutnya di daftar...")`.
- `handleMultiTabRemoved(tabId)`:
  - Clean up `tabPool.delete(tabId)`, `tabResultsCache.delete(tabId)`, `pendingDetailCloseByTab.delete(tabId)`, `removeTabFromOcrQueue(tabId)`.
  - If `activeRoamTabId === tabId`, set `activeRoamTabId = null`.
  - Refresh multi-tab badge; if `autoSltaEnabled && isMultiTabSltaActive() && activeRoamTabId === null && tabPool.size < autoSltaStandbyTarget`, call `void spawnNextStandbyListTab()`.
- `reconcileDetailTabsReturnedToList()`:
  - Check `role === "detail"` entries in `tabPool` (triggered on `chrome.tabs.onUpdated` when `changeInfo.url` is a list URL and/or on `autoSltaTick` polling detail tabs' URL/state lightly):
  - When a `role === "detail"` tab is now at `/list`:
    1. Read `pendingClose = st?.pendingDetailClose || pendingDetailCloseByTab.get(tabId)`. If present, call `commitClosedApplicant(pendingClose)`, clear `pendingDetailCloseByTab.delete(tabId)` and `CLEAR_PENDING_DETAIL_CLOSE` on `tabId`.
    2. Clear `tabResultsCache.delete(tabId)`.
    3. If `tabPool.size > 1`: delete from `tabPool`, `removeTabFromOcrQueue(tabId)`, and call `chrome.tabs.remove(tabId)` (handling promise rejection gracefully if user already closed it).
    4. Else (`tabPool.size <= 1`): reset entry to `{ tabId, role: "list", stage: "roaming", nik: "", noRegister: "", applicantKey: "" }` and set `activeRoamTabId = tabId`.
- Wire `chrome.tabs?.onActivated?.addListener`, `chrome.tabs?.onRemoved?.addListener`, and `chrome.tabs?.onUpdated?.addListener` safely with `?.` guards so existing tests without `chrome.tabs.onActivated` still boot cleanly!

- [ ] **Step 4: Run new tests and ALL existing extension tests**

Run:
```bash
node --test "verdok-copilot/extension/test_auto_slta_multitab.mjs"
node --test "verdok-copilot/extension"/test_*.mjs
```
Expected: ALL tests pass with 0 failures!

- [ ] **Step 5: Commit**

```bash
git -C "verdok-copilot" add extension/sidepanel.js extension/test_auto_slta_multitab.mjs
git -C "verdok-copilot" commit -m "feat(slta-multitab): add tab lifecycle handlers, auto-close on return to list, and regression tests"
```

---

## Self-Review Check
- **Spec coverage:**
  - UI controls (`#chkAutoSltaMultiTab`, `#inAutoSltaStandbyCount` 2..5 default 5, hidden in S-1): Task 1.
  - `"tabs"` permission in `manifest.json`: Task 1.
  - Per-tab `runQuickSltaCheck` / `readFromActiveTab` isolation without altering verification/rules/highlights + `tabResultsCache` with DOM listener preservation: Task 2.
  - Serial background OCR queue with active-tab priority & mid-OCR close safety: Task 3.
  - Window-scoped `tabPool`, single `activeRoamTabId`, background `active: false` tab creation up to 5, cross-tab NIK/No. Register exclusion, `stopAutoSlta` preserving ready cache: Task 4.
  - `onActivated` instant cache hydration, `onRemoved` auto-refill, `detail -> list` auto-close after `pendingDetailClose` commit with `tabPool.size > 1` guard: Task 5.
- **Step scan:** Every step specifies exact files, function names, inputs/outputs, and verifiable assertions/commands without writing out full implementation transcripts.
- **Type consistency:** `tabPool`, `tabResultsCache`, `activeRoamTabId`, `standbyWindowId`, `standbyListUrl`, `pendingDetailCloseByTab`, `isMultiTabSltaActive()`, `enqueueSltaOcrTab()`, `promoteTabInOcrQueue()`, `removeTabFromOcrQueue()`, `hydrateSidePanelFromTabCache()`, and `spawnNextStandbyListTab()` match consistently across all 5 tasks.
- **Review Focus coverage:** All 5 failure modes are explicitly pinned to tests in Tasks 2, 3, 4, and 5.
