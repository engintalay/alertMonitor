import { runAction, type ActionContext } from './actions.js';
import {
  confirmationResponse,
  isBuiltinCommand,
  isCleanupCommand,
  isReplyPost,
  parseCleanupMode,
} from './cleanup.js';
import { loadConfig, loadRules, watchRules, type Rule } from './config.js';
import {
  compileRules,
  isGeneratedPost,
  matchRules,
  type CompiledRule,
} from './filters.js';
import { isHelpCommand, renderHelp } from './help.js';
import { Logger } from './logger.js';
import {
  isMenuCommand,
  menuEmoji,
  menuFilter,
  menuRules,
  optionIndexFromEmoji,
  optionIndexFromText,
  renderMenu,
} from './menu.js';
import { MMClient } from './mm/client.js';
import { ChannelResolver } from './mm/resolve.js';
import { MMWebSocket } from './mm/ws.js';
import { Store, type ConfirmationRecord, type MenuRecord } from './store.js';
import { StatusBoard } from './status.js';
import { createTokenProvider } from './token/index.js';
import type {
  MMPost,
  PostedEventData,
  ReactionEventData,
  ReactionInfo,
  WSMessage,
} from './types.js';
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

  // Uygulamanin ekledigi reaksiyonlarin kendi olaylarini ayirmak icin.
  const autoReactions = new Set<string>();
  const GENERATED_PROPS = { alertmonitor: { generated: true } };

  async function addAutoReaction(postId: string, emoji: string): Promise<void> {
    const key = `${postId}:${emoji}`;
    autoReactions.add(key);
    setTimeout(() => autoReactions.delete(key), 60_000).unref();
    try {
      await client.addReaction(me.id, postId, emoji);
    } catch (error) {
      autoReactions.delete(key);
      logger.warn('Reaksiyon eklenemedi', { emoji, error: (error as Error).message });
    }
  }

  function parseReaction(data: ReactionEventData | undefined): ReactionInfo {
    if (!data) return {};
    let fromReaction: ReactionInfo = {};
    if (typeof data.reaction === 'string') {
      try {
        fromReaction = JSON.parse(data.reaction) as ReactionInfo;
      } catch {
        fromReaction = {};
      }
    } else if (data.reaction) {
      fromReaction = data.reaction;
    }
    return {
      userId: fromReaction.user_id ?? data.user_id,
      postId: fromReaction.post_id ?? data.post_id,
      emojiName: fromReaction.emoji_name ?? data.emoji_name,
      channelId: data.channel_id,
    };
  }

  async function requestConfirmation(context: ActionContext): Promise<void> {
    const post = await client.createPost({
      channel_id: context.channelId,
      message: `⚠️ **Onay gerekli**\n**${context.rule.name}** çalıştırılacak.\n✅ Onayla · ❌ İptal`,
      props: GENERATED_PROPS,
    });
    store.saveConfirmation(post.id, context.channelId, me.id, context);
    await addAutoReaction(post.id, 'white_check_mark');
    await addAutoReaction(post.id, 'x');
    logger.info('Onay istendi', { postId: post.id, rule: context.rule.name });
  }

  async function resolveConfirmation(
    record: ConfirmationRecord,
    approved: boolean,
  ): Promise<void> {
    const key = `confirm:${record.postId}`;
    if (store.hasSeen(key)) return;
    store.markSeen(key, record.postId, 'confirm');
    store.deleteConfirmation(record.postId);

    if (!approved) {
      await client
        .createPost({
          channel_id: record.channelId,
          message: 'İşlem iptal edildi.',
          root_id: record.postId,
          props: GENERATED_PROPS,
        })
        .catch((error: unknown) => {
          logger.warn('Iptal mesaji gonderilemedi', { error: (error as Error).message });
        });
      logger.info('Onay reddedildi', { rule: record.context.rule.name });
      return;
    }

    const current = allRules.find((item) => item.name === record.context.rule.name);
    const context: ActionContext = {
      ...record.context,
      rule: current ?? record.context.rule,
      post: {
        ...record.context.post,
        id: record.postId,
        root_id: '',
        channel_id: record.channelId,
        props: GENERATED_PROPS,
      },
    };

    try {
      await runAction(context, {
        client,
        resolver,
        me,
        logger: logger.child('action'),
        dryRun: config.DRY_RUN,
        allowExec: config.ALLOW_EXEC,
      });
      status.markAction();
      logger.info('Onay verildi, aksiyon calistirildi', { rule: context.rule.name });
    } catch (error) {
      const message = (error as Error).message;
      status.markError(message);
      await client
        .createPost({
          channel_id: record.channelId,
          message: `Aksiyon basarisiz: ${message}`,
          root_id: record.postId,
          props: GENERATED_PROPS,
        })
        .catch(() => undefined);
      logger.error('Onayli aksiyon basarisiz', {
        rule: context.rule.name,
        error: message,
      });
    }
  }

  async function menuNotice(menu: MenuRecord, message: string): Promise<void> {
    try {
      await client.createPost({
        channel_id: menu.channelId,
        message,
        root_id: menu.postId,
        props: GENERATED_PROPS,
      });
    } catch (error) {
      logger.warn('Menu bilgisi gonderilemedi', { error: (error as Error).message });
    }
  }

  async function runMenuOption(menu: MenuRecord, index: number): Promise<void> {
    const key = `menu-select:${menu.postId}:${index}`;
    if (store.hasSeen(key)) return;
    store.markSeen(key, menu.postId, 'menu');

    const rule = allRules.find((item) => item.name === menu.ruleNames[index]);
    if (!rule) {
      await menuNotice(menu, 'Secilen kural artik yok.');
      return;
    }

    const source: MMPost = {
      id: menu.postId,
      create_at: Date.now(),
      update_at: Date.now(),
      delete_at: 0,
      user_id: me.id,
      channel_id: menu.channelId,
      root_id: '',
      message: `${rule.name} (menu)`,
      props: GENERATED_PROPS,
    };

    const context: ActionContext = {
      post: source,
      channelId: menu.channelId,
      username: me.username,
      matched: [rule.name],
      rule,
    };

    if (rule.confirm) {
      await requestConfirmation(context);
      logger.info('Menu secimi onaya alindi', { rule: rule.name, index: index + 1 });
      return;
    }

    try {
      await runAction(context, {
        client,
        resolver,
        me,
        logger: logger.child('action'),
        dryRun: config.DRY_RUN,
        allowExec: config.ALLOW_EXEC,
      });
      status.markAction();
      await client.addReaction(me.id, menu.postId, 'white_check_mark').catch(() => undefined);
      logger.info('Menu secimi calistirildi', { rule: rule.name, index: index + 1 });
    } catch (error) {
      const message = (error as Error).message;
      status.markError(message);
      await client.addReaction(me.id, menu.postId, 'x').catch(() => undefined);
      await menuNotice(menu, `Menü aksiyonu basarisiz: ${message}`);
      logger.error('Menu secimi basarisiz', { rule: rule.name, error: message });
    }
  }

  async function handleMenuCommand(post: MMPost): Promise<void> {
    if (post.user_id !== me.id) return;
    const key = `menu:${post.id}`;
    if (store.hasSeen(key)) return;
    store.markSeen(key, post.id, 'menu');

    const filter = menuFilter(post.message ?? '');
    const rules = menuRules(allRules, filter);
    if (rules.length === 0) {
      await client
        .createPost({
          channel_id: post.channel_id,
          message: 'Menü için açık kural yok.',
          root_id: post.root_id || post.id,
          props: GENERATED_PROPS,
        })
        .catch((error: unknown) => {
          logger.warn('Menu mesaji gonderilemedi', { error: (error as Error).message });
        });
      return;
    }

    try {
      // Menu postu root olmali; Mattermost bir reply'ya reply yazilmasina izin vermez.
      const menuPost = await client.createPost({
        channel_id: post.channel_id,
        message: renderMenu(rules, filter),
        props: GENERATED_PROPS,
      });
      store.saveMenu(
        menuPost.id,
        post.channel_id,
        me.id,
        rules.map((rule) => rule.name),
        post.id,
      );
      for (let index = 0; index < rules.length; index += 1) {
        const emoji = menuEmoji(index);
        if (emoji) await addAutoReaction(menuPost.id, emoji);
      }
      status.markAction();
      logger.info('Menü gonderildi', { postId: menuPost.id, count: rules.length });
    } catch (error) {
      status.markError((error as Error).message);
      logger.error('Menü gonderilemedi', { error: (error as Error).message });
    }
  }

  async function handleReaction(info: ReactionInfo, added: boolean): Promise<void> {
    const confirmation = info.postId ? store.getConfirmation(info.postId) : undefined;
    const menu = info.postId ? store.getMenu(info.postId) : undefined;
    logger.debug('Reaksiyon olayi', {
      event: added ? 'added' : 'removed',
      postId: info.postId,
      emoji: info.emojiName,
      userId: info.userId,
      menu: Boolean(menu),
      confirmation: Boolean(confirmation),
      auto: info.emojiName ? autoReactions.has(`${info.postId}:${info.emojiName}`) : false,
    });

    if (confirmation) {
      if (info.userId && info.userId !== confirmation.ownerId) return;
      if (!info.emojiName) return;
      if (added && autoReactions.delete(`${info.postId}:${info.emojiName}`)) return;
      if (info.emojiName === 'white_check_mark') {
        await resolveConfirmation(confirmation, true);
      } else if (info.emojiName === 'x') {
        await resolveConfirmation(confirmation, false);
      }
      return;
    }

    if (!menu) return;
    if (info.userId && info.userId !== menu.ownerId) return;
    if (!info.emojiName) return;
    const index = optionIndexFromEmoji(info.emojiName);
    if (index === undefined || index >= menu.ruleNames.length) return;
    // Uygulamanin ekledigi sayi reaksiyonlari secim sayilmaz.
    if (added && autoReactions.delete(`${menu.postId}:${info.emojiName}`)) return;
    await runMenuOption(menu, index);
  }

  async function handleCleanupCommand(post: MMPost): Promise<void> {
    if (post.user_id !== me.id) return;
    const key = `temizle:${post.id}`;
    if (store.hasSeen(key)) return;
    store.markSeen(key, post.id, 'temizle');

    const mode = parseCleanupMode(post.message ?? '');
    const MAX_SCAN = 1000;
    const mine: MMPost[] = [];
    let scanned = 0;
    let beforeId: string | undefined;

    try {
      while (scanned < MAX_SCAN) {
        const page = await client.getPostsPage(post.channel_id, { beforeId, perPage: 100 });
        const batch = Object.values(page.posts);
        if (batch.length === 0) break;
        scanned += batch.length;
        for (const item of batch) {
          if (item.user_id === me.id) mine.push(item);
        }
        const lastId = page.order[page.order.length - 1];
        if (!lastId || lastId === beforeId || batch.length < 100) break;
        beforeId = lastId;
      }
    } catch (error) {
      status.markError((error as Error).message);
      logger.error('Temizlik taramasi basarisiz', { error: (error as Error).message });
      return;
    }

    // 1) Dinlenilen komutlar: yerlesik komutlar, menu/onay cevaplari ve
    //    gercekten bir kurali tetikleyen mesajlar. Rastgele mesajlar degil.
    const isListenedCommand = (item: MMPost): boolean => {
      if (isReplyPost(item)) return false;
      const message = item.message ?? '';
      if (isBuiltinCommand(message)) return true;
      if (item.root_id) {
        if (store.getMenu(item.root_id) && optionIndexFromText(message) !== undefined) return true;
        if (store.getConfirmation(item.root_id) && confirmationResponse(message)) return true;
      }
      return matchRules(compiled, item, me).length > 0;
    };
    const commands = mine.filter(isListenedCommand);
    const commandIds = new Set(commands.map((item) => item.id));
    const commandRoots = new Set(
      commands.map((item) => item.root_id).filter((id): id is string => Boolean(id)),
    );

    // 2) Bu komutlara verilen cevaplar: thread cevaplarin + store'da eslesmesi
    //    kayitli menu/onay mesajlari ve onlarin cevaplarini zincirleme bul.
    const responseIds = new Set<string>();
    let changed = true;
    while (changed) {
      changed = false;
      for (const item of mine) {
        if (!isReplyPost(item) || commandIds.has(item.id) || responseIds.has(item.id)) continue;
        let hit = Boolean(
          item.root_id &&
            (commandIds.has(item.root_id) ||
              commandRoots.has(item.root_id) ||
              responseIds.has(item.root_id)),
        );
        if (!hit) {
          const menu = store.getMenu(item.id);
          if (
            menu?.commandPostId &&
            (commandIds.has(menu.commandPostId) || responseIds.has(menu.commandPostId))
          ) {
            hit = true;
          }
        }
        if (!hit) {
          const sourceId = store.getConfirmation(item.id)?.context.post.id;
          if (sourceId && (commandIds.has(sourceId) || responseIds.has(sourceId))) hit = true;
        }
        if (hit) {
          responseIds.add(item.id);
          changed = true;
        }
      }
    }

    const targets: MMPost[] = [];
    if (mode !== 'replies') targets.push(...commands);
    if (mode !== 'commands') targets.push(...mine.filter((item) => responseIds.has(item.id)));
    // Once cevaplar (yeni), sonra kokler silinsin.
    targets.sort((a, b) => b.create_at - a.create_at);

    let deletedCommands = 0;
    let deletedReplies = 0;
    let failed = 0;
    for (const item of targets) {
      try {
        await client.deletePost(item.id);
        if (isReplyPost(item)) deletedReplies += 1;
        else deletedCommands += 1;
        store.deleteMenu(item.id);
        store.deleteConfirmation(item.id);
      } catch (error) {
        failed += 1;
        if (failed <= 3) {
          logger.warn('Mesaj silinemedi', { postId: item.id, error: (error as Error).message });
        }
      }
    }

    status.markAction();
    logger.info('Temizlik yapildi', {
      channelId: post.channel_id,
      mode,
      scanned,
      deletedCommands,
      deletedReplies,
      failed,
    });

    await client
      .createPost({
        channel_id: post.channel_id,
        message:
          `Temizlik tamam: ${deletedCommands} komut, ${deletedReplies} cevap silindi` +
          (failed > 0 ? `, ${failed} silinemedi.` : '.'),
        props: GENERATED_PROPS,
      })
      .catch((error: unknown) => {
        logger.warn('Temizlik ozeti gonderilemedi', { error: (error as Error).message });
      });
  }

  async function handlePost(post: MMPost, senderName?: string): Promise<void> {
    // Uygulamanin urettigi mesajlar hicbir komut/kural tetiklemesin.
    if (isGeneratedPost(post)) return;

    if (isMenuCommand(post.message ?? '')) {
      await handleMenuCommand(post);
      return;
    }

    if (isCleanupCommand(post.message ?? '')) {
      await handleCleanupCommand(post);
      return;
    }

    // Onay mesaji thread'ine yazilan "evet" / "hayir" da ayni isi yapar.
    if (post.user_id === me.id && post.root_id) {
      const confirmation = store.getConfirmation(post.root_id);
      const answer = confirmationResponse(post.message ?? '');
      if (confirmation && answer === 'approve') {
        await resolveConfirmation(confirmation, true);
        return;
      }
      if (confirmation && answer === 'reject') {
        await resolveConfirmation(confirmation, false);
        return;
      }

      // Menü thread'ine yazilan "1" ... "9" da ayni secimi yapar.
      const menu = store.getMenu(post.root_id);
      const index = menu ? optionIndexFromText(post.message ?? '') : undefined;
      if (menu && index !== undefined) {
        await runMenuOption(menu, index);
        return;
      }
    }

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

      const context: ActionContext = {
        post,
        channelId: post.channel_id,
        username,
        matched: match.matched,
        rule: match.compiled.rule,
      };

      if (match.compiled.rule.confirm) {
        await requestConfirmation(context);
        continue;
      }

      try {
        await runAction(
          context,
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
      if (message.event === 'reaction_added' || message.event === 'reaction_removed') {
        const info = parseReaction(message.data as ReactionEventData | undefined);
        if (!info.postId) return;
        void handleReaction(info, message.event === 'reaction_added').catch((error: unknown) => {
          logger.error('Reaksiyon islenemedi', { error: (error as Error).message });
        });
        return;
      }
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
