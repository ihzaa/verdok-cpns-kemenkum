# Auto SLTA Multi-Tab Standby (5 Tab + Pre-Scan OCR Background) — Design

## Intent & Why
Tim verifikator berjumlah ~10 orang harus memverifikasi sekitar 90.000 data pelamar CPNS dengan waktu terbatas. Pada portal SSCASN, mengklik tombol `VERIFIKASI` dari daftar pelamar akan memindahkan tab secara SPA ke halaman `/detail` (tidak bisa *Open in new tab*, dan menekan F5 di halaman `/detail` akan mengembalikan halaman ke daftar pelamar).

Agar verifikator tidak membuang waktu menunggu *loading* halaman list, *roaming* kartu terkunci, maupun proses scan OCR setiap kali selesai 1 pelamar, `verdok-copilot` Mode **Auto SLTA** perlu mendukung **antrean hingga 5 tab standby** di dalam 1 window Chrome khusus:
- Begitu 1 tab berhasil membuka halaman detail pelamar SLTA (lolos tanpa bentrok verifikator lain), ekstensi langsung membuka tab baru di background menuju halaman list dan melanjutkan *roaming* (melewati NIK yang sudah terbuka di tab lain), sekaligus menjalankan **pre-scan OCR di background** pada tab detail yang baru terbuka.
- Saat verifikator selesai meninjau & melakukan Submit di Tab 1 lalu menutup Tab 1 (`Ctrl+W`), Tab 2 sudah terbuka di `/detail` dengan hasil Mode Cepat SLTA, auto-centang `Valid`, dan arsir stabilo siap tampil instan di Side Panel—sementara ekstensi otomatis membuka tab pengganti di background agar kuota standby tetap 5 tab.

## Goals, Non-Goals, Anti-Goals
- **Goals:**
  - Menambahkan mode **Standby Multi-Tab (maksimal 5 tab)** pada **Auto SLTA** (`autoMode === "slta"`) di `verdok-copilot`, bekerja dalam 1 window Chrome tempat Side Panel dibuka.
  - Begitu tab *roaming* berhasil masuk ke halaman `/detail` SLTA yang siap (`detailReady && isSltaDetail`):
    1. Catat `nik` dan `no_register` pelamar tersebut di pool tab aktif agar tab list berikutnya **tidak pernah mengklik tombol `VERIFIKASI` pada NIK yang sama** meskipun masih tampil di list SSCASN.
    2. Masukkan tab detail tersebut ke **antrean pre-scan OCR background** (memakai alur `readFromActiveTab` + `runQuickSltaCheck` + auto-centang `Valid` + arsir stabilo yang sudah ada).
    3. Jika jumlah tab terkelola di window kurang dari batas standby (default `5`), langsung buka tab list baru di background (`active: false`) dan pindahkan giliran *roaming* ke tab baru tersebut.
  - Menyimpan hasil scan Side Panel per `tabId` (`tabResultsCache`) dan memulihkannya secara instan saat berpindah tab (`chrome.tabs.onActivated`) atau saat Tab 1 ditutup (`chrome.tabs.onRemoved`).
  - Otomatis mengisi ulang kuota hingga 5 tab saat ada tab yang ditutup (`Ctrl+W`) atau ketika tab kembali ke halaman `/list`.
- **Non-Goals:**
  - **Tidak mengubah** aturan verifikasi, perhitungan usia/identitas, logika auto-centang `Valid`, template TMS, maupun visual highlight pada `runQuickSltaCheck()`.
  - Tidak mengubah perilaku `slta-auto-verif` (ekstensi Lite).
  - Tidak menerapkan multi-tab standby untuk Mode S-1 (`autoMode === "s1"`) pada tahap ini.
  - Tidak mempersistensikan cache hasil antar-restart browser (cache hidup di memori selama Side Panel terbuka).
- **Anti-Goals:**
  - **TIDAK PERNAH** mengklik `SUBMIT VERIFIKASI`, `SIMPAN DRAF`, atau mengubah keputusan akhir MS/TMS di SSCASN.
  - **TIDAK PERNAH** memindahkan fokus tab verifikator (`active: true`) saat membuka tab list baru di background.
  - Tidak menjalankan 2 tab list *roaming* secara bersamaan (mencegah race condition mengklik kartu teratas yang sama).
  - Tidak menembakkan request OCR dari 4–5 tab sekaligus secara paralel ke `ocr-server`.

