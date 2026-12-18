"""
Lightweight, zero-PII, fail-safe JSONL audit logger for Verdok CPNS 2026 OCR Server.

Design guarantees:
- Zero PII: NEVER persists NIK, applicant names, DOB, raw OCR text, PDF bytes, or URLs.
- Fail-safe: Every write is guarded so a logging error can never affect OCR/API behavior.
- Low overhead: Append-only JSONL with size-based rotation (default 15 MB, 1 backup).
- Test-safe: Automatically skips writing to production logs when running under unittest/pytest
  unless VERDOK_AUDIT_DIR is explicitly configured.
"""

from __future__ import annotations

import json
import os
import re
try:
    import resource
except ImportError:  # Windows does not provide Unix stdlib 'resource'
    resource = None  # type: ignore[assignment]
import sys
import threading
from datetime import datetime
from pathlib import Path
from typing import Any

DEFAULT_LOG_DIR = Path(__file__).resolve().parent.parent / "logs"
DEFAULT_MAX_BYTES = 15 * 1024 * 1024  # 15 MB per log file (+ 1 rotated backup)

_WRITE_LOCK = threading.Lock()
_LONG_DIGITS_RE = re.compile(r"\b\d{6,}\b")
_PAREN_CONTENT_RE = re.compile(r"\([^)]{1,120}\)")
_COLON_DETAIL_RE = re.compile(r"^([^:]{4,64}):\s*.+$")

# Strict allowlist for extension event metadata (drops anything that could contain PII)
_SAFE_EXT_META_KEYS = frozenset({
    "action",
    "auto_mode",
    "avail_cards",
    "click_to_detail_ms",
    "doc_type",
    "empty_state",
    "error_kind",
    "fetch_ms",
    "has_tms",
    "has_warn",
    "hit_reason",
    "hunt_active",
    "jabatan_scope",
    "list_wait_ms",
    "method",
    "ocr_ms",
    "ok",
    "page_count",
    "page_type",
    "probe_ms",
    "reason",
    "skipped_cards",
    "sweep",
    "total_cards",
})


def _is_enabled() -> bool:
    flag = os.environ.get("VERDOK_AUDIT_LOG", "0").strip().lower()
    if flag not in ("1", "true", "on", "yes"):
        return False
    if os.environ.get("VERDOK_AUDIT_DIR"):
        return True
    # Avoid polluting production audit logs during automated unit test runs
    if "unittest" in sys.modules or "pytest" in sys.modules:
        return False
    return True


def get_log_dir() -> Path:
    override = os.environ.get("VERDOK_AUDIT_DIR", "").strip()
    return Path(override) if override else DEFAULT_LOG_DIR


def get_max_bytes() -> int:
    raw = os.environ.get("VERDOK_AUDIT_MAX_BYTES", "").strip()
    if raw.isdigit():
        return max(4096, int(raw))
    return DEFAULT_MAX_BYTES


def get_process_rss_mb() -> float:
    """Fast (<0.05ms) current RSS in MiB via Linux /proc/self/status, getrusage, or psutil fallback."""
    try:
        with open("/proc/self/status", "r", encoding="utf-8") as fh:
            for line in fh:
                if line.startswith("VmRSS:"):
                    parts = line.split()
                    if len(parts) >= 2 and parts[1].isdigit():
                        return round(int(parts[1]) / 1024.0, 1)
    except Exception:
        pass
    if resource is not None:
        try:
            # On macOS ru_maxrss is bytes; on Linux it is KiB
            divisor = (1024.0 * 1024.0) if sys.platform == "darwin" else 1024.0
            return round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / divisor, 1)
        except Exception:
            pass
    try:
        import psutil  # type: ignore[import-untyped]
        return round(psutil.Process().memory_info().rss / (1024.0 * 1024.0), 1)
    except Exception:
        return 0.0


