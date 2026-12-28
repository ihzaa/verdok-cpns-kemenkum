"""Unit and integration tests for Surat Lamaran 5-field SSCASN cross-checking."""

import unittest

import cv2
import numpy as np
import pymupdf

from inspector import (
    _needs_precision_recheck,
    analyze_bytes,
    inspect_document_rules,
)
from surat_lamaran_fields import (
    _jabatan_match,
    _jenis_kebutuhan_match,
    _pendidikan_match,
    _penempatan_match,
    _perguruan_tinggi_match,
    evaluate_surat_lamaran_fields,
    extract_surat_lamaran_fields,
)
from test_surat_lamaran_auth import _draw_emeterai, _draw_signature


ALL_15_JABATAN = [
    "Analis Hukum Ahli Pertama",
    "Analis Kekayaan Intelektual Ahli Pertama",
    "Dosen Asisten Ahli",
    "PENELAAH TEKNIS KEBIJAKAN",
    "PENGADMINISTRASI PERKANTORAN",
    "PENGOLAH DATA DAN INFORMASI",
    "Pemeriksa Desain Industri Ahli Pertama",
    "Pemeriksa Merek Ahli Pertama",
    "Pemeriksa Paten Ahli Pertama",
    "Penata Kelola Informatika SPBE Ahli Pertama",
    "Penerjemah Ahli Pertama",
    "Penyuluh Hukum Ahli Pertama",
    "Perancang Peraturan Perundang-undangan Ahli Pertama",
    "Pranata Komputer Ahli Pertama",
    "Widyaiswara Ahli Pertama",
]

ALL_5_LOKASI = [
    "Kementerian Hukum - Kantor Wilayah",
    "Kementerian Hukum - Unit Utama",
    "Kementerian Hukum | Badan Pengembangan Sumber Daya Manusia Hukum | Politeknik Pengayoman Indonesia",
    "Kementerian Hukum | Direktorat Jenderal Kekayaan Intelektual | Direktorat Paten, Desain Tata Letak Sirkuit Terpadu, dan Rahasia Dagang",
    "Kementerian Hukum | Direktorat Jenderal Peraturan Perundang-undangan | Direktorat Pengundangan, Penerjemahan, Publikasi, dan Sistem Informasi Peraturan Perundang-undangan",
]


