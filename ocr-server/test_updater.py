import io
import json
import os
import subprocess
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest import mock

from fastapi.testclient import TestClient

import main
import updater


def _make_zip(entries: dict[str, bytes], prefix: str = "verdok-cpns-kemenkum-standard/") -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for rel, content in entries.items():
            info = zipfile.ZipInfo(f"{prefix}{rel}")
            if rel.endswith(".sh"):
                info.external_attr = 0o100755 << 16
            zf.writestr(info, content)
    return buf.getvalue()


def _git(cwd: Path, *args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["git", "-C", str(cwd), *args],
        check=True,
        capture_output=True,
        text=True,
    )


class TestUpdater(unittest.TestCase):
    def setUp(self):
        self._tmpdir = tempfile.TemporaryDirectory()
        self.root = Path(self._tmpdir.name)
        self._prev_env = {
            k: os.environ.get(k)
            for k in (
                "VERDOK_UPDATE_REPO_ROOT",
                "VERDOK_UPDATE_REPO_URL",
                "VERDOK_UPDATE_BRANCH",
                "VERDOK_UPDATE_ZIP_URL",
                "VERDOK_UPDATE_API_URL",
            )
        }
        os.environ["VERDOK_UPDATE_BRANCH"] = "standard"

    def tearDown(self):
        for k, v in self._prev_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        self._tmpdir.cleanup()

    def _init_git_remote_and_clone(self) -> tuple[Path, Path, Path]:
        bare = self.root / "remote.git"
        work = self.root / "work"
        clone = self.root / "clone"
        bare.mkdir()
        work.mkdir()
        _git(bare, "init", "--bare", "-b", "standard")
        _git(work, "init", "-b", "standard")
        _git(work, "config", "user.email", "test@example.com")
        _git(work, "config", "user.name", "Tester")

        (work / "extension").mkdir()
        (work / "data").mkdir()
        (work / "ocr-server").mkdir()
        (work / "extension" / "app.js").write_text("v1\n", encoding="utf-8")
        (work / "data" / "auto_start_url.json").write_text('{"start_url":"https://a.bkn.go.id"}\n', encoding="utf-8")
        (work / "ocr-server" / "main.py").write_text("print('v1')\n", encoding="utf-8")
        _git(work, "add", ".")
        _git(work, "commit", "-m", "initial v1")
        _git(work, "remote", "add", "origin", str(bare))
        _git(work, "push", "-u", "origin", "standard")

        subprocess.run(
            ["git", "clone", "-b", "standard", str(bare), str(clone)],
            check=True,
            capture_output=True,
            text=True,
        )
        _git(clone, "config", "user.email", "user@example.com")
        _git(clone, "config", "user.name", "User")
        return bare, work, clone

    def test_git_check_and_apply_preserves_user_config(self):
        bare, work, clone = self._init_git_remote_and_clone()
        os.environ["VERDOK_UPDATE_REPO_ROOT"] = str(clone)
        os.environ["VERDOK_UPDATE_REPO_URL"] = str(bare)

        # Initially up-to-date
        st0 = updater.check_update()
        self.assertTrue(st0["ok"])
        self.assertEqual(st0["mode"], "git")
        self.assertFalse(st0["update_available"])

        # User customizes data/auto_start_url.json locally
        custom_cfg = '{"start_url":"https://verifikasi-sscasn.bkn.go.id/custom"}\n'
        (clone / "data" / "auto_start_url.json").write_text(custom_cfg, encoding="utf-8")

        # Maintainer pushes v2 (touching extension + auto_start_url.json default)
        (work / "extension" / "app.js").write_text("v2\n", encoding="utf-8")
        (work / "data" / "auto_start_url.json").write_text('{"start_url":"https://new-default.bkn.go.id"}\n', encoding="utf-8")
        _git(work, "add", ".")
        _git(work, "commit", "-m", "feat: update app to v2")
        _git(work, "push", "origin", "standard")

        st1 = updater.check_update()
        self.assertTrue(st1["ok"])
        self.assertTrue(st1["update_available"])
        self.assertEqual(st1["behind_count"], 1)
        self.assertEqual(st1["dirty_files"], [])

        res = updater.apply_update()
        self.assertTrue(res["ok"])
        self.assertTrue(res["updated"])
        self.assertTrue(res["extension_changed"])
        self.assertFalse(res["server_changed"])
        self.assertIn("data/auto_start_url.json", res["preserved_files"])
        self.assertEqual((clone / "extension" / "app.js").read_text(encoding="utf-8"), "v2\n")
        self.assertEqual((clone / "data" / "auto_start_url.json").read_text(encoding="utf-8"), custom_cfg)

    def test_git_apply_refuses_dirty_code_files(self):
        bare, work, clone = self._init_git_remote_and_clone()
        os.environ["VERDOK_UPDATE_REPO_ROOT"] = str(clone)
        os.environ["VERDOK_UPDATE_REPO_URL"] = str(bare)

        (clone / "extension" / "app.js").write_text("local edit\n", encoding="utf-8")
        (work / "extension" / "app.js").write_text("remote v2\n", encoding="utf-8")
        _git(work, "add", ".")
        _git(work, "commit", "-m", "v2")
        _git(work, "push", "origin", "standard")

        res = updater.apply_update()
        self.assertFalse(res["ok"])
        self.assertIn("extension/app.js", res.get("dirty_files", []))
        self.assertEqual((clone / "extension" / "app.js").read_text(encoding="utf-8"), "local edit\n")

    def test_zip_check_and_apply_preserves_user_data_and_blocks_traversal(self):
        zip_dir = self.root / "zip_install"
        (zip_dir / "data").mkdir(parents=True)
        (zip_dir / "logs").mkdir(parents=True)
        (zip_dir / "ocr-server" / ".venv" / "bin").mkdir(parents=True)

        user_cfg = '{"start_url":"https://user-custom.bkn.go.id"}\n'
        (zip_dir / "data" / "auto_start_url.json").write_text(user_cfg, encoding="utf-8")
        (zip_dir / "data" / "pelamar_index.json").write_text('{"pii":true}\n', encoding="utf-8")
        (zip_dir / "data" / "rekap.xlsx").write_bytes(b"EXCEL")
        (zip_dir / "logs" / "audit.jsonl").write_text("{}\n", encoding="utf-8")
        (zip_dir / "ocr-server" / ".venv" / "bin" / "python").write_text("keep-me\n", encoding="utf-8")

        os.environ["VERDOK_UPDATE_REPO_ROOT"] = str(zip_dir)

        fake_commit = {
            "sha": "1111111222222233333333444444445555555566",
            "short_sha": "1111111",
            "message": "feat: zip v2",
            "date": "2026-12-21T00:00:00Z",
        }
        archive = _make_zip(
            {
                "extension/sidepanel.js": b"// v2\n",
                "ocr-server/main.py": b"# v2\n",
                "start.sh": b"#!/usr/bin/env bash\necho ok\n",
                "data/auto_start_url.json": b'{"start_url":"https://overwrite.bkn.go.id"}\n',
                "data/pelamar_index.json": b'{"pii":false}\n',
                "data/rekap.xlsx": b"NOPE",
                "logs/audit.jsonl": b"NOPE",
                "ocr-server/.venv/bin/python": b"NOPE",
                "../escape.txt": b"EVIL",
            }
        )

        with mock.patch.object(updater, "_fetch_github_branch_commit", return_value=fake_commit), \
             mock.patch.object(updater, "_http_get_bytes", return_value=archive):
            st = updater.check_update()
            self.assertTrue(st["ok"])
            self.assertEqual(st["mode"], "zip")
            self.assertTrue(st["update_available"])

            res = updater.apply_update()
            self.assertTrue(res["ok"])
            self.assertTrue(res["updated"])
            self.assertTrue(res["extension_changed"])
            self.assertTrue(res["server_changed"])
            self.assertFalse(res["deps_changed"])
            self.assertEqual(res["after_commit"], "1111111")

            # Updated files written cleanly
            self.assertEqual((zip_dir / "extension" / "sidepanel.js").read_text(encoding="utf-8"), "// v2\n")
            self.assertEqual((zip_dir / "ocr-server" / "main.py").read_text(encoding="utf-8"), "# v2\n")
            if os.name != "nt":
                mode = (zip_dir / "start.sh").stat().st_mode
                self.assertTrue(mode & 0o100)

            # Preserved files untouched
            self.assertEqual((zip_dir / "data" / "auto_start_url.json").read_text(encoding="utf-8"), user_cfg)
            self.assertEqual((zip_dir / "data" / "pelamar_index.json").read_text(encoding="utf-8"), '{"pii":true}\n')
            self.assertEqual((zip_dir / "data" / "rekap.xlsx").read_bytes(), b"EXCEL")
            self.assertEqual((zip_dir / "logs" / "audit.jsonl").read_text(encoding="utf-8"), "{}\n")
            self.assertEqual((zip_dir / "ocr-server" / ".venv" / "bin" / "python").read_text(encoding="utf-8"), "keep-me\n")
            # Path traversal blocked
            self.assertFalse((self.root / "escape.txt").exists())

            # Second check reports already up-to-date
            st2 = updater.check_update()
            self.assertTrue(st2["ok"])
            self.assertFalse(st2["update_available"])
            self.assertEqual(st2["local_commit"], "1111111")

    def test_fastapi_update_endpoints(self):
        client = TestClient(main.app)
        with mock.patch.object(updater, "check_update", return_value={"ok": True, "mode": "git", "update_available": False, "message": "ok"}):
            r = client.get("/update/status")
            self.assertEqual(r.status_code, 200)
            self.assertTrue(r.json()["ok"])

            r_ext_status = client.get("/update/status?force=1", headers={"Origin": "chrome-extension://abcdefghijklmnop"})
            self.assertEqual(r_ext_status.status_code, 200)

            r_evil_status = client.get("/update/status", headers={"Origin": "https://evil.example"})
            self.assertEqual(r_evil_status.status_code, 403)

        with mock.patch.object(updater, "apply_update", return_value={"ok": True, "mode": "git", "updated": True, "message": "done"}):
            # No Origin (CLI/local tools) allowed
            r = client.post("/update/apply")
            self.assertEqual(r.status_code, 200)
            self.assertTrue(r.json()["updated"])

            # Chrome Extension Origin allowed
            r_ext = client.post("/update/apply", headers={"Origin": "chrome-extension://abcdefghijklmnop"})
            self.assertEqual(r_ext.status_code, 200)
            self.assertTrue(r_ext.json()["updated"])

            # Random web Origin blocked
            r_web = client.post("/update/apply", headers={"Origin": "https://evil.example"})
            self.assertEqual(r_web.status_code, 403)

        with mock.patch.object(
            updater,
            "get_version_info",
            return_value={"mode": "git", "branch": "standard", "commit": "abcdef1234567", "short_commit": "abcdef1"},
        ):
            rh = client.get("/health")
            self.assertEqual(rh.status_code, 200)
            self.assertEqual(rh.json().get("commit"), "abcdef1")
            self.assertEqual(rh.json().get("version_mode"), "git")

    def test_git_staged_user_config_and_diverged_branch(self):
        bare, work, clone = self._init_git_remote_and_clone()
        os.environ["VERDOK_UPDATE_REPO_ROOT"] = str(clone)
        os.environ["VERDOK_UPDATE_REPO_URL"] = str(bare)

        # Stage custom data/auto_start_url.json locally
        custom_cfg = '{"start_url":"https://verifikasi-sscasn.bkn.go.id/staged"}\n'
        (clone / "data" / "auto_start_url.json").write_text(custom_cfg, encoding="utf-8")
        _git(clone, "add", "data/auto_start_url.json")

        # Remote advances
        (work / "extension" / "app.js").write_text("v2\n", encoding="utf-8")
        (work / "data" / "auto_start_url.json").write_text('{"start_url":"https://remote.bkn.go.id"}\n', encoding="utf-8")
        _git(work, "add", ".")
        _git(work, "commit", "-m", "v2")
        _git(work, "push", "origin", "standard")

        st = updater.check_update()
        self.assertTrue(st["ok"])
        self.assertTrue(st["update_available"])
        self.assertTrue(st["can_apply"])
        self.assertFalse(st["diverged"])

        res = updater.apply_update()
        self.assertTrue(res["ok"])
        self.assertTrue(res["updated"])
        self.assertEqual((clone / "data" / "auto_start_url.json").read_text(encoding="utf-8"), custom_cfg)
        self.assertIn("->", res["message"])
        self.assertNotIn("→", res["message"])

        # Now create a diverged history (1 local commit, 1 remote commit)
        (clone / "extension" / "local.js").write_text("local\n", encoding="utf-8")
        _git(clone, "add", "extension/local.js")
        _git(clone, "commit", "-m", "local diverge")
        (work / "extension" / "remote.js").write_text("remote\n", encoding="utf-8")
        _git(work, "add", "extension/remote.js")
        _git(work, "commit", "-m", "remote diverge")
        _git(work, "push", "origin", "standard")

        st_div = updater.check_update()
        self.assertTrue(st_div["ok"])
        self.assertTrue(st_div["diverged"])
        self.assertFalse(st_div["can_apply"])

    def test_git_defer_dep_sync_creates_flag_file(self):
        bare, work, clone = self._init_git_remote_and_clone()
        os.environ["VERDOK_UPDATE_REPO_ROOT"] = str(clone)
        os.environ["VERDOK_UPDATE_REPO_URL"] = str(bare)

        (work / "ocr-server" / "pyproject.toml").write_text("[project]\nname='test'\n", encoding="utf-8")
        _git(work, "add", "ocr-server/pyproject.toml")
        _git(work, "commit", "-m", "deps change")
        _git(work, "push", "origin", "standard")

        with mock.patch.object(updater, "_sync_python_deps") as mock_sync:
            res = updater.apply_update(defer_dep_sync=True)

        mock_sync.assert_not_called()
        self.assertTrue(res["ok"])
        self.assertTrue(res["deps_changed"])
        self.assertTrue(res["deps_sync_deferred"])
        self.assertFalse(res["deps_synced"])
        self.assertTrue(updater.get_deps_flag_file(clone).is_file())

    def test_zip_deletes_stale_files_and_handles_zero_diff_baseline(self):
        zip_dir = self.root / "zip_stale"
        zip_dir.mkdir()
        os.environ["VERDOK_UPDATE_REPO_ROOT"] = str(zip_dir)

        c1 = {
            "sha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "short_sha": "aaaaaaa",
            "message": "v1",
            "date": "2026-12-21T00:00:00Z",
        }
        z1 = _make_zip(
            {
                "extension/keep.js": b"keep\n",
                "extension/old.js": b"old\n",
                "data/auto_start_url.json": b'{"start_url":"https://a.bkn.go.id"}\n',
            }
        )
        with mock.patch.object(updater, "_fetch_github_branch_commit", return_value=c1), \
             mock.patch.object(updater, "_http_get_bytes", return_value=z1):
            r1 = updater.apply_update()
            self.assertTrue(r1["ok"])
            self.assertTrue(r1["updated"])
            self.assertTrue((zip_dir / "extension" / "old.js").is_file())

        # v2 removes extension/old.js
        c2 = {
            "sha": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
            "short_sha": "bbbbbbb",
            "message": "v2 remove old",
            "date": "2026-12-21T01:00:00Z",
        }
        z2 = _make_zip(
            {
                "extension/keep.js": b"keep\n",
                "data/auto_start_url.json": b'{"start_url":"https://default.bkn.go.id"}\n',
            }
        )
        # User modified data/auto_start_url.json locally; must stay preserved
        (zip_dir / "data" / "auto_start_url.json").write_text('{"start_url":"https://mine.bkn.go.id"}\n', encoding="utf-8")
        with mock.patch.object(updater, "_fetch_github_branch_commit", return_value=c2), \
             mock.patch.object(updater, "_http_get_bytes", return_value=z2), \
             mock.patch.object(updater, "_fetch_github_compare_commits", return_value=["bbbbbbb v2 remove old"]):
            r2 = updater.apply_update()
            self.assertTrue(r2["ok"])
            self.assertTrue(r2["updated"])
            self.assertIn("extension/old.js", r2["deleted_files"])
            self.assertFalse((zip_dir / "extension" / "old.js").exists())
            self.assertEqual(
                (zip_dir / "data" / "auto_start_url.json").read_text(encoding="utf-8"),
                '{"start_url":"https://mine.bkn.go.id"}\n',
            )

        # If state file is missing (e.g. old ZIP) but files match remote identically -> updated=False
        updater.get_state_file(zip_dir).unlink()
        with mock.patch.object(updater, "_fetch_github_branch_commit", return_value=c2), \
             mock.patch.object(updater, "_http_get_bytes", return_value=z2):
            r3 = updater.apply_update()
            self.assertTrue(r3["ok"])
            self.assertFalse(r3["updated"])
            self.assertEqual(r3["changed_files_count"], 0)
            self.assertEqual(updater.get_version_info(zip_dir)["short_commit"], "bbbbbbb")

    def test_zip_check_uses_ttl_cache_and_etag_304(self):
        import urllib.error

        zip_dir = self.root / "zip_cache"
        zip_dir.mkdir()
        os.environ["VERDOK_UPDATE_REPO_ROOT"] = str(zip_dir)
        updater._write_zip_state(
            zip_dir,
            {
                "installed_commit": "1111111111111111111111111111111111111111",
                "short_commit": "1111111",
                "branch": "standard",
            },
        )
        payload = json.dumps(
            {
                "sha": "1111111111111111111111111111111111111111",
                "commit": {"message": "same", "committer": {"date": "2026-12-21T00:00:00Z"}},
            }
        ).encode("utf-8")

        call_count = {"n": 0}

        def fake_get(url, timeout, accept="*/*", max_bytes=0, extra_headers=None):
            call_count["n"] += 1
            if call_count["n"] == 1:
                return payload, {"etag": '"abc123"'}
            assert (extra_headers or {}).get("If-None-Match") == '"abc123"'
            raise urllib.error.HTTPError(url, 304, "Not Modified", None, None)

        with mock.patch.object(updater, "_http_get_bytes_with_headers", side_effect=fake_get):
            st1 = updater.check_update(force=False)
            self.assertTrue(st1["ok"])
            self.assertEqual(call_count["n"], 1)

            # Non-forced within TTL uses cache -> still 1 call
            st2 = updater.check_update(force=False)
            self.assertTrue(st2["ok"])
            self.assertEqual(call_count["n"], 1)

            # Forced sends ETag and handles 304 without error
            st3 = updater.check_update(force=True)
            self.assertTrue(st3["ok"])
            self.assertFalse(st3["update_available"])
            self.assertEqual(call_count["n"], 2)

    def test_sync_python_deps_clears_conflicting_env_vars(self):
        captured: dict[str, object] = {}

        def fake_run(cmd, **kwargs):
            captured["cmd"] = cmd
            captured["env"] = kwargs.get("env", {})
            return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

        with mock.patch.dict(
            os.environ,
            {"VIRTUAL_ENV": "/bad/venv", "PYTHONHOME": "/bad/home", "PYTHONPATH": "/bad/path"},
            clear=False,
        ), mock.patch.object(updater.shutil, "which", return_value="/usr/bin/uv"), \
             mock.patch.object(updater.subprocess, "run", side_effect=fake_run):
            ok, err = updater._sync_python_deps(self.root)

        self.assertTrue(ok)
        self.assertEqual(err, "")
        env = captured["env"]
        assert isinstance(env, dict)
        self.assertNotIn("VIRTUAL_ENV", env)
        self.assertNotIn("PYTHONHOME", env)
        self.assertNotIn("PYTHONPATH", env)


if __name__ == "__main__":
    unittest.main()
