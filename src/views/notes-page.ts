import { Notice } from 'obsidian';
import type KoodoSyncPlugin from '../main';
import type { LocateResult } from '../main';
import type { MessageKey } from '../i18n';
import type { TocResponse } from '../sync';
import { visibleBooks, type ShelfCatalog } from '../shelf/data';
import { tocLabel } from '../toc-label';
import { createSearchBox } from '../ui/search-box';
import { presetEntries, semanticColorFor, semanticLabelFor, type TagPreset } from '../tag-presets';
import {
  addMissingChapters,
  buildChapterMap,
  buildFallbackChapterMap,
  chapterCounts,
  chapterMatchesPath,
  toggleChapterSelection,
  type ChapterMap,
  type ChapterNode,
} from '../notes/chapters';
import {
  NOTES_PAGE_SIZE,
  bookFilterList,
  filterNotes,
  formatNoteTime,
  type NoteFilterKind,
  type NoteItem,
  type NoteSortOrder,
  type NotesData,
  type TagState,
} from '../notes/data';

const LINK_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" fill="currentColor" class="koodo-btn-svg" aria-hidden="true"><path d="M256,1C115.068,1,1,115.049,1,256c0,140.932,114.049,255,255,255c140.932,0,255-114.049,255-255 C511,115.068,396.951,1,256,1z M256,481C131.935,481,31,380.065,31,256S131.935,31,256,31s225,100.935,225,225 S380.065,481,256,481z"/><path d="M370.904,137.56c-28.268-28.269-74.262-28.267-102.529,0l-45.963,45.962c-6.875,6.875-12.065,14.805-15.596,23.268 c-8.661,3.629-16.611,8.939-23.295,15.623l-45.962,45.963c-28.268,28.268-28.268,74.262,0,102.529 c1.816,1.24,19.667,24.739,54.801,24.737c18.563-0.002,37.133-7.069,51.265-21.201l45.963-45.962 c6.876-6.875,12.065-14.805,15.596-23.268c8.661-3.629,16.61-8.939,23.295-15.623l45.962-45.963 c28.268-28.268,28.268-74.262,0-102.529L370.904,137.56z M353.228,222.412l-43.358,43.358 c-4.382-27.631-22.314-41.346-23.818-43.358c-5.857-5.857-15.355-5.857-21.213,0c-5.858,5.857-5.858,15.355,0,21.213l3.536,3.536 c16.607,16.607,16.611,43.493,0,60.104l-45.963,45.962c-16.57,16.57-43.533,16.57-60.104,0l-3.536-3.536 c-16.57-16.57-16.57-43.533,0-60.104l43.358-43.358c4.382,27.631,22.314,41.346,23.818,43.358c5.857,5.857,15.355,5.857,21.213,0 c5.858-5.857,5.858-15.355,0-21.213c-1.3-1.809-15.983-12.292-15.983-33.589c0-11.352,4.42-22.024,12.447-30.052l45.963-45.962 c16.57-16.57,43.533-16.57,60.104,0l3.536,3.536C369.798,178.879,369.798,205.842,353.228,222.412z"/></svg>';

const LINK_REF_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" fill="currentColor" class="koodo-btn-svg" aria-hidden="true"><path d="M349.657,158.808c-16.564-16.564-43.517-16.564-60.082,0l-45.946,45.945c-8.024,8.024-12.443,18.693-12.443,30.041 c0,21.402,14.619,31.687,15.978,33.577c5.856,5.855,5.856,15.35,0,21.205c-5.855,5.855-15.35,5.855-21.205,0 c-1.507-2.016-19.428-15.709-23.809-43.343l-43.342,43.343c-16.564,16.564-16.564,43.517,0,60.082l3.535,3.535 c16.564,16.564,43.517,16.564,60.082,0l45.946-45.945c8.024-8.024,12.443-18.693,12.443-30.041 c0-21.402-14.619-31.687-15.978-33.577c-5.856-5.855-5.856-15.35,0-21.205c5.855-5.855,15.35-5.855,21.205,0 c1.507,2.016,19.428,15.709,23.809,43.343l43.342-43.343c16.564-16.564,16.564-43.517,0-60.082L349.657,158.808z"/><path d="M256,1.093C115.12,1.093,1.093,115.1,1.093,256C1.093,396.88,115.1,510.907,256,510.907 c140.88,0,254.907-114.007,254.907-254.907C510.907,115.12,396.9,1.093,256,1.093z M374.397,243.63l-45.945,45.946 c-6.682,6.681-14.628,11.989-23.286,15.617c-3.529,8.46-8.717,16.387-15.59,23.26l-45.946,45.945 c-28.254,28.254-74.23,28.262-102.492,0l-3.535-3.535c-28.257-28.257-28.257-74.235,0-102.492l45.945-45.946 c6.682-6.681,14.628-11.99,23.286-15.617c3.529-8.46,8.717-16.386,15.59-23.259l45.946-45.945 c28.257-28.256,74.235-28.258,102.492,0l3.535,3.535C402.655,169.395,402.655,215.372,374.397,243.63z"/></svg>';

const FILE_SYMLINK_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-file-symlink koodo-btn-svg koodo-btn-svg-line" aria-hidden="true"><path d="M4 11V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.706.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h7"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/><path d="m10 18 3-3-3-3"/></svg>';

const OPEN_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-external-link koodo-btn-svg koodo-btn-svg-line" aria-hidden="true"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>';

const INFO_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-info preview-icon"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>';

export interface NotesPageOptions {
  plugin: KoodoSyncPlugin;
  getCatalog: () => ShelfCatalog | null;
  onOpenSettings: () => void;
}

/**
 * 「我的标注 / 我的高亮 / 我的笔记」页面（Koodo 风格卡片列表）。
 * 复用书架的左侧导航；主区：
 *   - 顶部：搜索、时间正序/倒序、按图书筛选开关、刷新、标签1 + 标签2 两组可多选标签
 *   - 左侧自动弹出的图书筛选面板（竖排书名，顺序跟随书架全局排序，顶部「全部高亮 / 全部笔记」）
 *   - 右侧两列卡片，按 Koodo 的排列方式（默认时间倒序），分页懒加载
 */
export class NotesPage {
  private plugin: KoodoSyncPlugin;
  private getCatalog: () => ShelfCatalog | null;
  private onOpenSettings: () => void;

