"""
Online BAN-PT Bianglala & LAM Accreditation Directory Lookup (CPNS Kemenkum 2026).

Used ONLY for private higher education institutions (PTS) on S-1 Formasi Umum
applications when neither an attached Accreditation SS/Certificate nor strong
inline accreditation text is present on the Transcript PDF.

BAN-PT Bianglala (`https://service.banpt.or.id/bianglala/`) is the official
centralized BAN-PT directory that aggregates BOTH institution (PT) and study
program (Prodi) accreditation histories — including programs accredited by
Lembaga Akreditasi Mandiri (LAM-PTKes, LAMDIK, LAMEMBA, LAMINFOKOM, LAM Teknik,
LAMSAMA, etc.).

Design guarantees:
- Thread-safe in-memory + persistent disk TTL cache (`data/banpt_cache.json`:
  10d for accreditation records, 30m for empty responses) so repeated campus
  lookups stay <1ms even across server restarts.
- Lazy HTTP client initialization so full cache hits never allocate sockets/TLS.
- Strict short network timeouts so slow/offline portals never stall verification.
- Conservative TMS policy: never auto-TMS when data is ambiguous, possibly
  recently renewed at a LAM, or inside Bianglala's SK-date conversion window;
  fall back to `manual_check` (WARN) with direct BAN-PT & LAM portal links.
"""

from __future__ import annotations

import json
import os
import re
import sys
import threading
import time
from pathlib import Path
from typing import Any, Callable

import httpx

from ptn_registry import is_official_state_kode_pt, normalize_pt_name

BIANGLALA_BASE_URL = "https://service.banpt.or.id/bianglala"
BIANGLALA_PORTAL_URL = f"{BIANGLALA_BASE_URL}/bianglala.php"
BANPT_DIR_PRODI_URL = "https://banpt.or.id/direktori/prodi/pencarian_prodi.php"
PDDIKTI_URL = "https://pddikti.kemdiktisaintek.go.id/"

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_CACHE_PATH = REPO_ROOT / "data" / "banpt_cache.json"
_DISK_CACHE_VERSION = 1

_CACHE_TTL_SECONDS = 10 * 24 * 3600
_EMPTY_CACHE_TTL_SECONDS = 30 * 60
_CACHE_MAX_ITEMS = 4096
_TOTAL_LOOKUP_BUDGET_SECONDS = 6.5
_HTTP_TIMEOUT = httpx.Timeout(connect=3.0, read=4.0, write=3.0, pool=3.0)

_POSITIVE_GRADE_RE = re.compile(
    r"^(?:unggul|baik\s+sekali|baik|sangat\s+baik|[abc]|terakreditasi(?:\s+(?:unggul|sementara|pertama|minimum))?|\d+(?:[.,]\d+)?)$",
    re.IGNORECASE,
)
_NEGATIVE_GRADE_RE = re.compile(
    r"(?:tidak\s+terakreditasi|belum\s+terakreditasi|tidak\s+memenuhi\s+syarat|dicabut|ditolak|^\s*(?:tm|-)\s*$)",
    re.IGNORECASE,
)
_ISO_DATE_RE = re.compile(r"^(\d{4})-(\d{2})-(\d{2})$")

_PT_ABBREV_EXPANSIONS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"^stie\b", re.IGNORECASE), "Sekolah Tinggi Ilmu Ekonomi"),
    (re.compile(r"^stih\b", re.IGNORECASE), "Sekolah Tinggi Ilmu Hukum"),
    (re.compile(r"^stmik\b", re.IGNORECASE), "Sekolah Tinggi Manajemen Informatika"),
    (re.compile(r"^stikes\b", re.IGNORECASE), "Sekolah Tinggi Ilmu Kesehatan"),
    (re.compile(r"^stkip\b", re.IGNORECASE), "Sekolah Tinggi Keguruan Dan Ilmu Pendidikan"),
    (re.compile(r"^stai\b", re.IGNORECASE), "Sekolah Tinggi Agama Islam"),
    (re.compile(r"^stisip\b", re.IGNORECASE), "Sekolah Tinggi Ilmu Sosial Dan Ilmu Politik"),
    (re.compile(r"^stia\b", re.IGNORECASE), "Sekolah Tinggi Ilmu Administrasi"),
    (re.compile(r"^stt\b", re.IGNORECASE), "Sekolah Tinggi Teknologi"),
    (re.compile(r"^univ\.?\b", re.IGNORECASE), "Universitas"),
)

