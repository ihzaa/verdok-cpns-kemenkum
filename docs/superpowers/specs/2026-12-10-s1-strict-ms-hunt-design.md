# Mode Cari Pasti MS S-1 (Strict OCR + Bisa Berbarengan Cari TMS) — Short Design Doc

**Tanggal:** 2026-12-10  
**Ukuran Perubahan:** Perubahan kecil (*small change*)  
**Ruang Lingkup:** `verdok-copilot/extension` (nol perubahan backend OCR Python)
- `extension/rules_engine.js`
- `extension/sidepanel.html`, `extension/sidepanel.css`, `extension/sidepanel.js`
- `extension/test_s1_rules.mjs`, `extension/test_s1_tms_hunt.mjs`, `extension/test_auto_notif_sound.mjs` (penambahan test suite)

---

## 1. Intent & Why

Saat memverifikasi pelamar **S-1 Formasi Umum**, saat ini `verdok-copilot` hanya menyediakan mode berburu **🎯 Cari TMS Cepat S-1** (`#chkS1TmsHunt`). Verifikator juga membutuhkan mode berburu **✅ Cari Pasti MS S-1** yang **ketat (*strict*)** — memastikan OCR membaca dengan jelas jurusan/Prodi, IPK, akreditasi, e-KTP, dan Surat Lamaran sesuai seluruh syarat MS — sehingga verifikator bisa bekerja jauh lebih ringan:
- Pelamar yang ragu-ragu (`WARN`, OCR tidak terbaca/kosong, atau gagal memenuhi syarat ketat) langsung **auto-tutup & looping** ke pelamar berikutnya tanpa menyentuh form SSCASN.
- Opsi **Cari Pasti MS S-1** dapat dicentang **sendirian** maupun **berbarengan** dengan **🎯 Cari TMS Cepat S-1**, sehingga dalam mode gabungan ekstensi berhenti hanya pada kasus **Pasti TMS** atau **Pasti MS** dan otomatis me-skip kasus abu-abu (`WARN`).

---

## 2. Goals, Non-Goals & Anti-Goals

