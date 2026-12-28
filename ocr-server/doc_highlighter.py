"""In-memory visual document highlighter ("arsir stabilo") for CPNS Kemenkum 2026 Co-Pilot.

Reuses already-computed RapidOCR / PyMuPDF word bounding boxes (`ocr_entries`) and OpenCV
detection boxes (meterai, signature, bottom stamp) with ZERO extra OCR passes and ZERO disk I/O.
"""

from __future__ import annotations

import re
from typing import Any

import pymupdf

from ocr_layout import clip_row_y_to_x_span, entries_to_rows
from s1_transkrip import (
    detect_inline_accreditation,
    detect_inline_accreditation_strength,
    locate_prodi_in_ocr_entries,
)

# RGB tuples in [0.0 .. 1.0] for PyMuPDF shapes
_SEVERITY_STYLES: dict[str, dict[str, Any]] = {
    "MS": {
        "fill": (0.133, 0.773, 0.369),     # #22c55e
        "stroke": (0.082, 0.502, 0.239),   # #15803d
        "pill_bg": (0.082, 0.502, 0.239),
        "fill_opacity": 0.20,
    },
    "WARN": {
        "fill": (0.961, 0.620, 0.043),     # #f59e0b
        "stroke": (0.706, 0.325, 0.035),   # #b45309
        "pill_bg": (0.706, 0.325, 0.035),
        "fill_opacity": 0.26,
    },
    "TMS": {
        "fill": (0.937, 0.267, 0.267),     # #ef4444
        "stroke": (0.725, 0.110, 0.110),   # #b91c1c
        "pill_bg": (0.725, 0.110, 0.110),
        "fill_opacity": 0.28,
    },
    "INFO": {
        "fill": (0.231, 0.510, 0.965),     # #3b82f6
        "stroke": (0.114, 0.306, 0.847),   # #1d4ed8
        "pill_bg": (0.114, 0.306, 0.847),
        "fill_opacity": 0.18,
    },
}

# Categories rendered as outline-only boxes (no fill) so visual details/colors remain unobstructed.
_OUTLINE_ONLY_CATEGORIES: frozenset[str] = frozenset({"meterai", "cap_stempel", "tanda_tangan"})

_TUJUAN_START_RE = re.compile(r"^\s*(?:kepada\s+yth\.?|yth\.?|kepada\s*[:\-]?)\b", re.IGNORECASE)
_TUJUAN_STOP_RE = re.compile(
    r"^\s*(?:saya\s+yang\s+bertanda\s+tangan|yang\s+bertanda\s+tangan|dengan\s+ini|nama\s*[:;]|nik\s*[:;]|surat\s+pernyataan)\b",
    re.IGNORECASE,
)
_BODY_INSTANSI_RE = re.compile(r"di\s+lingkungan|pada\s+instansi", re.IGNORECASE)
_PERNYATAAN_START_RE = re.compile(
    r"surat\s+pernyataan|dengan\s+ini\s+saya\s+menyatakan|menyatakan\s+dengan\s+sesungguhnya",
    re.IGNORECASE,
)
_PERNYATAAN_END_RE = re.compile(
    r"demikian\s+pernyataan|atas\s+perhatian|hormat\s+saya|yang\s+membuat\s+pernyataan",
    re.IGNORECASE,
)
_PERNYATAAN_POINT_RE = re.compile(r"^\s*(\d{1,2})\s*[.,)]\s*([A-Za-z(].+)$")
_PERNYATAAN_POINT1_OCR_RE = re.compile(
    r"^\s*[Il|]\s*[.,)]\s*(tidak\s+pernah\s+d[il1]p[il1]dana|warga\s+negara\s+[il1]ndones[il1]a)",
    re.IGNORECASE,
)
_PERNYATAAN_STANDALONE_NUM_RE = re.compile(r"^\s*(\d{1,2})\s*[.,)]\s*$")
_PERNYATAAN_OPENING_RE = re.compile(
    r"^(?:"
    r"t[il1]dak\s+pernah\s+d[il1]p[il1]dana|"
    r"t[il1]dak\s+pernah\s+d[il1]berhent[il1]kan|"
    r"t[il1]dak\s+berkedudukan\s+sebaga[il1]\s+calon|"
    r"t[il1]dak\s+menjad[il1]\s+anggota|"
    r"bersed[il1]a\s+d[il1]tempatkan|"
    r"warga\s+negara\s+[il1]ndones[il1]a\s+(?:yang\s+)?bertakwa|"
    r"t[il1]dak\s+terl[il1]bat\s+dalam\s+organ[il1]sas[il1]|"
    r"t[il1]dak\s+mem[il1]l[il1]k[il1]\s+ketergantungan|"
    r"t[il1]dak\s+akan\s+mengajukan\s+p[il1]ndah|"
    r"memenuh[il1]\s+seluruh\s+persyaratan|"
    r"semua\s+keterangan\s+dan\s+dokumen"
    r")\b",
    re.IGNORECASE,
)
_LAMPIRAN_LINE_RE = re.compile(
    r"\b(?:scan\s+(?:asli\s+|berwarna\s+|bermeterai\s+)*(?:transkrip|ijazah|daftar\s+nilai|e[\-\s]?ktp|ktp|akreditasi|sertifikat|surat)|"
    r"surat\s+(?:pernyataan\s+dan\s+surat\s+lamaran|lamaran\s+dan\s+surat\s+pernyataan)|"
    r"sertifikat\s+akreditasi|dokumen\s+kelengkapan|pas\s*foto|kartu\s+tanda\s+penduduk)\b",
    re.IGNORECASE,
)


def _is_pernyataan_start_line(txt: str) -> bool:
    ln = (txt or "").strip()
    if not ln or _LAMPIRAN_LINE_RE.search(ln):
        return False
    if re.match(r"^\s*\d{1,2}\s*[.,)]\s+", ln):
        return False
    if re.search(r"surat\s+lamaran\b.{0,25}\bsurat\s+pernyataan", ln, re.IGNORECASE):
        return False
    return bool(_PERNYATAAN_START_RE.search(ln))
_STMT_PHRASE_RE = re.compile(
    r"tidak\s+pernah\s+dipidana|tidak\s+pernah\s+diberhentikan|tidak\s+berkedudukan\s+sebagai\s+calon|"
    r"pengurus\s+partai\s+politik|politik\s+praktis|bersedia\s+ditempatkan|"
    r"setia\s+dan\s+taat\s+kepada\s+pancasila|warga\s+negara\s+indonesia\s+(?:yang\s+)?bertakwa|"
    r"organisasi\s+terlarang|narkotika|obat[\s\-]+obatan\s+terlarang|mengajukan\s+pindah|"
    r"memenuhi\s+seluruh\s+persyaratan|semua\s+keterangan\s+dan\s+dokumen",
    re.IGNORECASE,
)

_NIK_ROW_RE = re.compile(r"\b(?:nik|nomor\s+induk\s+kependudukan)\b|\b\d{16}\b", re.IGNORECASE)
_NAMA_ROW_RE = re.compile(
    r"^\s*(?:nama\s+peserta\s+didik|nama\s+mahasiswa|nama\s+lengkap|"
    r"nama(?!\s+(?:perguruan|universitas|institusi|sekolah|madrasah|fakultas|program\s+studi|prodi|jurusan|"
    r"orang\s+tua|ayah|ibu|wali|pejabat|dekan|rektor|kepala|mata\s+kuliah|mata\s+pelajaran|"
    r"instansi|satuan|unit|kampus|lembaga)\b))\b",
    re.IGNORECASE,
)
_TTL_ROW_RE = re.compile(
    r"(?:tempat\s*(?:[,/&\-]|dan)?\s*t(?:g[l!1i]|anggal)\.?\s*lahir|\bttl\b|lahir\s+di\b)",
    re.IGNORECASE,
)
_LAMARAN_FIELD_ROW_RES: dict[str, tuple[str, str, re.Pattern[str]]] = {
    "pendidikan": (
        "lamaran_pendidikan",
        "Pendidikan",
        re.compile(r"^\s*pend[il1]d[il1]kan(?:\s+terakh[il1]r)?(?:\s*[:;：]|\s+)", re.IGNORECASE),
    ),
    "perguruan_tinggi": (
        "lamaran_pt",
        "Asal PT/Sek",
        re.compile(
            r"^\s*(?:(?:nama\s+|asal\s+)?perguruan\s+t[il1]ngg[il1]\b|asal\s+(?:sekolah|pt)\b|nama\s+sekolah\b|"
            r"sek[o0][il1]ah(?:\s*/\s*(?:perguruan\s+t[il1]ngg[il1]|madrasah|pt|institusi))?"
            r"(?=\s*[:;：]|\s*$|\s+(?!\s|(?:menengah|tinggi|dasar|kejuruan|negeri|swasta|islam|kristen|katolik|luar|no\.?\s*\d|rt\b|rw\b|blok\b|kav\b|gg\b)\b)))",
            re.IGNORECASE,
        ),
    ),
    "jenis_kebutuhan": (
        "lamaran_kebutuhan",
        "Formasi",
        re.compile(r"^\s*jen[il1]s\s+(?:kebutuhan|formas[il1])\b", re.IGNORECASE),
    ),
    "jabatan": (
        "lamaran_jabatan",
        "Jabatan",
        re.compile(r"^\s*jabatan(?:\s+(?:yang|yg)\s+d[il1]lamar)?\b", re.IGNORECASE),
    ),
    "penempatan": (
        "lamaran_penempatan",
        "Penempatan",
        re.compile(r"^\s*(?:(?:(?:un[il1]t|lokas[il1])\s+)?penempatan|lokas[il1]\s+formas[il1])\b", re.IGNORECASE),
    ),
}

