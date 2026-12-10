# Unified Active TMS Guard ("Tahan Aku") — Design Doc

**Tanggal:** 2026-12-10  
**Ukuran Perubahan:** Project (lintas `rules_engine.js`, `content.js`, `sidepanel.js`, serta unit & E2E tests)  
**Ruang Lingkup:** `verdok-copilot`
- Extension: `extension/rules_engine.js`, `extension/content.js`, `extension/sidepanel.js`
- Tests: `extension/test_age_guard.mjs`, `extension/test_tms_guard.mjs` (baru)

---

## 1. Intent & Why

Saat ini di `verdok-copilot`, hanya kasus **Usia TMS** yang memiliki pengaman aktif di halaman `/detail` SSCASN (`#verdok-age-guard-banner`, `#verdok-age-guard-modal`, blokir toggle `Valid`, blokir `SUBMIT VERIFIKASI` / `SIMPAN DRAF`, dan blokir `SET_DOC_VALID`).

Akibatnya, saat verifikator memeriksa pelamar yang lolos cek Usia & Transkrip (bahkan Transkrip otomatis tercentang `Valid`) tetapi **dokumen lain jelas `TMS`** — misalnya kasus nyata **Surat Lamaran salah instansi tujuan** (`"Mahkamah Agung"` alih-alih Kementerian Hukum RI, kode TMS `2g`) — temuan TMS hanya tampil pasif di Side Panel dan arsir PDF. Jika tangan verifikator refleks mengklik `Valid` pada kartu bermasalah atau langsung menekan `SUBMIT VERIFIKASI`, pelamar yang seharusnya TMS bisa nyaris lolos sebagai MS.

Desain ini memperluas pengaman aktif `"Tahan Aku"` menjadi **Unified Active TMS Guard** untuk **seluruh temuan yang benar-benar `TMS`** (`severity === "TMS"`, ditambah konflik Usia yang sudah ada di guard Usia), di tingkat kartu dokumen maupun tombol `SUBMIT VERIFIKASI` / `SIMPAN DRAF`.

---

## 2. Goals, Non-Goals, Anti-Goals

- **Goals:**
  1. Menahan upaya meloloskan (MS) pelamar yang memiliki temuan **`TMS`** pada bagian mana pun:
     - **Biodata & Syarat Inti:** Usia (`3n`/`3o`/`3p` + konflik tgl lahir Usia), Program Studi SSCASN (`3l`/`3m`), IPK `< 2,75` (`3j`) → dipetakan ke kartu `transkrip`.
     - **Transkrip / Daftar Nilai / Akreditasi:** seluruh finding `severity === "TMS"` (mis. `2m`, `3d`, `3f`, `3j`, `3m`, `3s`, `4a`) → dipetakan ke kartu `transkrip`.
     - **Surat Lamaran & Pernyataan:** seluruh finding `severity === "TMS"` (mis. `2g` salah instansi/Kemenkumham, `2d` hitam-putih/fotokopi, `2e`/`2k`/dll.) → dipetakan ke kartu `surat_lamaran`.
     - **Dokumen Khusus lain (bila dipindai dari halaman SSCASN):** `disabilitas` (mis. `6b` bukan RS/Faskes Pemerintah), `oap`, `akreditasi` (jika kartu terpisah tersedia di halaman; bila tidak ada kartu `akreditasi` terpisah, fallback ke `transkrip`) → dipetakan ke kartu masing-masing.
  2. Menampilkan **1 banner merah lengket terpadu** di atas halaman `/detail` SSCASN ketika ada ≥ 1 item TMS aktif, merangkum kartu yang bermasalah beserta kode/alasannya.
  3. Memblokir klik/keyboard (`Enter`/`Space`) toggle **OFF → ON (`Valid`)** khusus pada kartu yang sedang memiliki item TMS aktif dengan **modal pop-up `"TAHAN!"`** (menawarkan `🛡️ Tahan & Batalkan (Tetap Tidak Valid)` vs override eksplisit `Tetap Validkan (Abaikan)`).
  4. Memblokir klik/keyboard **`SUBMIT VERIFIKASI` / `SIMPAN DRAF`** dengan **modal pop-up `"TAHAN SUBMIT!"`** jika masih ada kartu TMS yang berstatus `Valid`, atau belum ada satu pun kartu yang berstatus `Tidak Valid`, atau kartu dokumen tidak terbaca (`totalCards === 0`). Tombol aman pada modal langsung menggulir layar ke kartu TMS pertama yang masih perlu ditandai `Tidak Valid`.
  5. Memberi proteksi lapis dalam pada `SET_DOC_VALID` dan `SET_SURAT_LAMARAN_VALID` agar tidak pernah otomatis mencentang `Valid` kartu yang memiliki TMS aktif.
  6. Menjaga isolasi ketat antar pelamar (`applicantKey`) dan antar sumber konteks (`biodata` vs `doc:<docType>` vs `full`), serta tidak pernah mengunci tab SSCASN dari drag-drop file lokal di Tab 2.
  7. Mempertahankan kompatibilitas penuh dengan seluruh kontrak guard Usia eksisting (`test_age_guard.mjs`, `GET_PAGE_AGE_GUARD_STATUS`, `SET_PAGE_AGE_GUARD_CONTEXT`, ID elemen guard).

