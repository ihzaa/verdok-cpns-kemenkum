#!/usr/bin/env python3
"""
Generate rules_2026.json from official Kemenkum CPNS 2026 Excel template.
Source: Template_Penolakan_TMS_Verdok_CPNS_Kemenkum_2026_v2.xlsx (22 Dec 2026)
"""

import json
import re
import sys
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_XLSX_PATH = Path.home() / "Downloads" / "Penting" / "Template_Penolakan_TMS_Verdok_CPNS_Kemenkum_2026_v2.xlsx"
OUT_PATHS = [
    REPO_ROOT / "data" / "rules_2026.json",
    REPO_ROOT / "extension" / "rules_2026.json",
]

NS = {"s": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}


def read_xlsx_sheets(path: Path) -> dict[str, list[dict[str, str]]]:
    with zipfile.ZipFile(path) as z:
        sst: list[str] = []
        if "xl/sharedStrings.xml" in z.namelist():
            root = ET.fromstring(z.read("xl/sharedStrings.xml"))
            for si in root.findall("s:si", NS):
                sst.append("".join(t.text for t in si.findall(".//s:t", NS) if t.text))

        wb = ET.fromstring(z.read("xl/workbook.xml"))
        rels = ET.fromstring(z.read("xl/_rels/workbook.xml.rels"))
        rel_map = {r.attrib["Id"]: r.attrib["Target"] for r in rels}

        result: dict[str, list[dict[str, str]]] = {}
        for sh in wb.findall(".//s:sheet", NS):
            name = sh.attrib["name"]
            rid = sh.attrib["{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"]
            target = "xl/" + rel_map[rid].lstrip("/")
            sroot = ET.fromstring(z.read(target))
            rows = []
            for row in sroot.findall(".//s:row", NS):
                row_dict: dict[str, str] = {}
                for c in row.findall("s:c", NS):
                    ref = c.attrib.get("r", "")
                    col = re.sub(r"\d+", "", ref)
                    t = c.attrib.get("t")
                    v = c.find("s:v", NS)
                    if v is not None and v.text is not None:
                        val = sst[int(v.text)] if t == "s" else v.text
                    else:
                        is_elem = c.find("s:is", NS)
                        val = (
                            "".join(x.text for x in is_elem.findall(".//s:t", NS) if x.text)
                            if is_elem is not None
                            else ""
                        )
                    val = re.sub(r"\s+", " ", val).strip()
                    if val:
                        row_dict[col] = val
                if row_dict:
                    row_dict["_row"] = row.attrib.get("r", "")
                    rows.append(row_dict)
            result[name] = rows
        return result


def parse_tms_templates(rows: list[dict[str, str]]) -> list[dict[str, str]]:
    templates = []
    seen_ids: set[str] = set()
    current_group = ""
    current_doc = ""
    last_sub = ""
    for r in rows:
        rownum = int(r["_row"])
        if rownum < 5:
            continue
        if "A" in r:
            if r["A"].upper().startswith("NOTES"):
                break
            current_group = r["A"].replace(".0", "")
            last_sub = ""
        sub = r.get("B", "").strip().lower()
        if sub:
            last_sub = sub
        if r.get("C"):
            current_doc = re.sub(r"\bELEKTROKTNIK\b", "ELEKTRONIK", r["C"], flags=re.IGNORECASE)
        doc = re.sub(r"\bELEKTROKTNIK\b", "ELEKTRONIK", r.get("C") or current_doc, flags=re.IGNORECASE)
        reason = r.get("D", "")
        note = r.get("E", "")
        if not reason:
            continue
        # Skip row 5-7 informational age checks (actual TMS reasons for age are in group 3)
        if rownum in (5, 6, 7):
            continue
        # Keep Excel ID (e.g. 2m) unique while filing TRANSKRIP row under group 3 chip;
        # when Col B sub-letter is blank (e.g. 22 Dec inserted TTD/barcode rows), inherit
        # previous sub-letter so IDs stay meaningful (2j2, 3e2, 3i2) instead of "2"/"3"/"32".
        effective_sub = sub or last_sub
        base_id = f"{current_group}{effective_sub}"
        tid = base_id
        suffix = 2
        while tid in seen_ids:
            tid = f"{base_id}{suffix}"
            suffix += 1
        seen_ids.add(tid)
        chip_group = "3" if (current_group == "2" and "TRANSKRIP" in doc.upper()) else current_group
        templates.append(
            {
                "id": tid,
                "group": chip_group,
                "dokumen": doc,
                "alasan": reason,
                "catatan": note,
            }
        )
    return templates


