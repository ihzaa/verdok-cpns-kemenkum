# Mode Cari TMS Cepat S-1 (Transkrip 1 Halaman + Biodata Instan) — Short Design Doc

**Tanggal:** 2026-12-07  
**Ukuran Perubahan:** Perubahan kecil (*small change*)  
**Ruang Lingkup:** `verdok-copilot`
- `ocr-server/inspector.py`, `ocr-server/main.py`, `ocr-server/test_s1_transkrip.py`
- `extension/sidepanel.html`, `extension/sidepanel.css`, `extension/sidepanel.js`
- `extension/content.js`
- `extension/test_s1_tms_hunt.mjs` (unit test baru)

---

## 1. Intent & Why

Saat memverifikasi **S-1 Formasi Umum**, verifikator sering ingin berburu kasus **TMS yang paling cepat dan pasti** terlebih dulu — khususnya pelamar yang file PDF Transkrip-nya hanya **1 halaman** (karena S-1 Umum wajib menggabungkan Transkrip + bukti Akreditasi dalam 1 PDF, sehingga 1 halaman hampir pasti tidak melampirkan akreditasi / **TMS `4a`**), serta TMS yang sudah langsung terlihat dari biodata SSCASN (Usia >35/<18 thn, IPK <2,75, Prodi TMS).