class TestSuratLamaranFieldsExtraction(unittest.TestCase):
    def test_extracts_exact_slta_sscasn_screenshot_layout(self):
        text = """
        SURAT LAMARAN
        Depok, 29 November 2026
        Yth. Menteri
        Kementerian Hukum T.A. 2026
        c.q. Ketua Panitia Seleksi Pengadaan ASN
        di Jakarta

        Saya yang bertanda tangan di bawah ini:
        Nama : ANDI PRATAMA
        NIK : 7603010101050001
        Tempat, tanggal lahir : Messawa, 01 Januari 2005
        Jenis kelamin : Laki-laki
        Alamat domisili saat ini : Jl. Poros Messawa
        Alamat sesuai KTP : Jl. Poros Messawa
        Nomor handphone : 081234567890
        E-mail : andi@gmail.com
        Pendidikan : SLTA/SMA SEDERAJAT
        Perguruan Tinggi : SMAN 1 MESSAWA
        Jenis kebutuhan : Umum
        Jabatan yang dilamar : PENGADMINISTRASI PERKANTORAN
        Penempatan : Kementerian Hukum - Kantor Wilayah

        dengan ini menyampaikan surat lamaran untuk dapat menjadi Calon Pegawai Negeri Sipil di
        lingkungan Kementerian Hukum Tahun Anggaran 2026.
        """
        fields = extract_surat_lamaran_fields(text)
        self.assertEqual(fields["pendidikan"], "SLTA/SMA SEDERAJAT")
        self.assertEqual(fields["perguruan_tinggi"], "SMAN 1 MESSAWA")
        self.assertEqual(fields["jenis_kebutuhan"], "Umum")
        self.assertEqual(fields["jabatan"], "PENGADMINISTRASI PERKANTORAN")
        self.assertEqual(fields["penempatan"], "Kementerian Hukum - Kantor Wilayah")

    def test_extracts_multiline_wrapped_s1_penempatan_and_jabatan(self):
        text = """
        Saya yang bertanda tangan di bawah ini:
        E-mail : budi@gmail.com
        Pendidikan : S-1 TEKNIK METALURGI DAN
        MATERIAL
        Perguruan Tinggi : Institut Teknologi Perusahaan
        Listrik Negara
        Jenis kebutuhan : Umum
        Jabatan yang dilamar : Penata Kelola Informatika Sistem Pemerintahan
        Berbasis Elektronik (SPBE) Ahli Pertama
        Penempatan : Kementerian Hukum | Direktorat Jenderal
        Kekayaan Intelektual | Direktorat Paten, Desain Tata Letak
        Sirkuit Terpadu, dan Rahasia Dagang
        dengan ini menyampaikan surat lamaran untuk dapat menjadi Calon Pegawai Negeri Sipil
        """
        fields = extract_surat_lamaran_fields(text)
        self.assertEqual(fields["pendidikan"], "S-1 TEKNIK METALURGI DAN MATERIAL")
        self.assertEqual(fields["perguruan_tinggi"], "Institut Teknologi Perusahaan Listrik Negara")
        self.assertEqual(fields["jenis_kebutuhan"], "Umum")
        self.assertEqual(
            fields["jabatan"],
            "Penata Kelola Informatika Sistem Pemerintahan Berbasis Elektronik (SPBE) Ahli Pertama",
        )
        self.assertEqual(
            fields["penempatan"],
            "Kementerian Hukum | Direktorat Jenderal Kekayaan Intelektual | "
            "Direktorat Paten, Desain Tata Letak Sirkuit Terpadu, dan Rahasia Dagang",
        )

    def test_recovers_from_two_column_block_split_via_reconstructed_text(self):
        # Raw PyMuPDF get_text("text") sometimes dumps labels in one block and values in another
        raw_split = """
        Pendidikan
        Perguruan Tinggi
        Jenis kebutuhan
        Jabatan yang dilamar
        Penempatan
        dengan ini menyampaikan surat lamaran
        """
        reconstructed = """
        Pendidikan : SLTA/SMA SEDERAJAT
        Perguruan Tinggi : SMAN 1 MESSAWA
        Jenis kebutuhan : Umum
        Jabatan yang dilamar : PENGADMINISTRASI PERKANTORAN
        Penempatan : Kementerian Hukum - Kantor Wilayah
        dengan ini menyampaikan surat lamaran
        """
        fields = extract_surat_lamaran_fields(raw_split, reconstructed_text=reconstructed)
        self.assertEqual(fields["pendidikan"], "SLTA/SMA SEDERAJAT")
        self.assertEqual(fields["perguruan_tinggi"], "SMAN 1 MESSAWA")
        self.assertEqual(fields["jenis_kebutuhan"], "Umum")
        self.assertEqual(fields["jabatan"], "PENGADMINISTRASI PERKANTORAN")
        self.assertEqual(fields["penempatan"], "Kementerian Hukum - Kantor Wilayah")

    def test_blank_field_never_steals_next_label_or_value(self):
        text = """
        Pendidikan : SLTA/SMA SEDERAJAT
        Perguruan Tinggi :
        Jenis kebutuhan : Umum
        Jabatan yang dilamar : PENGADMINISTRASI PERKANTORAN
        Penempatan :
        dengan ini menyampaikan surat lamaran
        """
        fields = extract_surat_lamaran_fields(text)
        self.assertEqual(fields["pendidikan"], "SLTA/SMA SEDERAJAT")
        self.assertEqual(fields["perguruan_tinggi"], "")
        self.assertEqual(fields["jenis_kebutuhan"], "Umum")
        self.assertEqual(fields["jabatan"], "PENGADMINISTRASI PERKANTORAN")
        self.assertEqual(fields["penempatan"], "")

    def test_wrapped_address_pendidikan_street_does_not_shadow_real_pendidikan_field(self):
        text = """
        Alamat domisili saat ini : Jl. Taman
        Pendidikan No. 5, Jakarta Selatan
        E-mail : budi@gmail.com
        Pendidikan : S-1 HUKUM
        Perguruan Tinggi : Universitas Indonesia
        Jenis kebutuhan : Umum
        Jabatan yang dilamar : Analis Hukum Ahli Pertama
        Penempatan : Kementerian Hukum - Kantor Wilayah
        dengan ini menyampaikan surat lamaran
        """
        fields = extract_surat_lamaran_fields(text)
        self.assertEqual(fields["pendidikan"], "S-1 HUKUM")

    def test_ocr_noisy_labels_are_recovered(self):
        text = """
        Pendidlkan : SLTA/SMA SEDERAJAT
        Perguruan Tingg1 : SMAN 1 MESSAWA
        Jenls kebuluhan : Umum
        Jabatan yang dllamar : PENGADMINISTRASI PERKANTORAN
        Penempalan : Kementerian Hukum - Kantor Wilayah
        dengan ini menyampaikan surat lamaran
        """
        fields = extract_surat_lamaran_fields(text)
        self.assertEqual(fields["pendidikan"], "SLTA/SMA SEDERAJAT")
        self.assertEqual(fields["perguruan_tinggi"], "SMAN 1 MESSAWA")
        self.assertEqual(fields["jenis_kebutuhan"], "Umum")
        self.assertEqual(fields["jabatan"], "PENGADMINISTRASI PERKANTORAN")
        self.assertEqual(fields["penempatan"], "Kementerian Hukum - Kantor Wilayah")

    def test_penempatan_never_swallows_ocr_noisy_body_prose_after_it(self):
        # Regression for real scan where OCR misread "menyampaikan" -> "menyampalkan" / "denqan ini"
        text = """
        Pendidikan : SLTA/SMA SEDERAJAT
        Perguruan Tinggi : SMA N. 2 TOMA
        Jenis kebutuhan : Umum
        Jabatan yang dilamar : PENGADMINISTRASI PERKANTORAN
        Penempatan : Kementerian Hukum - Kantor Wilayah
        denqan inl menyampalkan surat lamaran untuk dapat menjadi Calon Pegawai Negeri Sipil di
        lingkungan Kementerian Hukum Tahun Anggaran 2026. Sebagai bahan pertimbangan,
        disampaikan dokumen kelengkapan yang telah diunggah sebagai berikut:
        """
        fields = extract_surat_lamaran_fields(text)
        self.assertEqual(fields["penempatan"], "Kementerian Hukum - Kantor Wilayah")

        # Also test inline prose bleed on the same line after Penempatan
        inline_bleed = """
        Penempatan : Kementerian Hukum - Kantor Wilayah, denqan ini menyampalkan surat lamaran untuk CPNS
        """
        self.assertEqual(
            extract_surat_lamaran_fields(inline_bleed)["penempatan"],
            "Kementerian Hukum - Kantor Wilayah",
        )

    def test_real_scan_ocr_quirks_sma_n_2_toma_fast_and_precision(self):
        ref = {
            "pendidikan": "SLTA/SMA SEDERAJAT",
            "perguruan_tinggi": "SMA N. 2 TOMA",
            "jenis_kebutuhan": "UMUM",
            "jabatan": "PENGADMINISTRASI PERKANTORAN",
            "penempatan": "Kementerian Hukum - Kantor Wilayah",
        }
        fast_ocr = """
        Pendikdikan : SLTA/SMA SEDERAJAT
        Perguruan Tinggi : SMAN.2 TOMA
        Jenis.kebutunan : Umum
        Jabatan yang diamar : PENGADMINISTRASI PERKANTORAN
        Penempatan : Kementerian Hukum - Kantor Witsyah
        dengan ini menyampalkan surat lamaran
        """
        ev_fast = evaluate_surat_lamaran_fields(fast_ocr, ref)
        self.assertFalse(ev_fast["has_issue"], ev_fast)
        self.assertEqual(ev_fast["findings"][0]["severity"], "MS")

        prec_ocr = """
        Pendidikan : SLTASMA SEDERAJAT
        : SMA N. 2 TOMA
        Jenis-kebutunan : Umum
        Jabatan yang dilamar : PENGADMINISTRASI PERKANTORAN
        Penempatan Kementerian Hukum - Kantor Wilayah
        , denqan ini menyampalkan surat lamaran
        """
        ev_prec = evaluate_surat_lamaran_fields(prec_ocr, ref)
        self.assertFalse(ev_prec["has_issue"], ev_prec)
        self.assertEqual(ev_prec["extracted"]["perguruan_tinggi"], "SMA N. 2 TOMA")
        self.assertEqual(ev_prec["findings"][0]["severity"], "MS")

    def test_extracts_standalone_sekolah_label_for_slta_without_bleed(self):
        text = """
        Saya yang bertanda tangan di bawah ini:
        Nama : KEVIN KURNIAWAN
        NIK : 1402010802020001
        Tempat, tanggal lahir : RENGAT, 8 Februari 2002
        Pendidikan : SLTA/SMA SEDERAJAT
        Sekolah : SMK NEGERI 1 RENGAT
        Jenis kebutuhan : Umum
        Jabatan yang dilamar : PENGADMINISTRASI PERKANTORAN
        Penempatan : Kementerian Hukum - Kantor Wilayah
        dengan ini menyampaikan surat lamaran
        """
        ref = {
            "pendidikan": "SLTA/SMA SEDERAJAT",
            "perguruan_tinggi": "SMK NEGERI 1 RENGAT",
            "jenis_kebutuhan": "Umum",
            "jabatan": "PENGADMINISTRASI PERKANTORAN",
            "penempatan": "Kementerian Hukum - Kantor Wilayah",
        }
        ev = evaluate_surat_lamaran_fields(text, ref)
        self.assertFalse(ev["has_issue"], ev)
        self.assertEqual(ev["extracted"]["pendidikan"], "SLTA/SMA SEDERAJAT")
        self.assertEqual(ev["extracted"]["perguruan_tinggi"], "SMK NEGERI 1 RENGAT")
        self.assertEqual(ev["fields"]["perguruan_tinggi"]["status"], "match")

        # Value starting with "Sekolah Menengah" after colon still works,
        # and wrapped "Sekolah Tinggi ..." under Perguruan Tinggi is not treated as a label
        wrapped_pt = """
        Pendidikan : S-1 HUKUM
        Perguruan Tinggi :
        Sekolah Tinggi Ilmu Hukum Muhammadiyah
        Jenis kebutuhan : Umum
        """
        f_pt = extract_surat_lamaran_fields(wrapped_pt)
        self.assertEqual(f_pt["perguruan_tinggi"], "Sekolah Tinggi Ilmu Hukum Muhammadiyah")

        smk_full = """
        Pendidikan : SLTA/SMA SEDERAJAT
        Sekolah : Sekolah Menengah Kejuruan Negeri 1 Rengat
        Jenis kebutuhan : Umum
        """
        f_smk = extract_surat_lamaran_fields(smk_full)
        self.assertEqual(f_smk["perguruan_tinggi"], "Sekolah Menengah Kejuruan Negeri 1 Rengat")

        blank_sekolah = """
        Pendidikan : SLTA/SMA SEDERAJAT
        Sekolah :
        Jenis kebutuhan : Umum
        """
        f_blank = extract_surat_lamaran_fields(blank_sekolah)
        self.assertEqual(f_blank["perguruan_tinggi"], "")


