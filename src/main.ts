import { Notice, Plugin, type WorkspaceLeaf } from 'obsidian';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BridgeError, KoodoBridge } from './bridge';
import { resolveLocale, translate, type Locale, type MessageKey } from './i18n';
import { KoodoSyncSettings, normalizeSettings } from './settings-data';
import { KoodoSyncSettingTab } from './settings-tab';
import { ensureTemplate } from './template';
import { formatLocalTime, normalizeCatalog, parseUpTarget, type ShelfCatalog } from './shelf/data';
import { normalizeNotesResponse, type NotesData } from './notes/data';
import {
  buildJob,
  collectErrors,
  normalizePlan,
  normalizeRelFolder,
  resolveBookTargetRel,
  type BookPlan,
  type JobReport,
  type SyncBookRef,
  type TocResponse,
} from './sync';
import { ShelfView, VIEW_TYPE_SHELF } from './views/shelf-view';
import { applyTagCss, removeTagCss } from './tag-css';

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

export interface MoveBooksResult {
  moved: number;
  skipped: number;
  failed: number;
  errors: string[];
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
  /** 单任务队列：自动与手动同步串行执行，不并发 */
  private taskQueue: Array<() => Promise<void>> = [];
  private shelfListeners = new Set<(reason: ShelfChangeReason) => void>();
  private statusBarEl: HTMLElement | null = null;
  private syncStatus: 'idle' | 'running' | 'error' = 'idle';
  private lastSyncError = '';
  /** 失败重试：初次 + 重试 2 次（等待 syncRetryDelayMs） */
  syncRetryDelayMs = 1200;
  private autoTimer: any = null;
  private autoTimerSpec = '';
  private autoSignature = '';
  /** Koodo 书架信息缓存（书架顺序 + 每本书所属书架）；每次 fetchCatalog 更新，按书架映射/移动时用 */
  private shelfInfoCache: { order: string[]; byBook: Record<string, string[]> } | null = null;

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

