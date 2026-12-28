"""Unit, adversarial, real-screenshot, and latency tests for Surat Lamaran color fix
and high-precision meterai/e-meterai + signature auto-valid verification.
"""

from __future__ import annotations

import json
import unittest
from pathlib import Path

import cv2
import numpy as np
import pymupdf

from inspector import (
    analyze_bytes,
    analyze_image_quality,
    inspect_document_rules,
    verify_surat_lamaran_auth,
)


def _draw_meterai_tempel(
    img: np.ndarray,
    x: int,
    y: int,
    w: int = 185,
    h: int = 148,
    grayscale: bool = False,
) -> None:
    """Draw a realistic Indonesian Rp10.000 Meterai Tempel (left dark hologram + pink/orange Garuda + text)."""
    body_bg = (195, 195, 195) if grayscale else (190, 175, 225)
    accent_1 = (115, 115, 115) if grayscale else (130, 85, 215)
    accent_2 = (145, 145, 145) if grayscale else (65, 130, 220)
    dark_holo = (38, 38, 38)

    cv2.rectangle(img, (x, y), (x + w, y + h), body_bg, -1)
    cv2.rectangle(img, (x, y), (x + w, y + h), accent_1, 3)

    # Left vertical dark metallic hologram strip (~20% of stamp width)
    holo_w = int(w * 0.21)
    cv2.rectangle(img, (x + 2, y + 2), (x + holo_w, y + h - 2), dark_holo, -1)
    for dy in range(6, h - 6, 9):
        cv2.line(img, (x + 4, y + dy), (x + holo_w - 2, y + dy + 3), (95, 95, 95), 2)

    # Fine security guilloche pattern inside body
    for dy in range(10, h - 10, 10):
        cv2.line(img, (x + holo_w + 5, y + dy), (x + w - 6, y + dy), accent_1, 1)
    for dx in range(holo_w + 12, w - 8, 14):
        cv2.line(img, (x + dx, y + 8), (x + dx, y + h - 8), accent_2, 1)

    # Garuda emblem top-right + denomination + text + serial
    cv2.circle(img, (x + w - 42, y + 40), 22, accent_2, -1)
    cv2.circle(img, (x + w - 42, y + 40), 14, accent_1, 2)
    cv2.putText(img, "10000", (x + holo_w + 8, y + 42), cv2.FONT_HERSHEY_SIMPLEX, 0.58, (30, 30, 30), 2)
    cv2.putText(img, "METERAI", (x + holo_w + 8, y + 86), cv2.FONT_HERSHEY_SIMPLEX, 0.52, (35, 35, 35), 2)
    cv2.putText(img, "TEMPEL", (x + holo_w + 12, y + 112), cv2.FONT_HERSHEY_SIMPLEX, 0.52, (35, 35, 35), 2)
    cv2.putText(img, "891AKX17891", (x + holo_w + 6, y + 136), cv2.FONT_HERSHEY_SIMPLEX, 0.36, (25, 25, 25), 1)


def _draw_emeterai(
    img: np.ndarray,
    x: int,
    y: int,
    size: int = 155,
    grayscale: bool = False,
) -> None:
    """Draw a realistic pink/magenta Peruri Rp10.000 e-Meterai with QR-like matrix + Garuda + text."""
    pink = (125, 125, 125) if grayscale else (165, 48, 225)
    pink_dark = (85, 85, 85) if grayscale else (130, 35, 195)

    cv2.rectangle(img, (x, y), (x + size, y + size), (255, 255, 255), -1)
    cv2.rectangle(img, (x, y), (x + size, y + size), pink, 7)
    cv2.rectangle(img, (x + 11, y + 11), (x + size - 11, y + size - 11), pink_dark, 2)

    # Dense QR finder + modules on left half
    qx, qy, qcell = x + 16, y + 18, 4
    # 3 finder squares
    for fx, fy in ((0, 0), (10, 0), (0, 10)):
        cv2.rectangle(img, (qx + fx * qcell, qy + fy * qcell), (qx + (fx + 5) * qcell, qy + (fy + 5) * qcell), (15, 15, 15), 2)
        cv2.rectangle(img, (qx + (fx + 1) * qcell, qy + (fy + 1) * qcell), (qx + (fx + 4) * qcell, qy + (fy + 4) * qcell), (15, 15, 15), -1)
    for r in range(15):
        for c in range(15):
            if (r < 6 and c < 6) or (r < 6 and c > 8) or (r > 8 and c < 6):
                continue
            if ((r * 7 + c * 11 + r * c) % 3) == 0:
                cv2.rectangle(
                    img,
                    (qx + c * qcell, qy + r * qcell),
                    (qx + (c + 1) * qcell - 1, qy + (r + 1) * qcell - 1),
                    (18, 18, 18),
                    -1,
                )

    # Pink Garuda + denomination + text on right/bottom
    cv2.circle(img, (x + size - 36, y + 42), 18, pink, -1)
    cv2.putText(img, "10000", (x + size - 68, y + 92), cv2.FONT_HERSHEY_SIMPLEX, 0.55, pink_dark, 2)
    cv2.putText(img, "METERAI", (x + 18, y + size - 34), cv2.FONT_HERSHEY_SIMPLEX, 0.48, pink_dark, 2)
    cv2.putText(img, "ELEKTRONIK", (x + 16, y + size - 16), cv2.FONT_HERSHEY_SIMPLEX, 0.42, (25, 25, 25), 1)


def _draw_signature(
    img: np.ndarray,
    x: int,
    y: int,
    color: tuple[int, int, int] = (20, 20, 20),
    thickness: int = 3,
    style: str = "cursive",
) -> None:
    """Draw a handwritten signature (or adversarial dot / flat line) in signature zone."""
    if style == "dot":
        cv2.circle(img, (x + 20, y + 30), 3, color, -1)
        return
    if style == "hline":
        cv2.line(img, (x, y + 60), (x + 170, y + 60), color, 2)
        return

    # Flowing multi-loop cursive signature spanning ~160 x 95 px
    pts1 = np.array([
        [x + 5, y + 75], [x + 28, y + 20], [x + 48, y + 85], [x + 62, y + 12],
        [x + 76, y + 92], [x + 95, y + 35], [x + 115, y + 70], [x + 138, y + 25],
        [x + 162, y + 62], [x + 110, y + 88], [x + 45, y + 96],
    ], dtype=np.int32)
    cv2.polylines(img, [pts1], isClosed=False, color=color, thickness=thickness, lineType=cv2.LINE_AA)
    pts2 = np.array([
        [x + 18, y + 52], [x + 85, y + 48], [x + 150, y + 42],
    ], dtype=np.int32)
    cv2.polylines(img, [pts2], isClosed=False, color=color, thickness=max(2, thickness - 1), lineType=cv2.LINE_AA)


def _draw_blue_office_stamp(img: np.ndarray, x: int, y: int) -> None:
    """Draw a plain blue circular office stamp (NOT an Rp10.000 meterai)."""
    blue = (210, 85, 35)
    cv2.circle(img, (x + 70, y + 70), 62, blue, 4)
    cv2.circle(img, (x + 70, y + 70), 46, blue, 2)
    cv2.line(img, (x + 14, y + 56), (x + 126, y + 56), blue, 2)
    cv2.line(img, (x + 14, y + 84), (x + 126, y + 84), blue, 2)
    cv2.putText(img, "PEMKAB", (x + 32, y + 76), cv2.FONT_HERSHEY_SIMPLEX, 0.55, blue, 2)


def _make_surat_lamaran_scanned_pdf(
    meterai_kind: str = "tempel",  # "tempel" | "emeterai" | "blue_stamp" | "flat_pink" | "none"
    sig_kind: str = "black",       # "black" | "blue" | "dot" | "hline" | "tte_text" | "none"
    grayscale: bool = False,
    pages: int = 2,
    rotate_180: bool = False,
    nik: str = "3202015104050001",
    nama: str = "ANGGITA LUSYANA SARI",
    ttl: str = "Sukabumi, 11 April 2005",
) -> bytes:
    """Build a realistic 150-DPI-equivalent scanned Surat Lamaran & Pernyataan PDF."""
    doc = pymupdf.open()
    h, w = 1754, 1240

    # Page 1: Surat Lamaran
    p1 = np.full((h, w, 3), 250, dtype=np.uint8)
    p1_lines = [
        (780, 140, "Jakarta, 28 November 2026", 0.62, 2),
        (110, 210, "Yth. Menteri Hukum Republik Indonesia", 0.68, 2),
        (110, 255, "di Jakarta", 0.68, 2),
        (110, 340, "Saya yang bertanda tangan di bawah ini:", 0.62, 2),
        (110, 410, f"Nama : {nama}", 0.64, 2),
        (110, 465, f"NIK : {nik}", 0.64, 2),
        (110, 520, f"Tempat/Tanggal Lahir : {ttl}", 0.64, 2),
        (110, 575, "Jabatan yang dilamar : Pengadministrasi Perkantoran", 0.62, 2),
        (110, 680, "Mengikuti Seleksi Pengadaan ASN Kementerian Hukum T.A. 2026", 0.60, 2),
        (110, 790, "SURAT PERNYATAAN", 0.85, 2),
        (110, 865, "1. Tidak pernah dipidana penjara;", 0.62, 2),
        (110, 935, "2. Tidak pernah diberhentikan tidak hormat;", 0.62, 2),
        (110, 1005, "3. Tidak berkedudukan sebagai calon PNS;", 0.62, 2),
        (110, 1075, "4. Tidak menjadi pengurus partai politik;", 0.62, 2),
        (110, 1145, "5. Bersedia ditempatkan di seluruh NKRI;", 0.62, 2),
    ]
    for lx, ly, txt, sc, th in p1_lines:
        cv2.putText(p1, txt, (lx, ly), cv2.FONT_HERSHEY_SIMPLEX, sc, (25, 25, 25), th, cv2.LINE_AA)

    # Page 2: Continuation + signature block
    p2 = np.full((h, w, 3), 252, dtype=np.uint8)
    p2_lines = [
        (110, 180, "6. Warga Negara Indonesia bertakwa;", 0.62, 2),
        (110, 250, "7. Tidak terlibat organisasi terlarang;", 0.62, 2),
        (110, 320, "8. Tidak mengonsumsi narkotika;", 0.62, 2),
        (110, 390, "9. Tidak mengajukan pindah 5 tahun;", 0.62, 2),
        (110, 460, "10. Memenuhi seluruh persyaratan;", 0.62, 2),
        (110, 530, "11. Semua keterangan dan dokumen benar.", 0.62, 2),
        (110, 620, "Demikian pernyataan ini saya buat dengan sesungguhnya.", 0.60, 2),
        (110, 690, "Atas perhatian Bapak/Ibu, saya ucapkan terima kasih.", 0.60, 2),
        (760, 780, "Hormat saya,", 0.65, 2),
        (680, 1080, f"({nama})", 0.62, 2),
    ]
    for lx, ly, txt, sc, th in p2_lines:
        cv2.putText(p2, txt, (lx, ly), cv2.FONT_HERSHEY_SIMPLEX, sc, (25, 25, 25), th, cv2.LINE_AA)

    target_img = p1 if pages == 1 else p2
    if pages == 1:
        cv2.putText(target_img, "Hormat saya,", (760, 1230), cv2.FONT_HERSHEY_SIMPLEX, 0.65, (25, 25, 25), 2, cv2.LINE_AA)
        cv2.putText(target_img, f"({nama})", (680, 1520), cv2.FONT_HERSHEY_SIMPLEX, 0.62, (25, 25, 25), 2, cv2.LINE_AA)
        my = 1280
    else:
        my = 845

    mx = 650
    if meterai_kind == "tempel":
        _draw_meterai_tempel(target_img, mx, my, grayscale=grayscale)
    elif meterai_kind == "emeterai":
        _draw_emeterai(target_img, mx, my, grayscale=grayscale)
    elif meterai_kind == "blue_stamp":
        _draw_blue_office_stamp(target_img, mx, my)
    elif meterai_kind == "flat_pink":
        cv2.rectangle(target_img, (mx, my), (mx + 165, my + 140), (165, 50, 225), -1)

    sig_x = mx + 170 if meterai_kind != "none" else 760
    if sig_kind == "black":
        _draw_signature(target_img, sig_x, my + 12, color=(20, 20, 20), thickness=3)
    elif sig_kind == "blue":
        _draw_signature(target_img, sig_x, my + 12, color=(215, 75, 20), thickness=3)
    elif sig_kind == "gray":
        _draw_signature(target_img, sig_x, my + 12, color=(115, 118, 122), thickness=3)
    elif sig_kind == "dot":
        _draw_signature(target_img, sig_x, my + 12, color=(20, 20, 20), style="dot")
    elif sig_kind == "hline":
        _draw_signature(target_img, sig_x, my + 12, color=(20, 20, 20), style="hline")
    elif sig_kind == "tte_text":
        cv2.rectangle(target_img, (sig_x + 10, my + 18), (sig_x + 210, my + 120), (40, 40, 40), 2)
        cv2.putText(target_img, "Ditandatangani", (sig_x + 20, my + 52), cv2.FONT_HERSHEY_SIMPLEX, 0.48, (25, 25, 25), 1)
        cv2.putText(target_img, "secara elektronik", (sig_x + 20, my + 78), cv2.FONT_HERSHEY_SIMPLEX, 0.44, (25, 25, 25), 1)
        cv2.putText(target_img, "BSrE - BSSN", (sig_x + 20, my + 106), cv2.FONT_HERSHEY_SIMPLEX, 0.48, (25, 25, 25), 2)

    imgs = [p1] if pages == 1 else [p1, p2]
    for im in imgs:
        if grayscale:
            g = cv2.cvtColor(im, cv2.COLOR_BGR2GRAY)
            im = cv2.cvtColor(g, cv2.COLOR_GRAY2BGR)
        if rotate_180:
            im = cv2.rotate(im, cv2.ROTATE_180)
        ok, buf = cv2.imencode(".jpg", im, [int(cv2.IMWRITE_JPEG_QUALITY), 88])
        assert ok
        page = doc.new_page(width=595, height=842)
        page.insert_image(page.rect, stream=buf.tobytes())

    pdf_bytes = doc.tobytes()
    doc.close()
    return pdf_bytes


