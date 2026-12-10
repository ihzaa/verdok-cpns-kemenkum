# Mode Cari Pasti MS S-1 (Strict OCR + Akreditasi Inline MS + Bisa Berbarengan Cari TMS) — Short Design Doc

**Tanggal:** 2026-12-10  
**Ukuran Perubahan:** Perubahan kecil (*small change*)  
**Ruang Lingkup:** `verdok-copilot` (OCR Server + Extension)
- `ocr-server/s1_transkrip.py`, `ocr-server/doc_highlighter.py`, `ocr-server/test_s1_transkrip.py`, `ocr-server/test_doc_highlighter.py`
- `extension/rules_engine.js`, `extension/sidepanel.html`, `extension/sidepanel.css`, `extension/sidepanel.js`
- `extension/test_s1_rules.mjs`, `extension/test_s1_tms_hunt.mjs`, `extension/test_auto_notif_sound.mjs`

---

## 1. Intent & Why

Saat memverifikasi pelamar **S-1 Formasi Umum**, saat ini `verdok-copilot` hanya menyediakan mode berburu **🎯 Cari TMS Cepat S-1** (`#chkS1TmsHunt`). Verifikator juga membutuhkan mode berburu **✅ Cari Pasti MS S-1** yang **ketat (*strict*)** — memastikan OCR membaca dengan jelas **Jabatan ↔ Jurusan/Prodi**, **IPK**, **Tanggal Lulus vs masa berlaku SS Akreditasi** (atau **keterangan Terakreditasi inline** pada Transkrip), **keaslian/cap/TTE**, **e-KTP**, dan **Surat Lamaran** — sehingga kerja verifikator jauh lebih ringan:
- Pelamar yang ragu-ragu (`WARN`, OCR tidak terbaca/kosong, tanggal berlaku SS akreditasi tidak sesuai tanggal lulus, atau syarat lain belum pasti) langsung **auto-tutup & looping** ke pelamar berikutnya tanpa menyentuh form SSCASN.
- Jika pelamar hanya mengunggah Transkrip (tanpa SS/sertifikat akreditasi terpisah) **tetapi pada Transkrip tertulis keterangan Terakreditasi/BAN-PT/LAM-PT**, syarat akreditasinya dianggap **MS** (bukan `WARN 4a`), sambil tetap wajib dicek lengkap Jabatan↔Jurusan/Prodi, IPK, keaslian/cap/TTE, e-KTP, dan Surat Lamaran.
- Opsi **Cari Pasti MS S-1** dapat dicentang **sendirian** maupun **berbarengan** dengan **🎯 Cari TMS Cepat S-1**, sehingga dalam mode gabungan ekstensi berhenti hanya pada kasus **Pasti TMS** atau **Pasti MS** dan otomatis me-skip kasus abu-abu (`WARN`).

---

## 2. Goals, Non-Goals & Anti-Goals

