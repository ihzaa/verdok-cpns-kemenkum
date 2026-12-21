#!/usr/bin/env bash
# Double-click file ini di Finder (macOS) untuk mengecek & mengupdate Verdok CPNS Kemenkum 2026.
set -u

REPO_DIR="$(cd "$(dirname "$0")" && pwd)"
bash "$REPO_DIR/update.sh" ${1+"$@"}
STATUS=$?

echo ""
if [[ "$STATUS" -ne 0 ]]; then
  echo "Proses update berhenti dengan kode error $STATUS."
fi
read -r -p "Tekan Enter untuk menutup jendela ini..."
exit "$STATUS"
