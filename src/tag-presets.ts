/**
 * 标签预设（管理「字体颜色」）+ Koodo 样式/颜色 → 色槽映射。
 *
 * 每套预设 8 个色槽：
 *   背景高亮（Koodo 淡色系）：bgRed / bgYellow / bgGreen / bgBlue
 *   线条（下划线 / 波浪线共用的鲜艳色系，用作字体颜色时默认取同色系柔和版）：
 *     lineRed / lineOrange / lineGreen / lineBlue
 * 每个色槽有 `color`（字体颜色 / 色点颜色，可用调色板改）与 `label`（语义标签名，可空 = 不打标签）。
 * 最多 4 套（默认 semantic / color 两套）。
 */
export const MAX_TAG_PRESETS = 4;

export type TagSlotKey =
  | 'bgRed'
  | 'bgYellow'
  | 'bgGreen'
  | 'bgBlue'
  | 'lineRed'
  | 'lineOrange'
  | 'lineGreen'
  | 'lineBlue';

export interface TagSlot {
  color: string;
  label: string;
}

export type TagPreset = Record<TagSlotKey, TagSlot>;
export type TagPresets = Record<string, TagPreset>;

export const BG_SLOTS: TagSlotKey[] = ['bgRed', 'bgYellow', 'bgGreen', 'bgBlue'];
export const LINE_SLOTS: TagSlotKey[] = ['lineRed', 'lineOrange', 'lineGreen', 'lineBlue'];
export const ALL_SLOTS: TagSlotKey[] = [...BG_SLOTS, ...LINE_SLOTS];

/**
 * 背景高亮（Koodo 淡色系）默认字体颜色：沿用旧 CSS 片段（koodo-高亮.css / CSS_SWATCH）的「背景色 → 整行深色文字」映射，
 * 保证在浅色底上可读：#F3C9C9→#8C2121、#FEF3CD→#8C7421、#CEFACD→#396A26、#CDE9FA→#21648C。
 * 线条体系（下划线/波浪线共用鲜艳色系）默认取同色系柔和深色版。
 */
export const DEFAULT_SLOT_COLORS: Record<TagSlotKey, string> = {
  bgRed: '#8C2121',
  bgYellow: '#8C7421',
  bgGreen: '#396A26',
  bgBlue: '#21648C',
  lineRed: '#C0392B',
  lineOrange: '#B9770E',
  lineGreen: '#1E8449',
  lineBlue: '#2471A3',
};

/** 0.8.0 误把背景淡色本身当成默认字体颜色；读到这些旧默认值时自动迁回新的深色默认 */
const LEGACY_BG_DEFAULT_COLORS: Partial<Record<TagSlotKey, string>> = {
  bgRed: '#F3C9C9',
  bgYellow: '#FEF3CD',
  bgGreen: '#CEFACD',
  bgBlue: '#CDE9FA',
};

export const DEFAULT_TAG_PRESETS: TagPresets = {
  semantic: {
    bgRed: { color: '#8C2121', label: 'Claim' },
    bgYellow: { color: '#8C7421', label: 'Reasoning' },
    bgGreen: { color: '#396A26', label: 'Example' },
    bgBlue: { color: '#21648C', label: 'Concept' },
    lineRed: { color: '#C0392B', label: 'Claim' },
    lineOrange: { color: '#B9770E', label: 'Reasoning' },
    lineGreen: { color: '#1E8449', label: 'Example' },
    lineBlue: { color: '#2471A3', label: 'Concept' },
  },
  color: {
    bgRed: { color: '#8C2121', label: 'c/r' },
    bgYellow: { color: '#8C7421', label: 'c/y' },
    bgGreen: { color: '#396A26', label: 'c/g' },
    bgBlue: { color: '#21648C', label: 'c/b' },
    lineRed: { color: '#C0392B', label: 'c/r' },
    lineOrange: { color: '#B9770E', label: 'c/y' },
    lineGreen: { color: '#1E8449', label: 'c/g' },
    lineBlue: { color: '#2471A3', label: 'c/b' },
  },
};

