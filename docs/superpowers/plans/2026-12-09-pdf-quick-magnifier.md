# PDF Quick Magnifier (Windows-Style Lens) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a fast Windows-Magnifier-style floating lens toggle button on every PDF viewer bar in SSCASN `/detail`, powered by RAM-only PyMuPDF HD rendering via the local `127.0.0.1:8765` server.

**Architecture:** `ocr-server` exposes `POST /render-pdf-pages` (PyMuPDF 220 DPI JPEG in RAM, `Cache-Control: no-store`); `extension/background.js` proxies `RENDER_PDF_PAGES` messages from HTTPS content scripts to localhost; `extension/content.js` mounts a `🔍` button in `.verdok-hl-bar` on all `/detail` PDF viewers and renders an inline scrollable HD stage with a `position: fixed` Windows-Magnifier lens following the mouse cursor.

**Tech Stack:** Python 3 (FastAPI, PyMuPDF `pymupdf`, `unittest`, `httpx`), Chrome Extension MV3 Vanilla JS (`background.js`, `content.js`), Node `node:test`.

**Spec:** [docs/superpowers/specs/2026-12-09-pdf-quick-magnifier-design.md](../specs/2026-12-09-pdf-quick-magnifier-design.md)

## Global Constraints
- 100% local (`http://127.0.0.1:8765`), zero disk writes, `Cache-Control: no-store`.
- Content scripts on `https://verifikasi-sscasn.bkn.go.id` MUST call localhost via `chrome.runtime.sendMessage` in `background.js` (never direct `fetch("http://127.0.0.1:8765/...")`).
- Strictly read-only helper: NEVER click SSCASN submit/save/verification buttons or overlap SSCASN's pink `[X]` close button (`margin-right: 38px`).
- `getViewerBaseUrl(viewerEl)` MUST ALWAYS return the original SSCASN URL even while Magnifier or Highlight is active.
- Keep `viewerEl` mounted in DOM with non-null `offsetParent` while Magnifier is active (use `.verdok-mag-iframe-hidden`, NOT `display: none`).

## Review Focus
- Corrupt/empty PDF bytes or offline local server: must fail closed with a brief non-intrusive bar message and leave the original PDF viewer untouched and usable.
- Multi-page PDFs (including >8 pages): must honor `max_pages` cap without OOM, report `truncated`, and support `Hal 1`/`Hal 2` quick-jump scrolling while Magnifier is active.
- Toggling `Arsir: ON` ↔ `Asli` while Magnifier is active: must switch the magnified HD pages to match the newly selected version (annotated vs original) and cache per URL.
- Reused modal `<iframe>` or SPA navigation away from `/detail`: must tear down `.verdok-mag-stage` and `#verdok-mag-lens`, restore `.verdok-mag-iframe-hidden`, and clear RAM caches.
- Unhighlighted PDF viewers (e.g., Ijazah or before scan): must still receive the compact `.verdok-hl-bar` with the `🔍` button without breaking `applyPdfHighlights()` or `test_pdf_viewer_presets.mjs` / `test_doc_highlights.mjs`.

---

### Task 1: RAM-Only PDF Page Renderer Endpoint (`ocr-server`)

**Files:**
- Modify: `ocr-server/inspector.py`
- Modify: `ocr-server/main.py`
- Test: `ocr-server/test_render_pdf_pages.py`

**Interfaces:**
- Produces:
  - `inspector.render_pdf_pages_for_magnifier(data: bytes, filename: str = "", content_type: str = "", dpi: int = 220, max_pages: int = 8) -> dict[str, Any]`
  - `POST /render-pdf-pages` (multipart `file`, form `dpi=220`, `max_pages=8`) returning JSON with `Cache-Control: no-store`:
    `{ "ok": bool, "page_count": int, "rendered_count": int, "truncated": bool, "dpi": int, "pages": [{ "page": int, "width": int, "height": int, "mime": "image/jpeg", "base64": str }], "error"?: str }`