    // 标签染色 CSS 由插件自己注入（字体颜色立即生效；不再需要库里的 CSS 片段）
    this.refreshTagCss();
    this.cleanupLegacySnippet();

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
    this.scheduleAutoSync();
  }

  onunload(): void {
    if (this.autoTimer !== null) {
      clearInterval(this.autoTimer);
      this.autoTimer = null;
    }
    removeTagCss();
  }

  /** 按当前标签预设置换插件内的标签染色 CSS（返回生成的 CSS 文本，测试用） */
  refreshTagCss(): string {
    return applyTagCss(this.settings.tagPresets);
  }

  /** 清理旧版 koodo2ob 写到库里的独立 CSS 片段（仅当是我们生成过的，含 AUTO-TAGS 标记） */
  cleanupLegacySnippet(): void {
    try {
      if (!this.vaultPath) return;
      const rel = '.obsidian/snippets/koodo-高亮.css';
      const fp = path.join(this.vaultPath, ...rel.split('/'));
      if (!fs.existsSync(fp)) return;
      const txt = fs.readFileSync(fp, 'utf8');
      if (!txt.includes('AUTO-TAGS:BEGIN')) return;
      fs.unlinkSync(fp);
      const appJsonPath = path.join(this.vaultPath, '.obsidian', 'appearance.json');
      if (fs.existsSync(appJsonPath)) {
        const j = JSON.parse(fs.readFileSync(appJsonPath, 'utf8') || '{}');
        if (Array.isArray(j.enabledCssSnippets) && j.enabledCssSnippets.includes('koodo-高亮')) {
          j.enabledCssSnippets = j.enabledCssSnippets.filter((x: string) => x !== 'koodo-高亮');
          fs.writeFileSync(appJsonPath, JSON.stringify(j, null, 2), 'utf8');
        }
      }
      const cc: any = (this.app as any).customCss;
      if (cc && typeof cc.requestLoadSnippets === 'function') cc.requestLoadSnippets();
    } catch (e) {
      console.error('[koodo-sync] cleanup legacy snippet failed:', e);
    }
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
    this.scheduleAutoSync();
    this.refreshTagCss();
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
    let text: string;
    if (this.syncStatus === 'running') {
      text = this.t('status.syncing');
    } else if (this.syncStatus === 'error') {
      text = this.t('status.error');
    } else {
      const time = this.lastSyncTimeText();
      text = time ? this.t('status.synced', { time }) : this.t('status.never');
    }
    el.setText(text);
    el.toggleClass('mod-error', this.syncStatus === 'error');
    if (typeof el.setAttr === 'function') {
      el.setAttr('aria-label', this.syncStatus === 'error' && this.lastSyncError ? this.lastSyncError : this.t('cmd.openShelf'));
    }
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
    return this.running || this.taskQueue.length > 0;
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
    const cat = normalizeCatalog(raw);
    const byBook: Record<string, string[]> = {};
    for (const b of cat.books || []) byBook[b.key] = Array.isArray(b.shelves) ? b.shelves : [];
    this.shelfInfoCache = {
      order: (cat.shelfOrder || []).map((x) => String(x.name || '')).filter(Boolean),
      byBook,
    };
    return cat;
  }

  /** 确保有书架信息（按书架映射 / 取默认目标路径用；没缓存时拉一次 catalog） */
  async ensureShelfInfo(): Promise<void> {
    if (this.shelfInfoCache) return;
    try {
      await this.fetchCatalog();
    } catch (e) {
      // 取不到书架信息时退回平铺规则
    }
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

  /** 单本书的目录树（含每节高亮/批注数与 state 里保存的颗粒度计划）；mobi/azw3 首次转换可能要几十秒 */
  async fetchToc(key: string): Promise<TocResponse> {
    return await this.bridge.call<TocResponse>(['--toc', '--key', key, '--state', this.statePath()], {
      timeoutMs: 180000,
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

  /** 每本书的标签预设映射（state.books[key].tagPreset）；笔记面板批量渲染时一次读取 */
  bookTagPresets(): Record<string, string> {
    try {
      const st = this.readState();
      const out: Record<string, string> = {};
      for (const [k, b] of Object.entries(st?.books || {}) as Array<[string, any]>) {
        const p = String(b?.tagPreset || '').trim();
        if (p) out[k] = p;
      }
      return out;
    } catch (e) {
      return {};
    }
  }

  /** 预设重命名后，把各书单独指定的旧预设名同步改成新名字（state.books[key].tagPreset） */
  renameBookTagPreset(oldName: string, newName: string): void {
    const from = String(oldName || '').trim();
    const to = String(newName || '').trim();
    if (!from || !to || from === to) return;
    try {
      const st: any = this.readState();
      let changed = false;
      for (const b of Object.values(st.books || {}) as any[]) {
        if (b && typeof b === 'object' && b.tagPreset === from) {
          b.tagPreset = to;
          changed = true;
        }
      }
      if (!changed) return;
      const p = this.statePath();
      fs.mkdirSync(path.dirname(p), { recursive: true });
      const tmp = p + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(st, null, 1), 'utf8');
      fs.renameSync(tmp, p);
    } catch (e) {
      console.error('[koodo-sync] rename book tag preset failed:', e);
    }
  }

  /** 每本书的标签预设（state.books[key].tagPreset；空串 = 跟随全局默认） */
  bookTagPreset(key: string): string {
    try {
      const st = this.readState();
      return String(st?.books?.[key]?.tagPreset || '');
    } catch (e) {
      return '';
    }
  }

  setBookTagPreset(key: string, preset: string): string {
    const name = String(preset || '').trim();
    const val = name && this.settings.tagPresets[name] ? name : '';
    const st: any = this.readState();
    if (!st.books || typeof st.books !== 'object') st.books = {};
    const prev = st.books[key] && typeof st.books[key] === 'object' ? st.books[key] : {};
    st.books[key] = { ...prev, tagPreset: val };
    const p = this.statePath();
    try {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      const tmp = p + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(st, null, 1), 'utf8');
      fs.renameSync(tmp, p);
    } catch (e) {
      console.error('[koodo-sync] save tag preset failed:', e);
    }
    return val;
  }

  // ------------------------------------------------------------ 内容目录映射 / 每本书指定文件夹

  /** 写 state.books[key] 的若干字段（read-modify-write，原子替换） */
  private patchBookState(key: string, patch: Record<string, any>): void {
    const st: any = this.readState();
    if (!st.books || typeof st.books !== 'object') st.books = {};
    const prev = st.books[key] && typeof st.books[key] === 'object' ? st.books[key] : {};
    st.books[key] = { ...prev, ...patch };
    const p = this.statePath();
    try {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      const tmp = p + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(st, null, 1), 'utf8');
      fs.renameSync(tmp, p);
    } catch (e) {
      console.error('[koodo-sync] save book state failed:', e);
    }
  }

  /** 每本书指定的输出文件夹（state.books[key].targetFolder；空串 = 跟随默认） */
  bookTargetFolder(key: string): string {
    try {
      const st: any = this.readState();
      return String(st?.books?.[key]?.targetFolder || '');
    } catch (e) {
      return '';
    }
  }

  /** 每本书上一次同步落盘的目录（state.books[key].target；空 = 还没同步过） */
  bookSavedTarget(key: string): string {
    try {
      const st: any = this.readState();
      return String(st?.books?.[key]?.target || '');
    } catch (e) {
      return '';
    }
  }

  /** 设置每本书指定的输出文件夹（空串 = 跟随默认）；返回规范化后的值 */
  setBookTargetFolder(key: string, folder: string): string {
    const val = normalizeRelFolder(folder || '');
    this.patchBookState(key, { targetFolder: val });
    return val;
  }

  /** 这本书现在应当输出到哪个文件夹（每本书指定 > 全局映射 > 平铺兜底） */
  resolveTargetForBook(key: string, name: string): string {
    const st: any = this.readState();
    const folder = st?.books?.[key] || {};
    return resolveBookTargetRel({
      outDir: this.settings.outDir,
      bookName: name,
      folderMode: this.settings.folderMode,
      shelves: this.shelfInfoCache?.byBook?.[key] || [],
      shelfOrder: this.shelfInfoCache?.order || [],
      targetFolder: String(folder.targetFolder || ''),
    });
  }

  /** 调桥接 --job，把给定书按当前设置（默认颗粒度、映射解析出的目标文件夹）同步进库 */
  async runSync(books: SyncBookRef[], opts: { overwriteEdited?: boolean; force?: boolean; dry?: boolean } = {}): Promise<JobReport> {
    if (this.settings.folderMode === 'shelf' && !this.shelfInfoCache) await this.ensureShelfInfo();
    const resolved: SyncBookRef[] = books.map((b) => ({
      ...b,
      target: b.target || this.resolveTargetForBook(b.key, b.name),
    }));
    const job = buildJob({
      vault: this.vaultPath,
      statePath: this.statePath(),
      outDir: this.settings.outDir,
      folderMode: this.settings.folderMode,
      shelfOrder: this.shelfInfoCache?.order || [],
      books: resolved,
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
      appended: t.appended || 0,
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

  // ------------------------------------------------------------ 自动同步 / 队列 / 重试 / 日志

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private errorText(e: unknown): string {
    return e instanceof Error ? e.message : String(e);
  }

  private logSync(text: string): void {
    try {
      const dir = this.getPluginDir(this.vaultPath);
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(path.join(dir, 'sync.log'), `[${new Date().toISOString()}] ${text}\n`, 'utf8');
    } catch (e) {
      console.error('[koodo-sync] write sync.log failed:', e);
    }
  }

  /** 单任务队列：空闲时同步启动（保证 isBusy 立刻为 true），忙时排队等前一个完成 */
  private enqueueTask(task: () => Promise<void>): Promise<void> {
    return new Promise((resolve) => {
      this.taskQueue.push(async () => {
        try {
          await task();
        } finally {
          resolve();
        }
      });
      this.pumpQueue();
    });
  }

  private pumpQueue(): void {
    if (this.running) return;
    const next = this.taskQueue.shift();
    if (!next) return;
    this.running = true;
    this.syncStatus = 'running';
    this.updateStatusBar();
    this.emitShelfChange('start');
    void (async () => {
      try {
        await next();
      } catch (e) {
        console.error('[koodo-sync] sync task failed:', e);
      }
      this.running = false;
      if (this.taskQueue.length) {
        this.pumpQueue();
      } else {
        if (this.syncStatus === 'running') {
          this.syncStatus = 'idle';
          this.updateStatusBar();
        }
        this.emitShelfChange('end');
      }
    })();
  }

  /** 失败重试：桥接调用抛错 / 报告里有错误都重试（最多 3 次尝试），每次写 sync.log */
  private async runSyncWithRetry(books: SyncBookRef[], label: string): Promise<JobReport> {
    const maxAttempts = 3;
    let lastErr: unknown = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const report = await this.runSync(books);
        const errCount = Number(report.totals?.errors) || 0;
        if (errCount > 0 && attempt < maxAttempts) {
          this.logSync(`${label} sync attempt ${attempt}/${maxAttempts} finished with ${errCount} error(s); retrying in ${this.syncRetryDelayMs}ms`);
          await this.sleep(this.syncRetryDelayMs);
          continue;
        }
        if (attempt > 1) this.logSync(`${label} sync succeeded on attempt ${attempt}`);
        return report;
      } catch (e) {
        lastErr = e;
        this.logSync(`${label} sync attempt ${attempt}/${maxAttempts} failed: ${this.errorText(e)}`);
        if (attempt < maxAttempts) await this.sleep(this.syncRetryDelayMs);
      }
    }
    throw lastErr || new Error('sync failed');
  }

  /** 统一同步执行流程（由队列串行调用）：通知 / 重试 / 状态栏 / 日志 */
  private async executeSyncJob(loader: () => Promise<SyncPlan>, opts: { auto?: boolean } = {}): Promise<void> {
    const auto = !!opts.auto;
    const label = auto ? 'auto' : 'manual';
    const notice = auto ? null : new Notice(this.t('sync.running'), 0);
    try {
      const plan = await loader();
      if (plan.directMessage || !plan.books) {
        notice?.hide();
        const msg = plan.directMessage || this.t('sync.noBooks');
        if (auto) this.logSync(`${label} sync skipped: ${msg}`);
        else new Notice(msg, 5000);
        this.syncStatus = 'idle';
        this.updateStatusBar();
        return;
      }
      const report = await this.runSyncWithRetry(plan.books, label);
      const errCount = Number(report.totals?.errors) || 0;
      this.settings.lastSyncAt = new Date().toISOString();
      try {
        await this.saveSettings();
      } catch (e) {
        console.error('[koodo-sync] save lastSyncAt failed:', e);
      }
      // 记下本次同步后的 notes.db 指纹，避免手动同步完自动同步又立刻空跑
      this.autoSignature = this.notesDbSignature();
      this.syncStatus = errCount > 0 ? 'error' : 'idle';
      this.lastSyncError = errCount > 0 ? this.formatReport(report) : '';
      this.updateStatusBar();
      let text = this.formatReport(report);
      if (plan.prefixName) {
        text = this.t('sync.bookResult', { name: plan.prefixName, summary: text });
      }
      this.logSync(`${label} sync done: ${text.replace(/\n/g, ' | ')}`);
      notice?.hide();
      const changed = (Number(report.totals?.created) || 0) + (Number(report.totals?.updated) || 0);
      if (!auto) new Notice(text, 8000);
      else if (errCount > 0 || changed > 0) new Notice(text, 5000);
    } catch (e) {
      notice?.hide();
      console.error('[koodo-sync]', e);
      const msg = this.describeError(e);
      this.syncStatus = 'error';
      this.lastSyncError = msg;
      this.updateStatusBar();
      this.logSync(`${label} sync FAILED: ${msg}`);
      new Notice(msg, 10000);
    } finally {
      notice?.hide();
    }
  }

  /** 统一的通知流程：走单任务队列，先挂「同步中」，跑完换成结果或错误；并通知书架刷新 */
  private async runJobWithNotices(loader: () => Promise<SyncPlan>, opts: { auto?: boolean } = {}): Promise<void> {
    await this.enqueueTask(() => this.executeSyncJob(loader, opts));
  }

  // ------------------------------------------------------------ 自动同步轮询

  private autoPollMs(): number {
    const n = Math.max(1, Number(this.settings.syncIntervalValue) || 30);
    return n * (this.settings.syncIntervalUnit === 'h' ? 3600000 : 60000);
  }

  /** notes.db 及 WAL/SHM 的 mtime + size 指纹（只读 stat，不打开数据库） */
  notesDbSignature(): string {
    const dir = this.bridge.koodoDir();
    if (!dir) return '';
    const configDir = path.join(dir, 'config');
    const parts: string[] = [];
    let foundDb = false;
    for (const name of ['notes.db', 'notes.db-wal', 'notes.db-shm']) {
      const fp = path.join(configDir, name);
      try {
        const st = fs.statSync(fp);
        parts.push(`${name}:${Math.round(st.mtimeMs)}:${st.size}`);
        if (name === 'notes.db') foundDb = true;
      } catch (e) {
        parts.push(`${name}:-`);
      }
    }
    return foundDb ? parts.join('|') : '';
  }

  /** 自动同步开关 / 间隔 / Koodo 目录变化时重建定时器；首次基线只记录不触发同步（首次仍需手动） */
  scheduleAutoSync(): void {
    const s = this.settings;
    const dir = this.bridge.koodoDir();
    const spec = `${s.autoSync ? '1' : '0'}|${s.syncIntervalValue}|${s.syncIntervalUnit}|${dir}`;
    if (spec === this.autoTimerSpec) return;
    if (this.autoTimer !== null) {
      clearInterval(this.autoTimer);
      this.autoTimer = null;
    }
    this.autoTimerSpec = spec;
    this.autoSignature = '';
    if (!s.autoSync || !dir) return;
    this.autoSignature = this.notesDbSignature();
    if (typeof setInterval === 'function') {
      const timer = setInterval(() => {
        void this.checkAutoSync();
      }, this.autoPollMs());
      const anyTimer = timer as any;
      if (anyTimer && typeof anyTimer.unref === 'function') anyTimer.unref();
      this.autoTimer = timer;
    }
  }

  /**
   * 轮询检查：notes.db（含 WAL）指纹变了才继续；只增量同步「已经导入过且 dirty」的书，
   * 从没导入过的书不会自动建文件（首次仍需手动）。返回是否真的触发了自动同步。
   */
  async checkAutoSync(): Promise<boolean> {
    if (!this.settings.autoSync) return false;
    if (this.isBusy()) return false;
    const sig = this.notesDbSignature();
    if (!sig) return false;
    if (!this.autoSignature) {
      this.autoSignature = sig;
      return false;
    }
    if (sig === this.autoSignature) return false;
    this.autoSignature = sig;
    let state: any = { books: {} };
    try {
      state = this.readState();
    } catch (e) {
      state = { books: {} };
    }
    const importedKeys = new Set<string>();
    for (const [k, b] of Object.entries(state.books || {}) as Array<[string, any]>) {
      if (b && (b.hash || (b.files && Object.keys(b.files).length))) importedKeys.add(k);
    }
    if (!importedKeys.size) {
      this.logSync('auto sync skipped: no imported books yet (first sync remains manual)');
      return false;
    }
    let cat: ShelfCatalog;
    try {
      cat = await this.fetchCatalog();
    } catch (e) {
      this.logSync(`auto sync catalog failed: ${this.errorText(e)}`);
      return false;
    }
    const books: SyncBookRef[] = cat.books
      .filter((b) => importedKeys.has(b.key) && b.dirty)
      .map((b) => ({ key: b.key, name: b.name }));
    if (!books.length) {
      this.logSync('auto sync: notes.db changed, no imported book has new highlights');
      return false;
    }
    this.logSync(`auto sync triggered: ${books.length} imported book(s) changed`);
    await this.runJobWithNotices(async () => ({ books }), { auto: true });
    return true;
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
      const filePath = norm(file.path);
      if (!filePath) return { directMessage: this.t('sync.noneCurrent') };
      const cat = await this.fetchCatalog();
      // 按每本书「当前落盘目标」和「现在映射出的目标」做前缀匹配，取最长的那个（兼容平铺 / 按书架 / 每本指定 / 改映射后未搬）
      let best: { key: string; name: string; len: number } | null = null;
      for (const b of cat.books) {
        const cands = new Set<string>();
        const saved = norm(this.bookSavedTarget(b.key));
        if (saved) cands.add(saved.toLowerCase());
        const now = norm(this.resolveTargetForBook(b.key, b.name));
        if (now) cands.add(now.toLowerCase());
        for (const t of cands) {
          if (t && filePath.toLowerCase().startsWith(t + '/') && (!best || t.length > best.len)) {
            best = { key: b.key, name: b.name, len: t.length };
          }
        }
      }
      if (!best) {
        const root = norm(this.settings.outDir).toLowerCase();
        if (root && filePath.toLowerCase().startsWith(root + '/')) {
          return { directMessage: this.t('sync.bookNotFound') };
        }
        return { directMessage: this.t('sync.noneCurrent') };
      }
      return { books: [{ key: best.key, name: best.name }], prefixName: best.name };
    });
  }

  // ------------------------------------------------------------ 移动已有笔记到新目录

  /** 移动单个文件（优先 Obsidian fileManager，自动更新库内链接；失败退回文件系统 rename） */
  private async moveVaultFile(srcRel: string, dstRel: string): Promise<void> {
    const srcAbs = this.vaultAbs(srcRel);
    const dstAbs = this.vaultAbs(dstRel);
    const vault: any = this.app.vault;
    const fm: any = (this.app as any).fileManager;
    try {
      const af = vault && typeof vault.getAbstractFileByPath === 'function' ? vault.getAbstractFileByPath(srcRel) : null;
      if (af && fm && typeof fm.renameFile === 'function') {
        // 逐级建目标文件夹（Obsidian createFolder 不递归）
        const parts = dstRel.split('/');
        parts.pop();
        let acc = '';
        for (const seg of parts) {
          acc = acc ? `${acc}/${seg}` : seg;
          if (typeof vault.getAbstractFileByPath === 'function' && !vault.getAbstractFileByPath(acc)) {
            try {
              if (typeof vault.createFolder === 'function') await vault.createFolder(acc);
            } catch (e) {
              // 可能已被并发创建
            }
          }
        }
        await fm.renameFile(af, dstRel);
        if (fs.existsSync(dstAbs)) return;
      }
    } catch (e) {
      console.error('[koodo-sync] vault rename failed, fallback to fs:', e);
    }
    if (fs.existsSync(srcAbs)) {
      fs.mkdirSync(path.dirname(dstAbs), { recursive: true });
      try {
        fs.renameSync(srcAbs, dstAbs);
      } catch (e) {
        fs.copyFileSync(srcAbs, dstAbs);
        fs.unlinkSync(srcAbs);
      }
    }
  }

  /**
   * 把一本书已生成的文件整体搬到新目录（内容不动；含手改/锁定文件）。
   * 先全部预检：目标已有同名文件 → 整个不搬并报冲突；搬运中途失败则回滚已搬文件。
   * 全部成功后只更新 state.books[key].target（files / key_file 文件名不变）。
   */
  private async moveBookFilesTo(key: string, newTarget: string): Promise<MoveBooksResult> {
    const res: MoveBooksResult = { moved: 0, skipped: 0, failed: 0, errors: [] };
    const st: any = this.readState();
    const b = st?.books?.[key];
    const files = b && b.files && typeof b.files === 'object' ? Object.keys(b.files) : [];
    if (!files.length) return res;
    const oldTarget = normalizeRelFolder(String(b.target || ''));
    const dstTarget = normalizeRelFolder(newTarget);
    if (!dstTarget || !oldTarget || oldTarget === dstTarget) return res;

    const todo: Array<{ fn: string; srcRel: string; dstRel: string }> = [];
    for (const fn of files) {
      const srcRel = `${oldTarget}/${fn}`;
      const dstRel = `${dstTarget}/${fn}`;
      if (!this.fileExists(srcRel)) {
        res.skipped++;
        continue;
      }
      if (this.fileExists(dstRel)) {
        res.failed++;
        res.errors.push(this.t('move.conflict', { file: dstRel }));
        continue;
      }
      todo.push({ fn, srcRel, dstRel });
    }
    if (res.failed > 0) return res; // 有冲突：一个都不搬，避免半迁移

    const done: Array<{ fn: string; srcRel: string; dstRel: string }> = [];
    for (const item of todo) {
      try {
        await this.moveVaultFile(item.srcRel, item.dstRel);
        done.push(item);
      } catch (e) {
        res.errors.push(`${item.fn}: ${this.errorText(e)}`);
        break;
      }
    }
    if (done.length < todo.length) {
      // 中途失败：回滚已经搬过去的
      for (const item of done.reverse()) {
        try {
          await this.moveVaultFile(item.dstRel, item.srcRel);
        } catch (e) {
          res.errors.push(`${item.fn}: rollback ${this.errorText(e)}`);
        }
      }
      res.failed += todo.length - done.length + 1;
      return res;
    }
    res.moved = done.length;
    this.patchBookState(key, { target: dstTarget });
    // 旧目录空了就顺手删掉（只删旧目标这一层，不动更上层）
    try {
      const oldAbs = this.vaultAbs(oldTarget);
      if (fs.existsSync(oldAbs) && fs.statSync(oldAbs).isDirectory() && fs.readdirSync(oldAbs).length === 0) {
        fs.rmdirSync(oldAbs);
      }
    } catch (e) {
      // 旧目录非空或删不掉：忽略
    }
    return res;
  }

  /** 把单本书已生成文件搬到它现在解析出的目标文件夹（详情页「移动已有笔记」用） */
  async moveBookToResolvedTarget(key: string, name: string, target?: string): Promise<MoveBooksResult> {
    if (this.isBusy()) return { moved: 0, skipped: 0, failed: 0, errors: [this.t('shelf.busy')] };
    if (this.settings.folderMode === 'shelf' && !this.shelfInfoCache) await this.ensureShelfInfo();
    const dst = target !== undefined ? normalizeRelFolder(target) : this.resolveTargetForBook(key, name);
    const r = await this.moveBookFilesTo(key, dst);
    if (r.moved > 0) this.emitShelfChange('end');
    return r;
  }

  /** 设置页批量：把所有已导入且落盘目录 ≠ 当前映射目标的书搬到新位置 */
  async moveImportedBooks(): Promise<MoveBooksResult> {
    const total: MoveBooksResult = { moved: 0, skipped: 0, failed: 0, errors: [] };
    await this.ensureShelfInfo();
    let cat: ShelfCatalog;
    try {
      cat = await this.fetchCatalog();
    } catch (e) {
      total.failed++;
      total.errors.push(this.errorText(e));
      return total;
    }
    const st: any = this.readState();
    const booksState = st?.books && typeof st.books === 'object' ? st.books : {};
    for (const b of cat.books || []) {
      const sb = booksState[b.key];
      if (!sb || !sb.files || !Object.keys(sb.files).length) continue;
      const oldTarget = normalizeRelFolder(String(sb.target || ''));
      const newTarget = this.resolveTargetForBook(b.key, b.name);
      if (!newTarget || newTarget === oldTarget) continue;
      const r = await this.moveBookFilesTo(b.key, newTarget);
      total.moved += r.moved;
      total.skipped += r.skipped;
      total.failed += r.failed;
      for (const e of r.errors) total.errors.push(`${b.name}: ${e}`);
    }
    if (total.moved > 0) this.emitShelfChange('end');
    return total;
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
