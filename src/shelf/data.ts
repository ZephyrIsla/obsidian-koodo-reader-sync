import type { CatalogBook, CatalogResult } from '../sync';
import type { ShelfSortKey, ShelfSortOrder, ShelfViewMode } from '../settings-data';

export type BookStatus = 'new' | 'synced' | 'dirty' | 'edited' | 'empty';
export type StatusFilter = 'all' | BookStatus;
export type SortKey = ShelfSortKey;
export type SortOrder = ShelfSortOrder;
export type { ShelfViewMode };
/** 我的笔记 / 我的高亮 / 我的标注（汇总）是独立的 Koodo 风格列表页；全部图书 / 书架才是书籍视图 */
export type ShelfNav =
  | { type: 'all' }
  | { type: 'annotations' }
  | { type: 'highlights' }
  | { type: 'notes' }
  | { type: 'shelf'; name: string };

export interface ShelfBook extends CatalogBook {
  key: string;
  name: string;
  author: string;
  format: string;
  progress: number;
  /** 在 Koodo recentBooks（最近阅读）里的序号，0 = 最近；-1 = 不在列表里 */
  recentRank: number;
  shelves: string[];
  notes: number;
  annotations: number;
  /** 纯高亮条数（notes == ''） */
  highlightCount: number;
  /** 批注条数（notes 非空） */
  noteCount: number;
  chapters: number;
  cover: string;
  imported: boolean;
  dirty: boolean;
  editedFiles: number;
  missingFiles: number;
  lockedFiles: number;
  fileCount: number;
  importedAt: string;
  target: string;
  lastKey: string;
}

export interface ShelfOrderEntry {
  name: string;
  total: number;
}

export interface ShelfCatalog extends Omit<CatalogResult, 'books'> {
  books: ShelfBook[];
  shelfOrder?: ShelfOrderEntry[];
}

export interface ShelfNavCounts {
  /** Koodo 书库里的全部图书（含没有任何高亮的） */
  all: number;
  highlights: number;
  /** 带批注（写了笔记）的书 */
  notes: number;
  /** 我的标注 = 高亮 + 笔记汇总条数（面板里显示的全部条目） */
  annotations: number;
  /** 只包含至少有一本带标注书的 Koodo 书架，顺序跟 Koodo 一致 */
  shelves: Array<{ name: string; count: number; total: number }>;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : v == null ? '' : String(v);
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function strList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x) : [];
}

/** 把 --catalog 的原始 JSON 收敛成带默认值的 ShelfCatalog（缺字段也不崩） */
export function normalizeCatalog(raw: any): ShelfCatalog {
  const r = raw && typeof raw === 'object' ? raw : {};
  const books: ShelfBook[] = (Array.isArray(r.books) ? r.books : []).map((b: any) => ({
    ...b,
    key: str(b?.key),
    name: str(b?.name) || 'Untitled',
    author: str(b?.author),
    format: str(b?.format).toLowerCase(),
    progress: num(b?.progress),
    recentRank: Number.isFinite(Number(b?.recentRank)) ? Number(b?.recentRank) : -1,
    shelves: strList(b?.shelves),
    notes: num(b?.notes),
    annotations: num(b?.annotations),
    highlightCount: num(b?.highlightCount),
    noteCount: num(b?.noteCount),
    chapters: num(b?.chapters),
    cover: str(b?.cover),
    imported: !!b?.imported,
    dirty: !!b?.dirty,
    editedFiles: num(b?.editedFiles),
    missingFiles: num(b?.missingFiles),
    lockedFiles: num(b?.lockedFiles),
    fileCount: num(b?.fileCount),
    importedAt: str(b?.importedAt),
    target: str(b?.target),
    lastKey: str(b?.lastKey),
  }));
  const shelfOrder: ShelfOrderEntry[] = Array.isArray(r.shelfOrder)
    ? r.shelfOrder
        .filter((s: any) => s && typeof s.name === 'string')
        .map((s: any) => ({ name: s.name, total: num(s.total) }))
    : [];
  return {
    ...r,
    ok: r.ok !== false,
    count: books.length,
    notesTotal: num(r.notesTotal),
    books,
    shelfOrder,
  };
}

function annotated(b: ShelfBook): boolean {
  return b.notes > 0;
}

/** 左侧导航的计数：我的高亮 / 我的收藏 / 每个含带标注书的 Koodo 书架 */
export function navCounts(cat: ShelfCatalog): ShelfNavCounts {
  const books = cat.books || [];
  const order: ShelfOrderEntry[] = [];
  const seen = new Set<string>();
  for (const s of cat.shelfOrder || []) {
    if (!seen.has(s.name)) {
      seen.add(s.name);
      order.push(s);
    }
  }
  // 没有 shelfOrder（旧版桥接）时，按书里出现的顺序兜底
  for (const b of books) {
    for (const name of b.shelves || []) {
      if (!seen.has(name)) {
        seen.add(name);
        order.push({ name, total: 0 });
      }
    }
  }
  const counts = new Map<string, number>();
  let highlights = 0;
  let notes = 0;
  let bookCount = 0;
  for (const b of books) {
    // 书架只收有高亮 / 笔记的书（Koodo 里 0 标注的书不进这个插件）
    if (!annotated(b)) continue;
    bookCount += 1;
    // 导航数量徽章：我的高亮 = 高亮条数，我的笔记 = 批注条数（不是书的数量）
    highlights += b.highlightCount || 0;
    notes += b.noteCount || 0;
    for (const name of b.shelves || []) counts.set(name, (counts.get(name) || 0) + 1);
  }
  const shelves: ShelfNavCounts['shelves'] = [];
  for (const s of order) {
    const count = counts.get(s.name) || 0;
    if (count <= 0) continue;
    shelves.push({ name: s.name, count, total: Math.max(s.total || 0, count) });
  }
  return { all: bookCount, highlights, notes, annotations: highlights + notes, shelves };
}

