# Document Visual Highlighting ("Arsir") & Comprehensive MS/TMS Rules Audit — Design Doc

**Tanggal:** 2026-12-07  
**Ruang Lingkup:** `verdok-copilot`
- Backend: `ocr-server/doc_highlighter.py` (baru), `ocr-server/inspector.py`, `ocr-server/s1_transkrip.py`, `ocr-server/surat_lamaran_auth.py`, `ocr-server/surat_lamaran_fields.py` (dipertahankan & dipakai ulang penuh), `ocr-server/main.py`
- Extension: `extension/content.js`, `extension/sidepanel.html`, `extension/sidepanel.css`, `extension/sidepanel.js`, `extension/rules_engine.js`
- Operasional: Restart proses live `ocr-server` (`uvicorn` pada `127.0.0.1:8765`) setelah verifikasi penuh agar menggantikan proses lama (6 Des).

---

## 1. Intent & Why

Saat memverifikasi dokumen pelamar CPNS Kementerian Hukum T.A. 2026 dengan cepat (Mode Cepat / Auto SLTA & Auto S-1), verifikator berisiko melewatkan kesalahan krusial (misalnya Surat Lamaran yang ternyata ditujukan ke **Kepala Badan Pusat Statistik**, bukan Kementerian Hukum RI) karena:
1. Proses server OCR yang aktif masih versi lama (6 Des) di mana frasa `"Panitia Seleksi ASN"` meloloskan tujuan surat sebagai `MS`.
2. Beberapa celah validasi MS/TMS pada aturan Tujuan Surat Lamaran, Akreditasi Prodi, Disabilitas, dan OAP belum terkunci ketat atau belum menampilkan kutipan nilai hasil bacaan OCR di Side Panel.
3. Viewer PDF Surat Lamaran otomatis melompat ke halaman 2 (meterai & TTD) sehingga halaman 1 (`Yth./Kepada`, biodata, 5 field formasi/pendidikan) tidak langsung terlihat, dan tidak ada penanda visual pada dokumen yang memperlihatkan apa saja yang dibaca/divalidasi sistem.

Fitur ini mengatasi keduanya sekaligus:
- **Audit & perketat aturan MS/TMS** untuk seluruh jenis dokumen sesuai Juknis Verifikasi Dokumen CPNS Kemenkum 2026, Bahan Verdok v2, dan Template Penolakan TMS v2 — membangun langsung di atas modul eksisting (termasuk 5-field checker `surat_lamaran_fields.py`).
- **Arsir stabilo visual ("diarsir") langsung pada semua dokumen yang tampil di SSCASN** (PDF & e-KTP) + **kutipan singkat nilai terbaca di Side Panel**, agar verifikator dapat membaca dan ikut memvalidasi syarat MS/TMS di waktu yang sama — dengan tetap **cepat, akurat, 100% lokal di RAM, dan 100% read-only**.

---

## 2. Goals, Non-Goals, Anti-Goals