- **Goals:**
  1. **UI Independen & Dapat Dicentang Berbarengan (`sidepanel.html` + `sidepanel.css`):**
     - Menambah kotak hijau `#wrapS1MsHunt` tepat di bawah `#wrapS1TmsHunt` (hanya tampil di mode **S-1 Umum**, tersembunyi di SLTA):
       - Centang utama `#chkS1MsHunt` (default **OFF**, tersimpan di `s1MsHuntEnabled`): **✅ Cari Pasti MS S-1** *(strict OCR bertingkat • auto-tutup & looping jika ragu/non-MS)* + badge counter skip `#s1MsHuntCounterBadge`.
       - Sub-centang di `#wrapS1MsHuntOptions` (tampil saat `#chkS1MsHunt` ON, keduanya default **ON** & tersimpan di `chrome.storage.local`):
         - `#chkS1MsHuntStrictProdiIpk` (`s1MsHuntStrictProdiIpk`): **Prodi & IPK wajib terbaca jelas di OCR Transkrip & cocok SSCASN** (menutup celah `prodi_matches_ref === null` / `ipk_matches_ref !== true`).
         - `#chkS1MsHuntStrictLamaran` (`s1MsHuntStrictLamaran`): **Surat Lamaran wajib lolos Auto-Valid penuh** (Meterai/e-Meterai + TTD tinta hitam + 5 data & tujuan bersih).
     - Kedua kotak (**Cari TMS** & **Cari Pasti MS**) sepenuhnya independen: bisa ON salah satu atau ON keduanya berbarengan.
  2. **Evaluator Strict MS di `rules_engine.js` (Fail-Closed):**
     - `evaluateS1BiodataStrictMsPrecheck({ usiaChecks, prodiCheck, ipkCheck, tglKtp, tglIjazah })`: cek 0 ms sebelum buka PDF — wajib Usia MS tanpa konflik KTP/Ijazah, Prodi SSCASN MS (bukan TMS/Kompulir `WARN`), IPK SSCASN MS (≥ 2,75).
     - `evaluateS1StrictMsTranskrip({ usiaChecks, prodiCheck, prodiOcrCheck, ipkCheck, transkripData, ktpRef, sscasnIdentity, strictProdiIpk })`: tahap fail-fast Transkrip — wajib lolos `evaluateS1TranskripAutoValid`, nol `TMS`/`WARN`, dan saat `strictProdiIpk` ON wajib `checks.prodi_found` terisi + `checks.prodi_matches_ref === true`, `checks.ipk_matches_ref === true`, serta `prodiOcrCheck.severity === "MS"`.
     - `evaluateS1StrictMs({ usiaChecks, prodiCheck, prodiOcrCheck, ipkCheck, ktpData, transkripData, lamaranData, ktpRef, sscasnIdentity, docFetchFailed, strictProdiIpk, strictLamaran })`: tahap final seluruh 3 dokumen — wajib `docFetchFailed === false`, `ktpData` OK & bukan corrupt & nol `TMS`/`WARN` & tanpa mismatch & identitas utama e-KTP terkonfirmasi cocok (`nik === "match"` atau `nama === "match" && tgl_lahir === "match"` saat referensi tersedia), `evaluateS1StrictMsTranskrip` lolos, serta Surat Lamaran OK & bukan corrupt & nol `TMS` (dan saat `strictLamaran` ON wajib lolos `evaluateSuratLamaranAutoValid` penuh dengan nol `WARN`).
  3. **Pipeline Fail-Fast Bertingkat di `sidepanel.js` (Opsi 1):**
     - **Tahap 1 — Biodata 0 ms:** jika Cari TMS ON & biodata TMS → **HIT TMS**. Jika Cari MS ON & biodata gagal precheck MS: langsung **auto-skip 0 ms** (kecuali Cari TMS 1-halaman juga ON, lanjut khusus cek 1-halaman `<5ms`).
     - **Tahap 2 — Jumlah Halaman Transkrip ~5 ms:** ambil PDF Transkrip saja → `/pdf-page-count`.
       - Jika `pageCount <= 1`: bila Cari TMS (1 hal polos) ON → OCR Transkrip saja (`TMS` → **HIT TMS**, selain itu → **auto-skip**); bila tidak → langsung **auto-skip `<5ms`** (nol OCR).
       - Jika `pageCount >= 2` dan biodata sudah gagal precheck MS → **auto-skip `<5ms`** (nol OCR).
     - **Tahap 3 — OCR Transkrip Saja (sebelum KTP & Lamaran):** untuk pelamar biodata MS + `pageCount >= 2`, jalankan `/analyze` Transkrip + rekonsiliasi padanan Kompulir resmi (`isOfficialMsEquivalentPair`).
       - Jika Cari TMS juga ON & muncul temuan `severity === "TMS"` pada Transkrip → langsung **HIT TMS** (bonus tanpa kerja ganda!).
       - Jika gagal `evaluateS1StrictMsTranskrip` (ragu/`WARN`/Prodi atau IPK tidak terbaca) → **auto-skip langsung** tanpa membuka modal Surat Lamaran maupun expand/OCR e-KTP.
     - **Tahap 4 — Scan KTP + Surat Lamaran Paralel (`runQuickS1Check` dengan `deferPageMutations: true`):** hanya jalan saat Transkrip lolos 100% strict! Reuse blob & hasil OCR Transkrip (zero OCR ganda).
       - Jika lolos `evaluateS1StrictMs` → **HIT Pasti MS**: bunyikan chime khusus `"ms_found"`, jalankan `commitPageActions()` (auto-centang Valid + arsir stabilo sesuai preferensi user), berhenti menunggu klik Submit manual.
       - Jika Cari TMS juga ON & ditemukan `TMS` jelas di hasil penuh → **HIT TMS**: bunyikan `"tms_found"`, jalankan `commitPageActions()` (auto-pilih dropdown TMS + stabilo), berhenti menunggu verifikator.
       - Jika ragu / `WARN` / gagal ambil dokumen → **JANGAN panggil `commitPageActions()`**, langsung catat ke daftar skip hunt + `EXIT_DETAIL_TO_LIST` (`source: "hunt"`) & looping!
  4. **Notifikasi Suara & Status Jelas:**
     - Tambah variasi nada `"ms_found"` pada `scheduleTlingChime` (berbeda dari `"tms_found"` dan `"found"`), plus update teks `#lblAutoNotifSound` agar mencerminkan mode aktif (TMS saja / MS saja / TMS atau Pasti MS).
