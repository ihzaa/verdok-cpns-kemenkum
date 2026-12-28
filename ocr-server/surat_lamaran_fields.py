"""Extraction and SSCASN cross-checking for Surat Lamaran 5 formasi/pendidikan fields.

Verifies the 5 key fields on SSCASN 2026 Surat Lamaran (Bahan Verdok CPNS 2026 Slide 11
"Cek kesesuaian data" & Juknis Bab IV No. 2):
  1. Pendidikan
  2. Perguruan Tinggi (or Nama Sekolah for SLTA)
  3. Jenis kebutuhan
  4. Jabatan yang dilamar
  5. Penempatan
"""

from __future__ import annotations

import re
from difflib import SequenceMatcher
from typing import Any

_OCR_CONFUSABLES = str.maketrans({"L": "I", "1": "I", "0": "O", "8": "B", "5": "S"})

_ORPHAN_INSTITUTION_RE = re.compile(
    r"^(?:SMAN|SMKN|SMA|SMK|MAN|MA\s+(?:NEGERI|N\b|\d)|MAK|MADRASAH\s+ALIYAH|"
    r"SEKOLAH\s+(?:MENENGAH|TINGGI)|UNIVERSITAS|INSTITUT|POLITEKNIK|AKADEMI|"
    r"UIN|IAIN|STAIN|STIE|STIH|STIKES|STMIK|STISIP|STIA|STKIP|STIKOM|IKIP|UPN|PKBM|SKB)\b",
    re.IGNORECASE,
)

_PLACEHOLDER_RE = re.compile(r"^(?:-+|–+|—+|n/?a|null|none|tidak\s+ada|\.+)$", re.IGNORECASE)

# Labels that mark ANY row inside the Surat Lamaran biodata block (stops multi-line bleed)
_ANY_LAMARAN_LABEL_RE = re.compile(
    r"^(?:"
    r"nama(?:\s+lengkap)?|"
    r"nik|nomor\s+induk\s+kependudukan|"
    r"tempat(?:\s*[,/&]\s*|\s+dan\s+|\s+)t(?:g[l!1i]|anggal)\s*lahir|ttl|"
    r"jen[il1]s[\s.\-]+kelam[il1]n|"
    r"alamat(?:\s+(?:dom[il1]s[il1]l[il1]|sesua[il1]\s+ktp|saat\s+[il1]n[il1]))?|"
    r"(?:nomor|no\.?)\s*(?:handphone|hp|telepon|telp|wa)|"
    r"e[\s\-]*ma[il1]l|"
    r"pend[il1]k?d[il1]kan(?:\s+terakh[il1]r)?|"
    r"(?:nama\s+|asal\s+)?perguruan[\s.\-]+t[il1]ngg[il1](?:\s*/\s*(?:sekolah|institusi))?|"
    r"asal[\s.\-]+(?:sekolah|pt)|"
    r"nama[\s.\-]+sekolah|"
    r"sek[o0][il1]ah(?:\s*/\s*(?:perguruan[\s.\-]+t[il1]ngg[il1]|madrasah|pt|institusi))?(?=\s*[:;：]|\s*$|\s+(?!\s|(?:menengah|tinggi|dasar|kejuruan|negeri|swasta|islam|kristen|katolik|luar|no\.?\s*\d|rt\b|rw\b|blok\b|kav\b|gg\b)\b))|"
    r"jen[il1]s[\s.\-]+(?:kebutu[hn]an|formas[il1])|"
    r"jabatan(?:\s+(?:yang|yg)\s+[a-z0-9]{3,12})?|"
    r"(?:(?:un[il1]t|lokas[il1])[\s.\-]+)?penempatan|"
    r"lokas[il1][\s.\-]+formas[il1]"
    r")(?:\s*[:;：]|\s*$|\s+)",
    re.IGNORECASE,
)

# Prose lines right after "Penempatan" that end the biodata block (tolerant to OCR typos like "menyampalkan"/"denqan")
_BODY_STOP_RE = re.compile(
    r"(?:"
    r"^\W*d[eo]n[gq]an[\s.\-]+[il1]n[il1]\b|"
    r"^\W*sebaga[il1][\s.\-]+bahan\b|"
    r"^\W*d[il1]sampa[il1]kan\s+dokumen\b|"
    r"^\W*selanjutnya\b|"
    r"^\W*(?:d[il1]\s+)?[il1]ingkungan\s+kementer[il1]an\b|"
    r"^\W*1\.\s*(?:scan|tidak\s+pernah|warga\s+negara)\b|"
    r"^\W*hormat\s+saya\b|"
    r"^\W*surat\s+pernyataan\b|"
    r"\bsurat\s+[il1]amaran\s+untuk\b|"
    r"\bmenyampa[il1]kan\s+surat\b|"
    r"\bcalon\s+pegawa[il1]\s+neger[il1]\b|"
    r"\bsebaga[il1]\s+bahan\s+pert[il1]mbangan\b|"
    r"\bdokumen\s+kelengkapan\b|"
    r"\btahun\s+anggaran\s+20\d{2}\b"
    r")",
    re.IGNORECASE,
)

