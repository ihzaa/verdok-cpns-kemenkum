"""Skew-aware 2D OCR row reconstruction shared by inspector, highlighter, and auth modules.

Handles slightly tilted camera/flatbed scans (e.g. 0.5°–10° skew) where naive axis-aligned
bounding boxes inflate line heights by `width * sin(theta)` and scramble multi-line paragraphs
or two-column biodata tables.
"""

from __future__ import annotations

import math
from typing import Any

_MAX_SKEW_RAD = math.radians(12.0)
_MIN_SKEW_RAD = 0.002  # ~0.11°: ignore negligible skew on digital PDFs / upright scans


def _quad_geometry(box: Any) -> tuple[float, float, float, float, float | None]:
    """Return (x0, y0, x1, y1, angle_rad_or_None) for a 4-point polygon."""
    pts = [(float(p[0]), float(p[1])) for p in box[:4]]
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    x0, x1 = min(xs), max(xs)
    y0, y1 = min(ys), max(ys)

    # Estimate line angle only for clearly horizontal, elongated quads (corner-order invariant)
    by_x = sorted(pts, key=lambda p: p[0])
    l0, l1 = by_x[0], by_x[1]
    r0, r1 = by_x[2], by_x[3]
    lx, ly = (l0[0] + l1[0]) * 0.5, (l0[1] + l1[1]) * 0.5
    rx, ry = (r0[0] + r1[0]) * 0.5, (r0[1] + r1[1]) * 0.5
    dx = rx - lx
    dy = ry - ly
    h_edge = (abs(l0[1] - l1[1]) + abs(r0[1] - r1[1])) * 0.5

    ang: float | None = None
    if h_edge > 1.0 and dx >= max(50.0, 3.0 * h_edge):
        cand = math.atan2(dy, dx)
        if abs(cand) <= _MAX_SKEW_RAD:
            ang = cand
    return x0, y0, x1, y1, ang


def estimate_skew_angle(boxes: list[Any]) -> float:
    """Estimate dominant page text skew angle (radians) from wide OCR quads."""
    angles: list[float] = []
    for box in boxes:
        if not box or len(box) < 4:
            continue
        _, _, _, _, ang = _quad_geometry(box)
        if ang is not None:
            angles.append(ang)
    if len(angles) < 3:
        return 0.0
    angles.sort()
    mid = len(angles) // 2
    med = angles[mid] if (len(angles) % 2 == 1) else 0.5 * (angles[mid - 1] + angles[mid])
    return med if abs(med) >= _MIN_SKEW_RAD else 0.0


def _deskew_bounds(box: Any, cos_t: float, sin_t: float, x0: float, y0: float, x1: float, y1: float) -> tuple[float, float, float, float]:
    if sin_t == 0.0 or not box or len(box) < 4:
        return x0, y0, x1, y1
    us: list[float] = []
    vs: list[float] = []
    for p in box[:4]:
        px, py = float(p[0]), float(p[1])
        us.append(px * cos_t + py * sin_t)
        vs.append(-px * sin_t + py * cos_t)
    return min(us), min(vs), max(us), max(vs)


def _has_horizontal_overlap(row: list[dict[str, Any]], it: dict[str, Any]) -> bool:
    """Return True if `it` stacks vertically on top of an existing item in `row` rather than sitting beside it."""
    u0, u1 = it["u0"], it["u1"]
    it_w = max(1.0, u1 - u0)
    for r in row:
        overlap_x = min(r["u1"], u1) - max(r["u0"], u0)
        if overlap_x <= 0.0:
            continue
        min_w = max(1.0, min(r["u1"] - r["u0"], it_w))
        if (overlap_x / min_w) >= 0.45:
            return True
    return False


