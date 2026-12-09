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


if __name__ == "__main__":
    unittest.main()
