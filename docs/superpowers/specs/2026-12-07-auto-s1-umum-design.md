# Auto S-1 (Formasi Umum) — Design Doc

**Tanggal:** 2026-12-07  
**Ruang Lingkup:** `verdok-copilot` (`ocr-server/s1_transkrip.py`, `ocr-server/inspector.py`, `extension/rules_engine.js`, `extension/content.js`, `extension/sidepanel.html`, `extension/sidepanel.css`, `extension/sidepanel.js`).

## Intent & Why
Memperluas fitur **Auto & Mode Cepat** pada `verdok-copilot` (yang sebelumnya khusus SLTA Pengadministrasi Perkantoran Umum) agar mendukung verifikasi pelamar **S-1 Formasi Umum** secara **akurat, cepat, dan 100% patuh aturan CPNS Kemenkum 2026** (Pengumuman SEK.2-KP.02.01-326, Juknis Verifikasi Dokumen 2026, Bahan Verdok v2, Template Penolakan TMS v2 + KOMPULIR KUALDIK) — sambil menjaga keputusan akhir, isi keterangan TMS, refresh F5, dan klik **SUBMIT VERIFIKASI** tetap 100% manual.

## Goals, Non-Goals, Anti-Goals
- **Goals:**
  - Mode switcher **SLTA Umum | S-1 Umum** pada kartu Auto di Side Panel (default tetap `SLTA Umum`, nol regresi pada alur SLTA yang sudah berjalan).
  - Pada mode **S-1 Umum**, mendukung pilihan **Target Jabatan S-1**: **`Semua Jabatan S-1 (Umum)`** ATAU salah satu dari **11 jabatan S-1 resmi** (8 murni S-1 + 3 campuran S-1/D-IV), sekaligus men-skip kartu non-S1 (SLTA, D-III, D-IV, S-2) dan Formasi Khusus (Cum Laude, Disabilitas, OAP).
  - Memperbaiki normalisasi nama jabatan `"Penata Kelola Informatika SPBE Ahli Pertama"` vs nama panjang di `rules_2026.json` agar semua 11 jabatan S-1 cocok akurat.
  - Validasi lengkap & akurat untuk Kartu #1 (**Transkrip Nilai + Dokumen Akreditasi PT & Prodi dalam 1 PDF**) pada S-1 Formasi Umum:
    - Usia S-1 per 27 Nov 2026: **18–35 tahun** (`1991-11-27` s.d. `2008-11-27`, TMS `3p`).
    - Kesesuaian identitas e-KTP vs SSCASN vs Transkrip vs Surat Lamaran (beda tempat lahir = `INFO`, Slide 7).
    - Pemisahan analisis **halaman Transkrip** vs **halaman Akreditasi** dalam 1 PDF:
      - Warna asli (`3d`) dan pengesahan (cap basah ATAU TTE/QR digital, `3g`) dicek pada **halaman Transkrip** sendiri (bukan tertipu warna/logo sertifikat BAN-PT).
      - Bukan SKL/Transkrip Sementara (`3e`), bukan legalisir/fotokopi (`3d`), judul Transkrip/Daftar Nilai/Transkrip Akademik terkonfirmasi.
    - **IPK ≥ 2,75** (`3j`) pada SSCASN dan OCR Transkrip, serta **cek silang angka IPK SSCASN vs Transkrip** (`WARN 3k` jika beda, otomatis eskalasi Tier-2 untuk cegah typo OCR).
    - **Kesesuaian Kualifikasi Pendidikan / Prodi & Jenjang** terhadap 11 jabatan S-1 + daftar **KOMPULIR KUALDIK** (`3l`/`3m` TMS, Kompulir = `WARN`), plus cek silang Prodi yang terbaca di Transkrip PDF vs SSCASN.
    - **Akreditasi PT & Prodi (Formasi Umum — peringkat bebas):**
      - Deteksi kelengkapan **PT (Institusi)** dan **Prodi (Program Studi)** via pola SK BAN-PT (`/PT/` vs `/S/`), LAM-PT, dan Bianglala (`4a`).
      - Deteksi sumber resmi BAN-PT / Bianglala / LAM-PT / Kementerian (`4c`).
      - Evaluasi rentang masa berlaku terhadap `tgl_lulus`/`tahun_lulus` (dari SSCASN/Excel/Transkrip) **termasuk toleransi jeda akreditasi** (`MS` tercakup / jeda; `WARN 4b` jika di luar rentang atau tidak terbaca).
    - Deteksi indikasi **Lulusan PT Luar Negeri (PTLN)** (`WARN` cek penyetaraan ijazah/konversi IPK `3q` & akreditasi `4f`).
  - Memakai ulang penuh pipeline **Surat Lamaran & Pernyataan** (Auto-Valid fail-closed + Auto-select TMS dropdown) dan preferensi **keep PDF viewers open (`autoClose: false`) + auto-expand KTP accordion**.
  - Fail-closed **Auto-Valid Transkrip+Akreditasi S-1** (hanya menyalakan toggle Valid jika seluruh syarat S-1 + Transkrip + IPK + Prodi + Akreditasi PT & Prodi + masa berlaku 100% terkonfirmasi tanpa satu pun `TMS`/`WARN`).
  - Guarded **Auto-Pilih Alasan Tidak Valid** (dropdown `<mat-select>` SSCASN saja, tidak pernah mengisi textarea) hanya untuk kasus jelas `TMS` (`3e`, `3d`, `3j`, `3l`, `3m`, `3p`, `4a` pada PDF 1 halaman tanpa akreditasi).
  - Menjaga kecepatan tinggi lewat pipelined parallel scan, perluasan embedded-text fast path pada sertifikat BAN-PT digital, dan menghindari eskalasi Tier-2 yang sia-sia.
