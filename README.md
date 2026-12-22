# AlertMonitor

Mattermost'ta **kullanıcı hesabıyla** mesaj dinleyip kurala göre aksiyon alan servis.
Webhook veya bot hesabı gerektirmez; REST API + WebSocket kullanır.

## Gereksinimler

- Node.js >= 22 (bu projede v25 ile test edildi)
- Mattermost kullanıcı hesabı
- `browser` modu için Chrome açık ve oturum açmış olmalı

## Kurulum

```bash
./scripts/install.sh
# .env dosyasını düzenle
./scripts/run.sh
./scripts/status.sh
./scripts/stop.sh
```

## Token kaynakları

### `AUTH_MODE=browser` (varsayılan)

Chrome'un cookie veritabanından `MMAUTHTOKEN` okunur:

- `CHROME_PROFILE_DIR` → `Cookies` dosyasını içeren dizin
- Linux'ta `v10` AES-128-CBC, anahtar `PBKDF2("peanuts", "saltysalt")`
- Chrome >= 130 plaintext başına `SHA256(host)` ekler; kod otomatik ayıklar
- Token süresi dolunca veya 401 alınınca cookie yeniden okunur

Chrome kapalıysa son okunan token ~30 gün geçerlidir. Chrome farklı bir keyring
kullanıyorsa çözme başarısız olur; o zaman `login` moduna geçin.

### `AUTH_MODE=login`

LDAP kullanıcı adı/şifre ile `POST /api/v4/users/login` çağrılır:

```env
AUTH_MODE=login
MM_PASSWORD_FILE=/home/engin/projects/alertMonitor/.secrets/mm-password
```

