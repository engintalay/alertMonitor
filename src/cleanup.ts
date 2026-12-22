import type { Rule } from './config.js';
import { isHelpCommand } from './help.js';
import { isMenuCommand, optionIndexFromText } from './menu.js';
import { isGeneratedPost, trLower } from './filters.js';
import type { MMPost } from './types.js';

export type CleanupMode = 'all' | 'commands' | 'replies';

const CLEANUP_TRIGGERS = new Set(['temizle', 'clear', '!temizle', '!clear', 'sil', 'temizliy']);

export function isCleanupCommand(message: string): boolean {
  const first = message.trim().toLowerCase().split(/\s+/)[0] ?? '';
  return CLEANUP_TRIGGERS.has(first);
}

/** `temizle`, `temizle komut`, `temizle cevap`, `temizle hepsi` */
export function parseCleanupMode(message: string): CleanupMode {
  const words = message.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const rest = words[1] ?? '';
  if (rest === 'komut' || rest === 'komutlar') return 'commands';
  if (rest === 'cevap' || rest === 'cevaplar') return 'replies';
  return 'all';
}

function matchesRule(message: string, rule: Rule): boolean {
  const variants = [trLower(message), message.toLowerCase()];
  for (const keyword of rule.match.keywords) {
    const needles = rule.match.case_sensitive
      ? [keyword]
      : [trLower(keyword), keyword.toLowerCase()];
    if (variants.some((v) => needles.some((n) => v.includes(n)))) return true;
  }
  if (rule.match.regex) {
    const pattern = rule.match.regex.startsWith('(?i)') ? rule.match.regex.slice(4) : rule.match.regex;
    try {
      const re = new RegExp(pattern, rule.match.case_sensitive ? '' : 'i');
      if (re.test(message)) return true;
    } catch {
      // gecersiz regex daha once dogrulama asamasinda yakalanir
    }
  }
  return false;
}

/** Mesaj bir komut istegi mi? (sahibi kontrolu cagiranda yapilir) */
export function isCommandPost(post: MMPost, rules: Rule[]): boolean {
  const message = post.message ?? '';
  if (isGeneratedPost(post)) return false;
  if (isHelpCommand(message) || isMenuCommand(message) || isCleanupCommand(message)) return true;
  if (post.root_id && optionIndexFromText(message) !== undefined) return true;
  return rules.some((rule) => matchesRule(message, rule));
}

export function isReplyPost(post: MMPost): boolean {
  return isGeneratedPost(post);
}
