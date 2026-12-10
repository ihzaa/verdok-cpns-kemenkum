# Mode Cari Pasti MS S-1 (Strict Transkrip/Jurusan/IPK/Akreditasi + Bisa Berbarengan Cari TMS) — Short Design Doc

**Tanggal:** 2026-12-10  
**Ukuran Perubahan:** Perubahan kecil (*small change*)  
**Ruang Lingkup:** `verdok-copilot` (OCR Server + Extension)
- `ocr-server/s1_transkrip.py`, `ocr-server/doc_highlighter.py`, `ocr-server/test_s1_transkrip.py`, `ocr-server/test_doc_highlighter.py`
- `extension/rules_engine.js`, `extension/sidepanel.html`, `extension/sidepanel.css`, `extension/sidepanel.js`
- `extension/test_s1_rules.mjs`, `extension/test_s1_tms_hunt.mjs`, `extension/test_auto_notif_sound.mjs`

---

## 1. Intent & Why

Saat memverifikasi pelamar **S-1 Formasi Umum**, saat ini `verdok-copilot` hanya menyediakan mode berburu **🎯 Cari TMS Cepat S-1** (`#chkS1TmsHunt`). Verifikator juga membutuhkan mode berburu **✅ Cari Pasti MS S-1** yang **ketat (*strict*) pada aspek Transkrip, Jabatan↔Jurusan/Prodi, IPK, Tanggal Lulus & Akreditasi, Usia, serta e-KTP**, sambil **melonggarkan Surat Lamaran secara default** (tetap di-OCR & di-arsir untuk cek manual cepat oleh verifikator, tidak langsung skip hanya karena `WARN` meterai/TTD/butir, dengan opsi sub-centang strict Surat Lamaran bila ingin mengunci ketat keduanya):
- Pelamar yang ragu-ragu pada Transkrip/Jurusan/IPK/Tanggal Lulus/Akreditasi/e-KTP langsung **auto-tutup & looping** ke pelamar berikutnya tanpa menyentuh form SSCASN.
- Jika pelamar hanya mengunggah Transkrip (tanpa SS/sertifikat akreditasi terpisah) **tetapi pada Transkrip tertulis keterangan Terakreditasi kuat (mis. `Terakreditasi A/B/C/Unggul/Baik`, `SK BAN-PT/LAM-PT`, `Status/Peringkat Akreditasi`)**, syarat akreditasinya dianggap **MS**, sambil tetap dicek ketat Jabatan↔Jurusan/Prodi, IPK, keaslian/cap/TTE, Usia, dan e-KTP.
- Opsi **Cari Pasti MS S-1** dapat dicentang **sendirian** maupun **berbarengan** dengan **🎯 Cari TMS Cepat S-1**, sehingga dalam mode gabungan ekstensi berhenti pada kasus **Pasti TMS** atau **Pasti MS** dan otomatis me-skip kasus abu-abu (`WARN`).

---

## 2. Goals, Non-Goals & Anti-Goals

