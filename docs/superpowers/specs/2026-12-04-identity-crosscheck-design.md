# Desain: Cek Silang Identitas Berbasis e-KTP (Mode Cepat & OCR)

**Tanggal:** 2026-12-04  
**Ruang Lingkup:** Perubahan kecil–menengah pada `verdok-copilot` (OCR Server + Chrome Extension).

## 1. Tujuan & Alasan
Verifikator CPNS Kemenkum 2026 sehari-hari menggunakan **Mode Cepat SLTA** untuk memeriksa pelamar satu per satu. Bagian yang paling sering dicek berulang adalah kesesuaian identitas (**Tanggal Lahir, Tempat Lahir, Nama, NIK**) antara **e-KTP** (sebagai patokan data paling benar / *source of truth*), **inputan SSCASN**, **Transkrip/Daftar Nilai**, dan **Surat Lamaran & Pernyataan**.

- **Goal:** Mengekstrak identitas dari e-KTP, Transkrip/Daftar Nilai (SLTA & PT), dan Surat Lamaran & Pernyataan, lalu mencocokkannya otomatis ke patokan e-KTP — dengan fokus utama memastikan **Mode Cepat SLTA** akurat, cepat, dan mudah dibaca.
- **Non-Goal:** Tetap 100% read-only (tidak pernah auto-submit SSCASN) dan 100% lokal offline (tanpa API eksternal/berbayar).
- **Anti-Goal:** False-positive `TMS` akibat perbedaan penulisan minor atau typo 1 huruf dari OCR (misalnya `KAB. BANDUNG` vs `BANDUNG`). Ketidakcocokan identitas selalu ditandai sebagai `WARN` (cek visual) agar keputusan akhir tetap di verifikator.

## 2. Pendekatan yang Dipertimbangkan
1. **Opsi A (Dipilih) — Ekstraksi & Cross-Check Terpusat di Server + Auto-OCR e-KTP di Mode Cepat**  
   Server (`inspector.py`) mengekstrak `identity` dan menjalankan `cross_check_identity` terhadap referensi e-KTP. Mode Cepat ikut men-scan gambar e-KTP di halaman sebagai patokan utama (+~1–2 detik) dan menampilkan tabel perbandingan identitas.
2. **Opsi B — Bandingkan ke Teks KTP di Halaman SSCASN saja (Tanpa Auto-OCR e-KTP)**  
   Lebih hemat 1–2 detik, tetapi tidak mendeteksi jika gambar e-KTP asli pelamar berbeda dari teks di SSCASN.

**Keputusan:** **Opsi A**, karena gambar e-KTP adalah data paling benar dan pengguna hanya mengandalkan Mode Cepat dalam operasional harian.

## 3. Rancangan Teknis

### A. Ekstraksi Halaman & Excel (`extension/content.js`, `ocr-server/pelamar_store.py`)
- `content.js`: Tambah ekstraksi `nama`, `tempat_lahir_ktp`, `tempat_lahir_ijazah` dari halaman detail SSCASN (via regex teks halaman & `readTableField`).
- `pelamar_store.py`: Simpan `tempat_lahir_ktp` dan `tempat_lahir_ijazah` jika tersedia di file Excel pelamar.

### B. Ekstraksi & Cross-Check Identitas (`ocr-server/inspector.py`, `ocr-server/main.py`)
- `extract_identity(doc_type, full_text)` mengembalikan `{ nik, nama, tempat_lahir, tgl_lahir }`:
  - **`ktp`**: NIK 16 digit, Nama (label `Nama`), Tempat & Tanggal Lahir (label `Tempat/Tgl Lahir` atau pola `KOTA, DD-MM-YYYY`).
  - **`transkrip` / `transkrip_slta`**: Nama (label `Nama` / `Nama Peserta Didik` / `Nama Mahasiswa`), Tempat & Tanggal Lahir (label `Tempat, Tanggal Lahir` / `Tempat dan Tanggal Lahir` / `TTL` atau pola `Kota, DD Bulan YYYY`).
  - **`surat_lamaran`**: Nama, NIK 16 digit, Tempat & Tanggal Lahir (label pada header biodata Surat Lamaran & Surat Pernyataan).
- `cross_check_identity(doc_type, doc_identity, reference)`:
  - **Tanggal Lahir:** Exact match (`YYYY-MM-DD`). Beda → `WARN` (mencantumkan tanggal patokan e-KTP vs dokumen).
  - **NIK:** Exact 16-digit match (untuk `ktp` vs SSCASN dan `surat_lamaran` vs e-KTP). Beda → `WARN`.
  - **Tempat Lahir:** Normalisasi huruf besar + hapus prefix `KAB.`, `KABUPATEN`, `KOTA`, `ADM.` + tanda baca; cocok jika exact, substring, atau `SequenceMatcher >= 0.80`. Beda → `WARN`.
  - **Nama:** Normalisasi huruf besar + hapus gelar umum (`S.H.`, `S.Kom.`, `A.Md.`, dll) + tanda baca; cocok jika exact atau `SequenceMatcher >= 0.85`. Beda → `WARN`.
  - Jika suatu field tidak terbaca oleh OCR di dokumen, tidak dianggap mismatch (hanya dicatat `-` / tidak terbaca).
- `main.py`: `/analyze` menerima field opsional `reference_json: str = Form("")` dan mengembalikan `identity` + `cross_check` di JSON response (sekaligus menambahkan temuan mismatch/match ke `findings`).

### C. Mode Cepat SLTA & Tab 2 (`extension/sidepanel.js`, `extension/sidepanel.html`, `extension/sidepanel.css`)
- Mode Cepat SLTA berjalan 4 tahap:
  1. `[1/4]` Baca biodata SSCASN & cek Usia SLTA.
  2. `[2/4]` Scan gambar **e-KTP** dari halaman (`docType: "ktp"`). Data OCR e-KTP menjadi patokan utama (dengan fallback ke data KTP SSCASN untuk field yang tidak terbaca OCR), lalu langsung dicek kesesuaiannya dengan data SSCASN (`Tgl Lahir KTP`, `Tgl Lahir Ijazah`, `NIK`, `Nama`, `Tempat Lahir`).
  3. `[3/4]` Scan **Daftar Nilai SLTA** (`docType: "transkrip_slta"`) dengan `reference_json` patokan e-KTP.
  4. `[4/4]` Scan **Surat Lamaran & Pernyataan** (`docType: "surat_lamaran"`) dengan `reference_json` patokan e-KTP.
- Tampilkan **Kartu Ringkasan Perbandingan Identitas** (tabel ringkas: `e-KTP` | `SSCASN` | `Transkrip` | `Lamaran` untuk baris `NIK`, `Nama`, `Tempat Lahir`, `Tgl Lahir` dengan status `✓` / `⚠️` / `-`).
- Tab 2 (Scan OCR satuan) juga otomatis menyertakan `reference_json` dari data aktif di Tab 1.

## 4. Verifikasi
- Unit test Python (`pytest` / script test) untuk `extract_identity` dan `cross_check_identity` mencakup variasi OCR KTP, Daftar Nilai SLTA, Transkrip PT, Surat Lamaran, normalisasi `KAB.`/`KOTA`, gelar nama, dan perbedaan tanggal lahir.
- Uji endpoint `/analyze` lokal dan cek sintaks JS (`node --check`).