_TRAILING_PROSE_RE = re.compile(
    r"(?:\s*[,.;]?\s*d[eo]n[gq]an[\s.\-]+[il1]n[il1]\b.*|"
    r"\s+untuk\s+dapat\s+menjad[il1]\b.*|"
    r"\s+sebaga[il1]\s+bahan\s+pert[il1]mbangan\b.*|"
    r"\s+surat\s+[il1]amaran\s+untuk\b.*)$",
    re.IGNORECASE,
)

# Completed single-line Penempatan endings (never wrap onto subsequent lines)
_PENEMPATAN_COMPLETE_RE = re.compile(
    r"(?:kantor\s+w[il1t][il1ts]?[a-z]{2,5}|un[il1]t\s+utama)\s*$",
    re.IGNORECASE,
)

_PENEMPATAN_PROSE_START_RE = re.compile(
    r"^\W*(?:d[eo]n[gq]an|untuk|sebaga[il1]|d[il1]sampa[il1]kan|[il1]ingkungan|yang|melalu[il1]|dem[il1]k[il1]an|atas|berdasarkan)\b",
    re.IGNORECASE,
)

_FIELD_LABEL_RES: list[tuple[str, re.Pattern[str], int]] = [
    (
        "pendidikan",
        re.compile(r"^pend[il1]k?d[il1]kan(?:\s+terakh[il1]r)?(?:\s*[:;：]\s*|\s+|$)", re.IGNORECASE),
        2,
    ),
    (
        "perguruan_tinggi",
        re.compile(
            r"^(?:(?:nama\s+|asal\s+)?perguruan[\s.\-]+t[il1]ngg[il1](?:\s*/\s*(?:sekolah|institusi))?|"
            r"asal[\s.\-]+(?:sekolah|pt)|nama[\s.\-]+sekolah|"
            r"sek[o0][il1]ah(?:\s*/\s*(?:perguruan[\s.\-]+t[il1]ngg[il1]|madrasah|pt|institusi))?"
            r"(?=\s*[:;：]|\s*$|\s+(?!\s|(?:menengah|tinggi|dasar|kejuruan|negeri|swasta|islam|kristen|katolik|luar|no\.?\s*\d|rt\b|rw\b|blok\b|kav\b|gg\b)\b)))"
            r"(?:\s*[:;：]\s*|\s+|$)",
            re.IGNORECASE,
        ),
        3,
    ),
    (
        "jenis_kebutuhan",
        re.compile(r"^jen[il1]s[\s.\-]+(?:kebutu[hn]an|formas[il1])(?:\s*[:;：]\s*|\s+|$)", re.IGNORECASE),
        2,
    ),
    (
        "jabatan",
        re.compile(
            r"^jabatan(?:\s+(?:yang|yg)\s+[a-z0-9]{3,12})?(?:\s*[:;：]\s*|\s+|$)",
            re.IGNORECASE,
        ),
        3,
    ),
    (
        "penempatan",
        re.compile(
            r"^(?:(?:(?:un[il1]t|lokas[il1])[\s.\-]+)?penempatan|lokas[il1][\s.\-]+formas[il1])(?:\s*[:;：]\s*|\s+|$)",
            re.IGNORECASE,
        ),
        5,
    ),
]

_FUZZY_LABELS: list[tuple[str, str, int]] = [
    ("pendidikan", "pendidikan", 2),
    ("perguruan_tinggi", "perguruan tinggi", 3),
    ("perguruan_tinggi", "sekolah", 3),
    ("jenis_kebutuhan", "jenis kebutuhan", 2),
    ("jenis_kebutuhan", "jenis formasi", 2),
    ("jabatan", "jabatan yang dilamar", 3),
    ("penempatan", "penempatan", 5),
    ("penempatan", "lokasi formasi", 5),
]

_FIELD_DISPLAY_LABELS: dict[str, str] = {
    "pendidikan": "Pendidikan",
    "perguruan_tinggi": "Perguruan Tinggi",
    "jenis_kebutuhan": "Jenis Kebutuhan",
    "jabatan": "Jabatan yang Dilamar",
    "penempatan": "Penempatan",
}

_FIELD_ORDER = ("pendidikan", "perguruan_tinggi", "jenis_kebutuhan", "jabatan", "penempatan")


def _clean_ref_value(val: str | None) -> str:
    s = re.sub(r"\s+", " ", str(val or "")).strip()
    if not s or _PLACEHOLDER_RE.fullmatch(s):
        return ""
    return s


def _strip_leading_sep(s: str) -> str:
    s = re.sub(r"^[\s:;：]+", "", s or "")
    s = re.sub(r"^[.·]+\s+", "", s)
    return s.strip()


