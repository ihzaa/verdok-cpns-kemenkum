# Percepatan Refresh & Perebutan Kartu SSCASN (Auto SLTA & Auto S-1) — Short Design Doc

**Tanggal:** 2026-12-07  
**Ukuran Perubahan:** Perubahan kecil (*small change*)  
**Ruang Lingkup:** `verdok-copilot/extension/`
- `extension/content.js`
- `extension/sidepanel.js`
- `extension/test_auto_list_error_refresh.mjs`

---

## 1. Intent & Why

Saat menggunakan **Auto SLTA** / **Auto S-1** di halaman daftar pelamar SSCASN, pengguna sering kalah cepat dari verifikator lain karena beberapa jeda bawaan pada mekanisme refresh dan polling:
1. Setelah menekan tombol **Refresh** SSCASN, `sidepanel.js` memasang tidur buta (`autoSltaCooldownUntil`) selama **1.400 ms** (atau **1.800 ms** pada kondisi *Data Tidak Ditemukan*), sehingga kartu yang sudah muncul di DOM diabaikan sampai cooldown habis.
2. Pada sweep ke-2, ke-4, dst., `refreshListAfterRoamingExhausted()` langsung melakukan **full page reload** (`RELOAD_SSCASN_PAGE`, cooldown **2.500–2.800 ms**) yang menghapus filter aktif dan memaksa pemasangan ulang dropdown Jabatan & Jenis Formasi.
3. Interval polling `300 ms`, jeda `200 ms` saat roaming kartu terkunci, guard silent-failure `2.200 ms × 2` (~4,4 detik), batas `20` tick (~6 detik) untuk list kosong tanpa banner, serta round-trip pesan antara `sidepanel.js` dan `content.js` sebelum tombol `VERIFIKASI` diklik.

---

## 2. Goals, Non-Goals, Anti-Goals

- **Goals:**
  1. **Refresh In-Page Prioritas Utama:** Di `refreshListAfterRoamingExhausted()`, prioritaskan tombol **Refresh** SSCASN secara berulang agar filter Jabatan & Jenis Formasi tetap terpasang. `RELOAD_SSCASN_PAGE` hanya menjadi cadangan jika tombol Refresh tidak tersedia/disabled atau gagal terus-menerus (mis. setelah beberapa kali percobaan tombol Refresh tetap buntu tanpa perubahan/error).
  2. **Deteksi & Auto-Klaim Instan via `MutationObserver` di `content.js`:** Saat `Auto` aktif di halaman list (terutama sesaat setelah tombol Refresh ditekan), `content.js` mengamati mutasi DOM (`MutationObserver`) sehingga begitu kartu pelamar yang valid & tidak masuk daftar exclude muncul dengan tombol `VERIFIKASI` aktif, tombol `VERIFIKASI` langsung diklik di dalam halaman tanpa menunggu tick polling sidepanel atau cooldown tetap berakhir.
  3. **Hilangkan Jeda Kosong & Percepat Loop di `sidepanel.js`:**
     - Turunkan interval polling `autoSltaPollTimer` dari `300 ms` menjadi `80–100 ms` (tetap dilindungi `autoSltaInFlight`).
     - Jangan memblokir hot-path list dengan `await checkOcrHealth()` (gunakan status cache + refresh non-blocking di latar belakang).
     - Ganti cooldown buta `1.400–1.800 ms` setelah tombol Refresh dengan guard singkat (~`250–350 ms` sambil menunggu state loading/tombol Refresh siap kembali) + sinyal instan dari `content.js` bila kartu sudah terdeteksi/diklik.
     - Hapus cooldown `200 ms` saat pindah kartu di `handleAutoListError()`, percepat guard silent-failure (`autoSltaLastClickGuard` dari `2.200 ms` ke ~`1.000 ms`), dan percepat ambang tunggu list kosong tanpa banner (~`1,2–1,5 detik`).
- **Non-Goals:**
  - Tidak mengubah alur verifikasi `/detail`, OCR server, maupun aturan `rules_engine.js`.
  - Tidak mengubah aturan *read-only* (tidak pernah auto-submit, auto-simpan, atau auto-close).
- **Anti-Goals:**
  - Jangan melakukan spam klik tombol Refresh saat tombol Refresh SSCASN masih `disabled` / proses fetch sebelumnya belum selesai (untuk mencegah error server/rate-limit/freeze).
  - Jangan pernah mengklik `VERIFIKASI` pada halaman `/detail`, kartu `⛔ KHUSUS`, kartu non-target jabatan/jenjang, atau NIK/No. Register yang sedang di-exclude (`autoSltaSkippedNiks` / `closedSkippedApplicants`).

---

## 3. Constraints

- Tetap kompatibel dengan Chrome Extension MV3 (`sidepanel.js` + `content.js`) dan aturan keamanan anti-submit yang ada.
- Tidak boleh memicu *double-click* pada kartu yang sama saat navigasi `/detail` sedang berlangsung.
- Seluruh unit test existing di `extension/test_auto_list_error_refresh.mjs` diperbarui agar selaras dengan perilaku baru dan tetap lulus via `node --test`.

---

## 4. Approaches Considered

1. **Opsi 1 (Dipilih) — Refresh In-Page + Deteksi & Klaim Instan `MutationObserver` + Polling Cepat**
   - *Trade-off:* Reaksi tercepat saat kartu muncul setelah Refresh maupun saat berebut kartu berikutnya, sambil tetap menjaga filter aktif dan menghormati status `disabled`/selesai fetch agar tidak spam request sia-sia.
2. **Opsi 2 — Burst/Sniper Refresh Interval Sangat Rapat (`~200–300 ms` tanpa tunggu selesai)**
   - *Trade-off:* Risiko rate-limit SSCASN atau klik saat tombol masih loading/disabled.
3. **Opsi 3 — Tuning Interval & Cooldown di `sidepanel.js` Saja**
   - *Trade-off:* Perubahan paling kecil, namun masih ada jeda tetap `400–500 ms` setelah Refresh sebelum kartu diklik.

**Alasan Pilihan:** Pengguna memilih kecepatan maksimal yang andal agar tidak kalah berebut kartu; Opsi 1 memangkas jeda menjadi hampir nol di momen kartu muncul tanpa memicu spam/reload yang membuang filter.

---

## 5. Decided Details & Builder Scope

- **Sudah Diputuskan:**
  - Pendekatan utama: Opsi 1 (utamakan tombol Refresh SSCASN tanpa bolak-balik reload, deteksi kartu baru instan via `MutationObserver` di `content.js`, dan polling/roaming cepat di `sidepanel.js`).
  - Tetap patuh penuh pada guard filter aktif, `excludeNiks`/`excludeRegs`, anti-`KHUSUS`, dan blokir `/detail`.
- **Diserahkan ke Implementer (*Builder*):**
  - Mekanisme handoff/arming *auto-claim* antara `sidepanel.js` dan `content.js` (termasuk mencegah klik ganda jika `MutationObserver` sudah menembak sebelum tick polling berikutnya).
  - Angka tepat cooldown anti-spam refresh (mis. `250–350 ms`), threshold fallback ke `RELOAD_SSCASN_PAGE` (mis. setelah sejumlah sweep tombol Refresh gagal beruntun), dan interval polling (`80–100 ms`).
  - Pembaruan unit test di `extension/test_auto_list_error_refresh.mjs`.
