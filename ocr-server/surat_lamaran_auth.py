"""High-precision, fail-closed Meterai/e-Meterai + Signature verification for Surat Lamaran CPNS 2026.

Designed for:
- High precision (zero false-positive auto-Valid): rejects unsigned meterai (including physical
  Rp10.000 meterai with a dark left hologram strip), blue/red pen signatures (Juknis TMS 2i),
  plain office stamps, flat colored boxes, B&W photocopies, stray dots, and horizontal underlines.
- Fast execution (<50 ms overhead): reuses page-level RapidOCR or PyMuPDF word bounding boxes
  to lock tightly onto the signature zone between "Hormat saya" and "(NAMA PELAMAR)".
"""

from __future__ import annotations

import re
import time
from typing import Any, Callable

import cv2
import numpy as np

from ocr_layout import group_items_into_rows_deskewed

_TOP_ANCHOR_STRONG_RE = re.compile(
    r"h[o0]r?m[a4]t\s*,?\s*s[a4]y[a4]|h[o0]r[nm][a4]t\s*,?\s*s[a4]y[a4]|yang\s+membuat\s+(?:pernyataan|surat)",
    re.IGNORECASE,
)
_BODY_HORMAT_EXCLUDE_RE = re.compile(
    r"diberhentikan|dengan\s+hormat|tidak\s+dengan|secara\s+hormat|terhormat|menghormati",
    re.IGNORECASE,
)
_TOP_ANCHOR_FALLBACK_RE = re.compile(
    r"atas\s+perhatian|terima\s+kasih|demikian\s+pernyataan",
    re.IGNORECASE,
)
_BODY_ANCHOR_RE = re.compile(
    r"surat\s+pernyataan|demikian\s+pernyataan|atas\s+perhatian|tidak\s+pernah\s+dipidana|warga\s+negara\s+indonesia",
    re.IGNORECASE,
)
_PAREN_NAME_RE = re.compile(r"^\s*\(\s*[A-Za-z][A-Za-z\s.'`,-]{2,}\s*\)\s*$")
_PAREN_NAME_LOOSE_RE = re.compile(
    r"^\s*(?:\(\s*[A-Za-z][A-Za-z\s.'`,-]{2,}|[A-Za-z][A-Za-z\s.'`,-]{2,}\s*\))\s*$"
)

_METERAI_CONFIRM_RE = re.compile(
    r"meterai|materai|tempel|elektronik|sepuluh\s*ribu|10[\s.,]*000|rp\.?\s*10|e[\s\-]?meterai|peruri|\btgl\.?\s*20",
    re.IGNORECASE,
)
_METERAI_CROP_CONFIRM_RE = re.compile(
    r"m[ae]t[ae]ra[il1]|t[e3]mp[e3][l1]|e[l1]ektr[o0]n[il1]k|s[e3]pu[l1]uh\s*r[il1]bu|10[\s.,]*[0o]{3}|rp\.?\s*10|e[\s\-]?m[ae]t[ae]ra[il1]|perur[il1]|\btgl\.?\s*20",
    re.IGNORECASE,
)
_EMETERAI_HINT_RE = re.compile(
    r"elektronik|e[l1]ektr[o0]n[il1]k|e[\s\-]?m[ae]t[ae]ra[il1]|perur[il1]",
    re.IGNORECASE,
)
_METERAI_SERIAL_RE = re.compile(
    r"\b(?=[A-Z0-9]{9,20}\b)(?=.*\d)(?=.*[A-Z])[A-Z0-9]{9,20}\b"
)
_TTE_TEXT_RE = re.compile(
    r"ditandatangani\s+secara\s+elektronik|bsre|balai\s+sertifikasi\s+elektronik|\bbssn\b|\bprivy\b|\bvida\b|digisign|tekenaja|tanda\s+tangan\s+elektronik",
    re.IGNORECASE,
)
_TEMPLATE_PRINT_RE = re.compile(
    r"h[o0]r?m[a4]t|saya|yang\s+membuat|pernyataan|atas\s+perhatian|terima\s+kasih|demikian|pelamar|"
    r"meterai|materai|tempel|elektronik|sepuluh|ribu|10000|bapak|ibu|jakarta|november|desember|2026",
    re.IGNORECASE,
)

_PDF_SIG_FIELD_RE = re.compile(rb"/FT\s*/Sig\b|/ByteRange\s*\[")
_PDF_PERURI_RE = re.compile(
    rb"peruri|e[\s\-_]?meterai|meterai[\s\-_]+elektronik",
    re.IGNORECASE,
)
_PDF_TTE_RE = re.compile(
    rb"bsre|balai\s+sertifikasi\s+elektronik|privy|vida|digisign|tekenaja|peruri\s*sign|ditandatangani\s+secara\s+elektronik",
    re.IGNORECASE,
)


def inspect_pdf_signatures(data: bytes, doc: Any | None = None) -> dict[str, Any]:
    """Fast (<1.5ms) PDF signature / e-Meterai / TTE metadata inspection."""
    sig_field_count = 0
    signer_hints: list[str] = []
    meta_blob = b""

    if doc is not None:
        try:
            meta = doc.metadata or {}
            meta_str = " ".join(str(v or "") for v in meta.values())
            xmp = ""
            try:
                xmp = str(doc.get_xml_metadata() or "")
            except Exception:
                xmp = ""
            meta_blob = f"{meta_str} {xmp}".encode("utf-8", errors="ignore")
        except Exception:
            meta_blob = b""
        try:
            widget_hints: list[str] = []
            for page in doc:
                for w in page.widgets() or ():
                    ft = getattr(w, "field_type", None)
                    # PyMuPDF PDF_WIDGET_TYPE_SIGNATURE == 6
                    if ft == 6 or str(getattr(w, "field_type_string", "")).lower() == "signature":
                        sig_field_count += 1
                    for attr in ("field_name", "field_label", "field_value"):
                        val = getattr(w, attr, None)
                        if val:
                            widget_hints.append(str(val))
            if widget_hints:
                meta_blob += b"\n" + " ".join(widget_hints).encode("utf-8", errors="ignore")
        except Exception:
            pass

    if sig_field_count == 0 and data:
        sig_field_count = len(_PDF_SIG_FIELD_RE.findall(data))

    combined_bytes = data + b"\n" + meta_blob if data else meta_blob
    has_peruri_marker = bool(_PDF_PERURI_RE.search(combined_bytes))
    has_tte_marker = bool(_PDF_TTE_RE.search(combined_bytes))

    if has_peruri_marker:
        signer_hints.append("peruri_emeterai")
    if has_tte_marker:
        signer_hints.append("tte_provider")

    has_peruri_emeterai = has_peruri_marker
    has_tte_sig = has_tte_marker or (
        sig_field_count >= 2 if has_peruri_emeterai else sig_field_count >= 1
    )

    return {
        "sig_field_count": sig_field_count,
        "has_peruri_emeterai": has_peruri_emeterai,
        "has_tte_sig": has_tte_sig,
        "signer_hints": signer_hints,
    }


def _entries_to_items(entries: list[Any] | None) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    for entry in entries or []:
        if not entry or len(entry) < 2 or not entry[1]:
            continue
        text = str(entry[1]).strip()
        if not text:
            continue
        box = entry[0]
        if not box or len(box) < 4:
            continue
        xs = [float(p[0]) for p in box]
        ys = [float(p[1]) for p in box]
        x0, x1 = min(xs), max(xs)
        y0, y1 = min(ys), max(ys)
        items.append({
            "x0": x0,
            "y0": y0,
            "x1": x1,
            "y1": y1,
            "x_mid": (x0 + x1) / 2.0,
            "y_mid": (y0 + y1) / 2.0,
            "h": max(1.0, y1 - y0),
            "box": box,
            "text": text,
            "low": text.lower(),
        })
    return items