## Constraints
- Chrome Extension Manifest V3 (`verdok-copilot/extension/manifest.json`): perlu menambahkan permission `"tabs"` agar query tab, pelacakan URL/status lintas tab dalam window, `onActivated`, dan `onRemoved` berjalan andal bersama `sidePanel`, `scripting`, `storage`, dan `host_permissions`.
- `verdok-copilot/ocr-server` berjalan lokal (`http://127.0.0.1:8765`) dengan pool terbatas (**2 fast + 1 precision OpenVINO worker** di `inspector.py`). Jika banyak tab mengirim 3 dokumen sekaligus bersamaan, worker lokal akan jenuh dan memperlambat tab yang sedang dilihat verifikator.
- Pada tab background (`document.hidden === true`), Chrome men-throttle `setInterval` (~1 dtk) dan menjeda `requestAnimationFrame`. `content.js` sudah mengandalkan `MutationObserver` + `setTimeout`/`setInterval` serta pemanggilan `syncOverlayRect()` langsung + `ResizeObserver` (aman untuk background tab).
- Lingkungan kerja pengguna: 1 window Chrome terpisah khusus untuk verifikasi SSCASN, dimulai dari 1 tab halaman daftar pelamar, dengan Side Panel terbuka di window tersebut.

## Approaches Considered
1. **Opsi A (Dipilih): Orkestrator Multi-Tab di `sidepanel.js` + Antrean OCR Background Serial + Cache Hasil per Tab**
   - `sidepanel.js` mengelola `tabPool` dalam `standbyWindowId`, membatasi hanya 1 tab list yang aktif *roaming* pada satu waktu, dan memanggil `chrome.tabs.create({ active: false })` segera setelah tab sebelumnya sukses masuk `/detail` SLTA.
   - `readFromActiveTab` dan `runQuickSltaCheck` tetap memakai logika verifikasi yang sama persis, namun diparameterisasi dengan `tabId` target dan wadah output terpisah agar hasil scan tab background masuk ke `tabResultsCache` tanpa mengganggu tampilan tab yang sedang dibuka verifikator.
   - Pre-scan OCR background dijalankan lewat antrean serial (1 tab per giliran), dengan prioritas otomatis jika tab tersebut sedang menjadi tab aktif.
   - *Trade-off:* fitur aktif selama Side Panel terbuka (sesuai alur kerja `verdok-copilot`), dan butuh pemisahan state form/hasil global menjadi per-tab cache di `sidepanel.js`.
2. **Opsi B: Orkestrator di `sidepanel.js` + OCR Background Paralel Semua Tab**
   - Sama seperti Opsi A, tetapi seluruh tab detail yang terbuka langsung menembak `ocr-server` bersamaan.
   - *Trade-off:* membanjiri 2 fast + 1 precision worker di `ocr-server` (hingga 12–15 request bersamaan), memperbesar pemakaian RAM/CPU dan melambatkan respon bila verifikator menunggu tab aktif.
3. **Opsi C: Memindahkan Loop Roaming & Pre-Scan ke `background.js`**
   - Memindahkan state machine `autoSltaTick`, aturan, dan pemanggilan `ocr-server` ke service worker.
   - *Trade-off:* perombakan besar dengan risiko regresi tinggi karena `runQuickSltaCheck`, `RULES`, `VerdokRulesEngine`, dan helper DOM berada di `sidepanel.js`.

**Alasan Memilih Opsi A:** Menjaga seluruh logika detail yang sudah terbukti benar, memberikan perpindahan tab instan (`0ms` dari cache), menjaga beban `ocr-server` tetap ringan, dan membatasi perubahan pada orkestrasi tab serta isolasi output di `sidepanel.js`.

## Architecture & Decided Details

### 1. Kontrol UI di `#autoSltaCard` (`sidepanel.html` & `sidepanel.js`)
- Tambahkan kontrol khusus Mode SLTA Umum di dalam `#autoSltaCard`:
  - Checkbox **"⚡ Standby Multi-Tab"** (`#chkAutoSltaMultiTab`, default `false` agar pengguna bisa memilih mode 1-tab klasik atau multi-tab, tersimpan di `chrome.storage.local`).
  - Pemilih jumlah target standby (`#inAutoSltaStandbyCount`, rentang `2..5`, default `5`, tersimpan di `chrome.storage.local`).
  - Kontrol ini disembunyikan saat `autoMode === "s1"`.
