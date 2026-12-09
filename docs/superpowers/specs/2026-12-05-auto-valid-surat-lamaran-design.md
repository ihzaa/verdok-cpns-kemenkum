# Auto-Valid Surat Lamaran (Meterai/e-Meterai + Tanda Tangan) — Short Design

**Tanggal:** 2026-12-05  
**Ruang Lingkup:** Perubahan terfokus pada `verdok-copilot` (`ocr-server/inspector.py`, `extension/content.js`, `extension/sidepanel.js`, `extension/sidepanel.html`).

## Intent & Why
Mempercepat verifikasi dokumen **Surat Lamaran & Pernyataan** (poin #2 di halaman detail SSCASN) dengan otomatis mencentang switch **Valid** hanya ketika seluruh syarat Surat Lamaran bersih **dan** keberadaan **meterai tempel / e-meterai Rp10.000** serta **tanda tangan pelamar** (tinta hitam / TTE) terkonfirmasi secara akurat — menjaga prinsip **nol salah centang (fail-closed)** dan tetap ngebut (~15–40 ms tambahan di atas pipeline ~1,5 dtk).

## Goals, Non-Goals, Anti-Goals
- **Goals:**
  - Verifikasi akurat keberadaan **meterai tempel Rp10.000** atau **e-meterai Rp10.000** pada halaman penandatanganan Surat Lamaran.
  - Memperbaiki false-positive **TMS 2d (Scan Hitam-Putih / Fotokopi)** pada Surat Lamaran berlatar putih bersih (PDF digital atau scan bersih) yang elemen berwarnanya hanya berupa meterai/e-meterai Rp10.000 (sehingga rasio piksel berwarna seluruh halaman A4 berada di bawah 0,35% meski meterai jelas berwarna cerah), sambil tetap menandai scan fotokopi/grayscale sungguhan sebagai `TMS 2d`.
  - Verifikasi akurat keberadaan **tanda tangan pelamar** (tanda tangan basah bertinta hitam atau TTE/digital), terpisah dari teks cetak dan area meterai.
  - Gate tunggal di server (`surat_lamaran_auth.eligible_auto_valid`) yang hanya bernilai `true` jika **seluruh** aturan Surat Lamaran bersih (scan berwarna, tidak buram/corrupt, ≥ 2 halaman, tujuan Kementerian Hukum, butir pernyataan lengkap, identitas cocok e-KTP tanpa mismatch) **DAN** meterai/e-meterai (`confidence: "high"`) **DAN** tanda tangan (`confidence: "high"`, tinta hitam atau digital/TTE).
  - Otomatis men-toggle switch **Valid** khusus kartu Surat Lamaran di halaman `/detail` SSCASN saat `eligible_auto_valid === true` (dengan toggle ON/OFF di Side Panel, default ON).
  - Menampilkan status transparan di Side Panel: tercentang otomatis beserta bukti singkatnya, atau alasan jelas kenapa belum dicentang.
- **Non-Goals:**
  - Tidak men-toggle kartu dokumen lain (e-KTP, Daftar Nilai/Transkrip, Akreditasi, Disabilitas, OAP).
  - Tidak mengubah alur `SUBMIT VERIFIKASI`, `SIMPAN DRAF`, atau `Alasan Tidak Valid` (tetap 100% manual).
  - Tidak memanggil API cloud / layanan eksternal apa pun.
- **Anti-Goals:**
  - **Nol false-positive auto-Valid:** jangan pernah mencentang `Valid` bila ada keraguan, tanda tangan kosong, pena tinta biru/merah (TMS `2i`), hanya stempel biasa tanpa meterai, scan hitam-putih (`2d`), halaman terpotong (`2e`), atau beda identitas dengan e-KTP.
  - Tidak boleh melambatkan pipeline Mode Cepat SLTA (overhead target `< 50 ms` per Surat Lamaran).

## Constraints
- 100% lokal offline menggunakan stack yang sudah ada (`PyMuPDF`, `OpenCV`, `NumPy`, `RapidOCR OpenVINO`) tanpa menambah model atau dependency baru.
- Harus kompatibel dengan alur `Mode Cepat SLTA`, `Auto SLTA`, dan scan langsung dokumen Surat Lamaran dari halaman SSCASN (tidak auto-toggle jika user drag-drop file lokal sembarang di Tab 2).
- Harus menangani React/MUI switch di portal Verifikator SSCASN dengan aman dan idempoten (jika sudah `Valid`, biarkan tetap `Valid`, jangan pernah uncheck).

## Approaches Considered
1. **Pendekatan 1 — Multi-Signal Lokal Berbasis ROI Terjangkar + Fail-Closed (Dipilih):**
   - Memakai bounding box OCR yang sudah dihasilkan di pass utama (tanpa OCR ulang full-page) untuk mengunci zona TTD di halaman terakhir antara `"Hormat saya"`/`"Yang membuat pernyataan"` dan `"(NAMA PELAMAR)"`, ditambah inspeksi struktur PDF via PyMuPDF (`/Sig`, metadata Peruri/TTE), verifikasi visual+crop-OCR meterai/e-meterai, dan analisis guratan + warna tinta tanda tangan.
   - *Trade-off:* Tambahan waktu sangat kecil (~15–40 ms), 100% offline/gratis. Kasus ekstrem (misal TTD sangat pudar atau 100% menumpuk di dalam kotak meterai) sengaja tidak dicentang otomatis agar dicek manual 1 detik (lebih aman daripada salah centang).
   - *Alasan dipilih:* Satu-satunya pendekatan yang langsung siap pakai sekarang, menjaga target kecepatan ~1,5 dtk, dan memenuhi tuntutan akurasi tinggi tanpa false positive.
2. **Pendekatan 2 — Model Detektor Objek ONNX Khusus Meterai & TTD (OpenVINO):**
   - Menambah model ONNX kecil untuk deteksi kelas meterai & TTD.
   - *Trade-off:* Belum ada model pre-trained lokal khusus meterai Rp10.000 Indonesia + TTD di `models/`; butuh dataset & kalibrasi terlebih dulu.
3. **Pendekatan 3 — Hybrid Lokal + Vision LLM (VLM Lokal / Cloud API):**
   - Fallback ke VLM saat ambigu.
   - *Trade-off:* VLM lokal di CPU terlalu lambat (3–10 dtk/dokumen), sedangkan Cloud Vision API melanggar privasi berkas CPNS dan aturan 100% offline.

## Decided Details
- **Syarat Auto-Valid:** Seluruh pemeriksaan Surat Lamaran lainnya (`berwarna`, `tidak buram/corrupt`, `≥ 2 hal`, `tujuan Kemenkum`, `butir pernyataan lengkap`, `cek silang identitas vs e-KTP` bersih tanpa `TMS`/`WARN`) **wajib** bersih, ditambah konfirmasi `high` untuk meterai/e-meterai **dan** tanda tangan (tinta hitam / TTE).
- **Deteksi Meterai/e-Meterai (`inspector.py`):**
  - *e-Meterai:* struktur PDF `/Sig` / metadata Peruri + QR code di ROI TTD + teks OCR `METERAI`/`ELEKTRONIK`/`10000`/`SEPULUH RIBU` (minimal 2 sinyal kuat bersepakat).
  - *Meterai Tempel Rp10.000:* kandidat kontur persegi panjang berukuran & rasio aspek realistis di ROI TTD dengan profil warna khas Rp10.000 (magenta/pink/ungu/oranye-emas) + tekstur rapat + strip gelap hologram, dikonfirmasi crop OCR cepat pada kotak meterai atau multi-fitur visual ketat (menolak stempel tinta biasa & kotak monokrom).
- **Deteksi Tanda Tangan (`inspector.py`):**
  - *Tanda Tangan Basah:* masking teks cetak anchor (`Hormat saya`, `(NAMA)`) dan kotak meterai, ekstraksi guratan tinta gelap adaptif terhadap latar kertas, validasi ukuran/span/kompleksitas lengkung (menolak debu, garis lurus, atau blok padat), serta **uji warna tinta** (tinta biru/merah → `WARN` TMS `2i` dan batal auto-Valid).
  - *Tanda Tangan Elektronik (TTE):* deteksi tanda tangan digital PDF non-Peruri (`/Sig` BSrE/Privy/Vida/dll) atau blok QR/teks TTE terpisah dari kotak e-meterai.
- **Integrasi Ekstensi (`content.js`, `sidepanel.js`, `sidepanel.html`):**
  - `content.js` menambah aksi `SET_SURAT_LAMARAN_VALID` dengan guard ketat (hanya di `/detail`, hanya kartu Surat Lamaran dengan tepat 1 checkbox `Valid`, hanya menyalakan dari OFF → ON, tidak pernah menyentuh kartu lain atau tombol Submit).
  - `sidepanel.html` & `sidepanel.js` menambah toggle **Auto-centang Valid Surat Lamaran** (default ON, tersimpan di `chrome.storage.local`) dan menampilkan badge hasil/alasan penahanan pada kartu hasil Surat Lamaran.

## Left to the Builder
- Penyetelan presisi ambang batas geometri/warna/tekstur meterai & guratan tanda tangan serta kalibrasi terhadap variasi DPI/skala halaman (A4/F4, scan miring, scan terbalik 180° via eskalasi Tier-2).
- Pembuatan suite uji otomatis (kasus positif meterai tempel + e-meterai + TTE + sampel nyata, serta kasus adversarial negatif: tanpa TTD, tanpa meterai, tinta biru, stempel biasa, B&W, 1 halaman, beda identitas) dan benchmark latensi (< 50 ms).
