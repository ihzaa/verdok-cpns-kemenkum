#!/usr/bin/env bash
set -euo pipefail

# Build clean .zip distribution of Verdok CPNS Kemenkum 2026 Co-Pilot
# Excludes .venv/, .git/, __pycache__/, logs/, and PII data files automatically
# by archiving directly from Git HEAD (line endings enforced via .gitattributes).
#
# Usage:
#   ./scripts/build_zip.sh [output_zip_path]
# Default output: ~/verdok-cpns-kemenkum-standard.zip

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_FILE="${1:-$HOME/verdok-cpns-kemenkum-standard.zip}"
PREFIX="verdok-cpns-kemenkum-standard/"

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

COMMIT_SHORT="$(git -C "$REPO_DIR" rev-parse --short HEAD)"
echo "Membuat arsip bersih dari commit $COMMIT_SHORT..."
git -C "$REPO_DIR" archive --format=zip --prefix="$PREFIX" -o "$OUT_FILE" HEAD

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
echo "  Isi    : kode extension, ocr-server + 5 model ONNX offline, data rules, & launcher"
echo "  Skip   : .venv/, .git/, __pycache__/, logs/, dan file PII (.gitignore)"
