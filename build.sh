#!/bin/sh
# Packs the extension into auto-refresh-<version>.xpi in this folder, for
# Firefox's "Install Add-on From File". Chrome/Brave/Edge load the folder
# itself with "Load unpacked" and don't need this file.
set -e
cd "$(dirname "$0")"
VERSION=$(python3 -c "import json;print(json.load(open('manifest.json'))['version'])")
OUT="auto-refresh-$VERSION.xpi"
rm -f "$OUT" # zip would otherwise add to an existing archive
zip -qr -X "$OUT" manifest.json src icons
echo "$OUT"
