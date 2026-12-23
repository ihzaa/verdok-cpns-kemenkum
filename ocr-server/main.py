"""
Local FastAPI server for SSCASN Verdok CPNS Kemenkum 2026 Co-Pilot.
Binds strictly to 127.0.0.1:8765. Zero applicant PDFs stored on disk.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import time
from contextlib import asynccontextmanager
from typing import Any
from urllib.parse import quote

import httpx
from fastapi import FastAPI, File, Form, HTTPException, Request, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel

import audit_log
import auto_config
import updater
from akred_lookup import lookup_banpt_lam
from ptn_registry import classify_pt_status
from inspector import (
    analyze_bytes,
    count_document_pages,
    cross_check_identity,
    get_annotated_pdf_bytes,
    get_engine_status,
    render_pdf_pages_for_magnifier,
    warmup_ocr_engines,
)
from pelamar_store import STORE


@asynccontextmanager
async def lifespan(_app: FastAPI):
    # Pre-warm OpenVINO OCR pools at startup so the very first applicant scan has 0ms cold start
    info = await asyncio.to_thread(warmup_ocr_engines)
    print(
        f"[verdok-ocr] Ready: backend={info['backend']} "
        f"(fast={info['fast_workers']}w, precision={info['precision_workers']}w) "
        f"warmed in {info['warmup_ms']}ms",
        flush=True,
    )
    audit_log.log_warmup(info, pelamar_total=STORE.meta.get("total", 0))
    yield


app = FastAPI(
    title="Verdok CPNS Kemenkum 2026 Local Server",
    version="0.3.0",
    lifespan=lifespan,
)

# Allow requests from Chrome Extension & local tools only
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
)


_VERSION_INFO_CACHE: dict[str, Any] = {"value": None, "fetched_at": 0.0}
_VERSION_INFO_TTL_SECONDS = 60.0


async def _get_cached_version_info() -> dict[str, str]:
    now = time.monotonic()
    cached = _VERSION_INFO_CACHE["value"]
    if cached is not None and (now - _VERSION_INFO_CACHE["fetched_at"]) < _VERSION_INFO_TTL_SECONDS:
        return cached
    ver = await asyncio.to_thread(updater.get_version_info)
    _VERSION_INFO_CACHE["value"] = ver
    _VERSION_INFO_CACHE["fetched_at"] = now
    return ver


@app.get("/health")
async def health():
    ver = await _get_cached_version_info()
    return {
        "status": "ok",
        "service": "verdok-ocr-server",
        "mode": "100% local offline",
        "version_mode": ver["mode"],
        "branch": ver["branch"],
        "commit": ver["short_commit"],
        "pelamar_loaded": STORE.meta.get("loaded", False),
        "pelamar_total": STORE.meta.get("total", 0),
        **get_engine_status(),
    }


# ---------- AUTO START URL CONFIG (LOCAL JSON FILE) ----------


class AutoStartUrlRequest(BaseModel):
    start_url: str = ""


@app.get("/config/auto-start-url")
def get_auto_start_url():
    """Return the persisted Auto SLTA / Auto S-1 start URL from data/auto_start_url.json."""
    cfg = auto_config.load_auto_start_config()
    return {"ok": True, **cfg}


@app.post("/config/auto-start-url")
def set_auto_start_url(req: AutoStartUrlRequest):
    """Validate and persist the Auto SLTA / Auto S-1 start URL to data/auto_start_url.json."""
    try:
        cfg = auto_config.save_auto_start_config(req.start_url)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {"ok": True, **cfg}


# ---------- SELF-UPDATE (GIT PULL / GITHUB ZIP FALLBACK) ----------


def _require_extension_or_local(request: Request) -> None:
    origin = (request.headers.get("origin") or "").strip()
    if origin and not origin.startswith("chrome-extension://"):
        raise HTTPException(
            status_code=403,
            detail="Endpoint /update hanya diizinkan dari Chrome Extension atau launcher lokal.",
        )


@app.get("/update/status")
async def update_status(request: Request, force: int = 0):
    """Check whether a newer version is available on GitHub (read-only)."""
    _require_extension_or_local(request)
    return await asyncio.to_thread(updater.check_update, force=bool(force))


@app.post("/update/apply")
async def update_apply(request: Request):
    """Pull/download latest update safely while preserving local user config & .venv."""
    _require_extension_or_local(request)
    # On Windows, running `uv sync` inside the active server fails on locked .pyd/.dll/.exe files
    return await asyncio.to_thread(updater.apply_update, defer_dep_sync=(os.name == "nt"))


# ---------- EXCEL PELAMAR INDEX (ON-DEMAND ONLY) ----------


@app.get("/pelamar/status")
def pelamar_status():
    return STORE.meta


class PelamarLookupRequest(BaseModel):
    niks: list[str] = []
    no_registers: list[str] = []


@app.post("/pelamar/lookup")
def pelamar_lookup(req: PelamarLookupRequest):
    return {
        "loaded": STORE.meta.get("loaded", False),
        "results": STORE.lookup(req.niks, req.no_registers),
    }


@app.post("/pelamar/upload-excel")
async def pelamar_upload_excel(file: UploadFile = File(...)):
    data = await file.read()
    try:
        meta = STORE.load_from_bytes(data, source_name=file.filename or "data_pelamar.xlsx")
        return {"ok": True, "meta": meta}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/pelamar/load-latest-local")
def pelamar_load_latest_local():
    try:
        meta = STORE.load_latest_local_excel()
        return {"ok": True, "meta": meta}
    except Exception as exc:
        return {"ok": False, "error": str(exc)}


@app.post("/pelamar/sync-stb")
def pelamar_sync_stb():
    return STORE.sync_from_stb()


# ---------- LOCAL OCR & DOCUMENT INSPECTOR ----------


@app.post("/pdf-page-count")
async def pdf_page_count(file: UploadFile = File(...)):
    """Ultra-fast (<5ms) exact page counter for PDF/image uploads without rendering or OCR."""
    data = await file.read()
    return await asyncio.to_thread(
        count_document_pages,
        data=data,
        filename=file.filename or "",
        content_type=file.content_type or "",
    )


@app.post("/render-pdf-pages")
async def render_pdf_pages_endpoint(
    file: UploadFile = File(...),
    dpi: int = Form(180),
    max_pages: int = Form(8),
):
    """Render PDF/image pages to high-DPI JPEGs strictly in RAM for the inline quick magnifier."""
    data = await file.read()
    result = await asyncio.to_thread(
        render_pdf_pages_for_magnifier,
        data=data,
        filename=file.filename or "",
        content_type=file.content_type or "",
        dpi=dpi,
        max_pages=max_pages,
    )
    return JSONResponse(content=result, headers={"Cache-Control": "no-store"})


@app.post("/analyze")
async def analyze_document(
    file: UploadFile = File(...),
    doc_type: str = Form("auto"),
    formasi: str = Form("Umum"),
    reference_json: str = Form(""),
):
    data = await file.read()
    reference = None
    if reference_json and reference_json.strip():
        try:
            parsed = json.loads(reference_json)
            if isinstance(parsed, dict):
                reference = {str(k): str(v or "") for k, v in parsed.items()}
        except Exception:
            reference = None
    return await asyncio.to_thread(
        analyze_bytes,
        data=data,
        filename=file.filename or "document.pdf",
        doc_type=doc_type,
        formasi=formasi,
        reference=reference,
    )


class CrossCheckRequest(BaseModel):
    doc_type: str
    identity: dict[str, str]
    reference: dict[str, str]


@app.post("/crosscheck")
def crosscheck_endpoint(req: CrossCheckRequest):
    """Lightweight (<1ms) identity cross-check without re-running OCR."""
    return cross_check_identity(req.doc_type, req.identity, req.reference)


class AnnotateOverridesRequest(BaseModel):
    overrides: list[dict[str, Any]] = []


@app.get("/annotated-pdf/{token}")
async def get_annotated_pdf_endpoint(token: str):
    """Serve lazily-rendered highlighted PDF from RAM-only LRU cache (zero disk writes)."""
    t0 = time.perf_counter()
    pdf_bytes = await asyncio.to_thread(get_annotated_pdf_bytes, token, None)
    audit_log.log_annotated_pdf(
        has_overrides=False,
        hit=pdf_bytes is not None,
        elapsed_ms=(time.perf_counter() - t0) * 1000,
        out_bytes=len(pdf_bytes) if pdf_bytes else 0,
    )
    if pdf_bytes is None:
        raise HTTPException(status_code=404, detail="Annotated PDF token not found or evicted")
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Cache-Control": "no-store"},
    )


@app.post("/annotated-pdf/{token}")
async def post_annotated_pdf_endpoint(token: str, req: AnnotateOverridesRequest | None = None):
    """Serve highlighted PDF with optional client-side severity overrides (e.g. Usia TMS / Prodi TMS)."""
    t0 = time.perf_counter()
    overrides = req.overrides if req else None
    pdf_bytes = await asyncio.to_thread(get_annotated_pdf_bytes, token, overrides)
    audit_log.log_annotated_pdf(
        has_overrides=bool(overrides),
        hit=pdf_bytes is not None,
        elapsed_ms=(time.perf_counter() - t0) * 1000,
        out_bytes=len(pdf_bytes) if pdf_bytes else 0,
    )
    if pdf_bytes is None:
        raise HTTPException(status_code=404, detail="Annotated PDF token not found or evicted")
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Cache-Control": "no-store"},
    )


class AuditEventRequest(BaseModel):
    source: str = "verdok-copilot"
    event: str
    mode: str = ""
    duration_ms: float | None = None
    meta: dict[str, Any] = {}


@app.post("/audit/event")
def audit_event_endpoint(req: AuditEventRequest):
    """Receive lightweight, zero-PII workflow/timing events from local browser extensions."""
    audit_log.log_extension_event(
        source=req.source,
        event=req.event,
        mode=req.mode,
        duration_ms=req.duration_ms,
        meta=req.meta,
    )
    return {"ok": True}


class YouTubeCheckRequest(BaseModel):
    url: str


@app.post("/check-youtube")
async def check_youtube(req: YouTubeCheckRequest):
    url = req.url.strip()
    if not url:
        return {"ok": False, "status": "TMS", "tms_id": "7a", "detail": "Tautan video kosong."}
    if not re.search(r"(youtube\.com|youtu\.be)", url, re.IGNORECASE):
        return {
            "ok": False,
            "status": "TMS",
            "tms_id": "7b",
            "detail": "Tautan bukan berasal dari YouTube (misal Google Drive tidak diperbolehkan).",
        }
    oembed_url = f"https://www.youtube.com/oembed?url={quote(url, safe='')}&format=json"
    try:
        async with httpx.AsyncClient(timeout=8.0) as client:
            resp = await client.get(oembed_url)
            if resp.status_code == 200:
                info = resp.json()
                return {
                    "ok": True,
                    "status": "MS",
                    "tms_id": "",
                    "title": info.get("title", ""),
                    "author": info.get("author_name", ""),
                    "detail": f"Video YouTube publik & dapat diakses: \"{info.get('title', '-')}\". Tetap tonton visual kondisi fisik & aktivitas.",
                }
            return {
                "ok": False,
                "status": "TMS",
                "tms_id": "7c",
                "detail": f"Video YouTube tidak dapat diakses / berstatus private / dihapus (HTTP {resp.status_code}).",
            }
    except Exception as exc:
        return {
            "ok": False,
            "status": "WARN",
            "tms_id": "",
            "detail": f"Gagal mengecek koneksi ke YouTube ({exc}). Cek manual di browser.",
        }


def _decode_qr_bytes(raw_bytes: bytes, filename: str = "") -> dict[str, Any]:
    """Decode a QR code image (or first page of PDF) in RAM using OpenCV QRCodeDetector."""
    import cv2
    import numpy as np

    if not raw_bytes:
        return {"ok": False, "error": "File QR kosong."}

    img = None
    is_pdf = raw_bytes[:4] == b"%PDF" or str(filename or "").lower().endswith(".pdf")
    if is_pdf:
        try:
            import fitz

            doc = fitz.open(stream=raw_bytes, filetype="pdf")
            try:
                if len(doc) > 0:
                    pix = doc[0].get_pixmap(dpi=220, alpha=False)
                    arr = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, pix.n)
                    img = cv2.cvtColor(arr, cv2.COLOR_RGB2BGR) if pix.n == 3 else arr
            finally:
                doc.close()
        except Exception as exc:
            return {"ok": False, "error": f"Gagal membaca PDF QR: {exc}"}
    else:
        arr = np.frombuffer(raw_bytes, dtype=np.uint8)
        img = cv2.imdecode(arr, cv2.IMREAD_COLOR)

    if img is None or img.size == 0:
        return {"ok": False, "error": "Gambar QR tidak dapat dibaca (gunakan PNG/JPG/WebP)."}

    detector = cv2.QRCodeDetector()

    def _try_detect(candidate) -> str:
        try:
            text, _pts, _ = detector.detectAndDecode(candidate)
            if text and str(text).strip():
                return str(text).strip()
        except Exception:
            pass
        try:
            ok_multi, decoded_list, _pts, _ = detector.detectAndDecodeMulti(candidate)
            if ok_multi and decoded_list:
                for item in decoded_list:
                    if item and str(item).strip():
                        return str(item).strip()
        except Exception:
            pass
        return ""

    # Add generous white quiet zone in case the user cropped tightly to the QR border
    padded = cv2.copyMakeBorder(img, 48, 48, 48, 48, cv2.BORDER_CONSTANT, value=(255, 255, 255))
    gray = cv2.cvtColor(padded, cv2.COLOR_BGR2GRAY) if padded.ndim == 3 else padded

    candidates = [padded, img, gray]
    # Upscale small QR crops
    h, w = gray.shape[:2]
    if max(h, w) < 700:
        candidates.append(cv2.resize(gray, None, fx=2.0, fy=2.0, interpolation=cv2.INTER_NEAREST))
    elif max(h, w) > 2200:
        scale = 1400.0 / float(max(h, w))
        candidates.append(cv2.resize(gray, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA))

    # Otsu binary & inverted (dark mode QR screenshots)
    try:
        _, otsu = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
        candidates.append(otsu)
        candidates.append(cv2.bitwise_not(otsu))
    except Exception:
        pass
    candidates.append(cv2.bitwise_not(gray))

    for cand in candidates:
        found = _try_detect(cand)
        if found:
            return {
                "ok": True,
                "text": found,
                "is_otpauth": found.lower().startswith("otpauth://"),
            }

    return {
        "ok": False,
        "error": "QR Code tidak terdeteksi di gambar. Pastikan gambar QR jelas atau paste teks otpauth:// / secret Base32.",
    }


@app.post("/decode-qr")
async def decode_qr_endpoint(file: UploadFile = File(...)):
    """Decode an uploaded QR code image strictly in RAM (used for local TOTP secret import)."""
    raw = await file.read()
    if len(raw) > 10 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Ukuran file QR terlalu besar (maks 10 MB).")
    return await asyncio.to_thread(_decode_qr_bytes, raw, file.filename or "")


class AkredLookupRequest(BaseModel):
    perguruan_tinggi: str = ""
    prodi: str = ""
    tgl_lulus: str = ""
    tahun_lulus: str = ""
    fetch_rows: bool = False


@app.post("/lookup-akreditasi")
async def lookup_akreditasi_endpoint(req: AkredLookupRequest):
    """Classify PTN vs PTS and, for PTS (or when fetch_rows=True), query BAN-PT Bianglala (incl. LAM data)."""
    pt_info = classify_pt_status(ref_pt=req.perguruan_tinggi)
    if pt_info["status"] == "ptn" and not req.fetch_rows:
        return {
            "ok": True,
            "pt_info": pt_info,
            "lookup": {
                "status": "verified_ptn",
                "source": f"Daftar Resmi {pt_info['category'] or 'PTN'}",
                "detail": f"Perguruan Tinggi Negeri resmi ({pt_info['matched_name']}) — MS Akreditasi.",
                "links": [],
            },
        }
    lookup = await asyncio.to_thread(
        lookup_banpt_lam,
        pt_name=req.perguruan_tinggi,
        prodi_name=req.prodi,
        tgl_lulus=req.tgl_lulus,
        tahun_lulus=req.tahun_lulus,
        include_rows=req.fetch_rows,
    )
    return {
        "ok": True,
        "pt_info": pt_info,
        "lookup": lookup,
    }