  private toolbarEl: HTMLElement | null = null;
  private contentEl: HTMLElement | null = null;
  private scrollEl: HTMLElement | null = null;
  private gridEl: HTMLElement | null = null;
  private cols: HTMLElement[] = [];
  /** 两列当前累计高度（用于「加载更多」时把卡片放进较矮的一列，避免末尾留下大空位） */
  private colHeights: number[] = [];
  private loadMoreEl: HTMLButtonElement | null = null;

  private kind: NoteFilterKind | null = null;
  private mounted = false;
  private data: NotesData | null = null;
  private loading = false;
  private error = '';
  private loadSeq = 0;

  // 筛选状态（切换 我的高亮 / 我的笔记 时重置）
  private query = '';
  private bookKey = '';
  private semanticStates = new Map<string, TagState>();
  private koodoStates = new Map<string, TagState>();
  private order: NoteSortOrder = 'desc';
  private bookPanelOpen = true;
  /** 章节筛选：选中的章节 path 集合（可多选；选中父节包含子节） */
  private chapterSelected = new Set<string>();
  /** 章节筛选列表是否展开（点击书籍展开；点列表以外任意地方收起） */
  private chapterPanelOpen = false;
  private chapterMaps = new Map<string, ChapterMap>();
  private chapterLoading = new Set<string>();
  private collapsedChapters = new Set<string>();
  private collapsedGroups = new Set<string>();
  private chapterPanelScroll = 0;
  private bookPanelScroll = 0;
  private stickyParentEl: HTMLElement | null = null;
  /** 每本书的标签预设覆盖（每次 renderBody 读一次 state；空/缺省=跟随全局） */
  private bookPresetOverrides: Record<string, string> = {};

  // 分页状态
  private baseFiltered: NoteItem[] = [];
  private filtered: NoteItem[] = [];
  private pageCount = 1;
  private rendered = 0;
  /** 单本书按章节分组渲染时的状态（每章自己的两列 / 高度 / 容器） */
  private grouped = false;
  private groupStates = new Map<
    string,
    { cols: HTMLElement[]; colHeights: number[]; section: HTMLElement; body: HTMLElement; chevron: HTMLElement }
  >();
  private cardQueue: Array<{ note: NoteItem; groupKey: string }> = [];

  constructor(opts: NotesPageOptions) {
    this.plugin = opts.plugin;
    this.getCatalog = opts.getCatalog;
    this.onOpenSettings = opts.onOpenSettings;
  }

  private t(key: MessageKey, params?: Record<string, string | number>): string {
    return this.plugin.t(key, params);
  }

  /** 某本书生效的标签预设：state.books[key].tagPreset 优先（非空且存在），否则跟随全局默认 */
  private bookPreset(bookKey: string): TagPreset | undefined {
    const s = this.plugin.settings;
    const all = s.tagPresets || {};
    const ov = bookKey ? this.bookPresetOverrides[bookKey] || '' : '';
    const name = ov && all[ov] ? ov : s.tagPreset;
    return all[name] || all[Object.keys(all)[0]];
  }

  /** 这条标注的语义标签（字体颜色通道）：按所属书的预设 + 设置里的字体颜色样式 */
  private semanticForNote(n: NoteItem): string {
    return semanticLabelFor(this.bookPreset(n.bookKey), n.style, n.color, this.plugin.settings.colorStyle);
  }

  private semanticColorForNote(n: NoteItem): string {
    return semanticColorFor(this.bookPreset(n.bookKey), n.style, n.color, this.plugin.settings.colorStyle);
  }

  /** 语义标签筛选 chips：当前范围（选中的书 / 全部书）里各书生效预设用到的标签并集（按红黄绿蓝/红橙绿蓝顺序） */
  private semanticEntriesForCurrent(): Array<{ color: string; label: string }> {
    const s = this.plugin.settings;
    if (s.colorStyle === 'off') return [];
    const data = this.data;
    const keys: string[] = [];
    if (this.bookKey) keys.push(this.bookKey);
    else if (data) {
      const seenB = new Set<string>();
      for (const n of data.notes) {
        if (this.kind !== 'all' && n.kind !== this.kind) continue;
        if (seenB.has(n.bookKey)) continue;
        seenB.add(n.bookKey);
        keys.push(n.bookKey);
      }
    }
    const out: Array<{ color: string; label: string }> = [];
    const seen = new Set<string>();
    for (const bk of keys) {
      for (const ent of presetEntries(this.bookPreset(bk), s.colorStyle)) {
        if (seen.has(ent.label)) continue;
        seen.add(ent.label);
        out.push(ent);
      }
    }
    return out;
  }

  // ------------------------------------------------------------ 生命周期

  /** 切换到 标注/高亮/笔记 页；kind 变化时重置筛选与分页（每次打开自动弹出图书面板） */
  show(kind: NoteFilterKind, toolbarEl: HTMLElement, contentEl: HTMLElement): void {
    if (this.kind !== kind || !this.mounted) {
      this.kind = kind;
      this.query = '';
      this.bookKey = '';
      this.semanticStates.clear();
      this.koodoStates.clear();
      this.order = 'desc';
      this.bookPanelOpen = true;
      this.chapterSelected.clear();
      this.chapterPanelOpen = false;
      this.collapsedChapters.clear();
      this.collapsedGroups.clear();
      this.pageCount = 1;
    }
    this.toolbarEl = toolbarEl;
    this.contentEl = contentEl;
    this.mounted = true;
    this.renderAll();
    if (!this.data && !this.loading) {
      void this.load();
    } else if (this.data) {
      this.applyFilters();
    }
  }

  /** 离开高亮/笔记页（保留已加载的数据缓存） */
  hide(): void {
    this.mounted = false;
    this.toolbarEl = null;
    this.contentEl = null;
    this.scrollEl = null;
    this.gridEl = null;
    this.cols = [];
    this.colHeights = [];
    this.loadMoreEl = null;
    this.stickyParentEl = null;
    this.groupStates.clear();
    this.cardQueue = [];
  }

  isMounted(): boolean {
    return this.mounted;
  }

  /** 语言切换等导致整个页面重绘（保留筛选状态） */
  renderAll(): void {
    if (!this.mounted || !this.kind || !this.toolbarEl || !this.contentEl) return;
    this.renderToolbar();
    this.renderBody();
  }

  /** 书架数据刷新（不影响笔记本身，只更新图书筛选面板的排序/书名） */
  refreshCatalog(): void {
    if (!this.mounted || this.loading || !this.data) return;
    this.renderBody();
  }

  // ------------------------------------------------------------ 数据加载