### Goals
- **Audit & Perbaikan Aturan MS/TMS Menyeluruh (Semua Dokumen):**
  1. **Surat Lamaran & Pernyataan (`surat_lamaran`):**
     - **Mempertahankan & memakai ulang penuh `surat_lamaran_fields.py`** (cek 5 field: `pendidikan`, `perguruan_tinggi`, `jenis_kebutuhan`, `jabatan`, `penempatan` beserta `checks.lamaran_fields`, `cache_key`, dan `buildSuratLamaranRef` di `sidepanel.js` — tanpa duplikasi temuan `2f`!).
     - Ekstrak khusus blok alamat tujuan (`Yth.` / `Kepada` s.d. `di <kota>` / `Saya yang bertanda tangan`, maks 6 baris di Halaman 1) dan klausa instansi badan surat (`di lingkungan ...`) melalui fungsi terpisah `extract_surat_lamaran_tujuan(page_texts, full_text)` (tidak bentrok dengan `surat_lamaran_fields.py`), simpan ke `checks.tujuan_text`, `checks.tujuan_status`, dan `checks.body_instansi_text` berdampingan dengan `checks.lamaran_fields`.
     - Validasi ketat `Tujuan Surat` (`2g`):
       - Terdeteksi nomenklatur lama (`Kementerian Hukum dan HAM` / `Kemenkumham`) → **`TMS` (`2g`)**, wajib eskalasi verifikasi Tier-2 `verified_v5` sebelum final!
       - Terdeteksi instansi lain yang eksplisit (mis. `Badan Pusat Statistik`, `Kementerian Keuangan`, `Kejaksaan`, `Mahkamah Agung`, `Kepolisian`, `Kementerian Imigrasi`, `Pemerintah Provinsi/Kabupaten/Kota`, `BKN`, `BPK`, `Kementerian <non-Hukum>`, `Kepala Badan ...`, `Gubernur/Bupati/Walikota`) tanpa `Kementerian Hukum` / `Menteri Hukum` → **`TMS` (`2g`)** (dengan Tier-2 `verified_v5` recheck), menyebut nama instansi salah di judul & detail.
       - Hanya lulus **`MS`** apabila `Kementerian Hukum` / `Menteri Hukum` terbaca pada blok tujuan / klausa instansi (bukan sekadar `"Panitia Seleksi ASN"` atau prodi `"Ilmu Hukum"`), DAN tidak bertentangan dengan badan surat. Judul `MS` menampilkan kutipan singkat tujuan yang terbaca.
       - Jika tujuan tidak terbaca OCR sama sekali → tetap **`WARN` (`2g`)** (fail-closed, tidak false-TMS).
     - Kembalikan koordinat halaman penuh (`signing_page_index`, `meterai_bbox_norm`, `signature_bbox_norm`, `roi_bbox_norm` dalam `[0..1]`) di `surat_lamaran_auth` (sudah di-unflip ke orientasi visual halaman bila `is_rotated_180` aktif).
     - **Validasi & arsir seluruh 11 nomor poin Surat Pernyataan (`1.` s.d. `11.`, khusus area setelah judul/kalimat pembuka `Surat Pernyataan` agar tidak tertukar dengan daftar lampiran Halaman 1):**
       - Deteksi masing-masing nomor poin `1.`–`11.` + cek jika ada **poin tambahan (`12.`+)** atau nomor meloncat/hilang (mis. `1..10` tanpa `11`, atau ada `12.` → `WARN 2e` menyebut nomor yang hilang/lebih).
       - Arsir **setiap nomor poin (`1.` s.d. `11.`) + potongan awal barisnya** dengan penanda ringkas (`#1` s.d. `#11` 🟢, dan `#12+` 🟡/🔴 jika ada poin tambahan) tanpa menumpuk/memenuhi seluruh paragraf, agar verifikator bisa menghitung `1..11` dalam sekejap dan langsung tahu jika ada butir yang dihapus atau ditambah (`2e`).
     - Arsir seluruh penentu MS/TMS Halaman 1 (**Tujuan Surat**, **Instansi Badan Surat**, **NIK / Nama / TTL**, dan **seluruh 5 field `lamaran_fields`**: Pendidikan, Perguruan Tinggi, Jenis Kebutuhan, Jabatan, Penempatan) serta Halaman 2 (**Judul & seluruh 11 nomor poin Surat Pernyataan `#1`–`#11`**, **Meterai / e-Meterai**, dan **Tanda Tangan**).
  2. **e-KTP (`ktp`):**
     - Kembalikan koordinat `highlights` ter-normalisasi `[0..1]` untuk baris `NIK`, `Nama`, dan `Tempat/Tgl Lahir` (diwarnai 🟢 cocok / 🟡 beda / 🔴 jika usia TMS berdasarkan hasil `checkUsia` di Side Panel).
  3. **Daftar Nilai / Transkrip SLTA (`transkrip_slta`):**
     - Kembalikan `bbox_norm` untuk **Cap Stempel bagian bawah** melalui helper `detect_bottom_stamp_bbox_from_hsv` (menjaga `detect_bottom_stamp_from_hsv` tetap 100% backward-compatible).
     - Arsir seluruh penentu MS/TMS: Judul (`Transkrip Nilai`/`Daftar Nilai`/`SKHUN` 🟢 vs `SKL` 🔴 `3e` / `Rapor` 🔴 `3s` / `Legalisir` 🟡 `3d`), `Nama`, `Tanggal Lahir`, `Cap Stempel`, serta pita peringatan atas bila scan Hitam-Putih (`3d`) atau indikasi SLN tanpa penyetaraan (`3r`).
  4. **Transkrip Nilai + Dokumen Akreditasi PT (`transkrip`, S-1/D-IV/D-III/S-2):**
     - Tambah verifikasi kesesuaian **Program Studi pada halaman Akreditasi Prodi** terhadap `reference.prodi` (jika halaman Akreditasi Prodi memuat label `Program Studi` tunggal yang jelas berbeda — bukan tabel multi-baris Bianglala yang juga memuat prodi pelamar dan bukan sinonim resmi `Hukum`/`Ilmu Hukum` — keluarkan **`WARN` (`4a`)** agar sertifikat prodi lain tidak lolos Auto-Valid).
     - Arsir seluruh penentu MS/TMS pada **Halaman Transkrip** (Judul, `Nama`, `Tanggal Lahir`, `Program Studi`, `IPK`, `Tanggal Lulus`, `Predikat Cum Laude` bila formasi Cum Laude, `Cap Stempel`/`TTE-QR`, serta indikasi `SKL`/`Legalisir`/`PTLN`/Hitam-Putih) dan pada **Halaman Akreditasi** (`Sumber Resmi BAN-PT/Bianglala/LAM-PT/PDDIKTI`, `Penanda PT/Prodi`, `Peringkat`, dan `Rentang Masa Berlaku / Tanggal Kedaluwarsa`).
  5. **Akreditasi Terpisah (`akreditasi` — Cum Laude):**
     - Arsir `Sumber Resmi`, `Penanda PT & Prodi`, `Peringkat` (`A`/`Unggul` 🟢 vs non-A/Unggul tetap `WARN 5c` → 🟡), dan `Masa Berlaku` (🟢 valid/tahun sama/jeda vs 🟡 `4b`).
  6. **Surat Keterangan Disabilitas (`disabilitas`):**
     - Tambah cek & arsir **Jenis Disabilitas Fisik** (`6c`: 🟢 jika `disabilitas fisik` / `tuna daksa` / `UU 8/2016`; 🟡 `WARN 6c` jika terdeteksi disabilitas non-fisik seperti mental/intelektual/sensorik/tunarungu/tunanetra tanpa keterangan fisik atau tidak terbaca) dan **Kemandirian** (`6d`: 🟢 jika `mandiri` / `tanpa alat bantu` / `tanpa bantuan orang lain`; 🟡 `WARN 6d` jika terdeteksi `memerlukan bantuan` / `alat bantu khusus` / `tongkat` / `kursi roda`), melengkapi cek penerbit RS Pemerintah/TNI-Polri vs Klinik/Swasta (`6b`).
  7. **Dokumen OAP (`oap`):**
     - Tambah cek & arsir frasa **garis keturunan ayah/ibu suku asli Papua** (`8b`) dan ekstraksi/pencocokan **Nama Pelamar & Nama Orang Tua (Ayah/Ibu)** antar halaman Suket OAP vs Akta Kelahiran Disdukcapil (`8e`: 🟢 konsisten / 🟡 `WARN 8e` jika berbeda), melengkapi cek Disdukcapil (`8d`) dan pejabat berwenang (`8b`).