- **Non-Goals:**
  - Tidak mengotomatisasi Formasi Khusus (Cum Laude, Disabilitas, OAP), D-III, D-IV, atau S-2.
  - Tidak memanggil API eksternal / BAN-PT online (tetap 100% lokal & offline).
- **Anti-Goals:**
  - **TIDAK PERNAH** klik `SUBMIT VERIFIKASI`, `SIMPAN DRAF`, auto-fill textarea TMS, atau auto-close PDF viewer.
  - **Nol false-positive Auto-Valid** pada Transkrip+Akreditasi S-1 dan **nol false-TMS** pada kasus ambigu (jeda akreditasi, beda IPK karena OCR, Kompulir Kualdik, atau file gagal load).

## Constraints
- Chrome Extension Manifest V3 + Local FastAPI/OpenVINO OCR Server (`127.0.0.1:8765`), 100% offline.
- Harus 100% backward-compatible dengan Auto SLTA, Mode Cepat SLTA, dan seluruh 123 unit test eksisting (59 Python + 64 Extension).
- Tidak mengganggu server OCR yang sedang berjalan saat pengembangan.

## Approaches Considered
1. **Pendekatan A — Unified Mode Switcher (`SLTA Umum` | `S-1 Umum`) + Modul Khusus `s1_transkrip.py` (Dipilih):**
   - Menambah modul lokal `ocr-server/s1_transkrip.py` (dipanggil dari `inspector.py` saat `doc_type == "transkrip"`) yang memisahkan halaman Transkrip vs halaman Akreditasi, memvalidasi IPK/Prodi/PTLN/Pengesahan-TTE/Akreditasi PT+Prodi+Masa Berlaku+Jeda dalam <15ms di atas hasil OCR/embedded text yang sudah ada.
   - Di ekstensi, memperluas kartu Auto dengan toggle `SLTA Umum | S-1 Umum` dan dropdown opsional Target Jabatan S-1 (Semua S-1 atau 1 dari 11 jabatan), memakai ulang pipeline paralel, `EXPAND_KTP_SECTION`, `SET_DOC_VALID`, `SET_SURAT_LAMARAN_VALID`, dan `SELECT_DOC_TMS_REASON`.
   - *Trade-off:* Menambah 1 modul Python terfokus dan memperluas state orchestrator di `sidepanel.js`/`content.js`.
   - *Alasan dipilih:* Paling akurat (aturan S-1 terisolasi & mudah diuji), paling cepat (reuse 100% OpenVINO pool + embedded text PDF), dan paling nyaman di UX (1 tempat untuk SLTA & S-1 tanpa duplikasi UI).
2. **Pendekatan B — Auto S-1 Hanya Filter & Baca Biodata Tanpa Validasi Akreditasi/IPK di OCR:**
   - Lebih cepat dibuat, tetapi verifikator tetap harus baca manual IPK, kecocokan Prodi, kelengkapan PT+Prodi, dan masa berlaku akreditasi pada setiap peserta. Ditolak karena kurang akurat & kurang menghemat waktu.

## Decided Details
- Default mode saat install/update tetap `SLTA Umum`; user klik pill `S-1 Umum` kapan pun siap.
- Target Jabatan S-1 default `Semua Jabatan S-1 (Umum)`, bisa dikunci ke 1 dari 11 jabatan S-1 agar filter SSCASN langsung menampilkan jabatan yang diinginkan.
- Pada 3 jabatan campuran S-1/D-IV, kartu/detail berjenjang `D-IV` dilewati/dijeda agar mode ini murni **S-1 Formasi Umum**.
- `reference_json` pada `/analyze` menerima field opsional tambahan (`ipk`, `prodi`, `jabatan`, `tgl_lulus`, `tahun_lulus`) dengan backward compatibility penuh.