class TestSuratLamaranFieldMatchers(unittest.TestCase):
    def test_pendidikan_matching_rules(self):
        # SLTA variants match each other, never PT
        self.assertTrue(_pendidikan_match("SLTA/SMA SEDERAJAT", "SLTA SEDERAJAT"))
        self.assertTrue(_pendidikan_match("SLTA SEDERAJAT", "SLTA/SMA SEDERAJAT"))
        self.assertTrue(_pendidikan_match("SMA IPA", "SLTA/SMA SEDERAJAT"))
        self.assertTrue(_pendidikan_match("SMK TKJ", "SLTA SEDERAJAT"))
        self.assertFalse(_pendidikan_match("S-1 HUKUM", "SLTA/SMA SEDERAJAT"))
        self.assertFalse(_pendidikan_match("SLTA/SMA SEDERAJAT", "S-1 HUKUM"))

        # S-1 / D-IV / D-III / S-2 strict jenjang & prodi
        self.assertTrue(_pendidikan_match("S-1 HUKUM", "S-1 HUKUM"))
        self.assertTrue(_pendidikan_match("S1 HUKUM", "S-1 HUKUM"))
        self.assertTrue(_pendidikan_match("S-1 ILMU HUKUM", "S-1 HUKUM"))
        self.assertTrue(_pendidikan_match("S-1 HUKUM", "S-1 ILMU HUKUM"))
        self.assertTrue(_pendidikan_match("S-1 TEKN1K 1NFORMATIKA", "S-1 TEKNIK INFORMATIKA"))
        self.assertTrue(_pendidikan_match("S-1 T. Informatika", "S-1 TEKNIK INFORMATIKA"))
        self.assertTrue(_pendidikan_match("S-1 Tek. Informatika", "S-1 TEKNIK INFORMATIKA"))
        self.assertFalse(_pendidikan_match("S-1 T. Informatika", "S-1 TEKNIK ELEKTRO"))
        self.assertFalse(_pendidikan_match("D-IV T. Informatika", "S-1 TEKNIK INFORMATIKA"))
        self.assertFalse(_pendidikan_match("D-IV SISTEM INFORMASI", "S-1 SISTEM INFORMASI"))
        self.assertFalse(_pendidikan_match("S-1 MANAJEMEN", "S-1 AKUNTANSI"))
        self.assertFalse(_pendidikan_match("S-1 TEKNIK MESIN", "S-1 TEKNIK ELEKTRO"))
        self.assertFalse(_pendidikan_match("D-III ADMINISTRASI BISNIS", "D-III ADMINISTRASI NEGARA"))

    def test_perguruan_tinggi_matching_rules(self):
        self.assertTrue(_perguruan_tinggi_match("SMAN 1 MESSAWA", "SMAN 1 MESSAWA"))
        self.assertTrue(_perguruan_tinggi_match("SMAN1 MESSAWA", "SMAN 1 MESSAWA"))
        self.assertTrue(_perguruan_tinggi_match("SMA NEGERI 1 MESSAWA", "SMAN 1 MESSAWA"))
        self.assertTrue(_perguruan_tinggi_match("SMAN 01 MESSAWA", "SMAN 1 MESSAWA"))
        self.assertTrue(_perguruan_tinggi_match("SMAN I MESSAWA", "SMAN 1 MESSAWA"))
        self.assertTrue(_perguruan_tinggi_match("SMK Negeri 2 Bandung", "SMKN 2 BANDUNG"))
        self.assertTrue(_perguruan_tinggi_match("Madrasah Aliyah Negeri 1 Jakarta", "MAN 1 JAKARTA"))
        self.assertTrue(_perguruan_tinggi_match("Univ. Brawijaya", "UNIVERSITAS BRAWIJAYA"))
        self.assertTrue(
            _perguruan_tinggi_match(
                "Institut Teknologi Perusahaan Listrik Negara",
                "INSTITUT TEKNOLOGI PERUSAHAAN LISTRIK NEGARA",
            )
        )

        # Must NEVER falsely match different schools or universities
        self.assertFalse(_perguruan_tinggi_match("SMAN 1 MESSAWA", "SMAN 2 MESSAWA"))
        self.assertFalse(_perguruan_tinggi_match("SMAN 1 MESSAWA", "SMAN 1 MAMASA"))
        self.assertFalse(_perguruan_tinggi_match("SMAN1 MESSAWA", "SMAN 1 MAMASA"))
        self.assertFalse(_perguruan_tinggi_match("SMKN 1 BANDUNG", "SMAN 1 BANDUNG"))
        self.assertFalse(
            _perguruan_tinggi_match("UNIVERSITAS MUHAMMADIYAH YOGYAKARTA", "UNIVERSITAS MUHAMMADIYAH SURAKARTA")
        )
        self.assertFalse(_perguruan_tinggi_match("UNIVERSITAS GADJAH MADA", "UNIVERSITAS DIPONEGORO"))

    def test_jenis_kebutuhan_matching_rules(self):
        self.assertTrue(_jenis_kebutuhan_match("Umum", "UMUM"))
        self.assertTrue(_jenis_kebutuhan_match("Formasi Umum", "UMUM"))
        self.assertTrue(_jenis_kebutuhan_match("Urnum", "UMUM"))
        self.assertTrue(_jenis_kebutuhan_match("Putra/Putri Lulusan Terbaik", "LULUSAN TERBAIK"))
        self.assertTrue(_jenis_kebutuhan_match("Lulusan Terbaik", "Cum Laude"))
        self.assertTrue(_jenis_kebutuhan_match("Penyandang Disabilitas", "Disabilitas"))
        self.assertTrue(_jenis_kebutuhan_match("Putra/Putri Papua", "OAP"))
        self.assertTrue(_jenis_kebutuhan_match("Orang Asli Papua", "PUTRA/PUTRI PAPUA"))

        self.assertFalse(_jenis_kebutuhan_match("Umum", "LULUSAN TERBAIK"))
        self.assertFalse(_jenis_kebutuhan_match("Lulusan Terbaik", "UMUM"))
        self.assertFalse(_jenis_kebutuhan_match("Disabilitas", "UMUM"))

    def test_all_15_jabatan_pairwise_no_collisions_and_spbe_alias(self):
        for i, ja in enumerate(ALL_15_JABATAN):
            self.assertTrue(_jabatan_match(ja, ja), f"Self-match failed for {ja}")
            for j, jb in enumerate(ALL_15_JABATAN):
                if i != j:
                    self.assertFalse(_jabatan_match(ja, jb), f"Cross-match collision: {ja} vs {jb}")

        # Long Pengumuman SPBE name vs short SSCASN SPBE name must match both ways
        long_spbe = "Penata Kelola Informatika Sistem Pemerintahan Berbasis Elektronik (SPBE) Ahli Pertama"
        short_spbe = "Penata Kelola Informatika SPBE Ahli Pertama"
        self.assertTrue(_jabatan_match(long_spbe, short_spbe))
        self.assertTrue(_jabatan_match(short_spbe, long_spbe))

    def test_all_5_lokasi_formasi_pairwise_no_collisions_and_ocr_pipe_tolerance(self):
        for i, la in enumerate(ALL_5_LOKASI):
            self.assertTrue(_penempatan_match(la, la), f"Self-match failed for {la}")
            # Simulate OCR misreading '|' as 'I' or '-'
            ocr_pipe_i = la.replace("|", "I")
            ocr_pipe_dash = la.replace("|", "-")
            self.assertTrue(_penempatan_match(ocr_pipe_i, la), f"Pipe->I failed for {la}")
            self.assertTrue(_penempatan_match(ocr_pipe_dash, la), f"Pipe->dash failed for {la}")
            for j, lb in enumerate(ALL_5_LOKASI):
                if i != j:
                    self.assertFalse(_penempatan_match(la, lb), f"Cross-match collision: {la} vs {lb}")

        # Old Kemenkumham nomenclature in Penempatan must NOT match
        self.assertFalse(
            _penempatan_match("Kementerian Hukum dan HAM - Kantor Wilayah", "Kementerian Hukum - Kantor Wilayah")
        )


