#!/usr/bin/env bash
set -euo pipefail

# Never let unrelated Python/venv env vars interfere with ocr-server/.venv
unset VIRTUAL_ENV PYTHONHOME PYTHONPATH

cd "$(dirname "$0")"

UNAME_S="$(uname -s 2>/dev/null || echo "")"
UNAME_M="$(uname -m 2>/dev/null || echo "")"
IS_WINDOWS=0
IS_INTEL_MAC=0
case "$UNAME_S" in
  MINGW*|MSYS*|CYGWIN*) IS_WINDOWS=1 ;;
  Darwin*)
    if [[ "$UNAME_M" == "x86_64" ]]; then
      IS_INTEL_MAC=1
    fi
    ;;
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

prepend_path_if_dir "/usr/local/bin"
prepend_path_if_dir "/opt/homebrew/bin"
prepend_path_if_dir "$HOME/.cargo/bin"
prepend_path_if_dir "$HOME/.local/bin"
if [[ "$IS_WINDOWS" -eq 1 ]]; then
  if [[ -n "${USERPROFILE:-}" ]]; then
    if command -v cygpath >/dev/null 2>&1; then
      WIN_HOME="$(cygpath -u "$USERPROFILE" 2>/dev/null || true)"
    else
      WIN_HOME="$USERPROFILE"
    fi
    prepend_path_if_dir "$WIN_HOME/.cargo/bin"
    prepend_path_if_dir "$WIN_HOME/.local/bin"
  fi
  if [[ -n "${LOCALAPPDATA:-}" ]]; then
    if command -v cygpath >/dev/null 2>&1; then
      WIN_LOCAL="$(cygpath -u "$LOCALAPPDATA" 2>/dev/null || true)"
    else
      WIN_LOCAL="$LOCALAPPDATA"
    fi
    prepend_path_if_dir "$WIN_LOCAL/uv/bin"
  fi
fi
export PATH

if ! command -v uv >/dev/null 2>&1; then
  echo "ERROR: 'uv' belum terpasang. Jalankan '../start.sh' terlebih dahulu."
  exit 1
fi

stop_stale_port_8765() {
  if [[ "$IS_WINDOWS" -eq 1 ]]; then
    if command -v netstat >/dev/null 2>&1 && command -v taskkill >/dev/null 2>&1; then
      local pids pid
      pids="$(netstat -ano 2>/dev/null | grep -E ':8765[[:space:]].*LISTENING' | awk '{print $NF}' | tr -d '\r' | sort -u || true)"
      for pid in $pids; do
        if [[ -n "$pid" && "$pid" != "0" && "$pid" =~ ^[0-9]+$ ]]; then
          MSYS_NO_PATHCONV=1 taskkill /F /PID "$pid" >/dev/null 2>&1 || true
        fi
      done
    fi
    return 0
  fi

  local stale_pids=""
  if command -v lsof >/dev/null 2>&1; then
    stale_pids="$(lsof -ti tcp:8765 -sTCP:LISTEN 2>/dev/null || true)"
    if [[ -n "$stale_pids" ]]; then
      kill $stale_pids 2>/dev/null || true
      local tries=0
      while [[ "$tries" -lt 10 ]]; do
        sleep 0.2
        stale_pids="$(lsof -ti tcp:8765 -sTCP:LISTEN 2>/dev/null || true)"
        if [[ -z "$stale_pids" ]]; then
          break
        fi
        tries=$((tries + 1))
      done
      if [[ -n "$stale_pids" ]]; then
        kill -9 $stale_pids 2>/dev/null || true
        sleep 0.2
      fi
    fi
  elif command -v fuser >/dev/null 2>&1; then
    if fuser -k 8765/tcp >/dev/null 2>&1; then
      sleep 0.4
    fi
  fi
}

# Stop any stale server running on port 8765 (Linux, macOS, Windows Git Bash)
stop_stale_port_8765

# Rebuild .venv automatically if folder was moved/copied, OS changed, or interpreter is broken
if [[ -d ".venv" ]]; then
  VENV_BROKEN=0
  if [[ "$IS_WINDOWS" -eq 1 ]]; then
    if [[ ! -f ".venv/Scripts/python.exe" ]] || ! ".venv/Scripts/python.exe" -c "import sys" >/dev/null 2>&1; then
      VENV_BROKEN=1
    elif [[ -f ".venv/Scripts/uvicorn.exe" ]] && ! ".venv/Scripts/uvicorn.exe" --version >/dev/null 2>&1; then
      VENV_BROKEN=1
    fi
  else
    if [[ ! -x ".venv/bin/python" ]] || ! ".venv/bin/python" -c "import sys" >/dev/null 2>&1; then
      VENV_BROKEN=1
    elif [[ -f ".venv/bin/uvicorn" ]] && ! ".venv/bin/uvicorn" --version >/dev/null 2>&1; then
      VENV_BROKEN=1
    fi
  fi
  if [[ "$VENV_BROKEN" -eq 1 ]]; then
    echo "Environment lama/pindah folder/beda OS terdeteksi. Membangun ulang .venv..."
    rm -rf ".venv"
    uv sync --frozen
  fi
fi

ENGINE_LABEL="mode cepat OpenVINO/ONNX"
if [[ "$IS_INTEL_MAC" -eq 1 ]]; then
  ENGINE_LABEL="mode ONNX Runtime"
fi

if [[ "${1:-}" == "--reload" || "${1:-}" == "--dev" ]]; then
  echo "Menjalankan Local OCR & Excel Server (http://127.0.0.1:8765, mode dev --reload)..."
  exec uv run --frozen python -m uvicorn main:app --host 127.0.0.1 --port 8765 --log-level warning --reload
else
  echo "Menjalankan Local OCR & Excel Server (http://127.0.0.1:8765, $ENGINE_LABEL)..."
  exec uv run --frozen python -m uvicorn main:app --host 127.0.0.1 --port 8765 --log-level warning
fi
