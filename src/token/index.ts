import type { AppConfig } from '../config.js';
import type { Logger } from '../logger.js';
import { BrowserTokenProvider } from './browser.js';
import { LoginTokenProvider, readPassword } from './login.js';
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
    const password = readPassword({
      password: config.MM_PASSWORD,
      passwordFile: config.MM_PASSWORD_FILE,
    });
    if (!config.MM_LOGIN_ID || !password) {
      throw new Error(
        'AUTH_MODE=login icin MM_LOGIN_ID ve MM_PASSWORD (veya MM_PASSWORD_FILE) gerekli.',
      );
    }
    logger.info('Token kaynagi: login (LDAP)', { loginId: config.MM_LOGIN_ID });
    return new LoginTokenProvider({
      baseUrl: config.baseUrl,
      loginId: config.MM_LOGIN_ID,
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
