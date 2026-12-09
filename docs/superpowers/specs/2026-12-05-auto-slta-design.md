# Auto SLTA Mode — Short Design

## Intent & Why
Mempercepat verifikasi pelamar **SLTA (Pengadministrasi Perkantoran + Formasi Umum)** di SSCASN dengan mengotomatisasi alur buka peserta → scan `Mode Cepat SLTA` → skip (refresh) otomatis bila muncul kasus bermasalah/beda data krusial (seperti Tempat Lahir SSCASN `PESISIR BARAT` ≠ e-KTP `PD HALUAN`), sambil menjaga keputusan & klik **SUBMIT VERIFIKASI** tetap 100% manual.

## Goals, Non-Goals, Anti-Goals
- **Goals:**
  - Toggle **Auto SLTA (ON/OFF)** di Side Panel khusus `PENGADMINISTRASI PERKANTORAN` + `UMUM`.
  - Di halaman list pelamar: pastikan filter SLTA+Umum aktif, lalu otomatis klik `VERIFIKASI` pada kartu UMUM teratas.
  - Di halaman detail pelamar: otomatis tunggu halaman siap → jalankan `Mode Cepat SLTA`.
  - Auto-skip (refresh `location.reload()`) setelah jeda 1,5 detik (bisa dibatalkan) jika hasil scan memenuhi syarat skip:
    1. Ada temuan **TMS**, **atau**
    2. Ada **beda data kolom SSCASN vs e-KTP** (Tempat Lahir / Tgl Lahir / Nama / NIK), **atau**
    3. Jumlah sel warning (`⚠️`) di tabel cek silang **≥ 2**.
  - Jika aman/bersih: berhenti di halaman detail agar verifikator cek visual & klik **SUBMIT VERIFIKASI** manual; setelah kembali ke halaman list, otomatis lanjut ke peserta teratas berikutnya selama Auto SLTA masih ON.
- **Non-Goals:**
  - Tidak berlaku untuk formasi non-SLTA / Formasi Khusus (Disabilitas, Cum Laude, OAP).
  - Tidak menyimpan atau mengekspor riwayat peserta ke server eksternal.
- **Anti-Goals:**
  - **TIDAK PERNAH** mengklik `SUBMIT VERIFIKASI`, `SIMPAN DRAF`, toggle MS/TMS, atau mengubah form keputusan SSCASN.
  - Tidak masuk infinite loop saat OCR server offline, filter gagal, atau tidak ada kartu UMUM tersisa (batas pengaman maksimal 10x skip berturut-turut → auto-pause).

## Constraints
- Chrome Extension Manifest V3 (`sidepanel.js` + `content.js`), tetap 100% lokal (OCR di `127.0.0.1:8765`).
- SSCASN SPA behavior: refresh (F5 / `location.reload()`) pada halaman `/detail` otomatis mengembalikan ke halaman list `/Verifikator/<id>`, dan peserta teratas berganti ke pelamar baru.
- Chip filter `Jabatan: PENGADMINISTRASI PERKANTORAN` & `Jenis Formasi: UMUM` biasanya tetap aktif pasca-refresh; jika belum aktif, jalankan `applySltaUmumFilter()`.

## Approaches Considered
1. **Pendekatan A — Side Panel Orchestrator + Content Script Actions (Dipilih):**
   - `sidepanel.js` memegang state machine Auto SLTA (`autoSltaEnabled`, counter skip, timer batal 1,5 dtk) dan memantau URL/status halaman tab aktif; `content.js` hanya melakukan aksi DOM aman (cek/pasang filter, klik tombol `VERIFIKASI` kartu UMUM pertama, `location.reload()`).
   - *Trade-off:* Side Panel harus tetap terbuka (sudah menjadi alur kerja normal verifikator).
   - *Alasan dipilih:* Langsung memakai `runQuickSltaCheck()` yang sudah ada tanpa duplikasi logika OCR/rules, dan hasil tabel selalu terlihat sebelum submit manual.
2. **Pendekatan B — Full Background Autonomous Loop:**
   - Loop berjalan di `background.js` meski Side Panel ditutup.
   - *Trade-off:* Perlu memindahkan seluruh orkestrasi OCR/rules keluar dari Side Panel dan kurang transparan untuk verifikasi manual.

## Decided Details
- UI di Side Panel Tab 1: blok kecil **Auto SLTA (Manual Submit)** dengan tombol **Mulai Auto SLTA / Stop Auto**, status singkat (misal `Menunggu list...`, `Scan...`, `Skip dalam 1.5 dtk [Batal]`, `Siap Cek Manual`), dan counter `Skip beruntun: X/10`.
- Status ON/OFF disimpan di `chrome.storage.local` (otomatis di-reset ke OFF bila klik Stop, kena batas 10x skip, atau OCR server offline).
- `runQuickSltaCheck()` mengembalikan ringkasan terstruktur `{ hasTms, hasWarn, sscasnMismatchFields, matrixWarnCount, aborted }` untuk dievaluasi oleh loop Auto SLTA.

## Left to the Builder
- Detail deteksi kesiapan DOM halaman detail (polling singkat sampai NIK/nama & tombol dokumen muncul sebelum memulai `Mode Cepat SLTA`, timeout aman).
- Penanganan agar 1 peserta yang sama (berdasarkan NIK/no_register di halaman detail) tidak di-scan ulang berulang kali saat sedang menunggu submit manual.
