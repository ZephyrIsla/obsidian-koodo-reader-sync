import { ItemView, Menu, Notice, type WorkspaceLeaf } from 'obsidian';
import type KoodoSyncPlugin from '../main';
import type { MessageKey } from '../i18n';
import { CoverCache } from '../shelf/covers';
import {
  initialOf,
  navCounts,
  progressText,
  statusOf,
  visibleBooks,
  type BookStatus,
  type ShelfBook,
  type ShelfCatalog,
  type ShelfNav,
  type ShelfViewMode,
  type SortOrder,
  type SortKey,
  type StatusFilter,
} from '../shelf/data';
import type { NoteFilterKind } from '../notes/data';
import { NotesPage } from './notes-page';
import { BookDetailPage } from './book-detail-page';
import { createSearchBox } from '../ui/search-box';

export const VIEW_TYPE_SHELF = 'koodo-shelf';

interface ShelfUiState {
  nav: ShelfNav;
  query: string;
  status: StatusFilter;
}

const SORT_KEYS: SortKey[] = ['recent', 'progress', 'name'];
const STATUS_KEYS: StatusFilter[] = ['all', 'new', 'synced', 'dirty', 'edited'];
const VIEW_MODES: ShelfViewMode[] = ['cover', 'card', 'list'];

function statusLabelKey(s: BookStatus): MessageKey {
  if (s === 'empty') return 'shelf.status.empty';
  if (s === 'new') return 'shelf.status.new';
  if (s === 'dirty') return 'shelf.status.dirty';
  if (s === 'edited') return 'shelf.status.edited';
  return 'shelf.status.synced';
}

function viewLabelKey(m: ShelfViewMode): MessageKey {
  if (m === 'card') return 'shelf.view.card';
  if (m === 'list') return 'shelf.view.list';
  return 'shelf.view.cover';
}

/**
 * 书架视图：在主工作区新标签页里展示 Koodo 里有高亮的书。
 * 左侧导航（我的高亮 / 我的收藏 / 含标注书的书架）、顶部搜索/筛选/排序/三视图切换，
 * 书卡上可直接导入、多选批量导入、打开 Koodo / Detail 页。
 */
export class ShelfView extends ItemView {
  private plugin: KoodoSyncPlugin;
  private coverCache = new CoverCache();
  private root: HTMLElement | null = null;
  private sidebarEl: HTMLElement | null = null;
  private toolbarEl: HTMLElement | null = null;
  private batchEl: HTMLElement | null = null;
  private contentWrap: HTMLElement | null = null;

  private notesPage: NotesPage;
  private detailPage: BookDetailPage;
  private detailKey: string | null = null;
  /** 进详情页前书架列表的滚动位置（返回书架时滚回原处，不要跳回顶部） */
  private shelfScroll = 0;
  private catalog: ShelfCatalog | null = null;
  private loading = false;
  private error = '';
  private busy = false;
  private loadSeq = 0;
  private unsub: (() => void) | null = null;

  private ui: ShelfUiState = { nav: { type: 'all' }, query: '', status: 'all' };
  private selected = new Set<string>();
  private cardEls = new Map<string, HTMLElement>();
  /** 当前列表里实际显示出来的书（全选只针对它们） */
  private visibleKeys: string[] = [];

  constructor(leaf: WorkspaceLeaf, plugin: KoodoSyncPlugin) {
    super(leaf);
    this.plugin = plugin;
    this.notesPage = new NotesPage({
      plugin,
      getCatalog: () => this.catalog,
      onOpenSettings: () => this.openSettings(),
    });
    this.detailPage = new BookDetailPage({
      plugin,
      onBack: () => this.closeBookDetail(),
      onChanged: () => {
        void this.reloadCatalog();
      },
      getCoverUrl: (key: string) => {
        const b = this.catalog?.books.find((x) => x.key === key);
        return b ? this.coverCache.get(b.key, b.cover).url : '';
      },
    });
  }

  getViewType(): string {
    return VIEW_TYPE_SHELF;
  }

  getDisplayText(): string {
    return this.plugin.t('shelf.title');
  }

  getIcon(): any {
    return 'book-open';
  }

  private t(key: MessageKey, params?: Record<string, string | number>): string {
    return this.plugin.t(key, params);
  }

  async onOpen(): Promise<void> {
    this.contentEl.empty();
    this.contentEl.addClass('koodo-view-host');
    this.root = this.contentEl.createDiv({ cls: 'koodo-view koodo-shelf-view' });
    this.buildLayout();
    this.unsub = this.plugin.onShelfChange((reason) => this.onPluginChange(reason));
    this.busy = this.plugin.isBusy();
    this.root.toggleClass('is-busy', this.busy);
    await this.reloadCatalog();
  }

