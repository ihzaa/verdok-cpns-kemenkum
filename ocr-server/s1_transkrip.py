"""
S-1 Formasi Umum Transkrip Nilai + Dokumen Akreditasi Validator (CPNS Kemenkum 2026).

Implements deterministic, fast (<10ms) checks strictly following:
- Pengumuman SEK.2-KP.02.01-326 tanggal 27 November 2026
- Juknis Verifikasi Dokumen CPNS Kemenkum 2026 (Bab III & IV)
- Bahan Verdok CPNS 2026 v2 (Slide 12)
- Template Penolakan TMS v2 (kode 2o, 3a–3w, 4a–4f)
"""

from __future__ import annotations

import re
from difflib import SequenceMatcher
from typing import Any, Callable

from akred_lookup import build_portal_links
from ocr_layout import entries_to_rows
from ptn_registry import classify_pt_status

_BULAN_ALL = {
    "januari": 1, "january": 1, "jan": 1,
    "februari": 2, "february": 2, "feb": 2, "pebruari": 2,
    "maret": 3, "march": 3, "mar": 3,
    "april": 4, "apr": 4,
    "mei": 5, "may": 5,
    "juni": 6, "june": 6, "jun": 6,
    "juli": 7, "july": 7, "jul": 7,
    "agustus": 8, "august": 8, "agt": 8, "agu": 8, "aug": 8,
    "september": 9, "sep": 9, "sept": 9,
    "oktober": 10, "october": 10, "okt": 10, "oct": 10,
    "november": 11, "nov": 11, "nopember": 11, "nop": 11,
    "desember": 12, "december": 12, "des": 12, "dec": 12,
}
_BULAN_PAT = "|".join(sorted(_BULAN_ALL.keys(), key=len, reverse=True))
_YEAR_TRANS = str.maketrans({"z": "2", "Z": "2", "o": "0", "O": "0", "l": "1", "I": "1", "S": "5"})
_YEAR_FULL_RE = re.compile(r"(?:19|20)\d{2}")

_DATE_TOKEN_RAW_PAT = (
    rf"(?:"
    rf"(?:19|20)\d{{2}}[-/.]\d{{1,2}}[-/.]\d{{1,2}}"
    rf"|\d{{1,2}}[-/.]\d{{1,2}}[-/.](?:19|20)\d{{2}}"
    rf"|\d{{1,2}}[\s.\-/–—]*(?:{_BULAN_PAT})[\s.\-/–—]*[12zZlI][90oO][\doOzZlIS]{{2}}"
    rf")"
)
_DATE_TOKEN_PAT = (
    rf"(?:"
    rf"(?P<iso_y>(?:19|20)\d{{2}})[-/.](?P<iso_m>\d{{1,2}})[-/.](?P<iso_d>\d{{1,2}})"
    rf"|(?P<dmy_d>\d{{1,2}})[-/.](?P<dmy_m>\d{{1,2}})[-/.](?P<dmy_y>(?:19|20)\d{{2}})"
    rf"|(?P<txt_d>\d{{1,2}})[\s.\-/–—]*(?P<txt_m>{_BULAN_PAT})[\s.\-/–—]*(?P<txt_y>[12zZlI][90oO][\doOzZlIS]{{2}})"
    rf")"
)
_DATE_TOKEN_RE = re.compile(_DATE_TOKEN_PAT, re.IGNORECASE)

_IPK_LABEL_CORE = (
    r"[il1]ndeks\s+prestas[il1]\s+k(?:um|urn)ul[a4]t[il1ft]{1,2}f?|"
    r"cumulative\s+grade\s+point\s+average|"
    r"[il1]\.?p\.?\s+k(?:um|urn)ul[a4]t[il1ft]{1,2}f?|"
    r"\bipk\b|\bcgpa\b|\bgpa\b"
)

_IPK_RES = [
    re.compile(
        rf"(?:{_IPK_LABEL_CORE})"
        r"(?:[\s/]*(?:ipk|cgpa|gpa|\([^)\n]{0,24}\)))*"
        r"[\s:=;\-–—/：]{0,18}(?:\n\s*[:=;\-：]?\s*)?([0-4][.,]\d{1,2})(?!\s*[.,/-]\s*\d|\d)",
        re.IGNORECASE,
    ),
    re.compile(
        r"[il1]ndeks\s+prestas[il1](?!\s+semester\b)"
        r"(?:[\s/]*(?:\([^)\n]{0,24}\)))*"
        r"[\s:=;\-–—：]{0,14}(?:\n\s*[:=;\-：]?\s*)?([0-4][.,]\d{1,2})(?!\s*[.,/-]\s*\d|\d)",
        re.IGNORECASE,
    ),
]

_IPK_LABEL_LINE_RE = re.compile(
    rf"(?:{_IPK_LABEL_CORE}|[il1]ndeks\s+prestas[il1](?!\s+semester\b))",
    re.IGNORECASE,
)
_IPS_ONLY_LINE_RE = re.compile(
    r"(?:[il1]ndeks\s+prestas[il1]\s+semester|\bips\b)(?!.*(?:kumul|kurnul|ipk|cgpa))",
    re.IGNORECASE,
)
_IPK_STOP_LINE_RE = re.compile(
    r"^(?:jumlah\s+(?:mata\s+kuliah|sks|kredit|nilai)|total\s+(?:sks|credits?|courses?)|"
    r"t(?:g[l!1i]|anggal)\.?\s*(?:lulus|kelulusan|yudisium)|yudisium|predikat|judul|"
    r"[il1]ndeks\s+prestas[il1]\s+semester|\bips\b|skala\b)",
    re.IGNORECASE,
)
_IPK_COMPETING_LABEL_RE = re.compile(
    r"\b(?:[il1]ndeks\s+prestas[il1]\s+semester|ips|jumlah\s+mata\s+kuliah|jumlah\s+sks|total\s+sks|"
    r"t(?:g[l!1i]|anggal)\.?\s*(?:lulus|kelulusan|yudisium)|yudisium|predikat|skala|"
    r"bobot|nilai|mutu|kredit|sks|semester|tahun|no\.?|nomor|status)\b",
    re.IGNORECASE,
)
_IPK_COURSE_ROW_RE = re.compile(r"^\s*\d{1,3}\s*[.)]\s+[A-Za-z0-9]", re.IGNORECASE)

_PRODI_BILINGUAL_ALT = (
    r"(?:program\s+of\s+study|study\s+program|field\s+of\s+study|"
    r"program\s+studi|major|department|prodi|jurusan)"
)
_PRODI_BILINGUAL_SUFFIX = rf"(?:\s*/\s*{_PRODI_BILINGUAL_ALT}\b|\s*\(\s*{_PRODI_BILINGUAL_ALT}\s*\))"
_PRODI_BILINGUAL_PAREN_RE = re.compile(rf"^\(\s*{_PRODI_BILINGUAL_ALT}\s*\)$", re.IGNORECASE)
_PRODI_LABEL_PLACEHOLDER_RE = re.compile(
    r"^\(?\s*(?:program\s+of\s+study|study\s+program|field\s+of\s+study|"
    r"program\s+studi|major|department|prodi|jurusan|degree\s+program|"
    r"specialization|graduate\s+date|date\s+of\s+birth|place\s+and\s+date\s+of\s+birth|"
    r"student\s+(?:number|id)|certificate\s+number|name|full\s+name)\s*\)?$",
    re.IGNORECASE,
)
_PRODI_PRIMARY_CORE = (
    rf"(?:"
    rf"pr[o0][gc]r[a4][mnl1ir]{{1,2}}\s*(?:stud[i1l!]|stu[o0][i1l!]){_PRODI_BILINGUAL_SUFFIX}?"
    rf"|prog\.?\s*stud[i1l!]{_PRODI_BILINGUAL_SUFFIX}?"
    rf"|[ji1]uru[s5][a4]n\s*/\s*pr[o0][gc]r[a4][mnl1ir]{{1,2}}\s*stud[i1l!]{_PRODI_BILINGUAL_SUFFIX}?"
    rf"|prodi{_PRODI_BILINGUAL_SUFFIX}?"
    rf"|study\s+program{_PRODI_BILINGUAL_SUFFIX}?"
    rf")"
)
_PRODI_SECONDARY_CORE = rf"(?:[ji1]uru[s5][a4]n|bidang\s+studi){_PRODI_BILINGUAL_SUFFIX}?"
_PRODI_PRIMARY_LABEL_RE = re.compile(rf"^{_PRODI_PRIMARY_CORE}(?:\b|(?<=\)))", re.IGNORECASE)
_PRODI_SECONDARY_LABEL_RE = re.compile(rf"^{_PRODI_SECONDARY_CORE}(?:\b|(?<=\)))", re.IGNORECASE)
_PRODI_PRIMARY_MIDLINE_RE = re.compile(rf"\b{_PRODI_PRIMARY_CORE}\s*[:=]\s*", re.IGNORECASE)
_PRODI_SECONDARY_MIDLINE_RE = re.compile(rf"\b{_PRODI_SECONDARY_CORE}\s*[:=]\s*", re.IGNORECASE)
_PRODI_LABEL_RE = re.compile(rf"^(?:{_PRODI_PRIMARY_CORE}|{_PRODI_SECONDARY_CORE})(?:\b|(?<=\)))", re.IGNORECASE)
_PRODI_MIDLINE_LABEL_RE = re.compile(
    rf"\b(?:{_PRODI_PRIMARY_CORE}|{_PRODI_SECONDARY_CORE})\s*[:=]\s*",
    re.IGNORECASE,
)
_PRODI_MIDLINE_NOCOLON_RE = re.compile(
    rf"\b(?:pr[o0][gc]r[a4][mnl1ir]{{1,2}}\s*(?:stud[i1l!]|stu[o0][i1l!])|prog\.?\s*stud[i1l!]){_PRODI_BILINGUAL_SUFFIX}?\s+",
    re.IGNORECASE,
)
_PRODI_MIDLINE_FORBIDDEN_PREFIX_RE = re.compile(
    r"\b(?:ketua|kepala|koordinator|sekretaris|kaprodi|akreditasi|terakreditasi|sertifikat|sk|peringkat|status|fakultas|lulusan|mahasiswa|kurikulum|nomor|no\.?|kode|ban[\s\-]*pt)\s*$",
    re.IGNORECASE,
)
_PRODI_NOCOLON_BAD_CONT_RE = re.compile(
    r"^(?:terakreditasi|akreditasi|berakreditasi|peringkat|status|dengan|pada|di\b|ini\b|yang\b|adalah\b|telah\b|sudah\b|dan\b|atau\b|dari\b|untuk\b|nomor|no\.)",
    re.IGNORECASE,
)
_PRODI_HEADER_END_RE = re.compile(
    r"(?:^\s*(?:no\.?\s+kode|kode\s+mk|mata\s+kuliah|course\s+code|semester\s+[i1v])\b|\bsks\b.*\bnilai\b|\bbobot\b.*\bmutu\b)",
    re.IGNORECASE,
)
_PRODI_COURSE_ROW_RE = re.compile(
    r"^\s*\d{1,3}\s*[.)]?\s+[A-Z]{2,6}[\s\-]?\d{2,6}\b|^\s*\d{1,3}\s*[.)]\s+",
    re.IGNORECASE,
)
_PRODI_SYARIAH_HEADER_FALLBACK_RE = re.compile(
    r"\b("
    r"hukum\s+ekonomi\s+syar[i1l]?['’`]?ah(?:\s*\([^)\n]{1,30}\))?"
    r"|hukum\s+keluarga(?:\s+islam)?(?:\s*\([^)\n]{1,30}\))?"
    r"|(?:al[\s\-]*)?ahwal\s+(?:al[\s\-]*)?syakh?shiy+ah"
    r"|hukum\s+pidana\s+islam(?:\s*\([^)\n]{1,30}\))?"
    r"|hukum\s+tata\s+negara(?:\s+islam|\s*\(?\s*siyasah[^)\n]*\)?)"
    r"|siyasah\s+syar[i1l]?iy+ah"
    r"|perbandingan\s+ma[hz]{1,2}ab(?:\s+dan\s+hukum)?"
    r"|ilmu\s+falak"
    r")(?![A-Za-z])",
    re.IGNORECASE,
)
_FAKULTAS_SYARIAH_RE = re.compile(
    r"\bfakultas\s*[:=\-]?\s*(?:ilmu\s+)?syar[i1l]?['’`]?ah\b",
    re.IGNORECASE,
)
_NON_SYARIAH_HUKUM_REF_RE = re.compile(r"^(?:ilmu\s+)?hukum$", re.IGNORECASE)
_PRODI_BLEED_RE = re.compile(
    r"\b(?:fakultas|faculty|jenjang|strata|program\s+pendidikan|nama|nim|npm|nrp|nirm|nrm|stambuk|nobp|nik|"
    r"nomor\s+induk|no\.?\s*induk|nomor\s+pokok|no\.?\s*pokok|nomor\s+seri|no\.?\s*seri|"
    r"nomor\s+ijaz?ah|no\.?\s*ijaz?ah|nomor\s+ijasah|no\.?\s*ijasah|nomor\s+sk|no\.?\s*sk|"
    r"nomor\s+transkrip|no\.?\s*transkrip|tanggal\s+lulus|tgl\.?\s*lulus|tanggal\s+lahir|tgl\.?\s*lahir|"
    r"tahun\s+masuk|thn\.?\s*masuk|tahun\s+lulus|thn\.?\s*lulus|angkatan|yudisium|wisuda|"
    r"akreditasi|terakreditasi|peminatan|konsentrasi|tempat(?:\s*,?\s*t(?:g[l!1i]|anggal))?|ttl|ipk|gpa|cgpa|"
    r"date\s+of|place\s+of|student\s+(?:id|no|number)|year\s+of|entry\s+year|graduation|"
    r"program\s+studi|prodi|jurusan)\b",
    re.IGNORECASE,
)
_PRODI_STOP_LINE_RE = re.compile(
    r"^(?:nama|nik|nim|npm|nrp|nirm|nrm|stambuk|nobp|tempat|ttl|"
    r"t(?:g[l!1i]|anggal)\b|tahun\b|thn\.?\b|angkatan\b|masuk\b|lulus\b|yudisium\b|wisuda\b|"
    r"fakultas|faculty|jenjang|strata|program\s+(?:pendidikan|studi|sarjana|diploma|magister)|prodi|jurusan|"
    r"nomor|no\.(?:\s|$)|no\s+(?:induk|pokok|seri|ijaz?ah|ijasah|sk|transkrip|peserta|reg|ujian)|"
    r"seri\b|ijaz?ah\b|ijasah\b|pin\b|nina\b|ipk\b|sks\b|gpa\b|cgpa\b|predikat\b|status\b|"
    r"akreditasi|terakreditasi|jenis\s+kelamin|agama\b|alamat\b|kewarganegaraan|kurikulum|semester|"
    r"mata\s+kuliah|kode\s+mk|judul\b|nilai\b|masa\s+studi|lama\s+studi|kelas\b|jalur\b|"
    r"birth|place\s+of|date\s+of|student\s+(?:id|no|number)|year\s+of|entry|graduation|name\b|"
    r"universitas|institut|politeknik|sekolah\s+tinggi|akademi|kementerian|transkrip|transcript)\b",
    re.IGNORECASE,
)
_PRODI_VALUE_META_KV_LEFT_RE = re.compile(
    r"\b(?:tahun|thn|periode|angkatan|masuk|lulus|tanggal|tgl|nomor|no|seri|ijaz?ah|ijasah|"
    r"nim|npm|nrp|nik|nama|tempat|lahir|kelas|jalur|status|predikat|masa|lama|sk|kode|reg|"
    r"registrasi|pin|nina|ipk|sks|gpa|cgpa|jenis|kelamin|agama|alamat|yudisium|wisuda|"
    r"jenjang|strata|fakultas|semester|kurikulum|cetak|terbit|entry|year|date|place|student|serial)\b",
    re.IGNORECASE,
)
_PRODI_VALUE_BOILERPLATE_RE = re.compile(
    r"^(?:sarjana|strata\s*(?:1|2|satu|dua|i|ii)|s[\-\s]*[123]|d[\-\s]*(?:3|4|iii|iv)|"
    r"diploma\s*(?:3|4|iii|iv|tiga|empat)|reguler|non[\-\s]*reguler|pagi|malam|sore|karyawan|"
    r"aktif|lulus|cum\s*laude|dengan\s+pujian|sangat\s+memuaskan|memuaskan|"
    r"unggul|baik\s+sekali|baik|terakreditasi|indonesia|laki[\-\s]*laki|perempuan|"
    r"islam|kristen|katolik|protestan|hindu|buddha|konghucu)$",
    re.IGNORECASE,
)

_GRAD_LABEL_RE = re.compile(
    r"(?:t(?:g[l!1i]|anggal)\.?\s*(?:lulus|kelulusan|yudisium)|lulus(?:\s+pada)?\s+tanggal|dinyatakan\s+lulus|"
    r"date\s+of\s+graduation|graduated\s+(?:on|date)|yudisium)\b",
    re.IGNORECASE,
)
_DOB_LABEL_RE = re.compile(
    r"\b(?:t(?:g[l!1i]|anggal)\.?\s*lahir|tempat\s*[/,\s]*(?:dan\s*)?t(?:g[l!1i]|anggal)\.?\s*lahir|"
    r"date\s+of\s+birth|place\s+(?:and\s+date\s+)?of\s+birth|d\.?o\.?b\.?|ttl|dilahirkan)\b",
    re.IGNORECASE,
)

