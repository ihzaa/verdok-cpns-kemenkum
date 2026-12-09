# Auto-Pilih Alasan TMS Tanpa Cap Stempel (`3g`) — Short Design Doc

**Tanggal:** 2026-12-07  
**Ukuran Perubahan:** Perubahan kecil (*small change*)  
**Ruang Lingkup:** `verdok-copilot`
- Backend: `ocr-server/inspector.py`, `ocr-server/s1_transkrip.py`, `ocr-server/test_identity.py`, `ocr-server/test_s1_transkrip.py`
- Extension: `extension/rules_engine.js`, `extension/sidepanel.js`, `extension/test_auto_tms_dropdown.mjs`, `extension/test_s1_rules.mjs`, `extension/test_sidepanel_findings_list.mjs`
- Operasional: Restart live `ocr-server` (`127.0.0.1:8765`) setelah seluruh tes lulus.

---

## 1. Intent & Why

Saat memverifikasi Daftar Nilai / Transkrip Nilai yang tidak dibubuhi cap stempel (`3g`), ekstensi saat ini tidak otomatis memilih alasan di dropdown SSCASN (karena `3g` masih berstatus `WARN` dan dipetakan ke `"Transkrip tidak dibubuhi TTD/TTE pejabat yang berwenang"`). Selain itu, pada Daftar Nilai SLTA asli berlatar putih & bertinta hitam yang tidak dicap stempel (seperti kasus pelamar *Dania Aldayanti*), tidak adanya stempel berwarna membuat `color_ratio = 0%` sehingga sistem justru memilih **`3d`** (*Dokumen tidak asli atau fotocopian*) dan menampilkan tombol pesan TMS `3d` alih-alih **`3g`** (`TRANSKRIP / DAFTAR NILAI: TIDAK ADA PENGESAHAN / TIDAK ADA CAP BASAH`).

---

## 2. Goals, Non-Goals, Anti-Goals

- **Goals:**
  1. Memetakan `3g` pada `TRANSKRIP_TMS_OPTION_MAP` (`extension/rules_engine.js`) ke **`"Transkrip Nilai tidak memenuhi persyaratan"`** (tetap menjaga `3f` pada `"Transkrip tidak dibubuhi TTD/TTE pejabat yang berwenang"`).
  2. Menambahkan deteksi cepat (~1–3 ms) **stempel abu-abu/hitam** (`grayscale_bottom_stamp`) di area bawah halaman Transkrip hitam-putih (`ocr-server/inspector.py` & `s1_transkrip.py`) untuk membedakan fotokopi berstempel (`3d`) vs dokumen tanpa stempel sama sekali (`3g`).
  3. Mengaktifkan auto-pilih dropdown `"Transkrip Nilai tidak memenuhi persyaratan"` untuk temuan `3g` pada **SLTA dan S-1/PT** (ketika baik `bottom_stamp` maupun `transkrip_tte` tidak terdeteksi, bukan kondisi `lost_doc_exception`, dan dokumen tidak corrupt):
     - Jika scan **berwarna** tanpa cap stempel → pilih **`3g`** (`"Transkrip Nilai tidak memenuhi persyaratan"`).
     - Jika scan **hitam-putih** tanpa cap berwarna DAN **tidak ada stempel abu-abu** serta bukan indikasi legalisir/fotokopi → prioritaskan **`3g`** di atas `3d` (tetap di bawah `3e`/`3s`/`3j`/`3l`/`3m`/`3n`/`3o`/`3p`/`4a`/`5a`).
     - Jika scan **hitam-putih** dengan **stempel abu-abu terdeteksi** atau teks `legalisir`/`fotokopi` → pertahankan **`3d`** (`"Dokumen tidak asli atau fotocopian"`).
  4. Menyelaraskan tombol pesan TMS pada kartu dokumen Side Panel (`extension/sidepanel.js`) agar tombol utama (`Salin TMS [3g]` & `Isi ke Kotak TMS`) mengikuti prioritas hasil auto-TMS (sehingga `3g`: `TRANSKRIP / DAFTAR NILAI: TIDAK ADA PENGESAHAN / TIDAK ADA CAP BASAH` tampil utama untuk kasus tanpa cap), dan bila kartu memiliki >1 `tms_id` unik (mis. `3g` + `3d`), tampilkan juga tombol sekunder untuk kode lainnya dalam 1 klik.
- **Non-Goals:**
  - Tidak mengisi kotak teks (textarea) alasan TMS secara otomatis (tetap lewat klik manual `Isi ke Kotak TMS` / `Salin TMS`).
  - Tidak mengklik `SUBMIT VERIFIKASI` atau mengubah toggle `Valid` secara otomatis untuk kasus TMS.
  - Tidak mengubah aturan Surat Lamaran (`2a`–`2k`) maupun kode `3f` (tidak ada TTD/TTE).
