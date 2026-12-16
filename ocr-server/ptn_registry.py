"""
Official Indonesian State Higher Education (PTN / PTKIN / PTKN / PTKL) Registry.

Provides deterministic, sub-millisecond classification of whether an applicant's
higher education institution is an official Indonesian state university/college
(Perguruan Tinggi Negeri) or private (Perguruan Tinggi Swasta / PTS).

Data source: `data/ptn_registry.json` (curated from official BAN-PT Bianglala /
PDDIKTI state institution codes: 00xxxx PTN, 20xxxx PTKIN, 22/24/26/28xxxx PTKN,
and 30xxxx–54xxxx PTKL).
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

_REGISTRY_PATH = Path(__file__).resolve().parent.parent / "data" / "ptn_registry.json"

# Abbreviations normalized ONLY at the start of an institution name so lookalikes stay distinct.
_PREFIX_EXPANSIONS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"^univ\.?\s+", re.IGNORECASE), "universitas "),
    (re.compile(r"^uin\s+", re.IGNORECASE), "universitas islam negeri "),
    (re.compile(r"^iain\s+", re.IGNORECASE), "institut agama islam negeri "),
    (re.compile(r"^stain\s+", re.IGNORECASE), "sekolah tinggi agama islam negeri "),
    (re.compile(r"^iakn\s+", re.IGNORECASE), "institut agama kristen negeri "),
    (re.compile(r"^stakn\s+", re.IGNORECASE), "sekolah tinggi agama kristen negeri "),
    (re.compile(r"^stakpn\s+", re.IGNORECASE), "sekolah tinggi agama kristen protestan negeri "),
    (re.compile(r"^uhn\s+", re.IGNORECASE), "universitas hindu negeri "),
    (re.compile(r"^iahn\s+", re.IGNORECASE), "institut agama hindu negeri "),
    (re.compile(r"^ihdn\s+", re.IGNORECASE), "institut hindu dharma negeri "),
    (re.compile(r"^stahn\s+", re.IGNORECASE), "sekolah tinggi agama hindu negeri "),
    (re.compile(r"^stakatn\s+", re.IGNORECASE), "sekolah tinggi agama katolik negeri "),
    (re.compile(r"^stabn\s+", re.IGNORECASE), "sekolah tinggi agama buddha negeri "),
    (re.compile(r"^poltekkes\s+(?:kemenkes|kementerian\s+kesehatan)\s+", re.IGNORECASE), "politeknik kesehatan kemenkes "),
    (re.compile(r"^poltekkes\s+depkes\s+", re.IGNORECASE), "politeknik kesehatan kemenkes "),
    (re.compile(r"^politeknik\s+kesehatan\s+kementerian\s+kesehatan\s+", re.IGNORECASE), "politeknik kesehatan kemenkes "),
    (re.compile(r"^politeknik\s+kesehatan\s+depkes\s+", re.IGNORECASE), "politeknik kesehatan kemenkes "),
    (re.compile(r"^poltek\s+negeri\s+", re.IGNORECASE), "politeknik negeri "),
    (re.compile(r"^upn\s+[\"“”'’]?veteran[\"“”'’]?\s+", re.IGNORECASE), "universitas pembangunan nasional veteran "),
)

# Strict private-institution markers: if present, NEVER match generic state patterns
# (unless the exact canonical entry in the official registry matches, which never happens for PTS).
_PRIVATE_GUARD_RE = re.compile(
    r"\b(?:muhammadiyah|aisyiyah|nahdlatul\s+ulama|\bnu\b|pgri|yayasan|swasta|"
    r"trisakti|tarumanagara|atma\s+jaya|parahyangan|pelita\s+harapan|"
    r"bina\s+nusantara|binus|gunadarma|telkom|mercu\s*buana|pancasila|"
    r"esa\s+unggul|al\s*azhar|yarsi|jayabaya|krisnadwipayana|borobudur|"
    r"darma\s+persada|indonesia\s+maju|indonesia\s+timur|indonesia\s+membangun|"
    r"ahmad\s+dahlan|sanata\s+dharma|duta\s+wacana|petra|ciputra|warmadewa|"
    r"mahasaraswati|dian\s+nuswantoro|pasundan|widyatama|maranatha|pakuan|"
    r"pamulang|multimedia\s+nusantara|pertamina|bakrie|paramadina|bung\s+hatta|"
    r"bung\s+karno|ekasakti|baiturrahmah|lancang\s+kuning|muslim\s+indonesia|"
    r"bosowa|cokroaminoto|methodist|hkbp|katolik\s+indonesia|kristen\s+indonesia|"
    r"kristen\s+satya|kristen\s+duta|kristen\s+maranatha|kristen\s+petra|"
    r"kristen\s+krida|17\s+agustus|merdeka|bhayangkara)\b",
    re.IGNORECASE,
)

# Official statutory Indonesian state institution name prefixes (reserved exclusively for PTN/PTKIN/PTKN/PTKL).
_OFFICIAL_STATE_PREFIX_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"^universitas\s+negeri\s+[a-z]{3,}"), "PTN"),
    (re.compile(r"^universitas\s+islam\s+negeri\s+[a-z]{3,}"), "PTKIN"),
    (re.compile(r"^institut\s+agama\s+islam\s+negeri\s+[a-z]{3,}"), "PTKIN"),
    (re.compile(r"^sekolah\s+tinggi\s+agama\s+islam\s+negeri\s+[a-z]{3,}"), "PTKIN"),
    (re.compile(r"^institut\s+agama\s+kristen\s+negeri\s+[a-z]{3,}"), "PTKN"),
    (re.compile(r"^sekolah\s+tinggi\s+agama\s+kristen(?:\s+protestan)?\s+negeri\s+[a-z]{3,}"), "PTKN"),
    (re.compile(r"^universitas\s+hindu\s+negeri\s+[a-z]{3,}"), "PTKN"),
    (re.compile(r"^institut\s+agama\s+hindu\s+negeri\s+[a-z]{3,}"), "PTKN"),
    (re.compile(r"^institut\s+hindu\s+dharma\s+negeri\s+[a-z]{3,}"), "PTKN"),
    (re.compile(r"^sekolah\s+tinggi\s+agama\s+hindu\s+negeri\s+[a-z]{3,}"), "PTKN"),
    (re.compile(r"^sekolah\s+tinggi\s+agama\s+katolik\s+negeri\s+[a-z]{3,}"), "PTKN"),
    (re.compile(r"^sekolah\s+tinggi\s+agama\s+buddha\s+negeri\s+[a-z]{3,}"), "PTKN"),
    (re.compile(r"^politeknik\s+negeri\s+[a-z]{3,}"), "PTN"),
    (re.compile(r"^politeknik\s+(?:pertanian|perikanan|perkapalan|elektronik|manufaktur|maritim)\s+negeri\s+[a-z]{3,}"), "PTN"),
    (re.compile(r"^akademi\s+komunitas\s+negeri\s+[a-z]{3,}"), "PTN"),
    (re.compile(r"^politeknik\s+kesehatan\s+kemenkes\s+[a-z]{3,}"), "PTKL"),
)

# Short acronyms that must NEVER be used for loose OCR header extraction (only explicit ref_pt field).
_SAFE_EXACT_REF_ACRONYMS: set[str] = {
    "ugm", "ui", "usu", "unair", "unhas", "unand", "unpad", "undip", "unsri",
    "ulm", "unlam", "usk", "unsyiah", "unsrat", "unud", "undana", "unmul",
    "unram", "unri", "uncen", "unibraw", "unja", "unpatti", "untan", "unsoed",
    "upr", "unej", "unila", "uns", "untad", "uho", "unhalu", "unib", "ut",
    "unp", "upi", "unima", "unm", "unj", "uny", "unesa", "unimed", "unnes",
    "untirta", "utm", "unkhair", "unipa", "unimal", "ung", "undiksha", "ubb",
    "ubt", "unmus", "umrah", "unsam", "unsulbar", "usn", "usn kolaka",
    "untidar", "unsil", "utu", "upnvjt", "upnvj", "upnvy", "unimor", "unsika",
    "itb", "its", "ipb", "itk", "itera", "ith", "ipdn", "pkn stan", "stan",
    "polstat stis", "stis", "stmkg", "stpn", "poltek ssn", "pssn", "unhan",
    "poltekip", "poltekim", "poltekpin",
}

# Header line detector for extracting PT name from OCR text ONLY when SSCASN ref_pt is empty.
_DOC_PT_LINE_RE = re.compile(
    r"^\s*((?:universitas|institut|politeknik|sekolah\s+tinggi|akademi|uin|iain|stain|iakn|iahn|uhn|poltekkes)\s+[a-z0-9\"“”'’().,&/\-\s]{3,90}?)\s*$",
    re.IGNORECASE,
)

# Official state PDDIKTI kode_pt 2-digit prefixes (used as secondary confirmation from Bianglala).
OFFICIAL_STATE_KODE_PREFIXES: frozenset[str] = frozenset({
    "00",  # PTN Kemendiktisaintek
    "20",  # PTKIN Kemenag (UIN/IAIN/STAIN)
    "22",  # PTKN Kristen Negeri
    "24",  # PTKN Hindu Negeri (note: caller checks "negeri" on name for 22/24)
    "26",  # PTKN Katolik Negeri
    "28",  # PTKN Buddha Negeri
    "30", "31", "32", "33", "35", "36", "37", "38", "39", "40",
    "41", "42", "43", "44", "45", "46", "47", "48", "49", "50",
    "51", "52", "53", "54",
})


def normalize_pt_name(raw: str) -> str:
    """Normalize a higher education institution name for strict comparison."""
    s = str(raw or "").strip()
    if not s:
        return ""
    # Strip leading 6-digit kode_pt if present (e.g. "001001 - Universitas Gadjah Mada")
    s = re.sub(r"^(?:\d{6}\s*[-–—]\s*)+", "", s).strip()
    # Remove parenthetical acronyms/campus tags like "(UI)", "(UIN)", "(UPNVJ)"
    s = re.sub(r"\([^)]{1,30}\)", " ", s)
    s = s.lower()
    s = s.replace("`", "'").replace("’", "'").replace("“", '"').replace("”", '"')
    # Normalize common title abbreviations inside UIN names
    s = re.sub(r"\bprof\.?\s*", "profesor ", s)
    s = re.sub(r"\bk\.?\s*h\.?\b", "kiai haji", s)
    s = re.sub(r"\bsulthan\b", "sultan", s)
    s = re.sub(r"\bjendral\b", "jenderal", s)
    s = re.sub(r"\btrunodjoyo\b", "trunojoyo", s)
    s = re.sub(r"\btanjung\s+pura\b", "tanjungpura", s)
    s = re.sub(r"\bhalu\s+oleo\b", "haluoleo", s)
    s = re.sub(r"\bpalangka\s+raya\b", "palangkaraya", s)
    s = re.sub(r"\bcendrawasih\b", "cenderawasih", s)
    s = re.sub(r"\bsembilan\s+belas\b", "sembilanbelas", s)
    s = re.sub(r"\bpembanguan\b", "pembangunan", s)
    s = re.sub(r"\bsepuluh\s+november\b", "sepuluh nopember", s)
    s = re.sub(r"\bar[\s\-]+raniry\b", "ar raniry", s)
    s = re.sub(r"[\"'.,/\\–—\-]+", " ", s)
    s = re.sub(r"\s+", " ", s).strip()

    for pat, repl in _PREFIX_EXPANSIONS:
        if pat.search(s):
            s = pat.sub(repl, s, count=1)
            s = re.sub(r"\s+", " ", s).strip()
            break
    return s


def _strip_trailing_comma_city(raw: str) -> str:
    """Strip trailing ', <City>' ONLY when separated by an explicit comma (Bianglala/SSCASN format)."""
    if "," not in (raw or ""):
        return ""
    head = raw.split(",", 1)[0].strip()
    return head if len(head) >= 5 else ""


class _PtnIndex:
    def __init__(self) -> None:
        self.by_norm: dict[str, dict[str, str]] = {}
        self.by_acronym: dict[str, dict[str, str]] = {}
        self.by_kode: dict[str, dict[str, str]] = {}
        self._loaded = False

    def _ensure_loaded(self) -> None:
        if self._loaded:
            return
        self._loaded = True
        if not _REGISTRY_PATH.is_file():
            return
        try:
            data = json.loads(_REGISTRY_PATH.read_text(encoding="utf-8"))
        except Exception:
            return
        for entry in data.get("entries") or []:
            kode = str(entry.get("kode") or "").strip()
            name = str(entry.get("name") or "").strip()
            category = str(entry.get("category") or "PTN").strip()
            if not name:
                continue
            rec = {"kode": kode, "name": name, "category": category}
            if kode and kode not in self.by_kode:
                self.by_kode[kode] = rec
            raw_variants = [name] + list(entry.get("aliases") or [])
            for raw_v in raw_variants:
                raw_str = str(raw_v or "").strip()
                if not raw_str:
                    continue
                norm_v = normalize_pt_name(raw_str)
                if not norm_v:
                    continue
                if len(norm_v.split()) == 1 and len(norm_v) <= 10:
                    if norm_v in _SAFE_EXACT_REF_ACRONYMS and norm_v not in self.by_acronym:
                        self.by_acronym[norm_v] = rec
                else:
                    if norm_v not in self.by_norm:
                        self.by_norm[norm_v] = rec
                    if norm_v in _SAFE_EXACT_REF_ACRONYMS and norm_v not in self.by_acronym:
                        self.by_acronym[norm_v] = rec
                head = _strip_trailing_comma_city(raw_str)
                if head:
                    nh = normalize_pt_name(head)
                    if nh and len(nh.split()) >= 2 and nh not in self.by_norm:
                        self.by_norm[nh] = rec

        # Additional well-known full-name spelling variants for UIN/PTN
        manual_extras = [
            ("201020", "Universitas Islam Negeri Prof. K.H. Saifuddin Zuhri Purwokerto", "PTKIN"),
            ("201020", "Universitas Islam Negeri Profesor Kiai Haji Saifuddin Zuhri Purwokerto", "PTKIN"),
            ("201029", "Universitas Islam Negeri Syekh Ali Hasan Ahmad Addary Padangsidimpuan", "PTKIN"),
            ("001059", "Universitas Pembangunan Nasional Veteran Jawa Timur", "PTN"),
            ("001061", "Universitas Pembangunan Nasional Veteran Jakarta", "PTN"),
            ("001062", "Universitas Pembangunan Nasional Veteran Yogyakarta", "PTN"),
            ("002003", "IPB University", "PTN"),
        ]
        for kode, alias, cat in manual_extras:
            rec = self.by_kode.get(kode) or {"kode": kode, "name": alias, "category": cat}
            na = normalize_pt_name(alias)
            if na and na not in self.by_norm:
                self.by_norm[na] = rec

    def lookup(self, raw_pt: str, *, allow_acronyms: bool = True) -> dict[str, str] | None:
        self._ensure_loaded()
        text = str(raw_pt or "").strip()
        if not text:
            return None

        # Candidate forms: full string, plus comma-stripped base (e.g. "Universitas Gadjah Mada, Yogyakarta")
        candidates = [text]
        head = _strip_trailing_comma_city(text)
        if head and head != text:
            candidates.append(head)

        for cand in candidates:
            norm = normalize_pt_name(cand)
            if not norm:
                continue
            if norm in self.by_norm:
                return self.by_norm[norm]
            if allow_acronyms and norm in self.by_acronym:
                return self.by_acronym[norm]

        # Official statutory state-name pattern match (strictly blocked if private markers appear)
        norm_full = normalize_pt_name(text)
        if norm_full and not _PRIVATE_GUARD_RE.search(norm_full):
            for pat, cat in _OFFICIAL_STATE_PREFIX_PATTERNS:
                if pat.search(norm_full):
                    return {"kode": "", "name": text.split(",", 1)[0].strip(), "category": cat}
        return None


_INDEX = _PtnIndex()


def extract_pt_from_doc_text(doc_text: str) -> str:
    """Extract a probable university/institution name from the header of transcript OCR text."""
    lines = [re.sub(r"\s+", " ", ln).strip() for ln in (doc_text or "").splitlines() if ln.strip()]
    for line in lines[:28]:
        if len(line) < 6 or len(line) > 105:
            continue
        # Skip labels/sentences that happen to start with institution words
        if re.search(r"\b(?:fakultas|program\s+studi|prodi|jurusan|transkrip|nilai|akreditasi|terakreditasi|sk\s+ban)\b", line, re.IGNORECASE):
            continue
        m = _DOC_PT_LINE_RE.match(line)
        if m:
            cand = m.group(1).strip(" .,:;-–—")
            if len(cand.split()) >= 2:
                return cand
    return ""


def is_official_state_kode_pt(kode_pt: str, pt_name: str = "") -> bool:
    """Check whether a 6-digit PDDIKTI/BAN-PT kode_pt belongs to an official state PTN/PTKIN/PTKN/PTKL."""
    code = str(kode_pt or "").strip()
    if len(code) != 6 or not code.isdigit():
        return False
    pref = code[:2]
    if pref not in OFFICIAL_STATE_KODE_PREFIXES:
        return False
    if pref in ("22", "24") and pt_name and "negeri" not in pt_name.lower():
        return False
    return True


def classify_pt_status(ref_pt: str = "", doc_text: str = "") -> dict[str, Any]:
    """Classify an applicant's institution as PTN (negeri), PTS (swasta), or unknown.

    Prioritizes the structured SSCASN `perguruan_tinggi` field (`ref_pt`). Falls back to
    extracting the institution header from `doc_text` ONLY when `ref_pt` is empty.
    """
    clean_ref = re.sub(r"\s+", " ", str(ref_pt or "")).strip()
    if clean_ref:
        hit = _INDEX.lookup(clean_ref, allow_acronyms=True)
        if hit:
            return {
                "status": "ptn",
                "matched_name": hit["name"],
                "kode_pt": hit["kode"],
                "category": hit["category"],
                "input_pt": clean_ref,
                "source": "ref_pt",
            }
        return {
            "status": "pts",
            "matched_name": "",
            "kode_pt": "",
            "category": "PTS",
            "input_pt": clean_ref,
            "source": "ref_pt",
        }

    extracted = extract_pt_from_doc_text(doc_text)
    if extracted:
        hit = _INDEX.lookup(extracted, allow_acronyms=False)
        if hit:
            return {
                "status": "ptn",
                "matched_name": hit["name"],
                "kode_pt": hit["kode"],
                "category": hit["category"],
                "input_pt": extracted,
                "source": "ocr_text",
            }
        return {
            "status": "pts",
            "matched_name": "",
            "kode_pt": "",
            "category": "PTS",
            "input_pt": extracted,
            "source": "ocr_text",
        }

    return {
        "status": "unknown",
        "matched_name": "",
        "kode_pt": "",
        "category": "",
        "input_pt": "",
        "source": "",
    }
