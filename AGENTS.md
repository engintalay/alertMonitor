# alertMonitor - Proje Kuralları

- Kod değişince `npm run build` + `systemctl --user restart alertmonitor` kendin
  çalıştır, kullanıcıya yaptırma. (Servis systemd user servisi olarak çalışıyor;
  `scripts/run.sh` ile manuel başlatma.)
- Kural değişiklikleri `config/rules.yaml` üzerinden; exec aksiyonlarında çıktının
  thread'e dönmesi varsayılandır (`reply_output`).
