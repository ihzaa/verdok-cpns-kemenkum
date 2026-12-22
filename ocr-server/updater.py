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
import time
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
DEFAULT_SHA_ZIP_URL_TMPL = (
    f"https://codeload.github.com/{DEFAULT_REPO_OWNER}/{DEFAULT_REPO_NAME}/zip/{{sha}}"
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
CHECK_CACHE_TTL_SECONDS = 240  # 4 minutes so 5-min auto checks refresh via ETag
DEP_FILES = ("ocr-server/pyproject.toml", "ocr-server/uv.lock")
USER_CONFIG_REL = "data/auto_start_url.json"

_UPDATE_LOCK = threading.Lock()


def _configure_stdio_utf8() -> None:
    """Avoid UnicodeEncodeError on Windows cp1252 consoles when printing CLI output."""
    for stream_name in ("stdout", "stderr"):
        stream = getattr(sys, stream_name, None)
        reconf = getattr(stream, "reconfigure", None)
        if callable(reconf):
            try:
                reconf(encoding="utf-8", errors="replace")
            except Exception:
                pass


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


def get_cache_file(repo_root: Path) -> Path:
    return repo_root / "logs" / "update_check_cache.json"


def get_deps_flag_file(repo_root: Path) -> Path:
    return repo_root / "logs" / ".deps_sync_needed"


def _now_iso() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def _atomic_write_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_name(f".{path.name}.verdok_tmp")
    tmp_path.write_text(text, encoding="utf-8")
    os.replace(tmp_path, path)


def _is_hex_sha(value: str) -> bool:
    return len(value) >= 7 and all(ch in "0123456789abcdefABCDEF" for ch in value)


def _read_json_dict(path: Path) -> dict[str, Any]:
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _is_git_repo(repo_root: Path) -> bool:
    return (repo_root / ".git").exists()


def _set_deps_sync_flag(repo_root: Path, needed: bool) -> None:
    flag = get_deps_flag_file(repo_root)
    try:
        if needed:
            flag.parent.mkdir(parents=True, exist_ok=True)
            flag.write_text(_now_iso() + "\n", encoding="utf-8")
        elif flag.exists():
            flag.unlink()
    except OSError:
        pass


def get_version_info(repo_root: Path | None = None) -> dict[str, str]:
    """Return local installed mode, branch, and commit SHA without any network call."""
    root = repo_root or get_repo_root()
    if _is_git_repo(root):
        branch = get_default_branch()
        commit = ""
        if shutil.which("git"):
            branch = _get_git_branch(root)
            res = _run_git(root, ["rev-parse", "HEAD"], timeout=10)
            if res.returncode == 0:
                commit = (res.stdout or "").strip()
        return {
            "mode": "git",
            "branch": branch,
            "commit": commit,
            "short_commit": commit[:7],
        }
    state = _read_zip_state(root)
    commit = str(state.get("installed_commit") or "").strip()
    branch = str(state.get("branch") or get_default_branch()).strip()
    return {
        "mode": "zip",
        "branch": branch,
        "commit": commit,
        "short_commit": commit[:7],
    }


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
    return _read_json_dict(get_state_file(repo_root))


def _write_zip_state(repo_root: Path, state: dict[str, Any]) -> None:
    _atomic_write_text(get_state_file(repo_root), json.dumps(state, indent=2, ensure_ascii=False) + "\n")


def _read_check_cache(repo_root: Path) -> dict[str, Any]:
    return _read_json_dict(get_cache_file(repo_root))


def _write_check_cache(repo_root: Path, cache: dict[str, Any]) -> None:
    try:
        _atomic_write_text(get_cache_file(repo_root), json.dumps(cache, indent=2, ensure_ascii=False) + "\n")
    except OSError:
        pass


def _clear_check_cache(repo_root: Path) -> None:
    path = get_cache_file(repo_root)
    try:
        if path.exists():
            path.unlink()
    except OSError:
        pass


def _http_get_bytes(url: str, timeout: int, accept: str = "*/*", max_bytes: int = MAX_ZIP_BYTES) -> bytes:
    data, _ = _http_get_bytes_with_headers(url, timeout=timeout, accept=accept, max_bytes=max_bytes)
    return data


def _http_get_bytes_with_headers(
    url: str,
    timeout: int,
    accept: str = "*/*",
    max_bytes: int = MAX_ZIP_BYTES,
    extra_headers: dict[str, str] | None = None,
) -> tuple[bytes, dict[str, str]]:
    headers = {
        "User-Agent": "verdok-cpns-kemenkum-updater/1.1",
        "Accept": accept,
    }
    if extra_headers:
        headers.update(extra_headers)
    req = urllib.request.Request(url, headers=headers)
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
        resp_headers = {k.lower(): v for k, v in resp.headers.items()}
        return b"".join(chunks), resp_headers


def _fetch_github_branch_commit(
    branch: str,
    *,
    etag: str = "",
    cached_commit: dict[str, Any] | None = None,
) -> dict[str, Any]:
    api_url = os.environ.get("VERDOK_UPDATE_API_URL", "").strip() or DEFAULT_API_COMMIT_URL_TMPL.format(
        branch=branch
    )
    extra: dict[str, str] = {}
    if etag and cached_commit and cached_commit.get("sha"):
        extra["If-None-Match"] = etag
    try:
        raw, headers = _http_get_bytes_with_headers(
            api_url,
            timeout=HTTP_TIMEOUT_STATUS,
            accept="application/vnd.github+json",
            max_bytes=4 * 1024 * 1024,
            extra_headers=extra,
        )
    except urllib.error.HTTPError as exc:
        if exc.code == 304 and cached_commit and cached_commit.get("sha"):
            out = dict(cached_commit)
            out["_etag"] = etag
            out["_not_modified"] = True
            return out
        raise
    data = json.loads(raw.decode("utf-8"))
    sha = str(data.get("sha") or "").strip()
    commit_obj = data.get("commit") or {}
    msg = str(commit_obj.get("message") or "").splitlines()[0].strip() if commit_obj.get("message") else ""
    date_str = str((commit_obj.get("committer") or {}).get("date") or "").strip()
    new_etag = headers.get("etag", "")
    return {
        "sha": sha,
        "short_sha": sha[:7] if sha else "",
        "message": msg,
        "date": date_str,
        "_etag": new_etag,
        "_not_modified": False,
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


def _get_dirty_paths(repo_root: Path) -> tuple[bool, list[str]]:
    """Parse `git status --porcelain -z` safely (handles spaces, quotes, renames, staged/unstaged)."""
    res = _run_git(repo_root, ["status", "--porcelain", "-z", "--untracked-files=no"])
    if res.returncode != 0:
        return False, []
    tokens = (res.stdout or "").split("\x00")
    config_is_dirty = False
    dirty_other: list[str] = []
    idx = 0
    while idx < len(tokens):
        entry = tokens[idx]
        idx += 1
        if len(entry) < 4:
            continue
        status = entry[:2]
        path_part = entry[3:].replace("\\", "/")
        # For rename/copy entries in -z mode, the next NUL token is the original path
        orig_path = ""
        if "R" in status or "C" in status:
            if idx < len(tokens):
                orig_path = tokens[idx].replace("\\", "/")
                idx += 1
        if path_part == USER_CONFIG_REL or orig_path == USER_CONFIG_REL:
            config_is_dirty = True
            if path_part and path_part != USER_CONFIG_REL:
                dirty_other.append(path_part)
            elif orig_path and orig_path != USER_CONFIG_REL:
                dirty_other.append(orig_path)
        elif path_part:
            dirty_other.append(path_part)
    return config_is_dirty, dirty_other


def _fetch_git_branch(repo_root: Path, target: str, branch: str) -> subprocess.CompletedProcess[str]:
    """Fetch branch and keep refs/remotes/origin/<branch> updated alongside FETCH_HEAD."""
    refspec = f"+refs/heads/{branch}:refs/remotes/origin/{branch}"
    res = _run_git(repo_root, ["fetch", "--no-tags", target, refspec])
    if res.returncode == 0:
        return res
    # Fallback for non-standard ref layouts
    return _run_git(repo_root, ["fetch", "--no-tags", target, branch])


def _get_git_remote_commit(repo_root: Path, branch: str) -> tuple[str, str]:
    res = _run_git(repo_root, ["rev-parse", "FETCH_HEAD"])
    full = (res.stdout or "").strip() if res.returncode == 0 else ""
    if not full:
        res = _run_git(repo_root, ["rev-parse", f"refs/remotes/origin/{branch}"])
        full = (res.stdout or "").strip() if res.returncode == 0 else ""
    return full, full[:7]


def _check_git_update(repo_root: Path) -> dict[str, Any]:
    if not shutil.which("git"):
        return {
            "ok": False,
            "mode": "git",
            "branch": get_default_branch(),
            "error": (
                "Perintah 'git' tidak ditemukan di komputer ini. "
                "Pasang Git lalu coba lagi, atau gunakan paket ZIP terbaru."
            ),
        }

    branch = _get_git_branch(repo_root)
    local_res = _run_git(repo_root, ["rev-parse", "HEAD"])
    local_full = (local_res.stdout or "").strip() if local_res.returncode == 0 else ""
    local_short = local_full[:7]

    target = _get_fetch_target(repo_root)
    fetch_res = _fetch_git_branch(repo_root, target, branch)
    if fetch_res.returncode != 0:
        return {
            "ok": False,
            "mode": "git",
            "branch": branch,
            "local_commit": local_short,
            "error": _friendly_git_error(fetch_res.stderr, branch),
        }

    remote_full, remote_short = _get_git_remote_commit(repo_root, branch)

    behind_count = 0
    ahead_count = 0
    counts_res = _run_git(repo_root, ["rev-list", "--left-right", "--count", f"HEAD...{remote_full or 'FETCH_HEAD'}"])
    if counts_res.returncode == 0:
        parts = (counts_res.stdout or "").strip().split()
        if len(parts) == 2 and parts[0].isdigit() and parts[1].isdigit():
            ahead_count = int(parts[0])
            behind_count = int(parts[1])

    commits: list[str] = []
    if behind_count > 0:
        log_res = _run_git(repo_root, ["log", "--oneline", "-n", "10", f"HEAD..{remote_full or 'FETCH_HEAD'}"])
        if log_res.returncode == 0:
            commits = [line.strip() for line in (log_res.stdout or "").splitlines() if line.strip()]

    _, dirty_files = _get_dirty_paths(repo_root)

    diverged = ahead_count > 0 and behind_count > 0
    update_available = behind_count > 0
    can_apply = update_available and not diverged and not dirty_files
    if diverged:
        message = (
            f"Riwayat Git lokal berbeda ({ahead_count} lokal, {behind_count} baru di '{branch}') "
            "sehingga tidak bisa update otomatis fast-forward."
        )
    elif update_available:
        message = f"Tersedia {behind_count} commit baru di branch '{branch}' ({local_short} -> {remote_short})."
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
        "can_apply": can_apply,
        "diverged": diverged,
        "behind_count": behind_count,
        "ahead_count": ahead_count,
        "commits": commits,
        "dirty_files": dirty_files,
        "message": message,
    }


def _check_zip_update(repo_root: Path, *, force: bool = False) -> dict[str, Any]:
    branch = get_default_branch()
    state = _read_zip_state(repo_root)
    local_full = str(state.get("installed_commit") or "").strip()
    local_short = local_full[:7]

    cache = _read_check_cache(repo_root)
    cache_same_branch = cache.get("branch") == branch
    cached_commit = cache.get("commit") if cache_same_branch and isinstance(cache.get("commit"), dict) else None
    cached_etag = str(cache.get("etag") or "") if cache_same_branch else ""
    checked_at = float(cache.get("checked_at_epoch") or 0) if cache_same_branch else 0.0
    now_ts = time.time()

    if not force and cached_commit and (now_ts - checked_at) < CHECK_CACHE_TTL_SECONDS:
        remote = cached_commit
    else:
        try:
            remote_raw = _fetch_github_branch_commit(
                branch,
                etag=cached_etag,
                cached_commit=cached_commit,
            )
            remote = {
                "sha": remote_raw["sha"],
                "short_sha": remote_raw["short_sha"],
                "message": remote_raw["message"],
                "date": remote_raw["date"],
            }
            _write_check_cache(
                repo_root,
                {
                    "branch": branch,
                    "etag": remote_raw.get("_etag", cached_etag),
                    "commit": remote,
                    "checked_at_epoch": now_ts,
                },
            )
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
            "can_apply": True,
            "diverged": False,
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
        message = f"Update tersedia di branch '{branch}' ({local_short} -> {remote_short})."
    else:
        message = f"Sudah versi terbaru ({local_short})."

    return {
        "ok": True,
        "mode": "zip",
        "branch": branch,
        "local_commit": local_short,
        "remote_commit": remote_short,
        "update_available": update_available,
        "can_apply": update_available,
        "diverged": False,
        "behind_count": len(commits) if update_available else 0,
        "ahead_count": 0,
        "commits": commits,
        "dirty_files": [],
        "message": message,
    }


def _apply_git_update(repo_root: Path, *, defer_dep_sync: bool = False) -> dict[str, Any]:
    if not shutil.which("git"):
        return {
            "ok": False,
            "mode": "git",
            "error": (
                "Perintah 'git' tidak ditemukan di komputer ini. "
                "Pasang Git lalu coba lagi, atau gunakan paket ZIP terbaru."
            ),
        }

    branch = _get_git_branch(repo_root)
    before_res = _run_git(repo_root, ["rev-parse", "HEAD"])
    before_full = (before_res.stdout or "").strip() if before_res.returncode == 0 else ""
    before_short = before_full[:7]

    target = _get_fetch_target(repo_root)
    fetch_res = _fetch_git_branch(repo_root, target, branch)
    if fetch_res.returncode != 0:
        return {
            "ok": False,
            "mode": "git",
            "branch": branch,
            "before_commit": before_short,
            "error": _friendly_git_error(fetch_res.stderr, branch),
        }

    remote_full, remote_short = _get_git_remote_commit(repo_root, branch)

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
            "deleted_files": [],
            "extension_changed": False,
            "server_changed": False,
            "deps_changed": False,
            "deps_synced": False,
            "deps_sync_deferred": False,
            "deps_error": "",
            "preserved_files": [],
            "message": f"Sudah versi terbaru ({before_short}).",
        }

    # Refuse to overwrite uncommitted user modifications in tracked code files
    config_is_dirty, dirty_other = _get_dirty_paths(repo_root)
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

    target_ref = remote_full or "FETCH_HEAD"
    # Snapshot changed files & commits BEFORE merging
    diff_res = _run_git(repo_root, ["diff", "--name-only", f"HEAD..{target_ref}"])
    changed_files = [
        line.strip().replace("\\", "/")
        for line in (diff_res.stdout or "").splitlines()
        if line.strip()
    ]
    log_res = _run_git(repo_root, ["log", "--oneline", "-n", "10", f"HEAD..{target_ref}"])
    commits = [line.strip() for line in (log_res.stdout or "").splitlines() if line.strip()]

    # Preserve local data/auto_start_url.json across fast-forward merge (unstaged, staged, or deleted)
    user_config_path = repo_root / USER_CONFIG_REL
    saved_config_bytes: bytes | None = None
    preserved_files: list[str] = []
    if config_is_dirty:
        if user_config_path.is_file():
            saved_config_bytes = user_config_path.read_bytes()
        _run_git(repo_root, ["reset", "-q", "HEAD", "--", USER_CONFIG_REL])
        _run_git(repo_root, ["checkout", "--", USER_CONFIG_REL])

    merge_res = _run_git(repo_root, ["merge", "--ff-only", target_ref])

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
    deps_sync_deferred = False
    deps_error = ""
    if flags["deps_changed"]:
        if defer_dep_sync:
            deps_sync_deferred = True
            _set_deps_sync_flag(repo_root, True)
        else:
            deps_synced, deps_error = _sync_python_deps(repo_root)
            if deps_synced:
                _set_deps_sync_flag(repo_root, False)
            else:
                _set_deps_sync_flag(repo_root, True)

    _clear_check_cache(repo_root)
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
        "deleted_files": [],
        **flags,
        "deps_synced": deps_synced,
        "deps_sync_deferred": deps_sync_deferred,
        "deps_error": deps_error,
        "preserved_files": preserved_files,
        "message": f"Update berhasil ({before_short} -> {after_short}, {len(changed_files)} file diperbarui).",
    }


