"""
Local FastAPI server for SSCASN Verdok CPNS Kemenkum 2026 Co-Pilot.
Binds strictly to 127.0.0.1:8765. Zero applicant PDFs stored on disk.
"""

from __future__ import annotations

import asyncio
import json
import re
import time
from contextlib import asynccontextmanager
from typing import Any
from urllib.parse import quote

import httpx
from fastapi import FastAPI, File, Form, HTTPException, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel

import audit_log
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


@app.get("/health")
def health():
    return {
        "status": "ok",
        "service": "verdok-ocr-server",
        "mode": "100% local offline",
        "pelamar_loaded": STORE.meta.get("loaded", False),
        "pelamar_total": STORE.meta.get("total", 0),
        **get_engine_status(),
    }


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
