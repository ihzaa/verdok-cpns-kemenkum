"""TDD regression tests for tilted-scan row reconstruction, Tier-2 PP-OCRv5 line drops, and 180° recovery."""

from __future__ import annotations

import math
import unittest

import cv2
import numpy as np
import pymupdf

import inspector
from surat_lamaran_fields import evaluate_surat_lamaran_fields, extract_surat_lamaran_fields
from test_surat_lamaran_auth import _draw_meterai_tempel, _draw_signature


def _rot_quad(x0: float, y0: float, x1: float, y1: float, deg: float, cx: float = 600.0, cy: float = 800.0):
    rad = math.radians(deg)
    ca, sa = math.cos(rad), math.sin(rad)
    pts = []
    for x, y in ((x0, y0), (x1, y0), (x1, y1), (x0, y1)):
        dx, dy = x - cx, y - cy
        pts.append([round(cx + dx * ca - dy * sa, 2), round(cy + dx * sa + dy * ca, 2)])
    return pts


def _make_sscasn_scanned_surat_lamaran(
    angle: float = -1.5,
    blur: float = 0.4,
    rotate_180: bool = False,
    with_meterai_sig: bool = True,
) -> bytes:
    """Synthesize a realistic sans-serif (Helvetica/Arial) 2-page SSCASN 2026 Surat Lamaran & Pernyataan scan."""
    doc = pymupdf.open()
    font_size = 9.5
    line_step = 11.2
    pt_gap = 1.4

    p1 = doc.new_page(width=595, height=842)
    y = 55.0
    for ln in [
        "SURAT LAMARAN",
        "Depok, 29 November 2026",
        "Yth. Menteri",
        "Kementerian Hukum T.A. 2026",
        "c.q. Ketua Panitia Seleksi Pengadaan ASN",
        "di Jakarta",
        "",
        "Saya yang bertanda tangan di bawah ini:",
    ]:
        if ln:
            p1.insert_text((65, y), ln, fontsize=font_size, fontname="helv")
        y += line_step

    for k, v in [
        ("Nama", ": AHMAD FAUZI"),
        ("NIK", ": 3273011905070001"),
        ("Tempat, tanggal lahir", ": BANDUNG, 19 Mei 2007"),
        ("Jenis kelamin", ": Laki-laki"),
        ("Alamat domisili saat ini", ": Jl. Merdeka No. 12 Bandung"),
        ("Alamat sesuai KTP", ": Jl. Merdeka No. 12 Bandung"),
        ("Nomor handphone", ": 081234567890"),
        ("E-mail", ": ahmad@gmail.com"),
        ("Pendidikan", ": SLTA/SMA SEDERAJAT"),
        ("Perguruan Tinggi", ": SMAN 1 BANDUNG"),
        ("Jenis kebutuhan", ": Umum"),
        ("Jabatan yang dilamar", ": PENGADMINISTRASI PERKANTORAN"),
        ("Penempatan", ": Kementerian Hukum - Kantor Wilayah"),
    ]:
        p1.insert_text((65, y), k, fontsize=font_size, fontname="helv")
        p1.insert_text((200, y), v, fontsize=font_size, fontname="helv")
        y += line_step

    y += 8.0
    for ln in [
        "dengan ini menyampaikan surat lamaran untuk dapat menjadi Calon Pegawai Negeri Sipil di",
        "lingkungan Kementerian Hukum Tahun Anggaran 2026. Sebagai bahan pertimbangan, disampaikan",
        "dokumen kelengkapan yang telah diunggah sebagai berikut:",
        "1. Scan Transkrip Nilai/Daftar Nilai asli;",
        "2. Surat pernyataan dan surat lamaran sesuai ketentuan.",
        "",
        "SURAT PERNYATAAN",
        "Dengan ini saya menyatakan dengan sesungguhnya bahwa saya:",
    ]:
        if ln:
            p1.insert_text((65, y), ln, fontsize=font_size, fontname="helv")
        y += line_step

    pts1 = [
        ("1.", "Tidak pernah dipidana dengan pidana penjara berdasarkan putusan pengadilan yang\nsudah mempunyai kekuatan hukum tetap karena melakukan tindak pidana dengan\npidana penjara 2 (dua) tahun atau lebih;"),
        ("2.", "Tidak pernah diberhentikan dengan hormat tidak atas permintaan sendiri atau tidak\ndengan hormat sebagai Calon PNS, PNS, prajurit Tentara Nasional Indonesia, anggota\nKepolisian Negara Republik Indonesia, atau diberhentikan tidak dengan hormat\nsebagai pegawai swasta (termasuk pegawai Badan Usaha Milik Negara atau Badan\nUsaha Milik Daerah);"),
        ("3.", "Tidak berkedudukan sebagai Calon PNS, PNS, prajurit Tentara Nasional Indonesia,\natau anggota Kepolisian Negara Republik Indonesia;"),
        ("4.", "Tidak menjadi anggota atau pengurus partai politik atau terlibat politik praktis;"),
        ("5.", "Bersedia ditempatkan di seluruh wilayah Negara Kesatuan Republik Indonesia atau\nnegara lain yang ditentukan oleh Instansi Pemerintah;"),
    ]
    for num, body in pts1:
        p1.insert_text((65, y), num, fontsize=font_size, fontname="helv")
        for ln in body.split("\n"):
            p1.insert_text((88, y), ln, fontsize=font_size, fontname="helv")
            y += line_step
        y += pt_gap

    p2 = doc.new_page(width=595, height=842)
    y = 75.0
    pts2 = [
        ("6.", "Warga Negara Indonesia yang bertakwa kepada Tuhan Yang Maha Esa, setia dan taat\nkepada Pancasila, Undang-undang Dasar Negara Republik Indonesia Tahun 1945,\ndan Negara Kesatuan Republik Indonesia."),
        ("7.", "Tidak terlibat dalam organisasi terlarang dan/atau organisasi kemasyarakatan yang\ndicabut status badan hukumnya."),
        ("8.", "Tidak memiliki ketergantungan terhadap narkotika dan obat-obatan terlarang atau\nsejenisnya."),
        ("9.", "Tidak akan mengajukan pindah ke Instansi Pemerintah lain dengan alasan pribadi\npaling singkat selama 5 (lima) tahun terhitung sejak diangkat sebagai\nCalon PNS."),
        ("10.", "Memenuhi seluruh persyaratan yang ditentukan sesuai dengan jabatan yang saya\nlamar dan seluruh dokumen unggah serta data yang saya berikan adalah benar bukan\npalsu."),
        ("11.", "Semua keterangan dan dokumen yang saya unggah sudah sesuai dengan kondisi\nyang sebenarnya."),
    ]
    for num, body in pts2:
        p2.insert_text((65, y), num, fontsize=font_size, fontname="helv")
        for ln in body.split("\n"):
            p2.insert_text((88, y), ln, fontsize=font_size, fontname="helv")
            y += line_step
        y += pt_gap

    y += 16.0
    p2.insert_text((65, y), "Demikian pernyataan ini saya buat dengan sesungguhnya.", fontsize=font_size, fontname="helv")
    p2.insert_text((360, y + 60), "Hormat saya,", fontsize=10.5, fontname="helv")
    p2.insert_text((335, y + 205), "(AHMAD FAUZI)", fontsize=10.5, fontname="helv")

    scan_doc = pymupdf.open()
    for p_idx, p in enumerate(doc):
        pix = p.get_pixmap(dpi=180, colorspace=pymupdf.csRGB)
        bgr = cv2.cvtColor(
            np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, 3).copy(),
            cv2.COLOR_RGB2BGR,
        )
        if p_idx == 1 and with_meterai_sig:
            # Draw physical colored Rp10.000 meterai + black wet signature between "Hormat saya," and "(AHMAD FAUZI)"
            scale = 180.0 / 72.0
            mx = int(315 * scale)
            my = int((y + 82) * scale)
            _draw_meterai_tempel(bgr, mx, my, w=int(88 * scale), h=int(72 * scale), grayscale=False)
            _draw_signature(bgr, mx + int(65 * scale), my + int(6 * scale), color=(15, 15, 15), thickness=4)
        if angle != 0.0:
            h, w = bgr.shape[:2]
            M = cv2.getRotationMatrix2D((w / 2.0, h / 2.0), angle, 1.0)
            bgr = cv2.warpAffine(bgr, M, (w, h), borderValue=(255, 255, 255))
        if blur > 0:
            bgr = cv2.GaussianBlur(bgr, (3, 3), blur)
        if rotate_180:
            bgr = cv2.rotate(bgr, cv2.ROTATE_180)
        ok, enc = cv2.imencode(".jpg", bgr, [int(cv2.IMWRITE_JPEG_QUALITY), 88])
        assert ok
        sp = scan_doc.new_page(width=595, height=842)
        sp.insert_image(sp.rect, stream=enc.tobytes())
    out = scan_doc.tobytes()
    doc.close()
    scan_doc.close()
    return out