- **Non-Goals:**
  - **Tidak** memicu banner atau pop-up penahan untuk temuan **`WARN`** (seperti `WARN Beda Penempatan 2f`, `WARN Dokumen Buram 2b/3a`, `WARN TTD/Meterai kurang jelas 2h/2i/2j`, `WARN Cap Stempel tidak terdeteksi 3g`, `WARN Masa Berlaku Akreditasi 4b`, `WARN Indikasi Legalisir 3d`, Kompulir Col E, maupun `prodiOcrCheck` ketika `prodiCheck` SSCASN berstatus `MS`).
  - **Tidak** memicu penahan untuk error jaringan/fetch atau PDF `corrupt: true` (`3b`/`2c`), sesuai aturan Bahan Verdok Slide 7 (cek koneksi / buka manual terlebih dahulu).
  - **Tidak** mengubah aturan `Auto-Valid`, `Auto-Pilih Alasan Tidak Valid`, atau melakukan auto-submit / auto-uncheck kartu SSCASN secara diam-diam.

- **Anti-Goals:**
  - **Jangan** pernah memblokir aksi mematikan toggle (`Valid` → `Tidak Valid`).
  - **Jangan** pernah memblokir toggle `Valid` pada kartu yang *bersih* (contoh: mencentang `Transkrip` Valid ketika hanya `Surat Lamaran` yang TMS `2g`, atau sebaliknya).
  - **Jangan** pernah membocorkan status TMS pelamar sebelumnya ke pelamar berikutnya, maupun menghapus item TMS kartu lain saat melakukan scan ulang 1 dokumen di Tab 2 pada pelamar yang sama.

---

## 3. Constraints

- Tetap 100% read-only & client-side di Chrome Extension MV3 (`extension/rules_engine.js`, `extension/content.js`, `extension/sidepanel.js`) tanpa menambah endpoint backend baru atau mengklik `SUBMIT`/`SIMPAN` secara otomatis.
- Harus bekerja di seluruh alur pemeriksaan yang berjalan pada `/detail` SSCASN:
  - `Mode Cepat SLTA` (`runQuickSltaCheck`)
  - `Mode Cepat S-1` (`runQuickS1Check`, baik normal maupun via `commitPageActions()` setelah S-1 Hunt berhenti di target)
  - Verifikasi manual / `Baca Saja` (`runVerification`)
  - Scan 1 dokumen langsung dari halaman SSCASN (`analyzeFileWithOcr` dengan `options.fromSscasnDoc`)
- Harus kompatibel dengan struktur switch SSCASN (`input[type="checkbox"]`, `[role="switch"]`, `mat-slide-toggle` MDC beserta sibling `<label>`).

---

## 4. Approaches Considered