_JUDUL_TRANSKRIP_RE = re.compile(
    r"(?:"
    r"\b(?:tr[a4][s5]?[nm][s5]?k?r?[il1][pb](?:t|s[il1])?\s+(?:[nmh][il1]l[a4][il1]?|[a4]k[a4]dem[il1][ks]|kelulusan|r[a4]p[o0][rt]+|semester|has[il1]l\s+(?:belajar|stud[il1]))|"
    r"d[a4]f?t[a4]r\s+(?:[nmh][il1]l[a4][il1]?|prestasi\s+akademik)|academic\s+transcript|official\s+transcript)\b|"
    r"^\s*(?:lembar\s+)?tr[a4][s5]?[nm][s5]?k?r?[il1][pb](?:t|s[il1])?(?:\s*\([^)\n]{1,35}\))?\s*$"
    r")",
    re.IGNORECASE,
)
_SLTA_SKHU_ROW_RE = re.compile(
    r"\b(?:skhun|shun|skhuan|shuan|skhu|shku|skhus|shus|skhum|shum|skhua|skhuambn|skhusm|skhb|shb|"
    r"(?:surat\s+keterangan|sert[il1]f[il1]kat)\s+has[il1]l\s+uj[il1]an(?:\s+(?:akhir\s+)?nas[il1]onal|\s+sekolah|\s+madrasah|\s+kesetaraan)?)\b|"
    r"^\s*(?:surat\s+keterangan\b|s\.?k\.?(?:\s+(?:has[il1]l|n[il1]l[a4][il1]|lulus|kelulusan|uj[il1]an|[il1]j[a4]z[a4]h|penggant[il1]|pend[il1]d[il1]kan|sekolah|akh[il1]r)\b|\s*$)|sk(?:hb|n|tb|pi)\b)",
    re.IGNORECASE,
)
_NON_SLTA_ROW_SKIP_RE = re.compile(
    r"^\s*(?:asal\s+(?:sekolah|madrasah|pendidikan)|sekolah\s+asal|madrasah\s+asal|lulusan\s+dari|"
    r"alamat|jl\.?|jalan|kompleks?|desa|kel\.?|kelurahan|kec\.?|kecamatan|rt\s*[/.\d]|website|email|telp|telepon|hp|fax)\b|\byayasan\b",
    re.IGNORECASE,
)
_NON_SLTA_ROW_RE = re.compile(
    r"sek[o0]l[a4]h\s+meneng[a4]h\s+pert[a4]m[a4]\b|m[a4]dr[a4]s[a4]h\s+ts[a4]n[a4]w[il1]y[a4]h\b|"
    r"sek[o0]l[a4]h\s+d[a4]s[a4]r\b|m[a4]dr[a4]s[a4]h\s+[il1]bt[il1]d[a4][il1]y[a4]h\b|"
    r"\bsltpn?\b|\bsmpn?\b|\bsmp\s*it\b|\bsmpit\b|\bm\.?ts\.?n?\b|\bsdn\b|\bsdit\b|\bsd\s*inpres\b|"
    r"\b(?:sd|mi)\s+(?:negeri|swasta|islam|muhammadiyah|kristen|katolik|plus|terpadu|ma['’]?arif|al[\s\-]|darul|nurul|\d+)\b|"
    r"\bpaket\s+[ab]\b|\bsetara\s+(?:sd|mi|smp|sltp|mts)\b|(?:tingkat|jenjang|madrasah|diniyah)\s+(?:wusth[ao]|ula)\b",
    re.IGNORECASE,
)
_NON_SLTA_PT_LEVELS: frozenset[str] = frozenset(
    {"S-1", "S-2", "S-3", "D-IV", "D-III", "D-II", "D-I", "Profesi", "Perguruan Tinggi"}
)
_NON_SLTA_PT_DEGREE_ROW_RE = re.compile(
    r"(?<!\d/)\b(?:program\s+(?:studi\s+)?(?:sarjana|magister|pascasarjana|doktor|profesi)|pascasarjana|pendidikan\s+profesi|program\s+spesialis|"
    r"strata[\s\-]*(?:1|2|3|satu|dua|tiga|i|ii|iii)|s-?[123]|"
    r"diploma[\s\-]*(?:iv|iii|ii|i|4|3|2|1|empat|tiga|dua|satu)|d-?(?:iv|iii|4|3)|d-(?:ii|2|i)|dii|"
    r"sarjana(?:\s+terapan|\s+[a-z]{3,})?|ahli\s+(?:madya|muda|pratama)|"
    r"magister\s+[a-z]{3,}|profesi\s+[a-z]{3,}|"
    r"bachelor(?:'s)?\s+(?:of|degree)|master(?:'s)?\s+(?:of|degree)|doctor\s+of\s+philosophy)\b(?!\s*/\s*\d)|"
    r"\bs\.\s*tr\.|\ba\.\s*md\.",
    re.IGNORECASE,
)
_NON_SLTA_PT_INST_ROW_RE = re.compile(
    r"\b(?:universitas|institut\s+[a-z]{3,}|politeknik|sekolah\s+tinggi|akademi\s+[a-z]{3,}|perguruan\s+tinggi|"
    r"university\s+of|[a-z]{3,}\s+university|fakultas\s+[a-z]{3,}|faculty\s+of|"
    r"uin|iain|stain|stie|stih|stikes|stmik|stisip|stia|stkip|stikom|stai|ikip|upn|"
    r"transkrip\s+akademik|indeks\s+prestasi\s+kumulatif|\bipk\b|program\s+studi(?!\s+keahlian)|"
    r"nomor\s+induk\s+mahasiswa|nama\s+mahasiswa|rektor|dekan|yudisium|ban[\s\-]*pt|pddikti)\b|\b(?:nim|npm|nrp|stambuk)\s*[:;=]",
    re.IGNORECASE,
)
_SLTA_LEVEL_PRIMARY_SPECS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("SMA", re.compile(r"sek[o0]l[a4]h\s+meneng[a4]h\s+[a4]t[a4]s\b", re.IGNORECASE)),
    ("SMK", re.compile(r"sek[o0]l[a4]h\s+meneng[a4]h\s+kejur[uv][a4]n\b", re.IGNORECASE)),
    ("SMU", re.compile(r"sek[o0]l[a4]h\s+meneng[a4]h\s+umum\b", re.IGNORECASE)),
    ("MAK", re.compile(r"m[a4]dr[a4]s[a4]h\s+[a4]l[il1]y?[a4]h\s+kejur[uv][a4]n\b", re.IGNORECASE)),
    ("MA", re.compile(r"m[a4]dr[a4]s[a4]h\s+[a4]l[il1]y?[a4]h\b", re.IGNORECASE)),
    ("Paket C", re.compile(r"(?:(?:program|kejar|kesetaraan|pend[il1]d[il1]kan\s+kesetaraan)\s+)?p[a4]ket\s+c\b", re.IGNORECASE)),
    ("SMTK", re.compile(r"sek[o0]l[a4]h\s+meneng[a4]h\s+te[o0]l[o0]g[il1]\s+kr[il1]sten\b", re.IGNORECASE)),
    ("SMAK", re.compile(r"sek[o0]l[a4]h\s+meneng[a4]h\s+[a4]g[a4]m[a4]\s+kr[il1]sten\b", re.IGNORECASE)),
    ("SMAKat", re.compile(r"sek[o0]l[a4]h\s+meneng[a4]h\s+[a4]g[a4]m[a4]\s+k[a4]t[o0]l[il1]k\b", re.IGNORECASE)),
    ("STM", re.compile(r"sek[o0]l[a4]h\s+tekn[il1]k\s+meneng[a4]h\b", re.IGNORECASE)),
    ("SMEA", re.compile(r"sek[o0]l[a4]h\s+meneng[a4]h\s+ek[o0]n[o0]m[il1]\s+[a4]t[a4]s\b", re.IGNORECASE)),
    ("Ulya", re.compile(r"(?:tingkat|jenjang|madrasah|diniyah|marhalah|mu['’]?adalah)\s+ulya\b", re.IGNORECASE)),
)
_SLTA_LEVEL_ABBREV_SPECS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("SLTA", re.compile(r"\b(?:slta|sma\s*/\s*(?:ma|smk)(?:\s*/\s*(?:ma|smk))?)\b", re.IGNORECASE)),
    (
        "SMK",
        re.compile(
            r"\bsmk\s*n\b|\bsmkn\s*\d+|\bsmk\s*it\b|\bsmkit\b|"
            r"\bsmk\s+(?:negeri|swasta|islam|muhammadiyah|kristen|katolik|plus|terpadu|it\b|ma['’]?arif|al[\s\-]|darul|nurul|pgri|"
            r"kesehatan|farmasi|pelayaran|penerbangan|pertanian|pariwisata|teknologi|industri|bisnis|bina|tunas|karya|telekomunikasi|"
            r"telkom|ypp|yapim|pembangunan|nusantara|harapan|mandiri|bhakti|utama|cahaya|putra|bakti|\d+)\b|"
            r"(?:^|\b(?:kepala|ijazah|skhun|shun|skhu|daftar\s+nilai|transkrip(?:\s+nilai)?|satuan\s+pendidikan|nama\s+sekolah)\s*[:\-]?\s*)smk\b|"
            r"^\s*smk\s+[a-z]{2,}|^\s*smk\s*$",
            re.IGNORECASE,
        ),
    ),
    (
        "SMA",
        re.compile(
            r"\bsma\s*n\b|\bsman\s*\d+|\bsma\s*it\b|\bsmait\b|"
            r"\bsma\s+(?:negeri|swasta|islam|muhammadiyah|kristen|katolik|buddha|hindu|plus|terpadu|it\b|ma['’]?arif|al[\s\-]|darul|nurul|"
            r"pgri|labschool|model|unggulan|terbuka|bina|tunas|karya|harapan|nusantara|utama|cahaya|bhakti|bakti|\d+)\b|"
            r"(?:^|\b(?:kepala|ijazah|skhun|shun|skhu|daftar\s+nilai|transkrip(?:\s+nilai)?|satuan\s+pendidikan|nama\s+sekolah)\s*[:\-]?\s*)sma\b|"
            r"^\s*sma\s+[a-z]{2,}|^\s*sma\s*$",
            re.IGNORECASE,
        ),
    ),
    (
        "MAK",
        re.compile(
            r"\bm\.?a\.?k\.?\s+(?:negeri|swasta|al[\s\-]|darul|nurul|islam|muhammadiyah|ma['’]?arif|terpadu|plus|\d+)\b|"
            r"(?:^|\b(?:kepala|ijazah|daftar\s+nilai|transkrip(?:\s+nilai)?|satuan\s+pendidikan|nama\s+madrasah|nama\s+sekolah)\s*[:\-]?\s*)m\.?a\.?k\.?\b|"
            r"^\s*m\.?a\.?k\.?\s*$",
            re.IGNORECASE,
        ),
    ),
    (
        "MA",
        re.compile(
            r"\bman\s+\d+|\bman\s+(?:insan|model|ic\b|kota|kab(?:upaten)?|negeri)|\bm\.?a\.?n\.?\s*\d+\b|"
            r"\bm\.?a\.?\s+(?:negeri|swasta|al[\s\-]|darul|nurul|islam|muhammadiyah|ma['’]?arif|terpadu|plus|hidayatullah|nahdlatul|mathla|tarbiyatul|persis|unggulan|model|\d+)\b|"
            r"\b(?:kepala|ijazah|skhun|shun|skhu|daftar\s+nilai|transkrip(?:\s+nilai)?|satuan\s+pendidikan|nama\s+madrasah|nama\s+sekolah)\s*[:\-]?\s*m\.?a\.?(?:n)?\b|"
            r"^\s*m\.?a\.?(?:n)?(?:\s+(?!yang\b|dan\b|di\b|ke\b|dari\b)[a-z0-9]|\s*$)",
            re.IGNORECASE,
        ),
    ),
    ("SMU", re.compile(r"\bsmun\b|\bsmu\b", re.IGNORECASE)),
    ("STM", re.compile(r"\bstm\b", re.IGNORECASE)),
    ("SMEA", re.compile(r"\bsmea\b", re.IGNORECASE)),
    ("SPMA", re.compile(r"\bspma\b", re.IGNORECASE)),
    ("SMAK", re.compile(r"\bsmak\b", re.IGNORECASE)),
    ("SMTK", re.compile(r"\bsmtk\b", re.IGNORECASE)),
    ("SMAKat", re.compile(r"\bsmakat\b", re.IGNORECASE)),
)


def _find_slta_level_row(
    rows_by_page: dict[int, list[dict[str, Any]]],
    pages: list[int],
) -> tuple[int, dict[str, Any], str] | None:
    """Locate the SLTA school-level line (SMA/SMK/MA/Paket C/etc.), preferring full level names over abbreviations."""
    for specs in (_SLTA_LEVEL_PRIMARY_SPECS, _SLTA_LEVEL_ABBREV_SPECS):
        for p_idx in pages:
            for r in rows_by_page.get(p_idx) or []:
                txt = r["text"]
                if _NON_SLTA_ROW_SKIP_RE.search(txt) or _NAMA_ROW_RE.search(txt) or _TTL_ROW_RE.search(txt):
                    continue
                for tag, pat in specs:
                    if pat.search(txt):
                        return p_idx, r, tag
    return None
