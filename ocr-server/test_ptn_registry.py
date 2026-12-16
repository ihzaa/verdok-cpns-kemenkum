import unittest

from ptn_registry import classify_pt_status, is_official_state_kode_pt, normalize_pt_name


class TestPtnRegistry(unittest.TestCase):
    def test_major_ptn_classified_as_ptn(self):
        ptns = [
            "Universitas Indonesia",
            "Universitas Indonesia, Depok",
            "Universitas Gadjah Mada",
            "Universitas Gadjah Mada, Yogyakarta",
            "Institut Teknologi Bandung",
            "Institut Teknologi Sepuluh Nopember",
            "Institut Pertanian Bogor",
            "IPB University",
            "Universitas Brawijaya",
            "Universitas Diponegoro",
            "Universitas Airlangga",
            "Universitas Padjadjaran",
            "Universitas Hasanuddin",
            "Universitas Sumatera Utara",
            "Universitas Negeri Jakarta",
            "Universitas Negeri Surabaya",
            "Universitas Negeri Manado",
            "Universitas Negeri Malang",
            "Universitas Terbuka",
            "Universitas Tanjungpura",
            "Universitas Tanjung Pura",
            "Universitas Trunojoyo Madura",
            "Universitas Trunodjoyo Madura",
            "Universitas Papua",
            "Universitas Singaperbangsa Karawang",
            "Universitas Pembangunan Nasional Veteran Jakarta",
            'Universitas Pembangunan Nasional "Veteran" Jawa Timur',
            "UPN Veteran Yogyakarta",
            "Universitas Halu Oleo",
            "Universitas Haluoleo",
            "Universitas Palangka Raya",
            "Universitas Palangkaraya",
            "Universitas Cenderawasih",
            "Universitas Cendrawasih",
            "Politeknik Negeri Bandung",
            "Politeknik Negeri Jakarta",
            "Institut Teknologi Sumatera",
            "Institut Teknologi Kalimantan",
            "Institut Seni Indonesia Yogyakarta",
        ]
        for pt in ptns:
            res = classify_pt_status(ref_pt=pt)
            self.assertEqual(res["status"], "ptn", f"Expected PTN for {pt!r}, got {res}")

    def test_ptkin_ptkn_ptkl_classified_as_ptn(self):
        state_colleges = [
            ("UIN Syarif Hidayatullah Jakarta", "PTKIN"),
            ("Universitas Islam Negeri Sunan Kalijaga Yogyakarta", "PTKIN"),
            ("UIN Sunan Ampel Surabaya", "PTKIN"),
            ("UIN Prof. K.H. Saifuddin Zuhri Purwokerto", "PTKIN"),
            ("IAIN Kendari", "PTKIN"),
            ("Institut Agama Islam Negeri Metro", "PTKIN"),
            ("STAIN Bengkalis", "PTKIN"),
            ("Institut Agama Kristen Negeri Tarutung", "PTKN"),
            ("Universitas Hindu Negeri I Gusti Bagus Sugriwa Denpasar", "PTKN"),
            ("Sekolah Tinggi Agama Buddha Negeri Sriwijaya", "PTKN"),
            ("Institut Pemerintahan Dalam Negeri", "PTKL"),
            ("IPDN", "PTKL"),
            ("Politeknik Keuangan Negara STAN", "PTKL"),
            ("Politeknik Statistika STIS", "PTKL"),
            ("Politeknik Kesehatan Kemenkes Bandung", "PTKL"),
            ("Poltekkes Kemenkes Jakarta I", "PTKL"),
            ("Politeknik Imigrasi", "PTKL"),
            ("Politeknik Ilmu Pemasyarakatan", "PTKL"),
            ("Politeknik STIA LAN Jakarta", "PTKL"),
            ("Universitas Pertahanan", "PTKL"),
        ]
        for pt, expected_cat in state_colleges:
            res = classify_pt_status(ref_pt=pt)
            self.assertEqual(res["status"], "ptn", f"Expected PTN for {pt!r}, got {res}")
            self.assertEqual(res["category"], expected_cat, f"Expected {expected_cat} for {pt!r}, got {res}")

    def test_private_universities_and_lookalikes_never_classified_as_ptn(self):
        pts_list = [
            "Universitas Trisakti",
            "Universitas Indonesia Maju",
            "Universitas Indonesia Timur",
            "Universitas Indonesia Membangun",
            "Universitas Islam Indonesia",
            "Universitas Kristen Indonesia",
            "Universitas Katolik Indonesia Atma Jaya",
            "Universitas Surabaya",
            "Universitas Islam Riau",
            "Universitas Islam Bandung",
            "Universitas Islam Malang",
            "Universitas Islam Nusantara",
            "Universitas Muhammadiyah Yogyakarta",
            "Universitas Muhammadiyah Surakarta",
            "Universitas Muhammadiyah Malang",
            "Universitas Bina Nusantara",
            "Universitas Gunadarma",
            "Universitas Telkom",
            "Universitas Tarumanagara",
            "Universitas Pelita Harapan",
            "Universitas Mercu Buana",
            "Universitas Pancasila",
            "Universitas Pamulang",
            "Universitas Pasundan",
            "Universitas Ahmad Dahlan",
            "Universitas Dian Nuswantoro",
            "Universitas 17 Agustus 1945 Surabaya",
            "Universitas Merdeka Malang",
            "Universitas Bhayangkara Jakarta Raya",
            "Universitas Nasional",
            "Universitas Pakuan",
            "Universitas Bung Hatta",
            "Universitas Lancang Kuning",
            "Universitas Batam",
            "Universitas Warmadewa",
            "Sekolah Tinggi Ilmu Hukum Swadaya",
            "Sekolah Tinggi Ilmu Ekonomi YKPN",
            "STMIK Amikom Yogyakarta",
            "Institut Teknologi Nasional Bandung",
            "Institut Teknologi Telkom Purwokerto",
            "Politeknik Pos Indonesia",
            "Sekolah Tinggi Agama Hindu Dharma Nusantara Jakarta",
        ]
        for pt in pts_list:
            res = classify_pt_status(ref_pt=pt)
            self.assertEqual(res["status"], "pts", f"Lookalike PTS wrongly matched as PTN: {pt!r} -> {res}")

    def test_ocr_text_fallback_when_ref_pt_empty(self):
        tr_ptn = "KEMENTERIAN PENDIDIKAN\nUNIVERSITAS BRAWIJAYA\nTRANSKRIP AKADEMIK\nNama: Budi"
        res1 = classify_pt_status(ref_pt="", doc_text=tr_ptn)
        self.assertEqual(res1["status"], "ptn")
        self.assertEqual(res1["source"], "ocr_text")

        tr_pts = "YAYASAN PENDIDIKAN\nUNIVERSITAS TRISAKTI\nTRANSKRIP AKADEMIK\nNama: Budi"
        res2 = classify_pt_status(ref_pt="", doc_text=tr_pts)
        self.assertEqual(res2["status"], "pts")
        self.assertEqual(res2["source"], "ocr_text")

        res3 = classify_pt_status(ref_pt="", doc_text="TRANSKRIP NILAI\nNama: Budi\nIPK: 3.50")
        self.assertEqual(res3["status"], "unknown")

    def test_kode_pt_state_prefix_helper(self):
        self.assertTrue(is_official_state_kode_pt("001002", "Universitas Indonesia"))
        self.assertTrue(is_official_state_kode_pt("201001", "Universitas Islam Negeri Syarif Hidayatullah"))
        self.assertFalse(is_official_state_kode_pt("031016", "Universitas Trisakti"))
        self.assertFalse(is_official_state_kode_pt("171001", "Universitas Islam Riau"))
        self.assertFalse(is_official_state_kode_pt("213001", "STAI Swasta"))
        self.assertFalse(is_official_state_kode_pt("243003", "Sekolah Tinggi Agama Hindu Dharma Nusantara Jakarta"))


if __name__ == "__main__":
    unittest.main()
