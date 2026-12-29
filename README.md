# Verdok CPNS Kemenkum 2026 Co-Pilot

Asisten Verifikator CPNS Kementerian Hukum RI T.A. 2026 berbasis **Chrome Extension (Side Panel)** + **Local Open-Source OCR Server** (`RapidOCR` + `PyMuPDF` + `OpenCV`).

> **Jaminan Keamanan & Privasi:**
> - **READ-ONLY (TIDAK PERNAH AUTO-SUBMIT):** Extension tidak pernah mengklik tombol Simpan/Submit/MS/TMS di SSCASN. Semua keputusan final tetap di tangan Verifikator.
> - **100% LOKAL & OFFLINE:** Tidak butuh API Key berbayar. Semua PDF/gambar diproses di RAM laptopmu (`127.0.0.1:8765`) dan tidak pernah dikirim ke server luar atau disimpan permanen ke disk.

---

## Cara Install & Pakai (Cepat — Windows, macOS, Linux)

### 1. Clone Repository
```bash
git clone -b standard https://github.com/ihzaa/verdok-cpns-kemenkum.git
cd verdok-cpns-kemenkum
```
*(Semua 5 model OCR offline sudah termasuk di repo, tidak perlu download model manual.)*

### 2. Jalankan Local OCR Server (Otomatis Install `uv` & Python)
Pilih sesuai sistem operasi:
- **Windows:** klik 2x file **`start.bat`** (atau jalankan `.\start.bat` di PowerShell/CMD).
- **macOS:** klik 2x file **`Start-Verdok-macOS.command`** di Finder (jika muncul peringatan keamanan macOS, klik kanan → **Open**), atau jalankan `./start.sh` di Terminal.
- **Linux / WSL:** jalankan di terminal:
  ```bash
  ./start.sh
  ```

Script di atas otomatis memasang `uv` (jika belum ada), menyiapkan environment Python secara terisolasi, lalu menyalakan server lokal di `http://127.0.0.1:8765`.
*(Pertama kali jalan perlu internet 1–2 menit untuk mengunduh library Python; setelah itu 100% offline.)*

### 3. Pasang Chrome Extension (Cukup 1x)
1. Buka Google Chrome (atau Edge/Brave), ketik di address bar: `chrome://extensions/`
2. Aktifkan **Developer mode** (pojok kanan atas).
3. Klik **Load unpacked** → pilih folder **`extension`** di dalam folder hasil clone (lokasi lengkapnya juga ditampilkan di terminal saat script dijalankan).
4. Pin ikon **Verdok CPNS Kemenkum 2026 Co-Pilot** di toolbar Chrome.
5. Buka portal SSCASN (`https://*.bkn.go.id/`) lalu klik ikonnya untuk membuka **Side Panel**. Indikator pojok kanan atas akan hijau: **`OCR: Online (Lokal)`**.

> Untuk panduan lengkap (update kode, tuning RAM, troubleshooting, dan unit test), lihat [SETUP.md](SETUP.md).

### 4. Cara Update Versi Terbaru (1-Klik)
- **Lewat Extension (manual, saat OCR Server online):** klik tombol **`↻ Update`** di pojok kanan atas Side Panel → klik **`⬇ Update Sekarang`**. Jika file extension berubah, klik **`🔄 Reload Extension`** lalu tekan **`F5`** di tab SSCASN yang terbuka. *(Pengecekan update otomatis dinonaktifkan agar tidak terkena batas rate-limit GitHub API HTTP 403.)*
- **Lewat File Launcher (paling aman di Windows jika dependency berubah / server sedang jalan):**
  - **Windows:** klik 2x **`update.bat`** (otomatis menghentikan server sementara, menarik update, sinkronisasi `uv sync`, dan menyalakan ulang server jika tadi aktif)
  - **macOS:** klik 2x **`Update-Verdok-macOS.command`** di Finder (atau jalankan `./update.sh`)
  - **Linux / WSL:** jalankan `./update.sh`
- Mendukung **hasil `git clone -b standard`** (otomatis `git pull --ff-only` via HTTPS) maupun **hasil ekstrak ZIP** (otomatis download arsip commit terbaru dari GitHub tanpa menimpa `.venv/`, `logs/`, atau `data/auto_start_url.json`, serta menghapus file lama yang sudah dihapus di versi baru).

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
