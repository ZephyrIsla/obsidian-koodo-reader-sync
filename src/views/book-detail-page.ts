import { Notice } from 'obsidian';
import type KoodoSyncPlugin from '../main';
import type { MessageKey } from '../i18n';
import {
  normalizePlan,
  type BookPlan,
  type JobReport,
  type TocNode,
  type TocResponse,
} from '../sync';
import { tocLabel } from '../toc-label';

export interface BookDetailOptions {
  plugin: KoodoSyncPlugin;
  onBack: () => void;
  onChanged: () => void;
  getCoverUrl: (bookKey: string) => string;
}

type Mode = 'default' | 'depth' | 'selected';

/**
 * 单书详情页（书架主区）：目录树（可折叠，每节显示含子树的高亮/批注数）+
 * 颗粒度三态（跟随默认 / 拆到 N 级 / 手动勾选）+ 导入前预览与确认。
 */
export class BookDetailPage {
  private plugin: KoodoSyncPlugin;
  private opts: BookDetailOptions;

  private toolbarEl: HTMLElement | null = null;
  private contentEl: HTMLElement | null = null;
  private mounted = false;
  private dismissedToolbar = false;

  private bookKey = '';
  private bookName = '';
  private toc: TocResponse | null = null;
  private loading = false;
  private error = '';
  private loadSeq = 0;

  private plan: BookPlan = { mode: 'default' };
  private selected = new Set<string>();
  private collapsed = new Set<string>();
  private depth = 1;
  private parentOf = new Map<string, string>();
  private checkboxes = new Map<string, HTMLInputElement>();

  private preview: JobReport | null = null;
  private previewing = false;
  private busy = false;
  private savedFlash = '';
  /** 按书：强制覆盖已手改内容（state.books[key].forceOverwrite） */
  private forceOverwrite = false;
  /** 按书：单独指定的输出文件夹（state.books[key].targetFolder；空 = 跟随全局映射） */
  private targetFolder = '';

  constructor(opts: BookDetailOptions) {
    this.plugin = opts.plugin;
    this.opts = opts;
  }

  private t(key: MessageKey, params?: Record<string, string | number>): string {
    return this.plugin.t(key, params);
  }

  isMounted(): boolean {
    return this.mounted;
  }

  show(toolbarEl: HTMLElement, contentEl: HTMLElement, book: { key: string; name: string }): void {
    this.toolbarEl = toolbarEl;
    this.contentEl = contentEl;
    if (this.toolbarEl) {
      this.toolbarEl.empty();
      this.toolbarEl.addClass('is-hidden');
      this.dismissedToolbar = true;
    }
    this.contentEl?.removeClass('koodo-notes-mode');
    this.mounted = true;
    this.bookKey = book.key;
    this.bookName = book.name;
    this.toc = null;
    this.loading = true;
    this.error = '';
    this.plan = { mode: 'default' };
    this.selected = new Set();
    this.collapsed = new Set();
    this.depth = Number(this.plugin.settings.depth) || 1;
    this.preview = null;
    this.previewing = false;
    this.busy = this.plugin.isBusy();
    this.savedFlash = '';
    this.forceOverwrite = this.plugin.bookForceOverwrite(book.key);
    this.targetFolder = this.plugin.bookTargetFolder(book.key);
    // 按书架映射需要 Koodo 书架信息（通常书架页已拉过缓存；没有就补拉一次再刷新侧栏）
    void this.plugin.ensureShelfInfo().then(() => {
      if (this.mounted && this.bookKey === book.key && this.toc) this.renderSidebar();
    });
    void this.load();
  }

  hide(): void {
    this.mounted = false;
    if (this.dismissedToolbar && this.toolbarEl) {
      this.toolbarEl.removeClass('is-hidden');
    }
    this.dismissedToolbar = false;
    this.toolbarEl = null;
    this.contentEl = null;
    this.toc = null;
    this.checkboxes.clear();
    this.preview = null;
  }