1. **Pendekatan 1 (Dipilih) — Unified Active TMS Guard ("Tahan Aku" Terpadu per Kartu + Saat Submit)**
   - Memperluas guard Usia eksisting menjadi satu mesin guard terpadu berbasis daftar item TMS per kartu dokumen, dengan banner lengket terpadu, pop-up modal saat mengaktifkan `Valid` pada kartu bermasalah, pop-up modal saat `SUBMIT VERIFIKASI` / `SIMPAN DRAF` jika masih ada kartu TMS yang `Valid` (atau belum ada kartu `Tidak Valid`), serta proteksi `SET_DOC_VALID` & `SET_SURAT_LAMARAN_VALID`.
   - *Trade-off:* UX seragam dengan guard Usia, nol gangguan ketika verifikator memang langsung menandai `Tidak Valid`, mencegah salah klik sedini mungkin (saat toggle kartu maupun saat Submit), dan menghindari banner/modal bertumpuk. Membutuhkan perluasan deteksi jenis kartu & status toggle per jenis kartu di `content.js`.

2. **Pendekatan 2 — Pop-up Langsung Muncul Begitu Scan Selesai + Penahan Submit**
   - Memunculkan modal pop-up otomatis di tengah layar segera setelah OCR menemukan TMS, ditambah penahan Submit.
   - *Trade-off:* Mustahil terlewat sesaat setelah scan, tetapi memaksa verifikator menutup pop-up terlebih dahulu pada setiap pelamar TMS sebelum bisa memilih dropdown alasan TMS di SSCASN.

3. **Pendekatan 3 — Penahan Hanya di Tombol `SUBMIT VERIFIKASI` / `SIMPAN DRAF`**
   - Hanya menampilkan banner + memblokir Submit tanpa memblokir toggle `Valid` di kartu.
   - *Trade-off:* Implementasi lebih sederhana, tetapi tidak langsung menahan di momen tangan refleks mengklik `Valid` pada kartu yang sebenarnya TMS.

**Alasan Pilihan:** Pengguna memilih Pendekatan 1 karena alurnya paling konsisten dengan guard Usia, tidak memperlambat penanganan pelamar TMS, dan menjaga kedua titik rawan salah MS (`Valid` kartu + `SUBMIT VERIFIKASI`).

---

## 5. Architecture & Decided Details

### 5.1 Ekstraksi Item TMS Terstruktur (`extension/rules_engine.js`)
Menambahkan helper murni `collectActiveTmsGuardItems(params)` yang mengembalikan array terdeduplikasi item TMS aktif `{ key, source, cardKind, tmsId, title, detail }`:
- **Sumber `"biodata"`:**
  - `usiaChecks` dengan `severity === "TMS"` → `cardKind: "transkrip"` (Usia TMS ditangani terintegrasi dengan Age Guard).
  - `prodiCheck` dengan `severity === "TMS"` (`3l`/`3m`) → `cardKind: "transkrip"` (catatan: `prodiOcrCheck` saja ketika `prodiCheck` tidak TMS sengaja **tidak** masuk untuk menghindari false-positive Konsentrasi/Peminatan).
  - `ipkCheck` dengan `severity === "TMS"` (`3j`) → `cardKind: "transkrip"`.
- **Sumber `"doc:transkrip"`** (dari `transkripData` ketika `transkripData?.ok && !transkripData?.corrupt`):
  - Setiap item di `transkripData.findings` dengan `String(f.severity || "").toUpperCase() === "TMS"` → `cardKind: "transkrip"`.
- **Sumber `"doc:surat_lamaran"`** (dari `lamaranData` ketika `lamaranData?.ok && !lamaranData?.corrupt`):
  - Setiap item di `lamaranData.findings` dengan `String(f.severity || "").toUpperCase() === "TMS"` → `cardKind: "surat_lamaran"`.
- **Sumber `"doc:<docType>"`** untuk dokumen tunggal dari SSCASN (`akreditasi`, `disabilitas`, `oap`, `transkrip_slta`, `transkrip`, `surat_lamaran`):
  - Jika `docData?.ok && !docData?.corrupt`, setiap finding `severity === "TMS"` dipetakan ke `cardKind` dokumen terkait (`transkrip_slta` → `"transkrip"`, selain itu sesuai `docType`).