- [ ] **Step 1: Write failing tests in `ocr-server/test_render_pdf_pages.py`**
  - Test single-page & multi-page PDF render returns valid base64 JPEGs with expected `page_count`, `rendered_count`, `width > 0`, `height > 0`, `page` 1-based.
  - Test `max_pages` cap truncates cleanly (`rendered_count == max_pages`, `truncated == True`, `page_count == actual`).
  - Test rotated PDF (90 deg) renders with swapped landscape dimensions (`width > height`).
  - Test empty/corrupt PDF bytes fail closed (`ok == False`, `pages == []`).
  - Test FastAPI `POST /render-pdf-pages` endpoint returns HTTP 200 JSON + `Cache-Control: no-store` header, clamps extreme `dpi`/`max_pages`, and handles single-image uploads cleanly.

- [ ] **Step 2: Run test to verify it fails**
  - Run: `cd ocr-server && env -u PYTHONHOME -u PYTHONPATH .venv/bin/python -m unittest test_render_pdf_pages.py -v`
  - Expected: FAIL (`AttributeError: module 'inspector' has no attribute 'render_pdf_pages_for_magnifier'`)

- [ ] **Step 3: Implement `render_pdf_pages_for_magnifier` in `ocr-server/inspector.py` and `POST /render-pdf-pages` in `ocr-server/main.py`**
  - Clamp `dpi` to `[72, 300]` and `max_pages` to `[1, 15]`.
  - Use PyMuPDF `pymupdf.open(stream=data, filetype="pdf")` for PDFs (detected via `%PDF-` magic or extension/content-type) and `page.get_pixmap(dpi=dpi, alpha=False).tobytes("jpeg", jpg_quality=90)`.
  - For image uploads, decode via OpenCV `imdecode` and re-encode JPEG quality 90 as page 1.
  - Always close PyMuPDF doc in `finally:`; never write to disk; return `JSONResponse(..., headers={"Cache-Control": "no-store"})`.

- [ ] **Step 4: Run tests to verify they pass**
  - Run: `cd ocr-server && env -u PYTHONHOME -u PYTHONPATH .venv/bin/python -m unittest test_render_pdf_pages.py test_pdf_page_count.py -v`
  - Expected: PASS (0 failures).

- [ ] **Step 5: Commit Task 1**

---

### Task 2: Background Service Worker Proxy (`extension/background.js`)

**Files:**
- Modify: `extension/background.js`
- Test: `extension/test_background_render_pdf.mjs`

**Interfaces:**
- Consumes: `POST http://127.0.0.1:8765/render-pdf-pages`
- Produces: `chrome.runtime.onMessage` handler for `msg.type === "RENDER_PDF_PAGES"`:
  - Request: `{ type: "RENDER_PDF_PAGES", base64: string, filename?: string, contentType?: string, dpi?: number, maxPages?: number }`
  - Response: `{ ok: true, page_count, rendered_count, truncated, dpi, pages }` or `{ ok: false, error: string }`

- [ ] **Step 1: Write failing test in `extension/test_background_render_pdf.mjs`**
  - Test `RENDER_PDF_PAGES` decodes base64 PDF into `FormData`, POSTs to `http://127.0.0.1:8765/render-pdf-pages`, and relays JSON payload with `ok: true`.
  - Test empty base64 fails closed immediately with `{ ok: false, error }`.
  - Test HTTP 500 or network rejection returns `{ ok: false, error }` cleanly without throwing.

- [ ] **Step 2: Run test to verify it fails**
  - Run: `cd extension && node --test test_background_render_pdf.mjs`
  - Expected: FAIL (`RENDER_PDF_PAGES` listener returns undefined / does not respond).

- [ ] **Step 3: Implement `RENDER_PDF_PAGES` message handler in `extension/background.js`**

- [ ] **Step 4: Run test to verify it passes**
  - Run: `cd extension && node --test test_background_render_pdf.mjs`
  - Expected: PASS.

- [ ] **Step 5: Commit Task 2**

---

### Task 3: Windows-Style Inline Magnifier UI & Toolbar Integration (`extension/content.js`)

**Files:**
- Modify: `extension/content.js`
- Test: `extension/test_pdf_magnifier.mjs`

