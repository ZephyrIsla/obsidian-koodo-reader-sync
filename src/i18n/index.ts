import { getLanguage } from 'obsidian';
import { en, type MessageKey } from './en';
import { zhCn } from './zh-cn';

export type { MessageKey };
export type Locale = 'zh-cn' | 'en';
export type LanguageSetting = 'auto' | Locale;

const DICTS: Record<Locale, Record<MessageKey, string>> = {
  en,
  'zh-cn': zhCn,
};

/**
 * 'auto' → 读 Obsidian 的界面语言（getLanguage()），退路是 localStorage / navigator。
 * 只有中文和英文两套；非中文一律落回英文。
 */
export function resolveLocale(setting: LanguageSetting): Locale {
  if (setting === 'zh-cn' || setting === 'en') return setting;
  let lang = '';
  try {
    lang = getLanguage();
  } catch (e) {
    // fall through
  }
  if (!lang) {
    try {
      lang = window.localStorage.getItem('language') || navigator.language || '';
    } catch (e) {
      // ignore
    }
  }
  return String(lang || '').toLowerCase().startsWith('zh') ? 'zh-cn' : 'en';
}

/** 取词条；{name} 占位符按 params 替换。找不到 key 时回退英文，最后回退 key 本身。 */
export function translate(locale: Locale, key: MessageKey, params?: Record<string, string | number>): string {
  let s = DICTS[locale]?.[key] ?? en[key] ?? key;
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      s = s.split('{' + k + '}').join(String(v));
    }
  }
  return s;
}