- **Sistem Arsir Stabilo Visual Cepat & Akurat (Opsi 3):**
  - **Skema warna 1:1 dengan severity temuan Side Panel (selalu konsisten, tidak pernah bertolak belakang):**
    - 🟢 **Hijau (`MS`)**: syarat terpenuhi / cocok (`fill=#22c55e`, opacity `0.22`, border `#15803d`).
    - 🟡 **Kuning/Oranye (`WARN`)**: perlu cek visual / beda data / Kompulir / indikasi `2i` non-hitam / `5c` Cum Laude (`fill=#f59e0b`, opacity `0.28`, border `#b45309`).
    - 🔴 **Merah (`TMS`)**: jelas TMS — salah instansi / Kemenkumham `2g`, scan B&W `2d`/`3d`, SKL `3e`, Rapor `3s`, IPK < 2,75 `3j`, Usia TMS `3n`/`3o`/`3p`, Prodi TMS `3l`/`3m`, Akreditasi hilang 1 hal `4a`, Predikat Cum Laude hilang `5a`, Klinik/RS Swasta `6b` (`fill=#ef4444`, opacity `0.28`, border `#b91c1c`).
    - 🔵 **Biru (`INFO`)**: konteks penunjang (Tempat Lahir beda Slide 7, Tanggal Lulus, info halaman).
  - **Label mini singkat di pojok kiri-atas kotak arsir** (ASCII-safe untuk font PyMuPDF Helvetica, mis. `OK Tujuan`, `SALAH: BPS (2g)`, `OK IPK 3.45`, `OK Meterai`, `OK TTD Hitam`, `OK Stempel`, `CEK Beda Nama`) dengan geser anti-tumpuk sederhana agar tidak menutupi teks.
  - **Smart Page Framing & Quick-Jump pada Viewer PDF:**
    - **Surat Lamaran:**
      - Jika **Halaman 1** memiliki minimal satu highlight `TMS` atau `WARN` (salah tujuan, Kemenkumham, beda 5 field formasi/pendidikan, atau beda identitas) → otomatis fokus **Halaman 1** (`#navpanes=0&page=1&view=FitH`), dengan tombol lompat cepat di pill ke Halaman 2 (`Hal 2`).
      - Jika **Halaman 1 bersih** (termasuk ketika alert hanya ada di Halaman 2 pada Meterai/TTD) → **tetap pakai preset eksisting `#navpanes=0&page=999&view=FitH,9999`** (langsung menyorot bagian bawah tempat Meterai & TTD berada, BUKAN bagian atas halaman 2!).
    - **Transkrip + Akreditasi / Dokumen Multi-Halaman Lain:**
      - **Tetap tampilkan Halaman 1 (`#navpanes=0&page=1&view=Fit`)** saat dibuka agar verifikator langsung mengecek Transkrip dahulu; jika ada alert `TMS`/`WARN` di Halaman 2+, tampilkan tombol lompat cepat mencolok langsung di pill viewer (mis. `⚠ Hal 2`, `⛔ Hal 3`, plus `Hal 1` untuk kembali) agar berpindah 1 klik tanpa scroll manual.
  - **Toggle `Arsir: ON / Asli` per viewer + preferensi global di Side Panel:**
    - Setiap PDF viewer dan gambar e-KTP mendapat pill kompak `🎨 Arsir: ON (N) | Asli` agar verifikator bisa membandingkan dokumen polos kapan saja (1 klik, tanpa re-OCR).
    - Checkbox di Side Panel: `Arsir otomatis syarat MS/TMS pada dokumen SSCASN` (default aktif, tersimpan di `chrome.storage.local`).
  - **Kutipan singkat nilai terbaca di Side Panel:**
    - Pada temuan penting (Tujuan Surat, IPK, Prodi, Masa Berlaku Akreditasi, Penerbit/Jenis Disabilitas, OAP), judul/baris temuan menampilkan kutipan singkat nilai aktual yang terbaca (selain 5-field `lamaran_fields` yang sudah menampilkan nilainya).

