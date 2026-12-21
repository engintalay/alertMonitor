import type { AppConfig } from '../config.js';
import type { Logger } from '../logger.js';
import { BrowserTokenProvider } from './browser.js';
import { LoginTokenProvider, readCredentialsFile } from './login.js';
import type { TokenProvider } from './types.js';

class StaticTokenProvider implements TokenProvider {
  constructor(private readonly token: string) {}
  async getToken(): Promise<string> {
    return this.token;
  }
  invalidate(): void {
    // sabit token; yapilacak bir sey yok
  }
}

export function createTokenProvider(config: AppConfig, logger: Logger): TokenProvider {
  if (config.MM_TOKEN) {
    logger.info('Token kaynagi: MM_TOKEN (statik)');
    return new StaticTokenProvider(config.MM_TOKEN);
  }

  if (config.AUTH_MODE === 'login') {
    let loginId = config.MM_LOGIN_ID;
    let password = config.MM_PASSWORD;
    if (config.MM_PASSWORD_FILE) {
      const file = readCredentialsFile(config.MM_PASSWORD_FILE);
      if (file.loginId) loginId = file.loginId;
      if (file.password) password = file.password;
    }
    if (!loginId || !password) {
      throw new Error(
        'AUTH_MODE=login icin kullanici adi ve sifre gerekli ' +
          '(MM_LOGIN_ID/MM_PASSWORD veya MM_PASSWORD_FILE: 1. satir kullanici, 2. satir sifre).',
      );
    }
    logger.info('Token kaynagi: login (LDAP)', { loginId });
    return new LoginTokenProvider({
      baseUrl: config.baseUrl,
      loginId,
      password,
      logger: logger.child('login'),
    });
  }

  const host = new URL(config.baseUrl).hostname;
  logger.info('Token kaynagi: Chrome cookie', {
    profileDir: config.CHROME_PROFILE_DIR,
    host,
  });
  return new BrowserTokenProvider({
    profileDir: config.CHROME_PROFILE_DIR,
    host,
    logger: logger.child('browser-token'),
  });
}