def _match_field_label(line: str) -> tuple[str, str, int, bool] | None:
    """Return (field_key, inline_value, max_extra_lines, has_colon) if `line` starts with one of the 5 labels."""
    ln = line.strip()
    if not ln:
        return None

    for key, pat, max_extra in _FIELD_LABEL_RES:
        m = pat.match(ln)
        if m:
            matched_prefix = ln[: m.end() + 1]
            has_colon = bool(re.search(r"[:;：]", matched_prefix))
            rest = _strip_leading_sep(ln[m.end() :])
            # Guard against matching a wrapped address or prose sentence ("Pendidikan No. 5", "Pendidikan tinggi...")
            if key == "pendidikan" and not has_colon:
                if re.match(r"^(?:tinggi|dasar|nasional|menengah\s+yang|no\.?\s*\d|rt\b|rw\b|blok\b|kav\b|gg\b)", rest, re.IGNORECASE):
                    return None
            return key, rest, max_extra, has_colon

    # Fuzzy fallback for OCR-noisy labels when a colon separator is present (e.g. "Penempalan : ...", "Jenis.kebutunan : ...")
    m_col = re.match(r"^([A-Za-z0-9/\s.\-]{4,30})\s*[:;：]\s*(.*)$", ln)
    if m_col:
        left_norm = re.sub(r"[.\-]+", " ", m_col.group(1).strip().lower())
        left_norm = re.sub(r"\s+", " ", left_norm).strip()
        # Reject unrelated biodata labels that could look vaguely similar
        if re.match(r"^(?:jenis\s+kelamin|nama|nik|alamat|tempat|nomor|e[\s-]*mail)\b", left_norm):
            return None
        best_key = ""
        best_extra = 2
        best_score = 0.0
        for key, canonical, max_extra in _FUZZY_LABELS:
            score = SequenceMatcher(None, left_norm, canonical).ratio()
            if score > best_score:
                best_score = score
                best_key = key
                best_extra = max_extra
        if best_score >= 0.80:
            return best_key, _strip_leading_sep(m_col.group(2)), best_extra, True

    return None


def _is_stop_line(line: str, has_value: bool = False) -> bool:
    ln = line.strip()
    if not ln:
        return True
    if _BODY_STOP_RE.search(ln):
        return True
    if _ANY_LAMARAN_LABEL_RE.match(ln):
        return True
    # Once we already have a value, a line starting with ":" is the next row's value (OCR dropped its label)
    if has_value and re.match(r"^[:;：]\s*\S", ln):
        return True
    # Also catch fuzzy OCR-noisy labels with a colon so a blank/populated field never steals the next row
    m_col = re.match(r"^([A-Za-z0-9/\s.\-]{4,30})\s*[:;：]", ln)
    if m_col:
        left_norm = re.sub(r"[.\-]+", " ", m_col.group(1).strip().lower())
        left_norm = re.sub(r"\s+", " ", left_norm).strip()
        for _, canonical, _ in _FUZZY_LABELS:
            if SequenceMatcher(None, left_norm, canonical).ratio() >= 0.80:
                return True
    return False


def _extract_from_text(text: str) -> dict[str, str]:
    out = {k: "" for k in _FIELD_ORDER}
    lines = [ln.strip() for ln in (text or "").splitlines() if ln.strip()]
    if not lines:
        return out

    # Limit scan to the header/biodata portion before the body statements
    # (If a field line itself has inline prose appended on the same line, keep it so _TRAILING_PROSE_RE strips the prose!)
    header_lines: list[str] = []
    for ln in lines:
        if _BODY_STOP_RE.search(ln):
            if _match_field_label(ln):
                header_lines.append(ln)
            break
        header_lines.append(ln)
    if not header_lines:
        return out

    i = 0
    n = len(header_lines)
    had_colon: dict[str, bool] = {}
    field_line_idx: dict[str, int] = {}
    while i < n:
        hit = _match_field_label(header_lines[i])
        if not hit:
            i += 1
            continue

        key, inline_val, max_extra, has_col = hit
        if out[key] and (had_colon.get(key) or not has_col):
            i += 1
            continue

        parts: list[str] = []
        if inline_val and not _PLACEHOLDER_RE.fullmatch(inline_val):
            parts.append(inline_val)

        j = i + 1
        consumed_extra = 0
        while j < n and consumed_extra < max_extra:
            nxt = header_lines[j]
            if re.fullmatch(r"[:;：]+", nxt):
                has_col = True
                j += 1
                continue
            if _is_stop_line(nxt, has_value=bool(parts)):
                break
            if key == "pendidikan" and parts and _ORPHAN_INSTITUTION_RE.match(nxt):
                break
            if key == "penempatan" and parts:
                cur_joined = " ".join(parts)
                if _PENEMPATAN_COMPLETE_RE.search(cur_joined) or _PENEMPATAN_PROSE_START_RE.match(nxt):
                    break
            cleaned_nxt = _strip_leading_sep(nxt)
            if cleaned_nxt:
                parts.append(cleaned_nxt)
                consumed_extra += 1
            j += 1

        joined = re.sub(r"\s+", " ", " ".join(parts)).strip()
        joined = _TRAILING_PROSE_RE.sub("", joined).strip()
        if _PLACEHOLDER_RE.fullmatch(joined):
            joined = ""
        out[key] = joined
        had_colon[key] = has_col
        field_line_idx[key] = i
        i = j if j > i + 1 else i + 1

    # Positional recovery: if OCR dropped the "Perguruan Tinggi" label leaving an orphan ": <SCHOOL>"
    # (or a colonless school/university name) directly between Pendidikan and Jenis kebutuhan, recover it cleanly.
    # Never trigger when the "Perguruan Tinggi" label itself was present and genuinely left blank!
    if not out["perguruan_tinggi"] and "perguruan_tinggi" not in field_line_idx and "pendidikan" in field_line_idx:
        start_idx = field_line_idx["pendidikan"] + 1
        end_idx = field_line_idx.get("jenis_kebutuhan", field_line_idx.get("jabatan", min(n, start_idx + 3)))
        for k in range(start_idx, min(n, end_idx)):
            ln_k = header_lines[k]
            m_orphan = re.match(r"^[:;：]\s*(\S.+)$", ln_k)
            if m_orphan:
                cand = m_orphan.group(1).strip()
                if not _PLACEHOLDER_RE.fullmatch(cand):
                    out["perguruan_tinggi"] = cand
                    break
            elif _ORPHAN_INSTITUTION_RE.match(ln_k) and not _is_stop_line(ln_k, has_value=True):
                out["perguruan_tinggi"] = ln_k.strip()
                break

    return out


