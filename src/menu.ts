import type { Rule } from './config.js';

/** 1-9 arası seçenekler için Mattermost emoji adları. */
export const MENU_EMOJIS = [
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
] as const;

/** Menü mesajında görünen keycap karakterleri. */
const MENU_GLYPHS = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣'];

export const MAX_MENU_OPTIONS = MENU_EMOJIS.length;

export function isMenuCommand(message: string): boolean {
  const text = message.trim().toLowerCase();
  return text === 'menu' || text === '!menu' || text === 'menü' || /^(!?menu|menü)\s+\S/.test(text);
}

/** `menu ehb` gibi komutlarda filtre metnini döner. */
export function menuFilter(message: string): string {
  return message.trim().replace(/^!?men[uü]\s*/i, '').trim();
}

/** Filtreye uyan açık kurallar (en fazla 9). */
export function menuRules(rules: Rule[], filter = ''): Rule[] {
  const needle = filter.toLowerCase();
  return rules
    .filter((rule) => {
      if (!rule.enabled) return false;
      if (!needle) return true;
      return (
        rule.name.toLowerCase().includes(needle) ||
        rule.name.toLocaleLowerCase('tr').includes(needle)
      );
    })
    .slice(0, MAX_MENU_OPTIONS);
}

/** Menü mesajını Markdown olarak üretir. */
export function renderMenu(rules: Rule[], filter = ''): string {
  const lines = ['### AlertMonitor menüsü', ''];
  if (filter) lines.push(`Filtre: \`${filter}\``, '');
  if (rules.length === 0) {
    lines.push('Seçenek yok (kapalı veya eşleşen kural yok).');
    return lines.join('\n');
  }
  rules.forEach((rule, index) => {
    lines.push(`${MENU_GLYPHS[index]} ${rule.name}${rule.confirm ? ' ⚠️' : ''}`);
  });
  lines.push('', 'Emojiye tıkla veya thread olarak numarayı yaz.');
  return lines.join('\n');
}

/** Emoji adından 0 tabanlı seçenek indeksi. */
export function optionIndexFromEmoji(emojiName: string): number | undefined {
  const index = MENU_EMOJIS.indexOf(emojiName.toLowerCase() as (typeof MENU_EMOJIS)[number]);
  return index < 0 ? undefined : index;
}

/** `1` … `9` metninden 0 tabanlı seçenek indeksi. */
export function optionIndexFromText(text: string): number | undefined {
  const value = text.trim();
  if (!/^[1-9]$/.test(value)) return undefined;
  return Number(value) - 1;
}

export function menuEmoji(index: number): string | undefined {
  return MENU_EMOJIS[index];
}
