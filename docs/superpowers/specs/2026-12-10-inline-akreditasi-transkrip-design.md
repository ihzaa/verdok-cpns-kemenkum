# Desain Perubahan Aturan Keterangan Akreditasi Inline pada Transkrip S-1 (Bukan Mutlak TMS 4a)

**Tanggal:** 2026-12-10  
**Lingkup:** Perubahan kecil (small change) pada `verdok-copilot` (OCR Server + Extension)

## 1. Tujuan & Alasan (Intent & Why)
Perubahan kebijakan lapangan verifikasi CPNS Kemenkum 2026 menyatakan bahwa **Transkrip Nilai S-1 yang memuat keterangan akreditasi tercetak di dalam halaman transkrip** (seperti `"Terakreditasi"`, `"Akreditasi/Akreditas BAN-PT"`, `"SK BAN-PT"`, `"LAM-PT"`, dan sejenisnya) **bukan mutlak TMS 4a**, melainkan **harus dicek ulang secara manual**. Akibatnya, PDF transkrip berjumlah 1 halaman belum tentu TMS 4a.

Saat ini `verdok-copilot` masih memberlakukan aturan lama (8 Des 2026): transkrip 1 halaman tanpa halaman sertifikat/tangkapan layar akreditasi terpisah selalu divonis `TMS 4a` (memicu Auto-TMS dropdown `4a`, banner merah PDF, dan langsung `HIT` di mode **🎯 Cari TMS Cepat S-1** hanya dari jumlah halaman).

## 2. Goals, Non-Goals & Anti-Goals
- **Goals:**
  1. Transkrip (1 halaman maupun >1 halaman) tanpa halaman akreditasi terpisah yang memiliki keterangan akreditasi inline menghasilkan **`WARN` (`tms_id: "4a"`)** — tidak auto-pilih dropdown TMS 4a dan tidak auto-centang Valid.
  2. Transkrip 1 halaman yang **benar-benar polos** tanpa keterangan akreditasi inline maupun bukti akreditasi terpisah tetap menghasilkan **`TMS 4a`** setelah diverifikasi OCR presisi Tier-2 (tidak di-skip).
  3. Mode **🎯 Cari TMS Cepat S-1** tetap men-skip pelamar `2+` halaman dalam `<5ms` (zero OCR), dan khusus pelamar `1` halaman akan mengecek isi transkrip: **auto-skip** jika tidak ada temuan `TMS` (mis. hanya `WARN 4a` karena ada keterangan inline), dan **berhenti (HIT)** hanya jika benar-benar `TMS` dengan me-reuse hasil OCR tanpa kerja dua kali.
  4. Highlighter PDF menyorot baris teks akreditasi inline dengan warna kuning (`WARN`, `"CEK Akred Inline (4a)"`).
- **Non-Goals:**
  - Tidak menjadikan keterangan inline sebagai `MS` otomatis (Auto-Valid S-1 tetap fail-closed `allow: false` karena wajib cek manual).
  - Tidak mengubah aturan Formasi Khusus **Cum Laude** maupun **SLTA**.
  - Tidak menambah endpoint HTTP baru pada OCR server.
- **Anti-Goals:**
  - Auto-pilih dropdown TMS 4a atau banner merah `NO AKREDITASI (4a)` saat ada keterangan `"Terakreditasi"` / `"BAN-PT"` di transkrip.
  - False-alarm bunyi *tling* / berhenti di mode Cari TMS Cepat S-1 pada transkrip 1 halaman ber-akreditasi inline.
  - Menambah latensi pada pelamar `2+` halaman (harus tetap `<5ms` zero OCR).
  - False-positive deteksi akreditasi dari nama mata kuliah biasa (mis. *"Manajemen Akreditasi Rumah Sakit"*).
  - Melewati (auto-skip) PDF 1 halaman yang corrupt / gagal terbaca OCR (harus tetap `fallback_full`).

## 3. Batasan (Constraints)
- Tetap 100% lokal offline (`127.0.0.1:8765`), zero penyimpanan file pelamar ke disk.
- Tetap 100% manual submit di SSCASN (tidak pernah klik Submit atau mengisi textarea penolakan).
- Fail-safe: jika `/analyze` error atau mengembalikan `corrupt`, Cari TMS Cepat S-1 tetap jatuh ke `fallback_full` (bukan skip diam-diam).

## 4. Pendekatan yang Dipertimbangkan (Approaches)
1. **Opsi 1 (Dipilih — Direkomendasikan): `/pdf-page-count` untuk `2+` hal + `/analyze` eksisting khusus saat `1` halaman**
   - *Cara kerja:* `2+` halaman langsung skip `<5ms` via `/pdf-page-count`. Hanya saat `page_count <= 1`, `runS1TmsHuntProbe` memanggil `/analyze` khusus PDF Transkrip. Jika tidak ada finding `severity === "TMS"` (mis. hanya `WARN 4a` karena inline akreditasi) → `skip`; jika ada `TMS` → `hit` sambil meneruskan `prefetchedTranskripOcr` ke `runQuickS1Check`.
   - *Trade-off:* Satu sumber kebenaran antara Hunt & Mode Cepat S-1 (zero false-alarm), zero OCR ganda saat HIT, nol dampak kecepatan untuk 90%+ pelamar `2+` halaman. Hanya menambah ~0,5–1,5 dtk pada scan gambar 1 halaman yang ternyata harus di-skip (PDF digital ~20ms).