Şifre dosyası formatı (`.secrets/mm-password`, chmod 600, gitignore'lu):

```
etalay
<şifreniz>
```

1. satır kullanıcı adı, 2. satır şifre; `#` ile başlayan satırlar yorumdur.
Örnek: `.secrets/mm-password.example`. Kullanıcı adı/şifre ayrıca
`MM_LOGIN_ID` / `MM_PASSWORD` ile de verilebilir (dosya varsa dosya kazanır).

- Şifreyi `.env` yerine `MM_PASSWORD_FILE` (chmod 600) veya keyring'de tutun.
- MFA aktifse login modu TOTP olmadan çalışmaz; `browser` modunu kullanın.
- Yanlış şifreyle tekrar denemek AD hesabını kilitleyebilir; servis ısrar etmez.

### `MM_TOKEN`

Test için doğrudan token verilebilir; diğer modları ezer.

## Kurallar (`config/rules.yaml`)

```yaml
rules:
  - name: kendine-dm-alarm
    match:
      channels: ["self"]          # self | @kullanici | takim/kanal | channel_id
      keywords: ["ALARM", "HATA"]
      regex: "(?i)kritik|failed"
      from_users: []              # boş = herkes
      mention_me: false
      ignore_own: false           # self-DM'de mesajı siz atarsınız
      case_sensitive: false
    action:
      type: reply                 # reply | post | react | http | exec
      target: same                # same | @kullanici | takim/kanal | channel_id
      message: "Alarm: {{match}} | {{message}}"
```

- `keywords` veya `regex` boşsa kural kanaldaki her mesaja uyar; doluysa OR ile eşleşir.
- Şablonlar: `{{message}}`, `{{username}}`, `{{channel}}`, `{{post_id}}`, `{{rule}}`, `{{match}}`.
- Dosya değişince kurallar yeniden yüklenir (hot-reload).
- Uygulamanın gönderdiği mesajlar `props.alertmonitor.generated=true` taşır ve
  döngüyü önlemek için filtrelenir.

## Yardım komutu

Hesap sahibi (`etalay`) herhangi bir kanalda tek başına şunlardan birini yazınca
tanımlı tüm kurallar ve tetikleyicileri thread cevabı olarak listelenir:

```
help  !help  ?  yardim  yardım  komutlar  komut
```

Liste `config/rules.yaml`'dan canlı üretilir; kural eklenince/silinince otomatik güncellenir.
Yardım cevabı da `alertmonitor.generated` işaretini taşır, döngüye girmez.

## Temizlik komutu

Hesap sahibi kanala `temizle` yazınca o kanaldaki komut istekleri ve uygulama
cevapları topluca silinir (son 1000 mesaj taranır):

```
temizle          # komut + cevap
temizle komut    # sadece komut istekleri
temizle cevap    # sadece uygulama cevapları (generated mesajlar)
```

- Komut isteği: yalnızca uygulamanın dinlediği komutlar — yerleşik komutlar
  (`help`/`menu`/`temizle`), menü/onay thread'lerine yazılan seçimler ve
  gerçekten bir kuralı tetikleyen mesajlar (örn. `ehb_bekleyen`). Rastgele
  mesajlar silinmez.
- Cevap: yalnızca o komutlara verilen cevaplar — thread cevapları ile
  store'da eşleşmesi kayıtlı menü/onay mesajları ve onların cevapları.
  Eşleşmesi olmayan eski mesajlara dokunulmaz.
- Silme cevaplardan başlar, kök mesajlar sonra silinir; bitince özet mesajı kalır:
  `Temizlik tamam: X komut, Y cevap silindi.`
- Sadece hesap sahibinin mesajları silinir; başkalarının mesajlarına dokunulmaz.

## Menü (tıklayarak seçim)

Hesap sahibi bir kanala `menu` yazınca açık kurallar numaralı olarak listelenir ve
mesaja 1️⃣…9️⃣ reaksiyonları eklenir. Emojiye tıklamak (reaksiyonu eklemek/kaldırmak)
veya menü thread'ine `1`…`9` yazmak seçilen kuralı çalıştırır.

```
menu          # tüm açık kurallar
menu ehb      # isminde "ehb" geçenler
```

- Sadece hesap sahibinin seçimi kabul edilir; başkalarının reaksiyonu yok sayılır.
- En fazla 9 seçenek; kapalı kurallar görünmez.
- Menü 1 saat geçerli; aynı seçenek tekrar çalıştırılmaz.
- Başarıda ✅, hatada ❌ reaksiyonu eklenir; hata mesajı thread'e yazılır.
- Exec çıktısı yine thread cevabı olarak gönderilir.

### Onay gerektiren kurallar

Kurala `confirm: true` eklenirse (menüden veya doğrudan keyword ile tetiklense de)
aksiyon hemen çalışmaz; şu mesaj gönderilir:

```
⚠️ Onay gerekli
EHaciz Mevduat Servis Başlat çalıştırılacak.
✅ Onayla · ❌ İptal
```

✅ reaksiyonu (veya thread'e `evet`) aksiyonu çalıştırır, ❌ (veya `hayır`) iptal eder.
Onay mesajı 30 dakika geçerlidir; aynı onay tekrar kullanılamaz.
Menüde onay gerektiren kurallar ⚠️ işaretiyle gösterilir.

Webhook/bot veya dışarıdan erişilebilir callback adresi gerekmez; Mattermost
`reaction_added` / `reaction_removed` olayları WebSocket üzerinden dinlenir.

## Kural yönetimi (web arayüzü)

Servis çalışırken tarayıcıdan:

```
http://127.0.0.1:8787
```

- Kural listesi: aç/kapa anahtarı, silme, kanal/keyword/aksiyon özeti
- **Yeni Kural** sihirbazı (4 adım): temel bilgiler → eşleşme → aksiyon → YAML önizleme + kaydet
- Her kuralda **Düzenle** butonu aynı sihirbazı dolu formla açar; **Güncelle** ile yerinde kaydeder (kuralın YAML yorumları korunur)
- `rules.yaml` editörü: **Doğrula** (dosyaya yazmadan kontrol), **Kaydet** (yazar + anında devreye alır), **Geri Al**
- Üst bar: WebSocket durumu, kural/aksiyon/hata sayacı, son olay zamanı
- Yorumlar korunur (aç/kapa ve silme işlemleri YAML belgesi üzerinde yapılır)
- `Ctrl+S` kaydeder

Sadece `127.0.0.1` dinlenir; `Host` başlığı kontrol edilir (DNS rebinding koruması).
Ayarlar: `WEB_ENABLED`, `WEB_HOST`, `WEB_PORT`.

## exec aksiyonu (uygulama/komut çalıştırma)

`config/rules.yaml` içinde hazır örnek var (`exec-ornek`, varsayılan kapalı):

```yaml
  - name: exec-ornek
    enabled: false
    match:
      channels: ["self"]
      keywords: ["EXECTEST"]
      ignore_own: false
    action:
      type: exec
      exec:
        command: "scripts/example-action.sh"
        args: []
        timeout_ms: 10000
```

Kullanmak için:

1. `.env` içinde `ALLOW_EXEC=true` yap (varsayılan `false`; kapalıyken exec kuralı hata verir)
2. Arayüzden kuralı aç veya `enabled: true` yap
3. Test: kendine DM'den `EXECTEST deneme` yaz

Örnek script (`scripts/example-action.sh`) mesajı `logs/actions.log`'a yazar ve
`notify-send` varsa masaüstü bildirimi gönderir.

Kuraldan script'e geçen ortam değişkenleri:

| Değişken | İçerik |
|---|---|
| `AM_RULE` | kural adı |
| `AM_POST_ID` | mesaj id |
| `AM_CHANNEL_ID` | kanal id |
| `AM_USERNAME` | gönderen kullanıcı |
| `AM_MESSAGE` | mesaj metni |
| `AM_MATCH` | eşleşen keyword/regex listesi |

`args` içinde şablon kullanılabilir: `args: ["{{username}}", "{{message}}"]`.
Komut proje dizininde çalışır; çıkış kodu ve stdout/stderr loglanır (ilk 500 karakter).

Komut çıktısı varsayılan olarak mesajın thread'ine cevap olarak gönderilir
(`reply_output: true`). Kapatmak için `reply_output: false` yaz. Çıkış boşsa
`(komut cikti vermedi)`, hata varsa `Komut basarisiz (code N)` satırı eklenir;
4000 karakterle sınırlandırılır.

Cevap metnini özelleştirmek için `action.message` içinde `{{output}}` kullan:

```yaml
    action:
      type: exec
      message: "Servis durumu:\n{{output}}"
      exec:
        command: scripts/ehaciz_mevduat_servis_kontrol.sh
        reply_output: true
```

`{{message}}`, `{{username}}`, `{{channel}}`, `{{post_id}}` da kullanılabilir.
Cevap `alertmonitor.generated` işaretini taşır, döngüye girmez.

## Test

```bash
npm run check     # token + /users/me + self-DM kanalı
npm run listen -- 60   # 60 sn boyunca WebSocket olaylarını yazdır
DRY_RUN=true ./scripts/run.sh
```

## systemd (kullanıcı servisi)

```bash
mkdir -p ~/.config/systemd/user
cp systemd/alertmonitor.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now alertmonitor
journalctl --user -u alertmonitor -f
```

Bilgisayar açılışında (login olmadan) başlaması için linger gerekir:

```bash
loginctl enable-linger "$USER"
loginctl show-user "$USER" -p Linger   # Linger=yes olmali
```

Notlar:

- Servis `dist/index.js`'i çalıştırır; kod değişince `npm run build` + `systemctl --user restart alertmonitor` gerekir.
- Servis çalışırken `scripts/run.sh` kullanmayın (çift örnek, port çakışması olur).
- Durdurma/başlatma: `systemctl --user stop|start|restart alertmonitor`

## Güvenlik notları

- Token/şifre repoya girmez; `.env` ve `data/` `.gitignore`'da.
- Loglar JSON'dur; token/şifre loglanmaz.
- `exec` aksiyonu varsayılan kapalıdır (`ALLOW_EXEC=true` gerekir).
- Kullanıcı hesabıyla otomasyon kurum politikasına aykırı olabilir; token iptal
  edilebilir. Uzun vadede bot hesabı + PAT en sağlam yoldur.