def _prune_empty_dirs(start_dir: Path, stop_root: Path) -> None:
    cur = start_dir
    root_resolved = stop_root.resolve()
    while cur.resolve() != root_resolved:
        try:
            cur.rmdir()
        except OSError:
            break
        cur = cur.parent


def _apply_zip_update(repo_root: Path, *, defer_dep_sync: bool = False) -> dict[str, Any]:
    branch = get_default_branch()
    state = _read_zip_state(repo_root)
    before_full = str(state.get("installed_commit") or "").strip()
    before_short = before_full[:7]
    prev_managed_raw = state.get("managed_files")
    prev_managed = (
        [str(p).replace("\\", "/") for p in prev_managed_raw if isinstance(p, str)]
        if isinstance(prev_managed_raw, list)
        else []
    )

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
            "deleted_files": [],
            "extension_changed": False,
            "server_changed": False,
            "deps_changed": False,
            "deps_synced": False,
            "deps_sync_deferred": False,
            "deps_error": "",
            "preserved_files": [],
            "message": f"Sudah versi terbaru ({before_short}).",
        }

    override_zip_url = os.environ.get("VERDOK_UPDATE_ZIP_URL", "").strip()
    if override_zip_url:
        zip_url = override_zip_url
    elif _is_hex_sha(remote_full):
        zip_url = DEFAULT_SHA_ZIP_URL_TMPL.format(sha=remote_full)
    else:
        zip_url = DEFAULT_ZIP_URL_TMPL.format(branch=branch)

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
    deleted_files: list[str] = []
    preserved_files: list[str] = []
    new_managed: set[str] = set()
    staged_items: list[tuple[Path, Path, int | None, str]] = []
    staging_dir = repo_root / "logs" / ".update_staging"

    try:
        if staging_dir.exists():
            shutil.rmtree(staging_dir, ignore_errors=True)
        staging_dir.mkdir(parents=True, exist_ok=True)
        root_resolved = repo_root.resolve()
        staging_resolved = staging_dir.resolve()

        # Phase 1: Validate archive and stage all changed files before touching repo_root
        with zipfile.ZipFile(io.BytesIO(zip_bytes)) as zf:
            infos = zf.infolist()
            if not infos:
                raise ValueError("Arsip ZIP dari GitHub kosong.")

            for info in infos:
                if info.is_dir():
                    continue
                raw_name = info.filename.replace("\\", "/")
                if "/" not in raw_name:
                    continue
                # Strip top-level wrapper folder (e.g. verdok-cpns-kemenkum-standard/ or sha/)
                _, rel_name = raw_name.split("/", 1)
                if _should_skip_relpath(rel_name):
                    continue

                dest = (repo_root / rel_name).resolve()
                try:
                    dest.relative_to(root_resolved)
                except ValueError:
                    continue

                if rel_name != USER_CONFIG_REL:
                    new_managed.add(rel_name)

                # Preserve existing user start URL config in ZIP mode
                if rel_name == USER_CONFIG_REL and dest.exists():
                    preserved_files.append(USER_CONFIG_REL)
                    continue

                new_data = zf.read(info)
                old_data = dest.read_bytes() if dest.is_file() else None
                if old_data != new_data:
                    staged = (staging_dir / rel_name).resolve()
                    try:
                        staged.relative_to(staging_resolved)
                    except ValueError:
                        continue
                    staged.parent.mkdir(parents=True, exist_ok=True)
                    staged.write_bytes(new_data)
                    posix_mode: int | None = None
                    if os.name != "nt":
                        unix_mode = (info.external_attr >> 16) & 0o777
                        if rel_name.endswith((".sh", ".command")) or (unix_mode & 0o111):
                            posix_mode = (unix_mode or 0o755) | stat.S_IXUSR
                            staged.chmod(posix_mode)
                    staged_items.append((staged, dest, posix_mode, rel_name))

        # Phase 2: Move validated staged files atomically into repo_root
        for staged, dest, posix_mode, rel_name in staged_items:
            dest.parent.mkdir(parents=True, exist_ok=True)
            os.replace(staged, dest)
            if posix_mode is not None:
                try:
                    dest.chmod(posix_mode)
                except OSError:
                    pass
            changed_files.append(rel_name)

        # Phase 3: Remove files that were previously managed by ZIP state but removed upstream
        if prev_managed:
            for rel_name in sorted(set(prev_managed) - new_managed):
                if rel_name == USER_CONFIG_REL or _should_skip_relpath(rel_name):
                    continue
                target_path = (repo_root / rel_name).resolve()
                try:
                    target_path.relative_to(root_resolved)
                except ValueError:
                    continue
                if target_path.is_file():
                    try:
                        target_path.unlink()
                        deleted_files.append(rel_name)
                        _prune_empty_dirs(target_path.parent, root_resolved)
                    except OSError:
                        pass
    except Exception as exc:
        return {
            "ok": False,
            "mode": "zip",
            "branch": branch,
            "before_commit": before_short,
            "error": f"Gagal mengekstrak arsip update: {exc}",
        }
    finally:
        if staging_dir.exists():
            shutil.rmtree(staging_dir, ignore_errors=True)

    dep_hashes_after = {rel: _file_sha256(repo_root / rel) for rel in DEP_FILES}
    all_touched = changed_files + deleted_files
    flags = _classify_changes(all_touched)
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
            "managed_files": sorted(new_managed),
        },
    )
    _write_check_cache(
        repo_root,
        {
            "branch": branch,
            "etag": remote.get("_etag", ""),
            "commit": {
                "sha": remote_full,
                "short_sha": remote_short,
                "message": remote["message"],
                "date": remote["date"],
            },
            "checked_at_epoch": time.time(),
        },
    )

    deps_synced = False
    deps_sync_deferred = False
    deps_error = ""
    if flags["deps_changed"]:
        if defer_dep_sync:
            deps_sync_deferred = True
            _set_deps_sync_flag(repo_root, True)
        else:
            deps_synced, deps_error = _sync_python_deps(repo_root)
            if deps_synced:
                _set_deps_sync_flag(repo_root, False)
            else:
                _set_deps_sync_flag(repo_root, True)

    from_label = before_short or "ZIP"
    has_changes = len(all_touched) > 0
    if has_changes:
        del_note = f", {len(deleted_files)} dihapus" if deleted_files else ""
        message = (
            f"Update berhasil via ZIP ({from_label} -> {remote_short}, "
            f"{len(changed_files)} file diperbarui{del_note})."
        )
    else:
        message = f"Sudah sama persis dengan versi terbaru ({remote_short}). Catatan versi lokal disinkronkan."

    return {
        "ok": True,
        "mode": "zip",
        "branch": branch,
        "updated": has_changes,
        "before_commit": before_short,
        "after_commit": remote_short,
        "commit_message": remote["message"],
        "commits": commits if has_changes else [],
        "changed_files_count": len(all_touched),
        "deleted_files": deleted_files,
        **flags,
        "deps_synced": deps_synced,
        "deps_sync_deferred": deps_sync_deferred,
        "deps_error": deps_error,
        "preserved_files": preserved_files,
        "message": message,
    }


