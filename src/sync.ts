import { safeName } from './settings-data';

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

export interface SyncBookRef {
  key: string;
  name: string;
}

export interface SyncJobInput {
  vault: string;
  statePath: string;
  outDir: string;
  books: SyncBookRef[];
  cleanObsolete?: boolean;
  overwriteEdited?: boolean;
  force?: boolean;
  dry?: boolean;
}

/**
 * 每本书的输出文件夹（库内相对路径）：<outDir>/<safe_name(书名)>。
 * 与 koodo2ob 的 out_dir + book_folder="{book}" 规则一致。
 */
export function bookTargetRel(outDir: string, bookName: string): string {
  const root = String(outDir || '')
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '');
  const folder = safeName(bookName);
  return root ? `${root}/${folder}` : folder;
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
    books: input.books.map((b) => ({
      key: b.key,
      name: b.name,
      target: bookTargetRel(input.outDir, b.name),
      plan: { mode: 'default' },
    })),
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
