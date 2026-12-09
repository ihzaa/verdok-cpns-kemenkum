# Percepatan Refresh & Klaim Kartu SSCASN Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Memangkas waktu refresh daftar pelamar dan perebutan kartu `VERIFIKASI` di Auto SLTA / Auto S-1 dari hitungan detik menjadi respons instan (<5 ms saat kartu muncul di DOM, ~80 ms loop polling, refresh in-page tanpa bolak-balik reload).

**Architecture:** `content.js` mengambil alih pengamatan DOM list melalui `MutationObserver` untuk mendeteksi selesainya proses Refresh (`refreshPending` / `refreshSettled`) sekaligus langsung mengklik kartu eligible yang muncul (`tryFastClaimOnList`) serta mendukung klaim 1-roundtrip di dalam `GET_SSCASN_PAGE_STATE`. `sidepanel.js` menurunkan interval polling ke `80 ms`, memprioritaskan tombol Refresh in-page (reload halaman penuh hanya sebagai fallback setelah kegagalan berulang atau tombol tidak ada), menghapus jeda kosong `200 ms` / `1400–1800 ms` / blocking `checkOcrHealth()`, dan langsung pindah ke kartu berikutnya di tick yang sama saat terjadi error lock.

**Tech Stack:** Chrome Extension Manifest V3 (`extension/content.js`, `extension/sidepanel.js`), Node.js built-in test runner (`node --test`).

**Spec:** `docs/superpowers/specs/2026-12-07-fast-refresh-claim-design.md`

## Global Constraints

- Tetap 100% read-only / manual submit: DILARANG mengklik `SUBMIT`, `SIMPAN`, `TUTUP`, atau `KUNCI`.
- DILARANG mengklik `VERIFIKASI` pada halaman `/detail`, kartu `⛔ KHUSUS`, kartu non-target jabatan/jenjang, atau NIK/No. Register dalam daftar exclude (`autoSltaSkippedNiks`, `closedSkippedApplicants`, dan `pendingDetailClose`).
- Jangan spam-klik tombol Refresh saat tombol Refresh SSCASN masih `disabled` / loading; hormati status loading/settled sebelum mengulang Refresh.
- Tetap kompatibel dengan Chrome Extension MV3 dan seluruh test suite `.mjs` di `extension/`.

## Review Focus

1. Tombol Refresh sedang `disabled` (loading in-flight) harus mengembalikan `reason: "disabled"` agar `sidepanel.js` menunggu sejenak, BUKAN langsung memicu full reload `RELOAD_SSCASN_PAGE` seperti saat `reason: "missing"`.
2. Race klik ganda antara `MutationObserver` fast-claim di `content.js` dan polling di `sidepanel.js`: setelah `content.js` mengklik `VERIFIKASI`, `fastClaim` langsung disarm, memasang guard klik lokal, dan mengirim `st.autoClaimed` agar `sidepanel.js` mencatat `autoSltaLastAttemptedNik` tanpa mengklik ulang.
3. Kartu yang baru saja di-Close oleh pengguna (`pendingDetailClose`) saat kembali dari `/detail` tidak boleh langsung di-klaim ulang oleh `MutationObserver` sebelum `sidepanel.js` memindahkannya ke `closedSkippedApplicants`.
4. Fallback error `bodyText` yang identik pada dua kartu terkunci berturut-turut tidak boleh tertekan selama 3,5 detik: `resetHandledListErrorState()` wajib mereset `bodyFallbackSuppressedSig` dan `bodyFallbackSuppressedUntil` setiap klik kartu baru.
5. Kartu baru yang langsung muncul setelah Refresh sebelum `badgeDashboardCards()` (debounce 180 ms) selesai harus tetap dicek terhadap `pelamarCache` sinkron di `content.js` agar kartu `KHUSUS` atau jenjang non-S-1 tidak sempat terklik di `t = 0 ms`.

---

