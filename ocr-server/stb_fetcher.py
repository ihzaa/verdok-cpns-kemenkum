"""
On-demand Data Pelamar Excel fetcher using STB credentials (/etc/bkn-sync-agent.env via SSH).
Strictly by-request (no background polling) and keeps credentials strictly in memory.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import html
import re
import struct
import subprocess
import time
from urllib.parse import parse_qs, urljoin, urlparse

import httpx

BASE_URL = "https://operator-sscasn.bkn.go.id"
DEFAULT_REKRUTMEN_ID = "2ebb3c23-e7db-11f1-961f-005056b4b9fa"


def _parse_env_text(text: str) -> dict[str, str]:
    env: dict[str, str] = {}
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        k = k.strip()
        v = v.strip()
        if len(v) >= 2 and ((v[0] == '"' and v[-1] == '"') or (v[0] == "'" and v[-1] == "'")):
            v = v[1:-1]
        env[k] = v
    return env


def _load_env_from_stb() -> dict[str, str]:
    res = subprocess.run(
        ["ssh", "-o", "ConnectTimeout=8", "stb", "cat /etc/bkn-sync-agent.env"],
        capture_output=True,
        text=True,
        timeout=15,
    )
    if res.returncode != 0:
        raise RuntimeError(f"Gagal membaca konfigurasi dari STB via SSH: {res.stderr.strip()}")
    return _parse_env_text(res.stdout)


def _generate_totp(raw_secret: str) -> str:
    secret = raw_secret.strip()
    if secret.lower().startswith("otpauth://"):
        qs = parse_qs(urlparse(secret).query)
        secret = (qs.get("secret") or [""])[0]
    secret = re.sub(r"\s+", "", secret).upper()
    pad = (-len(secret)) % 8
    key = base64.b32decode(secret + "=" * pad)
    counter = int(time.time() // 30)
    msg = struct.pack(">Q", counter)
    digest = hmac.new(key, msg, hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    code = (struct.unpack(">I", digest[offset : offset + 4])[0] & 0x7FFFFFFF) % 1_000_000
    return f"{code:06d}"


def _extract_form_action(page_html: str, current_url: str) -> str:
    m = re.search(r'<form[^>]*\baction=["\']([^"\']+)["\']', page_html, re.IGNORECASE | re.DOTALL)
    if not m:
        raise RuntimeError("Form login SSO tidak ditemukan.")
    return urljoin(current_url, html.unescape(m.group(1).strip()))


def _extract_kc_error(page_html: str) -> str:
    m = re.search(r'<span[^>]*class=["\'][^"\']*kc-feedback-text[^"\']*["\'][^>]*>(.*?)</span>', page_html, re.IGNORECASE | re.DOTALL)
    if not m:
        return ""
    return re.sub(r"<[^>]+>", "", html.unescape(m.group(1))).strip()


def _login_operator_sscasn(client: httpx.Client, username: str, password: str, totp_secret: str) -> None:
    base_host = urlparse(BASE_URL).netloc.lower()
    r1 = client.get(f"{BASE_URL}/api/auth/start-login")
    if urlparse(str(r1.url)).netloc.lower() == base_host:
        return

    action1 = _extract_form_action(r1.text, str(r1.url))
    r2 = client.post(action1, data={"username": username, "password": password, "credentialId": ""})
    if urlparse(str(r2.url)).netloc.lower() == base_host:
        return

    err = _extract_kc_error(r2.text)
    if err:
        raise RuntimeError(f"Login SSO ditolak: {err}")

    if "kc-otp-login-form" in r2.text or re.search(r'name=["\'](?:otp|totp)["\']', r2.text, re.IGNORECASE):
        action2 = _extract_form_action(r2.text, str(r2.url))
        otp_field = "otp" if re.search(r'name=["\']otp["\']', r2.text, re.IGNORECASE) else "totp"
        code = _generate_totp(totp_secret)
        r3 = client.post(action2, data={otp_field: code})
        if urlparse(str(r3.url)).netloc.lower() == base_host:
            return
        err2 = _extract_kc_error(r3.text)
        if err2:
            raise RuntimeError(f"OTP SSO ditolak: {err2}")
        raise RuntimeError(f"OTP tidak redirect ke {BASE_URL} (berhenti di {r3.url})")

    raise RuntimeError(f"Login SSO tidak selesai (berhenti di {r2.url})")


def _extract_export_rows(decoded: object) -> list[dict]:
    if isinstance(decoded, list):
        return [x for x in decoded if isinstance(x, dict)]
    if isinstance(decoded, dict):
        for path in (("data", "data"), ("data", "rows"), ("data", "list"), ("data",), ("rows",), ("content",)):
            cur = decoded
            for k in path:
                if isinstance(cur, dict) and k in cur:
                    cur = cur[k]
                else:
                    cur = None
                    break
            if isinstance(cur, list):
                return [x for x in cur if isinstance(x, dict)]
    return []


def _find_latest_ready_pelamar(items: list[dict]) -> dict | None:
    for item in items:
        jenis = str(item.get("jenis_data") or item.get("jenis") or item.get("nama") or "").lower()
        status = str(item.get("status") or item.get("status_eksport") or "").lower()
        if ("pelamar" in jenis or not jenis) and ("selesai" in status or status in ("done", "completed", "ready", "1")):
            return item
    return None


def fetch_latest_excel_via_stb(request_fresh: bool = True, poll_timeout: int = 120) -> tuple[str, bytes]:
    """
    Logs into operator-sscasn.bkn.go.id using credentials from STB (/etc/bkn-sync-agent.env),
    requests a fresh Data Pelamar Excel export (or downloads the latest completed one),
    and returns (filename, xlsx_bytes).
    """
    env = _load_env_from_stb()
    username = env.get("BKN_SSO_USERNAME", "")
    password = env.get("BKN_SSO_PASSWORD", "")
    totp_secret = env.get("BKN_TOTP_SECRET", "")
    configured_rek_id = ""
    try:
        import auto_config

        configured_rek_id = str(auto_config.load_auto_start_config().get("rekrutmen_id") or "").strip()
    except Exception:
        configured_rek_id = ""
    rekrutmen_id = env.get("BKN_REKRUTMEN_ID", "") or configured_rek_id or DEFAULT_REKRUTMEN_ID

    if not (username and password and totp_secret):
        raise RuntimeError("Kredensial BKN_SSO_USERNAME/PASSWORD/TOTP_SECRET tidak lengkap di /etc/bkn-sync-agent.env STB.")

    with httpx.Client(follow_redirects=True, timeout=30.0) as client:
        _login_operator_sscasn(client, username, password, totp_secret)

        list_url = f"{BASE_URL}/api/adminIns/eksport/list"
        r_list = client.get(list_url, params={"limit": 10, "offset": 0, "jenis": "data", "rekrutmen_id": rekrutmen_id})
        if r_list.status_code != 200:
            raise RuntimeError(f"Ambil daftar unduhan gagal (HTTP {r_list.status_code}): {r_list.text[:200]}")

        existing = _extract_export_rows(r_list.json())
        prev_top_id = str(existing[0].get("id", "")) if existing else ""

        chosen = None
        if request_fresh:
            r_req = client.post(
                f"{BASE_URL}/api/adminIns/eksport/data_pelamar",
                files={"rekrutmen_id": (None, rekrutmen_id)},
            )
            if r_req.status_code in (200, 201, 202):
                deadline = time.time() + poll_timeout
                while time.time() < deadline:
                    time.sleep(3)
                    rp = client.get(list_url, params={"limit": 10, "offset": 0, "jenis": "data", "rekrutmen_id": rekrutmen_id})
                    if rp.status_code == 200:
                        rows = _extract_export_rows(rp.json())
                        ready = _find_latest_ready_pelamar(rows)
                        if ready and (not prev_top_id or str(ready.get("id", "")) != prev_top_id):
                            chosen = ready
                            break

        if chosen is None:
            chosen = _find_latest_ready_pelamar(existing)

        if not chosen or not chosen.get("id"):
            raise RuntimeError("Tidak ada file Data Pelamar berstatus Selesai yang bisa diunduh.")

        doc_id = str(chosen["id"])
        r_dl = client.get(f"{BASE_URL}/api/adminIns/eksport/getDocById", params={"id": doc_id}, timeout=60.0)
        if r_dl.status_code != 200 or len(r_dl.content) < 500 or r_dl.content[:2] != b"PK":
            raise RuntimeError(f"Gagal mengunduh file Excel (HTTP {r_dl.status_code}): {r_dl.text[:200]}")

        ts = time.strftime("%Y%m%d_%H%M%S")
        return f"STB_sscasn_pelamar_{ts}.xlsx", r_dl.content
