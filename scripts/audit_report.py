#!/usr/bin/env python3
"""
Audit & Optimization Report Generator for Verdok CPNS 2026 (OCR Server + Extensions).

Usage:
    python3 verdok-copilot/scripts/audit_report.py
    python3 verdok-copilot/scripts/audit_report.py --log-dir /path/to/logs
    python3 verdok-copilot/scripts/audit_report.py --slta-json /path/to/slta_metrics.json
"""

from __future__ import annotations

import argparse
import json
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

DEFAULT_LOG_DIR = Path(__file__).resolve().parent.parent / "logs"

STAGE_ORDER = (
    "render",
    "tier1_ocr",
    "quality_wait",
    "lazy_qr",
    "auth",
    "rules",
    "tier2_render",
    "tier2_ocr",
    "tier2_rules",
    "highlights",
)


def _pct(values: list[float], p: float) -> float:
    if not values:
        return 0.0
    s = sorted(values)
    idx = min(len(s) - 1, max(0, int((p / 100.0) * len(s) + 0.999999) - 1))
    return float(s[idx])


def _mean(values: list[float]) -> float:
    return (sum(values) / len(values)) if values else 0.0


def load_jsonl(path: Path, include_backup: bool = False) -> list[dict[str, Any]]:
    files: list[Path] = []
    if include_backup:
        bak = path.with_suffix(".1.jsonl")
        if bak.exists():
            files.append(bak)
    if path.exists():
        files.append(path)

    rows: list[dict[str, Any]] = []
    for fp in files:
        try:
            with open(fp, "r", encoding="utf-8") as fh:
                for line in fh:
                    line = line.strip()
                    if not line:
                        continue
                    try:
                        obj = json.loads(line)
                        if isinstance(obj, dict):
                            rows.append(obj)
                    except Exception:
                        continue
        except Exception:
            continue
    return rows


