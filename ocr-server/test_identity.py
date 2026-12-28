"""Unit tests for identity extraction and e-KTP cross-check in inspector.py."""

import unittest
from concurrent.futures import ThreadPoolExecutor

import cv2
import numpy as np
import pymupdf

from inspector import (
    analyze_bytes,
    analyze_image_quality,
    cross_check_identity,
    detect_transkrip_title,
    extract_identity,
    inspect_document_rules,
    reconstruct_ocr_lines,
)


class TestExtractIdentity(unittest.TestCase):
    def test_ktp_same_line(self):
        text = """
        PROVINSI JAWA BARAT
        KOTA BANDUNG
        NIK : 3273011910990001
        Nama : BUDI SANTOSO
        Tempat/Tgl Lahir : BANDUNG, 19-10-1999
        Jenis Kelamin : LAKI-LAKI
        Alamat : JL. MERDEKA NO 10
        BANDUNG
        15-05-2021
        """
        ident = extract_identity("ktp", text)
        self.assertEqual(ident["nik"], "3273011910990001")
        self.assertEqual(ident["nama"], "BUDI SANTOSO")
        self.assertEqual(ident["tempat_lahir"], "BANDUNG")
        self.assertEqual(ident["tgl_lahir"], "1999-10-19")

    def test_ktp_multiline_ocr(self):
        text = """
        PROVINSI JAWA BARAT
        KABUPATEN BANDUNG
        NIK
        3204011910990002
        Nama
        SITI RAHMAWATI
        Tempat/Tg! Lahir
        KAB. BANDUNG, 05-03-2001
        Jenis Kelamin
        PEREMPUAN
        01-02-2022
        """
        ident = extract_identity("ktp", text)
        self.assertEqual(ident["nik"], "3204011910990002")
        self.assertEqual(ident["nama"], "SITI RAHMAWATI")
        self.assertEqual(ident["tempat_lahir"], "KAB. BANDUNG")
        self.assertEqual(ident["tgl_lahir"], "2001-03-05")

    def test_transkrip_slta_with_graduation_date(self):
        text = """
        DAFTAR NILAI SEKOLAH MENENGAH ATAS
        PEMINATAN MATEMATIKA DAN ILMU PENGETAHUAN ALAM
        TAHUN PELAJARAN 2017/2018

        Nama : BUDI SANTOSO
        Tempat dan Tanggal Lahir : Bandung, 19 Oktober 1999
        Nomor Induk Siswa : 151610012
        Nomor Induk Siswa Nasional : 0001234567

        No Mata Pelajaran Nilai
        1 Pendidikan Agama 88

        Bandung, 5 Mei 2018
        Kepala Sekolah
        """
        ident = extract_identity("transkrip_slta", text)
        self.assertEqual(ident["nama"], "BUDI SANTOSO")
        self.assertEqual(ident["tempat_lahir"], "Bandung")
        self.assertEqual(ident["tgl_lahir"], "1999-10-19")

    def test_transkrip_slta_multiline_colon(self):
        text = """
        DAFTAR NILAI
        Nama Peserta Didik
        :
        AHMAD FAUZI
        Tempat, Tanggal Lahir
        :
        Kabupaten Garut, 7 Agustus 2000
        Garut, 3 Mei 2019
        """
        ident = extract_identity("transkrip_slta", text)
        self.assertEqual(ident["nama"], "AHMAD FAUZI")
        self.assertEqual(ident["tempat_lahir"], "Kabupaten Garut")
        self.assertEqual(ident["tgl_lahir"], "2000-08-07")

    def test_ktp_ignores_print_date_when_dob_unreadable(self):
        text = """
        PROVINSI PAPUA
        KABUPATEN JAYAPURA
        NIK : 9103010206000001
        Nama : DANU KURNIAWAN
        JAYAPURA
        07-02-2023
        """
        ident = extract_identity("ktp", text)
        self.assertEqual(ident["tgl_lahir"], "")

    def test_transkrip_slta_no_spaces_in_date(self):
        text = """
        DAFTAR NILAI
        Nama : DANU KURNIAWAN
        Tempat dan Tanggal Lahir : Jayapura,28Juni2000
        """
        ident = extract_identity("transkrip_slta", text)
        self.assertEqual(ident["tempat_lahir"], "Jayapura")
        self.assertEqual(ident["tgl_lahir"], "2000-06-28")

    def test_surat_lamaran_ignores_letter_date(self):
        text = """
        Bandung, 20 November 2026
        Yth. Menteri Hukum Republik Indonesia
        di Jakarta

        Saya yang bertanda tangan di bawah ini:
        Nama : BUDI SANTOSO
        NIK : 3273011910990001
        Tempat/Tanggal Lahir : Bandung, 19 Oktober 1999
        Jenis Kelamin : Pria
        Pendidikan : SMA IPA
        Jabatan yang dilamar : Pengadministrasi Perkantoran
        """
        ident = extract_identity("surat_lamaran", text)
        self.assertEqual(ident["nik"], "3273011910990001")
        self.assertEqual(ident["nama"], "BUDI SANTOSO")
        self.assertEqual(ident["tempat_lahir"], "Bandung")
        self.assertEqual(ident["tgl_lahir"], "1999-10-19")

    def test_reconstruct_ocr_lines_pairs_shifted_daftar_nilai_columns(self):
        # Actual bounding-box pattern from SMA Daftar Nilai where printed value sits
        # slightly higher than the left-hand label on the dotted line.
        ocr_boxes = [
            ([[293, 62], [434, 62], [434, 80], [293, 80]], "DAFTAR NILAI", 0.99),
            ([[262, 165], [560, 165], [560, 195], [262, 195]], "AULIA AYYATUL HUSNA", 0.98),
            ([[43, 180], [87, 180], [87, 198], [43, 198]], "Nama", 0.97),
            ([[261, 197], [543, 197], [543, 225], [261, 225]], "Sukabumi, 11 April 2005", 0.96),
            ([[43, 206], [240, 206], [240, 224], [43, 224]], "Tempat dan Tanggal Lahir", 0.96),
            ([[264, 225], [397, 225], [397, 247], [264, 247]], "212210008", 0.98),
            ([[43, 232], [200, 232], [200, 250], [43, 250]], "Nomor Induk Siswa", 0.97),
        ]
        reconstructed = reconstruct_ocr_lines(ocr_boxes)
        ident = extract_identity("transkrip_slta", reconstructed)
        self.assertEqual(ident["nama"], "AULIA AYYATUL HUSNA")
        self.assertEqual(ident["tempat_lahir"], "Sukabumi")
        self.assertEqual(ident["tgl_lahir"], "2005-04-11")

    def test_transkrip_slta_value_above_label_and_ocr_year_typo(self):
        # Even without bounding boxes (e.g. embedded PDF text or extreme skew),
        # Nama must NEVER capture Tempat/Tanggal Lahir, and should recover from line above.
        text = """
        DAFTAR NILAI
        SEKOLAH MENENGAH ATAS
        TAHUN AJARAN 2023/2024
        AULIA AYYATUL HUSNA
        Nama
        Sukabumi .11.April zoo5
        Tempat dan Tanggal Lahir
        212210008
        Nomor Induk Siswa
        0056941063
        Nomor Induk Siswa Nasional
        """
        ident = extract_identity("transkrip_slta", text)
        self.assertEqual(ident["nama"], "AULIA AYYATUL HUSNA")
        self.assertEqual(ident["tempat_lahir"], "Sukabumi")
        self.assertEqual(ident["tgl_lahir"], "2005-04-11")

    def test_transkrip_nama_never_captures_ttl_when_name_missing(self):
        text = """
        DAFTAR NILAI
        TAHUN AJARAN 2023/2024
        Nama
        Sukabumi, 11 April 2005
        Tempat dan Tanggal Lahir
        212210008
        """
        ident = extract_identity("transkrip_slta", text)
        self.assertEqual(ident["nama"], "")
        self.assertEqual(ident["tempat_lahir"], "Sukabumi")
        self.assertEqual(ident["tgl_lahir"], "2005-04-11")

    def test_ktp_strips_fullwidth_colon(self):
        text = """
        NIK ： 3202015104050001
        Nama ： AULIA AYYATUL HUSNA
        Tempat/Tgl Lahir ： SUKABUMI, 11-04-2005
        """
        ident = extract_identity("ktp", text)
        self.assertEqual(ident["nik"], "3202015104050001")
        self.assertEqual(ident["nama"], "AULIA AYYATUL HUSNA")
        self.assertEqual(ident["tempat_lahir"], "SUKABUMI")
        self.assertEqual(ident["tgl_lahir"], "2005-04-11")

    def test_transkrip_two_column_header_strips_nim_bleed(self):
        text = """
        TRANSKRIP AKADEMIK
        Nama : BUDI SANTOSO NIM : 20210001
        Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999 Program Studi : Ilmu Hukum
        """
        ident = extract_identity("transkrip", text)
        self.assertEqual(ident["nama"], "BUDI SANTOSO")
        self.assertEqual(ident["tempat_lahir"], "Bandung")
        self.assertEqual(ident["tgl_lahir"], "1999-10-19")


class TestCrossCheckIdentity(unittest.TestCase):
    def setUp(self):
        self.ref_ktp = {
            "nik": "3273011910990001",
            "nama": "BUDI SANTOSO",
            "tempat_lahir": "KAB. BANDUNG",
            "tgl_lahir": "1999-10-19",
        }

    def test_all_match_with_normalization(self):
        doc_ident = {
            "nik": "3273011910990001",
            "nama": "Budi Santoso, S.H.",
            "tempat_lahir": "Bandung",
            "tgl_lahir": "1999-10-19",
        }
        res = cross_check_identity("surat_lamaran", doc_ident, self.ref_ktp)
        self.assertFalse(res["has_mismatch"])
        self.assertEqual(res["fields"]["tgl_lahir"]["status"], "match")
        self.assertEqual(res["fields"]["tempat_lahir"]["status"], "match")
        self.assertEqual(res["fields"]["nama"]["status"], "match")
        self.assertEqual(res["fields"]["nik"]["status"], "match")
        self.assertTrue(all(f["severity"] == "MS" for f in res["findings"]))

    def test_tgl_lahir_mismatch_warns(self):
        doc_ident = {
            "nik": "",
            "nama": "BUDI SANTOSO",
            "tempat_lahir": "Bandung",
            "tgl_lahir": "1999-10-18",
        }
        res = cross_check_identity("transkrip_slta", doc_ident, self.ref_ktp)
        self.assertTrue(res["has_mismatch"])
        self.assertEqual(res["fields"]["tgl_lahir"]["status"], "mismatch")
        warns = [f for f in res["findings"] if f["severity"] == "WARN"]
        self.assertTrue(any("Tanggal Lahir" in w["title"] for w in warns))

    def test_tempat_lahir_diff_is_info_not_warn(self):
        doc_ident = {
            "nik": "3273011910990001",
            "nama": "BUDI SANTOSO",
            "tempat_lahir": "SURABAYA",
            "tgl_lahir": "1999-10-19",
        }
        res = cross_check_identity("surat_lamaran", doc_ident, self.ref_ktp)
        self.assertFalse(res["has_mismatch"])
        self.assertEqual(res["fields"]["tempat_lahir"]["status"], "info")
        self.assertFalse(any(f["severity"] == "WARN" for f in res["findings"]))
        self.assertTrue(any(f["severity"] == "INFO" and "Tempat Lahir" in f["title"] for f in res["findings"]))

    def test_nama_and_nik_mismatch_warn(self):
        doc_ident = {
            "nik": "3273011910990009",
            "nama": "AGUS PRATAMA",
            "tempat_lahir": "SURABAYA",
            "tgl_lahir": "1999-10-19",
        }
        res = cross_check_identity("surat_lamaran", doc_ident, self.ref_ktp)
        self.assertTrue(res["has_mismatch"])
        self.assertEqual(res["fields"]["nik"]["status"], "mismatch")
        self.assertEqual(res["fields"]["nama"]["status"], "mismatch")
        self.assertEqual(res["fields"]["tempat_lahir"]["status"], "info")
        self.assertEqual(res["fields"]["tgl_lahir"]["status"], "match")

    def test_unreadable_field_not_flagged_as_mismatch(self):
        doc_ident = {
            "nik": "",
            "nama": "",
            "tempat_lahir": "",
            "tgl_lahir": "1999-10-19",
        }
        res = cross_check_identity("transkrip_slta", doc_ident, self.ref_ktp)
        self.assertFalse(res["has_mismatch"])
        self.assertEqual(res["fields"]["tgl_lahir"]["status"], "match")
        self.assertEqual(res["fields"]["tempat_lahir"]["status"], "unreadable")
        self.assertEqual(res["fields"]["nama"]["status"], "unreadable")


    def test_ktp_glued_ttl_label_and_spaceless_place(self):
        text = """
        NIK:3316092010060003
        Nama:IQBALHUDARISETIAWAN
        TempatTgLLahirLAMPUNGSELATAN, 20-10-2006
        """
        ident = extract_identity("ktp", text)
        self.assertEqual(ident["nik"], "3316092010060003")
        self.assertEqual(ident["nama"], "IQBALHUDARISETIAWAN")
        self.assertEqual(ident["tempat_lahir"], "LAMPUNGSELATAN")
        self.assertEqual(ident["tgl_lahir"], "2006-10-20")

        ref = {
            "nik": "3316092010060003",
            "nama": "IQBAL HUDARI SETIAWAN",
            "tempat_lahir": "LAMPUNG SELATAN",
            "tgl_lahir": "2006-10-20",
        }
        res = cross_check_identity("ktp", ident, ref)
        self.assertFalse(res["has_mismatch"])
        self.assertEqual(res["fields"]["tempat_lahir"]["status"], "match")
        self.assertEqual(res["fields"]["nama"]["status"], "match")

    def test_ktp_ocr_confusable_kendari_vs_kendarl(self):
        doc_ident = {
            "nik": "7471011005010001",
            "nama": "BUIILMAN",
            "tempat_lahir": "KENDARL",
            "tgl_lahir": "2001-05-10",
        }
        ref = {
            "nik": "7471011005010001",
            "nama": "BUDIMAN",
            "tempat_lahir": "KENDARI",
            "tgl_lahir": "2001-05-10",
        }
        res = cross_check_identity("ktp", doc_ident, ref)
        self.assertEqual(res["fields"]["tempat_lahir"]["status"], "match")