_AKRED_PAGE_STRONG_RE = re.compile(
    r"sertifikat\s+akreditasi|badan\s+akreditasi\s+nasional|keputusan\s+ban[\s\-]*pt|"
    r"\bban[\s\-]*pt\b|bianglala|service\.banpt\.or\.id|direktori\s+hasil\s+akreditasi|"
    r"\bpddikti\b|pangkalan\s+data\s+pendidikan\s+tinggi|akreditasi\s+institusi|status\s+akreditasi|"
    r"\blam[\s\-]*(?:ptkes|ptip|pt\b|dik|emba|infokom|teknik|sama|sppak|hukum|desain|komunikasi)\b|lembaga\s+akreditasi\s+mandiri|"
    r"tanggal\s+kedaluwarsa|tanggal\s+kadaluarsa|berlaku\s+sejak\s+tanggal|"
    r"surat\s+keterangan\s+akreditasi|penyetaraan\s+akreditasi|peringkat\s+akreditasi|"
    r"memenuhi\s+syarat\s+peringkat|\d+/sk/ban[\s\-]*pt/",
    re.IGNORECASE,
)
# Unmistakable standalone accreditation proof markers (Bianglala/PDDIKTI screenshot or full certificate/letter),
# required when a page ALSO contains core Transcript content so incidental transcript notes
# (e.g. 'Status: TERAKREDITASI Berdasarkan Keputusan BAN-PT No. 2533/SK/BAN-PT/Akred/S/VII/2019') never pass as accreditation docs.
_AKRED_STANDALONE_DOC_RE = re.compile(
    r"bianglala|service\.banpt\.or\.id|direktori\s+hasil\s+akreditasi|pencarian\s+data\s+akreditasi|"
    r"tanggal\s+kedaluwarsa|tanggal\s+kadaluarsa|tgl\.?\s*kedaluwarsa|tgl\.?\s*kadaluarsa|"
    r"memenuhi\s+syarat\s+peringkat|penyetaraan\s+akreditasi|"
    r"(?:^|\n)\s*sertifikat\s+akreditasi(?:\s+(?:perguruan\s+tinggi|program\s+studi|institusi))?\s*(?:\n|$)|"
    r"(?:^|\n)\s*surat\s+keterangan\s+akreditasi\b|"
    r"(?:pddikti|pangkalan\s+data\s+pendidikan\s+tinggi)[\s\S]{0,400}(?:profil\s+(?:perguruan\s+tinggi|program\s+studi)|riwayat\s+akreditasi|data\s+akreditasi)|"
    r"(?:profil\s+(?:perguruan\s+tinggi|program\s+studi)|riwayat\s+akreditasi|data\s+akreditasi)[\s\S]{0,400}(?:pddikti|pangkalan\s+data\s+pendidikan\s+tinggi)",
    re.IGNORECASE,
)
# Anti-negation guard: phrases like "Tidak/Belum/Bukan/Non-Terakreditasi", qualified post-colon negations/dashes,
# or English "Not Accredited" / "Non-Accredited" / "Not Yet Accredited" / "Unaccredited" must NEVER pass as inline MS or WARN.
_AKRED_QUALIFIED_LABEL = (
    r"(?:(?:status|peringkat|hasil|keterangan)\s+)?(?:ter[\s\-]*akred[il1]tas[il1]?|akred[il1]tas[il1]?|"
    r"accreditation(?:\s+(?:status|grade|rank))?)(?:\s+(?:institusi(?:\s+perguruan\s+tinggi)?|perguruan\s+tinggi|pt|program\s+studi|prodi))?"
)
_AKRED_DOC_REF_LABEL = r"(?:sk|no\.?|nomor|keputusan|sertifikat|surat\s+keterangan)\s+akred[il1]tas[il1]?"
_INLINE_AKRED_INPROGRESS_PAT = (
    r"(?:(?:masih|sedang|dalam|menunggu)\s+proses|(?:on|in)[\s\-]*process|in[\s\-]*progress|pending)"
)
_INLINE_AKRED_NEGATION_RE = re.compile(
    r"\b(?:tidak|belum|bukan|non[\s\-]*)\s*(?:ter[\s\-]*akred[il1]tas[il1]?|akred[il1]tas[il1]?)\b|"
    r"\b(?:not|non[\s\-]*)?\s*\bunaccredited\b|\b(?:not(?:\s+yet)?|non[\s\-]*)\s*accredited\b|"
    rf"\b(?:{_AKRED_QUALIFIED_LABEL}|{_AKRED_DOC_REF_LABEL})\s*[:=\-–—]+\s*(?:tidak|belum|bukan|non|none|null|nil|n/?a|kosong|{_INLINE_AKRED_INPROGRESS_PAT})\b|"
    rf"\b(?:{_AKRED_QUALIFIED_LABEL}|{_AKRED_DOC_REF_LABEL})\s+{_INLINE_AKRED_INPROGRESS_PAT}\b|"
    rf"\b(?:{_AKRED_QUALIFIED_LABEL}|{_AKRED_DOC_REF_LABEL})\s*[:=]\s*[-–—]+\s*(?:$|\()",
    re.IGNORECASE,
)
_INLINE_AKRED_HEADER_ONLY_RE = re.compile(
    rf"\b(?:{_AKRED_QUALIFIED_LABEL}|{_AKRED_DOC_REF_LABEL}(?:\s+(?:institusi(?:\s+perguruan\s+tinggi)?|perguruan\s+tinggi|pt|program\s+studi|prodi))?)\s*[:=\-–—]?\s*$",
    re.IGNORECASE,
)
_INLINE_AKRED_LAM_PAT = r"lam[\s\-]*(?:ptkes|ptip|pt\b|dik|emba|infokom|teknik|sama|sppak|hukum|desain|komunikasi)\b"
_INLINE_AKRED_VAL_AFTER_SEP_PAT = (
    r"(?:[\"'“”‘’(]?\s*(?:unggul|baik(?:\s+sekali)?|sangat\s+baik|[abc])\b|"
    r"\d|ter[\s\-]*akred[il1]tas[il1]?|accredited\b|"
    r"sk\b|no\.?|nomor\b|peringkat\b|status\b|sertifikat\b|"
    rf"ban[\s\-]*pt\b|{_INLINE_AKRED_LAM_PAT})"
)
_INLINE_AKRED_VAL_NO_SEP_PAT = (
    r"(?:[\"'“”‘’(]?\s*(?:unggul|baik(?:\s+sekali)?|sangat\s+baik|[abc])[\"'“”‘’)]?(?:\s|$|[.,;:/(-])|"
    r"ter[\s\-]*akred[il1]tas[il1]?|accredited\b|"
    r"sk\b|no\.?|nomor\b|"
    rf"ban[\s\-]*pt\b|{_INLINE_AKRED_LAM_PAT})"
)
# Explicit inline accreditation statements printed directly inside a transcript page (strong -> MS).
_INLINE_AKRED_MS_STRONG_RE = re.compile(
    r"\bter[\s\-]*akred[il1]tas[il1]?\b|"
    r"\baccredited\b|"
    r"\baccreditation(?:\s+(?:status|grade|rank))?\s*(?:[:=\-–—]\s*(?:[\"'“”‘’(]?\s*(?:unggul|baik(?:\s+sekali)?|sangat\s+baik|excellent|very\s+good|good|[abc])\b|\d|accredited\b|ter[\s\-]*akred|ban[\s\-]*pt\b|lam[\s\-]*\w+\b|sk\b|no\.?|nomor\b)|by\s+(?:ban[\s\-]*pt|lam[\s\-]*\w+)\b)|"
    r"\baccreditation\s+(?:status|grade|rank)\s+[\"'“”‘’(]?(?:excellent|very\s+good|good|unggul|baik(?:\s+sekali)?|sangat\s+baik|[abc])\b|"
    rf"\bakred[il1]tas[il1]?\s*[:=\-–—]?\s*(?:ban[\s\-]*pt\b|{_INLINE_AKRED_LAM_PAT})|"
    rf"\b{_AKRED_DOC_REF_LABEL}(?:\s+(?:institusi(?:\s+perguruan\s+tinggi)?|perguruan\s+tinggi|pt|program\s+studi|prodi))?\s*(?:[:=\-–—]\s*{_INLINE_AKRED_VAL_AFTER_SEP_PAT}|\s+{_INLINE_AKRED_VAL_NO_SEP_PAT})|"
    rf"\b(?:(?:status|peringkat)\s+)?akred[il1]tas[il1]?(?:\s+(?:institusi(?:\s+perguruan\s+tinggi)?|perguruan\s+tinggi|pt|program\s+studi|prodi))?\s*(?:[:=\-–—]\s*{_INLINE_AKRED_VAL_AFTER_SEP_PAT}|\s+{_INLINE_AKRED_VAL_NO_SEP_PAT})|"
    rf"\b(?:(?:status|peringkat)\s+)?akred[il1]tas[il1]?\s+(?:program\s+studi|prodi)\s+(?!ipk\b|gpa\b|cgpa\b|sks\b|nim\b|npm\b|nama\b|t(?:gl|anggal)\b)[a-z][a-z\s.&-]{{1,40}}\s*[:=\-–—]\s*(?:[\"'“”‘’(]?\s*(?:unggul|baik(?:\s+sekali)?|sangat\s+baik|[abc])\b|ter[\s\-]*akred[il1]tas[il1]?|accredited\b|ban[\s\-]*pt\b|{_INLINE_AKRED_LAM_PAT})|"
    r"\b(?:(?:status|peringkat)\s+)?akred[il1]tas[il1]?(?:\s+(?:institusi(?:\s+perguruan\s+tinggi)?|perguruan\s+tinggi|pt|program\s+studi|prodi))?\s*[:=\-–—]?\s*\(\s*(?:unggul|baik(?:\s+sekali)?|sangat\s+baik|[abc])\s*\)|"
    rf"\b(?:sk|keputusan|no\.?|nomor)[^\n]{{0,40}}(?:ban[\s\-]*pt|{_INLINE_AKRED_LAM_PAT})",
    re.IGNORECASE,
)
# Standalone agency/portal clues without explicit accreditation/SK/grade context (weak -> WARN 4a).
_INLINE_AKRED_WEAK_CLUE_RE = re.compile(
    r"\bban[\s\-]*pt\b|badan\s+akred[il1]tas[il1]\s+nasional|"
    r"\blam[\s\-]*(?:ptkes|ptip|pt\b|dik|emba|infokom|teknik|sama|sppak|hukum|desain|komunikasi)\b|"
    r"lembaga\s+akred[il1]tas[il1]\s+mandiri|"
    r"\bpddikti\b|pangkalan\s+data\s+pendidikan\s+tinggi|bianglala",
    re.IGNORECASE,
)
_INLINE_AKRED_GRADE_LINE_RE = re.compile(
    r"\bakred[il1]tas[il1]?\s+[\"'“”‘’]?(?:unggul|baik(?:\s+sekali)?|sangat\s+baik|[abc])[\"'“”‘’]?\b",
    re.IGNORECASE,
)
_INLINE_AKRED_LABEL_END_RE = _INLINE_AKRED_HEADER_ONLY_RE
_INLINE_COURSE_ROW_PREFIX_RE = re.compile(r"^\s*\d{1,3}\s*[.)]?\s+")

_STANDAR_KOMPETENSI_UTAMA_RE = re.compile(
    r"(?:tr[a4][nm][s5]?k?r?[il1][pb](?:t|s[il1])?\s+)?standar\s+kompetens[il1]\s+utama",
    re.IGNORECASE,
)
_S1_JENJANG_STRONG_RE = re.compile(
    r"\bs[\-\s]?1\b|\bstrata[\s\-]*(?:1|satu|i)\b|"
    r"\bprogram\s+sarjana\b(?!\s+terapan)|"
    r"\bjenjang\s*[:\-]?\s*sarjana\b(?!\s+terapan)",
    re.IGNORECASE,
)
_NON_S1_JENJANG_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    (
        re.compile(
            r"\b(?:diploma\s*(?:iv|4)|d[\-\s]*(?:iv|4)|sarjana\s+terapan)\b|\bs\.\s*tr\.",
            re.IGNORECASE,
        ),
        "D-IV",
    ),
    (
        re.compile(
            r"\b(?:diploma\s*(?:iii|3)|d[\-\s]*(?:iii|3)|ahli\s+madya)\b|\ba\.\s*md\.",
            re.IGNORECASE,
        ),
        "D-III",
    ),
    (
        re.compile(
            r"\b(?:magister|s[\-\s]?2|strata[\s\-]*(?:2|dua|ii))\b",
            re.IGNORECASE,
        ),
        "S-2",
    ),
)


def detect_non_s1_jenjang(text: str) -> str:
    """Detect explicit non-S1 degree levels (D-IV/D-III/S-2) on transcripts lacking S-1 markers."""
    src = text or ""
    if not src.strip() or _S1_JENJANG_STRONG_RE.search(src):
        return ""
    for pat, label in _NON_S1_JENJANG_PATTERNS:
        if pat.search(src):
            return label
    return ""


def detect_inline_accreditation_strength(text: str) -> tuple[bool, bool, str]:
    """Detect inline accreditation inside a transcript page, separating strong MS statements from weak clues.

    Returns `(is_strong_ms, is_any_detected, snippet)` while enforcing anti-negation and course-row guards.
    """
    unwrapped = re.sub(
        r"(\bter)-\s*\n\s*(akred[il1]tas[il1]?\b)",
        r"\1\2",
        text or "",
        flags=re.IGNORECASE,
    )
    lines = [re.sub(r"\s+", " ", raw).strip() for raw in unwrapped.splitlines()]
    lines = [ln for ln in lines if ln]

    weak_snippet = ""
    for idx, line in enumerate(lines):
        if _INLINE_COURSE_ROW_PREFIX_RE.match(line):
            continue
        if _INLINE_AKRED_NEGATION_RE.search(line):
            continue
        if (
            idx + 1 < len(lines)
            and (re.search(r"[:=\-–—]\s*$", line) or _INLINE_AKRED_HEADER_ONLY_RE.search(line))
            and _INLINE_AKRED_NEGATION_RE.search(f"{line} {lines[idx + 1]}")
        ):
            continue
        if _INLINE_AKRED_MS_STRONG_RE.search(line):
            return True, True, line[:120]
        if _INLINE_AKRED_GRADE_LINE_RE.search(line):
            return True, True, line[:120]
        if idx + 1 < len(lines) and _INLINE_AKRED_LABEL_END_RE.search(line):
            if _INLINE_COURSE_ROW_PREFIX_RE.match(lines[idx + 1]):
                continue
            joined = f"{line} {lines[idx + 1]}"
            if _INLINE_AKRED_NEGATION_RE.search(joined):
                continue
            if _INLINE_AKRED_MS_STRONG_RE.search(joined) or _INLINE_AKRED_GRADE_LINE_RE.search(joined):
                return True, True, joined[:120]
            if not weak_snippet and _INLINE_AKRED_WEAK_CLUE_RE.search(joined):
                weak_snippet = joined[:120]
        if not weak_snippet and _INLINE_AKRED_WEAK_CLUE_RE.search(line):
            weak_snippet = line[:120]
    if weak_snippet:
        return False, True, weak_snippet
    return False, False, ""


def has_explicit_inline_akred_negation(text: str) -> bool:
    """Return True if a non-course line explicitly states Not/Belum/Tidak Terakreditasi."""
    unwrapped = re.sub(
        r"(\bter)-\s*\n\s*(akred[il1]tas[il1]?\b)",
        r"\1\2",
        text or "",
        flags=re.IGNORECASE,
    )
    lines = [re.sub(r"\s+", " ", raw).strip() for raw in unwrapped.splitlines()]
    lines = [ln for ln in lines if ln]
    for idx, line in enumerate(lines):
        if _INLINE_COURSE_ROW_PREFIX_RE.match(line):
            continue
        if _INLINE_AKRED_NEGATION_RE.search(line):
            return True
        if (
            idx + 1 < len(lines)
            and (re.search(r"[:=\-–—]\s*$", line) or _INLINE_AKRED_HEADER_ONLY_RE.search(line))
            and _INLINE_AKRED_NEGATION_RE.search(f"{line} {lines[idx + 1]}")
        ):
            return True
    return False


def detect_inline_accreditation(text: str) -> tuple[bool, str]:
    """Detect inline accreditation statements or weak clues inside a transcript page (honors anti-negation)."""
    _, any_detected, snippet = detect_inline_accreditation_strength(text)
    return any_detected, snippet
_TRANSKRIP_PAGE_STRONG_RE = re.compile(
    r"tr[a4][nm][s5]?k?r?[il1][pb](?:t|s[il1])?\s+(?:[nmh][il1]l[a4][il1]?|[a4]k[a4]dem[il1][ks]|hasil\s+studi)|"
    r"d[a4]f?t[a4]r\s+(?:[nmh][il1]l[a4][il1]?|prestasi\s+akademik)|academic\s+transcript|official\s+transcript|"
    r"indeks\s+prestasi(?!\s+semester\b)|\bipk\b|\bcgpa\b|\bmata\s*kuliah\b|\bkode\s*mk\b|"
    r"\bjumlah\s+sks\b|\btotal\s+sks\b|\bsks\s+lulus\b|\bjudul\s+skripsi\b|\bjudul\s+tugas\s+akhir\b",
    re.IGNORECASE,
)
_TRANSKRIP_PAGE_CONT_RE = re.compile(
    r"t(?:g[l!1i]|anggal)\.?\s*lulus|\byudisium\b|predikat\s+kelulusan",
    re.IGNORECASE,
)
_TRANSKRIP_GRADE_TABLE_RE = re.compile(
    r"(?:mata\s*kuliah|kode\s*mk).{0,250}(?:\bsks\b|\bkredit\b|\bmutu\b|\bipk\b|\bnilai\b)|"
    r"(?:daftar\s+nilai|transkrip).{0,250}(?:\bsks\b|\bkredit\b|\bmutu\b|\bipk\b)|"
    r"\bsks\b.{0,40}\bnilai\b",
    re.IGNORECASE | re.DOTALL,
)
_TRANSKRIP_RESIDUAL_CLUE_RE = re.compile(
    r"\btranskrip\b|\btranscript\b|\bsks\b|\bmutu\b|\bbobot\b|"
    r"mata\s*kuliah|daftar\s+nilai|indeks\s+prestasi|\bipk\b|\bcgpa\b|"
    r"nilai\s+akhir|angka\s+mutu|huruf\s+mutu|sangat\s+memuaskan",
    re.IGNORECASE,
)
_IJAZAH_ONLY_CLUE_RE = re.compile(
    r"berhak\s+(?:memakai|menyandang|menggunakan)\s+gelar|memberikan\s+gelar|(?:^|\n)\s*ijazah\b",
    re.IGNORECASE,
)

_AKRED_SOURCE_RE = re.compile(
    r"\bban[\s\-]*pt\b|badan\s+akreditasi\s+nasional|bianglala|service\.banpt\.or\.id|"
    r"\bpddikti\b|pangkalan\s+data\s+pendidikan\s+tinggi|"
    r"\blam[\s\-]*(?:ptkes|ptip|pt\b|dik|emba|infokom|teknik|sama|sppak|hukum|desain|komunikasi)\b|lembaga\s+akreditasi\s+mandiri|"
    r"kemendiktisaintek|kemdiktisaintek|kemendikbud|kemenristekdikti|kementerian\s+(?:pendidikan|riset)|\bdikti\b",
    re.IGNORECASE,
)

# PT (Institution) accreditation markers
_AKRED_SK_PT_RE = re.compile(
    r"(?:sk/ban[\s\-]*pt|ban[\s\-]*pt)[^\n]{0,45}/(?:pt|aipt|apt)(?:/|\b)",
    re.IGNORECASE,
)
_AKRED_PT_PHRASE_RE = re.compile(
    r"akreditasi\s+(?:institusi\s+)?perguruan\s+tinggi|akreditasi\s+institusi|\baipt\b|"
    r"sertifikat\s+akreditasi\s+perguruan\s+tinggi|data\s+akreditasi\s+institusi|"
    r"terhadap\s+perguruan\s+tinggi",
    re.IGNORECASE,
)
_AKRED_PT_SUBJECT_RE = re.compile(
    r"menyatakan\s+bahwa\s+(?:universitas|institut|sekolah\s+tinggi|politeknik|akademi)\b",
    re.IGNORECASE,
)