def generate_report(
    ocr_rows: list[dict[str, Any]],
    ext_rows: list[dict[str, Any]],
    slta_data: dict[str, Any] | None = None,
) -> str:
    lines: list[str] = []
    recs: list[str] = []

    lines.append("# Laporan Audit Performa & Optimasi Verdok CPNS 2026")
    lines.append("")

    # ---------- 1. OCR SERVER ----------
    warmups = [r for r in ocr_rows if r.get("event") == "warmup"]
    analyzes = [r for r in ocr_rows if r.get("event") == "analyze"]
    page_counts = [r for r in ocr_rows if r.get("event") == "pdf_page_count"]
    annotated = [r for r in ocr_rows if r.get("event") == "annotated_pdf"]

    lines.append("## 1. Ringkasan OCR Server (`ocr_audit.jsonl`)")
    if not ocr_rows:
        lines.append("- Belum ada data log OCR. Restart `start.sh` lalu jalankan 1 sesi verifikasi untuk mulai merekam.")
        lines.append("")
    else:
        cache_hits = [r for r in analyzes if r.get("cache_hit")]
        uncached = [r for r in analyzes if not r.get("cache_hit") and not r.get("corrupt")]
        corrupts = [r for r in analyzes if r.get("corrupt")]
        hit_rate = (len(cache_hits) / len(analyzes) * 100.0) if analyzes else 0.0

        lines.append(
            f"- Total `/analyze`: **{len(analyzes)}** (uncached: {len(uncached)}, cache hit: {len(cache_hits)} / {hit_rate:.1f}%, corrupt: {len(corrupts)})"
        )
        if page_counts:
            pc_ms = [float(r.get("elapsed_ms", 0.0)) for r in page_counts]
            lines.append(
                f"- Total `/pdf-page-count`: **{len(page_counts)}** (P50={_pct(pc_ms, 50):.1f}ms, P95={_pct(pc_ms, 95):.1f}ms)"
            )
        if annotated:
            an_ms = [float(r.get("elapsed_ms", 0.0)) for r in annotated if r.get("hit")]
            lines.append(
                f"- Total `/annotated-pdf`: **{len(annotated)}** (P50={_pct(an_ms, 50):.1f}ms, P95={_pct(an_ms, 95):.1f}ms)"
            )

        if warmups:
            w = warmups[-1]
            lines.append(
                f"- Warmup terakhir: backend=`{w.get('backend')}`, fast={w.get('fast_workers')}w, "
                f"precision={w.get('precision_workers')}w, warmup={w.get('warmup_ms')}ms, baseline RSS={w.get('rss_mb')} MiB"
            )

        # Overall latency (uncached)
        if uncached:
            totals = [float((r.get("timings_ms") or {}).get("total", 0.0)) for r in uncached]
            lines.append(
                f"- Latensi `/analyze` (uncached): **P50={_pct(totals, 50):.0f}ms**, "
                f"**P90={_pct(totals, 90):.0f}ms**, **P95={_pct(totals, 95):.0f}ms**, max={max(totals):.0f}ms"
            )
            lines.append("")

            # Per doc_type table
            by_type: dict[str, list[dict[str, Any]]] = defaultdict(list)
            for r in uncached:
                by_type[str(r.get("doc_type_det") or r.get("doc_type_req") or "unknown")].append(r)

            lines.append("### Latensi & Eskalasi Tier-2 per Jenis Dokumen (Uncached)")
            lines.append("| Dokumen | Jumlah | Avg Hal | P50 (ms) | P95 (ms) | Tier-2 (%) | Embedded (%) |")
            lines.append("|---|---:|---:|---:|---:|---:|---:|")
            for dtype, items in sorted(by_type.items(), key=lambda kv: -len(kv[1])):
                dts = [float((x.get("timings_ms") or {}).get("total", 0.0)) for x in items]
                avg_pg = _mean([float(x.get("page_count", 0)) for x in items])
                t2_pct = sum(1 for x in items if x.get("tier2_pages")) / len(items) * 100.0
                emb_pct = sum(1 for x in items if x.get("ocr_tier") == "embedded") / len(items) * 100.0
                lines.append(
                    f"| `{dtype}` | {len(items)} | {avg_pg:.1f} | {_pct(dts, 50):.0f} | {_pct(dts, 95):.0f} | {t2_pct:.1f}% | {emb_pct:.1f}% |"
                )
            lines.append("")

            # Stage-by-stage breakdown
            sum_total = sum(totals) or 1.0
            lines.append("### Breakdown Waktu per Tahap (Uncached)")
            lines.append("| Tahap | Avg (ms) | P95 (ms) | Share Total (%) |")
            lines.append("|---|---:|---:|---:|")
            stage_shares: dict[str, float] = {}
            for st in STAGE_ORDER:
                vals = [float((r.get("timings_ms") or {}).get(st, 0.0)) for r in uncached]
                s_sum = sum(vals)
                if s_sum <= 0.0:
                    continue
                share = s_sum / sum_total * 100.0
                stage_shares[st] = share
                lines.append(f"| `{st}` | {_mean(vals):.1f} | {_pct(vals, 95):.1f} | {share:.1f}% |")
            lines.append("")

            # Tier-2 escalation reasons
            t2_docs = [r for r in uncached if r.get("tier2_pages")]
            t2_rate = len(t2_docs) / len(uncached) * 100.0
            reason_counts: Counter[str] = Counter()
            for r in t2_docs:
                for rs in r.get("tier2_reasons") or []:
                    reason_counts[str(rs)] += 1
            lines.append(f"### Eskalasi Tier-2 Precision OCR: **{len(t2_docs)}/{len(uncached)} ({t2_rate:.1f}%)**")
            if reason_counts:
                for reason, cnt in reason_counts.most_common(10):
                    pct_t2 = cnt / len(t2_docs) * 100.0
                    lines.append(f"- `{reason}`: {cnt}× ({pct_t2:.1f}% dari kasus Tier-2)")
                top_reason, top_cnt = reason_counts.most_common(1)[0]
                if t2_rate >= 30.0:
                    recs.append(
                        f"**Tier-2 OCR terpanggil pada {t2_rate:.1f}% dokumen** (pemicu utama: `{top_reason}`, {top_cnt}×). "
                        "Audit parser/threshold pemicu ini — menurunkan eskalasi Tier-2 adalah cara tercepat memangkas CPU & latensi."
                    )
            else:
                lines.append("- Tidak ada eskalasi Tier-2 tercatat.")
            lines.append("")

            if stage_shares.get("tier2_ocr", 0.0) + stage_shares.get("tier2_render", 0.0) >= 35.0:
                t2_share = stage_shares.get("tier2_ocr", 0.0) + stage_shares.get("tier2_render", 0.0)
                recs.append(
                    f"**{t2_share:.1f}% total waktu server habis di Tier-2** (`tier2_render` + `tier2_ocr`). "
                    "Pertimbangkan mempersempit halaman recheck atau memperbaiki kualitas ekstraksi Tier-1."
                )
            if stage_shares.get("render", 0.0) >= 25.0:
                recs.append(
                    f"**Render PDF memakan {stage_shares['render']:.1f}% total waktu** — cek apakah banyak PDF resolusi sangat tinggi atau banyak halaman."
                )

            # Status & Top findings
            status_counts = Counter(str(r.get("status", "MS")) for r in uncached)
            tms_id_counts: Counter[str] = Counter()
            warn_counts: Counter[str] = Counter()
            for r in uncached:
                for tid in r.get("tms_ids") or []:
                    tms_id_counts[str(tid)] += 1
                for wt in r.get("warn_titles") or []:
                    warn_counts[str(wt)] += 1

            lines.append(
                f"### Distribusi Hasil & Top Temuan (MS={status_counts['MS']}, WARN={status_counts['WARN']}, TMS={status_counts['TMS']})"
            )
            if tms_id_counts:
                top_tms = ", ".join(f"`{k}` ({v}×)" for k, v in tms_id_counts.most_common(8))
                lines.append(f"- Top TMS ID: {top_tms}")
            if warn_counts:
                lines.append("- Top WARN (cek potensi false positive bila terlalu dominan):")
                for wt, cnt in warn_counts.most_common(8):
                    pct_w = cnt / len(uncached) * 100.0
                    lines.append(f"  - {wt}: {cnt}× ({pct_w:.1f}%)")
                    if pct_w >= 25.0 and len(uncached) >= 20:
                        recs.append(
                            f"Warning `{wt}` muncul di **{pct_w:.1f}%** dokumen ({cnt}/{len(uncached)}) — layak diaudit apakah terlalu sensitif."
                        )
            lines.append("")

        # Memory trend
        rss_vals = [float(r["rss_mb"]) for r in ocr_rows if isinstance(r.get("rss_mb"), (int, float)) and r["rss_mb"] > 0]
        if rss_vals:
            rss_start = rss_vals[0]
            rss_end = rss_vals[-1]
            rss_max = max(rss_vals)
            rss_delta = rss_end - rss_start
            lines.append("### Kesehatan Memori Server (RSS)")
            lines.append(
                f"- Awal: **{rss_start:.0f} MiB** → Akhir: **{rss_end:.0f} MiB** (Δ {rss_delta:+.0f} MiB), "
                f"P50={_pct(rss_vals, 50):.0f} MiB, Max={rss_max:.0f} MiB"
            )
            if rss_max >= 4096:
                recs.append(
                    f"**RAM server mencapai {rss_max:.0f} MiB** (Δ {rss_delta:+.0f} MiB dari awal). "
                    "Bila baseline sudah tinggi, pertimbangkan mengurangi jumlah worker Precision (`_PREC_WORKERS`) atau ukuran `_ANNOTATED_CACHE_MAX`; bila Δ terus naik, cek leak memori di render/OpenVINO."
                )
            elif rss_delta >= 600 and len(rss_vals) >= 20:
                recs.append(
                    f"**RAM server naik {rss_delta:+.0f} MiB** sepanjang sesi — pantau apakah stabil setelah cache penuh (`_DOC_CACHE_MAX=64`, `_ANNOTATED_CACHE_MAX=24`) atau terus meningkat."
                )
            lines.append("")

    # ---------- 2. EXTENSION WORKFLOW ----------
    lines.append("## 2. Ringkasan Alur Extension (`ext_audit.jsonl`)")
    if not ext_rows:
        lines.append("- Belum ada event extension. Reload ekstensi `verdok-copilot` dan jalankan Auto SLTA / Auto S-1 untuk merekam.")
        lines.append("")
    else:
        ev_counts = Counter(str(r.get("event", "")) for r in ext_rows)
        details = [r for r in ext_rows if r.get("event") == "detail_ready"]
        locks = [r for r in ext_rows if r.get("event") == "list_lock_error"]
        refreshes = [r for r in ext_rows if r.get("event") == "list_refresh"]
        probes = [r for r in ext_rows if r.get("event") == "hunt_probe_done"]
        quicks = [r for r in ext_rows if r.get("event") == "quick_check_done"]
        pauses = [r for r in ext_rows if r.get("event") == "auto_paused"]

        lines.append(
            f"- Total event: **{len(ext_rows)}** | Detail terbuka: **{len(details)}** | "
            f"Lock error: **{len(locks)}** | Refresh: **{len(refreshes)}** | Pause: **{len(pauses)}**"
        )

        list_waits = [
            float((r.get("meta") or {}).get("list_wait_ms"))
            for r in details
            if isinstance((r.get("meta") or {}).get("list_wait_ms"), (int, float))
        ]
        click_to_detail = [
            float((r.get("meta") or {}).get("click_to_detail_ms"))
            for r in details
            if isinstance((r.get("meta") or {}).get("click_to_detail_ms"), (int, float))
        ]
        if list_waits:
            lines.append(
                f"- Waktu tunggu di List s/d Detail siap: P50={_pct(list_waits, 50):.0f}ms, P95={_pct(list_waits, 95):.0f}ms"
            )
        if click_to_detail:
            lines.append(
                f"- Latensi Klik `VERIFIKASI` → Detail siap: P50={_pct(click_to_detail, 50):.0f}ms, P95={_pct(click_to_detail, 95):.0f}ms"
            )

        if refreshes:
            btn_ref = sum(1 for r in refreshes if (r.get("meta") or {}).get("method") == "button")
            rel_ref = sum(1 for r in refreshes if (r.get("meta") or {}).get("method") == "reload")
            lines.append(f"- Refresh List: tombol Refresh={btn_ref}×, full page reload={rel_ref}×")
            if rel_ref > 0 and (rel_ref / len(refreshes)) >= 0.25:
                recs.append(
                    f"**Full page reload terjadi {rel_ref}/{len(refreshes)}× refresh** (lebih lambat karena harus pasang filter ulang). Cek mengapa tombol Refresh SSCASN sering tidak terklik/disabled."
                )

        if details and locks:
            lock_ratio = len(locks) / len(details)
            lines.append(f"- Rasio lock error per detail terbuka: **{lock_ratio:.2f}×**")
            if lock_ratio >= 2.5:
                recs.append(
                    f"**Persaingan kartu tinggi ({lock_ratio:.1f} lock error per 1 detail terbuka)** — optimasi fast-claim / urutan pilih kartu bisa meningkatkan hit rate."
                )

        if probes:
            p_actions = Counter(str((r.get("meta") or {}).get("action", "unknown")) for r in probes)
            p_ms = [float(r["duration_ms"]) for r in probes if isinstance(r.get("duration_ms"), (int, float))]
            act_str = ", ".join(f"{k}={v}" for k, v in p_actions.most_common())
            lines.append(
                f"- S-1 TMS Hunt Probe ({len(probes)}×): {act_str} | Durasi P50={_pct(p_ms, 50):.0f}ms, P95={_pct(p_ms, 95):.0f}ms"
            )
            if p_actions.get("fallback_full", 0) / len(probes) >= 0.15:
                recs.append(
                    f"**S-1 Hunt fallback ke scan penuh cukup tinggi ({p_actions['fallback_full']}/{len(probes)})** — cek penyebab `/pdf-page-count` gagal agar skip tetap cepat."
                )

        if quicks:
            q_ms = [float(r["duration_ms"]) for r in quicks if isinstance(r.get("duration_ms"), (int, float))]
            q_tms = sum(1 for r in quicks if (r.get("meta") or {}).get("has_tms"))
            q_warn = sum(1 for r in quicks if (r.get("meta") or {}).get("has_warn"))
            lines.append(
                f"- Mode Cepat selesai ({len(quicks)}×): P50={_pct(q_ms, 50):.0f}ms, P95={_pct(q_ms, 95):.0f}ms (TMS={q_tms}, WARN={q_warn})"
            )

        if pauses:
            p_reasons = Counter(str((r.get("meta") or {}).get("reason", "unknown")) for r in pauses)
            top_p = "; ".join(f"{k} ({v}×)" for k, v in p_reasons.most_common(5))
            lines.append(f"- Alasan Auto dijeda: {top_p}")
        lines.append("")

    # ---------- 3. OPTIONAL SLTA-AUTO-VERIF EXPORT ----------
    if slta_data:
        lines.append("## 3. Ringkasan `slta-auto-verif` (Tanpa OCR)")
        lines.append(
            f"- Klik: **{slta_data.get('clicks', 0)}** | Detail terbuka: **{slta_data.get('detailsOpened', 0)}** | "
            f"Lock error: **{slta_data.get('lockErrors', 0)}** | Roam skip: **{slta_data.get('roamSkips', 0)}**"
        )
        lines.append(
            f"- Refresh tombol: **{slta_data.get('refreshButtons', 0)}** | Page reload: **{slta_data.get('pageReloads', 0)}** | "
            f"Empty state: **{slta_data.get('emptyStates', 0)}**"
        )
        c2d = slta_data.get("clickToDetailMs") or {}
        lw = slta_data.get("listWaitMs") or {}
        if c2d.get("n"):
            lines.append(f"- Klik → Detail: P50={c2d.get('p50')}ms, P95={c2d.get('p95')}ms (n={c2d.get('n')})")
        if lw.get("n"):
            lines.append(f"- Waktu di List: P50={lw.get('p50')}ms, P95={lw.get('p95')}ms (n={lw.get('n')})")
        lines.append("")

    # ---------- 4. AUTOMATIC OPTIMIZATION CANDIDATES ----------
    lines.append("## Kandidat Optimasi Otomatis")
    if recs:
        for r in recs:
            lines.append(f"- {r}")
    else:
        lines.append("- Belum ada anomali besar terdeteksi (atau sampel masih sedikit). Kumpulkan minimal ±30–50 pelamar untuk sinyal yang akurat.")

    return "\n".join(lines)


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate Verdok CPNS 2026 performance & optimization audit report.")
    parser.add_argument("--log-dir", type=Path, default=DEFAULT_LOG_DIR, help="Directory containing ocr_audit.jsonl & ext_audit.jsonl")
    parser.add_argument("--include-backup", action="store_true", help="Also include rotated .1.jsonl files")
    parser.add_argument("--last", type=int, default=0, help="Limit analysis to the last N records per file")
    parser.add_argument("--slta-json", type=Path, default=None, help="Optional JSON file exported from slta-auto-verif popup")
    args = parser.parse_args()

    ocr_rows = load_jsonl(args.log_dir / "ocr_audit.jsonl", include_backup=args.include_backup)
    ext_rows = load_jsonl(args.log_dir / "ext_audit.jsonl", include_backup=args.include_backup)
    if args.last > 0:
        ocr_rows = ocr_rows[-args.last :]
        ext_rows = ext_rows[-args.last :]

    slta_data = None
    if args.slta_json and args.slta_json.exists():
        slta_data = json.loads(args.slta_json.read_text(encoding="utf-8"))

    print(generate_report(ocr_rows, ext_rows, slta_data=slta_data))


if __name__ == "__main__":
    main()
