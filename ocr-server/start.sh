#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

export PATH="$HOME/.local/bin:$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

# Stop any stale server running on port 8765 (Linux & macOS)
STOPPED=0
if command -v lsof >/dev/null 2>&1; then
  STALE_PIDS="$(lsof -ti tcp:8765 -sTCP:LISTEN 2>/dev/null || true)"
  if [[ -n "$STALE_PIDS" ]]; then
    kill $STALE_PIDS 2>/dev/null || true
    STOPPED=1
  fi
elif command -v fuser >/dev/null 2>&1; then
  if fuser -k 8765/tcp >/dev/null 2>&1; then
    STOPPED=1
  fi
fi
if [[ "$STOPPED" -eq 1 ]]; then
  sleep 0.4
fi

RELOAD_FLAG=""
if [[ "${1:-}" == "--reload" || "${1:-}" == "--dev" ]]; then
  RELOAD_FLAG="--reload"
  echo "Menjalankan Local OCR & Excel Server (http://127.0.0.1:8765, mode dev --reload)..."
else
  echo "Menjalankan Local OCR & Excel Server (http://127.0.0.1:8765, mode cepat OpenVINO/ONNX)..."
fi

exec uv run uvicorn main:app --host 127.0.0.1 --port 8765 --log-level warning ${RELOAD_FLAG}
