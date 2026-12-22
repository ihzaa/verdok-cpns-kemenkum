import json
import os
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

import akred_lookup
from akred_lookup import build_portal_links, clear_lookup_cache, lookup_banpt_lam


def _make_mock_fetcher(routes: dict):
    def _fetch(endpoint: str, params: dict[str, str]):
        key = (endpoint, tuple(sorted(params.items())))
        if key in routes:
            val = routes[key]
            if isinstance(val, Exception):
                raise val
            return val
        # Fallback match by endpoint + pt/term
        val = None
        if endpoint == "searchPT.php":
            val = routes.get(("searchPT", params.get("term", "")), [])
        elif endpoint == "riakpt.php":
            val = routes.get(("riakpt", params.get("pt", "")), [])
        elif endpoint == "searchPS.php":
            val = routes.get(("searchPS", params.get("pt", ""), params.get("term", "")), [])
        elif endpoint == "riakps.php":
            val = routes.get(("riakps", params.get("pt", ""), params.get("ps", "")), [])
        else:
            val = []
        if isinstance(val, Exception):
            raise val
        return val

    return _fetch


class TestAkredLookup(unittest.TestCase):
    def setUp(self):
        clear_lookup_cache()

    def test_portal_links_include_relevant_lam_by_prodi(self):
        links_it = build_portal_links("S-1 Teknik Informatika")
        labels_it = [x["label"] for x in links_it]
        self.assertIn("Bianglala BAN-PT", labels_it)
        self.assertIn("LAM INFOKOM", labels_it)
        self.assertIn("LAM Teknik", labels_it)
        self.assertIn("PDDIKTI", labels_it)

        links_econ = build_portal_links("S-1 Akuntansi")
        self.assertIn("LAMEMBA", [x["label"] for x in links_econ])

        links_med = build_portal_links("S-1 Keperawatan")
        self.assertIn("LAM-PTKes", [x["label"] for x in links_med])

        links_edu = build_portal_links("S-1 Pendidikan Matematika")
        self.assertIn("LAMDIK", [x["label"] for x in links_edu])
        self.assertIn("LAMSAMA", [x["label"] for x in links_edu])

    def test_pts_verified_ms_via_prodi_and_pt(self):
        fetcher = _make_mock_fetcher({
            ("searchPT", "Universitas Trisakti"): ["", "031016 - Universitas Trisakti"],
            ("riakpt", "031016 - Universitas Trisakti"): [
                ["Universitas Trisakti", "INSTITUSI", "", "2022-11-01", "A", "2027-11-15", "Ya"],
            ],
            ("searchPS", "031016 - Universitas Trisakti", "Ilmu Hukum"): ["", "74201 - S1 Ilmu Hukum"],
            ("riakps", "031016 - Universitas Trisakti", "74201 - S1 Ilmu Hukum"): [
                ["Universitas Trisakti", "Ilmu Hukum", "S1", "2023-04-26", "A", "2028-05-09", "Ya"],
            ],
        })
        res = lookup_banpt_lam(
            pt_name="Universitas Trisakti",
            prodi_name="S-1 Ilmu Hukum",
            tgl_lulus="2024-08-15",
            http_get_json=fetcher,
        )
        self.assertEqual(res["status"], "verified_ms")
        self.assertIn("PT & Prodi/LAM", res["source"])
        self.assertEqual(res["kode_pt"], "031016")
        self.assertTrue(res["exact_date_verified"])

    def test_pts_verified_ms_via_jeda_akreditasi(self):
        fetcher = _make_mock_fetcher({
            ("searchPT", "Universitas Swasta Jaya"): ["031999 - Universitas Swasta Jaya"],
            ("riakpt", "031999 - Universitas Swasta Jaya"): [],
            ("searchPS", "031999 - Universitas Swasta Jaya", "Hukum"): ["74201 - S1 Ilmu Hukum"],
            ("riakps", "031999 - Universitas Swasta Jaya", "74201 - S1 Ilmu Hukum"): [
                ["Universitas Swasta Jaya", "Ilmu Hukum", "S1", "2018-01-10", "B", "2023-01-10", "Tidak"],
                ["Universitas Swasta Jaya", "Ilmu Hukum", "S1", "2023-06-20", "Baik Sekali", "2028-06-20", "Ya"],
            ],
        })
        res = lookup_banpt_lam(
            pt_name="Universitas Swasta Jaya",
            prodi_name="S-1 Hukum",
            tgl_lulus="2023-03-15",
            http_get_json=fetcher,
        )
        self.assertEqual(res["status"], "verified_ms")
        self.assertEqual(res["prodi_eval"], "jeda")
        self.assertIn("Jeda akreditasi", res["detail"])

    def test_pts_conversion_sk_date_ambiguity_falls_back_to_manual_check_not_tms(self):
        # Bianglala SK date 2024-03-01 expiring 2025-09-13 (likely converted from 2020-09-13)
        fetcher = _make_mock_fetcher({
            ("searchPT", "Universitas Swasta Konversi"): ["031888 - Universitas Swasta Konversi"],
            ("riakpt", "031888 - Universitas Swasta Konversi"): [],
            ("searchPS", "031888 - Universitas Swasta Konversi", "Informatika"): ["55200 - S1 Informatika"],
            ("riakps", "031888 - Universitas Swasta Konversi", "55200 - S1 Informatika"): [
                ["Universitas Swasta Konversi", "Informatika", "S1", "2024-03-01", "B", "2025-09-13", "Ya"],
            ],
        })
        res = lookup_banpt_lam(
            pt_name="Universitas Swasta Konversi",
            prodi_name="S-1 Informatika",
            tgl_lulus="2023-07-01",
            http_get_json=fetcher,
        )
        self.assertEqual(res["status"], "manual_check")
        self.assertEqual(res["prodi_eval"], "conversion_ambiguous")

    def test_pts_after_latest_expiry_falls_back_to_manual_check_for_lam_renewal(self):
        fetcher = _make_mock_fetcher({
            ("searchPT", "Universitas Swasta Lama"): ["031777 - Universitas Swasta Lama"],
            ("riakpt", "031777 - Universitas Swasta Lama"): [],
            ("searchPS", "031777 - Universitas Swasta Lama", "Akuntansi"): ["62201 - S1 Akuntansi"],
            ("riakps", "031777 - Universitas Swasta Lama", "62201 - S1 Akuntansi"): [
                ["Universitas Swasta Lama", "Akuntansi", "S1", "2019-05-01", "B", "2024-05-01", "Tidak"],
            ],
        })
        res = lookup_banpt_lam(
            pt_name="Universitas Swasta Lama",
            prodi_name="S-1 Akuntansi",
            tgl_lulus="2025-08-10",
            http_get_json=fetcher,
        )
        self.assertEqual(res["status"], "manual_check")
        self.assertEqual(res["prodi_eval"], "after_latest_expiry")

    def test_pts_explicit_tidak_terakreditasi_returns_tms(self):
        fetcher = _make_mock_fetcher({
            ("searchPT", "Universitas Swasta Nol"): ["031666 - Universitas Swasta Nol"],
            ("riakpt", "031666 - Universitas Swasta Nol"): [
                ["Universitas Swasta Nol", "INSTITUSI", "", "2020-01-01", "Tidak Terakreditasi", "2025-01-01", "Tidak"],
            ],
            ("searchPS", "031666 - Universitas Swasta Nol", "Manajemen"): ["61201 - S1 Manajemen"],
            ("riakps", "031666 - Universitas Swasta Nol", "61201 - S1 Manajemen"): [
                ["Universitas Swasta Nol", "Manajemen", "S1", "2020-01-01", "TM", "2025-01-01", "Tidak"],
            ],
        })
        res = lookup_banpt_lam(
            pt_name="Universitas Swasta Nol",
            prodi_name="S-1 Manajemen",
            tgl_lulus="2023-06-10",
            http_get_json=fetcher,
        )
        self.assertEqual(res["status"], "unaccredited_tms")

    def test_network_error_falls_back_cleanly_to_error_with_links(self):
        fetcher = _make_mock_fetcher({
            ("searchPT", "Universitas Swasta Offline"): TimeoutError("connect timed out"),
        })
        res = lookup_banpt_lam(
            pt_name="Universitas Swasta Offline",
            prodi_name="S-1 Sistem Informasi",
            tgl_lulus="2024-05-01",
            http_get_json=fetcher,
        )
        self.assertEqual(res["status"], "error")
        self.assertIn("TimeoutError", res["detail"])
        self.assertTrue(any(x["label"] == "LAM INFOKOM" for x in res["links"]))

    def test_lookalike_campus_does_not_cross_match(self):
        fetcher = _make_mock_fetcher({
            ("searchPT", "Universitas Muhammadiyah Yogyakarta"): [
                "061008 - Universitas Muhammadiyah Surakarta",
            ],
        })
        res = lookup_banpt_lam(
            pt_name="Universitas Muhammadiyah Yogyakarta",
            prodi_name="S-1 Hukum",
            tgl_lulus="2024-06-01",
            http_get_json=fetcher,
        )
        self.assertEqual(res["status"], "not_found")

    def test_duplicate_kode_pt_migration_merges_history_same_region(self):
        # Real-world Bianglala pattern: Sekolah Tinggi Teknologi YBS Internasional
        # has old kode_pt 043069 (empty PT, expired prodi) and new kode_pt 043325 (valid PT & prodi).
        fetcher = _make_mock_fetcher({
            ("searchPT", "Sekolah Tinggi Teknologi YBS Internasional"): [
                "",
                "043069 - Sekolah Tinggi Teknologi Ybs Internasional",
                "043325 - Sekolah Tinggi Teknologi Ybs Internasional",
            ],
            ("riakpt", "043069 - Sekolah Tinggi Teknologi Ybs Internasional"): [],
            ("riakpt", "043325 - Sekolah Tinggi Teknologi Ybs Internasional"): [
                ["Sekolah Tinggi Teknologi YBS Internasional", "INSTITUSI", "", "2018-11-13", "C", "2023-11-13", "Tidak"],
                ["Sekolah Tinggi Teknologi YBS Internasional", "INSTITUSI", "", "2023-08-08", "Baik", "2028-08-08", "Ya"],
            ],
            ("searchPS", "043069 - Sekolah Tinggi Teknologi Ybs Internasional", "Teknik Mesin"): [
                "21201 - S1 Teknik Mesin",
            ],
            ("searchPS", "043325 - Sekolah Tinggi Teknologi Ybs Internasional", "Teknik Mesin"): [
                "21201 - S1 Teknik Mesin",
            ],
            ("riakps", "043069 - Sekolah Tinggi Teknologi Ybs Internasional", "21201 - S1 Teknik Mesin"): [
                ["Sekolah Tinggi Teknologi Ybs Internasional", "Teknik Mesin", "S1", "2014-07-11", "C", "2019-07-11", "Tidak"],
            ],
            ("riakps", "043325 - Sekolah Tinggi Teknologi Ybs Internasional", "21201 - S1 Teknik Mesin"): [
                ["Sekolah Tinggi Teknologi Ybs Internasional", "Teknik Mesin", "S1", "2020-02-11", "C", "9999-01-01", "Tidak"],
                ["Sekolah Tinggi Teknologi Ybs Internasional", "Teknik Mesin", "S1", "2020-11-17", "Tidak Terakreditasi", "", "Tidak"],
                ["Sekolah Tinggi Teknologi Ybs Internasional", "Teknik Mesin", "S1", "2022-06-28", "Baik", "2027-06-28", "Tidak"],
            ],
        })
        res = lookup_banpt_lam(
            pt_name="Sekolah Tinggi Teknologi YBS Internasional",
            prodi_name="S-1 Teknik Mesin",
            tgl_lulus="2020-04-15",
            http_get_json=fetcher,
        )
        self.assertEqual(res["status"], "verified_ms")
        self.assertEqual(res["kode_pt"], "043325")
        self.assertEqual(res["pt_eval"], "valid")
        self.assertNotEqual(res["prodi_eval"], "jeda")

    def test_duplicate_kode_pt_different_region_not_merged(self):
        fetcher = _make_mock_fetcher({
            ("searchPT", "Universitas Contoh Nusantara"): [
                "031001 - Universitas Contoh Nusantara",
                "071009 - Universitas Contoh Nusantara",
            ],
            ("riakpt", "071009 - Universitas Contoh Nusantara"): [],
            ("searchPS", "071009 - Universitas Contoh Nusantara", "Hukum"): [],
        })
        res = lookup_banpt_lam(
            pt_name="Universitas Contoh Nusantara",
            prodi_name="S-1 Hukum",
            tgl_lulus="2023-06-01",
            http_get_json=fetcher,
        )
        self.assertEqual(res["status"], "manual_check")
        self.assertEqual(res["kode_pt"], "071009")
        self.assertNotIn("..", res["detail"])

    def test_inactive_sentinel_expiry_9999_not_treated_as_valid_forever(self):
        fetcher = _make_mock_fetcher({
            ("searchPT", "Sekolah Tinggi Uji Sentinel"): ["043999 - Sekolah Tinggi Uji Sentinel"],
            ("riakpt", "043999 - Sekolah Tinggi Uji Sentinel"): [],
            ("searchPS", "043999 - Sekolah Tinggi Uji Sentinel", "Teknik Mesin"): ["21201 - S1 Teknik Mesin"],
            ("riakps", "043999 - Sekolah Tinggi Uji Sentinel", "21201 - S1 Teknik Mesin"): [
                ["Sekolah Tinggi Uji Sentinel", "Teknik Mesin", "S1", "2014-07-11", "C", "2019-07-11", "Tidak"],
                ["Sekolah Tinggi Uji Sentinel", "Teknik Mesin", "S1", "2020-02-11", "C", "9999-01-01", "Tidak"],
                ["Sekolah Tinggi Uji Sentinel", "Teknik Mesin", "S1", "2020-11-17", "Tidak Terakreditasi", "", "Tidak"],
                ["Sekolah Tinggi Uji Sentinel", "Teknik Mesin", "S1", "2022-06-28", "Baik", "2027-06-28", "Tidak"],
            ],
        })
        res = lookup_banpt_lam(
            pt_name="Sekolah Tinggi Uji Sentinel",
            prodi_name="S-1 Teknik Mesin",
            tgl_lulus="2021-06-01",
            http_get_json=fetcher,
        )
        self.assertNotEqual(res["status"], "verified_ms")
        self.assertEqual(res["prodi_eval"], "explicit_tms")

    def test_jeda_full_year_rejected_when_negative_row_in_gap(self):
        fetcher = _make_mock_fetcher({
            ("searchPT", "Sekolah Tinggi Uji Jeda Tahun"): ["043888 - Sekolah Tinggi Uji Jeda Tahun"],
            ("riakpt", "043888 - Sekolah Tinggi Uji Jeda Tahun"): [],
            ("searchPS", "043888 - Sekolah Tinggi Uji Jeda Tahun", "Teknik Mesin"): ["21201 - S1 Teknik Mesin"],
            ("riakps", "043888 - Sekolah Tinggi Uji Jeda Tahun", "21201 - S1 Teknik Mesin"): [
                ["Sekolah Tinggi Uji Jeda Tahun", "Teknik Mesin", "S1", "2014-07-11", "C", "2019-07-11", "Tidak"],
                ["Sekolah Tinggi Uji Jeda Tahun", "Teknik Mesin", "S1", "2020-11-17", "Tidak Terakreditasi", "", "Tidak"],
                ["Sekolah Tinggi Uji Jeda Tahun", "Teknik Mesin", "S1", "2022-06-28", "Baik", "2027-06-28", "Tidak"],
            ],
        })
        res = lookup_banpt_lam(
            pt_name="Sekolah Tinggi Uji Jeda Tahun",
            prodi_name="S-1 Teknik Mesin",
            tahun_lulus="2020",
            http_get_json=fetcher,
        )
        self.assertNotEqual(res["prodi_eval"], "jeda_full_year")
        self.assertNotEqual(res["status"], "verified_ms")

    def test_include_rows_fetches_dates_even_for_state_ptn_ptkin(self):
        fetcher = _make_mock_fetcher({
            ("searchPT", "Universitas Islam Negeri Imam Bonjol Padang"): [
                "201013 - Universitas Islam Negeri Imam Bonjol Padang"
            ],
            ("riakpt", "201013 - Universitas Islam Negeri Imam Bonjol Padang"): [
                ["UIN Imam Bonjol Padang", "Institusi", "PT", "2022-12-06", "Baik", "2027-12-06", "Ya"],
            ],
            ("searchPS", "201013 - Universitas Islam Negeri Imam Bonjol Padang", "Sistem Informasi"): [
                "57201 - S1 Sistem Informasi"
            ],
            ("riakps", "201013 - Universitas Islam Negeri Imam Bonjol Padang", "57201 - S1 Sistem Informasi"): [
                ["UIN Imam Bonjol Padang", "Sistem Informasi", "S1", "2023-05-01", "Baik Sekali", "2028-05-01", "Ya"],
            ],
        })
        res = lookup_banpt_lam(
            pt_name="Universitas Islam Negeri Imam Bonjol Padang",
            prodi_name="S-1 SISTEM INFORMASI",
            tgl_lulus="2026-07-29",
            http_get_json=fetcher,
            include_rows=True,
        )
        self.assertEqual(res["status"], "verified_ms")
        self.assertEqual(len(res["pt_rows"]), 1)
        self.assertEqual(res["pt_rows"][0]["tgl_sk"], "2022-12-06")
        self.assertEqual(res["prodi_rows"][0]["kedaluwarsa"], "2028-05-01")


