import unittest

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


if __name__ == "__main__":
    unittest.main()
