#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

PID_FILE=run/alertmonitor.pid
if [ ! -f "$PID_FILE" ]; then
  echo "Calismiyor (pid dosyasi yok)."
  exit 0
fi

PID=$(cat "$PID_FILE")
if ! kill -0 "$PID" 2>/dev/null; then
  echo "Calismiyor (pid $PID yok)."
  rm -f "$PID_FILE"
  exit 0
fi

kill "$PID"
for _ in $(seq 1 20); do
  if ! kill -0 "$PID" 2>/dev/null; then
    rm -f "$PID_FILE"
    echo "Durduruldu."
    exit 0
  fi
  sleep 0.5
done

echo "Zamaninda durmadi, SIGKILL gonderiliyor."
kill -9 "$PID" 2>/dev/null || true
rm -f "$PID_FILE"
