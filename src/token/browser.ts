import { createDecipheriv, createHash, pbkdf2Sync } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Logger } from '../logger.js';
import type { TokenProvider } from './types.js';

const CHROME_EPOCH_OFFSET_MS = 11_644_473_600_000;
const COOKIE_NAME = 'MMAUTHTOKEN';

interface BrowserTokenOptions {
  profileDir: string;
  host: string;
  logger: Logger;
}

interface CachedToken {
  token: string;
  expiresAt: number;
}

/**
 * Chrome'un cookie veritabanindan MMAUTHTOKEN'i okur.
 *
 * Linux'ta Chrome cookie'leri v10/v11 onekiyle AES-128-CBC sifreler.
 * Anahtar, "peanuts" parolasi + "saltysalt" tuzu ile PBKDF2-SHA1'den turetilir
 * (Chrome keyring yerine basic password store kullandiginda).
 * Chrome >= 130 plaintext'in basina SHA256(host_key) ekler.
 */
export class BrowserTokenProvider implements TokenProvider {
  private cached?: CachedToken;

  constructor(private readonly options: BrowserTokenOptions) {}

  async getToken(): Promise<string> {
    if (this.cached && Date.now() < this.cached.expiresAt - 60_000) {
      return this.cached.token;
    }
    const { token, expiresAt } = this.readCookie();
    this.cached = { token, expiresAt };
    this.options.logger.debug('Chrome cookie token okundu', {
      expiresAt: new Date(expiresAt).toISOString(),
    });
    return token;
  }

  invalidate(): void {
    this.cached = undefined;
  }

  private readCookie(): { token: string; expiresAt: number } {
    const cookiesPath = join(this.options.profileDir, 'Cookies');
    if (!existsSync(cookiesPath)) {
      throw new Error(
        `Chrome cookie dosyasi bulunamadi: ${cookiesPath}. CHROME_PROFILE_DIR dogru mu?`,
      );
    }

    const tempDir = mkdtempSync(join(tmpdir(), 'alertmonitor-cookies-'));
    try {
      for (const name of ['Cookies', 'Cookies-wal', 'Cookies-shm']) {
        const source = join(this.options.profileDir, name);
        if (existsSync(source)) copyFileSync(source, join(tempDir, name));
      }

      const db = new DatabaseSync(join(tempDir, 'Cookies'), { readOnly: true });
      try {
        const row = db
          .prepare(
            `select encrypted_value, cast(expires_utc as text) as expires_utc
               from cookies
              where name = ? and host_key like ?
              order by last_access_utc desc
              limit 1`,
          )
          .get(COOKIE_NAME, `%${this.options.host}`) as
          | { encrypted_value: Uint8Array; expires_utc: string }
          | undefined;

        if (!row) {
          throw new Error(
            `MMAUTHTOKEN cookie'si bulunamadi (${this.options.host}). Chrome'da oturum acik mi?`,
          );
        }

        const encrypted = Buffer.from(row.encrypted_value);
        const token = decryptCookie(encrypted, this.options.host);
        if (!/^[A-Za-z0-9]{20,}$/.test(token)) {
          throw new Error(
            'Cookie cozuldu ama token formati beklenmedik. Chrome farkli bir keyring kullaniyor olabilir.',
          );
        }

        const expiresUtc = Number(row.expires_utc);
        const expiresAt =
          expiresUtc > 0 ? expiresUtc / 1000 - CHROME_EPOCH_OFFSET_MS : Date.now() + 86_400_000;

        if (expiresAt <= Date.now()) {
          throw new Error(
            "MMAUTHTOKEN cookie'sinin suresi dolmus; Chrome'da yeniden giris yap.",
          );
        }

        return { token, expiresAt };
      } finally {
        db.close();
      }
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }
}

export function decryptCookie(encrypted: Buffer, host: string): string {
  const prefix = encrypted.subarray(0, 3).toString('latin1');
  if (prefix !== 'v10' && prefix !== 'v11') {
    throw new Error(`Bilinmeyen cookie sifreleme oneki: ${JSON.stringify(prefix)}`);
  }

  const key = pbkdf2Sync('peanuts', 'saltysalt', 1, 16, 'sha1');
  const decipher = createDecipheriv('aes-128-cbc', key, Buffer.alloc(16, 0x20));
  let plain: Buffer;
  try {
    plain = Buffer.concat([decipher.update(encrypted.subarray(3)), decipher.final()]);
  } catch (error) {
    throw new Error(
      `Cookie cozulemedi (${(error as Error).message}). Chrome keyring kullaniyor olabilir; ` +
        'AUTH_MODE=login deneyin.',
    );
  }

  const hostHash = createHash('sha256').update(host).digest();
  if (plain.length > 32 && plain.subarray(0, 32).equals(hostHash)) {
    return plain.subarray(32).toString('utf8');
  }
  return plain.toString('utf8');
}