def _group_items_into_rows(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return group_items_into_rows_deskewed(items)


def _name_tokens(applicant_name: str) -> list[str]:
    return [t for t in re.findall(r"[A-Za-z]{3,}", (applicant_name or "").upper())]


def _is_top_anchor_strong(low_text: str) -> bool:
    return bool(_TOP_ANCHOR_STRONG_RE.search(low_text)) and not bool(
        _BODY_HORMAT_EXCLUDE_RE.search(low_text)
    )


def _find_anchors(
    rows: list[dict[str, Any]],
    h: int,
    applicant_name: str,
) -> tuple[dict[str, Any] | None, dict[str, Any] | None, dict[str, Any] | None]:
    top_row = None
    for r in rows:
        if _is_top_anchor_strong(r["low"]):
            top_row = r
    if top_row is None:
        for r in rows:
            if _TOP_ANCHOR_FALLBACK_RE.search(r["low"]):
                top_row = r

    body_row = None
    for r in rows:
        if _BODY_ANCHOR_RE.search(r["low"]):
            body_row = r
            break

    name_toks = _name_tokens(applicant_name)
    # List of (priority, row) — lower priority number is strictly more reliable.
    # Avoids mistaking an OCR-transcribed cursive signature ("Budi") inside the signing gap
    # for the actual "(BUDI SANTOSO)" bottom anchor line.
    bot_candidates: list[tuple[int, dict[str, Any]]] = []
    for r in rows:
        if r is top_row:
            continue
        txt = r["text"].strip()
        if re.match(r"^\s*nama\b", r["low"]):
            continue
        if _PAREN_NAME_RE.match(txt):
            bot_candidates.append((0, r))
            continue
        up = txt.upper()
        hits = sum(1 for t in name_toks if t in up) if name_toks else 0
        if _PAREN_NAME_LOOSE_RE.match(txt) and len(txt) <= 65 and (not name_toks or hits >= 1):
            bot_candidates.append((1, r))
            continue
        if name_toks and len(txt) <= 65:
            min_multi = max(2, (len(name_toks) + 1) // 2)
            if len(name_toks) >= 2 and hits >= min_multi:
                bot_candidates.append((2, r))
            elif hits >= max(1, (len(name_toks) + 1) // 2):
                bot_candidates.append((3, r))

    bot_row = None
    if top_row is not None and bot_candidates:
        # Consider candidates below (upright) or above (180°-rotated); prefer higher-trust anchor tier
        # (full parenthesized name > loose paren > multi-token name > single-token cursive hit).
        below = [(p, c) for p, c in bot_candidates if c["y_mid"] > top_row["y_mid"] + 0.025 * h]
        if below:
            # Prefer a reliable anchor within plausible signing-block distance (<= 0.40 * h)
            near_reliable = [x for x in below if x[0] <= 2 and (x[1]["y_mid"] - top_row["y_mid"]) <= 0.40 * h]
            pool = near_reliable if near_reliable else below
            bot_row = min(pool, key=lambda x: (x[0], x[1]["y_mid"] - top_row["y_mid"]))[1]
        else:
            above = [(p, c) for p, c in bot_candidates if c["y_mid"] < top_row["y_mid"] - 0.025 * h]
            if above:
                near_reliable = [x for x in above if x[0] <= 2 and (top_row["y_mid"] - x[1]["y_mid"]) <= 0.40 * h]
                pool = near_reliable if near_reliable else above
                bot_row = min(pool, key=lambda x: (x[0], top_row["y_mid"] - x[1]["y_mid"]))[1]
    elif bot_candidates:
        bot_row = min(bot_candidates, key=lambda x: (x[0], -x[1]["y_mid"]))[1]

    return top_row, bot_row, body_row


def _normalize_roi_white_balance(roi_bgr: np.ndarray) -> tuple[np.ndarray, bool]:
    """Neutralize warm/cool paper color casts (e.g. indoor LED phone photos) so paper sits near neutral white.

    Leaves neutral white scans and B&W photocopies untouched (zero overhead, zero false-positive risk).
    """
    rh, rw = roi_bgr.shape[:2]
    if rh < 16 or rw < 16:
        return roi_bgr, False
    sample = roi_bgr[::2, ::2].reshape(-1, 3)
    lum = 0.114 * sample[:, 0] + 0.587 * sample[:, 1] + 0.299 * sample[:, 2]
    lum_cut = float(np.percentile(lum, 70))
    bright = sample[lum >= lum_cut]
    if bright.shape[0] < 32:
        return roi_bgr, False
    bg = np.median(bright, axis=0).astype(np.float32)
    bg_lum = float(0.114 * bg[0] + 0.587 * bg[1] + 0.299 * bg[2])
    bg_spread = float(bg.max() - bg.min())
    if bg_lum < 120.0 or bg_spread < 14.0:
        return roi_bgr, False
    target = float(max(bg[0], bg[1], bg[2]))
    scales = np.clip(target / np.maximum(bg, 30.0), 0.65, 1.55)
    wb = np.clip(roi_bgr.astype(np.float32) * scales[None, None, :], 0.0, 255.0).astype(np.uint8)
    return wb, True


def _detect_qr_in_roi(
    roi_bgr: np.ndarray,
    qr_detector: Any,
    qr_lock: Any,
    hint_bbox: list[int] | tuple[int, int, int, int] | None = None,
) -> list[tuple[str, tuple[int, int, int, int]]]:
    """Detect QR codes inside the small signature ROI (fast: ~2-6ms) and return (payload, bbox)."""
    rh, rw = roi_bgr.shape[:2]
    if rh < 20 or rw < 20:
        return []

    attempts: list[tuple[np.ndarray, float, int, int]] = [(roi_bgr, 1.0, 0, 0)]
    if hint_bbox is not None and len(hint_bbox) >= 4:
        hx0, hy0, hx1, hy1 = (int(v) for v in hint_bbox)
        pad = max(12, int(max(hx1 - hx0, hy1 - hy0) * 0.25))
        cx0, cy0 = max(0, hx0 - pad), max(0, hy0 - pad)
        cx1, cy1 = min(rw, hx1 + pad), min(rh, hy1 + pad)
        if cx1 - cx0 >= 24 and cy1 - cy0 >= 24:
            crop = roi_bgr[cy0:cy1, cx0:cx1]
            c_max = max(crop.shape[0], crop.shape[1])
            sc_c = 320.0 / float(c_max) if c_max < 320 else 1.5
            up_c = cv2.resize(crop, (max(1, int(crop.shape[1] * sc_c)), max(1, int(crop.shape[0] * sc_c))), interpolation=cv2.INTER_CUBIC)
            attempts.append((up_c, sc_c, cx0, cy0))
    if rw < 520:
        attempts.append((cv2.resize(roi_bgr, (rw * 2, rh * 2), interpolation=cv2.INTER_CUBIC), 2.0, 0, 0))
    elif rw < 1100 and rh < 520:
        attempts.append((cv2.resize(roi_bgr, (int(rw * 1.5), int(rh * 1.5)), interpolation=cv2.INTER_CUBIC), 1.5, 0, 0))

    found: list[tuple[str, tuple[int, int, int, int]]] = []
    seen_texts: set[str] = set()

    for img, scale, ox, oy in attempts:
        with qr_lock:
            try:
                ok, decoded, pts, _ = qr_detector.detectAndDecodeMulti(img)
                if ok and decoded is not None:
                    for idx, val in enumerate(decoded):
                        if not val or val in seen_texts:
                            continue
                        seen_texts.add(val)
                        if pts is not None and idx < len(pts):
                            p = pts[idx]
                            x0 = int(max(0, ox + min(p[:, 0]) / scale))
                            y0 = int(max(0, oy + min(p[:, 1]) / scale))
                            x1 = int(min(rw, ox + max(p[:, 0]) / scale))
                            y1 = int(min(rh, oy + max(p[:, 1]) / scale))
                            found.append((val, (x0, y0, x1, y1)))
                        else:
                            found.append((val, (ox, oy, min(rw, ox + rw), min(rh, oy + rh))))
            except Exception:
                pass
            if not found:
                try:
                    val, pts, _ = qr_detector.detectAndDecode(img)
                    if val and val not in seen_texts:
                        seen_texts.add(val)
                        if pts is not None and len(pts) > 0:
                            p = pts[0] if pts.ndim == 3 else pts
                            x0 = int(max(0, ox + min(p[:, 0]) / scale))
                            y0 = int(max(0, oy + min(p[:, 1]) / scale))
                            x1 = int(min(rw, ox + max(p[:, 0]) / scale))
                            y1 = int(min(rh, oy + max(p[:, 1]) / scale))
                            found.append((val, (x0, y0, x1, y1)))
                        else:
                            found.append((val, (ox, oy, min(rw, ox + rw), min(rh, oy + rh))))
                except Exception:
                    pass
        if found:
            break
    return found


def _expand_hologram_envelope(
    roi_gray: np.ndarray,
    cx: int,
    cy: int,
    bw: int,
    bh: int,
) -> tuple[tuple[int, int, int, int], bool]:
    """Check for a vertical dark metallic hologram strip on the left of a Meterai Tempel candidate
    and expand the stamp envelope to fully cover it (preventing hologram-as-signature false positives).

    Distinguishes a continuous metallic hologram strip from a dense black/white QR checkerboard
    on the left half of a Peruri e-Meterai.
    """
    rh, rw = roi_gray.shape[:2]
    env_x0, env_y0, env_x1, env_y1 = cx, cy, min(rw, cx + bw), min(rh, cy + bh)
    has_hologram = False

    # Inspect both the immediate left exterior (up to 35% of bw) and the left 28% interior of the box
    strip_x0 = max(0, cx - int(round(bw * 0.36)))
    strip_x1 = min(rw, cx + max(6, int(round(bw * 0.28))))
    if strip_x1 - strip_x0 >= 4 and bh >= 16:
        strip = roi_gray[env_y0:env_y1, strip_x0:strip_x1]
        col_dark = np.mean(strip < 120, axis=0)
        # Look for contiguous vertical dark band (hologram strip spans most of stamp height)
        dark_cols = np.where(col_dark >= 0.30)[0]
        if len(dark_cols) >= max(3, int(round(bw * 0.07))):
            sub_dark = strip[:, dark_cols] < 120
            row_hit_frac = float(np.mean(np.any(sub_dark, axis=1)))
            # Measure horizontal black<->white alternation: QR codes alternate rapidly (~0.20+),
            # whereas a physical metallic hologram strip stays mostly continuous dark (< 0.14).
            h_trans = float(np.mean(sub_dark[:, 1:] != sub_dark[:, :-1])) if sub_dark.shape[1] >= 2 else 0.0
            if row_hit_frac >= 0.55 and h_trans < 0.16:
                has_hologram = True
                band_left = strip_x0 + int(dark_cols[0])
                env_x0 = min(env_x0, max(0, band_left - 2))

    return (env_x0, env_y0, env_x1, env_y1), has_hologram


def _count_pink_border_sides(env_hsv: np.ndarray) -> int:
    """Count how many of the 4 outer border edges of a square stamp carry a continuous pink/magenta frame line."""
    eh, ew = env_hsv.shape[:2]
    if eh < 24 or ew < 24:
        return 0
    e_hue, e_sat, e_val = env_hsv[:, :, 0], env_hsv[:, :, 1], env_hsv[:, :, 2]
    pm = ((e_hue >= 128) | (e_hue <= 16)) & (e_sat >= 48) & (e_val >= 45)
    bh = max(4, int(round(eh * 0.10)))
    bw = max(4, int(round(ew * 0.10)))
    # Projection coverage handles crisp thin 2-4px Peruri e-Meterai borders accurately
    sides = (
        float(np.mean(np.any(pm[:bh, :], axis=0))),
        float(np.mean(np.any(pm[eh - bh :, :], axis=0))),
        float(np.mean(np.any(pm[:, :bw], axis=1))),
        float(np.mean(np.any(pm[:, ew - bw :], axis=1))),
    )
    return sum(1 for cov in sides if cov >= 0.65)


def _find_meterai_candidates(
    roi_hsv: np.ndarray,
    roi_gray: np.ndarray,
    page_w: int,
    page_h: int,
    min_sat: int = 42,
    morph_open_thin: bool = False,
) -> list[dict[str, Any]]:
    hue, sat, val = roi_hsv[:, :, 0], roi_hsv[:, :, 1], roi_hsv[:, :, 2]

    # Indonesian Rp10.000 meterai palette: coral/red/orange-gold (0..30) & pink/magenta/violet (128..179).
    # Deliberately excludes blue/cyan (90..127) and green (35..89) office stamps.
    # Also excludes dark warm-black/brownish pen strokes so an overlapping signature never fuses with the stamp.
    dark_warm_ink = (val < 105) & (hue >= 6) & (hue <= 32) & (sat < 145)
    pal_mask = (
        ((hue <= 30) | (hue >= 128)) & (sat >= min_sat) & (val >= 40) & (~dark_warm_ink)
    ).astype(np.uint8)
    if morph_open_thin:
        # Detach thin 1-3px overlapping pen strokes (e.g. brownish ink on white paper) from dense stamp body
        pal_mask = cv2.morphologyEx(
            pal_mask,
            cv2.MORPH_OPEN,
            cv2.getStructuringElement(cv2.MORPH_RECT, (5, 5)),
        )

    k = max(3, min(11, int(round(page_w * 0.008)) | 1))
    clustered = cv2.dilate(pal_mask, cv2.getStructuringElement(cv2.MORPH_RECT, (k, k)))
    num, labels, stats, _ = cv2.connectedComponentsWithStats(clustered, connectivity=8)

    candidates: list[dict[str, Any]] = []
    for i in range(1, num):
        cx0, cy0, bw0, bh0, _ = stats[i]
        # Trim dilation halo back to actual palette pixels inside this component for pixel-exact bounds
        comp_pal = (labels[cy0 : cy0 + bh0, cx0 : cx0 + bw0] == i) & (pal_mask[cy0 : cy0 + bh0, cx0 : cx0 + bw0] > 0)
        pys, pxs = np.where(comp_pal)
        if pxs.size == 0:
            continue
        cx = int(cx0 + pxs.min())
        cy = int(cy0 + pys.min())
        bw = int(pxs.max() - pxs.min() + 1)
        bh = int(pys.max() - pys.min() + 1)

        w_frac = bw / float(max(1, page_w))
        h_frac = bh / float(max(1, page_h))
        if not (0.042 <= w_frac <= 0.28 and 0.026 <= h_frac <= 0.22):
            continue
        aspect = bw / float(max(1, bh))
        if not (0.48 <= aspect <= 1.85):
            continue

        raw_pal_px = int(pxs.size)
        box_area = max(1, bw * bh)
        is_sparse_framed_candidate = False
        if raw_pal_px < max(50, int(box_area * 0.12)):
            # Allow framed white-interior Peruri e-Meterai (thin pink border + large black QR + Garuda/text)
            if 0.70 <= aspect <= 1.40 and raw_pal_px >= max(50, int(box_area * 0.055)):
                sub_hsv = roi_hsv[cy : cy + bh, cx : cx + bw]
                if _count_pink_border_sides(sub_hsv) >= 3:
                    is_sparse_framed_candidate = True
                else:
                    continue
            else:
                continue

        env, has_hologram = _expand_hologram_envelope(roi_gray, cx, cy, bw, bh)
        ex0, ey0, ex1, ey1 = int(env[0]), int(env[1]), int(env[2]), int(env[3])
        env = (ex0, ey0, ex1, ey1)
        ew, eh = max(1, ex1 - ex0), max(1, ey1 - ey0)
        env_aspect = ew / float(eh)
        if not (0.50 <= env_aspect <= 1.95):
            continue

        env_gray = roi_gray[ey0:ey1, ex0:ex1]
        env_hsv = roi_hsv[ey0:ey1, ex0:ex1]
        # Compute edge density at a standardized ~110px scale so low-res upscales & high-DPI scans behave identically
        max_side = max(ew, eh)
        if max_side > 110:
            sc_e = 110.0 / float(max_side)
            std_gray = cv2.resize(env_gray, (max(8, int(round(ew * sc_e))), max(8, int(round(eh * sc_e)))), interpolation=cv2.INTER_AREA)
        else:
            std_gray = env_gray
        edges = cv2.Canny(std_gray, 50, 150)
        edge_ratio = float(np.mean(edges > 0))
        gray_std = float(env_gray.std())
        dark_frac = float(np.mean(env_gray < 145))

        e_hue, e_sat, e_val = env_hsv[:, :, 0], env_hsv[:, :, 1], env_hsv[:, :, 2]
        pink_mask = ((e_hue >= 128) | (e_hue <= 16)) & (e_sat >= 60) & (e_val >= 45)
        pink_frac = float(np.mean(pink_mask))
        pal_frac = float(np.mean(((e_hue <= 30) | (e_hue >= 128)) & (e_sat >= min_sat) & (e_val >= 40) & (~((e_val < 105) & (e_hue >= 6) & (e_hue <= 32) & (e_sat < 145)))))
        pink_border_sides = _count_pink_border_sides(env_hsv) if 0.70 <= env_aspect <= 1.40 else 0

        # Reject flat colored boxes / solid rectangles lacking internal stamp security detail.
        # For faded Meterai Tempel (min_sat < 42) with strong contrast/hologram, allow down to 0.055
        # strictly for OCR-corroborated verification (never visual-only auto-pass below 0.085).
        faded_pass = min_sat < 42
        min_edge = 0.055 if (faded_pass and has_hologram and gray_std >= 30.0) else 0.085
        if edge_ratio < min_edge or gray_std < 21.0:
            continue
        if is_sparse_framed_candidate and (edge_ratio < 0.115 or gray_std < 32.0 or dark_frac < 0.08):
            continue

        score = (
            edge_ratio * 2.0
            + pal_frac
            + (0.6 if has_hologram else 0.0)
            + (0.4 if pink_frac >= 0.20 else 0.0)
            + (0.35 if pink_border_sides >= 3 else 0.0)
        )
        candidates.append({
            "env": env,
            "has_hologram": has_hologram,
            "edge_ratio": edge_ratio,
            "gray_std": gray_std,
            "dark_frac": dark_frac,
            "pink_frac": pink_frac,
            "pal_frac": pal_frac,
            "pink_border_sides": pink_border_sides,
            "env_aspect": env_aspect,
            "faded_pass": faded_pass,
            "score": score,
        })

    candidates.sort(key=lambda c: c["score"], reverse=True)
    return candidates


def _detect_meterai_in_roi(
    roi_bgr: np.ndarray,
    roi_hsv: np.ndarray,
    roi_gray: np.ndarray,
    page_w: int,
    page_h: int,
    roi_origin: tuple[int, int],
    ocr_items: list[dict[str, Any]],
    pdf_sig_info: dict[str, Any],
    qr_hits: list[tuple[str, tuple[int, int, int, int]]],
    crop_ocr_fn: Callable[[np.ndarray], str] | None = None,
) -> dict[str, Any]:
    """Verify Rp10.000 Meterai Tempel or Peruri e-Meterai inside the anchored signature ROI."""
    rx0, ry0 = roi_origin
    rh, rw = roi_bgr.shape[:2]

    candidates = _find_meterai_candidates(roi_hsv, roi_gray, page_w, page_h, min_sat=42)
    if not candidates:
        # Detach thin overlapping colored/brown pen strokes touching a dense stamp body
        candidates = _find_meterai_candidates(roi_hsv, roi_gray, page_w, page_h, min_sat=42, morph_open_thin=True)
    if not candidates:
        # Strict fallback for faded/pale Meterai Tempel scans (requires hologram OR OCR/QR corroboration!)
        candidates = _find_meterai_candidates(roi_hsv, roi_gray, page_w, page_h, min_sat=26)
    best = candidates[0] if candidates else None

    # Gather OCR text overlapping the ROI / meterai candidate
    roi_ocr_texts: list[str] = []
    for it in ocr_items:
        ix0, iy0, ix1, iy1 = it["x0"] - rx0, it["y0"] - ry0, it["x1"] - rx0, it["y1"] - ry0
        if ix1 >= 0 and ix0 <= rw and iy1 >= 0 and iy0 <= rh:
            roi_ocr_texts.append(it["text"])
    roi_ocr_joined = " ".join(roi_ocr_texts)

    ocr_confirmed = bool(_METERAI_CONFIRM_RE.search(roi_ocr_joined) or _METERAI_SERIAL_RE.search(roi_ocr_joined))
    emeterai_ocr = bool(_EMETERAI_HINT_RE.search(roi_ocr_joined))

    has_peruri_pdf = bool(pdf_sig_info.get("has_peruri_emeterai"))

    # Match QR codes overlapping or adjacent to meterai candidate
    meterai_qr_val = ""
    meterai_qr_bbox: tuple[int, int, int, int] | None = None
    if qr_hits:
        if best is not None:
            ex0, ey0, ex1, ey1 = best["env"]
            pad = int(max(ex1 - ex0, ey1 - ey0) * 0.45)
            for qtxt, qb in qr_hits:
                qx0, qy0, qx1, qy1 = qb
                if qx1 >= ex0 - pad and qx0 <= ex1 + pad and qy1 >= ey0 - pad and qy0 <= ey1 + pad:
                    meterai_qr_val = qtxt
                    meterai_qr_bbox = qb
                    break
        if not meterai_qr_val:
            for qtxt, qb in qr_hits:
                if _EMETERAI_HINT_RE.search(qtxt) or _METERAI_CONFIRM_RE.search(qtxt) or has_peruri_pdf:
                    meterai_qr_val = qtxt
                    meterai_qr_bbox = qb
                    break

    is_framed_emeterai_visual = bool(
        best is not None
        and not best["faded_pass"]
        and not best["has_hologram"]
        and 0.70 <= best["env_aspect"] <= 1.40
        and best["pink_border_sides"] >= 3
        and best["edge_ratio"] >= 0.115
        and best["gray_std"] >= 32.0
        and best["dark_frac"] >= 0.08
    )
    is_pink_emeterai_visual = bool(
        best is not None
        and not best["faded_pass"]
        and not best["has_hologram"]
        and 0.72 <= best["env_aspect"] <= 1.35
        and best["pink_frac"] >= 0.22
        and best["edge_ratio"] >= 0.15
        and best["gray_std"] >= 28.0
        and best["dark_frac"] >= 0.04
    ) or is_framed_emeterai_visual

    # Fast crop OCR on the small meterai candidate box ONLY when needed to corroborate visual candidate
    crop_ocr_text = ""
    if best is not None and not ocr_confirmed and not meterai_qr_val and crop_ocr_fn is not None:
        ex0, ey0, ex1, ey1 = best["env"]
        # Skip crop OCR if already unmistakably confirmed by strong dual-feature hologram or Peruri/pink profile
        strong_visual_already = (
            (best["has_hologram"] and best["edge_ratio"] >= 0.14 and best["dark_frac"] >= 0.08)
            or (has_peruri_pdf and best["edge_ratio"] >= 0.12 and best["dark_frac"] >= 0.05)
            or is_pink_emeterai_visual
        )
        if not strong_visual_already:
            crop = roi_bgr[ey0:ey1, ex0:ex1]
            ch, cw = crop.shape[:2]
            if cw > 0 and ch > 0:
                if max(cw, ch) < 260:
                    sc = 260.0 / float(max(cw, ch))
                    crop = cv2.resize(crop, (max(1, int(cw * sc)), max(1, int(ch * sc))), interpolation=cv2.INTER_CUBIC)
                try:
                    crop_ocr_text = crop_ocr_fn(crop) or ""
                except Exception:
                    crop_ocr_text = ""
                if _METERAI_CROP_CONFIRM_RE.search(crop_ocr_text) or _METERAI_SERIAL_RE.search(crop_ocr_text):
                    ocr_confirmed = True
                if _EMETERAI_HINT_RE.search(crop_ocr_text):
                    emeterai_ocr = True

    # Build final bounding box (plain Python ints for JSON serialization)
    final_bbox: list[int] | None = (
        [int(v) for v in best["env"]]
        if best is not None
        else ([int(v) for v in meterai_qr_bbox] if meterai_qr_bbox is not None else None)
    )
    if best is not None and meterai_qr_bbox is not None:
        bx0, by0, bx1, by1 = best["env"]
        qx0, qy0, qx1, qy1 = meterai_qr_bbox
        final_bbox = [int(min(bx0, qx0)), int(min(by0, qy0)), int(max(bx1, qx1)), int(max(by1, qy1))]

    evidence: list[str] = []
    if has_peruri_pdf:
        evidence.append("pdf_peruri_sig")
    if meterai_qr_val:
        evidence.append("roi_qr")
    if ocr_confirmed:
        evidence.append("meterai_ocr")
    if best is not None:
        evidence.append(f"visual_stamp(edge={best['edge_ratio']:.2f},pink={best['pink_frac']:.2f})")
        if best["has_hologram"]:
            evidence.append("hologram_strip")
        if best["faded_pass"]:
            evidence.append("faded_palette")
        if is_framed_emeterai_visual:
            evidence.append(f"pink_frame({best['pink_border_sides']})")

    # Classify e-Meterai vs Meterai Tempel with strict precision thresholds
    if best is not None:
        # Path 1: e-Meterai
        if (
            (has_peruri_pdf and best["edge_ratio"] >= 0.10)
            or bool(meterai_qr_val)
            or emeterai_ocr
            or is_pink_emeterai_visual
        ):
            return {
                "detected": True,
                "kind": "e_meterai",
                "confidence": "high",
                "colored": True,
                "bbox": list(final_bbox) if final_bbox else None,
                "evidence": evidence,
            }

        # Path 2: Physical Meterai Tempel Rp10.000
        if (
            (ocr_confirmed and best["edge_ratio"] >= (0.055 if best["faded_pass"] else 0.085) and best["gray_std"] >= 22.0)
            or (best["has_hologram"] and best["edge_ratio"] >= 0.14 and best["dark_frac"] >= 0.08)
        ):
            return {
                "detected": True,
                "kind": "meterai_tempel",
                "confidence": "high",
                "colored": True,
                "bbox": list(final_bbox) if final_bbox else None,
                "evidence": evidence,
            }

        # Uncorroborated colored box -> low confidence (fail-closed)
        return {
            "detected": False,
            "kind": "unknown",
            "confidence": "low",
            "colored": False,
            "bbox": list(final_bbox) if final_bbox else None,
            "evidence": evidence,
        }

    # No colored stamp found: allow monochrome/unusual e-meterai ONLY if both Peruri PDF /Sig AND QR exist
    if has_peruri_pdf and meterai_qr_val:
        return {
            "detected": True,
            "kind": "e_meterai",
            "confidence": "high",
            "colored": False,
            "bbox": list(final_bbox) if final_bbox else None,
            "evidence": evidence,
        }

    if meterai_qr_val and ocr_confirmed:
        return {
            "detected": True,
            "kind": "e_meterai",
            "confidence": "low",
            "colored": False,
            "bbox": list(final_bbox) if final_bbox else None,
            "evidence": evidence,
        }

    return {
        "detected": False,
        "kind": "none",
        "confidence": "none",
        "colored": False,
        "bbox": None,
        "evidence": evidence,
    }


def _detect_signature_in_roi(
    roi_hsv: np.ndarray,
    roi_gray: np.ndarray,
    page_w: int,
    page_h: int,
    roi_origin: tuple[int, int],
    top_row: dict[str, Any] | None,
    bot_row: dict[str, Any] | None,
    ocr_items: list[dict[str, Any]],
    applicant_name: str,
    meterai_bbox: list[int] | None,
    pdf_sig_info: dict[str, Any],
    qr_hits: list[tuple[str, tuple[int, int, int, int]]],
) -> dict[str, Any]:
    """Verify wet black-ink signature or TTE inside signature ROI, excluding meterai & printed anchors."""
    rx0, ry0 = roi_origin
    rh, rw = roi_gray.shape[:2]
    exclude = np.zeros((rh, rw), dtype=np.uint8)

    # 1. Exclude full meterai envelope (wider pad on left hologram side, tight pad on signing sides)
    pad_left = max(3, int(round(page_w * 0.004)))
    pad_other = max(2, int(round(page_w * 0.002)))
    if meterai_bbox is not None:
        mx0, my0, mx1, my1 = meterai_bbox
        ex0 = max(0, mx0 - pad_left)
        ey0 = max(0, my0 - pad_other)
        ex1 = min(rw, mx1 + pad_other)
        ey1 = min(rh, my1 + pad_other)
        exclude[ey0:ey1, ex0:ex1] = 1

    # 2. Exclude ONLY printed anchor / template text boxes (NEVER cursive OCR fragments in open space!)
    name_toks = [t.lower() for t in _name_tokens(applicant_name) if len(t) >= 4]
    top_cut_y = (top_row["y1"] - ry0 + 4) if top_row is not None else -1
    bot_cut_y = (bot_row["y0"] - ry0 - 4) if bot_row is not None else rh + 1

    roi_tte_text_found = False
    for it in ocr_items:
        ix0 = int(max(0, it["x0"] - rx0 - 3))
        iy0 = int(max(0, it["y0"] - ry0 - 3))
        ix1 = int(min(rw, it["x1"] - rx0 + 3))
        iy1 = int(min(rh, it["y1"] - ry0 + 3))
        if ix1 <= ix0 or iy1 <= iy0:
            continue

        if _TTE_TEXT_RE.search(it["low"]):
            roi_tte_text_found = True

        iy_mid = (iy0 + iy1) / 2.0
        is_anchor_band = (top_cut_y >= 0 and iy_mid <= top_cut_y) or (bot_cut_y <= rh and iy_mid >= bot_cut_y)
        is_template = bool(_TEMPLATE_PRINT_RE.search(it["low"])) or bool(_PAREN_NAME_RE.match(it["text"])) or bool(_PAREN_NAME_LOOSE_RE.match(it["text"]))
        # Only exclude applicant name tokens near anchor lines — NEVER mask an OCR-read cursive
        # signature sitting inside the open white gap between "Hormat saya" and "(NAMA PELAMAR)".
        near_bot_row = bot_row is not None and iy1 >= (bot_row["y0"] - ry0 - int(0.025 * page_h))
        is_name_tok = any(tok in it["low"] for tok in name_toks) and (is_anchor_band or near_bot_row)
        if is_anchor_band or is_template or is_name_tok:
            exclude[iy0:iy1, ix0:ix1] = 1

    # Also mask strips strictly above top anchor / below bottom anchor
    if top_cut_y > 0:
        exclude[: int(min(rh, top_cut_y)), :] = 1
    if bot_cut_y < rh:
        exclude[int(max(0, bot_cut_y)) :, :] = 1

    # 3. Path A: TTE (Tanda Tangan Elektronik / Digital Signature)
    non_meterai_qr = False
    for _, qb in qr_hits:
        qx0, qy0, qx1, qy1 = qb
        if meterai_bbox is not None:
            mx0, my0, mx1, my1 = meterai_bbox
            inter_x = max(0, min(qx1, mx1) - max(qx0, mx0))
            inter_y = max(0, min(qy1, my1) - max(qy0, my0))
            qr_area = max(1, (qx1 - qx0) * (qy1 - qy0))
            if (inter_x * inter_y) / float(qr_area) > 0.30:
                continue
        non_meterai_qr = True
        break

    has_tte_pdf = bool(pdf_sig_info.get("has_tte_sig"))
    if (has_tte_pdf and (roi_tte_text_found or non_meterai_qr)) or (roi_tte_text_found and non_meterai_qr):
        ev = []
        if has_tte_pdf:
            ev.append("pdf_tte_sig")
        if roi_tte_text_found:
            ev.append("roi_tte_text")
        if non_meterai_qr:
            ev.append("tte_qr")
        tte_bbox: list[int] | None = None
        for _, qb in qr_hits:
            qx0, qy0, qx1, qy1 = qb
            if meterai_bbox is not None:
                mx0, my0, mx1, my1 = meterai_bbox
                inter_x = max(0, min(qx1, mx1) - max(qx0, mx0))
                inter_y = max(0, min(qy1, my1) - max(qy0, my0))
                qr_area = max(1, (qx1 - qx0) * (qy1 - qy0))
                if (inter_x * inter_y) / float(qr_area) > 0.30:
                    continue
            tte_bbox = [int(qx0), int(qy0), int(qx1), int(qy1)]
            break
        return {
            "detected": True,
            "kind": "tte",
            "ink_color": "digital",
            "confidence": "high",
            "bbox": tte_bbox,
            "evidence": ev,
        }

    # 4. Path B: Wet Ink Signature (Tanda Tangan Basah) strictly on unmasked signature canvas
    unmasked = exclude == 0
    if not np.any(unmasked):
        return {
            "detected": False,
            "kind": "none",
            "ink_color": "unknown",
            "confidence": "none",
            "bbox": None,
            "evidence": ["empty_canvas"],
        }

    bg_val = float(np.percentile(roi_gray[unmasked], 88))
    ink_thresh = min(214.0, bg_val - 28.0)
    raw_ink = ((roi_gray < ink_thresh) & unmasked).astype(np.uint8)

    # Filter connected components: remove tiny specks, page borders, and standalone flat horizontal underlines
    num, labels, stats, _ = cv2.connectedComponentsWithStats(raw_ink, connectivity=8)
    min_comp_area = max(4, int(page_w * page_h * 0.0000025))

    # Proximity window around meterai (if present) so unrelated stray marks at far corners don't count
    prox_x0, prox_y0, prox_x1, prox_y1 = 0, 0, rw, rh
    if meterai_bbox is not None:
        mx0, my0, mx1, my1 = meterai_bbox
        mw, mh = max(20, mx1 - mx0), max(20, my1 - my0)
        prox_x0 = max(0, mx0 - int(mw * 2.4))
        prox_x1 = min(rw, mx1 + int(mw * 3.4))
        prox_y0 = max(0, my0 - int(mh * 0.85))
        prox_y1 = min(rh, my1 + int(mh * 0.85))

    def _is_straight_low_angle_line(xs_pts: np.ndarray, ys_pts: np.ndarray) -> bool:
        if xs_pts.size < 8:
            return True
        xf = xs_pts.astype(np.float32)
        yf = ys_pts.astype(np.float32)
        dx = xf - float(xf.mean())
        dy = yf - float(yf.mean())
        denom = float(np.dot(dx, dx))
        slope = float(np.dot(dx, dy)) / denom if denom > 1e-3 else 0.0
        resid_std = float(np.std(dy - slope * dx))
        return abs(slope) <= 0.062 and resid_std <= 1.25

    flat_h_lim = max(6, int(round(page_h * 0.0045)))
    sig_mask = np.zeros((rh, rw), dtype=np.uint8)
    max_cw = 0
    max_ch = 0
    kept_components = 0
    normal_boxes: list[tuple[int, int, int, int, int]] = []
    deferred_flat: list[tuple[int, int, int, int, int, int]] = []

    for i in range(1, num):
        cx, cy, cw, ch, area = stats[i]
        if area < min_comp_area:
            continue
        # Reject thin vertical scanner border lines touching ROI edge
        if (ch / float(max(1, cw))) > 11.0 and cw <= max(5, int(round(page_w * 0.004))):
            continue
        touches_outer = cx <= 1 or cy <= 1 or (cx + cw) >= (rw - 2) or (cy + ch) >= (rh - 2)
        if touches_outer and (cw > 0.75 * rw or ch > 0.75 * rh):
            continue
        # Proximity filter relative to meterai
        if cx + cw < prox_x0 or cx > prox_x1 or cy + ch < prox_y0 or cy > prox_y1:
            continue
        # Distinguish genuine flat horizontal underlines (blank signature lines ______) from slanted/curved
        # sweeping signature tails (e.g. fine-tip pen exiting physical meterai)
        if (cw / float(max(1, ch))) > 9.0 and ch <= flat_h_lim:
            cys, cxs = np.where(labels[cy : cy + ch, cx : cx + cw] == i)
            if _is_straight_low_angle_line(cxs, cys):
                deferred_flat.append((i, int(cx), int(cy), int(cw), int(ch), int(area)))
                continue
        sig_mask[labels == i] = 1
        kept_components += 1
        max_cw = max(max_cw, int(cw))
        max_ch = max(max_ch, int(ch))
        normal_boxes.append((int(cx), int(cy), int(cw), int(ch), int(area)))

    # Rescue flat tail tips ONLY when accompanied by real nearby non-flat strokes (never standalone underlines)
    if deferred_flat and normal_boxes:
        v_pad = max(18, int(round(page_h * 0.032)))
        h_pad = max(30, int(round(page_w * 0.055)))
        min_companion_px = max(35, int(page_w * page_h * 0.000020))
        for i, cx, cy, cw, ch, area in deferred_flat:
            comp_px = sum(
                na
                for nx, ny, nw, nh, na in normal_boxes
                if (nx + nw >= cx - h_pad and nx <= cx + cw + h_pad and ny + nh >= cy - v_pad and ny <= cy + ch + v_pad)
            )
            if comp_px >= min_companion_px:
                sig_mask[labels == i] = 1
                kept_components += 1
                max_cw = max(max_cw, cw)
                max_ch = max(max_ch, ch)

    ink_px = int(sig_mask.sum())
    if ink_px == 0:
        return {
            "detected": False,
            "kind": "none",
            "ink_color": "unknown",
            "confidence": "none",
            "bbox": None,
            "evidence": ["no_ink_strokes"],
        }

    ys, xs = np.where(sig_mask > 0)
    sx0, sx1 = int(xs.min()), int(xs.max())
    sy0, sy1 = int(ys.min()), int(ys.max())
    sw = sx1 - sx0 + 1
    sh = sy1 - sy0 + 1

    page_area = float(max(1, page_w * page_h))
    w_frac = sw / float(max(1, page_w))
    h_frac = sh / float(max(1, page_h))
    fill_ratio = ink_px / float(max(1, sw * sh))
    span_aspect = sw / float(max(1, sh))

    # Detect whether ink strokes emerge directly from the signing sides (right/top/bottom) of the meterai.
    # Many Indonesian signatures start over the physical meterai so ~40-70% of the signature is occluded by
    # the meterai mask; only the protruding loops or sweeping tail outside the stamp boundary remain visible.
    right_cross = False
    left_cross = False
    adjoins_meterai = False
    if meterai_bbox is not None:
        mx0, my0, mx1, my1 = meterai_bbox
        mw, mh = max(1, mx1 - mx0), max(1, my1 - my0)
        right_cross = (
            sx1 > mx1 + max(8, int(round(0.008 * page_w)))
            and sx0 <= mx1 + int(round(0.025 * page_w))
            and sy1 >= my0 - int(round(0.15 * mh))
            and sy0 <= my1 + int(round(0.15 * mh))
        )
        left_cross = (
            sx0 < mx0 - max(8, int(round(0.008 * page_w)))
            and sx1 >= mx0 - int(round(0.025 * page_w))
            and sy1 >= my0 - int(round(0.15 * mh))
            and sy0 <= my1 + int(round(0.15 * mh))
        )
        vert_cross = (
            sx1 > mx0 + int(round(0.25 * mw))
            and sx0 <= mx1 + int(round(0.20 * mw))
            and (
                (sy0 <= my1 + int(round(0.020 * page_h)) and sy1 > my1 + max(6, int(round(0.006 * page_h))))
                or (sy1 >= my0 - int(round(0.020 * page_h)) and sy0 < my0 - max(6, int(round(0.006 * page_h))))
            )
        )
        adjoins_meterai = right_cross or left_cross or vert_cross

    if adjoins_meterai:
        min_ink_px = max(30, int(page_area * 0.000075))
        has_real_stroke = (
            max_ch >= max(10, int(round(page_h * 0.012)))
            or max_cw >= max(14, int(round(page_w * 0.013)))
        )
        compact_ok = (
            ink_px >= min_ink_px
            and w_frac >= 0.013
            and h_frac >= 0.014
            and fill_ratio <= 0.62
            and 0.28 <= span_aspect <= 6.5
            and has_real_stroke
        )
        wide_sweeping_ok = (
            (right_cross or left_cross)
            and ink_px >= max(30, int(page_area * 0.000050))
            and w_frac >= 0.045
            and h_frac >= 0.0080
            and fill_ratio <= 0.42
            and span_aspect <= 14.0
            and has_real_stroke
            and (h_frac >= 0.014 or not _is_straight_low_angle_line(xs, ys))
        )
        geometry_ok = compact_ok or wide_sweeping_ok
    else:
        min_ink_px = max(30, int(page_area * 0.00008))
        has_real_stroke = (
            max_ch >= max(10, int(round(page_h * 0.013)))
            or max_cw >= max(16, int(round(page_w * 0.022)))
        )
        geometry_ok = (
            ink_px >= min_ink_px
            and w_frac >= 0.028
            and h_frac >= 0.018
            and fill_ratio <= 0.55
            and span_aspect <= 7.5
            and has_real_stroke
        )

    if not geometry_ok:
        return {
            "detected": False,
            "kind": "none",
            "ink_color": "unknown",
            "confidence": "none",
            "bbox": None,
            "evidence": [f"weak_strokes(px={ink_px},w={w_frac:.3f},h={h_frac:.3f},fill={fill_ratio:.2f})"],
        }

    # 5. Ink Color Check (Juknis TMS 2i: reject blue/red/green ballpoint signatures!)
    # Exclude a 3px collar right next to meterai boundary to avoid colored stamp bleed on overlapping strokes.
    color_eval_mask = sig_mask.copy()
    if meterai_bbox is not None:
        mx0, my0, mx1, my1 = meterai_bbox
        collar = pad_other + 4
        color_eval_mask[
            max(0, my0 - collar) : min(rh, my1 + collar),
            max(0, mx0 - pad_left - 4) : min(rw, mx1 + collar),
        ] = 0
    if int(color_eval_mask.sum()) < 15:
        color_eval_mask = sig_mask

    sat_ink = roi_hsv[:, :, 1][color_eval_mask > 0]
    val_ink = roi_hsv[:, :, 2][color_eval_mask > 0]
    colored_ink_ratio = float(np.mean((sat_ink > 62) & (val_ink > 42))) if sat_ink.size else 0.0

    sig_bbox = [int(sx0), int(sy0), int(sx1), int(sy1)]
    if colored_ink_ratio >= 0.28:
        return {
            "detected": True,
            "kind": "ttd_basah",
            "ink_color": "non_black",
            "confidence": "low",
            "bbox": sig_bbox,
            "evidence": [f"colored_pen_ink(ratio={colored_ink_ratio:.2f},px={ink_px})"],
        }

    return {
        "detected": True,
        "kind": "ttd_basah",
        "ink_color": "black",
        "confidence": "high",
        "bbox": sig_bbox,
        "evidence": [f"black_ink_strokes(px={ink_px},w={w_frac:.3f},h={h_frac:.3f},comp={kept_components})"],
    }


def verify_surat_lamaran_auth(
    pages_info: list[dict[str, Any]],
    full_text: str,
    pdf_sig_info: dict[str, Any] | None = None,
    applicant_name: str = "",
    qr_detector: Any = None,
    qr_lock: Any = None,
    crop_ocr_fn: Callable[[np.ndarray], str] | None = None,
) -> dict[str, Any]:
    """Verify Meterai/e-Meterai and Signature on the signing page of Surat Lamaran (<50ms)."""
    t0 = time.perf_counter()
    sig_meta = pdf_sig_info or {}

    if not pages_info:
        return {
            "meterai": {"detected": False, "kind": "none", "confidence": "none", "colored": False, "bbox": None, "evidence": []},
            "signature": {"detected": False, "kind": "none", "ink_color": "unknown", "confidence": "none", "evidence": []},
            "roi_anchored": False,
            "auth_ms": round((time.perf_counter() - t0) * 1000, 1),
        }

    def _page_has_strong_top_anchor(page_obj: dict[str, Any]) -> bool:
        for ln in str(page_obj.get("embedded_text", "") or "").splitlines():
            if _is_top_anchor_strong(ln.lower()):
                return True
        p_entries = page_obj.get("ocr_entries") or ()
        if p_entries:
            p_rows = _group_items_into_rows(_entries_to_items(p_entries))
            if any(_is_top_anchor_strong(r["low"]) for r in p_rows):
                return True
        return False

    # Pick the signing page (typically the last page containing "Hormat saya" / "Yang membuat pernyataan")
    target_page = pages_info[-1]
    for p in reversed(pages_info):
        entries_txt = " ".join(str(e[1]) for e in (p.get("ocr_entries") or []) if len(e) >= 2).lower()
        emb_txt = str(p.get("embedded_text", "") or "").lower()
        # Check strong closing anchors per row/line so body text like "diberhentikan dengan hormat"
        # on the same page never cancels out a real "Hormat saya," closing anchor!
        if (
            _page_has_strong_top_anchor(p)
            or _TOP_ANCHOR_FALLBACK_RE.search(f"{emb_txt} {entries_txt}")
        ):
            target_page = p
            break

    bgr = target_page["bgr"]
    h, w = bgr.shape[:2]
    items = _entries_to_items(target_page.get("ocr_entries"))
    rows = _group_items_into_rows(items)
    top_row, bot_row, body_row = _find_anchors(rows, h, applicant_name)

    # Detect & normalize 180°-rotated scans (Tier-2 cls decodes text upright without rotating bgr!)
    name_toks_rot = _name_tokens(applicant_name)
    bot_matches_name = bool(
        bot_row is not None
        and name_toks_rot
        and sum(1 for t in name_toks_rot if t in bot_row["text"].upper()) >= max(1, (len(name_toks_rot) + 1) // 2)
    )
    is_rotated_180 = False
    if top_row is not None and bot_row is not None and bot_row["y_mid"] < top_row["y_mid"] - 0.02 * h:
        is_rotated_180 = True
    elif (
        top_row is not None
        and _is_top_anchor_strong(top_row["low"])
        and body_row is not None
        and body_row["y_mid"] > top_row["y_mid"] + 0.02 * h
    ):
        is_rotated_180 = True
    elif (
        top_row is None
        and bot_matches_name
        and body_row is not None
        and body_row["y_mid"] > bot_row["y_mid"] + 0.04 * h
        and bot_row["y_mid"] < 0.45 * h
    ):
        is_rotated_180 = True

    if is_rotated_180:
        bgr = cv2.rotate(bgr, cv2.ROTATE_180)
        flipped_items: list[dict[str, Any]] = []
        for it in items:
            nx0, nx1 = w - it["x1"], w - it["x0"]
            ny0, ny1 = h - it["y1"], h - it["y0"]
            orig_box = it.get("box")
            fbox = (
                [[float(w) - float(p[0]), float(h) - float(p[1])] for p in (orig_box[2], orig_box[3], orig_box[0], orig_box[1])]
                if (orig_box and len(orig_box) >= 4)
                else None
            )
            flipped_items.append({
                **it,
                "x0": nx0,
                "y0": ny0,
                "x1": nx1,
                "y1": ny1,
                "x_mid": (nx0 + nx1) / 2.0,
                "y_mid": (ny0 + ny1) / 2.0,
                "box": fbox,
            })
        items = flipped_items
        rows = _group_items_into_rows(items)
        top_row, bot_row, body_row = _find_anchors(rows, h, applicant_name)

    # Compute anchored Signature ROI strictly between "Hormat saya" and "(NAMA PELAMAR)"
    if top_row is not None and bot_row is not None:
        roi_anchored = True
        ry0 = max(0, int(top_row["y1"]) + 1)
        ry1 = min(h, int(bot_row["y0"]) - 1)
        top_w = top_row["x1"] - top_row["x0"]
        if top_w > 0.45 * w:
            cx = bot_row["x_mid"]
            rx0 = max(0, int(cx - 0.34 * w))
            rx1 = min(w, int(cx + 0.34 * w))
        elif abs(top_row["x_mid"] - bot_row["x_mid"]) > 0.20 * w:
            # Divergent alignment (e.g. left-aligned "Hormat saya," and right-aligned "(NAMA)")
            cx = bot_row["x_mid"]
            rx0 = max(0, int(min(cx - 0.34 * w, top_row["x0"] - 0.04 * w)))
            rx1 = min(w, int(max(cx + 0.34 * w, bot_row["x1"] + 0.14 * w)))
        else:
            cx = (top_row["x_mid"] + bot_row["x_mid"]) / 2.0
            rx0 = max(0, int(cx - 0.34 * w))
            rx1 = min(w, int(cx + 0.34 * w))
    elif top_row is not None:
        roi_anchored = True
        ry0 = max(0, int(top_row["y1"]) + 1)
        ry1 = min(h, int(top_row["y1"] + 0.26 * h))
        cx = top_row["x_mid"]
        rx0 = max(0, int(cx - 0.34 * w))
        rx1 = min(w, int(cx + 0.34 * w))
    elif bot_row is not None:
        roi_anchored = True
        ry0 = max(0, int(bot_row["y0"] - 0.25 * h))
        ry1 = min(h, int(bot_row["y0"]) - 1)
        cx = bot_row["x_mid"]
        rx0 = max(0, int(cx - 0.34 * w))
        rx1 = min(w, int(cx + 0.34 * w))
    else:
        roi_anchored = False
        ry0, ry1 = int(0.42 * h), int(0.96 * h)
        rx0, rx1 = int(0.24 * w), int(0.98 * w)

    if (ry1 - ry0) < int(0.04 * h):
        ry1 = min(h, ry0 + int(0.22 * h))
    if (rx1 - rx0) < int(0.25 * w):
        rx0, rx1 = max(0, int(0.25 * w)), min(w, int(0.98 * w))

    roi_bgr = bgr[ry0:ry1, rx0:rx1]
    roi_wb_bgr, _ = _normalize_roi_white_balance(roi_bgr)
    roi_hsv = cv2.cvtColor(roi_wb_bgr, cv2.COLOR_BGR2HSV)
    roi_gray = cv2.cvtColor(roi_bgr, cv2.COLOR_BGR2GRAY)

    # Fast-path: check visual meterai + wet signature first (~4-8ms total).
    # Only run OpenCV QR detector if either meterai or signature is NOT yet high-confidence
    # (e.g. monochrome/unusual e-Meterai QR or TTE QR without wet ink) -> saves 25-65ms on Meterai Tempel!
    qr_hits: list[tuple[str, tuple[int, int, int, int]]] = []
    meterai = _detect_meterai_in_roi(
        roi_bgr=roi_wb_bgr,
        roi_hsv=roi_hsv,
        roi_gray=roi_gray,
        page_w=w,
        page_h=h,
        roi_origin=(rx0, ry0),
        ocr_items=items,
        pdf_sig_info=sig_meta,
        qr_hits=qr_hits,
        crop_ocr_fn=crop_ocr_fn,
    )

    signature = _detect_signature_in_roi(
        roi_hsv=roi_hsv,
        roi_gray=roi_gray,
        page_w=w,
        page_h=h,
        roi_origin=(rx0, ry0),
        top_row=top_row,
        bot_row=bot_row,
        ocr_items=items,
        applicant_name=applicant_name,
        meterai_bbox=meterai.get("bbox"),
        pdf_sig_info=sig_meta,
        qr_hits=qr_hits,
    )

    if (
        qr_detector is not None
        and qr_lock is not None
        and (meterai.get("confidence") != "high" or signature.get("confidence") != "high")
    ):
        qr_hits = _detect_qr_in_roi(roi_bgr, qr_detector, qr_lock, hint_bbox=meterai.get("bbox"))
        if qr_hits:
            if meterai.get("confidence") != "high":
                meterai = _detect_meterai_in_roi(
                    roi_bgr=roi_wb_bgr,
                    roi_hsv=roi_hsv,
                    roi_gray=roi_gray,
                    page_w=w,
                    page_h=h,
                    roi_origin=(rx0, ry0),
                    ocr_items=items,
                    pdf_sig_info=sig_meta,
                    qr_hits=qr_hits,
                    crop_ocr_fn=crop_ocr_fn,
                )
            if signature.get("confidence") != "high":
                signature = _detect_signature_in_roi(
                    roi_hsv=roi_hsv,
                    roi_gray=roi_gray,
                    page_w=w,
                    page_h=h,
                    roi_origin=(rx0, ry0),
                    top_row=top_row,
                    bot_row=bot_row,
                    ocr_items=items,
                    applicant_name=applicant_name,
                    meterai_bbox=meterai.get("bbox"),
                    pdf_sig_info=sig_meta,
                    qr_hits=qr_hits,
                )

    def _roi_box_to_page_norm(box: list[int] | tuple[int, int, int, int] | None) -> list[float] | None:
        if not box or len(box) < 4 or w <= 0 or h <= 0:
            return None
        px0 = float(rx0 + box[0])
        py0 = float(ry0 + box[1])
        px1 = float(rx0 + box[2])
        py1 = float(ry0 + box[3])
        if is_rotated_180:
            px0, px1 = float(w) - px1, float(w) - px0
            py0, py1 = float(h) - py1, float(h) - py0
        nx0 = max(0.0, min(1.0, min(px0, px1) / float(w)))
        ny0 = max(0.0, min(1.0, min(py0, py1) / float(h)))
        nx1 = max(0.0, min(1.0, max(px0, px1) / float(w)))
        ny1 = max(0.0, min(1.0, max(py0, py1) / float(h)))
        if nx1 <= nx0 or ny1 <= ny0:
            return None
        return [round(nx0, 4), round(ny0, 4), round(nx1, 4), round(ny1, 4)]

    signing_page_index = int(target_page.get("index", len(pages_info) - 1))
    roi_bbox_norm = _roi_box_to_page_norm([0, 0, max(1, rx1 - rx0), max(1, ry1 - ry0)])
    meterai_bbox_norm = _roi_box_to_page_norm(meterai.get("bbox"))
    signature_bbox_norm = _roi_box_to_page_norm(signature.get("bbox"))

    return {
        "meterai": meterai,
        "signature": signature,
        "roi_anchored": roi_anchored,
        "signing_page_index": signing_page_index,
        "meterai_bbox_norm": meterai_bbox_norm,
        "signature_bbox_norm": signature_bbox_norm,
        "roi_bbox_norm": roi_bbox_norm,
        "is_rotated_180": is_rotated_180,
        "auth_ms": round((time.perf_counter() - t0) * 1000, 1),
    }


def finalize_surat_lamaran_auth(
    auth_raw: dict[str, Any] | None,
    detected_type: str,
    findings: list[dict[str, str]],
    cross_check: dict[str, Any],
    has_reference: bool = False,
) -> dict[str, Any]:
    """Compute holistic fail-closed `eligible_auto_valid` flag across ALL Surat Lamaran checks."""
    if not auth_raw or detected_type != "surat_lamaran":
        return {}

    meterai = dict(auth_raw.get("meterai") or {})
    signature = dict(auth_raw.get("signature") or {})
    block_reasons: list[str] = []

    for f in findings or []:
        if f.get("severity") in ("TMS", "WARN"):
            title = f.get("title") or "Ada catatan TMS/WARN pada Surat Lamaran"
            if title not in block_reasons:
                block_reasons.append(title)

    if cross_check.get("has_mismatch"):
        msg = "Identitas Surat Lamaran berbeda dengan e-KTP"
        if msg not in block_reasons:
            block_reasons.append(msg)

    if has_reference:
        fields = cross_check.get("fields") or {}
        core_statuses = [fields.get(k, {}).get("status", "") for k in ("nik", "nama", "tgl_lahir")]
        if any(s for s in core_statuses) and not any(s == "match" for s in core_statuses):
            block_reasons.append("Identitas Surat Lamaran tidak terbaca OCR untuk dicocokkan dengan e-KTP")

    if meterai.get("confidence") != "high":
        msg = "Meterai tempel / e-Meterai Rp10.000 belum terkonfirmasi akurat"
        if msg not in block_reasons:
            block_reasons.append(msg)

    if signature.get("ink_color") == "non_black":
        msg = "Indikasi tanda tangan bukan tinta hitam (TMS 2i)"
        if msg not in block_reasons:
            block_reasons.append(msg)
    elif signature.get("confidence") != "high":
        msg = "Tanda tangan pelamar belum terkonfirmasi akurat"
        if msg not in block_reasons:
            block_reasons.append(msg)

    all_rules_clean = not any(f.get("severity") in ("TMS", "WARN") for f in (findings or [])) and not cross_check.get("has_mismatch")
    eligible = len(block_reasons) == 0 and all_rules_clean

    return {
        "eligible_auto_valid": eligible,
        "all_rules_clean": all_rules_clean,
        "meterai": meterai,
        "signature": signature,
        "roi_anchored": bool(auth_raw.get("roi_anchored")),
        "signing_page_index": int(auth_raw.get("signing_page_index", 0)),
        "meterai_bbox_norm": auth_raw.get("meterai_bbox_norm"),
        "signature_bbox_norm": auth_raw.get("signature_bbox_norm"),
        "roi_bbox_norm": auth_raw.get("roi_bbox_norm"),
        "is_rotated_180": bool(auth_raw.get("is_rotated_180", False)),
        "auth_ms": float(auth_raw.get("auth_ms", 0.0)),
        "block_reasons": block_reasons,
    }