  private async load(): Promise<void> {
    const seq = ++this.loadSeq;
    this.loading = true;
    this.error = '';
    this.renderAll();
    try {
      const data = await this.plugin.fetchNotes();
      if (seq !== this.loadSeq || !this.mounted) return;
      this.loading = false;
      this.data = data;
      this.pageCount = 1;
      // 刷新过笔记后重新取一次章节目录映射（可能新增了标注）
      this.chapterMaps.clear();
      this.chapterLoading.clear();
      if (this.bookKey) void this.ensureChapterMap(this.bookKey);
      this.renderAll();
    } catch (e) {
      if (seq !== this.loadSeq || !this.mounted) return;
      this.loading = false;
      this.error = this.plugin.describeError(e);
      this.renderAll();
    }
  }

  // ------------------------------------------------------------ 顶部工具栏

  private renderToolbar(): void {
    const bar = this.toolbarEl;
    const kind = this.kind;
    if (!bar || !kind) return;
    bar.empty();
    bar.addClass('koodo-notes-toolbar-bar');

    const top = bar.createDiv({ cls: 'koodo-notes-top' });
    const searchKey: MessageKey =
      kind === 'note' ? 'notes.search.note' : kind === 'highlight' ? 'notes.search.highlight' : 'notes.search.all';
    createSearchBox(top, {
      inputClass: 'koodo-notes-search',
      placeholder: this.t(searchKey),
      clearTitle: this.t('search.clear'),
      value: this.query,
      onInput: (v) => {
        this.query = v;
        this.pageCount = 1;
        this.renderBody();
        this.updateClearButtons();
      },
    });

    const orderSel = top.createEl('select', {
      cls: 'koodo-select koodo-notes-order',
      attr: { 'aria-label': this.t('notes.sort.label') },
    });
    for (const o of ['desc', 'asc'] as NoteSortOrder[]) {
      const opt = orderSel.createEl('option', { text: this.t(o === 'asc' ? 'notes.sort.asc' : 'notes.sort.desc') });
      opt.value = o;
    }
    orderSel.value = this.order;
    orderSel.addEventListener('change', () => {
      this.order = orderSel.value === 'asc' ? 'asc' : 'desc';
      this.pageCount = 1;
      this.renderBody();
    });

    const bookBtn = top.createEl('button', {
      cls: 'koodo-btn koodo-notes-book-toggle' + (this.bookPanelOpen ? ' is-active' : ''),
      text: this.t('notes.filterByBook'),
      attr: { type: 'button', 'aria-pressed': this.bookPanelOpen ? 'true' : 'false' },
    });
    bookBtn.addEventListener('click', () => {
      this.bookPanelOpen = !this.bookPanelOpen;
      bookBtn.toggleClass('is-active', this.bookPanelOpen);
      bookBtn.setAttr('aria-pressed', this.bookPanelOpen ? 'true' : 'false');
      this.renderBody();
    });

    // 按章节筛选：展开 / 收起章节筛选列表（需要先选一本书；点外面会收起，这个按钮用来重新展开）
    const chapterBtn = top.createEl('button', {
      cls: 'koodo-btn koodo-notes-chapter-toggle' + (this.bookKey && this.chapterPanelOpen ? ' is-active' : ''),
      text: this.t('notes.filterByChapter'),
      attr: {
        type: 'button',
        'aria-pressed': this.bookKey && this.chapterPanelOpen ? 'true' : 'false',
        title: this.bookKey ? '' : this.t('notes.chapterSelectBookFirst'),
      },
    }) as HTMLButtonElement;
    chapterBtn.disabled = !this.bookKey;
    chapterBtn.addEventListener('click', () => {
      if (!this.bookKey) return;
      this.chapterPanelOpen = !this.chapterPanelOpen;
      if (this.chapterPanelOpen) void this.ensureChapterMap(this.bookKey);
      this.renderBody();
      this.updateToolbarButtons();
    });

    const refresh = top.createEl('button', {
      cls: 'koodo-btn koodo-notes-refresh',
      text: this.t('notes.refresh'),
      attr: { type: 'button' },
    });
    refresh.disabled = this.loading;
    refresh.addEventListener('click', () => {
      if (this.loading) return;
      void this.load();
    });

    // 标签筛选：两行。语义标签（上） / Koodo标签（下）；每组 label 右侧有 | 分隔线
    // 交互同 Obsidian 标签面板：点一次包含，再点排除，第三次清除
    const tagBar = bar.createDiv({ cls: 'koodo-notes-tagbar' });
    const tagRows = tagBar.createDiv({ cls: 'koodo-tag-rows' });
    const semEntries = this.semanticEntriesForCurrent();

    if (semEntries.length) {
      const g1 = tagRows.createDiv({ cls: 'koodo-tag-group koodo-tag-group-1' });
      g1.createSpan({ cls: 'koodo-tag-group-label', text: this.t('notes.tags1') });
      g1.createSpan({ cls: 'koodo-tag-sep', text: '|' });
      for (const ent of semEntries) {
        const chip = g1.createEl('button', {
          cls: 'koodo-tag-chip is-semantic',
          text: ent.label,
          attr: { type: 'button', 'data-tag': ent.label, 'data-state': 'none' },
        });
        chip.setAttr('style', `--koodo-note-color:${ent.color}`);
        this.setChipState(chip, this.semanticStates.get(ent.label) || 'none');
        chip.addEventListener('click', () => {
          const next = this.cycleChipState(chip, this.semanticStates, ent.label);
          void next;
          this.pageCount = 1;
          this.renderBody();
          this.updateClearButtons();
        });
      }
    }

    const g2 = tagRows.createDiv({ cls: 'koodo-tag-group koodo-tag-group-2' });
    g2.createSpan({ cls: 'koodo-tag-group-label', text: this.t('notes.tags2') });
    g2.createSpan({ cls: 'koodo-tag-sep', text: '|' });
    const kTags = this.data ? this.data.koodoTags : [];
    for (const tag of kTags) {
      const chip = g2.createEl('button', {
        cls: 'koodo-tag-chip is-koodo',
        text: tag,
        attr: { type: 'button', 'data-tag': tag, 'data-state': 'none' },
      });
      this.setChipState(chip, this.koodoStates.get(tag) || 'none');
      chip.addEventListener('click', () => {
        this.cycleChipState(chip, this.koodoStates, tag);
        this.pageCount = 1;
        this.renderBody();
        this.updateClearButtons();
      });
    }

    const actions = tagBar.createDiv({ cls: 'koodo-notes-tag-actions' });
    const info = actions.createSpan({
      cls: 'koodo-info',
      attr: { title: this.t('notes.filterRules'), 'aria-label': this.t('notes.filterRules'), role: 'img' },
    });
    info.innerHTML = INFO_SVG;

    // 清除标签筛选：放回最右边（只清标签，不动书籍 / 章节 / 搜索；没有标签筛选时不显示）
    const clearTags = actions.createEl('button', {
      cls: 'koodo-btn is-small koodo-notes-clear-tags',
      text: this.t('notes.clearTags'),
      attr: { type: 'button' },
    });
    clearTags.addEventListener('click', () => {
      if (!this.semanticStates.size && !this.koodoStates.size) return;
      this.semanticStates.clear();
      this.koodoStates.clear();
      this.pageCount = 1;
      this.renderAll();
    });
    this.updateClearButtons();
  }

