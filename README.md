# Verdok CPNS Kemenkum 2026 Co-Pilot

Asisten Verifikator CPNS Kementerian Hukum RI T.A. 2026 berbasis **Chrome Extension (Side Panel)** + **Local Open-Source OCR Server** (`RapidOCR` + `PyMuPDF` + `OpenCV`).

> **Jaminan Keamanan & Privasi:**
> - **READ-ONLY (TIDAK PERNAH AUTO-SUBMIT):** Extension tidak pernah mengklik tombol Simpan/Submit/MS/TMS di SSCASN. Semua keputusan final tetap di tangan Verifikator.
> - **100% LOKAL & OFFLINE:** Tidak butuh API Key berbayar. Semua PDF/gambar diproses di RAM laptopmu (`127.0.0.1:8765`) dan tidak pernah dikirim ke server luar atau disimpan permanen ke disk.

---

## Cara Install & Pakai (2 Menit)

### 1. Pasang Chrome Extension
1. Buka Google Chrome, ketik di address bar: `chrome://extensions/`
2. Aktifkan **Developer mode** (pojok kanan atas).
3. Klik **Load unpacked** → pilih folder:
   `/home/asus/Verif CPNS 2026/verdok-copilot/extension`
4. Pin ikon **Verdok CPNS Kemenkum 2026 Co-Pilot** di toolbar Chrome.
5. Klik ikonnya untuk membuka **Side Panel** di sebelah portal SSCASN.

### 2. Jalankan Local OCR Server (Opsional — untuk Scan PDF/Gambar Otomatis)
Buka terminal dan jalankan:
```bash
cd "/home/asus/Verif CPNS 2026/verdok-copilot/ocr-server"
./start.sh
```
Begitu berjalan, indikator di pojok kanan atas Side Panel akan berubah menjadi hijau: **`OCR: Online (Lokal)`**.

---

## Fitur Utama
1. **Tab 1 — Verifikasi Pelamar:**
   - Klik **Baca dari Halaman SSCASN** untuk menarik Tgl Lahir KTP, Tgl Lahir Ijazah, NIK, Formasi, IPK, & tautan dokumen dari halaman aktif.
   - Otomatis hitung **Batas Usia per 27 November 2026** (kebal terhadap bug hitung tanggal melamar SSCASN + deteksi selisih inputan `Tgl Lahir Ijazah` vs `KTP`).
   - Otomatis cek **Kesesuaian Prodi vs 15 Jabatan** (langsung membedakan `MS`, `PERLU KOMPULIR`, dan `TMS` sesuai sheet `KOMPULIR KUALDIK`).
   - Otomatis cek **IPK ≥ 2,75**, syarat **Cum Laude (lulus ≥ 28 Agt 2025)**, dan **cek publikasi link YouTube Disabilitas**.
2. **Tab 2 — Scan PDF/OCR Lokal:**
   - Scan dokumen langsung dari halaman SSCASN atau *drag & drop* file PDF/JPG/PNG.
   - Deteksi **corrupt**, **scan hitam-putih vs berwarna**, **buram**, **QR Code (e-meterai / Akta)**, **11 butir Surat Lamaran**, **IPK**, **kata SKL/Sementara**, dan **akreditasi**.
3. **Tab 3 — 54 Template Alasan TMS Resmi:**
   - Cari & filter berdasarkan kategori dokumen, lalu **1-klik langsung salin** ke clipboard siap `Ctrl+V` ke kolom alasan TMS SSCASN.