/** 旧版 Koodo 颜色 hex → 新色槽（含旧版别名） */
const BG_HEX_TO_SLOT: Record<string, TagSlotKey> = {
  '#F3C9C9': 'bgRed',
  '#FEF3CD': 'bgYellow',
  '#FBFACC': 'bgYellow',
  '#CEFACD': 'bgGreen',
  '#CDE9FA': 'bgBlue',
};
const LINE_HEX_TO_SLOT: Record<string, TagSlotKey> = {
  '#FF0000': 'lineRed',
  '#FF9900': 'lineOrange',
  '#2EFF2E': 'lineGreen',
  '#60A5FA': 'lineBlue',
  '#0000FF': 'lineBlue',
  '#000080': 'lineBlue',
};
/** 标签色槽的默认标签（用于旧格式迁移/新槽补齐） */
const DEFAULT_LABELS: TagPresets = DEFAULT_TAG_PRESETS;

const HEX_RE = /^#[0-9A-Fa-f]{6}$/;
const LABEL_RE = /^[A-Za-z0-9_/-]*$/;

export function isSlotKey(k: string): k is TagSlotKey {
  return (ALL_SLOTS as string[]).includes(k);
}

export function normalizeHex(v: unknown, fallback: string): string {
  const s = String(v || '').trim().toUpperCase();
  return HEX_RE.test(s) ? s : fallback;
}

export function clonePresets(p: TagPresets): TagPresets {
  const out: TagPresets = {};
  for (const [name, preset] of Object.entries(p || {})) {
    const slots = {} as TagPreset;
    for (const k of ALL_SLOTS) {
      const sl = (preset || ({} as any))[k] || DEFAULT_TAG_PRESETS.semantic[k];
      slots[k] = { color: normalizeHex(sl.color, DEFAULT_SLOT_COLORS[k]), label: String(sl.label || '').trim() };
    }
    out[name] = slots;
  }
  return out;
}

function defaultPresetFor(name: string): TagPreset {
  const base = DEFAULT_TAG_PRESETS[name] || DEFAULT_TAG_PRESETS.semantic;
  return clonePresets({ [name]: base })[name];
}

/** 判断一个预设是不是新版 8 色槽结构（全部是 8 个槽 key） */
function looksNewPreset(map: any): boolean {
  if (!map || typeof map !== 'object' || Array.isArray(map)) return false;
  const keys = Object.keys(map);
  return keys.length > 0 && keys.every((k) => isSlotKey(k));
}

/**
 * 把任意形态（新版 8 色槽 / 旧版 hex→label）的预设原始对象规范化成新结构。
 * 旧版 preset（bg 4 色）会迁移到 bg 槽；line 槽继承同色系标签 + 线条默认色。
 */