- Status pool ringkas di `#autoSltaStatus` (contoh: `Standby 3/5 siap • OCR antre 1 • Roaming Tab #4` atau `✅ 5/5 tab standby siap — lanjut cek & Submit`).

### 2. Window-Scoped Tab Pool & Single-Active-Roam
- Saat `startAutoSlta()` dijalankan dalam mode SLTA + Multi-Tab aktif:
  - Ambil tab aktif saat ini sebagai jangkar: `standbyWindowId = tab.windowId`.
  - Jika tab aktif berada di halaman `/list`, simpan `standbyListUrl = tab.url` (dan perbarui setiap kali ada tab pool di `/list`).
  - Daftarkan tab aktif ke `tabPool` (`Map<tabId, TabPoolEntry>`). Jika sedang di `/list`, jadikan `activeRoamTabId = tab.id`.
- Struktur `TabPoolEntry`:
  - `tabId`, `role` (`"list"` | `"detail"`), `stage` (`"loading"` | `"roaming"` | `"detail_wait"` | `"ocr_queued"` | `"ocr_running"` | `"ready"` | `"error"`), `nik`, `noRegister`, `applicantKey`, `createdAt`, `errorText`.
- Aturan ketat **1 tab roaming pada satu waktu**:
  - Hanya tab `activeRoamTabId` yang boleh melakukan filter & klik `VERIFIKASI` (`GET_SSCASN_PAGE_STATE` dengan `autoClaim`/`armFastClaim`/`armFastRoam`).
  - Tab lain di `tabPool` yang sudah berada di `/detail` tidak pernah dikirim perintah claim/roam.
- **Anti-duplikat NIK lintas tab:**
  - `getCombinedExcludeLists()` menggabungkan semua `nik` dan `noRegister` milik setiap entri di `tabPool` (selain `activeRoamTabId` itu sendiri) ke dalam `{ excludeNiks, excludeRegs }`.
  - Karena `{ excludeNiks, excludeRegs }` dikirim ke `GET_SSCASN_PAGE_STATE`, `fastClaim`, `fastRoam`, dan `CLICK_TOP_SLTA_VERIFIKASI`, tab list berikutnya otomatis melewati NIK yang sedang terbuka di tab lain walaupun kartu tersebut masih muncul di daftar SSCASN.

### 3. Transisi Detail Terbuka → Buka Tab Baru & Antre OCR
- Saat `activeRoamTabId` mencapai `st.pageType === "detail" && st.detailReady`:
  - Jika `!st.isSltaDetail`: jeda seperti aturan existing (`stopAutoSlta`), atau bila tab tersebut bukan tab aktif dan pengguna ingin lanjut? *(Keputusan desain: karena filter SLTA selalu dipasang di list, kondisi non-SLTA jarang terjadi; tetap `stopAutoSlta` dengan pesan jelas seperti perilaku existing agar aman dan konsisten).*
  - Jika `st.isSltaDetail` (berhasil buka detail tanpa bentrok error verifikator lain):
    1. Ambil identitas pelamar (`nik`, `noRegister`, `applicantKey`) dan perbarui entri `tabPool` menjadi `role: "detail"`, `stage: "ocr_queued"`.
    2. Masukkan `tabId` ke `ocrQueue` (antrean serial). Jika `tabId` kebetulan adalah tab yang sedang aktif dilihat pengguna, posisikan di depan antrean.
    3. Mainkan notifikasi suara `"found"` sekali untuk pelamar tersebut jika `soundEnabled` aktif (menandai ada detail baru siap/masuk antrean).
    4. Lepas `activeRoamTabId = null`, reset state transien list untuk giliran roaming berikutnya (`autoSltaFilterAppliedOnList`, `autoSltaSameNikAttemptCount`, `autoSltaLastAttemptedNik`, `autoSltaRefreshSweepCount`, `autoSltaLastClickGuard`, `autoSltaAwaitingRefreshUntil`, `autoSltaListEmptySince`, `processedFastRoamIds` — tetap mempertahankan `autoSltaSkippedNiks` yang relevan atau membiarkannya direset per sweep tab baru, serta mempertahankan seluruh NIK di `tabPool` dan `closedSkippedApplicants`).
    5. Jika `tabPool.size < maxStandbyTabs` dan `standbyListUrl` tersedia, segera panggil `chrome.tabs.create({ url: standbyListUrl, active: false, windowId: standbyWindowId })`, daftarkan `newTab.id` ke `tabPool` (`role: "list"`, `stage: "loading"`), dan set `activeRoamTabId = newTab.id`.