  async onClose(): Promise<void> {
    if (this.unsub) {
      this.unsub();
      this.unsub = null;
    }
    this.notesPage.hide();
    this.detailPage.hide();
    this.detailKey = null;
    this.coverCache.dispose();
    this.cardEls.clear();
    this.root = null;
    this.sidebarEl = null;
    this.toolbarEl = null;
    this.batchEl = null;
    this.contentWrap = null;
  }

  // ------------------------------------------------------------ 布局骨架

  private buildLayout(): void {
    const root = this.root;
    if (!root) return;
    root.empty();
    this.cardEls.clear();
    this.sidebarEl = root.createDiv({ cls: 'koodo-sb' });
    const main = root.createDiv({ cls: 'koodo-main' });
    this.toolbarEl = main.createDiv({ cls: 'koodo-toolbar' });
    this.batchEl = main.createDiv({ cls: 'koodo-batch is-hidden' });
    this.contentWrap = main.createDiv({ cls: 'koodo-content' });
    this.renderSidebar();
    this.renderMode();
  }

  /** 我的标注 / 我的笔记 / 我的高亮 → Koodo 风格笔记页；其余 → 书架书籍视图 */
  private notesKind(): NoteFilterKind | null {
    if (this.ui.nav.type === 'annotations') return 'all';
    if (this.ui.nav.type === 'highlights') return 'highlight';
    if (this.ui.nav.type === 'notes') return 'note';
    return null;
  }

  private sortKey(): SortKey {
    const v = this.plugin.settings.shelfSort;
    return v === 'name' ? 'name' : v === 'recent' ? 'recent' : 'progress';
  }

  private openBookDetail(book: ShelfBook): void {
    this.shelfScroll = this.contentWrap?.scrollTop ?? 0;
    this.detailKey = book.key;
    this.selected.clear();
    this.renderMode();
  }

  private closeBookDetail(): void {
    this.detailKey = null;
    this.renderMode();
    if (this.contentWrap) this.contentWrap.scrollTop = this.shelfScroll;
  }

  private sortOrder(): SortOrder {
    return this.plugin.settings.shelfSortOrder === 'asc' ? 'asc' : 'desc';
  }

  private async saveShelfSettings(): Promise<void> {
    try {
      await this.plugin.saveSettings();
    } catch (e) {
      console.error('[koodo-sync] save settings failed:', e);
    }
  }

  private renderMode(): void {
    const kind = this.notesKind();
    if (kind && this.toolbarEl && this.contentWrap) {
      if (this.detailKey) {
        this.detailKey = null;
        this.detailPage.hide();
      }
      this.batchEl?.addClass('is-hidden');
      this.notesPage.show(kind, this.toolbarEl, this.contentWrap);
      return;
    }
    if (this.detailKey && this.toolbarEl && this.contentWrap) {
      const book = this.catalog?.books.find((b) => b.key === this.detailKey);
      if (book) {
        this.notesPage.hide();
        this.batchEl?.addClass('is-hidden');
        this.toolbarEl.removeClass('koodo-notes-toolbar-bar');
        this.contentWrap.removeClass('koodo-notes-mode');
        this.detailPage.show(this.toolbarEl, this.contentWrap, book);
        return;
      }
      this.detailKey = null;
    }
    this.notesPage.hide();
    this.detailPage.hide();
    this.toolbarEl?.removeClass('koodo-notes-toolbar-bar');
    this.contentWrap?.removeClass('koodo-notes-mode');
    this.contentWrap?.removeClass('koodo-detail-mode');
    this.buildToolbar();
    this.renderBatch();
    this.renderContent();
  }

  // ------------------------------------------------------------ 顶部工具栏（静态控件只建一次）

