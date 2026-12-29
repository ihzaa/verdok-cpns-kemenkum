# Panduan Setup — Verdok CPNS Kemenkum 2026 Co-Pilot

Panduan lengkap instalasi, konfigurasi, update, pengujian, dan troubleshooting untuk **Verdok CPNS Kemenkum 2026 Co-Pilot** (Chrome Extension + Local Open-Source OCR Server).

> **Catatan Privasi & Keamanan:**
> - **100% Lokal & Offline untuk OCR:** Server hanya bind ke `127.0.0.1:8765`. Dokumen PDF/gambar diproses di RAM (LRU cache in-memory) dan tidak pernah disimpan permanen ke disk atau dikirim ke server eksternal.
> - **Data PII Terproteksi Git:** File `data/pelamar_index.json`, `data/*.xlsx`, `data/*.csv`, dan `logs/` otomatis diabaikan oleh `.gitignore`.
> - **Pengecualian Koneksi Internet:** Fitur cek publikasi tautan YouTube Disabilitas (`POST /check-youtube`) memanggil `youtube.com/oembed`. Seluruh proses OCR & inspeksi dokumen tidak memerlukan internet.

---

## 1. Struktur Singkat Project

```text
verdok-cpns-kemenkum/
├── extension/              # Chrome Extension (Manifest V3, Side Panel, Rules Engine)
├── ocr-server/             # Local FastAPI OCR Server (RapidOCR + OpenVINO/ONNX + PyMuPDF + OpenCV)
│   ├── models/             # 5 model ONNX offline (PP-OCRv6 tiny & PP-OCRv5 mobile)
│   ├── pyproject.toml      # Definisi dependency Python
│   ├── uv.lock             # Lockfile deterministik untuk uv
│   └── start.sh            # Script starter cepat (Linux/macOS/WSL)
├── data/
│   └── rules_2026.json     # Aturan batas usia, prodi/kualdik, & template alasan TMS
├── scripts/
│   ├── generate_rules.py   # Generator rules_2026.json dari Excel template resmi
│   └── audit_report.py     # Generator laporan performa dari log audit (zero-PII)
├── start.sh                # Installer & starter 1-perintah (macOS / Linux / WSL)
├── Start-Verdok-macOS.command  # Launcher double-click Finder untuk macOS
├── start.bat               # Installer & starter double-click untuk Windows
├── update.sh               # Updater CLI (macOS / Linux / WSL / Git Bash)
├── Update-Verdok-macOS.command # Updater double-click Finder untuk macOS
├── update.bat              # Updater double-click untuk Windows
├── README.md
└── SETUP.md                # Dokumen ini
```

---

## 2. Prasyarat (Prerequisites)

Pastikan perangkat sudah memiliki komponen berikut:

| Komponen | Versi Minimum | Wajib? | Keterangan |
| --- | --- | --- | --- |
| **Git** | Terbaru | Wajib | Untuk clone & update repository |
| **Google Chrome** (atau Chromium/Edge/Brave) | Mendukung MV3 & Side Panel | Wajib | Menjalankan Chrome Extension |
| **uv** (Astral Python Manager) | Terbaru | Wajib (untuk OCR Server) | Mengelola virtualenv `.venv` & versi Python secara otomatis |
| **Python** | `>= 3.11, < 3.15` (dipin otomatis ke `3.13` via `ocr-server/.python-version`) | Wajib (diunduh otomatis oleh `uv`) | Runtime untuk `ocr-server` & `scripts/` |
| **psmisc (`fuser`)** | — | Opsional (Linux) | Dipakai `start.sh` untuk menutup proses lama di port `8765` |
| **Node.js** | `>= 18` | Opsional (Developer) | Hanya untuk menjalankan unit test extension (`extension/test_*.mjs`) |

### Instalasi `uv` (jika belum terpasang)

- **Linux / macOS / WSL:**
  ```bash
  curl -LsSf https://astral.sh/uv/install.sh | sh
  ```
  Setelah selesai, buka ulang terminal (atau jalankan `source ~/.bashrc` / `source ~/.zshrc`) lalu cek:
  ```bash
  uv --version
  ```