### Task 1: `content.js` Refresh Button Discovery, Loading/Settled Tracking, Error-Reset Fix, & Synchronous `pelamarCache` Guard

**Files:**
- Modify: `extension/content.js:40-47,488-536,614-660,3835-3850,3988-4020,4078-4082,4156-4192,4333-4350`
- Test: `extension/test_auto_list_error_refresh.mjs`

**Interfaces:**
- Produces:
  - `findSscasnRefreshButton() -> { btn: Element | null, disabled: boolean }`
  - `clickSscasnRefreshButton(opts?: { previousNiks?: string[], emptyState?: boolean }) -> { ok: boolean, method?: "button", reason?: "detail"|"missing"|"disabled", seq?: number, error?: string }`
  - `updateRefreshTrackState(sawDomMutation?: boolean) -> { pending: boolean, settled: boolean, seq: number }`
  - `resetHandledListErrorState()` (juga mereset `bodyFallbackSuppressedSig` dan `bodyFallbackSuppressedUntil`)

- [ ] **Step 1: Write failing tests in `extension/test_auto_list_error_refresh.mjs`**

Tambahkan pengujian untuk:
1. `CLICK_SSCASN_REFRESH_BUTTON` mendeteksi tombol dengan `<mat-icon>refresh</mat-icon> Refresh`, membedakan `reason: "disabled"` (tidak mengklik & tidak error missing) vs `reason: "missing"`.
2. `refreshPending` / `refreshSettled` melacak transisi loading (`disabled: true -> false` atau mutasi DOM setelah klik) di `GET_SSCASN_PAGE_STATE`.
3. `resetHandledListErrorState()` membersihkan `bodyFallbackSuppressedSig` saat klik kartu ke-2 sehingga error `bodyText` identik tetap terdeteksi pada kartu ke-2.
4. `findVisibleSltaUmumCards` / `findVisibleS1UmumCards` menolak kartu `KHUSUS` yang sudah ada di `pelamarCache` meskipun `dataset.verdokIsUmum` belum terpasang oleh `badgeDashboardCards()`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test "extension/test_auto_list_error_refresh.mjs"`
Expected: FAIL on the newly added assertions (`reason === "disabled"`, `refreshPending` / `refreshSettled`, `bodyFallbackSuppressedSig` reset, `pelamarCache` synchronous filter).

- [ ] **Step 3: Implement helper & guards in `extension/content.js`**

- Tambahkan state `refreshSeqCounter`, `refreshTrack`, `sawMutationSinceRefresh`, dan helper `getCachedPelamarRecord(nik, noRegister)` yang membaca `pelamarCache` bila `pelamarCacheLoaded` aktif.
- Di `findVisibleSltaUmumCards()` dan `findVisibleS1UmumCards()`, periksa `getCachedPelamarRecord(c.nik, c.noRegister)` ketika `c.el.dataset?.verdokIsUmum` / `verdokPendidikan` belum di-stamp (tolak `rec.is_umum === false` atau jenjang non-S-1).
- Di `resetHandledListErrorState()`, tambahkan reset `bodyFallbackSuppressedSig = ""` dan `bodyFallbackSuppressedUntil = 0`.
- Implementasikan `findSscasnRefreshButton()` (mencari tombol terlihat dengan label/aria `Refresh` / `Refresh Data` / `Muat Ulang` termasuk dengan prefix ikon Material `refresh|sync|autorenew|cached|loop`, menolak tombol `verdok-` dan `SUBMIT|SIMPAN|TUTUP|KUNCI|VERIFIKASI`) serta `isListLoadingActive(btn)` (cek `disabled`, `aria-disabled="true"`, `.mat-button-disabled`, `.Mui-disabled`, atau spinner progressbar terlihat di luar `.verdok-`).
- Perbarui `clickSscasnRefreshButton(opts)` untuk membedakan `reason: "missing"` vs `reason: "disabled"`, memulai `refreshTrack`, dan langsung klik tanpa `scrollIntoView` yang memicu layout jump; begitu pula hapus `scrollIntoView` dari `clickTopApplicantCard()`.
- Implementasikan `updateRefreshTrackState(sawMutation)` dan panggil di `MutationObserver` dan `getSscasnPageState()`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test "extension/test_auto_list_error_refresh.mjs"`
Expected: PASS (semua test existing + test baru Task 1 lulus).

