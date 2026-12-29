import { Notice, Plugin } from 'obsidian';
import * as path from 'path';
import { BridgeError, KoodoBridge } from './bridge';
import { resolveLocale, translate, type Locale, type MessageKey } from './i18n';
import { KoodoSyncSettings, normalizeSettings } from './settings-data';
import { KoodoSyncSettingTab } from './settings-tab';

export interface TestResult {
  ok: boolean;
  message: string;
}

export default class KoodoSyncPlugin extends Plugin {
  settings!: KoodoSyncSettings;
  bridge!: KoodoBridge;
  locale: Locale = 'en';
  private testCommand: any = null;

  async onload(): Promise<void> {
    await this.loadSettings();
    this.locale = resolveLocale(this.settings.language);

    const adapter: any = this.app.vault.adapter;
    const vaultPath: string = typeof adapter.getBasePath === 'function' ? adapter.getBasePath() : '';
    this.bridge = new KoodoBridge(
      { pluginDir: this.getPluginDir(vaultPath), vaultPath },
      () => this.settings
    );

    this.addSettingTab(new KoodoSyncSettingTab(this.app, this));

    // M0 只有这一条命令：验证 Calibre + 内嵌脚本 + Koodo 数据整条链路
    this.testCommand = this.addCommand({
      id: 'test-connection',
      name: this.t('cmd.testConnection'),
      callback: () => {
        void this.runTestCommand();
      },
    });
  }

  getPluginDir(vaultPath: string): string {
    const rel = (this.manifest as any).dir || `.obsidian/plugins/${this.manifest.id}`;
    return path.join(vaultPath, ...String(rel).split('/'));
  }

  t(key: MessageKey, params?: Record<string, string | number>): string {
    return translate(this.locale, key, params);
  }

  /** 语言设置变了以后调用：刷新 locale，顺带改命令名（命令面板可能要重载插件才刷新） */
  refreshLocale(): void {
    this.locale = resolveLocale(this.settings.language);
    if (this.testCommand) this.testCommand.name = this.t('cmd.testConnection');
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
}