### 5.2 Sinkronisasi Konteks & Merge per Sumber (`extension/sidepanel.js` ↔ `extension/content.js`)
- Menambahkan pesan `SET_PAGE_TMS_GUARD_CONTEXT` (dan mempertahankan handler `SET_PAGE_AGE_GUARD_CONTEXT` serta `pushAgeGuardContextToTab` / alias kompatibel untuk Usia):
  - Payload: `{ applicantKey, url, mode, source, jenjang, hasUsiaTms, hasOcrUsiaWarn, ocrKtpDob, ocrTranskripDob, tmsItems }`.
  - **`mode: "replace"`** (dipakai `runQuickSltaCheck`, serta `runQuickS1Check` setelah hasil `transkripData` + `lamaranData` tersedia—langsung jika `!deferPageMutations`, atau di dalam `commitPageActions()` jika `deferPageMutations: true`): mengganti seluruh item guard untuk `applicantKey` tersebut agar selalu sinkron dengan hasil scan lengkap terbaru.
  - **`mode: "merge_source"`** (dipakai `runVerification` dengan `source: "biodata"`, dan `sendFileToOcr` dengan `fromSscasnDoc` memakai `source: "doc:<cardKind>"`): hanya memperbarui item untuk `source` terkait pada `applicantKey` yang sama, sehingga scan 1 dokumen di Tab 2 tidak menghapus TMS biodata atau TMS kartu lain.
  - Jika `applicantKey` kosong (mis. saat `init()` sebelum halaman dibaca) sementara tab sudah punya pelamar aktif, `runVerification` tidak mengirim/menimpa konteks tab, dan `content.js` menolak mencocokkan konteks ber-`applicantKey` kosong terhadap pelamar aktif ber-`applicantKey`.
  - Jika `applicantKey` berubah dibanding pelamar aktif sebelumnya, `content.js` mengosongkan seluruh konteks & `bypassKeys` sebelum menyimpan konteks baru.
  - `sendFileToOcr` hanya mengirim konteks bila `options?.fromSscasnDoc` ada; upload/drop file lokal tidak pernah memengaruhi tab SSCASN.

### 5.3 Evaluasi & Interaksi Guard di Halaman SSCASN (`extension/content.js`)
- **Identifikasi kartu dokumen:**
  - Memperluas `findDocCardScopeForToggle`, `getDocCardKindFromScope`, dan `getAllDocCardValidSummary` agar mendukung `transkrip`, `surat_lamaran`, `akreditasi`, `disabilitas`, dan `oap`, serta mengembalikan ringkasan per kartu (`byKind[kind] = { kind, scope, valid }`, `cards[]`, `totalCards`, `transkripValid`, `anyInvalid`).
  - Memetakan item dengan `cardKind === "akreditasi"` ke `"akreditasi"` jika kartu `akreditasi` terpisah ditemukan di halaman, atau fallback ke `"transkrip"` jika tidak ada kartu `akreditasi` terpisah (mis. PDF gabungan S-1 Umum).
- **Evaluasi Terpadu (`evaluatePageTmsGuard` + alias `evaluatePageAgeGuard`):**
  1. Tetap menjalankan evaluasi Usia langsung dari DOM SSCASN + konteks OCR Usia (`hasPrimaryTms` / `hasConflictTms`), sehingga Usia TMS tetap aktif 0 ms bahkan sebelum Side Panel dipicu.
  2. Menggabungkan temuan Usia (bila ada) dengan `tmsItems` aktif dari Side Panel untuk `applicantKey` yang cocok.
  3. Menghasilkan `{ blocked, severity, headline, items, affectedKinds, jenjang, ..., tmsId }` (tetap menjaga seluruh properti return `evaluatePageAgeGuard` untuk kompatibilitas mundur).
