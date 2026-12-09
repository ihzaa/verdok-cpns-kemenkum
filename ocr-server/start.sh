#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

# Stop any stale server running on port 8765
fuser -k 8765/tcp 2>/dev/null || true
sleep 0.4

RELOAD_FLAG=""
if [[ "${1:-}" == "--reload" || "${1:-}" == "--dev" ]]; then
  RELOAD_FLAG="--reload"
  echo "Menjalankan Local OCR & Excel Server (http://127.0.0.1:8765, mode dev --reload)..."
else
  echo "Menjalankan Local OCR & Excel Server (http://127.0.0.1:8765, mode cepat OpenVINO)..."
fi

exec uv run uvicorn main:app --host 127.0.0.1 --port 8765 --log-level warning ${RELOAD_FLAG}