---

### Task 2: `content.js` Instant `MutationObserver` Fast-Claim & Single-Roundtrip Claim in `GET_SSCASN_PAGE_STATE`

**Files:**
- Modify: `extension/content.js:40-65,614-660,3571-3656,4218-4335`
- Test: `extension/test_auto_list_error_refresh.mjs`

**Interfaces:**
- Consumes: `updateRefreshTrackState`, `findVisibleSltaUmumCards`, `findVisibleS1UmumCards`, `filterCardsByExclusions`, `getActivePendingDetailClose`, `findListErrorToast`, `clickTopApplicantCard` (from Task 1 & existing `content.js`)
- Produces:
  - `ARM_FAST_CLAIM` / `STOP_FAST_CLAIM` message handlers (and optional `fastClaim` / `autoClaim` fields on `GET_SSCASN_PAGE_STATE` and `CLICK_SSCASN_REFRESH_BUTTON`)
  - `tryFastClaimOnList(reason)` -> returns `{ ok: true, nik, noRegister, clickedAt, via }` or `null`
  - `GET_SSCASN_PAGE_STATE` state additions: `{ autoClaimed: object|null, refreshPending: boolean, refreshSettled: boolean, refreshSeq: number }`

- [ ] **Step 1: Write failing tests in `extension/test_auto_list_error_refresh.mjs`**

