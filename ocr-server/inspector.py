"""
100% Local & Offline Document Inspector for CPNS Kemenkum 2026.
Processes PDFs and images strictly in-memory (no applicant files saved to disk).

Performance architecture:
- Tier 1 (Fast OpenVINO Pool): 4 thread-safe PP-OCRv6 Tiny (Indonesian/Latin) workers
  running in parallel across pages and concurrent document requests (~0.8s for 4 pages).
- Tier 2 (Precision OpenVINO Verifier): 2 thread-safe PP-OCRv5 Latin + 180° orientation
  classifier workers (99.86% char accuracy) triggered automatically ONLY on mismatches,
  text-based TMS findings, missing critical fields, or low-confidence/upside-down scans.
- Zero-disk RAM-only LRU cache (SHA-256 keyed) for instant repeat lookups.
"""

from __future__ import annotations

import base64
import ctypes
import gc
import hashlib
import logging
import os
import queue
import re
import threading
import time
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from difflib import SequenceMatcher
from pathlib import Path
from typing import Any, Callable

import cv2
import numpy as np
import pymupdf  # PyMuPDF

import audit_log
from akred_lookup import lookup_banpt_lam
from doc_highlighter import (
    build_document_highlights,
    render_annotated_pdf,
)
from ocr_layout import reconstruct_ocr_lines_from_entries
from ptn_registry import classify_pt_status
from s1_transkrip import (
    analyze_accreditation,
    classify_transkrip_pages,
    evaluate_s1_transkrip_document,
    extract_ipk_enhanced,
    has_explicit_inline_akred_negation,
    recheck_accreditation_validity_online,
)
from surat_lamaran_auth import (
    finalize_surat_lamaran_auth,
    inspect_pdf_signatures,
    verify_surat_lamaran_auth as _verify_surat_lamaran_auth_core,
)
from surat_lamaran_fields import (
    evaluate_surat_lamaran_fields,
    extract_surat_lamaran_fields,
)

# Silence verbose RapidOCR per-init logs while preserving warnings/errors
logging.getLogger("RapidOCR").setLevel(logging.WARNING)

MODELS_DIR = Path(__file__).resolve().parent / "models"
FAST_DET_MODEL = MODELS_DIR / "PP-OCRv6_det_tiny.onnx"
FAST_REC_MODEL = MODELS_DIR / "PP-OCRv6_rec_tiny.onnx"
PREC_DET_MODEL = MODELS_DIR / "ch_PP-OCRv5_det_mobile.onnx"
PREC_REC_MODEL = MODELS_DIR / "latin_PP-OCRv5_rec_mobile.onnx"
PREC_CLS_MODEL = MODELS_DIR / "ch_ppocr_mobile_v2.0_cls_mobile.onnx"

_CPU_COUNT = os.cpu_count() or 4


def _env_int(name: str, default: int, lo: int = 1, hi: int = 8) -> int:
    raw = os.environ.get(name, "").strip()
    if raw.isdigit():
        return max(lo, min(hi, int(raw)))
    return default