  private buildToolbar(): void {
    const bar = this.toolbarEl;
    if (!bar) return;
    bar.empty();

    createSearchBox(bar, {
      placeholder: this.t('shelf.search.placeholder'),
      clearTitle: this.t('search.clear'),
      value: this.ui.query,
      onInput: (v) => {
        this.ui.query = v;
        this.renderContent();
      },
    });

    const statusSel = bar.createEl('select', {
      cls: 'koodo-select koodo-select-status',
      attr: { 'aria-label': this.t('shelf.filter.all') },
    });
    for (const s of STATUS_KEYS) {
      const opt = statusSel.createEl('option', { text: this.statusOptionLabel(s) });
      opt.value = s;
    }
    statusSel.value = this.ui.status;
    statusSel.addEventListener('change', () => {
      this.ui.status = statusSel.value as StatusFilter;
      this.renderContent();
    });

    const sortSel = bar.createEl('select', {
      cls: 'koodo-select koodo-select-sort',
      attr: { 'aria-label': this.t('shelf.sort.progress') },
    });
    for (const s of SORT_KEYS) {
      const key = s === 'name' ? 'shelf.sort.name' : s === 'recent' ? 'shelf.sort.recent' : 'shelf.sort.progress';
      const opt = sortSel.createEl('option', { text: this.t(key) });
      opt.value = s;
    }
    sortSel.value = this.sortKey();
    sortSel.addEventListener('change', () => {
      const v = sortSel.value;
      this.plugin.settings.shelfSort = v === 'name' ? 'name' : v === 'recent' ? 'recent' : 'progress';
      void this.saveShelfSettings();
      this.renderContent();
    });

    const orderSel = bar.createEl('select', {
      cls: 'koodo-select koodo-select-order',
      attr: { 'aria-label': this.t('shelf.sort.order') },
    });
    for (const o of ['desc', 'asc'] as SortOrder[]) {
      const opt = orderSel.createEl('option', { text: this.t(o === 'asc' ? 'shelf.order.asc' : 'shelf.order.desc') });
      opt.value = o;
    }
    orderSel.value = this.sortOrder();
    orderSel.addEventListener('change', () => {
      this.plugin.settings.shelfSortOrder = orderSel.value === 'asc' ? 'asc' : 'desc';
      void this.saveShelfSettings();
      this.renderContent();
    });

    const seg = bar.createDiv({ cls: 'koodo-seg', attr: { role: 'group', 'aria-label': this.t('shelf.view.switch') } });
    for (const m of VIEW_MODES) {
      const btn = seg.createEl('button', { cls: 'koodo-seg-btn', text: this.t(viewLabelKey(m)), attr: { type: 'button' } });
      btn.dataset.mode = m;
      if (this.viewMode() === m) btn.addClass('is-active');
      btn.addEventListener('click', () => {
        void this.setViewMode(m);
      });
    }

    const selectAll = bar.createEl('button', {
      cls: 'koodo-btn koodo-select-all',
      text: this.t('shelf.selectAll'),
      attr: { type: 'button' },
    });
    selectAll.addEventListener('click', () => {
      this.toggleSelectAll();
    });

    const refresh = bar.createEl('button', {
      cls: 'koodo-btn koodo-refresh',
      text: this.t('shelf.refresh'),
      attr: { type: 'button' },
    });
    refresh.addEventListener('click', () => {
      if (this.busy) return;
      void this.reloadCatalog();
    });

    const indexRaw = String(this.plugin.settings.indexPage || '').trim();
    if (indexRaw) {
      const idxBtn = bar.createEl('button', {
        cls: 'koodo-btn koodo-open-index',
        text: this.t('shelf.openIndex'),
        attr: { type: 'button', title: indexRaw },
      });
      idxBtn.addEventListener('click', () => {
        void this.plugin.openIndexPage();
      });
    }

    bar.createSpan({ cls: 'koodo-toolbar-meta koodo-last-sync' });
    this.updateToolbarState();
  }

  private statusOptionLabel(s: StatusFilter): string {
    if (s === 'all') return this.t('shelf.filter.all');
    if (s === 'new') return this.t('shelf.filter.new');
    if (s === 'synced') return this.t('shelf.filter.synced');
    if (s === 'dirty') return this.t('shelf.filter.dirty');
    return this.t('shelf.filter.edited');
  }

  private viewMode(): ShelfViewMode {
    const m = this.plugin.settings.shelfView as ShelfViewMode;
    return VIEW_MODES.includes(m) ? m : 'cover';
  }

  private async setViewMode(mode: ShelfViewMode): Promise<void> {
    if (!VIEW_MODES.includes(mode)) return;
    this.plugin.settings.shelfView = mode;
    const seg = this.toolbarEl?.querySelector('.koodo-seg');
    if (seg) {
      for (const btn of Array.from(seg.querySelectorAll('.koodo-seg-btn'))) {
        btn.toggleClass('is-active', (btn as HTMLElement).dataset.mode === mode);
      }
    }
    this.renderContent();
    try {
      await this.plugin.saveSettings();
    } catch (e) {
      console.error('[koodo-sync] save shelfView failed:', e);
    }
  }

  private updateToolbarState(): void {
    const bar = this.toolbarEl;
    if (!bar) return;
    const refresh = bar.querySelector('.koodo-refresh') as HTMLButtonElement | null;
    if (refresh) refresh.disabled = this.busy;
    const meta = bar.querySelector('.koodo-last-sync') as HTMLElement | null;
    if (meta) {
      const time = this.plugin.lastSyncTimeText();
      meta.setText(time ? this.t('shelf.lastSync', { time }) : this.t('shelf.lastSync.never'));
    }
    const idx = bar.querySelector('.koodo-open-index') as HTMLButtonElement | null;
    if (idx) idx.toggleClass('is-hidden', !String(this.plugin.settings.indexPage || '').trim());
  }