- **Goals:**
  1. **UI Independen & Dapat Dicentang Berbarengan (`sidepanel.html` + `sidepanel.css`):**
     - Menambah kotak hijau `#wrapS1MsHunt` tepat di bawah `#wrapS1TmsHunt` (hanya tampil di mode **S-1 Umum**, tersembunyi di SLTA):
       - Centang utama `#chkS1MsHunt` (default **OFF**, tersimpan di `s1MsHuntEnabled`): **✅ Cari Pasti MS S-1** *(strict OCR bertingkat • auto-tutup & looping jika ragu/non-MS)* + badge counter skip `#s1MsHuntCounterBadge`.
       - Sub-centang di `#wrapS1MsHuntOptions` (tampil saat `#chkS1MsHunt` ON, keduanya default **ON** & tersimpan di `chrome.storage.local`):
         - `#chkS1MsHuntStrictProdiIpk` (`s1MsHuntStrictProdiIpk`): **Wajib OCR Transkrip terbaca jelas** — Prodi, IPK cocok SSCASN, serta Tanggal Lulus cocok masa berlaku SS Akreditasi (atau keterangan Terakreditasi inline di Transkrip).
         - `#chkS1MsHuntStrictLamaran` (`s1MsHuntStrictLamaran`): **Surat Lamaran wajib lolos Auto-Valid penuh** (Meterai/e-Meterai + TTD tinta hitam + 5 data & tujuan bersih).
     - Kedua kotak (**Cari TMS** & **Cari Pasti MS**) sepenuhnya independen: bisa ON salah satu atau ON keduanya berbarengan.
  2. **Aturan Akreditasi Inline MS & Tanggal Lulus Eksak (`ocr-server/s1_transkrip.py` + `doc_highlighter.py`):**
     - **Keterangan Terakreditasi Inline = MS Akreditasi (non-Cum Laude S-1 Umum):**
       - Tambah guard anti-negasi pada `detect_inline_accreditation` agar frasa `"Tidak Terakreditasi"` / `"Belum Terakreditasi"` / `"Non-Terakreditasi"` **tidak** pernah dianggap terakreditasi inline.
       - Saat `not akred_info["has_akred_doc"]` dan `akred_inline_detected` True (non-Cum Laude): emit `severity: "MS"`, `tms_id: ""`, judul `"Keterangan Akreditasi Inline Terbaca di Transkrip (MS Akreditasi)"`.
       - `doc_highlighter.py` menyorot baris keterangan akreditasi inline dengan warna hijau (`MS`, `"MS Akred Inline"`).
       - Transkrip 1 halaman **polos** tanpa keterangan terakreditasi tetap **`TMS 4a`** (dan Cum Laude tetap wajib akreditasi PT & Prodi Unggul/A terpisah).
     - **Tanggal Lulus Eksak untuk SS Akreditasi (`has_akred_doc === true`):**
       - Perkuat `_GRAD_LABEL_RE` agar mencakup variasi umum (`lulus pada tanggal`, `graduated on/date`).
       - Ekspos `checks["akred_grad_used"]` (`YYYY-MM-DD` / `YYYY` / `""`) dan `checks["akred_grad_exact"]` (`bool`).
       - Saat SS/sertifikat akreditasi dilampirkan, kecocokan tanggal berlaku tetap wajib diverifikasi terhadap tanggal lulus (bila tanggal SS tidak mencakup tanggal lulus / `expired_or_mismatch` / `same_year` / `unverified` → `WARN 4b`, pasti ditolak oleh Auto-Valid & Cari Pasti MS).
  3. **Evaluator Strict MS di `extension/rules_engine.js` (Fail-Closed):**
     - `evaluateS1TranskripAutoValid`:
       - Menerima dua jalur sah akreditasi S-1 Umum: **(A) SS/Sertifikat Akreditasi terpisah** (`akred_present`, PT/Prodi hadir, sumber resmi, **tanggal lulus eksak `YYYY-MM-DD`** mencakup masa berlaku `valid`/`jeda` tanpa fallback tahun-saja, nama PT & Prodi cocok) **ATAU** **(B) Keterangan Terakreditasi Inline** (`!akred_present && akred_inline_detected`).
       - Di kedua jalur, tetap wajib Usia 18–35 bersih tanpa konflik KTP/Ijazah, **Jabatan sesuai Jurusan/Prodi MS**, IPK ≥ 2,75 & cocok, Transkrip berwarna/asli + judul + cap/TTE/exempt PT, identitas cocok e-KTP, dan nol `TMS`/`WARN`.
     - `evaluateS1BiodataStrictMsPrecheck({ usiaChecks, prodiCheck, ipkCheck, tglKtp, tglIjazah })`: cek 0 ms sebelum buka PDF — wajib Usia MS tanpa konflik KTP/Ijazah, Jabatan↔Prodi SSCASN MS (bukan TMS/Kompulir `WARN`), IPK SSCASN MS (≥ 2,75).
     - `evaluateS1StrictMsTranskrip({ usiaChecks, prodiCheck, prodiOcrCheck, ipkCheck, transkripData, ktpRef, sscasnIdentity, tglLulusRef, strictProdiIpk })`: tahap fail-fast Transkrip — wajib lolos `evaluateS1TranskripAutoValid`, nol `TMS`/`WARN`, dan saat `strictProdiIpk` ON:
       - Wajib `checks.prodi_found` terisi, `checks.prodi_matches_ref === true`, dan `prodiOcrCheck.severity === "MS"` (Jabatan ↔ Jurusan pada Transkrip benar-benar terbaca OCR & cocok!).
       - Wajib `checks.ipk_matches_ref === true` (IPK terbaca OCR & sama persis dengan SSCASN!).
       - Jika melampirkan SS/sertifikat akreditasi (`checks.akred_present === true`): wajib **`checks.grad_date_found` (`YYYY-MM-DD`) terbaca jelas oleh OCR Transkrip**, `checks.akred_ranges.length > 0`, dan `checks.akred_validity` bernilai `"valid"` atau `"jeda"` (jika tanggal lulus tak terbaca OCR atau tanggal berlaku SS tidak sesuai → **ragu → skip!**).
       - Jika tidak melampirkan SS akreditasi (`!checks.akred_present`): wajib `checks.akred_inline_detected === true` (terakreditasi inline → MS akreditasi, sambil seluruh cek Jabatan/Prodi/IPK/cap/warna/identitas tetap ketat!).
     - `evaluateS1StrictMs(...)`: tahap final seluruh 3 dokumen — wajib `docFetchFailed === false`, `ktpData` OK & bukan corrupt & nol `TMS`/`WARN` & tanpa mismatch & identitas utama e-KTP terkonfirmasi cocok (`nik === "match"` atau `nama === "match" && tgl_lahir === "match"` saat referensi tersedia), `evaluateS1StrictMsTranskrip` lolos, serta Surat Lamaran OK & bukan corrupt & nol `TMS` (dan saat `strictLamaran` ON wajib lolos `evaluateSuratLamaranAutoValid` penuh dengan nol `WARN`).
  4. **Pipeline Fail-Fast Bertingkat di `sidepanel.js` (Opsi 1):**
     - **Tahap 1 — Biodata 0 ms:** jika Cari TMS ON & biodata TMS → **HIT TMS**. Jika Cari MS ON & biodata gagal precheck MS: langsung **auto-skip 0 ms** (kecuali Cari TMS 1-halaman juga ON, lanjut khusus cek 1-halaman `<5ms`).
     - **Tahap 2 — Jumlah Halaman Transkrip ~5 ms:** ambil PDF Transkrip saja → `/pdf-page-count`.
       - Jika hanya Cari TMS ON (`tmsOn && !msOn`): perilaku lama 100% utuh (`2+` hal skip `<5ms` zero OCR; `1` hal OCR Transkrip → `TMS` HIT, inline MS → skip).
       - Jika Cari MS ON (`msOn`) dan biodata sudah gagal precheck MS (`!canStillBeMs`, khusus saat `tmsOn && want1Page`): `2+` hal skip `<5ms`, `1` hal OCR khusus cek `TMS 4a`.
       - Jika Cari MS ON (`msOn`) dan biodata MS (`canStillBeMs`): **baik `1` halaman maupun `2+` halaman** lanjut ke Tahap 3 OCR Transkrip (agar Transkrip 1 halaman yang punya keterangan Terakreditasi inline juga bisa ketemu sebagai **Pasti MS**, sementara 1 halaman polos langsung kena `TMS 4a` → HIT TMS jika `tmsOn` atau skip jika MS-only!).
     - **Tahap 3 — OCR Transkrip Saja (sebelum KTP & Lamaran):** jalankan `/analyze` Transkrip + rekonsiliasi Kompulir & inline-MS graceful fallback (jika server belum di-restart).
       - Jika Cari TMS juga ON & muncul temuan `severity === "TMS"` pada Transkrip → langsung **HIT TMS**.
       - Jika gagal `evaluateS1StrictMsTranskrip` (ragu/`WARN`/Prodi, IPK, atau Tanggal Lulus tak terbaca/tanggal SS akreditasi tidak cocok) → **auto-skip langsung** tanpa membuka modal Surat Lamaran maupun OCR e-KTP.
     - **Tahap 4 — Scan KTP + Surat Lamaran Paralel (`runQuickS1Check` dengan `deferPageMutations: true`):** hanya jalan saat Transkrip lolos 100% strict! Reuse blob & hasil OCR Transkrip.
       - Jika lolos `evaluateS1StrictMs` → **HIT Pasti MS**: bunyikan chime khusus `"ms_found"`, jalankan `commitPageActions()` (auto-centang Valid + arsir stabilo), berhenti menunggu klik Submit manual.
       - Jika Cari TMS juga ON & ditemukan `TMS` jelas → **HIT TMS**: bunyikan `"tms_found"`, jalankan `commitPageActions()` (auto-pilih dropdown TMS + stabilo), berhenti.
       - Jika ragu / `WARN` / gagal ambil dokumen → **JANGAN panggil `commitPageActions()`**, langsung auto-tutup (`EXIT_DETAIL_TO_LIST`, `source: "hunt"`) & looping!
  5. **Notifikasi Suara & Status Jelas:**
     - Variasi nada `"ms_found"` pada `scheduleTlingChime` (berbeda dari `"tms_found"` dan `"found"`), plus teks `#lblAutoNotifSound` mengikuti mode aktif (TMS saja / MS saja / TMS atau Pasti MS).
