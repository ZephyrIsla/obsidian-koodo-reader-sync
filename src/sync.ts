import { safeName, type FolderMode } from './settings-data';

/** `--catalog` 返回里我们关心的字段 */
export interface CatalogBook {
  key: string;
  name: string;
  notes: number;
  annotations?: number;
  hash?: string;
  imported?: boolean;
  dirty?: boolean;
  [k: string]: any;
}

export interface CatalogResult {
  ok: boolean;
  count: number;
  notesTotal: number;
  books: CatalogBook[];
  [k: string]: any;
}

/** `--job` 返回里单本书的结果 */
export interface JobBookReport {
  key: string;
  name: string;
  target: string;
  status: string;
  created: string[];
  updated: string[];
  unchanged: number;
  locked: string[];
  edited: string[];
  appended?: string[];
  appended_notes?: number;
  existing: string[];
  errors: string[];
  obsolete_removed: string[];
  obsolete_kept: string[];
  files: any[];
  plan?: string;
  mode?: string;
}

export interface JobReport {
  ok: boolean;
  dry?: boolean;
  css?: string;
  books: JobBookReport[];
  totals: Record<string, number>;
  state_error?: string;
}

export interface BookPlan {
  mode: 'default' | 'depth' | 'selected';
  depth?: number;
  selected?: string[];
}

export interface TocNode {
  path: string;
  idx: number;
  level: number;
  title: string;
  num: string;
  rest: string;
  direct: number;
  total: number;
  highlights: number;
  notes: number;
  hasRecs: boolean;
  children: TocNode[];
}

export interface TocResponse {
  ok: boolean;
  bookKey: string;
  name: string;
  mode: string;
  count: number;
  defaultDepth: number;
  plan?: BookPlan;
  tree: TocNode[];
  /** noteKey → 目录节点 path（和 tree 的 path 对应；笔记面板按章节筛选 / 分组用） */
  keyPaths?: Record<string, string>;
}

export interface SyncBookRef {
  key: string;
  name: string;
  /** 不传 = 桥接脚本沿用 state 里这本书已保存的颗粒度计划（没有就用默认） */
  plan?: BookPlan;
  /** 这本书所属 Koodo 书架（按 Koodo 侧栏顺序）；按书架映射时用 */
  shelves?: string[];
  /** 每本书单独指定的输出文件夹（库内相对路径；空 = 跟随默认） */
  targetFolder?: string;
  /** 已解析好的最终目标文件夹（优先级最高；不传则按 outDir/mode/targetFolder 解析） */
  target?: string;
}

export interface SyncJobInput {
  vault: string;
  statePath: string;
  outDir: string;
  /** 内容目录映射；默认 flat */
  folderMode?: FolderMode | string;
  /** Koodo 书架顺序（按书架映射时取书所在第一个书架） */
  shelfOrder?: string[];
  books: SyncBookRef[];
  cleanObsolete?: boolean;
  overwriteEdited?: boolean;
  force?: boolean;
  dry?: boolean;
}

/**
 * 每本书的输出文件夹（库内相对路径）：<outDir>/<safe_name(书名)>。
 * 与 koodo2ob 的 out_dir + book_folder="{book}" 规则一致（= resolveBookTargetRel 的平铺模式）。
 */
export function bookTargetRel(outDir: string, bookName: string): string {
  return resolveBookTargetRel({ outDir, bookName, folderMode: 'flat' });
}

/** 规范化库内相对文件夹：反斜杠→/，去掉首尾斜杠、空段、`.`；`..` 直接丢弃（不越出库根） */
export function normalizeRelFolder(input: string): string {
  const raw = String(input || '').replace(/\\/g, '/').trim();
  if (!raw) return '';
  const parts: string[] = [];
  for (const seg of raw.split('/')) {
    const p = seg.trim();
    if (!p || p === '.') continue;
    if (p === '..') {
      parts.pop();
      continue;
    }
    parts.push(p);
  }
  return parts.join('/');
}