def extract_surat_lamaran_fields(full_text: str, reconstructed_text: str = "") -> dict[str, str]:
    """Extract the 5 biodata/formasi fields from Surat Lamaran text.

    When `reconstructed_text` (from Y-sorted word boxes) is supplied, it is used to
    fill any fields missed by raw block-ordered PDF text extraction (e.g. digital SSCASN PDFs).
    """
    primary = _extract_from_text(full_text)
    if reconstructed_text and any(not primary[k] for k in _FIELD_ORDER):
        secondary = _extract_from_text(reconstructed_text)
        for k in _FIELD_ORDER:
            if not primary[k] and secondary[k]:
                primary[k] = secondary[k]
    return primary


def _ocr_skeleton(s: str) -> str:
    return re.sub(r"\s+", "", s.upper()).translate(_OCR_CONFUSABLES)


def _similar(a: str, b: str, ratio_thr: float = 0.86, skel_thr: float = 0.88) -> bool:
    if not a or not b:
        return False
    if a == b:
        return True
    if SequenceMatcher(None, a, b).ratio() >= ratio_thr:
        return True
    ca, cb = a.replace(" ", ""), b.replace(" ", "")
    if ca == cb or SequenceMatcher(None, ca, cb).ratio() >= ratio_thr:
        return True
    sa, sb = _ocr_skeleton(ca), _ocr_skeleton(cb)
    if sa == sb or SequenceMatcher(None, sa, sb).ratio() >= skel_thr:
        return True
    return False


# ---------- 1. PENDIDIKAN MATCHER ----------

_SLTA_FAMILY_RE = re.compile(
    r"^(?:SLTA(?:SMA|SMK|MA|SEDERAJAT)?|SMA|SMK|MA|MAK|STM|SMEA|SPG|PAKET\s*C)\b",
    re.IGNORECASE,
)

_JENJANG_PREFIX_RES: list[tuple[str, re.Pattern[str]]] = [
    ("S2", re.compile(r"^(?:S\s*[-]?\s*2|STRATA\s*[-]?\s*2|MAGISTER)\b\s*[/\-:,]?\s*", re.IGNORECASE)),
    ("S1", re.compile(r"^(?:S\s*[-]?\s*1|STRATA\s*[-]?\s*1|SARJANA)\b\s*[/\-:,]?\s*", re.IGNORECASE)),
    ("D4", re.compile(r"^(?:D\s*[-]?\s*(?:IV|4)|DIPLOMA\s*[-]?\s*(?:IV|4))\b\s*[/\-:,]?\s*", re.IGNORECASE)),
    ("D3", re.compile(r"^(?:D\s*[-]?\s*(?:III|3)|DIPLOMA\s*[-]?\s*(?:III|3))\b\s*[/\-:,]?\s*", re.IGNORECASE)),
]

_PRODI_SHARED_PREFIXES = (
    "ADMINISTRASI ",
    "MANAJEMEN ",
    "TEKNOLOGI ",
    "TEKNIK ",
    "DESAIN ",
    "SISTEM ",
    "BAHASA ",
    "SASTRA ",
    "ILMU ",
    "SENI ",
)