  renderAll(): void {
    if (!this.mounted || !this.contentEl) return;
    this.render();
  }

  async load(): Promise<void> {
    const seq = ++this.loadSeq;
    this.loading = true;
    this.error = '';
    this.renderAll();
    try {
      const toc = await this.plugin.fetchToc(this.bookKey);
      if (seq !== this.loadSeq || !this.mounted) return;
      this.loading = false;
      this.toc = toc;
      this.bookName = toc.name || this.bookName;
      this.plan = normalizePlan(toc.plan || { mode: 'default' });
      this.depth = this.plan.mode === 'depth' && this.plan.depth ? this.plan.depth : Number(toc.defaultDepth) || Number(this.plugin.settings.depth) || 1;
      this.selected = new Set(this.plan.mode === 'selected' ? this.plan.selected || [] : []);
      this.collapsed = new Set();
      this.parentOf.clear();
      const walk = (nodes: TocNode[], parent: string) => {
        for (const n of nodes) {
          if (parent) this.parentOf.set(n.path, parent);
          walk(n.children || [], n.path);
        }
      };
      walk(toc.tree || [], '');
      this.renderAll();
    } catch (e) {
      if (seq !== this.loadSeq || !this.mounted) return;
      this.loading = false;
      this.error = this.plugin.describeError(e);
      this.renderAll();
    }
  }

  /** 外部触发（同步结束等）只是重绘忙状态，不重新拉目录 */
  refreshBusy(): void {
    this.busy = this.plugin.isBusy();
    if (this.mounted) this.renderAll();
  }

  // ------------------------------------------------------------ 计划

  private currentPlan(): BookPlan {
    if (this.plan.mode === 'depth') {
      return normalizePlan({ mode: 'depth', depth: this.depth });
    }
    if (this.plan.mode === 'selected') {
      return normalizePlan({ mode: 'selected', selected: Array.from(this.selected) });
    }
    return { mode: 'default' };
  }

  private saveCurrentPlan(): void {
    this.plan = normalizePlan(this.plan);
    const saved = this.plugin.saveBookPlan(this.bookKey, this.currentPlan());
    this.plan = saved;
    this.preview = null;
    this.savedFlash = this.t('detail.planSaved');
    this.renderAll();
  }

  private setMode(mode: Mode): void {
    if (this.loading || !this.toc) return;
    if (mode === 'default') this.plan = { mode: 'default' };
    else if (mode === 'depth') this.plan = { mode: 'depth', depth: this.depth };
    else this.plan = { mode: 'selected', selected: Array.from(this.selected) };
    this.saveCurrentPlan();
  }

  private onDepthChanged(value: number): void {
    let d = Number(value);
    if (!Number.isFinite(d)) d = 1;
    d = Math.max(1, Math.min(6, Math.round(d)));
    this.depth = d;
    this.plan = { mode: 'depth', depth: d };
    this.saveCurrentPlan();
  }

  private isAutoParent(path: string): boolean {
    if (this.selected.has(path)) return false;
    const prefix = path + '.';
    for (const p of this.selected) {
      if (p.startsWith(prefix)) return true;
    }
    return false;
  }

  private syncCheckboxes(): void {
    for (const [path, cb] of this.checkboxes) {
      const explicit = this.selected.has(path);
      cb.checked = explicit;
      cb.indeterminate = !explicit && this.isAutoParent(path);
    }
    const countEl = this.contentEl?.querySelector('.koodo-detail-selected-count') as HTMLElement | null;
    if (countEl) {
      countEl.setText(this.t('detail.selectedCount', { n: this.selected.size }));
    }
  }

  private onSelectedChanged(): void {
    this.plan = { mode: 'selected', selected: Array.from(this.selected) };
    this.plugin.saveBookPlan(this.bookKey, this.currentPlan());
    this.preview = null;
    this.savedFlash = this.t('detail.planSaved');
    this.syncCheckboxes();
    // 只更新预览/按钮/提示，不重建整棵树
    this.renderSidebar();
  }