- **Target Kecepatan & Akurasi:**
  - **Nol OCR tambahan** untuk arsir (100% memakai ulang `ocr_entries` RapidOCR / PyMuPDF word rects + OpenCV bboxes dari pass `/analyze` yang sudah ada).
  - **Overhead `/analyze` < 10 ms**: `/analyze` hanya mengembalikan metadata `highlights` (JSON kecil ~1–4 KB), `highlight_alert_pages`, `highlight_target_page`, dan `annotated_pdf_id` (token LRU RAM-only); render anotasi PDF oleh `PyMuPDF` dilakukan **secara malas (on-demand)** di endpoint `/annotated-pdf/{token}` (~10–25 ms) dan dipanggil **asinkron/non-blocking** oleh `sidepanel.js` setelah kartu hasil & Auto-Valid selesai dirender!
  - **Zero disk writes**: cache PDF teranotasi disimpan 100% di RAM (`OrderedDict` LRU maks 24 entri) dan langsung terhapus saat evicted/server berhenti.

### Non-Goals
- Tidak mengubah file dokumen di server SSCASN (100% tampilan lokal pada browser verifikator).
- Tidak memanggil API eksternal (tetap 100% offline/lokal di `127.0.0.1:8765`).
- Tidak mengotomatisasi tombol `SUBMIT VERIFIKASI`, `SIMPAN DRAF`, atau mengisi textarea TMS.

### Anti-Goals
- **TIDAK BOLEH** memperlambat alur Auto SLTA / Auto S-1 / Mode Cepat secara terasa (arsir tidak boleh memblokir tampilnya rekomendasi MS/TMS maupun toggle Auto-Valid).
- **TIDAK BOLEH** merusak deteksi viewer duplikat (`getViewerBaseUrl` harus selalu tetap mengembalikan URL asli SSCASN lewat `dataset.verdokOriginalUrl`, bukan `blob:` teranotasi!).
- **TIDAK BOLEH** menyebabkan kebocoran memori `blob:` URL (setiap `URL.createObjectURL` lama wajib di-`revokeObjectURL` saat ganti pelamar/re-scan).
- **TIDAK BOLEH** menurunkan presisi Auto-Valid atau menimbulkan false-TMS (semua `TMS` berbasis teks termasuk `2g` wajib lolos verifikasi ulang Tier-2 `verified_v5` pada halaman hasil scan; deteksi HSV seperti `2i` dan tabel `5c` tetap `WARN`).

---

## 3. Constraints

- **Stack eksisting:** Python 3.14 + FastAPI + PyMuPDF (`pymupdf`) + OpenCV + RapidOCR/OpenVINO (`ocr-server/`), Chrome Extension Manifest V3 (`extension/`), unit test Python (`unittest`) dan Node.js (`node --test`).
- **Chrome MV3 & HTTPS/HTTP Boundary:** Halaman SSCASN berjalan di `https://*.bkn.go.id` sedangkan server OCR di `http://127.0.0.1:8765`. Pengambilan binary PDF teranotasi dilakukan oleh `sidepanel.js` (memiliki `host_permissions` untuk `127.0.0.1:8765`), lalu dikirim ke `content.js` via `chrome.tabs.sendMessage` agar tidak terkena blokir Mixed Content / Private Network Access.
- **Chromium Built-in PDF Viewer:** PDF di SSCASN ditampilkan lewat `<iframe src="blob:...">` / `<embed>` / `<object>` menggunakan PDFium bawaan Chrome (DOM internal terisolasi). Oleh karena itu arsir PDF ditanamkan langsung ke salinan PDF di RAM oleh `PyMuPDF` lalu dipasang sebagai `blob:` URL lokal; sedangkan e-KTP adalah `<img>` biasa sehingga memakai overlay `<div>` responsif berbasis persentase tanpa mengubah `img.src`.
- **Backward compatibility:** Seluruh field respons `/analyze` yang ada (termasuk `checks.lamaran_fields` dari `surat_lamaran_fields.py`) tetap dipertahankan; field baru (`highlights`, `highlight_alert_pages`, `highlight_target_page`, `annotated_pdf_id`, `checks.tujuan_text`, `checks.tujuan_status`, `checks.akred_prodi_found`, dll.) bersifat aditif. Seluruh test eksisting tetap lulus, kecuali penyesuaian eksplisit pada `test_identity.py:944,948` yang menguji upgrade `2g` (instansi lain / Kemenkumham) dari `WARN` menjadi `TMS`.