export interface TargetResolveInput {
  outDir: string;
  bookName: string;
  folderMode?: FolderMode | string;
  shelves?: string[];
  shelfOrder?: string[];
  targetFolder?: string;
}

/**
 * 解析一本书的输出文件夹（库内相对路径）：
 *   1. 每本书指定了 targetFolder → 直接用这个文件夹（文件直接放里面，不再套书名文件夹）
 *   2. 全局 folderMode = 'shelf' 且书在某个 Koodo 书架里 → <outDir>/<书架>/<书名>（多书架按侧栏顺序取第一个）
 *   3. 其余（flat / manual 未指定 / 无书架）→ <outDir>/<书名>
 */
export function resolveBookTargetRel(o: TargetResolveInput): string {
  const custom = normalizeRelFolder(o.targetFolder || '');
  if (custom) return custom;
  const root = normalizeRelFolder(o.outDir || '');
  const folder = safeName(o.bookName);
  if (String(o.folderMode || 'flat') === 'shelf') {
    const shelves = (o.shelves || []).map((x) => String(x || '').trim()).filter(Boolean);
    if (shelves.length) {
      let shelf = shelves[0];
      const order = (o.shelfOrder || []).map(String);
      if (order.length) {
        const rank = new Map<string, number>();
        order.forEach((n, i) => {
          if (!rank.has(n)) rank.set(n, i);
        });
        const big = 1e9;
        shelf = shelves.slice().sort((a, b) => (rank.has(a) ? rank.get(a)! : big) - (rank.has(b) ? rank.get(b)! : big))[0];
      }
      return [root, safeName(shelf), folder].filter(Boolean).join('/');
    }
  }
  return [root, folder].filter(Boolean).join('/');
}

/** 组装 koodo_bridge.py --job 的 job.json（当前阶段所有书都用默认颗粒度） */
export function buildJob(input: SyncJobInput): Record<string, any> {
  return {
    vault: input.vault,
    state_path: input.statePath,
    dry: !!input.dry,
    clean_obsolete: input.cleanObsolete !== false,
    overwrite_edited: !!input.overwriteEdited,
    force: !!input.force,
    books: input.books.map((b) => {
      const target =
        b.target ||
        resolveBookTargetRel({
          outDir: input.outDir,
          bookName: b.name,
          folderMode: input.folderMode,
          shelves: b.shelves,
          shelfOrder: input.shelfOrder,
          targetFolder: b.targetFolder,
        });
      const ent: Record<string, any> = {
        key: b.key,
        name: b.name,
        target,
      };
      if (b.plan) ent.plan = b.plan;
      return ent;
    }),
  };
}

/** 汇总各书的 errors 成 "书名: 错误" 列表 */
export function collectErrors(report: JobReport): string[] {
  const out: string[] = [];
  for (const b of report.books || []) {
    for (const e of b.errors || []) out.push(`${b.name}: ${e}`);
  }
  return out;
}

/** 把前端 / state 里的颗粒度计划收敛成 bridge 认得的格式 */
export function normalizePlan(plan: any): BookPlan {
  const p = plan && typeof plan === 'object' ? plan : {};
  const mode = p.mode === 'selected' ? 'selected' : p.mode === 'depth' ? 'depth' : 'default';
  if (mode === 'selected') {
    const seen = new Set<string>();
    const selected: string[] = [];
    for (const x of Array.isArray(p.selected) ? p.selected : []) {
      const s = String(x || '');
      if (s && !seen.has(s)) {
        seen.add(s);
        selected.push(s);
      }
    }
    return { mode: 'selected', selected };
  }
  if (mode === 'depth') {
    let d = Number(p.depth);
    if (!Number.isFinite(d)) d = 1;
    d = Math.max(1, Math.min(6, Math.round(d)));
    return { mode: 'depth', depth: d };
  }
  return { mode: 'default' };
}