  // ------------------------------------------------------------ 渲染

  private render(): void {
    const wrap = this.contentEl;
    if (!wrap) return;
    wrap.empty();
    wrap.addClass('koodo-detail-mode');

    if (this.loading) {
      wrap.createDiv({ cls: 'koodo-empty koodo-detail-loading' }).createDiv({
        cls: 'koodo-loading',
        text: this.t('detail.loading'),
      });
      return;
    }
    if (this.error) {
      const box = wrap.createDiv({ cls: 'koodo-empty koodo-error koodo-detail-error' });
      box.createDiv({ cls: 'koodo-empty-title', text: this.t('detail.error') });
      box.createDiv({ cls: 'koodo-empty-msg', text: this.error });
      const actions = box.createDiv({ cls: 'koodo-detail-error-actions' });
      const back = actions.createEl('button', { cls: 'koodo-btn koodo-detail-back', text: this.t('detail.back'), attr: { type: 'button' } });
      back.addEventListener('click', () => this.opts.onBack());
      const retry = actions.createEl('button', { cls: 'koodo-btn', text: this.t('settings.detect'), attr: { type: 'button' } });
      retry.addEventListener('click', () => void this.load());
      return;
    }
    const toc = this.toc;
    if (!toc) {
      wrap.createDiv({ cls: 'koodo-empty', text: this.t('detail.empty') });
      return;
    }

    const root = wrap.createDiv({ cls: 'koodo-detail' });
    const head = root.createDiv({ cls: 'koodo-detail-head' });
    const back = head.createEl('button', {
      cls: 'koodo-btn koodo-detail-back',
      text: '← ' + this.t('detail.back'),
      attr: { type: 'button' },
    });
    back.addEventListener('click', () => this.opts.onBack());

    const coverUrl = this.opts.getCoverUrl(this.bookKey);
    if (coverUrl) {
      head.createEl('img', { cls: 'koodo-detail-cover', attr: { src: coverUrl, alt: this.bookName } });
    }
    const titleBox = head.createDiv({ cls: 'koodo-detail-titlebox' });
    titleBox.createDiv({ cls: 'koodo-detail-title', text: this.bookName, attr: { title: this.bookName } });
    titleBox.createDiv({
      cls: 'koodo-detail-meta',
      text: `${toc.mode || ''} · ${this.t('detail.direct', { n: toc.count })}`,
    });

    const body = root.createDiv({ cls: 'koodo-detail-body' });
    const treePane = body.createDiv({ cls: 'koodo-detail-treepane' });
    treePane.createDiv({ cls: 'koodo-detail-pane-title', text: this.t('detail.tree') });
    const treeEl = treePane.createDiv({ cls: 'koodo-detail-tree' });
    this.checkboxes.clear();
    if (!toc.tree || !toc.tree.length) {
      treeEl.createDiv({ cls: 'koodo-empty', text: this.t('detail.empty') });
    } else {
      for (const n of toc.tree) this.buildNode(treeEl, n);
      treeEl.addEventListener('keydown', (ev: any) => this.onTreeKeydown(ev));
    }

    const side = body.createDiv({ cls: 'koodo-detail-side' });
    this.buildSide(side);
  }