---

## 4. Approaches Considered

1. **Opsi 1 — Arsir Stabilo Langsung di Viewer SSCASN (PDF & e-KTP) + Toggle ON/OFF**
   - *Trade-off:* Visual langsung pada dokumen sangat alami, tetapi verifikator masih harus melihat kiri untuk tahu teks tujuan yang dibaca sistem.
2. **Opsi 2 — Cuplikan Gambar (*Crop*) Terarsir di Side Panel Saja**
   - *Trade-off:* Tidak menyentuh viewer SSCASN, tetapi Side Panel sempit (~320 px) sehingga mata bolak-balik dan kurang nyaman untuk validasi paralel.
3. **Opsi 3 (Dipilih) — Arsir Stabilo Langsung di Viewer SSCASN + Kutipan Nilai Terbaca di Side Panel + Audit Aturan Menyeluruh**
   - *Alasan dipilih:* Memberikan validasi ganda tercepat — sekilas ke Side Panel langsung tampak kutipan teks kunci (`Tujuan`, 5 field lamaran, `IPK`, `Prodi`, `Akreditasi`), sekilas ke viewer SSCASN langsung terlihat arsir stabilo warna MS/WARN/TMS di posisi tepat dokumen, tanpa menambah OCR pass dan tanpa memblokir eksekusi Mode Cepat/Auto.

---

## 5. Decided Architecture & Contracts

### 5.1 Skema Highlight Terstandar (`highlights`)

Setiap item highlight yang dikembalikan oleh `/analyze` mengikuti kontrak:

```json
{
  "page": 0,
  "bbox_norm": [0.12, 0.14, 0.68, 0.22],
  "severity": "TMS",
  "category": "tujuan_surat",
  "label": "SALAH: BPS (2g)",
  "text": "Yth. Kepala Badan Pusat Statistik T.A. 2026"
}
```

- `page`: 0-based index halaman PDF (`0` untuk e-KTP/gambar tunggal).
- `bbox_norm`: `[x0, y0, x1, y1]` ter-normalisasi `[0.0 .. 1.0]` terhadap dimensi visual tegak halaman (`width`, `height` gambar `bgr` yang dirender PyMuPDF / gambar asli e-KTP).
- `severity`: `"MS" | "WARN" | "TMS" | "INFO"` (selalu 1:1 dengan severity finding Side Panel).
- `category`: kategori syarat (`tujuan_surat`, `body_instansi`, `lamaran_pendidikan`, `lamaran_pt`, `lamaran_kebutuhan`, `lamaran_jabatan`, `lamaran_penempatan`, `nik`, `nama`, `ttl`, `judul`, `ipk`, `prodi`, `tgl_lulus`, `cap_stempel`, `tte`, `meterai`, `tanda_tangan`, `pernyataan`, `pernyataan_point`, `akred_source`, `akred_scope`, `akred_grade`, `akred_validity`, `cumlaude`, `skl_rapor`, `legalisir`, `disab_issuer`, `disab_type`, `disab_mandiri`, `oap_akta`, `oap_pejabat`, `oap_lineage`, `oap_parent`, `page_banner`).
- `label`: teks badge pendek (≤ 26 karakter, ASCII-safe untuk font PyMuPDF Helvetica).
- `text`: kutipan pendek (≤ 120 karakter) yang dibaca OCR.
- `highlight_alert_pages`: `list[int]` (1-based, terurut unik) berisi nomor halaman yang memuat minimal satu highlight `TMS` atau `WARN`.
- `highlight_target_page`: `int` (1-based) — bernilai `1` khusus untuk `surat_lamaran` jika Halaman 1 ada dalam `highlight_alert_pages`, dan `0` untuk semua kondisi lain (sehingga `content.js` memakai preset optimal dokumen + menampilkan tombol quick-jump untuk `highlight_alert_pages`).

### 5.2 Endpoint & RAM Cache Backend (`ocr-server/`)