class TestTranskripSltaRules(unittest.TestCase):
    quality_ok = {
        "any_color": True,
        "max_color_ratio": 0.15,
        "all_blurry": False,
        "min_blur_score": 150.0,
        "any_qr": False,
        "qr_values": [],
        "any_meterai_patch": False,
        "any_bottom_stamp": True,
    }

    def test_transkrip_semester_1_to_6_allowed(self):
        for hdr in (
            "TRANSKRIP NILAI",
            "TRANSKRIP NILAI RAPOR",
            "TRANSKRIP RAPORT",
            "TRANSKRIP NILAI SEMESTER",
            "TRASNSKRIP NILAI RAPOT",
        ):
            text = f"""
            {hdr}
            SMA NEGERI 1 BANDUNG
            Nama: BUDI SANTOSO
            Nilai Rapor Semester 1 Semester 2 Semester 3 Semester 4 Semester 5 Semester 6
            Matematika 85 86 87 88 89 90
            Kepala Sekolah
            """
            findings = inspect_document_rules("transkrip_slta", text, 1, self.quality_ok)
            self.assertFalse(any(f["tms_id"] == "3t" for f in findings), (hdr, findings))
            self.assertFalse(any(f["severity"] in ("TMS", "WARN") for f in findings), (hdr, findings))
            self.assertTrue(any(f["severity"] == "MS" and "Judul" in f["title"] for f in findings), (hdr, findings))
            self.assertTrue(any(f["severity"] == "MS" and "Stempel" in f["title"] for f in findings), (hdr, findings))

    def test_semester_1_to_6_without_transkrip_header_not_flagged_tms_3s_but_warns_title(self):
        text = """
        SMA NEGERI 2 SURABAYA
        Semester 1 Semester 2 Semester 3 Semester 4 Semester 5 Semester 6
        Bahasa Indonesia 88 89 90 91 92 93
        Kepala Sekolah
        """
        findings = inspect_document_rules("transkrip_slta", text, 1, self.quality_ok)
        self.assertFalse(any(f["tms_id"] == "3v" for f in findings))
        self.assertTrue(any(f["severity"] == "WARN" and "Judul" in f["title"] for f in findings))

    def test_actual_rapor_still_flagged_tms_3s(self):
        for hdr in ("RAPOR PESERTA DIDIK", "RAPOT PESERTA DIDIK"):
            text = f"""
            BUKU LAPORAN PENDIDIKAN
            {hdr}
            SEKOLAH MENENGAH KEJURUAN
            Kelas XI Semester 3
            """
            findings = inspect_document_rules("transkrip_slta", text, 1, self.quality_ok)
            self.assertTrue(any(f["severity"] == "TMS" and f["tms_id"] == "3v" for f in findings), (hdr, findings))

    def test_daftar_nilai_smk_with_rata_rata_rapor_and_noisy_ocr_not_flagged_tms_3s(self):
        text = """
        DAFT4R N1L4I
        SEKOLAH MENENGAH KEJURUAN
        Tahun Pelajaran 2017/2018
        Nama : R. BAGAS PRIA SAMBADA
        Kompetensi Keahlian : Jasa Boga
        No. Mata Pelajaran Nilai Rata-rata Rapor Nilai Ujian
        Sekolah
        1 Pendidikan Agama 80 83
        """
        findings = inspect_document_rules("transkrip_slta", text, 1, self.quality_ok)
        self.assertFalse(any(f["tms_id"] == "3v" for f in findings))
        self.assertFalse(any(f["severity"] in ("TMS", "WARN") for f in findings))
        self.assertTrue(any(f["severity"] == "MS" and "Judul" in f["title"] for f in findings))

    def test_front_page_ijazah_without_daftar_nilai_title_warns(self):
        text = """
        KEMENTERIAN PENDIDIKAN DAN KEBUDAYAAN
        REPUBLIK INDONESIA
        IJAZAH
        SEKOLAH MENENGAH ATAS
        Nama : BUDI SANTOSO
        Tempat dan Tanggal Lahir : Bandung, 19 Oktober 1999
        Kepala Sekolah
        """
        findings = inspect_document_rules("transkrip_slta", text, 1, self.quality_ok)
        self.assertTrue(any(f["severity"] == "WARN" and "Judul" in f["title"] for f in findings))

    def test_missing_bottom_stamp_warns_3g(self):
        text = """
        DAFTAR NILAI
        SEKOLAH MENENGAH ATAS
        Nama : BUDI SANTOSO
        Tempat dan Tanggal Lahir : Bandung, 19 Oktober 1999
        Kepala Sekolah
        """
        quality_no_stamp = {**self.quality_ok, "any_bottom_stamp": False}
        findings = inspect_document_rules("transkrip_slta", text, 1, quality_no_stamp)
        self.assertTrue(any(f["severity"] == "WARN" and f["tms_id"] == "3i" and "Stempel" in f["title"] for f in findings))

    def test_legalisir_stamp_text_warns_3d(self):
        text = """
        DAFTAR NILAI
        SEKOLAH MENENGAH ATAS
        Nama : BUDI SANTOSO
        Tempat dan Tanggal Lahir : Bandung, 19 Oktober 1999
        FOTOKOPI SESUAI DENGAN ASLINYA
        LEGALISIR
        Kepala Sekolah
        """
        findings = inspect_document_rules("transkrip_slta", text, 1, self.quality_ok)
        self.assertTrue(any(f["severity"] == "WARN" and f["tms_id"] == "3d" and "Legalisir" in f["title"] for f in findings))

    def test_transkrip_nilai_sementara_flagged_tms_3f(self):
        text = """
        TRANSKRIP NILAI SEMENTARA
        SMA NEGERI 1 BANDUNG
        Nama : BUDI SANTOSO
        """
        findings = inspect_document_rules("transkrip_slta", text, 1, self.quality_ok)
        self.assertTrue(any(f["severity"] == "TMS" and f["tms_id"] == "3f" for f in findings))

    def test_school_typo_transkip_nilai_accepted_and_sementara_still_tms_3f(self):
        # Regression for real SMA Negeri 1 Lubuklinggau document titled "TRANSKIP NILAI"
        text = """
        PEMERINTAH PROVINSI SUMATERA SELATAN
        DINAS PENDIDIKAN
        SMA NEGERI 1 (RUJUKAN) LUBUKLINGGAU
        TERAKREDITASI "A" (AMAT BAIK) (NPSN: 10604401)
        Jl. Garuda Km. 2 Kel. Pelita Jaya Kec. Lubuklinggau Barat I
        TRANSKIP NILAI
        Nomor : 420 / 617 / SMAN 1 / LLG / 2026
        Nama Lengkap : SYAHWA ALIYA
        Tempat, Tanggal Lahir : Lubuklinggau, 11 Oktober 2008
        Nilai Rapor Semester 1 - 6
        """
        findings = inspect_document_rules("transkrip_slta", text, 1, self.quality_ok)
        self.assertFalse(any(f["severity"] in ("TMS", "WARN") for f in findings))
        self.assertTrue(any(f["severity"] == "MS" and "Judul Dokumen Sesuai (Transkrip Nilai)" in f["title"] for f in findings))

        # Typo "TRANSKIP NILAI SEMENTARA" must STILL be blocked as TMS 3f
        skl_typo = "TRANSKIP NILAI SEMENTARA\nSMA NEGERI 1\nNama : BUDI"
        findings_skl = inspect_document_rules("transkrip_slta", skl_typo, 1, self.quality_ok)
        self.assertTrue(any(f["severity"] == "TMS" and f["tms_id"] == "3f" for f in findings_skl))


