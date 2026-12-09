# Desain: Kaca Pembesar Cepat (Windows-Style Magnifier) di PDF Viewer

**Tanggal:** 2026-12-09  
**Skala pekerjaan:** Perubahan kecil (*small change*) — 1 endpoint render halaman PDF RAM-only di `ocr-server`, 1 proxy message di `extension/background.js`, dan UI lensa kaca pembesar inline di `extension/content.js` + test.

---

## 1. Tujuan & Latar Belakang (*Intent & Why*)

Saat memverifikasi berkas CPNS di portal SSCASN, kotak PDF viewer bawaan cukup sempit sehingga detail penting (tulisan tangan angka nilai, NIP, stempel, tanda tangan, meterai) sulit dibaca cepat tanpa berkali-kali klik `+`/`-` lalu scroll ulang. Verifikator membutuhkan tombol kaca pembesar cepat tepat di bar atas PDF viewer yang bekerja seperti **Windows Magnifier (mode Lens)** — lensa kotak melayang yang mengikuti kursor mouse secara tajam — sambil tetap mempertahankan Side Panel Verdok Co-Pilot dan tombol **Valid / Tidak Valid** SSCASN terlihat di layar.

## 2. Goals, Non-Goals & Anti-Goals

- **Goals:**
  - Tombol cepat `🔍 Kaca Pembesar` muncul di bar atas PDF viewer (`.verdok-hl-bar`) di sebelah `Arsir: ON` / `Asli`, dan **otomatis tersedia di semua PDF viewer** pada halaman `/detail` (baik saat highlight aktif maupun saat belum/tidak diarsir).
  - Saat diklik, kotak PDF viewer beralih secara **inline** ke kanvas halaman PDF hasil render HD yang tetap bisa di-scroll normal (termasuk multi-halaman), dengan **lensa kaca pembesar kotak melayang** yang mengikuti kursor mouse.
  - Mengikuti dokumen yang sedang aktif (`Arsir: ON` maupun `Asli`), serta mendukung perpindahan `Arsir: ON` ↔ `Asli` dan tombol lompat halaman (`Hal 1` / `Hal 2`) saat mode kaca pembesar aktif.
  - Pengaturan pembesaran cepat (`2x`, `3x`, `4x` + tombol `+/-`, shortcut `+`/`-`, atau `Shift + Scroll`) dan keluar cepat via tombol `Esc` atau klik ulang tombol `🔍`.
- **Non-Goals:**
  - Tidak menyimpan gambar/PDF pelamar ke disk.
  - Tidak mengklik tombol aksi/verifikasi SSCASN (tetap 100% read-only helper).
  - Tidak memakai library eksternal/CDN.
- **Anti-Goals:**
  - Jangan pernah menutupi tombol `[X]` pink bawaan SSCASN (`margin-right: 38px` pada `.verdok-hl-bar` tetap dijaga).
  - Jangan merusak `getViewerBaseUrl()` / `dataset.verdokOriginalUrl` (pengambilan PDF untuk OCR harus selalu mengembalikan URL asli).
  - Jangan memicu `closePdfViewer`, Age Guard, atau loop `MutationObserver`.
  - Jangan menyisakan kebocoran memori (bersihkan cache/URL saat viewer ditutup, ganti dokumen, atau `beforeunload`).

## 3. Batasan Teknis (*Constraints*)

- PDF SSCASN dirender di dalam `<iframe>` / `<embed>` plugin PDF bawaan Chrome sehingga pikselnya tidak dapat di-sample langsung oleh CSS/DOM.
- Halaman SSCASN berjalan di HTTPS (`verifikasi-sscasn.bkn.go.id`), sehingga panggilan ke server lokal `http://127.0.0.1:8765` wajib melalui proxy `chrome.runtime.sendMessage` di `extension/background.js` (menghindari blokir Mixed Content / Private Network Access).
- Server lokal wajib memproses **100% di RAM** (`Cache-Control: no-store`, nol tulis disk) dan cepat (~25–40 ms per halaman).

