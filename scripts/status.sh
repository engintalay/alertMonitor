#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

PID_FILE=run/alertmonitor.pid
if [ -f "$PID_FILE" ] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then
  echo "Calisiyor (pid $(cat "$PID_FILE"))."
else
  echo "Calismiyor."
fi

if [ -f logs/alertmonitor.log ]; then
  echo "--- son loglar ---"
  tail -n 20 logs/alertmonitor.log
fi