class TestSkewAndTier2OcrRegression(unittest.TestCase):
    ref = {
        "nik": "3273011905070001",
        "nama": "AHMAD FAUZI",
        "tempat_lahir": "BANDUNG",
        "tgl_lahir": "2007-05-19",
        "pendidikan": "SLTA/SMA SEDERAJAT",
        "perguruan_tinggi": "SMAN 1 BANDUNG",
        "jenis_kebutuhan": "UMUM",
        "jabatan": "PENGADMINISTRASI PERKANTORAN",
        "penempatan": "Kementerian Hukum - Kantor Wilayah",
    }

    def test_reconstruct_ocr_lines_preserves_rows_on_tilted_quads_and_never_merges_stacked_lines(self):
        # 1.8° clockwise tilt on 2-column biodata + multi-line numbered points
        deg = 1.8
        entries = [
            (_rot_quad(130, 300, 260, 326, deg), "Pendidikan", 0.99),
            (_rot_quad(410, 300, 720, 326, deg), ": SLTA/SMA SEDERAJAT", 0.99),
            (_rot_quad(130, 330, 320, 356, deg), "Perguruan Tinggi", 0.99),
            (_rot_quad(410, 330, 680, 356, deg), ": SMAN 1 BANDUNG", 0.99),
            (_rot_quad(130, 360, 310, 386, deg), "Jenis kebutuhan", 0.99),
            (_rot_quad(410, 360, 520, 386, deg), ": Umum", 0.99),
            (_rot_quad(130, 500, 160, 524, deg), "6.", 0.99),
            (_rot_quad(190, 500, 1080, 526, deg), "Warga Negara Indonesia yang bertakwa kepada Tuhan Yang Maha Esa", 0.99),
            (_rot_quad(190, 529, 1040, 555, deg), "kepada Pancasila, Undang-undang Dasar Negara Republik Indonesia", 0.99),
            (_rot_quad(190, 558, 650, 584, deg), "dan Negara Kesatuan Republik Indonesia.", 0.99),
            (_rot_quad(130, 588, 160, 612, deg), "7.", 0.99),
            (_rot_quad(190, 588, 1050, 614, deg), "Tidak terlibat dalam organisasi terlarang dan/atau ormas", 0.99),
            (_rot_quad(190, 617, 560, 643, deg), "dicabut status badan hukumnya.", 0.99),
        ]
        lines = inspector.reconstruct_ocr_lines(entries).splitlines()
        self.assertEqual(lines[0], "Pendidikan : SLTA/SMA SEDERAJAT")
        self.assertEqual(lines[1], "Perguruan Tinggi : SMAN 1 BANDUNG")
        self.assertEqual(lines[2], "Jenis kebutuhan : Umum")
        self.assertEqual(lines[3], "6. Warga Negara Indonesia yang bertakwa kepada Tuhan Yang Maha Esa")
        self.assertEqual(lines[4], "kepada Pancasila, Undang-undang Dasar Negara Republik Indonesia")
        self.assertEqual(lines[5], "dan Negara Kesatuan Republik Indonesia.")
        self.assertEqual(lines[6], "7. Tidak terlibat dalam organisasi terlarang dan/atau ormas")
        self.assertEqual(lines[7], "dicabut status badan hukumnya.")

    def test_tier2_precision_ocr_never_drops_upright_sans_serif_lines_or_perguruan_tinggi(self):
        # Exact screenshot reproduction: tilted (-1.5°) sans-serif SSCASN Surat Lamaran & Pernyataan
        pdf = _make_sscasn_scanned_surat_lamaran(angle=-1.5, blur=0.4, rotate_180=False, with_meterai_sig=True)

        # 1. Direct Tier-2 PP-OCRv5 check on both pages MUST preserve Perguruan Tinggi & all 11 phrases
        _, pages = inspector._render_pdf_pages(pdf, 8, 180, "surat_lamaran", False)
        p1_txt, _, _, _ = inspector._run_ocr_with_entries(pages[0]["bgr"], precision=True)
        p2_txt, _, _, _ = inspector._run_ocr_with_entries(pages[1]["bgr"], precision=True)
        fields_v5 = extract_surat_lamaran_fields(p1_txt)
        self.assertEqual(fields_v5["perguruan_tinggi"], "SMAN 1 BANDUNG", f"p1_txt:\n{p1_txt}")
        pts_v5 = inspector.extract_surat_pernyataan_points([p1_txt, p2_txt], p1_txt + "\n\n" + p2_txt)
        self.assertEqual(pts_v5["present_numbers"], list(range(1, 12)), f"p1:\n{p1_txt}\np2:\n{p2_txt}")
        self.assertEqual(pts_v5["missing_numbers"], [])
        self.assertTrue(pts_v5["complete"])

        # 2. Full analyze_bytes end-to-end MUST pass all 11 points, all 5 fields, AND produce single-line highlights
        res = inspector.analyze_bytes(pdf, "tilted_sans_serif.pdf", "surat_lamaran", "Umum", 8, self.ref)
        self.assertTrue(res["ok"])
        pts = res["checks"]["pernyataan_points"]
        self.assertEqual(pts["present_numbers"], list(range(1, 12)), res["findings"])
        self.assertTrue(pts["complete"])
        lf = res["checks"]["lamaran_fields"]
        self.assertFalse(lf["has_issue"], lf)
        self.assertEqual(lf["fields"]["perguruan_tinggi"]["status"], "match", lf)
        self.assertFalse(any(f["tms_id"] in ("2e", "2f") for f in res["findings"]), res["findings"])

        pt_hls = [h for h in (res.get("highlights") or []) if h["category"] == "pernyataan_point"]
        self.assertEqual(len(pt_hls), 11, pt_hls)
        for h in pt_hls:
            box_h = h["bbox_norm"][3] - h["bbox_norm"][1]
            self.assertLess(box_h, 0.028, f"Highlight {h['label']} bloated to multi-line height {box_h:.4f}: {h}")

    def test_tier2_precision_ocr_recovers_180_upside_down_sans_serif_scan_cleanly(self):
        pdf_180 = _make_sscasn_scanned_surat_lamaran(angle=0.0, blur=0.3, rotate_180=True, with_meterai_sig=True)
        res = inspector.analyze_bytes(pdf_180, "upside_sans_serif.pdf", "surat_lamaran", "Umum", 8, self.ref)
        self.assertTrue(res["ok"])
        self.assertEqual(res["ocr_tier"], "verified_v5")
        pts = res["checks"]["pernyataan_points"]
        self.assertEqual(pts["present_numbers"], list(range(1, 12)), res["findings"])
        self.assertTrue(pts["complete"])
        lf = res["checks"]["lamaran_fields"]
        self.assertFalse(lf["has_issue"], lf)
        auth = res.get("surat_lamaran_auth") or {}
        self.assertTrue(auth.get("is_rotated_180"), auth)
        self.assertTrue(auth.get("eligible_auto_valid"), f"findings={res['findings']} auth={auth}")
        pt_hls = [h for h in (res.get("highlights") or []) if h["category"] == "pernyataan_point"]
        self.assertEqual(len(pt_hls), 11, pt_hls)

    def test_extract_surat_pernyataan_points_resilient_to_ocr_spacing_and_inline_start(self):
        p1 = "\n".join([
            "SURAT LAMARAN",
            "1. Scan Transkrip Nilai Asli.",
            "2. Surat pernyataan dan surat lamaran.",
            "SURAT PERNYATAAN",
            "Dengan ini saya menyatakan dengan sesungguhnya bahwa saya: 1. Tidak pernah dipidana penjara;",
            "2.Tidak pernah diberhentikan dengan hormat tidak atas permintaan sendiri;",
            "3. Tidak berkedudukan sebagai calon PNS;",
            "4. Tidak menjadi pengurus partai politik;",
            "5. Bersedia ditempatkan di seluruh wilayah NKRI;",
        ])
        p2 = "\n".join([
            "6. Warga Negara Indonesia yang bertakwa kepada Tuhan Yang Maha Esa;",
            "7.",
            "Tidak terlibat dalam organisasi terlarang dan/atau ormas;",
            "8.Tidak memiliki ketergantungan terhadap narkotika;",
            "9. Tidak akan mengajukan pindah paling singkat 5 tahun;",
            "10. Memenuhi seluruh persyaratan yang ditentukan;",
            "11. Semua keterangan dan dokumen yang saya unggah benar.",
        ])
        info = inspector.extract_surat_pernyataan_points([p1, p2], p1 + "\n\n" + p2)
        self.assertEqual(info["present_numbers"], list(range(1, 12)), info)
        self.assertEqual(info["missing_numbers"], [])
        self.assertTrue(info["complete"])

        # I. / l. OCR confusion for point #1
        p1_i = p1.replace("bahwa saya: 1. Tidak", "bahwa saya:\nl. Tidak")
        info_i = inspector.extract_surat_pernyataan_points([p1_i, p2], p1_i + "\n\n" + p2)
        self.assertEqual(info_i["present_numbers"], list(range(1, 12)), info_i)

        # Genuinely deleted point #8 MUST still be flagged missing (never falsely inferred)
        p2_del8 = "\n".join(ln for ln in p2.splitlines() if not ln.startswith("8."))
        info_del8 = inspector.extract_surat_pernyataan_points([p1, p2_del8], p1 + "\n\n" + p2_del8)
        self.assertIn(8, info_del8["missing_numbers"], info_del8)
        self.assertFalse(info_del8["complete"], info_del8)

    def test_surat_lamaran_fields_recovers_colonless_orphan_school_only_when_label_dropped(self):
        # Label dropped completely AND colon dropped -> recover school name sitting between Pendidikan & Jenis kebutuhan
        dropped_label = """
        Pendidikan : SLTA/SMA SEDERAJAT
        SMAN 1 BANDUNG
        Jenis kebutuhan : Umum
        Jabatan yang dilamar : PENGADMINISTRASI PERKANTORAN
        Penempatan : Kementerian Hukum - Kantor Wilayah
        dengan ini menyampaikan surat lamaran
        """
        f_rec = extract_surat_lamaran_fields(dropped_label)
        self.assertEqual(f_rec["perguruan_tinggi"], "SMAN 1 BANDUNG")

        # Label present and genuinely blank -> MUST remain empty (WARN 2f)!
        genuinely_blank = """
        Pendidikan : SLTA/SMA SEDERAJAT
        Perguruan Tinggi :
        Jenis kebutuhan : Umum
        Jabatan yang dilamar : PENGADMINISTRASI PERKANTORAN
        Penempatan : Kementerian Hukum - Kantor Wilayah
        dengan ini menyampaikan surat lamaran
        """
        f_blank = extract_surat_lamaran_fields(genuinely_blank)
        self.assertEqual(f_blank["perguruan_tinggi"], "")


if __name__ == "__main__":
    unittest.main()
