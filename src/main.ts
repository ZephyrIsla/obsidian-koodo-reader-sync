import { Notice, Plugin, type WorkspaceLeaf } from 'obsidian';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BridgeError, KoodoBridge } from './bridge';
import { resolveLocale, translate, type Locale, type MessageKey } from './i18n';
import { KoodoSyncSettings, normalizeSettings, safeName } from './settings-data';
import { KoodoSyncSettingTab } from './settings-tab';
import { ensureTemplate } from './template';
import { formatLocalTime, normalizeCatalog, parseUpTarget, type ShelfCatalog } from './shelf/data';
import { normalizeNotesResponse, type NotesData } from './notes/data';
import { buildJob, collectErrors, normalizePlan, type BookPlan, type JobReport, type SyncBookRef, type TocResponse } from './sync';
import { ShelfView, VIEW_TYPE_SHELF } from './views/shelf-view';

export interface TestResult {
  ok: boolean;
  message: string;
}

export type ShelfChangeReason = 'start' | 'end' | 'locale';

interface SyncPlan {
  books?: SyncBookRef[];
  /** 不跑 job，直接提示一句话 */
  directMessage?: string;
  /** 单本书同步时给结果套上《书名》 */
  prefixName?: string;
}

export interface LocateResult {
  ok: boolean;
  key: string;
  rootKey?: string;
  bookKey: string;
  /** 生成文件所在目录（库内相对路径） */
  target: string;
  /** 生成文件名（带 .md）；空 = 这本书还没同步过 */
  file: string;
  /** "^k-<key>"；块 ID 关闭或找不到 root 时为空串 */
  blockId: string;
  /** 目标文件里是否真的写着这个块 ID（旧文件 / 手改跳过为 false） */
  hasBlock: boolean;
  /** 该条标注在生成文件里最近的 Markdown 父标题（没有则空串）——复制块链接的别名用 */
  heading: string;
  /** 复制文本：跟随正文组装（原文 + para_gap 空行 + note_prefix + 批注） */
  copyText: string;
}

export interface DetailInfo {
  /** 笔记里 up 写的链接目标（原样） */
  link: string;
  /** 解析后的库内路径（带 .md） */
  path: string;
  exists: boolean;
}

export default class KoodoSyncPlugin extends Plugin {
  settings!: KoodoSyncSettings;
  bridge!: KoodoBridge;
  locale: Locale = 'en';
  private vaultPath = '';
  private commandRefs: Array<{ cmd: any; key: MessageKey }> = [];
  private running = false;
  private shelfListeners = new Set<(reason: ShelfChangeReason) => void>();
  private statusBarEl: HTMLElement | null = null;

  async onload(): Promise<void> {
    await this.loadSettings();
    this.locale = resolveLocale(this.settings.language);

    const adapter: any = this.app.vault.adapter;
    this.vaultPath = typeof adapter.getBasePath === 'function' ? adapter.getBasePath() : '';
    this.bridge = new KoodoBridge(
      { pluginDir: this.getPluginDir(this.vaultPath), vaultPath: this.vaultPath },
      () => this.settings
    );

    this.addSettingTab(new KoodoSyncSettingTab(this.app, this));

    // 自动释放模板到 <vault>/Koodo Reader Sync/template.md（不覆盖用户已改的）
    ensureTemplate(this.vaultPath);

    this.registerView(VIEW_TYPE_SHELF, (leaf: WorkspaceLeaf) => new ShelfView(leaf, this));

    this.addRibbonIcon('book-open', this.t('cmd.openShelf'), () => {
      void this.openShelf();
    });

    this.registerCommand('test-connection', 'cmd.testConnection', () => {
      void this.runTestCommand();
    });
    this.registerCommand('sync-all', 'cmd.syncAll', () => {
      this.runSyncAllCommand();
    });
    this.registerCommand('sync-current', 'cmd.syncCurrent', () => {
      this.runSyncCurrentCommand();
    });
    this.registerCommand('open-shelf', 'cmd.openShelf', () => {
      void this.openShelf();
    });

    this.setupStatusBar();
  }