export function normalizePreset(name: string, raw: any): TagPreset | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const base = defaultPresetFor(name);
  const out = {} as TagPreset;
  if (looksNewPreset(raw)) {
    for (const k of ALL_SLOTS) {
      const sl = raw[k] && typeof raw[k] === 'object' ? raw[k] : {};
      const label = typeof sl.label === 'string' ? sl.label.trim() : '';
      if (label && !LABEL_RE.test(label)) return null;
      let color = normalizeHex(sl.color, DEFAULT_SLOT_COLORS[k]);
      // 0.8.0 的淡色默认值 → 迁回旧 CSS 的深色可读默认（用户主动选的其他颜色不动）
      if (LEGACY_BG_DEFAULT_COLORS[k] && color === LEGACY_BG_DEFAULT_COLORS[k]) color = DEFAULT_SLOT_COLORS[k];
      out[k] = {
        color,
        label: label || base[k].label,
      };
    }
    return out;
  }
  // 旧格式：{ '#FEF3CD': 'Reasoning', ... }
  // 旧版 color 预设的默认标签（c/yellow 等）改名为简洁的 c/r,c/y,c/g,c/b
  const OLD_COLOR_LABEL: Record<string, string> = {
    'c/yellow': 'c/y', 'c/blue': 'c/b', 'c/green': 'c/g', 'c/red': 'c/r', 'c/pink': 'c/r',
  };
  const entries: Array<[string, string]> = [];
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v !== 'string') return null;
    const hex = String(k).trim().toUpperCase();
    let label = v.trim();
    if (name === 'color' && OLD_COLOR_LABEL[label]) label = OLD_COLOR_LABEL[label];
    if (!HEX_RE.test(hex)) return null;
    if (label && !LABEL_RE.test(label)) return null;
    entries.push([hex, label]);
  }
  if (!entries.length) return null;
  // 先按默认色槽填色；标签从旧条目录入
  for (const k of ALL_SLOTS) out[k] = { color: DEFAULT_SLOT_COLORS[k], label: base[k].label };
  const oldBgLabels: Partial<Record<'red' | 'yellow' | 'green' | 'blue', string>> = {};
  for (const [hex, label] of entries) {
    const bslot = BG_HEX_TO_SLOT[hex];
    const lslot = LINE_HEX_TO_SLOT[hex];
    if (bslot) {
      out[bslot] = { color: DEFAULT_SLOT_COLORS[bslot], label };
      const fam = bslot.slice(2).toLowerCase() as 'red' | 'yellow' | 'green' | 'blue';
      oldBgLabels[fam] = label;
    } else if (lslot) {
      out[lslot] = { ...out[lslot], label };
    } else {
      // 未知的自定义 hex：归到背景最近色，保留颜色与标签
      const near = nearestSlot('background', hex);
      out[near] = { color: hex, label };
    }
  }
  // 旧格式常见：只配了背景 4 色 → line 槽沿用同色系标签（semantic 默认本来就是这样，自定义预设也照此）
  if (entries.some(([hex]) => !!BG_HEX_TO_SLOT[hex]) && !entries.some(([hex]) => !!LINE_HEX_TO_SLOT[hex])) {
    for (const [fam, bgSlot] of [
      ['red', 'bgRed'],
      ['yellow', 'bgYellow'],
      ['green', 'bgGreen'],
      ['blue', 'bgBlue'],
    ] as Array<['red' | 'yellow' | 'green' | 'blue', TagSlotKey]>) {
      const target: TagSlotKey = fam === 'yellow' ? 'lineOrange' : (`line${fam[0].toUpperCase()}${fam.slice(1)}` as TagSlotKey);
      if (oldBgLabels[fam] !== undefined) out[target] = { ...out[target], label: oldBgLabels[fam] as string };
    }
  }
  return out;
}

export function normalizeTagPresets(raw: any, max = MAX_TAG_PRESETS): TagPresets | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: TagPresets = {};
  const names = Object.keys(raw).slice(0, max);
  for (const name of names) {
    const pname = String(name).trim();
    if (!pname) continue;
    const n = normalizePreset(pname, raw[name]);
    if (n) out[pname] = n;
  }
  return Object.keys(out).length ? out : null;
}

/**
 * 解析设置页里「标签预设（JSON）」文本（兼容旧 hex→label 与新版 8 色槽结构）。
 */
export function parseTagPresets(text: string): TagPresets | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return null;
  }
  return normalizeTagPresets(raw);
}

// ------------------------------------------------------------ 样式 / 颜色 → 色槽

export function hexToRgb(hex: string): [number, number, number] {
  const h = String(hex || '').replace('#', '').trim();
  const s = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  if (!/^[0-9A-Fa-f]{6}$/.test(s)) return [128, 128, 128];
  return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const p = (x: number) => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, '0').toUpperCase();
  return '#' + p(r) + p(g) + p(b);
}

export function mixHex(a: string, b: string, t: number): string {
  const [r1, g1, b1] = hexToRgb(a);
  const [r2, g2, b2] = hexToRgb(b);
  return rgbToHex(r1 + (r2 - r1) * t, g1 + (g2 - g1) * t, b1 + (b2 - b1) * t);
}

export function normalizeStyle(style: unknown): 'background' | 'underline' | 'wavy' | 'strikethrough' {
  const s = String(style || '').trim().toLowerCase();
  if (s === 'underline' || s === 'wavy' || s === 'strikethrough') return s;
  return 'background';
}