def clean_prodi_label(text: str) -> str:
    """Clean minor Excel typos (trailing commas/slashes, unbalanced parens, S1/S2 without hyphen, known source typos)."""
    s = re.sub(r"\s+", " ", text).strip(" ,;/")
    while s.endswith("))") and s.count(")") > s.count("("):
        s = s[:-1]
    s = re.sub(r"^S([12])\s+", r"S-\1 ", s)
    # Fix known source typos in KOMPULIR KUALDIK sheet (8-22 Dec 2026)
    s = re.sub(r"\bPubik\b", "Publik", s)
    s = re.sub(r"\bTestil\b", "Tekstil", s)
    s = re.sub(r"\bGeometika\b", "Geomatika", s)
    s = re.sub(r"\bMekanisme\s+Pertanian\b", "Mekanisasi Pertanian", s)
    s = re.sub(r"\bAgro\s+Teknologi\b", "Agroteknologi", s, flags=re.IGNORECASE)
    if s.lower() in ("s-1 nologi", "s-1 teknologi"):
        s = "S-1 Agroteknologi"
    return s


def extract_jenjang_prefix(text: str) -> str:
    """Extract leading jenjang prefix (S-1, S-2, D-III, D-IV, SLTA) if present."""
    m = re.match(r"^(S-[12]|D-III|D-IV|SLTA)\b", text.strip(), re.IGNORECASE)
    if not m:
        return ""
    j = m.group(1).upper()
    return j


def inherit_jenjang_if_missing(item: str, base_items: list[str]) -> str:
    """Prepend unambiguous jenjang from Col C when Col D omits it (e.g. 'Ilmu Komunikasi Islam' under 'S-1 Ilmu Komunikasi')."""
    if extract_jenjang_prefix(item):
        return item
    prefixes = {extract_jenjang_prefix(b) for b in base_items if extract_jenjang_prefix(b)}
    if len(prefixes) == 1:
        return f"{next(iter(prefixes))} {item}"
    return item


def is_kualdik_policy_note(text: str) -> bool:
    """Skip free-text policy notes (e.g. 'Jika hanya melampirkan SKHUN diperbolehkan') from prodi lists."""
    return bool(re.match(r"^(?:jika|apabila|catatan|khusus)\b", text.strip(), re.IGNORECASE))