### 4. Penutupan Tab (`Ctrl+W`) & Auto-Close Tab yang Kembali ke List Pasca-Submit/Close
- Listener `chrome.tabs.onRemoved`:
  - Hapus `tabId` dari `tabPool`, `ocrQueue`, dan `tabResultsCache`. (Jika tab sedang di tengah proses OCR, worker mengabaikan hasil saat selesai tanpa menampilkan error).
  - Jika `tabId === activeRoamTabId`, set `activeRoamTabId = null`.
  - Jika `autoSltaEnabled && isMultiTabSltaActive()` dan `tabPool.size < maxStandbyTabs` serta `activeRoamTabId === null`, otomatis spawn tab list baru di background (`active: false`) dan mulai roaming lagi.
- Saat sebuah tab `role: "detail"` kembali ke halaman `/list` (karena verifikator menekan `Submit` atau `Close` di SSCASN tanpa `Ctrl+W`):
  1. Periksa dan commit dulu `pendingDetailClose` milik tab tersebut (agar jika verifikator menekan tombol `Close` SSCASN, NIK pelamar tetap tercatat ke `closedSkippedApplicants` sebelum tab ditutup).
  2. Jika masih ada minimal 1 tab lain di `tabPool` (`tabPool.size > 1`), **otomatis tutup tab tersebut** (`chrome.tabs.remove(tabId)`). Penutupan ini langsung memindahkan fokus Chrome ke Tab berikutnya (yang sudah siap di `/detail` dengan hasil cache instan), dan event `tabs.onRemoved` otomatis mengisi ulang slot hingga kuota `maxStandbyTabs` terpenuhi lagi.
  3. *(Pengaman jika `tabPool.size === 1`)*: jangan tutup satu-satunya tab di window; bersihkan cache & NIK lama tab tersebut lalu biarkan tab itu kembali menjadi `activeRoamTabId`.
- Saat tombol **Stop** ditekan (`stopAutoSlta`):
  - Hentikan polling `roam` dan hentikan pengisian tab baru serta antrean OCR yang belum berjalan; namun **pertahankan `tabResultsCache`** agar hasil scan tab-tab standby yang sudah terbuka tetap bisa dilihat saat verifikator berpindah tab.

### 5. Isolasi State per Tab (`tabResultsCache`) & Serial OCR Queue
- Refaktor minimal yang terarah pada `readFromActiveTab(prefetchedData, opts)` dan `runQuickSltaCheck(prefetchedData, opts)` di `sidepanel.js`:
  - Tambah opsi `{ tabId = null, background = false }` tanpa mengubah logika aturan/OCR di dalamnya.
  - Saat `tabId` diberikan untuk eksekusi terisolasi (`background: true` atau lewat runner per-tab):
    - Pengambilan DOM (`EXTRACT_SSCASN_DATA`), `EXPAND_KTP_SECTION`, `OPEN_AND_FETCH_DOC_BUTTON`, `FETCH_DOC_BLOB`, `pushTmsGuardContextToTab`, `SET_DOC_VALID`, `SELECT_DOC_TMS_REASON`, dan `applyVisualHighlightsAsync` semuanya mengirim pesan ke `tabId` tersebut (bukan `chrome.tabs.query({ active: true })`).
    - Output card hasil (`#sltaQuickResults`, `#verifResults`, `#formasiChecklist`, biodata form snapshot, dan `DETECTED_PAGE_DOCS`) ditulis ke wadah terpisah (`DocumentFragment` + objek snapshot `tabContext`), bukan langsung menimpa DOM Side Panel jika `tabId !== currentActiveTabId`.
    - Jika dipanggil manual via tombol `⚡ Mode Cepat SLTA` atau saat mode single-tab biasa, tetap berjalan persis seperti saat ini pada tab aktif.