/** 书在书架上的状态（决定状态标签与筛选归类） */
export function statusOf(book: ShelfBook): BookStatus {
  if ((book.notes || 0) <= 0) return 'empty';
  if ((book.editedFiles || 0) > 0) return 'edited';
  if (!book.imported) return 'new';
  if (book.dirty) return 'dirty';
  return 'synced';
}

/** 阅读进度：0 → ''（界面显示 New），否则两位小数 + % */
export function progressText(progress: number): string {
  const p = Number(progress);
  if (!Number.isFinite(p) || p <= 0) return '';
  return p.toFixed(2) + '%';
}

function matchesNav(book: ShelfBook, nav: ShelfNav): boolean {
  // 全部图书 = 有高亮或笔记的书（不是 Koodo 书库里的全部 910 本）
  if (nav.type === 'all') return annotated(book);
  if (nav.type === 'annotations') return annotated(book);
  if (nav.type === 'highlights') return annotated(book);
  if (nav.type === 'notes') return (book.annotations || 0) > 0;
  return (book.shelves || []).includes(nav.name);
}

function matchesQuery(book: ShelfBook, tokens: string[]): boolean {
  if (!tokens.length) return true;
  const hay = `${book.name} ${book.author || ''}`.toLowerCase();
  return tokens.every((tk) => hay.includes(tk));
}

export function compareName(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

export interface FilterOptions {
  nav: ShelfNav;
  query?: string;
  status?: StatusFilter;
  sort?: SortKey;
  order?: SortOrder;
}

/** 导航 → 搜索 → 状态筛选 → 排序（纯函数，便于无头测试） */
export function visibleBooks(books: ShelfBook[], opts: FilterOptions): ShelfBook[] {
  const tokens = String(opts.query || '')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  const status = opts.status || 'all';
  const sort = opts.sort || 'progress';
  const order = opts.order === 'asc' ? 'asc' : 'desc';
  const out = books.filter((b) => {
    if (!matchesNav(b, opts.nav)) return false;
    if (!matchesQuery(b, tokens)) return false;
    if (status !== 'all' && statusOf(b) !== status) return false;
    return true;
  });
  out.sort((a, b) => {
    if (sort === 'name') {
      const cmp = compareName(a.name, b.name);
      return order === 'asc' ? cmp : -cmp;
    }
    if (sort === 'recent') {
      const ar = Number.isFinite(a.recentRank) ? a.recentRank : -1;
      const br = Number.isFinite(b.recentRank) ? b.recentRank : -1;
      if (ar < 0 && br < 0) return compareName(a.name, b.name);
      if (ar < 0) return 1;
      if (br < 0) return -1;
      const cmp = ar - br; // rank 0 = 最近阅读
      return order === 'asc' ? -cmp : cmp;
    }
    const dp = (a.progress || 0) - (b.progress || 0);
    if (Math.abs(dp) > 1e-9) return order === 'asc' ? dp : -dp;
    return compareName(a.name, b.name);
  });
  return out;
}

/** 封面占位用：书名首字符（正确处理代理对） */
export function initialOf(name: string): string {
  const chars = Array.from(String(name || '').trim());
  const ch = chars[0] || '?';
  return /[a-z]/.test(ch) ? ch.toUpperCase() : ch;
}

/**
 * 从已生成章节笔记的 frontmatter 里解析 `up` 指向的 Detail 页链接目标。
 * 支持：
 *   up:
 *     - "[[Learning/B.Books Details/书名]]"
 *   up: "[[...]]"   /  up: ["[[...]]"]
 * 找不到返回 ''。
 */
export function parseUpTarget(text: string): string {
  const src = String(text || '').replace(/^\uFEFF/, '');
  const fm = src.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!fm) return '';
  const lines = fm[1].split(/\r?\n/);
  const i = lines.findIndex((l) => /^up:\s*(.*)$/.test(l));
  if (i < 0) return '';
  let chunk = lines[i].replace(/^up:\s*/, '');
  for (let j = i + 1; j < lines.length; j++) {
    const l = lines[j];
    if (/^[ \t-]/.test(l) && l.trim()) chunk += ' ' + l.trim();
    else break;
  }
  const m = chunk.match(/\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/);
  return m ? m[1].trim() : '';
}

/** ISO 时间 → 本地 `YYYY-MM-DD HH:mm`；无效返回 '' */
export function formatLocalTime(iso: string): string {
  const d = new Date(String(iso || ''));
  if (!iso || isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
