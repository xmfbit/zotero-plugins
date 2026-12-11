#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT_DIR"

mkdir -p dist
rm -f dist/zotero-alphaxiv-summary.xpi

zip -r -q dist/zotero-alphaxiv-summary.xpi \
  manifest.json \
  bootstrap.js \
  icons \
  locale \
  src

echo "Built: $ROOT_DIR/dist/zotero-alphaxiv-summary.xpi"
unzip -l dist/zotero-alphaxiv-summary.xpi