# Balanced for single-user laptop CPUs (e.g. hybrid i7-1355U with 2 P-cores):
# 2 fast + 1 precision OpenVINO workers cuts RAM ~55-60% and avoids P-core thrashing.
_FAST_WORKERS = _env_int("VERDOK_FAST_WORKERS", 2, lo=1, hi=4)
_FAST_THREADS = max(2, min(4, _CPU_COUNT // max(1, _FAST_WORKERS)))
_PREC_WORKERS = _env_int("VERDOK_PREC_WORKERS", 1, lo=1, hi=3)
_PREC_THREADS = max(2, min(6, _CPU_COUNT // max(1, _PREC_WORKERS)))

_FAST_EXECUTOR = ThreadPoolExecutor(max_workers=_FAST_WORKERS, thread_name_prefix="ocr-fast")
_PREC_EXECUTOR = ThreadPoolExecutor(max_workers=_PREC_WORKERS, thread_name_prefix="ocr-prec")
_QUALITY_EXECUTOR = ThreadPoolExecutor(max_workers=min(3, max(2, _CPU_COUNT // 4)), thread_name_prefix="img-qual")
_OCR_EXECUTOR = _FAST_EXECUTOR
_QR_LOCK = threading.Lock()
_QR_DETECTOR = cv2.QRCodeDetector()

# RAM-only LRU cache (max 32 documents, zero disk persistence)
_DOC_CACHE_MAX = 32
_DOC_CACHE_LOCK = threading.Lock()
_DOC_CACHE: OrderedDict[tuple[str, ...], dict[str, Any]] = OrderedDict()

# RAM-only LRU cache for on-demand annotated PDFs (max 12 PDFs, zero disk persistence)
_ANNOTATED_CACHE_MAX = 12
_ANNOTATED_CACHE_LOCK = threading.Lock()
_ANNOTATED_CACHE: OrderedDict[str, dict[str, Any]] = OrderedDict()

# RAM-only LRU cache for quick magnifier page renders (max 16 PDFs, zero disk persistence)
_MAGNIFIER_CACHE_MAX = 16
_MAGNIFIER_CACHE_LOCK = threading.Lock()
_MAGNIFIER_CACHE: OrderedDict[tuple[str, int, int], dict[str, Any]] = OrderedDict()

_ANALYZE_GC_LOCK = threading.Lock()
_ANALYZE_UNCACHED_COUNT = 0
_ANALYZE_GC_INTERVAL = 15

try:
    _LIBC = ctypes.CDLL("libc.so.6")
    _MALLOC_TRIM = getattr(_LIBC, "malloc_trim", None)
except Exception:
    _MALLOC_TRIM = None


def _trim_process_memory() -> None:
    """Release cyclic Python objects and ask glibc to return freed arena pages to the OS (0% OCR impact)."""
    gc.collect()
    if _MALLOC_TRIM is not None:
        try:
            _MALLOC_TRIM(0)
        except Exception:
            pass

BULAN_ID = {
    "januari": 1, "jan": 1,
    "februari": 2, "feb": 2, "pebruari": 2,
    "maret": 3, "mar": 3,
    "april": 4, "apr": 4,
    "mei": 5, "may": 5,
    "juni": 6, "jun": 6,
    "juli": 7, "jul": 7,
    "agustus": 8, "agt": 8, "agu": 8, "aug": 8,
    "september": 9, "sep": 9, "sept": 9,
    "oktober": 10, "okt": 10, "oct": 10,
    "november": 11, "nov": 11, "nopember": 11, "nop": 11,
    "desember": 12, "des": 12, "dec": 12,
}

_BULAN_PAT = "|".join(BULAN_ID.keys())
_YEAR_TRANS = str.maketrans({"z": "2", "Z": "2", "o": "0", "O": "0", "l": "1", "I": "1", "S": "5"})
_YEAR_FULL_RE = re.compile(r"(?:19|20)\d{2}")
_NUMERIC_DATE_RE = re.compile(r"\b(\d{1,2})[-/.](\d{1,2})[-/.](19\d{2}|20\d{2})\b")
_ID_DATE_RE = re.compile(
    rf"(?<!\d)(\d{{1,2}})[\s.\-/]*({_BULAN_PAT})[\s.\-/]*([12zZlI][90oO][\doOzZlIS]{{2}})(?!\d)",
    re.IGNORECASE,
)
_TTL_DATE_RE = re.compile(
    rf"(?<!\d)(\d{{1,2}})[-/.](\d{{1,2}})[-/.](19\d{{2}}|20\d{{2}})(?!\d)|"
    rf"(?<!\d)(\d{{1,2}})[\s.\-/]*({_BULAN_PAT})[\s.\-/]*([12zZlI][90oO][\doOzZlIS]{{2}})(?!\d)",
    re.IGNORECASE,
)
_EMBEDDED_ID_KW_RE = re.compile(
    r"\b(yang|dan|dengan|surat|nilai|hukum|nama|nik|akreditasi|perguruan|program|studi|universitas|ban[\s\-]*pt|bianglala|pddikti|kemdiktisaintek|peringkat|berlaku|transkrip|ipk|sks|lulus|skhun|shun|skhu|shku|skhus|shus|skhum|shum)\b",
    re.IGNORECASE,
)

SURAT_PERNYATAAN_PHRASES = [
    r"t[il1]dak\s+pernah\s+d[il1]p[il1]dana",
    r"t[il1]dak\s+pernah\s+d[il1]berhent[il1]kan",
    r"t[il1]dak\s+berkedudukan\s+sebaga[il1]\s+calon",
    r"pengurus\s+parta[il1]\s+pol[il1]t[il1]k|pol[il1]t[il1]k\s+prakt[il1]s",
    r"bersed[il1]a\s+d[il1]tempatkan",
    r"set[il1]a\s+dan\s+taat\s+kepada\s+pancas[il1]la|warga\s+negara\s+[il1]ndones[il1]a\s+(?:yang\s+)?bertakwa",
    r"organ[il1]sas[il1]\s+terlarang",
    r"narkot[il1]ka|obat[\s\-]+obatan\s+terlarang",
    r"mengajukan\s+p[il1]ndah",
    r"memenuh[il1]\s+seluruh\s+persyaratan",
    r"semua\s+keterangan\s+dan\s+dokumen",
]
_SURAT_PERNYATAAN_RES = [re.compile(p) for p in SURAT_PERNYATAAN_PHRASES]
_NUMBERED_ITEM_RES = [re.compile(rf"(?:^|\n)\s*{n}[.,)]\s*") for n in range(1, 12)]
_PERNYATAAN_START_RE = re.compile(
    r"surat\s+pernyataan|dengan\s+ini\s+saya\s+menyatakan|menyatakan\s+dengan\s+sesungguhnya",
    re.IGNORECASE,
)
_PERNYATAAN_END_RE = re.compile(
    r"demikian\s+pernyataan|atas\s+perhatian|hormat\s+saya|yang\s+membuat\s+pernyataan",
    re.IGNORECASE,
)
_PERNYATAAN_POINT_LINE_RE = re.compile(r"^\s*(\d{1,2})\s*[.,)]\s*([A-Za-z(].+)$")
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

_IPK_RES = [
    re.compile(r"(?:IPK|Indeks\s+Prestasi\s+Kumulatif|GPA)[^0-9]{0,30}([234][.,]\d{2})\b", re.IGNORECASE),
    re.compile(r"(?:IPK|Indeks\s+Prestasi)[^0-9]{0,30}([0-4][.,]\d{2})\b", re.IGNORECASE),
]

_NIK_LABEL_RE = re.compile(r"^(?:nik|nomor\s+induk\s+kependudukan)\b", re.IGNORECASE)
_NAMA_LABEL_RE = re.compile(
    r"^(?:nama\s+peserta\s+didik|nama\s+mahasiswa|nama\s+lengkap|"
    r"nama(?!\s+(?:perguruan|universitas|institusi|sekolah|madrasah|fakultas|program\s+studi|prodi|jurusan|"
    r"orang\s+tua|ayah|ibu|wali|pejabat|dekan|rektor|kepala|mata\s+kuliah|mata\s+pelajaran|"
    r"instansi|satuan|unit|kampus|lembaga)\b))\b"
    r"(?:\s*\(\s*(?:(?:student(?:'s)?|full)\s+)?name\s*\)|\s*/\s*(?:(?:student(?:'s)?|full)\s+)?name\b)?",
    re.IGNORECASE,
)
_TTL_LABEL_RE = re.compile(
    r"^(?:tempat\s*(?:[,/&\-]|dan)?\s*t(?:g[l!1i]|anggal)\.?\s*lahir|ttl\b)",
    re.IGNORECASE,
)
_LAHIR_PROSE_RE = re.compile(
    r"lahir\s+di\s+([A-Za-z.\s]{3,40}?)(?:,|\s+pada\s+tanggal|\s+tanggal)\s+([^\n]{6,30})",
    re.IGNORECASE,
)
_OLD_KEMENKUMHAM_RE = re.compile(
    r"(?:kement\w{1,5}n|menter?i)\s+hukum\s+dan\s+(?:ham\b|hak\s+asasi\s+manusia)|kemenkumham",
    re.IGNORECASE,
)
_KEMENKUM_RE = re.compile(
    r"kement\w{1,5}n\s*hukum|ment\w{1,3}ri[\s\n]+kement\w{1,5}n\s*hukum|menter?i\s*hukum|hukum\s*t\.?\s*a\.?\s*2026|hukum\s*ri",
    re.IGNORECASE,
)
_TUJUAN_START_RE = re.compile(r"^\s*(?:kepada\s+yth\.?|yth\.?|kepada\s*[:\-]?)\b", re.IGNORECASE)
_TUJUAN_STOP_RE = re.compile(
    r"^\s*(?:saya\s+yang\s+bertanda\s+tangan|yang\s+bertanda\s+tangan|dengan\s+ini|nama\s*[:;]|nik\s*[:;]|surat\s+pernyataan)\b",
    re.IGNORECASE,
)
_BODY_INSTANSI_RE = re.compile(
    r"(?:di\s+lingkungan|pada\s+instansi)\s+([^\n.;,]{3,95}(?:\n[^\n.;,]{3,70})?)",
    re.IGNORECASE,
)
_WRONG_AGENCY_RE = re.compile(
    r"(?:"
    r"badan\s+(?:pusat\s+statistik|kepegawaian\s+negara|pemeriksa\s+keuangan|pengawasan|pengawas|"
    r"nasional|intelijen|narkotika|riset|meteorologi|pertanahan|pangan|gizi|karantina|siber|perlindungan|"
    r"standardisasi|geologi|kependudukan|penanggulangan|ekonomi|energi|informasi|penerbangan|tenaga)\b[^\n,;]{0,40}|"
    r"kement\w{1,5}n\s+(?!hukum\b)[a-z]+(?:\s+[a-z]+){0,4}|"
    r"menter?i\s+(?!hukum\b|kement\w{1,5}n\s+hukum\b)[a-z]+(?:\s+[a-z]+){0,3}|"
    r"kepala\s+(?:badan|lembaga|kepolisian|arsip|perpustakaan|otorita|staf)\s+[a-z]+(?:\s+[a-z]+){0,4}|"
    r"kejaksaan(?:\s+(?:agung|tinggi|negeri|ri))?|\bjaksa\s+agung\b|"
    r"mahkamah\s+(?:agung|konstitusi)|"
    r"kepolisian\s+negara|\bpolri\b|\bkapolri\b|"
    r"pemerintah\s+(?:provinsi|kabupaten|kota|daerah)\s+[a-z]+(?:\s+[a-z]+){0,3}|"
    r"\b(?:pemkab|pemkot|pemprov)\b[^\n,;]{0,30}|"
    r"(?:gubernur|bupati|wali\s*kota)\s+[a-z]+(?:\s+[a-z]+){0,2}|"
    r"komisi\s+(?:pemberantasan|pemilihan|yudisial|nasional|pengawas|penyiaran|informasi)[^\n,;]{0,30}|"
    r"sekretariat\s+(?:jenderal\s+)?(?:dpr|mpr|dpd|negara|kabinet)\b[^\n,;]{0,25}|"
    r"\b(?:bkn|bpk|kpk)\b(?:\s+ri)?|"
    r"arsip\s+nasional|perpustakaan\s+nasional|otorita\s+ibu\s+kota"
    r")",
    re.IGNORECASE,
)
_METERAI_TEXT_RE = re.compile(r"meterai|10000|sepuluh\s+ribu|tempel")
_SLTA_SKL_RE = re.compile(
    r"tr[a4][nm][s5]?k?r?[il1][pb](?:t|s[il1])?\s+(?:(?:[nmh][il1]l[a4][il1]|[a4]k[a4]dem[il1][ks])\s+)?sementara|d[a4]f?t[a4]r\s+[nmh][il1]l[a4][il1]\s+sementara|surat\s+keterangan\s+lulus|\bskl\b|ijazah\s+sementara"
)
_SLTA_RAPOR_RE = re.compile(r"\brapor[t]?\b|\brapot\b|buku\s+laporan\s+pendidikan")
_SLTA_RAPOR_ALLOW_RE = re.compile(
    r"tr[a4][s5]?[nm][s5]?k?r?[il1][pb]|ijazah|ujian\s+sekolah|ujian\s+nasional|ujian\s+madrasah|nilai\s+ujian|nilai\s+sekolah|d[a4]f?t[a4]r\s+[nmh][il1]l[a4][il1]|rata[\s-]*rata\s+rapor[t]?|\bskhun\b|\bshun\b|\bskhu\b|\bshku\b|\bskhus\b|\bshus\b|\bskhum\b|\bshum\b|has[il1]l\s+uj[il1]an"
)
_SLTA_KW_RE = re.compile(
    r"tr[a4][nm][s5]?k?r?[il1][pb]|d[a4]f?t[a4]r\s+[nmh][il1]l[a4][il1]|ujian\s+sekolah|ujian\s+nasional|ujian\s+madrasah|nilai\s+ujian|nilai\s+sekolah|rata[\s-]*rata\s+rapor[t]?|ijazah|sekolah\s+menengah\s+(?:atas|kejuruan|umum)|madrasah\s+aliyah|paket\s+c|kepala\s+sekolah|\bskhun\b|\bshun\b|\bskhu\b|\bshku\b|\bskhus\b|\bshus\b|\bskhum\b|\bshum\b|has[il1]l\s+uj[il1]an"
)
_NON_SLTA_SKIP_LINE_RE = re.compile(
    r"^\s*(?:asal\s+(?:sekolah|madrasah|pendidikan)|sekolah\s+asal|madrasah\s+asal|pendidikan\s+sebelumnya|"
    r"lulusan\s+dari|dari\s+(?:sekolah|smp|mts|sd|mi)|"
    r"alamat|jl\.?|jalan|kompleks?|desa|kel\.?|kelurahan|kec\.?|kecamatan|rt\s*[/.\d]|website|email|telp|telepon|hp|fax)\b|\byayasan\b",
    re.IGNORECASE,
)
_SLTA_DOC_HEADER_RE = re.compile(
    r"sek[o0]l[a4]h\s+meneng[a4]h\s+(?:[a4]t[a4]s|kejur[uv][a4]n|umum)\b|"
    r"m[a4]dr[a4]s[a4]h\s+[a4]l[il1]y?[a4]h\b|"
    r"\bpaket\s+c\b|"
    r"kepala\s+(?:sekolah|madrasah|sma|smk|ma|smu|stm|smea|smak|smtk)\b|"
    r"\bnilai\s+ujian\s+(?:sekolah|madrasah)\b|"
    r"\bnomor\s+induk\s+siswa(?:\s+(?:nasional|madrasah))?\b|\bnisn\b|\bnism\b|"
    r"^[ \t]*(?:no\.?[ \t]+)?mata\s+pelajaran\b|"
    r"^[ \t]*(?:satuan\s+pendidikan|nama\s+(?:sekolah|madrasah))?\s*[:\-]?\s*(?:sman|smkn|man|sma|smk)\s+(?:negeri|swasta|islam|muhammadiyah|kristen|katolik|plus|terpadu|it\b|pgri|labschool|model|unggulan|\d+)\b|"
    r"\b(?:daftar\s+nilai|ijazah|transkrip(?:\s+nilai)?)\s+(?:sma|smk|ma|slta|smu|paket\s+c)\b",
    re.IGNORECASE | re.MULTILINE,
)
_SLTA_SEMESTER_COLS_LINE_RE = re.compile(
    r"\bs-?1\b[^\n]{0,25}\bs-?2\b|\bs-?[456]\b",
    re.IGNORECASE,
)
_PT_NON_SLTA_DEGREE_EXPLICIT_SPECS: tuple[tuple[str, re.Pattern[str]], ...] = (
    (
        "S-3",
        re.compile(
            r"\b(?:program\s+(?:studi\s+)?doktor|strata[\s\-]*(?:3|tiga|iii)|"
            r"(?:jenjang|strata|program|pendidikan|tingkat)(?:\s+pendidikan)?\s*[:\-]?\s*(?:s[\-\s]?3|doktor)|"
            r"doctor\s+of\s+philosophy|ph\.?\s*d\.?\s+program)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "S-2",
        re.compile(
            r"\b(?:program\s+(?:studi\s+)?(?:magister|pascasarjana)|pascasarjana|strata[\s\-]*(?:2|dua|ii)|"
            r"(?:jenjang|strata|program|pendidikan|tingkat)(?:\s+pendidikan)?\s*[:\-]?\s*(?:s[\-\s]?2|magister)|"
            r"magister\s+(?:hukum|manajemen|pendidikan|sains|teknik|kesehatan|ilmu|ekonomi|komunikasi|kenotariatan|administrasi|akuntansi|komputer|psikologi|agama|humaniora|pertanian)|"
            r"master(?:'s)?\s+(?:of|degree)|graduate\s+program)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "Profesi",
        re.compile(
            r"\b(?:program\s+(?:studi\s+)?profesi|pendidikan\s+profesi|program\s+spesialis|"
            r"(?:jenjang|program|pendidikan)(?:\s+pendidikan)?\s*[:\-]?\s*profesi|"
            r"profesi\s+(?:ners|dokter|apoteker|bidan|akuntan|guru|insinyur|psikolog|dokter\s+gigi|dokter\s+hewan))\b",
            re.IGNORECASE,
        ),
    ),
    (
        "D-IV",
        re.compile(
            r"(?<!/\s)(?<!\d/)\b(?:diploma[\s\-]*(?:iv|4|empat)|d-?iv|sarjana\s+terapan|"
            r"(?:jenjang|strata|program|pendidikan|tingkat)(?:\s+pendidikan)?\s*[:\-]?\s*(?:d[\-\s]*(?:iv|4)|diploma\s*(?:iv|4)|sarjana\s+terapan))\b(?!\s*/)",
            re.IGNORECASE,
        ),
    ),
    (
        "D-III",
        re.compile(
            r"(?<!/\s)(?<!\d/)\b(?:diploma[\s\-]*(?:iii|3|tiga)|d-?iii|ahli\s+madya|"
            r"(?:jenjang|strata|program|pendidikan|tingkat)(?:\s+pendidikan)?\s*[:\-]?\s*(?:d[\-\s]*(?:iii|3)|diploma\s*(?:iii|3)|ahli\s+madya))\b(?!\s*/)",
            re.IGNORECASE,
        ),
    ),
    (
        "D-II",
        re.compile(
            r"(?<!/\s)(?<!\d/)\b(?:diploma[\s\-]*(?:ii|2|dua)|d-ii|dii|ahli\s+muda|"
            r"(?:jenjang|strata|program|pendidikan|tingkat)(?:\s+pendidikan)?\s*[:\-]?\s*(?:d[\-\s]*(?:ii|2)|diploma\s*(?:ii|2)|ahli\s+muda))\b(?!\s*/)",
            re.IGNORECASE,
        ),
    ),
    (
        "D-I",
        re.compile(
            r"(?<!/\s)(?<!\d/)\b(?:diploma[\s\-]*(?:i|1|satu)|ahli\s+pratama|"
            r"(?:jenjang|strata|program|pendidikan|tingkat)(?:\s+pendidikan)?\s*[:\-]?\s*(?:d[\-\s]*(?:i|1)|diploma\s*(?:i|1)|ahli\s+pratama))\b(?!\s*/)",
            re.IGNORECASE,
        ),
    ),
    (
        "S-1",
        re.compile(
            r"\b(?:program\s+(?:studi\s+)?sarjana|strata[\s\-]*(?:1|satu|i)|"
            r"(?:jenjang|strata|program|pendidikan|tingkat)(?:\s+pendidikan)?\s*[:\-]?\s*(?:s[\-\s]?1|sarjana)|"
            r"gelar(?:\s+akademik)?\s*[:\-]?\s*sarjana|"
            r"sarjana\s+(?:hukum|ekonomi|pendidikan|teknik|komputer|sains|sosial|ilmu|kesehatan|pertanian|kedokteran|farmasi|psikologi|sastra|humaniora|seni|agama|islam|manajemen|akuntansi|administrasi|komunikasi|keperawatan|kebidanan|gizi|arsitektur|perikanan|kehutanan|peternakan|teologi|filsafat|statistik|matematika|biologi|fisika|kimia)|"
            r"bachelor(?:'s)?\s+(?:of|degree)|undergraduate\s+program)\b",
            re.IGNORECASE,
        ),
    ),
)
# Short alphanumeric codes (S-1/S1, D-4/D4, D-3/D3, S.Tr., A.Md.) require PT context to avoid SLTA
# semester table columns ("S1 S2 S3 S4 S5 S6"), serial numbers ("420 / S1 / 2023"), or Kepala Sekolah titles.
_PT_NON_SLTA_DEGREE_SHORT_SPECS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("S-3", re.compile(r"(?<!/\s)(?<!/)\bs-?3\b(?!\s*/)", re.IGNORECASE)),
    ("S-2", re.compile(r"(?<!/\s)(?<!/)\bs-?2\b(?!\s*/)", re.IGNORECASE)),
    ("D-IV", re.compile(r"(?<!/\s)(?<!/)\bd-?4\b(?!\s*/)|\bs\.\s*tr\.(?:\s*[a-z]{1,6}\.?)?", re.IGNORECASE)),
    ("D-III", re.compile(r"(?<!/\s)(?<!/)\bd-?3\b(?!\s*/)|\ba\.\s*md\.(?:\s*[a-z]{1,6}\.?)?", re.IGNORECASE)),
    ("D-II", re.compile(r"(?<!/\s)(?<!/)\bd-?2\b(?!\s*/)", re.IGNORECASE)),
    ("D-I", re.compile(r"(?<!/\s)(?<!/)\bd-i\b(?!\s*/)", re.IGNORECASE)),
    ("S-1", re.compile(r"(?<!/\s)(?<!/)\bs-?1\b(?!\s*/)", re.IGNORECASE)),
)
_PT_INSTITUTION_RE = re.compile(
    r"\b(?:universitas|institut\s+(?:teknologi|pertanian|agama|seni|ilmu|kesehatan|bisnis|keguruan|pendidikan|pemerintahan|keuangan|informatika|sains|manajemen|komunikasi|maritim|perbankan)|"
    r"politeknik|sekolah\s+tinggi|akademi\s+(?:keperawatan|kebidanan|farmasi|kesehatan|analis|teknik|manajemen|akuntansi|sekretari|pariwisata|maritim|pelayaran|komunikasi|komputer|bahasa|militer|kepolisian|ilmu|gizi|fisioterapi|perekam|refraksi|metrologi|statistika|komunitas)|"
    r"perguruan\s+tinggi|university\s+of|[a-z]{3,}\s+university)\b|"
    r"\b(?:uin|iain|stain|stie|stih|stikes|stmik|stisip|stia|stkip|stikom|stai|ikip|upn)\s+[a-z]{3,}",
    re.IGNORECASE,
)
_PT_TRANSCRIPT_STRONG_SIGNALS: tuple[re.Pattern[str], ...] = (
    re.compile(r"\b(?:[il1]ndeks\s+prestas[il1]\s+k(?:um|urn)ul[a4]t[il1ft]{1,2}f?|[il1]\.?p\.?\s+k(?:um|urn)ul[a4]t[il1ft]{1,2}f?|ipk)\b", re.IGNORECASE),
    re.compile(r"\b(?:nomor\s+induk\s+mahasiswa|nama\s+mahasiswa|mahasiswa)\b|\b(?:nim|npm|nrp|stambuk)\s*[:;=]", re.IGNORECASE),
    re.compile(r"\bfakultas\s+[a-z]{3,}|\bfaculty\s+of\b", re.IGNORECASE),
    re.compile(r"\b(?:(?:wakil|pembantu)\s+)?(?:rektor|dekan)\b|\bdirektur\s+politeknik\b|\bketua\s+(?:sekolah\s+tinggi|stie|stih|stikes|stmik|stkip|stai)\b", re.IGNORECASE),
    re.compile(r"\bmata\s*kuliah\b|\b(?:jumlah|total|beban)\s+sks\b|\bsks\b[^\n]{0,30}\b(?:nilai|bobot|mutu|angka|huruf)\b", re.IGNORECASE),
    re.compile(r"\b(?:judul\s+(?:skripsi|tesis|disertasi|tugas\s+akhir)|tanggal\s+yudisium|yudisium|predikat\s+kelulusan|cum\s*laude|dengan\s+pujian)\b", re.IGNORECASE),
    re.compile(r"\btranskrip\s+akademik\b", re.IGNORECASE),
    re.compile(r"\bprogram\s+studi(?!\s+keahlian)\b", re.IGNORECASE),
    re.compile(r"\bban[\s\-]*pt\b|\bpddikti\b", re.IGNORECASE),
)
_STRONG_SLTA_LEVEL_RE = re.compile(
    r"sek[o0]l[a4]h\s+meneng[a4]h\s+(?:[a4]t[a4]s|kejur[uv][a4]n|umum)\b|"
    r"m[a4]dr[a4]s[a4]h\s+[a4]l[il1]y?[a4]h\b|"
    r"\bsma\s*n\b|\bsman\s*\d+|\bsma\s*it\b|\bsmait\b|"
    r"\bsma\s+(?:negeri|swasta|islam|muhammadiyah|kristen|katolik|buddha|hindu|plus|terpadu|it\b|ma['’]?arif|al[\s\-]|darul|nurul|pgri|labschool|model|unggulan|terbuka|\d+)\b|"
    r"\bsmk\s*n\b|\bsmkn\s*\d+|\bsmk\s*it\b|\bsmkit\b|"
    r"\bsmk\s+(?:negeri|swasta|islam|muhammadiyah|kristen|katolik|plus|terpadu|it\b|ma['’]?arif|al[\s\-]|darul|nurul|pgri|kesehatan|farmasi|pelayaran|penerbangan|pertanian|pariwisata|teknologi|industri|bisnis|bina|tunas|karya|telekomunikasi|\d+)\b|"
    r"\bman\s+\d+|\bman\s+(?:insan|model|ic\b)|"
    r"(?:^|\b(?:kepala|ijazah|skhun|shun|skhu|daftar\s+nilai|transkrip(?:\s+nilai)?)\s+)m\.?a\.?\s+(?:negeri|swasta|al[\s\-]|darul|nurul|islam|muhammadiyah|ma['’]?arif|terpadu|plus|\d+)\b|"
    r"\bslta\b|\bsmu\b|\bsmun\b|\bstm\b|\bsmea\b|\bspma\b|\bsmak\b|\bsmtk\b|\bsmakat\b|\bsma\s*/\s*(?:ma|smk)\b|"
    r"\bpaket\s+c\b|"
    r"(?:tingkat|jenjang|madrasah|diniyah|marhalah|mu['’]?adalah)\s+ulya\b|"
    r"kepala\s+(?:sma|smk|ma|smu|stm|smea|smak|smtk)\b|"
    r"\b(?:program|kompetensi|bidang|konsentrasi)\s+keahlian\b|"
    r"\bpeminatan\s+(?:mipa|ips|bahasa|keagamaan|matematika|ilmu\s+pengetahuan)\b|"
    r"\b(?:ijazah|skhun|shun|skhu|daftar\s+nilai|transkrip\s+nilai)\s+(?:sma|smk|ma|slta|smu|paket\s+c)\b",
    re.IGNORECASE | re.MULTILINE,
)
_NON_SLTA_LEVEL_SPECS: tuple[tuple[str, re.Pattern[str]], ...] = (
    (
        "SMP",
        re.compile(
            r"sek[o0]l[a4]h\s+meneng[a4]h\s+pert[a4]m[a4]\b|"
            r"\bsltpn?\b|\bsmp\s*n\b|\bsmpn\s*\d*|\bsmp\s*it\b|\bsmpit\b|"
            r"\bsmp\s+(?:negeri|swasta|islam|muhammadiyah|kristen|katolik|buddha|hindu|plus|terpadu|ma['’]?arif|al[\s\-]|darul|nurul|bina|tunas|karya|pgri|labschool|model|unggulan|satu\s+atap|satap|terbuka|\d+)\b|"
            r"(?:kepala|ijazah|skhun|shun|skhu|daftar\s+nilai|transkrip(?:\s+nilai)?)\s+smp\b|"
            r"^[ \t]*smp[ \t]+[a-z]{3,}|^[ \t]*smp[ \t]*$",
            re.IGNORECASE | re.MULTILINE,
        ),
    ),
    (
        "MTs",
        re.compile(
            r"m[a4]dr[a4]s[a4]h\s+ts[a4]n[a4]w[il1]y[a4]h\b|"
            r"\bmtsn\b|\bm\.?ts\.?n\b|"
            r"\bm\.?ts\.?\s+(?:negeri|swasta|islam|muhammadiyah|plus|terpadu|ma['’]?arif|al[\s\-]|darul|nurul|bina|tunas|karya|satu\s+atap|terbuka|\d+)\b|"
            r"(?:kepala|ijazah|skhun|shun|skhu|daftar\s+nilai|transkrip(?:\s+nilai)?)\s+m\.?ts\.?\b|"
            r"^[ \t]*m\.?ts\.?[ \t]+[a-z]{3,}|^[ \t]*m\.?ts\.?[ \t]*$",
            re.IGNORECASE | re.MULTILINE,
        ),
    ),
    (
        "Paket B / Setara SMP",
        re.compile(
            r"(?:program|kejar|kesetaraan|pendidikan\s+kesetaraan|ijazah|skhun|shun|skhu|daftar\s+nilai|transkrip(?:\s+nilai)?|ujian\s+nasional|ujian\s+kesetaraan)\s+paket\s+b\b|"
            r"^[ \t]*(?:program[ \t]+)?paket[ \t]+b\b|"
            r"\bsetara\s+(?:smp|sltp|mts)\b|"
            r"(?:tingkat|jenjang|madrasah|diniyah|marhalah|mu['’]?adalah)\s+wusth[ao]\b",
            re.IGNORECASE | re.MULTILINE,
        ),
    ),
    (
        "SD",
        re.compile(
            r"sek[o0]l[a4]h\s+d[a4]s[a4]r\b|"
            r"\bsdn\b|\bsd\s*inpres\b|\bsdi\s+(?:al[\s\-]|darul|nurul|\d+)|\bsd\s*it\b|\bsdit\b|"
            r"\bsd\s+(?:negeri|swasta|islam|muhammadiyah|kristen|katolik|buddha|hindu|plus|terpadu|ma['’]?arif|al[\s\-]|darul|nurul|bina|tunas|karya|labschool|model|unggulan|percontohan|\d+)\b|"
            r"(?:kepala|ijazah|skhun|shun|skhu|daftar\s+nilai|transkrip(?:\s+nilai)?)\s+sd\b",
            re.IGNORECASE | re.MULTILINE,
        ),
    ),
    (
        "MI",
        re.compile(
            r"m[a4]dr[a4]s[a4]h\s+[il1]bt[il1]d[a4][il1]y[a4]h\b|"
            r"\bmi\s+(?:negeri|swasta|islam|muhammadiyah|plus|terpadu|ma['’]?arif|al[\s\-]|darul|nurul|\d+)\b|"
            r"(?:kepala|ijazah|skhun|shun|skhu|daftar\s+nilai|transkrip(?:\s+nilai)?)\s+(?:mi|min)\b",
            re.IGNORECASE | re.MULTILINE,
        ),
    ),
    (
        "Paket A / Setara SD",
        re.compile(
            r"(?:program|kejar|kesetaraan|pendidikan\s+kesetaraan|ijazah|skhun|shun|skhu|daftar\s+nilai|transkrip(?:\s+nilai)?|ujian\s+nasional|ujian\s+kesetaraan)\s+paket\s+a\b|"
            r"^[ \t]*(?:program[ \t]+)?paket[ \t]+a\b|"
            r"\bsetara\s+(?:sd|mi)\b|"
            r"(?:tingkat|jenjang|madrasah|diniyah|marhalah|mu['’]?adalah)\s+ula\b",
            re.IGNORECASE | re.MULTILINE,
        ),
    ),
)
_SKHUN_TITLE_RE = re.compile(
    r"\b("
    r"skhun|shun|skhuan|shuan|"
    r"surat\s+keterangan\s+has[il1]l\s+uj[il1]an\s+(?:akhir\s+)?nas[il1]onal|"
    r"sert[il1]f[il1]kat\s+has[il1]l\s+uj[il1]an\s+(?:akhir\s+)?nas[il1]onal"
    r")\b",
    re.IGNORECASE,
)
_SKHU_TITLE_RE = re.compile(
    r"\b("
    r"skhu|shku|skhus|shus|skhum|shum|skhua|skhuambn|skhusm|skhb|shb|"
    r"surat\s+keterangan\s+has[il1]l\s+uj[il1]an(?:\s+(?:sekolah|madrasah|kesetaraan|akhir|nas[il1]onal))?|"
    r"sert[il1]f[il1]kat\s+has[il1]l\s+uj[il1]an(?:\s+(?:sekolah|madrasah|kesetaraan|akhir|nas[il1]onal))?"
    r")\b",
    re.IGNORECASE,
)
_SLTA_SK_HEADER_RE = re.compile(
    r"^\s*(?:"
    r"surat\s+keterangan\b|"
    r"s\.?k\.?(?:\s+(?:has[il1]l|n[il1]l[a4][il1]|lulus|kelulusan|uj[il1]an|[il1]j[a4]z[a4]h|penggant[il1]|pend[il1]d[il1]kan|sekolah|akh[il1]r)\b|\s*$)|"
    r"sk(?:hb|n|tb|pi)\b"
    r")",
    re.IGNORECASE,
)
_LOST_DOC_POLICE_RE = re.compile(
    r"(?:surat\s+(?:tanda\s+penerimaan\s+laporan|keterangan)\s+kehilangan|laporan\s+kehilangan|"
    r"kepolisian\s+negara|\bpolres\b|\bpolsek\b|\bpolresta\b|\bpolda\b)",
    re.IGNORECASE,
)
_LOST_DOC_REPLACEMENT_RE = re.compile(
    r"(?:surat\s+keterangan\s+pengganti\s+(?:ijazah|sttb|skhun|skhu|shku|transkrip|daftar\s+nilai)|"
    r"pengganti\s+(?:ijazah|transkrip)(?:\s+yang\s+(?:hilang|rusak))?)",
    re.IGNORECASE,
)
_SLTA_SLN_FOREIGN_RE = re.compile(
    r"high\s+school\s+diploma|\bigcse\b|\ba[\s\-]?level\b|international\s+baccalaureate|sekolah\s+luar\s+negeri",
    re.IGNORECASE,
)
_LEGALISIR_RE = re.compile(
    r"\blegalis[ia](?:r|si)\b|fotokop[iy]|fotocop[iy]|sesuai\s+(?:dengan\s+)?aslinya|salinan\s+sesuai",
    re.IGNORECASE,
)
_TRANSKRIP_TITLE_SLTA_RE = re.compile(
    r"(?:"
    r"\b(tr[a4][s5]?[nm][s5]?k?r?[il1][pb](?:t|s[il1])?\s+(?:[nmh][il1]l[a4][il1]?|[a4]k[a4]dem[il1][ks]|kelulusan|r[a4]p[o0][rt]+|semester|has[il1]l\s+(?:belajar|stud[il1]))|d[a4]f?t[a4]r\s+[nmh][il1]l[a4][il1]?)\b|"
    r"^\s*(?:lembar\s+)?(tr[a4][s5]?[nm][s5]?k?r?[il1][pb](?:t|s[il1])?)(?:\s*\([^)\n]{1,35}\))?\s*$"
    r")",
    re.IGNORECASE,
)
_TRANSKRIP_TITLE_PT_RE = re.compile(
    r"\b(tr[a4][nm][s5]?k?r?[il1][pb](?:t|s[il1])?\s+(?:[nmh][il1]l[a4][il1]?|[a4]k[a4]dem[il1][ks]|hasil\s+studi)|d[a4]f?t[a4]r\s+(?:[nmh][il1]l[a4][il1]?|prestasi\s+akademik)|(?:official\s+)?academic\s+transcript|official\s+transcript)\b",
    re.IGNORECASE,
)
_TITLE_OCR_NORM = str.maketrans({"4": "A", "1": "I", "5": "S", "0": "O", "8": "B"})
_TITLE_PROSE_EXCLUDE_RE = re.compile(
    r"^\s*\d+[.)]\s+|melampirkan|lampirkan|bersama\s+ini|dengan\s+ini\s+saya|fotokop[iy]|scan\s+berwarna",
    re.IGNORECASE,
)


class _OcrWorkerPool:
    """Thread-safe pool of exclusive RapidOCR instances (OpenVINO primary, ONNXRuntime fallback)."""

    def __init__(self, tier: str, size: int, threads_per_worker: int) -> None:
        self.tier = tier
        self.size = size
        self.threads_per_worker = threads_per_worker
        self._queue: queue.Queue[Any] = queue.Queue()
        self._init_lock = threading.Lock()
        self._initialized = False
        self.backend_name = "uninitialized"

    def _build_engine(self) -> Any:
        from rapidocr import EngineType, LangDet, LangRec, ModelType, OCRVersion, RapidOCR
        from rapidocr.utils.log import logger as rapidocr_logger

        rapidocr_logger.setLevel(logging.WARNING)

        # Prefer OpenVINO on Intel CPUs (6-15x faster than vanilla ONNXRuntime), fallback cleanly
        engine_type = EngineType.OPENVINO
        try:
            import openvino  # noqa: F401
        except Exception:
            engine_type = EngineType.ONNXRUNTIME

        ov_or_ort_cfg: dict[str, Any]
        if engine_type == EngineType.OPENVINO:
            ov_or_ort_cfg = {
                "EngineConfig.openvino.inference_num_threads": self.threads_per_worker,
                "EngineConfig.openvino.performance_hint": "LATENCY",
                "EngineConfig.openvino.num_streams": 1,
                "EngineConfig.openvino.enable_cpu_pinning": False,
            }
            self.backend_name = "openvino"
        else:
            ov_or_ort_cfg = {
                "EngineConfig.onnxruntime.intra_op_num_threads": self.threads_per_worker,
                "EngineConfig.onnxruntime.inter_op_num_threads": 1,
            }
            self.backend_name = "onnxruntime"

        if self.tier == "fast":
            params: dict[str, Any] = {
                "Global.log_level": "warning",
                "Global.use_cls": False,
                "Global.max_side_len": 1400,
                "Det.engine_type": engine_type,
                "Det.limit_type": "max",
                "Det.limit_side_len": 960,
                "Rec.engine_type": engine_type,
                "Rec.rec_batch_num": 16,
                **ov_or_ort_cfg,
            }
            if FAST_DET_MODEL.exists() and FAST_REC_MODEL.exists():
                params["Det.model_path"] = str(FAST_DET_MODEL)
                params["Rec.model_path"] = str(FAST_REC_MODEL)
            else:
                params["Det.lang_type"] = "id"
                params["Det.ocr_version"] = OCRVersion.PPOCRV6
                params["Det.model_type"] = ModelType.TINY
                params["Rec.lang_type"] = "id"
                params["Rec.ocr_version"] = OCRVersion.PPOCRV6
                params["Rec.model_type"] = ModelType.TINY
            return RapidOCR(params=params)

        # Tier 2: High-precision PP-OCRv5 Latin (page-level 0/90/180/270° rotation recovery in _run_ocr_with_entries).
        # Per-line Cls (ch_ppocr_mobile_v2.0_cls) MUST stay disabled because it falsely flips upright sans-serif
        # Indonesian lines 180°, causing Rec to output low-score garbage and silently drop lines!
        params = {
            "Global.log_level": "warning",
            "Global.use_cls": False,
            "Global.max_side_len": 1600,
            "Det.engine_type": engine_type,
            "Det.limit_type": "max",
            "Det.limit_side_len": 960,
            "Rec.engine_type": engine_type,
            "Rec.rec_batch_num": 16,
            **ov_or_ort_cfg,
        }
        if PREC_DET_MODEL.exists() and PREC_REC_MODEL.exists():
            params["Det.model_path"] = str(PREC_DET_MODEL)
            params["Rec.model_path"] = str(PREC_REC_MODEL)
        else:
            params["Det.lang_type"] = LangDet.CH
            params["Det.ocr_version"] = OCRVersion.PPOCRV5
            params["Det.model_type"] = ModelType.MOBILE
            params["Rec.lang_type"] = LangRec.LATIN
            params["Rec.ocr_version"] = OCRVersion.PPOCRV5
            params["Rec.model_type"] = ModelType.MOBILE
        return RapidOCR(params=params)

    def ensure_initialized(self) -> None:
        if self._initialized:
            return
        with self._init_lock:
            if self._initialized:
                return
            dummy = np.full((64, 240, 3), 255, dtype=np.uint8)
            cv2.putText(dummy, "NIK 1234", (10, 44), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (20, 20, 20), 2)
            for _ in range(self.size):
                eng = self._build_engine()
                try:
                    eng(dummy)
                except Exception:
                    pass
                self._queue.put(eng)
            self._initialized = True

    @property
    def ready(self) -> bool:
        return self._initialized

    def run(self, bgr: np.ndarray) -> tuple[list[Any], float]:
        self.ensure_initialized()
        eng = self._queue.get()
        try:
            out = eng(bgr)
        finally:
            self._queue.put(eng)
        return _rapidocr_output_to_entries(out)


_FAST_POOL = _OcrWorkerPool(tier="fast", size=_FAST_WORKERS, threads_per_worker=_FAST_THREADS)
_PREC_POOL = _OcrWorkerPool(tier="precision", size=_PREC_WORKERS, threads_per_worker=_PREC_THREADS)


def warmup_ocr_engines() -> dict[str, Any]:
    """Pre-initialize & warm both OCR pools in parallel at server startup for zero cold-start latency."""
    t0 = time.perf_counter()
    f_fast = _FAST_EXECUTOR.submit(_FAST_POOL.ensure_initialized)
    f_prec = _PREC_EXECUTOR.submit(_PREC_POOL.ensure_initialized)
    f_fast.result()
    f_prec.result()
    return {
        "warmed": True,
        "backend": _FAST_POOL.backend_name,
        "fast_workers": _FAST_WORKERS,
        "precision_workers": _PREC_WORKERS,
        "warmup_ms": round((time.perf_counter() - t0) * 1000, 1),
    }


def get_engine_status() -> dict[str, Any]:
    return {
        "engine": f"{_FAST_POOL.backend_name}-dual-tier" if _FAST_POOL.ready else "pending",
        "warmed": _FAST_POOL.ready and _PREC_POOL.ready,
        "fast_workers": _FAST_WORKERS,
        "precision_workers": _PREC_WORKERS,
        "cache_entries": len(_DOC_CACHE),
    }


def _rapidocr_output_to_entries(out: Any) -> tuple[list[Any], float]:
    """Convert RapidOCR v3 output object into [(box, text, score), ...] and mean confidence."""
    if out is None:
        return [], 0.0
    boxes = getattr(out, "boxes", None)
    txts = getattr(out, "txts", None)
    scores = getattr(out, "scores", None)
    if boxes is None or txts is None or len(txts) == 0:
        return [], 0.0
    if scores is None:
        scores = [1.0] * len(txts)
    entries: list[Any] = []
    score_sum = 0.0
    for box, txt, sc in zip(boxes, txts, scores):
        fsc = float(sc)
        score_sum += fsc
        entries.append((box.tolist() if hasattr(box, "tolist") else box, str(txt), fsc))
    mean_score = score_sum / len(entries) if entries else 0.0
    return entries, mean_score


def detect_qr_codes_fast(bgr: np.ndarray, lower_only: bool = False) -> list[str]:
    """Fast QR code detection on downscaled ROI (10-15x faster than full-res multi-pass)."""
    h, w = bgr.shape[:2]
    if h == 0 or w == 0:
        return []
    roi = bgr[int(h * 0.35) :, :] if lower_only else bgr
    rh, rw = roi.shape[:2]
    if rw > 960:
        scale = 960.0 / rw
        roi = cv2.resize(roi, (960, max(1, int(rh * scale))), interpolation=cv2.INTER_AREA)

    qr_data: list[str] = []
    with _QR_LOCK:
        try:
            single, _, _ = _QR_DETECTOR.detectAndDecode(roi)
            if single:
                qr_data = [single]
        except Exception:
            pass
        if not qr_data:
            try:
                ok, decoded, _, _ = _QR_DETECTOR.detectAndDecodeMulti(roi)
                if ok and decoded:
                    qr_data = [d for d in decoded if d]
            except Exception:
                pass
    return qr_data[:5]


def _has_stamp_core_window_bbox(
    ink_mask: np.ndarray,
    sh: int,
    sw: int,
    min_stroke_fill: float,
) -> tuple[bool, tuple[int, int, int, int] | None]:
    """Locate a stamp-sized textured stroke cluster inside an oversized merged component
    (e.g. a stamp overlapping a wide blue-pen signature and handwritten name/NIP),
    while excluding solid color blocks via morphological opening.
    """
    rh, rw = ink_mask.shape[:2]
    k_solid = max(5, int(round(sw * 0.025)) | 1)
    solid_core = cv2.morphologyEx(
        ink_mask,
        cv2.MORPH_OPEN,
        cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k_solid, k_solid)),
    )
    solid_excl = cv2.dilate(
        solid_core,
        cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k_solid, k_solid)),
    )
    stroke_mask = ink_mask & (1 - solid_excl)
    page_area = float(sw * sh)
    if int(stroke_mask.sum()) < max(25, int(page_area * 0.0005)):
        return False, None

    stroke_f = stroke_mask.astype(np.float32)
    for win_frac in (0.13, 0.20):
        win = min(max(16, int(round(sw * win_frac))), rh, rw)
        if win < 14:
            continue
        density = cv2.boxFilter(
            stroke_f, -1, (win, win), normalize=True, borderType=cv2.BORDER_CONSTANT
        )
        work = density.copy()
        for _ in range(3):
            _, max_val, _, max_loc = cv2.minMaxLoc(work)
            if max_val < min_stroke_fill:
                break
            px_x, px_y = max_loc
            wy0 = max(0, px_y - win // 2)
            wx0 = max(0, px_x - win // 2)
            wy1 = min(rh, wy0 + win)
            wx1 = min(rw, wx0 + win)
            sub = stroke_mask[wy0:wy1, wx0:wx1]
            sh_w, sw_w = sub.shape
            ink_px = int(sub.sum())
            fill = ink_px / max(1, sh_w * sw_w)
            raw_fill = float(ink_mask[wy0:wy1, wx0:wx1].mean())
            if min_stroke_fill <= fill <= 0.65 and raw_fill <= 0.72 and (ink_px / page_area) >= 0.00055:
                ys, xs = np.where(sub > 0)
                if ys.size:
                    span_h = (int(ys.max()) - int(ys.min()) + 1) / max(1, sh)
                    span_w = (int(xs.max()) - int(xs.min()) + 1) / max(1, sw)
                    my, mx = sh_w // 2, sw_w // 2
                    if span_w >= 0.065 and span_h >= 0.045 and my > 0 and mx > 0:
                        q_counts = (
                            int(sub[:my, :mx].sum()),
                            int(sub[:my, mx:].sum()),
                            int(sub[my:, :mx].sum()),
                            int(sub[my:, mx:].sum()),
                        )
                        min_q = max(4, int(ink_px * 0.08))
                        if sum(1 for qc in q_counts if qc >= min_q) >= 3:
                            return True, (
                                int(wx0 + xs.min()),
                                int(wy0 + ys.min()),
                                int(wx0 + xs.max() + 1),
                                int(wy0 + ys.max() + 1),
                            )
            work[
                max(0, px_y - win) : min(rh, px_y + win),
                max(0, px_x - win) : min(rw, px_x + win),
            ] = 0.0
    return False, None


def _has_stamp_core_window(
    ink_mask: np.ndarray,
    sh: int,
    sw: int,
    min_stroke_fill: float,
) -> bool:
    return _has_stamp_core_window_bbox(ink_mask, sh, sw, min_stroke_fill)[0]


def _has_stamp_in_mask_bbox(
    ink_mask: np.ndarray,
    sh: int,
    sw: int,
    is_blue_inclusive: bool,
) -> tuple[bool, tuple[int, int, int, int] | None]:
    page_area = float(sw * sh)
    if int(ink_mask.sum()) < max(25, int(page_area * 0.00045)):
        return False, None

    rh, rw = ink_mask.shape[:2]
    k = max(3, int(round(sw * 0.014)) | 1)
    clustered = cv2.morphologyEx(
        ink_mask,
        cv2.MORPH_CLOSE,
        cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k)),
    )
    num, _, stats, _ = cv2.connectedComponentsWithStats(clustered, connectivity=8)
    has_oversized = False
    best_box: tuple[int, int, int, int] | None = None
    best_ink_px = -1
    for i in range(1, num):
        cx, cy, bw, bh, _ = stats[i]
        w_frac = bw / sw
        h_frac = bh / sh
        if w_frac > 0.38 or h_frac > 0.32:
            has_oversized = True
        if not (0.05 <= w_frac <= 0.48 and 0.04 <= h_frac <= 0.38):
            continue
        aspect = bw / max(1, bh)
        if not (0.42 <= aspect <= 3.0):
            continue
        sub = ink_mask[cy : cy + bh, cx : cx + bw]
        ink_px = int(sub.sum())
        if (ink_px / page_area) < 0.00048:
            continue
        ink_fill = ink_px / max(1, bw * bh)
        if not (0.055 <= ink_fill <= 0.72):
            continue
        touches_edge = cx <= 1 or cy <= 1 or (cx + bw) >= (rw - 2) or (cy + bh) >= (rh - 2)
        if touches_edge and ink_fill > 0.38:
            continue
        # Reject sparse wide blue handwriting-only clusters when checking blue-inclusive mask
        if is_blue_inclusive and w_frac > 0.26 and ink_fill < 0.12:
            has_oversized = True
            continue
        my, mx = bh // 2, bw // 2
        if my > 0 and mx > 0:
            q_counts = (
                int(sub[:my, :mx].sum()),
                int(sub[:my, mx:].sum()),
                int(sub[my:, :mx].sum()),
                int(sub[my:, mx:].sum()),
            )
            min_q = max(3, int(ink_px * 0.03))
            if sum(1 for qc in q_counts if qc >= min_q) < 3:
                has_oversized = True
                continue
        if ink_px > best_ink_px:
            best_ink_px = ink_px
            best_box = (int(cx), int(cy), int(cx + bw), int(cy + bh))

    if best_box is not None:
        return True, best_box

    if has_oversized:
        return _has_stamp_core_window_bbox(
            ink_mask, sh, sw, min_stroke_fill=(0.18 if is_blue_inclusive else 0.10)
        )
    return False, None


def _has_stamp_in_mask(
    ink_mask: np.ndarray,
    sh: int,
    sw: int,
    is_blue_inclusive: bool,
) -> bool:
    return _has_stamp_in_mask_bbox(ink_mask, sh, sw, is_blue_inclusive)[0]


def _has_rect_stamp_border(sub: np.ndarray) -> bool:
    """Detect a rectangular rubber-stamp border frame inside a cropped binary ink mask."""
    bh, bw = sub.shape[:2]
    if bh < 16 or bw < 20:
        return False
    band_y = max(2, int(round(bh * 0.16)))
    band_x = max(2, int(round(bw * 0.16)))
    top_cov = float(sub[:band_y, :].max(axis=0).mean())
    bot_cov = float(sub[bh - band_y :, :].max(axis=0).mean())
    left_cov = float(sub[:, :band_x].max(axis=1).mean())
    right_cov = float(sub[:, bw - band_x :].max(axis=1).mean())
    return min(top_cov, bot_cov) >= 0.72 and min(left_cov, right_cov) >= 0.65


def _verify_blue_mask_is_stamp(
    mask_all: np.ndarray,
    box: tuple[int, int, int, int] | None,
) -> bool:
    """Verify that a blue-inclusive ink cluster is an actual stamp (circular/oval ring or
    rectangular stamp frame), rejecting blue handwritten ballpoint signatures (TTD).
    """
    if box is None:
        return False
    bx0, by0, bx1, by1 = box
    rh, rw = mask_all.shape[:2]
    pad = max(10, int(round(max(bx1 - bx0, by1 - by0) * 0.18)))
    px0, py0 = max(0, bx0 - pad), max(0, by0 - pad)
    px1, py1 = min(rw, bx1 + pad), min(rh, by1 + pad)
    sub = mask_all[py0:py1, px0:px1]
    if sub.size == 0:
        return False

    # 1. Rectangular stamp frame check directly on the tight candidate crop
    if _has_rect_stamp_border(mask_all[by0:by1, bx0:bx1]):
        return True

    # 2. Circular / oval ring check with radially-aligned edge normals
    sh_c, sw_c = sub.shape[:2]
    if sh_c < 24 or sw_c < 24:
        return False
    # Build a synthetic grayscale image where blue ink = dark (0) and background = white (255)
    # so the existing ring+normal verifier evaluates ONLY the blue ink strokes.
    blurred = cv2.GaussianBlur((sub * 255).astype(np.uint8), (5, 5), 1.2)
    gx = cv2.Sobel(blurred, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(blurred, cv2.CV_32F, 0, 1, ksize=3)

    min_r = max(12, int(round(min(bx1 - bx0, by1 - by0) * 0.28)))
    max_r = max(min_r + 6, int(round(max(bx1 - bx0, by1 - by0) * 0.62)))
    circles = cv2.HoughCircles(
        blurred,
        cv2.HOUGH_GRADIENT,
        dp=1.2,
        minDist=max(12, int(round(min(sh_c, sw_c) * 0.25))),
        param1=75,
        param2=20,
        minRadius=min_r,
        maxRadius=max_r,
    )
    if circles is not None and circles.size > 0:
        for cx, cy, r in circles[0][:12]:
            if _verify_grayscale_stamp_ellipse(
                sub, gx, gy, float(cx), float(cy), float(r), float(r), 0.0,
                min_cov=0.72, min_grad_cov=0.68, min_in_fill=0.0,
            ):
                return True

    closed = cv2.morphologyEx(
        sub,
        cv2.MORPH_CLOSE,
        cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3)),
    )
    contours, _ = cv2.findContours(closed, cv2.RETR_LIST, cv2.CHAIN_APPROX_NONE)
    for cnt in contours:
        if len(cnt) < 24:
            continue
        _, _, bw, bh = cv2.boundingRect(cnt)
        if bw < 20 or bh < 16:
            continue
        aspect = bw / max(1.0, float(bh))
        if not (0.48 <= aspect <= 2.2):
            continue
        try:
            (ecx, ecy), (ew, eh), eang = cv2.fitEllipse(cnt)
        except cv2.error:
            continue
        rx, ry = ew * 0.5, eh * 0.5
        if min(rx, ry) < 10.0 or max(rx, ry) / max(1.0, min(rx, ry)) > 2.15:
            continue
        if _verify_grayscale_stamp_ellipse(
            sub, gx, gy, float(ecx), float(ecy), float(rx), float(ry), float(eang), min_cov=0.72, min_grad_cov=0.62
        ):
            return True
    return False


def detect_bottom_stamp_bbox_from_hsv(hsv: np.ndarray) -> tuple[bool, list[float] | None]:
    """Detect a colored official stamp (cap stempel) in the lower half of a page and return (found, bbox_norm).

    Uses a 2-pass hue-separated strategy:
    - Pass A checks purple/violet/magenta/red/green inks first so a purple/green/red stamp
      overlapping a blue-pen signature & handwritten Name/NIP never merges with the blue pen.
    - Pass B checks all stamp inks including blue stamps, requiring stamp geometry (circular/oval
      ring with radial normals or rectangular frame border) so blue handwritten signatures (TTD)
      are never mistaken for an official stamp (cap stempel).
    """
    sh, sw = hsv.shape[:2]
    if sh < 40 or sw < 40:
        return False, None
    if sw > 640:
        step = max(2, sw // 640)
        hsv = hsv[::step, ::step]
        sh, sw = hsv.shape[:2]

    y0, y1 = int(sh * 0.42), int(sh * 0.98)
    x0, x1 = int(sw * 0.02), int(sw * 0.98)
    roi = hsv[y0:y1, x0:x1]
    if roi.size == 0:
        return False, None

    h_ch, s_ch, v_ch = roi[:, :, 0], roi[:, :, 1], roi[:, :, 2]
    # Require minimum RGB-equivalent chroma (V*S/255) so dark black table text/borders
    # with faint scanner color cast (high S only because V is low) are not treated as stamp ink.
    chroma = (v_ch.astype(np.uint16) * s_ch.astype(np.uint16)) // 255
    val_ok = (v_ch >= 20) & (v_ch <= 238) & (chroma >= 22)

    def _to_norm(box: tuple[int, int, int, int] | None) -> list[float] | None:
        if not box or sw <= 0 or sh <= 0:
            return None
        bx0 = max(0.0, min(1.0, (x0 + box[0]) / float(sw)))
        by0 = max(0.0, min(1.0, (y0 + box[1]) / float(sh)))
        bx1 = max(0.0, min(1.0, (x0 + box[2]) / float(sw)))
        by1 = max(0.0, min(1.0, (y0 + box[3]) / float(sh)))
        if bx1 <= bx0 or by1 <= by0:
            return None
        return [round(bx0, 4), round(by0, 4), round(bx1, 4), round(by1, 4)]

    # Pass A: Non-blue classic stamp inks (purple/violet/magenta/red/green); excludes yellow/brown (11..39) & blue pen (90..121)
    non_blue_hue = (h_ch <= 10) | ((h_ch >= 40) & (h_ch <= 89)) | (h_ch >= 122)
    mask_non_blue = (non_blue_hue & (s_ch >= 32) & val_ok).astype(np.uint8)
    ok_a, box_a = _has_stamp_in_mask_bbox(mask_non_blue, sh, sw, is_blue_inclusive=False)
    if ok_a:
        return True, _to_norm(box_a)

    # Pass B: All stamp inks including blue stamps (90..121).
    # Require actual stamp geometry (circular/oval ring or rectangular border) so blue
    # handwritten ballpoint signatures (TTD) are NOT misclassified as cap stempel.
    all_hue = (h_ch <= 10) | (h_ch >= 40)
    mask_all = (all_hue & (s_ch >= 38) & (v_ch >= 20) & (v_ch <= 235) & (chroma >= 22)).astype(np.uint8)
    ok_b, box_b = _has_stamp_in_mask_bbox(mask_all, sh, sw, is_blue_inclusive=True)
    if ok_b and _verify_blue_mask_is_stamp(mask_all, box_b):
        return True, _to_norm(box_b)
    return False, None


def detect_bottom_stamp_from_hsv(hsv: np.ndarray) -> bool:
    """Detect a colored official stamp (cap stempel) in the lower half of a page (~1-4ms on downscaled HSV)."""
    return detect_bottom_stamp_bbox_from_hsv(hsv)[0]


_GRAY_RING_ANGLES = np.linspace(0.0, 2.0 * np.pi, 36, endpoint=False, dtype=np.float32)
_GRAY_RING_COS = np.cos(_GRAY_RING_ANGLES)
_GRAY_RING_SIN = np.sin(_GRAY_RING_ANGLES)


def _verify_grayscale_stamp_ellipse(
    mask: np.ndarray,
    gx: np.ndarray,
    gy: np.ndarray,
    cx: float,
    cy: float,
    rx: float,
    ry: float,
    angle_deg: float,
    min_cov: float,
    min_grad_cov: float = 0.58,
    min_in_fill: float = 0.015,
) -> bool:
    """Verify that an elliptical/circular candidate has consistent ink along its perimeter ring,
    radially-aligned edge normals (rejecting coincidental text+signature boxes), textured interior
    (not empty, not solid), and sparser exterior.
    """
    rh, rw = mask.shape[:2]
    if rx < 12 or ry < 10:
        return False
    rad = np.deg2rad(angle_deg)
    ca, sa = float(np.cos(rad)), float(np.sin(rad))

    # Outward unit normal at each of the 36 parametric angles on the rotated ellipse
    lnx = _GRAY_RING_COS / max(1.0, rx)
    lny = _GRAY_RING_SIN / max(1.0, ry)
    nlen = np.hypot(lnx, lny) + 1e-6
    lnx /= nlen
    lny /= nlen
    wnx = lnx * ca - lny * sa
    wny = lnx * sa + lny * ca

    def _sample_sectors(scales: tuple[float, ...], check_grad: bool = False) -> tuple[float, float, float]:
        hits = np.zeros(len(_GRAY_RING_ANGLES), dtype=bool)
        grad_hits = np.zeros(len(_GRAY_RING_ANGLES), dtype=bool)
        total_pts = 0
        ink_pts = 0
        for sc in scales:
            lx = (rx * sc) * _GRAY_RING_COS
            ly = (ry * sc) * _GRAY_RING_SIN
            xs = np.rint(cx + lx * ca - ly * sa).astype(np.int32)
            ys = np.rint(cy + lx * sa + ly * ca).astype(np.int32)
            valid = (xs >= 0) & (xs < rw) & (ys >= 0) & (ys < rh)
            if not np.any(valid):
                continue
            ys_v, xs_v = ys[valid], xs[valid]
            vals = mask[ys_v, xs_v] > 0
            hits[valid] |= vals
            total_pts += int(valid.sum())
            ink_pts += int(vals.sum())
            if check_grad:
                gxv = gx[ys_v, xs_v]
                gyv = gy[ys_v, xs_v]
                gmag = np.hypot(gxv, gyv)
                cos_align = np.abs(gxv * wnx[valid] + gyv * wny[valid]) / (gmag + 1e-6)
                grad_hits[valid] |= (gmag >= 28.0) & (cos_align >= 0.72)
        cov = float(hits.mean())
        fill = float(ink_pts) / max(1, total_pts)
        gcov = float(grad_hits.mean())
        return cov, fill, gcov

    ring_cov, ring_fill, grad_cov = _sample_sectors((0.93, 0.97, 1.00, 1.03, 1.07), check_grad=True)
    if ring_cov < min_cov or grad_cov < min_grad_cov or ring_fill > 0.85:
        return False

    ext_cov, ext_fill, _ = _sample_sectors((1.20, 1.28), check_grad=False)
    if ext_fill >= 0.36 or (ext_cov >= 0.72 and ext_fill >= ring_fill * 0.85):
        return False

    # Interior fill check inside 0.76 * (rx, ry) bounding ellipse
    ix0 = max(0, int(np.floor(cx - max(rx, ry) * 0.80)))
    ix1 = min(rw, int(np.ceil(cx + max(rx, ry) * 0.80)) + 1)
    iy0 = max(0, int(np.floor(cy - max(rx, ry) * 0.80)))
    iy1 = min(rh, int(np.ceil(cy + max(rx, ry) * 0.80)) + 1)
    if ix1 <= ix0 or iy1 <= iy0:
        return False
    yy, xx = np.ogrid[iy0:iy1, ix0:ix1]
    dx = xx - cx
    dy = yy - cy
    ux = (dx * ca + dy * sa) / max(1.0, rx * 0.76)
    uy = (-dx * sa + dy * ca) / max(1.0, ry * 0.76)
    inside = (ux * ux + uy * uy) <= 1.0
    in_area = int(inside.sum())
    if in_area < 20:
        return False
    in_fill = float(mask[iy0:iy1, ix0:ix1][inside].sum()) / in_area
    return min_in_fill <= in_fill <= 0.58


def _ring_ink_is_colored(
    roi_bgr_small: np.ndarray,
    clean_ink: np.ndarray,
    k_bg: int,
    cx: float,
    cy: float,
    rx: float,
    ry: float,
    angle_deg: float,
    min_colored_frac: float = 0.10,
    min_wb_sat: int = 16,
    min_raw_sat: int = 12,
) -> bool:
    """Verify that ink pixels along a detected circular/oval stamp ring are genuinely colored
    both relative to the local paper background (multiplicative transmittance white-balance)
    and in raw HSV.

    Separates faded blue/purple/red/green wet stamps on warm/yellowed scans from neutral
    black/gray photocopy stamps and pure-black-on-yellow-paper contrast artifacts.
    """
    rh, rw = clean_ink.shape[:2]
    rad = np.deg2rad(angle_deg)
    ca, sa = float(np.cos(rad)), float(np.sin(rad))
    pad = max(rx, ry) * 1.18
    x0 = max(0, int(np.floor(cx - pad)))
    x1 = min(rw, int(np.ceil(cx + pad)) + 1)
    y0 = max(0, int(np.floor(cy - pad)))
    y1 = min(rh, int(np.ceil(cy + pad)) + 1)
    if x1 <= x0 or y1 <= y0:
        return False

    yy, xx = np.ogrid[y0:y1, x0:x1]
    dx = xx - cx
    dy = yy - cy
    ux = (dx * ca + dy * sa) / max(1.0, rx)
    uy = (-dx * sa + dy * ca) / max(1.0, ry)
    edist = np.hypot(ux, uy)
    ring = (edist >= 0.85) & (edist <= 1.15) & (clean_ink[y0:y1, x0:x1] > 0)
    if int(ring.sum()) < 25:
        return False

    roi_f = roi_bgr_small.astype(np.float32)
    bg_bgr = cv2.boxFilter(roi_f, -1, (k_bg, k_bg), normalize=True)
    raw_ring = roi_bgr_small[y0:y1, x0:x1][ring]
    ring_bgr = roi_f[y0:y1, x0:x1][ring]
    ring_bg = np.maximum(bg_bgr[y0:y1, x0:x1][ring], 1.0)
    ratio = ring_bgr / ring_bg
    wb = np.clip(ratio * 255.0, 0, 255).astype(np.uint8).reshape(-1, 1, 3)
    wb_hsv = cv2.cvtColor(wb, cv2.COLOR_BGR2HSV).reshape(-1, 3)
    raw_hsv = cv2.cvtColor(raw_ring.reshape(-1, 1, 3), cv2.COLOR_BGR2HSV).reshape(-1, 3)
    # Classic stamp hues (exclude warm yellow/brown 13..39 so black ink on yellow paper stays rejected)
    wb_ok = ((wb_hsv[:, 0] <= 12) | (wb_hsv[:, 0] >= 40)) & (wb_hsv[:, 1] >= min_wb_sat)
    raw_ok = ((raw_hsv[:, 0] <= 12) | (raw_hsv[:, 0] >= 40)) & (raw_hsv[:, 1] >= min_raw_sat)
    colored_frac = float(np.mean(wb_ok & raw_ok))
    return colored_frac >= min_colored_frac


def _detect_bottom_stamp_geometry(
    gray: np.ndarray,
    bgr: np.ndarray | None = None,
    require_color_ring: bool = False,
) -> tuple[bool, list[float] | None]:
    """Detect a circular or oval official stamp in the lower half of a page (~1-3ms).

    When ``require_color_ring`` is True (used as a fallback on color scans where the HSV
    cluster detector missed a faded/low-saturation blue or purple stamp overlapping a signature),
    every geometric candidate must also pass ``_ring_ink_is_colored`` so neutral black/gray
    photocopy stamps are never mistaken for colored wet stamps.
    """
    if gray is None or gray.size == 0:
        return False, None
    gh, gw = gray.shape[:2]
    if gh < 60 or gw < 60:
        return False, None
    if gw > 440:
        scale = 440.0 / float(gw)
        new_size = (440, max(60, int(round(gh * scale))))
        small = cv2.resize(gray, new_size, interpolation=cv2.INTER_AREA)
        small_bgr = (
            cv2.resize(bgr, new_size, interpolation=cv2.INTER_AREA)
            if (require_color_ring and bgr is not None and bgr.shape[:2] == (gh, gw))
            else None
        )
    else:
        small = gray
        small_bgr = bgr if (require_color_ring and bgr is not None and bgr.shape[:2] == (gh, gw)) else None
    if require_color_ring and small_bgr is None:
        return False, None
    sh, sw = small.shape[:2]

    y0, y1 = int(sh * 0.45), int(sh * 0.98)
    x0, x1 = int(sw * 0.02), int(sw * 0.98)
    roi = small[y0:y1, x0:x1]
    if roi.size == 0:
        return False, None
    roi_bgr = small_bgr[y0:y1, x0:x1] if small_bgr is not None else None

    # O(1)-per-pixel boxFilter background subtraction catches dark AND faded photocopy stamps in <0.5ms
    k_bg = max(15, int(round(sw * 0.08)) | 1)
    bg = cv2.boxFilter(roi, -1, (k_bg, k_bg), normalize=True)
    diff = cv2.subtract(bg, roi)
    ink = ((diff >= 18) & (roi <= 228)).astype(np.uint8)
    if int(ink.sum()) < max(40, int(sw * sh * 0.0008)):
        return False, None

    # Remove long horizontal & vertical table borders so grade-table lines never interfere
    kh = max(13, int(round(sw * 0.09)))
    kv = max(13, int(round(sh * 0.06)))
    h_lines = cv2.morphologyEx(ink, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (kh, 1)))
    v_lines = cv2.morphologyEx(ink, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (1, kv)))
    line_mask = cv2.dilate(h_lines | v_lines, cv2.getStructuringElement(cv2.MORPH_RECT, (3, 3)))
    clean_ink = ink & (1 - line_mask)
    if int(clean_ink.sum()) < max(35, int(sw * sh * 0.0006)):
        return False, None

    # Compute smooth gradients of clean_ink once for radial-normal perimeter verification
    blurred = cv2.GaussianBlur((clean_ink * 255).astype(np.uint8), (5, 5), 1.2)
    gx = cv2.Sobel(blurred, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(blurred, cv2.CV_32F, 0, 1, ksize=3)

    def _bbox_norm(cx: float, cy: float, rx: float, ry: float, angle_deg: float) -> list[float]:
        rad = np.deg2rad(angle_deg)
        ca, sa = float(np.cos(rad)), float(np.sin(rad))
        hw = float(np.hypot(rx * ca, ry * sa))
        hh = float(np.hypot(rx * sa, ry * ca))
        bx0 = max(0.0, min(1.0, (x0 + cx - hw) / float(sw)))
        by0 = max(0.0, min(1.0, (y0 + cy - hh) / float(sh)))
        bx1 = max(0.0, min(1.0, (x0 + cx + hw) / float(sw)))
        by1 = max(0.0, min(1.0, (y0 + cy + hh) / float(sh)))
        return [round(bx0, 4), round(by0, 4), round(bx1, 4), round(by1, 4)]

    # Pass 1: Circular stamps via HoughCircles + 36-sector polar ring & radial-normal verification
    min_r = max(14, int(round(sw * 0.048)))
    max_r = max(min_r + 6, int(round(sw * 0.145)))
    circles = cv2.HoughCircles(
        blurred,
        cv2.HOUGH_GRADIENT,
        dp=1.2,
        minDist=max(16, int(round(sw * 0.06))),
        param1=80,
        param2=22,
        minRadius=min_r,
        maxRadius=max_r,
    )
    if circles is not None and circles.size > 0:
        for cx, cy, r in circles[0][:16]:
            if _verify_grayscale_stamp_ellipse(
                clean_ink, gx, gy, float(cx), float(cy), float(r), float(r), 0.0, min_cov=0.66, min_grad_cov=0.58
            ):
                if not require_color_ring or _ring_ink_is_colored(
                    roi_bgr, clean_ink, k_bg, float(cx), float(cy), float(r), float(r), 0.0
                ):
                    return True, _bbox_norm(float(cx), float(cy), float(r), float(r), 0.0)

    # Pass 2: Oval / elliptical stamps via contour ellipse fitting
    closed = cv2.morphologyEx(
        clean_ink,
        cv2.MORPH_CLOSE,
        cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3)),
    )
    contours, _ = cv2.findContours(closed, cv2.RETR_LIST, cv2.CHAIN_APPROX_NONE)
    for cnt in contours:
        if len(cnt) < 24:
            continue
        _, _, bw, bh = cv2.boundingRect(cnt)
        w_frac = bw / float(sw)
        h_frac = bh / float(sh)
        if not (0.09 <= w_frac <= 0.34 and 0.05 <= h_frac <= 0.25):
            continue
        aspect = bw / max(1.0, float(bh))
        if not (0.48 <= aspect <= 2.2):
            continue
        try:
            (ecx, ecy), (ew, eh), eang = cv2.fitEllipse(cnt)
        except cv2.error:
            continue
        rx, ry = ew * 0.5, eh * 0.5
        if min(rx, ry) < max(12.0, sw * 0.038) or max(rx, ry) > sw * 0.17:
            continue
        if max(rx, ry) / max(1.0, min(rx, ry)) > 2.15:
            continue
        if _verify_grayscale_stamp_ellipse(
            clean_ink, gx, gy, float(ecx), float(ecy), float(rx), float(ry), float(eang), min_cov=0.72, min_grad_cov=0.62
        ):
            if not require_color_ring or _ring_ink_is_colored(
                roi_bgr, clean_ink, k_bg, float(ecx), float(ecy), float(rx), float(ry), float(eang)
            ):
                return True, _bbox_norm(float(ecx), float(ecy), float(rx), float(ry), float(eang))

    return False, None


def detect_grayscale_bottom_stamp(gray: np.ndarray) -> bool:
    """Detect a grayscale/B&W circular or oval official stamp in the lower half of a page (~1-3ms).

    Used exclusively on zero-color/B&W Transkrip pages to distinguish genuine B&W photocopies
    that contain a gray/black school/university stamp (3d) from completely unstamped documents (3g).
    """
    return _detect_bottom_stamp_geometry(gray, bgr=None, require_color_ring=False)[0]


def _has_vivid_color_cluster(sat: np.ndarray, val: np.ndarray) -> bool:
    """Detect a compact, genuinely colored element (e.g. pink/purple e-meterai or colored stamp)
    on an otherwise clean white page where whole-page color_ratio falls below 0.35%.

    Rejects genuine grayscale/photocopy B&W scans, scattered single-pixel chroma noise,
    and 1-2px scanner border artifacts.
    """
    sh, sw = sat.shape[:2]
    if sh < 20 or sw < 20:
        return False
    area = sh * sw
    min_cluster_px = max(35, int(area * 0.00020))
    vivid = (sat > 60) & (val > 45)
    if int(vivid.sum()) < min_cluster_px:
        return False

    vivid_u8 = vivid.astype(np.uint8)
    # Bridge fine internal pattern gaps (e.g. QR white modules inside a pink e-meterai frame)
    k = max(3, int(round(sw * 0.012)) | 1)
    k = min(k, 9)
    clustered = cv2.dilate(vivid_u8, cv2.getStructuringElement(cv2.MORPH_RECT, (k, k)))
    num, _, stats, _ = cv2.connectedComponentsWithStats(clustered, connectivity=8)
    for i in range(1, num):
        cx, cy, bw, bh, _ = stats[i]
        if bw < 6 or bh < 6:
            continue
        sub_mask = vivid[cy : cy + bh, cx : cx + bw]
        raw_px = int(sub_mask.sum())
        if raw_px < min_cluster_px:
            continue
        # Reject ultra-thin scanner edge streaks along page borders
        if min(bw, bh) < 5 or (max(bw, bh) / max(1, min(bw, bh)) > 15.0):
            continue
        mean_sat = float(np.mean(sat[cy : cy + bh, cx : cx + bw][sub_mask]))
        if mean_sat >= 72.0:
            return True
    return False


def analyze_image_quality(
    bgr: np.ndarray,
    doc_type: str = "auto",
    run_qr: bool = False,
) -> dict[str, Any]:
    """Fast single-pass image quality check (color, blur, meterai patch, bottom stamp, optional QR)."""
    # e-KTP preview images skip color/blur/meterai/stamp/QR rules completely
    if doc_type == "ktp":
        return {
            "color_ratio": 0.0,
            "has_vivid_cluster": False,
            "is_color": True,
            "blur_score": 100.0,
            "is_blurry": False,
            "qr_detected": False,
            "qr_values": [],
            "meterai_patch": False,
            "bottom_stamp": False,
            "bottom_stamp_bbox": None,
            "grayscale_bottom_stamp": False,
        }

    # Single strided HSV pass (4x fewer pixels, statistically identical ratios, ~2ms vs ~35ms)
    small = bgr[::2, ::2]
    hsv = cv2.cvtColor(small, cv2.COLOR_BGR2HSV)
    sat = hsv[:, :, 1]
    val = hsv[:, :, 2]
    color_ratio = float(np.mean((sat > 30) & (val > 40)))
    has_vivid_cluster = False if color_ratio >= 0.0035 else _has_vivid_color_cluster(sat, val)
    is_color = (color_ratio >= 0.0035) or has_vivid_cluster

    # Resolution-independent colored Rp10.000 meterai patch check on lower-right quadrant
    sh, sw = hsv.shape[:2]
    m_sat = sat[int(sh * 0.45) :, int(sw * 0.35) :]
    m_val = val[int(sh * 0.45) :, int(sw * 0.35) :]
    meterai_patch = False
    if m_sat.size > 0:
        stamp_ratio = float(np.mean((m_sat > 55) & (m_val > 50)))
        meterai_patch = stamp_ratio >= 0.00043

    if doc_type in ("transkrip_slta", "transkrip", "auto"):
        bottom_stamp, bottom_stamp_bbox = detect_bottom_stamp_bbox_from_hsv(hsv)
    else:
        bottom_stamp, bottom_stamp_bbox = False, None

    # Blur check calibrated for 150 DPI scans (threshold 40.0 ≈ 45.0 at 200 DPI)
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    blur_score = float(cv2.Laplacian(gray, cv2.CV_64F).var())

    # Fallback for color scans where HSV clustering missed a faded/low-saturation blue or purple
    # circular/oval stamp (e.g. warm/yellowed paper cast or stamp overlapping a black signature).
    if doc_type in ("transkrip_slta", "transkrip", "auto") and is_color and not bottom_stamp:
        bottom_stamp, bottom_stamp_bbox = _detect_bottom_stamp_geometry(
            gray, bgr=bgr, require_color_ring=True
        )

    # On B&W/zero-color Transkrip pages without a colored stamp, detect grayscale circular/oval stamp
    # to distinguish B&W photocopies with a gray stamp (3d) from completely unstamped documents (3g).
    grayscale_bottom_stamp = (
        detect_grayscale_bottom_stamp(gray)
        if (doc_type in ("transkrip_slta", "transkrip", "auto") and not is_color and not bottom_stamp)
        else False
    )

    qr_data = detect_qr_codes_fast(bgr, lower_only=(doc_type == "surat_lamaran")) if run_qr else []

    return {
        "color_ratio": round(color_ratio, 4),
        "has_vivid_cluster": has_vivid_cluster,
        "is_color": is_color,
        "blur_score": round(blur_score, 1),
        "is_blurry": blur_score < 40.0,
        "qr_detected": len(qr_data) > 0,
        "qr_values": qr_data,
        "meterai_patch": meterai_patch,
        "bottom_stamp": bottom_stamp,
        "bottom_stamp_bbox": bottom_stamp_bbox,
        "grayscale_bottom_stamp": grayscale_bottom_stamp,
    }


def detect_meterai_stamp_region(bgr: np.ndarray) -> bool:
    """Detect colored Rp10.000 meterai tempel patch on the lower half of a page."""
    h, w = bgr.shape[:2]
    roi = bgr[int(h * 0.45) :, int(w * 0.35) :]
    if roi.size == 0:
        return False
    small = roi[::2, ::2] if roi.shape[0] > 400 else roi
    hsv = cv2.cvtColor(small, cv2.COLOR_BGR2HSV)
    sat = hsv[:, :, 1]
    val = hsv[:, :, 2]
    return float(np.mean((sat > 55) & (val > 50))) >= 0.00043


def reconstruct_ocr_lines(result: list[Any] | None) -> str:
    """Group RapidOCR text boxes into skew-corrected visual rows (left-to-right) using 2D bounding boxes.

    Prevents column-shift scrambling on printed forms (e.g., Daftar Nilai / Ijazah / e-KTP)
    and prevents tilted-scan row merging on multi-line paragraphs & biodata tables.
    """
    return reconstruct_ocr_lines_from_entries(result)


def _prepare_ocr_image_with_scale(bgr: np.ndarray, precision: bool = False) -> tuple[np.ndarray, float]:
    """Upscale small raster previews (e.g. SSCASN e-KTP thumbnails) and return (image, scale)."""
    h, w = bgr.shape[:2]
    if w > 0 and w < 1000:
        if precision:
            scale = 2.0 if w < 700 else 1.5
        else:
            scale = 2.0 if w < 520 else 1.5
        return cv2.resize(bgr, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_CUBIC), scale
    return bgr, 1.0


def _prepare_ocr_image(bgr: np.ndarray, precision: bool = False) -> np.ndarray:
    """Upscale small raster previews (e.g. SSCASN e-KTP thumbnails) so OCR reads small fonts accurately."""
    prep, _ = _prepare_ocr_image_with_scale(bgr, precision=precision)
    return prep


def run_ocr_on_bgr(bgr: np.ndarray, precision: bool = False) -> str:
    """Run OCR on a single BGR image and return reconstructed lines."""
    text, _, _ = _run_ocr_with_stats(bgr, precision=precision)
    return text


def _ocr_quality_metric(entries: list[Any], mean_score: float) -> float:
    """Combined quality score balancing recognition confidence and extracted text richness."""
    if not entries:
        return 0.0
    alnum = sum(sum(ch.isalnum() for ch in str(e[1])) for e in entries)
    return mean_score * ((min(alnum, 600) + 1) ** 0.5)


def _entries_look_sideways(entries: list[Any]) -> bool:
    """Return True when OCR boxes are predominantly vertical (indicating a 90°/270° sideways scan)."""
    if len(entries) < 2:
        return False
    vertical = 0
    elongated = 0
    for box, _txt, _sc in entries:
        if not box or len(box) < 4:
            continue
        xs = [float(p[0]) for p in box]
        ys = [float(p[1]) for p in box]
        bw = max(xs) - min(xs)
        bh = max(ys) - min(ys)
        if bw <= 1.0 or bh <= 1.0:
            continue
        if bh > bw * 1.35:
            vertical += 1
            elongated += 1
        elif bw > bh * 1.35:
            elongated += 1
    return elongated >= 2 and (vertical / elongated) >= 0.60


_UPRIGHT_DOC_SIGNAL_RE = re.compile(
    r"\b(?:yang|dan|dengan|tidak|nama|nik|surat|nilai|hukum|tanggal|lahir|pendidikan|perguruan|"
    r"universitas|sekolah|akreditasi|program|studi|transkrip|ijazah|daftar|pelamar|instansi|"
    r"negara|indonesia|pemerintah|kementerian|menteri|pernyataan|lamaran|jabatan|penempatan|"
    r"umum|disabilitas|papua|dokter|rumah|sakit|ipk|sks|lulus|hormat|meterai|jakarta|"
    r"provinsi|kabupaten|kota|alamat|kelamin|agama|pekerjaan|kewarganegaraan|berlaku|"
    r"penduduk|republik|pancasila|narkotika|pindah|persyaratan|keterangan|dokumen|"
    r"academic|transcript|university|grade|student)\b",
    re.IGNORECASE,
)


def _has_upright_doc_signal(text: str) -> bool:
    """Return True when OCR text contains recognizable Indonesian/English document words (upright orientation)."""
    return bool(text and _UPRIGHT_DOC_SIGNAL_RE.search(text))


def _backproject_boxes_from_rot180(
    entries: list[Any],
    orig_h: int,
    orig_w: int,
) -> list[Any]:
    """Map RapidOCR boxes from a 180°-rotated image back into the original (orig_w, orig_h) image coords."""
    mapped: list[Any] = []
    w_max = float(orig_w - 1)
    h_max = float(orig_h - 1)
    for box, txt, sc in entries:
        if box and len(box) >= 4:
            # Preserve TL,TR,BR,BL cyclic order in original image coordinates
            reordered = (box[2], box[3], box[0], box[1])
            nbox = [[w_max - float(p[0]), h_max - float(p[1])] for p in reordered]
            mapped.append((nbox, txt, sc))
        else:
            mapped.append((box, txt, sc))
    return mapped


def _backproject_boxes_from_rot90(
    entries: list[Any],
    orig_h: int,
    orig_w: int,
    rot_code: int,
) -> list[Any]:
    """Map RapidOCR boxes from a 90°-rotated image back into the original (orig_w, orig_h) image coords."""
    mapped: list[Any] = []
    for box, txt, sc in entries:
        if box and len(box) >= 4:
            if rot_code == cv2.ROTATE_90_COUNTERCLOCKWISE:
                # dst[r, c] = src[c, W-1-r] => orig_x = W-1-ry, orig_y = rx
                nbox = [[float(orig_w - 1) - float(p[1]), float(p[0])] for p in box]
            else:
                # ROTATE_90_CLOCKWISE: dst[r, c] = src[H-1-c, r] => orig_x = ry, orig_y = H-1-rx
                nbox = [[float(p[1]), float(orig_h - 1) - float(p[0])] for p in box]
            mapped.append((nbox, txt, sc))
        else:
            mapped.append((box, txt, sc))
    return mapped


def _enhance_low_contrast_bgr(bgr: np.ndarray) -> np.ndarray:
    """Gentle LAB-space CLAHE + mild unsharp mask for faint/shadowed scans (Tier-2 fallback only)."""
    lab = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB)
    l_ch, a_ch, b_ch = cv2.split(lab)
    clahe = cv2.createCLAHE(clipLimit=2.4, tileGridSize=(8, 8))
    l_enh = clahe.apply(l_ch)
    merged = cv2.cvtColor(cv2.merge((l_enh, a_ch, b_ch)), cv2.COLOR_LAB2BGR)
    blurred = cv2.GaussianBlur(merged, (0, 0), sigmaX=1.0)
    return cv2.addWeighted(merged, 1.25, blurred, -0.25, 0)


