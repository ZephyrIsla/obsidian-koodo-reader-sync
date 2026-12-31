import * as fs from 'fs';
import * as path from 'path';
import type { LanguageSetting } from './i18n';

/** 标签预设：预设名 → { 高亮底色 hex → 末尾标签 } */
export type TagPresets = Record<string, Record<string, string>>;

export const DEFAULT_TAG_PRESETS: TagPresets = {
  semantic: {
    '#FEF3CD': 'Reasoning',
    '#CDE9FA': 'Concept',
    '#CEFACD': 'Example',
    '#F3C9C9': 'Claim',
  },
  color: {
    '#FEF3CD': 'c/yellow',
    '#CDE9FA': 'c/blue',
    '#CEFACD': 'c/green',
    '#F3C9C9': 'c/red',
  },
};

export type ShelfViewMode = 'cover' | 'card' | 'list';
export type ShelfSortKey = 'progress' | 'recent' | 'name';
export type ShelfSortOrder = 'asc' | 'desc';
/** 复制块链接时链接别名的拼法（见 README） */
export type LinkAliasMode = 'none' | 'file-heading' | 'book-file-heading' | 'heading';
/** 颗粒度变更 / 删章后的废弃文件去向：系统回收站（默认）/ 库内 .trash/koodo-sync */
export type TrashMode = 'recycle' | 'vault';

export interface KoodoSyncSettings {
  language: LanguageSetting;
  /** Calibre 可执行文件或安装目录；空 = 自动检测 */
  calibrePath: string;
  /** Koodo 数据目录（包含 config/ book/ cover/） */
  koodoDir: string;
  /** 库内相对输出目录 */
  outDir: string;
  /** 默认拆到第几级标题 */
  depth: number;
  /** 无内容但有子节点的连接章节：是否也建（只有 frontmatter 的）空文件 */
  createEmptyConnector: boolean;
  /** 无子节点且无内容的空章节：是否也建空文件 */
  createEmptyLeaf: boolean;
  /** 每条标注末尾写 ^k-<key> 块 ID（用于跳转到笔记对应段落 / 复制块链接与块引用）；默认开 */
  blockIds: boolean;
  /** 引文和笔记之间空一行（默认关：紧挨着同一段落，块 ID 在笔记末尾；开：分两段，块 ID 在引文末尾） */
  noteBlankLine: boolean;
  /** 手改过的文件：Koodo 有新内容时只追加新增条目、不覆盖已有文字（默认开） */
  appendToEdited: boolean;
  /** 复制块链接的别名模式；默认 'book-file-heading'（书名-文件名-最近的父标题） */
  linkAliasMode: LinkAliasMode;
  /** 文件名是否替换原书序列名并加编号前缀（默认开；关掉用原书标题、不加编号） */
  filenameNumbering: boolean;
  /** 颗粒度变更后的废弃文件去向；默认 'recycle'（系统回收站） */
  trashMode: TrashMode;
  tagPreset: string;
  tagPresets: TagPresets;
  autoSync: boolean;
  syncIntervalValue: number;
  syncIntervalUnit: 'min' | 'h';
  /** 书架视图上次选的展示方式（封面 / 卡片 / 列表） */
  shelfView: ShelfViewMode;
  /** 书架全局排序字段（书架与高亮/笔记页的图书筛选面板共用） */
  shelfSort: ShelfSortKey;
  /** 书架全局排序方向 */
  shelfSortOrder: ShelfSortOrder;
  /** 最近一次同步完成的时间（ISO 字符串）；空 = 从未同步 */
  lastSyncAt: string;
  /** 可选：库内「总索引页」路径，填了书架顶部才显示打开按钮 */
  indexPage: string;
}

export const DEFAULT_SETTINGS: KoodoSyncSettings = {
  language: 'auto',
  calibrePath: '',
  koodoDir: '',
  outDir: 'Learning/A.Books Contect&Notes',
  depth: 1,
  createEmptyConnector: true,
  createEmptyLeaf: false,
  blockIds: true,
  noteBlankLine: false,
  appendToEdited: true,
  linkAliasMode: 'book-file-heading',
  filenameNumbering: true,
  trashMode: 'recycle',
  tagPreset: 'semantic',
  tagPresets: DEFAULT_TAG_PRESETS,
  autoSync: false,
  syncIntervalValue: 30,
  syncIntervalUnit: 'min',
  shelfView: 'cover',
  shelfSort: 'progress',
  shelfSortOrder: 'desc',
  lastSyncAt: '',
  indexPage: '',
};

export function clonePresets(p: TagPresets): TagPresets {
  const out: TagPresets = {};
  for (const [name, map] of Object.entries(p || {})) {
    out[name] = { ...(map || {}) };
  }
  return out;
}

/**
 * 解析设置页里「标签预设（进阶 JSON）」的文本。
 * 结构必须是 预设名 → { "#RRGGBB": "标签" }；任何一项不合法都返回 null（整体不保存）。
 */
export function parseTagPresets(text: string): TagPresets | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: TagPresets = {};
  for (const [name, map] of Object.entries(raw as Record<string, unknown>)) {
    const pname = String(name).trim();
    if (!pname || !map || typeof map !== 'object' || Array.isArray(map)) return null;
    const m: Record<string, string> = {};
    for (const [color, label] of Object.entries(map as Record<string, unknown>)) {
      if (typeof label !== 'string' || !label.trim()) return null;
      const hex = String(color).trim().toUpperCase();
      if (!/^#[0-9A-F]{6}$/.test(hex)) return null;
      m[hex] = label.trim();
    }
    if (!Object.keys(m).length) return null;
    out[pname] = m;
  }
  return Object.keys(out).length ? out : null;
}

