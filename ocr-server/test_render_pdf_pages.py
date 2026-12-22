import asyncio
import base64
import unittest

import cv2
import httpx
import numpy as np
import pymupdf

import inspector
import main


def _make_pdf_bytes(num_pages: int, rotation: int = 0) -> bytes:
    doc = pymupdf.open()
    try:
        for i in range(num_pages):
            page = doc.new_page(width=400, height=600)
            page.insert_text((48, 72), f"Halaman {i + 1} Nilai 88,50 NIP 19641011")
            if rotation:
                page.set_rotation(rotation)
        return doc.tobytes()
    finally:
        doc.close()


def _make_png_bytes(width: int = 120, height: int = 80) -> bytes:
    img = np.full((height, width, 3), 230, dtype=np.uint8)
    ok, buf = cv2.imencode(".png", img)
    assert ok
    return buf.tobytes()


class TestRenderPdfPagesForMagnifier(unittest.TestCase):
    def test_single_and_multi_page_pdf_render_hd_jpegs(self):
        res = inspector.render_pdf_pages_for_magnifier(
            _make_pdf_bytes(2), filename="daftar_nilai.pdf", content_type="application/pdf", dpi=180
        )
        self.assertTrue(res["ok"])
        self.assertEqual(res["page_count"], 2)
        self.assertEqual(res["rendered_count"], 2)
        self.assertFalse(res["truncated"])
        self.assertEqual(res["dpi"], 180)
        self.assertEqual(len(res["pages"]), 2)
        for idx, p in enumerate(res["pages"], start=1):
            self.assertEqual(p["page"], idx)
            self.assertEqual(p["mime"], "image/jpeg")
            self.assertGreater(p["width"], 800)
            self.assertGreater(p["height"], 1200)
            raw = base64.b64decode(p["base64"])
            self.assertTrue(raw.startswith(b"\xff\xd8\xff"), "must be valid JPEG bytes")

    def test_max_pages_cap_truncates_cleanly(self):
        res = inspector.render_pdf_pages_for_magnifier(
            _make_pdf_bytes(5), filename="long.pdf", content_type="application/pdf", dpi=120, max_pages=2
        )
        self.assertTrue(res["ok"])
        self.assertEqual(res["page_count"], 5)
        self.assertEqual(res["rendered_count"], 2)
        self.assertTrue(res["truncated"])
        self.assertEqual([p["page"] for p in res["pages"]], [1, 2])

    def test_rotated_pdf_renders_right_side_up_dimensions(self):
        res = inspector.render_pdf_pages_for_magnifier(
            _make_pdf_bytes(1, rotation=90), filename="rot90.pdf", content_type="application/pdf", dpi=144
        )
        self.assertTrue(res["ok"])
        self.assertEqual(len(res["pages"]), 1)
        p = res["pages"][0]
        self.assertGreater(p["width"], p["height"], "90-degree rotated portrait page must render as landscape")

    def test_image_bytes_render_as_single_page_jpeg(self):
        res = inspector.render_pdf_pages_for_magnifier(
            _make_png_bytes(160, 100), filename="scan.png", content_type="image/png"
        )
        self.assertTrue(res["ok"])
        self.assertEqual(res["page_count"], 1)
        self.assertEqual(res["rendered_count"], 1)
        self.assertFalse(res["truncated"])
        self.assertEqual(res["pages"][0]["width"], 160)
        self.assertEqual(res["pages"][0]["height"], 100)
        raw = base64.b64decode(res["pages"][0]["base64"])
        self.assertTrue(raw.startswith(b"\xff\xd8\xff"))

    def test_empty_and_corrupt_bytes_fail_closed(self):
        r_empty = inspector.render_pdf_pages_for_magnifier(b"", filename="empty.pdf", content_type="application/pdf")
        self.assertFalse(r_empty["ok"])
        self.assertEqual(r_empty["pages"], [])

        r_bad = inspector.render_pdf_pages_for_magnifier(
            b"%PDF-1.4\nbroken", filename="bad.pdf", content_type="application/pdf"
        )
        self.assertFalse(r_bad["ok"])
        self.assertEqual(r_bad["pages"], [])

    def test_fastapi_render_pdf_pages_endpoint_and_no_store_header(self):
        async def _call(pdf_bytes: bytes, fname: str, ctype: str, dpi: int = 220, max_pages: int = 8):
            transport = httpx.ASGITransport(app=main.app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
                return await client.post(
                    "/render-pdf-pages",
                    files={"file": (fname, pdf_bytes, ctype)},
                    data={"dpi": str(dpi), "max_pages": str(max_pages)},
                )

        r_ok = asyncio.run(_call(_make_pdf_bytes(2), "doc.pdf", "application/pdf", dpi=500, max_pages=99))
        self.assertEqual(r_ok.status_code, 200)
        self.assertEqual(r_ok.headers.get("cache-control"), "no-store")
        body = r_ok.json()
        self.assertTrue(body["ok"])
        self.assertEqual(body["dpi"], 300, "dpi must be clamped to safe max 300")
        self.assertEqual(body["page_count"], 2)
        self.assertEqual(len(body["pages"]), 2)

        r_bad = asyncio.run(_call(b"corrupt", "bad.pdf", "application/pdf"))
        self.assertEqual(r_bad.status_code, 200)
        self.assertEqual(r_bad.headers.get("cache-control"), "no-store")
        self.assertFalse(r_bad.json()["ok"])

    def test_ram_lru_cache_hits_on_repeat_render_and_separates_dpi_keys(self):
        pdf_bytes = _make_pdf_bytes(1)
        r1 = inspector.render_pdf_pages_for_magnifier(
            pdf_bytes, filename="cache_test.pdf", content_type="application/pdf", dpi=180, max_pages=8
        )
        r2 = inspector.render_pdf_pages_for_magnifier(
            pdf_bytes, filename="cache_test.pdf", content_type="application/pdf", dpi=180, max_pages=8
        )
        r3 = inspector.render_pdf_pages_for_magnifier(
            pdf_bytes, filename="cache_test.pdf", content_type="application/pdf", dpi=150, max_pages=8
        )
        self.assertTrue(r1["ok"])
        self.assertIs(r1, r2, "repeat render with identical bytes/dpi/max_pages must hit RAM LRU cache")
        self.assertEqual(r3["dpi"], 150)
        self.assertNotEqual(r1["pages"][0]["width"], r3["pages"][0]["width"])

    def _make_sig_widget_pdf(
        self,
        *,
        with_v: bool = False,
        nested_form: bool = False,
        split_parent: bool = False,
        subdict_no_as: bool = False,
        indirect_ap: bool = False,
        empty_ap: bool = False,
        no_ap: bool = False,
    ) -> bytes:
        doc = pymupdf.open()
        try:
            page = doc.new_page(width=400, height=250)
            page.insert_text((195, 135), "#")
            w = pymupdf.Widget()
            w.field_type = pymupdf.PDF_WIDGET_TYPE_SIGNATURE
            w.field_name = "sig1"
            w.rect = pymupdf.Rect(150, 80, 250, 180)
            page.add_widget(w)
            wx = list(page.widgets())[0].xref

            if not no_ap:
                inner = doc.get_new_xref()
                doc.update_object(inner, "<</Type /XObject /Subtype /Form /BBox [0 0 100 100] /Resources <<>>>>")
                if empty_ap:
                    doc.update_stream(inner, b"")
                else:
                    # Solid blue square covers '#' anchor text clearly
                    doc.update_stream(inner, b"0 0 1 rg 0 0 100 100 re f")

                ap_n_target = inner
                if nested_form:
                    outer = doc.get_new_xref()
                    doc.update_object(
                        outer,
                        f"<</Type /XObject /Subtype /Form /BBox [0 0 100 100] /Resources <</XObject <</n2 {inner} 0 R>>>>>>",
                    )
                    doc.update_stream(outer, b"q /n2 Do Q")
                    ap_n_target = outer

                if subdict_no_as:
                    sub = doc.get_new_xref()
                    doc.update_object(sub, f"<</Default {ap_n_target} 0 R>>")
                    n_entry = f"{sub} 0 R"
                else:
                    n_entry = f"{ap_n_target} 0 R"

                if indirect_ap:
                    ap_obj = doc.get_new_xref()
                    doc.update_object(ap_obj, f"<</N {n_entry}>>")
                    doc.xref_set_key(wx, "AP", f"{ap_obj} 0 R")
                else:
                    doc.xref_set_key(wx, "AP", f"<</N {n_entry}>>")

            if split_parent:
                px = doc.get_new_xref()
                if with_v:
                    vx = doc.get_new_xref()
                    doc.update_object(
                        vx,
                        "<</Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange [0 1 2 3] /Contents <0000>>>",
                    )
                    doc.update_object(px, f"<</FT /Sig /T (sig1) /V {vx} 0 R /Kids [{wx} 0 R]>>")
                else:
                    doc.update_object(px, f"<</FT /Sig /T (sig1) /Kids [{wx} 0 R]>>")
                doc.xref_set_key(wx, "Parent", f"{px} 0 R")
                doc.xref_set_key(wx, "FT", "null")
            elif with_v:
                doc.xref_set_key(
                    wx,
                    "V",
                    "<</Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange [0 1 2 3] /Contents <0000>>>",
                )

            return doc.tobytes()
        finally:
            doc.close()

    def _decode_rendered_rgb(self, res: dict) -> np.ndarray:
        raw = base64.b64decode(res["pages"][0]["base64"])
        arr = np.frombuffer(raw, dtype=np.uint8)
        bgr = cv2.imdecode(arr, cv2.IMREAD_COLOR)
        return cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)

    def _count_orange_and_blue(self, rgb: np.ndarray) -> tuple[int, int]:
        orange = int(((rgb[:, :, 0] > 190) & (rgb[:, :, 1] < 130) & (rgb[:, :, 2] < 80)).sum())
        blue = int(((rgb[:, :, 2] > 190) & (rgb[:, :, 0] < 90) & (rgb[:, :, 1] < 90)).sum())
        return orange, blue

    def test_signature_widget_ap_preserved_instead_of_orange_sign_flag(self):
        cases = [
            ("unsigned direct /AP /N", dict(with_v=False)),
            ("unsigned nested FRM/n2 /AP /N", dict(with_v=False, nested_form=True)),
            ("unsigned split parent /FT /Sig", dict(with_v=False, split_parent=True)),
            ("unsigned subdict /N without /AS (indirect /AP)", dict(with_v=False, subdict_no_as=True, indirect_ap=True)),
            ("signed subdict /N without /AS", dict(with_v=True, subdict_no_as=True)),
            ("signed direct /AP /N", dict(with_v=True)),
        ]
        for label, kw in cases:
            with self.subTest(label):
                pdf_bytes = self._make_sig_widget_pdf(**kw)
                res = inspector.render_pdf_pages_for_magnifier(
                    pdf_bytes, filename=f"{label}.pdf", content_type="application/pdf", dpi=150
                )
                self.assertTrue(res["ok"])
                orange, blue = self._count_orange_and_blue(self._decode_rendered_rgb(res))
                self.assertEqual(orange, 0, f"{label}: must NOT draw MuPDF orange SIGN flag")
                self.assertGreater(blue, 20000, f"{label}: must render /AP /N appearance covering '#'")

    def test_unsigned_signature_widget_without_ap_or_empty_ap_stays_untouched(self):
        for label, kw in [
            ("no /AP", dict(with_v=False, no_ap=True)),
            ("empty /AP /N stream", dict(with_v=False, empty_ap=True)),
        ]:
            with self.subTest(label):
                pdf_bytes = self._make_sig_widget_pdf(**kw)
                res = inspector.render_pdf_pages_for_magnifier(
                    pdf_bytes, filename=f"{label}.pdf", content_type="application/pdf", dpi=150
                )
                self.assertTrue(res["ok"])
                orange, blue = self._count_orange_and_blue(self._decode_rendered_rgb(res))
                self.assertGreater(orange, 1000, f"{label}: truly unsigned widget without AP content stays untouched")
                self.assertEqual(blue, 0)

    def test_pdf_ocr_render_also_preserves_signature_widget_ap(self):
        pdf_bytes = self._make_sig_widget_pdf(with_v=False, nested_form=True)
        _, pages_info = inspector._render_pdf_pages(
            pdf_bytes, max_pages=2, base_dpi=150, doc_type="transkrip", check_quality=False
        )
        rgb = cv2.cvtColor(pages_info[0]["bgr"], cv2.COLOR_BGR2RGB)
        orange, blue = self._count_orange_and_blue(rgb)
        self.assertEqual(orange, 0)
        self.assertGreater(blue, 20000)


if __name__ == "__main__":
    unittest.main()