_LAM_PORTALS: tuple[tuple[re.Pattern[str], str, str], ...] = (
    (
        re.compile(
            r"\b(?:ekonomi|manajemen|akuntansi|bisnis|keuangan|perbankan|kewirausahaan|perpajakan|pembangunan)\b",
            re.IGNORECASE,
        ),
        "LAMEMBA",
        "https://lamemba.or.id/hasil-akreditasi/",
    ),
    (
        re.compile(
            r"\b(?:informatika|komputer|sistem\s+informasi|teknologi\s+informasi|rekayasa\s+perangkat\s+lunak|"
            r"sains\s+data|data\s+science|cyber|siber|ilmu\s+komputer|sistem\s+komputer|manajemen\s+informatika)\b",
            re.IGNORECASE,
        ),
        "LAM INFOKOM",
        "https://laminfokom.or.id/official/data-akreditasi-1.html",
    ),
    (
        re.compile(
            r"\b(?:teknik|arsitektur|perencanaan\s+wilayah|geodesi|geologi|metalurgi|pertambangan|"
            r"perminyakan|perkapalan|penerbangan|dirgantara|mekatronika|biomedis)\b",
            re.IGNORECASE,
        ),
        "LAM Teknik",
        "https://lamteknik.or.id/",
    ),
    (
        re.compile(
            r"\b(?:pendidikan|keguruan|pgsd|pgpaud|bimbingan\s+dan\s+konseling|tadris|tarbiyah)\b",
            re.IGNORECASE,
        ),
        "LAMDIK",
        "https://lamdik.or.id/hasil-akreditasi/",
    ),
    (
        re.compile(
            r"\b(?:kedokteran|keperawatan|kebidanan|farmasi|kesehatan\s+masyarakat|gizi|fisioterapi|"
            r"analis\s+kesehatan|rekam\s+medis|radiologi|kesehatan\s+lingkungan|psikologi\s+klinis)\b",
            re.IGNORECASE,
        ),
        "LAM-PTKes",
        "https://lamptkes.org/Tampil-Database-Hasil-Akreditasi",
    ),
    (
        re.compile(
            r"\b(?:matematika|fisika|kimia|biologi|statistika|geofisika|astronomi|aktuaria|sains\s+alam)\b",
            re.IGNORECASE,
        ),
        "LAMSAMA",
        "https://lamsama.or.id/pencarian-data-akreditasi/",
    ),
)

_CACHE_LOCK = threading.Lock()
_JSON_CACHE: dict[tuple[str, tuple[tuple[str, str], ...]], tuple[float, Any]] = {}
_DISK_LOADED = False
_LOADED_CACHE_PATH: Path | None = None


def _get_disk_cache_path() -> Path | None:
    """Return persistent JSON cache path, or None when disabled in unit tests."""
    override = os.environ.get("VERDOK_BANPT_CACHE_PATH", "").strip()
    if override:
        if override.lower() in ("0", "none", "off", "false"):
            return None
        return Path(override)
    if "unittest" in sys.modules or "pytest" in sys.modules:
        return None
    return DEFAULT_CACHE_PATH


def _cache_ttl_for_data(data: Any) -> int:
    if isinstance(data, list) and len(data) == 0:
        return _EMPTY_CACHE_TTL_SECONDS
    return _CACHE_TTL_SECONDS


def _make_cache_key(endpoint: str, params: dict[str, str]) -> tuple[str, tuple[tuple[str, str], ...]]:
    norm_params = tuple(
        sorted(
            (str(k).strip().lower(), re.sub(r"\s+", " ", str(v)).strip().lower())
            for k, v in params.items()
        )
    )
    return (str(endpoint), norm_params)


def _is_cache_entry_fresh(ts: float, data: Any, now: float) -> bool:
    if ts > now + 60:
        return False
    return (now - ts) < _cache_ttl_for_data(data)


def _ensure_disk_cache_loaded() -> None:
    global _DISK_LOADED, _LOADED_CACHE_PATH
    path = _get_disk_cache_path()
    with _CACHE_LOCK:
        if _DISK_LOADED and _LOADED_CACHE_PATH == path:
            return
        _LOADED_CACHE_PATH = path
        _DISK_LOADED = True
        if path is None or not path.exists():
            return
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            return
        if not isinstance(raw, dict) or raw.get("version") != _DISK_CACHE_VERSION:
            return
        entries = raw.get("entries")
        if not isinstance(entries, list):
            return
        now = time.time()
        for entry in entries:
            if not isinstance(entry, dict):
                continue
            endpoint = str(entry.get("endpoint") or "").strip()
            params_raw = entry.get("params")
            ts_raw = entry.get("ts")
            if not endpoint or not isinstance(params_raw, list) or not isinstance(ts_raw, (int, float)):
                continue
            data = entry.get("data")
            ts = float(ts_raw)
            if not _is_cache_entry_fresh(ts, data, now):
                continue
            norm_params = tuple(
                sorted(
                    (str(pair[0]).strip().lower(), re.sub(r"\s+", " ", str(pair[1])).strip().lower())
                    for pair in params_raw
                    if isinstance(pair, (list, tuple)) and len(pair) == 2
                )
            )
            key = (endpoint, norm_params)
            existing = _JSON_CACHE.get(key)
            if existing is None or ts > existing[0]:
                _JSON_CACHE[key] = (ts, data)
        if len(_JSON_CACHE) > _CACHE_MAX_ITEMS:
            newest = sorted(_JSON_CACHE.items(), key=lambda kv: kv[1][0], reverse=True)[:_CACHE_MAX_ITEMS]
            _JSON_CACHE.clear()
            _JSON_CACHE.update(newest)


def _save_disk_cache() -> None:
    path = _get_disk_cache_path()
    if path is None:
        return
    now = time.time()
    with _CACHE_LOCK:
        entries = []
        for (endpoint, norm_params), (ts, data) in _JSON_CACHE.items():
            if not _is_cache_entry_fresh(ts, data, now):
                continue
            entries.append({
                "endpoint": endpoint,
                "params": [[k, v] for k, v in norm_params],
                "ts": round(ts, 3),
                "data": data,
            })
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = path.with_suffix(path.suffix + ".tmp")
        tmp_path.write_text(
            json.dumps({"version": _DISK_CACHE_VERSION, "entries": entries}, ensure_ascii=False),
            encoding="utf-8",
        )
        os.replace(tmp_path, path)
    except Exception:
        pass


