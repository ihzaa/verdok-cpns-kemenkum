"""
Self-updater for Verdok CPNS Kemenkum 2026 Co-Pilot (standard).

Supports two install modes automatically using only the Python standard library:
1. Git clone / worktree (.git exists): fetches via public HTTPS and fast-forwards
   without losing local user config (data/auto_start_url.json).
2. ZIP archive install (no .git): downloads the latest branch archive from GitHub
   and extracts updated files safely while preserving user data & .venv/.

Can also be executed directly as a CLI tool (used by update.sh / update.bat).
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import posixpath
import shutil
import stat
import subprocess
import sys
import threading
import urllib.error
import urllib.request
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

DEFAULT_REPO_OWNER = "ihzaa"
DEFAULT_REPO_NAME = "verdok-cpns-kemenkum"
DEFAULT_BRANCH = "standard"
DEFAULT_HTTPS_URL = f"https://github.com/{DEFAULT_REPO_OWNER}/{DEFAULT_REPO_NAME}.git"
DEFAULT_ZIP_URL_TMPL = (
    f"https://github.com/{DEFAULT_REPO_OWNER}/{DEFAULT_REPO_NAME}/archive/refs/heads/{{branch}}.zip"
)
DEFAULT_API_COMMIT_URL_TMPL = (
    f"https://api.github.com/repos/{DEFAULT_REPO_OWNER}/{DEFAULT_REPO_NAME}/commits/{{branch}}"
)
DEFAULT_API_COMPARE_URL_TMPL = (
    f"https://api.github.com/repos/{DEFAULT_REPO_OWNER}/{DEFAULT_REPO_NAME}/compare/{{base}}...{{head}}"
)

MAX_ZIP_BYTES = 150 * 1024 * 1024  # 150 MB safety cap
HTTP_TIMEOUT_STATUS = 12
HTTP_TIMEOUT_DOWNLOAD = 90
GIT_TIMEOUT = 90
DEP_FILES = ("ocr-server/pyproject.toml", "ocr-server/uv.lock")
USER_CONFIG_REL = "data/auto_start_url.json"

_UPDATE_LOCK = threading.Lock()


def get_repo_root() -> Path:
    override = os.environ.get("VERDOK_UPDATE_REPO_ROOT", "").strip()
    if override:
        return Path(override).resolve()
    return Path(__file__).resolve().parent.parent


def get_repo_url() -> str:
    override = os.environ.get("VERDOK_UPDATE_REPO_URL", "").strip()
    return override if override else DEFAULT_HTTPS_URL


def get_default_branch() -> str:
    override = os.environ.get("VERDOK_UPDATE_BRANCH", "").strip()
    return override if override else DEFAULT_BRANCH


def get_state_file(repo_root: Path) -> Path:
    return repo_root / "logs" / "update_state.json"


def _now_iso() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def _is_git_repo(repo_root: Path) -> bool:
    return (repo_root / ".git").exists()


def _should_skip_relpath(rel_posix: str) -> bool:
    """Return True if a relative POSIX path must never be touched by ZIP extraction."""
    norm = posixpath.normpath(rel_posix).lstrip("/")
    if not norm or norm == "." or norm.startswith("..") or "/../" in f"/{norm}/":
        return True
    parts = norm.split("/")
    top = parts[0]
    if top in (".git", "logs"):
        return True
    if norm.startswith("ocr-server/.venv/") or norm == "ocr-server/.venv":
        return True
    if "__pycache__" in parts:
        return True
    name = parts[-1]
    if name in (".DS_Store", "Thumbs.db") or name.endswith((".pyc", ".pyo")):
        return True
    if top == "data":
        if name == "pelamar_index.json" or name.lower().endswith((".xlsx", ".csv")):
            return True
    return False


def _classify_changes(changed_files: list[str]) -> dict[str, bool]:
    ext_changed = any(f.startswith("extension/") for f in changed_files)
    server_changed = any(
        f.startswith("ocr-server/")
        or f in ("data/rules_2026.json", "data/ptn_registry.json")
        for f in changed_files
    )
    deps_changed = any(f in DEP_FILES for f in changed_files)
    return {
        "extension_changed": ext_changed,
        "server_changed": server_changed,
        "deps_changed": deps_changed,
    }


def _file_sha256(path: Path) -> str:
    if not path.is_file():
        return ""
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _git_env() -> dict[str, str]:
    env = os.environ.copy()
    # Never block waiting for interactive username/password prompts
    env["GIT_TERMINAL_PROMPT"] = "0"
    env.setdefault("GIT_SSH_COMMAND", "ssh -o BatchMode=yes -o ConnectTimeout=10")
    return env


def _run_git(repo_root: Path, args: list[str], timeout: int = GIT_TIMEOUT) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["git", "-C", str(repo_root), *args],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        env=_git_env(),
    )


def _get_git_branch(repo_root: Path) -> str:
    override = os.environ.get("VERDOK_UPDATE_BRANCH", "").strip()
    if override:
        return override
    res = _run_git(repo_root, ["rev-parse", "--abbrev-ref", "HEAD"])
    branch = (res.stdout or "").strip()
    if res.returncode == 0 and branch and branch != "HEAD":
        return branch
    return DEFAULT_BRANCH


def _get_fetch_target(repo_root: Path) -> str:
    override_url = os.environ.get("VERDOK_UPDATE_REPO_URL", "").strip()
    if override_url:
        return override_url
    res = _run_git(repo_root, ["remote", "get-url", "origin"])
    origin_url = (res.stdout or "").strip()
    if res.returncode == 0 and origin_url:
        # Prefer HTTPS for public GitHub repos so users without SSH keys succeed cleanly
        if origin_url.startswith(("https://", "http://", "file://")):
            return origin_url
        if "github.com" in origin_url and f"{DEFAULT_REPO_OWNER}/{DEFAULT_REPO_NAME}" in origin_url:
            return DEFAULT_HTTPS_URL
        return origin_url
    return DEFAULT_HTTPS_URL


def _friendly_git_error(stderr: str, branch: str) -> str:
    low = (stderr or "").lower()
    if "couldn't find remote ref" in low or "remote ref does not exist" in low:
        return (
            f"Branch '{branch}' belum tersedia di remote GitHub. "
            f"Pastikan maintainer sudah menjalankan 'git push -u origin {branch}'."
        )
    if "could not resolve host" in low or "failed to connect" in low or "network is unreachable" in low:
        return "Tidak dapat terhubung ke GitHub. Periksa koneksi internet Anda lalu coba lagi."
    if "authentication failed" in low or "permission denied" in low:
        return "Gagal autentikasi ke repository Git. Pastikan repo bersifat public atau login Git sudah aktif."
    if "not possible to fast-forward" in low or "diverged" in low:
        return (
            "Riwayat Git lokal berbeda (diverged) dari GitHub sehingga tidak bisa fast-forward otomatis. "
            "Lakukan backup perubahan lokal lalu jalankan git pull/reset manual."
        )
    detail = (stderr or "").strip().splitlines()
    return f"Operasi Git gagal: {detail[-1] if detail else 'kesalahan tidak diketahui'}"


def _read_zip_state(repo_root: Path) -> dict[str, Any]:
    state_path = get_state_file(repo_root)
    if not state_path.is_file():
        return {}
    try:
        data = json.loads(state_path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _write_zip_state(repo_root: Path, state: dict[str, Any]) -> None:
    state_path = get_state_file(repo_root)
    state_path.parent.mkdir(parents=True, exist_ok=True)
    state_path.write_text(json.dumps(state, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def _http_get_bytes(url: str, timeout: int, accept: str = "*/*", max_bytes: int = MAX_ZIP_BYTES) -> bytes:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "verdok-cpns-kemenkum-updater/1.0",
            "Accept": accept,
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        chunks: list[bytes] = []
        total = 0
        while True:
            chunk = resp.read(65536)
            if not chunk:
                break
            total += len(chunk)
            if total > max_bytes:
                raise ValueError(f"Ukuran unduhan melebihi batas aman ({max_bytes // (1024 * 1024)} MB).")
            chunks.append(chunk)
        return b"".join(chunks)


def _fetch_github_branch_commit(branch: str) -> dict[str, Any]:
    api_url = os.environ.get("VERDOK_UPDATE_API_URL", "").strip() or DEFAULT_API_COMMIT_URL_TMPL.format(
        branch=branch
    )
    raw = _http_get_bytes(
        api_url,
        timeout=HTTP_TIMEOUT_STATUS,
        accept="application/vnd.github+json",
        max_bytes=4 * 1024 * 1024,
    )
    data = json.loads(raw.decode("utf-8"))
    sha = str(data.get("sha") or "").strip()
    commit_obj = data.get("commit") or {}
    msg = str(commit_obj.get("message") or "").splitlines()[0].strip() if commit_obj.get("message") else ""
    date_str = str((commit_obj.get("committer") or {}).get("date") or "").strip()
    return {
        "sha": sha,
        "short_sha": sha[:7] if sha else "",
        "message": msg,
        "date": date_str,
    }


def _fetch_github_compare_commits(base_sha: str, head_sha: str) -> list[str]:
    if not base_sha or not head_sha or base_sha == head_sha:
        return []
    url = DEFAULT_API_COMPARE_URL_TMPL.format(base=base_sha, head=head_sha)
    try:
        raw = _http_get_bytes(
            url,
            timeout=HTTP_TIMEOUT_STATUS,
            accept="application/vnd.github+json",
            max_bytes=4 * 1024 * 1024,
        )
        data = json.loads(raw.decode("utf-8"))
        commits = data.get("commits") or []
        out: list[str] = []
        for c in reversed(commits[-10:]):
            c_sha = str(c.get("sha") or "")[:7]
            c_msg = str((c.get("commit") or {}).get("message") or "").splitlines()[0].strip()
            if c_sha or c_msg:
                out.append(f"{c_sha} {c_msg}".strip())
        return out
    except Exception:
        return []


def _friendly_http_error(exc: Exception, branch: str) -> str:
    if isinstance(exc, urllib.error.HTTPError):
        if exc.code == 404 or exc.code == 422:
            return (
                f"Branch '{branch}' belum ditemukan di GitHub (HTTP {exc.code}). "
                f"Pastikan repo public dan branch '{branch}' sudah di-push."
            )
        if exc.code == 403:
            return "Batas akses GitHub API tercapai sementara (HTTP 403). Coba lagi beberapa menit lagi."
        return f"Gagal mengakses GitHub (HTTP {exc.code})."
    if isinstance(exc, urllib.error.URLError):
        return "Tidak dapat terhubung ke GitHub. Periksa koneksi internet Anda lalu coba lagi."
    return f"Gagal memeriksa update dari GitHub: {exc}"


def _sync_python_deps(repo_root: Path) -> tuple[bool, str]:
    ocr_dir = repo_root / "ocr-server"
    uv_bin = shutil.which("uv")
    if not uv_bin:
        candidates: list[Path] = [
            Path.home() / ".local" / "bin" / "uv",
            Path.home() / ".cargo" / "bin" / "uv",
            Path.home() / ".local" / "bin" / "uv.exe",
            Path.home() / ".cargo" / "bin" / "uv.exe",
        ]
        local_app_data = os.environ.get("LOCALAPPDATA", "").strip()
        if local_app_data:
            candidates.append(Path(local_app_data) / "uv" / "bin" / "uv.exe")
        for cand in candidates:
            if cand.is_file():
                uv_bin = str(cand)
                break
    if not uv_bin:
        return False, "uv tidak ditemukan; jalankan start.bat / ./start.sh untuk menyinkronkan dependency."
    env = os.environ.copy()
    for var in ("VIRTUAL_ENV", "PYTHONHOME", "PYTHONPATH"):
        env.pop(var, None)
    try:
        res = subprocess.run(
            [uv_bin, "sync", "--frozen"],
            cwd=str(ocr_dir),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=300,
            env=env,
        )
        if res.returncode == 0:
            return True, ""
        tail = ((res.stderr or res.stdout or "").strip().splitlines() or ["uv sync gagal"])[-1]
        return False, f"uv sync gagal: {tail}"
    except Exception as exc:
        return False, f"uv sync gagal: {exc}"


def _check_git_update(repo_root: Path) -> dict[str, Any]:
    if not shutil.which("git"):
        return {
            "ok": False,
            "mode": "git",
            "branch": get_default_branch(),
            "error": "Perintah 'git' tidak ditemukan di komputer ini.",
        }

    branch = _get_git_branch(repo_root)
    local_res = _run_git(repo_root, ["rev-parse", "HEAD"])
    local_full = (local_res.stdout or "").strip() if local_res.returncode == 0 else ""
    local_short = local_full[:7]

    target = _get_fetch_target(repo_root)
    fetch_res = _run_git(repo_root, ["fetch", "--no-tags", target, branch])
    if fetch_res.returncode != 0:
        return {
            "ok": False,
            "mode": "git",
            "branch": branch,
            "local_commit": local_short,
            "error": _friendly_git_error(fetch_res.stderr, branch),
        }

    remote_res = _run_git(repo_root, ["rev-parse", "FETCH_HEAD"])
    remote_full = (remote_res.stdout or "").strip() if remote_res.returncode == 0 else ""
    remote_short = remote_full[:7]

    behind_count = 0
    ahead_count = 0
    counts_res = _run_git(repo_root, ["rev-list", "--left-right", "--count", "HEAD...FETCH_HEAD"])
    if counts_res.returncode == 0:
        parts = (counts_res.stdout or "").strip().split()
        if len(parts) == 2 and parts[0].isdigit() and parts[1].isdigit():
            ahead_count = int(parts[0])
            behind_count = int(parts[1])

    commits: list[str] = []
    if behind_count > 0:
        log_res = _run_git(repo_root, ["log", "--oneline", "-n", "10", "HEAD..FETCH_HEAD"])
        if log_res.returncode == 0:
            commits = [line.strip() for line in (log_res.stdout or "").splitlines() if line.strip()]

    dirty_res = _run_git(repo_root, ["status", "--porcelain", "--untracked-files=no"])
    dirty_files: list[str] = []
    if dirty_res.returncode == 0:
        for line in (dirty_res.stdout or "").splitlines():
            path_part = line[3:].strip().replace("\\", "/")
            if path_part and path_part != USER_CONFIG_REL:
                dirty_files.append(path_part)

    update_available = behind_count > 0
    if update_available:
        message = f"Tersedia {behind_count} commit baru di branch '{branch}' ({local_short} → {remote_short})."
    elif ahead_count > 0:
        message = f"Versi lokal lebih baru ({ahead_count} commit di depan '{branch}')."
    else:
        message = f"Sudah versi terbaru ({local_short or branch})."

    return {
        "ok": True,
        "mode": "git",
        "branch": branch,
        "local_commit": local_short,
        "remote_commit": remote_short,
        "update_available": update_available,
        "behind_count": behind_count,
        "ahead_count": ahead_count,
        "commits": commits,
        "dirty_files": dirty_files,
        "message": message,
    }


def _check_zip_update(repo_root: Path) -> dict[str, Any]:
    branch = get_default_branch()
    state = _read_zip_state(repo_root)
    local_full = str(state.get("installed_commit") or "").strip()
    local_short = local_full[:7]

    try:
        remote = _fetch_github_branch_commit(branch)
    except Exception as exc:
        return {
            "ok": False,
            "mode": "zip",
            "branch": branch,
            "local_commit": local_short,
            "error": _friendly_http_error(exc, branch),
        }

    remote_full = remote["sha"]
    remote_short = remote["short_sha"]
    if not local_full:
        commits = [f"{remote_short} {remote['message']}".strip()] if remote_short or remote["message"] else []
        return {
            "ok": True,
            "mode": "zip",
            "branch": branch,
            "local_commit": "",
            "remote_commit": remote_short,
            "update_available": True,
            "behind_count": None,
            "ahead_count": 0,
            "commits": commits,
            "dirty_files": [],
            "message": (
                f"Instalasi ZIP terdeteksi (versi awal belum tercatat). "
                f"Siap sinkron ke commit terbaru '{branch}' ({remote_short})."
            ),
        }

    update_available = bool(remote_full and remote_full != local_full)
    commits: list[str] = []
    if update_available:
        commits = _fetch_github_compare_commits(local_full, remote_full)
        if not commits and (remote_short or remote["message"]):
            commits = [f"{remote_short} {remote['message']}".strip()]
        message = f"Update tersedia di branch '{branch}' ({local_short} → {remote_short})."
    else:
        message = f"Sudah versi terbaru ({local_short})."

    return {
        "ok": True,
        "mode": "zip",
        "branch": branch,
        "local_commit": local_short,
        "remote_commit": remote_short,
        "update_available": update_available,
        "behind_count": len(commits) if update_available else 0,
        "ahead_count": 0,
        "commits": commits,
        "dirty_files": [],
        "message": message,
    }


def _apply_git_update(repo_root: Path) -> dict[str, Any]:
    if not shutil.which("git"):
        return {
            "ok": False,
            "mode": "git",
            "error": "Perintah 'git' tidak ditemukan di komputer ini.",
        }

    branch = _get_git_branch(repo_root)
    before_res = _run_git(repo_root, ["rev-parse", "HEAD"])
    before_full = (before_res.stdout or "").strip() if before_res.returncode == 0 else ""
    before_short = before_full[:7]

    target = _get_fetch_target(repo_root)
    fetch_res = _run_git(repo_root, ["fetch", "--no-tags", target, branch])
    if fetch_res.returncode != 0:
        return {
            "ok": False,
            "mode": "git",
            "branch": branch,
            "before_commit": before_short,
            "error": _friendly_git_error(fetch_res.stderr, branch),
        }

    remote_res = _run_git(repo_root, ["rev-parse", "FETCH_HEAD"])
    remote_full = (remote_res.stdout or "").strip() if remote_res.returncode == 0 else ""
    remote_short = remote_full[:7]

    if before_full and remote_full and before_full == remote_full:
        return {
            "ok": True,
            "mode": "git",
            "branch": branch,
            "updated": False,
            "before_commit": before_short,
            "after_commit": remote_short,
            "commit_message": "",
            "commits": [],
            "changed_files_count": 0,
            "extension_changed": False,
            "server_changed": False,
            "deps_changed": False,
            "deps_synced": False,
            "deps_error": "",
            "preserved_files": [],
            "message": f"Sudah versi terbaru ({before_short}).",
        }

    # Refuse to overwrite uncommitted user modifications in tracked code files
    dirty_res = _run_git(repo_root, ["status", "--porcelain", "--untracked-files=no"])
    dirty_other: list[str] = []
    config_is_dirty = False
    if dirty_res.returncode == 0:
        for line in (dirty_res.stdout or "").splitlines():
            path_part = line[3:].strip().replace("\\", "/")
            if path_part == USER_CONFIG_REL:
                config_is_dirty = True
            elif path_part:
                dirty_other.append(path_part)

    if dirty_other:
        sample = ", ".join(dirty_other[:4])
        extra = f" (+{len(dirty_other) - 4} lainnya)" if len(dirty_other) > 4 else ""
        return {
            "ok": False,
            "mode": "git",
            "branch": branch,
            "before_commit": before_short,
            "dirty_files": dirty_other,
            "error": (
                f"Update dibatalkan karena ada perubahan lokal di file: {sample}{extra}. "
                "Simpan/commit/stash dulu agar perubahan Anda tidak hilang."
            ),
        }

    # Snapshot changed files & commits BEFORE merging
    diff_res = _run_git(repo_root, ["diff", "--name-only", "HEAD..FETCH_HEAD"])
    changed_files = [
        line.strip().replace("\\", "/")
        for line in (diff_res.stdout or "").splitlines()
        if line.strip()
    ]
    log_res = _run_git(repo_root, ["log", "--oneline", "-n", "10", "HEAD..FETCH_HEAD"])
    commits = [line.strip() for line in (log_res.stdout or "").splitlines() if line.strip()]

    # Preserve local data/auto_start_url.json across fast-forward merge
    user_config_path = repo_root / USER_CONFIG_REL
    saved_config_bytes: bytes | None = None
    preserved_files: list[str] = []
    if config_is_dirty and user_config_path.is_file():
        saved_config_bytes = user_config_path.read_bytes()
        _run_git(repo_root, ["checkout", "--", USER_CONFIG_REL])

    merge_res = _run_git(repo_root, ["merge", "--ff-only", "FETCH_HEAD"])

    if saved_config_bytes is not None:
        user_config_path.parent.mkdir(parents=True, exist_ok=True)
        user_config_path.write_bytes(saved_config_bytes)
        preserved_files.append(USER_CONFIG_REL)

    if merge_res.returncode != 0:
        return {
            "ok": False,
            "mode": "git",
            "branch": branch,
            "before_commit": before_short,
            "error": _friendly_git_error(merge_res.stderr or merge_res.stdout, branch),
        }

    after_res = _run_git(repo_root, ["rev-parse", "HEAD"])
    after_short = (after_res.stdout or "").strip()[:7]
    msg_res = _run_git(repo_root, ["log", "-1", "--pretty=%s", "HEAD"])
    commit_message = (msg_res.stdout or "").strip()

    flags = _classify_changes(changed_files)
    deps_synced = False
    deps_error = ""
    if flags["deps_changed"]:
        deps_synced, deps_error = _sync_python_deps(repo_root)

    return {
        "ok": True,
        "mode": "git",
        "branch": branch,
        "updated": True,
        "before_commit": before_short,
        "after_commit": after_short,
        "commit_message": commit_message,
        "commits": commits,
        "changed_files_count": len(changed_files),
        **flags,
        "deps_synced": deps_synced,
        "deps_error": deps_error,
        "preserved_files": preserved_files,
        "message": f"Update berhasil ({before_short} → {after_short}, {len(changed_files)} file diperbarui).",
    }


def _apply_zip_update(repo_root: Path) -> dict[str, Any]:
    branch = get_default_branch()
    state = _read_zip_state(repo_root)
    before_full = str(state.get("installed_commit") or "").strip()
    before_short = before_full[:7]

    try:
        remote = _fetch_github_branch_commit(branch)
    except Exception as exc:
        return {
            "ok": False,
            "mode": "zip",
            "branch": branch,
            "before_commit": before_short,
            "error": _friendly_http_error(exc, branch),
        }

    remote_full = remote["sha"]
    remote_short = remote["short_sha"]
    if before_full and remote_full and before_full == remote_full:
        return {
            "ok": True,
            "mode": "zip",
            "branch": branch,
            "updated": False,
            "before_commit": before_short,
            "after_commit": remote_short,
            "commit_message": remote["message"],
            "commits": [],
            "changed_files_count": 0,
            "extension_changed": False,
            "server_changed": False,
            "deps_changed": False,
            "deps_synced": False,
            "deps_error": "",
            "preserved_files": [],
            "message": f"Sudah versi terbaru ({before_short}).",
        }

    zip_url = os.environ.get("VERDOK_UPDATE_ZIP_URL", "").strip() or DEFAULT_ZIP_URL_TMPL.format(
        branch=branch
    )
    try:
        zip_bytes = _http_get_bytes(zip_url, timeout=HTTP_TIMEOUT_DOWNLOAD, max_bytes=MAX_ZIP_BYTES)
    except Exception as exc:
        return {
            "ok": False,
            "mode": "zip",
            "branch": branch,
            "before_commit": before_short,
            "error": _friendly_http_error(exc, branch),
        }

    dep_hashes_before = {rel: _file_sha256(repo_root / rel) for rel in DEP_FILES}
    changed_files: list[str] = []
    preserved_files: list[str] = []

    try:
        with zipfile.ZipFile(io.BytesIO(zip_bytes)) as zf:
            infos = zf.infolist()
            if not infos:
                raise ValueError("Arsip ZIP dari GitHub kosong.")

            root_resolved = repo_root.resolve()
            for info in infos:
                if info.is_dir():
                    continue
                raw_name = info.filename.replace("\\", "/")
                if "/" not in raw_name:
                    continue
                # Strip GitHub's single top-level wrapper folder (e.g. verdok-cpns-kemenkum-standard/)
                _, rel_name = raw_name.split("/", 1)
                if _should_skip_relpath(rel_name):
                    continue

                dest = (repo_root / rel_name).resolve()
                try:
                    dest.relative_to(root_resolved)
                except ValueError:
                    continue

                # Preserve existing user start URL config in ZIP mode
                if rel_name == USER_CONFIG_REL and dest.exists():
                    preserved_files.append(USER_CONFIG_REL)
                    continue

                new_data = zf.read(info)
                old_data = dest.read_bytes() if dest.is_file() else None
                if old_data != new_data:
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    tmp_dest = dest.with_name(f".{dest.name}.verdok_tmp")
                    tmp_dest.write_bytes(new_data)
                    # Preserve executable permissions on POSIX for launcher scripts
                    if os.name != "nt":
                        unix_mode = (info.external_attr >> 16) & 0o777
                        if rel_name.endswith((".sh", ".command")) or (unix_mode & 0o111):
                            tmp_dest.chmod((unix_mode or 0o755) | stat.S_IXUSR)
                    os.replace(tmp_dest, dest)
                    changed_files.append(rel_name)
    except Exception as exc:
        return {
            "ok": False,
            "mode": "zip",
            "branch": branch,
            "before_commit": before_short,
            "error": f"Gagal mengekstrak arsip update: {exc}",
        }

    dep_hashes_after = {rel: _file_sha256(repo_root / rel) for rel in DEP_FILES}
    flags = _classify_changes(changed_files)
    flags["deps_changed"] = flags["deps_changed"] or (dep_hashes_before != dep_hashes_after)

    commits = _fetch_github_compare_commits(before_full, remote_full) if before_full else []
    if not commits and (remote_short or remote["message"]):
        commits = [f"{remote_short} {remote['message']}".strip()]

    _write_zip_state(
        repo_root,
        {
            "installed_commit": remote_full,
            "short_commit": remote_short,
            "branch": branch,
            "updated_at": _now_iso(),
            "source": "zip",
        },
    )

    deps_synced = False
    deps_error = ""
    if flags["deps_changed"]:
        deps_synced, deps_error = _sync_python_deps(repo_root)

    from_label = before_short or "ZIP"
    return {
        "ok": True,
        "mode": "zip",
        "branch": branch,
        "updated": len(changed_files) > 0 or before_full != remote_full,
        "before_commit": before_short,
        "after_commit": remote_short,
        "commit_message": remote["message"],
        "commits": commits,
        "changed_files_count": len(changed_files),
        **flags,
        "deps_synced": deps_synced,
        "deps_error": deps_error,
        "preserved_files": preserved_files,
        "message": (
            f"Update berhasil via ZIP ({from_label} → {remote_short}, {len(changed_files)} file diperbarui)."
        ),
    }


def check_update() -> dict[str, Any]:
    """Check whether a newer version is available on GitHub (read-only)."""
    repo_root = get_repo_root()
    if _is_git_repo(repo_root):
        return _check_git_update(repo_root)
    return _check_zip_update(repo_root)


def apply_update() -> dict[str, Any]:
    """Apply the latest update from GitHub safely while preserving user data."""
    if not _UPDATE_LOCK.acquire(blocking=False):
        return {
            "ok": False,
            "error": "Proses update lain sedang berjalan. Tunggu sampai selesai.",
        }
    try:
        repo_root = get_repo_root()
        if _is_git_repo(repo_root):
            return _apply_git_update(repo_root)
        return _apply_zip_update(repo_root)
    finally:
        _UPDATE_LOCK.release()


def _cli_main() -> int:
    parser = argparse.ArgumentParser(description="Updater Verdok CPNS Kemenkum 2026 (standard)")
    parser.add_argument("--check", action="store_true", help="Hanya cek update tanpa menerapkan.")
    args = parser.parse_args()

    print("============================================================")
    print("  Verdok CPNS Kemenkum 2026 - Cek & Update Otomatis")
    print("============================================================")
    print("")

    if args.check:
        res = check_update()
        if not res.get("ok"):
            print(f"ERROR: {res.get('error', 'Gagal memeriksa update.')}")
            return 1
        print(f"Mode   : {str(res.get('mode', '')).upper()}")
        print(f"Branch : {res.get('branch', '')}")
        print(f"Status : {res.get('message', '')}")
        for line in res.get("commits") or []:
            print(f"  - {line}")
        return 0

    print("Memeriksa & menarik update terbaru dari GitHub...")
    res = apply_update()
    if not res.get("ok"):
        print("")
        print(f"ERROR: {res.get('error', 'Update gagal.')}")
        return 1

    print("")
    print(f"Mode   : {str(res.get('mode', '')).upper()}")
    print(f"Branch : {res.get('branch', '')}")
    print(f"Hasil  : {res.get('message', '')}")
    if res.get("commits"):
        print("Perubahan:")
        for line in res["commits"]:
            print(f"  - {line}")
    if res.get("preserved_files"):
        print(f"Dipertahankan: {', '.join(res['preserved_files'])}")
    if res.get("deps_synced"):
        print("Dependency Python: berhasil disinkronkan (uv sync --frozen).")
    elif res.get("deps_error"):
        print(f"PERINGATAN dependency: {res['deps_error']}")
    if res.get("updated"):
        print("")
        if res.get("extension_changed"):
            print("Langkah selanjutnya: buka chrome://extensions lalu klik ikon Reload pada Verdok.")
        if res.get("server_changed"):
            print("Langkah selanjutnya: restart OCR server (tutup & jalankan ulang start.bat / ./start.sh).")
    return 0


if __name__ == "__main__":
    sys.exit(_cli_main())