_TEKNIK_ABBR_FIELDS = (
    r"informatika(?!\s+multimedia\s+digital\b)|sipil|mesin|elektro|industri|kimia|komputer|"
    r"lingkungan|arsitektur|fisika|geologi|geofisika|geodesi|geomatika|pertambangan|"
    r"perminyakan|metalurgi|material|nuklir|kelautan|perkapalan|penerbangan|dirgantara|"
    r"aeronautika|pesawat|telekomunikasi|mekatronika|biomedis|biomedik|biosistem|bioproses|"
    r"konstruksi|tekstil|tenaga|energi|pembangkit|perancangan|pengairan|otomasi|automasi|"
    r"robotika|instrumentasi|planologi|multimedia|sistem|manufaktur|logistik|keselamatan|"
    r"grafika|perkeretaapian|sumber\s*daya|kosmetik|bioenergi|transportasi|infrastruktur|"
    r"kehutanan"
)
_TEKNIK_ABBR_RE = re.compile(
    rf"(?<![A-Z.])(?:T|TEK|TEKN)(?:\s*\.\s*|\s+)(?=(?:{_TEKNIK_ABBR_FIELDS})\b)",
    re.IGNORECASE,
)


def _split_jenjang_prodi(val: str) -> tuple[str, str]:
    raw_up = _TEKNIK_ABBR_RE.sub("TEKNIK ", (val or "").upper())
    s = re.sub(r"[^A-Z0-9\s/\-]", " ", raw_up)
    s = re.sub(r"\s+", " ", s).strip()
    if not s:
        return "", ""
    for jenjang, pat in _JENJANG_PREFIX_RES:
        m = pat.match(s)
        if m:
            body = re.sub(r"[^A-Z0-9\s]", " ", s[m.end() :])
            body = re.sub(r"\s+", " ", body).strip()
            return jenjang, body
    if _SLTA_FAMILY_RE.match(s):
        return "SLTA", s
    body = re.sub(r"[^A-Z0-9\s]", " ", s)
    return "", re.sub(r"\s+", " ", body).strip()


def _pendidikan_match(doc_val: str, ref_val: str) -> bool:
    dj, db = _split_jenjang_prodi(doc_val)
    rj, rb = _split_jenjang_prodi(ref_val)
    if not (dj or db) or not (rj or rb):
        return False

    # SLTA family matches any SLTA/SMA/SMK/MA/MAK/STM/Paket C, never S-1/D-III/D-IV/S-2
    if dj == "SLTA" or rj == "SLTA":
        return dj == "SLTA" and rj == "SLTA"

    # Explicit PT jenjang must NEVER cross-match (e.g. D-IV != S-1, S-2 != S-1)
    if dj and rj and dj != rj:
        return False

    if not db or not rb:
        return False

    # Official Kemenkum synonym: S-1 Hukum <-> S-1 Ilmu Hukum (and S-2 Hukum <-> S-2 Ilmu Hukum)
    if {db, rb} == {"HUKUM", "ILMU HUKUM"}:
        return True

    # Guard against two distinct prodis sharing a generic prefix (e.g. TEKNIK MESIN vs TEKNIK ELEKTRO)
    for pref in _PRODI_SHARED_PREFIXES:
        if db.startswith(pref) and rb.startswith(pref):
            rem_d = db[len(pref) :].strip()
            rem_r = rb[len(pref) :].strip()
            if rem_d and rem_r:
                return _similar(rem_d, rem_r, ratio_thr=0.84, skel_thr=0.86)

    return _similar(db, rb, ratio_thr=0.87, skel_thr=0.89)


# ---------- 2. PERGURUAN TINGGI / SEKOLAH MATCHER ----------

_INST_SHARED_PREFIXES = (
    "UNIVERSITAS ISLAM NEGERI ",
    "UNIVERSITAS MUHAMMADIYAH ",
    "UNIVERSITAS NEGERI ",
    "UNIVERSITAS ISLAM ",
    "UNIVERSITAS KRISTEN ",
    "UNIVERSITAS KATOLIK ",
    "UNIVERSITAS ",
    "INSTITUT TEKNOLOGI ",
    "INSTITUT AGAMA ISLAM NEGERI ",
    "INSTITUT AGAMA ISLAM ",
    "INSTITUT ",
    "POLITEKNIK NEGERI ",
    "POLITEKNIK ",
    "SEKOLAH TINGGI ILMU ",
    "SEKOLAH TINGGI ",
    "SMAN ",
    "SMKN ",
    "MAN ",
    "SMA ",
    "SMK ",
    "MA ",
)


