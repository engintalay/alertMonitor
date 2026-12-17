#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

PID_FILE=run/alertmonitor.pid
mkdir -p logs run data

if [ -f "$PID_FILE" ] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then
  echo "Zaten calisiyor (pid $(cat "$PID_FILE"))."
  exit 0
fi

if [ ! -f dist/index.js ]; then
  echo "dist/index.js yok; once scripts/install.sh calistirin."
  exit 1
fi

nohup node dist/index.js >> logs/alertmonitor.log 2>&1 &
echo $! > "$PID_FILE"
echo "Baslatildi (pid $(cat "$PID_FILE")). Log: logs/alertmonitor.log"