def _run_ocr_with_entries(bgr: np.ndarray, precision: bool = False) -> tuple[str, float, int, list[Any]]:
    """Run OCR via fast or precision OpenVINO pool, returning (text, mean_score, box_count, entries_in_bgr_coords)."""
    prep, scale = _prepare_ocr_image_with_scale(bgr, precision=precision)
    pool = _PREC_POOL if precision else _FAST_POOL
    entries, mean_score = pool.run(prep)
    text = reconstruct_ocr_lines(entries)

    if precision:
        ph, pw = prep.shape[:2]
        best_metric = _ocr_quality_metric(entries, mean_score)
        orig_signal = _has_upright_doc_signal(text)
        is_sideways = _entries_look_sideways(entries)

        # Tier-2 Accuracy Boost A1: Page-level 180° upside-down recovery (replaces error-prone per-line Cls)
        # Zero cost on normal upright scans (which already have high score + recognizable document words).
        if not is_sideways and (mean_score < 0.85 or len(entries) < 4 or not orig_signal):
            rot180_img = cv2.rotate(prep, cv2.ROTATE_180)
            r180_entries, r180_score = pool.run(rot180_img)
            if r180_entries:
                r180_text = reconstruct_ocr_lines(r180_entries)
                r180_metric = _ocr_quality_metric(r180_entries, r180_score)
                r180_signal = _has_upright_doc_signal(r180_text)
                if r180_metric > best_metric * 1.05 or (
                    not orig_signal and r180_signal and r180_metric >= best_metric * 0.80
                ):
                    entries = _backproject_boxes_from_rot180(r180_entries, ph, pw)
                    mean_score = r180_score
                    text = r180_text
                    best_metric = r180_metric
                    orig_signal = r180_signal

        # Tier-2 Accuracy Boost A2: Auto-recover 90°/270° sideways scans
        if is_sideways or (len(entries) < 4 and mean_score < 0.70):
            best_rot_entries = entries
            best_rot_score = mean_score
            best_rot_text = text
            best_rot_metric = best_metric
            found_upright = False
            # When boxes are already detected as vertical (sideways), RapidOCR may still read
            # individual vertical crops with high score while scrambling line reconstruction —
            # so accept any upright (non-sideways) rotation with >= 85% of the sideways metric.
            accept_factor = 0.85 if is_sideways else 1.15
            for rot_code in (cv2.ROTATE_90_COUNTERCLOCKWISE, cv2.ROTATE_90_CLOCKWISE):
                rot_img = cv2.rotate(prep, rot_code)
                r_entries, r_score = pool.run(rot_img)
                r_metric = _ocr_quality_metric(r_entries, r_score)
                r_upright = not _entries_look_sideways(r_entries)
                threshold = best_rot_metric * (accept_factor if (is_sideways and r_upright and not found_upright) else 1.05)
                if r_metric >= threshold and r_entries:
                    best_rot_metric = r_metric
                    best_rot_score = r_score
                    # Reconstruct lines in upright rotated coords so reading order is natural left-to-right!
                    best_rot_text = reconstruct_ocr_lines(r_entries)
                    best_rot_entries = _backproject_boxes_from_rot90(r_entries, ph, pw, rot_code)
                    found_upright = r_upright
                    if r_upright and r_score >= 0.84 and len(r_entries) >= 4:
                        break
            if found_upright or best_rot_metric > best_metric:
                entries = best_rot_entries
                mean_score = best_rot_score
                text = best_rot_text
                best_metric = best_rot_metric

        # Tier-2 Accuracy Boost B: Adaptive CLAHE contrast enhancement for faint/shadowed scans
        if mean_score < 0.72 or len(entries) < 4:
            enh = _enhance_low_contrast_bgr(prep)
            e_entries, e_score = pool.run(enh)
            e_metric = _ocr_quality_metric(e_entries, e_score)
            if e_metric > best_metric * 1.05:
                entries = e_entries
                mean_score = e_score
                text = reconstruct_ocr_lines(e_entries)

    if scale != 1.0 and entries:
        inv = 1.0 / scale
        scaled_entries: list[Any] = []
        for box, txt, sc in entries:
            if box and len(box) >= 4:
                sbox = [[float(p[0]) * inv, float(p[1]) * inv] for p in box]
                scaled_entries.append((sbox, txt, sc))
            else:
                scaled_entries.append((box, txt, sc))
        entries = scaled_entries
    return text, mean_score, len(entries), entries