def _make_digital_emeterai_pdf(
    with_signature: bool = True,
    with_tte_marker: bool = False,
    nik: str = "3202015104050001",
    nama: str = "ANGGITA LUSYANA SARI",
    ttl: str = "Sukabumi, 11 April 2005",
) -> bytes:
    """Build a crisp digital embedded-text SSCASN 2-page PDF with pink Peruri e-Meterai + black signature."""
    doc = pymupdf.open()

    p1 = doc.new_page(width=595, height=842)
    p1.insert_text(
        (55, 70),
        f"Jakarta, 28 November 2026\n"
        f"Yth. Menteri Hukum Republik Indonesia\n"
        f"di Jakarta\n\n"
        f"Saya yang bertanda tangan di bawah ini:\n"
        f"Nama : {nama}\n"
        f"NIK : {nik}\n"
        f"Tempat/Tanggal Lahir : {ttl}\n"
        f"Jabatan yang dilamar : Pengadministrasi Perkantoran\n"
        f"Dengan ini menyampaikan permohonan untuk mengikuti Seleksi Pengadaan ASN Kementerian Hukum T.A. 2026.\n\n"
        f"SURAT PERNYATAAN\n"
        f"1. Tidak pernah dipidana dengan pidana penjara;\n"
        f"2. Tidak pernah diberhentikan dengan hormat tidak atas permintaan sendiri;\n"
        f"3. Tidak berkedudukan sebagai calon PNS atau PNS;\n"
        f"4. Tidak menjadi pengurus partai politik atau politik praktis;\n"
        f"5. Bersedia ditempatkan di seluruh wilayah NKRI;\n",
        fontsize=10.5,
    )

    p2 = doc.new_page(width=595, height=842)
    p2.insert_text(
        (55, 70),
        "6. Warga Negara Indonesia yang bertakwa kepada Tuhan Yang Maha Esa;\n"
        "7. Tidak terlibat dalam organisasi terlarang;\n"
        "8. Tidak memiliki ketergantungan terhadap narkotika dan obat terlarang;\n"
        "9. Tidak akan mengajukan pindah selama 5 tahun;\n"
        "10. Memenuhi seluruh persyaratan yang ditentukan;\n"
        "11. Semua keterangan dan dokumen yang saya unggah adalah benar.\n\n"
        "Demikian pernyataan ini saya buat dengan sesungguhnya.\n"
        "Atas perhatian Bapak/Ibu, saya ucapkan terima kasih.\n",
        fontsize=10.5,
    )
    p2.insert_text((365, 340), "Hormat saya,", fontsize=11)
    p2.insert_text((325, 480), f"({nama})", fontsize=11)

    # Render pink e-meterai as embedded raster image on page 2 (mimicking Peruri e-meterai stamp)
    em = np.full((170, 170, 3), 255, dtype=np.uint8)
    _draw_emeterai(em, 8, 8, size=154, grayscale=False)
    ok, em_buf = cv2.imencode(".png", em)
    assert ok
    p2.insert_image(pymupdf.Rect(315, 365, 385, 435), stream=em_buf.tobytes())

    if with_signature:
        sig_img = np.full((130, 190, 3), 255, dtype=np.uint8)
        _draw_signature(sig_img, 10, 12, color=(15, 15, 15), thickness=3)
        ok2, sig_buf = cv2.imencode(".png", sig_img)
        assert ok2
        p2.insert_image(pymupdf.Rect(392, 370, 482, 435), stream=sig_buf.tobytes())
    elif with_tte_marker:
        p2.insert_text((395, 392), "Ditandatangani secara elektronik", fontsize=7.5)
        p2.insert_text((395, 408), "BSrE - BSSN", fontsize=8.5)

    # Add realistic PDF metadata marker for Peruri e-meterai (and optional BSrE TTE)
    meta_keywords = "PERURI e-Meterai 10000" + (" BSrE TTE" if with_tte_marker else "")
    doc.set_metadata({"title": "Surat Lamaran SSCASN 2026", "keywords": meta_keywords})

    pdf_bytes = doc.tobytes()
    doc.close()
    return pdf_bytes


class TestColorDetectionFix(unittest.TestCase):
    """Task 1: Crisp white pages with a small vivid pink/purple meterai must NOT trigger TMS 2d."""

    def test_white_page_with_small_pink_emeterai_is_color(self):
        h, w = 1754, 1240
        img = np.full((h, w, 3), 255, dtype=np.uint8)
        cv2.putText(img, "Demikian pernyataan ini saya buat dengan sesungguhnya.", (120, 700), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (20, 20, 20), 2)
        cv2.putText(img, "Hormat saya,", (760, 920), cv2.FONT_HERSHEY_SIMPLEX, 0.75, (20, 20, 20), 2)

        sx, sy, sw, sh = 700, 960, 115, 115
        pink_bgr = (165, 50, 225)
        cv2.rectangle(img, (sx, sy), (sx + sw, sy + sh), pink_bgr, 8)
        cv2.rectangle(img, (sx + 14, sy + 14), (sx + sw - 14, sy + sh - 14), pink_bgr, 3)
        cv2.circle(img, (sx + 82, sy + 42), 18, (140, 45, 210), -1)
        cv2.putText(img, "10000", (sx + 60, sy + 95), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (150, 40, 215), 2)
        for r in range(0, 44, 6):
            for c in range(0, 44, 6):
                if (r + c) % 12 == 0:
                    cv2.rectangle(img, (sx + 16 + c, sy + 20 + r), (sx + 20 + c, sy + 24 + r), (15, 15, 15), -1)

        q = analyze_image_quality(img, doc_type="surat_lamaran", run_qr=False)
        self.assertLess(q["color_ratio"], 0.0035, "Test fixture must exercise below-0.35% global ratio case")
        self.assertTrue(q.get("has_vivid_cluster"), "Compact pink e-meterai must be detected as a vivid color cluster")
        self.assertTrue(q["is_color"], "White page with clearly colored pink e-meterai must be classified as color")

        summary = {
            "any_color": q["is_color"],
            "max_color_ratio": q["color_ratio"],
            "all_blurry": False,
            "min_blur_score": 200.0,
            "any_qr": False,
            "qr_values": [],
            "any_meterai_patch": q["meterai_patch"],
        }
        findings = inspect_document_rules("surat_lamaran", "Kementerian Hukum\n1. a\n2. b\n3. c\n4. d\n5. e\n6. f\nmeterai 10000", 2, summary)
        self.assertFalse(any(f["tms_id"] == "2d" for f in findings), "Colored e-meterai page must NOT trigger TMS 2d")

    def test_genuine_bw_photocopy_with_gray_meterai_stays_not_color(self):
        h, w = 1754, 1240
        img = np.full((h, w, 3), 242, dtype=np.uint8)
        cv2.putText(img, "Hormat saya,", (760, 920), cv2.FONT_HERSHEY_SIMPLEX, 0.75, (35, 35, 35), 2)
        cv2.rectangle(img, (700, 960), (820, 1080), (120, 120, 120), -1)
        cv2.rectangle(img, (700, 960), (722, 1080), (40, 40, 40), -1)
        cv2.putText(img, "10000", (740, 1040), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (210, 210, 210), 2)

        q = analyze_image_quality(img, doc_type="surat_lamaran", run_qr=False)
        self.assertFalse(q.get("has_vivid_cluster"))
        self.assertFalse(q["is_color"])

        summary = {
            "any_color": q["is_color"],
            "max_color_ratio": q["color_ratio"],
            "all_blurry": False,
            "min_blur_score": 200.0,
            "any_qr": False,
            "qr_values": [],
            "any_meterai_patch": q["meterai_patch"],
        }
        findings = inspect_document_rules("surat_lamaran", "Kementerian Hukum\n1. a\n2. b\n3. c\n4. d\n5. e\n6. f", 2, summary)
        self.assertTrue(any(f["severity"] == "TMS" and f["tms_id"] == "2d" for f in findings))

    def test_scattered_chroma_noise_on_bw_scan_stays_not_color(self):
        h, w = 1754, 1240
        img = np.full((h, w, 3), 245, dtype=np.uint8)
        rng = np.random.default_rng(42)
        ys = rng.integers(0, h, size=250)
        xs = rng.integers(0, w, size=250)
        img[ys, xs] = (200, 40, 220)

        q = analyze_image_quality(img, doc_type="surat_lamaran", run_qr=False)
        self.assertFalse(q.get("has_vivid_cluster"), "Scattered single-pixel chroma noise must NOT count as a vivid cluster")
        self.assertFalse(q["is_color"])