  private setChipState(chip: HTMLElement, state: TagState): void {
    chip.setAttr('data-state', state);
    chip.toggleClass('is-active', state === 'include');
    chip.toggleClass('is-excluded', state === 'exclude');
  }

  private cycleChipState(
    chip: HTMLElement,
    map: Map<string, TagState>,
    tag: string
  ): TagState {
    const cur = map.get(tag) || 'none';
    const next: TagState = cur === 'none' ? 'include' : cur === 'include' ? 'exclude' : 'none';
    if (next === 'none') map.delete(tag);
    else map.set(tag, next);
    this.setChipState(chip, next);
    return next;
  }

  /** 清除标签筛选按钮只在有标签筛选生效时显示（章节筛选用章节栏的「全部章节」清除） */
  private updateClearButtons(): void {
    const bar = this.toolbarEl;
    if (!bar) return;
    const ct = bar.querySelector('.koodo-notes-clear-tags') as HTMLElement | null;
    if (ct) ct.toggleClass('is-hidden', this.semanticStates.size === 0 && this.koodoStates.size === 0);
    this.updateToolbarButtons();
  }

  private updateToolbarButtons(): void {
    const btn = this.toolbarEl?.querySelector('.koodo-notes-chapter-toggle') as HTMLButtonElement | null;
    if (!btn) return;
    const active = !!this.bookKey && this.chapterPanelOpen;
    btn.toggleClass('is-active', active);
    btn.setAttr('aria-pressed', active ? 'true' : 'false');
    btn.disabled = !this.bookKey;
    btn.setAttr('title', this.bookKey ? '' : this.t('notes.chapterSelectBookFirst'));
  }

  // ------------------------------------------------------------ 内容区

  private orderedBooks(): Array<{ key: string; name: string }> {
    const cat = this.getCatalog();
    if (!cat) return [];
    const s = this.plugin.settings;
    return visibleBooks(cat.books, {
      nav: { type: 'all' },
      query: '',
      status: 'all',
      sort: s.shelfSort,
      order: s.shelfSortOrder,
    }).map((b) => ({ key: b.key, name: b.name }));
  }

  private applyFilters(): void {
    if (!this.data || !this.kind) {
      this.baseFiltered = [];
      this.filtered = [];
      return;
    }
    const split = (m: Map<string, TagState>) => {
      const inc: string[] = [];
      const exc: string[] = [];
      for (const [tag, st] of m) {
        if (st === 'include') inc.push(tag);
        else if (st === 'exclude') exc.push(tag);
      }
      return { inc, exc };
    };
    const sem = split(this.semanticStates);
    const koo = split(this.koodoStates);
    // 先按 kind / 图书 / 搜索 / 标签 过滤（章节树的条数也按这一层算，不受章节筛选影响）
    this.baseFiltered = filterNotes(this.data.notes, {
      kind: this.kind,
      bookKey: this.bookKey,
      query: this.query,
      semanticInclude: sem.inc,
      semanticExclude: sem.exc,
      koodoInclude: koo.inc,
      koodoExclude: koo.exc,
      semanticOf: (n) => this.semanticForNote(n),
      order: this.order,
    });
    if (!this.chapterSelected.size || !this.bookKey) {
      this.filtered = this.baseFiltered;
      return;
    }
    const map = this.chapterMaps.get(this.bookKey);
    if (!map) {
      this.filtered = this.baseFiltered;
      return;
    }
    this.filtered = this.baseFiltered.filter((n) =>
      chapterMatchesPath(map.keyPaths[n.key] || '', this.chapterSelected)
    );
  }

  // ------------------------------------------------------------ 章节映射 / 目录

  private currentChapterMap(): ChapterMap | null {
    return this.bookKey ? this.chapterMaps.get(this.bookKey) || null : null;
  }

  private chapterPathOf(n: NoteItem): string {
    const map = this.currentChapterMap();
    return map ? map.keyPaths[n.key] || '' : '';
  }

  private chapterLabelForNote(n: NoteItem): string {
    const map = this.currentChapterMap();
    const node = map ? map.byPath.get(map.keyPaths[n.key] || '') : undefined;
    if (node) return tocLabel(node, this.plugin.settings.filenameNumbering);
    return n.chapter;
  }

  private chapterNodeLabel(node: ChapterNode): string {
    return tocLabel(node, this.plugin.settings.filenameNumbering);
  }

  /** 取某本书的合并目录树 + noteKey→章节 path；拿不到目录时退回 Koodo 的 chapter 名平铺 */
  private async ensureChapterMap(bookKey: string): Promise<void> {
    if (!bookKey || this.chapterMaps.has(bookKey) || this.chapterLoading.has(bookKey)) return;
    this.chapterLoading.add(bookKey);
    if (this.bookKey === bookKey && this.mounted) this.renderBody();
    let map: ChapterMap | null = null;
    try {
      const toc: TocResponse = await this.plugin.fetchToc(bookKey);
      map = buildChapterMap(toc);
      if (this.data) addMissingChapters(map, this.data.notes, bookKey, this.t('notes.unchaptered'));
    } catch (e) {
      map = null;
    }
    if (!map) {
      map = buildFallbackChapterMap(this.data?.notes || [], bookKey, this.t('notes.unchaptered'));
    }
    this.chapterLoading.delete(bookKey);
    this.chapterMaps.set(bookKey, map);
    if (this.mounted) this.renderBody();
  }

