#!/usr/bin/env bash
# AlertMonitor exec aksiyonu ornegi.
#
# Kuraldan gelen ortam degiskenleri:
#   AM_RULE       kural adi
#   AM_POST_ID    mesaj id
#   AM_CHANNEL_ID kanal id
#   AM_USERNAME   gonderen kullanici
#   AM_MESSAGE    mesaj metni
#   AM_MATCH      eslesen keyword/regex listesi (virgulle)
#
# Cikis kodu 0 degilse servis logunda hata olarak gorunur.
set -euo pipefail

LOG_FILE="${AM_LOG_FILE:-logs/actions.log}"
mkdir -p "$(dirname "$LOG_FILE")"

printf '%s\t%s\t%s\t%s\t%s\n' \
  "$(date -Is)" \
  "${AM_RULE:-?}" \
  "${AM_USERNAME:-?}" \
  "${AM_MATCH:-}" \
  "${AM_MESSAGE:-}" >>"$LOG_FILE"

# Masaustu bildirimi (varsa, hata olsa bile devam et)
if command -v notify-send >/dev/null 2>&1; then
  notify-send -a AlertMonitor "Kural: ${AM_RULE:-?}" "${AM_MESSAGE:-}" || true
fi

echo "islem tamam: ${AM_POST_ID:-?}"
