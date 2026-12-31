import type { TocNode, TocResponse } from '../sync';
import type { NoteItem } from './data';

/** 笔记面板用的轻量章节目录节点（由 --toc 的树裁剪而来，和详情页 / 生成文件同一棵树） */
export interface ChapterNode {
  path: string;
  idx: number;
  level: number;
  title: string;
  num: string;
  rest: string;
  /** 父章节点 path（顶层为空字符串） */
  parentPath: string;
  children: ChapterNode[];
}

export interface ChapterMap {
  tree: ChapterNode[];
  byPath: Map<string, ChapterNode>;
  /** noteKey → 目录节点 path */
  keyPaths: Record<string, string>;
  /** 先序遍历的 path 列表（排序 / 分组用） */
  order: string[];
}

function convertNode(n: TocNode, map: ChapterMap, parentPath: string): ChapterNode {
  const c: ChapterNode = {
    path: String(n.path || ''),
    idx: Number(n.idx) || map.order.length + 1,
    level: Number(n.level) || 1,
    title: String(n.title || ''),
    num: String(n.num || ''),
    rest: String(n.rest || ''),
    parentPath,
    children: [],
  };
  map.byPath.set(c.path, c);
  map.order.push(c.path);
  c.children = (n.children || []).map((ch) => convertNode(ch, map, c.path));
  return c;
}

/** 由 --toc 返回的树 + keyPaths 建 ChapterMap */
export function buildChapterMap(toc: Pick<TocResponse, 'tree' | 'keyPaths'>): ChapterMap {
  const map: ChapterMap = { tree: [], byPath: new Map(), keyPaths: { ...(toc.keyPaths || {}) }, order: [] };
  map.tree = (toc.tree || []).map((n) => convertNode(n, map, ''));
  return map;
}

/** 拿不到目录时的兜底：按笔记自带的 Koodo chapter 名做一层平铺章节 */
export function buildFallbackChapterMap(notes: NoteItem[], bookKey: string, unchaptered: string): ChapterMap {
  const map: ChapterMap = { tree: [], byPath: new Map(), keyPaths: {}, order: [] };
  const rows: Array<{ label: string; chapterIndex: number; first: number }> = [];
  const byLabel = new Map<string, number>();
  for (const n of notes) {
    if (n.bookKey !== bookKey) continue;
    const label = String(n.chapter || '').trim() || unchaptered;
    let i = byLabel.get(label);
    if (i === undefined) {
      i = rows.length;
      byLabel.set(label, i);
      rows.push({ label, chapterIndex: Number(n.chapterIndex) || 0, first: i });
    } else if ((Number(n.chapterIndex) || 0) < rows[i].chapterIndex) {
      rows[i].chapterIndex = Number(n.chapterIndex) || 0;
    }
  }
  rows.sort((a, b) => a.chapterIndex - b.chapterIndex || a.first - b.first);
  rows.forEach((r, i) => {
    const path = 'c' + i;
    const node: ChapterNode = { path, idx: i + 1, level: 1, title: r.label, num: '', rest: r.label, parentPath: '', children: [] };
    map.tree.push(node);
    map.byPath.set(path, node);
    map.order.push(path);
  });
  // label → path（按排序后的章节顺序）
  const labelPath = new Map(rows.map((r, i) => [r.label, 'c' + i]));
  for (const n of notes) {
    if (n.bookKey !== bookKey) continue;
    const label = String(n.chapter || '').trim() || unchaptered;
    map.keyPaths[n.key] = labelPath.get(label) || '';
  }
  return map;
}

/** 目录里没映射到的标注（新加的标注 / 异常记录）补成「按 Koodo 章节」的兜底分组节点 */
export function addMissingChapters(map: ChapterMap, notes: NoteItem[], bookKey: string, unchaptered: string): void {
  const missing = notes.filter((n) => n.bookKey === bookKey && !(n.key in map.keyPaths));
  if (!missing.length) return;
  const groups = new Map<string, string>();
  let nextIdx = map.order.length + 1;
  for (const n of missing) {
    const label = String(n.chapter || '').trim() || unchaptered;
    let path = groups.get(label);
    if (!path) {
      path = '__m' + groups.size;
      groups.set(label, path);
      const node: ChapterNode = { path, idx: nextIdx++, level: 1, title: label, num: '', rest: label, parentPath: '', children: [] };
      map.tree.push(node);
      map.byPath.set(path, node);
      map.order.push(path);
    }
    map.keyPaths[n.key] = path;
  }
}

/** 标注的章节 path 是否命中选中的章节（选中父节包含所有子节；多选取并集） */
export function chapterMatchesPath(path: string, selected: Set<string> | string[]): boolean {
  const list = selected instanceof Set ? Array.from(selected) : selected;
  if (!list.length) return true;
  if (!path) return false;
  for (const sel of list) {
    if (!sel) continue;
    if (path === sel || path.startsWith(sel + '.')) return true;
  }
  return false;
}

/** 统计每个章节目录节点「自身 / 含子树」的命中条数 */
export function chapterCounts(
  map: ChapterMap,
  notes: NoteItem[]
): { direct: Map<string, number>; subtree: Map<string, number> } {
  const direct = new Map<string, number>();
  for (const n of notes) {
    const p = map.keyPaths[n.key];
    if (!p) continue;
    direct.set(p, (direct.get(p) || 0) + 1);
  }
  const subtree = new Map<string, number>();
  const calc = (node: ChapterNode): number => {
    let total = direct.get(node.path) || 0;
    for (const ch of node.children) total += calc(ch);
    subtree.set(node.path, total);
    return total;
  };
  for (const r of map.tree) calc(r);
  return { direct, subtree };
}


/** 节点整棵子树的 path（含自己） */
export function chapterSubtreePaths(node: ChapterNode): string[] {
  const out: string[] = [node.path];
  const walk = (n: ChapterNode): void => {
    for (const c of n.children) {
      out.push(c.path);
      walk(c);
    }
  };
  walk(node);
  return out;
}

/**
 * 点击章节行切换选中状态：
 *   - 点父节：整个子树（父 + 所有子节）一起选中 / 取消；子节行因此都会高亮
 *   - 子节可单独点；某节点的子树全部选中时祖先自动跟着选中，否则祖先取消选中
 */
export function toggleChapterSelection(map: ChapterMap, selected: Set<string>, path: string): void {
  const node = map.byPath.get(path);
  if (!node) return;
  const sub = chapterSubtreePaths(node);
  const allSelected = sub.every((p) => selected.has(p));
  if (allSelected) {
    for (const p of sub) selected.delete(p);
  } else {
    for (const p of sub) selected.add(p);
  }
  // 祖先：子树全部选中才选中祖先，否则取消（没有半选状态）
  let parentPath = node.parentPath;
  let guard = 0;
  while (parentPath && guard++ < 100) {
    const pnode = map.byPath.get(parentPath);
    if (!pnode) break;
    if (chapterSubtreePaths(pnode).every((p) => selected.has(p))) selected.add(parentPath);
    else selected.delete(parentPath);
    parentPath = pnode.parentPath;
  }
}