  // ------------------------------------------------------------ 左侧导航

  private renderSidebar(): void {
    const sb = this.sidebarEl;
    if (!sb) return;
    sb.empty();
    const cat = this.catalog;
    const counts = cat ? navCounts(cat) : { all: 0, highlights: 0, notes: 0, annotations: 0, shelves: [] };
    const nav = this.ui.nav;

    sb.createDiv({ cls: 'koodo-sb-title', text: this.t('shelf.title') });

    const addItem = (label: string, count: number, active: boolean, title: string, onClick: () => void): HTMLElement => {
      const item = sb!.createDiv({ cls: 'koodo-sb-item' + (active ? ' is-active' : '') });
      if (title) item.setAttr('title', title);
      item.createSpan({ cls: 'koodo-sb-label', text: label });
      item.createSpan({ cls: 'koodo-sb-count', text: String(count) });
      item.addEventListener('click', onClick);
      return item;
    };

    // 顺序：全部图书 → 我的标注（高亮+笔记汇总）→ 我的笔记 → 我的高亮 → 我的书架
    // （我们的书架不做收藏功能，不显示「我的喜爱」）
    addItem(this.t('shelf.nav.all'), counts.all, nav.type === 'all', '', () => {
      this.setNav({ type: 'all' });
    });
    if (counts.annotations > 0) {
      addItem(this.t('shelf.nav.annotations'), counts.annotations, nav.type === 'annotations', '', () => {
        this.setNav({ type: 'annotations' });
      });
    }
    if (counts.notes > 0) {
      addItem(this.t('shelf.nav.notes'), counts.notes, nav.type === 'notes', '', () => {
        this.setNav({ type: 'notes' });
      });
    }
    addItem(this.t('shelf.nav.highlights'), counts.highlights, nav.type === 'highlights', '', () => {
      this.setNav({ type: 'highlights' });
    });
    if (counts.shelves.length) {
      sb.createDiv({ cls: 'koodo-sb-group', text: this.t('shelf.nav.shelves') });
      for (const s of counts.shelves) {
        const tip = this.t('shelf.nav.tooltipShelf', { count: s.count, total: s.total });
        addItem(s.name, s.count, nav.type === 'shelf' && nav.name === s.name, tip, () => {
          this.setNav({ type: 'shelf', name: s.name });
        });
      }
    }
  }

  private setNav(nav: ShelfNav): void {
    this.ui.nav = nav;
    this.detailKey = null;
    this.selected.clear();
    this.renderSidebar();
    this.renderMode();
  }

  private navStillValid(nav: ShelfNav, cat: ShelfCatalog): boolean {
    const counts = navCounts(cat);
    if (nav.type === 'all') return counts.all > 0;
    if (nav.type === 'annotations') return counts.annotations > 0;
    if (nav.type === 'highlights') return counts.highlights > 0;
    if (nav.type === 'notes') return counts.notes > 0;
    return counts.shelves.some((s) => s.name === nav.name);
  }

  // ------------------------------------------------------------ 批量条

  private renderBatch(): void {
    const el = this.batchEl;
    if (!el) return;
    el.empty();
    if (!this.selected.size) {
      el.addClass('is-hidden');
      return;
    }
    el.removeClass('is-hidden');
    el.toggleClass('is-busy', this.busy);
    el.createSpan({ cls: 'koodo-batch-label', text: this.t('shelf.selected', { n: this.selected.size }) });
    if (this.busy) {
      el.createSpan({ cls: 'koodo-batch-busy', text: this.t('shelf.busy') });
      return;
    }
    const imp = el.createEl('button', {
      cls: 'koodo-btn is-primary koodo-batch-import',
      text: this.t('shelf.importSelected'),
      attr: { type: 'button' },
    });
    imp.addEventListener('click', () => {
      void this.importSelected();
    });
    const clear = el.createEl('button', {
      cls: 'koodo-btn koodo-batch-clear',
      text: this.t('shelf.clearSelection'),
      attr: { type: 'button' },
    });
    clear.addEventListener('click', () => {
      this.selected.clear();
      for (const card of this.cardEls.values()) {
        card.toggleClass('is-selected', false);
        const cb = card.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
        if (cb) cb.checked = false;
      }
      this.renderBatch();
      this.updateSelectAllBtn();
    });
  }