- **Non-Goals:**
  - Tidak mengubah perilaku mode **SLTA Umum**, Formasi Khusus, atau klik manual tombol `⚡ Mode Cepat S-1`.
  - Tidak mengubah perilaku saat hanya `#chkS1TmsHunt` yang dicentang (tetap `<5ms` zero OCR pada Transkrip ≥2 halaman).
  - Tidak mengubah backend Python `ocr-server` (semua sinyal OCR yang dibutuhkan sudah tersedia di output `/analyze` & `/pdf-page-count`).
- **Anti-Goals:**
  - **TIDAK PERNAH** klik `SUBMIT VERIFIKASI`, `SIMPAN DRAF`, atau mengisi textarea penolakan otomatis.
  - **TIDAK PERNAH** mencentang toggle Valid, mengubah dropdown Alasan Tidak Valid, atau menggambar arsir stabilo pada pelamar yang akhirnya di-skip.
  - **TIDAK PERNAH** auto-skip diam-diam saat OCR Server offline/mati (jika server offline/network error, jeda Auto S-1 dengan pesan jelas agar tidak melompati seluruh antrean).

---

## 3. Constraints

- Chrome Extension Manifest V3 + Local OCR Server (`127.0.0.1:8765`), 100% lokal & offline.
- Nol regresi pada seluruh unit test JS (`extension/test_*.mjs`) maupun Python (`ocr-server/test_*.py`).
- Reuse total mekanisme `EXIT_DETAIL_TO_LIST`, `s1HuntSkippedNiks`/`Regs`, refresh batch habis, dan guard `S1_HUNT_MAX_UNCHANGED_REFRESHES` & `S1_HUNT_STUCK_EXIT_MS` yang sudah teruji.

---

## 4. Approaches Considered

1. **Opsi 1 — Fail-Fast Bertingkat: Biodata (0 ms) → Transkrip dulu → baru KTP & Lamaran *(Dipilih)***
   - *Trade-off:* Perputaran skip jauh lebih cepat karena pelamar yang gagal/ragu di Biodata (0 ms), Transkrip 1 hal (~5 ms), atau OCR Transkrip/Akreditasi langsung ditutup tanpa membuka modal PDF Surat Lamaran maupun OCR e-KTP; nol mutasi DOM SSCASN saat skip. Pada pelamar yang akhirnya HIT Pasti MS, waktu total ~1–1,5 dtk lebih lama dibanding paralel 3 dokumen sekaligus.
2. **Opsi 2 — Pre-Filter Biodata/Halaman lalu Paralel 3 Dokumen Sekaligus**
   - *Trade-off:* Lebih cepat ~1–1,5 dtk pada pelamar yang HIT Pasti MS, tetapi lebih lambat pada setiap pelamar yang di-skip karena tetap membuka modal Surat Lamaran dan menjalankan 3 OCR sekaligus meski Transkrip sudah gagal/`WARN`.

**Alasan Pilihan:** Pengguna memilih Opsi 1 sesuai rekomendasi karena saat berburu pelamar Pasti MS strict, mayoritas pelamar akan di-skip sehingga memutus proses sedini mungkin memberi efisiensi terbesar.

---

## 5. Decided Details & Builder Scope

- **Sudah Diputuskan:**
  - Pendekatan Opsi 1 (Fail-Fast Bertingkat) di mode S-1 Umum.
  - Standar Pasti MS benar-benar strict (OCR wajib membaca jelas Prodi & IPK cocok SSCASN, akreditasi valid/jeda & cocok, e-KTP bersih, Surat Lamaran lolos penuh; bila ragu langsung skip).
  - Bisa dicentang independen maupun berbarengan dengan **🎯 Cari TMS Cepat S-1**.
- **Diserahkan ke Implementer (*Builder*):**
  - Ekstraksi helper rekonsiliasi padanan Prodi/Akreditasi Kompulir agar dipakai bersama antara `runQuickS1Check` dan Tahap 3 probe tanpa duplikasi logika.
  - Pengelolaan reset `s1HuntSkippedNiks`/`Regs`/`Count` saat target hunting diubah (mis. baru menyalakan MS Hunt setelah sebelumnya menjalankan TMS Hunt saja, atau mematikan seluruh mode hunt) tanpa merusak test eksisting.
  - Penambahan `deferPageMutations` + `commitPageActions()` pada `runQuickS1Check`, pembedaan error server offline (`pause`) vs dokumen korup/tidak terbaca (`skip` di mode MS-only), serta penambahan unit test komprehensif di `test_s1_rules.mjs`, `test_s1_tms_hunt.mjs`, dan `test_auto_notif_sound.mjs`.
