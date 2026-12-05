#!/bin/sh
# Packs the extension into dist/ for installing from file.
# The same zip loads in Chrome/Edge (unzip, Load unpacked) and Firefox (Install Add-on From File).
set -e
cd "$(dirname "$0")"
VERSION=$(python3 -c "import json;print(json.load(open('manifest.json'))['version'])")
mkdir -p dist
OUT="dist/auto-refresh-$VERSION.xpi"
rm -f "$OUT"
zip -qr -X "$OUT" manifest.json src icons
echo "$OUT"
