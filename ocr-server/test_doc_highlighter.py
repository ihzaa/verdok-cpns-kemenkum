"""TDD tests for doc_highlighter.py, RAM-only annotated PDF cache, and /annotated-pdf endpoints."""

from __future__ import annotations

import time
import unittest

import cv2
import numpy as np
import pymupdf
from fastapi.testclient import TestClient

import inspector
from doc_highlighter import build_document_highlights, render_annotated_pdf
from main import app


def _make_pdf(pages_spec: list[dict], rotation: int = 0) -> bytes:
    """Create a clean multi-page digital PDF for fast, deterministic tests."""
    doc = pymupdf.open()
    for spec in pages_spec:
        page = doc.new_page(width=595, height=842)
        if spec.get("color_banner"):
            page.draw_rect(pymupdf.Rect(30, 18, 565, 34), color=(0.1, 0.35, 0.75), fill=(0.1, 0.35, 0.75))
        y = 60
        for line in spec.get("lines", []):
            page.insert_text((50, y), line, fontsize=10.5, color=(0.08, 0.08, 0.08))
            y += 19
        if spec.get("color_stamp"):
            page.draw_circle(pymupdf.Point(450, 720), 42, color=(0.55, 0.12, 0.62), width=3)
            page.draw_circle(pymupdf.Point(450, 720), 28, color=(0.55, 0.12, 0.62), width=1.5)
            page.insert_text((425, 724), "STEMPEL", fontsize=9, color=(0.55, 0.12, 0.62))
        if spec.get("meterai_and_sig"):
            # Pink/magenta e-meterai rectangle + black strokes to the right
            page.draw_rect(pymupdf.Rect(330, 650, 410, 730), color=(0.82, 0.15, 0.55), fill=(0.95, 0.65, 0.82), width=2)
            page.insert_text((336, 685), "e-METERAI", fontsize=8, color=(0.35, 0.05, 0.25))
            page.insert_text((342, 702), "10000", fontsize=9, color=(0.35, 0.05, 0.25))
            # Signature strokes
            pts = [pymupdf.Point(418, 690), pymupdf.Point(440, 665), pymupdf.Point(460, 712), pymupdf.Point(495, 675), pymupdf.Point(520, 700)]
            for a, b in zip(pts, pts[1:]):
                page.draw_line(a, b, color=(0.05, 0.05, 0.05), width=2.2)
        if rotation:
            page.set_rotation(rotation)
    data = doc.tobytes()
    doc.close()
    return data


def _render_page_rgb(pdf_bytes: bytes, page_idx: int = 0, dpi: int = 100) -> np.ndarray:
    doc = pymupdf.open(stream=pdf_bytes, filetype="pdf")
    try:
        pix = doc[page_idx].get_pixmap(dpi=dpi, colorspace=pymupdf.csRGB)
        return np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, 3).copy()
    finally:
        doc.close()