  private buildChapterPanel(): HTMLElement {
    const map = this.currentChapterMap();
    const panel = createDiv({ cls: 'koodo-chapterfilter' });

    const all = panel.createDiv({
      cls: 'koodo-chapterfilter-all' + (this.chapterSelected.size === 0 ? ' is-active' : ''),
      attr: { 'data-chapter': '' },
    });
    all.createSpan({ cls: 'koodo-chapterfilter-name', text: this.t('notes.allChapters') });
    all.createSpan({ cls: 'koodo-chapterfilter-count', text: String(this.baseFiltered.length) });
    all.addEventListener('click', () => {
      if (!this.chapterSelected.size) return;
      this.chapterSelected.clear();
      this.pageCount = 1;
      this.renderAll();
    });

    if (!map) {
      panel.createDiv({
        cls: 'koodo-chapterfilter-empty',
        text: this.chapterLoading.has(this.bookKey) ? this.t('notes.chapterLoading') : this.t('notes.chapterEmpty'),
      });
      return panel;
    }
    if (!map.tree.length) {
      panel.createDiv({ cls: 'koodo-chapterfilter-empty', text: this.t('notes.chapterEmpty') });
      return panel;
    }

    const { subtree } = chapterCounts(map, this.baseFiltered);
    const visible = new Set<string>();
    const mark = (node: ChapterNode): boolean => {
      let keep = (subtree.get(node.path) || 0) > 0 || this.chapterSelected.has(node.path);
      for (const c of node.children) {
        if (mark(c)) keep = true;
      }
      if (keep) visible.add(node.path);
      return keep;
    };
    for (const r of map.tree) mark(r);

    const renderNodes = (parentEl: HTMLElement, nodes: ChapterNode[]): void => {
      for (const node of nodes) {
        if (!visible.has(node.path)) continue;
        const selected = this.chapterSelected.has(node.path);
        const kids = node.children.filter((c) => visible.has(c.path));
        const collapsed = this.collapsedChapters.has(node.path);
        const label = this.chapterNodeLabel(node);
        const nodeEl = parentEl.createDiv({ cls: 'koodo-chapter-node' });
        const row = nodeEl.createDiv({
          cls: 'koodo-chapter-row' + (selected ? ' is-selected' : ''),
          attr: { 'data-path': node.path, title: label, 'aria-selected': selected ? 'true' : 'false' },
        });
        if (kids.length) {
          const chev = row.createEl('button', {
            cls: 'koodo-chapter-chev' + (collapsed ? '' : ' is-open'),
            text: collapsed ? '›' : '⌄',
            attr: { type: 'button', 'aria-expanded': collapsed ? 'false' : 'true' },
          });
          chev.addEventListener('click', (ev: any) => {
            if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
            if (this.collapsedChapters.has(node.path)) this.collapsedChapters.delete(node.path);
            else this.collapsedChapters.add(node.path);
            this.renderBody();
          });
        } else {
          row.createSpan({ cls: 'koodo-chapter-chev is-leaf' });
        }
        row.createSpan({ cls: 'koodo-chapter-name', text: label });
        row.createSpan({ cls: 'koodo-chapter-count', text: String(subtree.get(node.path) || 0) });
        row.addEventListener('click', () => {
          toggleChapterSelection(map, this.chapterSelected, node.path);
          this.pageCount = 1;
          this.renderBody();
        });
        if (kids.length && !collapsed) {
          const kidsEl = nodeEl.createDiv({ cls: 'koodo-chapter-children' });
          renderNodes(kidsEl, kids);
        }
      }
    };
    renderNodes(panel, map.tree);
    return panel;
  }

  private renderBody(): void {
    const wrap = this.contentEl;
    const kind = this.kind;
    if (!wrap || !kind) return;
    // 记住两个筛选栏的滚动位置（重绘后恢复，别跳回顶部）
    const prevBook = wrap.querySelector('.koodo-bookfilter') as HTMLElement | null;
    const prevChapter = wrap.querySelector('.koodo-chapterfilter') as HTMLElement | null;
    this.bookPanelScroll = Number(prevBook?.scrollTop) || 0;
    this.chapterPanelScroll = Number(prevChapter?.scrollTop) || 0;

    this.bookPresetOverrides = this.plugin.bookTagPresets();
    wrap.empty();
    this.scrollEl = null;
    this.gridEl = null;
    this.loadMoreEl = null;
    this.grouped = false;
    this.groupStates.clear();
    this.cardQueue = [];
    this.stickyParentEl = null;
    wrap.toggleClass('koodo-notes-mode', true);
    this.updateToolbarButtons();

    if (this.loading) {
      wrap.createDiv({ cls: 'koodo-empty koodo-notes-loading' }).createDiv({
        cls: 'koodo-loading',
        text: this.t('notes.loading'),
      });
      return;
    }
    if (this.error) {
      const box = wrap.createDiv({ cls: 'koodo-empty koodo-error koodo-notes-error' });
      box.createDiv({ cls: 'koodo-empty-title', text: this.t('notes.error.title') });
      box.createDiv({ cls: 'koodo-empty-msg', text: this.error });
      const btn = box.createEl('button', { cls: 'koodo-btn', text: this.t('shelf.openSettings'), attr: { type: 'button' } });
      btn.addEventListener('click', () => this.onOpenSettings());
      return;
    }
    if (!this.data) {
      wrap.createDiv({ cls: 'koodo-empty', text: this.t('notes.empty.none') });
      return;
    }

    // 当前选中的书在新数据/新 kind 里没有条目时，退回「全部」
    const entries = bookFilterList(this.data.notes, kind, this.orderedBooks());
    if (this.bookKey && !entries.some((e) => e.key === this.bookKey)) {
      this.bookKey = '';
      this.chapterSelected.clear();
      this.chapterPanelOpen = false;
    }

    this.applyFilters();

    const shell = wrap.createDiv({ cls: 'koodo-notes-shell' + (this.bookPanelOpen ? '' : ' is-panel-closed') });
    if (this.bookPanelOpen) {
      shell.appendChild(this.buildBookPanel(entries));
    }
    if (this.bookKey && this.chapterPanelOpen) {
      shell.appendChild(this.buildChapterPanel());
    }

    const scroll = shell.createDiv({ cls: 'koodo-notes-scroll' });
    this.scrollEl = scroll;

    if (!this.filtered.length) {
      const noneAtAll = !this.data.notes.some((n) => kind === 'all' || n.kind === kind);
      scroll.createDiv({ cls: 'koodo-empty koodo-notes-empty', text: this.t(noneAtAll ? 'notes.empty.none' : 'notes.empty') });
      this.restorePanelScroll(shell);
      return;
    }

    const map = this.currentChapterMap();
    if (this.bookKey && map) {
      this.renderChapterGroups(scroll, map);
    } else {
      this.renderFlatList(scroll);
    }

    this.restorePanelScroll(shell);
    this.updateToolbarButtons();
    this.updateStickyParent();
    scroll.addEventListener('scroll', () => {
      if (!this.scrollEl) return;
      this.updateStickyParent();
      const el = this.scrollEl;
      if (el.scrollHeight - el.scrollTop - el.clientHeight < 180) {
        this.renderNextPage();
      }
    });
  }

