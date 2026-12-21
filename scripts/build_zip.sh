#!/usr/bin/env bash
set -euo pipefail

# Build clean .zip distribution of Verdok CPNS Kemenkum 2026 Co-Pilot
# Excludes .venv/, .git/, __pycache__/, logs/, and PII data files automatically
# by archiving directly from Git HEAD (line endings enforced via .gitattributes).
#
# Usage:
#   ./scripts/build_zip.sh [output_zip_path]
# Default output: ~/verdok-cpns-kemenkum.zip

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_FILE="${1:-$HOME/verdok-cpns-kemenkum.zip}"
PREFIX="verdok-cpns-kemenkum/"

if ! command -v git >/dev/null 2>&1; then
  echo "ERROR: 'git' tidak ditemukan." >&2
  exit 1
fi

if ! git -C "$REPO_DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "ERROR: $REPO_DIR bukan repository Git." >&2
  exit 1
fi

# Pastikan 5 model ONNX offline sudah ter-track di HEAD
REQUIRED_MODELS=(
  "ocr-server/models/PP-OCRv6_det_tiny.onnx"
  "ocr-server/models/PP-OCRv6_rec_tiny.onnx"
  "ocr-server/models/ch_PP-OCRv5_det_mobile.onnx"
  "ocr-server/models/latin_PP-OCRv5_rec_mobile.onnx"
  "ocr-server/models/ch_ppocr_mobile_v2.0_cls_mobile.onnx"
)

for model in "${REQUIRED_MODELS[@]}"; do
  if ! git -C "$REPO_DIR" cat-file -e "HEAD:$model" 2>/dev/null; then
    echo "ERROR: Model wajib tidak ditemukan di Git HEAD: $model" >&2
    exit 1
  fi
done

# Peringatkan jika ada perubahan yang belum di-commit (selain script ini sendiri)
DIRTY="$(git -C "$REPO_DIR" status --porcelain | grep -v 'scripts/build_zip.sh$' || true)"
if [[ -n "$DIRTY" ]]; then
  echo "PERINGATAN: Ada perubahan yang belum di-commit. Arsip hanya mengambil commit HEAD terakhir:"
  echo "$DIRTY"
  echo ""
fi

mkdir -p "$(dirname "$OUT_FILE")"

COMMIT_FULL="$(git -C "$REPO_DIR" rev-parse HEAD)"
COMMIT_SHORT="$(git -C "$REPO_DIR" rev-parse --short HEAD)"
BRANCH_NAME="$(git -C "$REPO_DIR" rev-parse --abbrev-ref HEAD)"
if [[ "$BRANCH_NAME" == "HEAD" || -z "$BRANCH_NAME" ]]; then
  BRANCH_NAME="standard"
fi
echo "Membuat arsip bersih dari commit $COMMIT_SHORT (branch: $BRANCH_NAME)..."
git -C "$REPO_DIR" archive --format=zip --prefix="$PREFIX" -o "$OUT_FILE" HEAD

# Tanam logs/update_state.json agar hasil ekstrak ZIP langsung tahu versi awalnya
# dan tidak memaksa re-download ~19 MB saat cek update pertama kali.
if command -v python3 >/dev/null 2>&1; then
  PY_BIN="python3"
elif command -v python >/dev/null 2>&1; then
  PY_BIN="python"
else
  PY_BIN=""
fi

if [[ -n "$PY_BIN" ]]; then
  "$PY_BIN" - "$REPO_DIR" "$OUT_FILE" "$PREFIX" "$COMMIT_FULL" "$COMMIT_SHORT" "$BRANCH_NAME" <<'PYEOF'
import json
import subprocess
import sys
import zipfile
from datetime import datetime, timezone

repo_dir, out_file, prefix, commit_full, commit_short, branch_name = sys.argv[1:7]
res = subprocess.run(
    ["git", "-C", repo_dir, "ls-tree", "-r", "--name-only", "HEAD"],
    check=True,
    capture_output=True,
    text=True,
)
managed = sorted(
    line.strip().replace("\\", "/")
    for line in res.stdout.splitlines()
    if line.strip() and line.strip() != "data/auto_start_url.json"
)
state = {
    "installed_commit": commit_full,
    "short_commit": commit_short,
    "branch": branch_name,
    "updated_at": datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds"),
    "source": "zip",
    "managed_files": managed,
}
entry_name = f"{prefix}logs/update_state.json"
with zipfile.ZipFile(out_file, "a", compression=zipfile.ZIP_DEFLATED) as zf:
    zf.writestr(entry_name, json.dumps(state, indent=2, ensure_ascii=False) + "\n")
PYEOF
else
  echo "PERINGATAN: python3 tidak ditemukan; logs/update_state.json tidak ditanam ke ZIP."
fi

SIZE_HUMAN="$(du -h "$OUT_FILE" | cut -f1)"
DISPLAY_OUT="$OUT_FILE"
case "$(uname -s 2>/dev/null || echo "")" in
  MINGW*|MSYS*|CYGWIN*)
    if command -v cygpath >/dev/null 2>&1; then
      DISPLAY_OUT="$(cygpath -w "$OUT_FILE" 2>/dev/null || echo "$OUT_FILE")"
    fi
    ;;
esac

echo ""
echo "Selesai!"
echo "  File   : $DISPLAY_OUT"
echo "  Ukuran : $SIZE_HUMAN"
echo "  Isi    : kode extension, ocr-server + 5 model ONNX offline, data rules, launcher, & update_state.json"
echo "  Skip   : .venv/, .git/, __pycache__/, logs/ (selain update_state.json), dan file PII (.gitignore)"