  private toggleSelect(key: string, on: boolean): void {
    if (on) this.selected.add(key);
    else this.selected.delete(key);
    const card = this.cardEls.get(key);
    if (card) card.toggleClass('is-selected', on);
    this.renderBatch();
    this.updateSelectAllBtn();
  }

  private allVisibleSelected(): boolean {
    return this.visibleKeys.length > 0 && this.visibleKeys.every((k) => this.selected.has(k));
  }

  private updateSelectAllBtn(): void {
    const btn = this.toolbarEl?.querySelector('.koodo-select-all') as HTMLButtonElement | null;
    if (!btn) return;
    btn.setText(this.allVisibleSelected() ? this.t('shelf.selectNone') : this.t('shelf.selectAll'));
    btn.disabled = !this.visibleKeys.length;
  }

  /** 全选当前可见列表 / 再点一次取消这些书的选择 */
  private toggleSelectAll(): void {
    const on = !this.allVisibleSelected();
    for (const key of this.visibleKeys) {
      if (on) this.selected.add(key);
      else this.selected.delete(key);
      const card = this.cardEls.get(key);
      if (card) {
        card.toggleClass('is-selected', on);
        const cb = card.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
        if (cb) cb.checked = on;
      }
    }
    this.renderBatch();
    this.updateSelectAllBtn();
  }

  private async importSelected(): Promise<void> {
    if (this.busy || !this.catalog) return;
    const books = this.catalog.books.filter((b) => this.selected.has(b.key) && (b.notes || 0) > 0);
    if (!books.length) {
      if (this.selected.size) new Notice(this.t('shelf.nothingToImport'), 5000);
      return;
    }
    this.selected.clear();
    for (const card of this.cardEls.values()) card.removeClass('is-selected');
    this.updateSelectAllBtn();
    await this.importBooks(books);
  }

  private async importBooks(books: ShelfBook[]): Promise<void> {
    if (this.busy || !books.length) return;
    const prefix = books.length === 1 ? books[0].name : undefined;
    await this.plugin.runSyncForBooks(
      books.map((b) => ({ key: b.key, name: b.name })),
      prefix
    );
    this.renderBatch();
  }

  // ------------------------------------------------------------ 目录加载 / 事件

  private async reloadCatalog(): Promise<void> {
    const seq = ++this.loadSeq;
    if (!this.catalog) {
      this.loading = true;
      this.error = '';
      this.renderContent();
    }
    try {
      const cat = await this.plugin.fetchCatalog();
      if (seq !== this.loadSeq || !this.root) return;
      this.catalog = cat;
      this.loading = false;
      this.error = '';
      const keys = new Set(cat.books.map((b) => b.key));
      for (const k of Array.from(this.selected)) if (!keys.has(k)) this.selected.delete(k);
      if (!this.navStillValid(this.ui.nav, cat)) this.ui.nav = { type: 'all' };
      this.busy = this.plugin.isBusy();
      this.root.toggleClass('is-busy', this.busy);
      this.renderSidebar();
      if (this.notesKind()) {
        this.notesPage.refreshCatalog();
      } else if (this.detailKey) {
        this.detailPage.refreshBusy();
      } else {
        this.updateToolbarState();
        // 刷新书目时保持书架滚动位置（后台同步完成 / 返回书架后的重绘别跳回顶部）
        const keepScroll = this.contentWrap?.scrollTop ?? 0;
        this.renderContent();
        if (this.contentWrap) this.contentWrap.scrollTop = keepScroll;
        this.renderBatch();
      }
    } catch (e) {
      if (seq !== this.loadSeq || !this.root) return;
      this.loading = false;
      this.error = this.plugin.describeError(e);
      if (!this.notesKind()) {
        const keepScroll = this.contentWrap?.scrollTop ?? 0;
        this.renderContent();
        if (this.contentWrap) this.contentWrap.scrollTop = keepScroll;
      }
    }
  }

  private onPluginChange(reason: 'start' | 'end' | 'locale'): void {
    if (!this.root) return;
    if (reason === 'start') {
      this.busy = true;
      this.root.addClass('is-busy');
      if (this.detailKey) {
        this.detailPage.refreshBusy();
      } else if (!this.notesKind()) {
        this.updateToolbarState();
        this.renderBatch();
      }
      return;
    }
    if (reason === 'end') {
      this.busy = this.plugin.isBusy();
      this.root.toggleClass('is-busy', this.busy);
      if (this.detailKey) {
        this.detailPage.refreshBusy();
      } else if (!this.notesKind()) {
        this.updateToolbarState();
        this.renderBatch();
      }
      void this.reloadCatalog();
      return;
    }
    // locale：重建带文案的静态控件并重绘
    this.renderSidebar();
    if (this.notesKind()) {
      this.notesPage.renderAll();
    } else if (this.detailKey) {
      this.detailPage.renderAll();
    } else {
      this.buildToolbar();
      this.renderContent();
      this.renderBatch();
    }
  }

