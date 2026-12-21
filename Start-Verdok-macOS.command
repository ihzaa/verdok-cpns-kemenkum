#!/usr/bin/env bash
# Double-click file ini di Finder (macOS) untuk install & menjalankan Verdok OCR Server.
set -u

REPO_DIR="$(cd "$(dirname "$0")" && pwd)"
bash "$REPO_DIR/start.sh" ${1+"$@"}
STATUS=$?

if [[ "$STATUS" -ne 0 ]]; then
  echo ""
  echo "Proses berhenti dengan kode error $STATUS."
  read -r -p "Tekan Enter untuk menutup jendela ini..."
fi
exit "$STATUS"