Tambahkan pengujian dengan `MutationObserver` harness aktif untuk memverifikasi:
1. Saat fast-claim diaktifkan pada kondisi list kosong (`emptyState: true`), begitu kartu eligible SLTA/S-1 ditambahkan ke DOM (memicu callback `MutationObserver`), `content.js` langsung mengklik tombol `VERIFIKASI` di dalam mutasi tersebut tanpa menunggu `CLICK_TOP_*_VERIFIKASI`, mengembalikan `autoClaimed` saat `GET_SSCASN_PAGE_STATE` berikutnya, dan tidak melakukan double-click.
2. Saat `previousNiks` diberikan pada `CLICK_SSCASN_REFRESH_BUTTON` (refresh dari kartu terkunci) dan `refreshTrack` belum settled, `MutationObserver` tidak langsung mengklik ulang NIK lama, tetapi langsung mengklik begitu NIK baru muncul (atau setelah refresh settled).
3. `MutationObserver` fast-claim TIDAK mengklik kartu ketika: sedang di `/detail`, ada unhandled `listError`, `pendingDetailClose` aktif cocok dengan kartu, atau kartu berada di `excludeNiks`/`excludeRegs`/`KHUSUS`.
4. `GET_SSCASN_PAGE_STATE({ autoClaim: true, ... })` langsung mengklaim kartu teratas dalam 1 roundtrip dan mengembalikan `state.autoClaimed`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test "extension/test_auto_list_error_refresh.mjs"`
Expected: FAIL because `ARM_FAST_CLAIM` / `autoClaim` / `MutationObserver` fast-claim are not implemented yet.

- [ ] **Step 3: Implement fast-claim & single-roundtrip state in `extension/content.js`**

- Tambahkan state `fastClaimConfig` (`enabled`, `mode`, `targetJabatan`, `excludeNiks`, `excludeRegs`, `previousNiks`, `armedAt`), `fastClaimClickGuardUntil`, dan `pendingAutoClaimResult`.
- Buat helper `syncFastClaimConfig(opts)` dan `disarmFastClaim()`. Pastikan `disarmFastClaim()` otomatis dipanggil pada halaman `/detail` atau `STOP_FAST_CLAIM`.
- Buat `tryFastClaimOnList(via)`:
  - Guard: `fastClaimConfig.enabled`, `isListPageUrl()`, `Date.now() >= fastClaimClickGuardUntil`, `!findListErrorToast()`, filter mode aktif (`isSltaUmumFilterActive()` / `isS1UmumFilterActive(targetJabatan)`).
  - Gabungkan `excludeNiks`/`excludeRegs` dengan `pendingClose = getActivePendingDetailClose()` (nik & noRegister).
  - Jika `refreshTrack && !refreshTrack.settled && fastClaimConfig.previousNiks?.length`: kecualikan `previousNiks` sementara selama refresh belum settled agar kartu lama yang belum sempat hilang dari DOM tidak diklik ulang; jika muncul NIK baru (di luar `previousNiks`), langsung klaim!
  - Panggil `clickTopApplicantCard(...)`, pasang `fastClaimClickGuardUntil = Date.now() + 900`, simpan `pendingAutoClaimResult = { ok: true, nik, noRegister, clickedAt: Date.now(), via }`, disarm `fastClaimConfig.enabled = false`, dan kirim notifikasi best-effort `chrome.runtime?.sendMessage?.({ type: "SSCASN_FAST_CLAIMED", ...pendingAutoClaimResult })`.
- Di `MutationObserver`: panggil `checkDetailCloseNavigation()` terlebih dahulu, lalu `updateRefreshTrackState(hasAddedElement)`, lalu jika `fastClaimConfig.enabled` panggil `tryFastClaimOnList("observer")`.
- Di `getSscasnPageState()` (untuk `isList`): jika `opts?.armFastClaim` disediakan, sinkronkan `fastClaimConfig`; jika `!pendingAutoClaimResult && opts?.autoClaim && !listError && !activePendingClose && filterActive`, panggil `tryFastClaimOnList("state_sync")`; konsumsi dan kembalikan `autoClaimed: consumePendingAutoClaim()`, `refreshPending`, `refreshSettled`, `refreshSeq`.
- Di `clickSscasnRefreshButton()`: jika `msg?.armFastClaim` dikirim, sinkronkan `fastClaimConfig` (dengan `previousNiks` dan `emptyState`) agar `MutationObserver` siap menembak instan sesaat setelah tombol Refresh diklik.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test "extension/test_auto_list_error_refresh.mjs"`
Expected: PASS.

---

### Task 3: `sidepanel.js` High-Speed Orchestrator, Smart Refresh Re-Arming, Instant Roaming, & Test Suite Sync

**Files:**
- Modify: `extension/sidepanel.js:92-116,2719-2745,2857-2932,3035-3275,3421-3434`
- Modify: `extension/test_auto_list_error_refresh.mjs`
- Modify: `extension/test_skip_closed_applicant.mjs:462-466`

**Interfaces:**
- Consumes: `GET_SSCASN_PAGE_STATE` (`autoClaimed`, `refreshPending`, `refreshSettled`, `refreshSeq`), `CLICK_SSCASN_REFRESH_BUTTON` (`reason: "disabled"|"missing"`), `STOP_FAST_CLAIM`, `SSCASN_FAST_CLAIMED` from Task 1 & 2.
- Produces:
  - `AUTO_LIST_POLL_INTERVAL_MS = 80`
  - `AUTO_LIST_RELOAD_FALLBACK_SWEEPS = 10`
  - `AUTO_LIST_REFRESH_MIN_COOLDOWN_MS = 180`
  - `AUTO_LIST_REFRESH_MAX_WAIT_MS = 650`
  - `AUTO_LIST_SILENT_CLICK_GUARD_MS = 1000`
  - `AUTO_LIST_EMPTY_NO_BANNER_MS = 1200`
  - `ensureOcrOnlineFast()` (non-blocking when cached/recently online)

- [ ] **Step 1: Update & add failing tests in `extension/test_auto_list_error_refresh.mjs` and `extension/test_skip_closed_applicant.mjs`**