  private buildNode(parentEl: HTMLElement, n: TocNode): void {
    const wrap = createDiv({ cls: 'koodo-toc-node', attr: { 'data-path': n.path } });
    parentEl.appendChild(wrap);
    const row = wrap.createDiv({ cls: 'koodo-toc-row' });
    const hasKids = !!(n.children && n.children.length);
    const collapsed = this.collapsed.has(n.path);
    const chev = row.createEl('button', {
      cls: 'koodo-toc-chevron' + (hasKids ? '' : ' is-leaf'),
      text: hasKids ? (collapsed ? '›' : '⌄') : '',
      attr: { type: 'button', title: this.t(collapsed ? 'detail.expand' : 'detail.collapse') },
    });
    if (hasKids) {
      chev.setAttr('aria-expanded', collapsed ? 'false' : 'true');
      chev.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const next = !this.collapsed.has(n.path);
        if (next) this.collapsed.add(n.path);
        else this.collapsed.delete(n.path);
        wrap.toggleClass('is-collapsed', next);
        // 必须同时折叠子节点容器（CSS 是 .koodo-toc-children.is-collapsed { display:none }）
        const kidsEl = wrap.querySelector('.koodo-toc-children');
        if (kidsEl) kidsEl.toggleClass('is-collapsed', next);
        chev.setText(next ? '›' : '⌄');
        chev.setAttr('aria-expanded', next ? 'false' : 'true');
        chev.setAttr('title', this.t(next ? 'detail.expand' : 'detail.collapse'));
      });
    }

    if (this.plan.mode === 'selected') {
      const label = row.createEl('label', { cls: 'koodo-check koodo-toc-check' });
      label.addEventListener('click', (ev) => ev.stopPropagation());
      const cb = label.createEl('input', {
        attr: { type: 'checkbox', 'aria-label': n.title },
      });
      cb.checked = this.selected.has(n.path);
      cb.indeterminate = !cb.checked && this.isAutoParent(n.path);
      cb.addEventListener('change', () => {
        if (cb.checked) this.selected.add(n.path);
        else this.selected.delete(n.path);
        this.onSelectedChanged();
      });
      this.checkboxes.set(n.path, cb);
    }

    const label = this.tocLabel(n);
    row.createSpan({
      cls: 'koodo-toc-title',
      text: label,
      attr: { title: n.title },
    });
    row.createSpan({
      cls: 'koodo-toc-counts',
      text: this.t('detail.counts', { h: n.highlights || 0, n: n.notes || 0 }),
      attr: { title: this.t('detail.direct', { n: n.direct || 0 }) },
    });

    if (hasKids) {
      const kids = wrap.createDiv({ cls: 'koodo-toc-children' + (collapsed ? ' is-collapsed' : '') });
      for (const c of n.children) this.buildNode(kids, c);
    }
  }

  /** 目录节点显示文字 = 生成笔记的文件名样式（和笔记面板章节树 / 分组共用 tocLabel） */
  private tocLabel(n: TocNode): string {
    return tocLabel(n, this.plugin.settings.filenameNumbering);
  }

  private buildSide(side: HTMLElement): void {
    side.empty();
    const toc = this.toc;
    if (!toc) return;

    const panel = side.createDiv({ cls: 'koodo-detail-panel' });
    const granHead = panel.createDiv({ cls: 'koodo-detail-gran-head' });
    granHead.createDiv({ cls: 'koodo-detail-pane-title', text: this.t('detail.granularity') });
    const forceBtn = granHead.createEl('button', {
      cls: 'koodo-detail-force-btn' + (this.forceOverwrite ? ' is-active' : ''),
      text: this.t('detail.forceOverwrite'),
      attr: {
        type: 'button',
        'aria-pressed': this.forceOverwrite ? 'true' : 'false',
        title: this.t('detail.forceOverwriteTip'),
      },
    });
    forceBtn.addEventListener('click', () => this.toggleForceOverwrite());

    // 保存位置：每本书可单独指定输出文件夹（留空 = 跟随全局映射；优先级高于全局设置）
    const resolvedTarget = this.plugin.resolveTargetForBook(this.bookKey, this.bookName);
    const savedTarget = String(this.plugin.bookSavedTarget(this.bookKey) || '')
      .replace(/\\/g, '/')
      .replace(/^\/+|\/+$/g, '');
    const folderRow = panel.createDiv({ cls: 'koodo-detail-folder-row' });
    folderRow.createSpan({ cls: 'koodo-detail-folder-label', text: this.t('detail.folderLabel') });
    const folderInput = folderRow.createEl('input', {
      cls: 'koodo-detail-folder-input',
      attr: {
        type: 'text',
        placeholder: resolvedTarget || this.t('detail.folderPlaceholder'),
        title: this.t('detail.folderTip'),
      },
    }) as HTMLInputElement;
    folderInput.value = this.targetFolder;
    folderInput.addEventListener('change', () => {
      const val = this.plugin.setBookTargetFolder(this.bookKey, folderInput.value);
      this.targetFolder = val;
      folderInput.value = val;
      this.preview = null;
      this.savedFlash = this.t('detail.folderSaved', { path: val || resolvedTarget });
      this.renderSidebar();
    });
    panel.createDiv({
      cls: 'koodo-detail-folder-hint',
      text: this.targetFolder
        ? this.t('detail.folderCustomHint', { path: resolvedTarget })
        : this.t('detail.folderDefaultHint', { path: resolvedTarget }),
    });
    if (savedTarget && resolvedTarget && savedTarget !== resolvedTarget) {
      const moveBtn = panel.createEl('button', {
        cls: 'koodo-btn koodo-detail-move-btn',
        text: this.t('detail.moveButton'),
        attr: { type: 'button', title: this.t('detail.moveTip') },
      });
      moveBtn.addEventListener('click', () => void this.doMoveFiles());
    }

    // 选择标签预设：默认跟随全局默认预设；每本书可单独指定（存 state.books[key].tagPreset，空=跟随全局）
    const presetRow = panel.createDiv({ cls: 'koodo-detail-preset-row' });
    presetRow.createSpan({ cls: 'koodo-detail-preset-label', text: this.t('detail.presetLabel') });
    const presetSel = presetRow.createEl('select', {
      cls: 'koodo-detail-preset-select',
      attr: { 'aria-label': this.t('detail.presetLabel') },
    }) as HTMLSelectElement;
    const curPreset = this.plugin.bookTagPreset(this.bookKey);
    const presetNames = Object.keys(this.plugin.settings.tagPresets || {});
    const followOpt = presetSel.createEl('option', {
      text: this.t('detail.presetFollowGlobal', { name: this.plugin.settings.tagPreset }),
      attr: { value: '' },
    }) as HTMLOptionElement;
    void followOpt;
    for (const name of presetNames) {
      const opt = presetSel.createEl('option', { text: name, attr: { value: name } }) as HTMLOptionElement;
      void opt;
    }
    presetSel.value = curPreset && presetNames.includes(curPreset) ? curPreset : '';
    presetSel.addEventListener('change', () => {
      this.plugin.setBookTagPreset(this.bookKey, presetSel.value);
      this.savedFlash = this.t('detail.presetSaved');
      this.renderSidebar();
    });

    const seg = panel.createDiv({ cls: 'koodo-seg koodo-detail-modes' });
    const modes: Array<{ m: Mode; key: MessageKey }> = [
      { m: 'default', key: 'detail.mode.default' },
      { m: 'depth', key: 'detail.mode.depth' },
      { m: 'selected', key: 'detail.mode.selected' },
    ];
    for (const { m, key } of modes) {
      const btn = seg.createEl('button', {
        cls: 'koodo-seg-btn koodo-detail-mode-btn' + (this.plan.mode === m ? ' is-active' : ''),
        text: this.t(key),
        attr: { type: 'button', 'data-mode': m },
      });
      btn.addEventListener('click', () => this.setMode(m));
    }

    if (this.plan.mode === 'depth') {
      const depthRow = panel.createDiv({ cls: 'koodo-detail-depth-row' });
      depthRow.createSpan({ cls: 'koodo-detail-depth-label', text: this.t('detail.depthLabel') });
      const input = depthRow.createEl('input', {
        cls: 'koodo-detail-depth-input',
        attr: { type: 'number', min: '1', max: '6', step: '1', 'aria-label': this.t('detail.depthLabel') },
      });
      input.value = String(this.depth);
      input.addEventListener('change', () => this.onDepthChanged(Number(input.value)));
    }

    const hint = panel.createDiv({
      cls: 'koodo-detail-hint',
      text:
        this.plan.mode === 'default'
          ? this.t('detail.mode.defaultHint', { n: toc.defaultDepth || this.plugin.settings.depth })
          : this.plan.mode === 'depth'
          ? this.t('detail.mode.depthHint')
          : this.t('detail.mode.selectedHint'),
    });
    void hint;

    if (this.plan.mode === 'selected') {
      panel.createDiv({
        cls: 'koodo-detail-selected-count',
        text: this.t('detail.selectedCount', { n: this.selected.size }),
      });
    }

    if (this.savedFlash) {
      panel.createDiv({ cls: 'koodo-detail-saved', text: this.savedFlash });
    }

    const selectedEmpty = this.plan.mode === 'selected' && this.selected.size === 0;
    const actions = panel.createDiv({ cls: 'koodo-detail-actions' });
    const previewBtn = actions.createEl('button', {
      cls: 'koodo-btn is-primary koodo-detail-preview-btn',
      text: this.previewing ? this.t('detail.previewing') : this.t('detail.preview'),
      attr: { type: 'button' },
    });
    previewBtn.disabled = this.previewing || this.busy || selectedEmpty;
    previewBtn.addEventListener('click', () => void this.doPreview());

    if (this.preview) {
      const confirmBtn = actions.createEl('button', {
        cls: 'koodo-btn is-primary koodo-detail-confirm-btn',
        text: this.busy || this.plugin.isBusy() ? this.t('shelf.busy') : this.t('detail.confirm'),
        attr: { type: 'button' },
      });
      confirmBtn.disabled = this.busy || this.plugin.isBusy() || selectedEmpty;
      confirmBtn.addEventListener('click', () => void this.doImport());
    }

    if (this.preview) {
      this.buildPreview(side, this.preview);
    }
  }

  private buildPreview(side: HTMLElement, report: JobReport): void {
    const box = side.createDiv({ cls: 'koodo-detail-preview' });
    box.createDiv({ cls: 'koodo-detail-pane-title', text: this.t('detail.previewTitle') });
    const b: any = (report.books && report.books[0]) || {};
    const groups: Array<{ key: MessageKey; items: string[]; cls: string }> = [
      { key: 'detail.create', items: b['would-created'] || b.created || [], cls: 'is-create' },
      { key: 'detail.update', items: b['would-updated'] || b.updated || [], cls: 'is-update' },
      { key: 'detail.append', items: b['would-appended'] || b.appended || [], cls: 'is-update' },
      { key: 'detail.edited', items: b.edited || [], cls: 'is-edited' },
      { key: 'detail.locked', items: b.locked || [], cls: 'is-locked' },
      { key: 'detail.existing', items: b.existing || [], cls: 'is-existing' },
      { key: 'detail.obsoleteRemoved', items: b.obsolete_removed || [], cls: 'is-obsolete' },
      { key: 'detail.obsoleteKept', items: b.obsolete_kept || [], cls: 'is-kept' },
    ];
    const unchanged = Number(b.unchanged || 0);
    let shown = 0;
    for (const g of groups) {
      if (!g.items.length) continue;
      shown += g.items.length;
      const sec = box.createDiv({ cls: 'koodo-preview-group ' + g.cls });
      const head = sec.createDiv({ cls: 'koodo-preview-group-head' });
      head.createSpan({ cls: 'koodo-preview-group-title', text: this.t(g.key) });
      head.createSpan({ cls: 'koodo-preview-group-count', text: String(g.items.length) });
      const list = sec.createEl('ul', { cls: 'koodo-preview-list' });
      for (const f of g.items) list.createEl('li', { text: f });
    }
    if (unchanged > 0) {
      shown += unchanged;
      const sec = box.createDiv({ cls: 'koodo-preview-group is-unchanged' });
      const head = sec.createDiv({ cls: 'koodo-preview-group-head' });
      head.createSpan({ cls: 'koodo-preview-group-title', text: this.t('detail.unchanged') });
      head.createSpan({ cls: 'koodo-preview-group-count', text: String(unchanged) });
    }
    if (!shown) {
      box.createDiv({ cls: 'koodo-detail-preview-none', text: this.t('detail.previewNone') });
    }
    if (b.errors && b.errors.length) {
      const err = box.createDiv({ cls: 'koodo-preview-errors' });
      for (const e of b.errors) err.createDiv({ text: e });
    }
  }

  /** 手动勾选模式：方向键在可见复选框间移动/折叠展开，空格切换（复选树键盘操作） */
  private visiblePaths(): string[] {
    const out: string[] = [];
    const walk = (nodes: TocNode[]) => {
      for (const n of nodes) {
        if (!this.checkboxes.has(n.path)) continue;
        out.push(n.path);
        if (!this.collapsed.has(n.path) && n.children && n.children.length) walk(n.children);
      }
    };
    if (this.toc && this.plan.mode === 'selected') walk(this.toc.tree || []);
    return out;
  }

  private onTreeKeydown(ev: any): void {
    if (this.plan.mode !== 'selected') return;
    const key = ev && ev.key;
    if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', ' '].includes(key)) return;
    const visible = this.visiblePaths();
    if (!visible.length) return;
    let path = '';
    for (const [p, cb] of this.checkboxes) {
      if (cb === ev.target) {
        path = p;
        break;
      }
    }
    // 事件可能来自行/复选框（按当前目标所在节点找路径）
    if (!path) {
      let el: any = ev.target;
      while (el && el !== this.contentEl) {
        if (el.getAttr && el.getAttr('data-path')) {
          path = el.getAttr('data-path');
          break;
        }
        el = el.parentElement || el.parent;
      }
    }
    if (!path) return;
    const idx = visible.indexOf(path);
    const focusPath = (p: string) => {
      const cb = this.checkboxes.get(p);
      if (cb && typeof cb.focus === 'function') cb.focus();
    };
    if (key === 'ArrowDown') {
      ev.preventDefault();
      if (idx >= 0 && idx < visible.length - 1) focusPath(visible[idx + 1]);
      return;
    }
    if (key === 'ArrowUp') {
      ev.preventDefault();
      if (idx > 0) focusPath(visible[idx - 1]);
      return;
    }
    if (key === ' ') {
      ev.preventDefault();
      const cb = this.checkboxes.get(path);
      if (!cb) return;
      cb.checked = !cb.checked;
      if (cb.checked) this.selected.add(path);
      else this.selected.delete(path);
      this.onSelectedChanged();
      return;
    }
    // Left / Right：折叠 / 展开，或移动到父节点 / 第一个子节点
    const findNode = (nodes: TocNode[]): TocNode | null => {
      for (const n of nodes) {
        if (n.path === path) return n;
        const hit = findNode(n.children || []);
        if (hit) return hit;
      }
      return null;
    };
    const node = this.toc ? findNode(this.toc.tree || []) : null;
    if (!node) return;
    const hasKids = !!(node.children && node.children.length);
    if (key === 'ArrowRight') {
      ev.preventDefault();
      if (hasKids) {
        if (this.collapsed.has(path)) {
          this.collapsed.delete(path);
          this.toggleCollapsedDom(path, false);
        } else {
          focusPath(node.children[0].path);
        }
      }
      return;
    }
    if (key === 'ArrowLeft') {
      ev.preventDefault();
      if (hasKids && !this.collapsed.has(path)) {
        this.collapsed.add(path);
        this.toggleCollapsedDom(path, true);
      } else {
        const pp = this.parentOf.get(path);
        if (pp) focusPath(pp);
      }
    }
  }

  private toggleCollapsedDom(path: string, collapsed: boolean): void {
    if (!this.contentEl) return;
    const els = Array.from(this.contentEl.querySelectorAll('.koodo-toc-node'));
    const el = els.find((x: any) => x.getAttr && x.getAttr('data-path') === path) as any;
    if (!el) return;
    el.toggleClass('is-collapsed', collapsed);
    const kids = el.children.find((c: any) => c.hasClass && c.hasClass('koodo-toc-children'));
    if (kids) kids.toggleClass('is-collapsed', collapsed);
    const chev = el.querySelector('.koodo-toc-chevron');
    if (chev) chev.setText(collapsed ? '▸' : '▾');
  }

  /** 把这本书已生成的文件搬到当前解析出的目标文件夹（改映射后旧文件手动迁移） */
  private async doMoveFiles(): Promise<void> {
    if (this.busy || this.plugin.isBusy()) return;
    this.busy = true;
    this.renderSidebar();
    try {
      const r = await this.plugin.moveBookToResolvedTarget(this.bookKey, this.bookName);
      this.preview = null;
      this.savedFlash = r.errors.length
        ? this.t('detail.moveFailed', { moved: r.moved, skipped: r.skipped, failed: r.failed, error: r.errors[0] })
        : this.t('detail.moveDone', { moved: r.moved, skipped: r.skipped });
    } catch (e) {
      this.savedFlash = this.plugin.describeError(e);
    } finally {
      this.busy = false;
      if (this.mounted) {
        this.renderSidebar();
        this.opts.onChanged();
      }
    }
  }

  /** 按书切换「强制覆盖已手改内容」：写入 state.books[key].forceOverwrite，预览与同步都会生效 */
  private toggleForceOverwrite(): void {
    this.forceOverwrite = !this.forceOverwrite;
    this.plugin.setBookForceOverwrite(this.bookKey, this.forceOverwrite);
    this.preview = null;
    this.savedFlash = this.t(this.forceOverwrite ? 'detail.forceOn' : 'detail.forceOff');
    this.renderSidebar();
  }

  // 侧栏里只需要重绘控制区，树保持不动
  private renderSidebar(): void {
    const side = this.contentEl?.querySelector('.koodo-detail-side') as HTMLElement | null;
    if (side) this.buildSide(side);
  }

  // ------------------------------------------------------------ 预览 / 导入

  private async doPreview(): Promise<void> {
    if (this.previewing || this.plugin.isBusy() || !this.toc) return;
    if (this.plan.mode === 'selected' && this.selected.size === 0) return;
    this.plugin.saveBookPlan(this.bookKey, this.currentPlan());
    this.plan = normalizePlan(this.currentPlan());
    this.previewing = true;
    this.savedFlash = '';
    this.renderSidebar();
    try {
      const report = await this.plugin.previewSync([
        { key: this.bookKey, name: this.bookName, plan: this.currentPlan() },
      ]);
      if (!this.mounted) return;
      this.preview = report;
      this.previewing = false;
      this.renderSidebar();
    } catch (e) {
      this.previewing = false;
      this.renderSidebar();
      console.error('[koodo-sync] preview failed:', e);
      new Notice(this.plugin.describeError(e), 8000);
    }
  }

  private async doImport(): Promise<void> {
    if (this.busy || this.plugin.isBusy()) return;
    if (this.plan.mode === 'selected' && this.selected.size === 0) return;
    this.plugin.saveBookPlan(this.bookKey, this.currentPlan());
    this.busy = true;
    this.renderSidebar();
    try {
      await this.plugin.runSyncForBooks(
        [{ key: this.bookKey, name: this.bookName, plan: this.currentPlan() }],
        this.bookName
      );
    } finally {
      this.busy = false;
      if (this.mounted) {
        this.preview = null;
        this.renderAll();
        this.opts.onChanged();
      }
    }
  }
}