  // ------------------------------------------------------------ 内容区

  private renderContent(): void {
    const wrap = this.contentWrap;
    if (!wrap) return;
    wrap.empty();
    this.cardEls.clear();
    this.visibleKeys = [];
    const mode = this.viewMode();
    wrap.toggleClass('is-cover', mode === 'cover');
    wrap.toggleClass('is-card', mode === 'card');
    wrap.toggleClass('is-list', mode === 'list');

    if (this.loading) {
      wrap.createDiv({ cls: 'koodo-empty' }).createDiv({ cls: 'koodo-loading', text: this.t('shelf.loading') });
      this.updateSelectAllBtn();
      return;
    }
    if (this.error) {
      const box = wrap.createDiv({ cls: 'koodo-empty koodo-error' });
      box.createDiv({ cls: 'koodo-empty-title', text: this.t('shelf.error.title') });
      box.createDiv({ cls: 'koodo-empty-msg', text: this.error });
      const btn = box.createEl('button', { cls: 'koodo-btn', text: this.t('shelf.openSettings'), attr: { type: 'button' } });
      btn.addEventListener('click', () => this.openSettings());
      this.updateSelectAllBtn();
      return;
    }
    const cat = this.catalog;
    if (!cat) {
      wrap.createDiv({ cls: 'koodo-empty', text: this.t('shelf.empty.nav') });
      this.updateSelectAllBtn();
      return;
    }
    const books = visibleBooks(cat.books, { ...this.ui, sort: this.sortKey(), order: this.sortOrder() });
    if (!books.length) {
      const navOnly = visibleBooks(cat.books, { ...this.ui, query: '', status: 'all', sort: this.sortKey(), order: this.sortOrder() });
      const msg = navOnly.length ? this.t('shelf.empty.filter') : this.t('shelf.empty.nav');
      wrap.createDiv({ cls: 'koodo-empty', text: msg });
      this.updateSelectAllBtn();
      return;
    }
    this.visibleKeys = books.map((b) => b.key);
    if (mode === 'cover') {
      const grid = wrap.createDiv({ cls: 'koodo-shelf koodo-grid-cover' });
      for (const b of books) grid.appendChild(this.buildCoverCard(b));
    } else if (mode === 'card') {
      const grid = wrap.createDiv({ cls: 'koodo-shelf koodo-grid-card' });
      for (const b of books) grid.appendChild(this.buildCard(b));
    } else {
      const list = wrap.createDiv({ cls: 'koodo-list' });
      this.buildListHeader(list);
      for (const b of books) list.appendChild(this.buildRow(b));
    }
    this.updateSelectAllBtn();
  }

  private openSettings(): void {
    const setting: any = (this.app as any).setting;
    try {
      setting?.open?.();
      setting?.openTabById?.(this.plugin.manifest.id);
    } catch (e) {
      // ignore
    }
  }

  // ------------------------------------------------------------ 小零件

  private buildCover(book: ShelfBook, extraCls: string): HTMLElement {
    const wrap = createDiv({ cls: 'koodo-cover-wrap ' + extraCls });
    const entry = this.coverCache.get(book.key, book.cover);
    if (entry.url && !entry.missing) {
      wrap.createEl('img', {
        cls: 'koodo-cover',
        attr: { src: entry.url, alt: book.name, loading: 'lazy', draggable: 'false' },
      });
    } else {
      const ph = wrap.createDiv({ cls: 'koodo-cover-ph' });
      ph.createSpan({ cls: 'koodo-cover-initial', text: initialOf(book.name) });
    }
    return wrap;
  }

  private buildCheck(book: ShelfBook): HTMLElement {
    const label = createEl('label', { cls: 'koodo-check' });
    label.addEventListener('click', (ev) => ev.stopPropagation());
    const input = label.createEl('input', { attr: { type: 'checkbox', 'aria-label': book.name } });
    input.checked = this.selected.has(book.key);
    input.addEventListener('change', () => {
      this.toggleSelect(book.key, input.checked);
    });
    return label;
  }

