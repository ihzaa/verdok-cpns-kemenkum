import json
import os
import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

import auto_config
import main


class TestAutoConfig(unittest.TestCase):
    def setUp(self):
        self._tmpdir = tempfile.TemporaryDirectory()
        self._cfg_path = Path(self._tmpdir.name) / "auto_start_url.json"
        self._prev_env = os.environ.get("VERDOK_AUTO_CONFIG_PATH")
        os.environ["VERDOK_AUTO_CONFIG_PATH"] = str(self._cfg_path)
        self.client = TestClient(main.app)

    def tearDown(self):
        if self._prev_env is None:
            os.environ.pop("VERDOK_AUTO_CONFIG_PATH", None)
        else:
            os.environ["VERDOK_AUTO_CONFIG_PATH"] = self._prev_env
        self._tmpdir.cleanup()

    def test_load_default_when_missing(self):
        resp = self.client.get("/config/auto-start-url")
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertTrue(data["ok"])
        self.assertEqual(data["start_url"], auto_config.DEFAULT_START_URL)
        self.assertEqual(data["rekrutmen_id"], auto_config.DEFAULT_REKRUTMEN_ID)
        self.assertFalse(data["exists"])

    def test_save_and_reload_full_url_persists_json(self):
        url = "https://verifikasi-sscasn.bkn.go.id/portal/verification/Verifikator/11111111-2222-3333-4444-555555555555/"
        resp = self.client.post("/config/auto-start-url", json={"start_url": url})
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        expected = "https://verifikasi-sscasn.bkn.go.id/portal/verification/Verifikator/11111111-2222-3333-4444-555555555555"
        self.assertEqual(data["start_url"], expected)
        self.assertEqual(data["rekrutmen_id"], "11111111-2222-3333-4444-555555555555")
        self.assertTrue(self._cfg_path.exists())

        on_disk = json.loads(self._cfg_path.read_text(encoding="utf-8"))
        self.assertEqual(on_disk["start_url"], expected)
        self.assertEqual(on_disk["rekrutmen_id"], "11111111-2222-3333-4444-555555555555")
        self.assertTrue(on_disk["updated_at"])

        get_resp = self.client.get("/config/auto-start-url")
        self.assertEqual(get_resp.status_code, 200)
        self.assertEqual(get_resp.json()["start_url"], expected)
        self.assertTrue(get_resp.json()["exists"])

    def test_bare_uuid_expands_to_verifikator_url(self):
        uid = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
        resp = self.client.post("/config/auto-start-url", json={"start_url": uid})
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertEqual(
            data["start_url"],
            f"https://verifikasi-sscasn.bkn.go.id/portal/verification/Verifikator/{uid}",
        )
        self.assertEqual(data["rekrutmen_id"], uid)

    def test_detail_url_is_normalized_to_list_url(self):
        detail_url = (
            "https://verifikasi-sscasn.bkn.go.id/portal/verification/Verifikator/"
            "2ebb3c23-e7db-11f1-961f-005056b4b9fa/detail?foo=1"
        )
        resp = self.client.post("/config/auto-start-url", json={"start_url": detail_url})
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(
            resp.json()["start_url"],
            "https://verifikasi-sscasn.bkn.go.id/portal/verification/Verifikator/2ebb3c23-e7db-11f1-961f-005056b4b9fa",
        )

    def test_scheme_less_bkn_host_is_normalized(self):
        raw = "verifikasi-sscasn.bkn.go.id/portal/verification/Verifikator/2ebb3c23-e7db-11f1-961f-005056b4b9fa"
        resp = self.client.post("/config/auto-start-url", json={"start_url": raw})
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(
            resp.json()["start_url"],
            "https://verifikasi-sscasn.bkn.go.id/portal/verification/Verifikator/2ebb3c23-e7db-11f1-961f-005056b4b9fa",
        )

    def test_empty_url_clears_config(self):
        resp = self.client.post("/config/auto-start-url", json={"start_url": "   "})
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertEqual(data["start_url"], "")
        self.assertEqual(data["rekrutmen_id"], "")
        on_disk = json.loads(self._cfg_path.read_text(encoding="utf-8"))
        self.assertEqual(on_disk["start_url"], "")

    def test_rejects_non_bkn_host(self):
        resp = self.client.post(
            "/config/auto-start-url",
            json={"start_url": "https://example.com/portal/verification/Verifikator/abc"},
        )
        self.assertEqual(resp.status_code, 400)
        self.assertIn("bkn.go.id", resp.json()["detail"])

    def test_repo_default_json_file_exists_and_valid(self):
        default_file = auto_config.DEFAULT_CONFIG_PATH
        self.assertTrue(default_file.exists())
        parsed = json.loads(default_file.read_text(encoding="utf-8"))
        self.assertEqual(parsed["start_url"], auto_config.DEFAULT_START_URL)
        self.assertEqual(parsed["rekrutmen_id"], auto_config.DEFAULT_REKRUTMEN_ID)


if __name__ == "__main__":
    unittest.main()