class TestTranskripTitleAndStamp(unittest.TestCase):
    def test_detect_transkrip_title_variants_and_rejections(self):
        self.assertEqual(detect_transkrip_title("DAFTAR NILAI\nSEKOLAH MENENGAH ATAS", "transkrip_slta"), (True, "Daftar Nilai"))
        self.assertEqual(detect_transkrip_title("DAFTAR MILAI\nPEMINATAN MIPA", "transkrip_slta"), (True, "Daftar Nilai"))
        self.assertEqual(detect_transkrip_title("PEMERINTAH PROVINSI\nDINAS PENDIDIKAN\nSMAN 1\nTRANSKRIP NILAI\nNama: X", "transkrip_slta"), (True, "Transkrip Nilai"))
        self.assertEqual(detect_transkrip_title("TRANSKIP NILAI\nNomor : 420/617", "transkrip_slta"), (True, "Transkrip Nilai"))
        self.assertEqual(detect_transkrip_title("TRANKSRIP NILAI\nSMAN 1", "transkrip_slta"), (True, "Transkrip Nilai"))
        self.assertEqual(detect_transkrip_title("TRANSRIP NILAI\nSMAN 1", "transkrip_slta"), (True, "Transkrip Nilai"))
        self.assertEqual(detect_transkrip_title("TRANSCRIPT NILAI\nSMK 1", "transkrip_slta"), (True, "Transkrip Nilai"))
        self.assertEqual(detect_transkrip_title("DAFTAP NILAI\nSMA NEGERI 1", "transkrip_slta"), (True, "Daftar Nilai"))
        self.assertEqual(detect_transkrip_title("DAFTAR\nNILAI\nSMK NEGERI 1", "transkrip_slta"), (True, "Daftar Nilai"))
        self.assertEqual(detect_transkrip_title("TRANSKRIP AKADEMIK\nUNIVERSITAS INDONESIA", "transkrip"), (True, "Transkrip Akademik"))

        # Reject front page Ijazah, unrelated Daftar headers & prose mentions in Surat Lamaran
        self.assertEqual(detect_transkrip_title("IJAZAH\nSEKOLAH MENENGAH ATAS\nNama: BUDI", "transkrip_slta"), (False, ""))
        self.assertEqual(detect_transkrip_title("DAFTAR HADIR UJIAN\nSMAN 1", "transkrip_slta"), (False, ""))
        self.assertEqual(detect_transkrip_title("DAFTAR RIWAYAT HIDUP\nNama: BUDI", "transkrip_slta"), (False, ""))
        lamaran_prose = (
            "Yth. Menteri Hukum Republik Indonesia\n"
            "Dengan hormat,\n"
            "Bersama ini saya melampirkan transkrip nilai asli berwarna sebagai syarat pendaftaran CPNS.\n"
        )
        self.assertEqual(detect_transkrip_title(lamaran_prose, "transkrip_slta"), (False, ""))

    def test_bottom_stamp_detection_precision_and_recall(self):
        base = np.full((1754, 1240, 3), 246, dtype=np.uint8)
        cv2.putText(base, "DAFTAR NILAI", (420, 120), cv2.FONT_HERSHEY_SIMPLEX, 1.2, (25, 25, 25), 2)
        cv2.putText(base, "Kepala Sekolah,", (780, 1380), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (25, 25, 25), 2)

        # Positive 1: Purple circular stamp in lower half
        purple = base.copy()
        cv2.circle(purple, (790, 1470), 82, (150, 55, 115), 3)
        cv2.circle(purple, (790, 1470), 60, (150, 55, 115), 2)
        cv2.putText(purple, "SMAN 1", (745, 1475), cv2.FONT_HERSHEY_SIMPLEX, 0.65, (150, 55, 115), 2)
        self.assertTrue(analyze_image_quality(purple, doc_type="transkrip_slta")["bottom_stamp"])

        # Positive 2: Green Madrasah circular stamp in lower half
        green = base.copy()
        cv2.circle(green, (790, 1470), 80, (70, 145, 55), 3)
        cv2.putText(green, "MAN 2", (750, 1475), cv2.FONT_HERSHEY_SIMPLEX, 0.65, (70, 145, 55), 2)
        self.assertTrue(analyze_image_quality(green, doc_type="transkrip_slta")["bottom_stamp"])

        # Positive 3: Faded purple stamp
        faded = base.copy()
        cv2.circle(faded, (790, 1470), 82, (200, 155, 185), 2)
        cv2.circle(faded, (790, 1470), 60, (205, 160, 190), 2)
        cv2.putText(faded, "SMAN 1", (745, 1475), cv2.FONT_HERSHEY_SIMPLEX, 0.65, (200, 155, 185), 2)
        self.assertTrue(analyze_image_quality(faded, doc_type="transkrip_slta")["bottom_stamp"])

        # Negative 1: No stamp (black signature only)
        black_sig = base.copy()
        pts = np.array([[830, 1490], [860, 1450], [890, 1500], [930, 1460], [970, 1485]], np.int32)
        cv2.polylines(black_sig, [pts], False, (30, 30, 30), 3)
        self.assertFalse(analyze_image_quality(black_sig, doc_type="transkrip_slta")["bottom_stamp"])

        # Negative 2: Thin blue ballpoint signature only (no stamp)
        blue_sig = base.copy()
        pts_b = np.array([[810, 1490], [845, 1445], [885, 1500], [930, 1455], [980, 1490], [1030, 1465]], np.int32)
        cv2.polylines(blue_sig, [pts_b], False, (180, 75, 40), 2)
        self.assertFalse(analyze_image_quality(blue_sig, doc_type="transkrip_slta")["bottom_stamp"])

        # Negative 3: Solid blue rectangle block (not a stamp)
        solid = base.copy()
        cv2.rectangle(solid, (800, 1300), (960, 1460), (200, 90, 40), -1)
        self.assertFalse(analyze_image_quality(solid, doc_type="transkrip_slta")["bottom_stamp"])

        # Negative 4: Aged yellow paper + brown wood desk corner
        wood = np.full((1754, 1240, 3), (205, 228, 240), dtype=np.uint8)
        wood[1500:, :220] = (75, 115, 165)
        self.assertFalse(analyze_image_quality(wood, doc_type="transkrip_slta")["bottom_stamp"])

        # Negative 5: Colored logo in top header ONLY (no bottom stamp)
        top_logo = base.copy()
        cv2.circle(top_logo, (200, 180), 80, (150, 55, 115), 3)
        self.assertFalse(analyze_image_quality(top_logo, doc_type="transkrip_slta")["bottom_stamp"])

    def test_stamp_overlapping_wide_blue_signature_and_name_regression(self):
        # Regression for real SMA Daftar Nilai where purple or blue stamp directly overlaps
        # wide blue-pen signature + handwritten Name + NIP (>50% page width combined).
        base = np.full((1754, 1240, 3), 246, dtype=np.uint8)

        # 1. Purple stamp overlapping wide blue signature + blue name (>50% width) -> MUST detect True
        purple_ov = base.copy()
        cv2.circle(purple_ov, (520, 1450), 85, (150, 55, 115), 3)
        cv2.circle(purple_ov, (520, 1450), 62, (150, 55, 115), 2)
        cv2.putText(purple_ov, "SMAN 1", (475, 1455), cv2.FONT_HERSHEY_SIMPLEX, 0.65, (150, 55, 115), 2)
        cv2.polylines(
            purple_ov,
            [np.array([[570, 1470], [670, 1410], [820, 1490], [980, 1430], [1160, 1475]], np.int32)],
            False,
            (180, 75, 40),
            3,
        )
        cv2.putText(purple_ov, "Drs. Asep Sukendar, M.Pd.", (580, 1530), cv2.FONT_HERSHEY_SIMPLEX, 0.75, (180, 75, 40), 2)
        cv2.putText(purple_ov, "NIP 19610501 198703 1 016", (580, 1565), cv2.FONT_HERSHEY_SIMPLEX, 0.65, (180, 75, 40), 2)
        self.assertTrue(analyze_image_quality(purple_ov, doc_type="transkrip_slta")["bottom_stamp"])

        # 2. Blue stamp overlapping wide blue signature + blue name (>50% width) -> MUST detect True
        blue_ov = base.copy()
        cv2.circle(blue_ov, (520, 1450), 85, (185, 90, 35), 4)
        cv2.circle(blue_ov, (520, 1450), 60, (185, 90, 35), 3)
        cv2.putText(blue_ov, "SMAN 1", (475, 1445), cv2.FONT_HERSHEY_SIMPLEX, 0.65, (185, 90, 35), 2)
        cv2.putText(blue_ov, "JATENG", (475, 1475), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (185, 90, 35), 2)
        cv2.polylines(
            blue_ov,
            [np.array([[570, 1470], [670, 1410], [820, 1490], [980, 1430], [1160, 1475]], np.int32)],
            False,
            (185, 85, 35),
            3,
        )
        cv2.putText(blue_ov, "Drs. Asep Sukendar, M.Pd.", (580, 1530), cv2.FONT_HERSHEY_SIMPLEX, 0.75, (185, 85, 35), 2)
        self.assertTrue(analyze_image_quality(blue_ov, doc_type="transkrip_slta")["bottom_stamp"])

        # 3. Same blue signature + blue name + blue NIP WITHOUT any stamp -> MUST reject False
        blue_only = base.copy()
        cv2.polylines(
            blue_only,
            [np.array([[720, 1470], [780, 1410], [850, 1490], [950, 1430], [1080, 1475]], np.int32)],
            False,
            (180, 75, 40),
            3,
        )
        cv2.putText(blue_only, "Drs. Asep Sukendar, M.Pd.", (710, 1530), cv2.FONT_HERSHEY_SIMPLEX, 0.75, (180, 75, 40), 2)
        cv2.putText(blue_only, "NIP 19610501 198703 1 016", (710, 1565), cv2.FONT_HERSHEY_SIMPLEX, 0.65, (180, 75, 40), 2)
        self.assertFalse(analyze_image_quality(blue_only, doc_type="transkrip_slta")["bottom_stamp"])

        # 4. Very faded purple stamp on shadowed gray paper (phone photo) -> MUST detect True
        shadow = np.full((1754, 1240, 3), 182, dtype=np.uint8)
        cv2.circle(shadow, (680, 1450), 82, (168, 138, 160), 3)
        cv2.circle(shadow, (680, 1450), 58, (168, 138, 160), 2)
        cv2.putText(shadow, "SMAN 1", (635, 1455), cv2.FONT_HERSHEY_SIMPLEX, 0.65, (168, 138, 160), 2)
        self.assertTrue(analyze_image_quality(shadow, doc_type="transkrip_slta")["bottom_stamp"])

    def test_faded_colored_ring_stamp_fallback_on_warm_paper(self):
        # 1. Faded blue stamp on warm/yellowed paper (HSV clustering misses due to low S)
        #    with a warm paper corner so is_color=True -> geometry+color-ring fallback MUST detect True
        warm_blue = np.full((1754, 1240, 3), (204, 215, 217), dtype=np.uint8)
        warm_blue[1650:, :180] = (145, 185, 200)  # small warm border so page is_color=True
        cv2.circle(warm_blue, (560, 1450), 82, (170, 152, 150), 3)
        cv2.circle(warm_blue, (560, 1450), 58, (170, 152, 150), 2)
        cv2.putText(warm_blue, "SMAN 1", (515, 1455), cv2.FONT_HERSHEY_SIMPLEX, 0.65, (170, 152, 150), 2)
        cv2.polylines(
            warm_blue,
            [np.array([[600, 1470], [720, 1410], [880, 1490], [1050, 1430], [1160, 1475]], np.int32)],
            False,
            (45, 45, 45),
            3,
        )
        q_wb = analyze_image_quality(warm_blue, doc_type="transkrip_slta")
        self.assertTrue(q_wb["is_color"])
        self.assertTrue(q_wb["bottom_stamp"])
        self.assertIsInstance(q_wb.get("bottom_stamp_bbox"), list)
        self.assertEqual(len(q_wb["bottom_stamp_bbox"]), 4)

        # 2. Neutral gray photocopy stamp on warm paper (color scan) -> MUST reject False
        warm_gray = np.full((1754, 1240, 3), (204, 215, 217), dtype=np.uint8)
        warm_gray[1650:, :180] = (145, 185, 200)
        cv2.circle(warm_gray, (680, 1450), 82, (110, 116, 117), 3)
        cv2.circle(warm_gray, (680, 1450), 58, (110, 116, 117), 2)
        cv2.putText(warm_gray, "SMAN 1", (635, 1455), cv2.FONT_HERSHEY_SIMPLEX, 0.65, (110, 116, 117), 2)
        self.assertFalse(analyze_image_quality(warm_gray, doc_type="transkrip_slta")["bottom_stamp"])

        # 3. Pure black stamp on strongly yellowed paper -> MUST reject False (no fake blue ratio artifact)
        warm_black = np.full((1754, 1240, 3), (195, 222, 232), dtype=np.uint8)
        cv2.circle(warm_black, (680, 1450), 82, (40, 40, 40), 3)
        cv2.circle(warm_black, (680, 1450), 58, (40, 40, 40), 2)
        cv2.putText(warm_black, "SMAN 1", (635, 1455), cv2.FONT_HERSHEY_SIMPLEX, 0.65, (40, 40, 40), 2)
        self.assertFalse(analyze_image_quality(warm_black, doc_type="transkrip_slta")["bottom_stamp"])

        # 4. Warm paper with black signature only (no stamp) -> MUST reject False
        warm_sig = np.full((1754, 1240, 3), (204, 215, 217), dtype=np.uint8)
        warm_sig[1650:, :180] = (145, 185, 200)
        cv2.polylines(
            warm_sig,
            [np.array([[680, 1470], [760, 1410], [860, 1490], [990, 1430], [1120, 1475]], np.int32)],
            False,
            (45, 45, 45),
            3,
        )
        self.assertFalse(analyze_image_quality(warm_sig, doc_type="transkrip_slta")["bottom_stamp"])

    def test_tall_blue_handwritten_signature_rejected_and_qr_tte_passes_without_stamp(self):
        # 1. Tall/loopy blue ballpoint signature (no circular/oval/rect stamp) -> MUST reject bottom_stamp=False
        sig_img = np.full((1754, 1240, 3), 252, dtype=np.uint8)
        cv2.putText(sig_img, "Kepala Sekolah,", (740, 1380), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (25, 25, 25), 2)
        blue_pen = (115, 20, 10)
        strokes = [
            np.array([[790, 1510], [805, 1390], [820, 1505], [840, 1420], [855, 1490]], np.int32),
            np.array([[835, 1455], [865, 1435], [890, 1475], [915, 1445], [960, 1465]], np.int32),
            np.array([[780, 1485], [830, 1470], [920, 1475]], np.int32),
            np.array([[770, 1525], [860, 1518], [950, 1522]], np.int32),
        ]
        for pts in strokes:
            cv2.polylines(sig_img, [pts], False, blue_pen, 4, cv2.LINE_AA)
        q_sig = analyze_image_quality(sig_img, doc_type="transkrip_slta")
        self.assertFalse(q_sig["bottom_stamp"], f"Blue signature alone must NOT trigger bottom_stamp: {q_sig}")

        # 2. Blue rectangular rubber stamp -> MUST detect bottom_stamp=True
        rect_img = np.full((1754, 1240, 3), 252, dtype=np.uint8)
        cv2.rectangle(rect_img, (740, 1390), (960, 1510), (185, 85, 35), 4)
        cv2.putText(rect_img, "SMKN 2 SERANG", (758, 1458), cv2.FONT_HERSHEY_SIMPLEX, 0.65, (185, 85, 35), 2)
        self.assertTrue(analyze_image_quality(rect_img, doc_type="transkrip_slta")["bottom_stamp"])

        # 3. SLTA Transkrip with NO stamp BUT with QR/barcode TTE -> MS (no 3i!)
        text = """
        TRANSKRIP NILAI
        SMK NEGERI 2 KOTA SERANG
        Nama : RIO REY'FAN
        Tempat, Tanggal Lahir : Serang, 22 Juli 2008
        Kepala Sekolah,
        """
        q_qr = {
            "any_color": True,
            "max_color_ratio": 0.05,
            "all_blurry": False,
            "min_blur_score": 250.0,
            "any_qr": True,
            "qr_values": ["https://tte.kemdikbud.go.id/verify/123"],
            "any_meterai_patch": False,
            "any_bottom_stamp": False,
            "any_grayscale_bottom_stamp": False,
        }
        findings_qr = inspect_document_rules("transkrip_slta", text, 1, q_qr)
        self.assertFalse(any(f["tms_id"] == "3i" for f in findings_qr), findings_qr)
        self.assertTrue(any(f["severity"] == "MS" and ("QR" in f["title"] or "Barcode" in f["title"]) for f in findings_qr), findings_qr)



