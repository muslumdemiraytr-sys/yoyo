#!/bin/bash
# YOYO sunucusunu başlatır (Mac: çift tıklayın)
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js bulunamadı. https://nodejs.org adresinden LTS sürümünü kurun."
  read -n 1 -s -r -p "Kapatmak için bir tuşa basın..."
  exit 1
fi
caffeinate -i node server.js