/** 把 data.json 里的原始值收敛成合法设置（缺字段、坏字段都回退默认）。 */
export function normalizeSettings(raw: any): KoodoSyncSettings {
  const r = raw && typeof raw === 'object' ? raw : {};
  const presets = typeof r.tagPresets === 'object' && r.tagPresets
    ? parseTagPresets(JSON.stringify(r.tagPresets)) || clonePresets(DEFAULT_TAG_PRESETS)
    : clonePresets(DEFAULT_TAG_PRESETS);
  let preset = typeof r.tagPreset === 'string' ? r.tagPreset : DEFAULT_SETTINGS.tagPreset;
  if (!presets[preset]) preset = Object.keys(presets)[0] || 'semantic';
  const lang: LanguageSetting = r.language === 'zh-cn' || r.language === 'en' || r.language === 'auto'
    ? r.language
    : 'auto';
  let depth = Number(r.depth);
  if (!Number.isFinite(depth)) depth = DEFAULT_SETTINGS.depth;
  depth = Math.max(1, Math.min(6, Math.round(depth)));
  let interval = Number(r.syncIntervalValue);
  if (!Number.isFinite(interval)) interval = DEFAULT_SETTINGS.syncIntervalValue;
  interval = Math.max(1, Math.min(10080, Math.round(interval)));
  return {
    language: lang,
    calibrePath: typeof r.calibrePath === 'string' ? r.calibrePath.trim() : '',
    koodoDir: normalizeKoodoDir(typeof r.koodoDir === 'string' ? r.koodoDir : ''),
    outDir: typeof r.outDir === 'string' && r.outDir.trim() ? r.outDir.trim() : DEFAULT_SETTINGS.outDir,
    depth,
    createEmptyConnector:
      r.createEmptyConnector !== undefined
        ? !!r.createEmptyConnector
        : r.createEmpty !== undefined
          ? !!r.createEmpty
          : true,
    createEmptyLeaf: r.createEmptyLeaf !== undefined ? !!r.createEmptyLeaf : !!r.createEmpty,
    blockIds: r.blockIds === undefined ? true : !!r.blockIds,
    noteBlankLine: !!r.noteBlankLine,
    appendToEdited: r.appendToEdited === undefined ? true : !!r.appendToEdited,
    linkAliasMode:
      r.linkAliasMode === 'none' || r.linkAliasMode === 'file-heading' || r.linkAliasMode === 'heading'
        ? r.linkAliasMode
        : 'book-file-heading',
    filenameNumbering: r.filenameNumbering === undefined ? true : !!r.filenameNumbering,
    trashMode: r.trashMode === 'vault' ? 'vault' : 'recycle',
    tagPreset: preset,
    tagPresets: presets,
    autoSync: !!r.autoSync,
    syncIntervalValue: interval,
    syncIntervalUnit: r.syncIntervalUnit === 'h' ? 'h' : 'min',
    shelfView: r.shelfView === 'card' || r.shelfView === 'list' || r.shelfView === 'cover' ? r.shelfView : 'cover',
    shelfSort: r.shelfSort === 'name' ? 'name' : r.shelfSort === 'recent' ? 'recent' : 'progress',
    shelfSortOrder: r.shelfSortOrder === 'asc' ? 'asc' : 'desc',
    lastSyncAt: typeof r.lastSyncAt === 'string' ? r.lastSyncAt.trim() : '',
    indexPage: typeof r.indexPage === 'string' ? r.indexPage.trim() : '',
  };
}

function exists(p: string): boolean {
  try {
    return fs.existsSync(p);
  } catch (e) {
    return false;
  }
}

/**
 * 用户可能填 Koodo 数据目录，也可能填了里面的 config 目录；统一成含 config/ 的那一层。
 */
export function normalizeKoodoDir(input: string): string {
  let p = (input || '').trim().replace(/^["']+|["']+$/g, '');
  if (!p) return '';
  const clean = p.replace(/[\\/]+$/, '');
  if (!clean) return '';
  if (exists(path.join(clean, 'config', 'notes.db'))) return path.normalize(clean);
  if (exists(path.join(clean, 'notes.db'))) return path.normalize(path.dirname(clean));
  return clean;
}

export function koodoDirLooksValid(dir: string): boolean {
  const d = normalizeKoodoDir(dir);
  return !!d && exists(path.join(d, 'config', 'notes.db'));
}

const WIN_RESERVED = new Set<string>([
  'con', 'prn', 'aux', 'nul',
  ...Array.from({ length: 9 }, (_, i) => `com${i + 1}`),
  ...Array.from({ length: 9 }, (_, i) => `lpt${i + 1}`),
]);

/**
 * 与 koodo2ob.py 的 safe_name() 保持一致：
 * 非法文件名字符换空格、压缩空白、截到 80 字符、Windows 保留名加下划线、空名兜底。
 * 用来算每本书的输出子文件夹名（outDir/<safeName(书名)>）。
 */
export function safeName(input: string, limit = 80): string {
  let s = String(input || '').replace(/[\\/:*?"<>|\r\n\t]/g, ' ').trim();
  s = s.replace(/\s+/g, ' ');
  s = s.slice(0, limit).replace(/[ .]+$/g, '');
  if (!s) return '未命名';
  if (WIN_RESERVED.has(s.toLowerCase())) s = '_' + s;
  return s;
}
