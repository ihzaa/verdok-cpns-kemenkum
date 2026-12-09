"""
In-memory + local JSON cache index of SSCASN Data Pelamar Excel (.xlsx).
Supports fast lookup by NIK or NO REGISTER (< 10ms) and on-demand refresh only
(never auto-polls in the background).
"""

from __future__ import annotations

import json
import re
import subprocess
import zipfile
import xml.etree.ElementTree as ET
from collections import Counter
from datetime import datetime
from pathlib import Path
from typing import Any

CACHE_PATH = Path("/home/asus/Verif CPNS 2026/verdok-copilot/data/pelamar_index.json")
LOCAL_SEARCH_DIRS = [
    Path("/home/asus/Downloads"),
    Path("/home/asus/Verif CPNS 2026"),
]
NS = {"s": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}


def _norm_header(h: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", h.strip().lower()).strip("_")


def _clean_digits(v: str) -> str:
    return re.sub(r"\D+", "", str(v or "").strip())


def _normalize_date(v: str) -> str:
    """Convert DD-MM-YYYY, DD/MM/YYYY, or YYYY-MM-DD to YYYY-MM-DD if possible."""
    s = str(v or "").strip()
    if not s:
        return ""
    m = re.match(r"^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})", s)
    if m:
        return f"{m.group(1)}-{int(m.group(2)):02d}-{int(m.group(3)):02d}"
    m = re.match(r"^(\d{1,2})[-/.](\d{1,2})[-/.](19\d{2}|20\d{2})", s)
    if m:
        return f"{m.group(3)}-{int(m.group(2)):02d}-{int(m.group(1)):02d}"
    return s


def parse_excel_bytes(data: bytes, source_name: str = "export-data_pelamar.xlsx") -> dict[str, Any]:
    """Parse SSCASN export-data_pelamar .xlsx into a fast lookup dictionary."""
    import io

    with zipfile.ZipFile(io.BytesIO(data)) as z:
        sst: list[str] = []
        if "xl/sharedStrings.xml" in z.namelist():
            root = ET.fromstring(z.read("xl/sharedStrings.xml"))
            for si in root.findall("s:si", NS):
                sst.append("".join(t.text for t in si.findall(".//s:t", NS) if t.text))

        sheet_file = "xl/worksheets/sheet1.xml"
        if sheet_file not in z.namelist():
            sheets = [n for n in z.namelist() if n.startswith("xl/worksheets/sheet") and n.endswith(".xml")]
            if not sheets:
                raise ValueError("Tidak ditemukan worksheet di dalam file Excel.")
            sheet_file = sorted(sheets)[0]

        sroot = ET.fromstring(z.read(sheet_file))
        rows = sroot.findall(".//s:row", NS)

    def read_row(r: ET.Element) -> dict[str, str]:
        out: dict[str, str] = {}
        for c in r.findall("s:c", NS):
            col = re.sub(r"\d+", "", c.attrib.get("r", ""))
            t = c.attrib.get("t")
            v = c.find("s:v", NS)
            if v is not None and v.text is not None:
                val = sst[int(v.text)] if t == "s" else v.text
            else:
                is_e = c.find("s:is", NS)
                val = "".join(x.text for x in is_e.findall(".//s:t", NS) if x.text) if is_e is not None else ""
            out[col] = val.strip()
        return out

    # Detect header row (first row with >= 5 non-empty cells containing NIK or NO REGISTER)
    header_idx = -1
    col_to_key: dict[str, str] = {}
    for idx in range(min(10, len(rows))):
        d = read_row(rows[idx])
        if len(d) >= 5:
            norm_vals = {_norm_header(v) for v in d.values()}
            if "nik" in norm_vals or "no_register" in norm_vals or "jenis_formasi" in norm_vals:
                header_idx = idx
                col_to_key = {col: _norm_header(val) for col, val in d.items()}
                break

    if header_idx < 0:
        raise ValueError("Header kolom (NIK / NO REGISTER / JENIS FORMASI) tidak ditemukan di file Excel.")

    by_nik: dict[str, dict[str, Any]] = {}
    by_reg: dict[str, dict[str, Any]] = {}
    breakdown: Counter[str] = Counter()
    total = 0

    for r in rows[header_idx + 1 :]:
        raw = read_row(r)
        if not raw:
            continue
        mapped = {col_to_key[col]: val for col, val in raw.items() if col in col_to_key}
        nik = _clean_digits(mapped.get("nik", ""))
        no_reg = _clean_digits(mapped.get("no_register", "") or mapped.get("nomor_registrasi", ""))
        if not nik and not no_reg:
            continue

        jf_raw = (mapped.get("jenis_formasi", "") or "UMUM").strip()
        jf_upper = jf_raw.upper()
        is_umum = jf_upper == "UMUM" or jf_upper == ""
        jf_label = jf_raw if jf_raw else "UMUM"

        record = {
            "nik": nik,
            "no_register": no_reg,
            "nama_ktp": mapped.get("nama_ktp", "") or mapped.get("nama", ""),
            "jenis_formasi": jf_label,
            "is_umum": is_umum,
            "jabatan": mapped.get("jabatan", ""),
            "lokasi_formasi": mapped.get("lokasi_formasi", ""),
            "pendidikan": mapped.get("pendidikan_nama", "") or mapped.get("pendidikan", ""),
            "ipk": mapped.get("ipk_nilai", "") or mapped.get("ipk", ""),
            "tahun_lulus": mapped.get("tahun_lulus", ""),
            "tgl_ijazah": _normalize_date(mapped.get("tgl_ijazah", "")),
            "tempat_lahir_ktp": mapped.get("tempat_lahir_ktp", "") or mapped.get("tmp_lahir_ktp", "") or mapped.get("tempat_lahir", ""),
            "tempat_lahir_ijazah": mapped.get("tempat_lahir_ijazah", "") or mapped.get("tmp_lahir_ijazah", ""),
            "tgl_lahir_ktp": _normalize_date(mapped.get("tgl_lahir_ktp", "")),
            "tgl_lahir_ijazah": _normalize_date(mapped.get("tgl_lahir_ijazah", "")),
            "jenis_disabilitas": mapped.get("jenis_disabilitas", ""),
            "link_disabilitas": mapped.get("link_disabilitas", ""),
            "status_verifikasi": mapped.get("status_verifikasi", ""),
        }

        if nik:
            by_nik[nik] = record
        if no_reg:
            by_reg[no_reg] = record
        breakdown[jf_label] += 1
        total += 1

    umum_count = sum(cnt for k, cnt in breakdown.items() if k.upper() == "UMUM")
    khusus_count = total - umum_count

    return {
        "meta": {
            "source_file": source_name,
            "updated_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
            "total": total,
            "umum": umum_count,
            "khusus": khusus_count,
            "breakdown": dict(breakdown),
        },
        "by_nik": by_nik,
        "by_reg": by_reg,
    }


class PelamarStore:
    def __init__(self) -> None:
        self.meta: dict[str, Any] = {
            "loaded": False,
            "source_file": "",
            "updated_at": "",
            "total": 0,
            "umum": 0,
            "khusus": 0,
            "breakdown": {},
        }
        self.by_nik: dict[str, dict[str, Any]] = {}
        self.by_reg: dict[str, dict[str, Any]] = {}
        self._load_cache()

    def _load_cache(self) -> None:
        if CACHE_PATH.exists():
            try:
                obj = json.loads(CACHE_PATH.read_text(encoding="utf-8"))
                self.meta = {**obj.get("meta", {}), "loaded": True}
                self.by_nik = obj.get("by_nik", {})
                self.by_reg = obj.get("by_reg", {})
            except Exception:
                pass

    def save_and_activate(self, parsed: dict[str, Any]) -> dict[str, Any]:
        self.meta = {**parsed["meta"], "loaded": True}
        self.by_nik = parsed["by_nik"]
        self.by_reg = parsed["by_reg"]
        CACHE_PATH.parent.mkdir(parents=True, exist_ok=True)
        CACHE_PATH.write_text(json.dumps(parsed, ensure_ascii=False), encoding="utf-8")
        return self.meta

    def load_from_bytes(self, data: bytes, source_name: str) -> dict[str, Any]:
        parsed = parse_excel_bytes(data, source_name=source_name)
        return self.save_and_activate(parsed)

    def load_latest_local_excel(self) -> dict[str, Any]:
        candidates: list[Path] = []
        for d in LOCAL_SEARCH_DIRS:
            if d.exists():
                for p in d.glob("*.xlsx"):
                    name_low = p.name.lower()
                    if "pelamar" in name_low or "sscasn" in name_low:
                        candidates.append(p)
        if not candidates:
            raise FileNotFoundError(
                "Tidak ditemukan file export-data_pelamar*.xlsx di ~/Downloads atau folder Verif CPNS 2026."
            )
        newest = max(candidates, key=lambda p: p.stat().st_mtime)
        return self.load_from_bytes(newest.read_bytes(), source_name=newest.name)

    def sync_from_stb(self) -> dict[str, Any]:
        """
        On-demand fresh Data Pelamar Excel fetch using STB credentials (/etc/bkn-sync-agent.env).
        Strictly by-request (no background polling).
        """
        try:
            from stb_fetcher import fetch_latest_excel_via_stb

            filename, data = fetch_latest_excel_via_stb(request_fresh=True, poll_timeout=90)
            meta = self.load_from_bytes(data, source_name=filename)
            return {"ok": True, "source": "stb_live", "meta": meta}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def lookup(self, niks: list[str], no_registers: list[str]) -> dict[str, dict[str, Any]]:
        found: dict[str, dict[str, Any]] = {}
        for nik in niks:
            k = _clean_digits(nik)
            if k and k in self.by_nik:
                found[k] = self.by_nik[k]
        for reg in no_registers:
            k = _clean_digits(reg)
            if k and k in self.by_reg:
                found[k] = self.by_reg[k]
        return found


STORE = PelamarStore()
