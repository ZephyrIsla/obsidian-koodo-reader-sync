import { Notice, Plugin } from 'obsidian';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BridgeError, KoodoBridge } from './bridge';
import { resolveLocale, translate, type Locale, type MessageKey } from './i18n';
import { KoodoSyncSettings, normalizeSettings, safeName } from './settings-data';
import { KoodoSyncSettingTab } from './settings-tab';
import { buildJob, collectErrors, type CatalogResult, type JobReport, type SyncBookRef } from './sync';

export interface TestResult {
  ok: boolean;
  message: string;
}

interface SyncPlan {
  books?: SyncBookRef[];
  /** 不跑 job，直接提示一句话 */
  directMessage?: string;
  /** 单本书同步时给结果套上《书名》 */
  prefixName?: string;
}

export default class KoodoSyncPlugin extends Plugin {
  settings!: KoodoSyncSettings;
  bridge!: KoodoBridge;
  locale: Locale = 'en';
  private vaultPath = '';
  private commandRefs: Array<{ cmd: any; key: MessageKey }> = [];
  private running = false;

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

    this.registerCommand('test-connection', 'cmd.testConnection', () => {
      void this.runTestCommand();
    });
    this.registerCommand('sync-all', 'cmd.syncAll', () => {
      this.runSyncAllCommand();
    });
    this.registerCommand('sync-current', 'cmd.syncCurrent', () => {
      this.runSyncCurrentCommand();
    });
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

  /** 设置页「测试连接」和命令「测试 Koodo 连接」共用 */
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

  // ------------------------------------------------------------ 同步（M1）

  fetchCatalog(): Promise<CatalogResult> {
    return this.bridge.call<CatalogResult>(['--catalog'], { timeoutMs: 120000 });
  }

  /** 同步状态文件：放插件目录下，和 data.json 同级 */
  statePath(): string {
    return path.join(this.getPluginDir(this.vaultPath), 'state.json');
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

  /** 统一的通知流程：先挂「同步中」，跑完换成结果或错误 */
  private async runJobWithNotices(loader: () => Promise<SyncPlan>): Promise<void> {
    if (this.running) {
      new Notice(this.t('sync.busy'), 4000);
      return;
    }
    this.running = true;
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
      notice.hide();
      new Notice(text, 8000);
    } catch (e) {
      notice.hide();
      console.error('[koodo-sync]', e);
      new Notice(this.describeError(e), 10000);
    } finally {
      this.running = false;
    }
  }

  private runSyncAllCommand(): void {
    void this.runJobWithNotices(async () => {
      const cat = await this.fetchCatalog();
      const books = (cat.books || []).filter((b) => (b.notes || 0) > 0);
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
      const book = (cat.books || []).find((b) => safeName(b.name).toLowerCase() === folder.toLowerCase());
      if (!book) return { directMessage: this.t('sync.bookNotFound') };
      return { books: [{ key: book.key, name: book.name }], prefixName: book.name };
    });
  }
}