class TestEvaluateSuratLamaranFields(unittest.TestCase):
    BASE_SLTA_TEXT = """
    Yth. Menteri
    Kementerian Hukum T.A. 2026
    Pendidikan : SLTA/SMA SEDERAJAT
    Perguruan Tinggi : SMAN 1 MESSAWA
    Jenis kebutuhan : Umum
    Jabatan yang dilamar : PENGADMINISTRASI PERKANTORAN
    Penempatan : Kementerian Hukum - Kantor Wilayah
    dengan ini menyampaikan surat lamaran
    """

    def test_all_5_match_emits_single_ms_finding(self):
        ref = {
            "pendidikan": "SLTA SEDERAJAT",
            "perguruan_tinggi": "SMAN 1 MESSAWA",
            "jenis_kebutuhan": "UMUM",
            "jabatan": "PENGADMINISTRASI PERKANTORAN",
            "penempatan": "Kementerian Hukum - Kantor Wilayah",
        }
        ev = evaluate_surat_lamaran_fields(self.BASE_SLTA_TEXT, ref)
        self.assertTrue(ev["checked"])
        self.assertFalse(ev["has_issue"])
        self.assertEqual(len(ev["findings"]), 1)
        self.assertEqual(ev["findings"][0]["severity"], "MS")
        self.assertIn("Pendidikan", ev["findings"][0]["title"])
        self.assertIn("Penempatan", ev["findings"][0]["title"])

    def test_no_formasi_ref_skips_cleanly_for_backward_compat(self):
        ev = evaluate_surat_lamaran_fields(
            "Yth. Menteri Hukum RI",
            {"nik": "3202015104050001", "nama": "AULIA", "tgl_lahir": "2005-04-11"},
        )
        self.assertFalse(ev["checked"])
        self.assertFalse(ev["has_issue"])
        self.assertEqual(ev["findings"], [])

    def test_penempatan_mismatch_emits_warn_2f(self):
        ref = {
            "pendidikan": "SLTA/SMA SEDERAJAT",
            "perguruan_tinggi": "SMAN 1 MESSAWA",
            "jenis_kebutuhan": "UMUM",
            "jabatan": "PENGADMINISTRASI PERKANTORAN",
            "penempatan": "Kementerian Hukum - Unit Utama",
        }
        ev = evaluate_surat_lamaran_fields(self.BASE_SLTA_TEXT, ref)
        self.assertTrue(ev["checked"])
        self.assertTrue(ev["has_issue"])
        self.assertEqual(ev["fields"]["penempatan"]["status"], "mismatch")
        warns = [f for f in ev["findings"] if f["severity"] == "WARN"]
        self.assertEqual(len(warns), 1)
        self.assertEqual(warns[0]["tms_id"], "2f")
        self.assertIn("Penempatan", warns[0]["title"])
        self.assertIn("Kantor Wilayah", warns[0]["title"])
        self.assertIn("Unit Utama", warns[0]["title"])

    def test_missing_perguruan_tinggi_warns_even_when_dom_ref_absent(self):
        blank_pt_text = self.BASE_SLTA_TEXT.replace("SMAN 1 MESSAWA", "")
        ref = {
            "pendidikan": "SLTA/SMA SEDERAJAT",
            "jenis_kebutuhan": "UMUM",
            "jabatan": "PENGADMINISTRASI PERKANTORAN",
            "penempatan": "Kementerian Hukum - Kantor Wilayah",
        }
        ev = evaluate_surat_lamaran_fields(blank_pt_text, ref)
        self.assertTrue(ev["has_issue"])
        self.assertEqual(ev["fields"]["perguruan_tinggi"]["status"], "missing")
        self.assertTrue(any(f["severity"] == "WARN" and f["tms_id"] == "2f" for f in ev["findings"]))

    def test_present_perguruan_tinggi_passes_when_dom_ref_absent(self):
        ref = {
            "pendidikan": "SLTA/SMA SEDERAJAT",
            "jenis_kebutuhan": "UMUM",
            "jabatan": "PENGADMINISTRASI PERKANTORAN",
            "penempatan": "Kementerian Hukum - Kantor Wilayah",
        }
        ev = evaluate_surat_lamaran_fields(self.BASE_SLTA_TEXT, ref)
        self.assertFalse(ev["has_issue"])
        self.assertEqual(ev["fields"]["perguruan_tinggi"]["status"], "present")
        self.assertEqual(ev["findings"][0]["severity"], "MS")
        self.assertIn("SMAN 1 MESSAWA", ev["findings"][0]["detail"])

    def test_tier2_escalation_triggers_on_2f_warn(self):
        needs = _needs_precision_recheck(
            detected_type="surat_lamaran",
            had_scanned_pages=True,
            mean_score=0.95,
            min_boxes=30,
            findings=[{"severity": "WARN", "title": "Beda Penempatan: Surat Lamaran vs SSCASN", "tms_id": "2f"}],
            identity={"nik": "7603010101050001", "nama": "ANDI", "tempat_lahir": "MESSAWA", "tgl_lahir": "2005-01-01"},
            cross_check={"has_mismatch": False},
            surat_lamaran_auth={"roi_anchored": True},
        )
        self.assertTrue(needs)