  private restorePanelScroll(shell: HTMLElement): void {
    const bp = shell.querySelector('.koodo-bookfilter') as HTMLElement | null;
    if (bp) bp.scrollTop = this.bookPanelScroll;
    const cp = shell.querySelector('.koodo-chapterfilter') as HTMLElement | null;
    if (cp) cp.scrollTop = this.chapterPanelScroll;
  }

  private renderFlatList(scroll: HTMLElement): void {
    this.grouped = false;
    this.stickyParentEl = null;
    this.groupStates.clear();
    const grid = scroll.createDiv({ cls: 'koodo-notes-grid' });
    this.gridEl = grid;
    this.cols = [grid.createDiv({ cls: 'koodo-notes-col' }), grid.createDiv({ cls: 'koodo-notes-col' })];
    this.colHeights = [0, 0];
    this.cardQueue = this.filtered.map((note) => ({ note, groupKey: '' }));
    this.rendered = 0;
    this.renderNextPage();
  }

  /** 单本书：按章节目录树顺序分组，组内沿用当前时间排序；每章自己的两列错落布局 */
  private renderChapterGroups(scroll: HTMLElement, map: ChapterMap): void {
    this.grouped = true;
    this.gridEl = null;
    const orderIndex = new Map<string, number>();
    map.order.forEach((p, i) => orderIndex.set(p, i));
    const buckets = new Map<string, NoteItem[]>();
    for (const note of this.filtered) {
      const p = map.keyPaths[note.key] || '';
      const key = p && map.byPath.has(p) ? p : '__other:' + String(note.chapter || '');
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key)!.push(note);
    }
    const keys = Array.from(buckets.keys()).sort((a, b) => {
      const ia = orderIndex.has(a) ? (orderIndex.get(a) as number) : Number.MAX_SAFE_INTEGER;
      const ib = orderIndex.has(b) ? (orderIndex.get(b) as number) : Number.MAX_SAFE_INTEGER;
      if (ia !== ib) return ia - ib;
      return a.localeCompare(b);
    });