# Prodi (Study Program) accreditation markers
_AKRED_SK_PRODI_RE = re.compile(
    r"(?:sk/ban[\s\-]*pt|ban[\s\-]*pt)[^\n]{0,45}/(?:s|s1|s-1|sarjana|aps)(?:/|\b)",
    re.IGNORECASE,
)
_AKRED_LAM_RE = re.compile(
    r"\blam[\s\-]*(?:ptkes|ptip|pt\b|dik|emba|infokom|teknik|sama|sppak|hukum|desain|komunikasi)\b|lembaga\s+akreditasi\s+mandiri",
    re.IGNORECASE,
)
_AKRED_PRODI_PHRASE_RE = re.compile(
    r"akreditasi\s+program\s+studi|program\s+studi[^\n]{0,90}(?:program\s+sarjana|strata\s*(?:satu|1|s-?1)|memenuhi\s+syarat|peringkat|terakreditasi|akreditasi)|"
    r"sertifikat\s+akreditasi\s+program\s+studi",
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

# Validity date range patterns
_RANGE_EXPLICIT_RE = re.compile(
    rf"(?:sejak(?:\s+tanggal)?|mulai(?:\s+tanggal)?|berlaku(?:\s+sejak)?(?:\s+tanggal)?)\s*"
    rf"(?P<d1>{_DATE_TOKEN_RAW_PAT})[^\n]{{0,55}}?(?:\n\s*)?"
    rf"(?:sampai\s+dengan|sampai|s\.?\s*d\.?|hingga|\bto\b|[-–—])\s*(?:tanggal\s+)?"
    rf"(?P<d2>{_DATE_TOKEN_RAW_PAT})",
    re.IGNORECASE,
)
_RANGE_5Y_RE = re.compile(
    rf"berlaku\s+(?:selama\s+)?5\s*(?:\(lima\)\s*)?tahun\s+(?:sejak|terhitung\s+sejak|mulai)\s*(?:tanggal\s+)?(?P<d1>{_DATE_TOKEN_RAW_PAT})",
    re.IGNORECASE,
)
_EXPIRY_LINE_RE = re.compile(
    r"kedaluwarsa|kadaluarsa|berlaku\s+s\.?\s*d\.?|masa\s+berlaku|valid\s+until|berakhir",
    re.IGNORECASE,
)

_TTE_SIGN_KW_RE = re.compile(
    r"ditandatangani\s+secara\s+elektronik|tanda\s+tangan\s+elektronik|\btte\b|\bbsre\b|"
    r"balai\s+sertifikasi\s+elektronik|verifikasi\s+dokumen|dokumen\s+ini\s+telah\s+ditandatangani|"
    r"\bdekan\b|\brektor\b|\bwakil\s+rektor\b|\bwakil\s+dekan\b|\bketua\b|\bdirektur\b|\bbaak\b",
    re.IGNORECASE,
)

_PTLN_PENYETARAAN_RE = re.compile(
    r"penyetaraan\s+ijazah|konversi\s+(?:nilai\s+)?ipk|penyetaraan\s+akreditasi|"
    r"sk\s+penyetaraan|keputusan\s+direktur\s+jenderal.{0,60}penyetaraan",
    re.IGNORECASE,
)
_PTLN_FOREIGN_RE = re.compile(
    r"bachelor\s+of\s+(?:laws|science|arts|engineering|commerce|business|economics)|"
    r"official\s+academic\s+transcript|cumulative\s+grade\s+point\s+average|"
    r"\buniversity\s+of\b|\bcollege\s+of\b|perguruan\s+tinggi\s+luar\s+negeri",
    re.IGNORECASE,
)
_INDO_PT_ANCHOR_RE = re.compile(
    r"\buniversitas\b|\binstitut\b|sekolah\s+tinggi|\bpoliteknik\b|\bfakultas\b|"
    r"mata\s+kuliah|\bsks\b|indeks\s+prestasi|republik\s+indonesia|kementerian|"
    r"program\s+studi|transkrip\s+(?:nilai|akademik)",
    re.IGNORECASE,
)

_OCR_CONFUSABLES = str.maketrans({"L": "I", "1": "I", "0": "O", "8": "B", "5": "S"})


def _normalize_ocr_year(raw_year: str) -> int | None:
    cleaned = (raw_year or "").translate(_YEAR_TRANS)
    if _YEAR_FULL_RE.fullmatch(cleaned):
        return int(cleaned)
    return None


def _match_to_iso(m: re.Match[str]) -> str:
    if m.group("iso_y"):
        y, mo, d = int(m.group("iso_y")), int(m.group("iso_m")), int(m.group("iso_d"))
    elif m.group("dmy_y"):
        d, mo, y = int(m.group("dmy_d")), int(m.group("dmy_m")), int(m.group("dmy_y"))
    elif m.group("txt_y"):
        d = int(m.group("txt_d"))
        mo = _BULAN_ALL.get((m.group("txt_m") or "").lower(), 0)
        y = _normalize_ocr_year(m.group("txt_y")) or 0
    else:
        return ""
    if 1950 <= y <= 2035 and 1 <= mo <= 12 and 1 <= d <= 31:
        return f"{y:04d}-{mo:02d}-{d:02d}"
    return ""


def _parse_date_iso(text: str) -> str:
    m = _DATE_TOKEN_RE.search(text or "")
    return _match_to_iso(m) if m else ""


def _shift_iso_years(iso: str, delta_years: int) -> str:
    if not iso or len(iso) < 10:
        return ""
    y = int(iso[:4]) + delta_years
    mo = int(iso[5:7])
    d = int(iso[8:10])
    if mo == 2 and d == 29 and not (y % 4 == 0 and (y % 100 != 0 or y % 400 == 0)):
        d = 28
    return f"{y:04d}-{mo:02d}-{d:02d}"


def _parse_ipk_float(raw: str) -> float | None:
    cleaned = re.sub(r"\s+", "", (raw or "").replace(",", "."))
    try:
        val = float(cleaned)
    except ValueError:
        return None
    if 0.0 < val <= 4.0:
        return round(val, 2)
    return None


def _extract_ipk_val_from_line(line: str, *, start_only: bool = False) -> float | None:
    s = re.sub(
        r"(?:\(\s*)?(?:skala|scale|dari|of|/)\s*4(?:[.,]0{1,2})?\s*\)?",
        " ",
        line or "",
        flags=re.IGNORECASE,
    )
    s = _DATE_TOKEN_RE.sub(" ", s).strip()
    if not s:
        return None

    m_full = re.fullmatch(r"[:;=\-–—/：]*\s*([0-4]\s*[.,]\s*\d{1,2})", s)
    if m_full:
        return _parse_ipk_float(m_full.group(1))

    m_head = re.match(
        r"^[:;=\-–—/：]*\s*([0-4][.,]\d{1,2})(?=\s|$)(?!\s*(?:sks\b|%|[.,/-]\s*\d|\d))",
        s,
        re.IGNORECASE,
    )
    if m_head:
        return _parse_ipk_float(m_head.group(1))

    if start_only:
        return None

    for m_kv in re.finditer(r"[:;=：]\s*([0-4]\s*[.,]\s*\d{1,2})(?!\s*[.,/-]\s*\d|\d)", s):
        prefix = s[: m_kv.start()]
        if _IPK_COMPETING_LABEL_RE.search(prefix):
            continue
        val = _parse_ipk_float(m_kv.group(1))
        if val is not None:
            return val
    return None


def extract_ipk_enhanced(text: str) -> float | None:
    """Extract GPA/IPK (0.00 < val <= 4.00) from PT transcript text across common Indonesian/English formats."""
    src = text or ""
    for pat in _IPK_RES:
        m = pat.search(src)
        if m:
            val = _parse_ipk_float(m.group(1))
            if val is not None:
                return val

    # Fallback for two-column / bilingual-split OCR lines (e.g. "IP Kumulatif\n<garbled GPA>\n: 3.49  Tanggal Lulus ...")
    lines = [ln.strip() for ln in src.splitlines() if ln.strip()]
    for idx, line in enumerate(lines):
        m_lbl = _IPK_LABEL_LINE_RE.search(line)
        if not m_lbl or _IPS_ONLY_LINE_RE.search(line):
            continue

        tail = _IPK_COMPETING_LABEL_RE.split(line[m_lbl.end() :], maxsplit=1)[0]
        val = _extract_ipk_val_from_line(tail, start_only=False)
        if val is not None:
            return val

        for look in (1, 2):
            if idx + look >= len(lines):
                break
            nxt = lines[idx + look]
            if _IPS_ONLY_LINE_RE.search(nxt) or re.match(
                r"^(?:jumlah\s+(?:mata\s+kuliah|sks|kredit|nilai)|total\s+(?:sks|credits?|courses?))\b",
                nxt,
                re.IGNORECASE,
            ):
                break
            if _IPK_STOP_LINE_RE.match(nxt):
                continue
            val = _extract_ipk_val_from_line(nxt, start_only=False)
            if val is not None:
                return val

        if idx > 0:
            prev = lines[idx - 1]
            if (
                not _IPS_ONLY_LINE_RE.search(prev)
                and not _IPK_COURSE_ROW_RE.match(prev)
                and not _IPK_STOP_LINE_RE.match(prev)
            ):
                val = _extract_ipk_val_from_line(prev, start_only=True)
                if val is not None:
                    return val
    return None


def _clean_field(val: str) -> str:
    val = re.sub(r"^[\s:;=\-–—.,/|：；，．·]+", "", val or "")
    val = re.sub(r"\s+", " ", val).strip()
    return val


def _is_metadata_kv_text(s: str) -> bool:
    """Return True if text looks like a right-column 'LABEL : VALUE' metadata pair (e.g. 'TAHUN MASUK : 2021')."""
    if not s:
        return False
    m = re.match(r"^([^:=]{2,36}?)\s*[:=：]\s*(.+)$", s.strip())
    if not m:
        return False
    left, right = m.group(1).strip(), m.group(2).strip()
    if _PRODI_VALUE_META_KV_LEFT_RE.search(left):
        return True
    if _DATE_TOKEN_RE.search(right) or re.fullmatch(r"[\d.\-/()\s]+", right):
        return True
    return False


def _sanitize_prodi_candidate(raw: str) -> str:
    """Clean right-column bleed, bilingual mirrors, degree suffixes, and reject metadata garbage."""
    s = _clean_field(raw)
    if not s:
        return ""
    # Strip right-column bleed (e.g. "Ilmu Hukum  Fakultas : Hukum", "Teknologi Informasi  Tahun Masuk : 2021")
    s = _PRODI_BLEED_RE.split(s)[0]
    # Strip trailing ': 2021' / ': 212410102050' / ': 17 JULI 2025' bleed while rejecting 'TAHUN MASUK : 2021'
    if re.search(r"[:=：]", s):
        parts = re.split(r"\s*[:=：]\s*", s, maxsplit=1)
        if len(parts) == 2:
            left, right = parts[0].strip(), parts[1].strip()
            if _PRODI_VALUE_META_KV_LEFT_RE.search(left):
                return ""
            if not right or _DATE_TOKEN_RE.search(right) or re.fullmatch(r"[\d.\-/()\s]+", right):
                s = left
            else:
                return ""
        elif _is_metadata_kv_text(s):
            return ""
    # Reject SK / BAN-PT / LAM decision strings
    if re.search(r"/sk/|ban[\s\-]*pt|\blam[\s\-]*(?:pt|infokom|teknik|dik|emba|sama|hukum)", s, re.IGNORECASE):
        return ""
    # Strip English bilingual mirror after "/" (e.g. "Teknik Informatika / Informatics Engineering")
    if "/" in s:
        left = s.split("/", 1)[0].strip()
        if len(re.findall(r"[A-Za-z]", left)) >= 3:
            s = left
    # Strip parenthetical degree/strata suffix like "(S-1)" or "(Strata 1)"
    s = re.sub(r"\(\s*(?:s-?1|strata\s*1|sarjana|d-?iv|s-?2)[^)]*\)", "", s, flags=re.IGNORECASE)
    s = re.sub(r"[\s:;,\-–—.|：]+$", "", s).strip()
    if len(re.findall(r"[A-Za-z]", s)) < 3:
        return ""
    if _PRODI_STOP_LINE_RE.match(s) or _PRODI_NOCOLON_BAD_CONT_RE.match(s):
        return ""
    if _PRODI_VALUE_BOILERPLATE_RE.match(s) or _PRODI_LABEL_PLACEHOLDER_RE.match(s):
        return ""
    # Reject pure dates or strings dominated by digits (years, NIM, serial numbers)
    if _DATE_TOKEN_RE.fullmatch(s):
        return ""
    alpha_cnt = len(re.findall(r"[A-Za-z]", s))
    digit_cnt = len(re.findall(r"\d", s))
    if digit_cnt > 0 and digit_cnt >= alpha_cnt:
        return ""
    if re.search(r"\b(?:19|20)\d{2}\b", s):
        return ""
    return s


def _extract_prodi_from_lines_for_pats(
    lines: list[str],
    start_re: re.Pattern[str],
    midline_re: re.Pattern[str],
    nocolon_re: re.Pattern[str] | None = None,
) -> str:
    """Run start-of-line, mid-line (colon), and optional no-colon passes for a label priority tier."""
    # Pass A: start-of-line label (with up to 2-line lookahead for ':' / value on next line)
    for idx, line in enumerate(lines):
        m = start_re.search(line)
        if not m:
            continue
        rest = _clean_field(line[m.end() :])
        if rest and not _PRODI_STOP_LINE_RE.match(rest) and not _PRODI_NOCOLON_BAD_CONT_RE.match(rest):
            cand = _sanitize_prodi_candidate(rest)
            if cand:
                return cand
            continue
        if rest and _PRODI_STOP_LINE_RE.match(rest):
            continue
        for look in range(1, 3):
            if idx + look >= len(lines):
                break
            nxt = _clean_field(lines[idx + look])
            if not nxt:
                continue
            if _PRODI_BILINGUAL_PAREN_RE.match(nxt):
                continue
            if _PRODI_STOP_LINE_RE.match(nxt) or _is_metadata_kv_text(nxt):
                break
            cand = _sanitize_prodi_candidate(nxt)
            if cand:
                return cand
            break

    # Pass B: 2-column transcript lines where label appears mid-line with explicit ':'/'='
    # (e.g. "NIM : 201900123   Program Studi : Ilmu Hukum"), excluding "Ketua/Akreditasi Program Studi :".
    for line in lines:
        for m in midline_re.finditer(line):
            prefix = line[: m.start()]
            if _PRODI_MIDLINE_FORBIDDEN_PREFIX_RE.search(prefix):
                continue
            rest = _clean_field(line[m.end() :])
            if rest and not _PRODI_STOP_LINE_RE.match(rest):
                cand = _sanitize_prodi_candidate(rest)
                if cand:
                    return cand

    # Pass C: 2-column transcript lines where OCR dropped the faint ':' after "Program Studi"
    if nocolon_re is not None:
        for line in lines:
            for m in nocolon_re.finditer(line):
                prefix = line[: m.start()]
                if _PRODI_MIDLINE_FORBIDDEN_PREFIX_RE.search(prefix):
                    continue
                rest = _clean_field(line[m.end() :])
                if rest and not _PRODI_STOP_LINE_RE.match(rest) and not _PRODI_NOCOLON_BAD_CONT_RE.match(rest):
                    cand = _sanitize_prodi_candidate(rest)
                    if cand:
                        return cand
    return ""


def extract_prodi_from_transkrip_with_kind(text: str) -> tuple[str, str]:
    """Extract Program Studi from PT transcript text, returning (value, kind).

    Prioritizes explicit 'Program Studi' / 'Prodi' / 'Study Program' over broader 'Jurusan' / 'Bidang Studi'.
    `kind` is one of: 'primary', 'secondary', 'fallback', or ''.
    """
    lines = [ln.strip() for ln in (text or "").splitlines() if ln.strip()]
    if not lines:
        return "", ""

    val = _extract_prodi_from_lines_for_pats(
        lines,
        _PRODI_PRIMARY_LABEL_RE,
        _PRODI_PRIMARY_MIDLINE_RE,
        _PRODI_MIDLINE_NOCOLON_RE,
    )
    if val:
        return val, "primary"

    val = _extract_prodi_from_lines_for_pats(
        lines,
        _PRODI_SECONDARY_LABEL_RE,
        _PRODI_SECONDARY_MIDLINE_RE,
        None,
    )
    if val:
        return val, "secondary"

    # Pass 3: Header fallback for unmistakable Hukum Islam/Syariah prodi names when OCR split
    # label & value columns across lines or garbled the "Program Studi" label.
    for line in lines[:25]:
        if _PRODI_HEADER_END_RE.search(line):
            break
        if _PRODI_COURSE_ROW_RE.match(line):
            continue
        if re.match(r"^\s*fakultas\b", line, re.IGNORECASE):
            continue
        m_sy = _PRODI_SYARIAH_HEADER_FALLBACK_RE.search(line)
        if m_sy:
            cand = _sanitize_prodi_candidate(m_sy.group(1))
            if cand:
                return cand, "fallback"

    return "", ""


def extract_prodi_from_transkrip(text: str) -> str:
    """Extract Program Studi name from PT transcript text, stripping bilingual/two-column bleed."""
    return extract_prodi_from_transkrip_with_kind(text)[0]


def _match_prodi_label_in_row_items(
    items: list[dict[str, Any]],
    label_re: re.Pattern[str],
    row_h: float,
    page_w: float,
) -> tuple[int, int, re.Match[str], str] | None:
    """Find label item (single or split 2-item like 'PROGRAM' + 'STUDI') on a deskewed OCR row."""
    n = len(items)
    for i in range(n):
        it_txt = (items[i].get("text") or "").strip()
        if not it_txt:
            continue
        # Check forbidden prefix from an immediately adjacent item in the same column
        adj_prefix = ""
        if i > 0:
            gap_prev = items[i]["u0"] - items[i - 1]["u1"]
            if gap_prev <= max(2.8 * row_h, 0.06 * page_w):
                adj_prefix = (items[i - 1].get("text") or "").strip() + " "

        candidates: list[tuple[int, str]] = [(i, it_txt)]
        if i + 1 < n:
            nxt_txt = (items[i + 1].get("text") or "").strip()
            gap_pair = items[i + 1]["u0"] - items[i]["u1"]
            if nxt_txt and gap_pair <= max(2.2 * row_h, 0.04 * page_w):
                if re.match(r"^(?:program|prog\.?|study|bidang|jurusan)$", it_txt, re.IGNORECASE) and re.match(
                    r"^(?:studi|stud[i1l!]|program)\b", nxt_txt, re.IGNORECASE
                ):
                    candidates.insert(0, (i + 1, f"{it_txt} {nxt_txt}"))
                elif label_re.match(it_txt) and _PRODI_BILINGUAL_PAREN_RE.match(nxt_txt):
                    candidates.insert(0, (i + 1, f"{it_txt} {nxt_txt}"))

        for end_i, probe_txt in candidates:
            m = label_re.match(probe_txt)
            if not m:
                # Also handle merged box like "NIM : 123   PROGRAM STUDI : ILMU HUKUM"
                m_in = re.search(rf"(?:^|[\s|]){label_re.pattern[1:]}", probe_txt, re.IGNORECASE)
                if not m_in:
                    continue
                inner_prefix = adj_prefix + probe_txt[: m_in.start()]
                if _PRODI_MIDLINE_FORBIDDEN_PREFIX_RE.search(inner_prefix):
                    continue
                return i, end_i, m_in, probe_txt
            if adj_prefix and _PRODI_MIDLINE_FORBIDDEN_PREFIX_RE.search(adj_prefix):
                continue
            return i, end_i, m, probe_txt
    return None


def _is_pure_punct_token(s: str) -> bool:
    return bool(s) and bool(re.fullmatch(r"[:;=|/\-–—.,：；·]+", s.strip()))


def locate_prodi_in_ocr_entries(entries: list[Any] | None) -> dict[str, Any] | None:
    """2D layout-aware Program Studi extractor using OCR bounding boxes.

    Prevents right-column metadata bleed (e.g. 'TAHUN MASUK : 2021', 'NIM : ...') in 2-column
    transcript headers and strictly prioritizes 'PROGRAM STUDI' / 'PRODI' over 'JURUSAN'.
    Returns {'value': str, 'kind': 'primary'|'secondary', 'bbox': [x0, y0, x1, y1]} or None.
    """
    rows = entries_to_rows(entries)
    if not rows:
        return None
    all_items = [it for r in rows for it in (r.get("items") or [])]
    if not all_items:
        return None
    min_u = min(float(it["u0"]) for it in all_items)
    max_u = max(float(it["u1"]) for it in all_items)
    page_w = max(1.0, max_u - min_u)

    header_rows: list[dict[str, Any]] = []
    for r in rows[:40]:
        if _PRODI_HEADER_END_RE.search(r.get("text") or ""):
            break
        header_rows.append(r)
    if not header_rows:
        return None

    for kind, label_re in (
        ("primary", _PRODI_PRIMARY_LABEL_RE),
        ("secondary", _PRODI_SECONDARY_LABEL_RE),
    ):
        for r_idx, row in enumerate(header_rows):
            items = row.get("items") or []
            if not items:
                continue
            row_h = max(1.0, max(float(it["vh"]) for it in items))
            hit = _match_prodi_label_in_row_items(items, label_re, row_h, page_w)
            if hit is None:
                continue
            start_i, end_i, m, probe_txt = hit
            lbl_item_start = items[start_i]
            lbl_item_end = items[end_i]
            inline_rest = _clean_field(probe_txt[m.end() :])

            used_items: list[dict[str, Any]] = list(items[start_i : end_i + 1])
            val_parts: list[str] = []
            prev_u1 = float(lbl_item_end["u1"])
            competing_u0: float | None = None
            aborted_inline = False

            if inline_rest:
                if _PRODI_STOP_LINE_RE.match(inline_rest) or _PRODI_NOCOLON_BAD_CONT_RE.match(inline_rest):
                    aborted_inline = True
                elif _is_metadata_kv_text(inline_rest):
                    aborted_inline = True
                else:
                    bleed_split = _PRODI_BLEED_RE.split(inline_rest, maxsplit=1)
                    if len(bleed_split) > 1:
                        if bleed_split[0].strip():
                            val_parts.append(bleed_split[0].strip())
                        aborted_inline = True
                    else:
                        val_parts.append(inline_rest)

            if not aborted_inline:
                for j in range(end_i + 1, len(items)):
                    it = items[j]
                    it_txt = (it.get("text") or "").strip()
                    if not it_txt:
                        continue
                    gap = float(it["u0"]) - prev_u1
                    if _is_pure_punct_token(it_txt):
                        if val_parts:
                            break
                        used_items.append(it)
                        prev_u1 = float(it["u1"])
                        continue
                    # Skip split bilingual English label box (e.g. "(Program of Study)") before value
                    if not val_parts and _PRODI_BILINGUAL_PAREN_RE.match(it_txt):
                        used_items.append(it)
                        prev_u1 = float(it["u1"])
                        continue
                    # Column gap check (stops right-column metadata bleed!)
                    if val_parts and gap > max(2.4 * row_h, 0.055 * page_w):
                        competing_u0 = float(it["u0"])
                        break
                    if not val_parts and gap > max(6.5 * row_h, 0.17 * page_w):
                        competing_u0 = float(it["u0"])
                        break
                    # Competing field label check (e.g. NIM, TAHUN MASUK, TANGGAL LULUS, FAKULTAS)
                    if (
                        _PRODI_STOP_LINE_RE.match(it_txt)
                        or _PRODI_PRIMARY_LABEL_RE.match(it_txt)
                        or _PRODI_SECONDARY_LABEL_RE.match(it_txt)
                        or _is_metadata_kv_text(it_txt)
                    ):
                        competing_u0 = float(it["u0"])
                        break
                    if val_parts and re.fullmatch(r"[\d.\-/]+", it_txt):
                        competing_u0 = float(it["u0"])
                        break
                    if not val_parts and _PRODI_NOCOLON_BAD_CONT_RE.match(it_txt):
                        competing_u0 = float(it["u0"])
                        break
                    bleed_split = _PRODI_BLEED_RE.split(it_txt, maxsplit=1)
                    if len(bleed_split) > 1:
                        if bleed_split[0].strip():
                            val_parts.append(bleed_split[0].strip())
                            used_items.append(it)
                        competing_u0 = float(it["u0"])
                        break
                    val_parts.append(it_txt)
                    used_items.append(it)
                    prev_u1 = float(it["u1"])

            cand = _sanitize_prodi_candidate(" ".join(val_parts)) if val_parts else ""
            if cand:
                bbox = [
                    min(float(it["x0"]) for it in used_items),
                    min(float(it["y0"]) for it in used_items),
                    max(float(it["x1"]) for it in used_items),
                    max(float(it["y1"]) for it in used_items),
                ]
                return {"value": cand, "kind": kind, "bbox": bbox}

            # Fallback for vertically drifted / stacked value strictly inside the same column
            label_u0 = float(lbl_item_start["u0"])
            label_u1 = float(lbl_item_end["u1"])
            col_x_min = label_u0 - 0.02 * page_w
            if competing_u0 is not None:
                col_x_max = competing_u0 - 0.008 * page_w
            elif label_u0 < min_u + 0.45 * page_w:
                col_x_max = min(max_u, max(label_u1 + 0.36 * page_w, min_u + 0.54 * page_w))
            else:
                col_x_max = max_u + 1.0

            # Check next 1-2 rows in the same column (handles stacked label\n:\nvalue)
            for look in (1, 2):
                if r_idx + look >= len(header_rows):
                    break
                nxt_row = header_rows[r_idx + look]
                nxt_items = [
                    it
                    for it in (nxt_row.get("items") or [])
                    if float(it["u0"]) >= col_x_min and float(it["u0"]) < col_x_max
                ]
                if not nxt_items:
                    continue
                nxt_non_punct = [it for it in nxt_items if not _is_pure_punct_token(it.get("text") or "")]
                if not nxt_non_punct:
                    continue
                nxt_txt = " ".join((it.get("text") or "").strip() for it in nxt_non_punct)
                if (
                    _PRODI_STOP_LINE_RE.match(nxt_txt)
                    or _PRODI_PRIMARY_LABEL_RE.match(nxt_txt)
                    or _PRODI_SECONDARY_LABEL_RE.match(nxt_txt)
                    or _is_metadata_kv_text(nxt_txt)
                ):
                    break
                # Only treat as vertical continuation if vertically close to label row
                if abs(float(nxt_row["v_mid"]) - float(row["v_mid"])) > 3.2 * row_h:
                    break
                cand_nxt = _sanitize_prodi_candidate(nxt_txt)
                if cand_nxt:
                    grp = [lbl_item_start, lbl_item_end, *nxt_non_punct]
                    bbox = [
                        min(float(it["x0"]) for it in grp),
                        min(float(it["y0"]) for it in grp),
                        max(float(it["x1"]) for it in grp),
                        max(float(it["y1"]) for it in grp),
                    ]
                    return {"value": cand_nxt, "kind": kind, "bbox": bbox}
                break

            # Check orphan drifted value item immediately above (only if no label sits left of it)
            if r_idx > 0:
                prev_row = header_rows[r_idx - 1]
                if abs(float(row["v_mid"]) - float(prev_row["v_mid"])) <= 1.4 * row_h:
                    prev_left = [
                        it
                        for it in (prev_row.get("items") or [])
                        if float(it["u1"]) < label_u1 - 0.01 * page_w and not _is_pure_punct_token(it.get("text") or "")
                    ]
                    prev_cand_items = [
                        it
                        for it in (prev_row.get("items") or [])
                        if float(it["u0"]) >= label_u1 - 0.01 * page_w
                        and float(it["u0"]) < col_x_max
                        and not _is_pure_punct_token(it.get("text") or "")
                    ]
                    if not prev_left and prev_cand_items:
                        prev_txt = " ".join((it.get("text") or "").strip() for it in prev_cand_items)
                        if (
                            not _PRODI_STOP_LINE_RE.match(prev_txt)
                            and not _is_metadata_kv_text(prev_txt)
                        ):
                            cand_prev = _sanitize_prodi_candidate(prev_txt)
                            if cand_prev:
                                grp = [lbl_item_start, lbl_item_end, *prev_cand_items]
                                bbox = [
                                    min(float(it["x0"]) for it in grp),
                                    min(float(it["y0"]) for it in grp),
                                    max(float(it["x1"]) for it in grp),
                                    max(float(it["y1"]) for it in grp),
                                ]
                                return {"value": cand_prev, "kind": kind, "bbox": bbox}
    return None


def extract_prodi_from_ocr_entries(entries: list[Any] | None) -> str:
    """Return the extracted Program Studi string from OCR entries, or '' if not found."""
    res = locate_prodi_in_ocr_entries(entries)
    return res["value"] if res else ""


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


def _expand_prodi_abbreviations(s: str) -> str:
    """Expand unambiguous Indonesian engineering abbreviations (e.g. 'T. Informatika' -> 'TEKNIK INFORMATIKA').

    Avoids ambiguous terms that could mean 'Teknologi' (e.g. 'T. Pangan', 'T. Informasi', 'T. Pertanian'),
    degree suffixes ('S.T.'), and short initials ('T.I.').
    """
    return _TEKNIK_ABBR_RE.sub("TEKNIK ", s or "")


def _norm_prodi_core(s: str) -> str:
    s = (s or "").upper()
    s = re.sub(r"\b(?:S-?1|S-?2|D-?IV|D-?III|D4|D3|SARJANA|STRATA\s*[12]|PROGRAM\s+STUDI|PRODI)\b", " ", s)
    s = s.replace("&", " DAN ")
    s = _expand_prodi_abbreviations(s)
    s = re.sub(r"[^A-Z0-9\s]", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def prodi_matches(doc_prodi: str, ref_prodi: str) -> bool:
    """Compare OCR-extracted Program Studi from Transkrip against SSCASN Program Studi.

    Allows minor OCR typos and merged/split spacing (e.g. 'TeknikInformatika' vs 'Teknik Informatika'),
    while rejecting distinct Kompulir nomenclature variants that add/drop whole words
    (e.g. 'Ilmu Administrasi Publik' vs 'Administrasi Publik' or 'Hukum Ekonomi Syariah' vs 'Hukum').
    """
    na = _norm_prodi_core(doc_prodi)
    nb = _norm_prodi_core(ref_prodi)
    if not na or not nb:
        return False
    if na == nb:
        return True
    ca, cb = na.replace(" ", ""), nb.replace(" ", "")
    if ca == cb:
        return True
    sa, sb = ca.translate(_OCR_CONFUSABLES), cb.translate(_OCR_CONFUSABLES)
    if sa == sb:
        return True
    # Reject differing token counts when not a pure spacing/confusable match
    # (prevents 'Ilmu Administrasi Publik' matching 'Administrasi Publik' via high char ratio!)
    toks_a, toks_b = na.split(), nb.split()
    if len(toks_a) != len(toks_b):
        return False
    # Reject unexpanded single-letter abbreviations fuzzy-matching full words on long suffixes
    # (e.g. 'T. Informatika Multimedia Digital' vs 'Teknologi Informatika Multimedia Digital')
    if any((len(ta) == 1 and len(tb) >= 4) or (len(tb) == 1 and len(ta) >= 4) for ta, tb in zip(toks_a, toks_b)):
        return False
    if SequenceMatcher(None, na, nb).ratio() >= 0.88:
        return True
    return SequenceMatcher(None, sa, sb).ratio() >= 0.90


def extract_graduation_date_from_transkrip(
    text: str,
    *,
    birth_dates: set[str] | tuple[str, ...] | list[str] | None = None,
) -> str:
    """Extract Tanggal Lulus / Yudisium (YYYY-MM-DD) from Transkrip PT text.

    Guards against grabbing an applicant's birth date (TTL / Tanggal Lahir) from
    adjacent or merged 2-column OCR lines.
    """
    lines = [ln.strip() for ln in (text or "").splitlines() if ln.strip()]
    known_dobs: set[str] = {
        str(d).strip()[:10]
        for d in (birth_dates or ())
        if re.match(r"^\d{4}-\d{2}-\d{2}$", str(d).strip()[:10])
    }
    for idx, line in enumerate(lines):
        m_dob = _DOB_LABEL_RE.search(line)
        if not m_dob:
            continue
        seg = line[m_dob.end() :]
        m_next_grad = _GRAD_LABEL_RE.search(seg)
        if m_next_grad:
            seg = seg[: m_next_grad.start()]
        d_iso = _parse_date_iso(seg)
        if not d_iso and idx + 1 < len(lines) and not _GRAD_LABEL_RE.search(lines[idx + 1]):
            d_iso = _parse_date_iso(lines[idx + 1])
        if d_iso and 1950 <= int(d_iso[:4]) <= 2020:
            known_dobs.add(d_iso)

    dob_years = [int(d[:4]) for d in known_dobs if re.match(r"^\d{4}-\d{2}-\d{2}$", d)]
    min_grad_year = (max(dob_years) + 15) if dob_years else 1990

    for idx, line in enumerate(lines):
        m = _GRAD_LABEL_RE.search(line)
        if not m:
            continue
        tail = line[m.end() :]
        m_next_dob = _DOB_LABEL_RE.search(tail)
        if m_next_dob:
            tail = tail[: m_next_dob.start()]
        iso = _parse_date_iso(tail)
        if not iso and idx + 1 < len(lines) and not _DOB_LABEL_RE.search(lines[idx + 1]):
            iso = _parse_date_iso(lines[idx + 1])
        if not iso:
            continue
        yr = int(iso[:4])
        if not (1990 <= yr <= 2027):
            continue
        if iso in known_dobs or yr < min_grad_year:
            continue
        return iso
    return ""


def classify_transkrip_pages(page_texts: list[str]) -> dict[str, list[int]]:
    """Separate combined PDF pages into transkrip_pages vs akreditasi_pages."""
    transkrip_pages: list[int] = []
    akreditasi_pages: list[int] = []

    for idx, txt in enumerate(page_texts):
        t = txt or ""
        has_akred = bool(_AKRED_PAGE_STRONG_RE.search(t))
        has_akred_standalone = bool(_AKRED_STANDALONE_DOC_RE.search(t))
        has_tr_core = bool(_TRANSKRIP_PAGE_STRONG_RE.search(t)) or bool(_TRANSKRIP_GRADE_TABLE_RE.search(t))
        has_tr_cont = bool(_TRANSKRIP_PAGE_CONT_RE.search(t))

        if has_akred and not has_tr_core:
            akreditasi_pages.append(idx)
        elif has_tr_core and not has_akred:
            transkrip_pages.append(idx)
        elif has_tr_core and has_akred:
            transkrip_pages.append(idx)
            # Only treat a Transcript page as ALSO holding an accreditation proof when an actual
            # accreditation screenshot (Bianglala/PDDIKTI) or certificate was pasted onto the same page;
            # inline status/SK notes printed inside a transcript do NOT satisfy the accreditation requirement.
            if has_akred_standalone:
                akreditasi_pages.append(idx)
        elif has_tr_cont:
            transkrip_pages.append(idx)
        else:
            # Continuation page of a multi-page transcript (e.g. Page 2 grade table + signature/stamp)
            # or unreadable initial page: keep with transkrip_pages unless it follows accreditation pages only.
            if not akreditasi_pages or transkrip_pages:
                transkrip_pages.append(idx)

    if not transkrip_pages and page_texts and len(akreditasi_pages) < len(page_texts):
        transkrip_pages = [i for i in range(len(page_texts)) if i not in akreditasi_pages]

    return {
        "transkrip_pages": transkrip_pages,
        "akreditasi_pages": akreditasi_pages,
    }


def _extract_expiry_line_range(line: str, *, require_expiry_kw: bool = True) -> list[tuple[str, str]]:
    """Extract a 5-year (or SK-year..expiry) range from a single Bianglala/expiry row."""
    dates = [d for d in (_match_to_iso(dm) for dm in _DATE_TOKEN_RE.finditer(line or "")) if d]
    if len(dates) != 1:
        return []
    if require_expiry_kw and not _EXPIRY_LINE_RE.search(line or ""):
        return []
    if not require_expiry_kw and not re.search(r"sk|ban[\s\-]*pt|unggul|baik|\b[abc]\b", line or "", re.IGNORECASE):
        return []
    exp = dates[0]
    exp_y = int(exp[:4])
    yrs = [int(y) for y in re.findall(r"\b(20\d{2}|199\d)\b", line or "") if int(y) < exp_y]
    sk_yrs = [y for y in yrs if 2 <= (exp_y - y) <= 6]
    start = f"{min(sk_yrs):04d}-01-01" if sk_yrs else _shift_iso_years(exp, -5)
    return [(start, exp)] if start <= exp else [(exp, start)]


def _extract_ranges_from_text(text: str) -> list[tuple[str, str]]:
    """Extract (start_iso, end_iso) validity ranges from accreditation text."""
    ranges: list[tuple[str, str]] = []
    seen: set[tuple[str, str]] = set()

    def _add(s: str, e: str) -> None:
        if not s or not e:
            return
        if s > e:
            s, e = e, s
        pair = (s, e)
        if pair not in seen:
            seen.add(pair)
            ranges.append(pair)

    for m in _RANGE_EXPLICIT_RE.finditer(text or ""):
        d1 = _parse_date_iso(m.group("d1"))
        d2 = _parse_date_iso(m.group("d2"))
        _add(d1, d2)

    for m in _RANGE_5Y_RE.finditer(text or ""):
        d1 = _parse_date_iso(m.group("d1"))
        if d1:
            _add(d1, _shift_iso_years(d1, 5))

    # Bianglala table / expiry-only fallback per line
    if not ranges:
        for line in (text or "").splitlines():
            dates = [d for d in (_match_to_iso(dm) for dm in _DATE_TOKEN_RE.finditer(line)) if d]
            if len(dates) >= 2:
                _add(dates[0], dates[-1])
            elif len(dates) == 1 and _EXPIRY_LINE_RE.search(line):
                for s, e in _extract_expiry_line_range(line, require_expiry_kw=True):
                    _add(s, e)

    # Also support multi-line Bianglala rows where "Tanggal Kedaluwarsa" is header & rows below contain YYYY-MM-DD
    if not ranges and _EXPIRY_LINE_RE.search(text or ""):
        for line in (text or "").splitlines():
            for s, e in _extract_expiry_line_range(line, require_expiry_kw=False):
                _add(s, e)

    return sorted(ranges)


def _page_has_pt_marker(txt: str) -> bool:
    if _AKRED_SK_PT_RE.search(txt) or _AKRED_PT_PHRASE_RE.search(txt):
        return True
    if _AKRED_PT_SUBJECT_RE.search(txt) and not re.search(r"program\s+studi", txt, re.IGNORECASE):
        return True
    # Bianglala / PDDIKTI Institusi table (has Perguruan Tinggi + Kedaluwarsa/SK/Peringkat, WITHOUT Program Studi/Strata)
    low = txt.lower()
    if (
        "perguruan tinggi" in low
        and ("bianglala" in low or "pddikti" in low or "kedaluwarsa" in low or "ban-pt" in low or "peringkat" in low or "akreditasi" in low)
        and "program studi" not in low
        and "strata" not in low
        and not _AKRED_LAM_RE.search(txt)
    ):
        return True
    return False


def _page_has_prodi_marker(txt: str) -> bool:
    if _is_pt_only_akred_page(txt):
        return False
    if _AKRED_SK_PRODI_RE.search(txt) or _AKRED_LAM_RE.search(txt) or _AKRED_PRODI_PHRASE_RE.search(txt):
        return True
    low = txt.lower()
    if "program studi" in low and (
        "bianglala" in low or "pddikti" in low or "kedaluwarsa" in low or "peringkat" in low or "ban-pt" in low or "strata" in low or "akreditasi" in low
    ):
        return True
    return False


def _check_ranges_against_grad(
    ranges: list[tuple[str, str]],
    grad_iso: str,
    grad_year: int | None,
) -> str:
    """Evaluate validity ranges against graduation date/year including Juknis Same-Year & Jeda tolerances."""
    if not ranges or (not grad_iso and grad_year is None):
        return "unverified"

    ordered = sorted(ranges)

    if grad_iso:
        # 1. Direct exact-date coverage
        for s, e in ordered:
            if s <= grad_iso <= e:
                return "valid"
        # 2. Juknis Bab IV No. 4 Tolerance: Jeda Akreditasi (strictly between old SK & renewal SK within <=3 yrs)
        if len(ordered) >= 2:
            for i in range(len(ordered) - 1):
                end_old = ordered[i][1]
                for j in range(i + 1, len(ordered)):
                    start_new = ordered[j][0]
                    if end_old < grad_iso < start_new and (int(start_new[:4]) - int(end_old[:4])) <= 3:
                        return "jeda"
        # 3. Juknis Bab IV No. 4 Tolerance: Akreditasi masih pada tahun yang sama dengan tahun kelulusan
        g_yr = int(grad_iso[:4])
        for s, e in ordered:
            if int(s[:4]) <= g_yr <= int(e[:4]):
                return "same_year"
        return "expired_or_mismatch"

    # Year-only fallback
    assert grad_year is not None
    for s, e in ordered:
        if int(s[:4]) <= grad_year <= int(e[:4]):
            return "valid"
    if len(ordered) >= 2:
        for i in range(len(ordered) - 1):
            end_y = int(ordered[i][1][:4])
            for j in range(i + 1, len(ordered)):
                start_y = int(ordered[j][0][:4])
                if end_y < grad_year < start_y and (start_y - end_y) <= 3:
                    return "jeda"
    return "expired_or_mismatch"


def _is_hukum_synonym(a: str, b: str) -> bool:
    na = _norm_prodi_core(a)
    nb = _norm_prodi_core(b)
    return (na == "HUKUM" and nb == "ILMU HUKUM") or (na == "ILMU HUKUM" and nb == "HUKUM")


_AKRED_PRODI_STOPWORD_RE = re.compile(
    r"^(?:program|sarjana|strata|yang|ini|pada|di|dapat|dilihat|pencarian|data|institusi|"
    r"perguruan|beranda|daftar|jenjang|terakreditasi|akreditasi|peringkat|laman|pddikti|"
    r"kementerian|badan|lembaga|nasional|keputusan|sertifikat|berlaku|tanggal)\b",
    re.IGNORECASE,
)


def _is_pt_only_akred_page(txt: str) -> bool:
    """Return True if page explicitly carries a Perguruan Tinggi SK/title without any Prodi SK/LAM-PT."""
    if _AKRED_SK_PRODI_RE.search(txt or "") or _AKRED_LAM_RE.search(txt or ""):
        return False
    if re.search(r"(?:sertifikat\s+)?akreditasi\s+program\s+studi", txt or "", re.IGNORECASE):
        return False
    return bool(_AKRED_SK_PT_RE.search(txt or ""))


_PT_SHARED_PREFIXES = (
    "UNIVERSITAS ISLAM NEGERI ",
    "UNIVERSITAS MUHAMMADIYAH ",
    "UNIVERSITAS NEGERI ",
    "UNIVERSITAS ISLAM ",
    "UNIVERSITAS KRISTEN ",
    "UNIVERSITAS KATOLIK ",
    "UNIVERSITAS ",
    "INSTITUT AGAMA ISLAM NEGERI ",
    "INSTITUT AGAMA ISLAM ",
    "INSTITUT TEKNOLOGI ",
    "INSTITUT PERTANIAN ",
    "INSTITUT SENI ",
    "INSTITUT ",
    "POLITEKNIK NEGERI ",
    "POLITEKNIK KESEHATAN ",
    "POLITEKNIK ",
    "SEKOLAH TINGGI AGAMA ISLAM NEGERI ",
    "SEKOLAH TINGGI AGAMA ISLAM ",
    "SEKOLAH TINGGI KEGURUAN DAN ILMU PENDIDIKAN ",
    "SEKOLAH TINGGI MANAJEMEN INFORMATIKA DAN KOMPUTER ",
    "SEKOLAH TINGGI ILMU SOSIAL DAN ILMU POLITIK ",
    "SEKOLAH TINGGI ILMU ",
    "SEKOLAH TINGGI ",
    "AKADEMI ",
)

_PT_NORM_REPLACEMENTS = (
    (r"\bNEGRI\b", "NEGERI"),
    (r"\bUNIV\b", "UNIVERSITAS"),
    (r"\bINST\b", "INSTITUT"),
    (r"\bPOLTEK\b", "POLITEKNIK"),
    (r"\bUIN\b", "UNIVERSITAS ISLAM NEGERI"),
    (r"\bIAIN\b", "INSTITUT AGAMA ISLAM NEGERI"),
    (r"\bSTAIN\b", "SEKOLAH TINGGI AGAMA ISLAM NEGERI"),
    (r"\bSTIE\b", "SEKOLAH TINGGI ILMU EKONOMI"),
    (r"\bSTIH\b", "SEKOLAH TINGGI ILMU HUKUM"),
    (r"\bSTIKES\b", "SEKOLAH TINGGI ILMU KESEHATAN"),
    (r"\bSTMIK\b", "SEKOLAH TINGGI MANAJEMEN INFORMATIKA DAN KOMPUTER"),
    (r"\bSTISIP\b", "SEKOLAH TINGGI ILMU SOSIAL DAN ILMU POLITIK"),
    (r"\bSTIA\b", "SEKOLAH TINGGI ILMU ADMINISTRASI"),
    (r"\bSTKIP\b", "SEKOLAH TINGGI KEGURUAN DAN ILMU PENDIDIKAN"),
    (r"\bSTIKOM\b", "SEKOLAH TINGGI ILMU KOMPUTER"),
)

_PT_REGION_SUFFIX_RE = re.compile(
    r"\s+(?:KABUPATEN|KAB|KOTA|PROVINSI|PROV|DKI|DI)\s+[A-Z]+(?:\s+[A-Z]+){0,3}$"
)

_PT_LABEL_LINE_RE = re.compile(
    r"^\s*(?:nama\s+)?perguruan\s+tinggi(?:\s*/\s*institusi)?\s*[:\-]\s*(.+)$",
    re.IGNORECASE,
)

_PT_MENYATAKAN_RE = re.compile(
    r"menyatakan\s+bahwa[\s:,\-]*\n?\s*([^\n]{4,120})",
    re.IGNORECASE,
)

_PT_ENTITY_RE = re.compile(
    r"\b(?:"
    r"Universitas|Institut|Sekolah\s+Tinggi|Politeknik|Akademi|"
    r"UIN|IAIN|STAIN|STIE|STIH|STIKES|STMIK|STISIP|STIA|STKIP|STIKOM|IKIP|UPN"
    r")\b[^\n|;]{2,95}",
    re.IGNORECASE,
)

_PT_EN_ENTITY_RE = re.compile(
    r"\b[A-Z][A-Za-z0-9.&'\-]+(?:\s+[A-Z][A-Za-z0-9.&'\-]+){0,3}\s+(?:University|Institute)\b",
)

_PT_TAIL_STOP_RE = re.compile(
    r"\b(?:memenuhi|terakreditasi|peringkat|akreditasi|berlaku|program\s+studi|fakultas|"
    r"strata|sarjana|jenjang|sk/ban|no\.?\s*sk|nomor\s+sk|kedaluwarsa|kadaluarsa|"
    r"telah|dengan\s+peringkat|pada\s+program|dapat\s+dilihat)\b",
    re.IGNORECASE,
)

_PT_GENERIC_STOP_RE = re.compile(
    r"^(?:badan\s+akreditasi|perguruan\s+tinggi|institusi\s+perguruan\s+tinggi|"
    r"program\s+studi|program\s+sarjana|sertifikat\s+akreditasi|berlaku|memenuhi|"
    r"peringkat|status|negeri|swasta|ptn|pts|yang|ini|pada|di)\b",
    re.IGNORECASE,
)


def _norm_pt_core(val: str) -> str:
    s = re.sub(r"[^A-Z0-9\s]", " ", (val or "").upper())
    s = re.sub(r"\s+", " ", s).strip()
    if not s:
        return ""
    for pat, repl in _PT_NORM_REPLACEMENTS:
        s = re.sub(pat, repl, s)
    return re.sub(r"\s+", " ", s).strip()


def _pt_core_variants(val: str) -> list[str]:
    """Return deduplicated normalized forms of a PT name (full, before-comma, and region-stripped)."""
    raw = re.sub(r"\s+", " ", (val or "")).strip()
    if not raw:
        return []
    out: list[str] = []

    def _add(cand: str) -> None:
        norm = _norm_pt_core(cand)
        if norm and norm not in out:
            out.append(norm)
        stripped = _PT_REGION_SUFFIX_RE.sub("", norm).strip()
        if stripped and len(stripped.split()) >= 2 and stripped not in out:
            out.append(stripped)

    _add(raw)
    if "," in raw:
        head = raw.split(",", 1)[0].strip()
        if len(_norm_pt_core(head).split()) >= 2:
            _add(head)
    return out


def _pt_inst_type(norm_pt: str) -> str:
    for kind in ("UNIVERSITAS", "INSTITUT", "POLITEKNIK", "SEKOLAH TINGGI", "AKADEMI"):
        if norm_pt.startswith(kind + " "):
            return kind
    return ""


def pt_matches(doc_pt: str, ref_pt: str) -> bool:
    """Compare a campus name (Perguruan Tinggi) from accreditation/transcript against SSCASN Perguruan Tinggi.

    Tolerates BAN-PT location suffixes (e.g. ', Kabupaten Lampung Selatan', ', Kota Bandung'),
    common official prefixes (UIN <-> Universitas Islam Negeri, Univ <-> Universitas), and minor OCR typos,
    while rejecting distinct campuses sharing prefixes (e.g. Institut Teknologi Sumatera vs Bandung,
    Universitas Muhammadiyah Yogyakarta vs Surakarta, Universitas Indonesia vs Universitas Islam Indonesia).
    """
    vars_a = _pt_core_variants(doc_pt)
    vars_b = _pt_core_variants(ref_pt)
    if not vars_a or not vars_b:
        return False

    for na in vars_a:
        for nb in vars_b:
            ta_kind, tb_kind = _pt_inst_type(na), _pt_inst_type(nb)
            if ta_kind and tb_kind and ta_kind != tb_kind:
                continue

            nums_a, nums_b = re.findall(r"\d+", na), re.findall(r"\d+", nb)
            if nums_a and nums_b and nums_a != nums_b:
                continue

            if na == nb:
                return True
            ca, cb = na.replace(" ", ""), nb.replace(" ", "")
            if ca == cb:
                return True
            sa, sb = ca.translate(_OCR_CONFUSABLES), cb.translate(_OCR_CONFUSABLES)
            if sa == sb:
                return True

            shared_handled = False
            for pref in _PT_SHARED_PREFIXES:
                if na.startswith(pref) and nb.startswith(pref):
                    shared_handled = True
                    rem_a = na[len(pref) :].strip()
                    rem_b = nb[len(pref) :].strip()
                    if rem_a and rem_b:
                        if SequenceMatcher(None, rem_a, rem_b).ratio() >= 0.84:
                            return True
                        ra_s = rem_a.replace(" ", "").translate(_OCR_CONFUSABLES)
                        rb_s = rem_b.replace(" ", "").translate(_OCR_CONFUSABLES)
                        if SequenceMatcher(None, ra_s, rb_s).ratio() >= 0.87:
                            return True
                        toks_a, toks_b = rem_a.split(), rem_b.split()
                        shorter, longer = (toks_a, set(toks_b)) if len(toks_a) <= len(toks_b) else (toks_b, set(toks_a))
                        if len(shorter) >= 2 and all(t in longer for t in shorter):
                            return True
                    break
            if shared_handled:
                continue

            if SequenceMatcher(None, na, nb).ratio() >= 0.88 or SequenceMatcher(None, sa, sb).ratio() >= 0.90:
                return True

    return False


def _clean_pt_candidate(raw: str) -> str:
    val = _PT_TAIL_STOP_RE.split(raw or "")[0]
    val = re.sub(r"^[\s:;=\-–—.,/|：；]+", "", val)
    val = re.sub(r"[\s:;=\-–—.,/|：；]+$", "", val)
    val = re.sub(r"\s+", " ", val).strip()
    if not val or _PT_GENERIC_STOP_RE.match(val):
        return ""
    norm = _norm_pt_core(val)
    toks = norm.split()
    if len(toks) < 2:
        return ""
    if norm in ("PERGURUAN TINGGI", "SEKOLAH TINGGI", "BADAN AKREDITASI NASIONAL PERGURUAN TINGGI"):
        return ""
    return val


def _extract_akred_pt_candidates(txt: str) -> list[str]:
    """Extract candidate Perguruan Tinggi names from an accreditation page."""
    src = txt or ""
    cands: list[str] = []
    seen_norm: set[str] = set()

    def _add(raw: str) -> None:
        c = _clean_pt_candidate(raw)
        if not c:
            return
        nk = _norm_pt_core(c)
        if nk and nk not in seen_norm:
            seen_norm.add(nk)
            cands.append(c)

    # 1. Explicit "Perguruan Tinggi : ..." label lines
    for ln in src.splitlines():
        m_lbl = _PT_LABEL_LINE_RE.match(ln)
        if m_lbl:
            _add(m_lbl.group(1))

    # 2. Subject right after "menyatakan bahwa" (BAN-PT / LAM-PT certs)
    for m_subj in _PT_MENYATAKAN_RE.finditer(src):
        subj = (m_subj.group(1) or "").strip()
        if subj and not re.match(r"^(?:program\s+studi|program\s+sarjana|prodi)\b", subj, re.IGNORECASE):
            _add(subj)

    # 3. Indonesian PT institution phrases anywhere in the page (BAN-PT Prodi cert, Bianglala rows, etc.)
    for m_ent in _PT_ENTITY_RE.finditer(src):
        _add(m_ent.group(0))

    # 4. English-styled Indonesian private PT names (e.g. Telkom University, Binus University, Perbanas Institute)
    for m_en in _PT_EN_ENTITY_RE.finditer(src):
        _add(m_en.group(0))

    return cands


def _extract_akred_prodi_single(txt: str) -> str:
    """Extract Prodi name from a single-prodi accreditation page (returns '' for PT-only or multi-row tables)."""
    if _is_pt_only_akred_page(txt):
        return ""
    lines = [ln.strip() for ln in (txt or "").splitlines() if ln.strip()]
    pipe_rows = sum(1 for ln in lines if ln.count("|") >= 2)
    sk_hits = len(re.findall(r"\d+/(?:sk/)?(?:ban[\s\-]*pt|lam[\s\-]*\w+)/", txt or "", re.IGNORECASE))
    if pipe_rows >= 2 or sk_hits >= 2:
        return ""
    cand = extract_prodi_from_transkrip(txt)
    if cand:
        cand = re.split(
            r"\s+(?:pada\s+program|pada\s+jenjang|pada\b|di\b|universitas|institut|sekolah\s+tinggi|"
            r"politeknik|akademi|program\s+sarjana|memenuhi|terakreditasi|peringkat|dapat|dilihat)\b",
            cand,
            maxsplit=1,
            flags=re.IGNORECASE,
        )[0]
        cand = re.sub(r"[\s:;,\-–—.]+$", "", cand).strip()
        if len(re.findall(r"[A-Za-z]", cand)) >= 3 and not _AKRED_PRODI_STOPWORD_RE.match(cand):
            return cand
    m = re.search(
        r"program\s+studi\s*(?::\s*|(?:sarjana\s+|strata\s*(?:1|satu)\s+)?)"
        r"([A-Za-z][A-Za-z\s&\-]{2,48}?)"
        r"(?:\s+(?:pada|di|universitas|institut|sekolah\s+tinggi|politeknik|fakultas|program\s+sarjana|strata|memenuhi|terakreditasi|peringkat|dapat|dilihat)|\s*[,.\n]|$)",
        txt or "",
        re.IGNORECASE,
    )
    if m:
        raw = re.sub(r"\s+", " ", m.group(1)).strip()
        if len(re.findall(r"[A-Za-z]", raw)) >= 3 and not _AKRED_PRODI_STOPWORD_RE.match(raw):
            return raw
    return ""


def _extract_akred_grades(txt: str) -> list[str]:
    grades: list[str] = []
    for pat, label in (
        (r"\bunggul\b", "Unggul"),
        (r"\bbaik\s+sekali\b", "Baik Sekali"),
        (r"(?:peringkat|terakreditasi|akreditasi)\s*[:\-]?\s*a\b|\|\s*a\s*\|", "A"),
        (r"(?:peringkat|terakreditasi|akreditasi)\s*[:\-]?\s*b\b|\|\s*b\s*\|", "B"),
        (r"(?:peringkat|terakreditasi|akreditasi)\s*[:\-]?\s*baik\b(?!\s+sekali)|\|\s*baik\s*\|", "Baik"),
        (r"(?:peringkat|terakreditasi|akreditasi)\s*[:\-]?\s*c\b|\|\s*c\s*\|", "C"),
    ):
        if re.search(pat, txt or "", re.IGNORECASE) and label not in grades:
            grades.append(label)
    return grades


def _extract_akred_sources(txt: str) -> list[str]:
    sources: list[str] = []
    for pat, label in (
        (r"bianglala|service\.banpt\.or\.id", "Bianglala BAN-PT"),
        (r"\bban[\s\-]*pt\b|badan\s+akreditasi\s+nasional", "BAN-PT"),
        (r"\blam[\s\-]*(?:ptkes|ptip|pt\b|dik|emba|infokom|teknik|sama|sppak|hukum|desain|komunikasi)\b|lembaga\s+akreditasi\s+mandiri", "LAM-PT"),
        (r"\bpddikti\b|pangkalan\s+data\s+pendidikan\s+tinggi", "PDDIKTI"),
        (r"kemendiktisaintek|kemdiktisaintek|kemendikbud|kemenristekdikti|kementerian\s+(?:pendidikan|riset)|\bdikti\b", "Kementerian/Dikti"),
    ):
        if re.search(pat, txt or "", re.IGNORECASE) and label not in sources:
            sources.append(label)
    return sources


_PRODI_ROW_BOILERPLATE_RE = re.compile(
    r"\b(?:s|d|sd|sampai|dengan|berlaku|sejak|hingga|tanggal|tgl|kedaluwarsa|kadaluarsa|masa|"
    r"no|nomor|sk|keputusan|sertifikat|surat|keterangan|riwayat|periode|hasil|data|profil|"
    r"aktif|masih|mulai|berakhir|akhir|awal|penetapan|ditetapkan|terbit|tercatat|daftar|beranda|"
    r"ban|pt|lam|ptkes|ptip|ptb|dik|emba|infokom|sama|sppak|pddikti|bianglala|direktori|pencarian|"
    r"badan|nasional|lembaga|mandiri|institusi|perguruan|tinggi|akreditasi|terakreditasi|peringkat|"
    r"predikat|status|unggul|baik|sekali|a|b|c|strata|akred|ppj|aps|apt|"
    r"s1|s2|s3|d3|d4|iii|iv|sarjana|program|studi|prodi|tahun|bulan|hari|valid|until|to|by|of|"
    r"januari|februari|pebruari|maret|april|mei|juni|juli|agustus|agt|agu|"
    r"september|sep|sept|oktober|okt|november|nopember|nop|desember|des|"
    r"january|february|march|may|june|july|august|october|december|jan|feb|mar|apr|jun|jul|aug|oct|dec)\b",
    re.IGNORECASE,
)
_ROW_NON_S1_STRATA_RE = re.compile(
    r"\b(?:d[\-\s]*(?:iii|iv|3|4)|diploma\s*(?:iii|iv|3|4)|ahli\s+madya|sarjana\s+terapan|"
    r"s[\-\s]*[23]|magister|doktor|strata[\s\-]*(?:2|3|dua|tiga|ii|iii))\b",
    re.IGNORECASE,
)
_ROW_S1_STRATA_RE = re.compile(
    r"\bs[\-\s]?1\b|\bstrata[\s\-]*(?:1|satu|i)\b|\bsarjana\b(?!\s+terapan)",
    re.IGNORECASE,
)
_PRODI_NON_PIPE_PREFIX_BLOCKLIST = (
    "ILMU ", "TEKNIK ", "TEKNOLOGI ", "SISTEM ", "MANAJEMEN ",
    "PENDIDIKAN ", "KOMPUTERISASI ", "ADMINISTRASI ", "SENI ",
    "DESAIN ", "REKAYASA ", "TATA ", "BAHASA ", "SASTRA ",
    "HUKUM ", "EKONOMI ", "KESEHATAN ", "KEPERAWATAN ",
    "KEBIDANAN ", "FARMASI ",
)
_PRODI_PREFIX_BLOCK_TOKENS = frozenset(p.strip() for p in _PRODI_NON_PIPE_PREFIX_BLOCKLIST)


def _extract_line_ranges(line: str, page_has_expiry_header: bool) -> list[tuple[str, str]]:
    ranges = _extract_ranges_from_text(line)
    if not ranges and page_has_expiry_header:
        ranges = _extract_expiry_line_range(line, require_expiry_kw=False)
    return ranges


def _prodi_alt_cores(ref_prodi: str) -> list[str]:
    ref_core = _norm_prodi_core(ref_prodi)
    if not ref_core:
        return []
    alt_cores = [ref_core]
    if ref_core == "ILMU HUKUM":
        alt_cores.append("HUKUM")
    elif ref_core == "HUKUM":
        alt_cores.append("ILMU HUKUM")
    return alt_cores


def _line_matches_prodi(line: str, ref_prodi: str) -> bool:
    ref_clean = (ref_prodi or "").strip()
    if not ref_clean or not (line or "").strip():
        return False
    if "|" in line:
        for cell in line.split("|"):
            c = cell.strip()
            if not c or re.match(r"^\s*fakultas\b", c, re.IGNORECASE):
                continue
            if prodi_matches(c, ref_clean) or _is_hukum_synonym(c, ref_clean):
                return True
        return False
    alt_cores = _prodi_alt_cores(ref_clean)
    if not alt_cores:
        return False
    raw_up = re.sub(r"[^A-Z0-9\s]", " ", line.upper())
    raw_up = re.sub(r"\s+", " ", raw_up).strip()
    post_guard = (
        r"(?=\s*(?:$|\d|S\s*1\b|S\s*2\b|D\s*[34]\b|D\s*III\b|D\s*IV\b|STRATA\b|SARJANA\b|"
        r"PROGRAM\b|PADA\b|DI\b|UNIVERSITAS\b|INSTITUT\b|POLITEKNIK\b|SEKOLAH\b|AKADEMI\b|"
        r"MEMENUHI\b|TERAKREDITASI\b|AKREDITASI\b|PERINGKAT\b|STATUS\b|UNGGUL\b|BAIK\b|"
        r"NO\b|SK\b|BAN\b|LAM\b|[ABC](?:\s|\d|$)))"
    )
    for ac in alt_cores:
        esc = re.escape(ac)
        allow_prefix = ac.startswith(_PRODI_NON_PIPE_PREFIX_BLOCKLIST)
        for m in re.finditer(rf"\b{esc}{post_guard}", raw_up):
            prefix = raw_up[: m.start()].rstrip()
            prev_tok = prefix.rsplit(None, 1)[-1] if prefix else ""
            if prev_tok == "FAKULTAS":
                continue
            if not allow_prefix and prev_tok in _PRODI_PREFIX_BLOCK_TOKENS:
                continue
            return True
    return False


_EXPLICIT_PRODI_HEADER_RE = re.compile(
    r"\b(?:program\s+studi|prodi|study\s+program|jurusan)\b",
    re.IGNORECASE,
)
_PURE_PT_HEADER_RE = re.compile(
    r"^(?:universitas|institut|politeknik|sekolah\s+tinggi|akademi|upn|uin|iain|stain|"
    r"badan\s+akreditasi|pangkalan\s+data)\b",
    re.IGNORECASE,
)


def _adj_line_is_other_prodi_row(adj_line: str, ref_prodi: str) -> bool:
    if not (adj_line or "").strip():
        return False
    if ref_prodi and _line_matches_prodi(adj_line, ref_prodi):
        return False
    stripped = re.sub(r"https?://\S+|\S+\.(?:or\.id|go\.id|ac\.id|php|html)\S*", " ", adj_line, flags=re.IGNORECASE)
    stripped = _DATE_TOKEN_RE.sub(" ", stripped)
    # Strip numeric SK/decision codes while preserving compact strata/Prodi tokens like S1/Akuntansi or D3/Keperawatan.
    stripped = re.sub(
        r"(?<![A-Za-z0-9\-/])(?!(?:S-?[123]|D-?[1234])\/)[A-Za-z0-9._\-/]*\d[A-Za-z0-9._\-/]*/\S+",
        " ",
        stripped,
        flags=re.IGNORECASE,
    )
    stripped = re.sub(r"\S+/(?:sk|ban[\s\-]*pt|lam[\s\-]*\w+)\S*", " ", stripped, flags=re.IGNORECASE)
    stripped = _PRODI_ROW_BOILERPLATE_RE.sub(" ", stripped)
    return any(True for _ in re.finditer(r"[A-Za-z]{3,}", stripped))


def _has_intervening_other_prodi_lines(
    lines: list[str],
    *,
    page_has_expiry_header: bool,
    ref_prodi: str,
) -> bool:
    """Return True when non-range lines contain other/stacked Prodi rows (e.g. 'Teknik Mesin')."""
    ref_p_clean = (ref_prodi or "").strip()
    non_pipe_txt = "\n".join(ln for ln in lines if "|" not in ln)
    hdr_prodi = extract_prodi_from_transkrip(non_pipe_txt)
    hdr_val_norm = _norm_prodi_core(hdr_prodi)
    first_range_idx = next(
        (i for i, ln in enumerate(lines) if _extract_line_ranges(ln, page_has_expiry_header)),
        len(lines),
    )

    for idx, ln in enumerate(lines):
        if _extract_line_ranges(ln, page_has_expiry_header):
            continue
        if not _adj_line_is_other_prodi_row(ln, ref_p_clean):
            continue
        if _EXPLICIT_PRODI_HEADER_RE.search(ln):
            if not ref_p_clean and hdr_prodi and _line_matches_prodi(ln, hdr_prodi):
                continue
            if ref_p_clean and _line_matches_prodi(ln, ref_p_clean):
                continue
        if idx > 0 and _PRODI_LABEL_RE.match(lines[idx - 1]) and not _extract_line_ranges(
            lines[idx - 1], page_has_expiry_header
        ):
            if hdr_val_norm and _norm_prodi_core(ln) == hdr_val_norm:
                if not ref_p_clean or prodi_matches(ln, ref_p_clean) or _is_hukum_synonym(ln, ref_p_clean):
                    continue
        if idx < first_range_idx and "|" not in ln and _PURE_PT_HEADER_RE.match(ln.strip()):
            continue
        return True
    return False


def _extract_row_scoped_prodi_ranges(
    lines: list[str],
    *,
    page_has_expiry_header: bool,
    page_cand: str,
    rows_with_ranges_count: int,
    raw_ranges: list[tuple[str, str]],
    ref_prodi: str,
    ref_pt: str,
) -> tuple[list[tuple[str, str]], bool]:
    """Isolate validity ranges to the applicant's Prodi row on multi-row Bianglala/PDDIKTI pages."""
    ref_p_clean = (ref_prodi or "").strip()
    range_lines = [ln for ln in lines if _extract_line_ranges(ln, page_has_expiry_header)]

    if not ref_p_clean:
        if page_cand and rows_with_ranges_count <= 1:
            return raw_ranges, False
        other_rows = sum(1 for ln in range_lines if _adj_line_is_other_prodi_row(ln, ""))
        non_pipe_txt = "\n".join(ln for ln in lines if "|" not in ln)
        hdr_prodi = extract_prodi_from_transkrip(non_pipe_txt)
        has_other_prodi = _has_intervening_other_prodi_lines(
            lines, page_has_expiry_header=page_has_expiry_header, ref_prodi=""
        )
        if other_rows == 0 and not has_other_prodi and (page_cand or hdr_prodi):
            return raw_ranges, False
        return [], True

    # Single-Prodi SK renewal history page: requires explicit Prodi header matching ref_prodi,
    # clean SK/date range rows, and NO intervening other-Prodi lines (blocks stacked multi-Prodi tables).
    all_rows_clean = bool(range_lines) and all(
        not _adj_line_is_other_prodi_row(ln, ref_p_clean) for ln in range_lines
    )
    if all_rows_clean and not _has_intervening_other_prodi_lines(
        lines, page_has_expiry_header=page_has_expiry_header, ref_prodi=ref_p_clean
    ):
        non_pipe_txt = "\n".join(ln for ln in lines if "|" not in ln)
        hdr_prodi = extract_prodi_from_transkrip(non_pipe_txt)
        hdr_matches = bool(
            hdr_prodi and (prodi_matches(hdr_prodi, ref_p_clean) or _is_hukum_synonym(hdr_prodi, ref_p_clean))
        )
        if not hdr_matches:
            hdr_matches = any(
                "|" not in ln
                and not _extract_line_ranges(ln, page_has_expiry_header)
                and _EXPLICIT_PRODI_HEADER_RE.search(ln)
                and _line_matches_prodi(ln, ref_p_clean)
                for ln in lines
            )
        if hdr_matches:
            return raw_ranges, False

    matched_entries: list[tuple[int, str, list[tuple[str, str]]]] = []
    for idx, line in enumerate(lines):
        if not _line_matches_prodi(line, ref_p_clean):
            continue
        row_ranges = _extract_line_ranges(line, page_has_expiry_header)
        if not row_ranges and idx + 1 < len(lines) and not _adj_line_is_other_prodi_row(lines[idx + 1], ref_p_clean):
            row_ranges = _extract_ranges_from_text(f"{line}\n{lines[idx + 1]}") or _extract_line_ranges(
                lines[idx + 1], page_has_expiry_header
            )
        if not row_ranges and idx - 1 >= 0 and not _adj_line_is_other_prodi_row(lines[idx - 1], ref_p_clean):
            has_prior_other_entity = False
            for k in range(idx - 2, -1, -1):
                if _extract_line_ranges(lines[k], page_has_expiry_header):
                    break
                if _adj_line_is_other_prodi_row(lines[k], ref_p_clean):
                    has_prior_other_entity = True
                    break
            if not has_prior_other_entity:
                row_ranges = _extract_ranges_from_text(f"{lines[idx - 1]}\n{line}") or _extract_line_ranges(
                    lines[idx - 1], page_has_expiry_header
                )
        if row_ranges:
            matched_entries.append((idx, line, row_ranges))

    if not matched_entries:
        return [], True

    if not _ROW_NON_S1_STRATA_RE.search(ref_p_clean):
        matched_entries = [
            entry
            for entry in matched_entries
            if not (_ROW_NON_S1_STRATA_RE.search(entry[1]) and not _ROW_S1_STRATA_RE.search(entry[1]))
        ]
        if not matched_entries:
            return [], True

    if len(matched_entries) >= 2:
        row_pts = [(entry, _extract_akred_pt_candidates(entry[1])) for entry in matched_entries]
        distinct_pt_norms = {_norm_pt_core(c) for _, cands in row_pts for c in cands if _norm_pt_core(c)}
        if len(distinct_pt_norms) >= 2:
            if ref_pt:
                pt_filtered = [entry for entry, cands in row_pts if any(pt_matches(c, ref_pt) for c in cands)]
                if not pt_filtered:
                    return [], True
                matched_entries = pt_filtered
            else:
                return [], True

    scoped: list[tuple[str, str]] = []
    seen_scoped: set[tuple[str, str]] = set()
    for _, _, r_list in matched_entries:
        for pair in r_list:
            if pair not in seen_scoped:
                seen_scoped.add(pair)
                scoped.append(pair)
    return scoped, False


def _page_has_matching_prodi_line(page_txt: str, ref_prodi: str, *, explicit_only: bool = False) -> bool:
    """Return True when a non-Fakultas, non-campus line on an accreditation page strictly matches ref_prodi."""
    for raw_ln in (page_txt or "").splitlines():
        ln = raw_ln.strip()
        if not ln:
            continue
        if re.match(r"^(?:fakultas|faculty|konsentrasi|peminatan)\b", ln, re.IGNORECASE):
            continue
        if _PURE_PT_HEADER_RE.match(ln) and "|" not in ln and not _EXPLICIT_PRODI_HEADER_RE.search(ln):
            continue
        if explicit_only and "|" not in ln and not _EXPLICIT_PRODI_HEADER_RE.search(ln):
            continue
        if _line_matches_prodi(ln, ref_prodi):
            return True
    return False


def analyze_accreditation(
    akred_texts: list[str],
    full_text: str,
    page_count: int,
    tgl_lulus: str = "",
    tahun_lulus: str = "",
    ref_prodi: str = "",
    ref_pt: str = "",
) -> dict[str, Any]:
    """Analyze accreditation pages for PT & Prodi presence, official source, PT/Prodi match, and validity vs graduation."""
    non_empty = [t for t in (akred_texts or []) if (t or "").strip()]
    has_akred_doc = len(non_empty) > 0

    has_pt = False
    has_prodi = False
    source_ok = False
    pt_ranges: list[tuple[str, str]] = []
    prodi_ranges: list[tuple[str, str]] = []
    generic_ranges: list[tuple[str, str]] = []
    akred_grades: list[str] = []
    akred_sources_found: list[str] = []
    akred_prodi_candidates: list[str] = []
    akred_prodi_page_entries: list[tuple[str, str]] = []
    akred_multi_row_ambiguous = False

    ref_pt_clean = (ref_pt or "").strip()
    ref_pt_variants = _pt_core_variants(ref_pt_clean) if ref_pt_clean else []
    akred_pt_all_cands: list[str] = []
    pt_matched_cand = ""
    pt_mismatch_cand = ""

    for txt in non_empty:
        if _AKRED_SOURCE_RE.search(txt):
            source_ok = True
        for g in _extract_akred_grades(txt):
            if g not in akred_grades:
                akred_grades.append(g)
        for s_lbl in _extract_akred_sources(txt):
            if s_lbl not in akred_sources_found:
                akred_sources_found.append(s_lbl)
        p_pt = _page_has_pt_marker(txt)
        p_prodi = _page_has_prodi_marker(txt)
        page_cand = ""
        if p_pt:
            has_pt = True
        if p_prodi:
            has_prodi = True
            page_cand = _extract_akred_prodi_single(txt)
            akred_prodi_page_entries.append((txt, page_cand))
            if page_cand and page_cand not in akred_prodi_candidates:
                akred_prodi_candidates.append(page_cand)

        # Per-page campus (Perguruan Tinggi) extraction & cross-check
        page_pt_cands = _extract_akred_pt_candidates(txt)
        for pc in page_pt_cands:
            if pc not in akred_pt_all_cands:
                akred_pt_all_cands.append(pc)
        if ref_pt_clean:
            matched_on_page = next((pc for pc in page_pt_cands if pt_matches(pc, ref_pt_clean)), None)
            if matched_on_page:
                if not pt_matched_cand:
                    pt_matched_cand = matched_on_page
            else:
                # Fallback: check whether ref_pt appears directly in normalized page text (excluding BAN-PT header)
                page_pt_norm = _norm_pt_core(
                    re.sub(r"badan\s+akreditasi\s+nasional\s+perguruan\s+tinggi", " ", txt, flags=re.IGNORECASE)
                )
                if any(len(rv) >= 5 and re.search(rf"\b{re.escape(rv)}\b", page_pt_norm) for rv in ref_pt_variants):
                    if not pt_matched_cand:
                        pt_matched_cand = ref_pt_clean
                elif page_pt_cands and not pt_mismatch_cand:
                    pt_mismatch_cand = page_pt_cands[0]

        page_has_expiry_header = bool(_EXPIRY_LINE_RE.search(txt))
        if p_prodi:
            non_pt_lines = [
                ln
                for ln in txt.splitlines()
                if not (p_pt and (_AKRED_SK_PT_RE.search(ln) or _AKRED_PT_PHRASE_RE.search(ln)))
            ]
            page_prodi_raw = _extract_ranges_from_text("\n".join(non_pt_lines))
            rows_with_ranges = 0
            for ln in non_pt_lines:
                lr = _extract_line_ranges(ln, page_has_expiry_header)
                if lr:
                    rows_with_ranges += 1
                    for pair in lr:
                        if pair not in page_prodi_raw:
                            page_prodi_raw.append(pair)
            distinct_prodi_raw = sorted(set(page_prodi_raw))
            is_multi_row_prodi = len(distinct_prodi_raw) >= 2 and (not page_cand or rows_with_ranges >= 2)
            if is_multi_row_prodi:
                scoped_prodi, page_ambig = _extract_row_scoped_prodi_ranges(
                    non_pt_lines,
                    page_has_expiry_header=page_has_expiry_header,
                    page_cand=page_cand,
                    rows_with_ranges_count=rows_with_ranges,
                    raw_ranges=distinct_prodi_raw,
                    ref_prodi=ref_prodi,
                    ref_pt=ref_pt_clean,
                )
                if page_ambig:
                    akred_multi_row_ambiguous = True
                elif scoped_prodi:
                    prodi_ranges.extend(scoped_prodi)

                if p_pt:
                    for line in txt.splitlines():
                        if _AKRED_SK_PT_RE.search(line) or _AKRED_PT_PHRASE_RE.search(line):
                            pt_ranges.extend(_extract_line_ranges(line, page_has_expiry_header))
                continue

        if p_pt and p_prodi:
            # Combined page (e.g. Bianglala screenshot showing both PT and Prodi rows)
            for line in txt.splitlines():
                lr = _extract_ranges_from_text(line)
                if not lr:
                    continue
                if _AKRED_SK_PT_RE.search(line) or _AKRED_PT_PHRASE_RE.search(line):
                    pt_ranges.extend(lr)
                elif _AKRED_SK_PRODI_RE.search(line) or _AKRED_LAM_RE.search(line) or re.search(r"program\s+studi", line, re.IGNORECASE):
                    prodi_ranges.extend(lr)
                else:
                    generic_ranges.extend(lr)
            # If ranges spanned multiple lines rather than single lines
            if not pt_ranges and not prodi_ranges and not generic_ranges:
                generic_ranges.extend(_extract_ranges_from_text(txt))
        elif p_pt:
            pt_ranges.extend(_extract_ranges_from_text(txt))
        elif p_prodi:
            prodi_ranges.extend(_extract_ranges_from_text(txt))
        else:
            generic_ranges.extend(_extract_ranges_from_text(txt))

    # Aggregate PT (campus) match across all accreditation pages
    akred_pt_checked = bool(ref_pt_clean and has_akred_doc)
    akred_pt_matches_ref: bool | None = None
    akred_pt_found = akred_pt_all_cands[0] if akred_pt_all_cands else ""
    if akred_pt_checked:
        if pt_mismatch_cand:
            akred_pt_matches_ref = False
            akred_pt_found = pt_mismatch_cand
        elif pt_matched_cand:
            akred_pt_matches_ref = True
            akred_pt_found = pt_matched_cand

    # Cross-check Prodi on accreditation pages against applicant ref_prodi (skip false alarms on multi-row Bianglala!)
    akred_prodi_found = akred_prodi_candidates[0] if akred_prodi_candidates else ""
    akred_prodi_matches_ref: bool | None = None
    ref_p_clean = (ref_prodi or "").strip()
    akred_prodi_checked = bool(ref_p_clean and akred_prodi_page_entries)
    if akred_prodi_checked:
        line_hit = any(
            _page_has_matching_prodi_line(
                pt_txt,
                ref_p_clean,
                explicit_only=bool(p_cand) and len(set(_extract_ranges_from_text(pt_txt))) < 2,
            )
            for pt_txt, p_cand in akred_prodi_page_entries
        )
        if akred_prodi_candidates:
            matched_cand = next(
                (c for c in akred_prodi_candidates if prodi_matches(c, ref_p_clean) or _is_hukum_synonym(c, ref_p_clean)),
                None,
            )
            if matched_cand:
                akred_prodi_found = matched_cand
                akred_prodi_matches_ref = True
            elif line_hit:
                akred_prodi_found = ref_p_clean
                akred_prodi_matches_ref = True
            else:
                akred_prodi_matches_ref = False
        elif line_hit:
            akred_prodi_found = ref_p_clean
            akred_prodi_matches_ref = True

    grad_iso = (tgl_lulus or "").strip()
    if grad_iso and not re.fullmatch(r"\d{4}-\d{2}-\d{2}", grad_iso):
        grad_iso = _parse_date_iso(grad_iso)
    grad_year: int | None = None
    if grad_iso:
        grad_year = int(grad_iso[:4])
    elif (tahun_lulus or "").strip():
        ym = re.search(r"(19|20)\d{2}", tahun_lulus)
        if ym:
            grad_year = int(ym.group(0))

    all_ranges = sorted(set(pt_ranges + prodi_ranges + generic_ranges))

    # Evaluate each attached entity's ranges independently:
    # 1. Prevents false cross-entity Jeda Akreditasi (old PT SK 2015-2020 + new Prodi SK 2023-2028 != jeda for 2021)
    # 2. When BOTH PT & Prodi are attached, BOTH must have readable & valid ranges (never skip an unreadable side!)
    pt_validity: str | None = None
    prodi_validity: str | None = None
    statuses: list[str] = []
    used_generic = False

    if has_pt:
        if pt_ranges:
            pt_validity = _check_ranges_against_grad(pt_ranges, grad_iso, grad_year)
        elif generic_ranges:
            pt_validity = _check_ranges_against_grad(generic_ranges, grad_iso, grad_year)
            used_generic = True
        else:
            pt_validity = "unverified"
        statuses.append(pt_validity)

    if has_prodi:
        if akred_multi_row_ambiguous:
            if prodi_ranges:
                raw_p_val = _check_ranges_against_grad(prodi_ranges, grad_iso, grad_year)
                prodi_validity = raw_p_val if raw_p_val in ("expired_or_mismatch", "same_year") else "unverified"
            else:
                prodi_validity = "unverified"
        elif prodi_ranges:
            prodi_validity = _check_ranges_against_grad(prodi_ranges, grad_iso, grad_year)
        elif generic_ranges:
            prodi_validity = _check_ranges_against_grad(generic_ranges, grad_iso, grad_year)
            used_generic = True
        else:
            prodi_validity = "unverified"
        statuses.append(prodi_validity)

    if generic_ranges and not used_generic:
        statuses.append(_check_ranges_against_grad(generic_ranges, grad_iso, grad_year))

    if not statuses:
        validity_status = "unverified"
    elif "expired_or_mismatch" in statuses:
        validity_status = "expired_or_mismatch"
    elif "same_year" in statuses:
        validity_status = "same_year"
    elif "unverified" in statuses:
        validity_status = "unverified"
    elif "jeda" in statuses:
        validity_status = "jeda"
    else:
        validity_status = "valid"

    return {
        "has_akred_doc": has_akred_doc,
        "has_pt": has_pt,
        "has_prodi": has_prodi,
        "source_ok": source_ok,
        "validity_status": validity_status,
        "pt_validity": pt_validity,
        "prodi_validity": prodi_validity,
        "ranges": [list(r) for r in all_ranges],
        "grad_used": grad_iso or (str(grad_year) if grad_year else ""),
        "akred_grad_exact": bool(grad_iso),
        "akred_multi_row_ambiguous": akred_multi_row_ambiguous,
        "akred_pt_found": akred_pt_found,
        "akred_pt_matches_ref": akred_pt_matches_ref,
        "akred_pt_checked": akred_pt_checked,
        "akred_prodi_found": akred_prodi_found,
        "akred_prodi_matches_ref": akred_prodi_matches_ref,
        "akred_prodi_checked": akred_prodi_checked,
        "akred_grades": akred_grades,
        "akred_sources_found": akred_sources_found,
    }


def recheck_accreditation_validity_online(
    *,
    v_status: str,
    akred_info: dict[str, Any],
    pt_info: dict[str, Any] | None,
    pt_name: str,
    prodi_name: str,
    tgl_lulus: str,
    tahun_lulus: str,
    formasi: str = "Umum",
    is_ptln: bool = False,
    has_negation: bool = False,
    ak_warn_4b: str = "4b",
    akred_lookup_fn: Callable[..., dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Re-check official BAN-PT Bianglala / LAM directory when an attached accreditation doc
    has `validity_status` in `("same_year", "expired_or_mismatch", "unverified")`.

    Shared by both combined S-1 Transkrip+Akreditasi (`s1_transkrip.py`) and standalone
    Akreditasi (`inspector.py`, 2-PDF side-by-side mode).
    """
    grad_lbl = str(akred_info.get("grad_used") or tgl_lulus or tahun_lulus or "-").strip() or "-"
    ranges_lbl = ", ".join(f"{r[0]} s.d. {r[1]}" for r in (akred_info.get("ranges") or [])[:4]) or "-"
    eff_pt = str(pt_name or akred_info.get("akred_pt_found") or "").strip()
    eff_prodi = str(prodi_name or akred_info.get("akred_prodi_found") or "").strip()
    eff_grad_iso = (
        str(tgl_lulus or "").strip()
        if re.match(r"^\d{4}-\d{2}-\d{2}$", str(tgl_lulus or "").strip())
        else (
            str(akred_info.get("grad_used") or "").strip()
            if re.match(r"^\d{4}-\d{2}-\d{2}$", str(akred_info.get("grad_used") or "").strip())
            else ""
        )
    )
    eff_tahun = str(tahun_lulus or "").strip() or (
        eff_grad_iso[:4] if eff_grad_iso else (grad_lbl if re.match(r"^(?:19|20)\d{2}$", grad_lbl) else "")
    )

    ref_mismatch = bool(
        (akred_info.get("akred_pt_checked") and akred_info.get("akred_pt_matches_ref") is False)
        or (akred_info.get("akred_prodi_checked") and akred_info.get("akred_prodi_matches_ref") is False)
    )
    is_cumlaude = formasi == "Cum Laude"

    missing_parts: list[str] = []
    if akred_info.get("has_pt") and akred_info.get("pt_validity") == "unverified":
        missing_parts.append("PT")
    if akred_info.get("has_prodi") and akred_info.get("prodi_validity") == "unverified":
        missing_parts.append("Prodi")
    part_hint = f" ({' & '.join(missing_parts)})" if missing_parts else ""

    if v_status == "same_year":
        base_title = f"Masa Berlaku Akreditasi Hanya Sama Tahun — Cek Visual / Web ({grad_lbl})"
        base_detail = (
            f"Rentang terbaca ({ranges_lbl}) hanya berada pada tahun yang sama dan tidak mencakup tanggal kelulusan {grad_lbl} "
            "(toleransi tahun yang sama sudah dihapus pada Juknis 9 Des 2026)."
        )
        reason_short = "hanya sama tahun dan tidak mencakup"
    elif v_status == "expired_or_mismatch":
        base_title = f"Masa Berlaku Akreditasi Perlu Dicek vs Kelulusan ({grad_lbl})"
        base_detail = f"Rentang terbaca ({ranges_lbl}) tidak mencakup tahun/tanggal {grad_lbl}."
        reason_short = "tidak mencakup"
    else:
        base_title = f"Masa Berlaku Akreditasi{part_hint} Tidak Terbaca Otomatis (Lulus: {grad_lbl})"
        base_detail = "Tanggal mulai & berakhir akreditasi PT/Prodi pada berkas terlampir tidak terbaca otomatis."
        reason_short = "belum terbaca otomatis untuk"

    default_links = build_portal_links(eff_prodi, eff_pt)
    out: dict[str, Any] = {
        "finding": {
            "severity": "WARN",
            "title": base_title,
            "detail": f"{base_detail} Cek visual apakah termasuk jeda akreditasi atau TMS 4b!",
            "tms_id": ak_warn_4b,
            "links": default_links,
        },
        "akred_ptn_ms": False,
        "akred_lookup_used": False,
        "akred_lookup_status": "",
        "akred_lookup_ms": False,
        "akred_lookup_source": "",
        "akred_lookup_detail": "",
        "akred_lookup_links": default_links,
        "akred_lookup_kode_pt": "",
        "akred_lookup_matched_pt": "",
        "akred_lookup_matched_prodi": "",
        "akred_lookup_pt_rows": [],
        "akred_lookup_prodi_rows": [],
        "promoted_pt_info": None,
    }

    # 1. Local official PTN registry check (<1ms, non-Cum Laude only)
    if (
        not is_cumlaude
        and not is_ptln
        and not has_negation
        and not ref_mismatch
        and pt_info
        and pt_info.get("status") == "ptn"
    ):
        pt_cat = pt_info.get("category") or "PTN"
        pt_name_lbl = pt_info.get("matched_name") or pt_info.get("input_pt") or eff_pt or "Perguruan Tinggi Negeri"
        kode_hint = f", kode {pt_info['kode_pt']}" if pt_info.get("kode_pt") else ""
        out["akred_ptn_ms"] = True
        out["finding"] = {
            "severity": "MS",
            "title": f"Perguruan Tinggi Negeri ({pt_cat}: {pt_name_lbl}) — MS Akreditasi",
            "detail": (
                f"Rentang pada berkas terlampir ({ranges_lbl}) {reason_short} {grad_lbl}, "
                f"namun kampus terverifikasi sebagai {pt_cat} resmi ({pt_name_lbl}{kode_hint}) sehingga dinyatakan MS."
            ),
            "tms_id": "",
            "links": default_links,
        }
        return out

    # 2. Online BAN-PT Bianglala & LAM re-check when campus + graduation date/year are known
    if is_ptln or not eff_pt or (not eff_grad_iso and not eff_tahun) or akred_lookup_fn is None:
        return out

    out["akred_lookup_used"] = True
    try:
        lookup_res = akred_lookup_fn(
            pt_name=eff_pt,
            prodi_name=eff_prodi,
            tgl_lulus=eff_grad_iso,
            tahun_lulus=eff_tahun,
        )
    except Exception as exc:
        lookup_res = {
            "status": "error",
            "source": "BAN-PT Bianglala",
            "detail": f"Gagal menghubungi BAN-PT/LAM ({type(exc).__name__}). Cek manual di portal resmi.",
            "links": default_links,
            "pt_rows": [],
            "prodi_rows": [],
        }

    status = str(lookup_res.get("status") or "")
    source = str(lookup_res.get("source") or "BAN-PT Bianglala")
    detail = str(lookup_res.get("detail") or "").strip()
    links = list(lookup_res.get("links") or default_links)
    out["akred_lookup_status"] = status
    out["akred_lookup_source"] = source
    out["akred_lookup_detail"] = detail
    out["akred_lookup_links"] = links
    out["akred_lookup_kode_pt"] = str(lookup_res.get("kode_pt") or "").strip()
    out["akred_lookup_matched_pt"] = str(lookup_res.get("matched_pt") or "").strip()
    out["akred_lookup_matched_prodi"] = str(lookup_res.get("matched_prodi") or "").strip()
    out["akred_lookup_pt_rows"] = list(lookup_res.get("pt_rows") or [])
    out["akred_lookup_prodi_rows"] = list(lookup_res.get("prodi_rows") or [])

    if status == "verified_ptn" and not is_cumlaude and not has_negation:
        matched_pt_lbl = str(lookup_res.get("matched_pt") or eff_pt).strip()
        out["promoted_pt_info"] = {
            "status": "ptn",
            "matched_name": matched_pt_lbl,
            "kode_pt": str(lookup_res.get("kode_pt") or ""),
            "category": "PTN",
        }
        if not ref_mismatch:
            out["akred_ptn_ms"] = True
            out["finding"] = {
                "severity": "MS",
                "title": f"Perguruan Tinggi Negeri ({matched_pt_lbl}) — MS Akreditasi",
                "detail": (
                    f"Rentang pada berkas terlampir ({ranges_lbl}) {reason_short} {grad_lbl}, "
                    f"namun {detail}"
                ),
                "tms_id": "",
                "links": links,
            }
            return out

    elif status == "verified_ms" and not is_cumlaude:
        if not ref_mismatch:
            out["akred_lookup_ms"] = True
            out["finding"] = {
                "severity": "MS",
                "title": f"Akreditasi Valid via Cek Online — {source} ({grad_lbl})",
                "detail": (
                    f"Rentang pada berkas terlampir ({ranges_lbl}) {reason_short} {grad_lbl}, "
                    f"namun cek ulang resmi menemukan data valid: {detail}"
                ),
                "tms_id": "",
                "links": links,
            }
            return out

    elif status == "unaccredited_tms" and not is_cumlaude:
        out["finding"] = {
            "severity": "TMS",
            "title": f"Akreditasi Tidak Terpenuhi via Cek Online BAN-PT ({grad_lbl})",
            "detail": f"{base_detail} {detail}".strip(),
            "tms_id": "4b",
            "links": links,
        }
        return out

    # Fallback: WARN with exact online lookup summary + clickable BAN-PT / LAM / PDDIKTI links
    cumlaude_note = (
        " Khusus Formasi Cum Laude, wajib PT & Prodi KEDUANYA A/Unggul — cek manual hasil resmi."
        if is_cumlaude
        else " Cek apakah termasuk jeda akreditasi atau TMS 4b!"
    )
    mismatch_note = (
        " (Catatan: berkas terlampir juga terindikasi berbeda kampus/prodi dengan SSCASN — cek 4a/4d.)"
        if ref_mismatch and status in ("verified_ms", "verified_ptn")
        else ""
    )
    warn_title = (
        f"Masa Berlaku Akreditasi Hanya Sama Tahun — Cek Web Resmi ({grad_lbl})"
        if v_status == "same_year"
        else base_title
    )
    lookup_note = f" Hasil cek online: {detail}" if detail else ""
    out["finding"] = {
        "severity": "WARN",
        "title": warn_title,
        "detail": f"{base_detail}{lookup_note}{mismatch_note}{cumlaude_note}".strip(),
        "tms_id": ak_warn_4b,
        "links": links,
    }
    return out


_CAP_BASAH_EXEMPT_PT_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("Universitas Trisakti", re.compile(r"\b(?:universitas\s+trisakti|trisakti\s+university)\b", re.IGNORECASE)),
    ("Universitas Simalungun", re.compile(r"\buniversitas\s+simalungun\b", re.IGNORECASE)),
    (
        "Universitas Kristen Indonesia (UKI)",
        re.compile(
            r"\buniversitas\s+kristen\s+indonesia\b(?!\s+(?:maluku|paulus|tomohon|toraja))",
            re.IGNORECASE,
        ),
    ),
    ("Universitas Padjadjaran", re.compile(r"\buniversitas\s+padjadj?aran\b", re.IGNORECASE)),
    (
        "Universitas Pelita Harapan (UPH)",
        re.compile(r"\b(?:universitas\s+pelita\s+harapan|pelita\s+harapan\s+university)\b", re.IGNORECASE),
    ),
    ("Universitas Telkom", re.compile(r"\b(?:universitas\s+telkom|telkom\s+university)\b", re.IGNORECASE)),
]

_CAP_BASAH_EXEMPT_EXACT_REF_ALIASES: dict[str, str] = {
    "uki": "Universitas Kristen Indonesia (UKI)",
    "uph": "Universitas Pelita Harapan (UPH)",
    "unpad": "Universitas Padjadjaran",
}


def detect_cap_basah_exempt_pt(ref_pt: str = "", tr_text: str = "") -> str:
    """Return canonical university name if exempt from wet stamp on Transkrip per Juknis Bab V Poin 8."""
    src_ref = re.sub(r"\s+", " ", (ref_pt or "").strip())
    if src_ref:
        alias_hit = _CAP_BASAH_EXEMPT_EXACT_REF_ALIASES.get(src_ref.lower())
        if alias_hit:
            return alias_hit
        for label, pat in _CAP_BASAH_EXEMPT_PT_PATTERNS:
            if pat.search(src_ref):
                return label
        return ""
    src_tr = re.sub(r"\s+", " ", (tr_text or "").strip())
    if src_tr:
        for label, pat in _CAP_BASAH_EXEMPT_PT_PATTERNS:
            if pat.search(src_tr):
                return label
    return ""


def detect_ptln_indication(full_text: str) -> dict[str, bool]:
    """Detect whether transcript appears to be from a foreign university (PTLN) and whether penyetaraan is present."""
    src = full_text or ""
    has_penyetaraan = bool(_PTLN_PENYETARAAN_RE.search(src))
    if has_penyetaraan:
        return {"is_ptln": True, "has_penyetaraan": True}
    is_foreign = bool(_PTLN_FOREIGN_RE.search(src)) and not bool(_INDO_PT_ANCHOR_RE.search(src))
    return {"is_ptln": is_foreign, "has_penyetaraan": False}


def evaluate_s1_transkrip_document(
    *,
    full_text: str,
    page_texts: list[str],
    pages_info: list[dict[str, Any]],
    page_count: int,
    quality_summary: dict[str, Any],
    formasi: str,
    reference: dict[str, str] | None,
    pdf_sig_info: dict[str, Any] | None,
    detect_title_fn: Callable[[str, str, int], tuple[bool, str]],
    detect_qr_fn: Callable[[Any], list[str]] | None,
    skl_re: re.Pattern[str],
    legalisir_re: re.Pattern[str],
    akred_lookup_fn: Callable[..., dict[str, Any]] | None = None,
) -> tuple[list[dict[str, Any]], dict[str, Any], float | None]:
    """Run complete S-1/PT Transkrip + Akreditasi validation and return (findings, checks, ipk_found)."""
    ref = reference or {}
    findings: list[dict[str, Any]] = []

    p_texts = page_texts if page_texts else ([full_text] if full_text else [])
    cls = classify_transkrip_pages(p_texts)
    tr_idxs = cls["transkrip_pages"]
    ak_idxs = cls["akreditasi_pages"]

    transkrip_missing = bool(
        p_texts
        and not tr_idxs
        and ak_idxs
        and len(ak_idxs) == len(p_texts)
        and not _TRANSKRIP_RESIDUAL_CLUE_RE.search(full_text or "")
        and not _IJAZAH_ONLY_CLUE_RE.search(full_text or "")
    )

    tr_text = "" if transkrip_missing else ("\n\n".join(p_texts[i] for i in tr_idxs if i < len(p_texts)).strip() or full_text)
    tr_lower = tr_text.lower()
    ak_texts = [p_texts[i] for i in ak_idxs if i < len(p_texts)]

    ref_prodi = (ref.get("prodi") or "").strip()
    ref_pt = (ref.get("perguruan_tinggi") or "").strip()

    tr_is_color: bool | None = None
    tr_bottom_stamp = False
    tr_grayscale_bottom_stamp = False
    lost_doc_exception = False
    ipk_found: float | None = None
    ipk_matches_ref: bool | None = None
    prodi_found = ""
    prodi_matches_ref: bool | None = None
    legalisir_detected = False
    standar_kompetensi_utama = False
    title_ok = False
    title_matched = ""
    transkrip_tte = False
    cap_basah_exempt_pt = ""
    ptln_info: dict[str, bool] = {"is_ptln": False, "has_penyetaraan": False}
    non_s1_jenjang_found = ""
    any_page_blurry = any(
        bool((p.get("quality") or {}).get("is_blurry"))
        for p in (pages_info or [])
    ) or bool(quality_summary.get("all_blurry"))
    ak_idx_set = set(ak_idxs)
    has_sparse_extra_page = bool(
        page_count >= 2
        and any(
            i not in ak_idx_set and len(re.sub(r"\s+", "", p_texts[i] or "")) < 40
            for i in range(len(p_texts))
        )
    )

    if transkrip_missing:
        akred_only_lbl = ", ".join(str(i + 1) for i in ak_idxs)
        findings.append({
            "severity": "TMS",
            "title": "Transkrip Nilai Tidak Terlampir (Hanya Bukti Akreditasi)",
            "detail": (
                f"PDF berisi {page_count} halaman yang seluruhnya merupakan dokumen/tangkapan layar Akreditasi "
                f"(hal {akred_only_lbl}) tanpa halaman Transkrip Nilai. "
                "Transkrip Nilai asli wajib diunggah bersama bukti Akreditasi (TMS 2o)."
            ),
            "tms_id": "2o",
        })
    else:
        # 1. Color & blur specifically on Transkrip pages (prevents B&W Transkrip hiding behind colored BAN-PT cert!)
        tr_qualities = [
            pages_info[i]["quality"]
            for i in tr_idxs
            if i < len(pages_info) and pages_info[i].get("quality") is not None
        ]
        if tr_qualities:
            tr_is_color = any(q["is_color"] for q in tr_qualities)
            tr_color_ratio = max(q["color_ratio"] for q in tr_qualities)
            tr_all_blurry = all(q["is_blurry"] for q in tr_qualities)
            tr_min_blur = min(q["blur_score"] for q in tr_qualities)
            tr_bottom_stamp = any(q.get("bottom_stamp") for q in tr_qualities)
            tr_grayscale_bottom_stamp = any(q.get("grayscale_bottom_stamp") for q in tr_qualities)
        else:
            tr_is_color = bool(quality_summary.get("any_color"))
            tr_color_ratio = float(quality_summary.get("max_color_ratio") or 0.0)
            tr_all_blurry = bool(quality_summary.get("all_blurry"))
            tr_min_blur = float(quality_summary.get("min_blur_score") or 0.0)
            tr_bottom_stamp = bool(quality_summary.get("any_bottom_stamp"))
            tr_grayscale_bottom_stamp = bool(quality_summary.get("any_grayscale_bottom_stamp"))

        lost_doc_exception = bool(
            _LOST_DOC_REPLACEMENT_RE.search(full_text or "")
            or (_LOST_DOC_POLICE_RE.search(full_text or "") and legalisir_re.search(full_text or ""))
        )

        if not tr_is_color:
            if lost_doc_exception:
                findings.append({
                    "severity": "WARN",
                    "title": "Indikasi Berkas Hilang/Rusak (Fotokopi Legalisir + Kehilangan/Pengganti)",
                    "detail": (
                        "Sesuai Juknis Bab IV No. 3, kondisi hilang/rusak diperbolehkan bila lengkap: "
                        "(1) fotokopi dilegalisasi, (2) surat keterangan kehilangan dari kepolisian, "
                        "dan (3) surat keterangan pengganti ber-kop resmi & TTD pejabat/Kepala Sekolah. Cek visual!"
                    ),
                    "tms_id": "",
                })
            else:
                findings.append({
                    "severity": "TMS",
                    "title": "Transkrip Terdeteksi Scan Hitam-Putih / Fotokopi",
                    "detail": f"Halaman Transkrip memiliki rasio warna sangat rendah ({tr_color_ratio*100:.2f}%). Meski halaman akreditasi berwarna, Transkrip wajib scan asli berwarna (TMS 3d).",
                    "tms_id": "3d",
                })
        else:
            findings.append({
                "severity": "MS",
                "title": "Scan Berwarna Terdeteksi pada Transkrip",
                "detail": f"Rasio piksel berwarna halaman Transkrip {tr_color_ratio*100:.2f}%.",
                "tms_id": "",
            })

        if tr_all_blurry:
            findings.append({
                "severity": "WARN",
                "title": "Potensi Transkrip Buram",
                "detail": f"Skor ketajaman halaman Transkrip rendah ({tr_min_blur}). Cek keterbacaan secara visual.",
                "tms_id": "3a",
            })

        # 2. IPK check (Transkrip OCR + cross-check vs SSCASN IPK)
        ipk_found = extract_ipk_enhanced(tr_text)
        if ipk_found is None and tr_text != full_text:
            ipk_found = extract_ipk_enhanced(full_text)

        ref_ipk_val: float | None = None
        ref_ipk_raw = (ref.get("ipk") or "").strip().replace(",", ".")
        if ref_ipk_raw:
            try:
                v = float(ref_ipk_raw)
                if 0.0 < v <= 4.0:
                    ref_ipk_val = round(v, 2)
            except ValueError:
                ref_ipk_val = None

        if ipk_found is not None:
            if ipk_found < 2.75:
                findings.append({
                    "severity": "TMS",
                    "title": f"IPK Transkrip TMS: {ipk_found:.2f} (< 2,75)",
                    "detail": "IPK pada Transkrip Nilai di bawah batas minimal 2,75 (skala 4,00).",
                    "tms_id": "3k",
                })
            elif ref_ipk_val is not None:
                if abs(ipk_found - ref_ipk_val) < 0.005:
                    ipk_matches_ref = True
                    findings.append({
                        "severity": "MS",
                        "title": f"IPK Transkrip Cocok dengan SSCASN ({ipk_found:.2f} ≥ 2,75)",
                        "detail": f"IPK Transkrip ({ipk_found:.2f}) sama dengan inputan SSCASN ({ref_ipk_val:.2f}).",
                        "tms_id": "",
                    })
                else:
                    ipk_matches_ref = False
                    findings.append({
                        "severity": "WARN",
                        "title": f"Beda IPK: Transkrip {ipk_found:.2f} ≠ SSCASN {ref_ipk_val:.2f}",
                        "detail": f"Cek visual angka IPK di Transkrip ({ipk_found:.2f}) vs SSCASN/PDDIKTI ({ref_ipk_val:.2f}) — TMS 3l jika benar berbeda.",
                        "tms_id": "3l",
                    })
            else:
                findings.append({
                    "severity": "MS",
                    "title": f"IPK Terbaca: {ipk_found:.2f} (≥ 2,75)",
                    "detail": "Memenuhi syarat minimal IPK 2,75.",
                    "tms_id": "",
                })
        else:
            findings.append({
                "severity": "WARN",
                "title": "IPK Tidak Terbaca Otomatis pada Transkrip",
                "detail": "Cek visual angka IPK pada dokumen Transkrip & cocokkan dengan SSCASN (minimal 2,75).",
                "tms_id": "",
            })

        # 3. Prodi extraction & cross-check vs SSCASN Prodi
        # Prefer 2D layout-aware extraction from OCR bounding boxes (avoids 2-column bleed like 'TAHUN MASUK : 2021')
        # and strictly prefer primary 'Program Studi'/'Prodi' over secondary 'Jurusan'/'Bidang Studi'.
        prodi_found = ""
        prodi_label_kind = ""
        for p_idx in tr_idxs:
            if p_idx < len(pages_info) and pages_info[p_idx].get("ocr_entries"):
                loc = locate_prodi_in_ocr_entries(pages_info[p_idx]["ocr_entries"])
                if loc:
                    if loc["kind"] == "primary":
                        prodi_found, prodi_label_kind = loc["value"], "primary"
                        break
                    if not prodi_found:
                        prodi_found, prodi_label_kind = loc["value"], loc["kind"]
        if not prodi_found or prodi_label_kind != "primary":
            txt_val, txt_kind = extract_prodi_from_transkrip_with_kind(tr_text)
            if txt_val and (not prodi_found or txt_kind == "primary"):
                prodi_found, prodi_label_kind = txt_val, txt_kind
        if prodi_found and ref_prodi:
            if prodi_matches(prodi_found, ref_prodi):
                prodi_matches_ref = True
                findings.append({
                    "severity": "MS",
                    "title": f"Prodi di Transkrip Cocok ({prodi_found})",
                    "detail": f"Program Studi Transkrip \"{prodi_found}\" sesuai dengan SSCASN \"{ref_prodi}\".",
                    "tms_id": "",
                })
            else:
                prodi_matches_ref = False
                findings.append({
                    "severity": "WARN",
                    "title": f"Beda Prodi: Transkrip \"{prodi_found}\" vs SSCASN \"{ref_prodi}\"",
                    "detail": "Periksa nomenklatur Program Studi pada Transkrip asli vs SSCASN & Kompulir Kualdik (TMS 3m jika tidak sesuai jabatan).",
                    "tms_id": "3m",
                })
        elif not prodi_found and ref_prodi:
            ref_core = _norm_prodi_core(ref_prodi)
            header_lines: list[str] = []
            for ln in (tr_text or "").splitlines()[:25]:
                if _PRODI_HEADER_END_RE.search(ln):
                    break
                header_lines.append(ln)
            header_slice = "\n".join(header_lines)
            if _NON_SYARIAH_HUKUM_REF_RE.match(ref_core) and _FAKULTAS_SYARIAH_RE.search(header_slice):
                prodi_matches_ref = False
                findings.append({
                    "severity": "WARN",
                    "title": "Terdeteksi 'Fakultas Syariah' pada Transkrip — Cek Prodi Asli (Bukan S-1 Hukum Umum?)",
                    "detail": (
                        f"Header Transkrip mencantumkan Fakultas Syariah sedangkan SSCASN \"{ref_prodi}\" dan Program Studi belum terbaca otomatis. "
                        "Periksa Prodi asli di Transkrip (Hukum Ekonomi Syariah / Hukum Keluarga Islam / dll. TMS 3n pada Analis KI & Pemeriksa Merek)."
                    ),
                    "tms_id": "3m",
                })

        # 4. SKL / Standar Kompetensi Utama / Legalisir / Title / Pengesahan (Cap Basah OR TTE/QR OR 6 PT Toleransi) on Transkrip pages
        if skl_re.search(tr_lower):
            findings.append({
                "severity": "TMS",
                "title": "Terdeteksi 'Transkrip Sementara / SKL'",
                "detail": "Juknis mensyaratkan Transkrip Nilai asli resmi, bukan Transkrip Sementara atau SKL.",
                "tms_id": "3f",
            })
        elif _STANDAR_KOMPETENSI_UTAMA_RE.search(tr_text):
            standar_kompetensi_utama = True
            findings.append({
                "severity": "TMS",
                "title": "Terdeteksi 'Transkrip Standar Kompetensi Utama' (TMS 3g)",
                "detail": "Dokumen yang diunggah menggunakan Transkrip Standar Kompetensi Utama, bukan Transkrip Nilai akademik resmi sesuai persyaratan (TMS 3g).",
                "tms_id": "3g",
            })
        else:
            legalisir_detected = bool(legalisir_re.search(tr_text))
            if legalisir_detected:
                if lost_doc_exception:
                    findings.append({
                        "severity": "WARN",
                        "title": "Indikasi Berkas Hilang/Rusak (Fotokopi Legalisir + Kehilangan/Pengganti)",
                        "detail": (
                            "Sesuai Juknis Bab IV No. 3, cek kelengkapan 3 dokumen wajib: fotokopi dilegalisasi, "
                            "surat keterangan kehilangan kepolisian, dan surat keterangan pengganti ber-kop resmi."
                        ),
                        "tms_id": "",
                    })
                else:
                    findings.append({
                        "severity": "WARN",
                        "title": "Terdeteksi Indikasi Legalisir / Fotokopi pada Transkrip",
                        "detail": "Terbaca kata legalisir/fotokopi/sesuai aslinya. Pastikan dokumen adalah scan asli berwarna (TMS 3d), kecuali kondisi hilang/rusak dengan suket kehilangan & pengganti.",
                        "tms_id": "3d",
                    })

            title_ok, title_matched = detect_title_fn(tr_text, "transkrip", max(1, len(tr_idxs)))
            if title_ok:
                findings.append({
                    "severity": "MS",
                    "title": f"Judul Dokumen Sesuai ({title_matched})",
                    "detail": f"Judul '{title_matched}' terbaca pada halaman Transkrip.",
                    "tms_id": "",
                })
            else:
                findings.append({
                    "severity": "WARN",
                    "title": "Judul 'Transkrip Nilai / Transkrip Akademik' Tidak Terbaca",
                    "detail": "Pastikan dokumen yang diunggah merupakan Transkrip Nilai / Transkrip Akademik asli (bukan Ijazah saja).",
                    "tms_id": "",
                })

            # Check pengesahan: colored bottom stamp on Transkrip OR TTE (PDF /Sig or QR + official signing keywords)
            if not tr_bottom_stamp:
                has_pdf_sig = bool(
                    (pdf_sig_info or {}).get("has_tte_sig")
                    or (pdf_sig_info or {}).get("sig_field_count", 0) > 0
                    or (pdf_sig_info or {}).get("has_sig_field")
                )
                has_tte_kw = bool(_TTE_SIGN_KW_RE.search(tr_text))
                has_tr_qr = False
                if has_tte_kw and detect_qr_fn is not None:
                    for i in tr_idxs:
                        if i < len(pages_info) and pages_info[i].get("bgr") is not None:
                            q_obj = pages_info[i].get("quality") or {}
                            if q_obj.get("qr_detected"):
                                has_tr_qr = True
                                break
                            vals = detect_qr_fn(pages_info[i]["bgr"])
                            if vals:
                                has_tr_qr = True
                                if pages_info[i].get("quality") is not None:
                                    pages_info[i]["quality"]["qr_detected"] = True
                                    pages_info[i]["quality"]["qr_values"] = vals
                                break
                if (has_pdf_sig and has_tte_kw) or (has_tr_qr and has_tte_kw):
                    transkrip_tte = True
                else:
                    cap_basah_exempt_pt = detect_cap_basah_exempt_pt(ref_pt, tr_text)

            if tr_bottom_stamp:
                findings.append({
                    "severity": "MS",
                    "title": "Cap Stempel Pengesahan Transkrip Terdeteksi",
                    "detail": "Terdeteksi cap stempel berwarna di bagian bawah halaman Transkrip.",
                    "tms_id": "",
                })
            elif transkrip_tte:
                findings.append({
                    "severity": "MS",
                    "title": "Pengesahan TTE / QR Digital Transkrip Terdeteksi",
                    "detail": "Terdeteksi tanda tangan elektronik / QR verifikasi pejabat pada halaman Transkrip.",
                    "tms_id": "",
                })
            elif cap_basah_exempt_pt:
                findings.append({
                    "severity": "MS",
                    "title": f"Toleransi Tanpa Cap Basah ({cap_basah_exempt_pt})",
                    "detail": (
                        f"Sesuai Juknis Bab V Poin 8 (Toleransi), Transkrip/Daftar Nilai lulusan "
                        f"{cap_basah_exempt_pt} tidak memiliki cap basah dinyatakan Memenuhi Syarat (MS)."
                    ),
                    "tms_id": "",
                })
            else:
                findings.append({
                    "severity": "WARN",
                    "title": "Cap Stempel / TTE pada Halaman Transkrip Tidak Terdeteksi",
                    "detail": "Cek visual apakah terdapat cap stempel basah / TTE & TTD pejabat berwenang pada halaman Transkrip (TMS 3e/3i).",
                    "tms_id": "3i",
                })

        # 5. Foreign University (PTLN) & Non-S1 degree guards
        ptln_info = detect_ptln_indication(full_text)
        if ptln_info["is_ptln"]:
            if ptln_info["has_penyetaraan"]:
                findings.append({
                    "severity": "WARN",
                    "title": "Lulusan PT Luar Negeri (Ada Dokumen Penyetaraan — Cek Visual)",
                    "detail": "Pastikan penyetaraan ijazah, konversi IPK, dan penyetaraan akreditasi dari Kemendiktisaintek lengkap.",
                    "tms_id": "",
                })
            else:
                findings.append({
                    "severity": "WARN",
                    "title": "Indikasi Lulusan PT Luar Negeri Tanpa Penyetaraan!",
                    "detail": "Pelamar PTLN wajib melampirkan Penyetaraan Ijazah & Konversi IPK (TMS 3t) serta Penyetaraan Akreditasi (TMS 4f).",
                    "tms_id": "3t",
                })

        non_s1_jenjang_found = detect_non_s1_jenjang(tr_text)
        if non_s1_jenjang_found:
            findings.append({
                "severity": "WARN",
                "title": f"Terdeteksi Jenjang Non-S-1 ({non_s1_jenjang_found}) pada Transkrip",
                "detail": (
                    f"Terbaca penanda jenjang {non_s1_jenjang_found} pada halaman Transkrip tanpa penanda S-1. "
                    "Pastikan pelamar benar lulusan S-1 sesuai kualifikasi jabatan (TMS 3p jika bukan S-1)."
                ),
                "tms_id": "3p",
            })

    # 6. Graduation date & Accreditation check (Formasi Umum / Disabilitas / OAP vs Cum Laude)
    ref_birth_dates = {
        d
        for d in (
            (ref.get("tgl_lahir") or "").strip()[:10],
            (ref.get("tgl_lahir_ijazah") or "").strip()[:10],
            (ref.get("tgl_lahir_ktp") or "").strip()[:10],
        )
        if re.match(r"^\d{4}-\d{2}-\d{2}$", d)
    }
    grad_date_found = extract_graduation_date_from_transkrip(tr_text, birth_dates=ref_birth_dates)
    eff_tgl_lulus = grad_date_found or (ref.get("tgl_lulus") or "").strip()
    eff_tahun_lulus = (ref.get("tahun_lulus") or "").strip() or (eff_tgl_lulus[:4] if len(eff_tgl_lulus) >= 4 else "")

    akred_info = analyze_accreditation(
        akred_texts=ak_texts,
        full_text=full_text,
        page_count=page_count,
        tgl_lulus=eff_tgl_lulus,
        tahun_lulus=eff_tahun_lulus,
        ref_prodi=ref_prodi,
        ref_pt=ref_pt,
    )

    if transkrip_missing or formasi == "Cum Laude":
        akred_inline_ms, akred_inline_detected, akred_inline_text = False, False, ""
    else:
        akred_inline_ms, akred_inline_detected, akred_inline_text = (
            detect_inline_accreditation_strength(tr_text)
        )

    pt_info: dict[str, Any] = (
        classify_pt_status(ref_pt=ref_pt, doc_text=tr_text)
        if not transkrip_missing
        else {"status": "unknown", "matched_name": "", "kode_pt": "", "category": "", "input_pt": ref_pt, "source": ""}
    )
    akred_inline_override_ms = False
    akred_ptn_ms = False
    akred_lookup_used = False
    akred_lookup_status = ""
    akred_lookup_ms = False
    akred_lookup_source = ""
    akred_lookup_detail = ""
    akred_lookup_links: list[dict[str, str]] = []
    akred_lookup_kode_pt = ""
    akred_lookup_matched_pt = ""
    akred_lookup_matched_prodi = ""
    akred_lookup_pt_rows: list[dict[str, str]] = []
    akred_lookup_prodi_rows: list[dict[str, str]] = []

    if formasi == "Cum Laude" and not transkrip_missing:
        has_cumlaude = bool(re.search(r"dengan\s+pujian|cum\s*laude", tr_lower))
        findings.append({
            "severity": "MS" if has_cumlaude else "TMS",
            "title": "Predikat 'Dengan Pujian / Cum Laude' Terbaca" if has_cumlaude else "Predikat 'Dengan Pujian / Cum Laude' TIDAK Terbaca",
            "detail": "Untuk lulusan mulai 28 Agt 2025, pastikan juga melampirkan dokumen kriteria predikat kelulusan PT (Permendiktisaintek 39/2025).",
            "tms_id": "" if has_cumlaude else "5a",
        })
    elif formasi != "Cum Laude":
        ak_warn_4a = "" if transkrip_missing else "4a"
        ak_warn_4b = "" if transkrip_missing else "4b"
        ak_warn_4c = "" if transkrip_missing else "4c"
        ak_warn_4d = "" if transkrip_missing else "4d"
        akred_inline_has_negation = bool(not transkrip_missing and has_explicit_inline_akred_negation(tr_text))
        inline_ms_candidate = bool(akred_inline_ms and not akred_inline_has_negation)
        if not akred_info["has_akred_doc"]:
            extra_page_blocked = bool(page_count >= 2 and (any_page_blurry or has_sparse_extra_page))
            inline_ms_allowed = bool(inline_ms_candidate and not extra_page_blocked)
            if inline_ms_allowed:
                akred_inline_override_ms = True
                snippet_note = f' ("{akred_inline_text}")' if akred_inline_text else ""
                findings.append({
                    "severity": "MS",
                    "title": "Keterangan Akreditasi Inline Terbaca di Transkrip (MS Akreditasi)",
                    "detail": (
                        f"Terbaca keterangan terakreditasi eksplisit pada halaman Transkrip{snippet_note} "
                        f"(PDF {page_count} hal)."
                    ),
                    "tms_id": "",
                })
            elif (
                not transkrip_missing
                and not ptln_info["is_ptln"]
                and pt_info["status"] == "ptn"
                and not akred_inline_has_negation
            ):
                pt_cat = pt_info.get("category") or "PTN"
                pt_name_lbl = pt_info.get("matched_name") or pt_info.get("input_pt") or "Perguruan Tinggi Negeri"
                kode_hint = f", kode {pt_info['kode_pt']}" if pt_info.get("kode_pt") else ""
                if not extra_page_blocked:
                    akred_ptn_ms = True
                    findings.append({
                        "severity": "MS",
                        "title": f"Perguruan Tinggi Negeri ({pt_cat}: {pt_name_lbl}) — MS Akreditasi",
                        "detail": (
                            f"Tidak ada SS maupun keterangan akreditasi inline pada Transkrip (PDF {page_count} hal), "
                            f"namun kampus terverifikasi sebagai {pt_cat} resmi ({pt_name_lbl}{kode_hint}) sehingga dinyatakan MS."
                        ),
                        "tms_id": "",
                    })
                else:
                    findings.append({
                        "severity": "WARN",
                        "title": f"PTN Terdeteksi ({pt_name_lbl}) — Cek Halaman Tambahan Buram/Kosong",
                        "detail": (
                            f"Kampus terverifikasi sebagai {pt_cat} ({pt_name_lbl}{kode_hint}), namun PDF {page_count} halaman "
                            "memiliki halaman tambahan buram/minim teks. Cek visual seluruh halaman terlebih dahulu."
                        ),
                        "tms_id": "",
                    })
            else:
                # Non-PTN (PTS) or unknown PT without SS & without strong inline accreditation:
                # NEVER immediately mark TMS 4a! Check BAN-PT / LAM directory for PTS first.
                eff_prodi_for_lookup = ref_prodi or prodi_found
                eff_pt_for_lookup = pt_info.get("input_pt") or ref_pt
                lookup_res: dict[str, Any] | None = None
                if (
                    not transkrip_missing
                    and not ptln_info["is_ptln"]
                    and pt_info["status"] == "pts"
                    and eff_pt_for_lookup
                    and akred_lookup_fn is not None
                ):
                    akred_lookup_used = True
                    try:
                        lookup_res = akred_lookup_fn(
                            pt_name=eff_pt_for_lookup,
                            prodi_name=eff_prodi_for_lookup,
                            tgl_lulus=eff_tgl_lulus,
                            tahun_lulus=eff_tahun_lulus,
                        )
                    except Exception as exc:
                        lookup_res = {
                            "status": "error",
                            "source": "BAN-PT Bianglala",
                            "detail": f"Gagal menghubungi BAN-PT/LAM ({type(exc).__name__}). Cek manual di portal resmi.",
                            "links": build_portal_links(eff_prodi_for_lookup, eff_pt_for_lookup),
                            "pt_rows": [],
                            "prodi_rows": [],
                        }

                if lookup_res is not None:
                    akred_lookup_status = str(lookup_res.get("status") or "")
                    akred_lookup_source = str(lookup_res.get("source") or "BAN-PT Bianglala")
                    akred_lookup_detail = str(lookup_res.get("detail") or "")
                    akred_lookup_links = list(lookup_res.get("links") or build_portal_links(eff_prodi_for_lookup, eff_pt_for_lookup))
                    akred_lookup_kode_pt = str(lookup_res.get("kode_pt") or "").strip()
                    akred_lookup_matched_pt = str(lookup_res.get("matched_pt") or "").strip()
                    akred_lookup_matched_prodi = str(lookup_res.get("matched_prodi") or "").strip()
                    akred_lookup_pt_rows = list(lookup_res.get("pt_rows") or [])
                    akred_lookup_prodi_rows = list(lookup_res.get("prodi_rows") or [])

                    if akred_lookup_status == "verified_ptn":
                        pt_info["status"] = "ptn"
                        pt_info["matched_name"] = lookup_res.get("matched_pt") or eff_pt_for_lookup
                        pt_info["kode_pt"] = lookup_res.get("kode_pt") or ""
                        pt_info["category"] = "PTN"
                        if not extra_page_blocked:
                            akred_ptn_ms = True
                            findings.append({
                                "severity": "MS",
                                "title": f"Perguruan Tinggi Negeri ({pt_info['matched_name']}) — MS Akreditasi",
                                "detail": akred_lookup_detail,
                                "tms_id": "",
                                "links": akred_lookup_links,
                            })
                        else:
                            findings.append({
                                "severity": "WARN",
                                "title": f"PTN Terdeteksi ({pt_info['matched_name']}) — Cek Halaman Tambahan Buram/Kosong",
                                "detail": akred_lookup_detail + " Cek visual halaman tambahan yang buram/kosong.",
                                "tms_id": "",
                                "links": akred_lookup_links,
                            })
                    elif akred_lookup_status == "verified_ms":
                        if not extra_page_blocked:
                            akred_lookup_ms = True
                            findings.append({
                                "severity": "MS",
                                "title": f"Akreditasi PTS Terverifikasi Online — {akred_lookup_source} (MS)",
                                "detail": akred_lookup_detail,
                                "tms_id": "",
                                "links": akred_lookup_links,
                            })
                        else:
                            findings.append({
                                "severity": "WARN",
                                "title": f"Akreditasi PTS Terverifikasi Online — Cek Halaman Tambahan Buram/Kosong",
                                "detail": akred_lookup_detail + " Namun PDF 2+ halaman memiliki halaman tambahan buram/kosong.",
                                "tms_id": "",
                                "links": akred_lookup_links,
                            })
                    elif akred_lookup_status == "unaccredited_tms":
                        findings.append({
                            "severity": "TMS",
                            "title": f"Akreditasi PTS Tidak Terpenuhi di BAN-PT ({lookup_res.get('matched_pt') or eff_pt_for_lookup})",
                            "detail": akred_lookup_detail,
                            "tms_id": "4b",
                            "links": akred_lookup_links,
                        })
                    else:
                        inline_hint = (
                            f' (Terbaca petunjuk lemah di Transkrip: "{akred_inline_text}".)'
                            if akred_inline_detected and akred_inline_text
                            else ""
                        )
                        findings.append({
                            "severity": "WARN",
                            "title": f"PTS Tanpa SS Akreditasi — Cek Manual di BAN-PT / LAM ({eff_pt_for_lookup})",
                            "detail": f"{akred_lookup_detail}{inline_hint}",
                            "tms_id": ak_warn_4a,
                            "links": akred_lookup_links,
                        })
                elif akred_inline_detected:
                    snippet_note = f' ("{akred_inline_text}")' if akred_inline_text else ""
                    akred_lookup_links = build_portal_links(eff_prodi_for_lookup, eff_pt_for_lookup)
                    findings.append({
                        "severity": "WARN",
                        "title": "Ada Keterangan Akreditasi di Transkrip — Cek Manual (Bukan Mutlak TMS 4a)",
                        "detail": (
                            f"Terbaca keterangan akreditasi inline pada halaman Transkrip{snippet_note} "
                            f"(PDF {page_count} hal). Bukan mutlak TMS 4a — cek manual kesesuaian akreditasi/SK pada tahun kelulusan di BAN-PT / LAM."
                        ),
                        "tms_id": ak_warn_4a,
                        "links": akred_lookup_links,
                    })
                elif pt_info["status"] == "pts":
                    akred_lookup_links = build_portal_links(eff_prodi_for_lookup, eff_pt_for_lookup)
                    findings.append({
                        "severity": "WARN",
                        "title": f"PTS Tanpa SS Akreditasi — Wajib Cek di BAN-PT / LAM ({eff_pt_for_lookup})",
                        "detail": (
                            f"PDF {page_count} halaman tanpa SS maupun keterangan akreditasi inline pada Transkrip PTS ({eff_pt_for_lookup}). "
                            "Tidak langsung TMS — wajib cek akreditasi PT/Prodi saat kelulusan di BAN-PT atau LAM terkait."
                        ),
                        "tms_id": ak_warn_4a,
                        "links": akred_lookup_links,
                    })
                else:
                    akred_lookup_links = build_portal_links(eff_prodi_for_lookup, eff_pt_for_lookup)
                    findings.append({
                        "severity": "WARN",
                        "title": "Bukti Akreditasi Tidak Terbaca — Cek Status PTN/PTS & BAN-PT/LAM",
                        "detail": (
                            f"PDF {page_count} halaman tanpa SS maupun keterangan akreditasi inline, dan nama Perguruan Tinggi belum teridentifikasi sebagai PTN. "
                            "Jika PTN maka MS; jika PTS wajib cek akreditasi PT/Prodi di BAN-PT atau LAM terkait (tidak langsung TMS)."
                        ),
                        "tms_id": ak_warn_4a,
                        "links": akred_lookup_links,
                    })
        elif inline_ms_candidate:
            # Transcript itself already carries an explicit "Terakreditasi..." statement (no negation):
            # accept directly as MS without re-checking attached accreditation pages or calling BAN-PT/LAM.
            akred_inline_override_ms = True
            snippet_note = f' ("{akred_inline_text}")' if akred_inline_text else ""
            findings.append({
                "severity": "MS",
                "title": "Keterangan Akreditasi Inline Terbaca di Transkrip (MS Akreditasi)",
                "detail": (
                    f"Terbaca keterangan terakreditasi eksplisit pada halaman Transkrip{snippet_note} "
                    f"(PDF {page_count} hal) — sudah MS, tidak perlu cek ulang bukti akreditasi."
                ),
                "tms_id": "",
            })
        else:
            # PT & Prodi completeness (Juknis Bab IV No. 4: Toleransi hanya melampirkan salah satu PT / Prodi utk Umum/Disab/OAP)
            akred_pages_lbl = ", ".join(str(i + 1) for i in ak_idxs)
            if akred_info["has_pt"] and akred_info["has_prodi"]:
                findings.append({
                    "severity": "MS",
                    "title": "Bukti Akreditasi PT & Prodi Terdeteksi dalam PDF",
                    "detail": f"Terdeteksi dokumen akreditasi Perguruan Tinggi & Program Studi (hal {akred_pages_lbl}).",
                    "tms_id": "",
                })
            elif akred_info["has_pt"] and not akred_info["has_prodi"]:
                findings.append({
                    "severity": "MS",
                    "title": "Bukti Akreditasi PT Terdeteksi (MS — Toleransi Salah Satu PT/Prodi)",
                    "detail": f"Sesuai Juknis Bab IV No. 4, melampirkan salah satu Akreditasi PT atau Prodi diperbolehkan untuk Formasi {formasi} (hal {akred_pages_lbl}).",
                    "tms_id": "",
                })
            elif akred_info["has_prodi"] and not akred_info["has_pt"]:
                findings.append({
                    "severity": "MS",
                    "title": "Bukti Akreditasi Prodi Terdeteksi (MS — Toleransi Salah Satu PT/Prodi)",
                    "detail": f"Sesuai Juknis Bab IV No. 4, melampirkan salah satu Akreditasi PT atau Prodi diperbolehkan untuk Formasi {formasi} (hal {akred_pages_lbl}).",
                    "tms_id": "",
                })
            else:
                findings.append({
                    "severity": "WARN",
                    "title": "Bukti Akreditasi Terdeteksi — Cek Kelengkapan PT / Prodi",
                    "detail": "Pastikan bukti Akreditasi Perguruan Tinggi atau Program Studi tercantum jelas.",
                    "tms_id": ak_warn_4a,
                })

            # Campus (Perguruan Tinggi) consistency on Akreditasi pages vs applicant SSCASN Perguruan Tinggi
            if akred_info.get("akred_pt_checked"):
                pt_m = akred_info.get("akred_pt_matches_ref")
                pt_f = akred_info.get("akred_pt_found", "")
                if pt_m is True:
                    findings.append({
                        "severity": "MS",
                        "title": f"Nama Kampus Akreditasi Cocok ({pt_f or ref_pt})",
                        "detail": f"Perguruan Tinggi pada bukti akreditasi (\"{pt_f or ref_pt}\") sesuai dengan riwayat pendidikan SSCASN (\"{ref_pt}\").",
                        "tms_id": "",
                    })
                elif pt_m is False:
                    findings.append({
                        "severity": "WARN",
                        "title": f"Kampus pada Akreditasi Berbeda: \"{pt_f or '-'}\" vs SSCASN \"{ref_pt}\"",
                        "detail": "Pastikan sertifikat/bukti Akreditasi yang dilampirkan memang untuk Perguruan Tinggi asal pelamar (bukan kampus lain — cek TMS 4a).",
                        "tms_id": ak_warn_4a,
                    })
                else:
                    findings.append({
                        "severity": "WARN",
                        "title": f"Nama Kampus pada Akreditasi Tidak Terbaca Otomatis (SSCASN: \"{ref_pt}\")",
                        "detail": "Cek visual nama Perguruan Tinggi pada bukti akreditasi agar sesuai dengan riwayat pendidikan SSCASN (cek TMS 4a).",
                        "tms_id": ak_warn_4a,
                    })

            # Prodi consistency on Akreditasi Prodi page vs applicant SSCASN Prodi
            if akred_info.get("akred_prodi_checked"):
                pr_m = akred_info.get("akred_prodi_matches_ref")
                pr_f = akred_info.get("akred_prodi_found", "")
                if pr_m is True:
                    findings.append({
                        "severity": "MS",
                        "title": f"Prodi pada Akreditasi Cocok ({pr_f or ref_prodi})",
                        "detail": f"Program Studi pada bukti akreditasi (\"{pr_f or ref_prodi}\") sesuai dengan Program Studi SSCASN (\"{ref_prodi}\").",
                        "tms_id": "",
                    })
                elif pr_m is False:
                    findings.append({
                        "severity": "WARN",
                        "title": f"Prodi pada Akreditasi Berbeda: \"{pr_f or '-'}\" vs SSCASN \"{ref_prodi}\"",
                        "detail": "Pastikan sertifikat/bukti Akreditasi Program Studi yang dilampirkan memang untuk Program Studi pelamar (bukan prodi lain — cek TMS 4d).",
                        "tms_id": ak_warn_4d,
                    })
                else:
                    findings.append({
                        "severity": "WARN",
                        "title": f"Program Studi pada Akreditasi Tidak Terbaca Otomatis (SSCASN: \"{ref_prodi}\")",
                        "detail": "Cek visual nama Program Studi pada bukti akreditasi agar sesuai dengan Program Studi yang dilamar (cek TMS 4d).",
                        "tms_id": ak_warn_4d,
                    })

            # Official source (4c — Juknis Bab IV No. 4b: BAN-PT / LAM-PT / PDDIKTI / Kementerian)
            if akred_info["source_ok"]:
                findings.append({
                    "severity": "MS",
                    "title": "Sumber Resmi Akreditasi Terdeteksi (BAN-PT / LAM-PT / PDDIKTI / Kementerian)",
                    "detail": "Sesuai ketentuan sumber resmi Juknis Bab IV No. 4 (Bianglala BAN-PT, sertifikat/SK BAN-PT/LAM-PT, PDDIKTI, atau surat Kementerian).",
                    "tms_id": "",
                })
            else:
                findings.append({
                    "severity": "WARN",
                    "title": "Sumber Resmi BAN-PT / Bianglala / LAM-PT / PDDIKTI Tidak Terbaca",
                    "detail": "Pastikan tangkapan layar berasal dari Bianglala BAN-PT, PDDIKTI, LAM-PT, atau surat akreditasi resmi (TMS 4c).",
                    "tms_id": ak_warn_4c,
                })

            # Validity period vs graduation date (4b) + Same-Year & Jeda Akreditasi tolerances
            grad_lbl = akred_info["grad_used"] or "-"
            ranges_lbl = ", ".join(f"{r[0]} s.d. {r[1]}" for r in akred_info["ranges"][:4]) or "-"
            v_status = akred_info["validity_status"]
            pt_val = akred_info.get("pt_validity")
            prodi_val = akred_info.get("prodi_validity")
            if v_status == "valid":
                findings.append({
                    "severity": "MS",
                    "title": f"Masa Berlaku Akreditasi Mencakup Kelulusan ({grad_lbl})",
                    "detail": f"Rentang terbaca: {ranges_lbl}.",
                    "tms_id": "",
                })
            elif v_status == "jeda":
                findings.append({
                    "severity": "MS",
                    "title": f"Masa Berlaku Akreditasi Valid via Toleransi Jeda Akreditasi ({grad_lbl})",
                    "detail": f"Tanggal lulus berada pada masa jeda antar SK akreditasi ({ranges_lbl}) — diperbolehkan sesuai Juknis & Slide 12.",
                    "tms_id": "",
                })
            else:
                recheck = recheck_accreditation_validity_online(
                    v_status=v_status,
                    akred_info=akred_info,
                    pt_info=pt_info,
                    pt_name=pt_info.get("input_pt") or ref_pt,
                    prodi_name=ref_prodi or prodi_found,
                    tgl_lulus=eff_tgl_lulus,
                    tahun_lulus=eff_tahun_lulus,
                    formasi=formasi,
                    is_ptln=bool(ptln_info["is_ptln"]),
                    has_negation=bool(not transkrip_missing and has_explicit_inline_akred_negation(tr_text)),
                    ak_warn_4b=ak_warn_4b,
                    akred_lookup_fn=None if transkrip_missing else akred_lookup_fn,
                )
                if recheck["promoted_pt_info"]:
                    pt_info["status"] = recheck["promoted_pt_info"]["status"]
                    pt_info["matched_name"] = recheck["promoted_pt_info"]["matched_name"]
                    pt_info["kode_pt"] = recheck["promoted_pt_info"]["kode_pt"]
                    pt_info["category"] = recheck["promoted_pt_info"]["category"]
                if recheck["akred_ptn_ms"]:
                    akred_ptn_ms = True
                if recheck["akred_lookup_used"]:
                    akred_lookup_used = True
                    akred_lookup_status = recheck["akred_lookup_status"]
                    akred_lookup_ms = recheck["akred_lookup_ms"]
                    akred_lookup_source = recheck["akred_lookup_source"]
                    akred_lookup_detail = recheck["akred_lookup_detail"]
                    akred_lookup_links = recheck["akred_lookup_links"]
                    akred_lookup_kode_pt = recheck["akred_lookup_kode_pt"]
                    akred_lookup_matched_pt = recheck["akred_lookup_matched_pt"]
                    akred_lookup_matched_prodi = recheck["akred_lookup_matched_prodi"]
                    akred_lookup_pt_rows = recheck["akred_lookup_pt_rows"]
                    akred_lookup_prodi_rows = recheck["akred_lookup_prodi_rows"]
                elif recheck["akred_lookup_links"] and not akred_lookup_links:
                    akred_lookup_links = recheck["akred_lookup_links"]
                findings.append(recheck["finding"])

    checks: dict[str, Any] = {
        "transkrip_missing": transkrip_missing,
        "title_ok": title_ok,
        "title_matched": title_matched,
        "bottom_stamp": tr_bottom_stamp,
        "grayscale_bottom_stamp": tr_grayscale_bottom_stamp,
        "transkrip_tte": transkrip_tte,
        "cap_basah_exempt_pt": cap_basah_exempt_pt,
        "transkrip_color": tr_is_color,
        "legalisir_detected": legalisir_detected,
        "standar_kompetensi_utama": standar_kompetensi_utama,
        "lost_doc_exception": lost_doc_exception,
        "ipk_found": ipk_found,
        "ipk_matches_ref": ipk_matches_ref,
        "prodi_found": prodi_found,
        "prodi_matches_ref": prodi_matches_ref,
        "grad_date_found": grad_date_found,
        "is_ptln": ptln_info["is_ptln"],
        "non_s1_jenjang_found": non_s1_jenjang_found,
        "any_page_blurry": any_page_blurry,
        "has_sparse_extra_page": has_sparse_extra_page,
        "akred_present": akred_info["has_akred_doc"],
        "akred_inline_detected": akred_inline_detected,
        "akred_inline_ms": akred_inline_ms,
        "akred_inline_override_ms": akred_inline_override_ms,
        "akred_inline_text": akred_inline_text,
        "pt_status": pt_info.get("status", "unknown"),
        "pt_matched_name": pt_info.get("matched_name", ""),
        "pt_category": pt_info.get("category", ""),
        "pt_kode": pt_info.get("kode_pt", ""),
        "pt_input": pt_info.get("input_pt", ""),
        "pt_source": pt_info.get("source", ""),
        "akred_ptn_ms": akred_ptn_ms,
        "akred_lookup_used": akred_lookup_used,
        "akred_lookup_status": akred_lookup_status,
        "akred_lookup_ms": akred_lookup_ms,
        "akred_lookup_source": akred_lookup_source,
        "akred_lookup_detail": akred_lookup_detail,
        "akred_lookup_links": akred_lookup_links,
        "akred_lookup_kode_pt": akred_lookup_kode_pt,
        "akred_lookup_matched_pt": akred_lookup_matched_pt,
        "akred_lookup_matched_prodi": akred_lookup_matched_prodi,
        "akred_lookup_pt_rows": akred_lookup_pt_rows,
        "akred_lookup_prodi_rows": akred_lookup_prodi_rows,
        "akred_pt_ok": akred_info["has_pt"],
        "akred_prodi_ok": akred_info["has_prodi"],
        "akred_any_ok": bool(akred_info["has_pt"] or akred_info["has_prodi"]),
        "akred_source_ok": akred_info["source_ok"],
        "akred_validity": akred_info["validity_status"],
        "akred_grad_used": akred_info.get("grad_used", ""),
        "akred_grad_exact": bool(akred_info.get("akred_grad_exact")),
        "akred_multi_row_ambiguous": bool(akred_info.get("akred_multi_row_ambiguous")),
        "akred_pt_validity": akred_info.get("pt_validity"),
        "akred_prodi_validity": akred_info.get("prodi_validity"),
        "akred_ranges": akred_info["ranges"],
        "akred_pt_found": akred_info.get("akred_pt_found", ""),
        "akred_pt_matches_ref": akred_info.get("akred_pt_matches_ref"),
        "akred_pt_checked": bool(akred_info.get("akred_pt_checked")),
        "akred_prodi_found": akred_info.get("akred_prodi_found", ""),
        "akred_prodi_matches_ref": akred_info.get("akred_prodi_matches_ref"),
        "akred_prodi_checked": bool(akred_info.get("akred_prodi_checked")),
        "akred_grades": akred_info.get("akred_grades") or [],
        "akred_sources_found": akred_info.get("akred_sources_found") or [],
        "transkrip_pages": tr_idxs,
        "akreditasi_pages": ak_idxs,
    }
    return findings, checks, ipk_found