- **Anti-Goals:**
  - Jangan merusak deteksi fotokopi hitam-putih (`3d`) pada dokumen fotokopi yang jelas memiliki stempel abu-abu atau kata legalisir/fotokopi.
  - Jangan memperlambat `/analyze` (overhead detektor stempel abu-abu harus < 5 ms dan hanya dijalankan bila `not is_color and not bottom_stamp`).
  - Jangan memicu auto-TMS `3g` pada dokumen yang masih memiliki TTE/QR valid (`transkrip_tte == true`) atau pengecualian berkas hilang/rusak (`lost_doc_exception == true`).

---

## 3. Constraints

- Stack: Python 3.14 + OpenCV + FastAPI (`ocr-server/`), Chrome Extension MV3 (`extension/`), pengujian `unittest` & `node --test`.
- Field baru di payload `/analyze` (`checks.grayscale_bottom_stamp`, `quality.any_grayscale_bottom_stamp`) harus bersifat aditif agar backward-compatible dengan seluruh tes & caller eksisting (termasuk yang tidak mengirim field `checks` secara lengkap).
- Perubahan harus terisolasi bersih agar tidak bentrok dengan modul `doc_highlighter.py` maupun perubahan paralel lain di repo.

---

## 4. Approaches Considered

1. **Opsi 1 (Dipilih) — Deteksi Stempel Abu-abu (OpenCV) + Auto-Pilih `3g` + Multi-Tombol TMS di Side Panel**
   - *Trade-off:* Akurat membedakan fotokopi hitam-putih berstempel (`3d`) vs Daftar Nilai putih/B&W tanpa stempel sama sekali (`3g`) seperti kasus screenshot, sekaligus menangani scan berwarna tanpa stempel; butuh restart OCR server dan ada peluang kecil stempel fotokopi super pudar lolos ke `3g` (termitigasi oleh tombol sekunder `[3d]` di Side Panel).
2. **Opsi 2 — Prioritaskan `3g` di Atas `3d` Hanya di JS (Tanpa Detektor Grayscale)**
   - *Trade-off:* Nol perubahan backend, tetapi semua fotokopi hitam-putih berstempel ikut memilih `3g` alih-alih `3d`.
3. **Opsi 3 — Tetap `3d` di Atas `3g`; Auto-Pilih `3g` Hanya Saat Scan Berwarna**
   - *Trade-off:* Deteksi `3d` tetap 100% ketat, tetapi kasus Daftar Nilai kertas putih tanpa cap seperti screenshot masih terpilih `3d` bukan `3g`.

**Alasan Pilihan:** Pengguna menyetujui Opsi 1 (rekomendasi) agar kasus Daftar Nilai tanpa cap stempel otomatis memilih `"Transkrip Nilai tidak memenuhi persyaratan"` dengan pesan utama `3g`, tanpa mengorbankan akurasi `3d` pada fotokopi hitam-putih biasa.

---

## 5. Decided Details & Builder Scope

- **Sudah Diputuskan:**
  - Teks dropdown target untuk `3g`: `"Transkrip Nilai tidak memenuhi persyaratan"`.
  - Template pesan utama untuk `3g`: `TRANSKRIP / DAFTAR NILAI: TIDAK ADA PENGESAHAN / TIDAK ADA CAP BASAH` (sudah ada di `rules_2026.json` id `3g`).
  - Cakupan: SLTA (`transkrip_slta`) dan S-1/PT (`transkrip`, hanya jika `bottom_stamp` dan `transkrip_tte` keduanya tidak terdeteksi).
  - Status finding `3g` di Side Panel tetap `WARN` (agar verifikator tetap cek visual stempel pudar/hitam), namun `evaluateTranskripAutoTmsReason` secara eksplisit mengizinkan `3g` memicu auto-pilih dropdown dengan aturan prioritas Opsi 1.
- **Diserahkan ke Implementer (*Builder*):**
  - Heuristik & kalibrasi OpenCV untuk `detect_grayscale_bottom_stamp(gray)` (memastikan kasus screenshot *Dania Aldayanti* → `False`, sedangkan fotokopi B&W berstempel bulat/oval → `True`, menolak garis tabel/teks/tanda tangan tipis).
  - Tata letak tombol sekunder di `renderFindingCard` (`sidepanel.js`) saat kartu memiliki >1 `tms_id`.
  - Rincian unit test Python (`unittest`) dan JS (`node --test`).
