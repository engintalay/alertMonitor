#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

npm install
npm run build

mkdir -p data logs run
if [ ! -f .env ]; then
  cp .env.example .env
  echo ".env olusturuldu; MM_URL ve AUTH_MODE ayarlarini kontrol edin."
fi

echo "Kurulum tamam."