def check_update(*, force: bool = False) -> dict[str, Any]:
    """Check whether a newer version is available on GitHub (read-only)."""
    repo_root = get_repo_root()
    if _is_git_repo(repo_root):
        return _check_git_update(repo_root)
    return _check_zip_update(repo_root, force=force)


def apply_update(*, defer_dep_sync: bool = False) -> dict[str, Any]:
    """Apply the latest update from GitHub safely while preserving user data."""
    if not _UPDATE_LOCK.acquire(blocking=False):
        return {
            "ok": False,
            "error": "Proses update lain sedang berjalan. Tunggu sampai selesai.",
        }
    try:
        repo_root = get_repo_root()
        if _is_git_repo(repo_root):
            return _apply_git_update(repo_root, defer_dep_sync=defer_dep_sync)
        return _apply_zip_update(repo_root, defer_dep_sync=defer_dep_sync)
    finally:
        _UPDATE_LOCK.release()


def _cli_main() -> int:
    _configure_stdio_utf8()
    parser = argparse.ArgumentParser(description="Updater Verdok CPNS Kemenkum 2026 (standard)")
    parser.add_argument("--check", action="store_true", help="Hanya cek update tanpa menerapkan.")
    parser.add_argument("--force", action="store_true", help="Abaikan cache status dan cek langsung ke GitHub.")
    parser.add_argument(
        "--no-dep-sync",
        action="store_true",
        help="Tunda uv sync ke script launcher (agar .venv tidak terkunci di Windows).",
    )
    args = parser.parse_args()

    print("============================================================")
    print("  Verdok CPNS Kemenkum 2026 - Cek & Update Otomatis")
    print("============================================================")
    print("")

    if args.check:
        res = check_update(force=args.force)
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
    res = apply_update(defer_dep_sync=args.no_dep_sync)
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
    if res.get("deleted_files"):
        print(f"File lama dihapus: {len(res['deleted_files'])}")
    if res.get("preserved_files"):
        print(f"Dipertahankan: {', '.join(res['preserved_files'])}")
    if res.get("deps_synced"):
        print("Dependency Python: berhasil disinkronkan (uv sync --frozen).")
    elif res.get("deps_sync_deferred"):
        print("Dependency Python: perubahan terdeteksi, akan disinkronkan setelah updater selesai.")
    elif res.get("deps_error"):
        print(f"PERINGATAN dependency: {res['deps_error']}")
    if res.get("updated"):
        print("")
        if res.get("extension_changed"):
            print("Langkah selanjutnya: buka chrome://extensions -> Reload Verdok -> F5 tab SSCASN.")
        if res.get("server_changed") and not args.no_dep_sync:
            print("Langkah selanjutnya: restart OCR server (tutup & jalankan ulang start.bat / ./start.sh).")
    return 0


if __name__ == "__main__":
    sys.exit(_cli_main())