  private registerCommand(id: string, key: MessageKey, callback: () => void): void {
    const cmd = this.addCommand({ id, name: this.t(key), callback });
    this.commandRefs.push({ cmd, key });
  }

  getPluginDir(vaultPath: string): string {
    const cfgDir = (this.app.vault as any).configDir || '';
    const rel = (this.manifest as any).dir || path.join(cfgDir, 'plugins', this.manifest.id);
    return path.join(vaultPath, ...String(rel).split('/'));
  }

  t(key: MessageKey, params?: Record<string, string | number>): string {
    return translate(this.locale, key, params);
  }

  /** 语言设置变了以后调用：刷新 locale，顺带改命令名（命令面板可能要重载插件才刷新） */
  refreshLocale(): void {
    this.locale = resolveLocale(this.settings.language);
    for (const { cmd, key } of this.commandRefs) {
      cmd.name = this.t(key);
    }
    if (this.statusBarEl) {
      this.statusBarEl.setAttr('aria-label', this.t('cmd.openShelf'));
    }
    this.updateStatusBar();
    this.emitShelfChange('locale');
  }

  async loadSettings(): Promise<void> {
    this.settings = normalizeSettings(await this.loadData());
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  describeError(e: unknown): string {
    if (e instanceof BridgeError) {
      if (e.code === 'calibre') return this.t('err.calibreNotFound');
      if (e.code === 'koodo') return this.t('err.koodoMissing');
      if (e.code === 'timeout') return this.t('err.timeout');
      return this.t('err.bridge', { msg: e.message });
    }
    return this.t('err.bridge', { msg: String((e as any)?.message ?? e) });
  }

  // ------------------------------------------------------------ 状态栏 / 书架事件

  private setupStatusBar(): void {
    const el = this.addStatusBarItem();
    if (!el) return;
    el.addClass('koodo-status');
    el.addClass('mod-clickable');
    this.statusBarEl = el;
    this.registerDomEvent(el, 'click', () => {
      void this.openShelf();
    });
    this.updateStatusBar();
  }

  /** 上次同步时间（本地 `YYYY-MM-DD HH:mm`）：优先 lastSyncAt，空的旧状态回退到 state.json 里最新的 importedAt */
  lastSyncTimeText(): string {
    const fromSetting = formatLocalTime(this.settings.lastSyncAt);
    if (fromSetting) return fromSetting;
    try {
      const st = this.readState();
      let best = '';
      for (const b of Object.values(st.books || {}) as any[]) {
        const t = String(b && b.importedAt ? b.importedAt : '');
        if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(t) && t > best) best = t;
      }
      return best ? best.slice(0, 16) : '';
    } catch (e) {
      return '';
    }
  }

  updateStatusBar(): void {
    const el = this.statusBarEl;
    if (!el) return;
    const time = this.lastSyncTimeText();
    el.setText(time ? this.t('status.synced', { time }) : this.t('status.never'));
    if (typeof el.setAttr === 'function') el.setAttr('aria-label', this.t('cmd.openShelf'));
  }

  onShelfChange(cb: (reason: ShelfChangeReason) => void): () => void {
    this.shelfListeners.add(cb);
    return () => {
      this.shelfListeners.delete(cb);
    };
  }

  emitShelfChange(reason: ShelfChangeReason): void {
    for (const cb of Array.from(this.shelfListeners)) {
      try {
        cb(reason);
      } catch (e) {
        console.error('[koodo-sync] shelf listener error:', e);
      }
    }
  }

  isBusy(): boolean {
    return this.running;
  }

  /** 打开（或聚焦已打开的）书架标签页 */
  async openShelf(): Promise<void> {
    const ws: any = this.app.workspace;
    const existing = ws.getLeavesOfType(VIEW_TYPE_SHELF) || [];
    if (existing.length) {
      await ws.revealLeaf(existing[0]);
      return;
    }
    const leaf: any = ws.getLeaf('tab');
    await leaf.setViewState({ type: VIEW_TYPE_SHELF, active: true });
    await ws.revealLeaf(leaf);
  }

