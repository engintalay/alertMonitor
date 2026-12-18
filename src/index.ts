import { runAction } from './actions.js';
import { loadConfig, loadRules, watchRules, type Rule } from './config.js';
import { compileRules, matchRules, type CompiledRule } from './filters.js';
import { isHelpCommand, renderHelp } from './help.js';
import { Logger } from './logger.js';
import { MMClient } from './mm/client.js';
import { ChannelResolver } from './mm/resolve.js';
import { MMWebSocket } from './mm/ws.js';
import { Store } from './store.js';
import { StatusBoard } from './status.js';
import { createTokenProvider } from './token/index.js';
import type { MMPost, PostedEventData, WSMessage } from './types.js';
import { startWebServer } from './web/server.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = new Logger(config.logLevel);
  const status = new StatusBoard();
  status.dryRun = config.DRY_RUN;
  const store = new Store(config.dbPath);
  const tokens = createTokenProvider(config, logger);
  const client = new MMClient(config.baseUrl, tokens, logger.child('api'));

  const me = await client.getMe();
  logger.info('Mattermost kullanicisi dogrulandi', {
    username: me.username,
    userId: me.id,
    authService: me.auth_service ?? 'email',
  });

  const resolver = new ChannelResolver(client, me, logger.child('resolve'));
  const usernameCache = new Map<string, string>();

  async function usernameOf(userId: string): Promise<string> {
    const cached = usernameCache.get(userId);
    if (cached) return cached;
    try {
      const user = await client.getUser(userId);
      usernameCache.set(userId, user.username);
      return user.username;
    } catch (error) {
      logger.warn('Kullanici adi cozulemedi', {
        userId,
        error: (error as Error).message,
      });
      return userId;
    }
  }

  let compiled: CompiledRule[] = [];
  let allRules: Rule[] = [];
  let lastRulesKey = '';

  async function reload(rules: Rule[]): Promise<void> {
    allRules = rules;
    // Watcher ve web kaydi ayni icerigi tetikleyebilir; tekrar derlemeyi atla.
    const key = JSON.stringify(rules);
    if (key === lastRulesKey) return;
    lastRulesKey = key;
    compiled = await compileRules(rules, resolver, client, me, logger.child('rules'));
    status.rules = compiled.map((item) => item.rule.name);
    status.channels = resolver.entries();
    logger.info('Kurallar yuklendi', {
      count: compiled.length,
      rules: compiled.map((item) => item.rule.name),
    });
  }

  await reload(loadRules(config.rulesPath));

  const watcher = watchRules(
    config.rulesPath,
    (rules) => {
      void reload(rules).catch((error: unknown) => {
        logger.error('Kural yeniden yuklenemedi', {
          error: (error as Error).message,
        });
      });
    },
    (error) => {
      logger.error('Kural dosyasi izlenirken hata', { error: error.message });
    },
  );

  function watchedChannelIds(): Set<string> {
    const ids = new Set<string>();
    for (const item of compiled) {
      for (const id of item.channelIds) ids.add(id);
    }
    return ids;
  }

  async function handlePost(post: MMPost, senderName?: string): Promise<void> {
    // Yerlesik yardim komutu: sadece hesap sahibi tetikleyebilir.
    if (post.user_id === me.id && isHelpCommand(post.message ?? '')) {
      const key = `help:${post.id}`;
      if (!store.hasSeen(key)) {
        store.markSeen(key, post.id, 'help');
        try {
          await client.createPost({
            channel_id: post.channel_id,
            message: renderHelp(allRules),
            root_id: post.root_id || post.id,
            props: { alertmonitor: { generated: true } },
          });
          status.markAction();
          logger.info('Yardim listesi gonderildi', { postId: post.id });
        } catch (error) {
          status.markError((error as Error).message);
          logger.error('Yardim listesi gonderilemedi', {
            postId: post.id,
            error: (error as Error).message,
          });
        }
      }
      return;
    }

    const matches = matchRules(compiled, post, me);
    if (matches.length === 0) return;

    const username = senderName ?? (await usernameOf(post.user_id));

    for (const match of matches) {
      const key = `${match.compiled.rule.name}:${post.id}`;
      if (store.hasSeen(key)) continue;
      store.markSeen(key, post.id, match.compiled.rule.name);

      try {
        await runAction(
          {
            post,
            channelId: post.channel_id,
            username,
            matched: match.matched,
            rule: match.compiled.rule,
          },
          {
            client,
            resolver,
            me,
            logger: logger.child('action'),
            dryRun: config.DRY_RUN,
            allowExec: config.ALLOW_EXEC,
          },
        );
        status.markAction();
      } catch (error) {
        status.markError((error as Error).message);
        logger.error('Aksiyon basarisiz', {
          rule: match.compiled.rule.name,
          postId: post.id,
          error: (error as Error).message,
        });
      }
    }
  }

  async function catchUp(): Promise<void> {
    if (!config.CATCHUP_ON_START) return;
    for (const channelId of watchedChannelIds()) {
      const lastSeen = store.getLastSeen(channelId);
      if (!lastSeen) {
        store.setLastSeen(channelId, Date.now());
        continue;
      }
      try {
        const list = await client.getPostsSince(channelId, lastSeen);
        const posts = Object.values(list.posts).sort((a, b) => a.create_at - b.create_at);
        logger.info('Catch-up', { channelId, count: posts.length });
        for (const post of posts) {
          await handlePost(post);
        }
      } catch (error) {
        logger.warn('Catch-up basarisiz', {
          channelId,
          error: (error as Error).message,
        });
      }
    }
  }

  const ws = new MMWebSocket({
    url: config.wsUrl,
    tokens,
    logger: logger.child('ws'),
    maxBackoffMs: config.WS_MAX_BACKOFF_MS,
    onConnect: async () => {
      status.wsConnected = true;
      await catchUp();
    },
    onDisconnect: () => {
      status.wsConnected = false;
    },
    onEvent: (message: WSMessage) => {
      status.markEvent();
      if (message.event !== 'posted') return;
      const data = message.data as PostedEventData | undefined;
      if (!data?.post) return;

      let post: MMPost;
      try {
        post = JSON.parse(data.post) as MMPost;
      } catch {
        logger.warn('posted olayi parse edilemedi');
        return;
      }

      if (watchedChannelIds().has(post.channel_id)) {
        store.setLastSeen(post.channel_id, post.create_at);
      }
      status.markPost();

      void handlePost(post, data.sender_name).catch((error: unknown) => {
        logger.error('Mesaj islenemedi', {
          postId: post.id,
          error: (error as Error).message,
        });
      });
    },
  });

  ws.start();

  const web = config.WEB_ENABLED
    ? startWebServer({
        host: config.WEB_HOST,
        port: config.WEB_PORT,
        rulesPath: config.rulesPath,
        status,
        onRulesSaved: async () => {
          await reload(loadRules(config.rulesPath));
        },
        logger: logger.child('web'),
      })
    : undefined;

  if (web) {
    logger.info('Kural yonetimi', { url: web.url });
  }

  const healthTimer = setInterval(() => {
    void client
      .getMe()
      .catch((error: unknown) => {
        logger.warn('Saglik kontrolu basarisiz, WebSocket yenileniyor', {
          error: (error as Error).message,
        });
        ws.reconnect();
      });
  }, config.WS_HEALTH_INTERVAL_MS);

  const pruneTimer = setInterval(() => {
    try {
      store.prune();
    } catch (error) {
      logger.warn('Dedupe temizligi basarisiz', {
        error: (error as Error).message,
      });
    }
  }, 24 * 60 * 60 * 1000);

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('Kapatiliyor', { signal });
    clearInterval(healthTimer);
    clearInterval(pruneTimer);
    watcher.close();
    ws.stop();
    web?.close();
    store.close();
    setTimeout(() => process.exit(0), 200).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('unhandledRejection', (reason) => {
    logger.error('unhandledRejection', { error: String(reason) });
  });
  process.on('uncaughtException', (error) => {
    logger.error('uncaughtException', { error: error.message, stack: error.stack });
  });

  logger.info('AlertMonitor calisiyor', {
    dryRun: config.DRY_RUN,
    catchUp: config.CATCHUP_ON_START,
  });
}

main().catch((error: unknown) => {
  const logger = new Logger('error');
  logger.error('Baslatma hatasi', {
    error: (error as Error).message,
    stack: (error as Error).stack,
  });
  process.exit(1);
});