class TestEndToEndPipeline(unittest.TestCase):
    @staticmethod
    def _make_ktp_jpg() -> bytes:
        h, w = 390, 620
        img = np.full((h, w, 3), (235, 220, 185), dtype=np.uint8)
        cv2.rectangle(img, (int(w * 0.72), int(h * 0.22)), (int(w * 0.94), int(h * 0.72)), (60, 60, 200), -1)
        lines = [
            (0.28, 0.09, "PROVINSI JAWA BARAT", 0.55, 2),
            (0.32, 0.16, "KABUPATEN SUKABUMI", 0.52, 2),
            (0.05, 0.26, "NIK : 3202015104050001", 0.52, 2),
            (0.05, 0.34, "Nama : AULIA AYYATUL HUSNA", 0.44, 1),
            (0.05, 0.41, "Tempat/Tgl Lahir : SUKABUMI, 11-04-2005", 0.42, 1),
            (0.05, 0.48, "Jenis Kelamin : PEREMPUAN", 0.38, 1),
            (0.05, 0.55, "Alamat : KP. CIBADAK", 0.38, 1),
            (0.05, 0.62, "Kewarganegaraan : WNI", 0.38, 1),
        ]
        for rx, ry, txt, scale, thick in lines:
            cv2.putText(img, txt, (int(w * rx), int(h * ry)), cv2.FONT_HERSHEY_SIMPLEX, scale, (25, 25, 25), thick, cv2.LINE_AA)
        ok, buf = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), 85])
        assert ok
        return buf.tobytes()

    @staticmethod
    def _make_scanned_pdf(
        pages_lines: list[list[tuple[int, int, str, float, int]]],
        color: bool = True,
        rotate_180: bool = False,
        with_meterai_and_sig: bool = False,
    ) -> bytes:
        doc = pymupdf.open()
        for page_idx, lines in enumerate(pages_lines):
            h, w = 2339, 1654
            img = np.full((h, w, 3), 248, dtype=np.uint8)
            for x, y, txt, scale, thick in lines:
                cv2.putText(img, txt, (x, y), cv2.FONT_HERSHEY_SIMPLEX, scale, (30, 30, 30), thick, cv2.LINE_AA)
            if color:
                if with_meterai_and_sig and page_idx == len(pages_lines) - 1:
                    # Realistic Rp10.000 meterai tempel + black wet ink signature between "Hormat saya," and "(NAMA)"
                    mx, my, mw, mh = 900, 1480, 220, 175
                    cv2.rectangle(img, (mx, my), (mx + mw, my + mh), (190, 175, 225), -1)
                    cv2.rectangle(img, (mx, my), (mx + mw, my + mh), (130, 85, 215), 3)
                    cv2.rectangle(img, (mx + 2, my + 2), (mx + 46, my + mh - 2), (38, 38, 38), -1)
                    for dy in range(12, mh - 10, 12):
                        cv2.line(img, (mx + 50, my + dy), (mx + mw - 6, my + dy), (130, 85, 215), 1)
                    cv2.circle(img, (mx + mw - 46, my + 48), 24, (65, 130, 220), -1)
                    cv2.putText(img, "10000", (mx + 56, my + 48), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (30, 30, 30), 2)
                    cv2.putText(img, "METERAI", (mx + 56, my + 102), cv2.FONT_HERSHEY_SIMPLEX, 0.62, (35, 35, 35), 2)
                    cv2.putText(img, "TEMPEL", (mx + 60, my + 135), cv2.FONT_HERSHEY_SIMPLEX, 0.62, (35, 35, 35), 2)
                    pts = np.array([
                        [mx + 210, my + 110], [mx + 250, my + 30], [mx + 280, my + 130],
                        [mx + 315, my + 25], [mx + 345, my + 125], [mx + 395, my + 55],
                        [mx + 430, my + 105], [mx + 330, my + 145],
                    ], dtype=np.int32)
                    cv2.polylines(img, [pts], False, (20, 20, 20), 4, cv2.LINE_AA)
                else:
                    cv2.circle(img, (1180, 2050), 95, (180, 80, 40), 4)
                    cv2.rectangle(img, (1050, 1850), (1220, 1980), (180, 90, 200), -1)
            if rotate_180:
                img = cv2.rotate(img, cv2.ROTATE_180)
            ok, buf = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), 82])
            assert ok
            page = doc.new_page(width=595, height=842)
            page.insert_image(page.rect, stream=buf.tobytes())
        out = doc.tobytes()
        doc.close()
        return out

    def test_parallel_slta_pipeline_and_cache(self):
        ref = {
            "nik": "3202015104050001",
            "nama": "AULIA AYYATUL HUSNA",
            "tempat_lahir": "SUKABUMI",
            "tgl_lahir": "2005-04-11",
        }
        ktp_bytes = self._make_ktp_jpg()
        dn_bytes = self._make_scanned_pdf([[
            (560, 150, "DAFTAR NILAI", 1.3, 3),
            (360, 210, "SEKOLAH MENENGAH ATAS", 1.1, 2),
            (120, 360, "Nama : AULIA AYYATUL HUSNA", 0.85, 2),
            (120, 420, "Tempat dan Tanggal Lahir : Sukabumi, 11 April 2005", 0.85, 2),
            (120, 520, "1. Matematika 88.50", 0.78, 2),
            (1020, 1960, "Kepala Sekolah,", 0.78, 2),
        ]])
        sl_bytes = self._make_scanned_pdf([
            [
                (120, 240, "Yth. Menteri Hukum Republik Indonesia", 0.82, 2),
                (120, 460, "Nama : AULIA AYYATUL HUSNA", 0.78, 2),
                (120, 520, "NIK : 3202015104050001", 0.78, 2),
                (120, 580, "Tempat/Tanggal Lahir : Sukabumi, 11 April 2005", 0.78, 2),
                (120, 990, "Mengikuti Seleksi Pengadaan ASN Kementerian Hukum T.A. 2026", 0.72, 2),
            ],
            [
                (510, 140, "SURAT PERNYATAAN", 1.15, 3),
                (120, 400, "1. Warga Negara Indonesia yang bertakwa kepada Tuhan Yang Maha Esa;", 0.65, 2),
                (120, 470, "2. Tidak pernah dipidana dengan pidana penjara;", 0.65, 2),
                (120, 540, "3. Tidak pernah diberhentikan dengan hormat tidak atas permintaan sendiri;", 0.65, 2),
                (120, 610, "4. Tidak berkedudukan sebagai calon PNS atau PNS;", 0.65, 2),
                (120, 680, "5. Tidak menjadi pengurus partai politik atau politik praktis;", 0.65, 2),
                (120, 750, "6. Bersedia ditempatkan di seluruh wilayah NKRI;", 0.65, 2),
                (120, 820, "7. Tidak terlibat organisasi terlarang;", 0.65, 2),
                (120, 890, "8. Tidak mengonsumsi narkotika atau obat-obatan terlarang;", 0.65, 2),
                (120, 960, "9. Tidak akan mengajukan pindah tugas;", 0.65, 2),
                (120, 1030, "10. Memenuhi seluruh persyaratan;", 0.65, 2),
                (120, 1100, "11. Semua keterangan dan dokumen adalah benar.", 0.65, 2),
                (1020, 1380, "Hormat saya,", 0.78, 2),
                (920, 1760, "(AULIA AYYATUL HUSNA)", 0.74, 2),
            ],
        ], with_meterai_and_sig=True)

        with ThreadPoolExecutor(max_workers=3) as ex:
            f_ktp = ex.submit(analyze_bytes, ktp_bytes, "ktp.jpg", "ktp", "Umum", 8, ref)
            f_dn = ex.submit(analyze_bytes, dn_bytes, "dn.pdf", "transkrip_slta", "Umum", 8, ref)
            f_sl = ex.submit(analyze_bytes, sl_bytes, "sl.pdf", "surat_lamaran", "Umum", 8, ref)
            r_ktp, r_dn, r_sl = f_ktp.result(), f_dn.result(), f_sl.result()

        self.assertTrue(r_ktp["ok"] and not r_ktp["cross_check"]["has_mismatch"])
        self.assertEqual(r_ktp["identity"]["nik"], "3202015104050001")
        self.assertEqual(r_ktp["identity"]["tgl_lahir"], "2005-04-11")

        self.assertTrue(r_dn["ok"] and not r_dn["cross_check"]["has_mismatch"])
        self.assertEqual(r_dn["identity"]["tgl_lahir"], "2005-04-11")
        self.assertFalse(any(f["severity"] in ("TMS", "WARN") for f in r_dn["findings"]))
        self.assertTrue(r_dn["checks"]["title_ok"])
        self.assertEqual(r_dn["checks"]["title_matched"], "Daftar Nilai")
        self.assertTrue(r_dn["checks"]["bottom_stamp"])
        self.assertFalse(r_dn["checks"]["legalisir_detected"])

        self.assertTrue(r_sl["ok"] and not r_sl["cross_check"]["has_mismatch"])
        self.assertEqual(r_sl["identity"]["nik"], "3202015104050001")
        self.assertEqual(r_sl["identity"]["tgl_lahir"], "2005-04-11")
        self.assertFalse(any(f["severity"] in ("TMS", "WARN") for f in r_sl["findings"]))

        # Cache hit on repeat call preserves checks
        r_dn_cached = analyze_bytes(dn_bytes, "dn.pdf", "transkrip_slta", "Umum", 8, ref)
        self.assertTrue(r_dn_cached["cached"])
        self.assertLess(r_dn_cached["elapsed_ms"], 50.0)
        self.assertEqual(r_dn_cached["checks"], r_dn["checks"])

        # Cache mismatch with different reference escalates to Tier-2 precision verifier & flags mismatch
        wrong_ref = {**ref, "tgl_lahir": "2000-01-01"}
        r_dn_mismatch = analyze_bytes(dn_bytes, "dn.pdf", "transkrip_slta", "Umum", 8, wrong_ref)
        self.assertEqual(r_dn_mismatch["ocr_tier"], "verified_v5")
        self.assertTrue(r_dn_mismatch["cross_check"]["has_mismatch"])

    def test_upside_down_scan_auto_escalates_and_reads_accurately(self):
        ref = {"nik": "", "nama": "BUDI SANTOSO", "tempat_lahir": "BANDUNG", "tgl_lahir": "1999-10-19"}
        upside_down_pdf = self._make_scanned_pdf([[
            (560, 150, "DAFTAR NILAI", 1.3, 3),
            (360, 210, "SEKOLAH MENENGAH ATAS", 1.1, 2),
            (120, 360, "Nama : BUDI SANTOSO", 0.85, 2),
            (120, 420, "Tempat dan Tanggal Lahir : Bandung, 19 Oktober 1999", 0.85, 2),
            (1020, 1960, "Kepala Sekolah,", 0.78, 2),
        ]], rotate_180=True)
        res = analyze_bytes(upside_down_pdf, "upside.pdf", "transkrip_slta", "Umum", 8, ref)
        self.assertTrue(res["ok"])
        self.assertEqual(res["ocr_tier"], "verified_v5")
        self.assertEqual(res["identity"]["tgl_lahir"], "1999-10-19")
        self.assertFalse(res["cross_check"]["has_mismatch"])

    def test_bw_scan_still_flagged_tms(self):
        bw_pdf = self._make_scanned_pdf([[
            (560, 150, "DAFTAR NILAI", 1.3, 3),
            (120, 360, "Nama : BUDI SANTOSO", 0.85, 2),
            (120, 420, "Tempat dan Tanggal Lahir : Bandung, 19 Oktober 1999", 0.85, 2),
        ]], color=False)
        res = analyze_bytes(bw_pdf, "bw.pdf", "transkrip_slta", "Umum")
        self.assertTrue(any(f["severity"] == "TMS" and f["tms_id"] == "3d" for f in res["findings"]))

    def test_embedded_text_pdf_uses_fast_embedded_tier(self):
        doc = pymupdf.open()
        page = doc.new_page(width=595, height=842)
        page.insert_text(
            (72, 100),
            "DAFTAR NILAI SEKOLAH MENENGAH ATAS\n"
            "Nama : BUDI SANTOSO\n"
            "Tempat dan Tanggal Lahir : Bandung, 19 Oktober 1999\n"
            "Dengan ini menyatakan bahwa nilai ujian sekolah dan mata pelajaran yang tercantum di bawah ini adalah benar.\n"
            "Pendidikan Agama 90, Bahasa Indonesia 88, Matematika 92, Bahasa Inggris 89, Kepala Sekolah.",
            fontsize=11,
        )
        # Draw a colored stamp rectangle so scan is color
        page.draw_rect(pymupdf.Rect(400, 600, 480, 680), color=(0.1, 0.2, 0.9), fill=(0.2, 0.3, 0.9))
        pdf_bytes = doc.tobytes()
        doc.close()
        res = analyze_bytes(pdf_bytes, "digital.pdf", "transkrip_slta", "Umum")
        self.assertTrue(res["ok"])
        self.assertEqual(res["ocr_tier"], "embedded")
        self.assertEqual(res["identity"]["tgl_lahir"], "1999-10-19")

    def test_transkrip_without_bottom_stamp_warns_3g_without_tier2_waste(self):
        ref = {"nik": "", "nama": "BUDI SANTOSO", "tempat_lahir": "BANDUNG", "tgl_lahir": "1999-10-19"}
        h, w = 2339, 1654
        img = np.full((h, w, 3), 248, dtype=np.uint8)
        # Colored header logo in TOP corner only (so scan is colored, NOT B&W, but NO bottom stamp!)
        cv2.circle(img, (200, 180), 80, (180, 70, 50), 6)
        cv2.circle(img, (200, 180), 50, (60, 150, 70), -1)
        for x, y, txt, scale, thick in [
            (560, 150, "DAFTAR NILAI", 1.3, 3),
            (360, 210, "SEKOLAH MENENGAH ATAS", 1.1, 2),
            (120, 360, "Nama : BUDI SANTOSO", 0.85, 2),
            (120, 420, "Tempat dan Tanggal Lahir : Bandung, 19 Oktober 1999", 0.85, 2),
            (1020, 1960, "Kepala Sekolah,", 0.78, 2),
        ]:
            cv2.putText(img, txt, (x, y), cv2.FONT_HERSHEY_SIMPLEX, scale, (30, 30, 30), thick, cv2.LINE_AA)
        ok, buf = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), 85])
        assert ok
        doc = pymupdf.open()
        page = doc.new_page(width=595, height=842)
        page.insert_image(page.rect, stream=buf.tobytes())
        pdf_bytes = doc.tobytes()
        doc.close()

        res = analyze_bytes(pdf_bytes, "no_stamp.pdf", "transkrip_slta", "Umum", 8, ref)
        self.assertTrue(res["ok"])
        self.assertTrue(res["checks"]["title_ok"])
        self.assertFalse(res["checks"]["bottom_stamp"])
        self.assertEqual(res["ocr_tier"], "fast_v6")
        self.assertTrue(any(f["severity"] == "WARN" and f["tms_id"] == "3i" for f in res["findings"]))

    def test_front_page_ijazah_with_stamp_escalates_and_warns_missing_title(self):
        ref = {"nik": "", "nama": "BUDI SANTOSO", "tempat_lahir": "BANDUNG", "tgl_lahir": "1999-10-19"}
        ijazah_pdf = self._make_scanned_pdf([[
            (620, 150, "IJAZAH", 1.3, 3),
            (360, 210, "SEKOLAH MENENGAH ATAS", 1.1, 2),
            (120, 360, "Nama : BUDI SANTOSO", 0.85, 2),
            (120, 420, "Tempat dan Tanggal Lahir : Bandung, 19 Oktober 1999", 0.85, 2),
            (1020, 1960, "Kepala Sekolah,", 0.78, 2),
        ]])
        res = analyze_bytes(ijazah_pdf, "ijazah_depan.pdf", "transkrip_slta", "Umum", 8, ref)
        self.assertTrue(res["ok"])
        self.assertEqual(res["ocr_tier"], "verified_v5")
        self.assertFalse(res["checks"]["title_ok"])
        self.assertTrue(res["checks"]["bottom_stamp"])
        self.assertTrue(any(f["severity"] == "WARN" and "Judul" in f["title"] for f in res["findings"]))