- Di `test_skip_closed_applicant.mjs`: ubah matcher `setInterval` di harness dari `if (ms === 300)` menjadi `if (ms > 0 && ms < 1000)`.
- Di `test_auto_list_error_refresh.mjs`:
  - Perbarui matcher `setInterval` menjadi `if (ms > 0 && ms < 1000)`.
  - Perbarui test roaming agar memverifikasi roaming instan ke kartu berikutnya tanpa menunggu cooldown `200ms` tambahan saat `availCount > 1` (dalam tick error yang sama langsung lanjut klik kartu berikutnya).
  - Perbarui test eskalasi refresh: gunakan tombol Refresh secara beruntun pada sweep 1..9 (menjaga filter aktif), baru lakukan periodic reload fallback pada sweep ke-10 (`AUTO_LIST_RELOAD_FALLBACK_SWEEPS = 10`), dan tidak melakukan reload bila `CLICK_SSCASN_REFRESH_BUTTON` mengembalikan `{ ok: false, reason: "disabled" }`.
  - Tambahkan test bahwa setelah klik Refresh saat `Data Tidak Ditemukan`, begitu `st.refreshSettled === true` (di ~220 ms), refresh berikutnya langsung jalan tanpa menunggu `1800 ms`; dan saat `st.refreshPending === true`, tidak menumpuk klik Refresh ganda.
  - Tambahkan test end-to-end dengan `content.js` + `sidepanel.js` bahwa `st.autoClaimed` dari `MutationObserver` / `GET_SSCASN_PAGE_STATE` dicatat bersih tanpa klik ganda `CLICK_TOP_SLTA_VERIFIKASI`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test "extension/test_auto_list_error_refresh.mjs" "extension/test_skip_closed_applicant.mjs"`
Expected: FAIL on the new fast-refresh / fast-roaming / reload-sweep-10 assertions.

- [ ] **Step 3: Implement fast orchestrator in `extension/sidepanel.js`**

- Tambahkan konstanta timing di blok Auto Orchestrator (`AUTO_LIST_POLL_INTERVAL_MS = 80`, `AUTO_LIST_RELOAD_FALLBACK_SWEEPS = 10`, `AUTO_LIST_REFRESH_MIN_COOLDOWN_MS = 180`, `AUTO_LIST_REFRESH_MAX_WAIT_MS = 650`, `AUTO_LIST_SILENT_CLICK_GUARD_MS = 1000`, `AUTO_LIST_EMPTY_NO_BANNER_MS = 1200`), serta state `autoSltaAwaitingRefreshUntil`, `autoSltaButtonWaitStartedAt`, `autoSltaListEmptySince`, `autoSltaLastKnownListNiks`.
- Tambahkan `ensureOcrOnlineFast()`:
  - Jika `lastOcrOnline && Date.now() - lastOcrCheckAt < 15000`: return `true` langsung (0 ms).
  - Jika `lastOcrOnline`: panggil `void checkOcrHealth()` di latar belakang dan return `true` (jangan pernah menahan klaim kartu di list!).
  - Jika `!lastOcrOnline`: `return await checkOcrHealth();`.
- Buat helper `recordClickedApplicant(nik)` dan `claimTopApplicantOnList(tabId, clickLists, { isS1, skipCount, totalCardCount })` untuk dipakai baik di alur normal maupun langsung di dalam `handleAutoListError()` / silent-failure roaming saat masih ada kartu berikutnya.
- Di `refreshListAfterRoamingExhausted()`:
  - Hitung `autoSltaRefreshSweepCount` & cek batas `AUTO_LIST_REFRESH_MAX_SWEEPS`.
  - Gunakan tombol Refresh in-page sebagai prioritas kecuali `autoSltaRefreshSweepCount % AUTO_LIST_RELOAD_FALLBACK_SWEEPS === 0` atau tombol Refresh missing/error fatal.
  - Kirim `{ type: "CLICK_SSCASN_REFRESH_BUTTON", armFastClaim: { ... } }` (menyertakan `previousNiks` bila tidak `emptyState`).
  - Jika `refreshResp?.reason === "disabled"`: jangan increment sweep secara permanen (rollback `autoSltaRefreshSweepCount -= 1`) dan tunggu sebentar (`autoSltaCooldownUntil = Date.now() + 80`); hanya eskalasi ke reload jika tombol tetap disabled > `3000 ms`.
  - Jika `refreshResp?.ok`: set `autoSltaCooldownUntil = Date.now() + AUTO_LIST_REFRESH_MIN_COOLDOWN_MS`, `autoSltaAwaitingRefreshUntil = Date.now() + AUTO_LIST_REFRESH_MAX_WAIT_MS`, dan return.
- Di `autoSltaTick()` pada halaman `list`:
  - Jika `pendingClose` terdeteksi, commit ke `closedSkippedApplicants`, lalu set `autoSltaCooldownUntil = Date.now() + 50; return;` (memastikan status UI & badge terupdate bersih sebelum kartu berikutnya).
  - Panggil `ensureOcrOnlineFast()` (0 ms bila online).
  - Jika `st.autoClaimed?.ok`: catat `recordClickedApplicant(st.autoClaimed.nik)` tanpa mengirim `CLICK_TOP_*_VERIFIKASI` ulang.
  - Jika `st.listError`: panggil `handleAutoListError()` — saat `availCount > 1`, langsung skip `failedNik` dan panggil `claimTopApplicantOnList()` di tick yang sama (`0 ms` delay ekstra).
  - Saat menunggu hasil refresh (`autoSltaAwaitingRefreshUntil > 0`) dan `cardCount === 0`:
    - Jika `st.refreshPending`: tunggu dulu sampai loading selesai (jangan klik Refresh dobel).
    - Jika `!st.refreshSettled && Date.now() < autoSltaAwaitingRefreshUntil`: tunggu sampai settled atau timeout `650 ms`.
    - Begitu `st.refreshSettled` atau `Date.now() >= autoSltaAwaitingRefreshUntil`: reset `autoSltaAwaitingRefreshUntil = 0` dan langsung jalankan refresh berikutnya!
  - Untuk empty list tanpa banner (`!st.listEmptyState` dan `cardCount === 0`): pakai timer `autoSltaListEmptySince` dan refresh setelah `AUTO_LIST_EMPTY_NO_BANNER_MS` (`1200 ms`, bukan `6000 ms`).
  - Kirim `autoClaim: canAttemptClick` dan `armFastClaim` di dalam `GET_SSCASN_PAGE_STATE` supaya jika `content.js` asli yang merespons, kartu langsung diklik di roundtrip yang sama (fallback ke `CLICK_TOP_*_VERIFIKASI` jika `!st.autoClaimed` seperti pada mock tests).
  - Pada `stopAutoSlta()` atau saat masuk `/detail`: kirim `STOP_FAST_CLAIM` best-effort ke tab aktif.
  - Dengarkan `SSCASN_FAST_CLAIMED` di `chrome.runtime.onMessage` untuk memicu `autoSltaTick()` / update status instan.

- [ ] **Step 4: Run tests to verify everything passes**

Run: `cd "/home/asus/Verif CPNS 2026/verdok-copilot/extension" && for f in test_*.mjs; do echo "=== $f ==="; node --test "$f" || exit 1; done`
Expected: ALL extension `.mjs` test files pass with 0 failures.

---

### Task 4: Whole-Change Fresh Audit & Final Verification

- [ ] **Step 1: Dispatch fresh reviewer subagent** to audit `content.js`, `sidepanel.js`, and tests against the spec and the 5 Review Focus edge cases.
- [ ] **Step 2: Address any Critical/Important review findings via TDD**, then re-run all `extension/test_*.mjs` and verify `content.js` / `sidepanel.js` syntax and behavior cleanly.