  private buildImportBtn(book: ShelfBook, cls: string): HTMLButtonElement {
    const btn = createEl('button', {
      cls: 'koodo-btn is-primary koodo-card-import ' + cls,
      text: this.busy ? this.t('shelf.importing') : this.t('shelf.import'),
      attr: { type: 'button' },
    });
    btn.disabled = this.busy;
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void this.importBooks([book]);
    });
    return btn;
  }

  private buildMoreBtn(book: ShelfBook, cls: string): HTMLButtonElement {
    const btn = createEl('button', {
      cls: 'koodo-icon-btn koodo-card-more ' + cls,
      text: '…',
      attr: { type: 'button', 'aria-label': this.t('shelf.menu.more'), title: this.t('shelf.menu.more') },
    });
    btn.disabled = this.busy;
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.showMenu(book, ev as MouseEvent);
    });
    return btn;
  }

  private showMenu(book: ShelfBook, ev: MouseEvent): void {
    const menu = new Menu();
    if ((book.notes || 0) > 0) {
      menu.addItem((item) => {
        item
          .setTitle(this.t('shelf.menu.import'))
          .setIcon('download')
          .onClick(() => {
            void this.importBooks([book]);
          });
      });
    }
    menu.addItem((item) => {
      item
        .setTitle(this.t('shelf.menu.openKoodo'))
        .setIcon('book-open')
        .onClick(() => {
          window.open('koodo-reader://open-book?bookKey=' + encodeURIComponent(book.key), '_blank');
        });
    });
    menu.addItem((item) => {
      item
        .setTitle(this.t('shelf.menu.openDetail'))
        .setIcon('file-text')
        .onClick(() => {
          void this.plugin.openDetailForBook(book);
        });
    });
    menu.showAtMouseEvent(ev);
  }

  private statusPill(book: ShelfBook): HTMLElement {
    const st = statusOf(book);
    const text =
      st === 'edited' && book.editedFiles > 0
        ? this.t('shelf.chip.edited', { n: book.editedFiles })
        : this.t(statusLabelKey(st));
    const pill = createSpan({ cls: 'koodo-pill is-' + st, text });
    if (st === 'edited' && book.editedFiles > 0) {
      pill.setAttr('title', this.t('shelf.chip.editedTip', { n: book.editedFiles }));
    }
    return pill;
  }

  private extraChips(book: ShelfBook): HTMLElement[] {
    const out: HTMLElement[] = [];
    if (book.editedFiles > 0) {
      const c = createSpan({ cls: 'koodo-chip is-edited', text: this.t('shelf.chip.edited', { n: book.editedFiles }) });
      c.setAttr('title', this.t('shelf.chip.editedTip', { n: book.editedFiles }));
      out.push(c);
    }
    if (book.lockedFiles > 0) {
      const c = createSpan({ cls: 'koodo-chip is-locked', text: this.t('shelf.chip.locked', { n: book.lockedFiles }) });
      c.setAttr('title', this.t('shelf.chip.lockedTip', { n: book.lockedFiles }));
      out.push(c);
    }
    return out;
  }

  /** 卡片点击 → 插件内单书详情页（目录树 / 颗粒度 / 预览）；外部 Detail 页在菜单里 */
  private openDetail(book: ShelfBook): void {
    this.openBookDetail(book);
  }

  // ------------------------------------------------------------ 封面视图

  private buildCoverCard(book: ShelfBook): HTMLElement {
    const st = statusOf(book);
    const card = createDiv({ cls: 'koodo-card koodo-cover-card', attr: { 'data-key': book.key, 'data-status': st } });
    card.addEventListener('click', () => this.openDetail(book));
    this.cardEls.set(book.key, card);
    if (this.selected.has(book.key)) card.addClass('is-selected');

    const wrap = this.buildCover(book, 'koodo-cover-lg');
    card.appendChild(wrap);
    wrap.appendChild(this.buildCheck(book));
    wrap.appendChild(this.buildMoreBtn(book, 'koodo-cover-more'));
    if ((book.notes || 0) > 0) wrap.appendChild(this.buildImportBtn(book, 'koodo-cover-import'));

    const pct = Math.max(0, Math.min(100, Number(book.progress) || 0));
    if (pct > 0) {
      const bar = wrap.createDiv({ cls: 'koodo-progress' });
      bar.createSpan().style.width = pct + '%';
    }

    const body = card.createDiv({ cls: 'koodo-card-body' });
    body.createDiv({ cls: 'koodo-card-title', text: book.name, attr: { title: book.name } });
    const meta = body.createDiv({ cls: 'koodo-card-meta' });
    const prog = progressText(book.progress);
    meta.createSpan({ cls: 'koodo-progress-text' + (prog ? '' : ' is-new'), text: prog || this.t('shelf.new') });
    meta.appendChild(this.statusPill(book));
    for (const chip of this.extraChips(book)) {
      if (st === 'edited' && chip.hasClass('is-edited')) continue; // pill 已表示手改
      meta.appendChild(chip);
    }
    return card;
  }

  // ------------------------------------------------------------ 卡片视图

  private buildCard(book: ShelfBook): HTMLElement {
    const st = statusOf(book);
    const card = createDiv({ cls: 'koodo-card koodo-wide-card', attr: { 'data-key': book.key, 'data-status': st } });
    card.addEventListener('click', () => this.openDetail(book));
    this.cardEls.set(book.key, card);
    if (this.selected.has(book.key)) card.addClass('is-selected');

    card.appendChild(this.buildCheck(book));
    card.appendChild(this.buildCover(book, 'koodo-cover-sm'));

    const main = card.createDiv({ cls: 'koodo-card-main' });
    main.createDiv({ cls: 'koodo-card-title', text: book.name, attr: { title: book.name } });
    if (book.author) main.createDiv({ cls: 'koodo-card-author', text: book.author, attr: { title: book.author } });
    const meta = main.createDiv({ cls: 'koodo-card-meta' });
    if (book.format) meta.createSpan({ cls: 'koodo-format', text: book.format.toUpperCase() });
    const prog = progressText(book.progress);
    meta.createSpan({ cls: 'koodo-progress-text' + (prog ? '' : ' is-new'), text: prog || this.t('shelf.new') });
    meta.createSpan({ cls: 'koodo-notes-count', text: this.t('shelf.notesCount', { n: book.notes }) });
    meta.appendChild(this.statusPill(book));
    for (const chip of this.extraChips(book)) {
      if (st === 'edited' && chip.hasClass('is-edited')) continue;
      meta.appendChild(chip);
    }

    const actions = card.createDiv({ cls: 'koodo-card-actions' });
    if ((book.notes || 0) > 0) actions.appendChild(this.buildImportBtn(book, ''));
    actions.appendChild(this.buildMoreBtn(book, ''));
    return card;
  }

  // ------------------------------------------------------------ 列表视图

  private buildListHeader(list: HTMLElement): void {
    const head = list.createDiv({ cls: 'koodo-list-head' });
    head.createSpan({ cls: 'koodo-col-check' });
    head.createSpan({ cls: 'koodo-col-cover' });
    head.createSpan({ cls: 'koodo-col-title', text: this.t('shelf.col.title') });
    head.createSpan({ cls: 'koodo-col-author', text: this.t('shelf.col.author') });
    head.createSpan({ cls: 'koodo-col-format' });
    head.createSpan({ cls: 'koodo-col-progress', text: this.t('shelf.col.progress') });
    head.createSpan({ cls: 'koodo-col-notes', text: this.t('shelf.col.notes') });
    head.createSpan({ cls: 'koodo-col-status', text: this.t('shelf.col.status') });
    head.createSpan({ cls: 'koodo-col-actions' });
  }

  private buildRow(book: ShelfBook): HTMLElement {
    const st = statusOf(book);
    const row = createDiv({ cls: 'koodo-row', attr: { 'data-key': book.key, 'data-status': st } });
    row.addEventListener('click', () => this.openDetail(book));
    this.cardEls.set(book.key, row);
    if (this.selected.has(book.key)) row.addClass('is-selected');

    const checkCell = row.createDiv({ cls: 'koodo-col-check' });
    checkCell.appendChild(this.buildCheck(book));

    const coverCell = row.createDiv({ cls: 'koodo-col-cover' });
    coverCell.appendChild(this.buildCover(book, 'koodo-cover-xs'));

    row.createSpan({ cls: 'koodo-col-title koodo-row-title', text: book.name, attr: { title: book.name } });
    row.createSpan({ cls: 'koodo-col-author', text: book.author || '—', attr: { title: book.author || '' } });
    const fmt = row.createSpan({ cls: 'koodo-col-format' });
    if (book.format) fmt.createSpan({ cls: 'koodo-format', text: book.format.toUpperCase() });
    const prog = progressText(book.progress);
    row.createSpan({ cls: 'koodo-col-progress koodo-progress-text' + (prog ? '' : ' is-new'), text: prog || this.t('shelf.new') });
    row.createSpan({ cls: 'koodo-col-notes koodo-notes-count', text: String(book.notes) });
    const statusCell = row.createDiv({ cls: 'koodo-col-status koodo-row-status' });
    statusCell.appendChild(this.statusPill(book));
    for (const chip of this.extraChips(book)) {
      if (st === 'edited' && chip.hasClass('is-edited')) continue;
      statusCell.appendChild(chip);
    }
    const actions = row.createDiv({ cls: 'koodo-col-actions koodo-row-actions' });
    if ((book.notes || 0) > 0) {
      const imp = this.buildImportBtn(book, 'is-small');
      imp.setText(this.t('shelf.import'));
      actions.appendChild(imp);
    }
    actions.appendChild(this.buildMoreBtn(book, ''));
    return row;
  }
}