_SKL_RAPOR_RE = re.compile(
    r"transkrip\s+(?:nilai\s+|akademik\s+)?sementara|daftar\s+nilai\s+sementara|surat\s+keterangan\s+lulus|\bskl\b|"
    r"(?:transkrip\s+)?standar\s+kompetensi\s+utama|"
    r"ijazah\s+sementara|\brapor[t]?\b|\brapot\b|buku\s+laporan\s+pendidikan",
    re.IGNORECASE,
)
_LEGALISIR_RE = re.compile(
    r"\blegalis[ia](?:r|si)\b|fotokop[iy]|fotocop[iy]|sesuai\s+(?:dengan\s+)?aslinya|salinan\s+sesuai",
    re.IGNORECASE,
)
_IPK_ROW_RE = re.compile(
    r"(?:[il1]ndeks\s+prestas[il1](?:\s+k(?:um|urn)ul[a4]t[il1ft]{1,2}f?)?(?!\s+semester\b)|"
    r"[il1]\.?p\.?\s+k(?:um|urn)ul[a4]t[il1ft]{1,2}f?\b|\bipk\b|\bcgpa\b|\bgpa\b)",
    re.IGNORECASE,
)
_PRODI_PRIMARY_ROW_RE = re.compile(
    r"^\s*(?:program\s+studi|prog\.?\s*studi|prodi|study\s+program|jurusan\s*/\s*program\s+studi)\b",
    re.IGNORECASE,
)
_PRODI_SECONDARY_ROW_RE = re.compile(
    r"^\s*(?:jurusan|bidang\s+studi)\b",
    re.IGNORECASE,
)
_PRODI_ROW_RE = re.compile(
    r"^\s*(?:program\s+studi|prog\.?\s*studi|prodi|jurusan|study\s+program|bidang\s+studi)\b",
    re.IGNORECASE,
)
_GRAD_ROW_RE = re.compile(
    r"(?:t(?:g[l!1i]|anggal)\.?\s*(?:lulus|kelulusan|yudisium)|lulus\s+tanggal|dinyatakan\s+lulus|date\s+of\s+graduation|\byudisium\b)",
    re.IGNORECASE,
)
_CUMLAUDE_ROW_RE = re.compile(r"dengan\s+pujian|cum\s*laude", re.IGNORECASE)
_TTE_ROW_RE = re.compile(
    r"ditandatangani\s+secara\s+elektronik|tanda\s+tangan\s+elektronik|\bbsre\b|balai\s+sertifikasi\s+elektronik|"
    r"\bdekan\b|\brektor\b|\bwakil\s+(?:dekan|rektor)\b",
    re.IGNORECASE,
)
_AKRED_SOURCE_ROW_RE = re.compile(
    r"\bban[\s\-]*pt\b|badan\s+akreditasi\s+nasional|bianglala|service\.banpt\.or\.id|"
    r"\bpddikti\b|pangkalan\s+data\s+pendidikan\s+tinggi|\blam[\s\-]*(?:ptkes|ptip|pt\b|dik|emba|infokom|teknik|sama|sppak|hukum|desain|komunikasi)\b|"
    r"lembaga\s+akreditasi\s+mandiri|kemendiktisaintek|kemdiktisaintek",
    re.IGNORECASE,
)
_AKRED_SCOPE_ROW_RE = re.compile(
    r"(?:sk/ban[\s\-]*pt|program\s+studi|akreditasi\s+(?:institusi|perguruan\s+tinggi|program\s+studi)|"
    r"sertifikat\s+akreditasi)",
    re.IGNORECASE,
)
_AKRED_HEADER_NOISE_RE = re.compile(
    r"badan\s+akreditasi\s+nasional\s+perguruan\s+tinggi|sertifikat\s+akreditasi|"
    r"lembaga\s+akreditasi\s+mandiri|pangkalan\s+data\s+pendidikan\s+tinggi|"
    r"direktori\s+hasil\s+akreditasi|pencarian\s+data\s+akreditasi|"
    r"beranda\s*/\s*institusi|daftar\s+program\s+studi\s+dapat\s+dilihat",
    re.IGNORECASE,
)
_AKRED_PT_ENTITY_ROW_RE = re.compile(
    r"\b(?:universitas|institut|sekolah\s+tinggi|politeknik|akademi|"
    r"uin|iain|stain|stie|stih|stikes|stmik|stisip|stia|stkip|stikom|ikip|upn)\b|"
    r"\b[A-Z][A-Za-z0-9.&'\-]+(?:\s+[A-Z][A-Za-z0-9.&'\-]+){0,3}\s+(?:University|Institute)\b|"
    r"^\s*(?:nama\s+)?perguruan\s+tinggi(?:\s*/\s*institusi)?\s*[:\-]",
    re.IGNORECASE,
)
_AKRED_PRODI_ROW_RE = re.compile(
    r"(?:program\s+studi|prodi)\b",
    re.IGNORECASE,
)
_AKRED_GRADE_ROW_RE = re.compile(
    r"(?:peringkat|terakreditasi|akreditasi)\s*[:\-]?\s*(?:unggul|baik\s+sekali|baik|[abc]\b)|"
    r"\|\s*(?:unggul|baik\s+sekali|baik|[abc])\s*\||\bunggul\b|\bbaik\s+sekali\b",
    re.IGNORECASE,
)
_AKRED_ACTUAL_DATE_RE = re.compile(
    r"(?:\b(?:19|20)\d{2}[-/.]\d{1,2}[-/.]\d{1,2}\b|"
    r"\b\d{1,2}[-/.]\d{1,2}[-/.](?:19|20)\d{2}\b|"
    r"\b\d{1,2}[\s.\-/–—]*(?:januari|februari|pebruari|maret|april|mei|juni|juli|agustus|september|oktober|november|nopember|desember|"
    r"january|february|march|may|june|july|august|october|december|jan|feb|mar|apr|jun|jul|agt|agu|aug|sep|sept|okt|oct|nov|nop|des|dec)"
    r"[\s.\-/–—]*(?:19|20)\d{2}\b)",
    re.IGNORECASE,
)
_AKRED_DATE_ROW_RE = re.compile(
    r"(?:berlaku|kedaluwarsa|kadaluarsa|sampai\s+dengan|s\.?\s*d\.?|sejak\s+tanggal|\b20\d{2}-\d{2}-\d{2}\b)",
    re.IGNORECASE,
)


def _find_akred_pt_row(rows: list[dict[str, Any]], pt_hint: str = "") -> dict[str, Any] | None:
    """Locate the actual Perguruan Tinggi (campus) line on an accreditation page, never the BAN-PT agency header."""
    hint_tokens = [
        t for t in re.findall(r"[A-Z0-9]{3,}", (pt_hint or "").upper())
        if t not in {"UNIVERSITAS", "INSTITUT", "SEKOLAH", "TINGGI", "POLITEKNIK", "AKADEMI", "NEGERI", "ISLAM", "KOTA", "KABUPATEN"}
    ]
    if hint_tokens:
        for r in rows:
            txt = r["text"]
            if _AKRED_HEADER_NOISE_RE.search(txt):
                continue
            up = txt.upper()
            if all(tok in up for tok in hint_tokens[:3]):
                return r
    for idx, r in enumerate(rows):
        txt = r["text"]
        if _AKRED_HEADER_NOISE_RE.search(txt):
            continue
        if re.search(r"menyatakan\s+bahwa\s*$", txt.strip(), re.IGNORECASE) and idx + 1 < len(rows):
            nxt = rows[idx + 1]
            if not _AKRED_HEADER_NOISE_RE.search(nxt["text"]) and not re.match(r"^\s*program\s+studi\b", nxt["text"], re.IGNORECASE):
                return nxt
        if _AKRED_PT_ENTITY_ROW_RE.search(txt) and not re.search(r"keputusan\s+ban[\s\-]*pt|sk/ban[\s\-]*pt", txt, re.IGNORECASE):
            return r
    return None


def _find_akred_prodi_row(rows: list[dict[str, Any]], prodi_hint: str = "") -> dict[str, Any] | None:
    """Locate the actual Program Studi line on an accreditation page, ignoring nav/footer noise."""
    for r in rows:
        txt = r["text"]
        if _AKRED_HEADER_NOISE_RE.search(txt):
            continue
        if _AKRED_PRODI_ROW_RE.search(txt) and not re.search(r"sertifikat\s+akreditasi\s+program\s+studi", txt, re.IGNORECASE):
            return r
    hint_tokens = [
        t for t in re.findall(r"[A-Z0-9]{3,}", (prodi_hint or "").upper())
        if t not in {"PROGRAM", "STUDI", "SARJANA", "STRATA", "ILMU"}
    ]
    if hint_tokens:
        for r in rows:
            txt = r["text"]
            if _AKRED_HEADER_NOISE_RE.search(txt):
                continue
            up = txt.upper()
            if all(tok in up for tok in hint_tokens[:3]):
                return r
    return None


def _find_akred_date_row(rows: list[dict[str, Any]]) -> dict[str, Any] | None:
    """Prefer the row containing the actual validity dates (e.g. 'sejak tanggal 23 - Februari - 2021 sampai dengan ...')."""
    for r in rows:
        txt = r["text"]
        if _AKRED_ACTUAL_DATE_RE.search(txt) and (
            _AKRED_DATE_ROW_RE.search(txt)
            or re.search(r"sk/ban|ban[\s\-]*pt|unggul|baik|\|\s*[abc]\s*\|", txt, re.IGNORECASE)
        ):
            return r
    for idx, r in enumerate(rows):
        if _AKRED_DATE_ROW_RE.search(r["text"]):
            if not _AKRED_ACTUAL_DATE_RE.search(r["text"]) and idx + 1 < len(rows) and _AKRED_ACTUAL_DATE_RE.search(rows[idx + 1]["text"]):
                return rows[idx + 1]
            return r
    for r in rows:
        if _AKRED_ACTUAL_DATE_RE.search(r["text"]):
            return r
    return None
_DISAB_ISSUER_ROW_RE = re.compile(
    r"rsud|rsup|rumah\s+sakit|puskesmas|faskes|bhayangkara|rspad|rumkit|klinik|swasta",
    re.IGNORECASE,
)
_DISAB_TYPE_ROW_RE = re.compile(
    r"disabilitas\s+(?:fisik|mental|intelektual|sensorik|ganda|netra|rungu|wicara)|tuna\s*(?:daksa|rungu|netra|wicara)|uu\s*(?:no\.?|nomor)?\s*8",
    re.IGNORECASE,
)
_DISAB_MANDIRI_ROW_RE = re.compile(
    r"\bmandiri\b|tanpa\s+(?:alat\s+bantu|bantuan)|memerlukan\s+bantuan|kursi\s+roda|tongkat|alat\s+bantu",
    re.IGNORECASE,
)
_OAP_PEJABAT_ROW_RE = re.compile(
    r"orang\s+asli\s+papua|suku\s+asli\s+papua|majelis\s+rakyat\s+papua|\bmrp\b|kepala\s+suku|kepala\s+kampung|lurah|kepala\s+desa",
    re.IGNORECASE,
)
_OAP_LINEAGE_ROW_RE = re.compile(
    r"garis\s+keturunan|keturunan.{0,40}papua|suku\s+asli\s+papua",
    re.IGNORECASE,
)
_OAP_AKTA_ROW_RE = re.compile(
    r"disdukcapil|kependudukan\s+dan\s+pencatatan\s+sipil|catatan\s+sipil|akta\s+kelahiran|\bbidan\b",
    re.IGNORECASE,
)
_OAP_PARENT_ROW_RE = re.compile(
    r"(?:nama\s+)?(?:ayah|ibu)\s*[:;=]|anak\s+dari\b",
    re.IGNORECASE,
)