**Interfaces:**
- Consumes: `chrome.runtime.sendMessage({ type: "RENDER_PDF_PAGES", ... }, cb)`
- Produces:
  - Always-mounted `.verdok-hl-bar` on visible `/detail` PDF viewers via `ensurePdfViewerToolbar(viewerEl)` (preserving `Arsir: ON` / `Asli` & `Hal N` buttons when `applyPdfHighlights` runs).
  - Magnifier controls inside `.verdok-hl-bar`:
    - Toggle button `[data-verdok-mag-toggle="1"]` (`🔍 Kaca Pembesar` / active `🔍 Tutup`)
    - Zoom buttons `[data-verdok-mag-zoom="2"]`, `3`, `4` (plus `-` / `+`, default `2.5x`, visible while active)
    - Status chip `[data-verdok-mag-status="1"]` for loading / error feedback
  - Inline stage `.verdok-mag-stage` inserted before `viewerEl` (with `.verdok-mag-iframe-hidden` on `viewerEl`) + floating `#verdok-mag-lens` (`position: fixed`, `340×210`, dark Windows-Magnifier border, crosshair, zoom badge).
  - Keyboard shortcuts while active: `Escape` closes magnifier; `+`/`=` zooms in; `-` zooms out; `Shift + Wheel` adjusts zoom while plain wheel scrolls pages.
  - Full synchronization with `Arsir: ON` ↔ `Asli`, `Hal N` quick-jump scrolling, per-URL in-memory render cache, and cleanup on `cleanupViewerHighlight`, `clearDocHighlights`, URL change, or `beforeunload`.

- [ ] **Step 1: Write failing tests in `extension/test_pdf_magnifier.mjs`**
  - Test unhighlighted PDF viewer on `/detail` gets `.verdok-hl-bar` with `[data-verdok-mag-toggle="1"]` button without clobbering `getViewerBaseUrl()` or preset hash.
  - Test clicking toggle fetches active PDF blob, sends `RENDER_PDF_PAGES`, mounts `.verdok-mag-stage` with rendered HD `<img>` pages, hides `viewerEl` via `.verdok-mag-iframe-hidden` (keeping `viewerEl` in DOM and `offsetParent` non-null), and shows `#verdok-mag-lens` on `mousemove` with accurate `background-position` & `background-size`.
  - Test zoom controls (`2x`, `3x`, `4x`, `+`/`-` keys) update zoom factor and lens badge; `Escape` or re-clicking toggle closes magnifier and restores `viewerEl` cleanly; reopening same URL uses in-memory cache (no second `RENDER_PDF_PAGES` call).
  - Test switching `Arsir: ON` ↔ `Asli` while magnifier is active re-renders/switches to the newly active URL (annotated vs original) and `getViewerBaseUrl()` still returns original URL.
  - Test `Hal 2` quick-jump while magnifier is active scrolls/focuses page 2 in `.verdok-mag-stage`.
  - Test server offline / error shows error status in bar and keeps `viewerEl` visible and untouched.
  - Test `CLEAR_DOC_HIGHLIGHTS` and reused-iframe URL change tear down magnifier stage & lens cleanly.

- [ ] **Step 2: Run test to verify it fails**
  - Run: `cd extension && node --test test_pdf_magnifier.mjs`
  - Expected: FAIL (missing magnifier toggle button & stage).

- [ ] **Step 3: Implement CSS styles, `ensurePdfViewerToolbar`, inline magnifier controller, lens positioning, keyboard/wheel handlers, cache & cleanup in `extension/content.js`**

- [ ] **Step 4: Run new test + full extension & server test suites**
  - Run: `cd extension && node --test test_*.mjs`
  - Run: `cd ocr-server && env -u PYTHONHOME -u PYTHONPATH .venv/bin/python -m unittest test_render_pdf_pages.py test_pdf_page_count.py test_doc_highlighter.py -v`
  - Expected: All pass (0 failures).

- [ ] **Step 5: Commit Task 3 (staging only our touched files if appropriate, or leave repo clean and report clearly)**
