"""Unit & end-to-end tests for S-1 Formasi Umum Transkrip + Akreditasi validation."""

import time
import unittest
from concurrent.futures import ThreadPoolExecutor

import cv2
import numpy as np
import pymupdf

from inspector import analyze_bytes
from s1_transkrip import (
    analyze_accreditation,
    classify_transkrip_pages,
    detect_inline_accreditation,
    detect_inline_accreditation_strength,
    detect_non_s1_jenjang,
    detect_ptln_indication,
    evaluate_s1_transkrip_document,
    extract_graduation_date_from_transkrip,
    extract_ipk_enhanced,
    extract_prodi_from_ocr_entries,
    extract_prodi_from_transkrip,
    extract_prodi_from_transkrip_with_kind,
    locate_prodi_in_ocr_entries,
    _adj_line_is_other_prodi_row,
    prodi_matches,
    pt_matches,
)


def _make_digital_pdf(pages_spec: list[dict]) -> bytes:
    """Create a multi-page digital PDF with embedded text and optional visual features."""
    doc = pymupdf.open()
    for spec in pages_spec:
        page = doc.new_page(width=595, height=842)
        y = 70
        for line in spec.get("lines", []):
            page.insert_text((50, y), line, fontsize=11)
            y += 18
        if spec.get("color_stamp"):
            # Purple circular stamp in lower half
            page.draw_circle((430, 680), 42, color=(0.55, 0.15, 0.65), width=2.5)
            page.draw_circle((430, 680), 30, color=(0.55, 0.15, 0.65), width=1.5)
            page.insert_text((408, 684), "DEKAN", fontsize=9, color=(0.55, 0.15, 0.65))
        if spec.get("color_header_only"):
            # Colored logo ONLY in top header (no bottom stamp!)
            page.draw_rect(pymupdf.Rect(50, 35, 115, 85), color=(0.1, 0.3, 0.8), fill=(0.2, 0.4, 0.85))
        if spec.get("color_banner"):
            # Colored logo/banner on accreditation page
            page.draw_rect(pymupdf.Rect(60, 60, 140, 120), color=(0.1, 0.3, 0.8), fill=(0.2, 0.4, 0.85))
            page.draw_circle((300, 680), 36, color=(0.85, 0.65, 0.1), width=2.5)
        if spec.get("qr_text"):
            # Draw a crisp synthetic QR-like or real QR image on the page
            qr_img = _make_qr_png(spec["qr_text"])
            page.insert_image(pymupdf.Rect(420, 650, 520, 750), stream=qr_img)
    out = doc.tobytes()
    doc.close()
    return out


def _make_qr_png(payload: str) -> bytes:
    """Generate a real decodable QR code PNG using OpenCV QRCodeEncoder if available, else crisp fallback."""
    if hasattr(cv2, "QRCodeEncoder_create"):
        enc = cv2.QRCodeEncoder_create()
        mat = enc.encode(payload)
        mat = cv2.resize(mat, (220, 220), interpolation=cv2.INTER_NEAREST)
        bgr = cv2.cvtColor(mat, cv2.COLOR_GRAY2BGR)
        ok, buf = cv2.imencode(".png", bgr)
        assert ok
        return buf.tobytes()
    # Fallback plain square (only used if OpenCV build lacks QRCodeEncoder)
    bgr = np.full((220, 220, 3), 255, dtype=np.uint8)
    cv2.rectangle(bgr, (20, 20), (200, 200), (0, 0, 0), 8)
    ok, buf = cv2.imencode(".png", bgr)
    assert ok
    return buf.tobytes()


def _make_scanned_pdf(pages_spec: list[dict]) -> bytes:
    """Create a multi-page scanned (raster image) PDF."""
    doc = pymupdf.open()
    for spec in pages_spec:
        h, w = 2339, 1654
        img = np.full((h, w, 3), 248, dtype=np.uint8)
        for x, y, txt, scale, thick in spec.get("lines", []):
            cv2.putText(img, txt, (x, y), cv2.FONT_HERSHEY_SIMPLEX, scale, (30, 30, 30), thick, cv2.LINE_AA)
        if spec.get("color_stamp"):
            cv2.circle(img, (1180, 1980), 88, (150, 55, 115), 4)
            cv2.circle(img, (1180, 1980), 62, (150, 55, 115), 2)
            cv2.putText(img, "FAKULTAS", (1120, 1985), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (150, 55, 115), 2)
        if spec.get("color_banner"):
            cv2.rectangle(img, (120, 120), (340, 280), (190, 90, 35), -1)
            cv2.circle(img, (830, 1950), 90, (185, 80, 40), 4)
            cv2.circle(img, (830, 1950), 65, (185, 80, 40), 2)
            cv2.putText(img, "BAN-PT", (785, 1955), cv2.FONT_HERSHEY_SIMPLEX, 0.65, (185, 80, 40), 2)
        ok, buf = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), 84])
        assert ok
        page = doc.new_page(width=595, height=842)
        page.insert_image(page.rect, stream=buf.tobytes())
    out = doc.tobytes()
    doc.close()
    return out


class TestS1TranskripHelpers(unittest.TestCase):
    def test_extract_ipk_enhanced_variants(self):
        self.assertEqual(extract_ipk_enhanced("Indeks Prestasi Kumulatif (IPK) : 3,52 / 4,00"), 3.52)
        self.assertEqual(extract_ipk_enhanced("IPK\n: 3.78"), 3.78)
        self.assertEqual(extract_ipk_enhanced("Cumulative Grade Point Average (GPA): 3.41"), 3.41)
        self.assertEqual(extract_ipk_enhanced("IP Kumulatif = 2,68"), 2.68)
        self.assertEqual(extract_ipk_enhanced("Indeks Prestasi Kumulatif (IPK) : 3.5"), 3.5)
        self.assertEqual(extract_ipk_enhanced("IPK (Skala 4.00) : 3.45"), 3.45)
        self.assertEqual(extract_ipk_enhanced("IPK / GPA (4.00) : 3.21"), 3.21)
        self.assertEqual(extract_ipk_enhanced("Indeks Prestasi Kumulatif (Skala 4,00) : 3,67"), 3.67)
        self.assertEqual(extract_ipk_enhanced("Indeks Prestasi : 3.42"), 3.42)
        self.assertEqual(
            extract_ipk_enhanced("Indeks Prestasi Semester : 3.85\nIndeks Prestasi Kumulatif : 3.40"),
            3.40,
        )
        # Bilingual sub-label / two-column OCR split & minor label typos
        self.assertEqual(
            extract_ipk_enhanced("IP Kumulatif\nnulbve GRA\n: 3.49  Tanggal Lulus : 11 Agustus 2023"),
            3.49,
        )
        self.assertEqual(
            extract_ipk_enhanced("IP Kumulatif\nnulbve GRA\n3.49  Tanggal Lulus : 11 Agustus 2023"),
            3.49,
        )
        self.assertEqual(
            extract_ipk_enhanced(": 3.49  Tanggal Lulus : 11 Agustus 2023\nIP Kumulatif\nnulbve GRA"),
            3.49,
        )
        self.assertEqual(
            extract_ipk_enhanced("3.49  Tanggal Lulus : 11 Agustus 2023\nIP Kumulatif\nnulbve GRA"),
            3.49,
        )
        self.assertEqual(
            extract_ipk_enhanced("IP Kumulatif  Predikat : Sangat Memuaskan\n: 3.49  Tanggal Lulus : 11 Agustus 2023"),
            3.49,
        )
        self.assertEqual(extract_ipk_enhanced("IP. Kumulatif : 3.49"), 3.49)
        self.assertEqual(extract_ipk_enhanced("IP Kumulatf : 3.49"), 3.49)
        self.assertEqual(extract_ipk_enhanced("1P Kumulatif : 3.49"), 3.49)
        self.assertEqual(extract_ipk_enhanced("IP Kumulatif : 3 . 49"), 3.49)
        self.assertIsNone(extract_ipk_enhanced("Total SKS : 144\nSkala 4.00"))
        self.assertIsNone(
            extract_ipk_enhanced("32. PK43G406 Sejarah Pendidikan 2 A 4.00 8.00\nIP Kumulatif\nJumlah Mata Kuliah : 60")
        )

    def test_extract_prodi_and_matching(self):
        t1 = """
        TRANSKRIP AKADEMIK
        Nama : BUDI SANTOSO
        Program Studi : Ilmu Hukum  Fakultas : Hukum
        Jenjang : Sarjana (S-1)
        """
        self.assertEqual(extract_prodi_from_transkrip(t1), "Ilmu Hukum")
        self.assertTrue(prodi_matches("Ilmu Hukum", "S-1 Ilmu Hukum"))
        self.assertFalse(prodi_matches("Hukum Ekonomi Syariah", "S-1 Hukum"))

        t2 = """
        TRANSKRIP NILAI
        Program Studi / Study Program : Teknik Informatika / Informatics Engineering
        """
        self.assertEqual(extract_prodi_from_transkrip(t2), "Teknik Informatika")
        self.assertTrue(prodi_matches("Teknik Informatika", "S-1 Teknik Informatika"))

        t3 = """
        TRANSKRIP NILAI
        Program Studi
        :
        Sistem Informasi
        NIM : 20210001
        """
        self.assertEqual(extract_prodi_from_transkrip(t3), "Sistem Informasi")

        # Two-column layout where Program Studi appears mid-line after another field
        t4 = """
        TRANSKRIP AKADEMIK
        Nama : BUDI SANTOSO   Program Studi : Ilmu Hukum
        NIM : 201900123       IPK : 3.55
        """
        self.assertEqual(extract_prodi_from_transkrip(t4), "Ilmu Hukum")

        t5 = """
        TRANSKRIP NILAI
        Fakultas : Teknik | Prodi : Teknik Informatika  Jenjang : S-1
        """
        self.assertEqual(extract_prodi_from_transkrip(t5), "Teknik Informatika")

        # Guard: mid-line forbidden prefixes (Ketua / Akreditasi / Status Program Studi :) must NEVER match
        t_guard = """
        TRANSKRIP AKADEMIK
        Status Akreditasi Program Studi : Unggul
        Ketua Program Studi : Dr. Andi Wijaya, S.H.
        """
        self.assertEqual(extract_prodi_from_transkrip(t_guard), "")

        # Two-column layout where OCR drops the faint colon after PROGRAM STUDI
        t6 = """
        TRANSKRIP AKADEMIK
        NIM 201900123   PROGRAM STUDI HUKUM EKONOMI SYAR'AH (MUAMALAH)
        NOMOR SK BAN-PT 3464/SK/BAN-PT/AKRED/S/XII/2018
        """
        self.assertEqual(extract_prodi_from_transkrip(t6), "HUKUM EKONOMI SYAR'AH (MUAMALAH)")

        # Column-split header where PROGRAM STUDI is followed by NOMOR SK BAN-PT before right-column values
        t7 = """
        TRANSKRIP AKADEMIK
        PROGRAM PENDIDIKAN
        FAKULTAS
        PROGRAM STUDI
        NOMOR SK BAN-PT
        SARJANA
        SYARIAH
        HUKUM EKONOMI SYARI'AH (MU'AMALAH)
        3464/SK/BAN-PT/AKRED/S/XII/2018
        """
        self.assertEqual(extract_prodi_from_transkrip(t7), "HUKUM EKONOMI SYARI'AH (MU'AMALAH)")

        # Course row after grade table header must NEVER trigger Syariah prodi fallback
        t8 = """
        TRANSKRIP AKADEMIK
        Nama : BUDI SANTOSO
        NO KODE MATA KULIAH SKS NILAI
        12. Hukum Ekonomi Syariah 2 A
        """
        self.assertEqual(extract_prodi_from_transkrip(t8), "")

        # UNEJ-style header with BOTH JURUSAN and PROGRAM STUDI: PROGRAM STUDI must win!
        t9 = """
        TRANSKRIP
        JURUSAN : ILMU KOMPUTER   NIM : 212410102050
        PROGRAM STUDI : TEKNOLOGI INFORMASI   TAHUN MASUK : 2021
        NAMA : Secilia Karunia Karen   TANGGAL LULUS : 17 JULI 2025
        """
        self.assertEqual(extract_prodi_from_transkrip(t9), "TEKNOLOGI INFORMASI")
        self.assertEqual(extract_prodi_from_transkrip_with_kind(t9), ("TEKNOLOGI INFORMASI", "primary"))

        # Corrupted/dropped value on JURUSAN followed by right-column metadata MUST return "" (never 'TAHUN MASUK : 2021')!
        t10 = """
        TRANSKRIP
        JURUSAN :
        TAHUN MASUK : 2021
        TANGGAL LULUS : 17 JULI 2025
        """
        self.assertEqual(extract_prodi_from_transkrip(t10), "")

        t11 = """
        TRANSKRIP
        JURUSAN NIM : 212410102050
        TAHUN MASUK : 2021
        NOMOR IJASAH : 001025592012025100074
        """
        self.assertEqual(extract_prodi_from_transkrip(t11), "")

        # Unknown metadata key:value leak must be rejected
        t12 = """
        TRANSKRIP
        PROGRAM STUDI :
        PERIODE MASUK : 2021
        """
        self.assertEqual(extract_prodi_from_transkrip(t12), "")

        # OCR-noisy primary labels
        t13 = """
        TRANSKRIP NILAI
        PR0GRAM STUD1 : Sistem Informasi   TAHUN MASUK : 2020
        """
        self.assertEqual(extract_prodi_from_transkrip(t13), "Sistem Informasi")
        t14 = """
        TRANSKRIP NILAI
        PROG. STUDI : Teknik Elektro   NOMOR SERI IJASAH : 2025123456
        """
        self.assertEqual(extract_prodi_from_transkrip(t14), "Teknik Elektro")

        # JURUSAN-only transcript still works as secondary fallback
        t15 = """
        TRANSKRIP AKADEMIK
        JURUSAN : ILMU HUKUM
        NIM : 201900123
        """
        self.assertEqual(extract_prodi_from_transkrip_with_kind(t15), ("ILMU HUKUM", "secondary"))

        # Audit edge cases: trailing ': 2021' salvaged, 'PRODI/JURUSAN' accepted, 'Nama :' bleed stripped
        self.assertEqual(
            extract_prodi_from_transkrip("TRANSKRIP\nPROGRAM STUDI : TEKNOLOGI INFORMASI : 2021"),
            "TEKNOLOGI INFORMASI",
        )
        self.assertEqual(
            extract_prodi_from_transkrip("TRANSKRIP\nPROGRAM STUDI / JURUSAN : Ilmu Hukum  Nama : Budi"),
            "Ilmu Hukum",
        )

    def test_locate_prodi_in_ocr_entries_two_column(self):
        def _box(x0, y0, x1, y1):
            return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]

        # Exact UNEJ 2-column layout with separate OCR boxes on 1000x1400 page
        entries = [
            (_box(200, 100, 800, 125), "UNIVERSITAS JEMBER", 0.99),
            (_box(420, 140, 580, 165), "TRANSKRIP", 0.99),
            (_box(90, 200, 210, 222), "JURUSAN", 0.99),
            (_box(240, 200, 250, 222), ":", 0.99),
            (_box(260, 200, 440, 222), "ILMU KOMPUTER", 0.99),
            (_box(540, 200, 600, 222), "NIM", 0.99),
            (_box(700, 200, 850, 222), ": 212410102050", 0.99),
            (_box(90, 232, 230, 254), "PROGRAM STUDI", 0.99),
            (_box(240, 232, 250, 254), ":", 0.99),
            (_box(260, 232, 470, 254), "TEKNOLOGI INFORMASI", 0.99),
            (_box(540, 232, 690, 254), "TAHUN MASUK", 0.99),
            (_box(700, 232, 760, 254), ": 2021", 0.99),
            (_box(90, 264, 180, 286), "NAMA", 0.99),
            (_box(260, 264, 460, 286), "Secilia Karunia Karen", 0.99),
            (_box(540, 264, 690, 286), "TANGGAL LULUS", 0.99),
            (_box(700, 264, 850, 286), ": 17 JULI 2025", 0.99),
        ]
        res = locate_prodi_in_ocr_entries(entries)
        self.assertIsNotNone(res)
        self.assertEqual(res["value"], "TEKNOLOGI INFORMASI")
        self.assertEqual(res["kind"], "primary")
        self.assertLess(res["bbox"][2], 500.0)
        self.assertEqual(extract_prodi_from_ocr_entries(entries), "TEKNOLOGI INFORMASI")

        # Dropped left-column value next to right-column 'TAHUN MASUK : 2021' must return None (never bleed!)
        dropped_entries = [
            (_box(90, 200, 210, 222), "JURUSAN", 0.99),
            (_box(240, 200, 250, 222), ":", 0.99),
            (_box(540, 200, 690, 222), "TAHUN MASUK", 0.99),
            (_box(700, 200, 760, 222), ": 2021", 0.99),
            (_box(90, 232, 180, 254), "NAMA", 0.99),
            (_box(260, 232, 460, 254), "Secilia Karunia Karen", 0.99),
            (_box(540, 232, 690, 254), "TANGGAL LULUS", 0.99),
            (_box(700, 232, 850, 254), ": 17 JULI 2025", 0.99),
        ]
        self.assertIsNone(locate_prodi_in_ocr_entries(dropped_entries))

        # Split 2-item label ('PROGRAM' + 'STUDI') + stacked/drifted value in same column
        split_entries = [
            (_box(90, 200, 175, 222), "PROGRAM", 0.99),
            (_box(182, 200, 235, 222), "STUDI", 0.99),
            (_box(540, 200, 690, 222), "TAHUN MASUK", 0.99),
            (_box(700, 200, 760, 222), ": 2021", 0.99),
            (_box(250, 230, 465, 252), "TEKNOLOGI INFORMASI", 0.99),
            (_box(540, 230, 690, 252), "TANGGAL LULUS", 0.99),
            (_box(700, 230, 850, 252), ": 17 JULI 2025", 0.99),
        ]
        res_split = locate_prodi_in_ocr_entries(split_entries)
        self.assertIsNotNone(res_split)
        self.assertEqual(res_split["value"], "TEKNOLOGI INFORMASI")
        self.assertEqual(res_split["kind"], "primary")

        # Forbidden prefix ('Ketua Program Studi :') must be ignored
        forbidden_entries = [
            (_box(90, 200, 160, 222), "Ketua", 0.99),
            (_box(166, 200, 305, 222), "Program Studi", 0.99),
            (_box(315, 200, 480, 222), ": Dr. Andi Wijaya", 0.99),
            (_box(90, 232, 230, 254), "PROGRAM STUDI", 0.99),
            (_box(240, 232, 420, 254), ": ILMU HUKUM", 0.99),
        ]
        res_forb = locate_prodi_in_ocr_entries(forbidden_entries)
        self.assertIsNotNone(res_forb)
        self.assertEqual(res_forb["value"], "ILMU HUKUM")

        # evaluate_s1_transkrip_document prefers 2D ocr_entries even when flat text got scrambled
        pages_info = [{"bgr": None, "quality": {"is_color": True, "color_ratio": 0.1, "is_blurry": False, "blur_score": 250.0}, "ocr_entries": entries}]
        _, chk, _ = evaluate_s1_transkrip_document(
            full_text="TRANSKRIP\nJURUSAN :\nTAHUN MASUK : 2021\nIPK : 3.82",
            page_texts=["TRANSKRIP\nJURUSAN :\nTAHUN MASUK : 2021\nIPK : 3.82"],
            pages_info=pages_info,
            page_count=1,
            quality_summary={"any_color": True, "all_color": True},
            formasi="Umum",
            reference={"prodi": "S-1 TEKNOLOGI INFORMASI", "ipk": "3.82"},
            pdf_sig_info=None,
            detect_title_fn=lambda *_: (True, "Transkrip Nilai"),
            detect_qr_fn=None,
            skl_re=__import__("re").compile(r"skl"),
            legalisir_re=__import__("re").compile(r"legalisir"),
        )
        self.assertEqual(chk["prodi_found"], "TEKNOLOGI INFORMASI")
        self.assertTrue(chk["prodi_matches_ref"])

    def test_extract_graduation_date_from_transkrip(self):
        text = """
        TRANSKRIP AKADEMIK
        Nama : BUDI SANTOSO
        Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999
        Tanggal Lulus : 24 Juli 2024
        """
        self.assertEqual(extract_graduation_date_from_transkrip(text), "2024-07-24")

        text_yud = "Yudisium : 15-08-2023\nIPK : 3.40"
        self.assertEqual(extract_graduation_date_from_transkrip(text_yud), "2023-08-15")

        # Regression: must NEVER grab applicant DOB from adjacent or same-line 2-column OCR
        text_adj_dob = (
            "Tanggal Lulus\n"
            "Tempat/Tanggal Lahir : Padang, 14 Agustus 2004\n"
        )
        self.assertEqual(extract_graduation_date_from_transkrip(text_adj_dob), "")

        text_same_line_dob = (
            "Tanggal Lulus :  Tanggal Lahir : 14 Agustus 2004\n"
            "Yudisium : 29 Juli 2026\n"
        )
        self.assertEqual(extract_graduation_date_from_transkrip(text_same_line_dob), "2026-07-29")

        text_scrambled_dob = (
            "Tanggal Lulus : 14 Agustus 2004\n"
            "IPK : 3.70\n"
        )
        self.assertEqual(
            extract_graduation_date_from_transkrip(text_scrambled_dob, birth_dates={"2004-08-14"}),
            "",
        )

    def test_classify_transkrip_vs_akreditasi_pages(self):
        p0 = "TRANSKRIP AKADEMIK\nTerakreditasi B\nNama: BUDI\nMata Kuliah SKS Nilai\nIPK : 3.55"
        p1 = (
            "BADAN AKREDITASI NASIONAL PERGURUAN TINGGI\n"
            "SERTIFIKAT AKREDITASI\n"
            "Berdasarkan Keputusan BAN-PT No. 1050/SK/BAN-PT/Akred/PT/XII/2021\n"
            "Akreditasi Unggul\n"
            "berlaku sejak tanggal 21 - Desember - 2021 sampai dengan 25 - Desember - 2026"
        )
        p2 = (
            "BADAN AKREDITASI NASIONAL PERGURUAN TINGGI\n"
            "SERTIFIKAT AKREDITASI\n"
            "Keputusan BAN-PT No. 2345/SK/BAN-PT/Akred/S/VI/2020\n"
            "Program Studi Ilmu Hukum pada Program Sarjana\n"
            "berlaku sejak tanggal 15 Juni 2020 sampai dengan 15 Juni 2025"
        )
        cls = classify_transkrip_pages([p0, p1, p2])
        self.assertEqual(cls["transkrip_pages"], [0])
        self.assertEqual(cls["akreditasi_pages"], [1, 2])

    def test_analyze_accreditation_pt_and_prodi_valid(self):
        p_pt = (
            "BADAN AKREDITASI NASIONAL PERGURUAN TINGGI\n"
            "SERTIFIKAT AKREDITASI\n"
            "Berdasarkan Keputusan BAN-PT No. 1050/SK/BAN-PT/Akred/PT/XII/2021 menyatakan bahwa\n"
            "Universitas Nusantara memenuhi syarat peringkat Akreditasi Baik Sekali\n"
            "Sertifikat akreditasi perguruan tinggi ini berlaku sejak tanggal 21 - Desember - 2021 sampai dengan 25 - Desember - 2026"
        )
        p_prodi = (
            "BADAN AKREDITASI NASIONAL PERGURUAN TINGGI\n"
            "SERTIFIKAT AKREDITASI\n"
            "Berdasarkan Keputusan BAN-PT No. 2345/SK/BAN-PT/Akred/S/VI/2020 menyatakan bahwa\n"
            "Program Studi Ilmu Hukum pada Program Sarjana Universitas Nusantara\n"
            "memenuhi syarat peringkat Akreditasi B\n"
            "berlaku sejak tanggal 15 Juni 2020 sampai dengan 15 Juni 2025"
        )
        res = analyze_accreditation([p_pt, p_prodi], f"{p_pt}\n{p_prodi}", 3, tgl_lulus="2024-07-24", tahun_lulus="2024")
        self.assertTrue(res["has_akred_doc"])
        self.assertTrue(res["has_pt"])
        self.assertTrue(res["has_prodi"])
        self.assertTrue(res["source_ok"])
        self.assertEqual(res["validity_status"], "valid")

    def test_analyze_accreditation_jeda_akreditasi_tolerance(self):
        # Old SK ended 2022-05-01, new SK started 2022-11-15, applicant graduated 2022-08-20 (inside jeda!)
        bianglala = (
            "BAN-PT BIANGLALA service.banpt.or.id/bianglala/bianglala.php\n"
            "Akreditasi Perguruan Tinggi: 100/SK/BAN-PT/Akred/PT/V/2017 berlaku 01-05-2017 sampai dengan 01-05-2022\n"
            "Akreditasi Perguruan Tinggi: 900/SK/BAN-PT/Ak.Ppj/PT/XI/2022 berlaku 15-11-2022 sampai dengan 15-11-2027\n"
            "Program Studi Ilmu Hukum: 200/SK/BAN-PT/Akred/S/I/2020 berlaku 10-01-2020 sampai dengan 10-01-2025\n"
        )
        res = analyze_accreditation([bianglala], bianglala, 2, tgl_lulus="2022-08-20", tahun_lulus="2022")
        self.assertTrue(res["has_pt"])
        self.assertTrue(res["has_prodi"])
        self.assertEqual(res["validity_status"], "jeda")

    def test_analyze_accreditation_lam_prodi_only_flags_missing_pt(self):
        lam = (
            "LEMBAGA AKREDITASI MANDIRI INFORMATIKA DAN KOMPUTER (LAM INFOKOM)\n"
            "SERTIFIKAT AKREDITASI\n"
            "Program Studi Teknik Informatika pada Program Sarjana\n"
            "Berlaku sejak tanggal 10 Agustus 2022 sampai dengan 10 Agustus 2027"
        )
        res = analyze_accreditation([lam], lam, 2, tgl_lulus="2024-07-01", tahun_lulus="2024")
        self.assertTrue(res["has_akred_doc"])
        self.assertFalse(res["has_pt"])
        self.assertTrue(res["has_prodi"])
        self.assertTrue(res["source_ok"])

    def test_analyze_accreditation_expired_warns_not_valid(self):
        p_pt = (
            "BAN-PT SERTIFIKAT AKREDITASI\n"
            "1050/SK/BAN-PT/Akred/PT/I/2015 berlaku sejak tanggal 10 Januari 2015 sampai dengan 10 Januari 2020"
        )
        p_prodi = (
            "BAN-PT SERTIFIKAT AKREDITASI\n"
            "2345/SK/BAN-PT/Akred/S/I/2015 Program Studi Ilmu Hukum berlaku sejak tanggal 10 Januari 2015 sampai dengan 10 Januari 2020"
        )
        res = analyze_accreditation([p_pt, p_prodi], f"{p_pt}\n{p_prodi}", 3, tgl_lulus="2024-07-24", tahun_lulus="2024")
        self.assertEqual(res["validity_status"], "expired_or_mismatch")

    def test_analyze_accreditation_bianglala_tabular_sk_year(self):
        bianglala_table = (
            "BAN-PT BIANGLALA service.banpt.or.id/bianglala/bianglala.php\n"
            "Perguruan Tinggi | Program Studi | Strata | No. SK | Tahun SK | Peringkat | Tanggal Kedaluwarsa\n"
            "Universitas Nusantara | Ilmu Hukum | S1 | 456/SK/BAN-PT/Akred/S/VIII/2020 | 2020 | A | 2025-08-18\n"
        )
        res = analyze_accreditation([bianglala_table], bianglala_table, 2, tgl_lulus="2020-06-15", tahun_lulus="2020")
        self.assertTrue(res["has_akred_doc"])
        self.assertTrue(res["has_prodi"])
        self.assertTrue(res["source_ok"])
        self.assertEqual(res["validity_status"], "valid")

    def test_detect_ptln_indication(self):
        foreign_only = (
            "OFFICIAL ACADEMIC TRANSCRIPT\n"
            "University of Melbourne\n"
            "Degree: Bachelor of Laws\n"
            "Cumulative Grade Point Average: 3.65\n"
        )
        r1 = detect_ptln_indication(foreign_only)
        self.assertTrue(r1["is_ptln"])
        self.assertFalse(r1["has_penyetaraan"])

        indo_bilingual = (
            "UNIVERSITAS INDONESIA\n"
            "TRANSKRIP AKADEMIK / ACADEMIC TRANSCRIPT\n"
            "Fakultas Hukum / Faculty of Law\n"
            "Program Studi : Ilmu Hukum\n"
            "Indeks Prestasi Kumulatif : 3.65\n"
        )
        r2 = detect_ptln_indication(indo_bilingual)
        self.assertFalse(r2["is_ptln"])


