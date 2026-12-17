import type { Rule } from './config.js';
import type { Logger } from './logger.js';
import type { MMClient } from './mm/client.js';
import type { ChannelResolver } from './mm/resolve.js';
import type { MMPost, MMUser } from './types.js';

export interface CompiledRule {
  rule: Rule;
  channelIds: Set<string>;
  fromUserIds: Set<string> | null;
  keywords: string[];
  regex?: RegExp;
}

export interface MatchResult {
  compiled: CompiledRule;
  matched: string[];
}

export async function compileRules(
  rules: Rule[],
  resolver: ChannelResolver,
  client: MMClient,
  me: MMUser,
  logger: Logger,
): Promise<CompiledRule[]> {
  const compiled: CompiledRule[] = [];
  const userCache = new Map<string, string>();

  for (const rule of rules) {
    if (!rule.enabled) {
      logger.debug('Kural devre disi', { rule: rule.name });
      continue;
    }

    try {
      const channelIds = new Set<string>();
      for (const spec of rule.match.channels) {
        channelIds.add(await resolver.resolve(spec));
      }

      let fromUserIds: Set<string> | null = null;
      if (rule.match.from_users.length > 0) {
        fromUserIds = new Set<string>();
        for (const raw of rule.match.from_users) {
          const username = raw.startsWith('@') ? raw.slice(1) : raw;
          if (/^[a-z0-9]{26}$/.test(username)) {
            fromUserIds.add(username);
            continue;
          }
          let userId = userCache.get(username);
          if (!userId) {
            const users = await client.getUsersByUsernames([username]);
            const user = users[0];
            if (!user) throw new Error(`from_users: kullanici bulunamadi: ${username}`);
            userId = user.id;
            userCache.set(username, userId);
          }
          fromUserIds.add(userId);
        }
      }

      const keywords = rule.match.keywords.filter((keyword) => keyword.length > 0);

      let regex: RegExp | undefined;
      if (rule.match.regex) {
        let pattern = rule.match.regex;
        let flags = rule.match.case_sensitive ? '' : 'i';
        if (pattern.startsWith('(?i)')) {
          pattern = pattern.slice(4);
          flags = 'i';
        }
        regex = new RegExp(pattern, flags);
      }

      compiled.push({ rule, channelIds, fromUserIds, keywords, regex });
      logger.debug('Kural derlendi', {
        rule: rule.name,
        channels: [...channelIds],
        keywords,
      });
    } catch (error) {
      logger.error('Kural derlenemedi, atlaniyor', {
        rule: rule.name,
        error: (error as Error).message,
      });
    }
  }

  return compiled;
}

export function matchRules(
  compiled: CompiledRule[],
  post: MMPost,
  me: MMUser,
): MatchResult[] {
  if (isGeneratedPost(post)) return [];

  const results: MatchResult[] = [];

  for (const item of compiled) {
    const { rule } = item;
    if (!item.channelIds.has(post.channel_id)) continue;
    if (rule.match.ignore_own && post.user_id === me.id) continue;
    if (item.fromUserIds && !item.fromUserIds.has(post.user_id)) continue;

    const message = post.message ?? '';
    // Turkce I/i sorunu: "ACIL" -> trLower "acıl", kullanici "acil" yazarsa eslesmez.
    // Bu yuzden hem tr-TR hem standart kucuk harf formunda karsilastirilir.
    const haystacks = rule.match.case_sensitive
      ? [message]
      : [trLower(message), message.toLowerCase()];
    const matched: string[] = [];

    if (rule.match.mention_me) {
      const mention = `@${me.username}`;
      const mentionForms = rule.match.case_sensitive
        ? [mention]
        : [trLower(mention), mention.toLowerCase()];
      if (mentionForms.some((form) => haystacks.some((hay) => hay.includes(form)))) {
        matched.push(mention);
      } else {
        continue;
      }
    }

    if (item.keywords.length > 0 || item.regex) {
      let hit = false;
      for (const keyword of item.keywords) {
        const forms = rule.match.case_sensitive
          ? [keyword]
          : [trLower(keyword), keyword.toLowerCase()];
        if (forms.some((form) => haystacks.some((hay) => hay.includes(form)))) {
          matched.push(keyword);
          hit = true;
        }
      }
      if (item.regex && item.regex.test(message)) {
        matched.push(item.regex.source);
        hit = true;
      }
      if (!hit) continue;
    }

    results.push({ compiled: item, matched });
  }

  return results;
}

export function isGeneratedPost(post: MMPost): boolean {
  const props = post.props;
  if (!props || typeof props !== 'object') return false;
  const marker = (props as Record<string, unknown>).alertmonitor;
  return (
    typeof marker === 'object' &&
    marker !== null &&
    (marker as Record<string, unknown>).generated === true
  );
}

export function trLower(value: string): string {
  return value.toLocaleLowerCase('tr-TR');
}