class TestJuknis2026UpdateAndAuditFixes(unittest.TestCase):
    quality_ok = {
        "any_color": True,
        "max_color_ratio": 0.15,
        "all_blurry": False,
        "min_blur_score": 150.0,
        "any_qr": False,
        "qr_values": [],
        "any_meterai_patch": False,
        "any_bottom_stamp": True,
    }
    quality_bw = {
        **quality_ok,
        "any_color": False,
        "max_color_ratio": 0.0002,
        "any_bottom_stamp": False,
    }

    def test_slta_skhun_skhu_and_sk_without_transkrip_or_daftar_nilai_are_tms_3f(self):
        from inspector import _needs_precision_recheck

        skhun_txt = """
        KEMENTERIAN PENDIDIKAN DAN KEBUDAYAAN
        SURAT KETERANGAN HASIL UJIAN NASIONAL (SKHUN)
        SEKOLAH MENENGAH ATAS
        Nama : BUDI SANTOSO
        Tempat dan Tanggal Lahir : Bandung, 12 Mei 2001
        Tahun Pelajaran 2018/2019
        Kepala Sekolah
        """
        # SKHUN is TMS 3o regardless of graduation year (<2024 or >=2024)
        for ref_arg in ({"tahun_lulus": "2019"}, {"tahun_lulus": "2024"}, {}):
            f_res = inspect_document_rules(
                "transkrip_slta", skhun_txt, 1, self.quality_ok, reference=ref_arg
            )
            self.assertTrue(any(f["severity"] == "TMS" and f["tms_id"] == "3o" for f in f_res), (ref_arg, f_res))
            self.assertFalse(any(f["severity"] == "MS" and "Judul Dokumen Sesuai" in f["title"] for f in f_res), f_res)

        # End-to-end analyze_bytes checks.title_ok=False, checks.skhu_detected=True, and emits TMS 3o across graduation years
        doc = pymupdf.open()
        page = doc.new_page(width=595, height=842)
        page.insert_text((60, 80), skhun_txt + "\nNilai Bahasa Indonesia 88 Matematika 90 Bahasa Inggris 89 IPA 91", fontsize=11)
        page.draw_circle((430, 680), 42, color=(0.55, 0.15, 0.65), width=2.5)
        page.draw_circle((430, 680), 30, color=(0.55, 0.15, 0.65), width=1.5)
        page.insert_text((405, 684), "SMAN 1", fontsize=9, color=(0.55, 0.15, 0.65))
        pdf_bytes = doc.tobytes()
        doc.close()

        for yr in ("2019", "2025"):
            r_yr = analyze_bytes(
                pdf_bytes, "skhun.pdf", "transkrip_slta", "Umum", 8,
                {"nama": "BUDI SANTOSO", "tgl_lahir": "2001-05-12", "tahun_lulus": yr},
            )
            self.assertFalse(r_yr["checks"]["title_ok"], (yr, r_yr["checks"]))
            self.assertTrue(r_yr["checks"]["skhu_detected"], (yr, r_yr["checks"]))
            self.assertTrue(any(f["severity"] == "TMS" and f["tms_id"] == "3o" for f in r_yr["findings"]), r_yr["findings"])
            self.assertFalse(any(f["severity"] == "MS" and "Judul" in f["title"] for f in r_yr["findings"]), r_yr["findings"])

        # Tier-2 precision recheck must verify scanned SLTA SKHUN (TMS 3o)
        self.assertTrue(
            _needs_precision_recheck(
                detected_type="transkrip_slta",
                had_scanned_pages=True,
                mean_score=0.95,
                min_boxes=30,
                findings=[{"severity": "TMS", "title": "Terdeteksi 'SKHUN' — Bukan Transkrip / Daftar Nilai (TMS 3o)", "tms_id": "3o"}],
                identity={"nik": "", "nama": "BUDI SANTOSO", "tempat_lahir": "BANDUNG", "tgl_lahir": "2001-05-12"},
                cross_check={"has_mismatch": False, "fields": {}, "findings": []},
                full_text=skhun_txt,
                page_count=1,
            )
        )

    def test_slta_skhu_shku_and_other_sk_docs_tms_3f_while_transkrip_and_daftar_nilai_ms(self):
        # Real-world header: SURAT KETERANGAN HASIL UJIAN (with Nilai Rapor column) -> TMS 3m (NOT 3t Rapor, NOT MS!)
        skhu_txt = """
        PEMERINTAH PROVINSI SUMATERA SELATAN
        SMA NEGERI 2
        SURAT KETERANGAN HASIL UJIAN
        SEKOLAH MENENGAH ATAS
        Program : Ilmu Pengetahuan Alam (IPA)
        Tahun Pelajaran : 2017/2018
        Nomor : 421.3/202/SMAN.2/2018
        Nama : RINA KARTIKA
        Tempat dan Tanggal Lahir : Palembang, 10 Maret 2000
        No  Mata Pelajaran  Nilai Rapor  Nilai Ujian
        1   Bahasa Indonesia  86  88
        Kepala Sekolah
        """
        for ref_arg in ({"tahun_lulus": "2018"}, {}, {"tahun_lulus": "2024"}):
            f_res = inspect_document_rules("transkrip_slta", skhu_txt, 1, self.quality_ok, reference=ref_arg)
            self.assertTrue(any(f["severity"] == "TMS" and f["tms_id"] == "3o" for f in f_res), (ref_arg, f_res))
            self.assertFalse(any(f["tms_id"] == "3v" for f in f_res), (ref_arg, f_res))

        # End-to-end analyze_bytes checks.title_ok=False, skhu_detected=True, TMS 3o
        doc = pymupdf.open()
        page = doc.new_page(width=595, height=842)
        page.insert_text((60, 80), skhu_txt, fontsize=11)
        page.draw_circle((430, 680), 42, color=(0.55, 0.15, 0.65), width=2.5)
        page.draw_circle((430, 680), 30, color=(0.55, 0.15, 0.65), width=1.5)
        page.insert_text((405, 684), "SMAN 2", fontsize=9, color=(0.55, 0.15, 0.65))
        pdf_bytes = doc.tobytes()
        doc.close()

        r_2018 = analyze_bytes(
            pdf_bytes, "skhu.pdf", "transkrip_slta", "Umum", 8,
            {"nama": "RINA KARTIKA", "tgl_lahir": "2000-03-10", "tahun_lulus": "2018"},
        )
        self.assertFalse(r_2018["checks"]["title_ok"], r_2018["checks"])
        self.assertTrue(r_2018["checks"]["skhu_detected"], r_2018["checks"])
        self.assertTrue(any(f["severity"] == "TMS" and f["tms_id"] == "3o" for f in r_2018["findings"]), r_2018["findings"])

        # All SKHU/SKHUN/SHUN/SK variants without Transkrip... or Daftar Nilai -> TMS 3o
        for variant_hdr in (
            "SHKU\nSEKOLAH MENENGAH ATAS",
            "SKHUS SMA NEGERI 1",
            "SKHUM MADRASAH ALIYAH",
            "SKHB SEKOLAH MENENGAH ATAS",
            "SURAT KETERANGAN\nHASIL UJIAN\nSEKOLAH MENENGAH KEJURUAN",
            "SERTIFIKAT HASIL UJIAN\nMADRASAH ALIYAH",
            "SURAT KETERANGAN NILAI\nSMA NEGERI 1 BANDUNG",
            "SURAT KETERANGAN HASIL BELAJAR\nSMA NEGERI 1",
            "SURAT KETERANGAN KELULUSAN\nSMA NEGERI 1",
            "SURAT KETERANGAN\nSMA NEGERI 1\nMenerangkan nilai ujian sekolah",
        ):
            f_var = inspect_document_rules(
                "transkrip_slta", f"{variant_hdr}\nTahun Pelajaran 2018/2019", 1, self.quality_ok,
                reference={"tahun_lulus": "2019"},
            )
            self.assertTrue(any(f["severity"] == "TMS" and f["tms_id"] == "3o" for f in f_var), (variant_hdr, f_var))

        # Genuine Transkrip... / Daftar Nilai SLTA (including Juknis 10 Dec Transkrip Rapor / Semester) MUST pass MS
        for ok_hdr in (
            "DAFTAR NILAI\nSEKOLAH MENENGAH ATAS\nTahun Pelajaran 2018/2019",
            "TRANSKRIP NILAI\nSMK NEGERI 1 JAKARTA",
            "TRANSKRIP NILAI RAPOR\nSMA NEGERI 2 BANDUNG",
            "TRANSKRIP RAPORT\nSMK NEGERI 4",
            "TRANSKRIP SEMESTER\nSMA NEGERI 5",
            "TRANSKRIP AKADEMIK\nSMA NEGERI 3 BANDUNG",
            "TRANSKRIP KELULUSAN\nSMA NEGERI 1 SURABAYA",
            "TRANSKRIP\nSEKOLAH MENENGAH ATAS\nNama : BUDI",
        ):
            f_ok = inspect_document_rules("transkrip_slta", ok_hdr, 1, self.quality_ok)
            self.assertFalse(any(f["severity"] == "TMS" and f["tms_id"] in ("3f", "3o", "3v") for f in f_ok), (ok_hdr, f_ok))
            self.assertTrue(any(f["severity"] == "MS" and "Judul Dokumen Sesuai" in f["title"] for f in f_ok), (ok_hdr, f_ok))

        # False-positive guards: surname 'SHU' on front Ijazah, prose attachment line, decree citation on Ijazah, and SKL
        ijazah_shu_name = "IJAZAH SEKOLAH MENENGAH ATAS\nNama : ANG SHU MEI\nLulus Tahun 2018"
        f_name = inspect_document_rules(
            "transkrip_slta", ijazah_shu_name, 1, self.quality_ok, reference={"tahun_lulus": "2018"}
        )
        self.assertTrue(any(f["severity"] == "WARN" and "Tidak Terbaca" in f["title"] for f in f_name), f_name)
        self.assertFalse(any(f["tms_id"] in ("3f", "3o") for f in f_name), f_name)

        prose_mention = "SURAT LAMARAN\n4. Scan berwarna SKHU asli\nHormat saya"
        f_prose = inspect_document_rules(
            "transkrip_slta", prose_mention, 1, self.quality_ok, reference={"tahun_lulus": "2018"}
        )
        self.assertTrue(any(f["severity"] == "WARN" and "Tidak Terbaca" in f["title"] for f in f_prose), f_prose)
        self.assertFalse(any(f["tms_id"] in ("3f", "3o") for f in f_prose), f_prose)

        # SKL stays TMS 3f (Excel row 3f = SKL / TRANSKIP NILAI SEMENTARA)
        skl_with_skhu = "SURAT KETERANGAN LULUS\nPengganti sementara sebelum SKHU diterbitkan"
        f_skl = inspect_document_rules(
            "transkrip_slta", skl_with_skhu, 1, self.quality_ok, reference={"tahun_lulus": "2018"}
        )
        self.assertTrue(any(f["severity"] == "TMS" and f["tms_id"] == "3f" for f in f_skl), f_skl)

    def test_non_slta_smp_mts_sd_mi_paket_ab_flagged_tms_3m_and_blocks_skhun_ms(self):
        from inspector import _needs_precision_recheck, detect_non_slta_level

        # 1. Exact reproduction of real SHUN SMP uploaded into SLTA Daftar Nilai slot
        shun_smp_txt = """
        KEMENTERIAN PENDIDIKAN DAN KEBUDAYAAN
        REPUBLIK INDONESIA
        SERTIFIKAT HASIL UJIAN NASIONAL
        SEKOLAH MENENGAH PERTAMA
        TAHUN PELAJARAN 2015/2016
        Kepala Sekolah Menengah Pertama Islam Al - Hasyimiyah, Kota Tangerang sebagai pelaksana
        Ujian Nasional memberikan Sertifikat Hasil Ujian Nasional kepada:
        Nama : MAY WATI
        Tempat dan Tanggal Lahir : Tangerang, 09 April 2000
        """
        self.assertEqual(detect_non_slta_level(shun_smp_txt)[0], "SMP")
        f_smp = inspect_document_rules(
            "transkrip_slta", shun_smp_txt, 1, self.quality_ok, reference={"tahun_lulus": "2019"}
        )
        self.assertTrue(
            any(f["severity"] == "TMS" and f["tms_id"] == "3p" and "SMP" in f["title"] for f in f_smp),
            f_smp,
        )
        self.assertFalse(
            any(f["severity"] == "MS" and "Judul Dokumen Sesuai" in f["title"] for f in f_smp),
            f_smp,
        )

        # End-to-end analyze_bytes must set title_ok=False and checks.non_slta_level="SMP"
        doc = pymupdf.open()
        page = doc.new_page(width=595, height=842)
        page.insert_text((60, 80), shun_smp_txt, fontsize=11)
        page.draw_circle((480, 760), 34, color=(0.45, 0.15, 0.72), width=2.5)
        pdf_bytes = doc.tobytes()
        doc.close()

        r_smp = analyze_bytes(
            pdf_bytes,
            "shun_smp.pdf",
            "transkrip_slta",
            "Umum",
            8,
            {"nama": "MAY WATI", "tgl_lahir": "2000-04-09", "tahun_lulus": "2019"},
        )
        self.assertTrue(r_smp["ok"])
        self.assertFalse(r_smp["checks"]["title_ok"], r_smp["checks"])
        self.assertEqual(r_smp["checks"]["non_slta_level"], "SMP")
        self.assertTrue(
            any(f["severity"] == "TMS" and f["tms_id"] == "3p" for f in r_smp["findings"]),
            r_smp["findings"],
        )

        # 2. Other non-SLTA levels (SMP abbreviation, split-line SMP, MTs, SD, MI, Paket B, Paket A)
        non_slta_cases = [
            ("SMP", "TRANSKRIP NILAI\nSMP NEGERI 1 TANGERANG\nNama : BUDI SANTOSO"),
            ("SMP", "DAFTAR NILAI\nSEKOLAH MENENGAH\nPERTAMA\nNama : BUDI SANTOSO"),
            ("SMP", "IJAZAH SLTP NEGERI 3 BANDUNG\nDAFTAR NILAI\nNama : BUDI SANTOSO"),
            ("MTs", "DAFTAR NILAI\nMADRASAH TSANAWIYAH NEGERI 2\nNama : SITI AMINAH"),
            ("MTs", "SKHUN\nMTsN 1 KOTA BEKASI\nNama : SITI AMINAH"),
            ("SD", "SERTIFIKAT HASIL UJIAN NASIONAL\nSEKOLAH DASAR\nSDN 01 PAGI\nNama : ANDI"),
            ("MI", "DAFTAR NILAI\nMADRASAH IBTIDAIYAH NEGERI 1\nNama : ANDI"),
            ("Paket B / Setara SMP", "DAFTAR NILAI\nPROGRAM PAKET B\nSETARA SMP\nNama : RUDI"),
            ("Paket A / Setara SD", "IJAZAH\nPENDIDIKAN KESETARAAN PAKET A\nNama : RUDI"),
        ]
        for expected_lvl, sample_txt in non_slta_cases:
            lvl, _matched = detect_non_slta_level(sample_txt)
            self.assertEqual(lvl, expected_lvl, (expected_lvl, sample_txt, lvl))
            f_case = inspect_document_rules("transkrip_slta", sample_txt, 1, self.quality_ok)
            self.assertTrue(
                any(f["severity"] == "TMS" and f["tms_id"] == "3p" for f in f_case),
                (expected_lvl, f_case),
            )
            self.assertFalse(
                any(f["severity"] == "MS" and "Judul Dokumen Sesuai" in f["title"] for f in f_case),
                (expected_lvl, f_case),
            )

        # 3. Zero false positives on genuine SLTA documents (even mentioning Asal Sekolah SMP, Yayasan SD-SMP-SMA, s.d., min.)
        slta_ok_cases = [
            "DAFTAR NILAI\nSEKOLAH MENENGAH ATAS\nNama : BUDI\nAsal Sekolah : SMPN 1 Tangerang",
            "YAYASAN PENDIDIKAN SD-SMP-SMA AL-AZHAR\nJl. SMP Negeri 5 No. 10\nTRANSKRIP NILAI\nSMA NEGERI 1 JAKARTA\nNama : BUDI",
            "DAFTAR NILAI\nSEKOLAH MENENGAH KEJURUAN\nKompetensi Keahlian : Teknik Komputer\nSemester 1 s.d. 6\nNilai min 75",
            "DAFTAR NILAI\nMADRASAH ALIYAH NEGERI 1 BANDUNG\nNama : SITI",
            "DAFTAR NILAI\nPROGRAM PAKET C\nNama : RUDI",
        ]
        for ok_txt in slta_ok_cases:
            self.assertEqual(detect_non_slta_level(ok_txt), ("", ""), ok_txt)
            f_ok = inspect_document_rules(
                "transkrip_slta", ok_txt, 1, self.quality_ok, reference={"tahun_lulus": "2019"}
            )
            self.assertFalse(
                any(f["tms_id"] == "3p" for f in f_ok),
                (ok_txt, f_ok),
            )
            self.assertTrue(
                any(f["severity"] == "MS" and "Judul Dokumen Sesuai" in f["title"] for f in f_ok),
                (ok_txt, f_ok),
            )

        # SHUN SMA is recognized as SLTA (NOT 3p non-SLTA), and flagged TMS 3o (SKHUN/SHUN TMS)
        shun_sma_txt = "SERTIFIKAT HASIL UJIAN NASIONAL\nSEKOLAH MENENGAH ATAS\nTAHUN PELAJARAN 2018/2019\nNama : BUDI"
        self.assertEqual(detect_non_slta_level(shun_sma_txt), ("", ""))
        f_shun_sma = inspect_document_rules(
            "transkrip_slta", shun_sma_txt, 1, self.quality_ok, reference={"tahun_lulus": "2019"}
        )
        self.assertFalse(any(f["tms_id"] == "3p" for f in f_shun_sma), f_shun_sma)
        self.assertTrue(any(f["severity"] == "TMS" and f["tms_id"] == "3o" for f in f_shun_sma), f_shun_sma)

        # 4. Higher-education transcripts (S-1 / D-IV / D-III / D-II / D-I / S-2 / S-3 / Profesi / PT)
        # uploaded into SLTA slot MUST be flagged TMS 3p (BUKAN SLTA)
        pt_non_slta_cases = [
            (
                "S-1",
                "UNIVERSITAS INDONESIA\nFAKULTAS HUKUM\nTRANSKRIP AKADEMIK\n"
                "Nama : ANDI PRATAMA\nNPM : 1906123456\nProgram Studi : Ilmu Hukum\n"
                "Jenjang : Sarjana (S-1)\nIndeks Prestasi Kumulatif (IPK) : 3.68\nDekan,",
            ),
            (
                "D-IV",
                "POLITEKNIK NEGERI JAKARTA\nTRANSKRIP NILAI\nNama Mahasiswa : SITI RAHMA\n"
                "NIM : 20012345\nProgram Studi : D-IV Teknik Informatika\n"
                "Jenjang Pendidikan : Sarjana Terapan\nIPK : 3.55",
            ),
            (
                "D-III",
                "AKADEMI KEPERAWATAN HUSADA\nTRANSKRIP NILAI\nProgram Pendidikan : Diploma III Keperawatan\n"
                "Nama : RINA\nNIM : 1809911\nIPK : 3.40",
            ),
            (
                "D-II",
                "POLITEKNIK NEGERI MALANG\nTRANSKRIP NILAI\nJenjang : Diploma II\nNama : DONI\nIPK : 3.30",
            ),
            (
                "D-I",
                "SEKOLAH TINGGI AKUNTANSI NEGARA\nTRANSKRIP NILAI\nProgram Diploma I Pajak\nNama : DONI\nIPK : 3.30",
            ),
            (
                "S-2",
                "UNIVERSITAS GADJAH MADA\nPROGRAM PASCASARJANA\nTRANSKRIP NILAI\n"
                "Program Studi : Magister Hukum (S-2)\nNama : FARHAN\nIPK : 3.80",
            ),
            (
                "S-3",
                "UNIVERSITAS AIRLANGGA\nPROGRAM DOKTOR ILMU HUKUM\nTRANSKRIP AKADEMIK\n"
                "Jenjang : Strata 3 (S-3)\nNama : HENDRA\nIPK : 3.90",
            ),
            (
                "Profesi",
                "UNIVERSITAS PADJADJARAN\nPROGRAM PROFESI APOTEKER\nTRANSKRIP NILAI\n"
                "Nama : LIA\nNIM : 210112\nIPK : 3.75",
            ),
            (
                "Perguruan Tinggi",
                "UNIVERSITAS BRAWIJAYA\nFAKULTAS EKONOMIKA DAN BISNIS\nTRANSKRIP NILAI\n"
                "Nama : BUDI SANTOSO\nNIM : 185020300111001\nProgram Studi : Akuntansi\n"
                "No | Mata Kuliah | SKS | Nilai\nIndeks Prestasi Kumulatif : 3.65\nDekan,",
            ),
            (
                "S-1",
                "UNIVERSITAS NEGERI MALANG\nFAKULTAS MIPA\nTRANSKRIP AKADEMIK\n"
                "Program Studi : Pendidikan Matematika (S-1)\nNIM : 190311615201\n"
                "14. Telaah Kurikulum SMA/MA | 3 | A\nIndeks Prestasi Kumulatif : 3.71\nDekan,",
            ),
            (
                "S-1",
                "UNIVERSITAS PADJADJARAN\nTRANSKRIP AKADEMIK\nNama Mahasiswa : DEWI LESTARI\n"
                "Asal Sekolah : SMA Negeri 1 Bandung\nProgram Studi : Ilmu Hukum\n"
                "Jenjang : Sarjana\nIPK : 3.50",
            ),
        ]
        for expected_lvl, sample_txt in pt_non_slta_cases:
            lvl, _matched = detect_non_slta_level(sample_txt)
            self.assertEqual(lvl, expected_lvl, (expected_lvl, sample_txt, lvl))
            f_case = inspect_document_rules("transkrip_slta", sample_txt, 1, self.quality_ok)
            self.assertTrue(
                any(f["severity"] == "TMS" and f["tms_id"] == "3p" for f in f_case),
                (expected_lvl, f_case),
            )
            self.assertFalse(
                any(f["severity"] == "MS" and "Judul Dokumen Sesuai" in f["title"] for f in f_case),
                (expected_lvl, f_case),
            )

        # Genuine SLTA documents with university-affiliated names, Kepala Sekolah degrees (M.Pd./S.Pd./Dr.),
        # SMK "Program Studi Keahlian", or serial codes containing S1 must NOT false-positive as PT
        slta_pt_safe_cases = [
            "DAFTAR NILAI\nSEKOLAH MENENGAH ATAS\nSMA LABSCHOOL UNIVERSITAS NEGERI JAKARTA\n"
            "Nama : BUDI SANTOSO\nNomor Induk Siswa Nasional : 0034834351\nNilai Ujian Sekolah\n"
            "Kepala Sekolah,\nDra. Wahyu Murniningsih, M.Pd.",
            "DAFTAR NILAI\nSEKOLAH MENENGAH KEJURUAN\nProgram Studi Keahlian : Teknik Komputer\n"
            "Nomor : 420/S1/SMKN1/2023\nNama : SITI\nKepala Sekolah,\nDrs. Ahmad, S.Pd., M.Pd.",
            "DAFTAR NILAI\nMADRASAH ALIAH NEGERI 1\nNama : RUDI\nKepala Madrasah,\nDr. H. Hasan, M.Ag.",
            "TRANSKRIP NILAI RAPOR\nSMAN 1 JAKARTA\nNama : SARJANA\nNo | Mata Pelajaran | S1 | S2 | S3 | S4 | S5 | S6",
            "TRANSKRIP NILAI\nSMKN 2 BANDUNG\nNomor : 420 / D3 / 2023\nNama : BUDI\n1. Bahasa Indonesia 85",
        ]
        for ok_txt in slta_pt_safe_cases:
            self.assertEqual(detect_non_slta_level(ok_txt), ("", ""), ok_txt)
            f_ok = inspect_document_rules(
                "transkrip_slta", ok_txt, 1, self.quality_ok, reference={"tahun_lulus": "2023"}
            )
            self.assertFalse(any(f["tms_id"] == "3p" for f in f_ok), (ok_txt, f_ok))

        # 5. Tier-2 precision escalation must double-check Tier-1 TMS 3p on scanned documents
        self.assertTrue(
            _needs_precision_recheck(
                detected_type="transkrip_slta",
                had_scanned_pages=True,
                mean_score=0.95,
                min_boxes=30,
                findings=[{"severity": "TMS", "title": "BUKAN SLTA! Terdeteksi Dokumen SMP", "tms_id": "3p"}],
                identity={"nik": "", "nama": "MAY WATI", "tempat_lahir": "TANGERANG", "tgl_lahir": "2000-04-09"},
                cross_check={"has_mismatch": False, "fields": {}, "findings": []},
                full_text=shun_smp_txt,
                page_count=1,
            )
        )

    def test_lost_document_exception_downgrades_bw_tms_3d_to_warn(self):
        # Juknis Bab IV No. 3: Kondisi berkas hilang/rusak (legalisir + kehilangan kepolisian + pengganti ijazah)
        lost_txt = """
        KEPOLISIAN NEGARA REPUBLIK INDONESIA
        POLRES BANDUNG
        SURAT TANDA PENERIMAAN LAPORAN KEHILANGAN
        Telah hilang ijazah asli atas nama BUDI SANTOSO.

        PEMERINTAH PROVINSI JAWA BARAT - SMA NEGERI 1 BANDUNG
        SURAT KETERANGAN PENGGANTI IJAZAH
        Kepala Sekolah menerangkan bahwa yang bersangkutan benar lulus.

        FOTOKOPI SESUAI DENGAN ASLINYA (LEGALISIR)
        DAFTAR NILAI SEKOLAH MENENGAH ATAS
        Nama : BUDI SANTOSO
        """
        findings = inspect_document_rules("transkrip_slta", lost_txt, 3, self.quality_bw)
        # Must NOT emit hard TMS 3d (which would auto-select TMS dropdown)
        self.assertFalse(any(f["severity"] == "TMS" and f["tms_id"] == "3d" for f in findings), findings)
        self.assertTrue(any(f["severity"] == "WARN" and "Hilang" in f["title"] for f in findings), findings)

    def test_surat_lamaran_rejects_old_kemenkumham_and_other_ministries(self):
        base_pernyataan = "\n".join([
            "SURAT PERNYATAAN",
            "Dengan ini saya menyatakan bahwa:",
            "1. Warga Negara Indonesia yang bertakwa kepada Tuhan Yang Maha Esa;",
            "2. Tidak pernah dipidana dengan pidana penjara;",
            "3. Tidak pernah diberhentikan dengan hormat tidak atas permintaan sendiri;",
            "4. Tidak berkedudukan sebagai calon PNS;",
            "5. Tidak menjadi pengurus partai politik;",
            "6. Bersedia ditempatkan di seluruh wilayah NKRI;",
            "7. Tidak terlibat organisasi terlarang;",
            "8. Tidak memiliki ketergantungan narkotika;",
            "9. Tidak akan mengajukan pindah;",
            "10. Memenuhi seluruh persyaratan;",
            "11. Semua keterangan dan dokumen benar.",
        ])
        old_min = "Yth. Menteri Hukum dan Hak Asasi Manusia RI\n" + base_pernyataan
        f_old = inspect_document_rules("surat_lamaran", old_min, 2, self.quality_ok)
        self.assertTrue(any(f["severity"] == "TMS" and f["tms_id"] == "2g" for f in f_old), f_old)

        other_min = "Yth. Menteri Keuangan RI\nc.q. Panitia Seleksi Pengadaan ASN\n" + base_pernyataan
        f_other = inspect_document_rules("surat_lamaran", other_min, 2, self.quality_ok)
        self.assertTrue(any(f["severity"] == "TMS" and f["tms_id"] == "2g" for f in f_other), f_other)

        # Exact screenshot regression: BPS + Panitia Seleksi Pengadaan ASN MUST be TMS 2g
        bps_txt = (
            "SURAT LAMARAN\nBatam, 7 Desember 2026\n"
            "Yth. Kepala\nBadan Pusat Statistik T.A. 2026\n"
            "c.q. Ketua Panitia Seleksi Pengadaan ASN\ndi\nJakarta\n"
            "Saya yang bertanda tangan di bawah ini :\nNama : MARTA R SIANTURI\n"
            "dengan ini menyampaikan surat lamaran untuk dapat menjadi Calon Pegawai Negeri Sipil di "
            "lingkungan Badan Pusat Statistik Tahun Anggaran 2026.\n"
            "1. Scan Transkrip Nilai Asli.\n2. Surat pernyataan dan surat lamaran.\n"
            + base_pernyataan
        )
        f_bps = inspect_document_rules("surat_lamaran", bps_txt, 2, self.quality_ok)
        tujuan_tms = [f for f in f_bps if f["severity"] == "TMS" and f["tms_id"] == "2g"]
        self.assertTrue(tujuan_tms, f_bps)
        self.assertIn("Badan Pusat Statistik", tujuan_tms[0]["title"] + " " + tujuan_tms[0]["detail"])

        # Body contradiction: header mentions Hukum, body mentions Badan Pusat Statistik -> TMS 2g
        contra_txt = (
            "Yth. Menteri Hukum RI\ndi Jakarta\n"
            "menjadi CPNS di lingkungan Badan Pusat Statistik Tahun Anggaran 2026.\n"
            + base_pernyataan
        )
        f_contra = inspect_document_rules("surat_lamaran", contra_txt, 2, self.quality_ok)
        self.assertTrue(any(f["severity"] == "TMS" and f["tms_id"] == "2g" for f in f_contra), f_contra)

        # Unreadable addressee -> WARN 2g (never false TMS)
        unreadable_txt = "SURAT LAMARAN\nNama : BUDI SANTOSO\nNIK : 3273011910990001\n" + base_pernyataan
        f_unr = inspect_document_rules("surat_lamaran", unreadable_txt, 2, self.quality_ok)
        self.assertTrue(any(f["severity"] == "WARN" and f["tms_id"] == "2g" for f in f_unr), f_unr)
        self.assertFalse(any(f["severity"] == "TMS" and f["tms_id"] == "2g" for f in f_unr), f_unr)

        valid_min = "Yth. Menteri\nKementerian Hukum T.A. 2026\nc.q. Ketua Panitia Seleksi Pengadaan ASN\n" + base_pernyataan
        f_ok = inspect_document_rules("surat_lamaran", valid_min, 2, self.quality_ok)
        self.assertFalse(any(f["tms_id"] == "2g" for f in f_ok), f_ok)
        ms_tujuan = [f for f in f_ok if f["severity"] == "MS" and "Tujuan Surat Sesuai" in f["title"]]
        self.assertTrue(ms_tujuan, f_ok)
        self.assertIn("Kementerian Hukum", ms_tujuan[0]["title"] + " " + ms_tujuan[0]["detail"])

    def test_surat_pernyataan_11_points_audit_and_lampiran_isolation(self):
        from inspector import extract_surat_pernyataan_points, _needs_precision_recheck

        p1 = (
            "SURAT LAMARAN\nYth. Menteri Hukum RI\ndi Jakarta\n"
            "Sebagai bahan pertimbangan, disampaikan dokumen kelengkapan:\n"
            "1. Scan Transkrip Nilai Asli.\n"
            "2. Surat pernyataan dan surat lamaran.\n"
            "3. Scan e-KTP Asli.\n"
        )
        p2_full = "\n".join([
            "SURAT PERNYATAAN",
            "Dengan ini saya menyatakan dengan sesungguhnya bahwa saya:",
            "1. Warga Negara Indonesia yang bertakwa kepada Tuhan Yang Maha Esa;",
            "2. Tidak pernah dipidana dengan pidana penjara;",
            "3. Tidak pernah diberhentikan dengan hormat tidak atas permintaan sendiri;",
            "4. Tidak berkedudukan sebagai calon PNS;",
            "5. Tidak menjadi pengurus partai politik;",
            "6. Bersedia ditempatkan di seluruh wilayah NKRI;",
            "7. Tidak terlibat organisasi terlarang;",
            "8. Tidak memiliki ketergantungan narkotika;",
            "9. Tidak akan mengajukan pindah;",
            "10. Memenuhi seluruh persyaratan;",
            "11. Semua keterangan dan dokumen benar.",
        ])
        full_info = extract_surat_pernyataan_points([p1, p2_full], p1 + "\n\n" + p2_full)
        self.assertEqual(full_info["present_numbers"], list(range(1, 12)))
        self.assertEqual(full_info["missing_numbers"], [])
        self.assertEqual(full_info["extra_numbers"], [])
        self.assertTrue(full_info["complete"])

        # Only Page 1 lampiran (no Surat Pernyataan!) must NOT count lampiran 1..3 as pernyataan points
        p1_only = extract_surat_pernyataan_points([p1], p1)
        self.assertEqual(p1_only["present_numbers"], [])

        # Missing point 9 -> WARN 2e naming point 9
        p2_skip9 = "\n".join(ln for ln in p2_full.splitlines() if not ln.startswith("9."))
        skip_info = extract_surat_pernyataan_points([p1, p2_skip9], p1 + "\n\n" + p2_skip9)
        self.assertIn(9, skip_info["missing_numbers"])
        f_skip = inspect_document_rules("surat_lamaran", p1 + "\n\n" + p2_skip9, 2, self.quality_ok, page_texts=[p1, p2_skip9])
        self.assertTrue(any(f["severity"] == "WARN" and f["tms_id"] == "2e" and "9" in (f["title"] + " " + f["detail"]) for f in f_skip), f_skip)

        # Extra point 12 -> WARN 2e naming point 12
        p2_extra12 = p2_full + "\n12. Bersedia menanggung biaya sendiri."
        extra_info = extract_surat_pernyataan_points([p1, p2_extra12], p1 + "\n\n" + p2_extra12)
        self.assertIn(12, extra_info["extra_numbers"])
        f_extra = inspect_document_rules("surat_lamaran", p1 + "\n\n" + p2_extra12, 2, self.quality_ok, page_texts=[p1, p2_extra12])
        self.assertTrue(any(f["severity"] == "WARN" and f["tms_id"] == "2e" and "12" in (f["title"] + " " + f["detail"]) for f in f_extra), f_extra)

        # TMS 2g MUST trigger Tier-2 precision recheck on scanned pages
        self.assertTrue(_needs_precision_recheck(
            detected_type="surat_lamaran",
            had_scanned_pages=True,
            mean_score=0.96,
            min_boxes=30,
            findings=[{"severity": "TMS", "title": "Tujuan Surat Salah Instansi", "tms_id": "2g"}],
            identity={"nik": "1234567890123456", "nama": "BUDI", "tempat_lahir": "JAKARTA", "tgl_lahir": "2000-01-01"},
            cross_check={"has_mismatch": False},
        ))

    def test_disabilitas_puskesmas_allowed_as_faskes_pemerintah(self):
        txt = "UPTD PUSKESMAS SUKAMAJU\nSURAT KETERANGAN DOKTER\nMenerangkan penyandang disabilitas fisik."
        findings = inspect_document_rules("disabilitas", txt, 1, self.quality_ok)
        self.assertFalse(any(f["severity"] == "TMS" and f["tms_id"] == "6b" for f in findings), findings)

        private_txt = "KLINIK PRATAMA SWASTA SEHAT\nSURAT KETERANGAN DOKTER\nDisabilitas fisik."
        f_priv = inspect_document_rules("disabilitas", private_txt, 1, self.quality_ok)
        self.assertTrue(any(f["severity"] == "TMS" and f["tms_id"] == "6b" for f in f_priv), f_priv)

    def test_cumlaude_akreditasi_catches_baik_and_c_grades(self):
        txt = "BAN-PT SERTIFIKAT AKREDITASI\nPerguruan Tinggi: Unggul\nProgram Studi: Peringkat Baik"
        findings = inspect_document_rules("akreditasi", txt, 2, self.quality_ok, formasi="Cum Laude")
        self.assertTrue(any(f["severity"] == "WARN" and f["tms_id"] == "5c" for f in findings), findings)

    def test_extract_identity_skips_nama_perguruan_tinggi_and_reads_pre_1980_dob(self):
        txt = """
        TRANSKRIP AKADEMIK
        Nama Perguruan Tinggi : Universitas Nusantara
        Nama Program Studi : Ilmu Hukum
        Nama : HENDRA WIJAYA
        Surabaya, 15 Maret 1978
        IPK : 3.40
        """
        ident = extract_identity("transkrip", txt)
        self.assertEqual(ident["nama"], "HENDRA WIJAYA")
        self.assertEqual(ident["tgl_lahir"], "1978-03-15")

    def test_tms_4a_triggers_tier2_precision_recheck(self):
        from inspector import _needs_precision_recheck
        needs = _needs_precision_recheck(
            detected_type="transkrip",
            had_scanned_pages=True,
            mean_score=0.95,
            min_boxes=25,
            findings=[{"severity": "TMS", "title": "Bukti Akreditasi Tidak Terlampir", "tms_id": "4a"}],
            identity={"nik": "", "nama": "BUDI SANTOSO", "tempat_lahir": "BANDUNG", "tgl_lahir": "1999-10-19"},
            cross_check={"has_mismatch": False},
        )
        self.assertTrue(needs)

    def test_detect_bottom_stamp_bbox_returns_normalized_coords(self):
        from inspector import detect_bottom_stamp_bbox_from_hsv, analyze_image_quality

        bgr = np.full((1000, 700, 3), 252, dtype=np.uint8)
        # Draw textured purple circular stamp in bottom-right (center x=520, y=790, r=65)
        cv2.circle(bgr, (520, 790), 65, (180, 40, 150), 4)
        cv2.circle(bgr, (520, 790), 46, (180, 40, 150), 2)
        cv2.putText(bgr, "SMAN 1", (476, 796), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (180, 40, 150), 2)

        hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)
        ok, bbox = detect_bottom_stamp_bbox_from_hsv(hsv)
        self.assertTrue(ok)
        self.assertIsInstance(bbox, list)
        self.assertEqual(len(bbox), 4)
        self.assertTrue(0.55 <= bbox[0] < bbox[2] <= 0.95, bbox)
        self.assertTrue(0.65 <= bbox[1] < bbox[3] <= 0.95, bbox)

        q = analyze_image_quality(bgr, doc_type="transkrip_slta")
        self.assertTrue(q["bottom_stamp"])
        self.assertIsInstance(q.get("bottom_stamp_bbox"), list)

        blank = np.full((1000, 700, 3), 252, dtype=np.uint8)
        ok_b, bbox_b = detect_bottom_stamp_bbox_from_hsv(cv2.cvtColor(blank, cv2.COLOR_BGR2HSV))
        self.assertFalse(ok_b)
        self.assertIsNone(bbox_b)

    def test_detect_bottom_stamp_bbox_ignores_dark_tinted_text_and_picks_strongest(self):
        from inspector import detect_bottom_stamp_bbox_from_hsv

        bgr = np.full((1000, 700, 3), 252, dtype=np.uint8)
        # Simulated dark black table lines/text with slight purple scanner cast (low V, low chroma)
        # located higher up inside the lower-half ROI (y ~ 470..560).
        dark_tinted = (50, 35, 50)  # BGR: V=50, S~76, chroma=15
        for ry in range(470, 560, 18):
            cv2.line(bgr, (330, ry), (430, ry), dark_tinted, 2)
            cv2.putText(bgr, "89.55", (345, ry - 4), cv2.FONT_HERSHEY_SIMPLEX, 0.55, dark_tinted, 2)
        # Real bright purple circular stamp at the bottom
        cv2.circle(bgr, (360, 840), 68, (180, 40, 150), 4)
        cv2.circle(bgr, (360, 840), 48, (180, 40, 150), 2)
        cv2.putText(bgr, "SMAN 1", (318, 846), cv2.FONT_HERSHEY_SIMPLEX, 0.65, (180, 40, 150), 2)

        ok, bbox = detect_bottom_stamp_bbox_from_hsv(cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV))
        self.assertTrue(ok)
        self.assertIsNotNone(bbox)
        self.assertGreater(bbox[1], 0.72, bbox)
        self.assertLess(bbox[3], 0.96, bbox)

        # Only dark tinted table text (no stamp) -> MUST reject False
        only_dark = np.full((1000, 700, 3), 252, dtype=np.uint8)
        for ry in range(470, 560, 18):
            cv2.line(only_dark, (330, ry), (430, ry), dark_tinted, 2)
            cv2.putText(only_dark, "89.55", (345, ry - 4), cv2.FONT_HERSHEY_SIMPLEX, 0.55, dark_tinted, 2)
        ok_d, bbox_d = detect_bottom_stamp_bbox_from_hsv(cv2.cvtColor(only_dark, cv2.COLOR_BGR2HSV))
        self.assertFalse(ok_d)
        self.assertIsNone(bbox_d)

        # Smaller valid colored artifact above the real stamp -> real (larger) stamp MUST win
        multi = np.full((1000, 700, 3), 252, dtype=np.uint8)
        cv2.circle(multi, (380, 510), 28, (180, 40, 150), 2)
        cv2.putText(multi, "OK", (366, 516), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (180, 40, 150), 2)
        cv2.circle(multi, (360, 840), 68, (180, 40, 150), 4)
        cv2.circle(multi, (360, 840), 48, (180, 40, 150), 2)
        cv2.putText(multi, "SMAN 1", (318, 846), cv2.FONT_HERSHEY_SIMPLEX, 0.65, (180, 40, 150), 2)
        ok_m, bbox_m = detect_bottom_stamp_bbox_from_hsv(cv2.cvtColor(multi, cv2.COLOR_BGR2HSV))
        self.assertTrue(ok_m)
        self.assertIsNotNone(bbox_m)
        self.assertGreater(bbox_m[1], 0.72, bbox_m)

    def test_disabilitas_checks_fisik_6d_and_kemandirian_6f(self):
        ok_txt = (
            "RSUD DR. SOETOMO\nSURAT KETERANGAN DOKTER\n"
            "Menerangkan pelamar merupakan penyandang disabilitas fisik sesuai UU No. 8 Tahun 2016 "
            "dan mampu melaksanakan aktivitas pekerjaan secara mandiri tanpa alat bantu dan tanpa bantuan orang lain."
        )
        f_ok = inspect_document_rules("disabilitas", ok_txt, 1, self.quality_ok)
        self.assertFalse(any(f["severity"] in ("TMS", "WARN") for f in f_ok), f_ok)
        self.assertTrue(any(f["severity"] == "MS" and "Fisik" in f["title"] for f in f_ok), f_ok)
        self.assertTrue(any(f["severity"] == "MS" and "Mandiri" in f["title"] for f in f_ok), f_ok)

        non_fisik = "RSUD BANDUNG\nSURAT KETERANGAN DOKTER\nPasien merupakan penyandang disabilitas mental / sensorik tunarungu."
        f_nf = inspect_document_rules("disabilitas", non_fisik, 1, self.quality_ok)
        self.assertTrue(any(f["severity"] == "WARN" and f["tms_id"] == "6d" for f in f_nf), f_nf)

        need_aid = (
            "RSUP FATMAWATI\nSURAT KETERANGAN DOKTER\n"
            "Disabilitas fisik (UU 8/2016), pasien masih memerlukan bantuan orang lain dan menggunakan kursi roda."
        )
        f_aid = inspect_document_rules("disabilitas", need_aid, 1, self.quality_ok)
        self.assertTrue(any(f["severity"] == "WARN" and f["tms_id"] == "6f" for f in f_aid), f_aid)

    def test_oap_checks_lineage_8b_and_parent_name_consistency_8e(self):
        p_suket = (
            "PEMERINTAH DISTRIK JAYAPURA\nSURAT KETERANGAN ORANG ASLI PAPUA\n"
            "Kepala Kampung menerangkan bahwa:\nNama : YOHANES WENDA\n"
            "Nama Ayah : YAKOBUS WENDA\nNama Ibu : MARIA TABUNI\n"
            "adalah benar Orang Asli Papua yang memiliki garis keturunan dari ayah dan ibu suku asli Papua."
        )
        p_akta = (
            "DINAS KEPENDUDUKAN DAN PENCATATAN SIPIL\nKUTIPAN AKTA KELAHIRAN\n"
            "Nama : YOHANES WENDA\nAnak dari ayah YAKOBUS WENDA dan ibu MARIA TABUNI."
        )
        f_ok = inspect_document_rules("oap", p_suket + "\n\n" + p_akta, 2, self.quality_ok, page_texts=[p_suket, p_akta])
        self.assertFalse(any(f["severity"] in ("TMS", "WARN") for f in f_ok), f_ok)

        p_no_lineage = "SURAT KETERANGAN ORANG ASLI PAPUA\nLurah Jayapura menerangkan Nama: YOHANES WENDA berdomisili di Jayapura."
        f_nolin = inspect_document_rules("oap", p_no_lineage + "\n\n" + p_akta, 2, self.quality_ok, page_texts=[p_no_lineage, p_akta])
        self.assertTrue(any(f["severity"] == "WARN" and f["tms_id"] == "8b" and "Keturunan" in f["title"] for f in f_nolin), f_nolin)

        p_akta_diff = (
            "DINAS KEPENDUDUKAN DAN PENCATATAN SIPIL\nKUTIPAN AKTA KELAHIRAN\n"
            "Nama : YOHANES WENDA\nNama Ayah : DOMINGGUS KOGOYA\nNama Ibu : MARIA TABUNI"
        )
        f_diff = inspect_document_rules("oap", p_suket + "\n\n" + p_akta_diff, 2, self.quality_ok, page_texts=[p_suket, p_akta_diff])
        self.assertTrue(any(f["severity"] == "WARN" and f["tms_id"] == "8g" for f in f_diff), f_diff)

    def test_audit_regressions_tujuan_lampiran_truncation_disabilitas_and_abbreviated_agencies(self):
        import re
        from inspector import extract_surat_pernyataan_points

        base_p2 = "\n".join([
            "SURAT PERNYATAAN",
            "Dengan ini saya menyatakan bahwa:",
            "1. Warga Negara Indonesia yang bertakwa kepada Tuhan Yang Maha Esa;",
            "2. Tidak pernah dipidana dengan pidana penjara;",
            "3. Tidak pernah diberhentikan dengan hormat tidak atas permintaan sendiri;",
            "4. Tidak berkedudukan sebagai calon PNS;",
            "5. Tidak menjadi pengurus partai politik;",
            "6. Bersedia ditempatkan di seluruh wilayah NKRI;",
            "7. Tidak terlibat organisasi terlarang;",
            "8. Tidak mengonsumsi narkotika;",
            "9. Tidak akan mengajukan pindah;",
            "10. Memenuhi seluruh persyaratan;",
            "11. Semua keterangan dan dokumen benar.",
        ])

        # C3a: Valid wrapped body "di lingkungan Kantor Wilayah\nKementerian Hukum Jawa Barat" MUST be MS (NOT TMS 2g!)
        wrapped_valid = (
            "SURAT LAMARAN\nYth. Menteri Hukum Republik Indonesia\ndi Jakarta\n"
            "mengajukan lamaran CPNS di lingkungan Kantor Wilayah\nKementerian Hukum Jawa Barat Tahun Anggaran 2026.\n"
            + base_p2
        )
        f_wrap = inspect_document_rules("surat_lamaran", wrapped_valid, 2, self.quality_ok)
        self.assertFalse(any(f["tms_id"] == "2g" for f in f_wrap), f_wrap)

        # C3b: Valid letter with "pada instansi yang Bapak/Ibu pimpin" MUST be MS (NOT TMS 2g!)
        prose_valid = (
            "SURAT LAMARAN\nYth. Menteri Hukum Republik Indonesia\ndi Jakarta\n"
            "mengajukan lamaran pada instansi yang Bapak/Ibu pimpin.\n"
            + base_p2
        )
        f_prose = inspect_document_rules("surat_lamaran", prose_valid, 2, self.quality_ok)
        self.assertFalse(any(f["tms_id"] == "2g" for f in f_prose), f_prose)

        # I9a: Abbreviated wrong agencies (BKN, BPK, Pemkab, KPK, Jaksa Agung, Kapolri) MUST be TMS 2g!
        for hdr in (
            "Yth. Kepala BKN RI\ndi Jakarta\n",
            "Yth. Ketua BPK RI\ndi Jakarta\n",
            "Yth. Bupati / Pemkab Sleman\ndi Sleman\n",
            "Yth. Ketua KPK RI\ndi Jakarta\n",
            "Yth. Jaksa Agung RI\ndi Jakarta\n",
            "Yth. Kapolri\ndi Jakarta\n",
        ):
            f_abbr = inspect_document_rules("surat_lamaran", "SURAT LAMARAN\n" + hdr + base_p2, 2, self.quality_ok)
            self.assertTrue(any(f["severity"] == "TMS" and f["tms_id"] == "2g" for f in f_abbr), (hdr, f_abbr))

        # I5: Page-1 lampiran "2. Scan asli Surat Pernyataan 11 poin bermeterai" + "3. Scan asli Ijazah S-1" MUST NOT steal Page-2 points!
        p1_lamp = (
            "SURAT LAMARAN DAN SURAT PERNYATAAN\n"
            "Yth. Menteri Hukum Republik Indonesia\ndi Jakarta\n"
            "Sebagai bahan pertimbangan, terlampir:\n"
            "1. Scan asli e-KTP berwarna.\n"
            "2. Scan asli Surat Pernyataan 11 poin bermeterai.\n"
            "3. Scan asli Ijazah S-1.\n"
            "4. Scan asli Transkrip Nilai.\n"
            "5. Sertifikat Akreditasi BAN-PT.\n"
        )
        pts_lamp = extract_surat_pernyataan_points([p1_lamp, base_p2], p1_lamp + "\n\n" + base_p2)
        self.assertEqual(pts_lamp["present_numbers"], list(range(1, 12)))
        self.assertTrue(all(pt["page"] == 1 for pt in pts_lamp["points"]), pts_lamp["points"])
        f_lamp = inspect_document_rules("surat_lamaran", p1_lamp + "\n\n" + base_p2, 2, self.quality_ok, page_texts=[p1_lamp, base_p2])
        self.assertFalse(any(f["tms_id"] in ("2e", "2g") for f in f_lamp), f_lamp)

        # I9b: Deleting points 7..11 (leaving 1..6) OR deleting 3..6 (leaving 1,2,7..11) MUST WARN 2e (never MS!)
        p2_only_6 = "\n".join(base_p2.splitlines()[:8])
        f_6 = inspect_document_rules("surat_lamaran", p1_lamp + "\n\n" + p2_only_6, 2, self.quality_ok, page_texts=[p1_lamp, p2_only_6])
        self.assertTrue(any(f["severity"] == "WARN" and f["tms_id"] == "2e" for f in f_6), f_6)

        p2_gap_3_6 = "\n".join(
            ln for ln in base_p2.splitlines()
            if not re.match(r"^[3456]\.\s", ln)
        )
        f_gap = inspect_document_rules("surat_lamaran", p1_lamp + "\n\n" + p2_gap_3_6, 2, self.quality_ok, page_texts=[p1_lamp, p2_gap_3_6])
        self.assertTrue(any(f["severity"] == "WARN" and f["tms_id"] == "2e" for f in f_gap), f_gap)

        # I7: Negated independence phrasing in Disabilitas ("tidak memerlukan bantuan", "tidak menggunakan alat bantu/kursi roda") MUST be MS (NOT WARN 6f!)
        dis_neg = (
            "RSUD DR. HASAN SADIKIN\nSURAT KETERANGAN DOKTER\n"
            "Menerangkan pelamar penyandang disabilitas fisik sesuai UU No. 8 Tahun 2016, "
            "tidak memerlukan bantuan orang lain dan tidak menggunakan alat bantu khusus maupun kursi roda dalam bekerja."
        )
        f_dis = inspect_document_rules("disabilitas", dis_neg, 1, self.quality_ok)
        self.assertFalse(any(f["tms_id"] in ("6e", "6f") for f in f_dis), f_dis)
        self.assertTrue(any(f["severity"] == "MS" and "Mandiri" in f["title"] for f in f_dis), f_dis)