def clear_lookup_cache(delete_disk: bool = False) -> None:
    """Clear the Bianglala lookup cache (in-memory, and optionally on-disk file)."""
    global _DISK_LOADED, _LOADED_CACHE_PATH
    with _CACHE_LOCK:
        _JSON_CACHE.clear()
        _DISK_LOADED = False
        _LOADED_CACHE_PATH = None
    if delete_disk:
        path = _get_disk_cache_path()
        if path is not None and path.exists():
            try:
                path.unlink()
            except Exception:
                pass


def build_portal_links(prodi_name: str = "", pt_name: str = "") -> list[dict[str, str]]:
    """Return clickable official BAN-PT, relevant LAM, and PDDIKTI links for manual cross-check."""
    links: list[dict[str, str]] = [
        {"label": "Bianglala BAN-PT", "url": BIANGLALA_PORTAL_URL},
        {"label": "Direktori BAN-PT", "url": BANPT_DIR_PRODI_URL},
    ]
    seen_labels = {x["label"] for x in links}
    prodi_s = str(prodi_name or "").strip()
    if prodi_s:
        for pat, label, url in _LAM_PORTALS:
            if pat.search(prodi_s) and label not in seen_labels:
                links.append({"label": label, "url": url})
                seen_labels.add(label)
    links.append({"label": "PDDIKTI", "url": PDDIKTI_URL})
    return links


def _shift_iso_years(iso: str, delta_years: int) -> str:
    m = _ISO_DATE_RE.match(iso or "")
    if not m:
        return ""
    base_y = int(m.group(1))
    if base_y < 1950 or base_y > 2100:
        return ""
    y = base_y + delta_years
    mo = int(m.group(2))
    d = int(m.group(3))
    if mo == 2 and d == 29 and not (y % 4 == 0 and (y % 100 != 0 or y % 400 == 0)):
        d = 28
    return f"{y:04d}-{mo:02d}-{d:02d}"


def _clean_iso(raw: Any) -> str:
    s = str(raw or "").strip()[:10]
    return s if _ISO_DATE_RE.match(s) else ""


def _classify_grade(peringkat: Any) -> str:
    p = re.sub(r"\s+", " ", str(peringkat or "")).strip()
    if not p or _NEGATIVE_GRADE_RE.search(p):
        return "negative"
    if _POSITIVE_GRADE_RE.match(p):
        return "positive"
    if "terakreditasi" in p.lower() and not _NEGATIVE_GRADE_RE.search(p):
        return "positive"
    return "unknown"