- **Goals:**
  1. **UI Independen & Dapat Dicentang Berbarengan (`sidepanel.html` + `sidepanel.css`):**
     - Menambah kotak hijau `#wrapS1MsHunt` tepat di bawah `#wrapS1TmsHunt` (hanya tampil di mode **S-1 Umum**, tersembunyi di SLTA):
       - Centang utama `#chkS1MsHunt` (default **OFF**, tersimpan di `s1MsHuntEnabled`): **✅ Cari Pasti MS S-1** *(strict Transkrip/Jurusan/IPK/Akred • auto-tutup & looping jika ragu/non-MS)* + badge counter skip `#s1MsHuntCounterBadge`.
       - Sub-centang di `#wrapS1MsHuntOptions` (tampil saat `#chkS1MsHunt` ON, tersimpan di `chrome.storage.local`):
         - `#chkS1MsHuntStrictProdiIpk` (default **ON**, `s1MsHuntStrictProdiIpk`): **Wajib OCR Transkrip terbaca jelas** — Prodi, IPK cocok SSCASN, serta Tanggal Lulus cocok masa berlaku SS Akreditasi (atau keterangan Terakreditasi inline kuat di Transkrip).
         - `#chkS1MsHuntStrictLamaran` (default **OFF**, `s1MsHuntStrictLamaran`): **Kunci ketat Surat Lamaran juga** (opsional — jika OFF, Surat Lamaran tetap di-OCR & di-arsir untuk cek manual cepat, hanya skip bila `TMS`/mismatch/gagal unduh; jika ON, wajib lolos Auto-Valid penuh + ≥10/11 butir + identitas ketat).
     - Kedua kotak (**Cari TMS** & **Cari Pasti MS**) sepenuhnya independen: bisa ON salah satu atau ON keduanya berbarengan.
  2. **Penutupan Celah Backend OCR (`ocr-server/s1_transkrip.py` + `doc_highlighter.py`):**
     - **Pemisahan Akreditasi Inline Kuat (`akred_inline_ms`) vs Clue Lemah (`akred_inline_detected`) + Anti-Negasi (Celah #2):**
       - Guard anti-negasi menolak frasa `"Tidak Terakreditasi"`, `"Belum Terakreditasi"`, `"Non-Terakreditasi"`.
       - `akred_inline_ms = True` hanya untuk frasa eksplisit terakreditasi (mis. `Terakreditasi` + peringkat/lembaga/SK atau kata `Terakreditasi` utuh bukan negasi, `Accredited`, `Status/Peringkat/SK Akreditasi ...`, `Akreditasi BAN-PT/LAM-PT ...`) → emit `severity: "MS"`, `tms_id: ""`, judul `"Keterangan Akreditasi Inline Terbaca di Transkrip (MS Akreditasi)"`, dan highlighter hijau `"MS Akred Inline"`.
       - Clue lemah saja (mis. hanya menyebut `PDDIKTI` / `Bianglala` di footer tanpa kata terakreditasi/peringkat/SK) → `akred_inline_detected = True`, `akred_inline_ms = False` → tetap emit `WARN 4a` (bukan TMS 4a, tapi **bukan Pasti MS** → auto-skip di Cari Pasti MS!), highlighter kuning `"CEK Akred Inline (4a)"`.
       - Transkrip 1 halaman polos tanpa keduanya → tetap **`TMS 4a`**. Cum Laude tidak berubah.
     - **Guard Halaman Buram/Kosong pada PDF 2+ Halaman untuk Jalur Inline MS (Celah #3):**
       - Ekspos `checks["any_page_blurry"]` dan `checks["has_sparse_extra_page"]` (true bila `page_count >= 2` dan ada halaman non-akreditasi dengan teks sangat minim/buram) agar PDF 2+ halaman yang halaman 2-nya adalah SS akreditasi buram (`4e`)/tak terbaca tidak lolos lewat jalur inline MS.
     - **Tanggal Lulus Eksak & Penguatan Multi-Baris Bianglala/PDDIKTI (Celah #1 & #4):**
       - Perkuat `_GRAD_LABEL_RE` (`lulus pada tanggal`, `graduated on/date`).
       - Ekspos `checks["akred_grad_used"]` (`YYYY-MM-DD`/`YYYY`/`""`) dan `checks["akred_grad_exact"]` (`bool`).
       - Pada tabel SS Bianglala/PDDIKTI multi-baris: saat halaman Prodi/PT memuat beberapa baris prodi/rentang berbeda (`len(akred_prodi_candidates) > 1` atau fallback multi-row tanpa single-prodi candidate dengan `>= 2` rentang berbeda), cocokkan rentang tanggal **khusus pada baris yang memuat Prodi/PT pelamar**; jika tidak bisa diisolasi per-baris secara pasti, ekspos `checks["akred_multi_row_ambiguous"] = True` agar Cari Pasti MS melakukan **auto-skip** (bukan mencampur tanggal Prodi lain!).
     - **Deteksi Jenjang Non-S1 Menyamar di Transkrip (Celah #5):**
       - Deteksi frasa jenjang non-S1 eksplisit pada halaman Transkrip (`Diploma III`/`D-III`/`Ahli Madya`, `Diploma IV`/`D-IV`/`Sarjana Terapan`/`S.Tr.`, `Magister`/`S-2`/`Strata 2`) ketika tidak ada penanda `S-1`/`Strata 1`/`Sarjana (S-1)`; ekspos `checks["non_s1_jenjang_found"]` dan emit `WARN` (`tms_id: "3m"`) agar Auto-Valid & Cari Pasti MS memblokir/auto-skip.
  3. **Evaluator Strict MS di `extension/rules_engine.js` (Fail-Closed, Menutup Celah #4–#8):**
     - `evaluateS1TranskripAutoValid`:
       - Menerima dua jalur sah akreditasi S-1 Umum: **(A) SS/Sertifikat Akreditasi terpisah** (`akred_present`, PT/Prodi hadir, sumber resmi, **tanggal lulus eksak `YYYY-MM-DD`** `akred_grad_exact !== false` mencakup masa berlaku `valid`/`jeda` tanpa fallback tahun-saja, nama PT & Prodi cocok, bukan `akred_multi_row_ambiguous`) **ATAU** **(B) Keterangan Terakreditasi Inline Kuat** (`!akred_present && akred_inline_ms`, dan bila `page_count >= 2` tidak `any_page_blurry`/`has_sparse_extra_page`).
       - Tetap menolak `non_s1_jenjang_found`, `TMS`/`WARN`, dan mewajibkan Usia, Jabatan↔Prodi, IPK, warna/cap/TTE, identitas e-KTP bersih.
     - `evaluateS1BiodataStrictMsPrecheck({ usiaChecks, prodiCheck, ipkCheck, tglKtp, tglIjazah, jabatan, prodi, ipk })`: cek 0 ms sebelum buka PDF — wajib `jabatan`, `prodi`, `ipk` terisi (Celah #8), Usia MS tanpa konflik KTP/Ijazah, Jabatan↔Prodi SSCASN MS (bukan TMS/Kompulir `WARN`), IPK SSCASN MS (≥ 2,75).
     - `evaluateS1StrictMsTranskrip({ usiaChecks, prodiCheck, prodiOcrCheck, ipkCheck, transkripData, ktpRef, sscasnIdentity, tglLulusRef, tahunLulusRef, perguruanTinggiRef, strictProdiIpk })`:
       - Wajib lolos `evaluateS1TranskripAutoValid`, nol `TMS`/`WARN`, nol `non_s1_jenjang_found`.
       - Identitas Transkrip ketat (Celah #6): `trCc.has_mismatch !== true`, dan saat `ktpRef.nama` ada wajib `trCc.fields.nama.status === "match"` (bukan hanya Tgl Lahir) serta `tgl_lahir` tidak `mismatch`.
       - Saat `strictProdiIpk` ON:
         - Wajib `checks.prodi_found` terisi, `checks.prodi_matches_ref === true`, dan `prodiOcrCheck.severity === "MS"`.
         - Wajib `checks.ipk_matches_ref === true`.
         - Jika `checks.akred_present === true`: wajib `perguruanTinggiRef` terisi & `checks.akred_pt_checked === true && checks.akred_pt_matches_ref === true` (Celah #8), `!checks.akred_multi_row_ambiguous` (Celah #1), **`checks.grad_date_found` (`YYYY-MM-DD`) terbaca jelas oleh OCR Transkrip**, `checks.akred_ranges.length > 0`, `checks.akred_validity in ["valid", "jeda"]`, serta konsisten dengan SSCASN (tolak bila `|year(grad_date_found) - tahunLulusRef| > 1` atau `tglLulusRef` > 60 hari lebih awal dari `grad_date_found`, Celah #4).
         - Jika `!checks.akred_present`: wajib `checks.akred_inline_ms === true` (bukan sekadar clue lemah!), dan jika `page_count >= 2` wajib `!checks.any_page_blurry && !checks.has_sparse_extra_page` (Celah #2 & #3).
     - `evaluateS1StrictMs(...)`:
       - Wajib `docFetchFailed === false`, nol dokumen ekstra tak dikenal di halaman detail selain KTP/Transkrip/Surat Lamaran (Celah #8).
       - **e-KTP ketat (Celah #6):** `ktpData.ok && !ktpData.corrupt`, nol `TMS`/`WARN`, `ktpData.cross_check?.has_mismatch !== true`, **Nama wajib `"match"`** AND minimal satu dari **NIK atau Tgl Lahir `"match"`** (saat referensi SSCASN tersedia).
       - **Transkrip+Akreditasi ketat:** lolos `evaluateS1StrictMsTranskrip`.
       - **Surat Lamaran (dilonggarkan by default sesuai keputusan verifikator, Celah #7):**
         - Wajib `lamaranData.ok && !lamaranData.corrupt`, nol `TMS` finding pada Surat Lamaran, dan `lamaranData.cross_check?.has_mismatch !== true` (bukan beda identitas).
         - Saat `strictLamaran === false` (default): `WARN` pada meterai/TTD/butir/kolom Surat Lamaran **TIDAK** memicu skip — tetap berhenti sebagai **HIT Pasti MS** agar verifikator cek visual cepat 2 detik (status secara transparan memberi tahu bila Surat Lamaran perlu cek visual).
         - Saat `strictLamaran === true` (opt-in): wajib lolos `evaluateSuratLamaranAutoValid`, nol `WARN`, `pernyataan_points` lengkap (`page_count >= 2`, `missing_numbers.length === 0`, `extra_numbers.length === 0`, `butir_count >= 10`), identitas Nama `"match"` + (NIK atau Tgl Lahir `"match"`), serta tidak ada peringatan `meterai_info` bermasalah.
  4. **Pipeline Fail-Fast Bertingkat di `sidepanel.js` (Opsi 1):**
     - **Tahap 1 — Biodata 0 ms:** jika Cari TMS ON & biodata TMS → **HIT TMS**. Jika Cari MS ON & biodata gagal precheck MS (atau ada dokumen ekstra tak dikenal): langsung **auto-skip 0 ms** (kecuali Cari TMS 1-halaman juga ON, lanjut khusus cek 1-halaman `<5ms`).
     - **Tahap 2 — Jumlah Halaman Transkrip ~5 ms:** ambil PDF Transkrip saja → `/pdf-page-count`.
       - Hanya Cari TMS ON (`tmsOn && !msOn`): perilaku lama 100% utuh (`2+` hal skip `<5ms`, `1` hal OCR cek `TMS` vs skip).
       - Cari MS ON & `!canStillBeMs` (khusus gabungan `tmsOn && want1Page`): `2+` hal skip `<5ms`, `1` hal OCR cek `TMS 4a`.
       - Cari MS ON & `canStillBeMs`: **baik `1` halaman maupun `2+` halaman** lanjut ke Tahap 3 OCR Transkrip (agar Transkrip 1 halaman ber-akreditasi inline kuat bisa HIT Pasti MS, sedangkan 1 halaman polos langsung kena `TMS 4a` → HIT TMS jika `tmsOn` atau skip jika MS-only).
     - **Tahap 3 — OCR Transkrip Saja (sebelum KTP & Lamaran):** jalankan `/analyze` Transkrip + rekonsiliasi Kompulir & graceful fallback inline-MS.
       - Jika Cari TMS juga ON & ada temuan `severity === "TMS"` pada Transkrip → langsung **HIT TMS**.
       - Jika gagal `evaluateS1StrictMsTranskrip` → **auto-skip langsung** tanpa membuka modal Surat Lamaran maupun OCR e-KTP.
     - **Tahap 4 — Scan KTP + Surat Lamaran Paralel (`runQuickS1Check` dengan `deferPageMutations: true`):** hanya jalan saat Transkrip lolos 100% strict! Reuse blob & hasil OCR Transkrip.
       - Jika lolos `evaluateS1StrictMs` → **HIT Pasti MS**: bunyikan chime khusus `"ms_found"`, jalankan `commitPageActions()` (auto-centang Valid + arsir stabilo), berhenti menunggu Submit manual (dan beri catatan singkat bila Surat Lamaran butuh cek visual).
       - Jika Cari TMS juga ON & ditemukan `TMS` jelas → **HIT TMS**: bunyikan `"tms_found"`, jalankan `commitPageActions()`, berhenti.
       - Jika gagal/ragu → **JANGAN panggil `commitPageActions()`**, langsung auto-tutup (`EXIT_DETAIL_TO_LIST`, `source: "hunt"`) & looping!
  5. **Notifikasi Suara & Status:**
     - Chime khusus `"ms_found"` pada `scheduleTlingChime` (berbeda dari `"tms_found"` dan `"found"`), plus label `#lblAutoNotifSound` adaptif.
- **Non-Goals:**
  - Tidak mengubah perilaku mode **SLTA Umum** atau Formasi Khusus (Cum Laude/Disabilitas/OAP).
  - Tidak mengubah kecepatan `<5ms` zero OCR untuk `2+` halaman saat hanya `#chkS1TmsHunt` yang dicentang.
- **Anti-Goals:**
  - **TIDAK PERNAH** klik `SUBMIT VERIFIKASI`, `SIMPAN DRAF`, atau mengisi textarea penolakan otomatis.
  - **TIDAK PERNAH** memutasi form SSCASN (centang Valid / dropdown TMS / arsir stabilo) pada pelamar yang akhirnya di-skip.
  - **TIDAK PERNAH** meloloskan `"Tidak/Belum Terakreditasi"`, clue `"PDDIKTI"` saja, tabel Bianglala multi-baris ambigu, jenjang non-S1 menyamar, atau SS akreditasi tanpa tanggal lulus eksak sebagai Pasti MS.
  - **TIDAK PERNAH** auto-skip diam-diam saat OCR Server offline/mati (tetap jeda otomatis).

---

## 3. Constraints

- Chrome Extension Manifest V3 + Local FastAPI/PyMuPDF OCR Server (`127.0.0.1:8765`), 100% lokal & offline.
- Graceful compatibility sebelum `./start.sh` di-restart (rekonsiliasi ringan di sisi ekstensi).
- Nol regresi pada seluruh unit test Python & Extension eksisting.

---

## 4. Approaches Considered

1. **Opsi 1 — Fail-Fast Bertingkat: Biodata (0 ms) → Transkrip dulu → baru KTP & Lamaran *(Dipilih)***
   - *Trade-off:* Perputaran skip jauh lebih cepat karena pelamar yang gagal/ragu di Biodata atau OCR Transkrip/Akreditasi langsung ditutup tanpa membuka modal PDF Surat Lamaran maupun OCR e-KTP; nol mutasi DOM SSCASN saat skip. Pada pelamar yang akhirnya HIT Pasti MS, waktu total ~1–1,5 dtk lebih lama dibanding paralel 3 dokumen sekaligus.
2. **Opsi 2 — Pre-Filter Biodata/Halaman lalu Paralel 3 Dokumen Sekaligus**
   - *Trade-off:* Lebih cepat ~1–1,5 dtk pada pelamar yang HIT Pasti MS, tetapi lebih lambat pada setiap pelamar yang di-skip karena tetap membuka modal Surat Lamaran dan menjalankan 3 OCR sekaligus meski Transkrip sudah gagal/`WARN`.

**Alasan Pilihan:** Pengguna memilih Opsi 1 (Fail-Fast Bertingkat) dengan penguncian ketat pada Transkrip/Jurusan/IPK/Tanggal Lulus/Akreditasi/e-KTP dan pelonggaran default pada Surat Lamaran untuk cek visual manual cepat.

---

## 5. Decided Details & Builder Scope

- **Sudah Diputuskan:**
  - Opsi 1 (Fail-Fast Bertingkat) di mode S-1 Umum; dapat dicentang independen maupun berbarengan dengan **🎯 Cari TMS Cepat S-1**.
  - Strict penuh pada Transkrip, Jabatan↔Jurusan/Prodi, IPK, Tanggal Lulus vs masa berlaku SS Akreditasi, akreditasi inline kuat = MS, e-KTP, serta seluruh 7 pengunci celah terkait (#1–#6 & #8).
  - Surat Lamaran dilonggarkan secara default (tetap di-OCR & di-arsir untuk cek manual cepat, hanya tolak jika `TMS`/mismatch/gagal unduh), dengan sub-centang opsional `#chkS1MsHuntStrictLamaran` (default OFF) bila ingin mengunci ketat Surat Lamaran juga.
- **Diserahkan ke Implementer (*Builder*):**
  - Implementasi detail multi-row range scoping, `akred_inline_ms` vs `akred_inline_detected`, anti-negasi, deteksi jenjang non-S1, dan highlight hijau `"MS Akred Inline"` di backend OCR.
  - Implementasi `evaluateS1BiodataStrictMsPrecheck`, `evaluateS1StrictMsTranskrip`, `evaluateS1StrictMs`, `deferPageMutations` + `commitPageActions()`, abort controller di semua tahap OCR hunt, serta unit test lengkap Python & JS.
