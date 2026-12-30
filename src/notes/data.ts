import { compareName } from '../shelf/data';

export type NoteKind = 'highlight' | 'note';
export type NoteSortOrder = 'asc' | 'desc';

/** 一条来自 notes.db 的高亮 / 批注（由 bridge --notes 返回） */
export interface NoteItem {
  key: string;
  bookKey: string;
  bookName: string;
  chapter: string;
  chapterIndex: number;
  date: string;
  kind: NoteKind;
  text: string;
  notes: string;
  noteType: string;
  color: string;
  style: string;
  tags: string[];
  /** key 是毫秒时间戳（数字，解析失败为 0） */
  timestamp: number;
}

export interface NotesData {
  notes: NoteItem[];
  koodoTags: string[];
}

export type TagState = 'none' | 'include' | 'exclude';

export interface NotesFilter {
  kind: NoteKind;
  bookKey: string;
  query: string;
  /** 语义标签（标签预设）里被选为“包含 / 排除”的标签名 */
  semanticInclude: string[];
  semanticExclude: string[];
  /** Koodo 标签里被选为“包含 / 排除”的标签名 */
  koodoInclude: string[];
  koodoExclude: string[];
  /** 当前标签预设：高亮颜色 hex（大写）→ 标签名 */
  presetMap: Record<string, string>;
  order: NoteSortOrder;
}

/** Koodo 背景高亮四色：红、黄、绿、蓝（顺序用于语义标签展示与卡片） */
export const KOODO_BG_COLORS = ['#F3C9C9', '#FEF3CD', '#CEFACD', '#CDE9FA'];

export interface PresetEntry {
  color: string;
  label: string;
}

export interface NoteBookEntry {
  key: string;
  name: string;
  count: number;
}

/** 每页渲染多少张卡片（7487 条量级不能一次全塞 DOM） */
export const NOTES_PAGE_SIZE = 24;

function asStr(v: unknown): string {
  return typeof v === 'string' ? v : v == null ? '' : String(v);
}

/** `key` 是 Koodo 写入的毫秒时间戳（字符串） */
export function noteTimestamp(key: string): number {
  const s = String(key || '').trim();
  if (!/^\d+$/.test(s)) return 0;
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}