1. **Modul baru `ocr-server/doc_highlighter.py`:**
   - `build_document_highlights(...) -> tuple[list[dict], list[int], int]`:
     - Menerima `doc_type`, `pages_info` (berisi `ocr_entries`, `bgr.shape`, `quality`), `page_texts`, `findings`, `identity`, `cross_check`, `checks`, `surat_lamaran_auth`, `formasi`, `reference`.
     - Memakai ulang `ocr_entries` (baris visual RapidOCR / PyMuPDF word rects) + koordinat OpenCV (`meterai_bbox_norm`, `signature_bbox_norm`, `bottom_stamp_bbox_norm`).
     - Untuk `surat_lamaran`, mengarsir **tujuan surat**, **instansi badan surat**, **NIK/Nama/TTL**, **seluruh 5 field `checks.lamaran_fields`** (`pendidikan`, `perguruan_tinggi`, `jenis_kebutuhan`, `jabatan`, `penempatan`), **seluruh 11 nomor poin Surat Pernyataan (`#1`–`#11`, plus `#12+` jika ada poin tambahan)**, **meterai**, dan **tanda tangan**.
     - Untuk temuan tingkat halaman tanpa kotak kata spesifik (mis. `Scan Hitam-Putih / Fotokopi` atau `Meterai/Cap tidak terdeteksi`), membuat kotak `page_banner` tipis di tepi atas/bawah halaman.
     - Menerapkan deduplikasi & batas wajar (maks ~14 highlight umum per halaman, **pengecualian untuk penanda nomor poin `#1`–`#11+` Surat Pernyataan agar seluruh 11 poin selalu tampil utuh tanpa terpotong**).
   - `render_annotated_pdf(pdf_bytes: bytes, highlights: list[dict]) -> bytes`:
     - Membuka `pdf_bytes` di RAM lewat `pymupdf.open(stream=pdf_bytes, filetype="pdf")`.
     - Mengonversi `bbox_norm` ke koordinat `page.rect` visual (menangani `/Rotate` 0/90/180/270 secara tepat dengan `overlay=True`).
     - Menggambar arsir stabilo transparan (`shape.draw_rect`, `fill_opacity=0.22–0.28`, border tipis) + pill label kecil di atas kiri kotak (menggeser anti-tumpuk sederhana).
     - Menyimpan ke buffer RAM (`doc.tobytes(deflate=True)`) tanpa menyentuh disk.
2. **Cache RAM-Only untuk PDF Teranotasi (`ocr-server/inspector.py` & `main.py`):**
   - `_ANNOTATED_CACHE`: `OrderedDict[str, dict]` thread-safe (maks 24 entri), menyimpan `{"pdf_bytes": data, "highlights": highlights, "rendered": None}`.
   - Saat `/analyze` selesai untuk PDF yang memiliki `highlights`, membuat `annotated_pdf_id` (hash deterministik dari `sha256(data)` + hash `highlights` sehingga cache hit `/analyze` juga mengembalikan token valid!) lalu mendaftarkannya ke `_ANNOTATED_CACHE` tanpa merender PDF di jalur kritis `/analyze`.
   - Endpoint baru `GET /annotated-pdf/{token}` dan `POST /annotated-pdf/{token}` di `main.py`:
     - `GET`: merender lazily sekali di worker thread (`asyncio.to_thread`), cache hasilnya di `entry["rendered"]`, kembalikan `Response(content=bytes, media_type="application/pdf", headers={"Cache-Control": "no-store"})`.
     - `POST`: menerima JSON opsional `{"overrides": [{"category": "ttl", "severity": "TMS", "label": "USIA TMS (3n)"}]}` (dipakai bila `rules_engine.js` di sisi klien menetapkan Usia TMS atau Prodi TMS/Kompulir yang perlu mengubah warna kotak `ttl`/`prodi` pada PDF Transkrip), lalu merender ulang dari `entry["pdf_bytes"]` tanpa mengubah cache dasar; jika `overrides` kosong, memakai cache `entry["rendered"]`.
     - Jika token tidak ditemukan / evicted, kembalikan `404` (ekstensi fallback diam ke PDF polos tanpa error).

### 5.3 Perbaikan Aturan Audit (`inspector.py`, `s1_transkrip.py`, `surat_lamaran_auth.py`, `rules_engine.js`)

1. **Surat Lamaran (`inspector.py` & `surat_lamaran_auth.py` — berdampingan dengan `surat_lamaran_fields.py`):**
   - Fungsi baru `extract_surat_lamaran_tujuan(page_texts, full_text)` (tidak menyentuh `surat_lamaran_fields.py`) mengekstrak `tujuan_lines`, `tujuan_text`, dan `body_instansi_text`.
   - Fungsi `evaluate_surat_lamaran_tujuan(tujuan_info, full_text)`:
     - `old_kemenkumham` → `severity: "TMS"`, `tms_id: "2g"`, `checks.tujuan_status = "tms_old_name"`.
     - `wrong_agency` → `severity: "TMS"`, `tms_id: "2g"`, `checks.tujuan_status = "tms_wrong_agency"`.
     - `ms` → `severity: "MS"`, `tms_id: ""`, `checks.tujuan_status = "ms"`.
     - `unreadable` → `severity: "WARN"`, `tms_id: "2g"`, `checks.tujuan_status = "warn_unreadable"`.
   - *(Keputusan desain)* Promosi `old_kemenkumham` & `wrong_agency` menjadi `TMS 2g` otomatis mengaktifkan auto-select dropdown SSCASN (`"Surat pernyataan tidak sesuai format yang disyaratkan"` via `SURAT_LAMARAN_TMS_OPTION_MAP["2g"]` yang sudah ada) setelah lolos verifikasi Tier-2 `verified_v5` pada `_needs_precision_recheck`. `test_identity.py:944,948` diperbarui sesuai perilaku baru ini, ditambah test baru bahwa `unreadable` tetap `WARN`.
   - *(Keputusan desain)* `2i` (TTD non-hitam, HSV-only) dan `5c` (Cum Laude non-A/Unggul) **tetap `WARN`** (tidak mengubah dropdown TMS otomatis dan tidak merusak test eksisting); warna arsirnya mengikuti `WARN` (🟡 kuning/oranye).
   - Di `surat_lamaran_auth.py`, tambahkan `signing_page_index`, `meterai_bbox_norm`, `signature_bbox_norm`, dan `roi_bbox_norm` (dalam koordinat halaman penuh yang sudah di-unflip jika `is_rotated_180`).