class TestSuratLamaranFieldsEndToEndPdf(unittest.TestCase):
    def _make_full_digital_lamaran_pdf(
        self,
        pendidikan="SLTA/SMA SEDERAJAT",
        perguruan_tinggi="SMAN 1 MESSAWA",
        jenis_kebutuhan="Umum",
        jabatan="PENGADMINISTRASI PERKANTORAN",
        penempatan="Kementerian Hukum - Kantor Wilayah",
        attachment_item1="",
    ) -> bytes:
        nik = "3202015104050001"
        nama = "ANGGITA LUSYANA SARI"
        ttl = "Sukabumi, 11 April 2005"
        attachment_block = (
            f"Sebagai bahan pertimbangan, disampaikan dokumen kelengkapan yang telah diunggah sebagai berikut:\n"
            f"1. {attachment_item1}\n"
            f"2. Surat pernyataan dan surat lamaran sesuai ketentuan instansi masing-masing.\n\n"
            if attachment_item1
            else ""
        )
        doc = pymupdf.open()
        try:
            p1 = doc.new_page(width=595, height=842)
            p1.insert_text(
                (55, 70),
                f"SURAT LAMARAN\n"
                f"Depok, 29 November 2026\n"
                f"Yth. Menteri\n"
                f"Kementerian Hukum T.A. 2026\n"
                f"c.q. Ketua Panitia Seleksi Pengadaan ASN\n"
                f"di Jakarta\n\n"
                f"Saya yang bertanda tangan di bawah ini:\n"
                f"Nama : {nama}\n"
                f"NIK : {nik}\n"
                f"Tempat, tanggal lahir : {ttl}\n"
                f"Jenis kelamin : Perempuan\n"
                f"E-mail : anggita@gmail.com\n"
                f"Pendidikan : {pendidikan}\n"
                f"Perguruan Tinggi : {perguruan_tinggi}\n"
                f"Jenis kebutuhan : {jenis_kebutuhan}\n"
                f"Jabatan yang dilamar : {jabatan}\n"
                f"Penempatan : {penempatan}\n\n"
                f"dengan ini menyampaikan surat lamaran untuk dapat menjadi Calon Pegawai Negeri Sipil di\n"
                f"lingkungan Kementerian Hukum Tahun Anggaran 2026.\n\n"
                f"{attachment_block}"
                f"Selanjutnya, dengan ini saya menyatakan dengan sesungguhnya, bahwa saya:\n"
                f"1. Tidak pernah dipidana dengan pidana penjara;\n"
                f"2. Tidak pernah diberhentikan dengan hormat tidak atas permintaan sendiri;\n"
                f"3. Tidak berkedudukan sebagai calon PNS atau PNS;\n"
                f"4. Tidak menjadi pengurus partai politik atau politik praktis;\n",
                fontsize=10.0,
            )

            p2 = doc.new_page(width=595, height=842)
            p2.insert_text(
                (55, 70),
                "5. Bersedia ditempatkan di seluruh wilayah NKRI;\n"
                "6. Warga Negara Indonesia yang bertakwa kepada Tuhan Yang Maha Esa;\n"
                "7. Tidak terlibat dalam organisasi terlarang;\n"
                "8. Tidak memiliki ketergantungan terhadap narkotika dan obat terlarang;\n"
                "9. Tidak akan mengajukan pindah selama 5 tahun;\n"
                "10. Memenuhi seluruh persyaratan yang ditentukan;\n"
                "11. Semua keterangan dan dokumen yang saya unggah adalah benar.\n\n"
                "Demikian pernyataan ini saya buat dengan sesungguhnya.\n"
                "Atas perhatian Bapak/Ibu, saya ucapkan terima kasih.\n",
                fontsize=10.0,
            )
            p2.insert_text((365, 340), "Hormat saya,", fontsize=11)
            p2.insert_text((325, 480), f"({nama})", fontsize=11)

            em = np.full((170, 170, 3), 255, dtype=np.uint8)
            _draw_emeterai(em, 8, 8, size=154, grayscale=False)
            ok, em_buf = cv2.imencode(".png", em)
            assert ok
            p2.insert_image(pymupdf.Rect(315, 365, 385, 435), stream=em_buf.tobytes())

            sig_img = np.full((130, 190, 3), 255, dtype=np.uint8)
            _draw_signature(sig_img, 10, 12, color=(15, 15, 15), thickness=3)
            ok2, sig_buf = cv2.imencode(".png", sig_img)
            assert ok2
            p2.insert_image(pymupdf.Rect(392, 370, 482, 435), stream=sig_buf.tobytes())

            doc.set_metadata({"title": "Surat Lamaran SSCASN 2026", "keywords": "PERURI e-Meterai 10000"})
            return doc.tobytes()
        finally:
            doc.close()

    def test_digital_lamaran_all_5_match_allows_auto_valid_and_mismatch_blocks_with_cache_isolation(self):
        pdf = self._make_full_digital_lamaran_pdf()
        ref_ok = {
            "nik": "3202015104050001",
            "nama": "ANGGITA LUSYANA SARI",
            "tempat_lahir": "SUKABUMI",
            "tgl_lahir": "2005-04-11",
            "pendidikan": "SLTA SEDERAJAT",
            "perguruan_tinggi": "SMAN 1 MESSAWA",
            "jenis_kebutuhan": "UMUM",
            "jabatan": "PENGADMINISTRASI PERKANTORAN",
            "penempatan": "Kementerian Hukum - Kantor Wilayah",
        }
        res_ok = analyze_bytes(pdf, "sl_5ok.pdf", "surat_lamaran", "Umum", 8, ref_ok)
        self.assertTrue(res_ok["ok"])
        self.assertTrue(
            res_ok["surat_lamaran_auth"]["eligible_auto_valid"],
            f"Expected eligible_auto_valid=True, got findings={res_ok['findings']}",
        )
        self.assertTrue(res_ok["checks"]["lamaran_fields"]["checked"])
        self.assertFalse(res_ok["checks"]["lamaran_fields"]["has_issue"])

        # Exact same PDF bytes against a DIFFERENT penempatan must NOT return stale cache & MUST block Auto-Valid!
        ref_wrong_penempatan = {**ref_ok, "penempatan": "Kementerian Hukum - Unit Utama"}
        res_bad = analyze_bytes(pdf, "sl_5ok.pdf", "surat_lamaran", "Umum", 8, ref_wrong_penempatan)
        self.assertFalse(res_bad["cached"])
        self.assertFalse(res_bad["surat_lamaran_auth"]["eligible_auto_valid"])
        self.assertTrue(res_bad["checks"]["lamaran_fields"]["has_issue"])
        self.assertTrue(
            any(f["severity"] == "WARN" and f["tms_id"] == "2f" and "Penempatan" in f["title"] for f in res_bad["findings"]),
            res_bad["findings"],
        )

    def test_digital_lamaran_blank_penempatan_blocks_auto_valid(self):
        pdf = self._make_full_digital_lamaran_pdf(penempatan="")
        ref = {
            "nik": "3202015104050001",
            "nama": "ANGGITA LUSYANA SARI",
            "tempat_lahir": "SUKABUMI",
            "tgl_lahir": "2005-04-11",
            "pendidikan": "SLTA/SMA SEDERAJAT",
            "perguruan_tinggi": "SMAN 1 MESSAWA",
            "jenis_kebutuhan": "UMUM",
            "jabatan": "PENGADMINISTRASI PERKANTORAN",
            "penempatan": "Kementerian Hukum - Kantor Wilayah",
        }
        res = analyze_bytes(pdf, "sl_5blank.pdf", "surat_lamaran", "Umum", 8, ref)
        self.assertFalse(res["surat_lamaran_auth"]["eligible_auto_valid"])
        self.assertTrue(res["checks"]["lamaran_fields"]["has_issue"])
        self.assertEqual(res["checks"]["lamaran_fields"]["fields"]["penempatan"]["status"], "missing")

    def test_sulam_format_1_and_format_2_both_pass_cleanly(self):
        """Both Format I (5 Des 2026) and Format II (11 Des 2026) attachment item 1 wording must pass."""
        ref = {
            "nik": "3202015104050001",
            "nama": "ANGGITA LUSYANA SARI",
            "tempat_lahir": "SUKABUMI",
            "tgl_lahir": "2005-04-11",
            "pendidikan": "S-1 SISTEM INFORMASI",
            "perguruan_tinggi": "Universitas Putra Indonesia YPTK",
            "jenis_kebutuhan": "Umum",
            "jabatan": "Pranata Komputer Ahli Pertama",
            "penempatan": "Kementerian Hukum - Unit Utama",
        }
        format_variants = [
            ("sl_fmt1.pdf", "Scan Transkrip Nilai Asli."),
            (
                "sl_fmt2.pdf",
                "Scan Transkrip Nilai Asli beserta Bukti Akreditasi Perguruan Tinggi dan atau Program Studi "
                "atau Surat Penyetaraan Ijazah dan Konversi Nilai IPK bagi Lulusan Perguruan Tinggi Luar Negeri.",
            ),
        ]
        for fname, item1 in format_variants:
            pdf = self._make_full_digital_lamaran_pdf(
                pendidikan="S-1 SISTEM INFORMASI",
                perguruan_tinggi="Universitas Putra Indonesia YPTK",
                jenis_kebutuhan="Umum",
                jabatan="Pranata Komputer Ahli Pertama",
                penempatan="Kementerian Hukum - Unit Utama",
                attachment_item1=item1,
            )
            res = analyze_bytes(pdf, fname, "surat_lamaran", "Umum", 8, ref)
            self.assertTrue(res["ok"], fname)
            self.assertTrue(
                res["surat_lamaran_auth"]["eligible_auto_valid"],
                f"{fname} should be eligible_auto_valid=True, got findings={res['findings']}",
            )
            self.assertFalse(res["checks"]["lamaran_fields"]["has_issue"], fname)


if __name__ == "__main__":
    unittest.main()