/** 本地时间 `YYYY/MM/DD HH:mm:ss`（Koodo 卡片上的格式） */
export function formatNoteTime(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** 把 --notes 的原始 JSON 收敛成 NotesData（坏条目跳过，缺字段补默认） */
export function normalizeNotesResponse(raw: any): NotesData {
  const r = raw && typeof raw === 'object' ? raw : {};
  const notes: NoteItem[] = [];
  for (const n of Array.isArray(r.notes) ? r.notes : []) {
    if (!n || typeof n !== 'object') continue;
    const key = asStr(n.key);
    if (!key) continue;
    const notesText = asStr(n.notes);
    const kind: NoteKind = n.kind === 'note' || (!n.kind && notesText.trim()) ? 'note' : 'highlight';
    const tags: string[] = Array.isArray(n.tags)
      ? n.tags.map((x: unknown) => asStr(x).trim()).filter(Boolean)
      : [];
    notes.push({
      key,
      bookKey: asStr(n.bookKey),
      bookName: asStr(n.bookName) || 'Untitled',
      chapter: asStr(n.chapter),
      chapterIndex: Number(n.chapterIndex) || 0,
      date: asStr(n.date),
      kind,
      text: asStr(n.text),
      notes: notesText,
      noteType: asStr(n.noteType) || 'text',
      color: asStr(n.color).toUpperCase(),
      style: asStr(n.style) || 'background',
      tags,
      timestamp: noteTimestamp(key),
    });
  }
  const koodoTags: string[] = [];
  const seen = new Set<string>();
  for (const t of Array.isArray(r.koodoTags) ? r.koodoTags : []) {
    const s = asStr(t).trim();
    if (s && !seen.has(s)) {
      seen.add(s);
      koodoTags.push(s);
    }
  }
  // 兜底：万一桥接没给 koodoTags，从条目里收集
  if (!koodoTags.length) {
    for (const n of notes) {
      for (const t of n.tags) {
        if (!seen.has(t)) {
          seen.add(t);
          koodoTags.push(t);
        }
      }
    }
  }
  return { notes, koodoTags };
}

/**
 * 当前标签预设的颜色 → 标签名，按红 / 黄 / 绿 / 蓝顺序排列（用户自定义的其它颜色补在后面）。
 * 标签名完全来自用户设置，不写死。
 */
export function presetEntries(presetMap: Record<string, string>): PresetEntry[] {
  const map: Record<string, string> = {};
  for (const [k, v] of Object.entries(presetMap || {})) {
    const label = typeof v === 'string' ? v.trim() : '';
    if (label) map[String(k).toUpperCase()] = label;
  }
  const out: PresetEntry[] = [];
  const seenColor = new Set<string>();
  const seenLabel = new Set<string>();
  for (const c of KOODO_BG_COLORS) {
    const label = map[c];
    if (label && !seenLabel.has(label)) {
      out.push({ color: c, label });
      seenColor.add(c);
      seenLabel.add(label);
    }
  }
  for (const [c, label] of Object.entries(map)) {
    if (seenColor.has(c) || seenLabel.has(label)) continue;
    out.push({ color: c, label });
    seenColor.add(c);
    seenLabel.add(label);
  }
  return out;
}

/** 当前标签预设里会用到的全部语义标签（红黄绿蓝顺序，去重） */
export function presetTagList(presetMap: Record<string, string>): string[] {
  return presetEntries(presetMap).map((e) => e.label);
}

export function semanticTagOf(note: NoteItem, presetMap: Record<string, string>): string {
  return (presetMap && presetMap[note.color]) || '';
}

/** 某本书 / 某个 kind 的条目数（未应用搜索、标签过滤） */
export function notesBookCounts(notes: NoteItem[], kind: NoteKind): Map<string, number> {
  const map = new Map<string, number>();
  for (const n of notes) {
    if (n.kind !== kind) continue;
    map.set(n.bookKey, (map.get(n.bookKey) || 0) + 1);
  }
  return map;
}

/**
 * 图书筛选面板的纵向列表：顺序完全跟随书架全局排序（orderedBooks 已排好），
 * 只列当前 kind 至少有一条的书；书架里找不到的书按名称补在后面。
 */
export function bookFilterList(
  notes: NoteItem[],
  kind: NoteKind,
  orderedBooks: Array<{ key: string; name: string }>
): NoteBookEntry[] {
  const counts = notesBookCounts(notes, kind);
  const out: NoteBookEntry[] = [];
  const used = new Set<string>();
  for (const b of orderedBooks) {
    const count = counts.get(b.key) || 0;
    if (count <= 0 || used.has(b.key)) continue;
    used.add(b.key);
    out.push({ key: b.key, name: b.name, count });
  }
  const extras: NoteBookEntry[] = [];
  const seen = new Set<string>();
  for (const n of notes) {
    if (n.kind !== kind || used.has(n.bookKey) || seen.has(n.bookKey)) continue;
    seen.add(n.bookKey);
    extras.push({ key: n.bookKey, name: n.bookName, count: counts.get(n.bookKey) || 0 });
  }
  extras.sort((a, b) => compareName(a.name, b.name));
  return out.concat(extras);
}

/**
 * 过滤 + 排序（纯函数）：
 *  - kind：我的高亮（无批注的高亮） / 我的笔记（写了批注）
 *  - bookKey：按图书筛选（空 = 全部）
 *  - query：搜索高亮正文、批注、书名、章节、标签
 *  - 标签筛选是 Obsidian 标签面板式三态：点一次包含，再点排除，再点清除。
 *    * 同一组内多个“包含” → 满足任一即可（OR）；任何一个“排除”命中都会过滤掉（排除优先）
 *    * 语义标签组 与 Koodo 标签组 同时生效（AND）
 *  - order：按时间倒序（默认，跟 Koodo 一致）/ 正序
 */
export function filterNotes(notes: NoteItem[], f: NotesFilter): NoteItem[] {
  const tokens = String(f.query || '')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  const semInc = new Set((f.semanticInclude || []).filter(Boolean));
  const semExc = new Set((f.semanticExclude || []).filter(Boolean));
  const kooInc = new Set((f.koodoInclude || []).filter(Boolean));
  const kooExc = new Set((f.koodoExclude || []).filter(Boolean));
  const out: NoteItem[] = [];
  for (const n of notes) {
    if (n.kind !== f.kind) continue;
    if (f.bookKey && n.bookKey !== f.bookKey) continue;
    const sem = semanticTagOf(n, f.presetMap);
    if (semExc.size && semExc.has(sem)) continue;
    if (semInc.size && !semInc.has(sem)) continue;
    if (kooExc.size && n.tags.some((t) => kooExc.has(t))) continue;
    if (kooInc.size && !n.tags.some((t) => kooInc.has(t))) continue;
    if (tokens.length) {
      const hay = `${n.bookName}\n${n.chapter}\n${n.text}\n${n.notes}\n${n.tags.join(' ')}\n${sem}`.toLowerCase();
      if (!tokens.every((tk) => hay.includes(tk))) continue;
    }
    out.push(n);
  }
  out.sort((a, b) => {
    const dt = a.timestamp - b.timestamp;
    if (dt !== 0) return f.order === 'asc' ? dt : -dt;
    const dk = a.key.localeCompare(b.key);
    return f.order === 'asc' ? dk : -dk;
  });
  return out;
}
