#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")" && pwd)"
OCR_DIR="$REPO_DIR/ocr-server"
EXT_DIR="$REPO_DIR/extension"

export PATH="$HOME/.local/bin:$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

echo "============================================================"
echo "  Verdok CPNS Kemenkum 2026 Co-Pilot — Setup & Launcher"
echo "============================================================"
echo ""

# 1. Pastikan uv terpasang (otomatis install jika belum ada)
if ! command -v uv >/dev/null 2>&1; then
  echo "[1/3] 'uv' belum terpasang. Menginstal uv secara otomatis..."
  if command -v curl >/dev/null 2>&1; then
    curl -LsSf https://astral.sh/uv/install.sh | sh
  elif command -v wget >/dev/null 2>&1; then
    wget -qO- https://astral.sh/uv/install.sh | sh
  else
    echo "ERROR: 'curl' maupun 'wget' tidak ditemukan. Install uv manual dari https://docs.astral.sh/uv/"
    exit 1
  fi
  export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
  if ! command -v uv >/dev/null 2>&1; then
    echo "ERROR: uv selesai diinstal tapi belum terbaca di PATH."
    echo "       Tutup dan buka ulang terminal, lalu jalankan ./start.sh lagi."
    exit 1
  fi
  echo "      uv berhasil dipasang ($(uv --version))."
else
  echo "[1/3] uv terdeteksi ($(uv --version))."
fi

# 2. Pastikan model ONNX offline lengkap
MISSING_MODELS=0
for model in \
  PP-OCRv6_det_tiny.onnx \
  PP-OCRv6_rec_tiny.onnx \
  ch_PP-OCRv5_det_mobile.onnx \
  latin_PP-OCRv5_rec_mobile.onnx \
  ch_ppocr_mobile_v2.0_cls_mobile.onnx; do
  if [[ ! -f "$OCR_DIR/models/$model" ]]; then
    echo "WARNING: Model offline tidak ditemukan: ocr-server/models/$model"
    MISSING_MODELS=1
  fi
done
if [[ "$MISSING_MODELS" -eq 1 ]]; then
  echo "         Pastikan repository di-clone secara utuh (git pull / git status)."
fi

# 3. Sinkronkan Python & dependency secara terisolasi lewat uv
echo "[2/3] Menyiapkan environment Python & dependency (pertama kali butuh internet ~1-2 menit)..."
VENV_DIR="$OCR_DIR/.venv"
if [[ -d "$VENV_DIR" ]]; then
  VENV_BROKEN=0
  if [[ ! -x "$VENV_DIR/bin/python" ]] || ! "$VENV_DIR/bin/python" -c "import sys" >/dev/null 2>&1; then
    VENV_BROKEN=1
  elif [[ -f "$VENV_DIR/bin/uvicorn" ]] && ! "$VENV_DIR/bin/uvicorn" --version >/dev/null 2>&1; then
    VENV_BROKEN=1
  fi
  if [[ "$VENV_BROKEN" -eq 1 ]]; then
    echo "      Environment lama/pindah folder terdeteksi. Membangun ulang .venv..."
    rm -rf "$VENV_DIR"
  fi
fi
(cd "$OCR_DIR" && uv sync --frozen)
echo "      Environment siap."
echo ""
echo "------------------------------------------------------------"
echo "  Chrome Extension (cukup dipasang 1x di Chrome/Edge/Brave):"
echo "    1. Buka chrome://extensions/"
echo "    2. Aktifkan 'Developer mode' (pojok kanan atas)"
echo "    3. Klik 'Load unpacked' -> pilih folder:"
echo "       $EXT_DIR"
echo "------------------------------------------------------------"
echo ""

if [[ "${1:-}" == "--install-only" ]]; then
  echo "Instalasi selesai. Jalankan './start.sh' kapan saja untuk menyalakan OCR server."
  exit 0
fi

echo "[3/3] Menyalakan Local OCR Server (tekan Ctrl+C untuk berhenti)..."
exec "$OCR_DIR/start.sh" "$@"