def group_items_into_rows_deskewed(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Group item dicts (with x0,y0,x1,y1,text and optional 4-pt `box`) into visual rows cleanly under skew."""
    if not items:
        return []

    theta = estimate_skew_angle([it.get("box") for it in items if it.get("box")])
    cos_t = math.cos(theta)
    sin_t = math.sin(theta) if theta != 0.0 else 0.0

    enriched: list[dict[str, Any]] = []
    for it in items:
        x0, y0, x1, y1 = float(it["x0"]), float(it["y0"]), float(it["x1"]), float(it["y1"])
        u0, v0, u1, v1 = _deskew_bounds(it.get("box"), cos_t, sin_t, x0, y0, x1, y1)
        enriched.append({
            **it,
            "u0": u0,
            "v0": v0,
            "u1": u1,
            "v1": v1,
            "v_mid": 0.5 * (v0 + v1),
            "vh": max(1.0, v1 - v0),
        })

    enriched.sort(key=lambda r: (r["v_mid"], r["u0"]))

    raw_rows: list[list[dict[str, Any]]] = []
    for it in enriched:
        best_idx = -1
        best_dist = float("inf")
        start_idx = max(0, len(raw_rows) - 3)
        for r_idx in range(len(raw_rows) - 1, start_idx - 1, -1):
            cand = raw_rows[r_idx]
            rv0 = sum(r["v0"] for r in cand) / len(cand)
            rv1 = sum(r["v1"] for r in cand) / len(cand)
            rv_mid = 0.5 * (rv0 + rv1)
            rh = max(1.0, rv1 - rv0)

            overlap_v = min(rv1, it["v1"]) - max(rv0, it["v0"])
            min_h = min(rh, it["vh"])
            max_h = max(rh, it["vh"])
            dist = abs(it["v_mid"] - rv_mid)
            if (overlap_v / min_h) >= 0.40 and dist <= 0.65 * max_h and not _has_horizontal_overlap(cand, it):
                if dist < best_dist:
                    best_dist = dist
                    best_idx = r_idx

        if best_idx >= 0:
            raw_rows[best_idx].append(it)
        else:
            raw_rows.append([it])

    rows: list[dict[str, Any]] = []
    for grp in raw_rows:
        grp.sort(key=lambda r: r["u0"])
        x0 = min(r["x0"] for r in grp)
        y0 = min(r["y0"] for r in grp)
        x1 = max(r["x1"] for r in grp)
        y1 = max(r["y1"] for r in grp)
        v_mid = sum(r["v_mid"] for r in grp) / len(grp)
        txt = " ".join(r["text"] for r in grp)
        rows.append({
            "x0": x0,
            "y0": y0,
            "x1": x1,
            "y1": y1,
            "x_mid": 0.5 * (x0 + x1),
            "y_mid": 0.5 * (y0 + y1),
            "v_mid": v_mid,
            "skew_rad": theta,
            "text": txt,
            "low": txt.lower(),
            "items": grp,
        })

    rows.sort(key=lambda r: r["v_mid"])
    return rows


def entries_to_rows(entries: list[Any] | None) -> list[dict[str, Any]]:
    """Convert RapidOCR / PyMuPDF entries [(box, text, score), ...] into deskewed visual rows."""
    if not entries:
        return []
    items: list[dict[str, Any]] = []
    for entry in entries:
        if not entry or len(entry) < 2 or not entry[1]:
            continue
        text = str(entry[1]).strip()
        if not text:
            continue
        box = entry[0]
        if not box or len(box) < 4:
            items.append({
                "x0": 0.0,
                "y0": 0.0,
                "x1": 1.0,
                "y1": 1.0,
                "x_mid": 0.5,
                "y_mid": 0.5,
                "h": 1.0,
                "box": None,
                "text": text,
                "low": text.lower(),
            })
            continue
        xs = [float(p[0]) for p in box[:4]]
        ys = [float(p[1]) for p in box[:4]]
        x0, x1 = min(xs), max(xs)
        y0, y1 = min(ys), max(ys)
        items.append({
            "x0": x0,
            "y0": y0,
            "x1": x1,
            "y1": y1,
            "x_mid": 0.5 * (x0 + x1),
            "y_mid": 0.5 * (y0 + y1),
            "h": max(1.0, y1 - y0),
            "box": box,
            "text": text,
            "low": text.lower(),
        })
    return group_items_into_rows_deskewed(items)


def reconstruct_ocr_lines_from_entries(entries: list[Any] | None) -> str:
    """Group OCR entries into skew-corrected left-to-right visual lines."""
    rows = entries_to_rows(entries)
    return "\n".join(r["text"] for r in rows)


def clip_row_y_to_x_span(row: dict[str, Any], x_left: float, x_right: float) -> tuple[float, float]:
    """Compute tight vertical bounds [y0, y1] of a (possibly tilted) row strictly over [x_left, x_right]."""
    y_mins: list[float] = []
    y_maxs: list[float] = []
    for it in row.get("items") or []:
        ix0, ix1 = float(it["x0"]), float(it["x1"])
        if ix1 < x_left or ix0 > x_right:
            continue
        box = it.get("box")
        if box and len(box) >= 4:
            pts = [(float(p[0]), float(p[1])) for p in box[:4]]
            by_x = sorted(pts, key=lambda p: p[0])
            l_top, l_bot = sorted(by_x[:2], key=lambda p: p[1])
            r_top, r_bot = sorted(by_x[2:], key=lambda p: p[1])
            lx = 0.5 * (l_top[0] + l_bot[0])
            rx = 0.5 * (r_top[0] + r_bot[0])
            if rx - lx > 2.0:
                cx0 = max(lx, min(rx, x_left))
                cx1 = max(lx, min(rx, x_right))
                t0 = (cx0 - lx) / (rx - lx)
                t1 = (cx1 - lx) / (rx - lx)
                top_y0 = l_top[1] + t0 * (r_top[1] - l_top[1])
                top_y1 = l_top[1] + t1 * (r_top[1] - l_top[1])
                bot_y0 = l_bot[1] + t0 * (r_bot[1] - l_bot[1])
                bot_y1 = l_bot[1] + t1 * (r_bot[1] - l_bot[1])
                y_mins.append(min(top_y0, top_y1))
                y_maxs.append(max(bot_y0, bot_y1))
                continue
        y_mins.append(float(it["y0"]))
        y_maxs.append(float(it["y1"]))
    if y_mins and y_maxs:
        return min(y_mins), max(y_maxs)
    return float(row["y0"]), float(row["y1"])
