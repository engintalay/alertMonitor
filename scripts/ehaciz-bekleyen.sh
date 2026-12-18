#!/usr/bin/env bash
# EHaciz banka bekleyen kayit sayisi sorgusu.
# Sifre .env icindeki EHB_SSH_PASS degiskeninden okunur (git'e girmez).
set -euo pipefail

: "${EHB_SSH_PASS:?EHB_SSH_PASS tanimli degil (.env)}"

SSHPASS="$EHB_SSH_PASS" sshpass -e ssh \
  -o StrictHostKeyChecking=accept-new \
  -o ConnectTimeout=8 \
  webadmin@10.251.63.185 \
  "cd /home/webadmin/sorgulama && php sql_run.php /home/webadmin/sorgulama/ozel/ehaciz_mevduat.sql"