function nearestSlot(style: string, hexIn: string): TagSlotKey {
  const isBg = normalizeStyle(style) === 'background';
  const slots = isBg ? BG_SLOTS : LINE_SLOTS;
  const hex = String(hexIn || '').toUpperCase();
  const table = isBg ? BG_HEX_TO_SLOT : LINE_HEX_TO_SLOT;
  if (table[hex]) return table[hex];
  const [r, g, b] = hexToRgb(hex);
  let best = slots[0];
  let bestD = Infinity;
  const defaults: Record<string, string> = isBg
    ? { bgRed: '#F3C9C9', bgYellow: '#FEF3CD', bgGreen: '#CEFACD', bgBlue: '#CDE9FA' }
    : { lineRed: '#FF0000', lineOrange: '#FF9900', lineGreen: '#2EFF2E', lineBlue: '#60A5FA' };
  for (const s of slots) {
    const [r2, g2, b2] = hexToRgb(defaults[s]);
    const d = (r - r2) ** 2 + (g - g2) ** 2 + (b - b2) ** 2;
    if (d < bestD) {
      bestD = d;
      best = s;
    }
  }
  return best;
}

/** Koodo 记录的 (style, color) → 预设色槽 key */
export function slotKeyFor(style: unknown, color: unknown): TagSlotKey {
  return nearestSlot(normalizeStyle(style), String(color || '').toUpperCase());
}

/** 字体颜色通道开关对应：只有 Koodo 样式命中当前设置，且预设色槽有标签时才有语义标签 */
export function semanticLabelFor(
  preset: TagPreset | undefined,
  style: unknown,
  color: unknown,
  colorStyle: string
): string {
  if (!preset || !colorStyle || colorStyle === 'off') return '';
  const st = normalizeStyle(style);
  if (st === 'strikethrough' || st !== colorStyle) return '';
  const slot = slotKeyFor(st, color);
  const label = String(preset[slot]?.label || '').trim();
  return label;
}

export function semanticColorFor(
  preset: TagPreset | undefined,
  style: unknown,
  color: unknown,
  colorStyle: string
): string {
  if (!preset || !colorStyle || colorStyle === 'off') return '';
  const st = normalizeStyle(style);
  if (st === 'strikethrough' || st !== colorStyle) return '';
  return normalizeHex(preset[slotKeyFor(st, color)]?.color, DEFAULT_SLOT_COLORS[slotKeyFor(st, color)]);
}

export interface PresetEntry {
  color: string;
  label: string;
}

/** 当前字体颜色样式对应的一组色槽（红/黄/绿/蓝 或 红/橙/绿/蓝），按顺序去重 */
export function presetEntries(preset: TagPreset | undefined, colorStyle: string): PresetEntry[] {
  if (!preset || !colorStyle || colorStyle === 'off') return [];
  const slots = colorStyle === 'background' ? BG_SLOTS : LINE_SLOTS;
  const out: PresetEntry[] = [];
  const seen = new Set<string>();
  for (const s of slots) {
    const sl = preset[s];
    if (!sl) continue;
    const label = String(sl.label || '').trim();
    if (!label || seen.has(label)) continue;
    seen.add(label);
    out.push({ color: normalizeHex(sl.color, DEFAULT_SLOT_COLORS[s]), label });
  }
  return out;
}

export function presetTagList(preset: TagPreset | undefined, colorStyle: string): string[] {
  return presetEntries(preset, colorStyle).map((e) => e.label);
}

/** 原生 Obsidian 彩色高亮：在 `==…==` 文字前加彩色圆点（字体颜色通道不改这个） */
export function highlightDotFor(style: unknown, color: unknown): string {
  const slot = slotKeyFor(style, color);
  if (slot === 'bgRed' || slot === 'lineRed') return '🔴';
  if (slot === 'bgYellow') return '🟡';
  if (slot === 'lineOrange') return '🟠';
  if (slot === 'bgGreen' || slot === 'lineGreen') return '🟢';
  if (slot === 'bgBlue' || slot === 'lineBlue') return '🔵';
  return '';
}