  // ------------------------------------------------------------ 测试连接

  /** 设置页「测试连接」和命令「测试连接」共用 */
  async testConnection(): Promise<TestResult> {
    try {
      const calibre = await this.bridge.findCalibre(true);
      if (!calibre) throw new BridgeError('calibre');
      const cat = await this.bridge.call<{ count: number; notesTotal: number }>(['--catalog'], {
        timeoutMs: 120000,
      });
      return {
        ok: true,
        message: this.t('test.ok', {
          version: calibre.version,
          books: cat.count,
          notes: cat.notesTotal,
        }),
      };
    } catch (e) {
      return { ok: false, message: this.describeError(e) };
    }
  }

  private async runTestCommand(): Promise<void> {
    const r = await this.testConnection();
    new Notice(r.message, r.ok ? 6000 : 10000);
  }

  // ------------------------------------------------------------ 同步

  /** 同步状态文件：放插件目录下，和 data.json 同级 */
  statePath(): string {
    return path.join(this.getPluginDir(this.vaultPath), 'state.json');
  }

  /** 书架数据：带 state 路径，顺带算出每本书的 手改 / 缺失 / 锁定 文件数 */
  async fetchCatalog(): Promise<ShelfCatalog> {
    const raw = await this.bridge.call<any>(['--catalog', '--state', this.statePath()], { timeoutMs: 120000 });
    return normalizeCatalog(raw);
  }

  /** 高亮 / 笔记面板的数据：一次拿全量 notes.db 标注（7487 条量级，约 1–2 秒） */
  async fetchNotes(): Promise<NotesData> {
    const raw = await this.bridge.call<any>(['--notes'], { timeoutMs: 120000 });
    return normalizeNotesResponse(raw);
  }

  /** 一条标注的定位信息：落在哪个生成文件 / 块 ID / 是否已写入 / 复制用纯文本 */
  async locateNote(key: string): Promise<LocateResult> {
    return await this.bridge.call<LocateResult>(['--locate', '--key', key, '--state', this.statePath()], {
      timeoutMs: 120000,
    });
  }

  /** 单本书的目录树（含每节高亮/批注数与 state 里保存的颗粒度计划） */
  async fetchToc(key: string): Promise<TocResponse> {
    return await this.bridge.call<TocResponse>(['--toc', '--key', key, '--state', this.statePath()], {
      timeoutMs: 120000,
    });
  }

  /** 只预览（--job dry-run），不写盘、不更新 state、不通知 */
  async previewSync(books: SyncBookRef[], opts: { overwriteEdited?: boolean; force?: boolean } = {}): Promise<JobReport> {
    return await this.runSync(books, { ...opts, dry: true });
  }

