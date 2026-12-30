#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT_DIR"

mkdir -p dist
rm -f dist/zotero-paper-translator.xpi

zip -r -q dist/zotero-paper-translator.xpi \
  manifest.json \
  bootstrap.js \
  icons \
  locale \
  src \
  -x "*/__pycache__/*" "*.pyc"

echo "Built: $ROOT_DIR/dist/zotero-paper-translator.xpi"
unzip -l dist/zotero-paper-translator.xpi