def norm_dedup_key(text: str) -> str:
    """Case/symbol-insensitive deduplication key for KOMPULIR KUALDIK entries."""
    s = clean_prodi_label(text).lower()
    s = re.sub(r"['’]", "", s)
    s = s.replace("&", " dan ")
    s = re.sub(r"\bsumber\s+daya\b", "sumberdaya", s)
    s = re.sub(r"[^a-z0-9]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def add_dedup_prodi(target: list[str], seen: dict[str, int], item: str) -> None:
    """Append item if not already present (case/symbol-insensitive); prefer Title Case over ALL CAPS."""
    item = clean_prodi_label(item)
    if not item:
        return
    key = norm_dedup_key(item)
    if key not in seen:
        seen[key] = len(target)
        target.append(item)
    else:
        idx = seen[key]
        existing = target[idx]
        # Prefer mixed/title-case over ALL-CAPS duplicate (e.g. D-IV Teknologi Rekayasa Komputer)
        if existing.isupper() and not item.isupper():
            target[idx] = item


def split_multi_prodi(text: str) -> list[str]:
    """Split entries like 'S-2 Ilmu Hukum S-2 Hukum' into individual prodi strings."""
    text = text.strip()
    if not text:
        return []
    # Split before S-1 / S-2 / D-III / D-IV / SLTA if multiple appear in one cell
    parts = re.split(r"(?=\b(?:S-[12]|S[12]|D-III|D-IV|SLTA)\b)", text)
    cleaned = [clean_prodi_label(p) for p in parts if clean_prodi_label(p)]
    return cleaned if cleaned else [clean_prodi_label(text)]


def parse_kualdik(rows: list[dict[str, str]]) -> dict[str, dict]:
    jabatan_map: dict[str, dict] = {}
    seen_map: dict[str, dict[str, dict[str, int]]] = {}
    current_jabatan = ""
    current_col_c: list[str] = []
    skip_until_next_jabatan = False

    # Note: In the Excel sheet, a block of Penelaah Teknis Kebijakan prodi (starting with
    # 'D-IV Akuntansi Sektor Publik') is duplicated right under SPBE before Penelaah Teknis
    # Kebijakan starts. Skip that duplicate block dynamically until the next jabatan row.
    for r in rows:
        rownum = int(r["_row"])
        if rownum < 13:
            continue
        if "B" in r:
            current_jabatan = r["B"].strip()
            current_col_c = []
            skip_until_next_jabatan = False
            if current_jabatan not in jabatan_map:
                jabatan_map[current_jabatan] = {
                    "jabatan": current_jabatan,
                    "prodi_ms": [],
                    "prodi_ms_equivalents": {},
                    "prodi_dibahas": [],
                    "prodi_tms": [],
                    "prodi_bpk_ref": [],
                }
                seen_map[current_jabatan] = {
                    "prodi_ms": {},
                    "prodi_dibahas": {},
                    "prodi_tms": {},
                }
        if not current_jabatan:
            continue
        if "SPBE" in current_jabatan and r.get("C", "").strip().lower().startswith("d-iv akuntansi sektor publik"):
            skip_until_next_jabatan = True
        if skip_until_next_jabatan:
            continue

        entry = jabatan_map[current_jabatan]
        seen = seen_map[current_jabatan]

        if "C" in r:
            current_col_c = split_multi_prodi(r["C"])
            for p in current_col_c:
                add_dedup_prodi(entry["prodi_ms"], seen["prodi_ms"], p)
        if "D" in r:
            d_items = [
                inherit_jenjang_if_missing(p, current_col_c)
                for p in split_multi_prodi(r["D"])
                if not is_kualdik_policy_note(p)
            ]
            for p in d_items:
                add_dedup_prodi(entry["prodi_ms"], seen["prodi_ms"], p)
                for base_c in current_col_c:
                    eq_list = entry["prodi_ms_equivalents"].setdefault(base_c, [])
                    eq_keys = {norm_dedup_key(x) for x in eq_list}
                    if norm_dedup_key(p) not in eq_keys:
                        eq_list.append(p)
        if "E" in r:
            for p in split_multi_prodi(r["E"]):
                if is_kualdik_policy_note(p):
                    continue
                add_dedup_prodi(entry["prodi_dibahas"], seen["prodi_dibahas"], p)
        if "F" in r:
            for p in split_multi_prodi(r["F"]):
                if is_kualdik_policy_note(p):
                    continue
                add_dedup_prodi(entry["prodi_tms"], seen["prodi_tms"], p)

    # Post-pass: drop stale prodi_dibahas entries already decided in prodi_ms or prodi_tms
    # (e.g. Pemeriksa Paten R136 'S-1 Teknik/Teknologi Industri Pertanian' already decided MS at R110)
    for jab_name, entry in jabatan_map.items():
        decided_keys = set(seen_map[jab_name]["prodi_ms"].keys()) | set(seen_map[jab_name]["prodi_tms"].keys())
        entry["prodi_dibahas"] = [
            p for p in entry["prodi_dibahas"] if norm_dedup_key(p) not in decided_keys
        ]

    return jabatan_map


def main():
    xlsx_path = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_XLSX_PATH
    sheets = read_xlsx_sheets(xlsx_path)
    tms_templates = parse_tms_templates(sheets["Template Penolakan TMS 2026"])
    jabatan_map = parse_kualdik(sheets["KOMPULIR KUALDIK"])

    rules = {
        "meta": {
            "instansi": "Kementerian Hukum Republik Indonesia",
            "tahun": 2026,
            "pengumuman": "SEK.2-KP.02.01-326 tanggal 27 November 2026",
            "cutoff_usia": "2026-11-27",
            "cutoff_cumlaude_permendiktisaintek": "2025-08-28",
            "ipk_minimal": 2.75,
        },
        "batas_usia": {
            "SLTA": {
                "label": "SLTA / Sederajat (SMA, SMK, STM, MA, MAK, Paket C)",
                "min_tahun": 18,
                "max_tahun": 28,
                "min_tgl_lahir": "1998-11-27",
                "max_tgl_lahir": "2008-11-27",
                "tms_template_id": "3q",
            },
            "D-III": {
                "label": "Diploma III (D-III)",
                "min_tahun": 18,
                "max_tahun": 30,
                "min_tgl_lahir": "1996-11-27",
                "max_tgl_lahir": "2008-11-27",
                "tms_template_id": "3r",
            },
            "D-IV": {
                "label": "Diploma IV (D-IV)",
                "min_tahun": 18,
                "max_tahun": 35,
                "min_tgl_lahir": "1991-11-27",
                "max_tgl_lahir": "2008-11-27",
                "tms_template_id": "3s",
            },
            "S-1": {
                "label": "Strata 1 (S-1)",
                "min_tahun": 18,
                "max_tahun": 35,
                "min_tgl_lahir": "1991-11-27",
                "max_tgl_lahir": "2008-11-27",
                "tms_template_id": "3s",
            },
            "S-2": {
                "label": "Strata 2 (S-2)",
                "min_tahun": 18,
                "max_tahun": 35,
                "min_tgl_lahir": "1991-11-27",
                "max_tgl_lahir": "2008-11-27",
                "tms_template_id": "3s",
            },
        },
        "formasi_checklist": {
            "Umum": [
                "e-KTP pada Akun SSCASN (Verifikasi NIK, Nama, dan Batas Usia per 27 Nov 2026; alasan TMS usia diinput di field Transkrip/Daftar Nilai)",
                "Surat Lamaran & Pernyataan (1 PDF, 2 hal, 11 butir, ttd tinta hitam/TTE, meterai Rp10.000)",
                "Transkrip / Daftar Nilai Asli Berwarna (SLTA: wajib Transkrip Nilai / Daftar Nilai / Transkrip Nilai Rapor / Semester — SKHU/SKHUN TMS 3o & buku rapor TMS 3v; toleransi kondisi berkas hilang/rusak; PT: IPK ≥ 2,75, Prodi sesuai, toleransi tanpa cap basah 6 PT [Trisakti/Simalungun/UKI/Unpad/UPH/Telkom], Akreditasi PT/Prodi: SS/sertifikat berlaku/jeda atau keterangan Terakreditasi/Akreditasi pada Transkrip = MS; jika tidak ada keduanya: PTN = MS, PTS wajib cek dulu di BAN-PT/LAM)",
            ],
            "Cum Laude": [
                "e-KTP pada Akun SSCASN (Verifikasi NIK, Nama, dan Batas Usia per 27 Nov 2026; alasan TMS usia diinput di field Transkrip/Daftar Nilai)",
                "Surat Lamaran & Pernyataan (1 PDF, 2 hal, 11 butir, ttd tinta hitam/TTE, meterai Rp10.000)",
                "Transkrip Nilai Asli Berwarna (S-2/S-1/D-IV, predikat 'Dengan Pujian / Cum Laude'; toleransi tanpa cap basah 6 PT [Trisakti/Simalungun/UKI/Unpad/UPH/Telkom]; jika lulus ≥ 28 Agt 2025 wajib dokumen kriteria predikat PT)",
                "Dokumen Akreditasi PT & Prodi TERPISAH dari Transkrip (KEDUANYA wajib A atau Unggul pada tahun kelulusan)",
            ],
            "Disabilitas": [
                "e-KTP pada Akun SSCASN (Verifikasi NIK, Nama, dan Batas Usia per 27 Nov 2026; alasan TMS usia diinput di field Transkrip/Daftar Nilai)",
                "Surat Lamaran & Pernyataan (1 PDF, 2 hal, 11 butir, ttd tinta hitam/TTE, meterai Rp10.000)",
                "Transkrip / Daftar Nilai Asli Berwarna + Akreditasi PT/Prodi (1 PDF jika PT; SS/sertifikat Akreditasi berlaku/jeda atau keterangan Terakreditasi/Akreditasi pada Transkrip = MS; tanpa keduanya: PTN = MS, PTS cek di BAN-PT/LAM; toleransi tanpa cap basah 6 PT & akreditasi salah satu; SLTA wajib Transkrip/Daftar Nilai/Transkrip Nilai Rapor/Semester, SKHU/SKHUN TMS 3o)",
                "Surat Keterangan Dokter RS/Faskes Pemerintah (termasuk Puskesmas) atau RS TNI-Polri (Disabilitas Fisik UU 8/2016, mandiri tanpa alat bantu/orang lain)",
                "Link Video YouTube di Biodata Diri Profil SSCASN (publik/bisa dibuka, bukan GDrive, tunjukkan kondisi fisik & aktivitas)",
            ],
            "OAP": [
                "e-KTP pada Akun SSCASN (Verifikasi NIK, Nama, dan Batas Usia per 27 Nov 2026; alasan TMS usia diinput di field Transkrip/Daftar Nilai)",
                "Surat Lamaran & Pernyataan (1 PDF, 2 hal, 11 butir, ttd tinta hitam/TTE, meterai Rp10.000)",
                "Transkrip / Daftar Nilai Asli Berwarna + Akreditasi PT/Prodi (1 PDF jika PT; SS/sertifikat Akreditasi berlaku/jeda atau keterangan Terakreditasi/Akreditasi pada Transkrip = MS; tanpa keduanya: PTN = MS, PTS cek di BAN-PT/LAM; toleransi tanpa cap basah 6 PT & akreditasi salah satu; SLTA wajib Transkrip/Daftar Nilai/Transkrip Nilai Rapor/Semester, SKHU/SKHUN TMS 3o)",
                "Surat Keterangan OAP (Lurah/Kades/Kepala Kampung/Kepala Suku/Ketua MRP) + Akta Kelahiran/Suket Lahir Disdukcapil (1 PDF, nama pelamar & ortu konsisten)",
            ],
        },
        "jabatan": list(jabatan_map.values()),
        "tms_templates": tms_templates,
    }

    for out in OUT_PATHS:
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(rules, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"Wrote {out} ({len(rules['jabatan'])} jabatan, {len(rules['tms_templates'])} TMS templates)")


if __name__ == "__main__":
    main()
