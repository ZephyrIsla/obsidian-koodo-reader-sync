import { ALL_SLOTS, hexToRgb, mixHex, type TagPresets } from './tag-presets';

/**
 * 把标签预设生成「整行文字颜色 + 标签胶囊颜色」的 CSS（浅色 / 深色）。
 * 之前这段是 koodo2ob.py 写进库里的独立 CSS 片段（还要手动/自动启用）；
 * 现在改由插件自己生成并注入 <style id="koodo-sync-tags">，跟随插件加载，字体颜色立即生效、不用额外片段。
 */

/**
 * [浅色文字色, 胶囊底, 胶囊字, 深色文字色]
 * 前 4 项是旧版 CSS 片段的原始映射（依 Koodo 背景色索引）；
 * 后 4 项是新默认字体颜色本身（背景槽默认值已改为旧 CSS 的深色字）→ 同样的浅/深/胶囊配色。
 */
const CSS_SWATCH: Record<string, [string, string, string, string]> = {
  '#FEF3CD': ['#8C7421', '#F3E2AC', '#6B5714', '#D8BE63'],
  '#CDE9FA': ['#21648C', '#C4DFF2', '#164A6B', '#77AEDA'],
  '#CEFACD': ['#396A26', '#C9E8B8', '#2A4F1A', '#7FB86A'],
  '#F3C9C9': ['#8C2121', '#EFC0C0', '#6B1414', '#D98A8A'],
  '#8C7421': ['#8C7421', '#F3E2AC', '#6B5714', '#D8BE63'],
  '#21648C': ['#21648C', '#C4DFF2', '#164A6B', '#77AEDA'],
  '#396A26': ['#396A26', '#C9E8B8', '#2A4F1A', '#7FB86A'],
  '#8C2121': ['#8C2121', '#EFC0C0', '#6B1414', '#D98A8A'],
};

function relLum(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const x = v / 255;
    return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** 返回 [浅色文字色, 胶囊底, 胶囊字, 深色文字色] */
export function swatchFor(hexIn: string): [string, string, string, string] {
  const hex = String(hexIn || '').trim().toUpperCase();
  if (CSS_SWATCH[hex]) return CSS_SWATCH[hex];
  const lum = relLum(hex);
  const light = lum > 0.45 ? mixHex(hex, '#000000', 0.55) : hex;
  const dark = lum < 0.45 ? mixHex(hex, '#FFFFFF', 0.35) : hex;
  const chipBg = mixHex(hex, '#FFFFFF', 0.8);
  const chipFg = relLum(hex) > 0.45 ? mixHex(hex, '#000000', 0.62) : hex;
  return [light, chipBg, chipFg, dark];
}

function tagClassVariants(tag: string): string[] {
  const v: string[] = [];
  const add = (x: string) => {
    if (x && !v.includes(x)) v.push(x);
  };
  if (!tag.includes('/')) {
    add(tag);
    if (tag.toLowerCase() !== tag) add(tag.toLowerCase());
  } else {
    for (const base of [tag, tag.toLowerCase()]) {
      add(base.replace(/\//g, ''));
      add(base.replace(/\//g, '-'));
      add(base.replace(/\//g, '\\/'));
    }
  }
  return v;
}

function tagHashVariants(tag: string): string[] {
  const v: string[] = [];
  const add = (x: string) => {
    if (x && !v.includes(x)) v.push(x);
  };
  add(tag);
  if (tag.toLowerCase() !== tag) add(tag.toLowerCase());
  if (tag.includes('/')) add(tag.replace(/\//g, '-'));
  return v;
}

function editorSels(tag: string): string[] {
  const out = tagClassVariants(tag).map((c) => `.cm-line:has(.cm-tag-${c})`);
  if (tag.includes('/')) out.push(`.cm-line:has([class*="cm-tag-${tag}"])`);
  for (const h of tagHashVariants(tag)) out.push(`.markdown-rendered p:has(a.tag[href="#${h}"])`);
  return out;
}

function chipSels(tag: string): string[] {
  const out = tagClassVariants(tag).map((c) => `.cm-tag-${c}`);
  if (tag.includes('/')) out.push(`[class*="cm-tag-${tag}"]`);
  for (const h of tagHashVariants(tag)) out.push(`a.tag[href="#${h}"]`);
  return out;
}

/** 每个标签取第一次出现的色槽颜色（跨预设同名标签共用一套颜色） */
function labelColors(presets: TagPresets): Array<{ label: string; color: string }> {
  const map = new Map<string, string>();
  for (const preset of Object.values(presets || {})) {
    for (const slot of ALL_SLOTS) {
      const sl = preset?.[slot];
      if (!sl) continue;
      const label = String(sl.label || '').trim();
      const color = String(sl.color || '').trim().toUpperCase();
      if (!label || !color) continue;
      if (!map.has(label)) map.set(label, color);
    }
  }
  return Array.from(map.entries()).map(([label, color]) => ({ label, color }));
}

export function buildTagCss(presets: TagPresets): string {
  const items = labelColors(presets);
  const lines: string[] = ['/* koodo-sync: tag colors (generated from settings, do not edit) */'];
  for (const { label: tag, color } of items) {
    const [line, chipBg, chipFg, dark] = swatchFor(color);
    const ed = Array.from(new Set(editorSels(tag)));
    const ch = Array.from(new Set(chipSels(tag)));
    lines.push(`/* ${color} → ${tag} */`);
    lines.push(`${ed.join(',\n')} { color: ${line}; }`);
    lines.push(`${ch.join(',\n')} { background: ${chipBg}; color: ${chipFg}; }`);
    lines.push(`${ed.map((x) => '.theme-dark ' + x).join(',\n')} { color: ${dark}; }`);
    lines.push(`${ch.map((x) => '.theme-dark ' + x).join(',\n')} { opacity: .85; }`);
    lines.push('');
  }
  // 每条高亮/批注上方的灰色小字时间（设置 showItemDate 开启时生成进笔记）
  lines.push('/* 条目时间灰色小字 */');
  lines.push('.koodo-item-date { color: var(--text-faint); font-size: 0.84em; line-height: 1.4; margin-bottom: 0.05em; }');
  return lines.join('\n');
}

export const TAG_STYLE_ID = 'koodo-sync-tags';

/** 把生成的标签染色规则注入 / 更新到当前文档（插件自带样式，不依赖库内 CSS 片段） */
export function applyTagCss(presets: TagPresets): string {
  const css = buildTagCss(presets);
  try {
    const doc: any = typeof document !== 'undefined' ? document : (globalThis as any).document;
    if (doc && doc.head && typeof doc.createElement === 'function') {
      let el = doc.getElementById ? doc.getElementById(TAG_STYLE_ID) : null;
      if (!el) {
        el = doc.createElement('style');
        el.id = TAG_STYLE_ID;
        el.setAttribute('data-koodo-sync', 'tag-css');
        doc.head.appendChild(el);
      }
      el.textContent = css;
    }
  } catch (e) {
    console.error('[koodo-sync] inject tag css failed:', e);
  }
  return css;
}

export function removeTagCss(): void {
  try {
    const doc: any = typeof document !== 'undefined' ? document : (globalThis as any).document;
    const el = doc && doc.getElementById ? doc.getElementById(TAG_STYLE_ID) : null;
    if (el && el.parentNode) el.parentNode.removeChild(el);
  } catch (e) {
    // ignore
  }
}