def _run_ocr_with_stats(bgr: np.ndarray, precision: bool = False) -> tuple[str, float, int]:
    """Run OCR via fast or precision OpenVINO pool, returning (text, mean_score, box_count)."""
    text, mean_score, nbox, _ = _run_ocr_with_entries(bgr, precision=precision)
    return text, mean_score, nbox


def _run_fast_crop_ocr(crop_bgr: np.ndarray) -> str:
    """Run fast PP-OCRv6 Tiny on a small meterai crop directly without full-page upscaling."""
    entries, _ = _FAST_POOL.run(crop_bgr)
    return reconstruct_ocr_lines(entries)


def verify_surat_lamaran_auth(
    pages_info: list[dict[str, Any]],
    full_text: str,
    pdf_sig_info: dict[str, Any] | None = None,
    applicant_name: str = "",
) -> dict[str, Any]:
    """Verify Meterai/e-Meterai and Signature on Surat Lamaran using shared QR & fast-OCR pools."""
    return _verify_surat_lamaran_auth_core(
        pages_info=pages_info,
        full_text=full_text,
        pdf_sig_info=pdf_sig_info,
        applicant_name=applicant_name,
        qr_detector=_QR_DETECTOR,
        qr_lock=_QR_LOCK,
        crop_ocr_fn=_run_fast_crop_ocr,
    )


def _normalize_ocr_year(raw_year: str) -> int | None:
    """Fix common OCR digit confusions in 4-char year tokens (e.g. 'zoo5' -> 2005)."""
    cleaned = raw_year.translate(_YEAR_TRANS)
    if _YEAR_FULL_RE.fullmatch(cleaned):
        return int(cleaned)
    return None


def extract_dates(text: str) -> list[str]:
    """Extract dates in YYYY-MM-DD format from Indonesian or numeric date strings."""
    found: list[str] = []
    for m in _NUMERIC_DATE_RE.finditer(text):
        d, mo, y = int(m.group(1)), int(m.group(2)), int(m.group(3))
        if 1 <= d <= 31 and 1 <= mo <= 12:
            iso = f"{y:04d}-{mo:02d}-{d:02d}"
            if iso not in found:
                found.append(iso)
    for m in _ID_DATE_RE.finditer(text):
        d = int(m.group(1))
        mo = BULAN_ID[m.group(2).lower()]
        y = _normalize_ocr_year(m.group(3))
        if y is not None and 1 <= d <= 31:
            iso = f"{y:04d}-{mo:02d}-{d:02d}"
            if iso not in found:
                found.append(iso)
    return found


def extract_ipk(text: str) -> float | None:
    return extract_ipk_enhanced(text)


_FIELD_STOP_RE = re.compile(
    r"^(?:nik|nama(?:\s+(?:lengkap|peserta|mahasiswa))?|tempat|t(?:g[l!1i]|anggal)\s*lahir|ttl|"
    r"jenis\s*kelamin|gol\.?\s*darah|alamat|rt/rw|kel/desa|kecamatan|agama|status|pekerjaan|"
    r"kewarganegaraan|berlaku|nomor\s+induk|nisn?|nim|npm|pendidikan|jabatan|program\s+studi|fakultas)\b",
    re.IGNORECASE,
)

_DEGREE_RE = re.compile(
    r"(?:,\s*|\s+)(?:s\.?\s*(?:h|kom|e|pd|sos|ip|si|t|hi|psi|kep|farm|gz|ag|pt|ik|tr|stat|ak|mb|ap)\.?|"
    r"m\.?\s*(?:h|kom|si|m|pd|sc|t|kn|ag|ak)\.?|a\.?\s*md\.?(?:\s*[a-z]+)?|d\.?r\.?s?\.?|dra\.?|ir\.?)\b",
    re.IGNORECASE,
)

_PLACE_PREFIX_RE = re.compile(
    r"\b(?:kabupaten|kab\.?|kota|adm\.?|administrasi|provinsi|prov\.?)\b",
    re.IGNORECASE,
)

_TTL_LABEL_STRIP_RE = re.compile(
    r"^(?:tempat\s*(?:[,/&\-]|dan)?\s*t(?:g[l!1i]|anggal)\.?\s*lahir\s*[:;=\-–—.,/|：；]*\s*)",
    re.IGNORECASE,
)

_NON_NAME_HEADER_RE = re.compile(
    r"\b(?:daftar\s+nilai|sekolah\s+menengah|madrasah\s+aliyah|peminatan|tahun\s+(?:ajaran|pelajaran)|"
    r"transkrip|ijazah|kementerian|republik\s+indonesia|provinsi|kabupaten|kota|"
    r"perguruan\s+tinggi|universitas|institusi|fakultas|program\s+studi|prodi|orang\s+tua|"
    r"mata\s+pelajaran|kelompok|kepala\s+sekolah|ujian\s+(?:sekolah|nasional)|kurikulum|"
    r"bertanda\s+tangan|di\s+bawah\s+ini|dengan\s+(?:ini|hormat)|surat\s+(?:lamaran|pernyataan))\b",
    re.IGNORECASE,
)

_BULAN_WORD_RE = re.compile(
    r"(?:^|[\s.,/\-\d])(?:" + _BULAN_PAT + r")(?:$|[\s.,/\-\d])",
    re.IGNORECASE,
)

_NAMA_BLEED_RE = re.compile(
    r"\b(?:nik|tempat|jenis\s+kelamin|gol\.?\s*darah|nim|npm|nisn?|nomor\s+induk|"
    r"no\.?\s*(?:ijazah|induk|reg)|program\s+studi|prodi|fakultas|jurusan|jenjang|ttl)\b",
    re.IGNORECASE,
)


def _clean_ocr_val(val: str) -> str:
    val = re.sub(r"^[\s:;=\-–—.,/|：；，．·]+", "", val or "")
    val = re.sub(r"\s+", " ", val).strip()
    return val


def _looks_like_non_name(val: str) -> bool:
    """Return True if value looks like a date/TTL, ID number, or document header rather than a person's name."""
    if not val:
        return True
    if val.rstrip().endswith(":"):
        return True
    if len(re.findall(r"[A-Za-z]", val)) < 3:
        return True
    if _FIELD_STOP_RE.match(val) or _NON_NAME_HEADER_RE.search(val):
        return True
    if len(re.findall(r"\d", val)) >= 2:
        return True
    if _BULAN_WORD_RE.search(val) and re.search(r"[\d,./\-]", val):
        return True
    _, tgl = _parse_ttl_string(val)
    if tgl:
        return True
    return False


def _extract_labeled_value(lines: list[str], label_re: re.Pattern[str]) -> str:
    for idx, line in enumerate(lines):
        m = label_re.search(line)
        if not m:
            continue
        rest = _clean_ocr_val(line[m.end() :])
        if rest and not _FIELD_STOP_RE.match(rest):
            return rest
        for look in range(1, 3):
            if idx + look >= len(lines):
                break
            nxt = _clean_ocr_val(lines[idx + look])
            if not nxt:
                continue
            if _FIELD_STOP_RE.match(nxt):
                break
            return nxt
    return ""


def _parse_ttl_string(raw: str) -> tuple[str, str]:
    """Parse 'Bandung, 19 Oktober 1999' or 'BANDUNG, 19-10-1999' -> (tempat, YYYY-MM-DD)."""
    if not raw:
        return "", ""
    norm_raw = raw.replace("，", ",").replace("：", ":")
    date_match = _TTL_DATE_RE.search(norm_raw)
    tgl_iso = ""
    tempat = ""
    if date_match:
        if date_match.group(1):
            d, mo, y = int(date_match.group(1)), int(date_match.group(2)), int(date_match.group(3))
            if 1 <= d <= 31 and 1 <= mo <= 12:
                tgl_iso = f"{y:04d}-{mo:02d}-{d:02d}"
        else:
            d = int(date_match.group(4))
            mo = BULAN_ID[date_match.group(5).lower()]
            y = _normalize_ocr_year(date_match.group(6))
            if y is not None and 1 <= d <= 31:
                tgl_iso = f"{y:04d}-{mo:02d}-{d:02d}"
        before = norm_raw[: date_match.start()]
        before = _TTL_LABEL_STRIP_RE.sub("", before.strip())
        before = re.sub(r"(?:pada\s+)?(?:tanggal|tgl\.?)\s*$", "", before, flags=re.IGNORECASE)
        tempat = re.sub(r"[\s,;:/\-–—.]+$", "", _clean_ocr_val(before))
    else:
        cand = _clean_ocr_val(_TTL_LABEL_STRIP_RE.sub("", norm_raw.strip()))
        if re.search(r"[A-Za-z]{3,}", cand):
            tempat = cand
    return tempat, tgl_iso


def extract_identity(doc_type: str, full_text: str) -> dict[str, str]:
    """Extract NIK, Nama, Tempat Lahir, and Tanggal Lahir (YYYY-MM-DD) from OCR text."""
    lines = [ln.strip() for ln in (full_text or "").splitlines() if ln.strip()]
    identity = {"nik": "", "nama": "", "tempat_lahir": "", "tgl_lahir": ""}

    # 1. NIK (16 digits)
    if doc_type in ("ktp", "surat_lamaran", "auto"):
        nik_val = _extract_labeled_value(lines, _NIK_LABEL_RE)
        nik_digits = re.sub(r"\D+", "", nik_val)
        if len(nik_digits) == 16:
            identity["nik"] = nik_digits
        else:
            niks = re.findall(r"\b\d{16}\b", (full_text or "").replace(" ", ""))
            if niks:
                identity["nik"] = niks[0]

    # 2. Nama (validate against dates/TTL/numbers/headers; recover from line above if shifted)
    for idx, line in enumerate(lines):
        m = _NAMA_LABEL_RE.search(line)
        if not m:
            continue
        rest = _clean_ocr_val(_NAMA_BLEED_RE.split(line[m.end() :])[0])
        if rest and not _looks_like_non_name(rest):
            identity["nama"] = rest
            break
        found_forward = ""
        for look in range(1, 3):
            if idx + look >= len(lines):
                break
            nxt = _clean_ocr_val(_NAMA_BLEED_RE.split(lines[idx + look])[0])
            if not nxt:
                continue
            if _FIELD_STOP_RE.match(nxt) or _looks_like_non_name(nxt):
                break
            found_forward = nxt
            break
        if found_forward:
            identity["nama"] = found_forward
            break
        if idx > 0:
            prev = _clean_ocr_val(_NAMA_BLEED_RE.split(lines[idx - 1])[0])
            if prev and not _looks_like_non_name(prev):
                identity["nama"] = prev
                break

    # 3. Tempat & Tanggal Lahir (TTL)
    ttl_val = _extract_labeled_value(lines, _TTL_LABEL_RE)
    tempat, tgl_iso = _parse_ttl_string(ttl_val)

    if not tgl_iso:
        for idx, line in enumerate(lines):
            if _TTL_LABEL_RE.search(line) and idx > 0:
                p_t, p_d = _parse_ttl_string(lines[idx - 1])
                if p_d and 1960 <= int(p_d[:4]) <= 2012:
                    tempat = p_t or tempat
                    tgl_iso = p_d
                    break

    # Fallback A: "lahir di Bandung pada tanggal 19 Oktober 1999"
    if not tgl_iso:
        m_prose = _LAHIR_PROSE_RE.search(full_text or "")
        if m_prose:
            p_t, p_d = _parse_ttl_string(f"{m_prose.group(1)}, {m_prose.group(2)}")
            tempat = tempat or p_t
            tgl_iso = tgl_iso or p_d

    # Reject implausible birth years (e.g. KTP print date 2023 or letter date 2026)
    if tgl_iso and not (1960 <= int(tgl_iso[:4]) <= 2012):
        tgl_iso = ""

    # Fallback B (KTP): earliest plausible birth date on KTP (strictly 1960..2012)
    if not tgl_iso and doc_type == "ktp":
        dates = sorted(d for d in extract_dates(full_text or "") if 1960 <= int(d[:4]) <= 2012)
        if dates:
            tgl_iso = dates[0]
            if not tempat:
                for ln in lines:
                    ldates = extract_dates(ln)
                    if ldates and ldates[0] == tgl_iso:
                        p_t, _ = _parse_ttl_string(ln)
                        if p_t and not _FIELD_STOP_RE.match(p_t):
                            tempat = p_t
                        break

    # Fallback C (Transkrip / Surat Lamaran): plausible birth date (1960..2012) on a line mentioning lahir or place+date
    if not tgl_iso and doc_type in ("transkrip", "transkrip_slta", "surat_lamaran"):
        for ln in lines:
            dlist = extract_dates(ln)
            for iso in dlist:
                yr = int(iso[:4])
                if 1960 <= yr <= 2012:
                    p_t, p_d = _parse_ttl_string(ln)
                    if (
                        re.search(r"lahir", ln, re.IGNORECASE)
                        or "," in ln
                        or (p_t and re.search(r"[A-Za-z]{3,}", p_t) and not _FIELD_STOP_RE.match(p_t))
                    ):
                        tgl_iso = p_d
                        if not tempat and p_t and not _FIELD_STOP_RE.match(p_t):
                            tempat = p_t
                        break
            if tgl_iso:
                break

    identity["tempat_lahir"] = tempat
    identity["tgl_lahir"] = tgl_iso
    return identity