    const sticky = scroll.createDiv({ cls: 'koodo-sticky-parent is-hidden' });
    this.stickyParentEl = sticky;
    const groupsEl = scroll.createDiv({ cls: 'koodo-notes-groups' });
    this.groupStates = new Map();
    this.cardQueue = [];
    for (const key of keys) {
      const notes = buckets.get(key) as NoteItem[];
      const node = map.byPath.get(key);
      const label = node
        ? this.chapterNodeLabel(node)
        : String(notes[0]?.chapter || '').trim() || this.t('notes.unchaptered');
      const collapsed = this.collapsedGroups.has(key);
      const section = groupsEl.createDiv({
        cls: 'koodo-note-group' + (collapsed ? ' is-collapsed' : ''),
        attr: { 'data-chapter': key },
      });
      const head = section.createDiv({ cls: 'koodo-note-group-head', attr: { title: label } });
      const chev = head.createEl('button', {
        cls: 'koodo-note-group-chev' + (collapsed ? '' : ' is-open'),
        text: collapsed ? '›' : '⌄',
        attr: { type: 'button', 'aria-expanded': collapsed ? 'false' : 'true' },
      });
      head.createSpan({ cls: 'koodo-note-group-title', text: label });
      head.createSpan({ cls: 'koodo-note-group-count', text: this.t('notes.itemCount', { n: notes.length }) });
      const body = section.createDiv({ cls: 'koodo-note-group-body' + (collapsed ? ' is-collapsed' : '') });
      const grid = body.createDiv({ cls: 'koodo-notes-grid koodo-note-group-grid' });
      const cols = [grid.createDiv({ cls: 'koodo-notes-col' }), grid.createDiv({ cls: 'koodo-notes-col' })];
      this.groupStates.set(key, { cols, colHeights: [0, 0], section, body, chevron: chev });
      for (const note of notes) this.cardQueue.push({ note, groupKey: key });
      head.addEventListener('click', () => {
        const st = this.groupStates.get(key);
        if (!st) return;
        const next = !this.collapsedGroups.has(key);
        if (next) this.collapsedGroups.add(key);
        else this.collapsedGroups.delete(key);
        section.toggleClass('is-collapsed', next);
        body.toggleClass('is-collapsed', next);
        st.chevron.setText(next ? '›' : '⌄');
        st.chevron.toggleClass('is-open', !next);
        st.chevron.setAttr('aria-expanded', next ? 'false' : 'true');
        this.updateStickyParent();
      });
    }
    this.rendered = 0;
    this.renderNextPage();
  }

  /**
   * 浏览卡片时：当前所在章节若有父节，把父节名固定显示在卡片区顶部；
   * 滚到下一个父节（或顶层章节）时换成新的父节 / 消失。
   */
  private updateStickyParent(): void {
    const bar = this.stickyParentEl;
    const scroll = this.scrollEl;
    if (!bar || !scroll) return;
    const map = this.currentChapterMap();
    if (!map || !this.grouped) {
      bar.addClass('is-hidden');
      return;
    }
    const sections = Array.from(scroll.querySelectorAll('.koodo-note-group')) as any[];
    if (!sections.length) {
      bar.addClass('is-hidden');
      return;
    }
    const top =
      typeof (scroll as any).getBoundingClientRect === 'function' ? (scroll as any).getBoundingClientRect().top : 0;
    let current: any = null;
    for (const sec of sections) {
      const rect = typeof sec.getBoundingClientRect === 'function' ? sec.getBoundingClientRect() : null;
      if (!rect || rect.bottom > top + 8) {
        current = sec;
        break;
      }
    }
    if (!current) {
      bar.addClass('is-hidden');
      return;
    }
    const path = String(
      typeof current.getAttr === 'function' ? current.getAttr('data-chapter') : current.getAttribute('data-chapter') || ''
    );
    const node = map.byPath.get(path);
    const parentPath = node ? node.parentPath : '';
    const parent = parentPath ? map.byPath.get(parentPath) : undefined;
    if (!parent) {
      bar.addClass('is-hidden');
      return;
    }
    const label = this.chapterNodeLabel(parent);
    bar.setText(label);
    bar.setAttr('title', label);
    bar.removeClass('is-hidden');
  }

  private buildBookPanel(entries: ReturnType<typeof bookFilterList>): HTMLElement {
    const kind = this.kind || 'highlight';
    const panel = createDiv({ cls: 'koodo-bookfilter' });
    const total = entries.reduce((sum, e) => sum + e.count, 0);
    const all = panel.createDiv({
      cls: 'koodo-bookfilter-item koodo-bookfilter-all' + (!this.bookKey ? ' is-active' : ''),
      attr: { 'data-book': '' },
    });
    const allKey: MessageKey =
      kind === 'note' ? 'notes.allNotes' : kind === 'highlight' ? 'notes.allHighlights' : 'notes.allAnnotations';
    all.createSpan({ cls: 'koodo-bookfilter-name', text: this.t(allKey) });
    all.createSpan({ cls: 'koodo-bookfilter-count', text: String(total) });
    all.addEventListener('click', () => {
      if (!this.bookKey && !this.chapterPanelOpen) return;
      this.bookKey = '';
      this.chapterSelected.clear();
      this.chapterPanelOpen = false;
      this.pageCount = 1;
      this.renderBody();
      this.updateClearButtons();
    });

    for (const e of entries) {
      const item = panel.createDiv({
        cls: 'koodo-bookfilter-item' + (this.bookKey === e.key ? ' is-active' : ''),
        attr: { 'data-book': e.key, title: e.name },
      });
      item.createSpan({ cls: 'koodo-bookfilter-name', text: e.name });
      item.createSpan({ cls: 'koodo-bookfilter-count', text: String(e.count) });
      item.addEventListener('click', () => {
        if (this.bookKey === e.key) {
          // 再点一次当前书：展开 / 收起章节筛选列表
          this.chapterPanelOpen = !this.chapterPanelOpen;
          if (this.chapterPanelOpen) void this.ensureChapterMap(e.key);
        } else {
          this.bookKey = e.key;
          this.chapterSelected.clear();
          this.chapterPanelOpen = true;
          void this.ensureChapterMap(e.key);
        }
        this.pageCount = 1;
        this.renderBody();
        this.updateClearButtons();
      });
    }
    return panel;
  }

  // ------------------------------------------------------------ 卡片与分页

  private renderNextPage(): void {
    const scroll = this.scrollEl;
    if (!scroll) return;
    const end = Math.min(this.filtered.length, this.pageCount * NOTES_PAGE_SIZE);
    for (let i = this.rendered; i < end; i++) {
      const entry = this.grouped ? this.cardQueue[i] : { note: this.filtered[i], groupKey: '' };
      if (!entry) continue;
      const item = entry.note;
      const card = this.buildCard(item);
      let cols = this.cols;
      let heights = this.colHeights;
      if (this.grouped) {
        const st = this.groupStates.get(entry.groupKey);
        if (!st) continue;
        cols = st.cols;
        heights = st.colHeights;
      }
      // 最短列优先：每次把卡片放进当前高度更矮的一列（不再是 i % 2 交替，卡高差大时不会越积越偏）
      let ci = 0;
      if (cols.length > 1 && heights.length === cols.length) {
        ci = heights[0] <= heights[1] ? 0 : 1;
      }
      const col = cols.length ? cols[ci] : scroll;
      col.appendChild(card);
      if (heights.length > ci) {
        const real = Number((card as any).offsetHeight) || 0;
        const h = real > 0 ? real : this.estimateCardHeight(item);
        heights[ci] += h + 14;
      }
      if (!this.grouped) {
        this.cols = cols;
        this.colHeights = heights;
      }
    }
    this.rendered = end;
    this.updateLoadMore(scroll);
  }

  /** 没有布局高度时（隐藏 / 无头测试）按字数粗估卡片高度，只用于挑较矮的列 */
  private estimateCardHeight(n: NoteItem): number {
    const lineCount = (t: string) => (t ? Math.ceil(t.length / 40) : 0);
    let h = 82 + lineCount(n.kind === 'note' ? n.notes : n.text) * 21;
    if (n.kind === 'note' && n.text) h += 18 + lineCount(n.text) * 20;
    if (n.tags.length || n.color) h += 24;
    return h + 28;
  }

  private updateLoadMore(scroll: HTMLElement): void {
    const existing = this.loadMoreEl;
    const remaining = this.filtered.length - this.rendered;
    if (remaining <= 0) {
      if (existing && existing.parentElement) existing.remove();
      this.loadMoreEl = null;
      return;
    }
    if (existing && existing.isConnected !== false && existing.parentElement === scroll) {
      existing.setText(this.t('notes.loadMore', { n: remaining }));
      return;
    }
    const btn = scroll.createEl('button', {
      cls: 'koodo-btn koodo-notes-load-more',
      text: this.t('notes.loadMore', { n: remaining }),
      attr: { type: 'button' },
    });
    btn.addEventListener('click', () => {
      this.pageCount += 1;
      this.renderNextPage();
    });
    this.loadMoreEl = btn;
  }

  // ------------------------------------------------------------ 卡片动作（块链接 / 跳转 / 复制文本）

  private async locateNote(n: NoteItem, btn?: HTMLButtonElement): Promise<LocateResult | null> {
    if (btn) btn.disabled = true;
    try {
      return await this.plugin.locateNote(n.key);
    } catch (e) {
      new Notice(this.plugin.describeError(e), 6000);
      return null;
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  /**
   * 块链接 `[[路径#^k-key|别名]]` / 块引用 `![[路径#^k-key|别名]]`；路径为库内相对路径，不含 .md。
   * 块引用同样加别名（Obsidian 里 `![[…|别名]]` 该嵌入还是嵌入、不会只显示文字；以后想把
   * `![[…]]` 改成 `[[…]]` 时别名已经在了，不用重新复制）。
   */
  private noteLink(loc: LocateResult, embed: boolean, alias = ''): string {
    const target = String(loc.target || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const file = String(loc.file || '').replace(/\.md$/i, '');
    if (!target || !file || !loc.blockId) return '';
    const al = alias ? `|${alias}` : '';
    return `${embed ? '!' : ''}[[${target}/${file}#${loc.blockId}${al}]]`;
  }

  /**
   * 复制块链接用的别名（按设置 linkAliasMode）：
   *   none              不使用别名
   *   file-heading      文件名-最近的父标题（没有则文件名）
   *   book-file-heading 书名-文件名-最近的父标题（没有则书名-文件名）【默认】
   *   heading           最近的父标题（没有则文件名）
   */
  private linkAlias(loc: LocateResult, n: NoteItem): string {
    const mode = this.plugin.settings.linkAliasMode;
    if (mode === 'none') return '';
    const fileBase = String(loc.file || '').replace(/\.md$/i, '');
    const heading = String(loc.heading || '').trim();
    let alias = '';
    if (mode === 'file-heading') alias = heading ? `${fileBase}-${heading}` : fileBase;
    else if (mode === 'heading') alias = heading || fileBase;
    else alias = heading ? `${n.bookName}-${fileBase}-${heading}` : `${n.bookName}-${fileBase}`;
    return alias.replace(/[\r\n]+/g, ' ').replace(/\|/g, '-').replace(/\[/g, '(').replace(/\]/g, ')').trim();
  }

  private async copyToClipboard(text: string, okKey: MessageKey): Promise<void> {
    try {
      const clip = (navigator as any)?.clipboard;
      if (clip && typeof clip.writeText === 'function') await clip.writeText(text);
    } catch (e) {
      // 剪贴板不可用也照样提示（和之前的复制按钮行为一致）
    }
    new Notice(this.t(okKey), 3000);
  }

  private async copyBlockLink(n: NoteItem, embed: boolean, btn?: HTMLButtonElement): Promise<void> {
    const loc = await this.locateNote(n, btn);
    if (!loc) return;
    if (!loc.file) {
      new Notice(this.t('notes.notImported'), 5000);
      return;
    }
    if (!loc.blockId || !loc.hasBlock) {
      new Notice(this.t('notes.needResync'), 6000);
      return;
    }
    const link = this.noteLink(loc, embed, this.linkAlias(loc, n));
    if (!link) {
      new Notice(this.t('notes.needResync'), 6000);
      return;
    }
    await this.copyToClipboard(link, embed ? 'notes.copiedRef' : 'notes.copiedLink');
  }

  /** 跳转到生成的笔记：有块 ID 就开在新标签并定位到那一段；旧文件没有块 ID 则只打开文件并提示重新同步 */
  private async jumpToNote(n: NoteItem, btn?: HTMLButtonElement): Promise<void> {
    const loc = await this.locateNote(n, btn);
    if (!loc) return;
    const target = String(loc.target || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!loc.file || !target) {
      new Notice(this.t('notes.notImported'), 5000);
      return;
    }
    const base = `${target}/${loc.file}`;
    if (loc.blockId && loc.hasBlock) {
      await this.plugin.openVaultLink(`${base}#${loc.blockId}`);
      return;
    }
    await this.plugin.openVaultLink(base);
    new Notice(this.t('notes.openedWithoutBlock'), 6000);
  }

  /** 复制文本：由桥接按正文同一套规则组装（高亮原文 + para_gap 空行 + note_prefix + 批注），前端不写死 */
  private async copyNoteText(n: NoteItem, btn?: HTMLButtonElement): Promise<void> {
    const loc = await this.locateNote(n, btn);
    if (!loc) return;
    const text = String(loc.copyText || '');
    if (!text) {
      new Notice(this.t('notes.copyEmpty'), 4000);
      return;
    }
    await this.copyToClipboard(text, 'notes.copiedText');
  }

  private buildCard(n: NoteItem): HTMLElement {
    const sem = this.semanticForNote(n);
    const semColor = this.semanticColorForNote(n);
    const card = createDiv({
      cls: 'koodo-note-card is-' + n.kind + (sem ? ' is-colored' : ''),
      attr: { 'data-key': n.key, 'data-book': n.bookKey },
    });
    if (sem && semColor) card.setAttr('style', `--koodo-note-color:${semColor}`);

    card.createDiv({ cls: 'koodo-note-card-time', text: formatNoteTime(n.timestamp) });

    if (n.kind === 'note') {
      const noteEl = card.createDiv({ cls: 'koodo-note-card-note' });
      noteEl.setText(n.notes);
      if (n.text) card.createDiv({ cls: 'koodo-note-card-quote', text: n.text });
    } else {
      card.createDiv({ cls: 'koodo-note-card-text', text: n.text });
    }

    if (sem || n.tags.length) {
      const badges = card.createDiv({ cls: 'koodo-note-badges' });
      if (sem) {
        const b = badges.createSpan({ cls: 'koodo-note-tag is-semantic', text: sem });
        if (semColor) b.setAttr('style', `--koodo-note-color:${semColor}`);
      }
      for (const tag of n.tags) {
        badges.createSpan({ cls: 'koodo-note-tag is-koodo', text: tag });
      }
    }

    const cite = this.t('notes.citation', { book: n.bookName, chapter: this.chapterLabelForNote(n) });
    card.createDiv({ cls: 'koodo-note-citation', text: cite, attr: { title: cite } });

    // 按钮顺序：复制块链接 / 复制块引用 / 跳转到笔记（对应内容）/ 在 Koodo Reader 中打开 / 复制文本
    const actions = card.createDiv({ cls: 'koodo-note-actions' });
    const addBtn = (cls: string, title: string, svg?: string, text?: string): HTMLButtonElement => {
      const b = actions.createEl('button', {
        cls: 'koodo-icon-btn ' + cls,
        attr: { type: 'button', title, 'aria-label': title },
      });
      if (svg) b.innerHTML = svg;
      else b.setText(text || '');
      return b;
    };
    const linkBtn = addBtn('koodo-note-blink', this.t('notes.copyBlockLink'), LINK_SVG);
    linkBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void this.copyBlockLink(n, false, linkBtn);
    });
    const refBtn = addBtn('koodo-note-bref', this.t('notes.copyBlockRef'), LINK_REF_SVG);
    refBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void this.copyBlockLink(n, true, refBtn);
    });
    const jumpBtn = addBtn('koodo-note-jump', this.t('notes.jumpToNote'), FILE_SYMLINK_SVG);
    jumpBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void this.jumpToNote(n, jumpBtn);
    });
    const openBtn = addBtn('koodo-note-open', this.t('shelf.menu.openKoodo'), OPEN_SVG);
    openBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      window.open('koodo-reader://open-note?noteKey=' + encodeURIComponent(n.key), '_blank');
    });
    const copyBtn = addBtn('koodo-note-copytext', this.t('notes.copyText'), undefined, '⧉');
    copyBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void this.copyNoteText(n, copyBtn);
    });
    return card;
  }
}
