from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

import pymupdf
from fastapi.testclient import TestClient

import audit_log
import inspector
import main as server_main

SCRIPTS_DIR = Path(__file__).resolve().parent.parent / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))
import audit_report  # noqa: E402


def _make_simple_pdf(text: str) -> bytes:
    doc = pymupdf.open()
    page = doc.new_page(width=595, height=842)
    page.insert_text((72, 100), text, fontsize=11)
    data = doc.tobytes()
    doc.close()
    return data


class AuditLogTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self._old_dir = os.environ.get("VERDOK_AUDIT_DIR")
        self._old_flag = os.environ.get("VERDOK_AUDIT_LOG")
        self._old_max = os.environ.get("VERDOK_AUDIT_MAX_BYTES")
        os.environ["VERDOK_AUDIT_DIR"] = self._tmp.name
        os.environ["VERDOK_AUDIT_LOG"] = "1"
        os.environ.pop("VERDOK_AUDIT_MAX_BYTES", None)

    def tearDown(self) -> None:
        if self._old_dir is None:
            os.environ.pop("VERDOK_AUDIT_DIR", None)
        else:
            os.environ["VERDOK_AUDIT_DIR"] = self._old_dir
        if self._old_flag is None:
            os.environ.pop("VERDOK_AUDIT_LOG", None)
        else:
            os.environ["VERDOK_AUDIT_LOG"] = self._old_flag
        if self._old_max is None:
            os.environ.pop("VERDOK_AUDIT_MAX_BYTES", None)
        else:
            os.environ["VERDOK_AUDIT_MAX_BYTES"] = self._old_max
        self._tmp.cleanup()

    def test_sanitize_text_tag_and_ext_meta_strip_pii(self) -> None:
        raw_title = "Nama Tidak Cocok: BUDI SANTOSO vs BUDI S (NIK 3201011234567890)"
        clean = audit_log.sanitize_text_tag(raw_title)
        self.assertNotIn("BUDI", clean)
        self.assertNotIn("3201011234567890", clean)
        self.assertEqual(clean, "Nama Tidak Cocok")

        raw_msg = "Detail NIK 3201011234567890 tidak terbuka (AHMAD)"
        clean_msg = audit_log.sanitize_text_tag(raw_msg)
        self.assertNotIn("3201011234567890", clean_msg)
        self.assertNotIn("AHMAD", clean_msg)
        self.assertIn("<NUM>", clean_msg)

        meta = audit_log.sanitize_ext_meta({
            "nik": "3201011234567890",
            "nama": "BUDI SANTOSO",
            "method": "button",
            "sweep": 2,
            "list_wait_ms": 1234.56,
            "reason": "Terkunci NIK 3201011234567890",
        })
        self.assertNotIn("nik", meta)
        self.assertNotIn("nama", meta)
        self.assertEqual(meta["method"], "button")
        self.assertEqual(meta["sweep"], 2)
        self.assertEqual(meta["list_wait_ms"], 1234.6)
        self.assertNotIn("3201011234567890", meta["reason"])

    def test_log_rotation_and_disable_flag(self) -> None:
        os.environ["VERDOK_AUDIT_MAX_BYTES"] = "4096"
        for i in range(40):
            audit_log.log_page_count(
                ok=True,
                corrupt=False,
                is_pdf=True,
                file_bytes=102400 + i,
                page_count=2,
                elapsed_ms=3.2,
            )
        p = Path(self._tmp.name) / "ocr_audit.jsonl"
        bak = Path(self._tmp.name) / "ocr_audit.1.jsonl"
        self.assertTrue(p.exists())
        self.assertTrue(bak.exists())

        # Disabling via env var stops further writes
        before = p.stat().st_size
        os.environ["VERDOK_AUDIT_LOG"] = "0"
        audit_log.log_page_count(ok=True, corrupt=False, is_pdf=True, file_bytes=1024, page_count=1, elapsed_ms=1.0)
        self.assertEqual(p.stat().st_size, before)

    def test_analyze_and_page_count_write_zero_pii_metrics(self) -> None:
        pdf_text = (
            "TRANSKRIP NILAI AKADEMIK\n"
            "Universitas Indonesia Fakultas Hukum Program Studi Ilmu Hukum\n"
            "Nama : RAHSIA PELAMAR SATU\n"
            "NIK : 3174010101990001\n"
            "Tempat Tanggal Lahir : Jakarta, 01 Januari 1999\n"
            "Indeks Prestasi Kumulatif IPK 3.75 Lulus Tahun 2022\n"
            "Sertifikat Akreditasi BAN-PT Peringkat Unggul berlaku sampai 2027\n"
        )
        pdf_bytes = _make_simple_pdf(pdf_text)
        pc = inspector.count_document_pages(pdf_bytes, filename="RAHSIA_PELAMAR.pdf")
        self.assertTrue(pc["ok"])
        self.assertEqual(pc["page_count"], 1)

        ref = {
            "nik": "3174010101990001",
            "nama": "RAHSIA PELAMAR SATU",
            "tgl_lahir": "1999-01-01",
            "prodi": "S-1 Ilmu Hukum",
            "perguruan_tinggi": "Universitas Indonesia",
        }
        r1 = inspector.analyze_bytes(pdf_bytes, filename="RAHSIA_PELAMAR.pdf", doc_type="transkrip", reference=ref)
        self.assertTrue(r1["ok"])
        self.assertFalse(r1["cached"])

        # Second call hits RAM cache and logs cache_hit=True
        r2 = inspector.analyze_bytes(pdf_bytes, filename="RAHSIA_PELAMAR.pdf", doc_type="transkrip", reference=ref)
        self.assertTrue(r2["cached"])

        log_path = Path(self._tmp.name) / "ocr_audit.jsonl"
        raw_content = log_path.read_text(encoding="utf-8")
        # Strict Zero-PII check across entire log file!
        self.assertNotIn("RAHSIA", raw_content)
        self.assertNotIn("3174010101990001", raw_content)

        rows = audit_report.load_jsonl(log_path)
        events = [r["event"] for r in rows]
        self.assertEqual(events, ["pdf_page_count", "analyze", "analyze"])
        self.assertFalse(rows[1]["cache_hit"])
        self.assertTrue(rows[2]["cache_hit"])
        self.assertIn("render", rows[1]["timings_ms"])
        self.assertIn("total", rows[1]["timings_ms"])
        self.assertGreater(rows[1]["rss_mb"], 0.0)

    def test_precision_recheck_reasons_diagnostic(self) -> None:
        reasons = inspector._get_precision_recheck_reasons(
            detected_type="transkrip",
            had_scanned_pages=True,
            mean_score=0.68,
            min_boxes=12,
            findings=[
                {"severity": "WARN", "title": "IPK Tidak Terbaca di Transkrip", "tms_id": ""},
                {"severity": "WARN", "title": "Halaman Akreditasi PT & Prodi Tidak Terbaca", "tms_id": "3l"},
            ],
            identity={"nik": "", "nama": "", "tgl_lahir": "1999-01-01"},
            cross_check={"has_mismatch": True},
        )
        self.assertIn("low_score", reasons)
        self.assertIn("cross_mismatch", reasons)
        self.assertIn("missing_id:nama", reasons)
        self.assertIn("warn_ipk", reasons)
        self.assertIn("warn_ak_3l", reasons)

    def test_audit_event_endpoint_and_report_generator(self) -> None:
        client = TestClient(server_main.app)
        resp = client.post(
            "/audit/event",
            json={
                "source": "verdok-copilot",
                "event": "detail_ready",
                "mode": "s1",
                "duration_ms": 420.5,
                "meta": {
                    "list_wait_ms": 1850,
                    "click_to_detail_ms": 420.5,
                    "nik": "9999999999999999",
                    "nama": "SHOULD_BE_DROPPED",
                },
            },
        )
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json(), {"ok": True})

        ext_path = Path(self._tmp.name) / "ext_audit.jsonl"
        ext_raw = ext_path.read_text(encoding="utf-8")
        self.assertNotIn("9999999999999999", ext_raw)
        self.assertNotIn("SHOULD_BE_DROPPED", ext_raw)

        # Build synthetic OCR rows to verify audit_report recommendations & formatting
        sample_ocr = [
            {"event": "warmup", "backend": "openvino", "fast_workers": 4, "precision_workers": 2, "warmup_ms": 1500.0, "rss_mb": 1200.0},
            {
                "event": "analyze",
                "doc_type_req": "transkrip",
                "doc_type_det": "transkrip",
                "page_count": 3,
                "ocr_tier": "verified_v5",
                "cache_hit": False,
                "corrupt": False,
                "tier2_pages": [0, 2],
                "tier2_reasons": ["warn_akreditasi_page"],
                "status": "WARN",
                "tms_ids": [],
                "warn_titles": ["Halaman Akreditasi PT & Prodi Tidak Terbaca"],
                "timings_ms": {"render": 80.0, "tier1_ocr": 320.0, "tier2_render": 60.0, "tier2_ocr": 540.0, "rules": 15.0, "highlights": 20.0, "total": 1035.0},
                "rss_mb": 1500.0,
            },
        ]
        ext_rows = audit_report.load_jsonl(ext_path)
        report = audit_report.generate_report(sample_ocr, ext_rows)
        self.assertIn("Laporan Audit Performa & Optimasi", report)
        self.assertIn("warn_akreditasi_page", report)
        self.assertIn("Kandidat Optimasi Otomatis", report)
        self.assertIn("Tier-2 OCR terpanggil", report)

    def test_point3_tier2_pruning_preserves_accuracy_invariants(self) -> None:
        # 1. Crisp Daftar Nilai SLTA with Name parsed and NO birth-date label -> skips Tier-2
        self.assertFalse(
            inspector._needs_precision_recheck(
                detected_type="transkrip_slta",
                had_scanned_pages=True,
                mean_score=0.95,
                min_boxes=60,
                findings=[],
                identity={"nik": "", "nama": "BUDI SANTOSO", "tempat_lahir": "", "tgl_lahir": ""},
                cross_check={"has_mismatch": False},
                full_text="DAFTAR NILAI SEKOLAH MENENGAH ATAS\nNama : BUDI SANTOSO\nNISN : 0012345678\nMatematika 88",
                page_count=1,
            )
        )

        # 2. Daftar Nilai SLTA WITH 'Tanggal Lahir' label present but failed to parse -> MUST STILL escalate Tier-2!
        self.assertTrue(
            inspector._needs_precision_recheck(
                detected_type="transkrip_slta",
                had_scanned_pages=True,
                mean_score=0.95,
                min_boxes=60,
                findings=[],
                identity={"nik": "", "nama": "BUDI SANTOSO", "tempat_lahir": "", "tgl_lahir": ""},
                cross_check={"has_mismatch": False},
                full_text="DAFTAR NILAI SMA\nNama : BUDI SANTOSO\nTempat dan Tanggal Lahir : Bandung, xx",
                page_count=1,
            )
        )

        # 3. Blurry Daftar Nilai SLTA (score < 0.90) -> MUST STILL escalate Tier-2!
        self.assertTrue(
            inspector._needs_precision_recheck(
                detected_type="transkrip_slta",
                had_scanned_pages=True,
                mean_score=0.84,
                min_boxes=60,
                findings=[],
                identity={"nik": "", "nama": "BUDI SANTOSO", "tempat_lahir": "", "tgl_lahir": ""},
                cross_check={"has_mismatch": False},
                full_text="DAFTAR NILAI SMA\nNama : BUDI SANTOSO",
                page_count=1,
            )
        )

        # 4. Crisp 1-page S-1 Transkrip with TMS 4a -> MUST STILL escalate Tier-2 (so small inline "Terakreditasi"/BAN-PT text is never missed!)
        self.assertTrue(
            inspector._needs_precision_recheck(
                detected_type="transkrip",
                had_scanned_pages=True,
                mean_score=0.95,
                min_boxes=120,
                findings=[{"severity": "TMS", "title": "Bukti Akreditasi Tidak Terlampir", "tms_id": "4a"}],
                identity={"nik": "", "nama": "BUDI SANTOSO", "tempat_lahir": "BANDUNG", "tgl_lahir": "1999-10-19"},
                cross_check={"has_mismatch": False},
                full_text="TRANSKRIP AKADEMIK\nNama : BUDI SANTOSO\nIPK : 3.55",
                page_count=1,
            )
        )

        # 5. Multi-page (2p) S-1 Transkrip with TMS 4a -> MUST STILL escalate Tier-2!
        self.assertTrue(
            inspector._needs_precision_recheck(
                detected_type="transkrip",
                had_scanned_pages=True,
                mean_score=0.95,
                min_boxes=120,
                findings=[{"severity": "TMS", "title": "Bukti Akreditasi Tidak Terlampir", "tms_id": "4a"}],
                identity={"nik": "", "nama": "BUDI SANTOSO", "tempat_lahir": "BANDUNG", "tgl_lahir": "1999-10-19"},
                cross_check={"has_mismatch": False},
                full_text="TRANSKRIP AKADEMIK",
                page_count=2,
            )
        )

        # 6. Blurry 1-page S-1 Transkrip with TMS 4a (score < 0.90) -> MUST STILL escalate Tier-2!
        self.assertTrue(
            inspector._needs_precision_recheck(
                detected_type="transkrip",
                had_scanned_pages=True,
                mean_score=0.85,
                min_boxes=120,
                findings=[{"severity": "TMS", "title": "Bukti Akreditasi Tidak Terlampir", "tms_id": "4a"}],
                identity={"nik": "", "nama": "BUDI SANTOSO", "tempat_lahir": "BANDUNG", "tgl_lahir": "1999-10-19"},
                cross_check={"has_mismatch": False},
                full_text="TRANSKRIP AKADEMIK",
                page_count=1,
            )
        )

    def test_point4_worker_pool_and_memory_controls(self) -> None:
        self.assertEqual(inspector._FAST_WORKERS, 2)
        self.assertEqual(inspector._PREC_WORKERS, 1)
        self.assertEqual(inspector._DOC_CACHE_MAX, 32)
        self.assertEqual(inspector._ANNOTATED_CACHE_MAX, 12)
        # Ensure memory trim helper runs cleanly without raising
        inspector._trim_process_memory()


if __name__ == "__main__":
    unittest.main()