2. **Opsi 2 (Ditolak): Endpoint ringan baru `/probe-1page-akred` (embedded text + Tier-1 cepat saja)**
   - *Trade-off:* Sedikit lebih cepat saat men-skip scan 1 halaman ber-akreditasi inline, namun rawan false-alarm saat teks kecil `"Terakreditasi"` kelewat Tier-1, memaksa OCR 2× saat benar-benar HIT, dan memecah logika aturan di dua tempat.

**Pilihan pengguna:** Opsi 1 (sesuai rekomendasi).

## 5. Keputusan Desain (Decisions)
- **`ocr-server/s1_transkrip.py`:**
  - Pertahankan pemisahan `transkrip_pages` vs `akreditasi_pages` (catatan inline tetap tidak diperlakukan sebagai halaman sertifikat terpisah sehingga tidak memicu MS akreditasi palsu).
  - Tambah detektor khusus `_INLINE_AKRED_CLUE_RE` (mencakup variasi `"Terakreditasi"`, `"Terakreditas"`, `"Accredited"`, `"BAN-PT"`/`"BANPT"`/`"Badan Akreditasi Nasional"`, `"LAM-PT..."`/`"Lembaga Akreditasi Mandiri"`, `"PDDIKTI"`/`"Bianglala"`, `"SK/Status/Peringkat Akreditasi"`, serta `"Akreditas[i]"` dalam konteks label/lembaga/peringkat/PT/Prodi — tidak terpancing nama mata kuliah seperti *"Akreditasi Rumah Sakit"*).
  - Ekspos `checks["akred_inline_detected"]` (bool) dan `checks["akred_inline_text"]` (cuplikan baris terkait).
  - Di `evaluate_s1_transkrip_document` (non-Cum Laude, saat `not akred_info["has_akred_doc"]`):
    - Jika `akred_inline_detected` True (baik `page_count <= 1` maupun `> 1`): emit `severity: "WARN"`, `tms_id: "4a"`, judul `"Ada Keterangan Akreditasi di Transkrip — Cek Manual (Bukan Mutlak TMS 4a)"`.
    - Jika `not akred_inline_detected` dan `page_count <= 1`: tetap `severity: "TMS"`, `tms_id: "4a"`.
    - Jika `not akred_inline_detected` dan `page_count > 1`: tetap `severity: "WARN"`, `tms_id: "4a"`.
- **`ocr-server/inspector.py`:**
  - Nonaktifkan shortcut `_skip_tier2_for_1page_sharp_4a` sehingga dokumen scan 1 halaman yang memicu `TMS 4a` pada Tier-1 selalu dicek ulang oleh Tier-2 (PP-OCRv5 Latin) sebelum menetapkan `TMS 4a`.
- **`ocr-server/doc_highlighter.py`:**
  - Saat `checks.akred_inline_detected` True dan `ak_pages` kosong, sorot baris yang memuat keterangan akreditasi inline pada halaman transkrip dengan severity `WARN` dan label `"CEK Akred Inline (4a)"`.
- **`extension/rules_engine.js`:**
  - Tetap fail-closed secara otomatis: `evaluateS1TranskripAutoValid` tetap menolak (`allow: false`) karena `akred_present` masih `false` + ada `WARN`, dan `evaluateTranskripAutoTmsReason` tidak memilih dropdown `4a` karena severity `4a` adalah `WARN` (bukan `TMS`).
- **`extension/sidepanel.js` & `extension/sidepanel.html`:**
  - Di `runS1TmsHuntProbe` saat `want1Page` aktif dan `countRes.pageCount <= 1`:
    - Gunakan `countRes.prefetchedOcrData` bila sudah ada, atau panggil `POST /analyze` (`doc_type="transkrip"`, `formasi="Umum"`, `reference_json`).
    - Jika `/analyze` gagal / `corrupt` → `fallback_full`.
    - Jika `ocrData.findings` mengandung minimal satu `severity === "TMS"` → return `action: "hit"` dengan `prefetchedTranskripOcr: ocrData` dan `hitReason` sesuai temuan TMS.
    - Jika tidak ada `severity === "TMS"` (mis. hanya `WARN 4a` karena keterangan akreditasi inline) → return `action: "skip"` dengan alasan informatif (mis. `skipReason: "Transkrip 1 hal ada ket. akreditasi inline"`).
  - Perbarui teks label checkbox di `sidepanel.html` agar mencerminkan aturan baru.

## 6. Yang Diserahkan ke Implementer (Left to the Builder)
- Penyetelan detail regex OCR-tolerant untuk variasi ejaan/typo (`Terakredltasi`, `Akreditas`, `BANPT`, dsb.) beserta test positif & negatif.
- Pembaruan seluruh test suite terkait di Python (`test_s1_transkrip.py`, `test_identity.py`, `test_audit_log.py`, `test_doc_highlighter.py`) dan JS (`test_s1_tms_hunt.mjs`, `test_auto_notif_sound.mjs`, `test_s1_rules.mjs`) serta verifikasi penuh seluruh tes lulus.