def _norm_place(s: str) -> str:
    s = _PLACE_PREFIX_RE.sub(" ", (s or "").upper())
    s = re.sub(r"[^A-Z0-9\s]", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def _norm_name(s: str) -> str:
    s = _DEGREE_RE.sub(" ", (s or "").upper())
    s = re.sub(r"\b(?:H|HJ)\.?\s+", "", s)
    s = re.sub(r"[^A-Z\s]", " ", s)
    return re.sub(r"\s+", " ", s).strip()


_OCR_CONFUSABLES = str.maketrans({"L": "I", "1": "I", "0": "O", "8": "B", "5": "S"})


def _ocr_skeleton(s: str) -> str:
    return s.replace(" ", "").translate(_OCR_CONFUSABLES)


def _places_match(a: str, b: str) -> bool:
    na, nb = _norm_place(a), _norm_place(b)
    if not na or not nb:
        return False
    if na == nb:
        return True
    shorter, longer = (na, nb) if len(na) <= len(nb) else (nb, na)
    if len(shorter) >= 4 and shorter in longer:
        return True
    if SequenceMatcher(None, na, nb).ratio() >= 0.80:
        return True
    ca, cb = na.replace(" ", ""), nb.replace(" ", "")
    if ca == cb:
        return True
    shorter_c, longer_c = (ca, cb) if len(ca) <= len(cb) else (cb, ca)
    if len(shorter_c) >= 4 and shorter_c in longer_c:
        return True
    if SequenceMatcher(None, ca, cb).ratio() >= 0.82:
        return True
    sa, sb = _ocr_skeleton(ca), _ocr_skeleton(cb)
    if sa == sb:
        return True
    shorter_s, longer_s = (sa, sb) if len(sa) <= len(sb) else (sb, sa)
    if len(shorter_s) >= 4 and shorter_s in longer_s:
        return True
    return SequenceMatcher(None, sa, sb).ratio() >= 0.84


def _names_match(a: str, b: str) -> bool:
    na, nb = _norm_name(a), _norm_name(b)
    if not na or not nb:
        return False
    if na == nb:
        return True
    if SequenceMatcher(None, na, nb).ratio() >= 0.85:
        return True
    ca, cb = na.replace(" ", ""), nb.replace(" ", "")
    if ca == cb or SequenceMatcher(None, ca, cb).ratio() >= 0.88:
        return True
    sa, sb = _ocr_skeleton(ca), _ocr_skeleton(cb)
    if sa == sb or SequenceMatcher(None, sa, sb).ratio() >= 0.90:
        return True
    toks_a, toks_b = na.split(), nb.split()
    shorter, longer = (toks_a, set(toks_b)) if len(toks_a) <= len(toks_b) else (toks_b, set(toks_a))
    if len(shorter) >= 2 and all(t in longer for t in shorter):
        return True
    return False


def cross_check_identity(
    doc_type: str,
    doc_identity: dict[str, str],
    reference: dict[str, str] | None,
) -> dict[str, Any]:
    """Compare extracted document identity against e-KTP reference (source of truth)."""
    ref = reference or {}
    doc_label_map = {
        "ktp": "e-KTP",
        "transkrip_slta": "Daftar Nilai SLTA",
        "transkrip": "Transkrip Nilai",
        "surat_lamaran": "Surat Lamaran",
    }
    doc_label = doc_label_map.get(doc_type, doc_type)
    fields: dict[str, dict[str, str]] = {}
    findings: list[dict[str, str]] = []
    has_mismatch = False
    matched_labels: list[str] = []

    check_specs = [
        ("tgl_lahir", "Tanggal Lahir", "exact"),
        ("tempat_lahir", "Tempat Lahir", "place"),
        ("nama", "Nama", "name"),
        ("nik", "NIK", "exact"),
    ]

    for key, label, mode in check_specs:
        dval = (doc_identity.get(key) or "").strip()
        rval = (ref.get(key) or "").strip()

        if key == "nik" and doc_type in ("transkrip", "transkrip_slta") and not dval:
            fields[key] = {"status": "skipped", "doc": "", "ref": rval}
            continue

        if not rval:
            fields[key] = {"status": "skipped", "doc": dval, "ref": ""}
            continue

        if not dval:
            fields[key] = {"status": "unreadable", "doc": "", "ref": rval}
            continue

        if mode == "exact":
            ok = dval == rval
        elif mode == "place":
            ok = _places_match(dval, rval)
        else:
            ok = _names_match(dval, rval)

        if ok:
            fields[key] = {"status": "match", "doc": dval, "ref": rval}
            matched_labels.append(f"{label} ({dval})")
        elif key == "tempat_lahir":
            # Bahan Verdok CPNS 2026 Slide 7: Perbedaan penulisan tempat lahir
            # bukan alasan TMS (SSCASN/BKN menggunakan referensi tingkat Kab/Kota).
            fields[key] = {"status": "info", "doc": dval, "ref": rval}
            findings.append({
                "severity": "INFO",
                "title": f"Info Tempat Lahir: {doc_label} vs e-KTP (Bukan Alasan TMS)",
                "detail": f"e-KTP: \"{rval}\" | {doc_label}: \"{dval}\" — sesuai Bahan Verdok Slide 7, perbedaan penulisan tempat lahir bukan alasan TMS.",
                "tms_id": "",
            })
        else:
            has_mismatch = True
            fields[key] = {"status": "mismatch", "doc": dval, "ref": rval}
            findings.append({
                "severity": "WARN",
                "title": f"Beda {label}: {doc_label} vs e-KTP",
                "detail": f"Patokan e-KTP: \"{rval}\" ≠ {doc_label}: \"{dval}\". Cek visual langsung pada dokumen asli.",
                "tms_id": "",
            })

    if not has_mismatch and matched_labels:
        findings.append({
            "severity": "MS",
            "title": f"Identitas {doc_label} Cocok dengan e-KTP",
            "detail": "Cocok: " + " • ".join(matched_labels),
            "tms_id": "",
        })

    return {
        "has_mismatch": has_mismatch,
        "fields": fields,
        "findings": findings,
    }


def detect_transkrip_title(
    full_text: str,
    doc_type: str = "transkrip_slta",
    page_count: int = 1,
) -> tuple[bool, str]:
    """Verify document header contains 'Transkrip Nilai' or 'Daftar Nilai' (plus 'Transkrip Akademik' for PT)."""
    lines = [ln.strip() for ln in (full_text or "").splitlines() if ln.strip()]
    if not lines:
        return False, ""

    # Single-page: restrict to header area (first 22 lines); multi-page: scan short header lines across pages
    window = lines[:22] if page_count <= 1 else lines
    candidates = [
        ln
        for ln in window
        if len(ln) <= 95 and not _TITLE_PROSE_EXCLUDE_RE.search(ln) and not _SLTA_SKL_RE.search(ln.lower())
    ]
    if not candidates:
        return False, ""

    pat = _TRANSKRIP_TITLE_PT_RE if doc_type == "transkrip" else _TRANSKRIP_TITLE_SLTA_RE

    def _label_from_match(matched: str) -> str:
        low_m = (matched or "").lower()
        if "academic" in low_m or (low_m.startswith("tr") and "akadem" in low_m):
            return "Transkrip Akademik"
        if low_m.startswith("tr"):
            return "Transkrip Nilai"
        return "Daftar Nilai"

    for ln in candidates:
        m = pat.search(ln)
        if m:
            matched_txt = next((g for g in m.groups() if g), m.group(0))
            return True, _label_from_match(matched_txt)

    # Handle split 2-line headers (e.g. "DAFTAR\nNILAI" or "TRANSKRIP\nNILAI")
    for idx in range(len(candidates) - 1):
        if len(candidates[idx]) <= 40 and len(candidates[idx + 1]) <= 40:
            joined = f"{candidates[idx]} {candidates[idx + 1]}"
            m = pat.search(joined)
            if m:
                matched_txt = next((g for g in m.groups() if g), m.group(0))
                return True, _label_from_match(matched_txt)

    # Fuzzy fallback for school/OCR transpositions & 1-char typos on short header lines
    # (e.g. "TRANKSRIP NILAI", "DAFTAP NILAI") while rejecting unrelated headers ("DAFTAR HADIR").
    for ln in candidates:
        raw_toks = re.findall(r"[A-Za-z0-9]+", ln.upper().translate(_TITLE_OCR_NORM))
        if len(raw_toks) < 2 or len(raw_toks) > 10:
            continue
        for i in range(len(raw_toks) - 1):
            w1, w2 = raw_toks[i], raw_toks[i + 1]
            if len(w2) >= 4 and SequenceMatcher(None, w2, "NILAI").ratio() >= 0.75:
                if len(w1) >= 6 and w1.startswith("TR") and SequenceMatcher(None, w1, "TRANSKRIP").ratio() >= 0.78:
                    return True, "Transkrip Nilai"
                if len(w1) >= 5 and w1.startswith("D") and SequenceMatcher(None, w1, "DAFTAR").ratio() >= 0.80:
                    return True, "Daftar Nilai"
            elif (
                doc_type == "transkrip"
                and len(w1) >= 6
                and w1.startswith("TR")
                and len(w2) >= 6
                and SequenceMatcher(None, w1, "TRANSKRIP").ratio() >= 0.78
                and SequenceMatcher(None, w2, "AKADEMIK").ratio() >= 0.80
            ):
                return True, "Transkrip Akademik"

    return False, ""


def _detect_skhun_skhu_label(full_text: str, page_count: int = 1) -> str:
    """Detect SKHUN / SKHU / SHUN / SKHB / Surat Keterangan SLTA docs lacking Transkrip/Daftar Nilai title (TMS 3m)."""
    lines = [
        ln.strip()
        for ln in (full_text or "").splitlines()
        if ln.strip() and not _TITLE_PROSE_EXCLUDE_RE.search(ln)
    ]
    if not lines:
        return ""
    joined = "\n".join(lines)
    if _SKHUN_TITLE_RE.search(joined):
        return "SKHUN"
    if _SKHU_TITLE_RE.search(joined):
        return "SKHU"
    window = lines[:22] if page_count <= 1 else lines
    candidates = [ln for ln in window if len(ln) <= 95]
    for ln in candidates:
        if _SLTA_SK_HEADER_RE.search(ln):
            return "Surat Keterangan"
    for idx in range(len(candidates) - 1):
        if len(candidates[idx]) <= 40 and len(candidates[idx + 1]) <= 40:
            if _SLTA_SK_HEADER_RE.search(f"{candidates[idx]} {candidates[idx + 1]}"):
                return "Surat Keterangan"
    return ""


def detect_non_slta_level(full_text: str) -> tuple[str, str]:
    """Detect non-SLTA education levels uploaded into the SLTA slot (both below-SLTA and higher education).

    Catches:
    - Higher education (S-1 / D-IV / D-III / D-II / D-I / S-2 / S-3 / Profesi / Perguruan Tinggi)
    - Below-SLTA (SMP / SLTP / MTs / SD / MI / Paket A / Paket B)

    Skips incidental lines (Asal Sekolah, street addresses, Yayasan headers) and guards genuine SLTA
    documents (including university-affiliated lab schools like SMA Labschool UNJ and Kepala Sekolah titles).
    """
    filtered = [
        ln.strip()
        for ln in (full_text or "").splitlines()
        if ln.strip() and not _NON_SLTA_SKIP_LINE_RE.search(ln)
    ]
    if not filtered:
        return "", ""
    joined = "\n".join(filtered)

    # 1. Higher education (S-1 / D-IV / D-III / D-II / D-I / S-2 / S-3 / Profesi / Perguruan Tinggi)
    has_slta_header = bool(_SLTA_DOC_HEADER_RE.search(joined))
    pt_inst_match = _PT_INSTITUTION_RE.search(joined)
    pt_academic_matches = [m for pat in _PT_TRANSCRIPT_STRONG_SIGNALS if (m := pat.search(joined))]

    for level_label, pat in _PT_NON_SLTA_DEGREE_EXPLICIT_SPECS:
        m = pat.search(joined)
        if m and (not has_slta_header or len(pt_academic_matches) >= 1):
            matched_clean = re.sub(r"\s+", " ", m.group(0)).strip().upper()
            return level_label, matched_clean

    if len(pt_academic_matches) >= 1 or (pt_inst_match and not has_slta_header):
        non_sem_joined = "\n".join(ln for ln in filtered if not _SLTA_SEMESTER_COLS_LINE_RE.search(ln))
        for level_label, pat in _PT_NON_SLTA_DEGREE_SHORT_SPECS:
            m = pat.search(non_sem_joined)
            if m and (not has_slta_header or len(pt_academic_matches) >= 1):
                matched_clean = re.sub(r"\s+", " ", m.group(0)).strip().upper()
                return level_label, matched_clean

    if not has_slta_header:
        if len(pt_academic_matches) >= 2 or (pt_inst_match and len(pt_academic_matches) >= 1):
            chosen = pt_inst_match or pt_academic_matches[0]
            matched_clean = re.sub(r"\s+", " ", chosen.group(0)).strip().upper()
            return "Perguruan Tinggi", matched_clean
        if pt_inst_match and not _STRONG_SLTA_LEVEL_RE.search(joined):
            matched_clean = re.sub(r"\s+", " ", pt_inst_match.group(0)).strip().upper()
            return "Perguruan Tinggi", matched_clean

    # 2. Below-SLTA (SMP / SLTP / MTs / SD / MI / Paket A / Paket B)
    if _STRONG_SLTA_LEVEL_RE.search(joined):
        return "", ""
    for level_label, pat in _NON_SLTA_LEVEL_SPECS:
        m = pat.search(joined)
        if m:
            matched_clean = re.sub(r"\s+", " ", m.group(0)).strip().upper()
            return level_label, matched_clean
    return "", ""


def _extract_slta_grad_year(full_text: str, reference: dict[str, str] | None = None) -> int | None:
    """Resolve SLTA graduation year from SSCASN/Excel reference first, then fallback to document text."""
    ref = reference or {}
    for key in ("tahun_lulus", "tgl_lulus"):
        val = (ref.get(key) or "").strip()
        m = re.search(r"\b(19[89]\d|20[0-3]\d)\b", val)
        if m:
            return int(m.group(1))
    m_tp = re.search(
        r"(?:tahu[nm]\s+)?(?:pelajaran|ajaran)\s*[:\-]?\s*(?:19[89]\d|20[0-3]\d)\s*[/\-]\s*(19[89]\d|20[0-3]\d)",
        full_text or "",
        re.IGNORECASE,
    )
    if m_tp:
        return int(m_tp.group(1))
    m_tl = re.search(r"tahu[nm]\s+lulus\s*[:\-]?\s*(19[89]\d|20[0-3]\d)", full_text or "", re.IGNORECASE)
    if m_tl:
        return int(m_tl.group(1))
    m_un = re.search(
        r"uj[il1]an\s+(?:nas[il1]onal|sekolah|madrasah)\s+(?:tahu[nm]\s+)?(?:(?:19[89]\d|20[0-3]\d)\s*[/\-]\s*)?(19[89]\d|20[0-3]\d)",
        full_text or "",
        re.IGNORECASE,
    )
    if m_un:
        return int(m_un.group(1))
    return None


def _is_lost_doc_exception(full_text: str) -> bool:
    """Detect Juknis Bab IV No. 3 lost/damaged document exception (police loss report + replacement letter)."""
    txt = full_text or ""
    return bool(
        _LOST_DOC_REPLACEMENT_RE.search(txt)
        or (_LOST_DOC_POLICE_RE.search(txt) and _LEGALISIR_RE.search(txt))
    )


def _clean_agency_display(raw: str) -> str:
    s = re.sub(r"\s+", " ", (raw or "")).strip()
    s = re.sub(r"\b(?:tahun\s+anggaran|t\.?\s*a\.?)\s*20\d{2}\b.*$", "", s, flags=re.IGNORECASE).strip()
    s = re.sub(r"\bc\.?\s*q\.?\b.*$", "", s, flags=re.IGNORECASE).strip()
    s = re.sub(r"\bdi\s+(?:jakarta|tempat|[A-Za-z]+)\s*$", "", s, flags=re.IGNORECASE).strip()
    s = re.sub(r"[\s,;:\-–—.]+$", "", s).strip()
    return s[:85]


def extract_surat_lamaran_tujuan(
    page_texts: list[str] | None,
    full_text: str,
) -> dict[str, Any]:
    """Extract the addressee block ('Yth./Kepada ...') and body agency clause ('di lingkungan ...') from Page 1."""
    p1_text = (page_texts[0] if page_texts and page_texts[0].strip() else full_text) or ""
    lines = [ln.strip() for ln in p1_text.splitlines() if ln.strip()]

    tujuan_lines: list[str] = []
    tujuan_page = 0
    start_idx = -1
    for idx, ln in enumerate(lines[:25]):
        if _TUJUAN_START_RE.search(ln):
            start_idx = idx
            break

    if start_idx >= 0:
        seen_di = False
        for ln in lines[start_idx : start_idx + 7]:
            if tujuan_lines and _TUJUAN_STOP_RE.search(ln):
                break
            tujuan_lines.append(ln)
            if re.fullmatch(r"di\.?", ln, re.IGNORECASE):
                seen_di = True
                continue
            if seen_di:
                # Include the city line right after "di", then stop
                break
            if re.match(r"^di\s+[A-Za-z]", ln, re.IGNORECASE) and len(tujuan_lines) >= 2:
                break

    tujuan_text = re.sub(r"\s+", " ", " ".join(tujuan_lines)).strip()

    # Extract body agency clause before SURAT PERNYATAAN ("... di lingkungan <Instansi> ...")
    lamaran_part = _extract_lamaran_section_text(full_text or "")
    body_instansi_text = ""
    m_body = _BODY_INSTANSI_RE.search(lamaran_part)
    if m_body:
        raw_body = re.sub(r"\s+", " ", m_body.group(1)).strip()
        body_instansi_text = _clean_agency_display(raw_body)

    return {
        "tujuan_lines": tujuan_lines,
        "tujuan_text": tujuan_text,
        "body_instansi_text": body_instansi_text,
        "tujuan_page": tujuan_page,
    }


def _is_pernyataan_start_line(line: str) -> bool:
    """Return True only for a genuine Surat Pernyataan section heading/opening, not Page-1 lampiran or combined titles."""
    ln = (line or "").strip()
    if not ln:
        return False
    if _LAMPIRAN_LINE_RE.search(ln):
        return False
    if re.match(r"^\s*\d{1,2}\s*[.,)]\s+", ln):
        return False
    if re.search(r"surat\s+lamaran\b.{0,25}\bsurat\s+pernyataan", ln, re.IGNORECASE):
        return False
    return bool(_PERNYATAAN_START_RE.search(ln))


def _extract_lamaran_section_text(full_text: str) -> str:
    """Return the Surat Lamaran portion of full_text before the genuine Surat Pernyataan section begins."""
    out_lines: list[str] = []
    for ln in (full_text or "").splitlines():
        if _is_pernyataan_start_line(ln):
            break
        out_lines.append(ln)
    return "\n".join(out_lines)


def _extract_wrong_agency_name(text: str) -> str:
    if not text:
        return ""
    m = _WRONG_AGENCY_RE.search(text)
    if not m:
        return ""
    cand = _clean_agency_display(m.group(0))
    if not cand or _KEMENKUM_RE.search(cand):
        return ""
    return cand


def evaluate_surat_lamaran_tujuan(
    tujuan_info: dict[str, Any],
    full_text: str,
) -> dict[str, Any]:
    """Strictly evaluate Surat Lamaran addressee & body agency against Kementerian Hukum RI (TMS 2g)."""
    tujuan_text = (tujuan_info.get("tujuan_text") or "").strip()
    body_instansi = (tujuan_info.get("body_instansi_text") or "").strip()
    lamaran_part = _extract_lamaran_section_text(full_text or "")

    # 1. Old nomenclature (Kementerian Hukum dan HAM / Kemenkumham) anywhere in Surat Lamaran -> TMS 2g
    if _OLD_KEMENKUMHAM_RE.search(tujuan_text) or _OLD_KEMENKUMHAM_RE.search(body_instansi) or _OLD_KEMENKUMHAM_RE.search(lamaran_part):
        shown = _clean_agency_display(tujuan_text) or "Kementerian Hukum dan HAM / Kemenkumham"
        return {
            "status": "tms_old_name",
            "tujuan_text": tujuan_text,
            "body_instansi_text": body_instansi,
            "wrong_agency": shown,
            "finding": {
                "severity": "TMS",
                "title": f"Tujuan Surat Nomenklatur Lama (Kemenkumham): \"{shown}\"",
                "detail": "Sesuai Juknis 2026 (TMS 2g), surat wajib ditujukan kepada Menteri Hukum RI / Kementerian Hukum T.A. 2026 (bukan Kemenkumham / Hukum dan HAM).",
                "tms_id": "2g",
            },
        }

    header_has_kemenkum = bool(tujuan_text and _KEMENKUM_RE.search(tujuan_text))
    body_has_kemenkum = bool(body_instansi and _KEMENKUM_RE.search(body_instansi))

    # 2. Body agency explicitly names a DIFFERENT agency (never trigger TMS on generic prose like "yang Bapak/Ibu pimpin")
    if body_instansi and not body_has_kemenkum:
        wrong_body = _extract_wrong_agency_name(body_instansi)
        if wrong_body:
            return {
                "status": "tms_wrong_agency",
                "tujuan_text": tujuan_text,
                "body_instansi_text": body_instansi,
                "wrong_agency": wrong_body,
                "finding": {
                    "severity": "TMS",
                    "title": f"Tujuan Surat Salah Instansi: \"{wrong_body}\" (Wajib Kementerian Hukum RI)",
                    "detail": f"Terbaca instansi \"{wrong_body}\" (Tujuan: \"{tujuan_text or '-'}\"). Sesuai Juknis 2026 (TMS 2g), wajib ditujukan kepada Menteri Hukum RI / Kementerian Hukum T.A. 2026.",
                    "tms_id": "2g",
                },
            }

    # 3. Header addressee explicitly names a DIFFERENT agency (e.g. Badan Pusat Statistik, Menteri Keuangan)
    if tujuan_text and not header_has_kemenkum:
        wrong_hdr = _extract_wrong_agency_name(tujuan_text)
        if wrong_hdr:
            return {
                "status": "tms_wrong_agency",
                "tujuan_text": tujuan_text,
                "body_instansi_text": body_instansi,
                "wrong_agency": wrong_hdr,
                "finding": {
                    "severity": "TMS",
                    "title": f"Tujuan Surat Salah Instansi: \"{wrong_hdr}\" (Wajib Kementerian Hukum RI)",
                    "detail": f"Terbaca tujuan \"{tujuan_text}\". Sesuai Juknis 2026 (TMS 2g), wajib ditujukan kepada Menteri Hukum RI / Kementerian Hukum T.A. 2026.",
                    "tms_id": "2g",
                },
            }

    # 4. Valid Kementerian Hukum / Menteri Hukum RI in addressee block, body clause, or Page-1 header fallback
    if header_has_kemenkum or body_has_kemenkum or (not tujuan_text and _KEMENKUM_RE.search(lamaran_part)):
        shown = _clean_agency_display(tujuan_text) or body_instansi or "Kementerian Hukum RI"
        return {
            "status": "ms",
            "tujuan_text": tujuan_text or shown,
            "body_instansi_text": body_instansi,
            "wrong_agency": "",
            "finding": {
                "severity": "MS",
                "title": f"Tujuan Surat Sesuai: \"{shown}\"",
                "detail": f"Terbaca tujuan/instansi Kementerian Hukum RI (\"{tujuan_text or shown}\").",
                "tms_id": "",
            },
        }

    # 5. Unreadable / ambiguous addressee -> fail-closed WARN 2g (never false TMS)
    shown_note = f" (terbaca: \"{tujuan_text[:70]}\")" if tujuan_text else ""
    return {
        "status": "warn_unreadable",
        "tujuan_text": tujuan_text,
        "body_instansi_text": body_instansi,
        "wrong_agency": "",
        "finding": {
            "severity": "WARN",
            "title": "Tujuan Surat 'Kementerian Hukum RI' Tidak Terbaca",
            "detail": f"Cek manual apakah surat ditujukan kepada Menteri Hukum RI / Kementerian Hukum T.A. 2026{shown_note}.",
            "tms_id": "2g",
        },
    }


def extract_surat_pernyataan_points(
    page_texts: list[str] | None,
    full_text: str,
) -> dict[str, Any]:
    """Extract numbered statement points (1..11, plus any extra 12+) strictly inside Surat Pernyataan.

    Excludes Page-1 attachment lists ('1. Scan Transkrip...', '2. Surat pernyataan...') while remaining
    resilient to 180°-rotated scans where line order on a page is inverted (bottom-to-top).
    """
    p_list = page_texts if page_texts else ([full_text] if full_text else [])
    all_lines_by_page = [[ln.strip() for ln in (p_txt or "").splitlines() if ln.strip()] for p_txt in p_list]

    # Check if document actually contains a Surat Pernyataan section (heading or statement phrases)
    has_section = False
    for lines in all_lines_by_page:
        for ln in lines:
            if _LAMPIRAN_LINE_RE.search(ln):
                continue
            if _is_pernyataan_start_line(ln) or any(pat.search(ln.lower()) for pat in _SURAT_PERNYATAAN_RES):
                has_section = True
                break
        if has_section:
            break

    section_lines: list[str] = []
    section_records: list[dict[str, Any]] = []
    points_found: dict[int, dict[str, Any]] = {}
    consumed_adj: set[tuple[int, int]] = set()

    if has_section:
        in_section = False
        for p_idx, lines in enumerate(all_lines_by_page):
            # Detect whether this page has an explicit start marker or known statement phrases
            page_has_start = any(_is_pernyataan_start_line(ln) for ln in lines)
            page_has_phrase = any(
                not _LAMPIRAN_LINE_RE.search(ln) and any(pat.search(ln.lower()) for pat in _SURAT_PERNYATAAN_RES)
                for ln in lines
            )
            # On upright Page 0, ignore non-statement numbered lines appearing before the statement section starts
            # (unless the line itself matches a statement phrase, which handles 180°-inverted Page 0!).
            for idx, ln in enumerate(lines):
                if _LAMPIRAN_LINE_RE.search(ln):
                    continue
                if _is_pernyataan_start_line(ln):
                    in_section = True
                    # Preserve point #1 if OCR placed it inline after "Dengan ini saya menyatakan...:"
                    m_start = _PERNYATAAN_START_RE.search(ln)
                    tail = ln[m_start.end() :] if m_start else ""
                    m_inline = re.search(r"(?:^|[:;\s])(\d{1,2}\s*[.,)]\s*[A-Za-z(].+)$", tail)
                    if m_inline:
                        ln = m_inline.group(1).strip()
                    else:
                        continue
                low_ln = ln.lower()
                is_stmt_phrase = any(pat.search(low_ln) for pat in _SURAT_PERNYATAAN_RES)
                if is_stmt_phrase:
                    in_section = True
                if not in_section and not (p_idx > 0 and (page_has_phrase or page_has_start)):
                    continue
                if _PERNYATAAN_END_RE.search(ln):
                    # Do NOT break: on 180°-rotated scans "Demikian pernyataan" appears above points 11..6!
                    continue

                section_lines.append(ln)
                matched_num: int | None = None
                m_pt = _PERNYATAAN_POINT_LINE_RE.match(ln)
                if m_pt:
                    num = int(m_pt.group(1))
                    if 1 <= num <= 20:
                        matched_num = num
                        if num not in points_found:
                            points_found[num] = {
                                "number": num,
                                "page": p_idx,
                                "text": ln[:110],
                            }
                elif _PERNYATAAN_POINT1_OCR_RE.match(ln):
                    matched_num = 1
                    if 1 not in points_found:
                        points_found[1] = {
                            "number": 1,
                            "page": p_idx,
                            "text": ln[:110],
                        }
                else:
                    m_solo = _PERNYATAAN_STANDALONE_NUM_RE.match(ln)
                    if m_solo:
                        num = int(m_solo.group(1))
                        if 1 <= num <= 11 and num not in points_found:
                            adj_txt = ""
                            adj_nb_idx = -1
                            for nb_idx in (idx + 1, idx - 1):
                                if 0 <= nb_idx < len(lines):
                                    cand = lines[nb_idx]
                                    if (
                                        re.match(r"^[A-Za-z]", cand)
                                        and not _LAMPIRAN_LINE_RE.search(cand)
                                        and not _PERNYATAAN_END_RE.search(cand)
                                        and not _is_pernyataan_start_line(cand)
                                    ):
                                        adj_txt = cand
                                        adj_nb_idx = nb_idx
                                        break
                            if adj_txt:
                                matched_num = num
                                consumed_adj.add((p_idx, adj_nb_idx))
                                points_found[num] = {
                                    "number": num,
                                    "page": p_idx,
                                    "text": f"{num}. {adj_txt}"[:110],
                                }
                section_records.append({"page": p_idx, "line_idx": idx, "text": ln, "num": matched_num})

        # Pass 2: If Det missed a tiny 1-digit number box (e.g. "1." on small sans-serif scans)
        # while reading the exact canonical statement opening sentence verbatim, infer its slot from neighbors.
        if len(points_found) < 11:
            for s_idx, rec in enumerate(section_records):
                if (
                    rec["num"] is not None
                    or (rec["page"], rec["line_idx"]) in consumed_adj
                    or not _PERNYATAAN_OPENING_RE.match(rec["text"])
                ):
                    continue
                prev_n = next((section_records[k]["num"] for k in range(s_idx - 1, -1, -1) if section_records[k]["num"] is not None), None)
                next_n = next((section_records[k]["num"] for k in range(s_idx + 1, len(section_records)) if section_records[k]["num"] is not None), None)
                inferred: int | None = None
                if prev_n is None and next_n == 2:
                    inferred = 1
                elif prev_n is not None and next_n is not None and next_n == prev_n + 2 and 1 <= prev_n + 1 <= 11:
                    inferred = prev_n + 1
                elif prev_n == 10 and next_n is None:
                    inferred = 11
                elif prev_n is not None and 1 <= prev_n + 1 <= 11 and (prev_n + 1) not in points_found and (next_n is None or next_n > prev_n + 1):
                    inferred = prev_n + 1
                elif next_n is not None and 1 <= next_n - 1 <= 11 and (next_n - 1) not in points_found and (prev_n is None or prev_n < next_n - 1):
                    inferred = next_n - 1
                if inferred is not None and inferred not in points_found:
                    rec["num"] = inferred
                    points_found[inferred] = {
                        "number": inferred,
                        "page": rec["page"],
                        "text": rec["text"][:110],
                    }

    section_text = "\n".join(section_lines)
    section_low = section_text.lower()
    matched_phrases = sum(1 for pat in _SURAT_PERNYATAAN_RES if pat.search(section_low))
    has_phrase_11 = bool(_SURAT_PERNYATAAN_RES[-1].search(section_low))

    present_numbers = sorted(n for n in points_found if 1 <= n <= 11)
    extra_numbers = sorted(n for n in points_found if n >= 12)
    missing_numbers = [n for n in range(1, 12) if n not in points_found] if has_section else list(range(1, 12))
    butir_count = max(matched_phrases, len(present_numbers))
    complete = bool(has_section and not extra_numbers and (len(present_numbers) == 11 or matched_phrases == 11))

    return {
        "in_section": has_section,
        "present_numbers": present_numbers,
        "missing_numbers": missing_numbers,
        "extra_numbers": extra_numbers,
        "matched_phrases": matched_phrases,
        "has_phrase_11": has_phrase_11,
        "butir_count": butir_count,
        "complete": complete,
        "points": [points_found[n] for n in sorted(points_found)],
    }


def _build_transkrip_checks(
    doc_type: str,
    full_text: str,
    page_count: int,
    quality_summary: dict[str, Any],
    reference: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Structured checks consumed by extension auto-valid guard."""
    if doc_type not in ("transkrip_slta", "transkrip"):
        return {}
    non_slta_level, non_slta_matched = detect_non_slta_level(full_text) if doc_type == "transkrip_slta" else ("", "")
    lost_exc = _is_lost_doc_exception(full_text)
    skhu_label = ""
    if non_slta_level:
        title_ok, title_matched = False, ""
    else:
        title_ok, title_matched = detect_transkrip_title(full_text, doc_type=doc_type, page_count=page_count)
        if (
            doc_type == "transkrip_slta"
            and not title_ok
            and not lost_exc
            and not _SLTA_SKL_RE.search((full_text or "").lower())
        ):
            skhu_label = _detect_skhun_skhu_label(full_text, page_count=page_count)
    return {
        "title_ok": title_ok,
        "title_matched": title_matched,
        "skhu_detected": bool(skhu_label),
        "skhu_label": skhu_label,
        "non_slta_level": non_slta_level,
        "non_slta_matched": non_slta_matched,
        "bottom_stamp": bool(quality_summary.get("any_bottom_stamp")),
        "grayscale_bottom_stamp": bool(quality_summary.get("any_grayscale_bottom_stamp")),
        "transkrip_tte": bool(quality_summary.get("any_qr")),
        "legalisir_detected": bool(_LEGALISIR_RE.search(full_text or "")),
        "lost_doc_exception": lost_exc,
    }


def inspect_document_rules(
    doc_type: str,
    full_text: str,
    page_count: int,
    quality_summary: dict[str, Any],
    formasi: str = "Umum",
    precomputed_identity: dict[str, str] | None = None,
    surat_lamaran_auth: dict[str, Any] | None = None,
    page_texts: list[str] | None = None,
    pages_info: list[dict[str, Any]] | None = None,
    reference: dict[str, str] | None = None,
    pdf_sig_info: dict[str, Any] | None = None,
    akred_lookup_fn: Callable[..., dict[str, Any]] | None = None,
) -> list[dict[str, str]]:
    """Run deterministic Juknis 2026 checks on extracted text + image quality."""
    if doc_type == "transkrip":
        s1_findings, _, _ = evaluate_s1_transkrip_document(
            full_text=full_text,
            page_texts=page_texts or [],
            pages_info=pages_info or [],
            page_count=page_count,
            quality_summary=quality_summary,
            formasi=formasi,
            reference=reference,
            pdf_sig_info=pdf_sig_info,
            detect_title_fn=detect_transkrip_title,
            detect_qr_fn=lambda bgr: detect_qr_codes_fast(bgr, lower_only=False),
            skl_re=_SLTA_SKL_RE,
            legalisir_re=_LEGALISIR_RE,
            akred_lookup_fn=akred_lookup_fn,
        )
        return s1_findings

    findings: list[dict[str, str]] = []
    lower = full_text.lower()

    # General scan quality checks (applies to uploaded PDF documents, NOT e-KTP preview image)
    slta_lost_exception = doc_type == "transkrip_slta" and _is_lost_doc_exception(full_text)
    if doc_type != "ktp":
        if not quality_summary["any_color"]:
            if slta_lost_exception:
                findings.append({
                    "severity": "WARN",
                    "title": "Indikasi Berkas Hilang/Rusak (Fotokopi Legalisir + Kehilangan/Pengganti)",
                    "detail": (
                        "Sesuai Juknis Bab IV No. 3, kondisi hilang/rusak diperbolehkan bila lengkap: "
                        "(1) fotokopi ijazah/daftar nilai dilegalisasi, (2) surat keterangan kehilangan dari kepolisian, "
                        "dan (3) surat keterangan pengganti ber-kop resmi & TTD Kepala Sekolah. Cek visual!"
                    ),
                    "tms_id": "",
                })
            else:
                findings.append({
                    "severity": "TMS",
                    "title": "Terdeteksi Scan Hitam-Putih / Fotokopi",
                    "detail": f"Rasio piksel berwarna sangat rendah ({quality_summary['max_color_ratio']*100:.2f}%). Pastikan ini bukan fotokopi/scan hitam putih.",
                    "tms_id": "2d" if doc_type == "surat_lamaran" else "3d",
                })
        else:
            findings.append({
                "severity": "MS",
                "title": "Scan Berwarna Terdeteksi",
                "detail": f"Rasio piksel berwarna {quality_summary['max_color_ratio']*100:.2f}%.",
                "tms_id": "",
            })

        if quality_summary["all_blurry"]:
            findings.append({
                "severity": "WARN",
                "title": "Potensi Dokumen Buram",
                "detail": f"Skor ketajaman rendah ({quality_summary['min_blur_score']}). Cek keterbacaan secara visual.",
                "tms_id": "2b" if doc_type == "surat_lamaran" else "3a",
            })

    if doc_type == "ktp":
        ident = precomputed_identity if precomputed_identity is not None else extract_identity("ktp", full_text)
        parts = []
        if ident["nama"]:
            parts.append(f"Nama: {ident['nama']}")
        if ident["tempat_lahir"] or ident["tgl_lahir"]:
            ttl = ", ".join(x for x in (ident["tempat_lahir"], ident["tgl_lahir"]) if x)
            parts.append(f"TTL: {ttl}")
        if ident["nik"] or ident["tgl_lahir"]:
            findings.append({
                "severity": "MS",
                "title": f"OCR e-KTP Terbaca (NIK: {ident['nik'] or '-'})",
                "detail": " • ".join(parts) if parts else "Data identitas e-KTP terbaca.",
                "tms_id": "",
            })
        else:
            findings.append({
                "severity": "INFO",
                "title": "OCR e-KTP kurang jelas (pakai patokan data KTP SSCASN)",
                "detail": "Teks pada pratinjau e-KTP tidak terbaca penuh oleh OCR; cek visual foto e-KTP secara langsung.",
                "tms_id": "",
            })

    elif doc_type == "surat_lamaran":
        if page_count < 2:
            findings.append({
                "severity": "WARN",
                "title": f"Jumlah Halaman Hanya {page_count}",
                "detail": "Format baku Surat Lamaran + Surat Pernyataan SSCASN 2026 terdiri dari 2 halaman (11 butir pernyataan). Cek apakah halaman terpotong.",
                "tms_id": "2e",
            })
        else:
            findings.append({
                "severity": "MS",
                "title": f"Jumlah Halaman: {page_count} halaman",
                "detail": "Sesuai ekspektasi gabungan Surat Lamaran & Surat Pernyataan.",
                "tms_id": "",
            })

        tujuan_info = extract_surat_lamaran_tujuan(page_texts, full_text)
        tujuan_eval = evaluate_surat_lamaran_tujuan(tujuan_info, full_text)
        findings.append(tujuan_eval["finding"])

        pts_info = extract_surat_pernyataan_points(page_texts, full_text)
        butir_count = pts_info["butir_count"]
        present_nums = pts_info["present_numbers"]
        missing_nums = pts_info["missing_numbers"]
        extra_nums = pts_info["extra_numbers"]
        truncated_tail = (
            bool(present_nums)
            and 11 not in present_nums
            and (1 in present_nums or 2 in present_nums)
            and 4 <= max(present_nums) <= 10
            and not pts_info["has_phrase_11"]
        )
        is_rot180 = bool((surat_lamaran_auth or {}).get("is_rotated_180"))
        missing_gap = (
            len(present_nums) >= 4
            and bool(missing_nums)
            and pts_info["matched_phrases"] < 11
            and not (is_rot180 and len(missing_nums) == 1 and 11 in present_nums)
        )

        if extra_nums:
            extra_lbl = ", ".join(f"#{n}" for n in extra_nums[:4])
            findings.append({
                "severity": "WARN",
                "title": f"Terdeteksi Poin Tambahan ({extra_lbl}) pada Surat Pernyataan",
                "detail": "Format baku SSCASN 2026 hanya memiliki 11 butir pernyataan. Cek apakah ada poin ditambah/diubah (TMS 2e).",
                "tms_id": "2e",
            })
        elif (missing_gap or truncated_tail) and page_count >= 2:
            miss_lbl = ", ".join(f"#{n}" for n in missing_nums[:5])
            findings.append({
                "severity": "WARN",
                "title": f"Poin Pernyataan Tidak Lengkap ({len(present_nums)}/11 — Poin {miss_lbl} tidak terbaca)",
                "detail": f"Periksa visual apakah butir {miss_lbl} terhapus/terpotong atau sekadar terlewat OCR (TMS 2e).",
                "tms_id": "2e",
            })
        elif butir_count >= 6 and page_count >= 2:
            findings.append({
                "severity": "MS",
                "title": f"Struktur Pernyataan SSCASN Terdeteksi ({butir_count}/11 butir terbaca OCR)",
                "detail": "Format 2 halaman + 11 butir pernyataan SSCASN 2026 terkonfirmasi.",
                "tms_id": "",
            })
        else:
            findings.append({
                "severity": "WARN",
                "title": f"Hanya {butir_count}/11 Butir Pernyataan Terbaca",
                "detail": "Periksa apakah halaman pernyataan terpotong atau format tidak dari akun SSCASN 2026.",
                "tms_id": "2e",
            })

        reconstructed_p1 = ""
        if pages_info and pages_info[0].get("ocr_entries"):
            reconstructed_p1 = reconstruct_ocr_lines(pages_info[0]["ocr_entries"])
        lf_eval = evaluate_surat_lamaran_fields(
            full_text=full_text,
            reference=reference,
            reconstructed_text=reconstructed_p1,
        )
        if lf_eval["findings"]:
            findings.extend(lf_eval["findings"])

        if surat_lamaran_auth is not None:
            m_info = surat_lamaran_auth.get("meterai") or {}
            s_info = surat_lamaran_auth.get("signature") or {}
            if m_info.get("confidence") == "high":
                m_kind_label = "e-Meterai Rp10.000" if m_info.get("kind") == "e_meterai" else "Meterai Tempel Rp10.000"
                findings.append({
                    "severity": "MS",
                    "title": f"{m_kind_label} Terkonfirmasi",
                    "detail": f"Bukti terverifikasi di zona penandatanganan ({', '.join(m_info.get('evidence') or [])}).",
                    "tms_id": "",
                })
            else:
                findings.append({
                    "severity": "WARN",
                    "title": "Meterai / e-Meterai Belum Terkonfirmasi Akurat",
                    "detail": "Cek visual meterai tempel Rp10.000 atau e-meterai di area penandatanganan.",
                    "tms_id": "2j",
                })

            if s_info.get("confidence") == "high":
                s_kind_label = (
                    "Tanda Tangan Elektronik (TTE)"
                    if s_info.get("kind") == "tte"
                    else "Tanda Tangan Basah (Tinta Hitam)"
                )
                findings.append({
                    "severity": "MS",
                    "title": f"{s_kind_label} Terkonfirmasi",
                    "detail": "Tanda tangan pelamar terdeteksi jelas di zona penandatanganan.",
                    "tms_id": "",
                })
            elif s_info.get("ink_color") == "non_black":
                findings.append({
                    "severity": "WARN",
                    "title": "Indikasi Tanda Tangan Bukan Tinta Hitam",
                    "detail": "Sesuai Juknis 2026 (TMS 2i), tanda tangan basah wajib menggunakan pena bertinta hitam. Cek visual langsung.",
                    "tms_id": "2i",
                })
            else:
                findings.append({
                    "severity": "WARN",
                    "title": "Tanda Tangan Pelamar Tidak Terdeteksi / Kurang Jelas",
                    "detail": "Cek visual apakah pelamar sudah menandatangani Surat Lamaran dengan tinta hitam atau TTE.",
                    "tms_id": "2h",
                })
        else:
            has_meterai_text = bool(_METERAI_TEXT_RE.search(lower))
            if has_meterai_text or quality_summary["any_qr"] or quality_summary.get("any_meterai_patch"):
                findings.append({
                    "severity": "MS",
                    "title": "Indikasi Meterai / e-Meterai Terdeteksi",
                    "detail": (
                        "QR Code terdeteksi (kemungkinan e-meterai/TTE)."
                        if quality_summary["any_qr"]
                        else "Area/teks meterai terdeteksi. Pastikan TTD tinta hitam mengenai meterai tempel."
                    ),
                    "tms_id": "",
                })
            else:
                findings.append({
                    "severity": "WARN",
                    "title": "Meterai Tidak Terdeteksi Otomatis",
                    "detail": "Cek visual meterai tempel Rp10.000 atau e-meterai + tanda tangan tinta hitam.",
                    "tms_id": "2j",
                })

    elif doc_type == "transkrip_slta":
        non_slta_level, non_slta_matched = detect_non_slta_level(full_text)
        if non_slta_level:
            findings.append({
                "severity": "TMS",
                "title": f"BUKAN SLTA! Terdeteksi Dokumen {non_slta_level} ({non_slta_matched})",
                "detail": (
                    f"Dokumen yang diunggah merupakan jenjang {non_slta_level} (bukan SMA/SMK/MA/Paket C/SLTA Sederajat). "
                    "JANGAN centang Valid — pelamar SLTA wajib mengunggah Daftar Nilai / Transkrip Nilai asli jenjang SLTA/Sederajat (TMS 3p)."
                ),
                "tms_id": "3p",
            })
        elif _SLTA_SKL_RE.search(lower):
            findings.append({
                "severity": "TMS",
                "title": "Terdeteksi 'SKL / Sementara'",
                "detail": "Pelamar SLTA wajib mengunggah Daftar Nilai Kelulusan / Transkrip Nilai / Transkrip Nilai Rapor / Semester asli, bukan SKL.",
                "tms_id": "3f",
            })
        elif _SLTA_RAPOR_RE.search(lower) and not _SLTA_RAPOR_ALLOW_RE.search(lower):
            findings.append({
                "severity": "TMS",
                "title": "Terdeteksi Rapor (Bukan Daftar Nilai / Transkrip SLTA)",
                "detail": "Dokumen yang diunggah tampak seperti buku rapor, bukan Daftar Nilai / Transkrip Nilai / Transkrip Nilai Rapor / Semester SLTA resmi (TMS 3v).",
                "tms_id": "3v",
            })
        else:
            if _LEGALISIR_RE.search(full_text or ""):
                if slta_lost_exception:
                    if quality_summary["any_color"]:
                        findings.append({
                            "severity": "WARN",
                            "title": "Indikasi Berkas Hilang/Rusak (Fotokopi Legalisir + Kehilangan/Pengganti)",
                            "detail": (
                                "Sesuai Juknis Bab IV No. 3, cek kelengkapan 3 dokumen wajib: fotokopi ijazah/daftar nilai "
                                "dilegalisasi, surat keterangan kehilangan kepolisian, dan surat keterangan pengganti "
                                "ber-kop resmi & TTD Kepala Sekolah."
                            ),
                            "tms_id": "",
                        })
                else:
                    findings.append({
                        "severity": "WARN",
                        "title": "Terdeteksi Indikasi Legalisir / Fotokopi",
                        "detail": "Terbaca kata legalisir/fotokopi/sesuai aslinya. Pastikan dokumen adalah scan asli berwarna, bukan fotokopi legalisir (kecuali kondisi hilang/rusak dengan suket kehilangan & pengganti).",
                        "tms_id": "3d",
                    })

            if _SLTA_SLN_FOREIGN_RE.search(lower) and not _SLTA_KW_RE.search(lower) and "penyetaraan" not in lower:
                findings.append({
                    "severity": "WARN",
                    "title": "Indikasi Lulusan Sekolah Luar Negeri (SLTA) Tanpa Penyetaraan",
                    "detail": "Sesuai Juknis Bab IV No. 3, lulusan sekolah luar negeri (SLTA) wajib melampirkan dokumen penyetaraan ijazah dari kementerian bidang pendidikan dasar & menengah (TMS 3u).",
                    "tms_id": "3u",
                })

            title_ok, title_matched = detect_transkrip_title(full_text, doc_type="transkrip_slta", page_count=page_count)
            skhu_label = (
                _detect_skhun_skhu_label(full_text, page_count=page_count)
                if (not title_ok and not slta_lost_exception)
                else ""
            )
            if title_ok:
                findings.append({
                    "severity": "MS",
                    "title": f"Judul Dokumen Sesuai ({title_matched})",
                    "detail": f"Judul '{title_matched}' terbaca di bagian atas dokumen (Daftar Nilai / Transkrip Nilai SLTA).",
                    "tms_id": "",
                })
            elif skhu_label:
                findings.append({
                    "severity": "TMS",
                    "title": f"Terdeteksi '{skhu_label}' — Bukan Transkrip / Daftar Nilai (TMS 3o)",
                    "detail": (
                        f"Dokumen berjudul {skhu_label} / Surat Keterangan tanpa judul 'Transkrip...' atau 'Daftar Nilai' "
                        "tidak memenuhi syarat untuk pelamar SLTA (SKHU/SKHUN/SK tidak ditoleransi — TMS 3o)."
                    ),
                    "tms_id": "3o",
                })
            else:
                findings.append({
                    "severity": "WARN",
                    "title": "Judul 'Transkrip Nilai / Daftar Nilai' Tidak Terbaca",
                    "detail": "Pastikan dokumen yang diunggah berjudulkan Transkrip Nilai atau Daftar Nilai asli (SKHU/SKHUN/SKL tidak diterima).",
                    "tms_id": "",
                })

            if quality_summary.get("any_bottom_stamp"):
                findings.append({
                    "severity": "MS",
                    "title": "Cap Stempel Bagian Bawah Terdeteksi",
                    "detail": "Terdeteksi cap stempel berwarna di bagian bawah dokumen (pengesahan sekolah/pejabat).",
                    "tms_id": "",
                })
            elif quality_summary.get("any_qr"):
                findings.append({
                    "severity": "MS",
                    "title": "Pengesahan Barcode / QR Digital (TTE) Terdeteksi",
                    "detail": "Terdeteksi barcode/QR tanda tangan elektronik (TTE) — dinyatakan MS walau tanpa cap stempel basah.",
                    "tms_id": "",
                })
            else:
                findings.append({
                    "severity": "WARN",
                    "title": "Cap Stempel / TTE Bagian Bawah Tidak Terdeteksi",
                    "detail": "Tidak ditemukan cap stempel maupun barcode/QR TTE. Cek visual pengesahan Kepala Sekolah di bagian bawah dokumen (TMS 3i).",
                    "tms_id": "3i",
                })

    elif doc_type == "akreditasi":
        ak_texts = page_texts if page_texts else [full_text]
        ref = reference or {}
        ref_prodi_ak = (ref.get("prodi") or "").strip()
        ref_pt_ak = (ref.get("perguruan_tinggi") or "").strip()
        ak_info = analyze_accreditation(
            akred_texts=ak_texts,
            full_text=full_text,
            page_count=page_count,
            tgl_lulus=(ref.get("tgl_lulus") or "").strip(),
            tahun_lulus=(ref.get("tahun_lulus") or "").strip(),
            ref_prodi=ref_prodi_ak,
            ref_pt=ref_pt_ak,
        )
        if ak_info.get("akred_pt_checked") and ak_info.get("akred_pt_matches_ref") is False:
            findings.append({
                "severity": "WARN",
                "title": f"Kampus pada Akreditasi Berbeda: \"{ak_info.get('akred_pt_found') or '-'}\" vs SSCASN \"{ref_pt_ak}\"",
                "detail": "Pastikan bukti Akreditasi yang dilampirkan sesuai dengan Perguruan Tinggi pelamar (cek TMS 4a).",
                "tms_id": "4a",
            })
        if ak_info.get("akred_prodi_checked") and ak_info.get("akred_prodi_matches_ref") is False:
            findings.append({
                "severity": "WARN",
                "title": f"Prodi pada Akreditasi Berbeda: \"{ak_info.get('akred_prodi_found') or '-'}\" vs SSCASN \"{ref_prodi_ak}\"",
                "detail": "Pastikan bukti Akreditasi Program Studi sesuai dengan Program Studi yang dilamar (cek TMS 4d).",
                "tms_id": "4d",
            })
        has_a_unggul = bool(re.search(r"\bunggul\b|(?:peringkat|terakreditasi|akreditasi)\s*[:\-]?\s*a\b|\|\s*a\s*\|", lower))
        has_non_a_grade = bool(
            re.search(
                r"baik\s+sekali|(?:peringkat|terakreditasi|akreditasi)\s*[:\-]?\s*(?:baik\b|[bc]\b)|\|\s*(?:baik|[bc])\s*\|",
                lower,
            )
        )
        has_source = ak_info["source_ok"] or bool(
            re.search(r"ban[\s\-]*pt|lam[\s\-]*|bianglala|pddikti|kemendiktisaintek|kemdiktisaintek|dikti", lower)
        )
        findings.append({
            "severity": "MS" if has_source else "WARN",
            "title": "Sumber Resmi BAN-PT / LAM-PT / PDDIKTI Terbaca" if has_source else "Sumber BAN-PT/LAM-PT/PDDIKTI Tidak Terbaca Otomatis",
            "detail": "Cek masa berlaku akreditasi mencakup tanggal kelulusan (ingat toleransi jeda akreditasi).",
            "tms_id": "" if has_source else "4c",
        })
        if ak_info["validity_status"] in ("same_year", "expired_or_mismatch", "unverified"):
            pt_info_ak = classify_pt_status(ref_pt=ref_pt_ak, doc_text=full_text)
            recheck_ak = recheck_accreditation_validity_online(
                v_status=ak_info["validity_status"],
                akred_info=ak_info,
                pt_info=pt_info_ak,
                pt_name=ref_pt_ak or ak_info.get("akred_pt_found") or "",
                prodi_name=ref_prodi_ak or ak_info.get("akred_prodi_found") or "",
                tgl_lulus=(ref.get("tgl_lulus") or "").strip(),
                tahun_lulus=(ref.get("tahun_lulus") or "").strip(),
                formasi=formasi,
                has_negation=has_explicit_inline_akred_negation(full_text),
                ak_warn_4b="4b",
                akred_lookup_fn=akred_lookup_fn,
            )
            findings.append(recheck_ak["finding"])
        if formasi == "Cum Laude":
            if has_a_unggul and not has_non_a_grade:
                findings.append({
                    "severity": "MS",
                    "title": "Peringkat A / Unggul Terdeteksi (Cum Laude)",
                    "detail": "Pastikan KEDUA-DUANYA (Perguruan Tinggi DAN Program Studi) berakreditasi A atau Unggul pada tahun kelulusan.",
                    "tms_id": "",
                })
            else:
                findings.append({
                    "severity": "WARN",
                    "title": "Cek Ketat Akreditasi Cum Laude (Wajib A / Unggul)",
                    "detail": "Terdeteksi peringkat selain A/Unggul (misal Baik/Baik Sekali/B/C) atau belum terbaca jelas. PT & Prodi keduanya WAJIB A/Unggul (TMS 5c).",
                    "tms_id": "5c",
                })
            if not (ak_info["has_pt"] and ak_info["has_prodi"]):
                findings.append({
                    "severity": "WARN",
                    "title": "Cek Kelengkapan PT & Prodi Cum Laude (Wajib Keduanya A/Unggul)",
                    "detail": "Khusus Formasi Cum Laude, bukti Akreditasi Perguruan Tinggi DAN Program Studi WAJIB keduanya dilampirkan (terpisah dari transkrip).",
                    "tms_id": "5c",
                })

    elif doc_type == "disabilitas":
        is_gov_rs = bool(
            re.search(
                r"rsud|rsup|rumah\s+sakit\s+umum\s+daerah|rumah\s+sakit\s+umum\s+pusat|pemerintah|puskesmas|faskes\s+pemerintah|tni|polri|bhayangkara|rspad|rumkit|rs\s+tk\.|rs\s+al\b|rs\s+au\b|rs\s+ad\b|rsj|rumah\s+sakit\s+jiwa",
                lower,
            )
        )
        is_invalid_issuer = bool(re.search(r"klinik|swasta", lower))
        if is_gov_rs:
            findings.append({
                "severity": "MS",
                "title": "Penerbit RS/Faskes Pemerintah atau TNI-Polri Terdeteksi",
                "detail": "Sesuai Juknis Bab IV No. 6 (RS/Faskes Pemerintah atau RS TNI/Polri).",
                "tms_id": "",
            })
        elif is_invalid_issuer:
            findings.append({
                "severity": "TMS",
                "title": "Terdeteksi Penerbit Bukan RS/Faskes Pemerintah (Klinik/RS Swasta)",
                "detail": "Surat keterangan wajib diterbitkan RS/Faskes Pemerintah atau RS TNI/Polri.",
                "tms_id": "6b",
            })
        else:
            findings.append({
                "severity": "WARN",
                "title": "Penerbit RS/Faskes Tidak Terbaca Otomatis",
                "detail": "Pastikan diterbitkan RS/Faskes Pemerintah atau RS TNI/Polri.",
                "tms_id": "6b",
            })

        # 6d: Jenis disabilitas wajib Disabilitas Fisik (UU No. 8/2016)
        has_fisik = bool(
            re.search(r"disabilitas\s+fisik|tuna\s*daksa|uu\s*(?:no\.?|nomor)?\s*8\s*(?:tahun\s*)?/?\s*2016", lower)
        )
        has_non_fisik = bool(
            re.search(
                r"disabilitas\s+(?:mental|intelektual|sensorik|ganda|netra|rungu|wicara)|"
                r"tuna\s*(?:rungu|netra|wicara|grahita|laras)|skizofrenia|autis|bipolar",
                lower,
            )
        )
        if has_non_fisik and not has_fisik:
            findings.append({
                "severity": "WARN",
                "title": "Indikasi Disabilitas Non-Fisik (Wajib Disabilitas Fisik UU 8/2016)",
                "detail": "Sesuai Juknis Bab IV No. 6, jenis disabilitas yang dipersyaratkan adalah Disabilitas Fisik (UU No. 8/2016). Cek visual (TMS 6d).",
                "tms_id": "6d",
            })
        elif has_fisik:
            findings.append({
                "severity": "MS",
                "title": "Jenis Disabilitas Fisik Terdeteksi",
                "detail": "Keterangan Disabilitas Fisik / UU No. 8/2016 terbaca pada surat keterangan.",
                "tms_id": "",
            })
        else:
            findings.append({
                "severity": "WARN",
                "title": "Keterangan 'Disabilitas Fisik' Belum Terbaca",
                "detail": "Pastikan surat keterangan secara tegas menerangkan jenis Disabilitas Fisik sesuai UU No. 8/2016 (TMS 6d/6g).",
                "tms_id": "6d",
            })

        # 6f: Kemandirian pelaksanaan pekerjaan tanpa bantuan orang lain / alat bantu khusus
        sanitized_mandiri = re.sub(
            r"(?:tanpa\s+(?:menggunakan\s+|memakai\s+)?(?:alat\s+bantu(?:\s+khusus)?|bantuan\s+orang\s+lain|pendamping(?:an)?|tongkat|kursi\s+roda|kruk)|"
            r"tidak\s+(?:memerlukan|membutuhkan|butuh|perlu|menggunakan|memakai)\s+(?:bantuan(?:\s+orang\s+lain)?|pendamping(?:an)?|alat\s+bantu(?:\s+khusus)?|tongkat|kursi\s+roda|kruk)[^.;\n]*)",
            " ",
            lower,
        )
        has_dependence = bool(
            re.search(
                r"memerlukan\s+bantuan|membutuhkan\s+bantuan|butuh\s+bantuan|tidak\s+mandiri|"
                r"menggunakan\s+(?:alat\s+bantu|tongkat|kursi\s+roda|kruk)|dengan\s+(?:alat\s+bantu|kursi\s+roda|tongkat)|"
                r"harus\s+dibantu|perlu\s+(?:pendamping|bantuan)",
                sanitized_mandiri,
            )
        )
        has_mandiri = bool(
            re.search(
                r"\bmandiri\b|tanpa\s+(?:bantuan\s+orang\s+lain|alat\s+bantu)|"
                r"tidak\s+(?:memerlukan|membutuhkan|butuh|perlu)\s+bantuan|"
                r"tidak\s+(?:menggunakan|memakai)\s+(?:alat\s+bantu|kursi\s+roda|tongkat)|"
                r"mampu\s+melaksanakan\s+(?:aktivitas|pekerjaan)",
                lower,
            )
        )
        if has_dependence:
            findings.append({
                "severity": "WARN",
                "title": "Indikasi Memerlukan Bantuan / Alat Bantu Khusus (Cek Kemandirian 6f)",
                "detail": "Sesuai Juknis Bab IV No. 6, pelamar wajib mampu melaksanakan pekerjaan secara mandiri tanpa bantuan orang lain atau alat bantu khusus (TMS 6e/6f).",
                "tms_id": "6f",
            })
        elif has_mandiri:
            findings.append({
                "severity": "MS",
                "title": "Kriteria Kemandirian (Mandiri / Tanpa Alat Bantu) Terdeteksi",
                "detail": "Keterangan kemampuan aktivitas mandiri terbaca pada surat keterangan dokter.",
                "tms_id": "",
            })
        else:
            findings.append({
                "severity": "INFO",
                "title": "Keterangan Kemandirian Belum Terbaca — Cek Visual",
                "detail": "Pastikan surat menerangkan pelamar mampu beraktivitas mandiri tanpa bantuan orang lain/alat bantu khusus (TMS 6e/6f).",
                "tms_id": "",
            })

    elif doc_type == "oap":
        has_dukcapil = bool(re.search(r"disdukcapil|kependudukan\s+dan\s+pencatatan\s+sipil|catatan\s+sipil|akta\s+kelahiran", lower))
        has_non_dukcapil_birth = not has_dukcapil and bool(re.search(r"\bbidan\b|puskesmas|rumah\s+sakit", lower))
        has_oap_letter = bool(
            re.search(
                r"orang\s+asli\s+papua|suku\s+asli\s+papua|majelis\s+rakyat\s+papua|\bmrp\b|kepala\s+suku|kepala\s+kampung|lurah|kepala\s+desa",
                lower,
            )
        )
        findings.append({
            "severity": "MS" if has_dukcapil else "WARN",
            "title": (
                "Akta Kelahiran / Disdukcapil Terdeteksi"
                if has_dukcapil
                else ("Indikasi Surat Lahir Non-Disdukcapil (Bidan/Puskesmas/RS)" if has_non_dukcapil_birth else "Akta Disdukcapil Belum Terdeteksi")
            ),
            "detail": "Pastikan diterbitkan Disdukcapil (bukan hanya surat lahir bidan/puskesmas/RS), dan nama pelamar & ortu konsisten.",
            "tms_id": "" if has_dukcapil else "8f",
        })
        findings.append({
            "severity": "MS" if has_oap_letter else "WARN",
            "title": "Surat Keterangan OAP Terdeteksi" if has_oap_letter else "Surat Keterangan OAP Belum Terdeteksi",
            "detail": "Wajib dari Lurah/Kepala Desa/Kepala Kampung/Kepala Suku/Ketua MRP menerangkan garis keturunan ayah/ibu suku asli Papua.",
            "tms_id": "" if has_oap_letter else "8b",
        })

        # 8b: Garis keturunan ayah/ibu suku asli Papua pada Suket OAP
        if has_oap_letter:
            oap_pages = [
                pt for pt in (page_texts or [full_text])
                if re.search(r"orang\s+asli\s+papua|suku\s+asli\s+papua|kepala\s+suku|kepala\s+kampung|lurah|kepala\s+desa|\bmrp\b", (pt or "").lower())
            ]
            oap_scope_low = "\n".join(oap_pages).lower() if oap_pages else lower
            has_lineage = bool(
                re.search(
                    r"(?:garis\s+keturunan|keturunan|orang\s+tua|\bayah\b|\bibu\b).{0,80}(?:papua|suku\s+asli)|"
                    r"(?:papua|suku\s+asli).{0,80}(?:garis\s+keturunan|keturunan|orang\s+tua|\bayah\b|\bibu\b)",
                    oap_scope_low,
                    re.DOTALL,
                )
            )
            if has_lineage:
                findings.append({
                    "severity": "MS",
                    "title": "Keterangan Garis Keturunan Asli Papua Terbaca",
                    "detail": "Frasa garis keturunan ayah/ibu suku asli Papua terbaca pada Surat Keterangan OAP.",
                    "tms_id": "",
                })
            else:
                findings.append({
                    "severity": "WARN",
                    "title": "Keterangan Garis Keturunan Ayah/Ibu Asli Papua Belum Terbaca",
                    "detail": "Sesuai Juknis Bab IV No. 7, Suket OAP wajib menerangkan garis keturunan ayah dan/atau ibu suku asli Papua (TMS 8b).",
                    "tms_id": "8b",
                })

        # 8g: Konsistensi nama orang tua (ayah/ibu) antara Suket OAP vs Akta Kelahiran
        if page_texts and len(page_texts) >= 2:
            def _extract_parents(txt_p: str) -> dict[str, str]:
                res_p = {"ayah": "", "ibu": ""}
                m_pair = re.search(
                    r"anak\s+(?:ke\w+\s+)?(?:laki[\-\s]*laki\s+|perempuan\s+)?dari\s+(?:pasangan\s+)?(?:ayah\s+)?([A-Za-z][A-Za-z\s.']{2,38}?)\s+dan\s+(?:ibu\s+)?([A-Za-z][A-Za-z\s.']{2,38}?)(?:[.,;\n]|$)",
                    txt_p or "",
                    re.IGNORECASE,
                )
                if m_pair:
                    res_p["ayah"] = _clean_ocr_val(m_pair.group(1))
                    res_p["ibu"] = _clean_ocr_val(m_pair.group(2))
                for role in ("ayah", "ibu"):
                    if res_p[role]:
                        continue
                    m_r = re.search(
                        rf"(?:nama\s+)?{role}\s*[:;=]\s*([A-Za-z][A-Za-z\s.']{{2,42}}?)(?:\n|nama\s+(?:ibu|ayah)|$)",
                        txt_p or "",
                        re.IGNORECASE,
                    )
                    if m_r:
                        cand = _clean_ocr_val(m_r.group(1))
                        if not _looks_like_non_name(cand):
                            res_p[role] = cand
                return res_p

            suket_parents = {"ayah": "", "ibu": ""}
            akta_parents = {"ayah": "", "ibu": ""}
            for pt in page_texts:
                pt_l = (pt or "").lower()
                is_ak = bool(re.search(r"akta\s+kelahiran|disdukcapil|pencatatan\s+sipil|catatan\s+sipil", pt_l))
                is_sk = bool(re.search(r"orang\s+asli\s+papua|suku\s+asli\s+papua|kepala\s+suku|kepala\s+kampung|lurah|kepala\s+desa|\bmrp\b", pt_l))
                ext = _extract_parents(pt)
                if is_ak and not is_sk:
                    for k in ("ayah", "ibu"):
                        if ext[k] and not akta_parents[k]:
                            akta_parents[k] = ext[k]
                elif is_sk and not is_ak:
                    for k in ("ayah", "ibu"):
                        if ext[k] and not suket_parents[k]:
                            suket_parents[k] = ext[k]

            mismatches_p: list[str] = []
            matched_p: list[str] = []
            for role, lbl in (("ayah", "Ayah"), ("ibu", "Ibu")):
                if suket_parents[role] and akta_parents[role]:
                    if _names_match(suket_parents[role], akta_parents[role]):
                        matched_p.append(f"{lbl}: {suket_parents[role]}")
                    else:
                        mismatches_p.append(f"{lbl} (Suket: \"{suket_parents[role]}\" ≠ Akta: \"{akta_parents[role]}\")")
            if mismatches_p:
                findings.append({
                    "severity": "WARN",
                    "title": f"Beda Nama Orang Tua Suket OAP vs Akta: {'; '.join(mismatches_p)}",
                    "detail": "Sesuai Juknis Bab IV No. 7 (TMS 8g), nama pelamar & nama orang tua pada Akta Kelahiran wajib konsisten dengan Surat Keterangan OAP.",
                    "tms_id": "8g",
                })
            elif matched_p:
                findings.append({
                    "severity": "MS",
                    "title": f"Nama Orang Tua Konsisten ({' • '.join(matched_p)})",
                    "detail": "Nama orang tua pada Surat Keterangan OAP cocok dengan Akta Kelahiran.",
                    "tms_id": "",
                })

    return findings


def _detect_doc_type(doc_type: str, full_text: str) -> str:
    if doc_type != "auto":
        return doc_type
    low = full_text.lower()
    if "surat lamaran" in low or "dengan ini saya menyatakan" in low:
        return "surat_lamaran"
    if "kartu tanda penduduk" in low or ("nik" in low and "kewarganegaraan" in low):
        return "ktp"
    if "transkrip" in low or "transkip" in low or "indeks prestasi" in low or "daftar nilai" in low:
        return "transkrip"
    if "akreditasi" in low or "ban-pt" in low or "bianglala" in low:
        return "akreditasi"
    if "disabilitas" in low:
        return "disabilitas"
    if "orang asli papua" in low or "akta kelahiran" in low:
        return "oap"
    return doc_type


_BIRTH_DATE_LABEL_RE = re.compile(r"\b(?:lahir|ttl|t\.t\.l|born)\b|tgl\.?\s*lahir", re.IGNORECASE)


def _skip_tier2_for_slta_no_ttl_label(
    detected_type: str,
    identity: dict[str, str],
    mean_score: float,
    min_boxes: int,
    full_text: str,
) -> bool:
    """Daftar Nilai SLTA (back of Ijazah) often prints no birth date at all; skip Tier-2 when scan is already crisp
    with Name parsed and zero birth-date label cues in Tier-1 text."""
    return (
        detected_type == "transkrip_slta"
        and bool(identity.get("nama"))
        and mean_score >= 0.90
        and min_boxes >= 25
        and bool(full_text)
        and not _BIRTH_DATE_LABEL_RE.search(full_text)
    )


_TIER2_TMS_RECHECK_IDS = ("2g", "2o", "3f", "3g", "3k", "3o", "3p", "3v", "4a", "4b", "5a", "6b")


def _needs_precision_recheck(
    detected_type: str,
    had_scanned_pages: bool,
    mean_score: float,
    min_boxes: int,
    findings: list[dict[str, str]],
    identity: dict[str, str],
    cross_check: dict[str, Any],
    surat_lamaran_auth: dict[str, Any] | None = None,
    full_text: str = "",
    page_count: int = 0,
) -> bool:
    """Decide whether Tier-1 fast OCR should automatically escalate to Tier-2 (PP-OCRv5 Latin + 180° cls)."""
    if not had_scanned_pages:
        return False

    # 1. Low OCR confidence or very sparse boxes (catches blurry, skewed, or 180° upside-down scans!)
    if mean_score < 0.74 or min_boxes < 4:
        return True

    # 2. Any identity mismatch against e-KTP reference — double-check before warning user!
    if cross_check.get("has_mismatch"):
        return True

    # 3. Any text-based TMS finding — ALWAYS double-check with 99.86% model before flagging TMS!
    #    Includes 1-page S-1 Transkrip TMS 4a so small inline "Terakreditasi" / BAN-PT notes are never missed.
    tms_recheck_ids = _TIER2_TMS_RECHECK_IDS
    if any(f.get("severity") == "TMS" and f.get("tms_id") in tms_recheck_ids for f in findings):
        return True

    # 4. Critical identity fields failed to parse
    if detected_type == "ktp" and (not identity["nik"] or not identity["tgl_lahir"] or not identity["nama"]):
        return True
    if detected_type == "transkrip_slta":
        if not identity["nama"]:
            return True
        if not identity["tgl_lahir"] and not _skip_tier2_for_slta_no_ttl_label(
            detected_type, identity, mean_score, min_boxes, full_text
        ):
            return True
    if detected_type == "transkrip" and (not identity["tgl_lahir"] or not identity["nama"]):
        return True
    if detected_type == "surat_lamaran" and (not identity["nik"] or not identity["tgl_lahir"]):
        return True

    # 4b. Surat Lamaran failed to anchor signature zone (e.g. 180° rotated or faint "Hormat saya")
    if detected_type == "surat_lamaran" and surat_lamaran_auth is not None and not surat_lamaran_auth.get("roi_anchored"):
        return True

    # 5. Key rule WARN that might be caused by fast-tier OCR miss
    # Note: missing bottom_stamp / missing wet signature is OpenCV (not OCR), so do NOT escalate Tier-2 for it.
    for f in findings:
        if f.get("severity") != "WARN":
            continue
        title = f.get("title", "")
        if detected_type == "surat_lamaran" and (
            "Butir Pernyataan" in title
            or "Poin Pernyataan" in title
            or "Poin Tambahan" in title
            or "Kementerian Hukum" in title
            or f.get("tms_id") in ("2f", "2g", "2e")
        ):
            return True
        if detected_type == "transkrip_slta" and ("Judul 'Transkrip Nilai" in title or "Indikasi Legalisir" in title):
            return True
        if detected_type == "transkrip" and (
            "IPK Tidak Terbaca" in title
            or "Judul 'Transkrip Nilai" in title
            or "Indikasi Legalisir" in title
            or f.get("tms_id") in ("3l", "3m")
            or "Halaman Akreditasi PT & Prodi Tidak Terbaca" in title
            or "Baru Terdeteksi Akreditasi" in title
            or "PTS Tanpa SS Akreditasi" in title
            or "Bukti Akreditasi Tidak Terbaca" in title
        ):
            return True

    return False


def _get_precision_recheck_reasons(
    detected_type: str,
    had_scanned_pages: bool,
    mean_score: float,
    min_boxes: int,
    findings: list[dict[str, str]],
    identity: dict[str, str],
    cross_check: dict[str, Any],
    surat_lamaran_auth: dict[str, Any] | None = None,
    full_text: str = "",
    page_count: int = 0,
) -> list[str]:
    """Pure diagnostic helper: list all Tier-2 escalation reasons (mirrors _needs_precision_recheck)."""
    if not had_scanned_pages:
        return []
    reasons: list[str] = []
    if mean_score < 0.74:
        reasons.append("low_score")
    if min_boxes < 4:
        reasons.append("sparse_boxes")
    if cross_check.get("has_mismatch"):
        reasons.append("cross_mismatch")
    tms_recheck_ids = _TIER2_TMS_RECHECK_IDS
    tms_hits = [
        f.get("tms_id", "")
        for f in findings
        if f.get("severity") == "TMS" and f.get("tms_id") in tms_recheck_ids
    ]
    if tms_hits:
        reasons.append("tms_text:" + ",".join(sorted(set(tms_hits))))
    if detected_type == "ktp":
        missing = [k for k in ("nik", "tgl_lahir", "nama") if not identity.get(k)]
        if missing:
            reasons.append("missing_id:" + ",".join(missing))
    elif detected_type == "transkrip_slta":
        missing = []
        if not identity.get("tgl_lahir") and not _skip_tier2_for_slta_no_ttl_label(
            detected_type, identity, mean_score, min_boxes, full_text
        ):
            missing.append("tgl_lahir")
        if not identity.get("nama"):
            missing.append("nama")
        if missing:
            reasons.append("missing_id:" + ",".join(missing))
    elif detected_type == "transkrip":
        missing = [k for k in ("tgl_lahir", "nama") if not identity.get(k)]
        if missing:
            reasons.append("missing_id:" + ",".join(missing))
    elif detected_type == "surat_lamaran":
        missing = [k for k in ("nik", "tgl_lahir") if not identity.get(k)]
        if missing:
            reasons.append("missing_id:" + ",".join(missing))
    if detected_type == "surat_lamaran" and surat_lamaran_auth is not None and not surat_lamaran_auth.get("roi_anchored"):
        reasons.append("roi_unanchored")
    for f in findings:
        if f.get("severity") != "WARN":
            continue
        title = f.get("title", "")
        if detected_type == "surat_lamaran":
            if "Butir Pernyataan" in title or "Poin Pernyataan" in title or "Poin Tambahan" in title:
                reasons.append("warn_pernyataan")
            elif "Kementerian Hukum" in title:
                reasons.append("warn_tujuan")
            elif f.get("tms_id") in ("2f", "2g", "2e"):
                reasons.append(f"warn_tms_{f.get('tms_id')}")
        elif detected_type == "transkrip_slta":
            if "Judul 'Transkrip Nilai" in title:
                reasons.append("warn_judul_transkrip")
            elif "Indikasi Legalisir" in title:
                reasons.append("warn_legalisir")
        elif detected_type == "transkrip":
            if "IPK Tidak Terbaca" in title:
                reasons.append("warn_ipk")
            elif "Judul 'Transkrip Nilai" in title:
                reasons.append("warn_judul_transkrip")
            elif "Indikasi Legalisir" in title:
                reasons.append("warn_legalisir")
            elif f.get("tms_id") in ("3l", "3m"):
                reasons.append(f"warn_ak_{f.get('tms_id')}")
            elif "Halaman Akreditasi PT & Prodi Tidak Terbaca" in title or "Baru Terdeteksi Akreditasi" in title:
                reasons.append("warn_akreditasi_page")
    return list(dict.fromkeys(reasons))


def _select_precision_recheck_pages(
    detected_type: str,
    pages_info: list[dict[str, Any]],
    page_texts: list[str],
    had_scanned_pages: bool,
    mean_score: float,
    min_boxes: int,
    findings: list[dict[str, str]],
    identity: dict[str, str],
    cross_check: dict[str, Any],
    surat_lamaran_auth: dict[str, Any] | None = None,
    full_text: str = "",
    page_count: int = 0,
) -> list[int]:
    """Select ONLY the scanned page indices that truly need Tier-2 precision re-OCR."""
    if not _needs_precision_recheck(
        detected_type=detected_type,
        had_scanned_pages=had_scanned_pages,
        mean_score=mean_score,
        min_boxes=min_boxes,
        findings=findings,
        identity=identity,
        cross_check=cross_check,
        surat_lamaran_auth=surat_lamaran_auth,
        full_text=full_text,
        page_count=page_count,
    ):
        return []

    scanned_indices = [idx for idx, p in enumerate(pages_info) if p.get("needs_ocr")]
    if len(scanned_indices) <= 1:
        return scanned_indices

    # Text-based TMS findings always re-verify all scanned pages for maximum safety
    if any(f.get("severity") == "TMS" and f.get("tms_id") in _TIER2_TMS_RECHECK_IDS for f in findings):
        return scanned_indices

    selected: set[int] = set()

    # Always include any scanned page with low confidence or sparse boxes (blurry/faint/rotated)
    for idx in scanned_indices:
        p_score = float(pages_info[idx].get("ocr_score", 1.0))
        p_boxes = int(pages_info[idx].get("ocr_boxes", 999))
        if p_score < 0.80 or p_boxes < 4:
            selected.add(idx)

    if detected_type == "surat_lamaran":
        has_content_warn = any(
            f.get("severity") == "WARN"
            and (
                "Butir Pernyataan" in f.get("title", "")
                or "Poin Pernyataan" in f.get("title", "")
                or "Poin Tambahan" in f.get("title", "")
                or "Kementerian Hukum" in f.get("title", "")
                or f.get("tms_id") in ("2f", "2g", "2e")
            )
            for f in findings
        )
        if has_content_warn:
            return scanned_indices
        if cross_check.get("has_mismatch") or not identity.get("nik") or not identity.get("tgl_lahir"):
            selected.add(scanned_indices[0])
        if surat_lamaran_auth is not None and not surat_lamaran_auth.get("roi_anchored"):
            selected.add(scanned_indices[-1])
        return sorted(selected) if selected else scanned_indices

    if detected_type == "transkrip":
        cls_info = classify_transkrip_pages(page_texts) if page_texts else {}
        tr_pages = [i for i in (cls_info.get("transkrip_pages") or []) if i in scanned_indices]
        ak_pages = [i for i in (cls_info.get("akreditasi_pages") or []) if i in scanned_indices]
        other_pages = [i for i in scanned_indices if i not in tr_pages]

        needs_identity_recheck = bool(cross_check.get("has_mismatch")) or not identity.get("tgl_lahir") or not identity.get("nama")
        needs_ipk_or_footer_recheck = any(
            f.get("severity") == "WARN"
            and (
                "IPK Tidak Terbaca" in f.get("title", "")
                or "Judul 'Transkrip Nilai" in f.get("title", "")
                or "Indikasi Legalisir" in f.get("title", "")
            )
            for f in findings
        )
        needs_ak_recheck = any(
            f.get("severity") == "WARN"
            and (
                f.get("tms_id") in ("3l", "3m")
                or "Halaman Akreditasi PT & Prodi Tidak Terbaca" in f.get("title", "")
                or "Baru Terdeteksi Akreditasi" in f.get("title", "")
                or "PTS Tanpa SS Akreditasi" in f.get("title", "")
                or "Bukti Akreditasi Tidak Terbaca" in f.get("title", "")
            )
            for f in findings
        )

        if needs_identity_recheck or needs_ipk_or_footer_recheck:
            if tr_pages:
                # Header/identity lives on first transkrip page; IPK/footer lives on first or last transkrip page.
                selected.add(tr_pages[0])
                if needs_ipk_or_footer_recheck:
                    selected.add(tr_pages[-1])
                for i in tr_pages[1:]:
                    if float(pages_info[i].get("ocr_score", 1.0)) < 0.88:
                        selected.add(i)
            else:
                selected.add(scanned_indices[0])
                if needs_ipk_or_footer_recheck:
                    selected.add(scanned_indices[-1])

        if needs_ak_recheck:
            if ak_pages:
                selected.update(ak_pages)
            elif other_pages:
                selected.update(other_pages)
            else:
                selected.add(scanned_indices[-1])

        return sorted(selected) if selected else scanned_indices

    return scanned_indices


def _extract_pymupdf_word_entries(page: Any, dpi: int) -> list[Any]:
    """Convert PyMuPDF word rectangles to RapidOCR-compatible [(box, text, score), ...] in visual pixel coords."""
    scale = dpi / 72.0
    rot_mat = getattr(page, "rotation_matrix", None)
    entries: list[Any] = []
    try:
        for w in page.get_text("words") or ():
            word = str(w[4]).strip()
            if not word:
                continue
            r = pymupdf.Rect(float(w[0]), float(w[1]), float(w[2]), float(w[3]))
            if rot_mat is not None:
                r = r * rot_mat
            x0, y0, x1, y1 = r.x0 * scale, r.y0 * scale, r.x1 * scale, r.y1 * scale
            entries.append(([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], word, 1.0))
    except Exception:
        pass
    return entries


def _render_pdf_pages(
    data: bytes,
    max_pages: int,
    base_dpi: int,
    doc_type: str,
    check_quality: bool,
    page_indices: set[int] | None = None,
) -> tuple[int, list[dict[str, Any]]]:
    """Render PDF pages with adaptive DPI (PyMuPDF handle stays strictly on caller thread)."""
    doc = pymupdf.open(stream=data, filetype="pdf")
    try:
        page_count = len(doc)
        render_count = min(page_count, max_pages)
        pdf_sig_info = inspect_pdf_signatures(data, doc) if doc_type in ("surat_lamaran", "transkrip", "auto") else {}
        pages_info: list[dict[str, Any]] = []
        for i in range(render_count):
            if page_indices is not None and i not in page_indices:
                pages_info.append({"index": i, "skipped": True})
                continue
            page = doc[i]
            embedded_text = (page.get_text("text") or "").strip()
            alnum_count = sum(ch.isalnum() for ch in embedded_text)
            min_embedded_alnum = 110 if doc_type in ("transkrip", "akreditasi") else 180
            has_valid_embedded = alnum_count >= min_embedded_alnum and bool(_EMBEDDED_ID_KW_RE.search(embedded_text))

            is_surat_signing_cand = (
                (doc_type == "surat_lamaran" and i >= 1)
                or (doc_type in ("surat_lamaran", "auto") and i == (render_count - 1))
            )
            # Digital PDFs with complete embedded text normally only need 100 DPI,
            # except Surat Lamaran signing pages (page 2+ or last page) which render at base_dpi (150)
            # for crisp QR/meterai/signature check even if there is an extra trailing page.
            if has_valid_embedded and not is_surat_signing_cand:
                dpi = 100
            elif has_valid_embedded:
                dpi = base_dpi
            else:
                # Ensure narrow PDF pages still render at >= 1150px wide for crisp OCR
                w_pt = max(1.0, float(page.rect.width))
                dpi = max(base_dpi, min(220, int(round(1150.0 * 72.0 / w_pt)))) if w_pt < 450 else base_dpi

            _preserve_signature_widget_appearances(doc, page)
            pix = page.get_pixmap(dpi=dpi, colorspace=pymupdf.csRGB)
            img_arr = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, 3)
            bgr = cv2.cvtColor(img_arr, cv2.COLOR_RGB2BGR)

            q = analyze_image_quality(bgr, doc_type=doc_type, run_qr=False) if check_quality else None
            word_entries = _extract_pymupdf_word_entries(page, dpi) if has_valid_embedded else []
            pages_info.append({
                "index": i,
                "embedded_text": embedded_text,
                "needs_ocr": not has_valid_embedded,
                "bgr": bgr,
                "quality": q,
                "ocr_entries": word_entries,
                "pdf_sig_info": pdf_sig_info,
            })
        return page_count, pages_info
    finally:
        doc.close()


def _ocr_pages_parallel(
    pages_info: list[dict[str, Any]],
    precision: bool,
    target_indices: set[int] | None = None,
    existing_texts: list[str] | None = None,
) -> tuple[list[str], float, int, bool]:
    """Run OCR in parallel across scanned pages using the dedicated fast/precision OpenVINO worker pool."""
    ocr_indices = [
        idx
        for idx, p in enumerate(pages_info)
        if p.get("needs_ocr") and (target_indices is None or idx in target_indices)
    ]
    ocr_results: dict[int, tuple[str, float, int, list[Any]]] = {}
    executor = _PREC_EXECUTOR if precision else _FAST_EXECUTOR

    if len(ocr_indices) == 1:
        idx = ocr_indices[0]
        ocr_results[idx] = _run_ocr_with_entries(pages_info[idx]["bgr"], precision=precision)
    elif len(ocr_indices) > 1:
        futs = {
            idx: executor.submit(_run_ocr_with_entries, pages_info[idx]["bgr"], precision)
            for idx in ocr_indices
        }
        for idx, fut in futs.items():
            ocr_results[idx] = fut.result()

    page_texts: list[str] = []
    scores: list[float] = []
    min_boxes = 999
    for idx, p in enumerate(pages_info):
        emb = p["embedded_text"]
        if idx in ocr_results:
            ocr_txt, sc, nbox, entries = ocr_results[idx]
            p["ocr_entries"] = entries
            p["ocr_score"] = sc
            p["ocr_boxes"] = nbox
            scores.append(sc)
            min_boxes = min(min_boxes, nbox)
            combined = "\n".join(x for x in (emb, ocr_txt) if x).strip()
            page_texts.append(combined)
        elif existing_texts is not None and idx < len(existing_texts):
            page_texts.append(existing_texts[idx])
        else:
            page_texts.append(emb)

    mean_score = sum(scores) / len(scores) if scores else 1.0
    if not scores:
        min_boxes = 999
    return page_texts, mean_score, min_boxes, bool(ocr_indices)


def _summarize_quality(page_qualities: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "any_color": any(q["is_color"] for q in page_qualities),
        "max_color_ratio": max((q["color_ratio"] for q in page_qualities), default=0.0),
        "all_blurry": all(q["is_blurry"] for q in page_qualities) if page_qualities else False,
        "min_blur_score": min((q["blur_score"] for q in page_qualities), default=0.0),
        "any_qr": any(q["qr_detected"] for q in page_qualities),
        "qr_values": [v for q in page_qualities for v in q["qr_values"]][:5],
        "any_meterai_patch": any(q.get("meterai_patch") for q in page_qualities),
        "any_bottom_stamp": any(q.get("bottom_stamp") for q in page_qualities),
        "any_grayscale_bottom_stamp": any(q.get("grayscale_bottom_stamp") for q in page_qualities),
    }


def _maybe_run_lazy_qr(
    detected_type: str,
    full_text: str,
    pages_info: list[dict[str, Any]],
    quality_summary: dict[str, Any],
) -> None:
    """Run fast QR check ONLY when actually needed (e.g. Surat Lamaran missing meterai text/patch)."""
    if quality_summary["any_qr"]:
        return
    if detected_type == "surat_lamaran":
        if _METERAI_TEXT_RE.search(full_text.lower()) or quality_summary.get("any_meterai_patch"):
            return
    elif detected_type == "transkrip_slta":
        if quality_summary.get("any_bottom_stamp"):
            return
    elif detected_type not in ("oap", "auto"):
        return

    qr_values: list[str] = []
    for p in pages_info:
        vals = detect_qr_codes_fast(p["bgr"], lower_only=(detected_type == "surat_lamaran"))
        if vals:
            qr_values.extend(vals)
            if p.get("quality") is not None:
                p["quality"]["qr_detected"] = True
                p["quality"]["qr_values"] = vals
            if detected_type == "surat_lamaran":
                break
    if qr_values:
        quality_summary["any_qr"] = True
        quality_summary["qr_values"] = qr_values[:5]


def _cache_get(key: tuple[str, ...]) -> dict[str, Any] | None:
    with _DOC_CACHE_LOCK:
        entry = _DOC_CACHE.get(key)
        if entry is not None:
            _DOC_CACHE.move_to_end(key)
        return entry


def _cache_put(key: tuple[str, ...], entry: dict[str, Any]) -> None:
    with _DOC_CACHE_LOCK:
        _DOC_CACHE[key] = entry
        _DOC_CACHE.move_to_end(key)
        while len(_DOC_CACHE) > _DOC_CACHE_MAX:
            _DOC_CACHE.popitem(last=False)


def register_annotated_pdf(pdf_bytes: bytes, highlights: list[dict[str, Any]]) -> str:
    """Register PDF bytes + highlight metadata in RAM-only LRU cache for lazy on-demand rendering."""
    if not pdf_bytes or not highlights:
        return ""
    sig_parts = [hashlib.sha256(pdf_bytes).hexdigest()[:24]]
    for h in highlights:
        sig_parts.append(f"{h.get('page')}:{h.get('category')}:{h.get('severity')}:{h.get('label')}")
    token = hashlib.sha256("|".join(sig_parts).encode("utf-8")).hexdigest()[:24]
    with _ANNOTATED_CACHE_LOCK:
        existing = _ANNOTATED_CACHE.get(token)
        if existing is not None:
            _ANNOTATED_CACHE.move_to_end(token)
            return token
        _ANNOTATED_CACHE[token] = {
            "pdf_bytes": pdf_bytes,
            "highlights": [dict(h) for h in highlights],
            "rendered": None,
        }
        _ANNOTATED_CACHE.move_to_end(token)
        while len(_ANNOTATED_CACHE) > _ANNOTATED_CACHE_MAX:
            _ANNOTATED_CACHE.popitem(last=False)
    return token


def get_annotated_pdf_bytes(
    token: str,
    overrides: list[dict[str, Any]] | None = None,
) -> bytes | None:
    """Render (lazily on first fetch) and return annotated PDF bytes from RAM-only LRU cache."""
    if not token:
        return None
    with _ANNOTATED_CACHE_LOCK:
        entry = _ANNOTATED_CACHE.get(token)
        if entry is None:
            return None
        _ANNOTATED_CACHE.move_to_end(token)
        pdf_bytes = entry["pdf_bytes"]
        highlights = list(entry["highlights"])
        cached_rendered = entry["rendered"]

    if not overrides:
        if cached_rendered is not None:
            return cached_rendered
        rendered = render_annotated_pdf(pdf_bytes, highlights)
        with _ANNOTATED_CACHE_LOCK:
            if token in _ANNOTATED_CACHE:
                _ANNOTATED_CACHE[token]["rendered"] = rendered
        return rendered

    return render_annotated_pdf(pdf_bytes, highlights, overrides=overrides)


def _sync_identity_highlight_severities(
    highlights: list[dict[str, Any]],
    cross_check: dict[str, Any],
    doc_type: str,
) -> tuple[list[dict[str, Any]], list[int], int]:
    """Update cached identity highlight severities when a repeat lookup supplies a different reference."""
    cc_fields = (cross_check or {}).get("fields") or {}
    out: list[dict[str, Any]] = []
    for h in highlights or []:
        nh = dict(h)
        cat = nh.get("category")
        if cat in ("nik", "nama"):
            st = (cc_fields.get(cat) or {}).get("status", "")
            if st == "match":
                nh["severity"] = "MS"
                nh["label"] = f"OK {'NIK' if cat == 'nik' else 'Nama'}"
            elif st == "mismatch":
                nh["severity"] = "WARN"
                nh["label"] = f"BEDA {'NIK' if cat == 'nik' else 'Nama'}"
        elif cat == "ttl":
            st_d = (cc_fields.get("tgl_lahir") or {}).get("status", "")
            if st_d == "match":
                nh["severity"] = "MS"
                nh["label"] = "OK Tgl Lahir"
            elif st_d == "mismatch":
                nh["severity"] = "WARN"
                nh["label"] = "BEDA Tgl Lahir"
        out.append(nh)
    alert_pages = sorted({int(h["page"]) + 1 for h in out if h.get("severity") in ("TMS", "WARN")})
    target_page = 1 if (doc_type == "surat_lamaran" and 1 in alert_pages) else 0
    return out, alert_pages, target_page


def analyze_bytes(
    data: bytes,
    filename: str = "document.pdf",
    doc_type: str = "auto",
    formasi: str = "Umum",
    max_pages: int = 8,
    reference: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Analyze PDF or image bytes completely in-memory with two-tier OpenVINO acceleration."""
    t0 = time.perf_counter()

    if not data or len(data) < 32:
        return {
            "ok": False,
            "corrupt": True,
            "error": "File kosong atau gagal diunduh. Jangan langsung TMS — cek koneksi/SSCASN dulu.",
            "findings": [{
                "severity": "WARN",
                "title": "File Kosong / Gagal Dimuat",
                "detail": "Sesuai Bahan Verdok Slide 7: jika dokumen tidak tampil, JANGAN langsung TMS. Cek koneksi atau koordinasi Admin Instansi.",
                "tms_id": "",
            }],
        }

    # RAM-only SHA-256 cache lookup (include ref fields that affect rule outcomes so cache never goes stale)
    ref_obj = reference or {}
    lamaran_ref_sig = (
        ref_obj.get("pendidikan", "") or ref_obj.get("prodi", ""),
        ref_obj.get("perguruan_tinggi", ""),
        ref_obj.get("jenis_kebutuhan", "") or ref_obj.get("jenis_formasi", ""),
        ref_obj.get("jabatan", ""),
        ref_obj.get("penempatan", "") or ref_obj.get("lokasi_formasi", ""),
    )
    if doc_type in ("transkrip", "akreditasi"):
        cache_key: tuple[str, ...] = (
            hashlib.sha256(data).hexdigest(),
            doc_type,
            formasi,
            ref_obj.get("ipk", ""),
            ref_obj.get("prodi", ""),
            ref_obj.get("perguruan_tinggi", ""),
            ref_obj.get("tgl_lulus", ""),
            ref_obj.get("tahun_lulus", ""),
        )
    elif doc_type == "auto":
        cache_key = (
            hashlib.sha256(data).hexdigest(),
            doc_type,
            formasi,
            ref_obj.get("ipk", ""),
            ref_obj.get("prodi", ""),
            ref_obj.get("tgl_lulus", ""),
            ref_obj.get("tahun_lulus", ""),
            *lamaran_ref_sig,
        )
    elif doc_type == "surat_lamaran":
        cache_key = (
            hashlib.sha256(data).hexdigest(),
            doc_type,
            formasi,
            *lamaran_ref_sig,
        )
    elif doc_type == "transkrip_slta":
        cache_key = (
            hashlib.sha256(data).hexdigest(),
            doc_type,
            formasi,
            ref_obj.get("tgl_lulus", ""),
            ref_obj.get("tahun_lulus", ""),
        )
    else:
        cache_key = (hashlib.sha256(data).hexdigest(), doc_type, formasi)
    cached = _cache_get(cache_key)
    if cached is not None:
        detected_type = cached["detected_type"]
        identity = dict(cached["identity"])
        cross_check = (
            cross_check_identity(detected_type, identity, reference)
            if reference
            else {"has_mismatch": False, "fields": {}, "findings": []}
        )
        # If cached fast_v6 result hits a mismatch with a new reference, re-verify via Tier 2!
        if not (cached["ocr_tier"] == "fast_v6" and cached["had_scanned_pages"] and cross_check["has_mismatch"]):
            findings = list(cached["base_findings"])
            if cross_check["findings"]:
                findings.extend(cross_check["findings"])
            final_auth = finalize_surat_lamaran_auth(
                cached.get("auth_raw"),
                detected_type,
                findings,
                cross_check,
                has_reference=bool(reference),
            )
            c_hls, c_alert_pages, c_target_page = _sync_identity_highlight_severities(
                cached.get("highlights") or [],
                cross_check,
                detected_type,
            )
            c_is_pdf = data[:5] == b"%PDF-" or filename.lower().endswith(".pdf")
            c_annot_id = register_annotated_pdf(data, c_hls) if (c_is_pdf and c_hls) else ""
            c_elapsed = round((time.perf_counter() - t0) * 1000, 1)
            audit_log.log_analyze(
                doc_type_req=doc_type,
                doc_type_det=detected_type,
                formasi=formasi,
                is_pdf=c_is_pdf,
                file_bytes=len(data),
                page_count=cached["page_count"],
                scanned_pages=0,
                embedded_pages=0,
                ocr_tier=cached["ocr_tier"],
                cache_hit=True,
                corrupt=False,
                tier2_pages=[],
                tier2_reasons=[],
                mean_score=None,
                min_boxes=None,
                findings=findings,
                has_cross_mismatch=bool(cross_check.get("has_mismatch")),
                highlight_count=len(c_hls),
                timings_ms={"total": c_elapsed},
                doc_cache_len=len(_DOC_CACHE),
                ann_cache_len=len(_ANNOTATED_CACHE),
            )
            return {
                "ok": True,
                "corrupt": False,
                "filename": filename,
                "doc_type": detected_type,
                "page_count": cached["page_count"],
                "quality": dict(cached["quality"]),
                "dates_found": list(cached["dates_found"]),
                "ipk_found": cached["ipk_found"],
                "identity": identity,
                "cross_check": cross_check,
                "checks": dict(cached.get("checks") or {}),
                "surat_lamaran_auth": final_auth,
                "findings": findings,
                "highlights": c_hls,
                "highlight_alert_pages": c_alert_pages,
                "highlight_target_page": c_target_page,
                "annotated_pdf_id": c_annot_id,
                "text_preview": cached["text_preview"],
                "ocr_tier": cached["ocr_tier"],
                "cached": True,
                "elapsed_ms": c_elapsed,
            }

    is_pdf = data[:5] == b"%PDF-" or filename.lower().endswith(".pdf")
    pages_info: list[dict[str, Any]] = []
    page_count = 0
    timings_ms: dict[str, float] = {}
    t_render_start = time.perf_counter()

    if is_pdf:
        try:
            page_count, pages_info = _render_pdf_pages(
                data=data,
                max_pages=max_pages,
                base_dpi=150,
                doc_type=doc_type,
                check_quality=False,
            )
        except Exception as exc:
            err_findings = [{
                "severity": "TMS",
                "title": "File PDF Corrupt / Tidak Dapat Dibuka",
                "detail": f"Error parser: {exc}. Pastikan bukan kendala gagal download dari server SSCASN.",
                "tms_id": "2c" if doc_type == "surat_lamaran" else "3b",
            }]
            audit_log.log_analyze(
                doc_type_req=doc_type,
                doc_type_det=doc_type,
                formasi=formasi,
                is_pdf=True,
                file_bytes=len(data),
                page_count=0,
                scanned_pages=0,
                embedded_pages=0,
                ocr_tier="corrupt",
                cache_hit=False,
                corrupt=True,
                tier2_pages=[],
                tier2_reasons=[],
                mean_score=None,
                min_boxes=None,
                findings=err_findings,
                has_cross_mismatch=False,
                highlight_count=0,
                timings_ms={"render": (time.perf_counter() - t_render_start) * 1000, "total": (time.perf_counter() - t0) * 1000},
                doc_cache_len=len(_DOC_CACHE),
                ann_cache_len=len(_ANNOTATED_CACHE),
            )
            return {
                "ok": False,
                "corrupt": True,
                "error": f"PDF tidak dapat dibuka (kemungkinan corrupt): {exc}",
                "findings": err_findings,
            }
    else:
        arr = np.frombuffer(data, dtype=np.uint8)
        bgr = cv2.imdecode(arr, cv2.IMREAD_COLOR)
        if bgr is None:
            err_findings = [{
                "severity": "WARN",
                "title": "Gambar Gagal Dibaca",
                "detail": "Pastikan bukan gagal load dari SSCASN sebelum menetapkan TMS.",
                "tms_id": "",
            }]
            audit_log.log_analyze(
                doc_type_req=doc_type,
                doc_type_det=doc_type,
                formasi=formasi,
                is_pdf=False,
                file_bytes=len(data),
                page_count=0,
                scanned_pages=0,
                embedded_pages=0,
                ocr_tier="corrupt",
                cache_hit=False,
                corrupt=True,
                tier2_pages=[],
                tier2_reasons=[],
                mean_score=None,
                min_boxes=None,
                findings=err_findings,
                has_cross_mismatch=False,
                highlight_count=0,
                timings_ms={"render": (time.perf_counter() - t_render_start) * 1000, "total": (time.perf_counter() - t0) * 1000},
                doc_cache_len=len(_DOC_CACHE),
                ann_cache_len=len(_ANNOTATED_CACHE),
            )
            return {
                "ok": False,
                "corrupt": True,
                "error": "Gambar tidak dapat didekode (corrupt atau format tidak didukung).",
                "findings": err_findings,
            }
        page_count = 1
        pages_info = [{
            "index": 0,
            "embedded_text": "",
            "needs_ocr": True,
            "bgr": bgr,
            "quality": None,
            "ocr_entries": [],
            "pdf_sig_info": {},
        }]
    timings_ms["render"] = (time.perf_counter() - t_render_start) * 1000

    # Overlap OpenCV image-quality analysis with Tier-1 OpenVINO OCR across pages
    t_t1_start = time.perf_counter()
    quality_futs = {
        idx: _QUALITY_EXECUTOR.submit(analyze_image_quality, p["bgr"], doc_type, False)
        for idx, p in enumerate(pages_info)
        if p.get("quality") is None
    }

    # Tier 1: Ultra-fast parallel OpenVINO PP-OCRv6 Tiny pass
    page_texts, mean_score, min_boxes, had_scanned = _ocr_pages_parallel(pages_info, precision=False)
    timings_ms["tier1_ocr"] = (time.perf_counter() - t_t1_start) * 1000
    full_text = "\n\n".join(page_texts).strip()
    ocr_tier = "embedded" if not had_scanned else "fast_v6"

    t_qwait_start = time.perf_counter()
    for idx, q_fut in quality_futs.items():
        pages_info[idx]["quality"] = q_fut.result()
    timings_ms["quality_wait"] = (time.perf_counter() - t_qwait_start) * 1000

    page_qualities = [p["quality"] for p in pages_info if p["quality"] is not None]
    quality_summary = _summarize_quality(page_qualities)
    detected_type = _detect_doc_type(doc_type, full_text)

    # Lazy QR check only for non-surat_lamaran (surat_lamaran checks QR tightly inside signature ROI)
    t_qr_start = time.perf_counter()
    if detected_type != "surat_lamaran":
        _maybe_run_lazy_qr(detected_type, full_text, pages_info, quality_summary)
    timings_ms["lazy_qr"] = (time.perf_counter() - t_qr_start) * 1000

    def _extract_doc_identity(
        d_type: str,
        p_texts: list[str],
        f_text: str,
        p_info: list[dict[str, Any]] | None = None,
    ) -> dict[str, str]:
        def _fill_missing_from_visual_rows(ident: dict[str, str], target_idxs: list[int] | None = None) -> dict[str, str]:
            if not p_info or all(ident.get(k) for k in ("nama", "tgl_lahir", "tempat_lahir")):
                return ident
            idxs = target_idxs if target_idxs is not None else list(range(len(p_info)))
            vis_parts = []
            for i in idxs:
                if 0 <= i < len(p_info):
                    entries = p_info[i].get("ocr_entries")
                    if entries:
                        vis = reconstruct_ocr_lines(entries)
                        if vis:
                            vis_parts.append(vis)
            if not vis_parts:
                return ident
            vis_ident = extract_identity(d_type, "\n\n".join(vis_parts))
            return {
                k: (ident.get(k) or vis_ident.get(k) or "")
                for k in ("nik", "nama", "tempat_lahir", "tgl_lahir")
            }

        if d_type == "transkrip" and p_texts:
            cls_id = classify_transkrip_pages(p_texts)
            tr_idxs = cls_id.get("transkrip_pages") or []
            ak_idxs = cls_id.get("akreditasi_pages") or []
            if not tr_idxs and ak_idxs:
                return {"nik": "", "nama": "", "tempat_lahir": "", "tgl_lahir": ""}
            tr_only = "\n\n".join(p_texts[i] for i in tr_idxs if i < len(p_texts)).strip()
            if tr_only:
                ident_tr = extract_identity(d_type, tr_only)
                if all(ident_tr.get(k) for k in ("nama", "tgl_lahir")):
                    return _fill_missing_from_visual_rows(ident_tr, tr_idxs)
                ident_full = extract_identity(d_type, f_text)
                merged = {k: (ident_tr.get(k) or ident_full.get(k) or "") for k in ("nik", "nama", "tempat_lahir", "tgl_lahir")}
                return _fill_missing_from_visual_rows(merged, tr_idxs)
        return _fill_missing_from_visual_rows(extract_identity(d_type, f_text))

    identity = _extract_doc_identity(detected_type, page_texts, full_text, pages_info)
    pdf_sig_info = (pages_info[0].get("pdf_sig_info") or {}) if pages_info else {}
    auth_raw: dict[str, Any] | None = None
    t_auth_start = time.perf_counter()
    if detected_type == "surat_lamaran":
        auth_raw = verify_surat_lamaran_auth(
            pages_info=pages_info,
            full_text=full_text,
            pdf_sig_info=pdf_sig_info,
            applicant_name=identity.get("nama") or (reference or {}).get("nama", ""),
        )
        # Double-insurance: a confirmed colored Rp10.000 meterai/e-meterai proves the document is NOT B&W!
        if auth_raw["meterai"].get("colored") and auth_raw["meterai"].get("confidence") == "high":
            quality_summary["any_color"] = True
    timings_ms["auth"] = (time.perf_counter() - t_auth_start) * 1000

    active_pages_info = pages_info
    s1_checks: dict[str, Any] | None = None
    s1_ipk: float | None = None
    t_rules_start = time.perf_counter()
    if detected_type == "transkrip":
        base_findings, s1_checks, s1_ipk = evaluate_s1_transkrip_document(
            full_text=full_text,
            page_texts=page_texts,
            pages_info=pages_info,
            page_count=page_count,
            quality_summary=quality_summary,
            formasi=formasi,
            reference=reference,
            pdf_sig_info=pdf_sig_info,
            detect_title_fn=detect_transkrip_title,
            detect_qr_fn=lambda bgr: detect_qr_codes_fast(bgr, lower_only=False),
            skl_re=_SLTA_SKL_RE,
            legalisir_re=_LEGALISIR_RE,
            akred_lookup_fn=lookup_banpt_lam,
        )
    else:
        base_findings = inspect_document_rules(
            doc_type=detected_type,
            full_text=full_text,
            page_count=page_count,
            quality_summary=quality_summary,
            formasi=formasi,
            precomputed_identity=identity,
            surat_lamaran_auth=auth_raw,
            page_texts=page_texts,
            pages_info=pages_info,
            reference=reference,
            akred_lookup_fn=lookup_banpt_lam,
        )
    cross_check = (
        cross_check_identity(detected_type, identity, reference)
        if reference
        else {"has_mismatch": False, "fields": {}, "findings": []}
    )
    timings_ms["rules"] = (time.perf_counter() - t_rules_start) * 1000

    # Tier 2: Selective High-Precision Self-Verification (PP-OCRv5 Latin 99.86% + 0/90/180/270° + CLAHE)
    recheck_indices = _select_precision_recheck_pages(
        detected_type=detected_type,
        pages_info=pages_info,
        page_texts=page_texts,
        had_scanned_pages=had_scanned,
        mean_score=mean_score,
        min_boxes=min_boxes,
        findings=base_findings,
        identity=identity,
        cross_check=cross_check,
        surat_lamaran_auth=auth_raw,
        full_text=full_text,
        page_count=page_count,
    )
    tier2_reasons: list[str] = []
    if recheck_indices:
        tier2_reasons = _get_precision_recheck_reasons(
            detected_type=detected_type,
            had_scanned_pages=had_scanned,
            mean_score=mean_score,
            min_boxes=min_boxes,
            findings=base_findings,
            identity=identity,
            cross_check=cross_check,
            surat_lamaran_auth=auth_raw,
            full_text=full_text,
            page_count=page_count,
        )
        t_t2r_start = time.perf_counter()
        recheck_set = set(recheck_indices)
        prec_pages = [dict(p) for p in pages_info]
        if is_pdf:
            try:
                _, rendered_prec = _render_pdf_pages(
                    data=data,
                    max_pages=max_pages,
                    base_dpi=180,
                    doc_type=doc_type,
                    check_quality=False,
                    page_indices=recheck_set,
                )
                for idx in recheck_indices:
                    if idx < len(rendered_prec) and not rendered_prec[idx].get("skipped"):
                        merged_p = rendered_prec[idx]
                        if merged_p.get("quality") is None and idx < len(pages_info):
                            merged_p["quality"] = pages_info[idx].get("quality")
                        prec_pages[idx] = merged_p
            except Exception:
                prec_pages = [dict(p) for p in pages_info]
        timings_ms["tier2_render"] = (time.perf_counter() - t_t2r_start) * 1000

        t_t2o_start = time.perf_counter()
        prec_texts, _, _, _ = _ocr_pages_parallel(
            prec_pages,
            precision=True,
            target_indices=recheck_set,
            existing_texts=page_texts,
        )
        timings_ms["tier2_ocr"] = (time.perf_counter() - t_t2o_start) * 1000
        prec_full_text = "\n\n".join(prec_texts).strip()
        if prec_full_text:
            t_t2rules_start = time.perf_counter()
            full_text = prec_full_text
            page_texts = prec_texts
            active_pages_info = prec_pages
            ocr_tier = "verified_v5"
            detected_type = _detect_doc_type(doc_type, full_text)
            if detected_type != "surat_lamaran":
                _maybe_run_lazy_qr(detected_type, full_text, pages_info, quality_summary)
            identity = _extract_doc_identity(detected_type, page_texts, full_text, prec_pages)
            if detected_type == "surat_lamaran":
                prec_sig_info = (prec_pages[0].get("pdf_sig_info") or pdf_sig_info) if prec_pages else pdf_sig_info
                auth_raw = verify_surat_lamaran_auth(
                    pages_info=prec_pages,
                    full_text=full_text,
                    pdf_sig_info=prec_sig_info,
                    applicant_name=identity.get("nama") or (reference or {}).get("nama", ""),
                )
                if auth_raw["meterai"].get("colored") and auth_raw["meterai"].get("confidence") == "high":
                    quality_summary["any_color"] = True
            if detected_type == "transkrip":
                base_findings, s1_checks, s1_ipk = evaluate_s1_transkrip_document(
                    full_text=full_text,
                    page_texts=page_texts,
                    pages_info=active_pages_info,
                    page_count=page_count,
                    quality_summary=quality_summary,
                    formasi=formasi,
                    reference=reference,
                    pdf_sig_info=pdf_sig_info,
                    detect_title_fn=detect_transkrip_title,
                    detect_qr_fn=lambda bgr: detect_qr_codes_fast(bgr, lower_only=False),
                    skl_re=_SLTA_SKL_RE,
                    legalisir_re=_LEGALISIR_RE,
                    akred_lookup_fn=lookup_banpt_lam,
                )
            else:
                s1_checks = None
                s1_ipk = None
                base_findings = inspect_document_rules(
                    doc_type=detected_type,
                    full_text=full_text,
                    page_count=page_count,
                    quality_summary=quality_summary,
                    formasi=formasi,
                    precomputed_identity=identity,
                    surat_lamaran_auth=auth_raw,
                    page_texts=page_texts,
                    pages_info=prec_pages,
                    reference=reference,
                    akred_lookup_fn=lookup_banpt_lam,
                )
            cross_check = (
                cross_check_identity(detected_type, identity, reference)
                if reference
                else {"has_mismatch": False, "fields": {}, "findings": []}
            )
            timings_ms["tier2_rules"] = (time.perf_counter() - t_t2rules_start) * 1000

    dates_found = extract_dates(full_text)
    ipk_found = s1_ipk if s1_checks is not None else extract_ipk(full_text)
    if s1_checks is not None:
        checks = s1_checks
    elif detected_type == "surat_lamaran":
        reconstructed_p1 = (
            reconstruct_ocr_lines(active_pages_info[0]["ocr_entries"])
            if (active_pages_info and active_pages_info[0].get("ocr_entries"))
            else ""
        )
        tujuan_info = extract_surat_lamaran_tujuan(page_texts, full_text)
        tujuan_eval = evaluate_surat_lamaran_tujuan(tujuan_info, full_text)
        pts_info = extract_surat_pernyataan_points(page_texts, full_text)
        checks = {
            "tujuan_text": tujuan_eval["tujuan_text"],
            "tujuan_status": tujuan_eval["status"],
            "body_instansi_text": tujuan_eval["body_instansi_text"],
            "wrong_agency": tujuan_eval["wrong_agency"],
            "pernyataan_points": {
                "present_numbers": pts_info["present_numbers"],
                "missing_numbers": pts_info["missing_numbers"],
                "extra_numbers": pts_info["extra_numbers"],
                "butir_count": pts_info["butir_count"],
                "complete": pts_info["complete"],
            },
            "lamaran_fields": evaluate_surat_lamaran_fields(
                full_text=full_text,
                reference=reference,
                reconstructed_text=reconstructed_p1,
            ),
        }
    else:
        checks = _build_transkrip_checks(detected_type, full_text, page_count, quality_summary, reference=reference)

    if page_count > max_pages:
        base_findings = list(base_findings) + [{
            "severity": "INFO",
            "title": f"PDF Memiliki {page_count} Halaman (Hanya {max_pages} Hal Pertama Dipindai)",
            "detail": f"Periksa visual halaman {max_pages + 1} s.d. {page_count} bila ada lampiran tambahan di belakang.",
            "tms_id": "",
        }]

    findings = list(base_findings)
    if cross_check["findings"]:
        findings.extend(cross_check["findings"])

    final_auth = finalize_surat_lamaran_auth(
        auth_raw,
        detected_type,
        findings,
        cross_check,
        has_reference=bool(reference),
    )

    # Ensure active_pages_info preserves Tier-1 quality/stamp bbox when Tier-2 re-rendered pages with check_quality=False
    for i, ap in enumerate(active_pages_info):
        if ap.get("quality") is None and i < len(pages_info) and pages_info[i].get("quality") is not None:
            ap["quality"] = pages_info[i]["quality"]

    t_hl_start = time.perf_counter()
    highlights, highlight_alert_pages, highlight_target_page = build_document_highlights(
        doc_type=detected_type,
        pages_info=active_pages_info,
        page_texts=page_texts,
        findings=findings,
        identity=identity,
        cross_check=cross_check,
        checks=checks,
        surat_lamaran_auth=final_auth or auth_raw,
        formasi=formasi,
        reference=reference,
    )
    annotated_pdf_id = register_annotated_pdf(data, highlights) if (is_pdf and highlights) else ""
    timings_ms["highlights"] = (time.perf_counter() - t_hl_start) * 1000

    # Release transient multi-MB BGR numpy page buffers immediately after highlight extraction
    for p in pages_info:
        p["bgr"] = None
    if active_pages_info is not pages_info:
        for p in active_pages_info:
            p["bgr"] = None

    global _ANALYZE_UNCACHED_COUNT
    run_gc = False
    with _ANALYZE_GC_LOCK:
        _ANALYZE_UNCACHED_COUNT += 1
        if _ANALYZE_UNCACHED_COUNT % _ANALYZE_GC_INTERVAL == 0:
            run_gc = True
    if run_gc:
        _trim_process_memory()

    _cache_put(
        cache_key,
        {
            "detected_type": detected_type,
            "page_count": page_count,
            "quality": dict(quality_summary),
            "dates_found": dates_found,
            "ipk_found": ipk_found,
            "identity": dict(identity),
            "checks": dict(checks),
            "auth_raw": auth_raw,
            "base_findings": list(base_findings),
            "highlights": highlights,
            "text_preview": full_text[:2000],
            "ocr_tier": ocr_tier,
            "had_scanned_pages": had_scanned,
        },
    )

    total_elapsed_ms = round((time.perf_counter() - t0) * 1000, 1)
    timings_ms["total"] = total_elapsed_ms
    scanned_cnt = sum(1 for p in pages_info if p.get("needs_ocr"))
    embedded_cnt = max(0, len(pages_info) - scanned_cnt)
    audit_log.log_analyze(
        doc_type_req=doc_type,
        doc_type_det=detected_type,
        formasi=formasi,
        is_pdf=is_pdf,
        file_bytes=len(data),
        page_count=page_count,
        scanned_pages=scanned_cnt,
        embedded_pages=embedded_cnt,
        ocr_tier=ocr_tier,
        cache_hit=False,
        corrupt=False,
        tier2_pages=list(recheck_indices),
        tier2_reasons=tier2_reasons,
        mean_score=mean_score if had_scanned else None,
        min_boxes=min_boxes if had_scanned else None,
        findings=findings,
        has_cross_mismatch=bool(cross_check.get("has_mismatch")),
        highlight_count=len(highlights),
        timings_ms=timings_ms,
        doc_cache_len=len(_DOC_CACHE),
        ann_cache_len=len(_ANNOTATED_CACHE),
    )

    return {
        "ok": True,
        "corrupt": False,
        "filename": filename,
        "doc_type": detected_type,
        "page_count": page_count,
        "quality": quality_summary,
        "dates_found": dates_found,
        "ipk_found": ipk_found,
        "identity": identity,
        "cross_check": cross_check,
        "checks": checks,
        "surat_lamaran_auth": final_auth,
        "findings": findings,
        "highlights": highlights,
        "highlight_alert_pages": highlight_alert_pages,
        "highlight_target_page": highlight_target_page,
        "annotated_pdf_id": annotated_pdf_id,
        "text_preview": full_text[:2000],
        "ocr_tier": ocr_tier,
        "cached": False,
        "elapsed_ms": total_elapsed_ms,
    }


def count_document_pages(
    data: bytes,
    filename: str = "",
    content_type: str = "",
) -> dict[str, Any]:
    """Ultra-fast (<5ms) exact page counter for PDF/image bytes without rendering or OCR."""
    t0 = time.perf_counter()

    def _finish(res: dict[str, Any]) -> dict[str, Any]:
        audit_log.log_page_count(
            ok=bool(res.get("ok")),
            corrupt=bool(res.get("corrupt")),
            is_pdf=bool(res.get("is_pdf")),
            file_bytes=len(data or b""),
            page_count=int(res.get("page_count") or 0),
            elapsed_ms=(time.perf_counter() - t0) * 1000,
        )
        return res

    if not data:
        return _finish({"ok": False, "page_count": 0, "is_pdf": False, "corrupt": True, "error": "File kosong"})

    head = data.lstrip()[:8]
    fname_low = (filename or "").lower()
    ctype_low = (content_type or "").lower()
    is_pdf = head.startswith(b"%PDF-") or fname_low.endswith(".pdf") or "pdf" in ctype_low

    if is_pdf:
        try:
            doc = pymupdf.open(stream=data, filetype="pdf")
            try:
                if getattr(doc, "needs_pass", False):
                    return _finish({
                        "ok": False,
                        "page_count": 0,
                        "is_pdf": True,
                        "corrupt": True,
                        "error": "PDF terenkripsi/password",
                    })
                page_count = int(len(doc))
            finally:
                doc.close()
            if page_count <= 0:
                return _finish({
                    "ok": False,
                    "page_count": 0,
                    "is_pdf": True,
                    "corrupt": True,
                    "error": "PDF tidak memiliki halaman",
                })
            return _finish({"ok": True, "page_count": page_count, "is_pdf": True})
        except Exception as exc:
            return _finish({
                "ok": False,
                "page_count": 0,
                "is_pdf": True,
                "corrupt": True,
                "error": f"PDF gagal dibuka: {exc}",
            })

    try:
        arr = np.frombuffer(data, dtype=np.uint8)
        img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
        if img is not None and img.size > 0:
            return _finish({"ok": True, "page_count": 1, "is_pdf": False})
    except Exception:
        pass

    return _finish({
        "ok": False,
        "page_count": 0,
        "is_pdf": False,
        "corrupt": True,
        "error": "Format dokumen tidak valid atau rusak",
    })


def _xref_has_ap_content(doc: pymupdf.Document, xref: int) -> bool:
    if xref <= 0 or not doc.xref_is_stream(xref):
        return False
    try:
        raw = doc.xref_stream(xref)
        if raw and raw.strip():
            return True
        res = doc.xref_get_key(xref, "Resources/XObject")
        return res[0] in ("dict", "xref")
    except Exception:
        return False


def _resolve_ap_n_stream_xref(doc: pymupdf.Document, wx: int) -> tuple[int, bool]:
    """Return (stream_xref, needs_direct_n_rewrite) for a widget's /AP /N entry."""
    ap_n = doc.xref_get_key(wx, "AP/N")
    kind, val = ap_n[0], str(ap_n[1] or "").strip()
    if kind not in ("xref", "dict"):
        return 0, False

    as_kind, as_val = doc.xref_get_key(wx, "AS")
    as_key = as_val.lstrip("/") if as_kind == "name" and as_val else ""

    if kind == "xref":
        m = re.match(r"(\d+)\s+\d+\s+R", val)
        if not m:
            return 0, False
        n_xref = int(m.group(1))
        if n_xref <= 0:
            return 0, False
        if doc.xref_is_stream(n_xref):
            return (n_xref, False) if _xref_has_ap_content(doc, n_xref) else (0, False)
        try:
            keys = list(doc.xref_get_keys(n_xref) or ())
        except Exception:
            keys = []
        if not keys:
            return 0, False
        if as_key and as_key in keys:
            k_kind, k_val = doc.xref_get_key(n_xref, as_key)
            km = re.match(r"(\d+)\s+\d+\s+R", str(k_val or "").strip()) if k_kind == "xref" else None
            if km and _xref_has_ap_content(doc, int(km.group(1))):
                return int(km.group(1)), False
        for k in keys:
            k_kind, k_val = doc.xref_get_key(n_xref, k)
            km = re.match(r"(\d+)\s+\d+\s+R", str(k_val or "").strip()) if k_kind == "xref" else None
            if km and _xref_has_ap_content(doc, int(km.group(1))):
                return int(km.group(1)), True
        return 0, False

    pairs = re.findall(r"/([^\s/<>\[\]()]+)\s+(\d+)\s+\d+\s+R", val)
    if not pairs:
        return 0, False
    if as_key:
        for k, x_str in pairs:
            if k == as_key and _xref_has_ap_content(doc, int(x_str)):
                return int(x_str), False
    for _, x_str in pairs:
        cand = int(x_str)
        if _xref_has_ap_content(doc, cand):
            return cand, True
    return 0, False


def _preserve_signature_widget_appearances(doc: pymupdf.Document, page: pymupdf.Page) -> None:
    """Render existing /AP /N on signature widgets instead of MuPDF's orange SIGN flag.

    MuPDF 1.28 ignores /AP /N and draws an orange 'SIGN' ribbon whenever a /FT /Sig widget
    lacks a valid /V (or renders blank when /AP /N is a state subdict missing a matching /AS),
    whereas Chrome/PDFium renders /AP /N directly. Mutates the in-memory Document copy only.
    """
    try:
        widgets = list(page.widgets() or ())
    except Exception:
        return
    sig_widgets: list[tuple[int, bool]] = []
    for w in widgets:
        try:
            if w.field_type == pymupdf.PDF_WIDGET_TYPE_SIGNATURE:
                wx = int(w.xref)
                if wx > 0:
                    sig_widgets.append((wx, bool(w.is_signed)))
        except Exception:
            continue
    for wx, is_signed in sig_widgets:
        try:
            stream_xref, needs_n_rewrite = _resolve_ap_n_stream_xref(doc, wx)
            if stream_xref <= 0:
                continue
            if needs_n_rewrite:
                doc.xref_set_key(wx, "AP", f"<</N {stream_xref} 0 R>>")
            if not is_signed:
                doc.xref_set_key(wx, "Subtype", "/Stamp")
        except Exception:
            continue


def render_pdf_pages_for_magnifier(
    data: bytes,
    filename: str = "",
    content_type: str = "",
    dpi: int = 180,
    max_pages: int = 8,
) -> dict[str, Any]:
    """Render PDF or image pages to high-DPI JPEGs strictly in RAM for inline quick magnification."""
    try:
        eff_dpi = max(72, min(300, int(dpi)))
    except Exception:
        eff_dpi = 180
    try:
        eff_max_pages = max(1, min(15, int(max_pages)))
    except Exception:
        eff_max_pages = 8

    if not data:
        return {
            "ok": False,
            "page_count": 0,
            "rendered_count": 0,
            "truncated": False,
            "dpi": eff_dpi,
            "pages": [],
            "error": "File kosong",
        }

    cache_key = (hashlib.sha256(data).hexdigest(), eff_dpi, eff_max_pages)
    with _MAGNIFIER_CACHE_LOCK:
        cached = _MAGNIFIER_CACHE.get(cache_key)
        if cached is not None:
            _MAGNIFIER_CACHE.move_to_end(cache_key)
            return cached

    def _store_cache(result: dict[str, Any]) -> dict[str, Any]:
        with _MAGNIFIER_CACHE_LOCK:
            _MAGNIFIER_CACHE[cache_key] = result
            _MAGNIFIER_CACHE.move_to_end(cache_key)
            while len(_MAGNIFIER_CACHE) > _MAGNIFIER_CACHE_MAX:
                _MAGNIFIER_CACHE.popitem(last=False)
        return result

    head = data.lstrip()[:8]
    fname_low = (filename or "").lower()
    ctype_low = (content_type or "").lower()
    is_pdf = head.startswith(b"%PDF-") or fname_low.endswith(".pdf") or "pdf" in ctype_low

    if is_pdf:
        try:
            doc = pymupdf.open(stream=data, filetype="pdf")
            try:
                if getattr(doc, "needs_pass", False):
                    return {
                        "ok": False,
                        "page_count": 0,
                        "rendered_count": 0,
                        "truncated": False,
                        "dpi": eff_dpi,
                        "pages": [],
                        "error": "PDF terenkripsi/password",
                    }
                page_count = int(len(doc))
                if page_count <= 0:
                    return {
                        "ok": False,
                        "page_count": 0,
                        "rendered_count": 0,
                        "truncated": False,
                        "dpi": eff_dpi,
                        "pages": [],
                        "error": "PDF tidak memiliki halaman",
                    }
                limit = min(page_count, eff_max_pages)
                pages: list[dict[str, Any]] = []
                for idx in range(limit):
                    page = doc[idx]
                    _preserve_signature_widget_appearances(doc, page)
                    pix = page.get_pixmap(dpi=eff_dpi, alpha=False)
                    jpg_bytes = pix.tobytes("jpeg", jpg_quality=82)
                    pages.append(
                        {
                            "page": idx + 1,
                            "width": int(pix.width),
                            "height": int(pix.height),
                            "mime": "image/jpeg",
                            "base64": base64.b64encode(jpg_bytes).decode("ascii"),
                        }
                    )
                return _store_cache(
                    {
                        "ok": True,
                        "page_count": page_count,
                        "rendered_count": len(pages),
                        "truncated": page_count > limit,
                        "dpi": eff_dpi,
                        "pages": pages,
                    }
                )
            finally:
                doc.close()
        except Exception as exc:
            return {
                "ok": False,
                "page_count": 0,
                "rendered_count": 0,
                "truncated": False,
                "dpi": eff_dpi,
                "pages": [],
                "error": f"PDF gagal dirender: {exc}",
            }

    try:
        arr = np.frombuffer(data, dtype=np.uint8)
        img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
        if img is not None and img.size > 0:
            ok_enc, buf = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), 82])
            if ok_enc:
                h, w = img.shape[:2]
                return _store_cache(
                    {
                        "ok": True,
                        "page_count": 1,
                        "rendered_count": 1,
                        "truncated": False,
                        "dpi": eff_dpi,
                        "pages": [
                            {
                                "page": 1,
                                "width": int(w),
                                "height": int(h),
                                "mime": "image/jpeg",
                                "base64": base64.b64encode(buf.tobytes()).decode("ascii"),
                            }
                        ],
                    }
                )
    except Exception:
        pass

    return {
        "ok": False,
        "page_count": 0,
        "rendered_count": 0,
        "truncated": False,
        "dpi": eff_dpi,
        "pages": [],
        "error": "Format dokumen tidak valid atau rusak",
    }
