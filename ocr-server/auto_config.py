"""
Persistent local JSON configuration for Auto SLTA / Auto S-1 start page URL.
Stored in data/auto_start_url.json so users can edit via Side Panel form or directly in the JSON file.
"""

from __future__ import annotations

import json
import os
import re
import threading
from datetime import datetime
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_CONFIG_PATH = REPO_ROOT / "data" / "auto_start_url.json"
DEFAULT_REKRUTMEN_ID = "2ebb3c23-e7db-11f1-961f-005056b4b9fa"
DEFAULT_START_URL = (
    f"https://verifikasi-sscasn.bkn.go.id/portal/verification/Verifikator/{DEFAULT_REKRUTMEN_ID}"
)

_LOCK = threading.Lock()
_UUID_RE = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
    re.IGNORECASE,
)
_VERIF_PATH_RE = re.compile(
    r"^(/portal/verification/verifikator/[^/?#]+?)(?:/detail(?:[/?#].*)?)?/?$",
    re.IGNORECASE,
)
_REKRUTMEN_ID_RE = re.compile(
    r"/portal/verification/verifikator/([^/?#]+)",
    re.IGNORECASE,
)


def get_config_path() -> Path:
    override = os.environ.get("VERDOK_AUTO_CONFIG_PATH", "").strip()
    return Path(override) if override else DEFAULT_CONFIG_PATH


def extract_rekrutmen_id(url: str) -> str:
    m = _REKRUTMEN_ID_RE.search(str(url or ""))
    return m.group(1).strip() if m else ""


def normalize_auto_start_url(raw: str) -> tuple[str, str]:
    """Validate and normalize a Verifikator start URL (or bare UUID).

    Returns (normalized_url, rekrutmen_id). Empty string is allowed to clear the config.
    Raises ValueError on invalid URLs or non-BKN hosts.
    """
    text = str(raw or "").strip()
    if not text:
        return "", ""

    if _UUID_RE.match(text):
        url = f"https://verifikasi-sscasn.bkn.go.id/portal/verification/Verifikator/{text}"
        return url, text

    if not re.match(r"^https?://", text, re.IGNORECASE):
        if re.match(r"^[a-z0-9.-]+\.bkn\.go\.id(?:/|$)", text, re.IGNORECASE):
            text = f"https://{text}"
        else:
            raise ValueError(
                "URL tidak valid. Masukkan URL lengkap https://verifikasi-sscasn.bkn.go.id/portal/verification/Verifikator/<ID> atau ID UUID saja."
            )

    parsed = urlparse(text)
    scheme = (parsed.scheme or "").lower()
    host = (parsed.hostname or "").lower()
    if scheme not in ("http", "https") or not host:
        raise ValueError("URL harus menggunakan format http:// atau https:// yang valid.")
    if host != "bkn.go.id" and not host.endswith(".bkn.go.id"):
        raise ValueError("Host URL harus berasal dari domain resmi *.bkn.go.id (mis. verifikasi-sscasn.bkn.go.id).")

    path = re.sub(r"/+$", "", parsed.path or "")
    m_verif = _VERIF_PATH_RE.match(path)
    if m_verif:
        path = m_verif.group(1)

    port_part = f":{parsed.port}" if parsed.port else ""
    normalized = f"{scheme}://{host}{port_part}{path}"
    return normalized, extract_rekrutmen_id(normalized)


def _display_file_path(path: Path) -> str:
    try:
        return str(path.resolve().relative_to(REPO_ROOT.resolve()))
    except Exception:
        return str(path)


def load_auto_start_config() -> dict[str, Any]:
    path = get_config_path()
    with _LOCK:
        if path.exists():
            try:
                raw = json.loads(path.read_text(encoding="utf-8"))
                if isinstance(raw, dict):
                    raw_url = str(raw.get("start_url") or "").strip()
                    try:
                        norm_url, rek_id = normalize_auto_start_url(raw_url)
                    except ValueError:
                        norm_url, rek_id = raw_url, extract_rekrutmen_id(raw_url)
                    return {
                        "start_url": norm_url,
                        "rekrutmen_id": rek_id or str(raw.get("rekrutmen_id") or "").strip(),
                        "updated_at": str(raw.get("updated_at") or "").strip(),
                        "file_path": _display_file_path(path),
                        "exists": True,
                    }
            except Exception:
                pass
        return {
            "start_url": DEFAULT_START_URL,
            "rekrutmen_id": DEFAULT_REKRUTMEN_ID,
            "updated_at": "",
            "file_path": _display_file_path(path),
            "exists": False,
        }


def save_auto_start_config(raw_url: str) -> dict[str, Any]:
    norm_url, rek_id = normalize_auto_start_url(raw_url)
    now_iso = datetime.now().astimezone().isoformat(timespec="seconds")
    payload = {
        "start_url": norm_url,
        "rekrutmen_id": rek_id,
        "updated_at": now_iso,
    }
    path = get_config_path()
    with _LOCK:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = path.with_suffix(path.suffix + ".tmp")
        tmp_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        os.replace(tmp_path, path)
    return {
        **payload,
        "file_path": _display_file_path(path),
        "exists": True,
    }