## 4. Pendekatan yang Dipertimbangkan (*Approaches*)

1. **Opsi 1 — Inline di Kotak PDF + Render HD via Server Lokal PyMuPDF (Dipilih):**
   - `content.js` membaca bytes PDF aktif (terarsir atau asli), mengirimnya via `background.js` ke endpoint baru `POST /render-pdf-pages` di `ocr-server/main.py` (PyMuPDF ~220 DPI), lalu menampilkan halaman HD inline di atas/menggantikan kotak viewer dengan lensa kotak melayang ala Windows Magnifier.
   - *Trade-off:* Menyentuh backend kecil (`ocr-server`) + ekstensi dan bergantung pada server lokal (yang memang selalu aktif saat memakai Co-Pilot; tersedia fallback pesan/capture jika server mati). Dipilih karena hasil zoom `3x–4x` tetap **tajam HD** untuk tulisan tangan/stempel dan **tidak menutupi** Side Panel maupun tombol Valid/TMS.
2. **Opsi 2 — Inline via Screenshot Tab (`chrome.tabs.captureVisibleTab`):**
   - Memotret layar 1x tanpa backend.
   - *Trade-off:* Lebih sedikit perubahan, tetapi hasil zoom `2.5x–4x` **pecah/buram** untuk tulisan kecil dan tidak mengikuti scroll multi-halaman. Ditolak.
3. **Opsi 3 — Pop-up Layar Besar (Lightbox) + Render HD + Lensa:**
   - Bidang pandang lebih lega, tetapi menutupi halaman SSCASN sehingga menambah langkah tutup-modal sebelum klik Valid/TMS. Ditolak sebagai mode utama.

## 5. Keputusan Desain & Rincian Implementasi

- **Backend (`ocr-server/main.py`):** Tambah `POST /render-pdf-pages` (menerima upload PDF + parameter `dpi` default `220`, `max_pages` default `8`), merender tiap halaman di RAM dengan PyMuPDF (`get_pixmap`) menjadi JPEG/WebP kualitas tinggi base64 + dimensi `width`/`height` + `total_pages`, dengan header `Cache-Control: no-store`.
- **Proxy (`extension/background.js`):** Tambah handler pesan `RENDER_PDF_PAGES` yang meneruskan PDF base64 ke `http://127.0.0.1:8765/render-pdf-pages`.
- **Frontend (`extension/content.js`):**
  - Pastikan setiap PDF viewer terlihat di `/detail` memiliki bar `.verdok-hl-bar` dengan tombol `🔍` (terintegrasi rapi dengan tombol `Arsir: ON` / `Asli` dan lompat halaman bila ada).
  - Saat `🔍` aktif: tampilkan stage inline tepat di posisi `viewerEl` (sembunyikan `iframe` sementara tanpa menghapusnya dari DOM agar `getViewerBaseUrl()` dan state SSCASN tetap utuh), render halaman-halaman HD, dan tampilkan lensa kotak melayang `position: fixed` mengikuti kursor (tidak terpotong tepi kotak PDF).
  - Cache hasil render di memori JS per URL aktif (berbatas kecil, dibersihkan saat cleanup/unload) agar klik buka-tutup `🔍` kedua kalinya instan (0 ms).
  - Jika server lokal tidak merespons, tampilkan notifikasi singkat non-intrusif di bar dan biarkan PDF viewer tetap normal.

### Pilihan Default dari Builder (*Builder Calls*)
- Ukuran lensa default ~`340×210 px` dengan bingkai gelap + indikator zoom (`2.5x`) di sudut lensa agar terasa familier seperti Windows Magnifier.
- Level zoom default `2.5x` dengan pilihan cepat `2x` / `3x` / `4x` di bar + shortcut keyboard `+` / `-` / `Shift+Scroll` + `Esc` untuk tutup.
- Render memakai JPEG kualitas `90` di `220 DPI` (tajam untuk tulisan tangan/stempel sekaligus jauh lebih ringan dan cepat daripada PNG mentah).
