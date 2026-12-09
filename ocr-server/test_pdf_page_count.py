import asyncio
import unittest

import cv2
import httpx
import numpy as np
import pymupdf

import inspector
import main


def _make_pdf_bytes(num_pages: int) -> bytes:
    doc = pymupdf.open()
    try:
        for i in range(num_pages):
            page = doc.new_page(width=595, height=842)
            page.insert_text((72, 72), f"Halaman {i + 1} Transkrip Nilai")
        return doc.tobytes()
    finally:
        doc.close()


def _make_png_bytes() -> bytes:
    img = np.full((64, 64, 3), 240, dtype=np.uint8)
    ok, buf = cv2.imencode(".png", img)
    assert ok
    return buf.tobytes()


class TestCountDocumentPages(unittest.TestCase):
    def test_single_and_multi_page_pdfs(self):
        for n in (1, 2, 4):
            res = inspector.count_document_pages(
                _make_pdf_bytes(n), filename=f"tr_{n}.pdf", content_type="application/pdf"
            )
            self.assertTrue(res["ok"])
            self.assertEqual(res["page_count"], n)
            self.assertTrue(res["is_pdf"])

    def test_pdf_detected_by_magic_bytes_even_without_extension(self):
        res = inspector.count_document_pages(
            _make_pdf_bytes(3), filename="blob_upload", content_type="application/octet-stream"
        )
        self.assertTrue(res["ok"])
        self.assertEqual(res["page_count"], 3)
        self.assertTrue(res["is_pdf"])

    def test_image_bytes_return_single_page(self):
        res = inspector.count_document_pages(
            _make_png_bytes(), filename="transkrip.png", content_type="image/png"
        )
        self.assertTrue(res["ok"])
        self.assertEqual(res["page_count"], 1)
        self.assertFalse(res["is_pdf"])

    def test_empty_and_corrupt_bytes_fail_closed(self):
        res_empty = inspector.count_document_pages(b"", filename="empty.pdf", content_type="application/pdf")
        self.assertFalse(res_empty["ok"])
        self.assertEqual(res_empty["page_count"], 0)
        self.assertTrue(res_empty.get("corrupt"))

        res_corrupt = inspector.count_document_pages(
            b"%PDF-1.4\nnot-a-valid-pdf-stream", filename="broken.pdf", content_type="application/pdf"
        )
        self.assertFalse(res_corrupt["ok"])
        self.assertEqual(res_corrupt["page_count"], 0)
        self.assertTrue(res_corrupt.get("corrupt"))

        res_bad_img = inspector.count_document_pages(
            b"not-an-image", filename="broken.png", content_type="image/png"
        )
        self.assertFalse(res_bad_img["ok"])
        self.assertEqual(res_bad_img["page_count"], 0)
        self.assertTrue(res_bad_img.get("corrupt"))

    def test_fastapi_pdf_page_count_endpoint(self):
        async def _call(pdf_bytes: bytes, fname: str, ctype: str):
            transport = httpx.ASGITransport(app=main.app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
                return await client.post(
                    "/pdf-page-count",
                    files={"file": (fname, pdf_bytes, ctype)},
                )

        r1 = asyncio.run(_call(_make_pdf_bytes(1), "one.pdf", "application/pdf"))
        self.assertEqual(r1.status_code, 200)
        self.assertEqual(r1.json(), {"ok": True, "page_count": 1, "is_pdf": True})

        r3 = asyncio.run(_call(_make_pdf_bytes(3), "three.pdf", "application/pdf"))
        self.assertEqual(r3.status_code, 200)
        self.assertEqual(r3.json(), {"ok": True, "page_count": 3, "is_pdf": True})

        r_bad = asyncio.run(_call(b"corrupt", "bad.pdf", "application/pdf"))
        self.assertEqual(r_bad.status_code, 200)
        body = r_bad.json()
        self.assertFalse(body["ok"])
        self.assertEqual(body["page_count"], 0)
        self.assertTrue(body.get("corrupt"))

        # Important #8: unnamed/extensionless image upload must NOT default filename to "document.pdf"
        import io
        from starlette.datastructures import Headers, UploadFile as StarletteUploadFile

        unnamed_upload = StarletteUploadFile(
            file=io.BytesIO(_make_png_bytes()),
            filename="",
            headers=Headers({"content-type": "image/png"}),
        )
        r_unnamed_img = asyncio.run(main.pdf_page_count(unnamed_upload))
        self.assertEqual(r_unnamed_img, {"ok": True, "page_count": 1, "is_pdf": False})

        r_extless_img = asyncio.run(_call(_make_png_bytes(), "blob", "application/octet-stream"))
        self.assertEqual(r_extless_img.status_code, 200)
        self.assertEqual(r_extless_img.json(), {"ok": True, "page_count": 1, "is_pdf": False})


if __name__ == "__main__":
    unittest.main()