- **Non-Goals:**
  - Tidak mengubah perilaku mode **SLTA Umum**, Formasi Khusus (Cum Laude/Disabilitas/OAP), atau klik manual tombol `⚡ Mode Cepat S-1` selain konsistensi aturan akreditasi inline MS & tanggal lulus eksak.
  - Tidak mengubah kecepatan `<5ms` zero OCR untuk `2+` halaman saat hanya `#chkS1TmsHunt` yang dicentang.
- **Anti-Goals:**
  - **TIDAK PERNAH** klik `SUBMIT VERIFIKASI`, `SIMPAN DRAF`, atau mengisi textarea penolakan otomatis.
  - **TIDAK PERNAH** mencentang toggle Valid, mengubah dropdown Alasan Tidak Valid, atau menggambar arsir stabilo pada pelamar yang akhirnya di-skip.
  - **TIDAK PERNAH** meloloskan `"Tidak Terakreditasi"` / `"Belum Terakreditasi"` sebagai akreditasi inline MS, atau meloloskan SS akreditasi lewat fallback tahun-saja tanpa tanggal lulus eksak.
  - **TIDAK PERNAH** auto-skip diam-diam saat OCR Server offline/mati (tetap jeda otomatis).

---

## 3. Constraints

- Chrome Extension Manifest V3 + Local FastAPI/PyMuPDF OCR Server (`127.0.0.1:8765`), 100% lokal & offline.
- Server OCR sedang berjalan saat pengembangan — ekstensi juga menyertakan rekonsiliasi ringan untuk finding inline akreditasi agar tetap bekerja *graceful* bahkan sebelum `./start.sh` di-restart.
- Nol regresi pada seluruh unit test Python & Extension eksisting.