def _norm_prodi_simple(s: str) -> str:
    s = str(s or "").upper()
    s = re.sub(r"\b(?:S-?1|S-?2|S-?3|D-?IV|D-?III|D4|D3|SARJANA|STRATA\s*[12]|PROGRAM\s+STUDI|PRODI)\b", " ", s)
    s = s.replace("&", " DAN ")
    s = re.sub(r"[^A-Z0-9\s]", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def _prodi_name_matches(a: str, b: str) -> bool:
    na = _norm_prodi_simple(a)
    nb = _norm_prodi_simple(b)
    if not na or not nb:
        return False
    if na == nb or na.replace(" ", "") == nb.replace(" ", ""):
        return True
    # Official CPNS Hukum <-> Ilmu Hukum synonym
    if {na, nb} == {"HUKUM", "ILMU HUKUM"}:
        return True
    return False


def _make_cached_http_fetcher(
    deadline: float,
    stats: dict[str, Any] | None = None,
) -> tuple[Callable[[str, dict[str, str]], Any], Callable[[], None]]:
    """Return `(fetcher, cleanup)` with lazy `httpx.Client` creation and persistent TTL cache."""
    state: dict[str, Any] = {"client": None, "dirty": False}

    def _get_json(endpoint: str, params: dict[str, str]) -> Any:
        _ensure_disk_cache_loaded()
        cache_key = _make_cache_key(endpoint, params)
        now = time.time()
        with _CACHE_LOCK:
            hit = _JSON_CACHE.get(cache_key)
            if hit is not None and _is_cache_entry_fresh(hit[0], hit[1], now):
                if stats is not None:
                    stats["cache_hits"] += 1
                return hit[1]

        remaining = deadline - time.monotonic()
        if remaining <= 0.25:
            raise TimeoutError("Batas waktu cek online BAN-PT Bianglala terlampaui")

        client = state["client"]
        if client is None:
            client = httpx.Client(
                timeout=_HTTP_TIMEOUT,
                follow_redirects=True,
                verify=False,
                headers={"User-Agent": "Mozilla/5.0 (compatible; VerdokCPNS/2026)"},
            )
            state["client"] = client

        per_req_timeout = httpx.Timeout(
            connect=min(3.0, remaining),
            read=min(4.0, remaining),
            write=min(3.0, remaining),
            pool=min(3.0, remaining),
        )
        url = f"{BIANGLALA_BASE_URL}/{endpoint}"
        if stats is not None:
            stats["http_calls"] += 1
        resp = client.get(url, params=params, timeout=per_req_timeout)
        resp.raise_for_status()
        text = resp.text.strip()
        data = resp.json() if text else []

        with _CACHE_LOCK:
            if len(_JSON_CACHE) >= _CACHE_MAX_ITEMS:
                oldest = sorted(_JSON_CACHE.items(), key=lambda kv: kv[1][0])[: _CACHE_MAX_ITEMS // 4]
                for k, _ in oldest:
                    _JSON_CACHE.pop(k, None)
            _JSON_CACHE[cache_key] = (time.time(), data)
            state["dirty"] = True
        return data

    def _cleanup() -> None:
        client = state["client"]
        if client is not None:
            state["client"] = None
            try:
                client.close()
            except Exception:
                pass
        if state["dirty"]:
            state["dirty"] = False
            _save_disk_cache()

    return _get_json, _cleanup


def _build_pt_search_terms(pt_name: str) -> list[str]:
    clean = re.sub(r"\s+", " ", str(pt_name or "")).strip()
    if not clean:
        return []
    terms: list[str] = []

    def _add(val: str) -> None:
        v = re.sub(r"\s+", " ", val).strip(" ,.-")
        if len(v) >= 4 and v.lower() not in {t.lower() for t in terms}:
            terms.append(v)

    _add(clean)
    if "," in clean:
        _add(clean.split(",", 1)[0])
    no_paren = re.sub(r"\([^)]*\)", " ", clean)
    _add(no_paren)
    for pat, repl in _PT_ABBREV_EXPANSIONS:
        if pat.search(clean):
            _add(pat.sub(repl, clean, count=1))
            break
    return terms[:4]


def _match_bianglala_pts(
    pt_name: str,
    http_get_json: Callable[[str, dict[str, str]], Any],
) -> tuple[str, str, list[str]]:
    """Return `(matched_kode, matched_display_name, bianglala_pt_entries)` for `pt_name`."""
    target_norm = normalize_pt_name(pt_name)
    target_head = normalize_pt_name(pt_name.split(",", 1)[0]) if "," in pt_name else target_norm
    if not target_norm:
        return "", "", []

    all_candidates: list[str] = []
    seen_raw: set[str] = set()
    for term in _build_pt_search_terms(pt_name):
        raw_list = http_get_json("searchPT.php", {"term": term})
        if not isinstance(raw_list, list):
            continue
        for item in raw_list:
            s = str(item or "").strip()
            if s and " - " in s and s not in seen_raw:
                seen_raw.add(s)
                all_candidates.append(s)
        # Stop early once we already have an exact normalized PT match
        if any(
            normalize_pt_name(c.split(" - ", 1)[1]) in (target_norm, target_head)
            or normalize_pt_name(c.split(" - ", 1)[1].split(",", 1)[0]) in (target_norm, target_head)
            for c in all_candidates
        ):
            break

    exact_matches: list[tuple[str, str, str]] = []
    for item in all_candidates:
        kode, raw_name = item.split(" - ", 1)
        kode = kode.strip()
        raw_name = re.sub(r"^(?:\d{6}\s*-\s*)+", "", raw_name).strip()
        n_full = normalize_pt_name(raw_name)
        n_head = normalize_pt_name(raw_name.split(",", 1)[0]) if "," in raw_name else n_full
        if n_full in (target_norm, target_head) or n_head in (target_norm, target_head):
            exact_matches.append((kode, raw_name, item))

    if not exact_matches:
        return "", "", []

    # Group by kode_pt; prefer exact full-name matches (without city stripping), no comma suffix,
    # and higher/newer kode_pt (e.g. migrated PTS kode_pt 043069 -> 043325 in Bianglala).
    exact_matches.sort(
        key=lambda t: (
            0 if normalize_pt_name(t[1]) == target_norm else 1,
            0 if "," not in t[1] else 1,
            -(int(t[0]) if t[0].isdigit() else -1),
            t[0],
        )
    )
    primary_kode = exact_matches[0][0]
    primary_raw_name = exact_matches[0][1]
    primary_name = primary_raw_name.split(",", 1)[0].strip()
    primary_norm = normalize_pt_name(primary_raw_name)
    primary_prefix = primary_kode[:2] if len(primary_kode) >= 2 and primary_kode[:2].isdigit() else ""
    primary_city = normalize_pt_name(primary_raw_name.split(",", 1)[1]) if "," in primary_raw_name else ""

    # Collect entries sharing primary_kode (e.g. "031016 - Univ X" & "031016 - Univ X, Jakarta"),
    # PLUS alternate kode_pt entries that represent the SAME campus after a kode_pt migration/merger
    # (exact same full normalized name, same 2-digit LLDIKTI prefix, and no conflicting city suffix).
    entries: list[str] = []
    seen_entries: set[str] = set()
    for kode, raw_name, item in exact_matches:
        if item in seen_entries:
            continue
        same_kode = kode == primary_kode
        kode_prefix = kode[:2] if len(kode) >= 2 and kode[:2].isdigit() else ""
        item_city = normalize_pt_name(raw_name.split(",", 1)[1]) if "," in raw_name else ""
        same_campus_alt_kode = (
            bool(primary_prefix)
            and kode_prefix == primary_prefix
            and normalize_pt_name(raw_name) == primary_norm
            and (not primary_city or not item_city or item_city == primary_city)
        )
        if same_kode or same_campus_alt_kode:
            seen_entries.add(item)
            entries.append(item)
    return primary_kode, primary_name, entries[:4]


def _parse_bianglala_rows(raw_rows: Any) -> list[dict[str, str]]:
    if not isinstance(raw_rows, list):
        return []
    out: list[dict[str, str]] = []
    seen: set[tuple[str, str, str, str, str]] = set()
    for row in raw_rows:
        if not isinstance(row, (list, tuple)) or len(row) < 6:
            continue
        pt_col = str(row[0] or "").strip()
        item_col = str(row[1] or "").strip()
        jenjang_col = str(row[2] or "").strip()
        tgl_sk = _clean_iso(row[3])
        peringkat = re.sub(r"\s+", " ", str(row[4] or "")).strip()
        kedaluwarsa = _clean_iso(row[5])
        aktif = str(row[6] or "").strip() if len(row) > 6 else ""
        key = (item_col.lower(), jenjang_col.upper(), tgl_sk, peringkat.upper(), kedaluwarsa)
        if key in seen:
            continue
        seen.add(key)
        out.append({
            "pt": pt_col,
            "item": item_col,
            "jenjang": jenjang_col,
            "tgl_sk": tgl_sk,
            "peringkat": peringkat,
            "kedaluwarsa": kedaluwarsa,
            "aktif": aktif,
            "grade_kind": _classify_grade(peringkat),
        })
    out.sort(key=lambda r: (r["tgl_sk"] or "9999-99-99", r["kedaluwarsa"] or "9999-99-99"))
    return out


def _evaluate_rows_for_graduation(
    rows: list[dict[str, str]],
    tgl_lulus: str,
    tahun_lulus: str,
) -> dict[str, Any]:
    """Evaluate a list of Bianglala rows (PT or Prodi) against graduation date/year."""
    if not rows:
        return {"status": "empty", "matched_row": None, "detail": ""}

    exact_date = _clean_iso(tgl_lulus)
    yr = ""
    if exact_date:
        yr = exact_date[:4]
    else:
        m_yr = re.search(r"\b((?:19|20)\d{2})\b", str(tahun_lulus or ""))
        if m_yr:
            yr = m_yr.group(1)

    if not exact_date and not yr:
        return {"status": "no_grad_date", "matched_row": None, "detail": "Tanggal/tahun kelulusan kosong."}

    # Exclude sentinel expiry dates (e.g. "9999-01-01") when row is no longer active so a
    # superseded record cannot falsely cover later "Tidak Terakreditasi" periods.
    pos_rows = [
        r
        for r in rows
        if r["grade_kind"] == "positive"
        and r["tgl_sk"]
        and r["kedaluwarsa"]
        and not (r["kedaluwarsa"] >= "9000-01-01" and r["aktif"].strip().lower() != "ya")
    ]
    neg_rows = [r for r in rows if r["grade_kind"] == "negative"]

    # 1. Exact YYYY-MM-DD evaluation
    if exact_date:
        for r in pos_rows:
            if r["tgl_sk"] <= exact_date <= r["kedaluwarsa"]:
                return {
                    "status": "valid",
                    "matched_row": r,
                    "detail": f"Peringkat {r['peringkat']} ({r['tgl_sk']} s.d. {r['kedaluwarsa']})",
                }

        # Check Jeda Akreditasi (strictly between two positive SK periods, with no explicit
        # negative SK interrupting the gap between max_end and nxt["tgl_sk"]).
        if len(pos_rows) >= 2:
            sorted_pos = sorted(pos_rows, key=lambda r: (r["tgl_sk"], r["kedaluwarsa"]))
            max_end = sorted_pos[0]["kedaluwarsa"]
            prev_row = sorted_pos[0]
            for nxt in sorted_pos[1:]:
                if max_end < exact_date < nxt["tgl_sk"]:
                    has_neg_in_gap = any(
                        (nr["tgl_sk"] and max_end < nr["tgl_sk"] < nxt["tgl_sk"])
                        or (nr["kedaluwarsa"] and max_end < nr["kedaluwarsa"] < nxt["tgl_sk"])
                        or (
                            nr["tgl_sk"]
                            and nr["tgl_sk"] <= exact_date
                            and (not nr["kedaluwarsa"] or exact_date <= nr["kedaluwarsa"])
                        )
                        for nr in neg_rows
                    )
                    if not has_neg_in_gap:
                        return {
                            "status": "jeda",
                            "matched_row": prev_row,
                            "detail": (
                                f"Jeda akreditasi sah antara SK {prev_row['peringkat']} (s.d. {max_end}) "
                                f"dan SK {nxt['peringkat']} (mulai {nxt['tgl_sk']})"
                            ),
                        }
                if nxt["kedaluwarsa"] > max_end:
                    max_end = nxt["kedaluwarsa"]
                    prev_row = nxt

        # Check Bianglala SK-date conversion ambiguity (*tgl_sk tidak selalu sama dengan tgl mulai berlaku)
        for r in pos_rows:
            est_start = _shift_iso_years(r["kedaluwarsa"], -5)
            if est_start and est_start <= exact_date < r["tgl_sk"]:
                return {
                    "status": "conversion_ambiguous",
                    "matched_row": r,
                    "detail": (
                        f"SK {r['peringkat']} tercatat {r['tgl_sk']} s.d. {r['kedaluwarsa']} "
                        f"(Tanggal SK Bianglala tidak selalu sama dengan tanggal mulai berlaku — cek manual)."
                    ),
                }

        # Check explicit negative rating covering exact_date
        for r in neg_rows:
            s = r["tgl_sk"]
            e = r["kedaluwarsa"]
            if (s and e and s <= exact_date <= e) or (s and not e and s <= exact_date):
                return {
                    "status": "explicit_tms",
                    "matched_row": r,
                    "detail": f"Tercatat '{r['peringkat']}' ({s or '-'} s.d. {e or '-'})",
                }

        if pos_rows:
            latest_end = max(r["kedaluwarsa"] for r in pos_rows)
            earliest_start = min(r["tgl_sk"] for r in pos_rows)
            earliest_est = min(_shift_iso_years(r["kedaluwarsa"], -5) or r["tgl_sk"] for r in pos_rows)
            if exact_date > latest_end:
                return {
                    "status": "after_latest_expiry",
                    "matched_row": pos_rows[-1],
                    "detail": f"SK terakhir tercatat s.d. {latest_end} (lulus {exact_date}; cek pembaruan di BAN-PT/LAM).",
                }
            if exact_date < earliest_start and exact_date < earliest_est:
                return {
                    "status": "before_first_sk",
                    "matched_row": pos_rows[0],
                    "detail": f"Belum ada SK akreditasi pada {exact_date} (SK pertama tercatat mulai {earliest_start}).",
                }

        return {"status": "unverified", "matched_row": None, "detail": "Riwayat akreditasi tidak mencakup tanggal kelulusan."}

    # 2. Year-only fallback (strictly verified ONLY if full year YYYY-01-01..YYYY-12-31 is covered)
    y_start = f"{yr}-01-01"
    y_end = f"{yr}-12-31"
    for r in pos_rows:
        if r["tgl_sk"] <= y_start and y_end <= r["kedaluwarsa"]:
            return {
                "status": "valid_full_year",
                "matched_row": r,
                "detail": f"Peringkat {r['peringkat']} ({r['tgl_sk']} s.d. {r['kedaluwarsa']}, mencakup penuh tahun {yr})",
            }
    if len(pos_rows) >= 2:
        sorted_pos = sorted(pos_rows, key=lambda r: (r["tgl_sk"], r["kedaluwarsa"]))
        max_end = sorted_pos[0]["kedaluwarsa"]
        prev_row = sorted_pos[0]
        for nxt in sorted_pos[1:]:
            if max_end < y_start and y_end < nxt["tgl_sk"]:
                has_neg_in_gap = any(
                    (nr["tgl_sk"] and max_end < nr["tgl_sk"] < nxt["tgl_sk"])
                    or (nr["kedaluwarsa"] and max_end < nr["kedaluwarsa"] < nxt["tgl_sk"])
                    or (
                        nr["tgl_sk"]
                        and nr["tgl_sk"] <= y_end
                        and (not nr["kedaluwarsa"] or y_start <= nr["kedaluwarsa"])
                    )
                    for nr in neg_rows
                )
                if not has_neg_in_gap:
                    return {
                        "status": "jeda_full_year",
                        "matched_row": prev_row,
                        "detail": f"Jeda akreditasi sah mencakup penuh tahun {yr} ({max_end} s.d. {nxt['tgl_sk']})",
                    }
            if nxt["kedaluwarsa"] > max_end:
                max_end = nxt["kedaluwarsa"]
                prev_row = nxt

    for r in pos_rows:
        if r["tgl_sk"][:4] <= yr <= r["kedaluwarsa"][:4]:
            return {
                "status": "partial_year_check",
                "matched_row": r,
                "detail": f"SK {r['peringkat']} ({r['tgl_sk']} s.d. {r['kedaluwarsa']}) beririsan dengan tahun {yr} — cek tanggal lulus eksak.",
            }
    if pos_rows and yr > max(r["kedaluwarsa"][:4] for r in pos_rows):
        latest_end = max(r["kedaluwarsa"] for r in pos_rows)
        return {
            "status": "after_latest_expiry",
            "matched_row": pos_rows[-1],
            "detail": f"SK terakhir tercatat s.d. {latest_end} (lulus {yr}; cek pembaruan di BAN-PT/LAM).",
        }
    return {"status": "unverified", "matched_row": None, "detail": f"Riwayat akreditasi untuk tahun {yr} perlu dicek manual."}


def _fetch_prodi_rows(
    pt_entries: list[str],
    prodi_name: str,
    http_get_json: Callable[[str, dict[str, str]], Any],
) -> tuple[str, list[dict[str, str]]]:
    """Find matching S-1 Program Studi in Bianglala and return `(matched_ps_label, rows)`."""
    prodi_core = _norm_prodi_simple(prodi_name)
    if not prodi_core:
        return "", []

    search_terms = [prodi_core.title()]
    if prodi_core == "ILMU HUKUM":
        search_terms.append("Hukum")
    elif prodi_core == "HUKUM":
        search_terms.append("Ilmu Hukum")
    # Also try shortest distinctive keyword if multi-word search yields nothing
    words = [w for w in prodi_core.split() if len(w) >= 4]
    if len(words) >= 2:
        search_terms.append(words[-1].title())

    matched_ps_pairs: list[tuple[str, str]] = []  # (pt_entry, ps_entry)
    seen_pairs: set[tuple[str, str]] = set()

    for pt_entry in pt_entries:
        found_for_pt = False
        for term in search_terms:
            raw_ps = http_get_json("searchPS.php", {"pt": pt_entry, "term": term})
            if not isinstance(raw_ps, list):
                continue
            for item in raw_ps:
                s = str(item or "").strip()
                if not s or " - " not in s:
                    continue
                _, rest = s.split(" - ", 1)
                rest = rest.strip()
                m_j = re.match(r"^(S-?1|Sarjana)\s+(.+)$", rest, re.IGNORECASE)
                if not m_j:
                    continue
                ps_name = m_j.group(2).strip()
                if _prodi_name_matches(ps_name, prodi_name):
                    pair = (pt_entry, s)
                    if pair not in seen_pairs:
                        seen_pairs.add(pair)
                        matched_ps_pairs.append(pair)
                        found_for_pt = True
            if found_for_pt:
                break

    if not matched_ps_pairs:
        return "", []

    all_raw: list[Any] = []
    for pt_entry, ps_entry in matched_ps_pairs[:3]:
        raw_hist = http_get_json("riakps.php", {"pt": pt_entry, "ps": ps_entry})
        if isinstance(raw_hist, list):
            all_raw.extend(raw_hist)

    return matched_ps_pairs[0][1], _parse_bianglala_rows(all_raw)


def _compact_rows(rows: list[dict[str, str]], limit: int = 4) -> list[dict[str, str]]:
    return [
        {
            "item": r["item"],
            "jenjang": r["jenjang"],
            "tgl_sk": r["tgl_sk"],
            "peringkat": r["peringkat"],
            "kedaluwarsa": r["kedaluwarsa"],
            "aktif": r["aktif"],
        }
        for r in rows[-limit:]
    ]


def lookup_banpt_lam(
    pt_name: str,
    prodi_name: str = "",
    tgl_lulus: str = "",
    tahun_lulus: str = "",
    *,
    http_get_json: Callable[[str, dict[str, str]], Any] | None = None,
    include_rows: bool = False,
) -> dict[str, Any]:
    """Look up a private university's PT and S-1 Prodi accreditation history in BAN-PT Bianglala (including LAM data).

    Returns a structured dict with:
      - `status`: `"verified_ms"` | `"verified_ptn"` | `"unaccredited_tms"` | `"manual_check"` | `"not_found"` | `"error"`
      - `source`: human-readable source label
      - `detail`: concise Indonesian explanation for the verifier
      - `kode_pt`, `matched_pt`, `matched_prodi`
      - `pt_eval`, `prodi_eval`
      - `pt_rows`, `prodi_rows` (compact summaries)
      - `links`: clickable BAN-PT / LAM / PDDIKTI URLs
      - `exact_date_verified`: bool
    """
    links = build_portal_links(prodi_name=prodi_name, pt_name=pt_name)
    base_result: dict[str, Any] = {
        "status": "not_found",
        "source": "BAN-PT Bianglala",
        "detail": "",
        "kode_pt": "",
        "matched_pt": "",
        "matched_prodi": "",
        "pt_eval": "empty",
        "prodi_eval": "empty",
        "pt_rows": [],
        "prodi_rows": [],
        "links": links,
        "exact_date_verified": False,
    }

    clean_pt = re.sub(r"\s+", " ", str(pt_name or "")).strip()
    if not clean_pt:
        base_result["status"] = "manual_check"
        base_result["detail"] = "Nama Perguruan Tinggi kosong — tidak bisa cek otomatis ke BAN-PT/LAM."
        return base_result

    cache_stats: dict[str, Any] = {"cache_hits": 0, "http_calls": 0}
    cleanup_fn: Callable[[], None] | None = None
    try:
        if http_get_json is not None:
            fetcher = http_get_json
        else:
            fetcher, cleanup_fn = _make_cached_http_fetcher(
                time.monotonic() + _TOTAL_LOOKUP_BUDGET_SECONDS,
                stats=cache_stats,
            )
        kode_pt, matched_pt, pt_entries = _match_bianglala_pts(clean_pt, fetcher)
        if not pt_entries:
            base_result["status"] = "not_found"
            base_result["detail"] = (
                f"Perguruan Tinggi \"{clean_pt}\" tidak ditemukan eksak pada direktori BAN-PT Bianglala. "
                "Cek manual di BAN-PT / LAM / PDDIKTI."
            )
            return base_result

        base_result["kode_pt"] = kode_pt
        base_result["matched_pt"] = matched_pt

        # Bonus confirmation: if Bianglala's official PDDIKTI kode_pt proves this is a state PTN/PTKIN/PTKN/PTKL
        # (only when every matched kode_pt agrees so a namesake PTS is never promoted to PTN).
        matched_kodes = [e.split(" - ", 1)[0].strip() for e in pt_entries if " - " in e]
        if (
            not include_rows
            and matched_kodes
            and all(is_official_state_kode_pt(k, matched_pt) for k in matched_kodes)
        ):
            base_result["status"] = "verified_ptn"
            base_result["source"] = f"Kode PT Negeri BAN-PT ({kode_pt})"
            base_result["detail"] = (
                f"Terverifikasi sebagai Perguruan Tinggi Negeri di BAN-PT ({kode_pt} — {matched_pt}) — MS Akreditasi."
            )
            base_result["exact_date_verified"] = True
            return base_result

        # Fetch PT (Institusi) history
        raw_pt_rows: list[Any] = []
        for entry in pt_entries:
            part = fetcher("riakpt.php", {"pt": entry})
            if isinstance(part, list):
                raw_pt_rows.extend(part)
        pt_rows = _parse_bianglala_rows(raw_pt_rows)

        # Fetch S-1 Prodi history (covers both BAN-PT and LAM-accredited prodi!)
        matched_prodi, prodi_rows = _fetch_prodi_rows(pt_entries, prodi_name, fetcher)
        base_result["matched_prodi"] = matched_prodi
        base_result["pt_rows"] = _compact_rows(pt_rows)
        base_result["prodi_rows"] = _compact_rows(prodi_rows)

        pt_eval = _evaluate_rows_for_graduation(pt_rows, tgl_lulus, tahun_lulus)
        prodi_eval = _evaluate_rows_for_graduation(prodi_rows, tgl_lulus, tahun_lulus)
        base_result["pt_eval"] = pt_eval["status"]
        base_result["prodi_eval"] = prodi_eval["status"]

        grad_lbl = _clean_iso(tgl_lulus) or str(tahun_lulus or "").strip() or "-"
        ok_states = {"valid", "jeda", "valid_full_year", "jeda_full_year"}
        pt_ok = pt_eval["status"] in ok_states
        prodi_ok = prodi_eval["status"] in ok_states

        if pt_ok or prodi_ok:
            base_result["status"] = "verified_ms"
            base_result["exact_date_verified"] = True
            if pt_ok and prodi_ok:
                base_result["source"] = "BAN-PT Bianglala (PT & Prodi/LAM)"
                base_result["detail"] = (
                    f"{matched_pt} ({kode_pt}) terakreditasi saat lulus ({grad_lbl}): "
                    f"PT [{pt_eval['detail']}]; Prodi [{prodi_eval['detail']}]."
                )
            elif prodi_ok:
                base_result["source"] = "BAN-PT Bianglala (Prodi/LAM)"
                base_result["detail"] = (
                    f"Prodi {matched_prodi or prodi_name} pada {matched_pt} ({kode_pt}) terakreditasi saat lulus ({grad_lbl}): "
                    f"{prodi_eval['detail']} (MS — toleransi salah satu PT/Prodi)."
                )
            else:
                base_result["source"] = "BAN-PT Bianglala (Institusi PT)"
                base_result["detail"] = (
                    f"Institusi {matched_pt} ({kode_pt}) terakreditasi saat lulus ({grad_lbl}): "
                    f"{pt_eval['detail']} (MS — toleransi salah satu PT/Prodi)."
                )
            return base_result

        # Conservative TMS checks: ONLY when clearly unaccredited with zero LAM/conversion ambiguity
        ambiguous_states = {"conversion_ambiguous", "after_latest_expiry", "partial_year_check", "no_grad_date"}
        has_ambiguous = pt_eval["status"] in ambiguous_states or prodi_eval["status"] in ambiguous_states

        if not has_ambiguous:
            # Case A: explicit "Tidak Terakreditasi / Belum Terakreditasi / TM" covering grad_date
            if (prodi_eval["status"] == "explicit_tms" and pt_eval["status"] in ("explicit_tms", "empty", "before_first_sk", "unverified")) or (
                pt_eval["status"] == "explicit_tms" and prodi_eval["status"] in ("explicit_tms", "empty", "before_first_sk", "unverified")
            ):
                base_result["status"] = "unaccredited_tms"
                reason_bits = [x["detail"] for x in (pt_eval, prodi_eval) if x["status"] == "explicit_tms" and x["detail"]]
                base_result["detail"] = (
                    f"Hasil cek BAN-PT Bianglala untuk {matched_pt} ({kode_pt}) pada kelulusan {grad_lbl}: "
                    f"{'; '.join(reason_bits)}. Pastikan ulang di BAN-PT/LAM sebelum vonis TMS 4a/4b."
                )
                return base_result

            # Case B: BOTH PT and S-1 Prodi matched with historical rows, and BOTH graduated strictly before first SK
            if pt_eval["status"] == "before_first_sk" and prodi_eval["status"] == "before_first_sk":
                base_result["status"] = "unaccredited_tms"
                base_result["detail"] = (
                    f"Hasil cek BAN-PT Bianglala untuk {matched_pt} ({kode_pt}): baik PT ({pt_eval['detail']}) "
                    f"maupun Prodi {matched_prodi or prodi_name} ({prodi_eval['detail']}) belum memiliki SK akreditasi saat lulus ({grad_lbl})."
                )
                return base_result

        # Otherwise: WARN / manual check (never auto-TMS on missing/expired/LAM-pending data)
        notes = []
        if pt_eval["detail"]:
            notes.append(f"PT: {pt_eval['detail']}")
        elif not pt_rows:
            notes.append("PT: riwayat akreditasi institusi belum muncul di Bianglala")
        if prodi_eval["detail"]:
            notes.append(f"Prodi: {prodi_eval['detail']}")
        elif not prodi_rows:
            notes.append(f"Prodi ({prodi_name or '-'}): belum muncul di Bianglala — cek LAM terkait")
        base_result["status"] = "manual_check"
        notes_text = " | ".join(notes).rstrip(".")
        base_result["detail"] = (
            f"Cek otomatis BAN-PT Bianglala untuk {matched_pt} ({kode_pt}, lulus {grad_lbl}) belum mengonfirmasi MS/TMS secara pasti. "
            f"{notes_text}. Silakan cek langsung di BAN-PT / LAM."
        )
        return base_result

    except Exception as exc:
        base_result["status"] = "error"
        base_result["detail"] = (
            f"Gagal menghubungi direktori BAN-PT Bianglala ({type(exc).__name__}). "
            "Cek manual akreditasi PT/Prodi di BAN-PT atau LAM terkait."
        )
        return base_result
    finally:
        if http_get_json is None:
            base_result["cached"] = bool(cache_stats["http_calls"] == 0 and cache_stats["cache_hits"] > 0)
        if cleanup_fn is not None:
            cleanup_fn()
