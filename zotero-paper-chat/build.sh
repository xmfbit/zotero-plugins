#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT_DIR"

mkdir -p dist
rm -f dist/zotero-paper-chat.xpi

zip -r -q dist/zotero-paper-chat.xpi \
  manifest.json \
  bootstrap.js \
  icons \
  locale \
  src \
  vendor

echo "Built: $ROOT_DIR/dist/zotero-paper-chat.xpi"
unzip -l dist/zotero-paper-chat.xpi