class TestAkredDiskCache(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.cache_path = Path(self._tmp.name) / "banpt_cache.json"
        self._env_patch = mock.patch.dict(os.environ, {"VERDOK_BANPT_CACHE_PATH": str(self.cache_path)})
        self._env_patch.start()
        clear_lookup_cache(delete_disk=True)

    def tearDown(self):
        clear_lookup_cache(delete_disk=True)
        self._env_patch.stop()
        self._tmp.cleanup()

    def _make_fake_client(self, routes: dict, calls: list):
        class _Resp:
            def __init__(self, payload):
                self.text = json.dumps(payload)

            def raise_for_status(self):
                pass

            def json(self):
                return json.loads(self.text)

        class _FakeClient:
            def __init__(self, *args, **kwargs):
                calls.append(("__init__", ""))

            def get(self, url, params=None, timeout=None):
                endpoint = url.rsplit("/", 1)[-1]
                params = params or {}
                calls.append((endpoint, dict(params)))
                key = (endpoint, tuple(sorted(params.items())))
                if key in routes:
                    val = routes[key]
                    if isinstance(val, Exception):
                        raise val
                    return _Resp(val)
                return _Resp([])

            def close(self):
                pass

        return _FakeClient

    def test_persistent_disk_cache_survives_restart_with_zero_http_and_lazy_client(self):
        calls = []
        routes = {
            ("searchPT.php", (("term", "Universitas Trisakti"),)): ["031016 - Universitas Trisakti"],
            ("riakpt.php", (("pt", "031016 - Universitas Trisakti"),)): [
                ["Universitas Trisakti", "INSTITUSI", "", "2022-11-01", "A", "2027-11-15", "Ya"],
            ],
            ("searchPS.php", (("pt", "031016 - Universitas Trisakti"), ("term", "Ilmu Hukum"))): [
                "74201 - S1 Ilmu Hukum"
            ],
            ("riakps.php", (("ps", "74201 - S1 Ilmu Hukum"), ("pt", "031016 - Universitas Trisakti"))): [
                ["Universitas Trisakti", "Ilmu Hukum", "S1", "2023-04-26", "A", "2028-05-09", "Ya"],
            ],
        }
        fake_client_cls = self._make_fake_client(routes, calls)

        with mock.patch.object(akred_lookup.httpx, "Client", fake_client_cls):
            first = lookup_banpt_lam("Universitas Trisakti", "S-1 Ilmu Hukum", tgl_lulus="2024-08-15")
            self.assertEqual(first["status"], "verified_ms")
            self.assertFalse(first["cached"])
            self.assertTrue(self.cache_path.exists())
            init_count = sum(1 for ep, _ in calls if ep == "__init__")
            self.assertEqual(init_count, 1)

            # Simulate server restart: wipe RAM cache while keeping disk cache file
            clear_lookup_cache(delete_disk=False)
            calls.clear()

            # Case/whitespace difference still hits normalized cache key with 0 HTTP & 0 Client init
            second = lookup_banpt_lam("  UNIVERSITAS   TRISAKTI ", "s-1 ilmu hukum", tgl_lulus="2024-08-15")
            self.assertEqual(second["status"], "verified_ms")
            self.assertTrue(second["cached"])
            self.assertEqual(calls, [])

    def test_empty_response_expires_after_short_ttl_and_errors_are_not_cached(self):
        now = time.time()
        disk_payload = {
            "version": 1,
            "entries": [
                {
                    "endpoint": "searchPT.php",
                    "params": [["term", "kampus kosong lama"]],
                    "ts": now - (akred_lookup._EMPTY_CACHE_TTL_SECONDS + 10),
                    "data": [],
                },
                {
                    "endpoint": "searchPT.php",
                    "params": [["term", "kampus valid lama"]],
                    "ts": now - (akred_lookup._EMPTY_CACHE_TTL_SECONDS + 10),
                    "data": ["031555 - Kampus Valid Lama"],
                },
            ],
        }
        self.cache_path.write_text(json.dumps(disk_payload), encoding="utf-8")
        akred_lookup._ensure_disk_cache_loaded()

        self.assertNotIn(("searchPT.php", (("term", "kampus kosong lama"),)), akred_lookup._JSON_CACHE)
        self.assertIn(("searchPT.php", (("term", "kampus valid lama"),)), akred_lookup._JSON_CACHE)

        calls = []
        fake_client_cls = self._make_fake_client(
            {("searchPT.php", (("term", "Universitas Error"),)): RuntimeError("boom")},
            calls,
        )
        with mock.patch.object(akred_lookup.httpx, "Client", fake_client_cls):
            res = lookup_banpt_lam("Universitas Error", "S-1 Hukum", tgl_lulus="2024-01-01")
            self.assertEqual(res["status"], "error")
            self.assertNotIn(("searchPT.php", (("term", "universitas error"),)), akred_lookup._JSON_CACHE)


if __name__ == "__main__":
    unittest.main()