def _ascii_label(raw: str, max_len: int = 26) -> str:
    clean = (
        str(raw or "")
        .replace("✓", "OK")
        .replace("✗", "X")
        .replace("⚠", "!")
        .replace("≠", "!=")
        .replace("≥", ">=")
        .replace("–", "-")
        .replace("—", "-")
    )
    clean = "".join(ch if 32 <= ord(ch) < 127 else " " for ch in clean)
    clean = re.sub(r"\s+", " ", clean).strip()
    return clean[:max_len]


def _clamp_norm_box(box: list[float] | tuple[float, float, float, float]) -> list[float] | None:
    if not box or len(box) < 4:
        return None
    x0 = max(0.0, min(1.0, float(box[0])))
    y0 = max(0.0, min(1.0, float(box[1])))
    x1 = max(0.0, min(1.0, float(box[2])))
    y1 = max(0.0, min(1.0, float(box[3])))
    if x1 <= x0 or y1 <= y0:
        return None
    return [round(x0, 4), round(y0, 4), round(x1, 4), round(y1, 4)]


def _rows_from_page_info(page_info: dict[str, Any]) -> list[dict[str, Any]]:
    """Group a page's `ocr_entries` into skew-corrected visual rows with normalized [0..1] bounding boxes."""
    bgr = page_info.get("bgr")
    if bgr is None or getattr(bgr, "size", 0) == 0:
        return []
    h, w = bgr.shape[:2]
    if h <= 0 or w <= 0:
        return []
    raw_rows = entries_to_rows(page_info.get("ocr_entries") or [])
    rows: list[dict[str, Any]] = []
    fw, fh = float(w), float(h)
    for row in raw_rows:
        rx0 = max(0.0, row["x0"] / fw)
        ry0 = max(0.0, row["y0"] / fh)
        rx1 = min(1.0, row["x1"] / fw)
        ry1 = min(1.0, row["y1"] / fh)
        rows.append({
            **row,
            "bbox_norm": [round(rx0, 4), round(ry0, 4), round(rx1, 4), round(ry1, 4)],
            "w": fw,
            "h": fh,
        })
    return rows


def _union_boxes(boxes: list[list[float]]) -> list[float] | None:
    valid = [b for b in boxes if b and len(b) >= 4]
    if not valid:
        return None
    return _clamp_norm_box([
        min(b[0] for b in valid),
        min(b[1] for b in valid),
        max(b[2] for b in valid),
        max(b[3] for b in valid),
    ])


def _find_first_row(rows: list[dict[str, Any]], pat: re.Pattern[str], exclude: re.Pattern[str] | None = None) -> dict[str, Any] | None:
    for r in rows:
        if exclude and exclude.search(r["text"]):
            continue
        if pat.search(r["text"]):
            return r
    return None


def _short_agency(text: str) -> str:
    s = re.sub(r"\s+", " ", (text or "")).strip()
    if "badan pusat statistik" in s.lower():
        return "BPS"
    if "hukum dan ham" in s.lower() or "kemenkumham" in s.lower() or "hak asasi manusia" in s.lower():
        return "Kemenkumham"
    if "kementerian hukum" in s.lower() or "menteri hukum" in s.lower():
        return "Kemenkum RI"
    s = re.sub(r"^(?:yth\.?|kepada)\s*", "", s, flags=re.IGNORECASE).strip()
    return s[:16]


