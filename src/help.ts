import type { Rule } from './config.js';

/** Yardim komutu olarak kabul edilen metinler (kucuk harfe cevrilmis). */
const HELP_TRIGGERS = new Set([
  'help',
  '!help',
  '?',
  'yardim',
  'yardım',
  '!yardim',
  '!yardım',
  'komutlar',
  'komut',
  '!komutlar',
  '!komut',
]);

export function isHelpCommand(message: string): boolean {
  return HELP_TRIGGERS.has(message.trim().toLowerCase());
}

function describeAction(rule: Rule): string {
  const action = rule.action;
  switch (action.type) {
    case 'reply':
      return 'thread cevabi';
    case 'post':
      return action.target === 'same' ? 'kanala mesaj' : `mesaj -> ${action.target}`;
    case 'react':
      return `reaksiyon :${action.react}:`;
    case 'http':
      return `HTTP ${action.http?.method ?? 'POST'} ${action.http?.url ?? ''}`.trim();
    case 'exec':
      return `komut: ${action.exec?.command ?? ''}`.trim();
    default:
      return action.type;
  }
}

function describeTriggers(rule: Rule): string {
  const parts: string[] = [];
  for (const keyword of rule.match.keywords) parts.push(`\`${keyword}\``);
  if (rule.match.regex) parts.push(`\`/${rule.match.regex}/\``);
  if (parts.length === 0) parts.push('(her mesaj)');
  return parts.join(', ');
}

/** Tum kurallari ve tetikleyicilerini Markdown olarak listeler. */
export function renderHelp(rules: Rule[]): string {
  const lines: string[] = [];
  lines.push('### AlertMonitor komutlari');
  lines.push('');
  lines.push('`help` listeyi gösterir, `menu` kuralları tıklanabilir menüde sunar.');
  lines.push('`menu ehb` ile isim filtresi uygulanır.');
  lines.push('`temizle` komut isteklerini ve cevapları siler (`temizle komut` / `temizle cevap`).');
  lines.push('');

  if (rules.length === 0) {
    lines.push('Tanimli kural yok.');
    return lines.join('\n');
  }

  for (const rule of rules) {
    const state = rule.enabled ? '' : ' _(kapali)_';
    lines.push(
      `- ${describeTriggers(rule)} -> **${rule.name}** — ${describeAction(rule)}${state}`,
    );
  }

  return lines.join('\n');
}
