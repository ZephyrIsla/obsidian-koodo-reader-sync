import { Notice } from 'obsidian';
import type KoodoSyncPlugin from '../main';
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
      const card = this.buildCard(this.filtered[i]);
      const col = this.cols.length ? this.cols[i % this.cols.length] : grid;
      col.appendChild(card);
    }
    this.rendered = end;
    this.updateLoadMore(scroll);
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

    const actions = card.createDiv({ cls: 'koodo-note-actions' });
    const openBtn = actions.createEl('button', {
      cls: 'koodo-icon-btn koodo-note-open',
      text: '↗',
      attr: { type: 'button', title: this.t('shelf.menu.openKoodo'), 'aria-label': this.t('shelf.menu.openKoodo') },
    });
    openBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      window.open('koodo-reader://open-note?noteKey=' + encodeURIComponent(n.key), '_blank');
    });
    const copyBtn = actions.createEl('button', {
      cls: 'koodo-icon-btn koodo-note-copy',
      text: '⧉',
      attr: { type: 'button', title: this.t('notes.copyLink'), 'aria-label': this.t('notes.copyLink') },
    });
    copyBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const link = 'koodo-reader://open-note?noteKey=' + n.key;
      try {
        const clip = (navigator as any)?.clipboard;
        if (clip && typeof clip.writeText === 'function') {
          void clip.writeText(link).then(
            () => new Notice(this.t('notes.copied'), 3000),
            () => new Notice(this.t('notes.copied'), 3000)
          );
        } else {
          new Notice(this.t('notes.copied'), 3000);
        }
      } catch (e) {
        new Notice(this.t('notes.copied'), 3000);
      }
    });
    return card;
  }
}