class TestS1TranskripEndToEnd(unittest.TestCase):
    def setUp(self):
        self.ref = {
            "nik": "3273011910990001",
            "nama": "BUDI SANTOSO",
            "tempat_lahir": "BANDUNG",
            "tgl_lahir": "1999-10-19",
            "ipk": "3.52",
            "prodi": "S-1 Ilmu Hukum",
            "tgl_lulus": "2024-07-24",
            "tahun_lulus": "2024",
        }

    def test_clean_3page_digital_s1_transkrip_and_akreditasi_all_ms_and_fast(self):
        pdf_bytes = _make_digital_pdf([
            {
                "lines": [
                    "UNIVERSITAS NUSANTARA BANDUNG",
                    "FAKULTAS HUKUM",
                    "TRANSKRIP AKADEMIK",
                    "Nama : BUDI SANTOSO",
                    "Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999",
                    "Program Studi : Ilmu Hukum",
                    "Tanggal Lulus : 24 Juli 2024",
                    "No Kode Mata Kuliah SKS Nilai Mutu",
                    "1 HK101 Pengantar Ilmu Hukum 4 A 16",
                    "2 HK102 Hukum Tata Negara 4 A 16",
                    "Total SKS : 144",
                    "Indeks Prestasi Kumulatif (IPK) : 3,52",
                    "Dekan Fakultas Hukum",
                ],
                "color_stamp": True,
            },
            {
                "lines": [
                    "BADAN AKREDITASI NASIONAL PERGURUAN TINGGI",
                    "SERTIFIKAT AKREDITASI",
                    "Berdasarkan Keputusan BAN-PT No. 1050/SK/BAN-PT/Akred/PT/XII/2021 menyatakan bahwa",
                    "Universitas Nusantara Bandung memenuhi syarat peringkat Akreditasi Baik Sekali",
                    "Sertifikat akreditasi perguruan tinggi ini berlaku",
                    "sejak tanggal 21 - Desember - 2021 sampai dengan 25 - Desember - 2026.",
                ],
                "color_banner": True,
            },
            {
                "lines": [
                    "BADAN AKREDITASI NASIONAL PERGURUAN TINGGI",
                    "SERTIFIKAT AKREDITASI",
                    "Berdasarkan Keputusan BAN-PT No. 2345/SK/BAN-PT/Akred/S/VI/2020 menyatakan bahwa",
                    "Program Studi Ilmu Hukum pada Program Sarjana Universitas Nusantara Bandung",
                    "memenuhi syarat peringkat Akreditasi B",
                    "berlaku sejak tanggal 15 Juni 2020 sampai dengan 15 Juni 2025.",
                ],
                "color_banner": True,
            },
        ])
        t0 = time.perf_counter()
        res = analyze_bytes(pdf_bytes, "s1_clean.pdf", "transkrip", "Umum", 8, self.ref)
        elapsed_ms = (time.perf_counter() - t0) * 1000

        self.assertTrue(res["ok"])
        self.assertEqual(res["ocr_tier"], "embedded")
        self.assertLess(elapsed_ms, 800.0)
        self.assertEqual(res["ipk_found"], 3.52)
        self.assertFalse(any(f["severity"] in ("TMS", "WARN") for f in res["findings"]), res["findings"])
        checks = res["checks"]
        self.assertTrue(checks["title_ok"])
        self.assertTrue(checks["bottom_stamp"])
        self.assertTrue(checks["transkrip_color"])
        self.assertTrue(checks["ipk_matches_ref"])
        self.assertTrue(checks["prodi_matches_ref"])
        self.assertTrue(checks["akred_present"])
        self.assertTrue(checks["akred_pt_ok"])
        self.assertTrue(checks["akred_prodi_ok"])
        self.assertTrue(checks["akred_source_ok"])
        self.assertEqual(checks["akred_validity"], "valid")
        self.assertFalse(checks["is_ptln"])

    def test_bw_transkrip_with_colored_banpt_cert_still_flagged_tms_3d_and_no_transkrip_stamp(self):
        # CRITICAL RULE TEST: Page 1 is a B&W photocopy Transkrip (no color, no stamp),
        # while Page 2 is a colorful digital BAN-PT certificate with colored logo/circle at bottom.
        # Must STILL flag TMS 3d (Transkrip B&W) and bottom_stamp=False on Transkrip!
        pdf_bytes = _make_scanned_pdf([
            {
                "lines": [
                    (460, 140, "TRANSKRIP AKADEMIK", 1.2, 3),
                    (120, 320, "Nama : BUDI SANTOSO", 0.8, 2),
                    (120, 380, "Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999", 0.8, 2),
                    (120, 440, "Program Studi : Ilmu Hukum", 0.8, 2),
                    (120, 520, "Mata Kuliah : Hukum Pidana SKS 4 Nilai A", 0.72, 2),
                    (120, 620, "Indeks Prestasi Kumulatif : 3.52", 0.8, 2),
                    (1020, 1960, "Dekan Fakultas Hukum", 0.75, 2),
                ],
                "color_stamp": False,
                "color_banner": False,
            },
            {
                "lines": [
                    (220, 160, "BADAN AKREDITASI NASIONAL PERGURUAN TINGGI", 0.9, 2),
                    (420, 260, "SERTIFIKAT AKREDITASI", 1.1, 3),
                    (120, 420, "Keputusan BAN-PT No. 1050/SK/BAN-PT/Akred/PT/XII/2021", 0.72, 2),
                    (120, 500, "Universitas Nusantara Akreditasi Unggul", 0.75, 2),
                    (120, 580, "berlaku sejak tanggal 21 Desember 2021 sampai dengan 25 Desember 2026", 0.65, 2),
                ],
                "color_banner": True,
            },
        ])
        res = analyze_bytes(pdf_bytes, "bw_transkrip_color_akred.pdf", "transkrip", "Umum", 8, self.ref)
        self.assertTrue(res["ok"])
        self.assertFalse(res["checks"]["transkrip_color"])
        self.assertFalse(res["checks"]["bottom_stamp"])
        self.assertTrue(any(f["severity"] == "TMS" and f["tms_id"] == "3d" for f in res["findings"]), res["findings"])
        self.assertTrue(any(f["severity"] == "WARN" and f["tms_id"] == "3i" for f in res["findings"]), res["findings"])

    def test_single_page_transkrip_without_accreditation_flags_warn_for_pts_not_immediate_tms(self):
        pdf_bytes = _make_digital_pdf([
            {
                "lines": [
                    "UNIVERSITAS NUSANTARA",
                    "TRANSKRIP AKADEMIK",
                    "Nama : BUDI SANTOSO",
                    "Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999",
                    "Program Studi : Ilmu Hukum",
                    "Mata Kuliah : Hukum Perdata SKS 4 Nilai A",
                    "Indeks Prestasi Kumulatif (IPK) : 3.52",
                    "Dekan Fakultas Hukum",
                ],
                "color_stamp": True,
            }
        ])
        res = analyze_bytes(pdf_bytes, "no_akred.pdf", "transkrip", "Umum", 8, self.ref)
        self.assertTrue(res["ok"])
        self.assertFalse(res["checks"]["akred_present"])
        self.assertEqual(res["checks"]["pt_status"], "pts")
        self.assertFalse(res["checks"]["akred_ptn_ms"])
        self.assertFalse(res["checks"]["akred_lookup_ms"])
        self.assertTrue(any(f["severity"] == "WARN" and f["tms_id"] == "4a" for f in res["findings"]), res["findings"])
        self.assertFalse(any(f["severity"] == "TMS" and f["tms_id"] == "4a" for f in res["findings"]), res["findings"])
        warn_4a = next(f for f in res["findings"] if f["severity"] == "WARN" and f["tms_id"] == "4a")
        self.assertTrue(any("banpt" in lnk["url"] for lnk in (warn_4a.get("links") or [])), warn_4a)

    def test_ipk_mismatch_and_prodi_mismatch_flag_warns_3k_and_3l(self):
        pdf_bytes = _make_digital_pdf([
            {
                "lines": [
                    "UNIVERSITAS NUSANTARA",
                    "TRANSKRIP AKADEMIK",
                    "Nama : BUDI SANTOSO",
                    "Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999",
                    "Program Studi : Hukum Ekonomi Syariah",
                    "Mata Kuliah : Fiqh Muamalah SKS 4 Nilai A",
                    "Indeks Prestasi Kumulatif (IPK) : 3.15",
                    "Dekan Fakultas Syariah",
                ],
                "color_stamp": True,
            },
            {
                "lines": [
                    "BADAN AKREDITASI NASIONAL PERGURUAN TINGGI",
                    "SERTIFIKAT AKREDITASI",
                    "Keputusan BAN-PT No. 1050/SK/BAN-PT/Akred/PT/XII/2021",
                    "berlaku sejak tanggal 21 Desember 2021 sampai dengan 25 Desember 2026",
                ],
                "color_banner": True,
            },
        ])
        res = analyze_bytes(pdf_bytes, "mismatch.pdf", "transkrip", "Umum", 8, self.ref)
        self.assertEqual(res["ipk_found"], 3.15)
        self.assertFalse(res["checks"]["ipk_matches_ref"])
        self.assertFalse(res["checks"]["prodi_matches_ref"])
        self.assertTrue(any(f["severity"] == "WARN" and f["tms_id"] == "3l" for f in res["findings"]), res["findings"])
        self.assertTrue(any(f["severity"] == "WARN" and f["tms_id"] == "3m" for f in res["findings"]), res["findings"])

    def test_transkrip_with_tte_qr_passes_pengesahan_without_colored_stamp(self):
        pdf_bytes = _make_digital_pdf([
            {
                "lines": [
                    "UNIVERSITAS NEGERI JAKARTA",
                    "TRANSKRIP AKADEMIK",
                    "Nama : BUDI SANTOSO",
                    "Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999",
                    "Program Studi : Ilmu Hukum",
                    "Mata Kuliah : Hukum Pidana SKS 4 Nilai A",
                    "Indeks Prestasi Kumulatif (IPK) : 3.52",
                    "Ditandatangani secara elektronik oleh Dekan Fakultas Hukum (BSrE)",
                ],
                "color_stamp": False,
                "color_header_only": True,  # colored header logo ONLY so bottom_stamp is genuinely False
                "qr_text": "https://verifikasi.unj.ac.id/transkrip/123456",
            },
            {
                "lines": [
                    "BADAN AKREDITASI NASIONAL PERGURUAN TINGGI",
                    "SERTIFIKAT AKREDITASI",
                    "Keputusan BAN-PT No. 1050/SK/BAN-PT/Akred/PT/XII/2021",
                    "berlaku sejak tanggal 21 Desember 2021 sampai dengan 25 Desember 2026",
                ],
                "color_banner": True,
            },
            {
                "lines": [
                    "BADAN AKREDITASI NASIONAL PERGURUAN TINGGI",
                    "SERTIFIKAT AKREDITASI",
                    "Keputusan BAN-PT No. 2345/SK/BAN-PT/Akred/S/VI/2020",
                    "Program Studi Ilmu Hukum pada Program Sarjana",
                    "berlaku sejak tanggal 15 Juni 2020 sampai dengan 15 Juni 2025",
                ],
                "color_banner": True,
            },
        ])
        res = analyze_bytes(pdf_bytes, "tte_transkrip.pdf", "transkrip", "Umum", 8, self.ref)
        self.assertTrue(res["ok"])
        self.assertFalse(res["checks"]["bottom_stamp"])
        self.assertTrue(res["checks"]["transkrip_tte"])
        self.assertFalse(any(f["tms_id"] == "3i" for f in res["findings"]), res["findings"])

    def test_cache_key_isolates_s1_reference_changes(self):
        pdf_bytes = _make_digital_pdf([
            {
                "lines": [
                    "UNIVERSITAS NUSANTARA",
                    "TRANSKRIP AKADEMIK",
                    "Nama : BUDI SANTOSO",
                    "Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999",
                    "Program Studi : Ilmu Hukum",
                    "Mata Kuliah : Hukum Pidana SKS 4 Nilai A",
                    "Indeks Prestasi Kumulatif (IPK) : 3.52",
                    "Dekan Fakultas Hukum",
                ],
                "color_stamp": True,
            },
            {
                "lines": [
                    "BADAN AKREDITASI NASIONAL PERGURUAN TINGGI",
                    "SERTIFIKAT AKREDITASI",
                    "Keputusan BAN-PT No. 1050/SK/BAN-PT/Akred/PT/XII/2021",
                    "berlaku sejak tanggal 21 Desember 2021 sampai dengan 25 Desember 2026",
                ],
                "color_banner": True,
            },
            {
                "lines": [
                    "BADAN AKREDITASI NASIONAL PERGURUAN TINGGI",
                    "SERTIFIKAT AKREDITASI",
                    "Keputusan BAN-PT No. 2345/SK/BAN-PT/Akred/S/VI/2020",
                    "Program Studi Ilmu Hukum pada Program Sarjana",
                    "berlaku sejak tanggal 15 Juni 2020 sampai dengan 15 Juni 2025",
                ],
                "color_banner": True,
            },
        ])
        r1 = analyze_bytes(pdf_bytes, "cache_s1.pdf", "transkrip", "Umum", 8, self.ref)
        self.assertTrue(r1["checks"]["ipk_matches_ref"])
        self.assertEqual(r1["checks"]["akred_validity"], "valid")

        # Same PDF, different reference IPK & graduation year -> MUST NOT return stale cached MS!
        diff_ref = {**self.ref, "ipk": "3.90", "tgl_lulus": "2018-07-01", "tahun_lulus": "2018"}
        r2 = analyze_bytes(pdf_bytes, "cache_s1.pdf", "transkrip", "Umum", 8, diff_ref)
        self.assertFalse(r2["checks"]["ipk_matches_ref"])
        self.assertEqual(r2["checks"]["akred_validity"], "expired_or_mismatch")
        self.assertTrue(any(f["tms_id"] == "3l" for f in r2["findings"]))
        self.assertTrue(any(f["tms_id"] == "4b" for f in r2["findings"]))

    def test_juknis_update_single_accreditation_pt_or_prodi_only_is_ms_for_umum(self):
        # Juknis Bab IV No. 4: Toleransi hanya melampirkan salah satu Akreditasi PT / Prodi (Formasi Umum)
        pdf_prodi_only = _make_digital_pdf([
            {
                "lines": [
                    "UNIVERSITAS NUSANTARA",
                    "TRANSKRIP AKADEMIK",
                    "Nama : BUDI SANTOSO",
                    "Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999",
                    "Program Studi : Ilmu Hukum",
                    "Tanggal Lulus : 24 Juli 2024",
                    "Mata Kuliah : Hukum Pidana SKS 4 Nilai A",
                    "Indeks Prestasi Kumulatif (IPK) : 3.52",
                    "Dekan Fakultas Hukum",
                ],
                "color_stamp": True,
            },
            {
                "lines": [
                    "LEMBAGA AKREDITASI MANDIRI HUKUM (LAM-HUKUM)",
                    "SERTIFIKAT AKREDITASI",
                    "Program Studi Ilmu Hukum pada Program Sarjana Universitas Nusantara",
                    "memenuhi syarat peringkat Akreditasi Unggul",
                    "berlaku sejak tanggal 15 Juni 2020 sampai dengan 15 Juni 2025.",
                ],
                "color_banner": True,
            },
        ])
        res = analyze_bytes(pdf_prodi_only, "prodi_only.pdf", "transkrip", "Umum", 8, self.ref)
        self.assertTrue(res["ok"])
        self.assertFalse(res["checks"]["akred_pt_ok"])
        self.assertTrue(res["checks"]["akred_prodi_ok"])
        self.assertTrue(res["checks"]["akred_source_ok"])
        self.assertEqual(res["checks"]["akred_validity"], "valid")
        self.assertFalse(any(f["severity"] in ("TMS", "WARN") for f in res["findings"]), res["findings"])

    def test_juknis_update_same_year_accreditation_tolerance_and_pddikti_source(self):
        # Juknis Bab IV No. 4: Toleransi akreditasi masih pada tahun yang sama + sumber PDDIKTI
        pddikti_before_start = (
            "PANGKALAN DATA PENDIDIKAN TINGGI (PDDIKTI)\n"
            "pddikti.kemdiktisaintek.go.id\n"
            "Perguruan Tinggi : Universitas Nusantara\n"
            "Program Studi : Ilmu Hukum (S1)\n"
            "Peringkat Akreditasi : Baik Sekali\n"
            "Berlaku sejak tanggal 15 Agustus 2024 sampai dengan 15 Agustus 2029"
        )
        r1 = analyze_accreditation([pddikti_before_start], pddikti_before_start, 2, tgl_lulus="2024-05-20", tahun_lulus="2024")
        self.assertTrue(r1["source_ok"])
        self.assertTrue(r1["has_prodi"])
        self.assertEqual(r1["validity_status"], "same_year")

        # Also expired earlier in the same graduation year (2024-02-15 vs grad 2024-07-20) -> same_year!
        pddikti_min = (
            "PDDIKTI - Profil Perguruan Tinggi\n"
            "Universitas Nusantara\n"
            "Akreditasi Institusi: Baik Sekali\n"
            "Berlaku 15 Februari 2019 sampai dengan 15 Februari 2024"
        )
        cls_min = classify_transkrip_pages(["TRANSKRIP AKADEMIK\nNama: BUDI\nIPK: 3.50", pddikti_min])
        self.assertEqual(cls_min["akreditasi_pages"], [1])
        r2 = analyze_accreditation([pddikti_min], pddikti_min, 2, tgl_lulus="2024-07-20", tahun_lulus="2024")
        self.assertTrue(r2["source_ok"])
        self.assertEqual(r2["validity_status"], "same_year")

        # Per Juknis 9 Dec 2026: 'Akreditasi masih pada tahun yang sama' removed from Toleransi ->
        # same_year MUST emit WARN (tms_id 4b) rather than MS so verifier checks visually!
        pdf_same_year = _make_digital_pdf([
            {
                "lines": [
                    "UNIVERSITAS NUSANTARA",
                    "TRANSKRIP AKADEMIK",
                    "Nama Mahasiswa : BUDI SANTOSO",
                    "Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999",
                    "Program Studi : Ilmu Hukum",
                    "Mata Kuliah : Hukum Pidana SKS 4 Nilai A",
                    "Indeks Prestasi Kumulatif (IPK) : 3.50",
                    "Tanggal Lulus : 20 Mei 2024",
                    "Dekan Fakultas Hukum",
                ],
                "color_stamp": True,
            },
            {
                "lines": pddikti_before_start.splitlines(),
                "color_banner": True,
            },
        ])
        r_same = analyze_bytes(
            pdf_same_year,
            "same_year.pdf",
            "transkrip",
            "Umum",
            8,
            {
                "nama": "BUDI SANTOSO",
                "tgl_lahir": "1999-10-19",
                "prodi": "S-1 Ilmu Hukum",
                "perguruan_tinggi": "Universitas Nusantara",
                "ipk": "3.50",
                "tgl_lulus": "2024-05-20",
            },
        )
        self.assertEqual(r_same["checks"]["akred_validity"], "same_year")
        self.assertTrue(
            any(f["severity"] == "WARN" and f["tms_id"] == "4b" and "Sama Tahun" in f["title"] for f in r_same["findings"]),
            r_same["findings"],
        )

    def test_two_page_transkrip_preserves_page_two_for_stamp_ipk_and_grad_date(self):
        # Regression: Page 2 of a 2-page S-1 Transkrip holds IPK, Tgl Lulus, and Dekan stamp
        pdf_bytes = _make_digital_pdf([
            {
                "lines": [
                    "UNIVERSITAS NUSANTARA BANDUNG",
                    "TRANSKRIP AKADEMIK",
                    "Nama : BUDI SANTOSO",
                    "Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999",
                    "Program Studi : Ilmu Hukum",
                    "No Kode Mata Kuliah SKS Nilai",
                    "1 HK101 Pengantar Ilmu Hukum 4 A",
                    "2 HK102 Hukum Tata Negara 4 A",
                ],
                "color_stamp": False,
            },
            {
                "lines": [
                    "45 HK405 Hukum Acara Pidana 3 A",
                    "46 HK406 Skripsi 6 A",
                    "SKS Lulus : 144",
                    "IPK : 3,52",
                    "Tanggal Lulus : 24 Juli 2024",
                    "Dekan Fakultas Hukum",
                ],
                "color_stamp": True,
            },
            {
                "lines": [
                    "BADAN AKREDITASI NASIONAL PERGURUAN TINGGI",
                    "SERTIFIKAT AKREDITASI",
                    "1050/SK/BAN-PT/Akred/PT/XII/2021",
                    "Universitas Nusantara Akreditasi Unggul",
                    "berlaku sejak tanggal 21 Desember 2021 sampai dengan 25 Desember 2026",
                ],
                "color_banner": True,
            },
        ])
        res = analyze_bytes(pdf_bytes, "two_page_tr.pdf", "transkrip", "Umum", 8, self.ref)
        self.assertTrue(res["ok"])
        self.assertEqual(res["checks"]["transkrip_pages"], [0, 1])
        self.assertEqual(res["checks"]["akreditasi_pages"], [2])
        self.assertTrue(res["checks"]["transkrip_color"])
        self.assertTrue(res["checks"]["bottom_stamp"])
        self.assertEqual(res["checks"]["grad_date_found"], "2024-07-24")
        self.assertFalse(any(f["severity"] in ("TMS", "WARN") for f in res["findings"]), res["findings"])

    def test_pdf_sig_field_detects_transkrip_tte_without_qr(self):
        # Regression: inspect_pdf_signatures returns sig_field_count/has_tte_sig (NOT has_sig_field)
        pdf_bytes = _make_digital_pdf([
            {
                "lines": [
                    "UNIVERSITAS NUSANTARA",
                    "TRANSKRIP AKADEMIK",
                    "Nama : BUDI SANTOSO",
                    "Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999",
                    "Program Studi : Ilmu Hukum",
                    "Mata Kuliah : Hukum Pidana SKS 4 Nilai A",
                    "Indeks Prestasi Kumulatif (IPK) : 3.52",
                    "Ditandatangani secara elektronik oleh Dekan Fakultas Hukum (BSrE)",
                ],
                "color_stamp": False,
                "color_header_only": True,
            },
            {
                "lines": [
                    "BADAN AKREDITASI NASIONAL PERGURUAN TINGGI",
                    "SERTIFIKAT AKREDITASI",
                    "1050/SK/BAN-PT/Akred/PT/XII/2021",
                    "berlaku sejak tanggal 21 Desember 2021 sampai dengan 25 Desember 2026",
                ],
                "color_banner": True,
            },
        ]) + b"\n% /FT /Sig /ByteRange [0 1 2 3] BSrE\n"
        res = analyze_bytes(pdf_bytes, "pdf_sig_tte.pdf", "transkrip", "Umum", 8, self.ref)
        self.assertTrue(res["ok"])
        self.assertFalse(res["checks"]["bottom_stamp"])
        self.assertTrue(res["checks"]["transkrip_tte"])
        self.assertFalse(any(f["tms_id"] == "3i" for f in res["findings"]), res["findings"])

    def test_no_cross_entity_false_jeda_and_strict_prodi_matches(self):
        p_unclassified = (
            "SERTIFIKAT AKREDITASI BAN-PT\nUniversitas ABC\n"
            "berlaku sejak tanggal 10 Januari 2015 sampai dengan 10 Januari 2020"
        )
        p_prodi_new = (
            "SERTIFIKAT AKREDITASI BAN-PT\n"
            "2345/SK/BAN-PT/Akred/S/I/2023 Program Studi Ilmu Hukum\n"
            "berlaku sejak tanggal 10 Januari 2023 sampai dengan 10 Januari 2028"
        )
        res = analyze_accreditation(
            [p_unclassified, p_prodi_new],
            f"{p_unclassified}\n{p_prodi_new}",
            3,
            tgl_lulus="2021-06-01",
            tahun_lulus="2021",
        )
        self.assertEqual(res["validity_status"], "expired_or_mismatch")

        # Kompulir prodi with extra word "Ilmu" must NOT match base prodi!
        self.assertFalse(prodi_matches("Ilmu Administrasi Publik", "S-1 ADMINISTRASI PUBLIK"))
        self.assertFalse(prodi_matches("Ilmu Hubungan Internasional", "S-1 HUBUNGAN INTERNASIONAL"))
        self.assertTrue(prodi_matches("Teknik Informatika", "S-1 TEKNIK INFORMATIKA"))
        self.assertTrue(prodi_matches("TeknikInformatika", "S-1 TEKNIK INFORMATIKA"))

    def test_akreditasi_first_page_does_not_corrupt_applicant_nama(self):
        pdf_bytes = _make_digital_pdf([
            {
                "lines": [
                    "BADAN AKREDITASI NASIONAL PERGURUAN TINGGI",
                    "SERTIFIKAT AKREDITASI",
                    "Nama Perguruan Tinggi : Universitas Nusantara",
                    "1050/SK/BAN-PT/Akred/PT/XII/2021",
                    "berlaku sejak tanggal 21 Desember 2021 sampai dengan 25 Desember 2026",
                ],
                "color_banner": True,
            },
            {
                "lines": [
                    "UNIVERSITAS NUSANTARA",
                    "TRANSKRIP AKADEMIK",
                    "Nama Mahasiswa : BUDI SANTOSO",
                    "Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999",
                    "Program Studi : Ilmu Hukum",
                    "Mata Kuliah : Hukum Pidana SKS 4 Nilai A",
                    "Indeks Prestasi Kumulatif (IPK) : 3.52",
                    "Dekan Fakultas Hukum",
                ],
                "color_stamp": True,
            },
        ])
        res = analyze_bytes(pdf_bytes, "akred_first.pdf", "transkrip", "Umum", 8, self.ref)
        self.assertTrue(res["ok"])
        self.assertEqual(res["identity"]["nama"], "BUDI SANTOSO")
        self.assertFalse(res["cross_check"]["has_mismatch"])

    def test_akreditasi_prodi_mismatch_warns_while_multirow_bianglala_and_hukum_synonym_pass(self):
        # 1. Single-prodi cert for wrong prodi (Teknik Sipil vs applicant S-1 Ilmu Hukum) -> WARN 4d & akred_prodi_matches_ref=False
        pdf_wrong = _make_digital_pdf([
            {
                "lines": [
                    "UNIVERSITAS NUSANTARA",
                    "TRANSKRIP AKADEMIK",
                    "Nama Mahasiswa : BUDI SANTOSO",
                    "Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999",
                    "Program Studi : Ilmu Hukum",
                    "Mata Kuliah : Hukum Pidana SKS 4 Nilai A",
                    "Indeks Prestasi Kumulatif (IPK) : 3.52",
                    "Tanggal Lulus : 15 Agustus 2023",
                    "Dekan Fakultas Hukum",
                ],
                "color_stamp": True,
            },
            {
                "lines": [
                    "BADAN AKREDITASI NASIONAL PERGURUAN TINGGI",
                    "SERTIFIKAT AKREDITASI PROGRAM STUDI",
                    "2345/SK/BAN-PT/Akred/S/I/2021",
                    "Program Studi : Teknik Sipil",
                    "Peringkat : Unggul",
                    "berlaku sejak tanggal 10 Januari 2021 sampai dengan 10 Januari 2026",
                ],
                "color_banner": True,
            },
        ])
        r_wrong = analyze_bytes(pdf_wrong, "akred_wrong_prodi.pdf", "transkrip", "Umum", 8, self.ref)
        self.assertIs(r_wrong["checks"].get("akred_prodi_matches_ref"), False, r_wrong["checks"])
        self.assertTrue(any(f["severity"] == "WARN" and f["tms_id"] == "4d" and "Prodi" in f["title"] for f in r_wrong["findings"]), r_wrong["findings"])

        # 2. Official synonym Hukum <-> Ilmu Hukum -> matches cleanly!
        pdf_syn = _make_digital_pdf([
            {
                "lines": [
                    "UNIVERSITAS NUSANTARA",
                    "TRANSKRIP AKADEMIK",
                    "Nama Mahasiswa : BUDI SANTOSO",
                    "Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999",
                    "Program Studi : Ilmu Hukum",
                    "Mata Kuliah : Hukum Pidana SKS 4 Nilai A",
                    "Indeks Prestasi Kumulatif (IPK) : 3.52",
                    "Tanggal Lulus : 15 Agustus 2023",
                    "Dekan Fakultas Hukum",
                ],
                "color_stamp": True,
            },
            {
                "lines": [
                    "BADAN AKREDITASI NASIONAL PERGURUAN TINGGI",
                    "SERTIFIKAT AKREDITASI PROGRAM STUDI",
                    "2345/SK/BAN-PT/Akred/S/I/2021",
                    "Program Studi : Hukum",
                    "Peringkat : Unggul",
                    "berlaku sejak tanggal 10 Januari 2021 sampai dengan 10 Januari 2026",
                ],
                "color_banner": True,
            },
        ])
        r_syn = analyze_bytes(pdf_syn, "akred_hukum_syn.pdf", "transkrip", "Umum", 8, self.ref)
        self.assertIs(r_syn["checks"].get("akred_prodi_matches_ref"), True, r_syn["checks"])
        self.assertFalse(any(f["severity"] == "WARN" and f["tms_id"] == "4a" for f in r_syn["findings"]), r_syn["findings"])

        # 3. Multi-row Bianglala table containing Teknik Sipil AND Ilmu Hukum -> must NOT false-warn!
        pdf_multi = _make_digital_pdf([
            {
                "lines": [
                    "UNIVERSITAS NUSANTARA",
                    "TRANSKRIP AKADEMIK",
                    "Nama Mahasiswa : BUDI SANTOSO",
                    "Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999",
                    "Program Studi : Ilmu Hukum",
                    "Mata Kuliah : Hukum Pidana SKS 4 Nilai A",
                    "Indeks Prestasi Kumulatif (IPK) : 3.52",
                    "Tanggal Lulus : 15 Agustus 2023",
                    "Dekan Fakultas Hukum",
                ],
                "color_stamp": True,
            },
            {
                "lines": [
                    "service.banpt.or.id/bianglala/bianglala.php",
                    "Direktori Hasil Akreditasi Program Studi",
                    "Universitas Nusantara | Teknik Sipil | S1 | 111/SK/BAN-PT/Akred/S/2021 | Baik Sekali | 2026-01-10",
                    "Universitas Nusantara | Ilmu Hukum | S1 | 222/SK/BAN-PT/Akred/S/2021 | Unggul | 2026-05-10",
                    "Universitas Nusantara | Akuntansi | S1 | 333/SK/BAN-PT/Akred/S/2021 | Baik | 2026-08-10",
                ],
                "color_banner": True,
            },
        ])
        r_multi = analyze_bytes(pdf_multi, "akred_bianglala_multi.pdf", "transkrip", "Umum", 8, self.ref)
        self.assertIsNot(r_multi["checks"].get("akred_prodi_matches_ref"), False, r_multi["checks"])
        self.assertFalse(any(f["severity"] == "WARN" and f["tms_id"] == "4a" for f in r_multi["findings"]), r_multi["findings"])

    def test_bw_s1_transkrip_exposes_grayscale_bottom_stamp_distinction(self):
        # 1. Unstamped B&W S-1 transkrip -> grayscale_bottom_stamp=False
        pdf_unstamped = _make_scanned_pdf([
            {
                "lines": [
                    (460, 140, "TRANSKRIP AKADEMIK", 1.2, 3),
                    (120, 320, "Nama : BUDI SANTOSO", 0.8, 2),
                    (120, 380, "Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999", 0.8, 2),
                    (120, 440, "Program Studi : Ilmu Hukum", 0.8, 2),
                    (120, 520, "Mata Kuliah : Hukum Pidana SKS 4 Nilai A", 0.72, 2),
                    (120, 620, "Indeks Prestasi Kumulatif : 3.52", 0.8, 2),
                    (1020, 1960, "Dekan Fakultas Hukum", 0.75, 2),
                ],
                "color_stamp": False,
                "color_banner": False,
            },
            {
                "lines": [
                    (220, 160, "BADAN AKREDITASI NASIONAL PERGURUAN TINGGI", 0.9, 2),
                    (420, 260, "SERTIFIKAT AKREDITASI", 1.1, 3),
                    (120, 420, "Keputusan BAN-PT No. 1050/SK/BAN-PT/Akred/PT/XII/2021", 0.72, 2),
                    (120, 500, "Universitas Nusantara Akreditasi Unggul", 0.75, 2),
                    (120, 580, "berlaku sejak tanggal 21 Desember 2021 sampai dengan 25 Desember 2026", 0.65, 2),
                ],
                "color_banner": True,
            },
        ])
        r_un = analyze_bytes(pdf_unstamped, "s1_bw_unstamped.pdf", "transkrip", "Umum", 8, self.ref)
        self.assertTrue(r_un["ok"])
        self.assertFalse(r_un["checks"]["bottom_stamp"])
        self.assertIs(r_un["checks"].get("grayscale_bottom_stamp"), False, r_un["checks"])

        # 2. B&W photocopy S-1 transkrip WITH circular gray stamp -> grayscale_bottom_stamp=True
        h, w = 2339, 1654
        img = np.full((h, w, 3), 248, dtype=np.uint8)
        for x, y, txt, scale, thick in [
            (460, 140, "TRANSKRIP AKADEMIK", 1.2, 3),
            (120, 320, "Nama : BUDI SANTOSO", 0.8, 2),
            (120, 380, "Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999", 0.8, 2),
            (120, 440, "Program Studi : Ilmu Hukum", 0.8, 2),
            (120, 520, "Mata Kuliah : Hukum Pidana SKS 4 Nilai A", 0.72, 2),
            (120, 620, "Indeks Prestasi Kumulatif : 3.52", 0.8, 2),
            (1020, 1960, "Dekan Fakultas Hukum", 0.75, 2),
        ]:
            cv2.putText(img, txt, (x, y), cv2.FONT_HERSHEY_SIMPLEX, scale, (30, 30, 30), thick, cv2.LINE_AA)
        cv2.circle(img, (1120, 2020), 108, (65, 65, 65), 5, cv2.LINE_AA)
        cv2.circle(img, (1120, 2020), 76, (75, 75, 75), 3, cv2.LINE_AA)
        cv2.putText(img, "FAKULTAS", (1060, 2025), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (70, 70, 70), 2)
        ok, buf = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), 84])
        assert ok
        doc = pymupdf.open()
        p1 = doc.new_page(width=595, height=842)
        p1.insert_image(p1.rect, stream=buf.tobytes())
        p2 = doc.new_page(width=595, height=842)
        p2.insert_text((50, 70), "BADAN AKREDITASI NASIONAL PERGURUAN TINGGI", fontsize=11)
        p2.insert_text((50, 95), "SERTIFIKAT AKREDITASI 1050/SK/BAN-PT/Akred/PT/XII/2021", fontsize=11)
        p2.insert_text((50, 120), "berlaku sejak tanggal 21 Desember 2021 sampai dengan 25 Desember 2026", fontsize=11)
        p2.draw_rect(pymupdf.Rect(60, 160, 140, 220), color=(0.1, 0.3, 0.8), fill=(0.2, 0.4, 0.85))
        pdf_stamped = doc.tobytes()
        doc.close()

        r_st = analyze_bytes(pdf_stamped, "s1_bw_stamped.pdf", "transkrip", "Umum", 8, self.ref)
        self.assertTrue(r_st["ok"])
        self.assertFalse(r_st["checks"]["bottom_stamp"])
        self.assertIs(r_st["checks"].get("grayscale_bottom_stamp"), True, r_st["checks"])

    def test_pt_only_accreditation_nav_and_footer_do_not_trigger_false_prodi_mismatch(self):
        # I6a: Bianglala PT-only screenshot containing site nav "Beranda / Institusi / Program Studi" -> must NOT emit false prodi mismatch!
        bianglala_pt = (
            "service.banpt.or.id/bianglala/bianglala.php\n"
            "Beranda / Institusi / Program Studi\n"
            "Pencarian Data Akreditasi Institusi Perguruan Tinggi\n"
            "Universitas Nusantara\n"
            "1050/SK/BAN-PT/Akred/PT/XII/2021\n"
            "Peringkat : Unggul\n"
            "Kedaluwarsa : 2026-12-25"
        )
        r_b = analyze_accreditation([bianglala_pt], bianglala_pt, 2, tgl_lulus="2024-07-24", tahun_lulus="2024", ref_prodi="S-1 Ilmu Hukum")
        self.assertTrue(r_b["has_pt"])
        self.assertIsNot(r_b["akred_prodi_matches_ref"], False, r_b)

        # I6b: BAN-PT PT-only cert with footer "Daftar Program Studi dapat dilihat pada laman pddikti..." -> must NOT emit false prodi mismatch!
        banpt_pt_footer = (
            "BADAN AKREDITASI NASIONAL PERGURUAN TINGGI\n"
            "SERTIFIKAT AKREDITASI PERGURUAN TINGGI\n"
            "Keputusan BAN-PT No. 1050/SK/BAN-PT/Akred/PT/XII/2021\n"
            "Universitas Nusantara terakreditasi dengan peringkat Unggul\n"
            "berlaku sejak tanggal 21 Desember 2021 sampai dengan 25 Desember 2026.\n"
            "Catatan: Daftar Program Studi dapat dilihat pada laman pddikti.kemdikbud.go.id"
        )
        r_f = analyze_accreditation([banpt_pt_footer], banpt_pt_footer, 2, tgl_lulus="2024-07-24", tahun_lulus="2024", ref_prodi="S-1 Ilmu Hukum")
        self.assertTrue(r_f["has_pt"])
        self.assertFalse(r_f["has_prodi"])
        self.assertIsNot(r_f["akred_prodi_matches_ref"], False, r_f)

    def test_pt_matches_variants_and_strict_prefix_rejection(self):
        # Region suffixes & common Indonesian PT abbreviations match
        self.assertTrue(pt_matches("Institut Teknologi Sumatera, Kabupaten Lampung Selatan", "Institut Teknologi Sumatera"))
        self.assertTrue(pt_matches("Universitas Diponegoro, Kota Semarang", "Universitas Diponegoro"))
        self.assertTrue(pt_matches("Universitas Negeri Semarang, Kota Semarang", "Universitas Negeri Semarang"))
        self.assertTrue(pt_matches("UIN Sunan Kalijaga Yogyakarta", "Universitas Islam Negeri Sunan Kalijaga Yogyakarta"))
        self.assertTrue(pt_matches("Universitas Islam Negeri Syarif Hidayatullah, Kota Tangerang Selatan", "UIN Syarif Hidayatullah Jakarta"))
        self.assertTrue(pt_matches("STIE YKPN Yogyakarta", "Sekolah Tinggi Ilmu Ekonomi YKPN Yogyakarta"))

        # Distinct campuses sharing prefixes or institutional types must NEVER match
        self.assertFalse(pt_matches("Institut Teknologi Sumatera, Kabupaten Lampung Selatan", "Universitas Lampung"))
        self.assertFalse(pt_matches("Institut Teknologi Sumatera", "Institut Teknologi Bandung"))
        self.assertFalse(pt_matches("Universitas Muhammadiyah Yogyakarta", "Universitas Muhammadiyah Surakarta"))
        self.assertFalse(pt_matches("Universitas Negeri Semarang", "Universitas Negeri Surabaya"))
        self.assertFalse(pt_matches("Universitas Indonesia", "Universitas Islam Indonesia"))
        self.assertFalse(pt_matches("Universitas 17 Agustus 1945 Surabaya", "Universitas 17 Agustus 1945 Semarang"))
        self.assertFalse(pt_matches("Universitas Teknologi Bandung", "Institut Teknologi Bandung"))

    def test_accreditation_campus_match_mismatch_and_cache_isolation(self):
        # Exact BAN-PT PT cert layout from real SSCASN screenshot
        pdf_itera = _make_digital_pdf([
            {
                "lines": [
                    "INSTITUT TEKNOLOGI SUMATERA",
                    "TRANSKRIP AKADEMIK",
                    "Nama Mahasiswa : BUDI SANTOSO",
                    "Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999",
                    "Program Studi : Teknik Informatika",
                    "Tanggal Lulus : 24 Juli 2024",
                    "Mata Kuliah : Algoritma SKS 4 Nilai A",
                    "Indeks Prestasi Kumulatif (IPK) : 3.52",
                    "Dekan Fakultas Teknologi Industri",
                ],
                "color_stamp": True,
            },
            {
                "lines": [
                    "BAN-PT",
                    "SERTIFIKAT AKREDITASI",
                    "Badan Akreditasi Nasional Perguruan Tinggi",
                    "berdasarkan Keputusan BAN-PT No. 108/SK/BAN-PT/Akred/PT/II/2021, menyatakan bahwa",
                    "Institut Teknologi Sumatera, Kabupaten Lampung Selatan",
                    "memenuhi syarat peringkat",
                    "Akreditasi Baik",
                    "Sertifikat akreditasi perguruan tinggi ini berlaku",
                    "sejak tanggal 23 - Februari - 2021 sampai dengan 23 - Februari - 2026",
                ],
                "color_banner": True,
            },
        ])
        ref_ok = {
            **self.ref,
            "prodi": "S-1 Teknik Informatika",
            "perguruan_tinggi": "Institut Teknologi Sumatera",
        }
        r_ok = analyze_bytes(pdf_itera, "itera_akred.pdf", "transkrip", "Umum", 8, ref_ok)
        self.assertTrue(r_ok["ok"])
        self.assertTrue(r_ok["checks"]["akred_pt_ok"])
        self.assertFalse(r_ok["checks"]["akred_prodi_ok"])
        self.assertTrue(r_ok["checks"]["akred_pt_checked"])
        self.assertIs(r_ok["checks"]["akred_pt_matches_ref"], True, r_ok["checks"])
        self.assertEqual(r_ok["checks"]["akred_validity"], "valid")
        self.assertFalse(any(f["severity"] in ("TMS", "WARN") for f in r_ok["findings"]), r_ok["findings"])

        # Same PDF, different applicant campus (Universitas Lampung) -> MUST NOT hit stale cache & MUST WARN 4a!
        ref_wrong_pt = {
            **ref_ok,
            "perguruan_tinggi": "Universitas Lampung",
        }
        r_bad = analyze_bytes(pdf_itera, "itera_akred.pdf", "transkrip", "Umum", 8, ref_wrong_pt)
        self.assertTrue(r_bad["checks"]["akred_pt_checked"])
        self.assertIs(r_bad["checks"]["akred_pt_matches_ref"], False, r_bad["checks"])
        self.assertTrue(
            any(f["severity"] == "WARN" and f["tms_id"] == "4a" and "Kampus" in f["title"] for f in r_bad["findings"]),
            r_bad["findings"],
        )

    def test_prodi_cert_with_matching_prodi_but_wrong_campus_flags_warn_4a(self):
        # Prodi matches (Ilmu Hukum) but cert belongs to Universitas Indonesia instead of Universitas Padjadjaran!
        pdf_wrong_campus_prodi = _make_digital_pdf([
            {
                "lines": [
                    "UNIVERSITAS PADJADJARAN",
                    "TRANSKRIP AKADEMIK",
                    "Nama Mahasiswa : BUDI SANTOSO",
                    "Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999",
                    "Program Studi : Ilmu Hukum",
                    "Tanggal Lulus : 24 Juli 2024",
                    "Mata Kuliah : Hukum Pidana SKS 4 Nilai A",
                    "Indeks Prestasi Kumulatif (IPK) : 3.52",
                    "Dekan Fakultas Hukum",
                ],
                "color_stamp": True,
            },
            {
                "lines": [
                    "BADAN AKREDITASI NASIONAL PERGURUAN TINGGI",
                    "SERTIFIKAT AKREDITASI PROGRAM STUDI",
                    "Berdasarkan Keputusan BAN-PT No. 2345/SK/BAN-PT/Akred/S/VI/2020 menyatakan bahwa",
                    "Program Studi Ilmu Hukum pada Program Sarjana Universitas Indonesia, Kota Depok",
                    "memenuhi syarat peringkat Akreditasi Unggul",
                    "berlaku sejak tanggal 15 Juni 2020 sampai dengan 15 Juni 2025.",
                ],
                "color_banner": True,
            },
        ])
        ref_unpad = {**self.ref, "perguruan_tinggi": "Universitas Padjadjaran"}
        res = analyze_bytes(pdf_wrong_campus_prodi, "wrong_campus_prodi.pdf", "transkrip", "Umum", 8, ref_unpad)
        self.assertIs(res["checks"]["akred_prodi_matches_ref"], True)
        self.assertIs(res["checks"]["akred_pt_matches_ref"], False, res["checks"])
        self.assertTrue(
            any(f["severity"] == "WARN" and f["tms_id"] == "4a" and "Kampus" in f["title"] for f in res["findings"]),
            res["findings"],
        )

    def test_both_pt_and_prodi_attached_requires_both_validities_readable(self):
        # PT cert has valid range 2021-2026, Prodi cert has NO readable validity dates -> overall validity MUST be 'unverified'!
        p_pt = (
            "BADAN AKREDITASI NASIONAL PERGURUAN TINGGI\n"
            "SERTIFIKAT AKREDITASI\n"
            "Berdasarkan Keputusan BAN-PT No. 1050/SK/BAN-PT/Akred/PT/XII/2021 menyatakan bahwa\n"
            "Universitas Nusantara Bandung memenuhi syarat peringkat Akreditasi Baik Sekali\n"
            "berlaku sejak tanggal 21 Desember 2021 sampai dengan 25 Desember 2026"
        )
        p_prodi_no_date = (
            "BADAN AKREDITASI NASIONAL PERGURUAN TINGGI\n"
            "SERTIFIKAT AKREDITASI PROGRAM STUDI\n"
            "Berdasarkan Keputusan BAN-PT No. 2345/SK/BAN-PT/Akred/S/VI/2020 menyatakan bahwa\n"
            "Program Studi Ilmu Hukum pada Program Sarjana Universitas Nusantara Bandung\n"
            "memenuhi syarat peringkat Akreditasi Unggul"
        )
        res = analyze_accreditation(
            [p_pt, p_prodi_no_date],
            f"{p_pt}\n{p_prodi_no_date}",
            3,
            tgl_lulus="2024-07-24",
            tahun_lulus="2024",
            ref_prodi="S-1 Ilmu Hukum",
            ref_pt="Universitas Nusantara Bandung",
        )
        self.assertTrue(res["has_pt"])
        self.assertTrue(res["has_prodi"])
        self.assertEqual(res["pt_validity"], "valid")
        self.assertEqual(res["prodi_validity"], "unverified")
        self.assertEqual(res["validity_status"], "unverified")

    def test_unreadable_campus_name_on_akred_fails_closed_when_ref_pt_given(self):
        p_pt_no_campus = (
            "BADAN AKREDITASI NASIONAL PERGURUAN TINGGI\n"
            "SERTIFIKAT AKREDITASI PERGURUAN TINGGI\n"
            "1050/SK/BAN-PT/Akred/PT/XII/2021\n"
            "Peringkat Akreditasi Baik\n"
            "berlaku sejak tanggal 21 Desember 2021 sampai dengan 25 Desember 2026"
        )
        res = analyze_accreditation(
            [p_pt_no_campus],
            p_pt_no_campus,
            2,
            tgl_lulus="2024-07-24",
            tahun_lulus="2024",
            ref_pt="Institut Teknologi Sumatera",
        )
        self.assertTrue(res["akred_pt_checked"])
        self.assertIsNone(res["akred_pt_matches_ref"])

    def test_cap_basah_exempt_6_universities_and_lookalike_guards(self):
        from s1_transkrip import detect_cap_basah_exempt_pt, evaluate_s1_transkrip_document
        from inspector import detect_transkrip_title, _SLTA_SKL_RE, _LEGALISIR_RE

        # All 6 Juknis Bab V Poin 8 universities must match via ref_pt
        self.assertEqual(detect_cap_basah_exempt_pt("Universitas Trisakti"), "Universitas Trisakti")
        self.assertEqual(detect_cap_basah_exempt_pt("Universitas Simalungun"), "Universitas Simalungun")
        self.assertEqual(detect_cap_basah_exempt_pt("Universitas Kristen Indonesia"), "Universitas Kristen Indonesia (UKI)")
        self.assertEqual(detect_cap_basah_exempt_pt("Universitas Padjadjaran"), "Universitas Padjadjaran")
        self.assertEqual(detect_cap_basah_exempt_pt("Universitas Pelita Harapan"), "Universitas Pelita Harapan (UPH)")
        self.assertEqual(detect_cap_basah_exempt_pt("Universitas Telkom"), "Universitas Telkom")
        self.assertEqual(detect_cap_basah_exempt_pt("Telkom University"), "Universitas Telkom")

        # Fallback to Transkrip OCR text when ref_pt is empty
        self.assertEqual(
            detect_cap_basah_exempt_pt("", "TRANSKRIP AKADEMIK\nUNIVERSITAS PADJADJARAN\nBANDUNG"),
            "Universitas Padjadjaran",
        )

        # Lookalike / non-exempt universities MUST NOT match
        self.assertEqual(detect_cap_basah_exempt_pt("Universitas Kristen Indonesia Maluku"), "")
        self.assertEqual(detect_cap_basah_exempt_pt("Universitas Kristen Indonesia Paulus"), "")
        self.assertEqual(detect_cap_basah_exempt_pt("Universitas Kristen Indonesia Tomohon"), "")
        self.assertEqual(detect_cap_basah_exempt_pt("Universitas Kristen Indonesia Toraja"), "")
        self.assertEqual(detect_cap_basah_exempt_pt("STIE Trisakti"), "")
        self.assertEqual(detect_cap_basah_exempt_pt("Universitas Indonesia", "Universitas Trisakti"), "")

        # End-to-end: Unpad transcript without wet stamp & without TTE -> MS (no 3g WARN)
        tr_page = (
            "UNIVERSITAS PADJADJARAN\n"
            "TRANSKRIP AKADEMIK\n"
            "Program Studi : Ilmu Hukum\n"
            "Tanggal Lulus : 15 Juli 2024\n"
            "Indeks Prestasi Kumulatif : 3.65\n"
        )
        ak_page = (
            "BADAN AKREDITASI NASIONAL PERGURUAN TINGGI\n"
            "SERTIFIKAT AKREDITASI PERGURUAN TINGGI\n"
            "Universitas Padjadjaran\n"
            "Peringkat Akreditasi Unggul\n"
            "Berlaku sejak 20 Desember 2021 sampai dengan 20 Desember 2026\n"
        )
        q_no_stamp = {
            "is_color": True, "color_ratio": 0.05, "is_blurry": False, "blur_score": 200.0,
            "bottom_stamp": False, "grayscale_bottom_stamp": False,
        }
        q_summary = {
            "any_color": True, "max_color_ratio": 0.05, "all_blurry": False, "min_blur_score": 200.0,
            "any_bottom_stamp": False, "any_grayscale_bottom_stamp": False,
        }
        findings_ex, checks_ex, _ = evaluate_s1_transkrip_document(
            full_text=f"{tr_page}\n{ak_page}",
            page_texts=[tr_page, ak_page],
            pages_info=[{"quality": q_no_stamp}, {"quality": q_no_stamp}],
            page_count=2,
            quality_summary=q_summary,
            formasi="Umum",
            reference={
                "perguruan_tinggi": "Universitas Padjadjaran",
                "prodi": "S-1 Ilmu Hukum",
                "ipk": "3.65",
                "tgl_lulus": "2024-07-15",
            },
            pdf_sig_info={},
            detect_title_fn=detect_transkrip_title,
            detect_qr_fn=None,
            skl_re=_SLTA_SKL_RE,
            legalisir_re=_LEGALISIR_RE,
        )
        self.assertEqual(checks_ex["cap_basah_exempt_pt"], "Universitas Padjadjaran")
        self.assertTrue(any(f["severity"] == "MS" and "Toleransi Tanpa Cap Basah" in f["title"] for f in findings_ex))
        self.assertFalse(any(f.get("tms_id") == "3g" for f in findings_ex))

        # SKL on S-1 transcript now maps to TMS 3f (8 Dec 2026 Excel swap)
        findings_skl, _, _ = evaluate_s1_transkrip_document(
            full_text="TRANSKRIP NILAI SEMENTARA\nUniversitas Indonesia\nIPK: 3.50",
            page_texts=["TRANSKRIP NILAI SEMENTARA\nUniversitas Indonesia\nIPK: 3.50"],
            pages_info=[{"quality": q_no_stamp}],
            page_count=1,
            quality_summary=q_summary,
            formasi="Umum",
            reference={"perguruan_tinggi": "Universitas Indonesia"},
            pdf_sig_info={},
            detect_title_fn=detect_transkrip_title,
            detect_qr_fn=None,
            skl_re=_SLTA_SKL_RE,
            legalisir_re=_LEGALISIR_RE,
        )
        self.assertTrue(any(f["severity"] == "TMS" and f["tms_id"] == "3f" for f in findings_skl))

    def test_single_page_transkrip_with_inline_banpt_status_emits_tms_4a_and_red_highlight(self):
        # Inline accreditation statements printed on 1-page transcript WITHOUT separate SS Akreditasi
        # are TMS 4a (never MS!) and highlight in red ("AKRED INLINE TMS (4a)" + "NO AKREDITASI (4a)").
        pdf_bytes = _make_digital_pdf([
            {
                "lines": [
                    'UNIVERSITAS PEMBANGUNAN NASIONAL "VETERAN" YOGYAKARTA',
                    "FAKULTAS TEKNOLOGI MINERAL",
                    "TRANSKRIP AKADEMIK",
                    "Nama : BUDI SANTOSO",
                    "Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999",
                    "Nomor Pokok Mahasiswa : 113170036",
                    "Jenjang : Sarjana",
                    "Program Studi : TEKNIK PERMINYAKAN",
                    "Status : TERAKREDITASI Berdasarkan Keputusan BAN-PT No. 2533/SK/BAN-PT/Akred/S/VII/2019",
                    "Tanggal 23 Juli 2019",
                    "NO MATAKULIAH SKS NILAI",
                    "1 Fisika Dasar 3 C",
                    "2 Geologi Dasar 3 C+",
                    "3 Pengantar Teknik Perminyakan 3 B+",
                ],
                "color_stamp": True,
            }
        ])
        ref = {
            **self.ref,
            "prodi": "S-1 TEKNIK PERMINYAKAN",
            "perguruan_tinggi": 'UNIVERSITAS PEMBANGUNAN NASIONAL "VETERAN" YOGYAKARTA',
            "tgl_lulus": "2023-03-01",
            "tahun_lulus": "2023",
        }
        res = analyze_bytes(pdf_bytes, "upn_1page_inline_banpt.pdf", "transkrip", "Umum", 8, ref)
        self.assertTrue(res["ok"])
        self.assertEqual(res["checks"]["transkrip_pages"], [0])
        self.assertEqual(res["checks"]["akreditasi_pages"], [])
        self.assertFalse(res["checks"]["akred_present"])
        self.assertFalse(res["checks"]["akred_prodi_ok"])
        self.assertFalse(res["checks"]["akred_source_ok"])
        self.assertTrue(res["checks"]["akred_inline_detected"])
        self.assertTrue(res["checks"]["akred_inline_ms"])
        self.assertIn("TERAKREDITASI", res["checks"]["akred_inline_text"].upper())
        self.assertFalse(
            any(f.get("tms_id") == "4a" for f in res["findings"]),
            res["findings"],
        )
        self.assertTrue(
            any(f["severity"] == "MS" and "Akreditasi Inline" in f["title"] for f in res["findings"]),
            res["findings"],
        )
        self.assertFalse(
            any(f["tms_id"] == "4b" for f in res["findings"]),
            res["findings"],
        )
        hls = res.get("highlights") or []
        hl_cats = {h["category"] for h in hls}
        self.assertFalse(hl_cats & {"akred_source", "akred_pt", "akred_scope", "akred_validity"}, hls)
        inline_hl = next((h for h in hls if h["category"] == "akred_inline"), None)
        self.assertIsNotNone(inline_hl, hls)
        self.assertEqual(inline_hl["severity"], "MS")
        self.assertEqual(inline_hl["label"], "MS Akred Inline")
        self.assertFalse(
            any(h["category"] == "page_banner" and h["severity"] == "TMS" and "4a" in h["label"].lower() for h in hls),
            hls,
        )

    def test_detect_inline_accreditation_variants_and_course_row_guard(self):
        for positive in (
            "Terakreditasi",
            "Status : Terakreditasi B",
            "Akreditas Banpt",
            "Akreditasi BAN-PT No. 123/2020",
            "Terakredltasi Unggul",
            "Akreditasi Prodi : Baik Sekali",
            "Akreditasi : A",
            "Akreditasi A",
            "Akreditasi A (Sangat Baik)",
            "Akreditasi : Sangat Baik",
            "Akreditasi Program Studi Ilmu Hukum : A",
            "Akreditasi B",
            "SK LAM-PTKes No. 0123",
            "Accredited A by BAN-PT",
            "Akreditasi : No. 2533/SK/2019",
            "Akreditasi : Nomor 123/2020",
            "Akreditasi : Peringkat B",
            "Akreditasi (B)",
            "Akreditasi : (Unggul)",
            "Akreditasi\n: Baik Sekali",
            "Akreditasi :\nUnggul",
            "Ter-\nakreditasi B",
        ):
            txt = f"TRANSKRIP NILAI\n{positive}\nIPK : 3.50"
            ok, snippet = detect_inline_accreditation(txt)
            self.assertTrue(ok, f"Expected inline accreditation match for: {positive!r}")
            self.assertTrue(snippet, f"Expected non-empty snippet for: {positive!r}")
            is_strong, is_any, strong_snip = detect_inline_accreditation_strength(txt)
            self.assertTrue(is_strong, f"Expected strong MS match for: {positive!r}")
            self.assertTrue(is_any)
            self.assertTrue(strong_snip)

        for negative in (
            "TRANSKRIP NILAI\nNama : BUDI SANTOSO\nProgram Studi : Ilmu Hukum\nIPK : 3.50",
            "TRANSKRIP NILAI\n12 Manajemen Akreditasi Rumah Sakit 2 A\nIPK : 3.50",
            "TRANSKRIP NILAI\n24. Akreditasi Puskesmas dan Klinik 2 B\nIPK : 3.50",
            "TRANSKRIP NILAI\n31 Sistem Penjaminan Mutu dan Akreditasi 3 A\nIPK : 3.50",
            "TRANSKRIP NILAI\n12 Akreditasi\nRumah Sakit 2 A\nIPK : 3.50",
        ):
            ok, snippet = detect_inline_accreditation(negative)
            self.assertFalse(ok, f"Unexpected inline accreditation match ({snippet!r}) for: {negative!r}")
            is_strong, is_any, strong_snip = detect_inline_accreditation_strength(negative)
            self.assertEqual((is_strong, is_any, strong_snip), (False, False, ""))

    def test_single_page_inline_akred_with_bw_flags_tms_3d_and_ms_inline(self):
        # 1-page grayscale transcript with inline "Terakreditasi B" -> MS Akreditasi Inline, while B&W still flags TMS 3d (no TMS 4a).
        pdf_bytes = _make_digital_pdf([
            {
                "lines": [
                    "UNIVERSITAS NUSANTARA",
                    "TRANSKRIP AKADEMIK",
                    "Nama : BUDI SANTOSO",
                    "Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999",
                    "Program Studi : Ilmu Hukum",
                    "Terakreditasi B",
                    "Mata Kuliah : Hukum Pidana SKS 4 Nilai A",
                    "IPK : 3.50",
                ],
                "color_stamp": False,
            }
        ])
        res = analyze_bytes(pdf_bytes, "inline_akred_bw.pdf", "transkrip", "Umum", 8, self.ref)
        self.assertTrue(res["ok"])
        self.assertTrue(res["checks"]["akred_inline_detected"])
        self.assertTrue(res["checks"]["akred_inline_ms"])
        self.assertTrue(
            any(f["severity"] == "MS" and "Akreditasi Inline" in f["title"] for f in res["findings"]),
            res["findings"],
        )
        self.assertFalse(any(f.get("tms_id") == "4a" for f in res["findings"]), res["findings"])
        self.assertTrue(any(f["severity"] == "TMS" and f["tms_id"] == "3d" for f in res["findings"]), res["findings"])

    def test_single_page_course_mentioning_akreditasi_does_not_pass_inline_ms(self):
        # Review Focus #3: course row mentioning "Akreditasi Rumah Sakit" must NOT pass as inline MS!
        pdf_bytes = _make_digital_pdf([
            {
                "lines": [
                    "UNIVERSITAS NUSANTARA",
                    "TRANSKRIP AKADEMIK",
                    "Nama : BUDI SANTOSO",
                    "Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999",
                    "Program Studi : Ilmu Hukum",
                    "NO MATAKULIAH SKS NILAI",
                    "12 Manajemen Akreditasi Rumah Sakit 2 A",
                    "IPK : 3.50",
                ],
                "color_stamp": True,
            }
        ])
        res = analyze_bytes(pdf_bytes, "course_akred_1p.pdf", "transkrip", "Umum", 8, self.ref)
        self.assertTrue(res["ok"])
        self.assertFalse(res["checks"]["akred_inline_detected"])
        self.assertFalse(res["checks"]["akred_inline_ms"])
        self.assertFalse(any(f["severity"] == "MS" and "Akreditasi" in f["title"] for f in res["findings"]), res["findings"])
        self.assertTrue(any(f["severity"] == "WARN" and f["tms_id"] == "4a" for f in res["findings"]), res["findings"])

    def test_multipage_transkrip_with_inline_akred_and_clean_page2_emits_ms(self):
        pdf_bytes = _make_digital_pdf([
            {
                "lines": [
                    "UNIVERSITAS NUSANTARA",
                    "TRANSKRIP AKADEMIK",
                    "Nama : BUDI SANTOSO",
                    "Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999",
                    "Program Studi : Ilmu Hukum",
                    "Status : Terakreditasi B",
                    "Mata Kuliah : Hukum Pidana SKS 4 Nilai A",
                ],
                "color_stamp": False,
            },
            {
                "lines": [
                    "45 Skripsi 6 A",
                    "Total SKS : 144",
                    "IPK : 3.55",
                    "Dekan Fakultas Hukum",
                ],
                "color_stamp": True,
            },
        ])
        res = analyze_bytes(pdf_bytes, "inline_akred_2p.pdf", "transkrip", "Umum", 8, self.ref)
        self.assertTrue(res["ok"])
        self.assertEqual(res["checks"]["akreditasi_pages"], [])
        self.assertTrue(res["checks"]["akred_inline_detected"])
        self.assertTrue(res["checks"]["akred_inline_ms"])
        self.assertFalse(res["checks"]["has_sparse_extra_page"])
        self.assertFalse(res["checks"]["any_page_blurry"])
        self.assertTrue(
            any(f["severity"] == "MS" and "Akreditasi Inline" in f["title"] for f in res["findings"]),
            res["findings"],
        )
        self.assertFalse(any(f.get("tms_id") == "4a" for f in res["findings"]), res["findings"])

    def test_inline_akred_negation_and_weak_pddikti_clue(self):
        for negated in (
            "Status: Belum Terakreditasi",
            "Tidak Terakreditasi",
            "Non-Terakreditasi",
            "Bukan Terakreditasi BAN-PT",
            "Akreditasi :\nBelum Terakreditasi",
            "Status Akreditasi\n: Belum Terakreditasi",
            "Status Akreditasi\nBelum Terakreditasi",
            "Akreditasi Program Studi\n: Tidak Terakreditasi",
            "Status Akreditasi : Tidak",
            "Status Akreditasi : Belum",
            "Status Akreditasi : -",
            "Status Akreditasi\n: -",
            "Akreditasi Program Studi : Tidak",
            "Akreditasi Program Studi : Belum",
            "Akreditasi Program Studi : -",
            "Akreditasi Program Studi\n: -",
            "Akreditasi Perguruan Tinggi : Tidak",
            "Akreditasi Institusi : -",
            "Not Accredited",
            "Non-Accredited",
            "Not Yet Accredited",
        ):
            self.assertEqual(
                detect_inline_accreditation_strength(f"TRANSKRIP AKADEMIK\n{negated}\nIPK : 3.50"),
                (False, False, ""),
                f"Negated phrase must not trigger inline akred: {negated!r}",
            )
            self.assertEqual(
                detect_inline_accreditation(f"TRANSKRIP AKADEMIK\n{negated}\nIPK : 3.50"),
                (False, ""),
            )

        pdf_neg = _make_digital_pdf([
            {
                "lines": [
                    "UNIVERSITAS NUSANTARA",
                    "TRANSKRIP AKADEMIK",
                    "Nama : BUDI SANTOSO",
                    "Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999",
                    "Program Studi : Ilmu Hukum",
                    "Status: Belum Terakreditasi",
                    "IPK : 3.52",
                ],
                "color_stamp": True,
            }
        ])
        res_neg = analyze_bytes(pdf_neg, "negated_akred_1p.pdf", "transkrip", "Umum", 8, self.ref)
        self.assertFalse(res_neg["checks"]["akred_inline_detected"])
        self.assertFalse(res_neg["checks"]["akred_inline_ms"])
        self.assertFalse(
            any(f["severity"] == "MS" and "Akreditasi" in f["title"] for f in res_neg["findings"]),
            res_neg["findings"],
        )
        self.assertTrue(
            any(f["severity"] == "WARN" and f["tms_id"] == "4a" for f in res_neg["findings"]),
            res_neg["findings"],
        )

        # 1-page PDF with weak PDDIKTI clue without explicit accreditation statement -> WARN 4a (never MS, never mutlak TMS 4a)!
        is_strong, is_any, snip = detect_inline_accreditation_strength(
            "TRANSKRIP AKADEMIK\nCek keaslian ijazah di laman PDDIKTI\nIPK : 3.52"
        )
        self.assertFalse(is_strong)
        self.assertTrue(is_any)
        self.assertIn("PDDIKTI", snip.upper())

        pdf_weak = _make_digital_pdf([
            {
                "lines": [
                    "UNIVERSITAS NUSANTARA",
                    "TRANSKRIP AKADEMIK",
                    "Nama : BUDI SANTOSO",
                    "Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999",
                    "Program Studi : Ilmu Hukum",
                    "IPK : 3.52",
                    "Cek keaslian ijazah di laman PDDIKTI",
                ],
                "color_stamp": True,
            }
        ])
        res_weak = analyze_bytes(pdf_weak, "weak_pddikti_1p.pdf", "transkrip", "Umum", 8, self.ref)
        self.assertTrue(res_weak["checks"]["akred_inline_detected"])
        self.assertFalse(res_weak["checks"]["akred_inline_ms"])
        self.assertTrue(
            any(f["severity"] == "WARN" and f["tms_id"] == "4a" for f in res_weak["findings"]),
            res_weak["findings"],
        )
        self.assertFalse(
            any(f["severity"] == "TMS" and f["tms_id"] == "4a" for f in res_weak["findings"]),
            res_weak["findings"],
        )
        self.assertFalse(
            any(f["severity"] == "MS" and "Akreditasi" in f["title"] for f in res_weak["findings"]),
            res_weak["findings"],
        )

    def test_multipage_inline_akred_with_sparse_or_blurry_page2_downgrades_to_warn(self):
        # 2-page PDF with inline "Terakreditasi B" on Page 1 and nearly empty Page 2 ("...")
        pdf_sparse = _make_digital_pdf([
            {
                "lines": [
                    "UNIVERSITAS NUSANTARA",
                    "TRANSKRIP AKADEMIK",
                    "Nama : BUDI SANTOSO",
                    "Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999",
                    "Program Studi : Ilmu Hukum",
                    "Terakreditasi B",
                    "IPK : 3.52",
                ],
                "color_stamp": True,
            },
            {
                "lines": ["..."],
                "color_banner": True,
            },
        ])
        res_sp = analyze_bytes(pdf_sparse, "inline_sparse_p2.pdf", "transkrip", "Umum", 8, self.ref)
        self.assertTrue(res_sp["checks"]["akred_inline_ms"])
        self.assertTrue(res_sp["checks"]["akred_inline_detected"])
        self.assertTrue(res_sp["checks"]["has_sparse_extra_page"])
        self.assertTrue(
            any(f["severity"] == "WARN" and f["tms_id"] == "4a" for f in res_sp["findings"]),
            res_sp["findings"],
        )
        self.assertFalse(
            any(f["severity"] == "MS" and "Akreditasi" in f["title"] for f in res_sp["findings"]),
            res_sp["findings"],
        )

        # Direct unit check: 2 non-sparse pages where Page 2 is blurry -> any_page_blurry=True -> downgrades to WARN 4a
        from inspector import detect_transkrip_title, _SLTA_SKL_RE, _LEGALISIR_RE

        p1_txt = (
            "UNIVERSITAS NUSANTARA\nTRANSKRIP AKADEMIK\nNama : BUDI SANTOSO\n"
            "Program Studi : Ilmu Hukum\nTerakreditasi B\nIPK : 3.52"
        )
        p2_txt = "Lampiran Tambahan Halaman Kedua Transkrip Nilai Mahasiswa Fakultas Hukum Universitas Nusantara"
        q_ok = {"is_color": True, "color_ratio": 0.05, "is_blurry": False, "blur_score": 200.0, "bottom_stamp": True, "grayscale_bottom_stamp": False}
        q_blur = {"is_color": True, "color_ratio": 0.05, "is_blurry": True, "blur_score": 15.0, "bottom_stamp": False, "grayscale_bottom_stamp": False}
        q_sum = {"any_color": True, "max_color_ratio": 0.05, "all_blurry": False, "min_blur_score": 15.0, "any_bottom_stamp": True, "any_grayscale_bottom_stamp": False}
        f_blur, c_blur, _ = evaluate_s1_transkrip_document(
            full_text=f"{p1_txt}\n{p2_txt}",
            page_texts=[p1_txt, p2_txt],
            pages_info=[{"quality": q_ok}, {"quality": q_blur}],
            page_count=2,
            quality_summary=q_sum,
            formasi="Umum",
            reference=self.ref,
            pdf_sig_info={},
            detect_title_fn=detect_transkrip_title,
            detect_qr_fn=None,
            skl_re=_SLTA_SKL_RE,
            legalisir_re=_LEGALISIR_RE,
        )
        self.assertTrue(c_blur["any_page_blurry"])
        self.assertFalse(c_blur["has_sparse_extra_page"])
        self.assertTrue(any(f["severity"] == "WARN" and f["tms_id"] == "4a" for f in f_blur), f_blur)
        self.assertFalse(any(f["severity"] == "MS" and "Akreditasi Inline" in f["title"] for f in f_blur), f_blur)

    def test_bianglala_multirow_table_isolates_applicant_prodi_or_flags_ambiguous(self):
        # Row 1 (other Prodi) valid 2020-2025, Row 2 (applicant Prodi) expired 2015-2020 -> MUST NOT return "valid"!
        bianglala_expired_row = (
            "service.banpt.or.id/bianglala/bianglala.php\n"
            "Direktori Hasil Akreditasi Program Studi\n"
            "Perguruan Tinggi | Program Studi | Strata | Peringkat | Masa Berlaku\n"
            "Universitas Nusantara | Teknik Mesin | S1 | B | 2020-01-01 s.d. 2025-01-01\n"
            "Universitas Nusantara | Teknik Informatika | S1 | B | 2015-01-01 s.d. 2020-01-01\n"
        )
        r_exp = analyze_accreditation(
            [bianglala_expired_row],
            bianglala_expired_row,
            2,
            tgl_lulus="2023-07-15",
            tahun_lulus="2023",
            ref_prodi="S-1 Teknik Informatika",
            ref_pt="Universitas Nusantara",
        )
        self.assertNotEqual(r_exp["validity_status"], "valid")
        self.assertTrue(r_exp["validity_status"] == "expired_or_mismatch" or r_exp["akred_multi_row_ambiguous"])

        # Applicant's own row valid (2020-01-01 s.d. 2025-01-01) and uniquely isolated -> valid & not ambiguous
        bianglala_valid_row = (
            "service.banpt.or.id/bianglala/bianglala.php\n"
            "Direktori Hasil Akreditasi Program Studi\n"
            "Perguruan Tinggi | Program Studi | Strata | Peringkat | Masa Berlaku\n"
            "Universitas Nusantara | Teknik Mesin | S1 | B | 2015-01-01 s.d. 2020-01-01\n"
            "Universitas Nusantara | Teknik Informatika | S1 | B | 2020-01-01 s.d. 2025-01-01\n"
        )
        r_ok = analyze_accreditation(
            [bianglala_valid_row],
            bianglala_valid_row,
            2,
            tgl_lulus="2023-07-15",
            tahun_lulus="2023",
            ref_prodi="S-1 Teknik Informatika",
            ref_pt="Universitas Nusantara",
        )
        self.assertEqual(r_ok["validity_status"], "valid")
        self.assertFalse(r_ok["akred_multi_row_ambiguous"])

        # Multi-row Bianglala table where applicant Prodi cannot be isolated (e.g. missing/unmatched ref_prodi) -> akred_multi_row_ambiguous=True
        r_ambig = analyze_accreditation(
            [bianglala_valid_row],
            bianglala_valid_row,
            2,
            tgl_lulus="2023-07-15",
            tahun_lulus="2023",
            ref_prodi="S-1 Sistem Informasi",
            ref_pt="Universitas Nusantara",
        )
        self.assertTrue(r_ambig["akred_multi_row_ambiguous"])
        self.assertNotEqual(r_ambig["validity_status"], "valid")

        # Critical #1a: Single-Prodi SK renewal history immediately below "Program Studi : Ilmu Hukum" keeps 2nd+ SK rows!
        single_prodi_history_direct = (
            "PDDIKTI - Riwayat Akreditasi\n"
            "Program Studi : Ilmu Hukum\n"
            "123/SK/BAN-PT/2015 | B | 2015-01-01 s.d. 2020-01-01\n"
            "456/SK/BAN-PT/2020 | Unggul | 2020-06-01 s.d. 2025-06-01\n"
        )
        r_hist_valid = analyze_accreditation(
            [single_prodi_history_direct],
            single_prodi_history_direct,
            2,
            tgl_lulus="2023-07-15",
            tahun_lulus="2023",
            ref_prodi="S-1 Ilmu Hukum",
            ref_pt="Universitas Nusantara",
        )
        self.assertEqual(r_hist_valid["validity_status"], "valid")
        self.assertFalse(r_hist_valid["akred_multi_row_ambiguous"])
        r_hist_jeda = analyze_accreditation(
            [single_prodi_history_direct],
            single_prodi_history_direct,
            2,
            tgl_lulus="2020-03-15",
            tahun_lulus="2020",
            ref_prodi="S-1 Ilmu Hukum",
            ref_pt="Universitas Nusantara",
        )
        self.assertEqual(r_hist_jeda["validity_status"], "jeda")
        self.assertFalse(r_hist_jeda["akred_multi_row_ambiguous"])

        # Critical #1b: Single-Prodi SK history with table header + SK boilerplate words ("Masih Aktif", "Terbit", "Penetapan", etc.)
        single_prodi_history_boilerplate = (
            "PDDIKTI - Riwayat Akreditasi Program Studi\n"
            "Program Studi : Ilmu Hukum\n"
            "Surat Keterangan | Periode | Status | Mulai | Berakhir\n"
            "123/SK/BAN-PT/2015 | B | Terbit 2015 | 2015-01-01 s.d. 2020-01-01\n"
            "456/SK/BAN-PT/2020 | Unggul | Masih Aktif Ditetapkan Penetapan | 2020-01-01 s.d. 2025-01-01\n"
        )
        r_hist_bp = analyze_accreditation(
            [single_prodi_history_boilerplate],
            single_prodi_history_boilerplate,
            2,
            tgl_lulus="2023-07-15",
            tahun_lulus="2023",
            ref_prodi="S-1 Ilmu Hukum",
            ref_pt="Universitas Nusantara",
        )
        self.assertEqual(r_hist_bp["validity_status"], "valid")
        self.assertFalse(r_hist_bp["akred_multi_row_ambiguous"])

        # Critical #2: Pipe-delimited Bianglala must NOT fall through to substring/Fakultas match!
        for other_row_prodi, own_prodi, ref_p in (
            ("Manajemen Informatika", "Manajemen", "S-1 Manajemen"),
            ("Ilmu Administrasi Publik", "Administrasi Publik", "S-1 Administrasi Publik"),
            ("Komputerisasi Akuntansi", "Akuntansi", "S-1 Akuntansi"),
            ("Hukum Kesehatan", "Hukum", "S-1 Hukum"),
        ):
            tbl = (
                "service.banpt.or.id/bianglala/bianglala.php\n"
                "Direktori Hasil Akreditasi Program Studi\n"
                f"Universitas Nusantara | {other_row_prodi} | S1 | B | 2020-01-01 s.d. 2025-01-01\n"
                f"Universitas Nusantara | {own_prodi} | S1 | B | 2015-01-01 s.d. 2020-01-01\n"
            )
            r_iso = analyze_accreditation(
                [tbl], tbl, 2, tgl_lulus="2023-07-15", tahun_lulus="2023", ref_prodi=ref_p, ref_pt="Universitas Nusantara"
            )
            self.assertEqual(
                r_iso["validity_status"],
                "expired_or_mismatch",
                f"Leaked valid range from {other_row_prodi!r} into {ref_p!r}: {r_iso}",
            )
            self.assertFalse(r_iso["akred_multi_row_ambiguous"])

        # Critical #2b: Fakultas column containing applicant's Prodi words must NOT match wrong row!
        tbl_fak = (
            "service.banpt.or.id/bianglala/bianglala.php\n"
            "Direktori Hasil Akreditasi Program Studi\n"
            "Universitas Nusantara | Fakultas Ilmu Hukum | Teknik Mesin | S1 | B | 2020-01-01 s.d. 2025-01-01\n"
            "Universitas Nusantara | Fakultas Ilmu Hukum | Ilmu Hukum | S1 | B | 2015-01-01 s.d. 2020-01-01\n"
        )
        r_fak = analyze_accreditation(
            [tbl_fak], tbl_fak, 2, tgl_lulus="2023-07-15", tahun_lulus="2023", ref_prodi="S-1 Ilmu Hukum", ref_pt="Universitas Nusantara"
        )
        self.assertEqual(r_fak["validity_status"], "expired_or_mismatch", r_fak)
        self.assertFalse(r_fak["akred_multi_row_ambiguous"])

        # Important #2a: Two separate single-Prodi pages ("Ilmu Hukum" & "Hukum") must not falsely trigger multi-row ambiguity
        p_ih_1 = (
            "BADAN AKREDITASI NASIONAL PERGURUAN TINGGI\n"
            "SERTIFIKAT AKREDITASI PROGRAM STUDI\n"
            "Program Studi : Ilmu Hukum\n"
            "berlaku sejak tanggal 10 Januari 2015 sampai dengan 10 Januari 2020\n"
        )
        p_ih_2 = (
            "BADAN AKREDITASI NASIONAL PERGURUAN TINGGI\n"
            "SERTIFIKAT AKREDITASI PROGRAM STUDI\n"
            "Program Studi : Hukum\n"
            "berlaku sejak tanggal 10 Januari 2020 sampai dengan 10 Januari 2025\n"
            "Ditetapkan tanggal 10 Januari 2020 dan berlaku s.d. 10 Januari 2025\n"
        )
        r_two_single = analyze_accreditation(
            [p_ih_1, p_ih_2],
            f"{p_ih_1}\n{p_ih_2}",
            3,
            tgl_lulus="2023-07-15",
            tahun_lulus="2023",
            ref_prodi="S-1 Ilmu Hukum",
            ref_pt="Universitas Nusantara",
        )
        self.assertEqual(r_two_single["validity_status"], "valid")
        self.assertFalse(r_two_single["akred_multi_row_ambiguous"])

        # Important #2b: If ANY Prodi page sets akred_multi_row_ambiguous=True, another page MUST NOT mask it to "valid"
        p_valid_p1 = (
            "BADAN AKREDITASI NASIONAL PERGURUAN TINGGI\n"
            "SERTIFIKAT AKREDITASI PROGRAM STUDI\n"
            "Program Studi : Ilmu Hukum\n"
            "berlaku sejak tanggal 10 Januari 2020 sampai dengan 10 Januari 2025\n"
        )
        p_ambig_p2 = (
            "service.banpt.or.id/bianglala/bianglala.php\n"
            "Direktori Hasil Akreditasi Program Studi\n"
            "Universitas Nusantara | Teknik Mesin | S1 | B | 2020-01-01 s.d. 2025-01-01\n"
            "Universitas Nusantara | Akuntansi | S1 | B | 2015-01-01 s.d. 2020-01-01\n"
        )
        r_mixed_ambig = analyze_accreditation(
            [p_valid_p1, p_ambig_p2],
            f"{p_valid_p1}\n{p_ambig_p2}",
            3,
            tgl_lulus="2023-07-15",
            tahun_lulus="2023",
            ref_prodi="S-1 Ilmu Hukum",
            ref_pt="Universitas Nusantara",
        )
        self.assertTrue(r_mixed_ambig["akred_multi_row_ambiguous"])
        self.assertNotEqual(r_mixed_ambig["validity_status"], "valid")
        self.assertEqual(r_mixed_ambig["validity_status"], "unverified")

        # Round 2 Critical: Stacked non-pipe multi-Prodi table must NEVER leak other Prodis' valid ranges!
        stacked_multi_prodi = (
            "service.banpt.or.id/bianglala/bianglala.php\n"
            "Program Studi\n"
            "Strata\n"
            "Peringkat\n"
            "Masa Berlaku\n"
            "Teknik Mesin\n"
            "S1\n"
            "B\n"
            "2020-01-01 s.d. 2025-01-01\n"
            "Ilmu Hukum\n"
            "S1\n"
            "B\n"
            "2015-01-01 s.d. 2020-01-01\n"
        )
        r_stacked = analyze_accreditation(
            [stacked_multi_prodi],
            stacked_multi_prodi,
            2,
            tgl_lulus="2023-07-15",
            tahun_lulus="2023",
            ref_prodi="S-1 Ilmu Hukum",
            ref_pt="Universitas Nusantara",
        )
        self.assertNotEqual(r_stacked["validity_status"], "valid", r_stacked)
        self.assertTrue(r_stacked["akred_multi_row_ambiguous"], r_stacked)

        # Also when ref_prodi is empty on a stacked non-pipe multi-Prodi table -> fails closed
        r_stacked_empty_ref = analyze_accreditation(
            [stacked_multi_prodi],
            stacked_multi_prodi,
            2,
            tgl_lulus="2023-07-15",
            tahun_lulus="2023",
            ref_prodi="",
            ref_pt="Universitas Nusantara",
        )
        self.assertNotEqual(r_stacked_empty_ref["validity_status"], "valid", r_stacked_empty_ref)
        self.assertTrue(r_stacked_empty_ref["akred_multi_row_ambiguous"], r_stacked_empty_ref)

        # Also 2-line stacked non-pipe rows (no S1/B lines between Prodi and range) must isolate row 2 and not borrow idx-1
        stacked_2line = (
            "service.banpt.or.id/bianglala/bianglala.php\n"
            "Program Studi\n"
            "Teknik Mesin\n"
            "2020-01-01 s.d. 2025-01-01\n"
            "Ilmu Hukum\n"
            "2015-01-01 s.d. 2020-01-01\n"
        )
        r_st2 = analyze_accreditation(
            [stacked_2line],
            stacked_2line,
            2,
            tgl_lulus="2023-07-15",
            tahun_lulus="2023",
            ref_prodi="S-1 Ilmu Hukum",
            ref_pt="Universitas Nusantara",
        )
        self.assertEqual(r_st2["validity_status"], "expired_or_mismatch", r_st2)
        self.assertFalse(r_st2["akred_multi_row_ambiguous"])

        # Round 3 #1: >=4 boilerplate/SK/strata/grade lines between preceding Prodi and its range must STILL block idx-1 borrow
        stacked_deep_4plus = (
            "service.banpt.or.id/bianglala/bianglala.php\n"
            "Program Studi\n"
            "Teknik Mesin\n"
            "S1\n"
            "1234/SK/BAN-PT/Akred/S/I/2020\n"
            "B\n"
            "Masih Berlaku\n"
            "2020-01-01 s.d. 2025-01-01\n"
            "Ilmu Hukum\n"
            "S1\n"
            "5678/SK/BAN-PT/Akred/S/I/2015\n"
            "B\n"
            "Kedaluwarsa\n"
            "2015-01-01 s.d. 2020-01-01\n"
        )
        r_deep = analyze_accreditation(
            [stacked_deep_4plus],
            stacked_deep_4plus,
            2,
            tgl_lulus="2023-07-15",
            tahun_lulus="2023",
            ref_prodi="S-1 Ilmu Hukum",
            ref_pt="Universitas Nusantara",
        )
        self.assertNotEqual(r_deep["validity_status"], "valid", r_deep)
        self.assertTrue(r_deep["akred_multi_row_ambiguous"], r_deep)

        # Round 3 #2: ref_prodi="" with multiple explicit "Program Studi : ..." headers must fail closed
        multi_explicit_hdrs = (
            "service.banpt.or.id/bianglala/bianglala.php\n"
            "Program Studi : Teknik Mesin\n"
            "2020-01-01 s.d. 2025-01-01\n"
            "Program Studi : Ilmu Hukum\n"
            "2015-01-01 s.d. 2020-01-01\n"
        )
        r_multi_hdr_empty = analyze_accreditation(
            [multi_explicit_hdrs],
            multi_explicit_hdrs,
            2,
            tgl_lulus="2023-07-15",
            tahun_lulus="2023",
            ref_prodi="",
            ref_pt="Universitas Nusantara",
        )
        self.assertNotEqual(r_multi_hdr_empty["validity_status"], "valid", r_multi_hdr_empty)
        self.assertTrue(r_multi_hdr_empty["akred_multi_row_ambiguous"], r_multi_hdr_empty)

    def test_grad_date_exact_flag_and_extra_labels(self):
        self.assertEqual(extract_graduation_date_from_transkrip("Lulus pada tanggal : 14 Agustus 2023"), "2023-08-14")
        self.assertEqual(extract_graduation_date_from_transkrip("Graduated on: 20 July 2024"), "2024-07-20")
        self.assertEqual(extract_graduation_date_from_transkrip("Graduated date : 05 August 2022"), "2022-08-05")

        from inspector import detect_transkrip_title, _SLTA_SKL_RE, _LEGALISIR_RE

        q_ok = {"is_color": True, "color_ratio": 0.05, "is_blurry": False, "blur_score": 200.0, "bottom_stamp": True, "grayscale_bottom_stamp": False}
        q_sum = {"any_color": True, "max_color_ratio": 0.05, "all_blurry": False, "min_blur_score": 200.0, "any_bottom_stamp": True, "any_grayscale_bottom_stamp": False}
        ak_txt = (
            "BADAN AKREDITASI NASIONAL PERGURUAN TINGGI\n"
            "SERTIFIKAT AKREDITASI\nUniversitas Nusantara\n"
            "berlaku sejak tanggal 01 Januari 2020 sampai dengan 01 Januari 2025"
        )
        tr_no_grad = "UNIVERSITAS NUSANTARA\nTRANSKRIP AKADEMIK\nProgram Studi : Ilmu Hukum\nIPK : 3.55"
        _, c_yr, _ = evaluate_s1_transkrip_document(
            full_text=f"{tr_no_grad}\n{ak_txt}",
            page_texts=[tr_no_grad, ak_txt],
            pages_info=[{"quality": q_ok}, {"quality": q_ok}],
            page_count=2,
            quality_summary=q_sum,
            formasi="Umum",
            reference={"perguruan_tinggi": "Universitas Nusantara", "prodi": "S-1 Ilmu Hukum", "ipk": "3.55", "tahun_lulus": "2023"},
            pdf_sig_info={},
            detect_title_fn=detect_transkrip_title,
            detect_qr_fn=None,
            skl_re=_SLTA_SKL_RE,
            legalisir_re=_LEGALISIR_RE,
        )
        self.assertFalse(c_yr["akred_grad_exact"])
        self.assertEqual(c_yr["akred_grad_used"], "2023")

        tr_exact = f"{tr_no_grad}\nLulus pada tanggal : 14 Agustus 2023"
        _, c_ex, _ = evaluate_s1_transkrip_document(
            full_text=f"{tr_exact}\n{ak_txt}",
            page_texts=[tr_exact, ak_txt],
            pages_info=[{"quality": q_ok}, {"quality": q_ok}],
            page_count=2,
            quality_summary=q_sum,
            formasi="Umum",
            reference={"perguruan_tinggi": "Universitas Nusantara", "prodi": "S-1 Ilmu Hukum", "ipk": "3.55", "tahun_lulus": "2023"},
            pdf_sig_info={},
            detect_title_fn=detect_transkrip_title,
            detect_qr_fn=None,
            skl_re=_SLTA_SKL_RE,
            legalisir_re=_LEGALISIR_RE,
        )
        self.assertTrue(c_ex["akred_grad_exact"])
        self.assertEqual(c_ex["akred_grad_used"], "2023-08-14")

    def test_detect_non_s1_jenjang_on_transcript(self):
        self.assertEqual(detect_non_s1_jenjang("Program Diploma IV (D-IV) / Sarjana Terapan"), "D-IV")
        self.assertEqual(detect_non_s1_jenjang("Diploma III (D-III) Keperawatan"), "D-III")
        self.assertEqual(detect_non_s1_jenjang("Program D4 Teknik Informatika"), "D-IV")
        self.assertEqual(detect_non_s1_jenjang("Program D3 Keperawatan"), "D-III")
        self.assertEqual(detect_non_s1_jenjang("Ahli Madya (A.Md.Kom)"), "D-III")
        self.assertEqual(detect_non_s1_jenjang("Program Magister (S-2) Ilmu Hukum"), "S-2")
        self.assertEqual(detect_non_s1_jenjang("Program Sarjana (S-1) Ilmu Hukum"), "")
        self.assertEqual(detect_non_s1_jenjang("Jenjang : Sarjana\nProgram Studi : Ilmu Hukum"), "")

        pdf_div = _make_digital_pdf([
            {
                "lines": [
                    "POLITEKNIK NEGERI BANDUNG",
                    "TRANSKRIP AKADEMIK",
                    "Nama : BUDI SANTOSO",
                    "Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999",
                    "Program Diploma IV (D-IV) / Sarjana Terapan",
                    "Program Studi : Teknik Informatika",
                    "Terakreditasi Unggul",
                    "IPK : 3.55",
                ],
                "color_stamp": True,
            }
        ])
        res_div = analyze_bytes(pdf_div, "div_transkrip.pdf", "transkrip", "Umum", 8, self.ref)
        self.assertEqual(res_div["checks"]["non_s1_jenjang_found"], "D-IV")
        self.assertTrue(
            any(f["severity"] == "WARN" and f["tms_id"] == "3p" for f in res_div["findings"]),
            res_div["findings"],
        )

        pdf_s1 = _make_digital_pdf([
            {
                "lines": [
                    "UNIVERSITAS NUSANTARA",
                    "TRANSKRIP AKADEMIK",
                    "Nama : BUDI SANTOSO",
                    "Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999",
                    "Program Sarjana (S-1)",
                    "Program Studi : Ilmu Hukum",
                    "Terakreditasi Unggul",
                    "IPK : 3.55",
                ],
                "color_stamp": True,
            }
        ])
        res_s1 = analyze_bytes(pdf_s1, "s1_transkrip.pdf", "transkrip", "Umum", 8, self.ref)
        self.assertEqual(res_s1["checks"]["non_s1_jenjang_found"], "")
        self.assertFalse(any(f.get("tms_id") == "3p" for f in res_s1["findings"]), res_s1["findings"])

    def test_classify_transkrip_pages_ignores_inline_accreditation_notes_and_keeps_valid_proofs(self):
        # 1. Inline BAN-PT note on transcript whose title was missed by OCR (only MATAKULIAH SKS NILAI table)
        p_tr_notitle = (
            "UNIVERSITAS PEMBANGUNAN NASIONAL VETERAN YOGYAKARTA\n"
            "Program Studi : TEKNIK PERMINYAKAN\n"
            "Status : TERAKREDITASI Berdasarkan Keputusan BAN-PT No. 2533/SK/BAN-PT/Akred/S/VII/2019\n"
            "NO MATAKULIAH SKS NILAI\n"
            "1 Fisika Dasar 3 C"
        )
        self.assertEqual(classify_transkrip_pages([p_tr_notitle]), {"transkrip_pages": [0], "akreditasi_pages": []})

        # 2. Inline transcript notes with full BAN-PT name, validity dates, LAM-PTKes, PDDIKTI, or prose Sertifikat Akreditasi
        for inline_note in (
            "Terakreditasi A oleh Badan Akreditasi Nasional Perguruan Tinggi (BAN-PT), berlaku sejak tanggal 10 Mei 2019 sampai dengan 10 Mei 2024",
            "Status Akreditasi : Baik Sekali berdasarkan SK LAM-PTKes No. 0123/LAM-PTKes/Akr/Sar/III/2022",
            "Terdaftar pada Pangkalan Data Pendidikan Tinggi (PDDIKTI) | Status Akreditasi : Unggul",
            "Terakreditasi B berdasarkan Sertifikat Akreditasi BAN-PT No. 1234/SK/BAN-PT/Akred/S/V/2020",
        ):
            p_tr = f"TRANSKRIP AKADEMIK\nNama : BUDI\n{inline_note}\nMata Kuliah SKS Nilai\nIPK : 3.55"
            self.assertEqual(
                classify_transkrip_pages([p_tr]),
                {"transkrip_pages": [0], "akreditasi_pages": []},
                f"Should not classify inline transcript note as accreditation page: {inline_note}",
            )

        # 3. 2-page Transcript ONLY (Page 1 has inline BAN-PT SK note, Page 2 is grade continuation) -> NO akreditasi_pages!
        p_tr_p2 = "45 Skripsi 6 A\nTotal SKS : 144\nIPK : 3.52\nDekan Fakultas"
        self.assertEqual(
            classify_transkrip_pages([p_tr_notitle, p_tr_p2]),
            {"transkrip_pages": [0, 1], "akreditasi_pages": []},
        )

        # 4. Page 1 Transcript (with inline Prodi SK BAN-PT without dates) + Page 2 valid PT-only BAN-PT cert:
        # Page 1 must NOT leak into akreditasi_pages and poison Prodi validity!
        pdf_tr_plus_pt = _make_digital_pdf([
            {
                "lines": [
                    "UNIVERSITAS NUSANTARA BANDUNG",
                    "TRANSKRIP AKADEMIK",
                    "Nama : BUDI SANTOSO",
                    "Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999",
                    "Program Studi : Ilmu Hukum",
                    "Status : TERAKREDITASI Berdasarkan Keputusan BAN-PT No. 2533/SK/BAN-PT/Akred/S/VII/2019",
                    "Tanggal Lulus : 24 Juli 2024",
                    "NO MATAKULIAH SKS NILAI",
                    "1 Pengantar Ilmu Hukum 4 A",
                    "Indeks Prestasi Kumulatif (IPK) : 3.52",
                    "Dekan Fakultas Hukum",
                ],
                "color_stamp": True,
            },
            {
                "lines": [
                    "BADAN AKREDITASI NASIONAL PERGURUAN TINGGI",
                    "SERTIFIKAT AKREDITASI",
                    "Berdasarkan Keputusan BAN-PT No. 1050/SK/BAN-PT/Akred/PT/XII/2021 menyatakan bahwa",
                    "Universitas Nusantara Bandung memenuhi syarat peringkat Akreditasi Baik Sekali",
                    "Sertifikat akreditasi perguruan tinggi ini berlaku",
                    "sejak tanggal 21 - Desember - 2021 sampai dengan 25 - Desember - 2026.",
                ],
                "color_banner": True,
            },
        ])
        ref_ok = {**self.ref, "perguruan_tinggi": "Universitas Nusantara Bandung"}
        r_ok = analyze_bytes(pdf_tr_plus_pt, "tr_inline_plus_pt_cert.pdf", "transkrip", "Umum", 8, ref_ok)
        self.assertEqual(r_ok["checks"]["transkrip_pages"], [0])
        self.assertEqual(r_ok["checks"]["akreditasi_pages"], [1])
        self.assertTrue(r_ok["checks"]["akred_pt_ok"])
        self.assertFalse(r_ok["checks"]["akred_prodi_ok"])
        self.assertEqual(r_ok["checks"]["akred_validity"], "valid")
        self.assertFalse(any(f["severity"] in ("TMS", "WARN") for f in r_ok["findings"]), r_ok["findings"])

        # 5. Separate page Surat Keterangan Akreditasi mentioning student's Tanggal Lulus -> stays strictly in akreditasi_pages!
        p_suket_akred = (
            "SURAT KETERANGAN AKREDITASI\n"
            "Nama : BUDI SANTOSO\n"
            "Program Studi : Ilmu Hukum\n"
            "Tanggal Lulus : 24 Juli 2024\n"
            "Terakreditasi B berdasarkan Keputusan BAN-PT No. 2345/SK/BAN-PT/Akred/S/VI/2020\n"
            "berlaku sejak tanggal 15 Juni 2020 sampai dengan 15 Juni 2025."
        )
        self.assertEqual(
            classify_transkrip_pages(["TRANSKRIP AKADEMIK\nNama : BUDI\nIPK : 3.52", p_suket_akred]),
            {"transkrip_pages": [0], "akreditasi_pages": [1]},
        )

        # 6. Genuine 1-page collage with pasted Bianglala BAN-PT screenshot -> recognized in BOTH lists
        p_collage = (
            "TRANSKRIP AKADEMIK\nNama : BUDI\nMata Kuliah SKS Nilai\nIPK : 3.52\n"
            "service.banpt.or.id/bianglala/bianglala.php\n"
            "Direktori Hasil Akreditasi Program Studi | Tanggal Kedaluwarsa : 2026-05-10"
        )
        self.assertEqual(
            classify_transkrip_pages([p_collage]),
            {"transkrip_pages": [0], "akreditasi_pages": [0]},
        )

    def test_accreditation_only_pdf_without_transkrip_triggers_tms_2m(self):
        # Exact reproduction of 1-page PDDIKTI Universitas Telkom PDF with no Transkrip Nilai
        pdf_pddikti_only = _make_digital_pdf([
            {
                "lines": [
                    "Pangkalan Data Pendidikan Tinggi",
                    "Tentang PDDikti | Kebijakan Privasi",
                    "Universitas Telkom",
                    "Kota Bandung Prov. Jawa Barat",
                    "Kode : 041057",
                    "No SK Pendirian : 309/E/O/2013",
                    "Tanggal SK Pendirian : 14 Agustus 2013",
                    "Akreditasi : Unggul",
                    "Biaya Kuliah : Rp0 - 25.000.000",
                    "Tanggal Berdiri : 16 Januari 2007",
                    "Program Studi : S-1 Seni Rupa",
                ],
                "color_banner": True,
            }
        ])
        ref_telkom = {
            "nama": "IHZA AHMAD ABROR AMRULLAH",
            "tgl_lahir": "2002-04-15",
            "ipk": "3.65",
            "prodi": "S-1 SENI RUPA",
            "perguruan_tinggi": "Universitas Telkom",
            "tgl_lulus": "2025-07-28",
            "tahun_lulus": "2025",
        }
        res = analyze_bytes(pdf_pddikti_only, "pddikti_only.pdf", "transkrip", "Umum", 8, ref_telkom)
        self.assertTrue(res["ok"])
        self.assertTrue(res["checks"]["transkrip_missing"])
        self.assertEqual(res["checks"]["transkrip_pages"], [])
        self.assertEqual(res["checks"]["akreditasi_pages"], [0])
        # Primary finding MUST be TMS 2o ("Transkrip Nilai Tidak Terlampir (Hanya Bukti Akreditasi)")
        self.assertEqual(res["findings"][0]["severity"], "TMS")
        self.assertEqual(res["findings"][0]["tms_id"], "2o")
        # Must NOT emit secondary TMS codes (4b/3d/3i) or bogus Transkrip-page findings / DOB mismatch
        tms_ids = [f["tms_id"] for f in res["findings"] if f.get("tms_id")]
        self.assertEqual(tms_ids, ["2o"], res["findings"])
        self.assertFalse(res["cross_check"]["has_mismatch"], res["cross_check"])
        self.assertEqual(res["identity"]["tgl_lahir"], "")
        for forbidden in (
            "IPK Tidak Terbaca",
            "Judul 'Transkrip Nilai",
            "Scan Berwarna Terdeteksi pada Transkrip",
            "Toleransi Tanpa Cap Basah",
            "Beda Tanggal Lahir",
        ):
            self.assertFalse(
                any(forbidden in f["title"] for f in res["findings"]),
                f"Unexpected finding containing {forbidden!r}: {res['findings']}",
            )
        # Visual highlights MUST include prominent red 2o banner on page 0
        self.assertTrue(
            any(
                h["category"] == "page_banner" and h["severity"] == "TMS" and "2o" in h["label"].lower()
                for h in (res.get("highlights") or [])
            ),
            res.get("highlights"),
        )

        # Multi-page Akreditasi-only PDF (PT cert + Prodi cert, no Transkrip) -> also TMS 2m
        pdf_2p_akred_only = _make_digital_pdf([
            {
                "lines": [
                    "BADAN AKREDITASI NASIONAL PERGURUAN TINGGI",
                    "SERTIFIKAT AKREDITASI",
                    "Berdasarkan Keputusan BAN-PT No. 1050/SK/BAN-PT/Akred/PT/XII/2021 menyatakan bahwa",
                    "Universitas Telkom memenuhi syarat peringkat Akreditasi Unggul",
                    "berlaku sejak tanggal 21 Desember 2021 sampai dengan 21 Desember 2026.",
                ],
                "color_banner": True,
            },
            {
                "lines": [
                    "BADAN AKREDITASI NASIONAL PERGURUAN TINGGI",
                    "SERTIFIKAT AKREDITASI PROGRAM STUDI",
                    "Berdasarkan Keputusan BAN-PT No. 2050/SK/BAN-PT/Akred/S/V/2022 menyatakan bahwa",
                    "Program Studi Seni Rupa pada Program Sarjana Universitas Telkom terakreditasi Baik Sekali",
                    "berlaku sejak tanggal 10 Mei 2022 sampai dengan 10 Mei 2027.",
                ],
                "color_banner": True,
            },
        ])
        res2 = analyze_bytes(pdf_2p_akred_only, "akred_only_2p.pdf", "transkrip", "Umum", 8, ref_telkom)
        self.assertTrue(res2["checks"]["transkrip_missing"])
        self.assertEqual(res2["checks"]["transkrip_pages"], [])
        self.assertEqual(res2["checks"]["akreditasi_pages"], [0, 1])
        self.assertEqual(res2["findings"][0]["severity"], "TMS")
        self.assertEqual(res2["findings"][0]["tms_id"], "2o")

        # Safety guard: blurry 1-page transcript mentioning BAN-PT + residual "TRANSKRIP" / "SKS" MUST NOT trigger 2o!
        pdf_blurry_tr = _make_digital_pdf([
            {
                "lines": [
                    "UNIVERSITAS NUSANTARA",
                    "TRANSKRIP",
                    "Terakreditasi B berdasarkan Keputusan BAN-PT No. 123/SK/BAN-PT/Akred/S/V/2020",
                    "Total Kredit 144 SKS",
                ],
                "color_stamp": True,
            }
        ])
        res3 = analyze_bytes(pdf_blurry_tr, "blurry_tr.pdf", "transkrip", "Umum", 8, ref_telkom)
        self.assertFalse(res3["checks"]["transkrip_missing"])
        self.assertFalse(any(f.get("tms_id") in ("2o", "2m") for f in res3["findings"]), res3["findings"])

    def test_transkrip_standar_kompetensi_utama_triggers_tms_3g(self):
        pdf_sku = _make_digital_pdf([
            {
                "lines": [
                    "UNIVERSITAS NUSANTARA",
                    "TRANSKRIP STANDAR KOMPETENSI UTAMA",
                    "Nama : BUDI SANTOSO",
                    "Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999",
                    "Program Studi : Ilmu Hukum",
                    "Indeks Prestasi Kumulatif (IPK) : 3.52",
                    "Dekan Fakultas Hukum",
                ],
                "color_stamp": True,
            },
            {
                "lines": [
                    "BADAN AKREDITASI NASIONAL PERGURUAN TINGGI",
                    "SERTIFIKAT AKREDITASI",
                    "Keputusan BAN-PT No. 1050/SK/BAN-PT/Akred/PT/XII/2021",
                    "berlaku sejak tanggal 21 Desember 2021 sampai dengan 25 Desember 2026",
                ],
                "color_banner": True,
            },
        ])
        res = analyze_bytes(pdf_sku, "transkrip_sku.pdf", "transkrip", "Umum", 8, self.ref)
        self.assertTrue(res["ok"])
        self.assertTrue(res["checks"]["standar_kompetensi_utama"])
        self.assertTrue(
            any(f["severity"] == "TMS" and f["tms_id"] == "3g" for f in res["findings"]),
            res["findings"],
        )
        self.assertTrue(
            any(
                h["category"] == "skl_rapor" and h["severity"] == "TMS" and "3g" in h["label"].lower()
                for h in (res.get("highlights") or [])
            ),
            res.get("highlights"),
        )

    def test_final_review_inline_empty_inprogress_course_row_not_strong_ms(self):
        # Important #1: Empty/in-progress labels and course rows must NEVER become akred_inline_ms=True,
        # while genuine wrapped labels like "Status Akreditasi :\nTerakreditasi B" and "Akreditasi Program Studi :\nUnggul" still pass.
        for valid_wrapped in (
            "Status Akreditasi :\nTerakreditasi B",
            "Akreditasi Program Studi :\nUnggul",
            "Akreditasi Program Studi :\nBaik Sekali",
            "Akreditasi Program Studi BAN-PT No. 123/2020",
            "Akreditasi Institusi Perguruan Tinggi : Unggul",
        ):
            txt = f"TRANSKRIP NILAI\n{valid_wrapped}\nIPK : 3.50"
            self.assertEqual(
                detect_inline_accreditation_strength(txt)[:2],
                (True, True),
                f"Valid inline accreditation must still be strong MS: {valid_wrapped!r}",
            )

        for bogus in (
            "Status Akreditasi :",
            "Status Akreditasi",
            "Akreditasi Program Studi :",
            "Akreditasi Program Studi",
            "Accreditation :",
            "Accreditation Status :",
            "No. Akreditasi :",
            "SK Akreditasi :",
            "Status Akreditasi :\nIPK : 3.50",
            "No. Akreditasi :\nIPK : 3.50",
            "Akreditasi Program Studi : Dalam Proses",
            "Status Akreditasi : Dalam Proses",
            "Status Akreditasi : Sedang Proses",
            "Akreditasi : Menunggu Proses",
            "Accreditation : On Process",
            "Accreditation Status : In Progress",
            "Akreditasi : Pending",
            "Status Akreditasi :\nDalam Proses",
            "Akreditasi Program Studi :\nDalam Proses",
            "12 Sistem Akreditasi Perguruan Tinggi 2 A",
            "12 Manajemen Akreditasi Rumah Sakit 2 A",
        ):
            txt = f"TRANSKRIP NILAI\n{bogus}\nIPK : 3.50"
            self.assertEqual(
                detect_inline_accreditation_strength(txt),
                (False, False, ""),
                f"Unfilled/in-progress/course row must NOT trigger inline accreditation: {bogus!r}",
            )

        # End-to-end 1-page PDFs with in-progress / empty / course row must flag TMS 4a, NOT MS!
        for line in (
            "Status Akreditasi :",
            "Akreditasi Program Studi : Dalam Proses",
            "12 Sistem Akreditasi Perguruan Tinggi 2 A",
        ):
            pdf_bytes = _make_digital_pdf([
                {
                    "lines": [
                        "UNIVERSITAS NUSANTARA",
                        "TRANSKRIP AKADEMIK",
                        "Nama : BUDI SANTOSO",
                        "Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999",
                        "Program Studi : Ilmu Hukum",
                        line,
                        "IPK : 3.55",
                    ],
                    "color_stamp": True,
                }
            ])
            res = analyze_bytes(pdf_bytes, "false_inline_1p.pdf", "transkrip", "Umum", 8, self.ref)
            self.assertFalse(res["checks"]["akred_inline_ms"], (line, res["checks"]))
            self.assertFalse(res["checks"]["akred_inline_detected"], (line, res["checks"]))
            self.assertFalse(
                any(f["severity"] == "MS" and "Akreditasi" in f["title"] for f in res["findings"]),
                (line, res["findings"]),
            )
            self.assertTrue(
                any(f["severity"] == "WARN" and f["tms_id"] == "4a" for f in res["findings"]),
                (line, res["findings"]),
            )

    def test_final_review_single_prodi_cert_substring_and_fakultas_do_not_false_match(self):
        # Important #2: Single-Prodi cert "Manajemen Informatika" must NOT match ref_prodi="S-1 Manajemen" via joined_hit!
        cert_mi = (
            "BADAN AKREDITASI NASIONAL PERGURUAN TINGGI\n"
            "SERTIFIKAT AKREDITASI PROGRAM STUDI\n"
            "2345/SK/BAN-PT/Akred/S/I/2021\n"
            "Program Studi : Manajemen Informatika\n"
            "Peringkat : Unggul\n"
            "berlaku sejak tanggal 10 Januari 2021 sampai dengan 10 Januari 2026"
        )
        r_mi = analyze_accreditation(
            [cert_mi],
            cert_mi,
            2,
            tgl_lulus="2023-07-15",
            tahun_lulus="2023",
            ref_prodi="S-1 Manajemen",
        )
        self.assertTrue(r_mi["akred_prodi_checked"])
        self.assertIs(r_mi["akred_prodi_matches_ref"], False, r_mi)

        # Fakultas Ilmu Hukum + Program Studi : Teknik Mesin must NOT match ref_prodi="S-1 Ilmu Hukum"
        cert_fak = (
            "BADAN AKREDITASI NASIONAL PERGURUAN TINGGI\n"
            "SERTIFIKAT AKREDITASI PROGRAM STUDI\n"
            "Fakultas Ilmu Hukum\n"
            "Program Studi : Teknik Mesin\n"
            "Peringkat : Unggul\n"
            "berlaku sejak tanggal 10 Januari 2021 sampai dengan 10 Januari 2026"
        )
        r_fak = analyze_accreditation(
            [cert_fak],
            cert_fak,
            2,
            tgl_lulus="2023-07-15",
            tahun_lulus="2023",
            ref_prodi="S-1 Ilmu Hukum",
        )
        self.assertIs(r_fak["akred_prodi_matches_ref"], False, r_fak)

        # Positive sanity: exact "Program Studi : Manajemen" matches "S-1 Manajemen"
        cert_ok = cert_mi.replace("Manajemen Informatika", "Manajemen")
        r_ok = analyze_accreditation(
            [cert_ok],
            cert_ok,
            2,
            tgl_lulus="2023-07-15",
            tahun_lulus="2023",
            ref_prodi="S-1 Manajemen",
        )
        self.assertIs(r_ok["akred_prodi_matches_ref"], True, r_ok)

    def test_final_review_stacked_compact_strata_slash_prodi_fails_closed(self):
        # Important #3: "S1/Akuntansi" & "D3/Keperawatan" must NOT be wiped by SK slash regex in _adj_line_is_other_prodi_row!
        self.assertTrue(_adj_line_is_other_prodi_row("S1/Akuntansi", "S-1 Ilmu Hukum"))
        self.assertTrue(_adj_line_is_other_prodi_row("S-1/Akuntansi", "S-1 Ilmu Hukum"))
        self.assertTrue(_adj_line_is_other_prodi_row("D3/Keperawatan", "S-1 Ilmu Hukum"))
        self.assertFalse(_adj_line_is_other_prodi_row("123/SK/BAN-PT/2020", "S-1 Ilmu Hukum"))
        self.assertFalse(_adj_line_is_other_prodi_row("200/SK/BAN-PT/Ak.Ppj/PT/XI/2022", "S-1 Ilmu Hukum"))

        stacked_compact = (
            "service.banpt.or.id/bianglala/bianglala.php\n"
            "Program Studi : Ilmu Hukum\n"
            "S1/Akuntansi\n"
            "B\n"
            "2020-01-01 s.d. 2025-01-01\n"
            "Ilmu Hukum\n"
            "B\n"
            "2015-01-01 s.d. 2020-01-01\n"
        )
        r_st = analyze_accreditation(
            [stacked_compact],
            stacked_compact,
            2,
            tgl_lulus="2023-07-15",
            tahun_lulus="2023",
            ref_prodi="S-1 Ilmu Hukum",
            ref_pt="Universitas Nusantara",
        )
        self.assertTrue(r_st["akred_multi_row_ambiguous"], r_st)
        self.assertNotEqual(r_st["validity_status"], "valid", r_st)

        stacked_compact_2line = (
            "service.banpt.or.id/bianglala/bianglala.php\n"
            "Program Studi : Ilmu Hukum\n"
            "S1/Akuntansi\n"
            "2020-01-01 s.d. 2025-01-01\n"
            "Ilmu Hukum\n"
            "2015-01-01 s.d. 2020-01-01\n"
        )
        r_st2 = analyze_accreditation(
            [stacked_compact_2line],
            stacked_compact_2line,
            2,
            tgl_lulus="2023-07-15",
            tahun_lulus="2023",
            ref_prodi="S-1 Ilmu Hukum",
            ref_pt="Universitas Nusantara",
        )
        self.assertNotEqual(r_st2["validity_status"], "valid", r_st2)

    def test_ptn_without_ss_or_inline_akred_passes_as_ms(self):
        ref_ptn = {**self.ref, "perguruan_tinggi": "Universitas Gadjah Mada"}
        pdf_bytes = _make_digital_pdf([
            {
                "lines": [
                    "UNIVERSITAS GADJAH MADA",
                    "TRANSKRIP AKADEMIK",
                    "Nama : BUDI SANTOSO",
                    "Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999",
                    "Program Studi : Ilmu Hukum",
                    "Mata Kuliah : Hukum Perdata SKS 4 Nilai A",
                    "Indeks Prestasi Kumulatif (IPK) : 3.52",
                    "Dekan Fakultas Hukum",
                ],
                "color_stamp": True,
            }
        ])
        res = analyze_bytes(pdf_bytes, "ptn_no_akred.pdf", "transkrip", "Umum", 8, ref_ptn)
        self.assertTrue(res["ok"])
        self.assertEqual(res["checks"]["pt_status"], "ptn")
        self.assertEqual(res["checks"]["pt_matched_name"], "Universitas Gadjah Mada")
        self.assertTrue(res["checks"]["akred_ptn_ms"])
        self.assertFalse(res["checks"]["akred_lookup_used"])
        self.assertTrue(
            any(f["severity"] == "MS" and "Perguruan Tinggi Negeri" in f["title"] for f in res["findings"]),
            res["findings"],
        )
        self.assertFalse(any(f["severity"] in ("TMS", "WARN") for f in res["findings"]), res["findings"])

    def test_ptn_explicit_negation_blocks_ptn_auto_ms(self):
        ref_ptn = {**self.ref, "perguruan_tinggi": "Universitas Gadjah Mada"}
        pdf_bytes = _make_digital_pdf([
            {
                "lines": [
                    "UNIVERSITAS GADJAH MADA",
                    "TRANSKRIP AKADEMIK",
                    "Nama : BUDI SANTOSO",
                    "Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999",
                    "Program Studi : Ilmu Hukum",
                    "Status Akreditasi : Belum Terakreditasi",
                    "Indeks Prestasi Kumulatif (IPK) : 3.52",
                    "Dekan Fakultas Hukum",
                ],
                "color_stamp": True,
            }
        ])
        res = analyze_bytes(pdf_bytes, "ptn_neg_akred.pdf", "transkrip", "Umum", 8, ref_ptn)
        self.assertFalse(res["checks"]["akred_ptn_ms"])
        self.assertTrue(any(f["severity"] == "WARN" and f["tms_id"] == "4a" for f in res["findings"]), res["findings"])

    def test_pts_without_ss_invokes_banpt_lam_lookup_for_ms_tms_and_warn(self):
        from inspector import detect_transkrip_title, _SLTA_SKL_RE, _LEGALISIR_RE
        from s1_transkrip import evaluate_s1_transkrip_document

        tr_text = (
            "UNIVERSITAS SWASTA CONTOH\n"
            "TRANSKRIP AKADEMIK\n"
            "Nama : BUDI SANTOSO\n"
            "Program Studi : Ilmu Hukum\n"
            "Tanggal Lulus : 15 Juli 2024\n"
            "Indeks Prestasi Kumulatif (IPK) : 3.52\n"
            "Dekan Fakultas Hukum"
        )
        ref_pts = {**self.ref, "perguruan_tinggi": "Universitas Swasta Contoh"}
        q_ok = {
            "any_color": True,
            "max_color_ratio": 0.05,
            "all_blurry": False,
            "min_blur_score": 250.0,
            "any_bottom_stamp": True,
        }
        p_info = [{"quality": {"is_color": True, "color_ratio": 0.05, "is_blurry": False, "blur_score": 250.0, "bottom_stamp": True}}]

        # 1. verified_ms -> MS
        f_ms, chk_ms, _ = evaluate_s1_transkrip_document(
            full_text=tr_text,
            page_texts=[tr_text],
            pages_info=p_info,
            page_count=1,
            quality_summary=q_ok,
            formasi="Umum",
            reference=ref_pts,
            pdf_sig_info=None,
            detect_title_fn=detect_transkrip_title,
            detect_qr_fn=None,
            skl_re=_SLTA_SKL_RE,
            legalisir_re=_LEGALISIR_RE,
            akred_lookup_fn=lambda **kw: {
                "status": "verified_ms",
                "source": "BAN-PT Bianglala (PT & Prodi/LAM)",
                "detail": "Terakreditasi A (2022-01-01 s.d. 2027-01-01).",
                "links": [{"label": "Bianglala BAN-PT", "url": "https://service.banpt.or.id/bianglala/bianglala.php"}],
                "pt_rows": [],
                "prodi_rows": [],
            },
        )
        self.assertTrue(chk_ms["akred_lookup_used"])
        self.assertTrue(chk_ms["akred_lookup_ms"])
        self.assertEqual(chk_ms["akred_lookup_status"], "verified_ms")
        self.assertTrue(any(f["severity"] == "MS" and "Terverifikasi Online" in f["title"] for f in f_ms), f_ms)
        self.assertFalse(any(f["severity"] in ("TMS", "WARN") for f in f_ms), f_ms)

        # 2. unaccredited_tms -> TMS 4b
        f_tms, chk_tms, _ = evaluate_s1_transkrip_document(
            full_text=tr_text,
            page_texts=[tr_text],
            pages_info=p_info,
            page_count=1,
            quality_summary=q_ok,
            formasi="Umum",
            reference=ref_pts,
            pdf_sig_info=None,
            detect_title_fn=detect_transkrip_title,
            detect_qr_fn=None,
            skl_re=_SLTA_SKL_RE,
            legalisir_re=_LEGALISIR_RE,
            akred_lookup_fn=lambda **kw: {
                "status": "unaccredited_tms",
                "source": "BAN-PT Bianglala",
                "matched_pt": "Universitas Swasta Contoh",
                "detail": "Tercatat Tidak Terakreditasi pada 2024-07-15.",
                "links": [{"label": "Bianglala BAN-PT", "url": "https://service.banpt.or.id/bianglala/bianglala.php"}],
                "pt_rows": [],
                "prodi_rows": [],
            },
        )
        self.assertFalse(chk_tms["akred_lookup_ms"])
        self.assertEqual(chk_tms["akred_lookup_status"], "unaccredited_tms")
        self.assertTrue(any(f["severity"] == "TMS" and f["tms_id"] == "4b" for f in f_tms), f_tms)

        # 3. manual_check / not_found -> WARN 4a (never TMS!) with portal links
        f_warn, chk_warn, _ = evaluate_s1_transkrip_document(
            full_text=tr_text,
            page_texts=[tr_text],
            pages_info=p_info,
            page_count=1,
            quality_summary=q_ok,
            formasi="Umum",
            reference=ref_pts,
            pdf_sig_info=None,
            detect_title_fn=detect_transkrip_title,
            detect_qr_fn=None,
            skl_re=_SLTA_SKL_RE,
            legalisir_re=_LEGALISIR_RE,
            akred_lookup_fn=lambda **kw: {
                "status": "manual_check",
                "source": "BAN-PT Bianglala",
                "detail": "Belum terkonfirmasi otomatis — cek LAM terkait.",
                "links": [
                    {"label": "Bianglala BAN-PT", "url": "https://service.banpt.or.id/bianglala/bianglala.php"},
                    {"label": "PDDIKTI", "url": "https://pddikti.kemdiktisaintek.go.id/"},
                ],
                "pt_rows": [],
                "prodi_rows": [],
            },
        )
        self.assertFalse(chk_warn["akred_lookup_ms"])
        self.assertTrue(any(f["severity"] == "WARN" and f["tms_id"] == "4a" for f in f_warn), f_warn)
        self.assertFalse(any(f["severity"] == "TMS" for f in f_warn), f_warn)

    def test_same_year_attached_ss_rechecks_online_and_upgrades_or_explains(self):
        from inspector import detect_transkrip_title, inspect_document_rules, _SLTA_SKL_RE, _LEGALISIR_RE
        from s1_transkrip import evaluate_s1_transkrip_document

        tr_text = (
            "UNIVERSITAS SWASTA CONTOH\n"
            "TRANSKRIP AKADEMIK\n"
            "Nama Mahasiswa : BUDI SANTOSO\n"
            "Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999\n"
            "Program Studi : Ilmu Hukum\n"
            "Mata Kuliah : Hukum Pidana SKS 4 Nilai A\n"
            "Indeks Prestasi Kumulatif (IPK) : 3.50\n"
            "Tanggal Lulus : 24 Agustus 2026\n"
            "Dekan Fakultas Hukum"
        )
        ak_text = (
            "BADAN AKREDITASI NASIONAL PERGURUAN TINGGI (BAN-PT)\n"
            "Perguruan Tinggi : Universitas Swasta Contoh\n"
            "Program Studi : Ilmu Hukum (S1)\n"
            "Peringkat Akreditasi : Baik Sekali\n"
            "Berlaku 20 April 2022 sampai dengan 29 Juni 2026"
        )
        ref = {
            "nama": "BUDI SANTOSO",
            "tgl_lahir": "1999-10-19",
            "prodi": "S-1 Ilmu Hukum",
            "perguruan_tinggi": "Universitas Swasta Contoh",
            "ipk": "3.50",
            "tgl_lulus": "2026-08-24",
            "tahun_lulus": "2026",
        }
        q_ok = {
            "any_color": True,
            "max_color_ratio": 0.05,
            "all_blurry": False,
            "min_blur_score": 250.0,
            "any_bottom_stamp": True,
        }
        p_info = [
            {"page_index": 0, "quality": {"is_color": True, "color_ratio": 0.05, "is_blurry": False, "blur_score": 250.0, "bottom_stamp": True}},
            {"page_index": 1, "quality": {"is_color": True, "color_ratio": 0.05, "is_blurry": False, "blur_score": 250.0, "bottom_stamp": False}},
        ]
        links_sample = [
            {"label": "Bianglala BAN-PT", "url": "https://service.banpt.or.id/bianglala/bianglala.php"},
            {"label": "PDDIKTI", "url": "https://pddikti.kemdiktisaintek.go.id/"},
        ]

        # 1. Online lookup finds a valid SK/jeda covering 2026-08-24 -> upgrades WARN 4b to MS!
        f_ms, chk_ms, _ = evaluate_s1_transkrip_document(
            full_text=tr_text + "\n\n" + ak_text,
            page_texts=[tr_text, ak_text],
            pages_info=p_info,
            page_count=2,
            quality_summary=q_ok,
            formasi="Umum",
            reference=ref,
            pdf_sig_info=None,
            detect_title_fn=detect_transkrip_title,
            detect_qr_fn=None,
            skl_re=_SLTA_SKL_RE,
            legalisir_re=_LEGALISIR_RE,
            akred_lookup_fn=lambda **kw: {
                "status": "verified_ms",
                "source": "BAN-PT Bianglala (Prodi/LAM)",
                "detail": "Jeda akreditasi sah antara SK Baik Sekali (s.d. 2026-06-29) dan SK Unggul (mulai 2026-09-10).",
                "links": links_sample,
                "pt_rows": [],
                "prodi_rows": [],
            },
        )
        self.assertEqual(chk_ms["akred_validity"], "same_year")
        self.assertTrue(chk_ms["akred_lookup_used"])
        self.assertTrue(chk_ms["akred_lookup_ms"])
        self.assertTrue(
            any(f["severity"] == "MS" and "Valid via Cek Online" in f["title"] and f.get("links") for f in f_ms),
            f_ms,
        )
        self.assertFalse(any(f.get("tms_id") == "4b" and f["severity"] in ("WARN", "TMS") for f in f_ms), f_ms)

        # 2. Online lookup cannot confirm -> WARN 4b keeps "Sama Tahun" + lookup summary + clickable links!
        f_warn, chk_warn, _ = evaluate_s1_transkrip_document(
            full_text=tr_text + "\n\n" + ak_text,
            page_texts=[tr_text, ak_text],
            pages_info=p_info,
            page_count=2,
            quality_summary=q_ok,
            formasi="Umum",
            reference=ref,
            pdf_sig_info=None,
            detect_title_fn=detect_transkrip_title,
            detect_qr_fn=None,
            skl_re=_SLTA_SKL_RE,
            legalisir_re=_LEGALISIR_RE,
            akred_lookup_fn=lambda **kw: {
                "status": "manual_check",
                "source": "BAN-PT Bianglala",
                "detail": "SK terakhir tercatat s.d. 2026-06-29 (lulus 2026-08-24; cek pembaruan di BAN-PT/LAM).",
                "links": links_sample,
                "pt_rows": [],
                "prodi_rows": [],
            },
        )
        self.assertFalse(chk_warn["akred_lookup_ms"])
        w4b = next((f for f in f_warn if f["severity"] == "WARN" and f["tms_id"] == "4b"), None)
        self.assertIsNotNone(w4b, f_warn)
        self.assertIn("Sama Tahun", w4b["title"])
        self.assertIn("SK terakhir tercatat s.d. 2026-06-29", w4b["detail"])
        self.assertTrue(w4b.get("links"))

        # 3. Online lookup finds explicit unaccredited TMS -> TMS 4b
        f_tms, chk_tms, _ = evaluate_s1_transkrip_document(
            full_text=tr_text + "\n\n" + ak_text,
            page_texts=[tr_text, ak_text],
            pages_info=p_info,
            page_count=2,
            quality_summary=q_ok,
            formasi="Umum",
            reference=ref,
            pdf_sig_info=None,
            detect_title_fn=detect_transkrip_title,
            detect_qr_fn=None,
            skl_re=_SLTA_SKL_RE,
            legalisir_re=_LEGALISIR_RE,
            akred_lookup_fn=lambda **kw: {
                "status": "unaccredited_tms",
                "source": "BAN-PT Bianglala",
                "detail": "Tercatat Tidak Terakreditasi pada 2026-08-24.",
                "links": links_sample,
                "pt_rows": [],
                "prodi_rows": [],
            },
        )
        self.assertFalse(chk_tms["akred_lookup_ms"])
        self.assertTrue(any(f["severity"] == "TMS" and f["tms_id"] == "4b" for f in f_tms), f_tms)

        # 4. Explicit campus mismatch on attached SS MUST block MS override even if online lookup says verified_ms
        ak_wrong_pt = ak_text.replace("Universitas Swasta Contoh", "Universitas Lain Berbeda")
        f_mis, chk_mis, _ = evaluate_s1_transkrip_document(
            full_text=tr_text + "\n\n" + ak_wrong_pt,
            page_texts=[tr_text, ak_wrong_pt],
            pages_info=p_info,
            page_count=2,
            quality_summary=q_ok,
            formasi="Umum",
            reference=ref,
            pdf_sig_info=None,
            detect_title_fn=detect_transkrip_title,
            detect_qr_fn=None,
            skl_re=_SLTA_SKL_RE,
            legalisir_re=_LEGALISIR_RE,
            akred_lookup_fn=lambda **kw: {
                "status": "verified_ms",
                "source": "BAN-PT Bianglala (Prodi/LAM)",
                "detail": "Terakreditasi Unggul.",
                "links": links_sample,
                "pt_rows": [],
                "prodi_rows": [],
            },
        )
        self.assertFalse(chk_mis["akred_lookup_ms"])
        self.assertTrue(any(f["severity"] == "WARN" and f["tms_id"] == "4b" for f in f_mis), f_mis)

        # 5. Standalone doc_type="akreditasi" (2-PDF side-by-side mode): Umum upgrades to MS, Cum Laude stays WARN with links!
        f_sa_umum = inspect_document_rules(
            doc_type="akreditasi",
            full_text=ak_text,
            page_count=1,
            quality_summary=q_ok,
            formasi="Umum",
            page_texts=[ak_text],
            reference=ref,
            akred_lookup_fn=lambda **kw: {
                "status": "verified_ms",
                "source": "BAN-PT Bianglala (PT & Prodi/LAM)",
                "detail": "SK baru Unggul (2026-07-01 s.d. 2031-07-01).",
                "links": links_sample,
            },
        )
        self.assertTrue(any(f["severity"] == "MS" and "Valid via Cek Online" in f["title"] for f in f_sa_umum), f_sa_umum)

        f_sa_cl = inspect_document_rules(
            doc_type="akreditasi",
            full_text=ak_text,
            page_count=1,
            quality_summary=q_ok,
            formasi="Cum Laude",
            page_texts=[ak_text],
            reference=ref,
            akred_lookup_fn=lambda **kw: {
                "status": "verified_ms",
                "source": "BAN-PT Bianglala (Prodi/LAM)",
                "detail": "Prodi Unggul (2026-07-01 s.d. 2031-07-01).",
                "links": links_sample,
            },
        )
        cl_4b = next((f for f in f_sa_cl if f["severity"] == "WARN" and f["tms_id"] == "4b"), None)
        self.assertIsNotNone(cl_4b, f_sa_cl)
        self.assertIn("Cum Laude", cl_4b["detail"])
        self.assertTrue(cl_4b.get("links"))

        # 6. Standalone doc_type="akreditasi" with explicit "TIDAK TERAKREDITASI" MUST NOT upgrade PTN to MS!
        ak_ptn_neg = (
            "BADAN AKREDITASI NASIONAL PERGURUAN TINGGI (BAN-PT)\n"
            "Perguruan Tinggi : Universitas Indonesia\n"
            "Program Studi : Ilmu Hukum (S1)\n"
            "Status : Tidak Terakreditasi\n"
            "Berlaku 20 April 2022 sampai dengan 29 Juni 2026"
        )
        f_ptn_neg = inspect_document_rules(
            doc_type="akreditasi",
            full_text=ak_ptn_neg,
            page_count=1,
            quality_summary=q_ok,
            formasi="Umum",
            page_texts=[ak_ptn_neg],
            reference={**ref, "perguruan_tinggi": "Universitas Indonesia"},
            akred_lookup_fn=None,
        )
        self.assertTrue(any(f["severity"] == "WARN" and f["tms_id"] == "4b" for f in f_ptn_neg), f_ptn_neg)
        self.assertFalse(any(f["severity"] == "MS" and "PTN" in f["title"] for f in f_ptn_neg), f_ptn_neg)

    def test_prodi_matches_teknik_abbreviations(self):
        # Unambiguous engineering abbreviations expand to TEKNIK
        self.assertTrue(prodi_matches("T. Informatika", "S-1 TEKNIK INFORMATIKA"))
        self.assertTrue(prodi_matches("T.Informatika", "S-1 TEKNIK INFORMATIKA"))
        self.assertTrue(prodi_matches("T Informatika", "S-1 TEKNIK INFORMATIKA"))
        self.assertTrue(prodi_matches("Tek. Informatika", "S-1 TEKNIK INFORMATIKA"))
        self.assertTrue(prodi_matches("Tekn. Elektro", "S-1 TEKNIK ELEKTRO"))
        self.assertTrue(prodi_matches("T. Sipil", "S-1 Teknik Sipil"))
        # Safety guards: distinct fields, ambiguous 'Teknologi', degree suffixes, short initials
        self.assertFalse(prodi_matches("T. Mesin", "S-1 TEKNIK INFORMATIKA"))
        self.assertFalse(prodi_matches("T. Pangan", "S-1 Teknik Pangan"))
        self.assertFalse(prodi_matches("T. Informasi", "S-1 Teknik Informasi"))
        self.assertFalse(prodi_matches("T. Pertanian", "S-1 Teknik Pertanian"))
        self.assertFalse(prodi_matches("T. Informatika Multimedia Digital", "D-IV Teknologi Informatika Multimedia Digital"))
        self.assertFalse(prodi_matches("S.T. Informatika", "S-1 TEKNIK INFORMATIKA"))
        self.assertFalse(prodi_matches("T.I.", "S-1 TEKNIK INFORMATIKA"))

    def test_extract_prodi_bilingual_parenthetical_labels(self):
        from s1_transkrip import _sanitize_prodi_candidate, locate_prodi_in_ocr_entries

        # Plain text bilingual parenthetical label (exact I-Tech layout)
        t_itech = """
        TRANSKRIP AKADEMIK
        Nama (Name) : Ivandika Khrisna
        Program Studi (Program of Study) : Sistem Informasi / Information System
        Tanggal Yudisium (Graduate Date) : 25 Februari 2021
        """
        self.assertEqual(extract_prodi_from_transkrip(t_itech), "Sistem Informasi")

        # Stacked bilingual parenthetical label on next line
        t_stacked = """
        TRANSKRIP AKADEMIK
        Program Studi
        (Program of Study)
        : Sistem Informasi / Information System
        """
        self.assertEqual(extract_prodi_from_transkrip(t_stacked), "Sistem Informasi")

        # Jurusan (Major)
        t_jur = "TRANSKRIP NILAI\nJurusan (Major) : Teknik Informatika / Informatics"
        self.assertEqual(extract_prodi_from_transkrip(t_jur), "Teknik Informatika")

        # Helper to build OCR entry tuples (box, text, score) (page width = 1000)
        def _entry(x0, y0, x1, y1, text, score=0.99):
            return ([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], text, score)

        # Case 1: Single label box "Program Studi (Program of Study)" with ~14% gap to value box
        entries_1 = [
            _entry(50, 260, 290, 285, "Program Studi (Program of Study)"),
            _entry(430, 260, 760, 285, ": Sistem Informasi / Information System"),
            _entry(950, 260, 990, 285, " "),
        ]
        loc_1 = locate_prodi_in_ocr_entries(entries_1)
        self.assertIsNotNone(loc_1)
        self.assertEqual(loc_1["value"], "Sistem Informasi")

        # Case 2: Split label boxes "Program Studi" + "(Program of Study)" + value
        entries_2 = [
            _entry(50, 260, 170, 285, "Program Studi"),
            _entry(178, 260, 295, 285, "(Program of Study)"),
            _entry(430, 260, 760, 285, ": Sistem Informasi / Information System"),
            _entry(950, 260, 990, 285, " "),
        ]
        loc_2 = locate_prodi_in_ocr_entries(entries_2)
        self.assertIsNotNone(loc_2)
        self.assertEqual(loc_2["value"], "Sistem Informasi")

        # Case 3: 3-way split "Program" + "Studi" + "(Program of Study)" + value
        entries_3 = [
            _entry(50, 260, 115, 285, "Program"),
            _entry(122, 260, 170, 285, "Studi"),
            _entry(178, 260, 295, 285, "(Program of Study)"),
            _entry(430, 260, 760, 285, ": Sistem Informasi / Information System"),
            _entry(950, 260, 990, 285, " "),
        ]
        loc_3 = locate_prodi_in_ocr_entries(entries_3)
        self.assertIsNotNone(loc_3)
        self.assertEqual(loc_3["value"], "Sistem Informasi")

        # Case 4: Placeholder label with NO value must NEVER be returned as a prodi
        entries_empty = [
            _entry(50, 260, 290, 285, "Program Studi (Program of Study)"),
            _entry(50, 320, 290, 345, "Tanggal Yudisium : 25 Februari 2021"),
            _entry(950, 260, 990, 285, " "),
        ]
        self.assertIsNone(locate_prodi_in_ocr_entries(entries_empty))
        self.assertEqual(_sanitize_prodi_candidate("(Program of Study)"), "")
        self.assertEqual(_sanitize_prodi_candidate("(Program of Study"), "")
        self.assertEqual(_sanitize_prodi_candidate("(Study Program)"), "")

    def test_inline_terakreditasi_overrides_attached_incomplete_akred_page_and_skips_banpt_lookup(self):
        from inspector import detect_transkrip_title, _SLTA_SKL_RE, _LEGALISIR_RE

        p1 = (
            "SEKOLAH TINGGI MANAJEMEN INFORMATIKA DAN KOMPUTER\n"
            "TRIGUNA DHARMA\n"
            "TERAKREDITASI BAN-PT NO.453/SK/BAN-PT/AKRED/PT/XII/2018\n"
            "TRANSKRIP NILAI\n"
            "Nama Mahasiswa : Ronny Hamdani\n"
            "Tempat/Tgl. Lahir : Medan, 05 Agustus 1995\n"
            "Program Studi : Sistem Komputer\n"
            "Status : Terakreditasi dengan Peringkat \"B\" Berdasarkan SK BAN-PT No. 976/SK/BAN-PT/Akred/S/IV/2019\n"
            "Tanggal Lulus : 10 Oktober 2019\n"
            "NO MATA KULIAH SKS NILAI\n"
            "1 Pancasila 3 A\n"
            "IPK : 3.45\n"
        )
        # Attached page 2 classified as akreditasi_pages, with missing dates & mismatched/unreadable source
        p2 = (
            "SERTIFIKAT AKREDITASI\n"
            "Universitas Lain Tidak Jelas\n"
            "Dokumen tanpa tanggal berlaku dan tanpa sumber resmi\n"
        )
        q_ok = {
            "is_color": True,
            "color_ratio": 0.08,
            "is_blurry": False,
            "blur_score": 200.0,
            "bottom_stamp": True,
            "grayscale_bottom_stamp": False,
        }
        q_sum = {
            "any_color": True,
            "max_color_ratio": 0.08,
            "all_blurry": False,
            "min_blur_score": 200.0,
            "any_bottom_stamp": True,
            "any_grayscale_bottom_stamp": False,
        }
        lookup_calls = []

        def fake_lookup(**kwargs):
            lookup_calls.append(kwargs)
            return {"status": "not_found", "source": "BAN-PT", "detail": "Tidak ditemukan", "links": []}

        ref = {
            "nama": "Ronny Hamdani",
            "tgl_lahir": "1995-08-05",
            "ipk": "3.45",
            "prodi": "S-1 Sistem Komputer",
            "perguruan_tinggi": "STMIK Triguna Dharma",
            "tgl_lulus": "2019-10-10",
            "tahun_lulus": "2019",
        }
        findings, checks, _ = evaluate_s1_transkrip_document(
            full_text=f"{p1}\n{p2}",
            page_texts=[p1, p2],
            pages_info=[{"quality": q_ok}, {"quality": q_ok}],
            page_count=2,
            quality_summary=q_sum,
            formasi="Umum",
            reference=ref,
            pdf_sig_info={},
            detect_title_fn=detect_transkrip_title,
            detect_qr_fn=None,
            skl_re=_SLTA_SKL_RE,
            legalisir_re=_LEGALISIR_RE,
            akred_lookup_fn=fake_lookup,
        )
        self.assertTrue(checks["akred_present"])
        self.assertTrue(checks["akred_inline_ms"])
        self.assertTrue(checks["akred_inline_override_ms"])
        self.assertFalse(checks["akred_lookup_used"])
        self.assertEqual(lookup_calls, [], "Inline Terakreditasi must skip BAN-PT/LAM lookup")
        self.assertTrue(
            any(f["severity"] == "MS" and "Akreditasi Inline" in f["title"] for f in findings),
            findings,
        )
        self.assertFalse(
            any(f.get("tms_id") in ("4a", "4b", "4c", "4d") for f in findings),
            findings,
        )
        self.assertFalse(any(f["severity"] in ("TMS", "WARN") for f in findings), findings)

        # Negation safety guard: positive header + "Status: Belum Terakreditasi" must NOT override!
        p1_neg = p1.replace(
            'Status : Terakreditasi dengan Peringkat "B" Berdasarkan SK BAN-PT No. 976/SK/BAN-PT/Akred/S/IV/2019',
            "Status : Belum Terakreditasi",
        )
        f_neg, c_neg, _ = evaluate_s1_transkrip_document(
            full_text=f"{p1_neg}\n{p2}",
            page_texts=[p1_neg, p2],
            pages_info=[{"quality": q_ok}, {"quality": q_ok}],
            page_count=2,
            quality_summary=q_sum,
            formasi="Umum",
            reference=ref,
            pdf_sig_info={},
            detect_title_fn=detect_transkrip_title,
            detect_qr_fn=None,
            skl_re=_SLTA_SKL_RE,
            legalisir_re=_LEGALISIR_RE,
            akred_lookup_fn=fake_lookup,
        )
        self.assertFalse(c_neg["akred_inline_override_ms"])
        self.assertTrue(any(f["severity"] == "WARN" for f in f_neg), f_neg)

        # Cum Laude safety guard: must NOT override!
        f_cl, c_cl, _ = evaluate_s1_transkrip_document(
            full_text=f"{p1}\n{p2}",
            page_texts=[p1, p2],
            pages_info=[{"quality": q_ok}, {"quality": q_ok}],
            page_count=2,
            quality_summary=q_sum,
            formasi="Cum Laude",
            reference=ref,
            pdf_sig_info={},
            detect_title_fn=detect_transkrip_title,
            detect_qr_fn=None,
            skl_re=_SLTA_SKL_RE,
            legalisir_re=_LEGALISIR_RE,
            akred_lookup_fn=fake_lookup,
        )
        self.assertFalse(c_cl["akred_inline_override_ms"])
        self.assertFalse(any("Akreditasi Inline" in f["title"] for f in f_cl), f_cl)


if __name__ == "__main__":
    unittest.main()
