#!/usr/bin/env bash
set -euo pipefail

unset VIRTUAL_ENV PYTHONHOME PYTHONPATH

REPO_DIR="$(cd "$(dirname "$0")" && pwd)"
OCR_DIR="$REPO_DIR/ocr-server"
UPDATER="$OCR_DIR/updater.py"

UNAME_S="$(uname -s 2>/dev/null || echo "")"
IS_WINDOWS=0
case "$UNAME_S" in
  MINGW*|MSYS*|CYGWIN*) IS_WINDOWS=1 ;;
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