class TestDocHighlighterAndAudit(unittest.TestCase):
    def test_surat_lamaran_bps_screenshot_case_highlights_all_issues_and_targets_page_1(self):
        p1 = [
            "SURAT LAMARAN",
            "Batam, 7 Desember 2026",
            "Yth. Kepala",
            "Badan Pusat Statistik T.A. 2026",
            "c.q. Ketua Panitia Seleksi Pengadaan ASN",
            "di Jakarta",
            "Saya yang bertanda tangan di bawah ini :",
            "Nama : MARTA R SIANTURI",
            "NIK : 1216045302960002",
            "Tempat, tanggal lahir : BATUGAJA, 13 Februari 1996",
            "Pendidikan : S-1 TEKNIK INDUSTRI",
            "Perguruan Tinggi : Universitas Putera Batam",
            "Jenis kebutuhan : Umum",
            "Jabatan yang dilamar : Statistisi Ahli Pertama",
            "Penempatan : Provinsi Kepulauan Riau",
            "dengan ini menyampaikan surat lamaran untuk dapat menjadi Calon Pegawai Negeri Sipil",
            "di lingkungan Badan Pusat Statistik Tahun Anggaran 2026.",
            "1. Scan Transkrip Nilai Asli.",
            "2. Surat pernyataan dan surat lamaran sesuai ketentuan.",
        ]
        p2 = [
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
            "Demikian pernyataan ini saya buat.",
            "Hormat saya,",
            "(MARTA R SIANTURI)",
        ]
        pdf_bytes = _make_pdf([
            {"lines": p1, "color_banner": True},
            {"lines": p2, "color_banner": True, "meterai_and_sig": True},
        ])
        ref = {
            "nik": "3273011910990001",
            "nama": "BUDI SANTOSO",
            "tempat_lahir": "BANDUNG",
            "tgl_lahir": "1999-10-19",
            "pendidikan": "SLTA/SMA SEDERAJAT",
            "perguruan_tinggi": "SMAN 1 BANDUNG",
            "jenis_kebutuhan": "Umum",
            "jabatan": "Pengadministrasi Perkantoran",
            "penempatan": "Kementerian Hukum - Kantor Wilayah Jawa Barat",
        }
        res = inspector.analyze_bytes(pdf_bytes, "bps_wrong.pdf", "surat_lamaran", "Umum", 8, ref)
        self.assertTrue(res["ok"])
        self.assertTrue(res.get("annotated_pdf_id"))
        self.assertEqual(res.get("highlight_target_page"), 1)
        self.assertIn(1, res.get("highlight_alert_pages") or [])

        hls = res.get("highlights") or []
        by_cat = {}
        for h in hls:
            by_cat.setdefault(h["category"], []).append(h)

        # Tujuan & body agency MUST be TMS on page 0
        self.assertIn("tujuan_surat", by_cat, hls)
        self.assertEqual(by_cat["tujuan_surat"][0]["severity"], "TMS")
        self.assertEqual(by_cat["tujuan_surat"][0]["page"], 0)
        self.assertIn("body_instansi", by_cat, hls)
        self.assertEqual(by_cat["body_instansi"][0]["severity"], "TMS")

        # All mismatched 5 lamaran fields highlighted WARN on page 0
        self.assertIn("lamaran_jabatan", by_cat, hls)
        self.assertEqual(by_cat["lamaran_jabatan"][0]["severity"], "WARN")
        self.assertIn("lamaran_pendidikan", by_cat, hls)
        self.assertEqual(by_cat["lamaran_pendidikan"][0]["severity"], "WARN")

        # All 11 Pernyataan points highlighted on page 1 (NOT Page 0 lampiran 1..2!)
        pts = by_cat.get("pernyataan_point") or []
        self.assertEqual(len(pts), 11, pts)
        self.assertTrue(all(p["page"] == 1 for p in pts), pts)
        labels = [p["label"] for p in pts]
        for n in range(1, 12):
            self.assertTrue(any(f"#{n}" in lbl for lbl in labels), f"Missing #{n} in {labels}")

    def test_valid_surat_lamaran_highlights_ms_and_keeps_page_2_framing(self):
        p1 = [
            "SURAT LAMARAN",
            "Jakarta, 5 Desember 2026",
            "Yth. Menteri Hukum Republik Indonesia",
            "c.q. Ketua Panitia Seleksi Pengadaan ASN",
            "di Jakarta",
            "Saya yang bertanda tangan di bawah ini :",
            "Nama : BUDI SANTOSO",
            "NIK : 3273011910990001",
            "Tempat, tanggal lahir : BANDUNG, 19 Oktober 1999",
            "Pendidikan : SLTA/SMA SEDERAJAT",
            "Perguruan Tinggi : SMAN 1 BANDUNG",
            "Jenis kebutuhan : Umum",
            "Jabatan yang dilamar : Pengadministrasi Perkantoran",
            "Penempatan : Kementerian Hukum - Kantor Wilayah Jawa Barat",
            "menjadi CPNS di lingkungan Kementerian Hukum Tahun Anggaran 2026.",
        ]
        p2 = [
            "SURAT PERNYATAAN",
            "Dengan ini saya menyatakan bahwa saya:",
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
            "Demikian pernyataan ini saya buat.",
            "Hormat saya,",
            "",
            "",
            "",
            "",
            "",
            "",
            "",
            "",
            "",
            "",
            "(BUDI SANTOSO)",
        ]
        pdf_bytes = _make_pdf([
            {"lines": p1, "color_banner": True},
            {"lines": p2, "color_banner": True, "meterai_and_sig": True},
        ])
        ref = {
            "nik": "3273011910990001",
            "nama": "BUDI SANTOSO",
            "tempat_lahir": "BANDUNG",
            "tgl_lahir": "1999-10-19",
            "pendidikan": "SLTA/SMA SEDERAJAT",
            "perguruan_tinggi": "SMAN 1 BANDUNG",
            "jenis_kebutuhan": "Umum",
            "jabatan": "Pengadministrasi Perkantoran",
            "penempatan": "Kementerian Hukum - Kantor Wilayah Jawa Barat",
        }
        res = inspector.analyze_bytes(pdf_bytes, "valid_sl.pdf", "surat_lamaran", "Umum", 8, ref)
        self.assertTrue(res["ok"])
        # Page 1 is completely clean -> target page MUST be 0 (so extension keeps Page 2 bottom framing!)
        self.assertEqual(res.get("highlight_target_page"), 0, res.get("highlights"))
        self.assertNotIn(1, res.get("highlight_alert_pages") or [])

        hls = res.get("highlights") or []
        cats = {h["category"] for h in hls}
        for req_cat in ("tujuan_surat", "nik", "nama", "ttl", "lamaran_pendidikan", "lamaran_jabatan", "lamaran_penempatan", "pernyataan_point"):
            self.assertIn(req_cat, cats, f"Missing {req_cat} in {cats}")

    def test_surat_lamaran_standalone_sekolah_label_highlighted_ms(self):
        p1 = [
            "SURAT LAMARAN",
            "Yth. Menteri Hukum RI",
            "di Jakarta",
            "Nama : KEVIN KURNIAWAN",
            "NIK : 1402010802020001",
            "Tempat, tanggal lahir : RENGAT, 8 Februari 2002",
            "Pendidikan : SLTA/SMA SEDERAJAT",
            "Sekolah : SMK NEGERI 1 RENGAT",
            "Jenis kebutuhan : Umum",
            "Jabatan yang dilamar : PENGADMINISTRASI PERKANTORAN",
            "Penempatan : Kementerian Hukum - Kantor Wilayah",
        ]
        pdf_bytes = _make_pdf([{"lines": p1, "color_banner": True}])
        ref = {
            "nik": "1402010802020001",
            "nama": "KEVIN KURNIAWAN",
            "tempat_lahir": "RENGAT",
            "tgl_lahir": "2002-02-08",
            "pendidikan": "SLTA/SMA SEDERAJAT",
            "perguruan_tinggi": "SMK NEGERI 1 RENGAT",
            "jenis_kebutuhan": "Umum",
            "jabatan": "PENGADMINISTRASI PERKANTORAN",
            "penempatan": "Kementerian Hukum - Kantor Wilayah",
        }
        res = inspector.analyze_bytes(pdf_bytes, "sl_sekolah.pdf", "surat_lamaran", "Umum", 8, ref)
        self.assertTrue(res["ok"])
        self.assertFalse(res["checks"]["lamaran_fields"]["has_issue"], res["checks"]["lamaran_fields"])
        pt_hls = [h for h in (res.get("highlights") or []) if h["category"] == "lamaran_pt"]
        self.assertTrue(pt_hls, res.get("highlights"))
        self.assertEqual(pt_hls[0]["severity"], "MS")

    def test_extra_point_12_in_surat_pernyataan_highlighted_warn(self):
        p1 = ["SURAT LAMARAN", "Yth. Menteri Hukum RI", "di Jakarta", "Nama : BUDI SANTOSO", "NIK : 3273011910990001"]
        p2 = [
            "SURAT PERNYATAAN",
            *[f"{i}. Poin pernyataan {i} tidak pernah dipidana." for i in range(1, 12)],
            "12. Poin tambahan yang dilarang.",
        ]
        pdf_bytes = _make_pdf([{"lines": p1, "color_banner": True}, {"lines": p2, "color_banner": True}])
        res = inspector.analyze_bytes(pdf_bytes, "sl_extra12.pdf", "surat_lamaran", "Umum", 8)
        pts = [h for h in (res.get("highlights") or []) if h["category"] == "pernyataan_point"]
        p12 = [p for p in pts if "#12" in p["label"]]
        self.assertTrue(p12, pts)
        self.assertEqual(p12[0]["severity"], "WARN")
        self.assertIn(2, res.get("highlight_alert_pages") or [])

    def test_s1_transkrip_and_akreditasi_highlights_both_pages_and_keeps_page1_target(self):
        p1 = [
            "UNIVERSITAS NUSANTARA",
            "TRANSKRIP AKADEMIK",
            "Nama Mahasiswa : BUDI SANTOSO",
            "Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999",
            "Program Studi : Ilmu Hukum",
            "Mata Kuliah : Hukum Pidana SKS 4 Nilai A",
            "Indeks Prestasi Kumulatif (IPK) : 3.52",
            "Tanggal Lulus : 15 Agustus 2023",
            "Dekan Fakultas Hukum",
        ]
        p2 = [
            "BADAN AKREDITASI NASIONAL PERGURUAN TINGGI",
            "SERTIFIKAT AKREDITASI PROGRAM STUDI",
            "2345/SK/BAN-PT/Akred/S/I/2015",
            "Program Studi : Teknik Sipil",
            "Peringkat : Baik Sekali",
            "berlaku sejak tanggal 10 Januari 2015 sampai dengan 10 Januari 2020",
        ]
        pdf_bytes = _make_pdf([
            {"lines": p1, "color_stamp": True},
            {"lines": p2, "color_banner": True},
        ])
        ref = {
            "nama": "BUDI SANTOSO",
            "tempat_lahir": "BANDUNG",
            "tgl_lahir": "1999-10-19",
            "ipk": "3.52",
            "prodi": "S-1 Ilmu Hukum",
            "tgl_lulus": "2023-08-15",
            "tahun_lulus": "2023",
        }
        res = inspector.analyze_bytes(pdf_bytes, "s1_hl.pdf", "transkrip", "Umum", 8, ref)
        self.assertTrue(res["ok"])
        # Transkrip always stays on Page 1 (target_page=0), with Page 2 listed in highlight_alert_pages!
        self.assertEqual(res.get("highlight_target_page"), 0)
        self.assertIn(2, res.get("highlight_alert_pages") or [])
        cats = {h["category"] for h in (res.get("highlights") or [])}
        for req_cat in ("judul", "nama", "ttl", "prodi", "ipk", "tgl_lulus", "cap_stempel", "akred_source", "akred_validity"):
            self.assertIn(req_cat, cats, f"Missing {req_cat} in {cats}")

    def test_s1_transkrip_prodi_highlight_prefers_program_studi_and_clips_column(self):
        from doc_highlighter import build_document_highlights

        def _box(x0, y0, x1, y1):
            return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]

        bgr = np.full((1400, 1000, 3), 255, dtype=np.uint8)
        entries = [
            (_box(420, 140, 580, 165), "TRANSKRIP", 0.99),
            (_box(90, 200, 210, 222), "JURUSAN", 0.99),
            (_box(240, 200, 440, 222), ": ILMU KOMPUTER", 0.99),
            (_box(540, 200, 850, 222), "NIM : 212410102050", 0.99),
            (_box(90, 232, 230, 254), "PROGRAM STUDI", 0.99),
            (_box(240, 232, 470, 254), ": TEKNOLOGI INFORMASI", 0.99),
            (_box(540, 232, 760, 254), "TAHUN MASUK : 2021", 0.99),
        ]
        hls, _alert_pages, _target_page = build_document_highlights(
            doc_type="transkrip",
            formasi="Umum",
            pages_info=[{"bgr": bgr, "quality": {"is_color": True}, "ocr_entries": entries}],
            page_texts=["TRANSKRIP\nJURUSAN : ILMU KOMPUTER\nPROGRAM STUDI : TEKNOLOGI INFORMASI"],
            checks={
                "transkrip_pages": [0],
                "prodi_matches_ref": True,
                "prodi_found": "TEKNOLOGI INFORMASI",
            },
            findings=[],
            identity={},
            cross_check={},
            surat_lamaran_auth=None,
        )
        prodi_hls = [h for h in hls if h["category"] == "prodi"]
        self.assertEqual(len(prodi_hls), 1)
        h = prodi_hls[0]
        self.assertEqual(h["severity"], "MS")
        self.assertEqual(h["text"], "TEKNOLOGI INFORMASI")
        # Must stay strictly in left column (x1 < 0.50), NOT stretch across TAHUN MASUK : 2021
        self.assertLess(h["bbox_norm"][2], 0.50)
        # Must highlight PROGRAM STUDI row (~y=232/1400=0.166), NOT JURUSAN row (~y=200/1400=0.143)
        self.assertGreater(h["bbox_norm"][1], 0.16)

    def test_ktp_image_returns_normalized_highlights_without_pdf_token(self):
        img = np.full((420, 680, 3), 245, dtype=np.uint8)
        lines = [
            (40, 50, "PROVINSI JAWA BARAT"),
            (40, 110, "NIK : 3273011910990001"),
            (40, 165, "Nama : BUDI SANTOSO"),
            (40, 220, "Tempat/Tgl Lahir : BANDUNG, 19-10-1999"),
            (40, 275, "Kewarganegaraan : WNI"),
        ]
        for x, y, txt in lines:
            cv2.putText(img, txt, (x, y), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (20, 20, 20), 2)
        ok, buf = cv2.imencode(".png", img)
        self.assertTrue(ok)
        res = inspector.analyze_bytes(
            buf.tobytes(), "ktp.png", "ktp", "Umum", 8,
            {"nik": "3273011910990001", "nama": "BUDI SANTOSO", "tempat_lahir": "BANDUNG", "tgl_lahir": "1999-10-19"},
        )
        self.assertTrue(res["ok"])
        self.assertEqual(res.get("annotated_pdf_id"), "")
        cats = {h["category"] for h in (res.get("highlights") or [])}
        self.assertTrue({"nik", "nama", "ttl"}.issubset(cats), res.get("highlights"))

    def test_disabilitas_and_oap_highlights(self):
        dis_pdf = _make_pdf([{
            "lines": [
                "RSUD DR SOETOMO SURABAYA",
                "SURAT KETERANGAN DOKTER",
                "Nama : ANDI WIJAYA",
                "Menerangkan pelamar merupakan penyandang disabilitas fisik sesuai UU No. 8 Tahun 2016",
                "dan mampu bekerja secara mandiri tanpa alat bantu dan tanpa bantuan orang lain.",
            ],
            "color_banner": True,
        }])
        r_dis = inspector.analyze_bytes(dis_pdf, "disab.pdf", "disabilitas", "Disabilitas", 8)
        dis_cats = {h["category"] for h in (r_dis.get("highlights") or [])}
        self.assertTrue({"disab_issuer", "disab_type", "disab_mandiri"}.issubset(dis_cats), dis_cats)

        oap_pdf = _make_pdf([
            {
                "lines": [
                    "SURAT KETERANGAN ORANG ASLI PAPUA",
                    "Kepala Kampung Jayapura menerangkan:",
                    "Nama : YOHANES WENDA",
                    "Nama Ayah : YAKOBUS WENDA",
                    "memiliki garis keturunan ayah dan ibu suku asli Papua.",
                ],
                "color_banner": True,
            },
            {
                "lines": [
                    "DINAS KEPENDUDUKAN DAN PENCATATAN SIPIL",
                    "KUTIPAN AKTA KELAHIRAN",
                    "Nama : YOHANES WENDA",
                    "Nama Ayah : YAKOBUS WENDA",
                ],
                "color_banner": True,
            },
        ])
        r_oap = inspector.analyze_bytes(oap_pdf, "oap.pdf", "oap", "OAP", 8)
        oap_cats = {h["category"] for h in (r_oap.get("highlights") or [])}
        self.assertTrue({"oap_pejabat", "oap_lineage", "oap_akta"}.issubset(oap_cats), oap_cats)

    def test_render_annotated_pdf_visual_accuracy_rotation_overrides_and_speed(self):
        # Test normal (0°) and rotated (90°, 180°, 270°) PDFs: highlight pixels MUST land in expected visual rect!
        for rot in (0, 90, 180, 270):
            pdf = _make_pdf([{"lines": ["SURAT LAMARAN", "Yth. Kepala Badan Pusat Statistik", "Nama : TEST"]}], rotation=rot)
            target_box = [0.10, 0.12, 0.70, 0.20]
            hl = [{
                "page": 0,
                "bbox_norm": target_box,
                "severity": "TMS",
                "category": "tujuan_surat",
                "label": "SALAH: BPS (2g)",
                "text": "Yth. Kepala Badan Pusat Statistik",
            }]
            t0 = time.perf_counter()
            out_bytes = render_annotated_pdf(pdf, hl)
            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            self.assertLess(elapsed_ms, 150.0, f"Render too slow for rot={rot}: {elapsed_ms:.1f}ms")

            before = _render_page_rgb(pdf, 0)
            after = _render_page_rgb(out_bytes, 0)
            self.assertEqual(before.shape, after.shape)
            h_px, w_px = after.shape[:2]
            x0, y0, x1, y1 = int(target_box[0] * w_px), int(target_box[1] * h_px), int(target_box[2] * w_px), int(target_box[3] * h_px)
            roi_after = after[y0:y1, x0:x1]
            roi_before = before[y0:y1, x0:x1]
            # Red highlight tint: R channel stays high while G/B channels drop relative to white background
            diff = np.abs(roi_after.astype(np.int16) - roi_before.astype(np.int16)).mean()
            self.assertGreater(diff, 8.0, f"Highlight did not land in target visual rect for rotation={rot} (diff={diff:.2f})")
            red_bias = float((roi_after[:, :, 0].astype(np.int16) - roi_after[:, :, 2].astype(np.int16)).mean())
            self.assertGreater(red_bias, 12.0, f"Expected red TMS tint for rotation={rot}, got red_bias={red_bias:.2f}")

        # Verify override changes green -> red cleanly
        pdf0 = _make_pdf([{"lines": ["TRANSKRIP NILAI", "Tanggal Lahir : 10 Januari 1990"]}])
        hl_ms = [{"page": 0, "bbox_norm": [0.10, 0.12, 0.65, 0.20], "severity": "MS", "category": "ttl", "label": "OK TTL", "text": "1990-01-10"}]
        out_ovr = render_annotated_pdf(pdf0, hl_ms, overrides=[{"category": "ttl", "severity": "TMS", "label": "USIA TMS (3o)"}])
        rgb_ovr = _render_page_rgb(out_ovr, 0)
        h_px, w_px = rgb_ovr.shape[:2]
        roi = rgb_ovr[int(0.12 * h_px) : int(0.20 * h_px), int(0.10 * w_px) : int(0.65 * w_px)]
        self.assertGreater(float((roi[:, :, 0].astype(np.int16) - roi[:, :, 1].astype(np.int16)).mean()), 12.0)

    def test_fastapi_annotated_pdf_get_post_and_404(self):
        pdf = _make_pdf([{"lines": ["SURAT LAMARAN", "Yth. Kepala Badan Pusat Statistik", "di Jakarta"], "color_banner": True}])
        res = inspector.analyze_bytes(pdf, "api_hl.pdf", "surat_lamaran", "Umum", 8)
        token = res.get("annotated_pdf_id")
        self.assertTrue(token)

        client = TestClient(app)
        r_get = client.get(f"/annotated-pdf/{token}")
        self.assertEqual(r_get.status_code, 200)
        self.assertEqual(r_get.headers.get("content-type"), "application/pdf")
        self.assertEqual(r_get.headers.get("cache-control"), "no-store")
        self.assertTrue(r_get.content.startswith(b"%PDF-"))

        r_post = client.post(f"/annotated-pdf/{token}", json={"overrides": [{"category": "tujuan_surat", "severity": "TMS", "label": "SALAH 2g"}]})
        self.assertEqual(r_post.status_code, 200)
        self.assertTrue(r_post.content.startswith(b"%PDF-"))

        r_404 = client.get("/annotated-pdf/nonexistent_token_xyz")
        self.assertEqual(r_404.status_code, 404)

    def test_rotated_cropbox_pdf_word_extraction_and_render_alignment(self):
        # C4: Verify BOTH _extract_pymupdf_word_entries AND render_annotated_pdf stay pixel-aligned
        # on rotated PDFs WITH non-zero CropBox origin across 0/90/180/270!
        for rot in (0, 90, 180, 270):
            doc = pymupdf.open()
            p = doc.new_page(width=600, height=850)
            p.insert_text((200, 280), "Yth. Kepala Badan Pusat Statistik", fontsize=12, color=(0, 0, 0))
            p.insert_text((200, 320), "Nama : BUDI SANTOSO", fontsize=11, color=(0, 0, 0))
            p.set_cropbox(pymupdf.Rect(100, 150, 520, 750))
            if rot:
                p.set_rotation(rot)
            # Check _extract_pymupdf_word_entries matches rendered visual pixels
            dpi = 100
            entries = inspector._extract_pymupdf_word_entries(p, dpi)
            pix = p.get_pixmap(dpi=dpi)
            word_entry = next(e for e in entries if "Badan" in e[1])
            xs = [pt[0] / pix.width for pt in word_entry[0]]
            ys = [pt[1] / pix.height for pt in word_entry[0]]
            box_norm = [min(xs), min(ys), max(xs), max(ys)]
            pdf_bytes = doc.tobytes()
            doc.close()

            hl = [{
                "page": 0,
                "bbox_norm": box_norm,
                "severity": "TMS",
                "category": "tujuan_surat",
                "label": "SALAH 2g",
                "text": "Badan",
            }]
            out_bytes = render_annotated_pdf(pdf_bytes, hl)
            before = _render_page_rgb(pdf_bytes, 0, dpi=dpi)
            after = _render_page_rgb(out_bytes, 0, dpi=dpi)
            h_px, w_px = after.shape[:2]
            x0, y0 = max(0, int(box_norm[0] * w_px)), max(0, int(box_norm[1] * h_px))
            x1, y1 = min(w_px, int(box_norm[2] * w_px)), min(h_px, int(box_norm[3] * h_px))
            roi_after = after[y0:y1, x0:x1]
            roi_before = before[y0:y1, x0:x1]
            # Must cover actual dark text pixels of "Badan" AND show red highlight tint!
            self.assertLess(roi_before.min(), 120, f"Word bbox missed text pixels for crop+rot={rot}: {box_norm}")
            red_bias = float((roi_after[:, :, 0].astype(np.int16) - roi_after[:, :, 2].astype(np.int16)).mean())
            self.assertGreater(red_bias, 12.0, f"Render rect missed visual bbox for crop+rot={rot}: red_bias={red_bias:.2f}")

    def test_meterai_cap_stempel_and_ttd_highlights_render_outline_only_without_fill(self):
        pdf = _make_pdf([{"lines": ["Hormat saya,", "(BUDI SANTOSO)"]}])
        box = [0.25, 0.40, 0.75, 0.65]
        for category, warn_label, ms_label, tms_label in (
            ("meterai", "CEK Meterai (2j)", "OK Meterai", "CEK Meterai (2j)"),
            ("cap_stempel", "CEK Stempel (3g)", "OK Cap Stempel", "CEK Stempel (3g)"),
            ("tanda_tangan", "CEK TTD Non-Hitam (2i)", "OK TTD Hitam", "CEK TTD (2h)"),
        ):
            for sev, label, expected_rgb_check in (
                ("WARN", warn_label, lambda px: int(px[0]) > int(px[2]) + 40),   # orange/amber border
                ("MS", ms_label, lambda px: int(px[1]) > int(px[0]) + 40),       # green border
                ("TMS", tms_label, lambda px: int(px[0]) > int(px[1]) + 40 and int(px[0]) > int(px[2]) + 40),  # red border
            ):
                hl = [{
                    "page": 0,
                    "bbox_norm": box,
                    "severity": sev,
                    "category": category,
                    "label": label,
                    "text": category,
                }]
                out_bytes = render_annotated_pdf(pdf, hl)
                before = _render_page_rgb(pdf, 0, dpi=100)
                after = _render_page_rgb(out_bytes, 0, dpi=100)
                h_px, w_px = after.shape[:2]
                x0, y0 = int(box[0] * w_px), int(box[1] * h_px)
                x1, y1 = int(box[2] * w_px), int(box[3] * h_px)

                # Interior (shrunk well away from border stroke) MUST remain identical (no fill!)
                margin = 14
                interior_before = before[y0 + margin : y1 - margin, x0 + margin : x1 - margin]
                interior_after = after[y0 + margin : y1 - margin, x0 + margin : x1 - margin]
                interior_diff = float(np.abs(interior_after.astype(np.int16) - interior_before.astype(np.int16)).max())
                self.assertEqual(interior_diff, 0.0, f"{category} ({sev}) should have NO fill inside box, max diff={interior_diff}")

                # Border strip (bottom edge, away from top pill) MUST have colored stroke pixels
                bottom_band = after[max(0, y1 - 8) : min(h_px, y1 + 8), x0 + margin : x1 - margin]
                colored_px = [px for row in bottom_band for px in row if expected_rgb_check(px)]
                self.assertGreater(len(colored_px), 20, f"{category} ({sev}) border stroke not rendered in expected color")

    def test_banpt_pt_cert_highlights_actual_campus_line_and_date_line_not_agency_header(self):
        p1 = [
            "INSTITUT TEKNOLOGI SUMATERA",
            "TRANSKRIP AKADEMIK",
            "Nama Mahasiswa : BUDI SANTOSO",
            "Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999",
            "Program Studi : Teknik Informatika",
            "Mata Kuliah : Algoritma SKS 4 Nilai A",
            "Indeks Prestasi Kumulatif (IPK) : 3.52",
            "Tanggal Lulus : 24 Juli 2024",
            "Dekan Fakultas Teknologi Industri",
        ]
        p2 = [
            "BAN-PT",
            "SERTIFIKAT AKREDITASI",
            "Badan Akreditasi Nasional Perguruan Tinggi",
            "berdasarkan Keputusan BAN-PT No. 108/SK/BAN-PT/Akred/PT/II/2021, menyatakan bahwa",
            "Institut Teknologi Sumatera, Kabupaten Lampung Selatan",
            "memenuhi syarat peringkat",
            "Akreditasi Baik",
            "Sertifikat akreditasi perguruan tinggi ini berlaku",
            "sejak tanggal 23 - Februari - 2021 sampai dengan 23 - Februari - 2026",
        ]
        pdf_bytes = _make_pdf([
            {"lines": p1, "color_stamp": True},
            {"lines": p2, "color_banner": True},
        ])
        ref = {
            "nama": "BUDI SANTOSO",
            "tempat_lahir": "BANDUNG",
            "tgl_lahir": "1999-10-19",
            "ipk": "3.52",
            "prodi": "S-1 Teknik Informatika",
            "perguruan_tinggi": "Institut Teknologi Sumatera",
            "tgl_lulus": "2024-07-24",
            "tahun_lulus": "2024",
        }
        res = inspector.analyze_bytes(pdf_bytes, "itera_hl.pdf", "transkrip", "Umum", 8, ref)
        self.assertTrue(res["ok"])
        p2_hls = [h for h in (res.get("highlights") or []) if h["page"] == 1]
        pt_hl = next((h for h in p2_hls if h["category"] == "akred_pt"), None)
        self.assertIsNotNone(pt_hl, p2_hls)
        self.assertEqual(pt_hl["severity"], "MS")
        self.assertIn("Institut Teknologi Sumatera", pt_hl["text"])
        self.assertNotIn("Badan Akreditasi", pt_hl["text"])

        dt_hl = next((h for h in p2_hls if h["category"] == "akred_validity"), None)
        self.assertIsNotNone(dt_hl, p2_hls)
        self.assertEqual(dt_hl["severity"], "MS")
        self.assertIn("2021", dt_hl["text"])
        self.assertIn("2026", dt_hl["text"])

        # Mismatched campus highlights the actual campus line as WARN BEDA Kampus Akred (4a)
        res_bad = inspector.analyze_bytes(
            pdf_bytes, "itera_hl.pdf", "transkrip", "Umum", 8, {**ref, "perguruan_tinggi": "Universitas Lampung"}
        )
        p2_bad_pt = next((h for h in (res_bad.get("highlights") or []) if h["page"] == 1 and h["category"] == "akred_pt"), None)
        self.assertIsNotNone(p2_bad_pt, res_bad.get("highlights"))
        self.assertEqual(p2_bad_pt["severity"], "WARN")
        self.assertIn("BEDA Kampus", p2_bad_pt["label"])
        self.assertIn(2, res_bad.get("highlight_alert_pages") or [])

    def test_ip_kumulatif_bilingual_split_highlights_ipk_ms(self):
        from doc_highlighter import build_document_highlights

        pages_info = [
            {
                "index": 0,
                "bgr": np.full((600, 500, 3), 245, dtype=np.uint8),
                "quality": {"bottom_stamp": True, "bottom_stamp_bbox": [0.6, 0.82, 0.85, 0.94]},
                "ocr_entries": [
                    ([[45, 260], [160, 260], [160, 280], [45, 280]], "IP Kumulatif", 0.99),
                    ([[50, 286], [150, 286], [150, 302], [50, 302]], "nulbve GRA", 0.72),
                    ([[210, 290], [260, 290], [260, 312], [210, 312]], ": 3.49", 1.00),
                    ([[300, 290], [470, 290], [470, 312], [300, 312]], "Tanggal Lulus : 11 Agustus 2023", 0.98),
                ],
            }
        ]
        tr_text = "IP Kumulatif\nnulbve GRA\n: 3.49 Tanggal Lulus : 11 Agustus 2023"
        from s1_transkrip import extract_ipk_enhanced

        ipk_v = extract_ipk_enhanced(tr_text)
        self.assertEqual(ipk_v, 3.49)
        hls, _, _ = build_document_highlights(
            doc_type="transkrip",
            pages_info=pages_info,
            page_texts=[tr_text],
            findings=[],
            identity={},
            cross_check={"fields": {}},
            checks={
                "transkrip_pages": [0],
                "akreditasi_pages": [],
                "ipk_found": ipk_v,
                "ipk_matches_ref": True,
                "grad_date_found": "2023-08-11",
                "bottom_stamp": True,
            },
        )
        ipk_hl = next((h for h in hls if h["category"] == "ipk"), None)
        self.assertIsNotNone(ipk_hl, hls)
        self.assertEqual(ipk_hl["severity"], "MS")
        self.assertEqual(ipk_hl["label"], "OK IPK 3.49")

    def test_shun_smp_highlights_red_banner_and_red_jenjang_box_without_ok_judul(self):
        smp_lines = [
            "KEMENTERIAN PENDIDIKAN DAN KEBUDAYAAN",
            "REPUBLIK INDONESIA",
            "SERTIFIKAT HASIL UJIAN NASIONAL",
            "SEKOLAH MENENGAH PERTAMA",
            "TAHUN PELAJARAN 2015/2016",
            "Nama : MAY WATI",
            "Tempat dan Tanggal Lahir : Tangerang, 09 April 2000",
        ]
        pdf_bytes = _make_pdf([{"lines": smp_lines, "color_stamp": True}])
        res = inspector.analyze_bytes(
            pdf_bytes,
            "shun_smp.pdf",
            "transkrip_slta",
            "Umum",
            8,
            {"nama": "MAY WATI", "tgl_lahir": "2000-04-09", "tahun_lulus": "2019"},
        )
        self.assertTrue(res["ok"])
        hls = res.get("highlights") or []
        banner = next((h for h in hls if h["category"] == "page_banner" and h["severity"] == "TMS"), None)
        self.assertIsNotNone(banner, hls)
        self.assertIn("BUKAN SLTA", banner["label"])
        self.assertIn("SMP", banner["label"])

        jenjang_hl = next((h for h in hls if h["category"] == "jenjang" and h["severity"] == "TMS"), None)
        self.assertIsNotNone(jenjang_hl, hls)
        self.assertIn("PERTAMA", jenjang_hl["text"].upper())
        self.assertFalse(any(h["category"] == "judul" and h["severity"] == "MS" for h in hls), hls)
        self.assertIn(1, res.get("highlight_alert_pages") or [])

        # Genuine SMA SHUN has NO BUKAN SLTA jenjang banner, and under 10 Dec SOP + XLSX is TMS 3m (NOT green OK Judul)
        sma_lines = [
            "KEMENTERIAN PENDIDIKAN DAN KEBUDAYAAN",
            "SERTIFIKAT HASIL UJIAN NASIONAL",
            "SEKOLAH MENENGAH ATAS",
            "TAHUN PELAJARAN 2018/2019",
            "Nama : MAY WATI",
            "Tempat dan Tanggal Lahir : Tangerang, 09 April 2000",
        ]
        sma_pdf = _make_pdf([{"lines": sma_lines, "color_stamp": True}])
        res_sma = inspector.analyze_bytes(
            sma_pdf,
            "shun_sma.pdf",
            "transkrip_slta",
            "Umum",
            8,
            {"nama": "MAY WATI", "tgl_lahir": "2000-04-09", "tahun_lulus": "2019"},
        )
        self.assertTrue(res_sma["ok"])
        sma_hls = res_sma.get("highlights") or []
        self.assertFalse(any(h["category"] == "judul" and h["severity"] == "MS" for h in sma_hls), sma_hls)
        self.assertTrue(any(h["severity"] == "TMS" and "3o" in h.get("label", "").lower() for h in sma_hls), sma_hls)
        self.assertFalse(any(h["category"] == "jenjang" and h["severity"] == "TMS" for h in sma_hls), sma_hls)
        sma_jenj = next((h for h in sma_hls if h["category"] == "jenjang" and h["severity"] == "MS"), None)
        self.assertIsNotNone(sma_jenj, sma_hls)
        self.assertEqual(sma_jenj["label"], "OK SLTA (SMA)")

        # Genuine SMA DAFTAR NILAI & TRANSKRIP NILAI SEMESTER must highlight green OK Judul and green OK SLTA (SMA)
        for hdr_ok in ("DAFTAR NILAI", "TRANSKRIP NILAI SEMESTER", "TRANSKRIP NILAI RAPOR"):
            dn_lines = [
                "KEMENTERIAN PENDIDIKAN DAN KEBUDAYAAN",
                hdr_ok,
                "SEKOLAH MENENGAH ATAS",
                "TAHUN PELAJARAN 2018/2019",
                "Nama : MAY WATI",
                "Tempat dan Tanggal Lahir : Tangerang, 09 April 2000",
            ]
            dn_pdf = _make_pdf([{"lines": dn_lines, "color_stamp": True}])
            res_dn = inspector.analyze_bytes(
                dn_pdf,
                "dn_sma.pdf",
                "transkrip_slta",
                "Umum",
                8,
                {"nama": "MAY WATI", "tgl_lahir": "2000-04-09", "tahun_lulus": "2019"},
            )
            self.assertTrue(res_dn["ok"])
            dn_hls = res_dn.get("highlights") or []
            self.assertTrue(any(h["category"] == "judul" and h["severity"] == "MS" for h in dn_hls), (hdr_ok, dn_hls))
            self.assertFalse(any(h["category"] == "jenjang" and h["severity"] == "TMS" for h in dn_hls), (hdr_ok, dn_hls))
            dn_jenj = next((h for h in dn_hls if h["category"] == "jenjang" and h["severity"] == "MS"), None)
            self.assertIsNotNone(dn_jenj, (hdr_ok, dn_hls))
            self.assertEqual(dn_jenj["label"], "OK SLTA (SMA)")
            self.assertIn("MENENGAH ATAS", dn_jenj["text"].upper())

    def test_slta_school_level_highlights_full_and_abbreviated_names(self):
        cases = [
            ("SEKOLAH MENENGAH ATAS", "OK SLTA (SMA)", "MENENGAH ATAS"),
            ("SEKOLAH MENENGAH KEJURUAN", "OK SLTA (SMK)", "KEJURUAN"),
            ("MADRASAH ALIYAH", "OK SLTA (MA)", "MADRASAH ALIYAH"),
            ("MADRASAH ALIAH", "OK SLTA (MA)", "MADRASAH ALIAH"),
            ("PROGRAM PAKET C", "OK SLTA (Paket C)", "PAKET C"),
            ("SMA NEGERI 1 JAKARTA", "OK SLTA (SMA)", "SMA NEGERI 1"),
            ("SMKN 2 BANDUNG", "OK SLTA (SMK)", "SMKN 2"),
            ("MAN 1 MALANG", "OK SLTA (MA)", "MAN 1"),
            ("MA AL-AZHAR", "OK SLTA (MA)", "MA AL-AZHAR"),
        ]
        for school_line, expected_label, expected_substr in cases:
            lines = [
                "DAFTAR NILAI",
                school_line,
                "TAHUN PELAJARAN 2021/2022",
                "Nama : CANIA SAKRA DAMAIANTI",
                "Tempat dan Tanggal Lahir : Jakarta, 24 Juli 2003",
            ]
            pdf_bytes = _make_pdf([{"lines": lines, "color_stamp": True}])
            res = inspector.analyze_bytes(
                pdf_bytes,
                "dn_slta.pdf",
                "transkrip_slta",
                "Umum",
                8,
                {"nama": "CANIA SAKRA DAMAIANTI", "tgl_lahir": "2003-07-24", "tahun_lulus": "2022"},
            )
            self.assertTrue(res["ok"], school_line)
            hls = res.get("highlights") or []
            jenj_hl = next((h for h in hls if h["category"] == "jenjang" and h["severity"] == "MS"), None)
            self.assertIsNotNone(jenj_hl, (school_line, hls))
            self.assertEqual(jenj_hl["label"], expected_label, (school_line, jenj_hl))
            self.assertIn(expected_substr, jenj_hl["text"].upper(), (school_line, jenj_hl))

    def test_slta_slot_with_s1_div_pt_transcript_highlights_red_tms_3p_without_ok_judul(self):
        pt_cases = [
            (
                "S-1",
                "BUKAN SLTA: S-1",
                [
                    "UNIVERSITAS INDONESIA",
                    "FAKULTAS HUKUM",
                    "TRANSKRIP AKADEMIK",
                    "Nama : ANDI PRATAMA",
                    "Jenjang : Sarjana (S-1)",
                    "Program Studi : Ilmu Hukum",
                    "Indeks Prestasi Kumulatif : 3.68",
                ],
            ),
            (
                "D-IV",
                "BUKAN SLTA: D-IV",
                [
                    "POLITEKNIK NEGERI JAKARTA",
                    "TRANSKRIP NILAI",
                    "Nama Mahasiswa : SITI RAHMA",
                    "Program Studi : D-IV Teknik Informatika",
                    "Jenjang : Sarjana Terapan",
                    "IPK : 3.55",
                ],
            ),
            (
                "Perguruan Tinggi",
                "BUKAN SLTA: PT",
                [
                    "UNIVERSITAS BRAWIJAYA",
                    "FAKULTAS EKONOMIKA DAN BISNIS",
                    "TRANSKRIP NILAI",
                    "Nama : BUDI SANTOSO",
                    "NIM : 185020300111001",
                    "Program Studi : Akuntansi",
                    "Indeks Prestasi Kumulatif : 3.65",
                ],
            ),
        ]
        for expected_lvl, expected_label_prefix, lines in pt_cases:
            pdf_bytes = _make_pdf([{"lines": lines, "color_stamp": True}])
            res = inspector.analyze_bytes(
                pdf_bytes,
                "pt_in_slta.pdf",
                "transkrip_slta",
                "Umum",
                8,
                {"nama": "ANDI PRATAMA", "tgl_lahir": "2000-04-09", "tahun_lulus": "2022"},
            )
            self.assertTrue(res["ok"], expected_lvl)
            self.assertEqual(res["checks"]["non_slta_level"], expected_lvl)
            self.assertFalse(res["checks"]["title_ok"])
            hls = res.get("highlights") or []
            banner = next((h for h in hls if h["category"] == "page_banner" and h["severity"] == "TMS"), None)
            self.assertIsNotNone(banner, (expected_lvl, hls))
            self.assertIn(expected_label_prefix, banner["label"], (expected_lvl, banner))
            jenj_hl = next((h for h in hls if h["category"] == "jenjang" and h["severity"] == "TMS"), None)
            self.assertIsNotNone(jenj_hl, (expected_lvl, hls))
            self.assertIn(expected_label_prefix, jenj_hl["label"], (expected_lvl, jenj_hl))
            self.assertFalse(any(h["category"] == "judul" and h["severity"] == "MS" for h in hls), hls)
            self.assertFalse(any(h["category"] == "jenjang" and h["severity"] == "MS" for h in hls), hls)
            self.assertIn(1, res.get("highlight_alert_pages") or [])

    def test_s1_single_page_inline_akred_highlights_green_ms_row_without_4a_banner(self):
        lines = [
            'UNIVERSITAS PEMBANGUNAN NASIONAL "VETERAN" YOGYAKARTA',
            "TRANSKRIP AKADEMIK",
            "Nama : BUDI SANTOSO",
            "Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999",
            "Program Studi : Ilmu Hukum",
            "Status : TERAKREDITASI Berdasarkan Keputusan BAN-PT No. 2533/SK/BAN-PT/Akred/S/VII/2019",
            "NO MATAKULIAH SKS NILAI",
            "1 Hukum Pidana 4 A",
            "IPK : 3.55",
        ]
        pdf_bytes = _make_pdf([{"lines": lines, "color_stamp": True}])
        ref = {
            "nama": "BUDI SANTOSO",
            "tgl_lahir": "1999-10-19",
            "ipk": "3.55",
            "prodi": "S-1 Ilmu Hukum",
            "tahun_lulus": "2023",
        }
        res = inspector.analyze_bytes(pdf_bytes, "s1_inline_akred_hl.pdf", "transkrip", "Umum", 8, ref)
        self.assertTrue(res["ok"])
        self.assertTrue(res["checks"]["akred_inline_ms"])
        self.assertTrue(res["checks"]["akred_inline_detected"])
        hls = res.get("highlights") or []
        inline_hl = next((h for h in hls if h["category"] == "akred_inline"), None)
        self.assertIsNotNone(inline_hl, hls)
        self.assertEqual(inline_hl["page"], 0)
        self.assertEqual(inline_hl["severity"], "MS")
        self.assertEqual(inline_hl["label"], "MS Akred Inline")
        self.assertIn("TERAKREDITASI", inline_hl["text"].upper())
        self.assertFalse(
            any(h["category"] == "page_banner" and h["severity"] == "TMS" and "4a" in h["label"].lower() for h in hls),
            hls,
        )

    def test_weak_pddikti_inline_1p_highlights_warn_4a_and_2p_clean_inline_highlights_green_ms(self):
        lines = [
            "UNIVERSITAS NUSANTARA",
            "TRANSKRIP AKADEMIK",
            "Nama : BUDI SANTOSO",
            "Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999",
            "Program Studi : Ilmu Hukum",
            "NO MATAKULIAH SKS NILAI",
            "1 Hukum Pidana 4 A",
            "IPK : 3.55",
            "Cek keaslian ijazah di laman PDDIKTI",
        ]
        pdf_bytes = _make_pdf([{"lines": lines, "color_stamp": True}])
        ref = {
            "nama": "BUDI SANTOSO",
            "tgl_lahir": "1999-10-19",
            "ipk": "3.55",
            "prodi": "S-1 Ilmu Hukum",
            "tahun_lulus": "2023",
        }
        res = inspector.analyze_bytes(pdf_bytes, "s1_weak_pddikti_hl.pdf", "transkrip", "Umum", 8, ref)
        self.assertTrue(res["ok"])
        self.assertTrue(res["checks"]["akred_inline_detected"])
        self.assertFalse(res["checks"]["akred_inline_ms"])
        hls = res.get("highlights") or []
        inline_hl = next((h for h in hls if h["category"] == "akred_inline"), None)
        self.assertIsNotNone(inline_hl, hls)
        self.assertEqual(inline_hl["severity"], "WARN")
        self.assertEqual(inline_hl["label"], "CEK Akred Inline (4a)")
        self.assertIn(1, res.get("highlight_alert_pages") or [])

        # 2-page clean transcript with inline Terakreditasi & no separate SS Akreditasi -> green MS highlight
        pdf_2p = _make_pdf([
            {
                "lines": [
                    "UNIVERSITAS NUSANTARA",
                    "TRANSKRIP AKADEMIK",
                    "Nama : BUDI SANTOSO",
                    "Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999",
                    "Program Studi : Ilmu Hukum",
                    "Terakreditasi B",
                ],
                "color_stamp": False,
            },
            {
                "lines": [
                    "45 Skripsi 6 A",
                    "IPK : 3.55",
                    "Dekan Fakultas Hukum",
                ],
                "color_stamp": True,
            },
        ])
        res_2p = inspector.analyze_bytes(pdf_2p, "s1_2p_inline_hl.pdf", "transkrip", "Umum", 8, ref)
        self.assertTrue(res_2p["ok"])
        self.assertTrue(res_2p["checks"]["akred_inline_ms"])
        hls_2p = res_2p.get("highlights") or []
        hl_2p = next((h for h in hls_2p if h["category"] == "akred_inline"), None)
        self.assertIsNotNone(hl_2p, hls_2p)
        self.assertEqual(hl_2p["severity"], "MS")
        self.assertEqual(hl_2p["label"], "MS Akred Inline")

    def test_slta_skhu_skhun_and_surat_keterangan_highlight_red_tms_3m_without_ok_judul(self):
        for title_line, extra_lines in (
            ("SURAT KETERANGAN HASIL UJIAN NASIONAL", []),
            ("SKHUN SEKOLAH MENENGAH ATAS", []),
            ("SURAT KETERANGAN NILAI", []),
            ("SURAT KETERANGAN HASIL UJIAN", ["No Mata Pelajaran Nilai Rapor Nilai Ujian", "1 Bahasa Indonesia 86 88"]),
        ):
            pdf_bytes = _make_pdf([
                {
                    "lines": [
                        "KEMENTERIAN PENDIDIKAN DAN KEBUDAYAAN",
                        title_line,
                        "SEKOLAH MENENGAH ATAS",
                        "Nama : BUDI SANTOSO",
                        "Tempat dan Tanggal Lahir : Bandung, 19 Oktober 1999",
                        *extra_lines,
                    ],
                    "color_stamp": True,
                }
            ])
            res = inspector.analyze_bytes(
                pdf_bytes,
                "slta_skhu_hl.pdf",
                "transkrip_slta",
                "Umum",
                8,
                {"nama": "BUDI SANTOSO", "tgl_lahir": "1999-10-19"},
            )
            self.assertTrue(res["ok"])
            self.assertFalse(res["checks"]["title_ok"], (title_line, res["checks"]))
            self.assertTrue(
                any(f["severity"] == "TMS" and f["tms_id"] == "3o" for f in res["findings"]),
                (title_line, res["findings"]),
            )
            hls = res.get("highlights") or []
            self.assertFalse(any(h["category"] == "judul" and h["severity"] == "MS" for h in hls), (title_line, hls))
            bad_hl = next((h for h in hls if h["category"] == "skl_rapor" and h["severity"] == "TMS"), None)
            self.assertIsNotNone(bad_hl, (title_line, hls))
            self.assertEqual(bad_hl["label"], "BUKAN TRANSKRIP/DN (3o)")
            self.assertIn(title_line.split()[0], bad_hl["text"].upper())
            self.assertIn(1, res.get("highlight_alert_pages") or [])

    def test_cumlaude_transkrip_with_inline_terakreditasi_has_no_4a_inline_highlight(self):
        lines = [
            "UNIVERSITAS INDONESIA",
            "TRANSKRIP AKADEMIK",
            "Nama : BUDI SANTOSO",
            "Tempat, Tanggal Lahir : Bandung, 19 Oktober 1999",
            "Program Studi : Ilmu Hukum",
            "Status : Terakreditasi Unggul",
            "NO MATAKULIAH SKS NILAI",
            "1 Hukum Pidana 4 A",
            "IPK : 3.92",
            "Predikat Kelulusan : Dengan Pujian (Cum Laude)",
        ]
        pdf_bytes = _make_pdf([{"lines": lines, "color_stamp": True}])
        ref = {
            "nama": "BUDI SANTOSO",
            "tgl_lahir": "1999-10-19",
            "ipk": "3.92",
            "prodi": "S-1 Ilmu Hukum",
            "tahun_lulus": "2023",
        }
        res = inspector.analyze_bytes(pdf_bytes, "cumlaude_inline.pdf", "transkrip", "Cum Laude", 8, ref)
        self.assertTrue(res["ok"])
        self.assertFalse(res["checks"].get("akred_inline_detected"))
        self.assertFalse(any(f.get("tms_id") == "4a" for f in res["findings"]), res["findings"])
        hls = res.get("highlights") or []
        self.assertFalse(any(h["category"] == "akred_inline" for h in hls), hls)

    def test_two_column_surat_lamaran_extracts_nama_from_visual_rows_and_highlights_ok_nama(self):
        import pymupdf

        doc = pymupdf.open()
        page = doc.new_page(width=595, height=842)
        page.insert_text((55, 65), "Yth. Menteri Hukum Republik Indonesia", fontsize=11)
        page.insert_text((55, 82), "di Jakarta", fontsize=11)
        page.insert_text((55, 115), "Saya yang bertanda tangan di bawah ini:", fontsize=11)
        # Write left column first, then right column so PyMuPDF raw text splits labels from values
        page.insert_text((55, 140), "Nama", fontsize=11)
        page.insert_text((55, 160), "NIK", fontsize=11)
        page.insert_text((55, 180), "Tempat, tanggal lahir", fontsize=11)
        page.insert_text((230, 140), ": REZA PUTRA PERDANA", fontsize=11)
        page.insert_text((230, 160), ": 5205011910040001", fontsize=11)
        page.insert_text((230, 180), ": DOMPU, 19 Oktober 2004", fontsize=11)
        pdf_bytes = doc.tobytes()
        doc.close()

        ref = {
            "nik": "5205011910040001",
            "nama": "REZA PUTRA PERDANA",
            "tempat_lahir": "DOMPU",
            "tgl_lahir": "2004-10-19",
        }
        res = inspector.analyze_bytes(pdf_bytes, "lamaran_2col.pdf", "surat_lamaran", "Umum", 8, ref)
        self.assertTrue(res["ok"])
        self.assertEqual(res["identity"]["nama"], "REZA PUTRA PERDANA")
        self.assertEqual(res["cross_check"]["fields"]["nama"]["status"], "match")
        nama_hl = next((h for h in (res.get("highlights") or []) if h["category"] == "nama"), None)
        self.assertIsNotNone(nama_hl, res.get("highlights"))
        self.assertEqual(nama_hl["severity"], "MS")
        self.assertEqual(nama_hl["label"], "OK Nama")

    def test_ttl_highlight_uses_cek_ttl_when_unreadable_and_info_tmp_lahir_only_on_place_info(self):
        import doc_highlighter
        import numpy as np

        dummy_bgr = np.full((1000, 800, 3), 255, dtype=np.uint8)
        pages_info = [{
            "bgr": dummy_bgr,
            "ocr_entries": [
                ([[50, 200], [700, 200], [700, 230], [50, 230]], "Tempat dan Tanggal Lahir : Dompu, 19 Oktober 2004", 0.9),
            ],
        }]
        # Case 1: both tgl_lahir and tempat_lahir unreadable -> CEK TTL (not INFO Tmp Lahir)
        hls_unreadable, _, _ = doc_highlighter.build_document_highlights(
            doc_type="transkrip_slta",
            pages_info=pages_info,
            page_texts=["Tempat dan Tanggal Lahir : Dompu, 19 Oktober 2004"],
            findings=[],
            identity={"nik": "", "nama": "", "tempat_lahir": "", "tgl_lahir": ""},
            cross_check={"fields": {
                "tgl_lahir": {"status": "unreadable", "doc": "", "ref": "2004-10-19"},
                "tempat_lahir": {"status": "unreadable", "doc": "", "ref": "DOMPU"},
            }},
            checks={"title_ok": True, "title_label": "Daftar Nilai"},
        )
        ttl_hl1 = next((h for h in hls_unreadable if h["category"] == "ttl"), None)
        self.assertIsNotNone(ttl_hl1)
        self.assertEqual(ttl_hl1["label"], "CEK TTL")

        # Case 2: tgl_lahir unreadable, tempat_lahir explicitly status == "info" -> INFO Tmp Lahir
        hls_info, _, _ = doc_highlighter.build_document_highlights(
            doc_type="transkrip_slta",
            pages_info=pages_info,
            page_texts=["Tempat dan Tanggal Lahir : Dompu, 19 Oktober 2004"],
            findings=[],
            identity={"nik": "", "nama": "", "tempat_lahir": "Dompu", "tgl_lahir": ""},
            cross_check={"fields": {
                "tgl_lahir": {"status": "unreadable", "doc": "", "ref": "2004-10-19"},
                "tempat_lahir": {"status": "info", "doc": "Dompu", "ref": "BIMA"},
            }},
            checks={"title_ok": True, "title_label": "Daftar Nilai"},
        )
        ttl_hl2 = next((h for h in hls_info if h["category"] == "ttl"), None)
        self.assertIsNotNone(ttl_hl2)
        self.assertEqual(ttl_hl2["label"], "INFO Tmp Lahir")

    def test_inline_terakreditasi_override_highlights_ms_even_with_attached_akred_page(self):
        dummy_bgr = np.full((1400, 1000, 3), 255, dtype=np.uint8)
        pages_info = [
            {
                "bgr": dummy_bgr,
                "ocr_entries": [
                    ([[350, 140], [650, 140], [650, 175], [350, 175]], "TRANSKRIP NILAI", 0.95),
                    ([[150, 80], [900, 80], [900, 110], [150, 110]], "TERAKREDITASI BAN-PT NO.453/SK/BAN-PT/AKRED/PT/XII/2018", 0.95),
                    ([[100, 260], [600, 260], [600, 290], [100, 290]], "Program Studi : Sistem Komputer", 0.95),
                ],
            },
            {
                "bgr": dummy_bgr,
                "ocr_entries": [
                    ([[250, 100], [750, 100], [750, 140], [250, 140]], "SERTIFIKAT AKREDITASI", 0.95),
                    ([[200, 220], [700, 220], [700, 260], [200, 260]], "Universitas Lain", 0.95),
                    ([[200, 320], [800, 320], [800, 360], [200, 360]], "Berlaku 2010-01-01 s.d. 2015-01-01", 0.95),
                ],
            },
        ]
        hls, alert_pages, _ = build_document_highlights(
            doc_type="transkrip",
            formasi="Umum",
            pages_info=pages_info,
            page_texts=[
                "TRANSKRIP NILAI\nTERAKREDITASI BAN-PT NO.453/SK/BAN-PT/AKRED/PT/XII/2018",
                "SERTIFIKAT AKREDITASI\nUniversitas Lain\nBerlaku 2010-01-01 s.d. 2015-01-01",
            ],
            findings=[
                {"severity": "MS", "title": "Keterangan Akreditasi Inline Terbaca di Transkrip (MS Akreditasi)", "tms_id": ""},
            ],
            identity={},
            cross_check={"fields": {}},
            checks={
                "transkrip_pages": [0],
                "akreditasi_pages": [1],
                "akred_present": True,
                "akred_inline_detected": True,
                "akred_inline_ms": True,
                "akred_inline_override_ms": True,
                "akred_inline_text": "TERAKREDITASI BAN-PT NO.453/SK/BAN-PT/AKRED/PT/XII/2018",
                "akred_source_ok": False,
                "akred_validity": "expired_or_mismatch",
                "akred_pt_checked": True,
                "akred_pt_matches_ref": False,
                "akred_prodi_ok": True,
                "akred_prodi_checked": True,
                "akred_prodi_matches_ref": False,
                "title_ok": True,
                "title_matched": "TRANSKRIP NILAI",
            },
        )
        inline_hl = next((h for h in hls if h["category"] == "akred_inline"), None)
        self.assertIsNotNone(inline_hl, hls)
        self.assertEqual(inline_hl["page"], 0)
        self.assertEqual(inline_hl["severity"], "MS")
        self.assertEqual(inline_hl["label"], "MS Akred Inline")
        self.assertIn("TERAKREDITASI", inline_hl["text"].upper())
        self.assertFalse(any(h["severity"] in ("WARN", "TMS") for h in hls), hls)
        self.assertEqual(alert_pages, [])


if __name__ == "__main__":
    unittest.main()
