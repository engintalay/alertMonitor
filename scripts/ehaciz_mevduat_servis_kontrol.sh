#!/usr/bin/env bash
# EHaciz banka bekleyen kayit sayisi sorgusu.
# Sifre .env icindeki EHB_MEVDUAT_PASS degiskeninden okunur (git'e girmez).
set -euo pipefail

: "${EHB_MEVDUAT_PASS:?EHB_MEVDUAT_PASS tanimli degil (.env)}"

SSHPASS="$EHB_MEVDUAT_PASS" sshpass -e ssh \
  -o StrictHostKeyChecking=accept-new \
  -o ConnectTimeout=8 \
  webadmin@10.251.63.185 \
  "ssh gib@10.251.63.42 'cd instances/EHacizMevduatBul/ && ~/bin/cs_service.sh status'"