Saat ini, [`runQuickS1Check`](file:///home/asus/Verif%20CPNS%202026/verdok-copilot/extension/sidepanel.js#L2050-L2714) selalu mengunduh & menjalankan OCR penuh pada **3 dokumen** (e-KTP + Transkrip/Akreditasi multi-halaman + Surat Lamaran) lalu berhenti menunggu klik manual. Dengan mode **Cari TMS Cepat S-1**, ekstensi fokus mengecek **Transkrip (dan biodata)** terlebih dulu tanpa OCR e-KTP/Lamaran, otomatis menutup pelamar non-target dan looping mencari pelamar S-1 lain sampai ketemu target TMS.

---

## 2. Goals, Non-Goals, Anti-Goals

- **Goals:**
  1. Menambah opsi centang khusus di panel mode **S-1 Umum** (tersembunyi di mode SLTA, default **OFF** agar alur normal S-1 & SLTA tidak berubah):
     - Centang utama: **🎯 Cari TMS Cepat S-1 (Fokus Transkrip • auto-tutup & looping jika bukan target)** (`#chkS1TmsHunt`, default OFF).
     - Sub-centang target (tampil saat centang utama ON, keduanya default ON & tersimpan di `chrome.storage.local`):
       - **Transkrip 1 halaman** (`#chkS1TmsHunt1Page`): cek jumlah halaman PDF Transkrip dulu tanpa OCR (via `POST /pdf-page-count` PyMuPDF ~5 ms, dengan fallback aman jika server belum di-restart).
       - **TMS Biodata instan** (`#chkS1TmsHuntBiodata`): Usia S-1 >35/<18 thn (`3p`), IPK SSCASN <2,75 (`3j`), atau Prodi jelas TMS (`3l`/`3m`, bukan Kompulir `WARN`) — dicek 0 ms sebelum buka PDF.
  2. **Fokus Transkrip dulu (e-KTP & Surat Lamaran sekunder):** saat mode ini ON dan Auto S-1 masuk ke `/detail`:
     - Jika biodata instan kena TMS (dan sub-centang biodata ON) → langsung **STOP** & jalankan scan lengkap [`runQuickS1Check`](file:///home/asus/Verif%20CPNS%202026/verdok-copilot/extension/sidepanel.js#L2050-L2714).
     - Jika biodata aman & sub-centang 1 halaman ON → buka/ambil **PDF Transkrip saja** (tidak expand/OCR e-KTP, tidak buka/OCR Surat Lamaran), lalu cek jumlah halamannya.
     - Jika `page_count === 1` → **STOP** di pelamar ini & jalankan scan lengkap [`runQuickS1Check`](file:///home/asus/Verif%20CPNS%202026/verdok-copilot/extension/sidepanel.js#L2050-L2714) dengan memanfaatkan ulang blob PDF Transkrip yang sudah terunduh (auto-pilih *Alasan Tidak Valid*, arsir stabilo, dan tunggu verifikator cek visual & Submit manual).
     - Jika bukan target (mis. `page_count >= 2`) → catat pelamar ke daftar skip agar tidak dibuka ulang, lalu **otomatis tutup pelamar & kembali ke list** (klik tombol `Close`/`Tutup` halaman SSCASN + konfirmasi dialog keluar bila ada, fallback `location.reload()` jika tombol tidak tersedia/tidak berpindah).
  3. **Looping berkelanjutan di list:** selama Auto S-1 + Cari TMS Cepat S-1 aktif, jika seluruh kartu S-1 di halaman list saat ini sudah dilewati, otomatis tekan tombol **Refresh** SSCASN untuk mengambil batch pelamar berikutnya (mengikuti mekanisme fast-claim & batas pengaman `AUTO_LIST_REFRESH_MAX_SWEEPS`).
- **Non-Goals:**
  - Tidak berlaku untuk mode SLTA Umum, Formasi Khusus (Cum Laude/Disabilitas/OAP), D-III, D-IV, atau S-2.
  - Tidak menjalankan OCR pada PDF Transkrip 2+ halaman untuk pelamar yang di-skip.
  - Tidak mengubah perilaku klik manual tombol `⚡ Mode Cepat S-1` (auto-tutup & looping hanya aktif saat **Auto S-1** dinyalakan).
- **Anti-Goals:**
  - **TIDAK PERNAH** klik `SUBMIT VERIFIKASI`, `SIMPAN DRAF`, atau mengisi textarea keterangan TMS otomatis.
  - **TIDAK PERNAH** salah klik tombol `Close` milik modal PDF viewer atau tombol aksi berbahaya saat menutup halaman detail.
  - **TIDAK PERNAH** diam-diam men-skip pelamar jika PDF Transkrip gagal diunduh atau jumlah halamannya tidak terbaca (*fail-safe*: berhenti & jalankan pemeriksaan normal agar tidak kehilangan kasus TMS atau masuk loop error).

---

## 3. Constraints

- Chrome Extension Manifest V3 + Local FastAPI/PyMuPDF OCR Server (`127.0.0.1:8765`), 100% lokal & offline.
- Server OCR sedang aktif berjalan selama pengembangan — tidak boleh dihentikan paksa; ekstensi harus tetap bekerja *graceful* bila `POST /pdf-page-count` belum tersedia (404 sebelum `./start.sh` di-restart) lewat fallback parser halaman PDF ringan / `/analyze`.
- Nol regresi pada seluruh unit test Python & Extension eksisting.

---

## 4. Approaches Considered

1. **Opsi 1 — Cari TMS Instan Tanpa OCR Saat Skip (Biodata 0 ms + Cek Jumlah Halaman Transkrip ~5 ms via PyMuPDF) *(Dipilih)***
   - *Trade-off:* Paling cepat (~1–2 detik per pelamar non-target), nol beban OCR untuk pelamar yang di-skip, dan klik `Close` menjaga filter S-1 tetap terpasang; konsekuensinya pelamar Transkrip ≥2 halaman yang ternyata TMS (hitam-putih/SKL/tanpa akreditasi) ikut dilewati.
2. **Opsi 2 — Cari Semua TMS Transkrip S-1 (Pakai OCR Transkrip 2+ Halaman)**
   - *Trade-off:* Menangkap lebih banyak variasi TMS Transkrip, tetapi jauh lebih lambat (~3–6 detik per pelamar non-target) karena setiap PDF multi-halaman tetap di-OCR.
3. **Opsi 3 — Hybrid (Opsi 1 + 1 Sub-Centang Opsional "OCR Transkrip 2+ Hal")**
   - *Trade-off:* Lebih fleksibel, tetapi menambah opsi UI dan cabang logika yang belum dibutuhkan sekarang.

**Alasan Pilihan:** Pengguna memilih Opsi 1 sesuai tujuan utama berburu TMS paling mudah dan cepat (Transkrip 1 halaman + TMS biodata instan) dengan perputaran pelamar maksimal dan UI ringkas.

---

## 5. Decided Details & Builder Scope

- **Sudah Diputuskan:**
  - Pendekatan Opsi 1: centang khusus S-1 Umum (default OFF), fokus Transkrip dulu (e-KTP & Lamaran sekunder hanya jalan saat HIT), auto-tutup/kembali ke list dan looping terus saat bukan target, berhenti untuk cek visual & Submit manual saat HIT.
  - Kedua sub-centang target (`Transkrip 1 halaman` dan `TMS Biodata instan`) tersedia di bawah centang utama dan default ON.
- **Diserahkan ke Implementer (*Builder*):**
  - Detail implementasi endpoint `POST /pdf-page-count` (PyMuPDF `fitz.open` + dukungan `image/*` = 1 hal) dan fallback JS jika endpoint 404.
  - Detail `EXIT_DETAIL_TO_LIST` di `content.js` (reuse `isDetailPageCloseButton`, deteksi dialog konfirmasi keluar aman, timeout fallback ke `location.reload()`).
  - Pengelolaan daftar skip khusus hunting (`s1HuntSkippedKeys` + sinkronisasi `closedSkippedApplicants` + reset counter saat Stop/Reset) serta jeda pengaman jika kedua sub-centang dimatikan.
  - Penambahan unit test komprehensif Python & Node (`test_s1_tms_hunt.mjs`).