- **Windows (PowerShell):**
  ```powershell
  powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"
  ```

---

## 3. Langkah Setup dari Awal

> **Cara Paling Cepat (Rekomendasi untuk Pengguna Baru):**
> Setelah `git clone`, cukup jalankan launcher di root folder repository—otomatis memasang `uv` (jika belum ada), menjalankan `uv sync --frozen`, lalu menyalakan OCR server:
> - **Windows:** klik 2x `start.bat` (atau jalankan `.\start.bat`)
> - **macOS:** klik 2x `Start-Verdok-macOS.command` di Finder (klik kanan → **Open** pada kali pertama) atau jalankan `./start.sh`
> - **Linux / WSL:** jalankan `./start.sh`
>
> Setelah server aktif, lanjut langsung ke **Langkah 3 — Pasang Chrome Extension** di bawah.
> *(Di macOS Intel `x86_64`, `uv sync` otomatis melewati `openvino` dan memakai `onnxruntime`.)*

### Langkah 1 — Clone Repository & Pastikan Model ONNX Lengkap

```bash
git clone -b standard git@github.com:ihzaa/verdok-cpns-kemenkum.git
# atau via HTTPS:
# git clone -b standard https://github.com/ihzaa/verdok-cpns-kemenkum.git

cd verdok-cpns-kemenkum
```

Pastikan ke-5 file model offline ada di `ocr-server/models/`:

```bash
ls -lh ocr-server/models/
```

Daftar file yang harus ada:
1. `PP-OCRv6_det_tiny.onnx` (Tier-1 fast detector)
2. `PP-OCRv6_rec_tiny.onnx` (Tier-1 fast recognizer)
3. `ch_PP-OCRv5_det_mobile.onnx` (Tier-2 precision detector)
4. `latin_PP-OCRv5_rec_mobile.onnx` (Tier-2 precision recognizer)
5. `ch_ppocr_mobile_v2.0_cls_mobile.onnx` (Orientation classifier)

---

### Langkah 2 — Install Dependency & Jalankan Local OCR Server

1. Masuk ke folder `ocr-server` dan sinkronkan environment dari `uv.lock`:
   ```bash
   cd ocr-server
   uv sync
   ```
   Perintah ini akan membuat `.venv/` lokal dan menginstal seluruh dependency (`fastapi`, `uvicorn`, `pymupdf`, `opencv-python-headless`, `rapidocr`, `openvino`, `onnxruntime`, `httpx`, dll.).

2. Jalankan server lokal di `http://127.0.0.1:8765`:

   - **Linux / macOS / WSL (disarankan):**
     ```bash
     chmod +x start.sh
     ./start.sh
     ```
     Untuk mode development (auto-reload saat kode Python diubah):
     ```bash
     ./start.sh --reload
     # atau
     ./start.sh --dev
     ```

   - **Windows (PowerShell / CMD) atau tanpa `start.sh`:**
     ```powershell
     uv run uvicorn main:app --host 127.0.0.1 --port 8765 --log-level warning
     ```

3. Tunggu sampai warmup selesai dan muncul baris log seperti berikut di terminal:
   ```text
   [verdok-ocr] Ready: backend=openvino (fast=2w, precision=1w) warmed in 1450ms
   ```
   *(Di CPU non-Intel atau jika OpenVINO tidak tersedia, server otomatis fallback ke `onnxruntime`.)*

4. Verifikasi server aktif via endpoint `/health`:
   ```bash
   curl http://127.0.0.1:8765/health
   ```
   Pastikan respons mengandung `"status": "ok"`.

---

### Langkah 3 — Pasang Chrome Extension

1. Buka Google Chrome, ketik di address bar:
   ```text
   chrome://extensions/
   ```
