import { Notice } from 'obsidian';
import type KoodoSyncPlugin from '../main';
import type { LocateResult } from '../main';
import type { MessageKey } from '../i18n';
import { visibleBooks, type ShelfCatalog } from '../shelf/data';
import {
  NOTES_PAGE_SIZE,
  bookFilterList,
  filterNotes,
  formatNoteTime,
  presetEntries,
  semanticTagOf,
  type NoteItem,
  type NoteKind,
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
 * 「我的高亮 / 我的笔记」页面（Koodo 风格卡片列表）。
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

  private kind: NoteKind | null = null;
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

  // 分页状态
  private filtered: NoteItem[] = [];
  private pageCount = 1;
  private rendered = 0;

  constructor(opts: NotesPageOptions) {
    this.plugin = opts.plugin;
    this.getCatalog = opts.getCatalog;
    this.onOpenSettings = opts.onOpenSettings;
  }

  private t(key: MessageKey, params?: Record<string, string | number>): string {
    return this.plugin.t(key, params);
  }

  private presetMap(): Record<string, string> {
    const s = this.plugin.settings;
    const all = s.tagPresets || {};
    return all[s.tagPreset] || all[Object.keys(all)[0]] || {};
  }

  // ------------------------------------------------------------ 生命周期

  /** 切换到高亮/笔记页；kind 变化时重置筛选与分页（每次打开自动弹出图书面板） */
  show(kind: NoteKind, toolbarEl: HTMLElement, contentEl: HTMLElement): void {
    if (this.kind !== kind || !this.mounted) {
      this.kind = kind;
      this.query = '';
      this.bookKey = '';
      this.semanticStates.clear();
      this.koodoStates.clear();
      this.order = 'desc';
      this.bookPanelOpen = true;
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
    const search = top.createEl('input', {
      cls: 'koodo-search koodo-notes-search',
      attr: {
        type: 'search',
        placeholder: this.t(kind === 'note' ? 'notes.search.note' : 'notes.search.highlight'),
        'aria-label': this.t(kind === 'note' ? 'notes.search.note' : 'notes.search.highlight'),
      },
    });
    search.value = this.query;
    search.addEventListener('input', () => {
      this.query = search.value;
      this.pageCount = 1;
      this.renderBody();
      this.updateClearBtn();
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
    const presetMap = this.presetMap();

    const g1 = tagRows.createDiv({ cls: 'koodo-tag-group koodo-tag-group-1' });
    g1.createSpan({ cls: 'koodo-tag-group-label', text: this.t('notes.tags1') });
    g1.createSpan({ cls: 'koodo-tag-sep', text: '|' });
    for (const ent of presetEntries(presetMap)) {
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
        this.updateClearBtn();
      });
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
        this.updateClearBtn();
      });
    }

    const actions = tagBar.createDiv({ cls: 'koodo-notes-tag-actions' });
    const info = actions.createSpan({
      cls: 'koodo-info',
      attr: { title: this.t('notes.filterRules'), 'aria-label': this.t('notes.filterRules'), role: 'img' },
    });
    info.innerHTML = INFO_SVG;

    const clear = actions.createEl('button', {
      cls: 'koodo-btn is-small koodo-notes-clear',
      text: this.t('notes.clear'),
      attr: { type: 'button' },
    });
    clear.addEventListener('click', () => {
      this.query = '';
      this.bookKey = '';
      this.semanticStates.clear();
      this.koodoStates.clear();
      this.pageCount = 1;
      this.renderAll();
    });
    this.updateClearBtn();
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

  private hasActiveFilters(): boolean {
    return !!(this.query.trim() || this.bookKey || this.semanticStates.size || this.koodoStates.size);
  }

  private updateClearBtn(): void {
    const btn = this.toolbarEl?.querySelector('.koodo-notes-clear') as HTMLElement | null;
    if (btn) btn.toggleClass('is-hidden', !this.hasActiveFilters());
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
    this.filtered = filterNotes(this.data.notes, {
      kind: this.kind,
      bookKey: this.bookKey,
      query: this.query,
      semanticInclude: sem.inc,
      semanticExclude: sem.exc,
      koodoInclude: koo.inc,
      koodoExclude: koo.exc,
      presetMap: this.presetMap(),
      order: this.order,
    });
  }

  private renderBody(): void {
    const wrap = this.contentEl;
    const kind = this.kind;
    if (!wrap || !kind) return;
    wrap.empty();
    this.scrollEl = null;
    this.gridEl = null;
    this.loadMoreEl = null;
    wrap.toggleClass('koodo-notes-mode', true);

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
    if (this.bookKey && !entries.some((e) => e.key === this.bookKey)) this.bookKey = '';

    const shell = wrap.createDiv({ cls: 'koodo-notes-shell' + (this.bookPanelOpen ? '' : ' is-panel-closed') });
    if (this.bookPanelOpen) {
      shell.appendChild(this.buildBookPanel(entries));
    }

    this.applyFilters();
    const scroll = shell.createDiv({ cls: 'koodo-notes-scroll' });
    this.scrollEl = scroll;

    if (!this.filtered.length) {
      const noneAtAll = !this.data.notes.some((n) => n.kind === kind);
      scroll.createDiv({ cls: 'koodo-empty koodo-notes-empty', text: this.t(noneAtAll ? 'notes.empty.none' : 'notes.empty') });
      return;
    }

    const grid = scroll.createDiv({ cls: 'koodo-notes-grid' });
    this.gridEl = grid;
    this.cols = [grid.createDiv({ cls: 'koodo-notes-col' }), grid.createDiv({ cls: 'koodo-notes-col' })];
    this.colHeights = [0, 0];
    this.rendered = 0;
    this.renderNextPage();
    scroll.addEventListener('scroll', () => {
      if (!this.scrollEl) return;
      const el = this.scrollEl;
      if (el.scrollHeight - el.scrollTop - el.clientHeight < 180) {
        this.renderNextPage();
      }
    });
  }

  private buildBookPanel(entries: ReturnType<typeof bookFilterList>): HTMLElement {
    const kind = this.kind || 'highlight';
    const panel = createDiv({ cls: 'koodo-bookfilter' });
    const total = entries.reduce((sum, e) => sum + e.count, 0);
    const all = panel.createDiv({
      cls: 'koodo-bookfilter-item koodo-bookfilter-all' + (!this.bookKey ? ' is-active' : ''),
      attr: { 'data-book': '' },
    });
    all.createSpan({ cls: 'koodo-bookfilter-name', text: this.t(kind === 'note' ? 'notes.allNotes' : 'notes.allHighlights') });
    all.createSpan({ cls: 'koodo-bookfilter-count', text: String(total) });
    all.addEventListener('click', () => {
      if (!this.bookKey) return;
      this.bookKey = '';
      this.pageCount = 1;
      this.renderBody();
    });

    for (const e of entries) {
      const item = panel.createDiv({
        cls: 'koodo-bookfilter-item' + (this.bookKey === e.key ? ' is-active' : ''),
        attr: { 'data-book': e.key, title: e.name },
      });
      item.createSpan({ cls: 'koodo-bookfilter-name', text: e.name });
      item.createSpan({ cls: 'koodo-bookfilter-count', text: String(e.count) });
      item.addEventListener('click', () => {
        this.bookKey = e.key;
        this.pageCount = 1;
        this.renderBody();
      });
    }
    return panel;
  }

  // ------------------------------------------------------------ 卡片与分页

  private renderNextPage(): void {
    const grid = this.gridEl;
    const scroll = this.scrollEl;
    if (!grid || !scroll) return;
    const end = Math.min(this.filtered.length, this.pageCount * NOTES_PAGE_SIZE);
    for (let i = this.rendered; i < end; i++) {
      const item = this.filtered[i];
      const card = this.buildCard(item);
      // 最短列优先：每次把卡片放进当前高度更矮的一列（不再是 i % 2 交替，卡高差大时不会越积越偏）
      let ci = 0;
      if (this.cols.length > 1 && this.colHeights.length === this.cols.length) {
        ci = this.colHeights[0] <= this.colHeights[1] ? 0 : 1;
      }
      const col = this.cols.length ? this.cols[ci] : grid;
      col.appendChild(card);
      if (this.colHeights.length > ci) {
        const real = Number((card as any).offsetHeight) || 0;
        const h = real > 0 ? real : this.estimateCardHeight(item);
        this.colHeights[ci] += h + 14;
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
    const presetMap = this.presetMap();
    const sem = semanticTagOf(n, presetMap);
    const card = createDiv({
      cls: 'koodo-note-card is-' + n.kind + (sem ? ' is-colored' : ''),
      attr: { 'data-key': n.key, 'data-book': n.bookKey },
    });
    if (sem && n.color) card.setAttr('style', `--koodo-note-color:${n.color}`);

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
        if (n.color) b.setAttr('style', `--koodo-note-color:${n.color}`);
      }
      for (const tag of n.tags) {
        badges.createSpan({ cls: 'koodo-note-tag is-koodo', text: tag });
      }
    }

    const cite = this.t('notes.citation', { book: n.bookName, chapter: n.chapter });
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