def build_document_highlights(
    *,
    doc_type: str,
    pages_info: list[dict[str, Any]],
    page_texts: list[str] | None,
    findings: list[dict[str, str]],
    identity: dict[str, str] | None,
    cross_check: dict[str, Any] | None,
    checks: dict[str, Any] | None,
    surat_lamaran_auth: dict[str, Any] | None = None,
    formasi: str = "Umum",
    reference: dict[str, str] | None = None,
) -> tuple[list[dict[str, Any]], list[int], int]:
    """Compute normalized highlight boxes for all MS/TMS requirements on the document (<5ms).

    Returns `(highlights, highlight_alert_pages_1based, highlight_target_page_1based)`.
    """
    highlights: list[dict[str, Any]] = []
    per_page_general_count: dict[int, int] = {}
    seen_keys: set[tuple[int, str, float, float]] = set()
    page_rows: dict[int, list[dict[str, Any]]] = {
        idx: _rows_from_page_info(p) for idx, p in enumerate(pages_info or [])
    }

    chk = checks or {}
    cc_fields = (cross_check or {}).get("fields") or {}
    ident = identity or {}
    f_list = findings or []

    def _add(
        page: int,
        bbox_norm: list[float] | None,
        severity: str,
        category: str,
        label: str,
        text: str = "",
        exempt_cap: bool = False,
    ) -> None:
        box = _clamp_norm_box(bbox_norm) if bbox_norm else None
        if not box:
            return
        sev = str(severity or "INFO").upper()
        if sev not in _SEVERITY_STYLES:
            sev = "INFO"
        if not exempt_cap and per_page_general_count.get(page, 0) >= 14:
            return
        key = (page, category, round(box[1], 2), round(box[0], 2))
        if key in seen_keys:
            return
        seen_keys.add(key)
        if not exempt_cap:
            per_page_general_count[page] = per_page_general_count.get(page, 0) + 1
        highlights.append({
            "page": int(page),
            "bbox_norm": box,
            "severity": sev,
            "category": category,
            "label": _ascii_label(label),
            "text": re.sub(r"\s+", " ", str(text or "")).strip()[:120],
        })

    def _id_sev(field_key: str) -> tuple[str, str]:
        st = (cc_fields.get(field_key) or {}).get("status", "")
        if st == "match":
            return "MS", "OK"
        if st == "mismatch":
            return "WARN", "BEDA"
        if st == "info":
            return "INFO", "INFO"
        return "INFO", "CEK"

    def _highlight_identity_on_pages(target_pages: list[int], include_nik: bool = True) -> None:
        done_nik = not include_nik
        done_nama = False
        done_ttl = False
        for p_idx in target_pages:
            rows = page_rows.get(p_idx) or []
            if not done_nik:
                r_nik = _find_first_row(rows, _NIK_ROW_RE)
                if r_nik:
                    sev, tag = _id_sev("nik")
                    _add(p_idx, r_nik["bbox_norm"], sev, "nik", f"{tag} NIK", r_nik["text"])
                    done_nik = True
            if not done_nama:
                r_nama = _find_first_row(rows, _NAMA_ROW_RE)
                if r_nama:
                    sev, tag = _id_sev("nama")
                    _add(p_idx, r_nama["bbox_norm"], sev, "nama", f"{tag} Nama", r_nama["text"])
                    done_nama = True
            if not done_ttl:
                r_ttl = _find_first_row(rows, _TTL_ROW_RE)
                if r_ttl:
                    sev_d, tag_d = _id_sev("tgl_lahir")
                    sev_p, tag_p = _id_sev("tempat_lahir")
                    # Prioritize tgl_lahir mismatch (WARN) over tempat_lahir INFO
                    if sev_d == "WARN":
                        sev, lbl = "WARN", "BEDA Tgl Lahir"
                    elif sev_d == "MS":
                        sev, lbl = "MS", "OK Tgl Lahir"
                    elif tag_p == "INFO":
                        sev, lbl = "INFO", "INFO Tmp Lahir"
                    else:
                        sev, lbl = "INFO", "CEK TTL"
                    _add(p_idx, r_ttl["bbox_norm"], sev, "ttl", lbl, r_ttl["text"])
                    done_ttl = True
            if done_nik and done_nama and done_ttl:
                break

    # 1. e-KTP
    if doc_type == "ktp":
        _highlight_identity_on_pages([0], include_nik=True)

    # 2. Surat Lamaran & Pernyataan
    elif doc_type == "surat_lamaran":
        p0_rows = page_rows.get(0) or []
        tujuan_status = chk.get("tujuan_status") or ""
        tujuan_text = chk.get("tujuan_text") or ""
        wrong_agency = chk.get("wrong_agency") or ""
        if tujuan_status == "ms":
            t_sev, t_lbl = "MS", f"OK Tujuan: {_short_agency(tujuan_text)}"
        elif tujuan_status in ("tms_old_name", "tms_wrong_agency"):
            t_sev, t_lbl = "TMS", f"SALAH: {_short_agency(wrong_agency or tujuan_text)} (2g)"
        else:
            t_sev, t_lbl = "WARN", "CEK Tujuan Surat (2g)"

        # Locate addressee block on Page 0
        tujuan_block_rows: list[dict[str, Any]] = []
        start_i = -1
        for i, r in enumerate(p0_rows[:25]):
            if _TUJUAN_START_RE.search(r["text"]):
                start_i = i
                break
        if start_i >= 0:
            seen_di = False
            for r in p0_rows[start_i : start_i + 7]:
                if tujuan_block_rows and _TUJUAN_STOP_RE.search(r["text"]):
                    break
                tujuan_block_rows.append(r)
                if re.fullmatch(r"di\.?", r["text"].strip(), re.IGNORECASE):
                    seen_di = True
                    continue
                if seen_di:
                    break
                if re.match(r"^di\s+[A-Za-z]", r["text"].strip(), re.IGNORECASE) and len(tujuan_block_rows) >= 2:
                    break
        if tujuan_block_rows:
            _add(
                0,
                _union_boxes([r["bbox_norm"] for r in tujuan_block_rows]),
                t_sev,
                "tujuan_surat",
                t_lbl,
                " ".join(r["text"] for r in tujuan_block_rows),
            )
        elif tujuan_status != "ms":
            _add(0, [0.05, 0.04, 0.95, 0.09], t_sev, "tujuan_surat", t_lbl, tujuan_text or "Tujuan tidak terbaca")

        # Body agency clause ("di lingkungan ...") on Page 0
        r_body = _find_first_row(p0_rows, _BODY_INSTANSI_RE)
        if r_body:
            b_inst = chk.get("body_instansi_text") or r_body["text"]
            b_is_kemenkum = bool(re.search(r"kement\w{1,5}n\s*hukum|menter?i\s*hukum", b_inst, re.IGNORECASE)) and not bool(
                re.search(r"hukum\s+dan\s+(?:ham\b|hak\s+asasi)|kemenkumham", b_inst, re.IGNORECASE)
            )
            if b_is_kemenkum and tujuan_status == "ms":
                _add(0, r_body["bbox_norm"], "MS", "body_instansi", "OK Instansi", r_body["text"])
            elif not b_is_kemenkum and tujuan_status in ("tms_old_name", "tms_wrong_agency"):
                _add(0, r_body["bbox_norm"], "TMS", "body_instansi", f"SALAH: {_short_agency(b_inst)} (2g)", r_body["text"])

        # Identity on Page 0
        _highlight_identity_on_pages([0], include_nik=True)

        # All 5 formasi/pendidikan fields from checks.lamaran_fields on Page 0
        lf_fields = (chk.get("lamaran_fields") or {}).get("fields") or {}
        for f_key, (cat_name, short_lbl, row_re) in _LAMARAN_FIELD_ROW_RES.items():
            r_fld = _find_first_row(p0_rows, row_re)
            if not r_fld:
                continue
            f_info = lf_fields.get(f_key) or {}
            st = f_info.get("status", "")
            if st in ("mismatch", "missing"):
                _add(0, r_fld["bbox_norm"], "WARN", cat_name, f"BEDA {short_lbl} (2f)", r_fld["text"])
            elif st in ("match", "present"):
                _add(0, r_fld["bbox_norm"], "MS", cat_name, f"OK {short_lbl}", r_fld["text"])
            else:
                _add(0, r_fld["bbox_norm"], "INFO", cat_name, f"INFO {short_lbl}", r_fld["text"])

        # All 11 (+ any extra 12+) Surat Pernyataan numbered points (strictly excluding Page 0 lampiran!)
        auth = surat_lamaran_auth or {}
        is_rot180_sl = bool(auth.get("is_rotated_180"))
        in_pernyataan = False
        seen_point_nums: set[int] = set()
        hl_records: list[dict[str, Any]] = []
        consumed_hl_adj: set[tuple[int, int]] = set()

        def _row_logical_text(row_obj: dict[str, Any]) -> str:
            if is_rot180_sl and row_obj.get("items"):
                return " ".join(it["text"] for it in reversed(row_obj["items"])).strip()
            return row_obj["text"].strip()

        def _emit_point_hl(p_idx: int, row_obj: dict[str, Any], num: int, txt: str) -> None:
            bx = row_obj["bbox_norm"]
            rw, rh = row_obj.get("w") or 1.0, row_obj.get("h") or 1.0
            if is_rot180_sl:
                prefix_x0 = max(bx[0], min(bx[2] - 0.14, max(bx[2] - 0.34, bx[0])))
                py0_px, py1_px = clip_row_y_to_x_span(row_obj, prefix_x0 * rw, bx[2] * rw)
                pt_box = [
                    round(prefix_x0, 4),
                    round(max(0.0, py0_px / rh), 4),
                    bx[2],
                    round(min(1.0, py1_px / rh), 4),
                ]
            else:
                # Highlight compact prefix (number + start of line) with skew-clipped Y so tilted rows stay single-line!
                prefix_x1 = min(bx[2], max(bx[0] + 0.14, min(bx[0] + 0.34, bx[2])))
                py0_px, py1_px = clip_row_y_to_x_span(row_obj, bx[0] * rw, prefix_x1 * rw)
                pt_box = [
                    bx[0],
                    round(max(0.0, py0_px / rh), 4),
                    round(prefix_x1, 4),
                    round(min(1.0, py1_px / rh), 4),
                ]
            if num <= 11:
                _add(p_idx, pt_box, "MS", "pernyataan_point", f"OK #{num}", txt, exempt_cap=True)
            else:
                _add(p_idx, pt_box, "WARN", "pernyataan_point", f"LEBIH #{num} (2e)", txt, exempt_cap=True)

        for p_idx in sorted(page_rows.keys()):
            rows = list(reversed(page_rows[p_idx])) if is_rot180_sl else page_rows[p_idx]
            page_has_stmt = any(
                not _LAMPIRAN_LINE_RE.search(_row_logical_text(r))
                and (_is_pernyataan_start_line(_row_logical_text(r)) or _STMT_PHRASE_RE.search(_row_logical_text(r)))
                for r in rows
            )
            for r_idx, r in enumerate(rows):
                txt = _row_logical_text(r)
                if _LAMPIRAN_LINE_RE.search(txt):
                    continue
                if _is_pernyataan_start_line(txt):
                    in_pernyataan = True
                    m_start = _PERNYATAAN_START_RE.search(txt)
                    tail = txt[m_start.end() :] if m_start else ""
                    m_inline = re.search(r"(?:^|[:;\s])(\d{1,2}\s*[.,)]\s*[A-Za-z(].+)$", tail)
                    if m_inline:
                        txt = m_inline.group(1).strip()
                    else:
                        continue
                if _STMT_PHRASE_RE.search(txt):
                    in_pernyataan = True
                if not in_pernyataan and not (p_idx > 0 and page_has_stmt):
                    continue
                if _PERNYATAAN_END_RE.search(txt):
                    continue
                num: int | None = None
                m_pt = _PERNYATAAN_POINT_RE.match(txt)
                if m_pt:
                    num = int(m_pt.group(1))
                elif _PERNYATAAN_POINT1_OCR_RE.match(txt):
                    num = 1
                else:
                    m_solo = _PERNYATAAN_STANDALONE_NUM_RE.match(txt)
                    if m_solo:
                        cand_n = int(m_solo.group(1))
                        if 1 <= cand_n <= 11:
                            for nb_idx in (r_idx + 1, r_idx - 1):
                                if 0 <= nb_idx < len(rows):
                                    nb_txt = _row_logical_text(rows[nb_idx])
                                    if (
                                        re.match(r"^[A-Za-z]", nb_txt)
                                        and not _LAMPIRAN_LINE_RE.search(nb_txt)
                                        and not _PERNYATAAN_END_RE.search(nb_txt)
                                        and not _is_pernyataan_start_line(nb_txt)
                                    ):
                                        num = cand_n
                                        consumed_hl_adj.add((p_idx, nb_idx))
                                        break
                matched_num = num if (num is not None and 1 <= num <= 20) else None
                hl_records.append({"page": p_idx, "row_idx": r_idx, "row": r, "txt": txt, "num": matched_num})
                if matched_num is not None and matched_num not in seen_point_nums:
                    seen_point_nums.add(matched_num)
                    _emit_point_hl(p_idx, r, matched_num, txt)

        # Pass 2: Infer highlight for canonical statement openings whose tiny 1-digit box ("1.") was dropped by Det
        if len(seen_point_nums) < 11:
            for s_idx, rec in enumerate(hl_records):
                if (
                    rec["num"] is not None
                    or (rec["page"], rec["row_idx"]) in consumed_hl_adj
                    or not _PERNYATAAN_OPENING_RE.match(rec["txt"])
                ):
                    continue
                prev_n = next((hl_records[k]["num"] for k in range(s_idx - 1, -1, -1) if hl_records[k]["num"] is not None), None)
                next_n = next((hl_records[k]["num"] for k in range(s_idx + 1, len(hl_records)) if hl_records[k]["num"] is not None), None)
                inferred: int | None = None
                if prev_n is None and next_n == 2:
                    inferred = 1
                elif prev_n is not None and next_n is not None and next_n == prev_n + 2 and 1 <= prev_n + 1 <= 11:
                    inferred = prev_n + 1
                elif prev_n == 10 and next_n is None:
                    inferred = 11
                elif prev_n is not None and 1 <= prev_n + 1 <= 11 and (prev_n + 1) not in seen_point_nums and (next_n is None or next_n > prev_n + 1):
                    inferred = prev_n + 1
                elif next_n is not None and 1 <= next_n - 1 <= 11 and (next_n - 1) not in seen_point_nums and (prev_n is None or prev_n < next_n - 1):
                    inferred = next_n - 1
                if inferred is not None and inferred not in seen_point_nums:
                    rec["num"] = inferred
                    seen_point_nums.add(inferred)
                    _emit_point_hl(rec["page"], rec["row"], inferred, rec["txt"])

        # Missing pernyataan points alert banner on last page if finding 2e exists
        f_2e = next((f for f in f_list if f.get("tms_id") == "2e" and f.get("severity") in ("WARN", "TMS")), None)
        if f_2e:
            last_p = max(page_rows.keys(), default=0)
            _add(last_p, [0.05, 0.02, 0.95, 0.06], f_2e["severity"], "pernyataan", "CEK Poin Pernyataan (2e)", f_2e["title"])

        # Meterai & Signature on signing page
        sign_p = int(auth.get("signing_page_index", max(page_rows.keys(), default=0)))
        m_info = auth.get("meterai") or {}
        s_info = auth.get("signature") or {}
        m_box = auth.get("meterai_bbox_norm")
        s_box = auth.get("signature_bbox_norm")
        roi_box = auth.get("roi_bbox_norm")

        if m_info.get("confidence") == "high" and m_box:
            m_lbl = "OK e-Meterai" if m_info.get("kind") == "e_meterai" else "OK Meterai"
            _add(sign_p, m_box, "MS", "meterai", m_lbl, m_lbl, exempt_cap=True)
        else:
            f_2j = next((f for f in f_list if f.get("tms_id") == "2j" and f.get("severity") in ("WARN", "TMS")), None)
            if f_2j:
                _add(sign_p, m_box or roi_box or [0.45, 0.72, 0.92, 0.92], f_2j["severity"], "meterai", "CEK Meterai (2j)", f_2j["title"], exempt_cap=True)

        if s_info.get("confidence") == "high" and (s_box or roi_box):
            s_lbl = "OK TTE" if s_info.get("kind") == "tte" else "OK TTD Hitam"
            _add(sign_p, s_box or roi_box, "MS", "tanda_tangan", s_lbl, s_lbl, exempt_cap=True)
        elif s_info.get("ink_color") == "non_black":
            _add(sign_p, s_box or roi_box or [0.45, 0.72, 0.92, 0.92], "WARN", "tanda_tangan", "CEK TTD Non-Hitam (2i)", "Tanda tangan bukan tinta hitam", exempt_cap=True)
        else:
            f_2h = next((f for f in f_list if f.get("tms_id") == "2h" and f.get("severity") in ("WARN", "TMS")), None)
            if f_2h:
                _add(sign_p, s_box or roi_box or [0.45, 0.72, 0.92, 0.92], f_2h["severity"], "tanda_tangan", "CEK TTD (2h)", f_2h["title"], exempt_cap=True)

        # Page-level B&W TMS 2d banner
        f_2d = next((f for f in f_list if f.get("tms_id") == "2d" and f.get("severity") == "TMS"), None)
        if f_2d:
            _add(0, [0.05, 0.015, 0.95, 0.05], "TMS", "page_banner", "HITAM-PUTIH (TMS 2d)", f_2d["title"], exempt_cap=True)

    # 3. Transkrip / Daftar Nilai SLTA
    elif doc_type == "transkrip_slta":
        all_p = sorted(page_rows.keys())
        f_non_slta = next((f for f in f_list if f.get("tms_id") == "3p" and f.get("severity") == "TMS"), None)
        f_skl = next((f for f in f_list if f.get("tms_id") in ("3f", "3o", "3v") and f.get("severity") in ("TMS", "WARN")), None)
        f_leg = next((f for f in f_list if f.get("tms_id") == "3d" and "Legalisir" in (f.get("title") or "")), None)
        f_bw = next((f for f in f_list if f.get("tms_id") == "3d" and "Hitam-Putih" in (f.get("title") or "")), None)

        if f_bw:
            _add(0, [0.05, 0.015, 0.95, 0.05], "TMS", "page_banner", "HITAM-PUTIH (TMS 3d)", f_bw["title"])
        if f_non_slta:
            non_slta_lvl = (chk.get("non_slta_level") or "NON-SLTA").strip()
            non_slta_short = "PT" if non_slta_lvl == "Perguruan Tinggi" else non_slta_lvl
            banner_box = [0.05, 0.055, 0.95, 0.095] if f_bw else [0.05, 0.015, 0.95, 0.055]
            _add(
                0,
                banner_box,
                "TMS",
                "page_banner",
                f"BUKAN SLTA: {non_slta_short} (TMS 3p)",
                f_non_slta["title"],
                exempt_cap=True,
            )
        f_3u = next((f for f in f_list if f.get("tms_id") == "3u" and f.get("severity") in ("TMS", "WARN")), None)
        if f_3u:
            _add(0, [0.05, 0.93, 0.95, 0.98], f_3u["severity"], "page_banner", "CEK PENYETARAAN SLN (3u)", f_3u["title"])

        found_title = bool(f_non_slta)
        found_non_slta_row = False
        for p_idx in all_p:
            rows = page_rows[p_idx]
            if f_non_slta and not found_non_slta_row:
                non_slta_lvl = (chk.get("non_slta_level") or "NON-SLTA").strip()
                non_slta_short = "PT" if non_slta_lvl == "Perguruan Tinggi" else non_slta_lvl
                if non_slta_lvl in _NON_SLTA_PT_LEVELS:
                    pt_row_pats = (
                        (_NON_SLTA_PT_INST_ROW_RE, _NON_SLTA_PT_DEGREE_ROW_RE)
                        if non_slta_lvl == "Perguruan Tinggi"
                        else (_NON_SLTA_PT_DEGREE_ROW_RE, _NON_SLTA_PT_INST_ROW_RE)
                    )
                    r_lvl = None
                    for pt_pat in pt_row_pats:
                        r_lvl = next(
                            (
                                r
                                for r in rows
                                if pt_pat.search(r["text"])
                                and not _NON_SLTA_ROW_SKIP_RE.search(r["text"])
                                and not _NAMA_ROW_RE.search(r["text"])
                                and not _TTL_ROW_RE.search(r["text"])
                            ),
                            None,
                        )
                        if r_lvl:
                            break
                else:
                    r_lvl = next(
                        (r for r in rows if _NON_SLTA_ROW_RE.search(r["text"]) and not _NON_SLTA_ROW_SKIP_RE.search(r["text"])),
                        None,
                    )
                if r_lvl:
                    _add(
                        p_idx,
                        r_lvl["bbox_norm"],
                        "TMS",
                        "jenjang",
                        f"BUKAN SLTA: {non_slta_short} (3p)",
                        r_lvl["text"],
                        exempt_cap=True,
                    )
                    found_non_slta_row = True
            if f_skl:
                is_skhu_3o = f_skl.get("tms_id") == "3o"
                r_bad = _find_first_row(rows, _SLTA_SKHU_ROW_RE) if is_skhu_3o else None
                if r_bad:
                    bad_lbl = "BUKAN TRANSKRIP/DN (3o)"
                else:
                    r_bad = _find_first_row(rows, _SKL_RAPOR_RE)
                    bad_lbl = f"TMS {f_skl['tms_id'].upper()}"
                if r_bad:
                    _add(p_idx, r_bad["bbox_norm"], f_skl["severity"], "skl_rapor", bad_lbl, r_bad["text"])
                    found_title = True
            if not found_title:
                r_tit = _find_first_row(rows, _JUDUL_TRANSKRIP_RE)
                if r_tit:
                    t_sev = "MS" if chk.get("title_ok") else "WARN"
                    _add(p_idx, r_tit["bbox_norm"], t_sev, "judul", f"{'OK' if t_sev == 'MS' else 'CEK'} Judul", r_tit["text"])
                    found_title = True
            if f_leg:
                r_leg = _find_first_row(rows, _LEGALISIR_RE)
                if r_leg:
                    _add(p_idx, r_leg["bbox_norm"], "WARN", "legalisir", "CEK Legalisir (3d)", r_leg["text"])

        if not f_non_slta:
            slta_hit = _find_slta_level_row(page_rows, all_p)
            if slta_hit:
                slta_p, r_slta, slta_tag = slta_hit
                slta_lbl = "OK SLTA" if slta_tag == "SLTA" else f"OK SLTA ({slta_tag})"
                _add(slta_p, r_slta["bbox_norm"], "MS", "jenjang", slta_lbl, r_slta["text"])

        _highlight_identity_on_pages(all_p, include_nik=False)

        stamp_added = False
        for p_idx, p_info in enumerate(pages_info or []):
            q = p_info.get("quality") or {}
            if q.get("bottom_stamp") and q.get("bottom_stamp_bbox"):
                _add(p_idx, q["bottom_stamp_bbox"], "MS", "cap_stempel", "OK Cap Stempel", "Cap stempel bawah")
                stamp_added = True
                break
        if not stamp_added and not chk.get("bottom_stamp") and not chk.get("transkrip_tte"):
            f_3i = next((f for f in f_list if f.get("tms_id") == "3i"), None)
            if f_3i:
                _add(0, [0.45, 0.84, 0.95, 0.94], "WARN", "cap_stempel", "CEK Stempel (3i)", f_3i["title"])

    # 4. Transkrip Nilai PT + Akreditasi (S-1 / D-IV / D-III / S-2)
    elif doc_type == "transkrip":
        is_tr_missing = bool(chk.get("transkrip_missing"))
        if is_tr_missing:
            tr_pages = []
        else:
            raw_tr_pages = chk.get("transkrip_pages")
            tr_pages = [p for p in (raw_tr_pages if raw_tr_pages else [0]) if p in page_rows] or [0]
        ak_pages = [p for p in (chk.get("akreditasi_pages") or []) if p in page_rows]

        f_2o = next((f for f in f_list if f.get("tms_id") in ("2o", "2m") and f.get("severity") == "TMS"), None)
        if f_2o:
            banner_page = ak_pages[0] if ak_pages else 0
            tid_2o = f_2o.get("tms_id") or "2o"
            _add(banner_page, [0.05, 0.015, 0.95, 0.06], "TMS", "page_banner", f"NO TRANSKRIP ({tid_2o})", f_2o["title"])

        f_4a_tms = next((f for f in f_list if f.get("tms_id") in ("4a", "4b") and f.get("severity") == "TMS"), None)
        has_4a_any = any(f.get("tms_id") == "4a" for f in f_list)

        if tr_pages:
            f_bw = next((f for f in f_list if f.get("tms_id") == "3d" and "Hitam-Putih" in (f.get("title") or "")), None)
            if f_bw:
                _add(tr_pages[0], [0.05, 0.015, 0.95, 0.05], "TMS", "page_banner", "TRANSKRIP B&W (3d)", f_bw["title"])

            if f_4a_tms:
                tid_ak = f_4a_tms.get("tms_id") or "4a"
                _add(tr_pages[0], [0.05, 0.93, 0.95, 0.98], "TMS", "page_banner", f"AKREDITASI TMS ({tid_ak})", f_4a_tms["title"])
            elif not ak_pages and formasi != "Cum Laude" and chk.get("akred_ptn_ms"):
                pt_lbl = chk.get("pt_matched_name") or "PTN"
                _add(tr_pages[0], [0.05, 0.93, 0.95, 0.98], "MS", "page_banner", "MS Akred PTN", f"PTN ({pt_lbl}) — MS Akreditasi")
            elif not ak_pages and formasi != "Cum Laude" and chk.get("akred_lookup_ms"):
                _add(
                    tr_pages[0],
                    [0.05, 0.93, 0.95, 0.98],
                    "MS",
                    "page_banner",
                    "MS BAN-PT/LAM",
                    chk.get("akred_lookup_detail") or "Terverifikasi online di BAN-PT Bianglala / LAM",
                )
            elif formasi != "Cum Laude" and (
                (chk.get("akred_inline_override_ms") and not has_4a_any)
                or (not ak_pages and chk.get("akred_inline_ms") and not has_4a_any)
                or (not ak_pages and chk.get("akred_inline_detected") and has_4a_any)
            ):
                is_ms_inline = bool(
                    (chk.get("akred_inline_override_ms") or chk.get("akred_inline_ms")) and not has_4a_any
                )
                hl_sev = "MS" if is_ms_inline else "WARN"
                hl_lbl = "MS Akred Inline" if is_ms_inline else "CEK Akred Inline (4a)"
                prefer_strong = bool(chk.get("akred_inline_ms"))
                match_fns = (
                    (lambda t: detect_inline_accreditation_strength(t)[0], lambda t: detect_inline_accreditation(t)[0])
                    if prefer_strong
                    else (lambda t: detect_inline_accreditation(t)[0],)
                )
                inline_marked = False
                for match_fn in match_fns:
                    for p_idx in tr_pages:
                        for r in page_rows.get(p_idx) or []:
                            if match_fn(r["text"]):
                                _add(p_idx, r["bbox_norm"], hl_sev, "akred_inline", hl_lbl, r["text"])
                                inline_marked = True
                                break
                        if inline_marked:
                            break
                    if inline_marked:
                        break
                if not inline_marked:
                    _add(
                        tr_pages[0],
                        [0.05, 0.93, 0.95, 0.98],
                        hl_sev,
                        "akred_inline",
                        hl_lbl,
                        chk.get("akred_inline_text") or "Keterangan akreditasi pada transkrip",
                    )
            elif not ak_pages and formasi != "Cum Laude" and has_4a_any:
                f_4a_warn = next((f for f in f_list if f.get("tms_id") == "4a"), None)
                if f_4a_warn:
                    _add(
                        tr_pages[0],
                        [0.05, 0.93, 0.95, 0.98],
                        "WARN",
                        "page_banner",
                        "CEK BAN-PT/LAM",
                        f_4a_warn["title"],
                    )

        f_skl = next((f for f in f_list if f.get("tms_id") in ("3f", "3g")), None)
        f_leg = next((f for f in f_list if f.get("tms_id") == "3d" and "Legalisir" in (f.get("title") or "")), None)

        done_title = done_prodi = done_ipk = done_grad = done_cum = False
        for p_idx in tr_pages:
            rows = page_rows.get(p_idx) or []
            if f_skl:
                r_skl = _find_first_row(rows, _SKL_RAPOR_RE)
                if r_skl:
                    skl_lbl = "STANDAR KOMPETENSI (3g)" if f_skl.get("tms_id") == "3g" else "SKL/SEMENTARA (3f)"
                    _add(p_idx, r_skl["bbox_norm"], f_skl["severity"], "skl_rapor", skl_lbl, r_skl["text"])
                    done_title = True
            if not done_title:
                r_tit = _find_first_row(rows, _JUDUL_TRANSKRIP_RE)
                if r_tit:
                    t_sev = "MS" if chk.get("title_ok") else "WARN"
                    _add(p_idx, r_tit["bbox_norm"], t_sev, "judul", f"{'OK' if t_sev == 'MS' else 'CEK'} Judul", r_tit["text"])
                    done_title = True
            if f_leg:
                r_leg = _find_first_row(rows, _LEGALISIR_RE)
                if r_leg:
                    _add(p_idx, r_leg["bbox_norm"], "WARN", "legalisir", "CEK Legalisir (3d)", r_leg["text"])
            if not done_prodi:
                pr_box: list[float] | None = None
                pr_txt = ""
                p_info = pages_info[p_idx] if p_idx < len(pages_info) else {}
                bgr_p = p_info.get("bgr")
                if bgr_p is not None and getattr(bgr_p, "size", 0) > 0 and p_info.get("ocr_entries"):
                    loc_pr = locate_prodi_in_ocr_entries(p_info["ocr_entries"])
                    if loc_pr and loc_pr.get("bbox"):
                        ph, pw = bgr_p.shape[:2]
                        if pw > 0 and ph > 0:
                            bx0, by0, bx1, by1 = loc_pr["bbox"]
                            pr_box = _clamp_norm_box([bx0 / float(pw), by0 / float(ph), bx1 / float(pw), by1 / float(ph)])
                            pr_txt = loc_pr.get("value") or ""
                if not pr_box:
                    r_pr = _find_first_row(rows, _PRODI_PRIMARY_ROW_RE) or _find_first_row(rows, _PRODI_SECONDARY_ROW_RE)
                    if r_pr:
                        pr_box = r_pr["bbox_norm"]
                        pr_txt = r_pr["text"]
                if pr_box:
                    pm = chk.get("prodi_matches_ref")
                    if pm is False:
                        _add(p_idx, pr_box, "WARN", "prodi", "BEDA Prodi (3m)", pr_txt)
                    elif pm is True:
                        _add(p_idx, pr_box, "MS", "prodi", "OK Prodi", pr_txt)
                    else:
                        _add(p_idx, pr_box, "INFO", "prodi", "INFO Prodi", pr_txt)
                    done_prodi = True
            if not done_ipk:
                r_ipk = _find_first_row(rows, _IPK_ROW_RE)
                if r_ipk:
                    ipk_v = chk.get("ipk_found")
                    if isinstance(ipk_v, (int, float)) and ipk_v < 2.75:
                        _add(p_idx, r_ipk["bbox_norm"], "TMS", "ipk", f"IPK < 2.75 ({ipk_v:.2f})", r_ipk["text"])
                    elif chk.get("ipk_matches_ref") is False:
                        _add(p_idx, r_ipk["bbox_norm"], "WARN", "ipk", f"BEDA IPK ({ipk_v:.2f})", r_ipk["text"])
                    elif isinstance(ipk_v, (int, float)):
                        _add(p_idx, r_ipk["bbox_norm"], "MS", "ipk", f"OK IPK {ipk_v:.2f}", r_ipk["text"])
                    else:
                        _add(p_idx, r_ipk["bbox_norm"], "WARN", "ipk", "CEK IPK", r_ipk["text"])
                    done_ipk = True
            if not done_grad:
                r_gr = _find_first_row(rows, _GRAD_ROW_RE)
                if r_gr:
                    _add(p_idx, r_gr["bbox_norm"], "INFO", "tgl_lulus", f"Lulus {chk.get('grad_date_found') or ''}".strip(), r_gr["text"])
                    done_grad = True
            if formasi == "Cum Laude" and not done_cum:
                r_cm = _find_first_row(rows, _CUMLAUDE_ROW_RE)
                if r_cm:
                    _add(p_idx, r_cm["bbox_norm"], "MS", "cumlaude", "OK Cum Laude", r_cm["text"])
                    done_cum = True
        if tr_pages and formasi == "Cum Laude" and not done_cum:
            f_5a = next((f for f in f_list if f.get("tms_id") == "5a" and f.get("severity") in ("TMS", "WARN")), None)
            if f_5a:
                _add(tr_pages[0], [0.05, 0.055, 0.95, 0.095], f_5a["severity"], "page_banner", "NO CUM LAUDE (5a)", f_5a["title"])

        if tr_pages:
            _highlight_identity_on_pages(tr_pages, include_nik=False)

            # Pengesahan (Cap Stempel or TTE) on Transkrip pages
            auth_marked = False
            for p_idx in tr_pages:
                q = (pages_info[p_idx].get("quality") or {}) if p_idx < len(pages_info) else {}
                if q.get("bottom_stamp") and q.get("bottom_stamp_bbox"):
                    _add(p_idx, q["bottom_stamp_bbox"], "MS", "cap_stempel", "OK Cap Stempel", "Cap stempel pengesahan")
                    auth_marked = True
                    break
            if not auth_marked and chk.get("transkrip_tte"):
                for p_idx in tr_pages:
                    r_tte = _find_first_row(page_rows.get(p_idx) or [], _TTE_ROW_RE)
                    if r_tte:
                        _add(p_idx, r_tte["bbox_norm"], "MS", "tte", "OK TTE/Pejabat", r_tte["text"])
                        auth_marked = True
                        break
            if not auth_marked and not chk.get("bottom_stamp") and not chk.get("transkrip_tte") and not chk.get("cap_basah_exempt_pt"):
                f_3i = next((f for f in f_list if f.get("tms_id") == "3i"), None)
                if f_3i:
                    _add(tr_pages[-1], [0.45, 0.84, 0.95, 0.94], "WARN", "cap_stempel", "CEK Stempel/TTE (3i)", f_3i["title"])

        # Accreditation pages highlights
        v_status = chk.get("akred_validity") or ""
        akred_inline_override_hl = bool(
            formasi != "Cum Laude" and not f_4a_tms and chk.get("akred_inline_override_ms")
        )
        akred_online_ms = bool(
            formasi != "Cum Laude"
            and (chk.get("akred_lookup_ms") or chk.get("akred_ptn_ms") or akred_inline_override_hl)
        )
        v_sev = "MS" if (v_status in ("valid", "jeda") or akred_online_ms) else "WARN"
        if akred_online_ms and v_status not in ("valid", "jeda"):
            v_lbl = (
                "OK Akred Inline"
                if akred_inline_override_hl
                else ("OK PTN" if chk.get("akred_ptn_ms") else "OK Online BAN-PT")
            )
        else:
            v_lbl = (
                "OK Masa Berlaku" if v_status == "valid"
                else ("OK Jeda Akred" if v_status == "jeda" else ("CEK Tgl Berlaku (4b)" if v_status == "same_year" else "CEK Masa Berlaku (4b)"))
            )
        pt_ak_match = chk.get("akred_pt_matches_ref")
        pt_ak_checked = bool(chk.get("akred_pt_checked"))
        pt_ak_found = chk.get("akred_pt_found") or ""
        prodi_ak_match = chk.get("akred_prodi_matches_ref")
        prodi_ak_checked = bool(chk.get("akred_prodi_checked"))
        prodi_ak_found = chk.get("akred_prodi_found") or ""

        if akred_inline_override_hl:
            pt_sev, pt_lbl = "MS", "OK Akred Inline"
        elif pt_ak_match is False:
            pt_sev, pt_lbl = "WARN", "BEDA Kampus Akred (4a)"
        elif pt_ak_match is True:
            pt_sev, pt_lbl = "MS", "OK Kampus Akred"
        elif pt_ak_checked:
            pt_sev, pt_lbl = "WARN", "CEK Kampus Akred (4a)"
        else:
            pt_sev, pt_lbl = "MS", "Kampus Akred"

        if akred_inline_override_hl:
            pr_sev, pr_lbl = "MS", "OK Akred Inline"
        elif prodi_ak_match is False:
            pr_sev, pr_lbl = "WARN", "BEDA Prodi Akred (4d)"
        elif prodi_ak_match is True:
            pr_sev, pr_lbl = "MS", "OK Prodi Akred"
        elif prodi_ak_checked and chk.get("akred_prodi_ok"):
            pr_sev, pr_lbl = "WARN", "CEK Prodi Akred (4d)"
        else:
            pr_sev, pr_lbl = "MS", "OK Prodi Akred"

        any_pt_hl = False
        any_pr_hl = False
        for p_idx in ak_pages:
            rows = page_rows.get(p_idx) or []
            r_src = _find_first_row(rows, _AKRED_SOURCE_ROW_RE)
            if r_src:
                _add(
                    p_idx,
                    r_src["bbox_norm"],
                    "MS" if (chk.get("akred_source_ok") or akred_inline_override_hl) else "WARN",
                    "akred_source",
                    "OK Sumber Akred",
                    r_src["text"],
                )

            r_pt = _find_akred_pt_row(rows, pt_ak_found)
            r_pr = _find_akred_prodi_row(rows, prodi_ak_found) if chk.get("akred_prodi_ok") else None

            if r_pt:
                _add(p_idx, r_pt["bbox_norm"], pt_sev, "akred_pt", pt_lbl, r_pt["text"])
                any_pt_hl = True
            if r_pr and (not r_pt or r_pr["bbox_norm"] != r_pt["bbox_norm"]):
                _add(p_idx, r_pr["bbox_norm"], pr_sev, "akred_scope", pr_lbl, r_pr["text"])
                any_pr_hl = True
            elif r_pr and r_pt and r_pr["bbox_norm"] == r_pt["bbox_norm"] and pr_sev == "WARN" and pt_sev != "WARN":
                # Same line holds both PT & Prodi (e.g. 'Program Studi X ... Universitas Y') and Prodi mismatched
                _add(p_idx, r_pr["bbox_norm"], pr_sev, "akred_scope", pr_lbl, r_pr["text"])
                any_pr_hl = True
            elif not r_pt and not r_pr:
                r_scp = _find_first_row(rows, _AKRED_SCOPE_ROW_RE)
                if r_scp and (not r_src or r_scp["bbox_norm"] != r_src["bbox_norm"]):
                    _add(p_idx, r_scp["bbox_norm"], "MS", "akred_scope", "OK PT/Prodi Akred", r_scp["text"])

            r_grd = _find_first_row(rows, _AKRED_GRADE_ROW_RE)
            if r_grd:
                _add(p_idx, r_grd["bbox_norm"], "MS", "akred_grade", "OK Peringkat", r_grd["text"])
            r_dt = _find_akred_date_row(rows)
            if r_dt:
                _add(p_idx, r_dt["bbox_norm"], v_sev, "akred_validity", v_lbl, r_dt["text"])

        if ak_pages and pt_sev == "WARN" and not any_pt_hl:
            _add(ak_pages[0], [0.05, 0.02, 0.95, 0.06], "WARN", "akred_pt", pt_lbl, "Nama kampus akreditasi perlu dicek visual")
        if ak_pages and chk.get("akred_prodi_ok") and pr_sev == "WARN" and not any_pr_hl:
            _add(ak_pages[0], [0.05, 0.065, 0.95, 0.105], "WARN", "akred_scope", pr_lbl, "Nama prodi akreditasi perlu dicek visual")

    # 5. Akreditasi terpisah (Cum Laude)
    elif doc_type == "akreditasi":
        has_5c = any(f.get("tms_id") == "5c" and f.get("severity") in ("WARN", "TMS") for f in f_list)
        has_4b = any(f.get("tms_id") == "4b" and f.get("severity") in ("WARN", "TMS") for f in f_list)
        has_4a_pt = any(f.get("tms_id") == "4a" and "Kampus" in (f.get("title") or "") for f in f_list)
        has_4d_pr = any(f.get("tms_id") == "4d" and "Prodi" in (f.get("title") or "") for f in f_list)
        for p_idx, rows in page_rows.items():
            r_src = _find_first_row(rows, _AKRED_SOURCE_ROW_RE)
            if r_src:
                _add(p_idx, r_src["bbox_norm"], "MS", "akred_source", "OK Sumber Akred", r_src["text"])
            r_pt = _find_akred_pt_row(rows)
            if r_pt:
                _add(p_idx, r_pt["bbox_norm"], "WARN" if has_4a_pt else "MS", "akred_pt", "BEDA Kampus (4a)" if has_4a_pt else "OK Kampus", r_pt["text"])
            r_pr = _find_akred_prodi_row(rows)
            if r_pr and (not r_pt or r_pr["bbox_norm"] != r_pt["bbox_norm"]):
                _add(p_idx, r_pr["bbox_norm"], "WARN" if has_4d_pr else "MS", "akred_scope", "BEDA Prodi (4d)" if has_4d_pr else "OK Prodi", r_pr["text"])
            elif not r_pt and not r_pr:
                r_scp = _find_first_row(rows, _AKRED_SCOPE_ROW_RE)
                if r_scp and (not r_src or r_scp["bbox_norm"] != r_src["bbox_norm"]):
                    _add(p_idx, r_scp["bbox_norm"], "MS", "akred_scope", "OK PT/Prodi", r_scp["text"])
            r_grd = _find_first_row(rows, _AKRED_GRADE_ROW_RE)
            if r_grd:
                _add(p_idx, r_grd["bbox_norm"], "WARN" if has_5c else "MS", "akred_grade", "CEK A/Unggul (5c)" if has_5c else "OK A/Unggul", r_grd["text"])
            r_dt = _find_akred_date_row(rows)
            if r_dt:
                _add(p_idx, r_dt["bbox_norm"], "WARN" if has_4b else "MS", "akred_validity", "CEK Masa Berlaku (4b)" if has_4b else "OK Masa Berlaku", r_dt["text"])

    # 6. Disabilitas
    elif doc_type == "disabilitas":
        f_6b = next((f for f in f_list if f.get("tms_id") == "6b"), None)
        f_6d = next((f for f in f_list if f.get("tms_id") == "6d"), None)
        f_6f = next((f for f in f_list if f.get("tms_id") in ("6e", "6f")), None)
        for p_idx, rows in page_rows.items():
            r_iss = _find_first_row(rows, _DISAB_ISSUER_ROW_RE)
            if r_iss:
                sev = f_6b["severity"] if f_6b else "MS"
                lbl = "BUKAN RS PEM (6b)" if sev == "TMS" else ("CEK RS (6b)" if sev == "WARN" else "OK RS Pemerintah")
                _add(p_idx, r_iss["bbox_norm"], sev, "disab_issuer", lbl, r_iss["text"])
            r_typ = _find_first_row(rows, _DISAB_TYPE_ROW_RE)
            if r_typ:
                sev = f_6d["severity"] if f_6d else "MS"
                _add(p_idx, r_typ["bbox_norm"], sev, "disab_type", "CEK Fisik (6d)" if sev != "MS" else "OK Disab Fisik", r_typ["text"])
            r_man = _find_first_row(rows, _DISAB_MANDIRI_ROW_RE)
            if r_man:
                sev = f_6f["severity"] if f_6f else "MS"
                _add(p_idx, r_man["bbox_norm"], sev, "disab_mandiri", "CEK Mandiri (6f)" if sev != "MS" else "OK Mandiri", r_man["text"])
        _highlight_identity_on_pages(sorted(page_rows.keys()), include_nik=False)

    # 7. OAP
    elif doc_type == "oap":
        f_8f = next((f for f in f_list if f.get("tms_id") == "8f"), None)
        f_8b = next((f for f in f_list if f.get("tms_id") == "8b"), None)
        f_8g = next((f for f in f_list if f.get("tms_id") == "8g"), None)
        for p_idx, rows in page_rows.items():
            r_pej = _find_first_row(rows, _OAP_PEJABAT_ROW_RE)
            if r_pej:
                _add(p_idx, r_pej["bbox_norm"], "MS", "oap_pejabat", "OK Pejabat OAP", r_pej["text"])
            r_lin = _find_first_row(rows, _OAP_LINEAGE_ROW_RE)
            if r_lin:
                _add(p_idx, r_lin["bbox_norm"], "WARN" if f_8b else "MS", "oap_lineage", "OK Keturunan Papua" if not f_8b else "CEK Keturunan (8b)", r_lin["text"])
            r_akt = _find_first_row(rows, _OAP_AKTA_ROW_RE)
            if r_akt:
                _add(p_idx, r_akt["bbox_norm"], f_8f["severity"] if f_8f else "MS", "oap_akta", "CEK Akta (8f)" if f_8f else "OK Disdukcapil", r_akt["text"])
            r_par = _find_first_row(rows, _OAP_PARENT_ROW_RE)
            if r_par:
                _add(p_idx, r_par["bbox_norm"], "WARN" if f_8g else "MS", "oap_parent", "BEDA Ortu (8g)" if f_8g else "OK Nama Ortu", r_par["text"])
        _highlight_identity_on_pages(sorted(page_rows.keys()), include_nik=False)

    alert_pages = sorted({h["page"] + 1 for h in highlights if h["severity"] in ("TMS", "WARN")})
    # Smart target page: Surat Lamaran jumps to Page 1 ONLY if Page 1 has a TMS/WARN alert; otherwise 0 (use preset!)
    target_page = 1 if (doc_type == "surat_lamaran" and 1 in alert_pages) else 0
    return highlights, alert_pages, target_page