def _norm_institution(val: str) -> str:
    s = re.sub(r"[^A-Z0-9\s]", " ", (val or "").upper())
    s = re.sub(r"\s+", " ", s).strip()
    if not s:
        return ""
    replacements = [
        (r"\bNEGRI\b", "NEGERI"),
        (r"\bSEKOLAH\s+MENENGAH\s+ATAS\s+NEGERI\b", "SMAN"),
        (r"\bSMA\s+NEGERI\b", "SMAN"),
        (r"\bSMA\s+N\b", "SMAN"),
        (r"\bSEKOLAH\s+MENENGAH\s+ATAS\b", "SMA"),
        (r"\bSEKOLAH\s+MENENGAH\s+KEJURUAN\s+NEGERI\b", "SMKN"),
        (r"\bSMK\s+NEGERI\b", "SMKN"),
        (r"\bSMK\s+N\b", "SMKN"),
        (r"\bSEKOLAH\s+MENENGAH\s+KEJURUAN\b", "SMK"),
        (r"\bMADRASAH\s+ALIYAH\s+NEGERI\b", "MAN"),
        (r"\bMA\s+NEGERI\b", "MAN"),
        (r"\bMA\s+N\b", "MAN"),
        (r"\bMADRASAH\s+ALIYAH\b", "MA"),
        (r"\bUNIV\b", "UNIVERSITAS"),
        (r"\bINST\b", "INSTITUT"),
        (r"\bPOLTEK\b", "POLITEKNIK"),
    ]
    for pat, repl in replacements:
        s = re.sub(pat, repl, s)
    # Separate OCR-glued school prefix + number ("SMAN1 MESSAWA" -> "SMAN 1 MESSAWA")
    s = re.sub(r"\b(SMAN|SMKN|MAN|SMA|SMK|MA)(\d+)\b", r"\1 \2", s)
    # Normalize OCR/Roman 1/2/3 right after school prefix (e.g. "SMAN I MESSAWA" -> "SMAN 1 MESSAWA")
    s = re.sub(r"\b(SMAN|SMKN|MAN|SMA|SMK|MA)\s+III(?=\s+[A-Z]|$)", r"\1 3", s)
    s = re.sub(r"\b(SMAN|SMKN|MAN|SMA|SMK|MA)\s+II(?=\s+[A-Z]|$)", r"\1 2", s)
    s = re.sub(r"\b(SMAN|SMKN|MAN|SMA|SMK|MA)\s+[IL](?=\s+[A-Z]|$)", r"\1 1", s)
    # Strip leading zeros in school numbers ("SMAN 01 MESSAWA" -> "SMAN 1 MESSAWA")
    s = re.sub(r"\b0+(\d+)\b", r"\1", s)
    return re.sub(r"\s+", " ", s).strip()


def _school_family(norm_inst: str) -> str:
    if re.match(r"^(?:SMAN|SMA)\b", norm_inst):
        return "SMA"
    if re.match(r"^(?:SMKN|SMK|STM|SMEA)\b", norm_inst):
        return "SMK"
    if re.match(r"^(?:MAN|MA|MAK)\b", norm_inst):
        return "MA"
    return ""


def _perguruan_tinggi_match(doc_val: str, ref_val: str) -> bool:
    na, nb = _norm_institution(doc_val), _norm_institution(ref_val)
    if not na or not nb:
        return False

    # School type must never cross-match (SMAN 1 BANDUNG != SMKN 1 BANDUNG != MAN 1 BANDUNG)
    fa, fb = _school_family(na), _school_family(nb)
    if fa and fb and fa != fb:
        return False

    # School numbers must NEVER conflict (SMAN 1 MESSAWA != SMAN 2 MESSAWA)
    nums_a = re.findall(r"\d+", na)
    nums_b = re.findall(r"\d+", nb)
    if nums_a and nums_b and nums_a != nums_b:
        return False

    if na == nb:
        return True

    # Guard shared prefixes so "UNIVERSITAS MUHAMMADIYAH YOGYAKARTA" != "... SURAKARTA"
    for pref in _INST_SHARED_PREFIXES:
        if na.startswith(pref) and nb.startswith(pref):
            rem_a = na[len(pref) :].strip()
            rem_b = nb[len(pref) :].strip()
            if rem_a and rem_b:
                if _similar(rem_a, rem_b, ratio_thr=0.82, skel_thr=0.85):
                    return True
                # Allow minor suffix truncation on long names if >= 2 distinguishing tokens all match
                ta, tb = rem_a.split(), rem_b.split()
                shorter, longer = (ta, set(tb)) if len(ta) <= len(tb) else (tb, set(ta))
                if len(shorter) >= 2 and all(t in longer for t in shorter):
                    return True
                return False

    return _similar(na, nb, ratio_thr=0.84, skel_thr=0.86)


# ---------- 3. JENIS KEBUTUHAN MATCHER ----------