2. **Transkrip SLTA (`inspector.py`):**
   - `detect_bottom_stamp_bbox_from_hsv(hsv) -> tuple[bool, list[float] | None]`: menyimpan `bottom_stamp_bbox` (normalized `[x0, y0, x1, y1]`) ke `quality` tiap halaman; `detect_bottom_stamp_from_hsv(hsv) -> bool` memanggilnya agar 100% kompatibel.
3. **Transkrip PT + Akreditasi (`s1_transkrip.py`):**
   - Pada halaman Akreditasi Prodi (bukan tabel multi-prodi), ekstrak nama Prodi yang terakreditasi dan bandingkan dengan `reference.prodi` (memperbolehkan sinonim `Hukum`/`Ilmu Hukum`); bila jelas berbeda, keluarkan `WARN` (`tms_id: "4a"`, `checks.akred_prodi_matches_ref = False`).
   - Simpan metadata terstruktur di `checks` (`akred_grades`, `akred_prodi_found`, `akred_prodi_matches_ref`, `akred_sources_found`) untuk konsumsi `doc_highlighter.py`.
4. **Disabilitas & OAP (`inspector.py`):**
   - **Disabilitas:** cek penerbit (`6b`), jenis disabilitas fisik vs non-fisik (`6c` `WARN`), dan kemandirian / alat bantu (`6d` `WARN`).
   - **OAP:** cek akta Disdukcapil vs bidan/RS (`8d`), pejabat Suket OAP (`8b`), frasa garis keturunan ayah/ibu asli Papua (`8b` `WARN`), dan ekstraksi/pencocokan nama pelamar & orang tua antar halaman Suket OAP vs Akta (`8e` `WARN`).
5. **Defense-in-depth `extension/rules_engine.js`:**
   - Di `evaluateSuratLamaranAutoValid`: blokir jika `lamaranData.checks?.tujuan_status` terisi dan bukan `"ms"` (lapis pengaman tambahan selain `findings` & `lamaran_fields`).
   - Di `evaluateS1TranskripAutoValid`: blokir jika `transkripData.checks?.akred_prodi_matches_ref === false`.

### 5.4 Integrasi Ekstensi Chrome (`content.js`, `sidepanel.js`, `sidepanel.html`, `sidepanel.css`)

1. **Penerapan Arsir Non-Blocking di `sidepanel.js`:**
   - Memakai ulang `buildSuratLamaranRef` yang sudah mengirim 5 field ke OCR Surat Lamaran.
   - Setelah kartu hasil & evaluasi Auto-Valid / Auto-TMS dirender, jika `chkAutoHighlightDocs` aktif (default `true`, tersimpan di `chrome.storage.local`):
     - **e-KTP:** sesuaikan severity highlight `ttl` jika `usiaChecks` mengandung `TMS`/`WARN`, lalu kirim `APPLY_KTP_HIGHLIGHTS` ke `content.js`.
     - **PDF (Transkrip/Daftar Nilai, Surat Lamaran, Akreditasi, Disabilitas, OAP):** jika `ocrData.annotated_pdf_id` ada, panggil `POST ${OCR_SERVER}/annotated-pdf/${id}` (mengirim `overrides` untuk `ttl`/`prodi` bila hasil client-side `rules_engine.js` berbeda), konversi binary PDF ke base64 via `FileReader`, lalu kirim `APPLY_PDF_HIGHLIGHTS` ke `content.js` — dijalankan paralel via `Promise.allSettled` agar tidak pernah memblokir alur utama.
   - Bekerja baik pada **Mode Cepat / Auto SLTA**, **Mode Cepat / Auto S-1**, maupun **Tab 2 Scan OCR**!