- **Banner Merah Lengket (`#verdok-age-guard-banner`):**
  - Tampil tunggal di atas halaman bila `guard.blocked === true`.
  - Jika hanya Usia → mempertahankan teks jelas Usia TMS.
  - Jika ada non-Usia (atau gabungan Usia + kartu lain) → merangkum seluruh kartu bermasalah beserta kode/judul TMS-nya dan instruksi tegas kartu mana yang harus diset **Tidak Valid**.
- **Blokir Toggle `Valid` Kartu (`handleTmsGuardInteraction`):**
  - Pada klik atau `keydown` (`Enter`/`Space`) di toggle kartu dokumen (`scope` dengan `kind`):
    - Jika toggle saat ini sudah `Valid` (`true`) → **selalu lolos** (tidak pernah memblokir `Valid` → `Tidak Valid`).
    - Jika `guard.blocked` dan `kind` termasuk dalam `guard.affectedKinds` dan belum ada bypass key `toggle:${kind}|${applicantKey}` → cegah aksi (`preventDefault` + `stopPropagation` + `stopImmediatePropagation`) dan tampilkan modal `#verdok-age-guard-modal` berisi pelamar, daftar item TMS khusus kartu tersebut, dan instruksi memilih `Tidak Valid` + alasan TMS.
    - Jika `kind` tidak ada di `guard.affectedKinds` (kartu bersih) → lolos normal.
- **Blokir `SUBMIT VERIFIKASI` / `SIMPAN DRAF`:**
  - Ketika tombol `SUBMIT VERIFIKASI` / `SIMPAN DRAF` ditekan dan `guard.blocked` serta belum ada bypass key `submit|${applicantKey}`:
    - Hitung kartu TMS yang belum beres (`unresolvedKinds`: setiap `kind` di `guard.affectedKinds` yang kartunya terdeteksi di DOM dengan `valid === true`).
    - Tahan Submit jika `unresolvedKinds.length > 0 || (docSummary.totalCards > 0 && !docSummary.anyInvalid) || docSummary.totalCards === 0`.
    - Modal `#verdok-age-guard-modal` (`mode: "submit"`) menampilkan semua kartu & temuan TMS yang belum ditandai `Tidak Valid`, dan tombol **`🛡️ Tahan Submit — Cek Kartu TMS`** menutup modal lalu scroll ke kartu bermasalah pertama.
    - Begitu semua kartu TMS berstatus `Tidak Valid`, Submit berjalan lancar tanpa modal.
- **Auto-Valid Guard:**
  - `setDocumentValid` dan `setSuratLamaranValid` keduanya mengecek apakah `cardKind` terkait (`"transkrip"` / `"surat_lamaran"`) diblokir oleh `evaluatePageTmsGuard()`, dan menolak dengan `{ ok: false, blockedByAgeGuard: cardKind === "transkrip" && ageBlocked, blockedByTmsGuard: true, reason }` jika aktif.

---

## 6. Left to the Builder

- Penyesuaian copy pesan banner & modal (termasuk label ramah pengguna per `cardKind`: `Transkrip / Daftar Nilai`, `Surat Lamaran & Pernyataan`, `Akreditasi`, `Surat Keterangan Disabilitas`, `Dokumen OAP`) dan tata letak daftar item TMS di dalam modal saat ada > 1 temuan.
- Pembuatan helper di `sidepanel.js` untuk `pushTmsGuardContextToTab` (dan pembaruan titik panggil di `runVerification`, `runQuickSltaCheck`, `runQuickS1Check`, dan `sendFileToOcr`).
- Penyusunan test suite lengkap di `extension/test_tms_guard.mjs` (mencakup kasus screenshot `2g` Surat Lamaran, multi-TMS Transkrip + Surat Lamaran, SLTA & S-1 `Mode Cepat`, `deferPageMutations` S-1 Hunt, Tab 2 `fromSscasnDoc` vs local drop, isolasi antar pelamar, `setSuratLamaranValid` & `setDocumentValid`, serta verifikasi nol blokir pada `WARN`-only dan `corrupt: true`) sambil memastikan seluruh 17+ test JS yang ada (`test_age_guard.mjs`, dll.) lulus 100%.