def _canonical_jenis_kebutuhan(val: str) -> str:
    s = re.sub(r"[^A-Z0-9\s]", " ", (val or "").upper())
    s = re.sub(r"\s+", " ", s).strip()
    if not s:
        return ""
    if re.search(r"\b(?:LULUSAN\s+TERBA[IL1]K|CUM\s*LAUDE|DENGAN\s+PUJ[IL1]AN)\b", s):
        return "cum_laude"
    if re.search(r"\b(?:D[IL1]SAB[IL1]L[IL1]TAS|PENYANDANG\s+D[IL1]SAB)\b", s):
        return "disabilitas"
    if re.search(r"\b(?:PAPUA|OAP)\b", s):
        return "oap"
    if re.search(r"\b(?:UMUM|URNUM|UMURN)\b", s):
        return "umum"
    return s


def _jenis_kebutuhan_match(doc_val: str, ref_val: str) -> bool:
    ca, cb = _canonical_jenis_kebutuhan(doc_val), _canonical_jenis_kebutuhan(ref_val)
    return bool(ca and cb and ca == cb)


# ---------- 4. JABATAN YANG DILAMAR MATCHER ----------

_JABATAN_RANK_RE = re.compile(r"\b(AHLI\s+PERTAMA|ASISTEN\s+AHLI|TERAMPIL|MAHIR|PENYELIA)\b", re.IGNORECASE)
_JABATAN_SHARED_PREFIXES = (
    "PEMERIKSA ",
    "ANALIS ",
    "PENYULUH ",
    "PENATA KELOLA ",
    "PENATA ",
    "PENGOLAH ",
    "PENGADMINISTRASI ",
    "PRANATA ",
)


def _norm_jabatan(val: str) -> tuple[str, str]:
    s = re.sub(r"[^A-Z0-9\s]", " ", (val or "").upper())
    s = re.sub(r"\s+", " ", s).strip()
    if not s:
        return "", ""
    # Canonicalize SSCASN short vs Pengumuman long SPBE jabatan name
    s = re.sub(
        r"\bSISTEM\s+PEMERINTAHAN\s+BERBASIS\s+ELEKTRONIK(?:\s+SPBE)?\b",
        "SPBE",
        s,
    )
    s = re.sub(r"\bSPBE\s+SPBE\b", "SPBE", s)
    rank = ""
    m_rank = _JABATAN_RANK_RE.search(s)
    if m_rank:
        rank = re.sub(r"\s+", " ", m_rank.group(1).upper()).strip()
        s = _JABATAN_RANK_RE.sub(" ", s)
    core = re.sub(r"\s+", " ", s).strip()
    return core, rank


def _jabatan_match(doc_val: str, ref_val: str) -> bool:
    core_a, rank_a = _norm_jabatan(doc_val)
    core_b, rank_b = _norm_jabatan(ref_val)
    if not core_a or not core_b:
        return False
    if rank_a and rank_b and rank_a != rank_b:
        return False

    for pref in _JABATAN_SHARED_PREFIXES:
        if core_a.startswith(pref) and core_b.startswith(pref):
            rem_a = core_a[len(pref) :].strip()
            rem_b = core_b[len(pref) :].strip()
            if rem_a and rem_b:
                return _similar(rem_a, rem_b, ratio_thr=0.84, skel_thr=0.86)

    return _similar(core_a, core_b, ratio_thr=0.86, skel_thr=0.88)


# ---------- 5. PENEMPATAN MATCHER ----------

_OLD_KEMENKUMHAM_SEG_RE = re.compile(r"\b(?:DAN\s+HAM|HAK\s+ASASI\s+MANUSIA|KEMENKUMHAM)\b", re.IGNORECASE)


def _norm_penempatan(val: str) -> str:
    s = (val or "").upper()
    # Replace pipe / dash / slash / punctuation with spaces
    s = re.sub(r"[|/\-–—,:;.]", " ", s)
    s = re.sub(r"[^A-Z0-9\s]", " ", s)
    s = re.sub(r"\s+", " ", s).strip()
    if not s:
        return ""
    # Strip standalone OCR pipe-confusion tokens ("I", "L", "1") sitting between unit names
    s = re.sub(
        r"\b(KEMENTERIAN\s+HUKUM|HUKUM|INTELEKTUAL|UNDANGAN)\s+[IL1]\s+"
        r"(BADAN|DIREKTORAT|SEKRETARIAT|INSPEKTORAT|KANTOR|UNIT|BALAI|POLITEKNIK)\b",
        r"\1 \2",
        s,
    )
    return re.sub(r"\s+", " ", s).strip()


def _penempatan_match(doc_val: str, ref_val: str) -> bool:
    if bool(_OLD_KEMENKUMHAM_SEG_RE.search(doc_val or "")) != bool(_OLD_KEMENKUMHAM_SEG_RE.search(ref_val or "")):
        return False
    na, nb = _norm_penempatan(doc_val), _norm_penempatan(ref_val)
    if not na or not nb:
        return False
    if na == nb:
        return True

    # Strip shared "KEMENTERIAN HUKUM" prefix so "Kantor Wilayah" never fuzzy-matches "Unit Utama"
    prefix = "KEMENTERIAN HUKUM "
    if na.startswith(prefix) and nb.startswith(prefix):
        rem_a = na[len(prefix) :].strip()
        rem_b = nb[len(prefix) :].strip()
        if rem_a and rem_b:
            return _similar(rem_a, rem_b, ratio_thr=0.84, skel_thr=0.86)

    return _similar(na, nb, ratio_thr=0.85, skel_thr=0.87)