2. **Overlay & Toggle di `content.js`:**
   - **`APPLY_PDF_HIGHLIGHTS`:**
     - Temukan viewer tepat milik kartu tersebut (via `findSingleDocCardContainer` atau `getViewerBaseUrl === sourceUrl`).
     - Pertahankan `dataset.verdokOriginalUrl` sebagai URL asli SSCASN agar `getViewerBaseUrl()` dan deteksi duplikat tidak pernah rusak.
     - Revoke `dataset.verdokAnnotatedUrl` lama, buat `URL.createObjectURL(pdfBlob)` baru.
     - Pilih fragment hash pintar:
       - Surat Lamaran dengan `targetPage === 1` → `#navpanes=0&page=1&view=FitH` (plus tombol pill `Hal 2` menuju `#navpanes=0&page=999&view=FitH,9999`).
       - Surat Lamaran dengan Halaman 1 bersih → tetap `#navpanes=0&page=999&view=FitH,9999` (bawah halaman 2, meterai & TTD; plus tombol pill `Hal 1`).
       - Transkrip/Akreditasi → tetap `#navpanes=0&page=1&view=Fit` (plus tombol lompat cepat di pill untuk setiap halaman dalam `alertPages`, mis. `⚠ Hal 2` → `#navpanes=0&page=2&view=FitH`, dan `Hal 1` untuk kembali).
     - Pasang pill bar kompak non-intrusif di atas/pojok wrapper viewer (`🎨 Arsir: ON (N) | Asli` + tombol quick-jump halaman alert bila multi-halaman) tanpa menutupi tombol `[X]` pink SSCASN.
   - **`APPLY_KTP_HIGHLIGHTS`:**
     - Temukan `<img>` e-KTP aktif, pasang overlay `<div>` responsif sejajar batas `<img>` (koordinat persentase `bbox_norm`) dengan kotak warna transparan, tooltip teks terbaca, label mini, dan pill toggle `🎨 Arsir KTP: ON | Asli`.
   - **Pembersihan otomatis:** saat navigasi ke pelamar berikutnya atau re-scan, bersihkan overlay lama & `URL.revokeObjectURL` semua blob teranotasi.
3. **Ringkasan Teks Terbaca di Side Panel (`sidepanel.js`):**
   - Judul/detail temuan menampilkan kutipan singkat nilai aktual (terutama `Tujuan Surat`, `IPK`, `Prodi`, `Akreditasi`, `Disabilitas`, `OAP`) berdampingan dengan 5-field `lamaran_fields` eksisting.

---

## 6. Left to the Builder

- Rincian konstanta padding kotak arsir, ukuran font label PyMuPDF (~6.5–7.5 pt), dan algoritma geser anti-tumpuk label.
- Pola regex lengkap daftar instansi non-Kemenkum dan pola ekstraksi nama orang tua pada Akta/Suket OAP beserta unit test kasus positif/negatifnya.
- Penataan CSS detail pill toggle `Arsir: ON / Asli` dan tombol quick-jump halaman agar rapi di layout SSCASN tanpa menutupi tombol `[X]` pink bawaan SSCASN.

---

## 7. Verification Plan (High-Level)

- Unit test Python (`test_doc_highlighter.py`, `test_identity.py`, `test_s1_transkrip.py`, `test_surat_lamaran_auth.py`, `test_surat_lamaran_fields.py`):
  - Reproduksi kasus screenshot (`Yth. Kepala Badan Pusat Statistik T.A. 2026 c.q. Ketua Panitia Seleksi Pengadaan ASN` + `Statistisi Ahli Pertama` + `S-1 TEKNIK INDUSTRI`) → `TMS 2g` + `lamaran_fields` `WARN 2f` + highlight merah di Halaman 1 + `highlight_target_page == 1`.
  - Kasus valid (`Yth. Menteri Hukum RI` / `Kementerian Hukum T.A. 2026`) → `MS` + highlight hijau + `highlight_target_page == 0` (tetap fokus bawah Halaman 2).
  - Kasus Kemenkumham → `TMS 2g`; kasus tujuan tak terbaca OCR → `WARN 2g` (bukan false-TMS).
  - Render `PyMuPDF` pada PDF normal & berotasi (`/Rotate` 90/180/270), benchmark latensi (< 30 ms per PDF 2 hal), 0 file ditulis ke disk.
  - Kasus Disabilitas (`6b`/`6c`/`6d`), OAP (`8b`/`8d`/`8e`), Akreditasi Prodi tidak cocok, dan `detect_bottom_stamp_bbox_from_hsv`.
- Unit test Extension (`test_doc_highlights.mjs` + seluruh 9 file test `.mjs` eksisting):
  - `APPLY_PDF_HIGHLIGHTS` (smart jump ke page 1 untuk Surat Lamaran alert hal 1, tetap bawah hal 2 bila hal 1 bersih, Transkrip tetap hal 1 + tombol quick-jump hal alert, toggle ON/OFF, `getViewerBaseUrl` tetap mengembalikan URL asli, `revokeObjectURL` saat ganti/re-scan).
  - `APPLY_KTP_HIGHLIGHTS` (overlay persentase, toggle ON/OFF, cleanup).
  - `rules_engine.js` defense-in-depth guards (`tujuan_status`, `akred_prodi_matches_ref`).
- Restart server OCR lokal (`start.sh` / `uvicorn`) dan verifikasi `/health` + smoke test end-to-end.