class TestGrayscaleBottomStamp(unittest.TestCase):
    def _make_bw_slta_page(self, stamp_kind: str = "none") -> np.ndarray:
        """Synthesize a pure B&W SLTA Daftar Nilai page with table grid, text, signature, and optional gray stamp."""
        h, w = 2339, 1654
        img = np.full((h, w, 3), 250, dtype=np.uint8)
        # Table borders (horizontal & vertical gridlines reaching into lower half)
        cv2.rectangle(img, (180, 420), (1460, 1780), (35, 35, 35), 3)
        for row_y in range(520, 1780, 85):
            cv2.line(img, (180, row_y), (1460, row_y), (45, 45, 45), 2)
        cv2.line(img, (300, 420), (300, 1780), (45, 45, 45), 2)
        cv2.line(img, (1240, 420), (1240, 1780), (45, 45, 45), 2)

        for x, y, txt, scale, thick in [
            (540, 150, "DAFTAR NILAI", 1.3, 3),
            (360, 210, "SEKOLAH MENENGAH ATAS", 1.1, 2),
            (200, 320, "Nama : DANIA ALDAYANTI", 0.85, 2),
            (200, 370, "Tempat dan Tanggal Lahir : Metro, 23 Desember 2004", 0.82, 2),
            (940, 1890, "Way Kanan, 15 Mei 2023", 0.72, 2),
            (940, 1940, "Kepala Sekolah,", 0.72, 2),
            (940, 2145, "KHAMDANI, S.Pd", 0.78, 2),
            (940, 2190, "NIP. 19781105 200912 1004", 0.65, 2),
        ]:
            cv2.putText(img, txt, (x, y), cv2.FONT_HERSHEY_SIMPLEX, scale, (28, 28, 28), thick, cv2.LINE_AA)

        # Handwritten-like black signature strokes under Kepala Sekolah (no circular stamp!)
        sig_pts = np.array(
            [[960, 2060], [1005, 1970], [1035, 2090], [1070, 2015], [1125, 2045], [1185, 2030], [1020, 2115]],
            dtype=np.int32,
        )
        cv2.polylines(img, [sig_pts], False, (25, 25, 25), 5, cv2.LINE_AA)
        cv2.line(img, (935, 2158), (1310, 2158), (30, 30, 30), 2)

        if stamp_kind == "circle":
            # Classic Indonesian circular school stamp in B&W photocopy gray
            cv2.circle(img, (930, 2035), 115, (65, 65, 65), 5, cv2.LINE_AA)
            cv2.circle(img, (930, 2035), 82, (75, 75, 75), 3, cv2.LINE_AA)
            cv2.putText(img, "SMA NEGERI", (860, 2030), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (70, 70, 70), 2)
            cv2.putText(img, "LAMPUNG", (875, 2062), cv2.FONT_HERSHEY_SIMPLEX, 0.50, (70, 70, 70), 2)
        elif stamp_kind == "faded_circle":
            # Faded / partially broken B&W photocopy stamp overlapping signature
            cv2.ellipse(img, (990, 2035), (112, 112), 0, 15, 325, (115, 115, 115), 4, cv2.LINE_AA)
            cv2.ellipse(img, (990, 2035), (78, 78), 0, 0, 360, (125, 125, 125), 2, cv2.LINE_AA)
            cv2.putText(img, "SEKOLAH", (935, 2045), cv2.FONT_HERSHEY_SIMPLEX, 0.52, (115, 115, 115), 2)
        elif stamp_kind == "oval":
            # Oval B&W school stamp
            cv2.ellipse(img, (920, 2035), (155, 92), 0, 0, 360, (68, 68, 68), 5, cv2.LINE_AA)
            cv2.ellipse(img, (920, 2035), (122, 66), 0, 0, 360, (78, 78, 78), 3, cv2.LINE_AA)
            cv2.putText(img, "SMK SWASTA", (838, 2042), cv2.FONT_HERSHEY_SIMPLEX, 0.58, (72, 72, 72), 2)

        return img

    def test_detect_grayscale_bottom_stamp_distinguishes_unstamped_vs_bw_photocopy_stamps(self):
        from inspector import detect_grayscale_bottom_stamp

        unstamped_gray = cv2.cvtColor(self._make_bw_slta_page("none"), cv2.COLOR_BGR2GRAY)
        self.assertFalse(detect_grayscale_bottom_stamp(unstamped_gray))

        circle_gray = cv2.cvtColor(self._make_bw_slta_page("circle"), cv2.COLOR_BGR2GRAY)
        self.assertTrue(detect_grayscale_bottom_stamp(circle_gray))

        faded_gray = cv2.cvtColor(self._make_bw_slta_page("faded_circle"), cv2.COLOR_BGR2GRAY)
        self.assertTrue(detect_grayscale_bottom_stamp(faded_gray))

        oval_gray = cv2.cvtColor(self._make_bw_slta_page("oval"), cv2.COLOR_BGR2GRAY)
        self.assertTrue(detect_grayscale_bottom_stamp(oval_gray))

    def test_analyze_bytes_exposes_grayscale_bottom_stamp_on_bw_slta_pdfs(self):
        def to_pdf(bgr: np.ndarray) -> bytes:
            ok, buf = cv2.imencode(".jpg", bgr, [int(cv2.IMWRITE_JPEG_QUALITY), 85])
            assert ok
            doc = pymupdf.open()
            p = doc.new_page(width=595, height=842)
            p.insert_image(p.rect, stream=buf.tobytes())
            data = doc.tobytes()
            doc.close()
            return data

        res_unstamped = analyze_bytes(to_pdf(self._make_bw_slta_page("none")), "bw_unstamped.pdf", "transkrip_slta", "Umum")
        self.assertTrue(res_unstamped["ok"])
        self.assertFalse(res_unstamped["checks"]["bottom_stamp"])
        self.assertIs(res_unstamped["checks"]["grayscale_bottom_stamp"], False)
        self.assertIs(res_unstamped["quality"]["any_grayscale_bottom_stamp"], False)

        res_stamped = analyze_bytes(to_pdf(self._make_bw_slta_page("circle")), "bw_stamped.pdf", "transkrip_slta", "Umum")
        self.assertTrue(res_stamped["ok"])
        self.assertFalse(res_stamped["checks"]["bottom_stamp"])
        self.assertIs(res_stamped["checks"]["grayscale_bottom_stamp"], True)
        self.assertIs(res_stamped["quality"]["any_grayscale_bottom_stamp"], True)

    def test_sideways_90_and_270_scan_auto_recovers_identity_and_backprojects_boxes(self):
        from inspector import _backproject_boxes_from_rot90, _enhance_low_contrast_bgr

        # Verify exact inverse coordinate back-projection for both 90° CCW and 90° CW
        orig_h, orig_w = 1000, 600
        # Forward ROTATE_90_COUNTERCLOCKWISE: (x, y) -> (rx=y, ry=W-1-x)
        bx_ccw = _backproject_boxes_from_rot90(
            [([[120.0, 599.0 - 80.0], [160.0, 599.0 - 80.0], [160.0, 599.0 - 200.0], [120.0, 599.0 - 200.0]], "NIK", 0.99)],
            orig_h,
            orig_w,
            cv2.ROTATE_90_COUNTERCLOCKWISE,
        )
        self.assertAlmostEqual(bx_ccw[0][0][0][0], 80.0, places=2)
        self.assertAlmostEqual(bx_ccw[0][0][0][1], 120.0, places=2)

        # Forward ROTATE_90_CLOCKWISE: (x, y) -> (rx=H-1-y, ry=x)
        bx_cw = _backproject_boxes_from_rot90(
            [([[999.0 - 120.0, 80.0], [999.0 - 160.0, 80.0], [999.0 - 160.0, 200.0], [999.0 - 120.0, 200.0]], "NIK", 0.99)],
            orig_h,
            orig_w,
            cv2.ROTATE_90_CLOCKWISE,
        )
        self.assertAlmostEqual(bx_cw[0][0][0][0], 80.0, places=2)
        self.assertAlmostEqual(bx_cw[0][0][0][1], 120.0, places=2)

        # Low-contrast CLAHE enhancement preserves shape & boosts dynamic range
        faint = np.full((200, 400, 3), 230, dtype=np.uint8)
        cv2.putText(faint, "IPK 3.65", (30, 120), cv2.FONT_HERSHEY_SIMPLEX, 1.2, (205, 205, 205), 3)
        enh = _enhance_low_contrast_bgr(faint)
        self.assertEqual(enh.shape, faint.shape)
        self.assertGreater(float(enh.std()), float(faint.std()))

        # End-to-end 90°-rotated PDF recovers Nama & IPK via Tier-2 auto-rotation
        page = np.full((1754, 1240, 3), 248, dtype=np.uint8)
        lines = [
            "TRANSKRIP NILAI AKADEMIK",
            "Nama : SITI RAHMAWATI",
            "Tempat/Tgl Lahir : BANDUNG, 12 MARET 1999",
            "IPK : 3.78",
        ]
        for idx, ln in enumerate(lines):
            cv2.putText(page, ln, (80, 140 + idx * 70), cv2.FONT_HERSHEY_SIMPLEX, 0.85, (25, 25, 25), 2, cv2.LINE_AA)
        rot90 = cv2.rotate(page, cv2.ROTATE_90_CLOCKWISE)
        ok, buf = cv2.imencode(".jpg", rot90, [int(cv2.IMWRITE_JPEG_QUALITY), 88])
        assert ok
        doc = pymupdf.open()
        p = doc.new_page(width=rot90.shape[1] * 72.0 / 150.0, height=rot90.shape[0] * 72.0 / 150.0)
        p.insert_image(p.rect, stream=buf.tobytes())
        pdf_bytes = doc.tobytes()
        doc.close()

        res = analyze_bytes(pdf_bytes, "rot90.pdf", "transkrip", "Umum")
        self.assertTrue(res["ok"])
        self.assertEqual(res["ocr_tier"], "verified_v5")
        self.assertIn("SITI RAHMAWATI", res["identity"]["nama"].upper())
        self.assertEqual(res["ipk_found"], 3.78)

    def test_selective_tier2_skips_clean_grade_continuation_and_akreditasi_pages(self):
        from inspector import _select_precision_recheck_pages

        pages_info = [
            {"needs_ocr": True, "ocr_score": 0.96, "ocr_boxes": 35},
            {"needs_ocr": True, "ocr_score": 0.97, "ocr_boxes": 40},
            {"needs_ocr": True, "ocr_score": 0.98, "ocr_boxes": 6},
        ]
        page_texts = [
            "TRANSKRIP NILAI AKADEMIK\nNama : BUDI SANTOSO\nIPK : 3.65\nMata Kuliah 1 3 SKS A",
            "LANJUTAN TRANSKRIP NILAI\nMata Kuliah 20 3 SKS A\nMata Kuliah 21 3 SKS A",
            "SERTIFIKAT AKREDITASI BAN-PT\nTerakreditasi Peringkat UNGGUL",
        ]
        selected = _select_precision_recheck_pages(
            detected_type="transkrip",
            pages_info=pages_info,
            page_texts=page_texts,
            had_scanned_pages=True,
            mean_score=0.97,
            min_boxes=6,
            findings=[],
            identity={"nik": "", "nama": "BUDI SANTOSO", "tempat_lahir": "JAKARTA", "tgl_lahir": "1998-05-15"},
            cross_check={"has_mismatch": True, "fields": {}, "findings": []},
        )
        # Only page 0 (transkrip header/identity) needs Tier-2; clean page 1 & akreditasi page 2 are skipped!
        self.assertEqual(selected, [0])

    def test_extract_nama_bilingual_parenthetical_labels(self):
        from inspector import extract_identity

        for text, expected in [
            ("TRANSKRIP AKADEMIK\nNama (Name) : Ivandika Khrisna\n", "Ivandika Khrisna"),
            ("TRANSKRIP AKADEMIK\nNama Lengkap (Full Name) : Budi Santoso\n", "Budi Santoso"),
            ("TRANSKRIP AKADEMIK\nNama / Name : Siti Aminah\n", "Siti Aminah"),
            ("TRANSKRIP AKADEMIK\nNama Mahasiswa (Student Name) : Andi Wijaya\n", "Andi Wijaya"),
        ]:
            ident = extract_identity("transkrip", text)
            self.assertEqual(ident["nama"], expected, f"Failed for {text!r}: got {ident!r}")


if __name__ == "__main__":
    unittest.main()