_MATCHERS = {
    "pendidikan": _pendidikan_match,
    "perguruan_tinggi": _perguruan_tinggi_match,
    "jenis_kebutuhan": _jenis_kebutuhan_match,
    "jabatan": _jabatan_match,
    "penempatan": _penempatan_match,
}


def evaluate_surat_lamaran_fields(
    full_text: str,
    reference: dict[str, str] | None,
    reconstructed_text: str = "",
) -> dict[str, Any]:
    """Cross-check the 5 Surat Lamaran formasi/pendidikan fields against SSCASN reference."""
    extracted = extract_surat_lamaran_fields(full_text, reconstructed_text=reconstructed_text)
    ref = reference or {}
    ref_map = {
        "pendidikan": _clean_ref_value(ref.get("pendidikan") or ref.get("prodi")),
        "perguruan_tinggi": _clean_ref_value(ref.get("perguruan_tinggi")),
        "jenis_kebutuhan": _clean_ref_value(ref.get("jenis_kebutuhan") or ref.get("jenis_formasi")),
        "jabatan": _clean_ref_value(ref.get("jabatan")),
        "penempatan": _clean_ref_value(ref.get("penempatan") or ref.get("lokasi_formasi")),
    }

    if not any(ref_map.values()):
        return {
            "checked": False,
            "has_issue": False,
            "extracted": extracted,
            "fields": {},
            "findings": [],
        }

    fields: dict[str, dict[str, str]] = {}
    findings: list[dict[str, str]] = []
    matched_labels: list[str] = []
    matched_details: list[str] = []
    has_issue = False

    for key in _FIELD_ORDER:
        label = _FIELD_DISPLAY_LABELS[key]
        dval = extracted.get(key, "")
        rval = ref_map[key]

        if rval:
            if not dval:
                has_issue = True
                fields[key] = {"status": "missing", "doc": "", "ref": rval}
                findings.append({
                    "severity": "WARN",
                    "title": f"Kolom {label} Surat Lamaran Kosong / Tidak Terbaca",
                    "detail": (
                        f'SSCASN: "{rval}" | Kolom {label} pada Surat Lamaran tidak terbaca atau kosong. '
                        "Cek visual — pastikan data lengkap dari akun SSCASN 2026 (TMS 2f)."
                    ),
                    "tms_id": "2f",
                })
            elif _MATCHERS[key](dval, rval):
                fields[key] = {"status": "match", "doc": dval, "ref": rval}
                matched_labels.append(label)
                matched_details.append(f"{label}: {dval}")
            else:
                has_issue = True
                fields[key] = {"status": "mismatch", "doc": dval, "ref": rval}
                short_doc = (dval[:42] + "…") if len(dval) > 45 else dval
                short_ref = (rval[:42] + "…") if len(rval) > 45 else rval
                findings.append({
                    "severity": "WARN",
                    "title": f'Beda {label}: "{short_doc}" ≠ SSCASN "{short_ref}"',
                    "detail": (
                        f'SSCASN: "{rval}" ≠ Surat Lamaran: "{dval}". '
                        "Cek visual — jika diubah manual / tidak sesuai format baku SSCASN 2026, pertimbangkan TMS 2f."
                    ),
                    "tms_id": "2f",
                })
        elif key == "perguruan_tinggi":
            # Excel does not store Perguruan Tinggi; if DOM didn't provide it, still verify it is non-empty!
            if dval:
                fields[key] = {"status": "present", "doc": dval, "ref": ""}
                matched_labels.append(label)
                matched_details.append(f"{label}: {dval}")
            else:
                has_issue = True
                fields[key] = {"status": "missing", "doc": "", "ref": ""}
                findings.append({
                    "severity": "WARN",
                    "title": "Kolom Perguruan Tinggi Surat Lamaran Kosong / Tidak Terbaca",
                    "detail": (
                        "Kolom Perguruan Tinggi/Sekolah pada Surat Lamaran tampak kosong atau tidak terbaca. "
                        "Cek visual — pastikan data lengkap dari akun SSCASN 2026 (TMS 2f)."
                    ),
                    "tms_id": "2f",
                })
        else:
            fields[key] = {"status": "skipped", "doc": dval, "ref": ""}

    if not has_issue and matched_labels:
        findings.append({
            "severity": "MS",
            "title": f"Data Lamaran SSCASN Sesuai ({', '.join(matched_labels)})",
            "detail": " • ".join(matched_details),
            "tms_id": "",
        })

    return {
        "checked": True,
        "has_issue": has_issue,
        "extracted": extracted,
        "fields": fields,
        "findings": findings,
    }
