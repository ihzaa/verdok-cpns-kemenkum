#!/usr/bin/env bash
set -euo pipefail

# Never let unrelated Python/venv env vars interfere with ocr-server/.venv
unset VIRTUAL_ENV PYTHONHOME PYTHONPATH

REPO_DIR="$(cd "$(dirname "$0")" && pwd)"
OCR_DIR="$REPO_DIR/ocr-server"
EXT_DIR="$REPO_DIR/extension"

UNAME_S="$(uname -s 2>/dev/null || echo "")"
IS_WINDOWS=0
IS_MAC=0
case "$UNAME_S" in
  MINGW*|MSYS*|CYGWIN*) IS_WINDOWS=1 ;;
  Darwin*) IS_MAC=1 ;;
esac

prepend_path_if_dir() {
  local dir="$1"
  if [[ -n "$dir" && -d "$dir" ]]; then
    case ":$PATH:" in
      *":$dir:"*) ;;
      *) PATH="$dir:$PATH" ;;
    esac
  fi
}

setup_paths() {
  prepend_path_if_dir "/usr/local/bin"
  prepend_path_if_dir "/opt/homebrew/bin"
  prepend_path_if_dir "$HOME/.cargo/bin"
  prepend_path_if_dir "$HOME/.local/bin"
  if [[ "$IS_WINDOWS" -eq 1 ]]; then
    local win_path
    if [[ -n "${USERPROFILE:-}" ]]; then
      if command -v cygpath >/dev/null 2>&1; then
        win_path="$(cygpath -u "$USERPROFILE" 2>/dev/null || true)"
      else
        win_path="$USERPROFILE"
      fi
      prepend_path_if_dir "$win_path/.cargo/bin"
      prepend_path_if_dir "$win_path/.local/bin"
    fi
    if [[ -n "${LOCALAPPDATA:-}" ]]; then
      if command -v cygpath >/dev/null 2>&1; then
        win_path="$(cygpath -u "$LOCALAPPDATA" 2>/dev/null || true)"
      else
        win_path="$LOCALAPPDATA"
      fi
      prepend_path_if_dir "$win_path/uv/bin"
    fi
  fi
  export PATH
}

setup_paths

echo "============================================================"
echo "  Verdok CPNS Kemenkum 2026 Co-Pilot - Setup & Launcher"
echo "============================================================"
echo ""

# 1. Pastikan uv terpasang (otomatis install sesuai OS jika belum ada)
if ! command -v uv >/dev/null 2>&1; then
  echo "[1/3] 'uv' belum terpasang. Menginstal uv secara otomatis..."
  if [[ "$IS_WINDOWS" -eq 1 ]]; then
    if command -v powershell.exe >/dev/null 2>&1; then
      MSYS_NO_PATHCONV=1 powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "irm https://astral.sh/uv/install.ps1 | iex"
    elif command -v powershell >/dev/null 2>&1; then
      MSYS_NO_PATHCONV=1 powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://astral.sh/uv/install.ps1 | iex"
    else
      echo "ERROR: PowerShell tidak ditemukan untuk menginstal 'uv'."
      echo "       Install uv manual dari https://docs.astral.sh/uv/ atau jalankan start.bat."
      exit 1
    fi
  elif command -v curl >/dev/null 2>&1; then
    curl -LsSf https://astral.sh/uv/install.sh | sh
  elif command -v wget >/dev/null 2>&1; then
    wget -qO- https://astral.sh/uv/install.sh | sh
  else
    echo "ERROR: 'curl' maupun 'wget' tidak ditemukan. Install uv manual dari https://docs.astral.sh/uv/"
    exit 1
  fi
  setup_paths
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
  if [[ "$IS_WINDOWS" -eq 1 ]]; then
    if [[ ! -f "$VENV_DIR/Scripts/python.exe" ]] || ! "$VENV_DIR/Scripts/python.exe" -c "import sys" >/dev/null 2>&1; then
      VENV_BROKEN=1
    elif [[ -f "$VENV_DIR/Scripts/uvicorn.exe" ]] && ! "$VENV_DIR/Scripts/uvicorn.exe" --version >/dev/null 2>&1; then
      VENV_BROKEN=1
    fi
  else
    if [[ ! -x "$VENV_DIR/bin/python" ]] || ! "$VENV_DIR/bin/python" -c "import sys" >/dev/null 2>&1; then
      VENV_BROKEN=1
    elif [[ -f "$VENV_DIR/bin/uvicorn" ]] && ! "$VENV_DIR/bin/uvicorn" --version >/dev/null 2>&1; then
      VENV_BROKEN=1
    fi
  fi
  if [[ "$VENV_BROKEN" -eq 1 ]]; then
    echo "      Environment lama/pindah folder/beda OS terdeteksi. Membangun ulang .venv..."
    rm -rf "$VENV_DIR"
  fi
fi
(cd "$OCR_DIR" && uv sync --frozen)
echo "      Environment siap."
echo ""

DISPLAY_EXT_DIR="$EXT_DIR"
if [[ "$IS_WINDOWS" -eq 1 ]] && command -v cygpath >/dev/null 2>&1; then
  DISPLAY_EXT_DIR="$(cygpath -w "$EXT_DIR" 2>/dev/null || echo "$EXT_DIR")"
fi

echo "------------------------------------------------------------"
echo "  Chrome Extension (cukup dipasang 1x di Chrome/Edge/Brave):"
echo "    1. Buka chrome://extensions/"
echo "    2. Aktifkan 'Developer mode' (pojok kanan atas)"
echo "    3. Klik 'Load unpacked' -> pilih folder:"
echo "       $DISPLAY_EXT_DIR"
echo "------------------------------------------------------------"
echo ""

if [[ "${1:-}" == "--install-only" ]]; then
  echo "Instalasi selesai. Jalankan './start.sh' kapan saja untuk menyalakan OCR server."
  exit 0
fi

echo "[3/3] Menyalakan Local OCR Server (tekan Ctrl+C untuk berhenti)..."
if [[ "$IS_MAC" -eq 1 ]]; then
  echo "      (Tips macOS: lain kali bisa langsung double-click Start-Verdok-macOS.command)"
fi
exec bash "$OCR_DIR/start.sh" ${1+"$@"}
