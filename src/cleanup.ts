import { isHelpCommand } from './help.js';
import { isMenuCommand } from './menu.js';
import { isGeneratedPost } from './filters.js';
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

/** Uygulamanin dinledigi yerlesik komutlardan biri mi? */
export function isBuiltinCommand(message: string): boolean {
  return isHelpCommand(message) || isMenuCommand(message) || isCleanupCommand(message);
}

export function isReplyPost(post: MMPost): boolean {
  return isGeneratedPost(post);
}

const APPROVE_WORDS = new Set(['evet', 'onay', 'onayla', 'yes', 'ok']);
const REJECT_WORDS = new Set(['hayir', 'hayır', 'iptal', 'no']);

/** Onay thread'ine yazilan cevabin anlami. */
export function confirmationResponse(message: string): 'approve' | 'reject' | undefined {
  const answer = message.trim().toLocaleLowerCase('tr-TR');
  if (APPROVE_WORDS.has(answer)) return 'approve';
  if (REJECT_WORDS.has(answer)) return 'reject';
  return undefined;
}