---

## 4. Approaches Considered

1. **Opsi 1 — Fail-Fast Bertingkat: Biodata (0 ms) → Transkrip dulu → baru KTP & Lamaran *(Dipilih)***
   - *Trade-off:* Perputaran skip jauh lebih cepat karena pelamar yang gagal/ragu di Biodata (0 ms) atau OCR Transkrip/Akreditasi langsung ditutup tanpa membuka modal PDF Surat Lamaran maupun OCR e-KTP; nol mutasi DOM SSCASN saat skip. Pada pelamar yang akhirnya HIT Pasti MS, waktu total ~1–1,5 dtk lebih lama dibanding paralel 3 dokumen sekaligus.
2. **Opsi 2 — Pre-Filter Biodata/Halaman lalu Paralel 3 Dokumen Sekaligus**
   - *Trade-off:* Lebih cepat ~1–1,5 dtk pada pelamar yang HIT Pasti MS, tetapi lebih lambat pada setiap pelamar yang di-skip karena tetap membuka modal Surat Lamaran dan menjalankan 3 OCR sekaligus meski Transkrip sudah gagal/`WARN`.

**Alasan Pilihan:** Pengguna memilih Opsi 1 sesuai rekomendasi karena saat berburu pelamar Pasti MS strict, mayoritas pelamar akan di-skip sehingga memutus proses sedini mungkin memberi efisiensi terbesar.

---

## 5. Decided Details & Builder Scope

- **Sudah Diputuskan:**
  - Pendekatan Opsi 1 (Fail-Fast Bertingkat) di mode S-1 Umum.
  - Standar Pasti MS strict menyeluruh: Usia, Jabatan↔Jurusan/Prodi (terbaca OCR & cocok), IPK (terbaca OCR & cocok), Tanggal Lulus (terbaca OCR & cocok rentang berlaku SS Akreditasi — bila tidak cocok otomatis ditolak/skip), keaslian/cap/TTE, e-KTP, dan Surat Lamaran.
  - Transkrip tanpa SS akreditasi terpisah yang memuat keterangan Terakreditasi/BAN-PT/LAM-PT inline dianggap **MS terkait akreditasi**, sambil tetap dicek penuh Jabatan↔Jurusan/Prodi dan seluruh syarat MS lainnya (termasuk pada Transkrip 1 halaman saat Cari Pasti MS aktif).
  - Bisa dicentang independen maupun berbarengan dengan **🎯 Cari TMS Cepat S-1**.
- **Diserahkan ke Implementer (*Builder*):**
  - Guard anti-negasi `detect_inline_accreditation`, penguatan `_GRAD_LABEL_RE`, ekspos `akred_grad_used`/`akred_grad_exact`, dan update highlighter hijau `"MS Akred Inline"`.
  - Helper rekonsiliasi bersama (Kompulir + graceful inline-MS fallback) untuk `runQuickS1Check` & probe hunting, `deferPageMutations` + `commitPageActions()`, manajemen reset `s1HuntSkipped*`, serta pembaruan seluruh unit test Python & JS.
