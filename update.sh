#!/usr/bin/env bash
set -euo pipefail

unset VIRTUAL_ENV PYTHONHOME PYTHONPATH

REPO_DIR="$(cd "$(dirname "$0")" && pwd)"
OCR_DIR="$REPO_DIR/ocr-server"
UPDATER="$OCR_DIR/updater.py"

if [[ -x "$OCR_DIR/.venv/bin/python" ]]; then
  exec "$OCR_DIR/.venv/bin/python" "$UPDATER" "$@"
elif [[ -f "$OCR_DIR/.venv/Scripts/python.exe" ]]; then
  exec "$OCR_DIR/.venv/Scripts/python.exe" "$UPDATER" "$@"
elif command -v uv >/dev/null 2>&1; then
  exec uv run --directory "$OCR_DIR" --no-sync python "$UPDATER" "$@"
elif command -v python3 >/dev/null 2>&1; then
  exec python3 "$UPDATER" "$@"
elif command -v python >/dev/null 2>&1; then
  exec python "$UPDATER" "$@"
fi

echo "ERROR: Python atau 'uv' belum ditemukan."
echo "Jalankan './start.sh' terlebih dahulu, atau lakukan 'git pull' manual."
exit 1
