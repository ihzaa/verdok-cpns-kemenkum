"""Unit tests for local RAM-only QR code decoder (/decode-qr) in ocr-server/main.py."""

from __future__ import annotations

import unittest

import cv2
import numpy as np
from fastapi.testclient import TestClient

from main import _decode_qr_bytes, app


def _make_qr_png(payload: str, *, scale: int = 8, invert: bool = False, border: int = 0) -> bytes:
    encoder = cv2.QRCodeEncoder.create()
    mat = encoder.encode(payload)
    if scale > 1:
        mat = cv2.resize(mat, (mat.shape[1] * scale, mat.shape[0] * scale), interpolation=cv2.INTER_NEAREST)
    if border > 0:
        mat = cv2.copyMakeBorder(mat, border, border, border, border, cv2.BORDER_CONSTANT, value=255)
    if invert:
        mat = cv2.bitwise_not(mat)
    ok, buf = cv2.imencode(".png", mat)
    assert ok
    return buf.tobytes()


class DecodeQrTests(unittest.TestCase):
    def test_decode_qr_otpauth_tight_crop(self) -> None:
        uri = "otpauth://totp/SSO%20MyASN:199501012020121001?secret=JBSWY3DPEHPK3PXP&issuer=BKN"
        # Zero quiet-zone border simulates user cropping tightly right up to QR squares
        png = _make_qr_png(uri, scale=8, border=0)
        res = _decode_qr_bytes(png, "qr.png")
        self.assertTrue(res["ok"])
        self.assertEqual(res["text"], uri)
        self.assertTrue(res["is_otpauth"])

    def test_decode_qr_dark_mode_inverted(self) -> None:
        uri = "otpauth://totp/MyASN:testuser?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=MyASN"
        png = _make_qr_png(uri, scale=8, border=16, invert=True)
        res = _decode_qr_bytes(png, "dark_qr.png")
        self.assertTrue(res["ok"])
        self.assertEqual(res["text"], uri)
        self.assertTrue(res["is_otpauth"])

    def test_decode_qr_invalid_image(self) -> None:
        res = _decode_qr_bytes(b"not-an-image", "bad.png")
        self.assertFalse(res["ok"])
        self.assertIn("tidak dapat dibaca", res["error"].lower())

    def test_decode_qr_blank_image(self) -> None:
        blank = np.full((200, 200, 3), 255, dtype=np.uint8)
        ok, buf = cv2.imencode(".png", blank)
        self.assertTrue(ok)
        res = _decode_qr_bytes(buf.tobytes(), "blank.png")
        self.assertFalse(res["ok"])
        self.assertIn("tidak terdeteksi", res["error"].lower())

    def test_decode_qr_endpoint(self) -> None:
        uri = "otpauth://totp/BKN:199001012020011001?secret=JBSWY3DPEHPK3PXP&issuer=BKN"
        png = _make_qr_png(uri, scale=6, border=4)
        client = TestClient(app)
        resp = client.post("/decode-qr", files={"file": ("otp_qr.png", png, "image/png")})
        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertTrue(body["ok"])
        self.assertEqual(body["text"], uri)
        self.assertTrue(body["is_otpauth"])


if __name__ == "__main__":
    unittest.main()
