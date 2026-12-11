#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT_DIR"

mkdir -p dist
rm -f dist/zotero-arxiv-updater.xpi

zip -r -q dist/zotero-arxiv-updater.xpi \
  manifest.json \
  bootstrap.js \
  icons \
  locale \
  src

echo "Built: $ROOT_DIR/dist/zotero-arxiv-updater.xpi"
unzip -l dist/zotero-arxiv-updater.xpi