def sanitize_text_tag(value: Any, max_len: int = 88) -> str:
    """Sanitize a rule title or reason string so it never leaks NIKs, names, or long payloads."""
    s = str(value or "").strip()
    if not s:
        return ""
    s = re.sub(r"\s+", " ", s)
    # Mask long numeric sequences (NIK / No. Register / phone numbers)
    s = _LONG_DIGITS_RE.sub("<NUM>", s)
    # Strip parenthetical values which occasionally carry applicant names/dates/places
    s = _PAREN_CONTENT_RE.sub("(...)", s)
    # For identity/mismatch titles like "Nama Tidak Cocok: BUDI vs ...", keep only the rule prefix
    m = _COLON_DETAIL_RE.match(s)
    if m and any(kw in m.group(1).lower() for kw in ("nama", "nik", "ttl", "lahir", "prodi", "perguruan", "kampus", "tujuan", "instansi")):
        s = m.group(1).strip()
    if len(s) > max_len:
        s = s[: max_len - 3].rstrip() + "..."
    return s


def sanitize_ext_meta(meta: dict[str, Any] | None) -> dict[str, Any]:
    """Filter extension event metadata to strict allowlisted scalar keys only."""
    if not isinstance(meta, dict):
        return {}
    clean: dict[str, Any] = {}
    for k, v in meta.items():
        if k not in _SAFE_EXT_META_KEYS:
            continue
        if v is None or isinstance(v, bool):
            clean[k] = v
        elif isinstance(v, (int, float)):
            clean[k] = round(v, 1) if isinstance(v, float) else v
        elif isinstance(v, str):
            clean[k] = sanitize_text_tag(v, max_len=96)
    return clean


def _append_jsonl(filename: str, record: dict[str, Any]) -> None:
    if not _is_enabled():
        return
    try:
        log_dir = get_log_dir()
        path = log_dir / filename
        max_bytes = get_max_bytes()
        line = json.dumps(record, ensure_ascii=False, separators=(",", ":")) + "\n"
        with _WRITE_LOCK:
            log_dir.mkdir(parents=True, exist_ok=True)
            if path.exists() and path.stat().st_size >= max_bytes:
                backup = path.with_suffix(".1.jsonl")
                try:
                    if backup.exists():
                        backup.unlink()
                    path.rename(backup)
                except Exception:
                    pass
            with open(path, "a", encoding="utf-8") as fh:
                fh.write(line)
    except Exception:
        # Strictly fail-safe: never propagate logging errors
        pass


def _now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def log_warmup(info: dict[str, Any], pelamar_total: int = 0) -> None:
    try:
        _append_jsonl(
            "ocr_audit.jsonl",
            {
                "ts": _now_iso(),
                "event": "warmup",
                "backend": str(info.get("backend", "")),
                "fast_workers": int(info.get("fast_workers", 0)),
                "precision_workers": int(info.get("precision_workers", 0)),
                "warmup_ms": round(float(info.get("warmup_ms", 0.0)), 1),
                "pelamar_total": int(pelamar_total or 0),
                "rss_mb": get_process_rss_mb(),
            },
        )
    except Exception:
        pass


