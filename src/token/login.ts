import { readFileSync } from 'node:fs';
import type { Logger } from '../logger.js';
import type { TokenProvider } from './types.js';

interface LoginTokenOptions {
  baseUrl: string;
  loginId: string;
  password: string;
  logger: Logger;
}

const RELOGIN_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * LDAP kullanici adi/sifre ile /api/v4/users/login cagirir.
 * Token yanit header'indaki "Token" alanindan alinir.
 *
 * Not: yanlis sifreyle tekrar tekrar denemek AD hesabini kilitleyebilir.
 * Bu yuzden basarisiz denemede israr edilmez; cagiran taraf backoff uygular.
 */
export class LoginTokenProvider implements TokenProvider {
  private cached?: { token: string; obtainedAt: number };

  constructor(private readonly options: LoginTokenOptions) {}

  async getToken(): Promise<string> {
    if (this.cached && Date.now() - this.cached.obtainedAt < RELOGIN_AFTER_MS) {
      return this.cached.token;
    }
    return this.login();
  }

  invalidate(): void {
    this.cached = undefined;
  }

  private async login(): Promise<string> {
    const response = await fetch(`${this.options.baseUrl}/api/v4/users/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: JSON.stringify({
        login_id: this.options.loginId,
        password: this.options.password,
      }),
    });

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      if (body.includes('mfa') || body.includes('MFA')) {
        throw new Error(
          'Hesapta MFA aktif; login modu TOTP kodu olmadan calismaz. AUTH_MODE=browser kullanin.',
        );
      }
      throw new Error(
        `Mattermost login basarisiz (${response.status}): ${body.slice(0, 300)}`,
      );
    }

    const token = response.headers.get('token');
    if (!token) {
      throw new Error('Login yanitinda Token header yok.');
    }

    this.cached = { token, obtainedAt: Date.now() };
    this.options.logger.info('Login basarili', { loginId: this.options.loginId });
    return token;
  }
}

export function readPassword(options: {
  password?: string;
  passwordFile?: string;
}): string | undefined {
  if (options.password) return options.password;
  if (options.passwordFile) {
    return readFileSync(options.passwordFile, 'utf8').trim();
  }
  return undefined;
}

export interface FileCredentials {
  loginId?: string;
  password?: string;
}

/**
 * Sifre dosyasi formati:
 *   1. satir: kullanici adi (login_id)
 *   2. satir: sifre
 * '#' ile baslayan satirlar yorum sayilir. Tek satir varsa sadece sifre varsayilir.
 */
export function readCredentialsFile(path: string): FileCredentials {
  const lines = readFileSync(path, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));
  if (lines.length >= 2) return { loginId: lines[0], password: lines[1] };
  if (lines.length === 1) return { password: lines[0] };
  return {};
}