class TestSuratLamaranAuth(unittest.TestCase):
    """Task 2: High-precision, fail-closed meterai/e-meterai + signature + holistic auto-valid gate."""

    ref = {
        "nik": "3202015104050001",
        "nama": "ANGGITA LUSYANA SARI",
        "tempat_lahir": "SUKABUMI",
        "tgl_lahir": "2005-04-11",
    }

    # --- POSITIVE CASES (MUST BE ELIGIBLE) ---

    def test_valid_meterai_tempel_and_black_signature_eligible(self):
        pdf = _make_surat_lamaran_scanned_pdf(meterai_kind="tempel", sig_kind="black")
        res = analyze_bytes(pdf, "sl_tempel_ok.pdf", "surat_lamaran", "Umum", 8, self.ref)
        auth = res.get("surat_lamaran_auth") or {}
        self.assertTrue(res["ok"])
        self.assertTrue(auth.get("eligible_auto_valid"), f"Expected eligible, got: {auth} | findings={res['findings']}")
        self.assertEqual(auth["meterai"]["kind"], "meterai_tempel")
        self.assertEqual(auth["meterai"]["confidence"], "high")
        self.assertEqual(auth["signature"]["kind"], "ttd_basah")
        self.assertEqual(auth["signature"]["ink_color"], "black")
        self.assertEqual(auth["signature"]["confidence"], "high")
        self.assertFalse(any(f["severity"] in ("TMS", "WARN") for f in res["findings"]))
        self.assertLess(auth.get("auth_ms", 999.0), 50.0, f"Auth overhead too slow: {auth.get('auth_ms')}ms")
        # Ensure response is 100% JSON-serializable for FastAPI (no numpy int32/float32 leakage)
        json.dumps(res)

    def test_valid_digital_emeterai_and_black_signature_eligible(self):
        pdf = _make_digital_emeterai_pdf(with_signature=True)
        res = analyze_bytes(pdf, "sl_emeterai_ok.pdf", "surat_lamaran", "Umum", 8, self.ref)
        auth = res.get("surat_lamaran_auth") or {}
        self.assertTrue(res["ok"])
        self.assertEqual(res["ocr_tier"], "embedded")
        self.assertTrue(res["quality"]["any_color"], "Digital white PDF with pink e-meterai must be detected as color")
        self.assertFalse(any(f["tms_id"] == "2d" for f in res["findings"]))
        self.assertTrue(auth.get("eligible_auto_valid"), f"Expected eligible, got: {auth} | findings={res['findings']}")
        self.assertEqual(auth["meterai"]["kind"], "e_meterai")
        self.assertEqual(auth["meterai"]["confidence"], "high")
        self.assertEqual(auth["signature"]["confidence"], "high")
        self.assertLess(auth.get("auth_ms", 999.0), 50.0, f"Auth overhead too slow: {auth.get('auth_ms')}ms")

    def test_valid_digital_emeterai_and_tte_eligible(self):
        pdf = _make_digital_emeterai_pdf(with_signature=False, with_tte_marker=True)
        res = analyze_bytes(pdf, "sl_emeterai_tte.pdf", "surat_lamaran", "Umum", 8, self.ref)
        auth = res.get("surat_lamaran_auth") or {}
        self.assertTrue(auth.get("eligible_auto_valid"), f"Expected TTE eligible, got: {auth} | findings={res['findings']}")
        self.assertEqual(auth["meterai"]["kind"], "e_meterai")
        self.assertEqual(auth["signature"]["kind"], "tte")
        self.assertEqual(auth["signature"]["confidence"], "high")

    def test_upside_down_valid_surat_lamaran_escalates_and_passes(self):
        pdf = _make_surat_lamaran_scanned_pdf(meterai_kind="tempel", sig_kind="black", rotate_180=True)
        res = analyze_bytes(pdf, "sl_upside.pdf", "surat_lamaran", "Umum", 8, self.ref)
        auth = res.get("surat_lamaran_auth") or {}
        self.assertEqual(res["ocr_tier"], "verified_v5")
        self.assertTrue(auth.get("eligible_auto_valid"), f"Upside-down valid scan should pass after Tier-2 rotation: {auth}")

    # --- ADVERSARIAL NEGATIVE CASES (MUST FAIL-CLOSED: ZERO FALSE POSITIVES) ---

    def test_unsigned_meterai_tempel_with_black_hologram_rejected(self):
        # Critical Review Focus #2: black hologram strip on physical meterai must NEVER masquerade as signature!
        pdf = _make_surat_lamaran_scanned_pdf(meterai_kind="tempel", sig_kind="none")
        res = analyze_bytes(pdf, "sl_no_sig.pdf", "surat_lamaran", "Umum", 8, self.ref)
        auth = res.get("surat_lamaran_auth") or {}
        self.assertEqual(auth["meterai"]["confidence"], "high")
        self.assertFalse(auth["signature"]["detected"], f"Hologram strip must NOT trigger fake signature: {auth}")
        self.assertFalse(auth.get("eligible_auto_valid"))
        self.assertTrue(any(f["severity"] == "WARN" and f["tms_id"] == "2h" for f in res["findings"]))

    def test_signature_without_meterai_rejected(self):
        pdf = _make_surat_lamaran_scanned_pdf(meterai_kind="none", sig_kind="black")
        res = analyze_bytes(pdf, "sl_no_meterai.pdf", "surat_lamaran", "Umum", 8, self.ref)
        auth = res.get("surat_lamaran_auth") or {}
        self.assertFalse(auth["meterai"]["detected"])
        self.assertFalse(auth.get("eligible_auto_valid"))
        self.assertTrue(any(f["severity"] == "WARN" and f["tms_id"] == "2j" for f in res["findings"]))

    def test_neither_meterai_nor_signature_rejected(self):
        pdf = _make_surat_lamaran_scanned_pdf(meterai_kind="none", sig_kind="none")
        res = analyze_bytes(pdf, "sl_empty_sig.pdf", "surat_lamaran", "Umum", 8, self.ref)
        auth = res.get("surat_lamaran_auth") or {}
        self.assertFalse(auth["meterai"]["detected"])
        self.assertFalse(auth["signature"]["detected"])
        self.assertFalse(auth.get("eligible_auto_valid"))

    def test_blue_pen_signature_rejected_with_tms_2i_warn(self):
        # Juknis TMS 2i: blue ballpoint pen signature is NOT allowed!
        pdf = _make_surat_lamaran_scanned_pdf(meterai_kind="tempel", sig_kind="blue")
        res = analyze_bytes(pdf, "sl_blue_pen.pdf", "surat_lamaran", "Umum", 8, self.ref)
        auth = res.get("surat_lamaran_auth") or {}
        self.assertEqual(auth["signature"]["ink_color"], "non_black", f"Blue pen must be flagged non_black: {auth}")
        self.assertTrue(auth["signature"]["is_blue_ink"], f"Blue pen must set is_blue_ink=True: {auth}")
        self.assertGreaterEqual(auth["signature"]["blue_ink_ratio"], 0.28)
        self.assertFalse(auth.get("eligible_auto_valid"))
        self.assertTrue(any(f["severity"] == "WARN" and f["tms_id"] == "2i" for f in res["findings"]))

    def test_gray_signature_is_not_flagged_as_blue_ink(self):
        pdf = _make_surat_lamaran_scanned_pdf(meterai_kind="tempel", sig_kind="gray")
        res = analyze_bytes(pdf, "sl_gray_pen.pdf", "surat_lamaran", "Umum", 8, self.ref)
        auth = res.get("surat_lamaran_auth") or {}
        self.assertFalse(auth["signature"].get("is_blue_ink"), f"Gray pen must NOT be flagged blue: {auth}")
        self.assertEqual(auth["signature"]["ink_color"], "black", f"Gray pen should stay black/MS: {auth}")
        self.assertFalse(any(f["tms_id"] == "2i" for f in res["findings"]))

    def test_plain_blue_office_stamp_not_accepted_as_meterai(self):
        pdf = _make_surat_lamaran_scanned_pdf(meterai_kind="blue_stamp", sig_kind="black")
        res = analyze_bytes(pdf, "sl_blue_stamp.pdf", "surat_lamaran", "Umum", 8, self.ref)
        auth = res.get("surat_lamaran_auth") or {}
        self.assertNotEqual(auth["meterai"]["confidence"], "high", f"Blue office stamp must NOT pass as meterai: {auth}")
        self.assertFalse(auth.get("eligible_auto_valid"))

    def test_flat_pink_rectangle_not_accepted_as_meterai(self):
        pdf = _make_surat_lamaran_scanned_pdf(meterai_kind="flat_pink", sig_kind="black")
        res = analyze_bytes(pdf, "sl_flat_pink.pdf", "surat_lamaran", "Umum", 8, self.ref)
        auth = res.get("surat_lamaran_auth") or {}
        self.assertNotEqual(auth["meterai"]["confidence"], "high", f"Flat pink box must NOT pass as meterai: {auth}")
        self.assertFalse(auth.get("eligible_auto_valid"))

    def test_bw_photocopy_with_gray_meterai_and_signature_rejected(self):
        pdf = _make_surat_lamaran_scanned_pdf(meterai_kind="tempel", sig_kind="black", grayscale=True)
        res = analyze_bytes(pdf, "sl_bw.pdf", "surat_lamaran", "Umum", 8, self.ref)
        auth = res.get("surat_lamaran_auth") or {}
        self.assertTrue(any(f["severity"] == "TMS" and f["tms_id"] == "2d" for f in res["findings"]))
        self.assertFalse(auth.get("eligible_auto_valid"))

    def test_single_page_missing_pernyataan_rejected(self):
        pdf = _make_surat_lamaran_scanned_pdf(meterai_kind="tempel", sig_kind="black", pages=1)
        res = analyze_bytes(pdf, "sl_1page.pdf", "surat_lamaran", "Umum", 8, self.ref)
        auth = res.get("surat_lamaran_auth") or {}
        self.assertFalse(auth.get("eligible_auto_valid"))
        self.assertTrue(any(f["tms_id"] == "2e" for f in res["findings"]))

    def test_identity_mismatch_vs_ktp_blocks_auto_valid_including_on_cache_hit(self):
        pdf = _make_surat_lamaran_scanned_pdf(meterai_kind="tempel", sig_kind="black")
        # First call with matching reference -> populates RAM cache & eligible
        r_ok = analyze_bytes(pdf, "sl_cache_test.pdf", "surat_lamaran", "Umum", 8, self.ref)
        self.assertTrue(r_ok["surat_lamaran_auth"]["eligible_auto_valid"])
        # Second call on SAME bytes with DIFFERENT reference -> cache hit MUST block auto-valid!
        bad_ref = {**self.ref, "tgl_lahir": "2000-01-01"}
        r_bad = analyze_bytes(pdf, "sl_cache_test.pdf", "surat_lamaran", "Umum", 8, bad_ref)
        self.assertTrue(r_bad["cross_check"]["has_mismatch"])
        self.assertFalse(r_bad["surat_lamaran_auth"]["eligible_auto_valid"])

    def test_tiny_dot_and_flat_line_rejected_as_signature(self):
        for style in ("dot", "hline"):
            pdf = _make_surat_lamaran_scanned_pdf(meterai_kind="tempel", sig_kind=style)
            res = analyze_bytes(pdf, f"sl_{style}.pdf", "surat_lamaran", "Umum", 8, self.ref)
            auth = res.get("surat_lamaran_auth") or {}
            self.assertFalse(auth["signature"]["detected"], f"Style {style!r} must NOT pass as signature: {auth}")
            self.assertFalse(auth.get("eligible_auto_valid"))

    # --- REAL USER-UPLOADED SSCASN SCREENSHOT VERIFICATION ---

    def test_real_screenshot_1_meterai_tempel_and_signature(self):
        p = Path("/home/asus/.gemini/antigravity/brain/5db8e433-3591-4969-a17c-d38e0179aad2/.user_uploaded/media_1796477513716_05cd3599.png")
        if not p.exists():
            self.skipTest("Real screenshot 1 not present on this machine")
        img = cv2.imread(str(p))
        h, w = img.shape[:2]
        page_crop = img[int(h * 0.235) : int(h * 0.955), int(w * 0.324) : int(w * 0.695)]
        # Upscale viewer thumbnail to realistic 150-DPI width (~1150px)
        scale = 1150.0 / page_crop.shape[1]
        up = cv2.resize(page_crop, (1150, int(page_crop.shape[0] * scale)), interpolation=cv2.INTER_CUBIC)
        q = analyze_image_quality(up, doc_type="surat_lamaran", run_qr=False)
        self.assertTrue(q["is_color"])
        # Synthesize page_info with known anchor positions scaled to `up`
        pages_info = [{
            "index": 0,
            "bgr": up,
            "embedded_text": "",
            "needs_ocr": False,
            "ocr_entries": [
                ([[int(210 * scale), int(162 * scale)], [int(260 * scale), int(162 * scale)], [int(260 * scale), int(175 * scale)], [int(210 * scale), int(175 * scale)]], "Hormat saya,", 0.99),
                ([[int(196 * scale), int(230 * scale)], [int(275 * scale), int(230 * scale)], [int(275 * scale), int(244 * scale)], [int(196 * scale), int(244 * scale)]], "(ANGGITA LUSYANA SARI)", 0.99),
            ],
            "quality": q,
        }]
        auth = verify_surat_lamaran_auth(pages_info, "Hormat saya,\n(ANGGITA LUSYANA SARI)", {}, applicant_name="ANGGITA LUSYANA SARI")
        self.assertEqual(auth["meterai"]["confidence"], "high", f"Real screenshot 1 meterai failed: {auth}")
        self.assertEqual(auth["signature"]["confidence"], "high", f"Real screenshot 1 signature failed: {auth}")
        self.assertEqual(auth["signature"]["ink_color"], "black")

    def test_real_screenshot_2_pink_meterai_and_signature_not_bw(self):
        p = Path("/home/asus/.gemini/antigravity/brain/5db8e433-3591-4969-a17c-d38e0179aad2/.user_uploaded/media_1796477883532_e6d9bb55.png")
        if not p.exists():
            self.skipTest("Real screenshot 2 not present on this machine")
        img = cv2.imread(str(p))
        # Crop strictly inside the white PDF page (y=96..365, x=244..514) and embed into full A4 white canvas
        inner = img[96:365, 244:514]
        canvas = np.full((396, 280, 3), 255, dtype=np.uint8)
        canvas[120 : 120 + inner.shape[0], 5 : 5 + inner.shape[1]] = inner
        scale = 1240.0 / canvas.shape[1]
        up = cv2.resize(canvas, (1240, int(canvas.shape[0] * scale)), interpolation=cv2.INTER_CUBIC)
        q = analyze_image_quality(up, doc_type="surat_lamaran", run_qr=False)
        self.assertTrue(q["is_color"], f"Real screenshot 2 with bright pink meterai MUST be detected as color: {q}")
        pages_info = [{
            "index": 0,
            "bgr": up,
            "embedded_text": "",
            "needs_ocr": False,
            "ocr_entries": [
                # Actual pixel rows in `canvas` (inner placed at y=120, x=5):
                # "Hormat saya," at y=168..173, x=196..228; "(RANGGA YUDHISTYA)" at y=213..218, x=184..240
                ([[int(196 * scale), int(168 * scale)], [int(228 * scale), int(168 * scale)], [int(228 * scale), int(173 * scale)], [int(196 * scale), int(173 * scale)]], "Hormat saya,", 0.99),
                ([[int(184 * scale), int(213 * scale)], [int(240 * scale), int(213 * scale)], [int(240 * scale), int(218 * scale)], [int(184 * scale), int(218 * scale)]], "(RANGGA YUDHISTYA)", 0.99),
            ],
            "quality": q,
        }]
        auth = verify_surat_lamaran_auth(pages_info, "Hormat saya,\n(RANGGA YUDHISTYA)", {}, applicant_name="RANGGA YUDHISTYA")
        self.assertEqual(auth["meterai"]["confidence"], "high", f"Real screenshot 2 pink meterai failed: {auth}")
        self.assertEqual(auth["signature"]["confidence"], "high", f"Real screenshot 2 black signature failed: {auth}")
        self.assertEqual(auth["signature"]["ink_color"], "black")
        self.assertLess(auth["auth_ms"], 50.0, f"Real screenshot 2 auth too slow: {auth['auth_ms']}ms")

    def test_compact_overlapping_signature_crossing_meterai_right_edge_passes(self):
        # Portable synthetic reproduction of neat compact signatures that overlap onto the physical meterai
        # so only ~22x30px of cursive ink loops protrude out the right edge of the meterai.
        doc = pymupdf.open()
        h, w = 1754, 1240
        p1 = np.full((h, w, 3), 245, dtype=np.uint8)
        for lx, ly, txt, sc, th in [
            (110, 210, "Yth. Menteri Hukum Republik Indonesia", 0.68, 2),
            (110, 410, "Nama : SYACHFIRA PORBO MONICA", 0.64, 2),
            (110, 465, "NIK : 1807047003080004", 0.64, 2),
            (110, 520, "Tempat/Tanggal Lahir : Lampung, 30 Maret 2008", 0.64, 2),
            (110, 680, "Seleksi Pengadaan ASN Kementerian Hukum T.A. 2026", 0.60, 2),
            (110, 860, "1. Tidak pernah dipidana penjara;", 0.62, 2),
            (110, 930, "2. Tidak pernah diberhentikan tidak hormat;", 0.62, 2),
            (110, 1000, "3. Tidak berkedudukan sebagai calon PNS;", 0.62, 2),
            (110, 1070, "4. Tidak menjadi pengurus partai politik;", 0.62, 2),
            (110, 1140, "5. Bersedia ditempatkan di seluruh NKRI;", 0.62, 2),
        ]:
            cv2.putText(p1, txt, (lx, ly), cv2.FONT_HERSHEY_SIMPLEX, sc, (25, 25, 25), th, cv2.LINE_AA)

        # Dim gray phone-photo page 2 (background ~170 like real mobile camera scan)
        p2 = np.full((h, w, 3), 172, dtype=np.uint8)
        for lx, ly, txt, sc, th in [
            (110, 180, "6. Warga Negara Indonesia bertakwa;", 0.62, 2),
            (110, 250, "7. Tidak terlibat organisasi terlarang;", 0.62, 2),
            (110, 320, "8. Tidak mengonsumsi narkotika;", 0.62, 2),
            (110, 390, "9. Tidak mengajukan pindah 5 tahun;", 0.62, 2),
            (110, 460, "10. Memenuhi seluruh persyaratan;", 0.62, 2),
            (110, 530, "11. Semua keterangan dan dokumen benar.", 0.62, 2),
            (110, 620, "Demikian pernyataan ini saya buat dengan sesungguhnya.", 0.60, 2),
            (110, 690, "Atas perhatian Bapak/Ibu, saya ucapkan terima kasih.", 0.60, 2),
            (760, 780, "Hormat saya,", 0.65, 2),
            (660, 1040, "(SYACHFIRA PORBO MONICA)", 0.62, 2),
        ]:
            cv2.putText(p2, txt, (lx, ly), cv2.FONT_HERSHEY_SIMPLEX, sc, (25, 25, 25), th, cv2.LINE_AA)

        mx, my = 660, 825
        _draw_meterai_tempel(p2, mx, my, w=180, h=140, grayscale=False)
        # Compact overlapping cursive loops: starts inside meterai right half, sticks out ~24x32px to the right
        pts = np.array([
            [mx + 145, my + 82], [mx + 178, my + 62], [mx + 194, my + 78],
            [mx + 204, my + 56], [mx + 208, my + 86], [mx + 190, my + 88],
            [mx + 212, my + 76],
        ], dtype=np.int32)
        cv2.polylines(p2, [pts], False, (22, 22, 22), 3, cv2.LINE_AA)

        for im in (p1, p2):
            ok, buf = cv2.imencode(".jpg", im, [int(cv2.IMWRITE_JPEG_QUALITY), 86])
            assert ok
            pg = doc.new_page(width=595, height=842)
            pg.insert_image(pg.rect, stream=buf.tobytes())
        pdf_bytes = doc.tobytes()
        doc.close()

        ref = {
            "nik": "1807047003080004",
            "nama": "SYACHFIRA PORBO MONICA",
            "tempat_lahir": "LAMPUNG",
            "tgl_lahir": "2008-03-30",
        }
        res = analyze_bytes(pdf_bytes, "sl_compact_overlap.pdf", "surat_lamaran", "Umum", 8, ref)
        auth = res.get("surat_lamaran_auth") or {}
        self.assertTrue(auth.get("eligible_auto_valid"), f"Compact overlapping signature should pass: {auth} | findings={res['findings']}")
        self.assertEqual(auth["signature"]["confidence"], "high")
        self.assertEqual(auth["signature"]["ink_color"], "black")

    def test_thin_vertical_stamp_edge_artifact_not_accepted_as_overlapping_signature(self):
        # Adversarial guard: a 3px vertical dark border/shadow along the right side of an unsigned meterai MUST stay rejected.
        pdf = _make_surat_lamaran_scanned_pdf(meterai_kind="tempel", sig_kind="none")
        doc = pymupdf.open(stream=pdf, filetype="pdf")
        pix = doc[1].get_pixmap(dpi=150, colorspace=pymupdf.csRGB)
        arr = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, 3)
        bgr = cv2.cvtColor(arr, cv2.COLOR_RGB2BGR)
        doc.close()
        # Draw a thin 3px vertical shadow line right beside the meterai right edge (x=838, y=845..985)
        cv2.line(bgr, (840, 860), (840, 960), (30, 30, 30), 3)
        from inspector import _run_ocr_with_entries
        txt, _, _, entries = _run_ocr_with_entries(bgr, precision=False)
        pages_info = [{"index": 0, "bgr": bgr, "embedded_text": "", "needs_ocr": False, "ocr_entries": entries, "quality": None}]
        auth = verify_surat_lamaran_auth(pages_info, txt, {}, applicant_name="ANGGITA LUSYANA SARI")
        self.assertEqual(auth["meterai"]["confidence"], "high")
        self.assertFalse(auth["signature"]["detected"], f"Thin vertical border line must NOT pass as signature: {auth}")

    def test_real_screenshot_3_compact_overlapping_signature_and_erased_adversarial(self):
        p = Path("/home/asus/.gemini/antigravity/brain/5db8e433-3591-4969-a17c-d38e0179aad2/.user_uploaded/media_1796479954512_a3429023.png")
        if not p.exists():
            self.skipTest("Real screenshot 3 not present on this machine")
        from inspector import _run_ocr_with_entries

        img = cv2.imread(str(p))
        h, w = img.shape[:2]
        crop = img[int(h * 0.23) : int(h * 0.92), int(w * 0.228) : int(w * 0.508)]
        ch, cw = crop.shape[:2]
        full_w = int(cw * 1.65)
        full_h = int(full_w * 1.414)
        bg_color = np.median(crop[-30:, -30:].reshape(-1, 3), axis=0).astype(np.uint8)
        canvas = np.full((full_h, full_w, 3), bg_color, dtype=np.uint8)
        y_off = full_h - ch - int(full_h * 0.08)
        x_off = full_w - cw
        canvas[y_off : y_off + ch, x_off : x_off + cw] = crop
        sc = 1240.0 / full_w
        a4 = cv2.resize(canvas, (1240, int(full_h * sc)), interpolation=cv2.INTER_CUBIC)

        txt, _, _, entries = _run_ocr_with_entries(a4, precision=False)
        pages_info = [{"index": 0, "bgr": a4, "embedded_text": "", "needs_ocr": False, "ocr_entries": entries, "quality": None}]
        auth = verify_surat_lamaran_auth(pages_info, txt, {}, applicant_name="SYACHFIRA PORBO MONICA")
        self.assertEqual(auth["meterai"]["confidence"], "high", f"Real screenshot 3 meterai failed: {auth}")
        self.assertEqual(auth["signature"]["confidence"], "high", f"Real screenshot 3 compact overlapping signature failed: {auth}")
        self.assertEqual(auth["signature"]["ink_color"], "black")
        self.assertLess(auth["auth_ms"], 50.0)

        # Adversarial counter-test: erase ONLY the protruding signature to the right of meterai -> MUST reject!
        erased = a4.copy()
        # Erase x=940..1080, y=1255..1345 (right of meterai between Hormat saya and (SYACHFIRA...))
        erased[1255:1345, 955:1080] = bg_color
        pages_erased = [{"index": 0, "bgr": erased, "embedded_text": "", "needs_ocr": False, "ocr_entries": entries, "quality": None}]
        auth_erased = verify_surat_lamaran_auth(pages_erased, txt, {}, applicant_name="SYACHFIRA PORBO MONICA")
        self.assertEqual(auth_erased["meterai"]["confidence"], "high")
        self.assertFalse(auth_erased["signature"]["detected"], f"Erased unsigned screenshot 3 MUST reject signature: {auth_erased}")

    def test_auth_returns_full_page_normalized_bboxes_upright_and_rotated_180(self):
        pdf_bytes = _make_surat_lamaran_scanned_pdf(meterai_kind="tempel", sig_kind="black")
        res = analyze_bytes(pdf_bytes, "sl_bbox_upright.pdf", "surat_lamaran", "Umum", 8, {
            "nik": "3273011910990001", "nama": "ANGGITA LUSYANA SARI", "tempat_lahir": "BANDUNG", "tgl_lahir": "1999-10-19",
        })
        auth = res["surat_lamaran_auth"]
        self.assertEqual(auth.get("signing_page_index"), 1)
        m_box = auth.get("meterai_bbox_norm")
        s_box = auth.get("signature_bbox_norm")
        r_box = auth.get("roi_bbox_norm")
        self.assertIsInstance(m_box, list)
        self.assertEqual(len(m_box), 4)
        self.assertIsInstance(s_box, list)
        self.assertEqual(len(s_box), 4)
        self.assertIsInstance(r_box, list)
        for box in (m_box, s_box, r_box):
            self.assertTrue(0.0 <= box[0] < box[2] <= 1.0, box)
            self.assertTrue(0.0 <= box[1] < box[3] <= 1.0, box)
        # Upright signing block is in the lower half of page 2
        self.assertGreater(m_box[1], 0.40)
        self.assertGreater(s_box[1], 0.40)

        # Now rotate page 2 by 180° — un-flipped normalized bboxes MUST land in the upper half of raw rotated image!
        doc = pymupdf.open(stream=pdf_bytes, filetype="pdf")
        pix = doc[1].get_pixmap(dpi=150, colorspace=pymupdf.csRGB)
        arr = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, 3)
        bgr_rot = cv2.rotate(cv2.cvtColor(arr, cv2.COLOR_RGB2BGR), cv2.ROTATE_180)
        doc.close()
        from inspector import _run_ocr_with_entries
        txt_r, _, _, entries_r = _run_ocr_with_entries(bgr_rot, precision=True)
        auth_rot = verify_surat_lamaran_auth(
            [{"index": 1, "bgr": bgr_rot, "embedded_text": "", "needs_ocr": False, "ocr_entries": entries_r, "quality": None}],
            txt_r, {}, applicant_name="ANGGITA LUSYANA SARI",
        )
        m_rot = auth_rot.get("meterai_bbox_norm")
        s_rot = auth_rot.get("signature_bbox_norm")
        self.assertIsInstance(m_rot, list)
        self.assertIsInstance(s_rot, list)
        # In the 180°-rotated image, the signing block sits in the top half (y < 0.60)
        self.assertLess(m_rot[3], 0.65, m_rot)
        self.assertLess(s_rot[3], 0.65, s_rot)

    def test_thin_sweeping_overlapping_signature_tail_passes(self):
        # Regression for Kirana-style signatures: ~70% of vertical loops sit on top of physical Meterai Tempel,
        # leaving a thin, gently sloped sweeping horizontal tail protruding to the right of the meterai.
        doc = pymupdf.open()
        h, w = 1754, 1240
        p1 = np.full((h, w, 3), 255, dtype=np.uint8)
        for lx, ly, txt, sc, th in [
            (110, 210, "Yth. Menteri Hukum Republik Indonesia", 0.68, 2),
            (110, 410, "Nama : KIRANA LARASATI NINGRUM", 0.64, 2),
            (110, 465, "NIK : 7371134609070002", 0.64, 2),
            (110, 520, "Tempat/Tanggal Lahir : Makassar, 06 September 2007", 0.64, 2),
            (110, 680, "Seleksi Pengadaan ASN Kementerian Hukum T.A. 2026", 0.60, 2),
            (110, 860, "1. Tidak pernah dipidana penjara;", 0.62, 2),
            (110, 930, "2. Tidak pernah diberhentikan tidak hormat;", 0.62, 2),
            (110, 1000, "3. Tidak berkedudukan sebagai calon PNS;", 0.62, 2),
            (110, 1070, "4. Tidak menjadi pengurus partai politik;", 0.62, 2),
            (110, 1140, "5. Bersedia ditempatkan di seluruh NKRI;", 0.62, 2),
        ]:
            cv2.putText(p1, txt, (lx, ly), cv2.FONT_HERSHEY_SIMPLEX, sc, (25, 25, 25), th, cv2.LINE_AA)

        p2 = np.full((h, w, 3), 255, dtype=np.uint8)
        for lx, ly, txt, sc, th in [
            (110, 180, "6. Warga Negara Indonesia bertakwa;", 0.62, 2),
            (110, 250, "7. Tidak terlibat organisasi terlarang;", 0.62, 2),
            (110, 320, "8. Tidak mengonsumsi narkotika;", 0.62, 2),
            (110, 390, "9. Tidak mengajukan pindah 5 tahun;", 0.62, 2),
            (110, 460, "10. Memenuhi seluruh persyaratan;", 0.62, 2),
            (110, 530, "11. Semua keterangan dan dokumen benar.", 0.62, 2),
            (110, 620, "Demikian pernyataan ini saya buat dengan sesungguhnya.", 0.60, 2),
            (110, 690, "Atas perhatian Bapak/Ibu, saya ucapkan terima kasih.", 0.60, 2),
            (775, 780, "Hormat saya,", 0.65, 2),
            (675, 975, "(KIRANA LARASATI NINGRUM)", 0.60, 2),
        ]:
            cv2.putText(p2, txt, (lx, ly), cv2.FONT_HERSHEY_SIMPLEX, sc, (25, 25, 25), th, cv2.LINE_AA)

        mx, my = 660, 800
        _draw_meterai_tempel(p2, mx, my, w=192, h=140, grayscale=False)
        # Main vertical K-stroke inside meterai + ONLY a thin gently-sloped 1px sweeping tail protruding right
        cv2.line(p2, (mx + 162, my + 28), (mx + 154, my + 122), (35, 35, 35), 2, cv2.LINE_AA)
        cv2.line(p2, (mx + 130, my + 76), (mx + 338, my + 56), (45, 45, 45), 1, cv2.LINE_AA)

        for im in (p1, p2):
            ok, buf = cv2.imencode(".jpg", im, [int(cv2.IMWRITE_JPEG_QUALITY), 88])
            assert ok
            pg = doc.new_page(width=595, height=842)
            pg.insert_image(pg.rect, stream=buf.tobytes())
        pdf_bytes = doc.tobytes()
        doc.close()

        ref = {
            "nik": "7371134609070002",
            "nama": "KIRANA LARASATI NINGRUM",
            "tempat_lahir": "MAKASSAR",
            "tgl_lahir": "2007-09-06",
        }
        res = analyze_bytes(pdf_bytes, "sl_kirana_thin_tail.pdf", "surat_lamaran", "Umum", 8, ref)
        auth = res.get("surat_lamaran_auth") or {}
        self.assertTrue(auth.get("eligible_auto_valid"), f"Thin sweeping overlapping signature should pass: {auth} | findings={res['findings']}")
        self.assertEqual(auth["signature"]["confidence"], "high")
        self.assertEqual(auth["signature"]["ink_color"], "black")
        self.assertLess(auth.get("auth_ms", 999.0), 50.0)

    def test_skewed_and_dashed_blank_horizontal_underlines_stay_rejected(self):
        # Adversarial guard: 0-deg, 2-deg skewed, and dashed blank horizontal underlines MUST stay rejected!
        pdf = _make_surat_lamaran_scanned_pdf(meterai_kind="tempel", sig_kind="none")
        doc = pymupdf.open(stream=pdf, filetype="pdf")
        pix = doc[1].get_pixmap(dpi=150, colorspace=pymupdf.csRGB)
        arr = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, 3)
        base_bgr = cv2.cvtColor(arr, cv2.COLOR_RGB2BGR)
        doc.close()

        from inspector import _run_ocr_with_entries
        txt, _, _, entries = _run_ocr_with_entries(base_bgr, precision=False)

        variants = []
        # 1. Slightly tilted (2.0 deg) straight blank underline right of meterai (rise 6px over 170px)
        v_skew = base_bgr.copy()
        cv2.line(v_skew, (830, 915), (1000, 909), (25, 25, 25), 2, cv2.LINE_AA)
        variants.append(("skewed_2deg_hline", v_skew))

        # 2. Dashed blank horizontal underline right of meterai
        v_dash = base_bgr.copy()
        for dx in (832, 888, 944):
            cv2.line(v_dash, (dx, 915), (dx + 42, 915), (25, 25, 25), 2)
        variants.append(("dashed_hline", v_dash))

        for name, bgr in variants:
            pages_info = [{"index": 0, "bgr": bgr, "embedded_text": "", "needs_ocr": False, "ocr_entries": entries, "quality": None}]
            auth = verify_surat_lamaran_auth(pages_info, txt, {}, applicant_name="ANGGITA LUSYANA SARI")
            self.assertEqual(auth["meterai"]["confidence"], "high")
            self.assertFalse(auth["signature"]["detected"], f"Blank underline variant {name!r} MUST stay rejected: {auth}")

    def test_real_screenshot_4_kirana_thin_sweeping_signature_and_erased_adversarial(self):
        p = Path("/home/asus/.gemini/antigravity/brain/5ec66f31-228d-4c62-aeee-371123188ebe/.user_uploaded/media_1796617193033_af356b66.png")
        if not p.exists():
            self.skipTest("Real screenshot 4 (Kirana) not present on this machine")
        import surat_lamaran_auth as sla

        img = cv2.imread(str(p))
        page = img[92:379, 230:528]
        inner = page[0:272, 11:295]
        ih, iw = inner.shape[:2]
        a4_w, a4_h = 1240, 1754
        sc = a4_w / float(iw)
        up_inner = cv2.resize(inner, (a4_w, int(round(ih * sc))), interpolation=cv2.INTER_CUBIC)
        a4 = np.full((a4_h, a4_w, 3), 255, dtype=np.uint8)
        h_copy = min(up_inner.shape[0], a4_h - 100)
        a4[100 : 100 + h_copy, :] = up_inner[:h_copy, :]

        entries = [
            ([[775, 373], [906, 373], [906, 390], [775, 390]], "Hormat saya,", 0.99),
            ([[677, 558], [1004, 558], [1004, 577], [677, 577]], "(KIRANA LARASATI NINGRUM)", 0.99),
        ]

        # Test native-thin-pen sharpened version (undoing 4.3x cubic blur so sweeping tail matches real 150-DPI scan)
        sharp = a4.copy()
        k3 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
        sharp[395:555, 853:1040] = cv2.dilate(sharp[395:555, 853:1040], k3)

        pages_sharp = [{"index": 0, "bgr": sharp, "embedded_text": "", "needs_ocr": False, "ocr_entries": entries, "quality": None}]
        auth_sharp = verify_surat_lamaran_auth(pages_sharp, "Hormat saya,\n(KIRANA LARASATI NINGRUM)", {}, applicant_name="KIRANA LARASATI NINGRUM")
        self.assertEqual(auth_sharp["meterai"]["confidence"], "high")
        self.assertEqual(auth_sharp["signature"]["confidence"], "high", f"Sharpened Kirana signature should pass: {auth_sharp}")
        self.assertEqual(auth_sharp["signature"]["ink_color"], "black")

        # Even if real scan's yellow meterai right edge sits 3-6px further right:
        items = sla._entries_to_items(entries)
        rows = sla._group_items_into_rows(items)
        top_row, bot_row, _ = sla._find_anchors(rows, a4_h, "KIRANA LARASATI NINGRUM")
        ry0, ry1 = max(0, int(top_row["y1"]) + 1), min(a4_h, int(bot_row["y0"]) - 1)
        cx = (top_row["x_mid"] + bot_row["x_mid"]) / 2.0
        rx0, rx1 = max(0, int(cx - 0.34 * a4_w)), min(a4_w, int(cx + 0.34 * a4_w))
        roi_bgr = sharp[ry0:ry1, rx0:rx1]
        roi_hsv = cv2.cvtColor(roi_bgr, cv2.COLOR_BGR2HSV)
        roi_gray = cv2.cvtColor(roi_bgr, cv2.COLOR_BGR2GRAY)
        m_box = auth_sharp["meterai"]["bbox"]
        for shift in (3, 6):
            sig_sh = sla._detect_signature_in_roi(
                roi_hsv, roi_gray, a4_w, a4_h, (rx0, ry0), top_row, bot_row, items,
                "KIRANA LARASATI NINGRUM", [m_box[0], m_box[1], m_box[2] + shift, m_box[3]], {}, [],
            )
            self.assertEqual(sig_sh["confidence"], "high", f"Sharpened Kirana (mx1+{shift}px) should pass: {sig_sh}")

        # Adversarial counter-test: erase ONLY the protruding signature to the right of meterai -> MUST reject!
        erased = a4.copy()
        erased[395:555, 853:1040] = 255
        pages_erased = [{"index": 0, "bgr": erased, "embedded_text": "", "needs_ocr": False, "ocr_entries": entries, "quality": None}]
        auth_erased = verify_surat_lamaran_auth(pages_erased, "Hormat saya,\n(KIRANA LARASATI NINGRUM)", {}, applicant_name="KIRANA LARASATI NINGRUM")
        self.assertEqual(auth_erased["meterai"]["confidence"], "high")
        self.assertFalse(auth_erased["signature"]["detected"], f"Erased unsigned Kirana MUST reject signature: {auth_erased}")

    # --- REGRESSION TESTS FOR REAL-WORLD METERAI & TTD DETECTION BUGS ---

    def _base_sig_page_entries(self, nama: str = "BUDI SANTOSO") -> list:
        return [
            ([[110, 240], [650, 240], [650, 265], [110, 265]], "2. Tidak pernah diberhentikan dengan hormat", 0.99),
            ([[110, 500], [650, 500], [650, 525], [110, 525]], "6. Warga Negara Indonesia yang bertakwa", 0.99),
            ([[760, 760], [910, 760], [910, 785], [760, 785]], "Hormat saya,", 0.99),
            ([[680, 1060], [980, 1060], [980, 1085], [680, 1085]], f"({nama})", 0.99),
        ]

    def test_warm_indoor_phone_photo_meterai_and_black_ink_pass(self):
        # Warm yellow-tinted paper (BGR 195,226,242) + warm-lit black pen must NOT break meterai OR trigger TMS 2i.
        p = np.full((1754, 1240, 3), (195, 226, 242), dtype=np.uint8)
        _draw_meterai_tempel(p, 650, 845)
        _draw_signature(p, 820, 857, color=(38, 48, 56), thickness=3)
        entries = self._base_sig_page_entries()
        auth = verify_surat_lamaran_auth(
            [{"index": 1, "bgr": p, "embedded_text": "", "needs_ocr": False, "ocr_entries": entries, "quality": None}],
            " ".join(e[1] for e in entries), {}, applicant_name="BUDI SANTOSO",
        )
        self.assertEqual(auth["meterai"]["confidence"], "high", auth)
        self.assertEqual(auth["meterai"]["kind"], "meterai_tempel")
        self.assertEqual(auth["signature"]["confidence"], "high", auth)
        self.assertEqual(auth["signature"]["ink_color"], "black", auth)

    def test_warm_photo_with_blue_pen_still_flagged_non_black(self):
        # Adversarial: WB normalization must NOT hide a real blue ballpoint pen signature!
        p = np.full((1754, 1240, 3), (195, 226, 242), dtype=np.uint8)
        _draw_meterai_tempel(p, 650, 845)
        _draw_signature(p, 820, 857, color=(215, 75, 20), thickness=3)
        entries = self._base_sig_page_entries()
        auth = verify_surat_lamaran_auth(
            [{"index": 1, "bgr": p, "embedded_text": "", "needs_ocr": False, "ocr_entries": entries, "quality": None}],
            " ".join(e[1] for e in entries), {}, applicant_name="BUDI SANTOSO",
        )
        self.assertEqual(auth["meterai"]["confidence"], "high", auth)
        self.assertEqual(auth["signature"]["ink_color"], "non_black", auth)

    def test_flattened_framed_emeterai_without_pdf_metadata_passes_and_unsigned_rejects(self):
        def _draw_framed(img: np.ndarray) -> None:
            x, y, sz = 650, 845, 165
            pink = (165, 48, 225)
            cv2.rectangle(img, (x, y), (x + sz, y + sz), (255, 255, 255), -1)
            cv2.rectangle(img, (x, y), (x + sz, y + sz), pink, 4)
            qx, qy, qc = x + 10, y + 18, 4
            for r in range(18):
                for c in range(18):
                    if (r + c) % 2 == 0 or (r * 3 + c * 5) % 4 == 0:
                        cv2.rectangle(img, (qx + c * qc, qy + r * qc), (qx + (c + 1) * qc - 1, qy + (r + 1) * qc - 1), (15, 15, 15), -1)
            cv2.circle(img, (x + sz - 38, y + 45), 14, pink, -1)
            cv2.putText(img, "10000", (x + sz - 72, y + 88), cv2.FONT_HERSHEY_SIMPLEX, 0.48, pink, 2)
            cv2.putText(img, "METERAI", (x + sz - 76, y + 116), cv2.FONT_HERSHEY_SIMPLEX, 0.38, pink, 1)
            cv2.putText(img, "ELEKTRONIK", (x + sz - 82, y + 134), cv2.FONT_HERSHEY_SIMPLEX, 0.32, (30, 30, 30), 1)

        entries = self._base_sig_page_entries()

        # Signed -> both e-Meterai & black signature pass high-confidence (no PDF metadata needed!)
        p_ok = np.full((1754, 1240, 3), 250, dtype=np.uint8)
        _draw_framed(p_ok)
        _draw_signature(p_ok, 825, 857, color=(20, 20, 20), thickness=3)
        auth_ok = verify_surat_lamaran_auth(
            [{"index": 1, "bgr": p_ok, "embedded_text": "", "needs_ocr": False, "ocr_entries": entries, "quality": None}],
            " ".join(e[1] for e in entries), {}, applicant_name="BUDI SANTOSO",
        )
        self.assertEqual(auth_ok["meterai"]["confidence"], "high", auth_ok)
        self.assertEqual(auth_ok["meterai"]["kind"], "e_meterai", auth_ok)
        self.assertEqual(auth_ok["signature"]["confidence"], "high", auth_ok)
        self.assertEqual(auth_ok["signature"]["ink_color"], "black", auth_ok)

        # Unsigned -> e-Meterai detected, QR checkerboard MUST NOT count as signature!
        p_no = np.full((1754, 1240, 3), 250, dtype=np.uint8)
        _draw_framed(p_no)
        auth_no = verify_surat_lamaran_auth(
            [{"index": 1, "bgr": p_no, "embedded_text": "", "needs_ocr": False, "ocr_entries": entries, "quality": None}],
            " ".join(e[1] for e in entries), {}, applicant_name="BUDI SANTOSO",
        )
        self.assertEqual(auth_no["meterai"]["confidence"], "high", auth_no)
        self.assertFalse(auth_no["signature"]["detected"], auth_no)

    def test_signature_crossing_left_edge_of_meterai_passes(self):
        p = np.full((1754, 1240, 3), 250, dtype=np.uint8)
        _draw_meterai_tempel(p, 790, 845)
        pts = np.array([[760, 910], [775, 880], [790, 920], [805, 875], [820, 915]], dtype=np.int32)
        cv2.polylines(p, [pts], False, (20, 20, 20), 2, cv2.LINE_AA)
        entries = self._base_sig_page_entries()
        auth = verify_surat_lamaran_auth(
            [{"index": 1, "bgr": p, "embedded_text": "", "needs_ocr": False, "ocr_entries": entries, "quality": None}],
            " ".join(e[1] for e in entries), {}, applicant_name="BUDI SANTOSO",
        )
        self.assertEqual(auth["meterai"]["confidence"], "high", auth)
        self.assertEqual(auth["signature"]["confidence"], "high", auth)
        self.assertEqual(auth["signature"]["ink_color"], "black", auth)

    def test_cursive_signature_read_as_applicant_name_not_masked(self):
        p = np.full((1754, 1240, 3), 250, dtype=np.uint8)
        _draw_meterai_tempel(p, 650, 845)
        _draw_signature(p, 820, 857, color=(20, 20, 20), thickness=3)
        entries = self._base_sig_page_entries("BUDI SANTOSO")
        # RapidOCR transcribes the handwritten signature in the open gap as "Budi"
        entries.append(([[815, 860], [985, 860], [985, 955], [815, 955]], "Budi", 0.72))
        auth = verify_surat_lamaran_auth(
            [{"index": 1, "bgr": p, "embedded_text": "", "needs_ocr": False, "ocr_entries": entries, "quality": None}],
            " ".join(e[1] for e in entries), {}, applicant_name="BUDI SANTOSO",
        )
        self.assertEqual(auth["meterai"]["confidence"], "high", auth)
        self.assertEqual(auth["signature"]["confidence"], "high", auth)
        self.assertEqual(auth["signature"]["ink_color"], "black", auth)

    def test_body_dengan_hormat_does_not_trigger_false_rotation_180(self):
        p = np.full((1754, 1240, 3), 250, dtype=np.uint8)
        _draw_meterai_tempel(p, 650, 845)
        _draw_signature(p, 820, 857, color=(20, 20, 20), thickness=3)
        # Simulate OCR dropping "Hormat saya," and "(BUDI SANTOSO)" while point #2 still contains "dengan hormat"
        entries = [
            ([[110, 240], [650, 240], [650, 265], [110, 265]], "2. Tidak pernah diberhentikan dengan hormat", 0.99),
            ([[110, 500], [650, 500], [650, 525], [110, 525]], "6. Warga Negara Indonesia yang bertakwa", 0.99),
        ]
        auth = verify_surat_lamaran_auth(
            [{"index": 1, "bgr": p, "embedded_text": "", "needs_ocr": False, "ocr_entries": entries, "quality": None}],
            " ".join(e[1] for e in entries), {}, applicant_name="BUDI SANTOSO",
        )
        self.assertFalse(auth["is_rotated_180"], auth)
        self.assertEqual(auth["meterai"]["confidence"], "high", auth)
        self.assertEqual(auth["signature"]["confidence"], "high", auth)

    def test_left_aligned_hormat_saya_with_right_aligned_meterai_passes(self):
        p = np.full((1754, 1240, 3), 250, dtype=np.uint8)
        _draw_meterai_tempel(p, 750, 845)
        _draw_signature(p, 920, 857, color=(20, 20, 20), thickness=3)
        entries = [
            ([[110, 760], [280, 760], [280, 785], [110, 785]], "Hormat saya,", 0.99),
            ([[680, 1060], [980, 1060], [980, 1085], [680, 1085]], "(BUDI SANTOSO)", 0.99),
        ]
        auth = verify_surat_lamaran_auth(
            [{"index": 1, "bgr": p, "embedded_text": "", "needs_ocr": False, "ocr_entries": entries, "quality": None}],
            " ".join(e[1] for e in entries), {}, applicant_name="BUDI SANTOSO",
        )
        self.assertEqual(auth["meterai"]["confidence"], "high", auth)
        self.assertEqual(auth["signature"]["confidence"], "high", auth)

    def test_faded_meterai_tempel_passes_via_crop_ocr_and_bw_stays_rejected(self):
        entries = self._base_sig_page_entries()

        # Pale/faded real Meterai Tempel (saturation ~30) with readable text + hologram
        p_fade = np.full((1754, 1240, 3), 250, dtype=np.uint8)
        x, y, w, h = 650, 845, 185, 148
        cv2.rectangle(p_fade, (x, y), (x + w, y + h), (218, 210, 238), -1)
        cv2.rectangle(p_fade, (x, y), (x + w, y + h), (195, 182, 222), 3)
        cv2.rectangle(p_fade, (x + 2, y + 2), (x + int(w * 0.21), y + h - 2), (60, 60, 60), -1)
        for dy in range(10, h - 10, 10):
            cv2.line(p_fade, (x + 40, y + dy), (x + w - 6, y + dy), (195, 185, 220), 1)
        cv2.putText(p_fade, "10000", (x + 46, y + 42), cv2.FONT_HERSHEY_SIMPLEX, 0.58, (70, 70, 70), 2)
        cv2.putText(p_fade, "METERAI", (x + 46, y + 86), cv2.FONT_HERSHEY_SIMPLEX, 0.52, (70, 70, 70), 2)
        cv2.putText(p_fade, "TEMPEL", (x + 50, y + 112), cv2.FONT_HERSHEY_SIMPLEX, 0.52, (70, 70, 70), 2)
        _draw_signature(p_fade, 820, 857, color=(25, 25, 25), thickness=3)
        auth_fade = verify_surat_lamaran_auth(
            [{"index": 1, "bgr": p_fade, "embedded_text": "", "needs_ocr": False, "ocr_entries": entries, "quality": None}],
            " ".join(e[1] for e in entries), {}, applicant_name="BUDI SANTOSO",
        )
        self.assertEqual(auth_fade["meterai"]["confidence"], "high", auth_fade)
        self.assertEqual(auth_fade["signature"]["confidence"], "high", auth_fade)

        # Warm-tinted B&W photocopy (grayscale meterai photographed under warm light) MUST stay rejected!
        p_bw = np.full((1754, 1240, 3), 240, dtype=np.uint8)
        _draw_meterai_tempel(p_bw, 650, 845, grayscale=True)
        _draw_signature(p_bw, 820, 857, color=(25, 25, 25), thickness=3)
        # Apply uniform warm tungsten tint across the entire grayscale photocopy
        p_bw = np.clip(p_bw.astype(np.float32) * np.array([0.80, 0.93, 1.0]), 0, 255).astype(np.uint8)
        auth_bw = verify_surat_lamaran_auth(
            [{"index": 1, "bgr": p_bw, "embedded_text": "", "needs_ocr": False, "ocr_entries": entries, "quality": None}],
            " ".join(e[1] for e in entries), {}, applicant_name="BUDI SANTOSO",
        )
        self.assertFalse(auth_bw["meterai"]["detected"], auth_bw)

    def test_silver_reflective_hologram_meterai_passes_via_crop_ocr(self):
        p = np.full((1754, 1240, 3), 250, dtype=np.uint8)
        x, y, w, h = 650, 845, 185, 148
        cv2.rectangle(p, (x, y), (x + w, y + h), (190, 175, 225), -1)
        cv2.rectangle(p, (x, y), (x + w, y + h), (130, 85, 215), 3)
        cv2.rectangle(p, (x + 2, y + 2), (x + int(w * 0.21), y + h - 2), (175, 175, 175), -1)
        for dy in range(10, h - 10, 10):
            cv2.line(p, (x + 40, y + dy), (x + w - 6, y + dy), (130, 85, 215), 1)
        cv2.putText(p, "10000", (x + 46, y + 42), cv2.FONT_HERSHEY_SIMPLEX, 0.58, (30, 30, 30), 2)
        cv2.putText(p, "METERAI", (x + 46, y + 86), cv2.FONT_HERSHEY_SIMPLEX, 0.52, (35, 35, 35), 2)
        cv2.putText(p, "TEMPEL", (x + 50, y + 112), cv2.FONT_HERSHEY_SIMPLEX, 0.52, (35, 35, 35), 2)
        _draw_signature(p, 820, 857, color=(20, 20, 20), thickness=3)
        entries = self._base_sig_page_entries()
        auth = verify_surat_lamaran_auth(
            [{"index": 1, "bgr": p, "embedded_text": "", "needs_ocr": False, "ocr_entries": entries, "quality": None}],
            " ".join(e[1] for e in entries), {}, applicant_name="BUDI SANTOSO",
        )
        self.assertEqual(auth["meterai"]["confidence"], "high", auth)
        self.assertEqual(auth["signature"]["confidence"], "high", auth)

    def test_page_selection_keeps_page2_when_it_has_both_dengan_hormat_and_hormat_saya(self):
        # Regression: per-row anchor check ensures body phrase "diberhentikan dengan hormat" on page 2
        # NEVER cancels out page 2's real "Hormat saya," closing anchor in favor of page 1.
        p1 = np.full((1754, 1240, 3), 250, dtype=np.uint8)
        p2 = np.full((1754, 1240, 3), 250, dtype=np.uint8)
        _draw_meterai_tempel(p2, 650, 845)
        _draw_signature(p2, 820, 857, color=(20, 20, 20), thickness=3)
        p2_entries = [
            ([[110, 240], [650, 240], [650, 265], [110, 265]], "2. Tidak pernah diberhentikan dengan hormat", 0.99),
            ([[760, 760], [830, 760], [830, 785], [760, 785]], "Hormat", 0.99),
            ([[840, 760], [910, 760], [910, 785], [840, 785]], "saya,", 0.99),
            ([[680, 1060], [980, 1060], [980, 1085], [680, 1085]], "(BUDI SANTOSO)", 0.99),
        ]
        auth = verify_surat_lamaran_auth(
            [
                {"index": 0, "bgr": p1, "embedded_text": "Hormat saya, di Jakarta", "needs_ocr": False, "ocr_entries": [], "quality": None},
                {"index": 1, "bgr": p2, "embedded_text": "2. Tidak pernah diberhentikan dengan hormat.\nHormat saya,\n(BUDI SANTOSO)", "needs_ocr": False, "ocr_entries": p2_entries, "quality": None},
            ],
            "Hormat saya", {}, applicant_name="BUDI SANTOSO",
        )
        self.assertEqual(auth["signing_page_index"], 1, auth)
        self.assertEqual(auth["meterai"]["confidence"], "high", auth)
        self.assertEqual(auth["signature"]["confidence"], "high", auth)

    # --- REGRESSION TESTS FOR EMPTY PRINTED METERAI PLACEHOLDER BOX (FALSE "OK TTD HITAM") ---

    def _draw_meterai_placeholder_box(
        self,
        img: np.ndarray,
        x: int = 720,
        y: int = 855,
        w: int = 115,
        h: int = 110,
        label: str = "meterai",
        thickness: int = 2,
        dashed: bool = False,
    ) -> None:
        color = (20, 20, 20)
        if not dashed:
            cv2.rectangle(img, (x, y), (x + w, y + h), color, thickness)
        else:
            step = 12
            dash = 6
            for dx in range(0, w, step):
                cv2.line(img, (x + dx, y), (x + min(w, dx + dash), y), color, thickness)
                cv2.line(img, (x + dx, y + h), (x + min(w, dx + dash), y + h), color, thickness)
            for dy in range(0, h, step):
                cv2.line(img, (x, y + dy), (x, y + min(h, dy + dash)), color, thickness)
                cv2.line(img, (x + w, y + dy), (x + w, y + min(h, dy + dash)), color, thickness)
        if label:
            cv2.putText(img, label, (x + 18, y + h // 2 + 6), cv2.FONT_HERSHEY_SIMPLEX, 0.58, color, 2, cv2.LINE_AA)

    def test_empty_printed_meterai_box_emits_2h_unsigned_warn(self):
        # Exact reproduction of screenshot: B&W scan, empty square "meterai" placeholder box, NO signature.
        p = np.full((1754, 1240, 3), 255, dtype=np.uint8)
        self._draw_meterai_placeholder_box(p, 720, 855, 115, 110, label="meterai", thickness=2)
        entries = [
            ([[760, 790], [910, 790], [910, 815], [760, 815]], "Hormat saya,", 0.99),
            ([[735, 895], [818, 895], [818, 922], [735, 922]], "meterai", 0.98),
            ([[630, 1020], [980, 1020], [980, 1045], [630, 1045]], "(FELICIA GRACE TRI HULU)", 0.99),
        ]
        pages = [{"index": 1, "bgr": p, "embedded_text": "", "needs_ocr": False, "ocr_entries": entries, "quality": None}]
        auth = verify_surat_lamaran_auth(pages, "Hormat saya,\n(FELICIA GRACE TRI HULU)", {}, applicant_name="FELICIA GRACE TRI HULU")
        self.assertFalse(auth["meterai"]["detected"], auth)
        self.assertFalse(auth["signature"]["detected"], f"Empty printed meterai box MUST NOT pass as TTD: {auth}")

        # Verify end-to-end findings include BOTH 2j (meterai) AND 2h (belum TTD), and NOT OK TTD Hitam
        findings = inspect_document_rules(
            doc_type="surat_lamaran",
            full_text=(
                "Kepada Yth. Menteri Hukum Republik Indonesia di Jakarta. "
                "Dengan hormat, saya melamar CPNS Kementerian Hukum RI. "
                "Surat Pernyataan: 1. WNI. 2. Tidak pernah dipidana. 3. Sehat. "
                "4. Bersedia ditempatkan. 5. Tidak pindah. 6. Tidak terlibat. 7. Benar. "
                "8. Tidak ASN. 9. Tidak pindah 5 tahun. 10. Memenuhi syarat. 11. Sesuai. "
                "Hormat saya, (FELICIA GRACE TRI HULU)"
            ),
            page_count=2,
            quality_summary={
                "any_color": False,
                "max_color_ratio": 0.0,
                "all_blurry": False,
                "min_blur_score": 500.0,
                "any_low_res": False,
                "min_dim": 1240,
                "any_qr": False,
                "any_meterai_patch": False,
            },
            surat_lamaran_auth=auth,
        )
        self.assertTrue(any(f["tms_id"] == "2j" and f["severity"] == "WARN" for f in findings), findings)
        self.assertTrue(any(f["tms_id"] == "2h" and f["severity"] == "WARN" for f in findings), findings)
        self.assertFalse(any("Tanda Tangan Basah" in f["title"] for f in findings), findings)

        # Verify highlighter emits CEK TTD (2h) and CEK Meterai (2j), never OK TTD Hitam
        from doc_highlighter import build_document_highlights
        highlights, _, _ = build_document_highlights(
            doc_type="surat_lamaran",
            pages_info=pages,
            page_texts=None,
            findings=findings,
            identity=None,
            cross_check={"fields": {}},
            checks=None,
            surat_lamaran_auth=auth,
        )
        hl_labels = [h["label"] for h in highlights]
        self.assertIn("CEK TTD (2h)", hl_labels, hl_labels)
        self.assertIn("CEK Meterai (2j)", hl_labels, hl_labels)
        self.assertNotIn("OK TTD Hitam", hl_labels, hl_labels)

    def test_empty_printed_meterai_box_variants_rejected(self):
        base_entries = [
            ([[760, 790], [910, 790], [910, 815], [760, 815]], "Hormat saya,", 0.99),
            ([[630, 1020], [980, 1020], [980, 1045], [630, 1045]], "(FELICIA GRACE TRI HULU)", 0.99),
        ]

        # Variant A: Empty solid box with NO OCR text detected inside
        p_blank = np.full((1754, 1240, 3), 255, dtype=np.uint8)
        self._draw_meterai_placeholder_box(p_blank, 720, 855, 115, 110, label="", thickness=2)
        auth_blank = verify_surat_lamaran_auth(
            [{"index": 1, "bgr": p_blank, "embedded_text": "", "needs_ocr": False, "ocr_entries": base_entries, "quality": None}],
            "Hormat saya", {}, applicant_name="FELICIA GRACE TRI HULU",
        )
        self.assertFalse(auth_blank["signature"]["detected"], auth_blank)

        # Variant B: Slightly skewed (2.5 deg) empty solid box with "meterai" OCR label
        p_skew = np.full((1754, 1240, 3), 255, dtype=np.uint8)
        self._draw_meterai_placeholder_box(p_skew, 720, 855, 115, 110, label="meterai", thickness=2)
        M = cv2.getRotationMatrix2D((777, 910), 2.5, 1.0)
        p_skew = cv2.warpAffine(p_skew, M, (1240, 1754), borderValue=(255, 255, 255))
        skew_entries = base_entries + [([[735, 895], [818, 895], [818, 922], [735, 922]], "meterai", 0.95)]
        auth_skew = verify_surat_lamaran_auth(
            [{"index": 1, "bgr": p_skew, "embedded_text": "", "needs_ocr": False, "ocr_entries": skew_entries, "quality": None}],
            "Hormat saya", {}, applicant_name="FELICIA GRACE TRI HULU",
        )
        self.assertFalse(auth_skew["signature"]["detected"], auth_skew)

        # Variant C: Empty dashed placeholder box with "meterai" OCR label
        p_dash = np.full((1754, 1240, 3), 255, dtype=np.uint8)
        self._draw_meterai_placeholder_box(p_dash, 720, 855, 115, 110, label="meterai", thickness=2, dashed=True)
        auth_dash = verify_surat_lamaran_auth(
            [{"index": 1, "bgr": p_dash, "embedded_text": "", "needs_ocr": False, "ocr_entries": skew_entries, "quality": None}],
            "Hormat saya", {}, applicant_name="FELICIA GRACE TRI HULU",
        )
        self.assertFalse(auth_dash["signature"]["detected"], auth_dash)

        # Variant D: Empty solid box with OCR typo ("meteral") inside
        p_typo = np.full((1754, 1240, 3), 255, dtype=np.uint8)
        self._draw_meterai_placeholder_box(p_typo, 720, 855, 115, 110, label="meterai", thickness=2)
        typo_entries = base_entries + [([[735, 895], [818, 895], [818, 922], [735, 922]], "meteral", 0.72)]
        auth_typo = verify_surat_lamaran_auth(
            [{"index": 1, "bgr": p_typo, "embedded_text": "", "needs_ocr": False, "ocr_entries": typo_entries, "quality": None}],
            "Hormat saya", {}, applicant_name="FELICIA GRACE TRI HULU",
        )
        self.assertFalse(auth_typo["signature"]["detected"], auth_typo)

    def test_real_signature_with_empty_meterai_box_preserved(self):
        entries = [
            ([[760, 790], [910, 790], [910, 815], [760, 815]], "Hormat saya,", 0.99),
            ([[665, 895], [748, 895], [748, 922], [665, 922]], "meterai", 0.98),
            ([[630, 1020], [980, 1020], [980, 1045], [630, 1045]], "(FELICIA GRACE TRI HULU)", 0.99),
        ]

        # Case 1: Black signature next to empty printed "meterai" box -> signature passes & box is NOT included
        p_side = np.full((1754, 1240, 3), 255, dtype=np.uint8)
        self._draw_meterai_placeholder_box(p_side, 650, 855, 115, 110, label="meterai", thickness=2)
        _draw_signature(p_side, 800, 857, color=(20, 20, 20), thickness=3)
        auth_side = verify_surat_lamaran_auth(
            [{"index": 1, "bgr": p_side, "embedded_text": "", "needs_ocr": False, "ocr_entries": entries, "quality": None}],
            "Hormat saya", {}, applicant_name="FELICIA GRACE TRI HULU",
        )
        self.assertEqual(auth_side["signature"]["confidence"], "high", auth_side)
        self.assertEqual(auth_side["signature"]["ink_color"], "black", auth_side)
        # Signature bbox must start to the right of the empty box (~x=650/1240 = 0.524)
        self.assertGreater(auth_side["signature_bbox_norm"][0], 0.60, auth_side)

        # Case 2: Black signature crossing directly OVER empty printed "meterai" box -> still passes!
        p_cross = np.full((1754, 1240, 3), 255, dtype=np.uint8)
        self._draw_meterai_placeholder_box(p_cross, 700, 855, 115, 110, label="meterai", thickness=2)
        _draw_signature(p_cross, 710, 857, color=(20, 20, 20), thickness=3)
        auth_cross = verify_surat_lamaran_auth(
            [{"index": 1, "bgr": p_cross, "embedded_text": "", "needs_ocr": False, "ocr_entries": entries, "quality": None}],
            "Hormat saya", {}, applicant_name="FELICIA GRACE TRI HULU",
        )
        self.assertEqual(auth_cross["signature"]["confidence"], "high", auth_cross)
        self.assertEqual(auth_cross["signature"]["ink_color"], "black", auth_cross)

        # Case 3: Blue pen signature next to empty black "meterai" box -> MUST still trigger non_black (TMS 2i)!
        p_blue = np.full((1754, 1240, 3), 255, dtype=np.uint8)
        self._draw_meterai_placeholder_box(p_blue, 650, 855, 115, 110, label="meterai", thickness=2)
        _draw_signature(p_blue, 800, 857, color=(215, 75, 20), thickness=3)
        auth_blue = verify_surat_lamaran_auth(
            [{"index": 1, "bgr": p_blue, "embedded_text": "", "needs_ocr": False, "ocr_entries": entries, "quality": None}],
            "Hormat saya", {}, applicant_name="FELICIA GRACE TRI HULU",
        )
        self.assertEqual(auth_blue["signature"]["ink_color"], "non_black", auth_blue)

        # Case 4: Rounded cursive oval initial signature -> MUST NOT be mistaken for rectangular placeholder box!
        p_oval = np.full((1754, 1240, 3), 255, dtype=np.uint8)
        cv2.ellipse(p_oval, (780, 910), (75, 50), -6, 0, 360, (20, 20, 20), 3, cv2.LINE_AA)
        auth_oval = verify_surat_lamaran_auth(
            [{"index": 1, "bgr": p_oval, "embedded_text": "", "needs_ocr": False, "ocr_entries": entries[:1] + entries[2:], "quality": None}],
            "Hormat saya", {}, applicant_name="FELICIA GRACE TRI HULU",
        )
        self.assertEqual(auth_oval["signature"]["confidence"], "high", auth_oval)
        self.assertEqual(auth_oval["signature"]["ink_color"], "black", auth_oval)


if __name__ == "__main__":
    unittest.main()