def log_analyze(
    *,
    doc_type_req: str,
    doc_type_det: str,
    formasi: str,
    is_pdf: bool,
    file_bytes: int,
    page_count: int,
    scanned_pages: int,
    embedded_pages: int,
    ocr_tier: str,
    cache_hit: bool,
    corrupt: bool,
    tier2_pages: list[int],
    tier2_reasons: list[str],
    mean_score: float | None,
    min_boxes: int | None,
    findings: list[dict[str, Any]],
    has_cross_mismatch: bool,
    highlight_count: int,
    timings_ms: dict[str, float],
    doc_cache_len: int,
    ann_cache_len: int,
) -> None:
    try:
        counts = {"TMS": 0, "WARN": 0, "MS": 0, "INFO": 0}
        tms_ids: list[str] = []
        warn_titles: list[str] = []
        tms_titles: list[str] = []
        for f in findings or []:
            sev = str(f.get("severity", "INFO")).upper()
            if sev in counts:
                counts[sev] += 1
            if sev == "TMS":
                tid = str(f.get("tms_id", "")).strip()
                if tid and tid not in tms_ids:
                    tms_ids.append(tid)
                t = sanitize_text_tag(f.get("title", ""))
                if t and t not in tms_titles:
                    tms_titles.append(t)
            elif sev == "WARN":
                t = sanitize_text_tag(f.get("title", ""))
                if t and t not in warn_titles:
                    warn_titles.append(t)

        if counts["TMS"] > 0:
            status = "TMS"
        elif counts["WARN"] > 0 or has_cross_mismatch:
            status = "WARN"
        else:
            status = "MS"

        clean_timings = {k: round(float(v), 1) for k, v in (timings_ms or {}).items()}
        _append_jsonl(
            "ocr_audit.jsonl",
            {
                "ts": _now_iso(),
                "event": "analyze",
                "doc_type_req": str(doc_type_req or "auto"),
                "doc_type_det": str(doc_type_det or "auto"),
                "formasi": str(formasi or "Umum"),
                "is_pdf": bool(is_pdf),
                "file_kb": round(max(0, int(file_bytes)) / 1024.0, 1),
                "page_count": int(page_count or 0),
                "scanned_pages": int(scanned_pages or 0),
                "embedded_pages": int(embedded_pages or 0),
                "ocr_tier": str(ocr_tier or ""),
                "cache_hit": bool(cache_hit),
                "corrupt": bool(corrupt),
                "tier2_pages": [int(i) for i in (tier2_pages or [])],
                "tier2_reasons": [str(r) for r in (tier2_reasons or [])],
                "mean_score": round(float(mean_score), 3) if mean_score is not None else None,
                "min_boxes": int(min_boxes) if (min_boxes is not None and min_boxes < 999) else None,
                "status": status,
                "tms_ids": tms_ids[:10],
                "tms_titles": tms_titles[:6],
                "warn_titles": warn_titles[:8],
                "finding_counts": counts,
                "has_cross_mismatch": bool(has_cross_mismatch),
                "highlight_count": int(highlight_count or 0),
                "timings_ms": clean_timings,
                "rss_mb": get_process_rss_mb(),
                "doc_cache_len": int(doc_cache_len or 0),
                "ann_cache_len": int(ann_cache_len or 0),
            },
        )
    except Exception:
        pass


def log_page_count(
    *,
    ok: bool,
    corrupt: bool,
    is_pdf: bool,
    file_bytes: int,
    page_count: int,
    elapsed_ms: float,
) -> None:
    try:
        _append_jsonl(
            "ocr_audit.jsonl",
            {
                "ts": _now_iso(),
                "event": "pdf_page_count",
                "ok": bool(ok),
                "corrupt": bool(corrupt),
                "is_pdf": bool(is_pdf),
                "file_kb": round(max(0, int(file_bytes)) / 1024.0, 1),
                "page_count": int(page_count or 0),
                "elapsed_ms": round(float(elapsed_ms), 1),
                "rss_mb": get_process_rss_mb(),
            },
        )
    except Exception:
        pass


def log_annotated_pdf(
    *,
    has_overrides: bool,
    hit: bool,
    elapsed_ms: float,
    out_bytes: int,
) -> None:
    try:
        _append_jsonl(
            "ocr_audit.jsonl",
            {
                "ts": _now_iso(),
                "event": "annotated_pdf",
                "has_overrides": bool(has_overrides),
                "hit": bool(hit),
                "elapsed_ms": round(float(elapsed_ms), 1),
                "out_kb": round(max(0, int(out_bytes)) / 1024.0, 1),
                "rss_mb": get_process_rss_mb(),
            },
        )
    except Exception:
        pass


def log_extension_event(
    *,
    source: str,
    event: str,
    mode: str = "",
    duration_ms: float | None = None,
    meta: dict[str, Any] | None = None,
) -> None:
    try:
        rec: dict[str, Any] = {
            "ts": _now_iso(),
            "source": sanitize_text_tag(source or "verdok-copilot", max_len=32),
            "event": sanitize_text_tag(event or "unknown", max_len=48),
            "mode": sanitize_text_tag(mode or "", max_len=24),
            "meta": sanitize_ext_meta(meta),
        }
        if duration_ms is not None:
            rec["duration_ms"] = round(float(duration_ms), 1)
        _append_jsonl("ext_audit.jsonl", rec)
    except Exception:
        pass