def _apply_overrides(
    highlights: list[dict[str, Any]],
    overrides: list[dict[str, Any]] | None,
) -> list[dict[str, Any]]:
    if not overrides:
        return highlights
    ovr_by_cat: dict[str, dict[str, Any]] = {}
    for o in overrides:
        if isinstance(o, dict) and o.get("category"):
            ovr_by_cat[str(o["category"])] = o
    if not ovr_by_cat:
        return highlights
    merged: list[dict[str, Any]] = []
    for h in highlights:
        o = ovr_by_cat.get(h.get("category", ""))
        if o:
            nh = dict(h)
            if o.get("severity") in _SEVERITY_STYLES:
                nh["severity"] = o["severity"]
            if o.get("label"):
                nh["label"] = _ascii_label(o["label"])
            merged.append(nh)
        else:
            merged.append(h)
    return merged


def render_annotated_pdf(
    pdf_bytes: bytes,
    highlights: list[dict[str, Any]],
    overrides: list[dict[str, Any]] | None = None,
) -> bytes:
    """Draw translucent highlighter boxes & compact pill labels onto a PDF copy strictly in RAM."""
    eff_highlights = _apply_overrides(highlights or [], overrides)
    if not eff_highlights:
        return pdf_bytes

    doc = pymupdf.open(stream=pdf_bytes, filetype="pdf")
    try:
        by_page: dict[int, list[dict[str, Any]]] = {}
        for h in eff_highlights:
            p_idx = int(h.get("page", 0))
            if 0 <= p_idx < len(doc):
                by_page.setdefault(p_idx, []).append(h)

        for p_idx, page_hls in by_page.items():
            page = doc[p_idx]
            rect = page.rect
            pw, ph = float(rect.width), float(rect.height)
            if pw <= 1.0 or ph <= 1.0:
                continue

            # Transform visual `page.rect` coords into PyMuPDF's unrotated drawing space via `page.derotation_matrix`
            derot = page.derotation_matrix
            page_rot = int(page.rotation or 0) % 360
            # PyMuPDF's shape.draw_rect omits cropbox_position when rotation != 0 and CropBox != MediaBox.
            crop_dx = float(page.cropbox_position.x) if page_rot != 0 else 0.0
            crop_dy = float(page.cropbox.y1 - page.mediabox_size.y) if page_rot != 0 else 0.0

            def _to_shape_rect(r_vis: pymupdf.Rect) -> pymupdf.Rect:
                dr = r_vis * derot
                if crop_dx or crop_dy:
                    dr = pymupdf.Rect(dr.x0 + crop_dx, dr.y0 + crop_dy, dr.x1 + crop_dx, dr.y1 + crop_dy)
                return dr

            shape = page.new_shape()
            placed_pills: list[tuple[float, float, float, float]] = []

            for h in page_hls:
                box = h.get("bbox_norm")
                if not box or len(box) < 4:
                    continue
                style = _SEVERITY_STYLES.get(str(h.get("severity", "INFO")).upper(), _SEVERITY_STYLES["INFO"])
                pad_x = 3.0
                pad_y = 2.0
                x0 = max(rect.x0 + 1.0, rect.x0 + float(box[0]) * pw - pad_x)
                y0 = max(rect.y0 + 1.0, rect.y0 + float(box[1]) * ph - pad_y)
                x1 = min(rect.x1 - 1.0, rect.x0 + float(box[2]) * pw + pad_x)
                y1 = min(rect.y1 - 1.0, rect.y0 + float(box[3]) * ph + pad_y)
                if x1 <= x0 + 1.0 or y1 <= y0 + 1.0:
                    continue

                hl_rect = pymupdf.Rect(x0, y0, x1, y1)
                shape.draw_rect(_to_shape_rect(hl_rect))
                outline_only = str(h.get("category") or "") in _OUTLINE_ONLY_CATEGORIES
                shape.finish(
                    color=style["stroke"],
                    fill=None if outline_only else style["fill"],
                    fill_opacity=0.0 if outline_only else style["fill_opacity"],
                    stroke_opacity=0.92 if outline_only else 0.82,
                    width=1.4 if outline_only else 1.1,
                )

                label = _ascii_label(h.get("label", ""))
                if not label:
                    continue

                font_size = 6.5 if h.get("category") == "pernyataan_point" else 7.2
                pill_h = font_size + 3.2
                pill_w = min(pw - 8.0, max(24.0, len(label) * (font_size * 0.56) + 8.0))

                # For compact point markers (#1..#11), place pill slightly left/above without blocking paragraph text
                if h.get("category") == "pernyataan_point":
                    px0 = max(rect.x0 + 2.0, x0 - pill_w - 2.0)
                    py0 = max(rect.y0 + 2.0, y0)
                    if px0 < rect.x0 + 3.0 and (x0 - rect.x0) < pill_w + 4.0:
                        px0 = max(rect.x0 + 2.0, min(rect.x1 - pill_w - 2.0, x1 + 2.0))
                else:
                    px0 = max(rect.x0 + 2.0, min(rect.x1 - pill_w - 2.0, x0))
                    py0 = y0 - pill_h - 1.0
                    if py0 < rect.y0 + 2.0:
                        py0 = min(rect.y1 - pill_h - 2.0, y1 + 1.0)

                # Simple anti-overlap horizontal/vertical nudge
                for _ in range(4):
                    collision = any(
                        not (px0 + pill_w <= ox0 or px0 >= ox1 or py0 + pill_h <= oy0 or py0 >= oy1)
                        for (ox0, oy0, ox1, oy1) in placed_pills
                    )
                    if not collision:
                        break
                    if px0 + pill_w + 6.0 < rect.x1 - 4.0:
                        px0 += min(pill_w + 4.0, (rect.x1 - 4.0) - (px0 + pill_w))
                    else:
                        py0 = max(rect.y0 + 2.0, py0 - pill_h - 1.0)

                pill_rect = pymupdf.Rect(px0, py0, px0 + pill_w, py0 + pill_h)
                placed_pills.append((pill_rect.x0, pill_rect.y0, pill_rect.x1, pill_rect.y1))

                shape.draw_rect(_to_shape_rect(pill_rect))
                shape.finish(
                    color=style["pill_bg"],
                    fill=style["pill_bg"],
                    fill_opacity=0.90,
                    stroke_opacity=0.95,
                    width=0.4,
                )
                text_pt = pymupdf.Point(pill_rect.x0 + 3.5, pill_rect.y1 - 2.5) * derot
                shape.insert_text(
                    text_pt,
                    label,
                    fontsize=font_size,
                    fontname="helv",
                    color=(1.0, 1.0, 1.0),
                    rotate=page_rot,
                )

            shape.commit(overlay=True)

        return doc.tobytes(deflate=True)
    finally:
        doc.close()
