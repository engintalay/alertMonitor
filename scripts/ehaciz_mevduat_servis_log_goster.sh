#!/usr/bin/env bash
# EHaciz Mevduat servis durumu kontrolu.
# webadmin@10.251.63.185 uzerinden gib@10.251.63.42'ye gecip servis durumunu sorar.
# Sifreler .env icindeki EHB_SSH_PASS / EHB_MEVDUAT_PASS degiskenlerinden okunur (git'e girmez).
set -euo pipefail

: "${EHB_SSH_PASS:?EHB_SSH_PASS tanimli degil (.env)}"
: "${EHB_MEVDUAT_PASS:?EHB_MEVDUAT_PASS tanimli degil (.env)}"

# Ic ssh eski surum oldugu icin StrictHostKeyChecking=accept-new desteklenmiyor.
INNER="sshpass -p '$EHB_MEVDUAT_PASS' ssh -o StrictHostKeyChecking=no -o ConnectTimeout=8 gib@10.251.63.42 'tail -20 instances/EHacizMevduatBul/log/gib.EHacizMevduatBul.log '"

SSHPASS="$EHB_SSH_PASS" sshpass -e ssh \
  -o StrictHostKeyChecking=accept-new \
  -o ConnectTimeout=8 \
  webadmin@10.251.63.185 \
  "$INNER"