2. Aktifkan toggle **Developer mode** di pojok kanan atas.
3. Klik tombol **Load unpacked**.
4. Pilih folder `extension` di dalam repository ini (misalnya `/path/ke/verdok-cpns-kemenkum/extension`).
5. Klik ikon puzzle (Extensions) di toolbar Chrome lalu **Pin** ekstensi **Verdok CPNS Kemenkum 2026 Co-Pilot**.
6. Buka halaman portal SSCASN (`https://*.bkn.go.id/`), lalu klik ikon ekstensi untuk membuka **Side Panel**.
7. Pastikan indikator di pojok kanan atas Side Panel berwarna hijau: **`OCR: Online (Lokal)`**.

---

## 4. Alur Update Kode (1-Klik & Manual)

### Cara Paling Mudah (Rekomendasi)
- **Dari Side Panel Extension (manual):** saat OCR Server online, klik **`↻ Update`** di pojok kanan atas → **`⬇ Update Sekarang`**. Jika kode extension berubah, klik **`🔄 Reload Extension`** lalu tekan **`F5`** pada tab SSCASN yang terbuka. *(Pengecekan update otomatis dinonaktifkan agar tidak terkena rate-limit GitHub API HTTP 403.)*
- **Dari Launcher (direkomendasikan di Windows jika library Python berubah):**
  - **Windows:** klik 2x `update.bat`
  - **macOS:** klik 2x `Update-Verdok-macOS.command` di Finder (atau `./update.sh`)
  - **Linux / WSL:** jalankan `./update.sh`

*(Mendukung instalasi hasil `git clone -b standard` maupun hasil ekstrak ZIP tanpa menimpa `.venv/`, `logs/`, atau `data/auto_start_url.json`.)*

### Cara Manual (`git pull`)
1. Tarik update terbaru:
   ```bash
   git pull origin standard
   ```
2. **Update OCR Server** (jika ada perubahan di `ocr-server/`):
   ```bash
   cd ocr-server
   uv sync --frozen   # wajib jika pyproject.toml / uv.lock berubah
   ./start.sh
   ```
3. **Reload Chrome Extension** (jika ada perubahan di `extension/`):
   - Buka `chrome://extensions/`
   - Klik ikon **Reload (`↻`)** pada kartu **Verdok CPNS Kemenkum 2026 Co-Pilot**
   - Refresh tab portal SSCASN yang sedang dibuka (`F5` / `Ctrl+R`).

---

## 5. Konfigurasi Opsional & Fitur Lanjutan

### A. Variabel Lingkungan (Tuning RAM, Worker OCR, & Audit Log)

Server membaca variabel lingkungan berikut saat dijalankan:

| Variabel | Default | Rentang / Nilai | Fungsi |
| --- | --- | --- | --- |
| `VERDOK_FAST_WORKERS` | `2` | `1` – `4` | Jumlah worker OCR Tier-1 (`PP-OCRv6 tiny`) |
| `VERDOK_PREC_WORKERS` | `1` | `1` – `3` | Jumlah worker OCR Tier-2 presisi (`PP-OCRv5 mobile`) |
| `VERDOK_AUDIT_LOG` | `0` | `1`, `true`, `on`, `yes` | Mengaktifkan pencatatan metrik performa JSONL (zero-PII) |
| `VERDOK_AUDIT_DIR` | `<repo>/logs` | Path folder | Lokasi penyimpanan file log audit |
| `VERDOK_AUDIT_MAX_BYTES` | `15728640` (15 MB) | `>= 4096` | Batas ukuran rotasi file log sebelum backup `.1.jsonl` |

**Contoh penggunaan:**

- Untuk laptop RAM terbatas (mis. 8 GB) agar konsumsi RAM lebih hemat:
  ```bash
  VERDOK_FAST_WORKERS=1 VERDOK_PREC_WORKERS=1 ./start.sh
  ```
- Menyalakan server sambil merekam log audit performa:
  ```bash
  VERDOK_AUDIT_LOG=1 ./start.sh
  ```

### B. Indeks Data Pelamar Excel (Opsional)

Untuk mempercepat lookup NIK / No. Register (`< 10ms`) dan deteksi jenis formasi, server mendukung indeks lokal (`data/pelamar_index.json`) dari file export Excel SSCASN (`export-data_pelamar*.xlsx`) dengan salah satu cara:

1. **Upload via Side Panel** (`POST /pelamar/upload-excel`) — pilih langsung file `.xlsx` export SSCASN.
2. **Muat Excel Lokal Terbaru** (`POST /pelamar/load-latest-local`) — simpan file dengan nama mengandung `pelamar` atau `sscasn` (`.xlsx`) di `~/Downloads` atau root folder repository, lalu picu muat dari Side Panel.
3. **Sync STB (khusus environment internal)** (`POST /pelamar/sync-stb`) — memerlukan akses SSH ke host alias `stb` yang memiliki `/etc/bkn-sync-agent.env`.

### C. Membuat Laporan Audit Performa

Jika `VERDOK_AUDIT_LOG=1` diaktifkan selama sesi verifikasi, hasilkan ringkasan metrik latency & cache hit dengan:

```bash
python3 scripts/audit_report.py
# Opsional dengan path log custom:
python3 scripts/audit_report.py --log-dir /path/ke/logs
```

### D. Regenerasi Aturan & Template TMS dari Excel Resmi

Jika ada pembaruan file Excel template resmi (`Template_Penolakan_TMS_Verdok_CPNS_Kemenkum_2026_v2.xlsx`), jalankan:

```bash
python3 scripts/generate_rules.py "/path/ke/Template_Penolakan_TMS_Verdok_CPNS_Kemenkum_2026_v2.xlsx"
```

Skrip ini otomatis memperbarui **kedua file** sekaligus:
- `data/rules_2026.json`
- `extension/rules_2026.json`

Setelah selesai, **reload extension** di `chrome://extensions/`.

---

## 6. Menjalankan Unit Test (Verifikasi)

### Test OCR Server (Python `unittest`)

```bash
cd ocr-server
uv run python -m unittest discover -s . -p "test_*.py"
```

Atau jalankan satu file test tertentu (contoh cepat):

```bash
cd ocr-server
uv run python -m unittest test_pdf_page_count.py
```

### Test Chrome Extension (Node.js `>= 18`)

```bash
cd extension
node --test test_*.mjs
```

---

## 7. Troubleshooting

| Gejala / Masalah | Kemungkinan Penyebab | Solusi |
| --- | --- | --- |
| Status di Side Panel **`OCR: Offline`** | Server `ocr-server` belum jalan atau crash | Jalankan `./start.sh` di `ocr-server/` lalu uji `curl http://127.0.0.1:8765/health`. |
| `uv: command not found` | Path `~/.local/bin` belum masuk ke `PATH` | Tutup & buka ulang terminal, atau jalankan `export PATH="$HOME/.local/bin:$PATH"`. |
| `Address already in use` pada port `8765` | Masih ada instance `uvicorn` lama berjalan (atau `fuser` belum terpasang) | Linux: pasang `psmisc` (`sudo apt install psmisc`) atau hentikan manual via `pkill -f "uvicorn main:app"`. Windows: cari PID lewat `netstat -ano \| findstr 8765` lalu `taskkill /PID <PID> /F`. |
| RAM penuh / laptop terasa berat saat OCR | Worker default (`2 fast + 1 prec`) terlalu besar untuk spesifikasi laptop | Jalankan dengan `VERDOK_FAST_WORKERS=1 VERDOK_PREC_WORKERS=1 ./start.sh`. |
| Extension tidak membaca halaman SSCASN | Tab dibuka sebelum extension dipasang/di-reload, atau domain bukan `*.bkn.go.id` | Pastikan URL berada di domain `*.bkn.go.id`, reload extension di `chrome://extensions/`, lalu refresh tab SSCASN. |
| Warmup melambat atau gagal memuat OpenVINO | Arsitektur CPU / library OpenVINO tidak cocok | Server akan otomatis fallback ke `onnxruntime`. Cek field `"backend"` pada `curl http://127.0.0.1:8765/health`. |
| Cek video YouTube Disabilitas gagal (`WARN`) | Laptop sedang 100% offline / akses YouTube diblokir | Cek koneksi internet ke `youtube.com` atau verifikasi tautan secara manual di browser. |