- Antrean OCR serial (`processNextOcrQueueItem()`):
  - Maksimal **1 tab** menjalankan `runQuickSltaCheck` dalam satu waktu.
  - Di dalam 1 tab, e-KTP + Daftar Nilai + Surat Lamaran tetap dipindai paralel seperti sekarang agar kecepatan per pelamar tetap optimal.
  - Begitu selesai, simpan snapshot ke `tabResultsCache.set(tabId, snapshot)` dan set `entry.stage = "ready"`. Jika saat selesai `tabId === currentActiveTabId`, segera render/sinkronkan snapshot ke DOM Side Panel aktif.
- Listener `chrome.tabs.onActivated`:
  - Saat `activeInfo.windowId === standbyWindowId`:
    - Jika `tabResultsCache.has(activeInfo.tabId)` dengan status `"ready"`, langsung pulihkan isi `#sltaQuickResults`, `#verifResults`, `#formasiChecklist`, `#detectedDocsList`, `#pageStatus`, input form (`inFormasi`, `inJenjang`, `inJabatan`, `inProdi`, `inTglKtp`, `inTglIjazah`, `inTglLulus`, `inIpk`, `inYoutube`), serta `CURRENT_SSCASN_IDENTITY` / `CURRENT_APPLICANT_META` / `DETECTED_PAGE_DOCS` ke Side Panel dalam `<1ms`.
    - Jika tab aktif masih di `ocr_queued` atau `ocr_running`, promosikan ke prioritas teratas antrean dan tampilkan status progres di `#sltaLoader` / `#autoSltaStatus`.
    - Jika tab aktif adalah tab `/list` (atau bukan halaman detail), tampilkan state kosong/status list yang sesuai tanpa menampilkan hasil pelamar dari tab sebelumnya.

## Minor Decisions Made by Designer (Verify During Review)
1. **Default toggle Standby Multi-Tab OFF (`false`) saat pertama kali update**, dengan pilihan target `2..5` (default `5`) agar pengguna lama tetap mendapatkan alur 1-tab sampai mengaktifkan checkbox baru tersebut.
2. **Suara notifikasi `"found"` tetap berbunyi 1x saat tab baru masuk detail**, menandakan kuota standby bertambah (mengikuti pengaturan toggle suara yang sudah ada).
3. **Jika di tab background ternyata halaman detail bukan SLTA (`!st.isSltaDetail`)**, tetap jalankan guard aman (`stopAutoSlta`) seperti perilaku existing karena filter SLTA sudah dipasang sebelum klik.
4. **Penanganan tab yang baru saja di-Start ketika sudah berada di `/detail`:** tab tersebut langsung dianggap slot detail #1, masuk antrean OCR (jika belum ter-handle), dan jika `standbyListUrl` belum diketahui, ekstensi menunggu sampai pengguna masuk ke `/list` (atau memakai URL base `/portal/verification/verifikator/...` yang diturunkan dari URL `/detail` dengan membuang akhiran `/detail`).

## Left to the Builder
- Mekanisme penyimpanan & pemulihan DOM snapshot per-tab (`cloneNode(true)` / re-attach event listener tombol copy/TMS pada card di `#sltaQuickResults`) agar seluruh tombol interaktif (klik copy alasan TMS, isi textarea, dll.) tetap berfungsi penuh saat dipulihkan dari `tabResultsCache` ke tab aktif.
- Penentuan `standbyListUrl` fallback dari URL `/detail` (menghapus suffix `/detail`) apabila Auto SLTA dinyalakan pertama kali saat tab aktif sudah terlanjur berada di `/detail`.
- Guard terhadap tab yang ditutup saat `sendTabMessageSafe` atau `fetch` OCR sedang berjalan (abaikan gracefully tanpa memicu `stopAutoSlta`).
- Unit test `.mjs` yang memverifikasi:
  1. Pembukaan tab baru background hingga maksimal 5 tab di window yang sama (`active: false`).
  2. Eksklusi NIK/No. Register yang sedang terbuka di tab lain dalam `getCombinedExcludeLists()`.
  3. Antrean serial OCR background + promosi prioritas tab aktif.
  4. Pemulihan instan `tabResultsCache` saat `tabs.onActivated` dan respawn otomatis saat `tabs.onRemoved`.
  5. Perilaku `stopAutoSlta` (berhenti roam, mempertahankan cache hasil tab yang sudah jadi).