  /** 把某本书的颗粒度计划直接写进 state.json（不依赖 Calibre，立即生效） */
  saveBookPlan(key: string, plan: BookPlan): BookPlan {
    const norm = normalizePlan(plan);
    const st: any = this.readState();
    if (!st.books || typeof st.books !== 'object') st.books = {};
    const prev = st.books[key] && typeof st.books[key] === 'object' ? st.books[key] : {};
    st.books[key] = { ...prev, plan: norm };
    const p = this.statePath();
    try {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      const tmp = p + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(st, null, 1), 'utf8');
      fs.renameSync(tmp, p);
    } catch (e) {
      console.error('[koodo-sync] save plan failed:', e);
    }
    return norm;
  }

  /** 每本书：是否强制覆盖已手改内容（存 state.books[key].forceOverwrite，同步 / 预览由桥接读取） */
  bookForceOverwrite(key: string): boolean {
    try {
      const st = this.readState();
      return !!(st.books && st.books[key] && st.books[key].forceOverwrite);
    } catch (e) {
      return false;
    }
  }

  setBookForceOverwrite(key: string, on: boolean): void {
    const st: any = this.readState();
    if (!st.books || typeof st.books !== 'object') st.books = {};
    const prev = st.books[key] && typeof st.books[key] === 'object' ? st.books[key] : {};
    st.books[key] = { ...prev, forceOverwrite: !!on };
    const p = this.statePath();
    try {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      const tmp = p + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(st, null, 1), 'utf8');
      fs.renameSync(tmp, p);
    } catch (e) {
      console.error('[koodo-sync] save force overwrite failed:', e);
    }
  }

  /** 调桥接 --job，把给定书按当前设置（默认颗粒度、outDir）同步进库 */
  async runSync(books: SyncBookRef[], opts: { overwriteEdited?: boolean; force?: boolean; dry?: boolean } = {}): Promise<JobReport> {
    const job = buildJob({
      vault: this.vaultPath,
      statePath: this.statePath(),
      outDir: this.settings.outDir,
      books,
      ...opts,
    });
    const jobPath = path.join(os.tmpdir(), `koodo-job-${process.pid}-${Date.now()}.json`);
    fs.writeFileSync(jobPath, JSON.stringify(job), 'utf8');
    try {
      return await this.bridge.call<JobReport>(['--job', jobPath, '--state', this.statePath()], {
        timeoutMs: 900000,
      });
    } finally {
      try {
        fs.unlinkSync(jobPath);
      } catch (e) {
        // ignore
      }
    }
  }

  formatReport(report: JobReport): string {
    const t = report.totals || {};
    let s = this.t('sync.result', {
      created: t.created || 0,
      updated: t.updated || 0,
      unchanged: t.unchanged || 0,
      edited: t.edited || 0,
      locked: t.locked || 0,
      errors: t.errors || 0,
    });
    if ((t.obsolete_removed || 0) > 0) {
      s += ' · ' + this.t('sync.cleanup', { n: t.obsolete_removed });
    }
    const errs = collectErrors(report);
    if (errs.length) {
      console.error('[koodo-sync] sync errors:', errs);
      s += '\n' + errs.slice(0, 3).join('\n');
      if (errs.length > 3) s += ' ' + this.t('sync.moreErrors', { n: errs.length - 3 });
    }
    if (report.state_error) {
      s += '\n' + this.t('err.bridge', { msg: report.state_error });
    }
    return s;
  }

  /** 统一的通知流程：先挂「同步中」，跑完换成结果或错误；并通知书架刷新 */
  private async runJobWithNotices(loader: () => Promise<SyncPlan>): Promise<void> {
    if (this.running) {
      new Notice(this.t('sync.busy'), 4000);
      return;
    }
    this.running = true;
    this.emitShelfChange('start');
    const notice = new Notice(this.t('sync.running'), 0);
    try {
      const plan = await loader();
      if (plan.directMessage || !plan.books) {
        notice.hide();
        new Notice(plan.directMessage || this.t('sync.noBooks'), 5000);
        return;
      }
      const report = await this.runSync(plan.books);
      let text = this.formatReport(report);
      if (plan.prefixName) {
        text = this.t('sync.bookResult', { name: plan.prefixName, summary: text });
      }
      this.settings.lastSyncAt = new Date().toISOString();
      try {
        await this.saveSettings();
      } catch (e) {
        console.error('[koodo-sync] save lastSyncAt failed:', e);
      }
      this.updateStatusBar();
      notice.hide();
      new Notice(text, 8000);
    } catch (e) {
      notice.hide();
      console.error('[koodo-sync]', e);
      new Notice(this.describeError(e), 10000);
    } finally {
      this.running = false;
      this.emitShelfChange('end');
    }
  }

  /** 书架里点「导入」/「导入所选」/ 详情页确认导入用：按每本书当前计划（state plan，缺省用默认）同步 */
  async runSyncForBooks(books: SyncBookRef[], prefixName?: string): Promise<void> {
    if (!books.length) return;
    await this.runJobWithNotices(async () => ({ books, prefixName }));
  }

  private runSyncAllCommand(): void {
    void this.runJobWithNotices(async () => {
      const cat = await this.fetchCatalog();
      const books = cat.books.filter((b) => (b.notes || 0) > 0);
      if (!books.length) return { directMessage: this.t('sync.noBooks') };
      return { books: books.map((b) => ({ key: b.key, name: b.name })) };
    });
  }

  private runSyncCurrentCommand(): void {
    void this.runJobWithNotices(async () => {
      const file = this.app.workspace.getActiveFile();
      if (!file) return { directMessage: this.t('sync.noneCurrent') };
      const norm = (p: string) => p.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
      const outDir = norm(this.settings.outDir);
      const filePath = norm(file.path);
      const rest = outDir ? filePath.slice(outDir.length + 1) : filePath;
      if (outDir && (filePath.length <= outDir.length || !filePath.toLowerCase().startsWith(outDir.toLowerCase() + '/'))) {
        return { directMessage: this.t('sync.noneCurrent') };
      }
      const folder = rest.split('/')[0] || '';
      const cat = await this.fetchCatalog();
      const book = cat.books.find((b) => safeName(b.name).toLowerCase() === folder.toLowerCase());
      if (!book) return { directMessage: this.t('sync.bookNotFound') };
      return { books: [{ key: book.key, name: book.name }], prefixName: book.name };
    });
  }

  // ------------------------------------------------------------ 详情页 / 索引页

  private readState(): any {
    try {
      return JSON.parse(fs.readFileSync(this.statePath(), 'utf8'));
    } catch (e) {
      return { books: {} };
    }
  }

  private vaultAbs(rel: string): string {
    if (/^[A-Za-z]:[\\/]/.test(rel) || rel.startsWith('/')) return rel;
    return path.join(this.vaultPath, ...rel.replace(/\\/g, '/').split('/').filter(Boolean));
  }

  /** 库内相对路径（或 wikilink 目标）对应的笔记是否存在 */
  fileExists(linkOrPath: string): boolean {
    const raw = String(linkOrPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!raw) return false;
    const rel = /\.md$/i.test(raw) ? raw : raw + '.md';
    const vault: any = this.app.vault;
    try {
      if (typeof vault.getAbstractFileByPath === 'function' && vault.getAbstractFileByPath(rel)) return true;
    } catch (e) {
      // fall through to fs
    }
    try {
      return fs.existsSync(this.vaultAbs(rel));
    } catch (e) {
      return false;
    }
  }

  /** 从 state 里已生成的章节笔记的 frontmatter `up` 解析这本书的 Detail 页 */
  detailInfoForBook(book: { key: string }): DetailInfo | null {
    const st = this.readState()?.books?.[book.key];
    const files = st && typeof st.files === 'object' && st.files ? Object.keys(st.files) : [];
    const target = String(st?.target || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!files.length || !target) return null;
    let text = '';
    try {
      text = fs.readFileSync(this.vaultAbs(target + '/' + files[0]), 'utf8');
    } catch (e) {
      return null;
    }
    const link = parseUpTarget(text);
    if (!link) return null;
    const rel = (/\.md$/i.test(link) ? link : link + '.md').replace(/^\/+/, '');
    return { link, path: rel, exists: this.fileExists(link) };
  }

  /** 在库内新标签页打开一个链接目标（路径 / wikilink 目标均可） */
  async openVaultLink(link: string, sourcePath = ''): Promise<void> {
    const ws: any = this.app.workspace;
    if (typeof ws.openLinkText === 'function') {
      await ws.openLinkText(link, sourcePath, 'tab');
      return;
    }
    const file = this.app.vault.getAbstractFileByPath?.(/\.md$/i.test(link) ? link : link + '.md');
    const leaf = ws.getLeaf('tab');
    if (file && leaf && typeof leaf.openFile === 'function') await leaf.openFile(file);
  }

  async openDetailForBook(book: { key: string; name?: string }): Promise<boolean> {
    const info = this.detailInfoForBook(book);
    if (!info || !info.exists) {
      new Notice(this.t('shelf.noDetail'), 5000);
      return false;
    }
    await this.openVaultLink(info.link);
    return true;
  }

  async openIndexPage(): Promise<void> {
    const raw = String(this.settings.indexPage || '').trim();
    if (!raw) return;
    if (!this.fileExists(raw)) {
      new Notice(this.t('shelf.noIndex', { path: raw }), 6000);
      return;
    }
    await this.openVaultLink(raw);
  }
}
