import { App, PluginSettingTab, Setting, TextComponent } from 'obsidian';
import type KoodoSyncPlugin from './main';
import { createSearchBox } from './ui/search-box';
import { detectKoodoDir } from './bridge';
import type { LanguageSetting } from './i18n';
import {
  DEFAULT_TAG_PRESETS,
  clonePresets,
  koodoDirLooksValid,
  normalizeKoodoDir,
  parseTagPresets,
} from './settings-data';

const CALIBRE_DOWNLOAD_URL: Record<string, string> = {
  'zh-cn': 'https://calibre-ebook.com/zh_CN/download',
  en: 'https://calibre-ebook.com/download',
};

export class KoodoSyncSettingTab extends PluginSettingTab {
  plugin: KoodoSyncPlugin;
  private searchQuery = '';

  constructor(app: App, plugin: KoodoSyncPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    const plugin = this.plugin;
    const t = (key: Parameters<KoodoSyncPlugin['t']>[0], params?: Record<string, string | number>) =>
      plugin.t(key, params);
    const s = plugin.settings;

    // 顶部搜索框：按设置项名称 / 说明 / 按钮文字过滤设置项（清空恢复全部）
    const search = createSearchBox(containerEl, {
      inputClass: 'koodo-settings-search-input',
      placeholder: t('settings.search.placeholder'),
      clearTitle: t('search.clear'),
      value: this.searchQuery,
      onInput: (v) => {
        this.searchQuery = v;
        this.applySettingsSearch(containerEl, search.wrap, v);
      },
    });
    search.wrap.addClass('koodo-settings-search');

    // ------------------------------------------------------------ 语言
    new Setting(containerEl).setName(t('settings.language.heading')).setHeading();
    new Setting(containerEl)
      .setName(t('settings.language.name'))
      .setDesc(t('settings.language.desc'))
      .addDropdown((dd) => {
        dd.addOption('auto', t('settings.language.auto'));
        dd.addOption('zh-cn', t('settings.language.zh'));
        dd.addOption('en', t('settings.language.en'));
        dd.setValue(s.language);
        dd.onChange(async (v) => {
          s.language = v as LanguageSetting;
          await plugin.saveSettings();
          plugin.refreshLocale();
          this.display();
        });
      });

    // ------------------------------------------------------------ 外部工具：Calibre
    new Setting(containerEl).setName(t('settings.tools.heading')).setHeading();

    let calibreText: TextComponent | null = null;
    const calibreSetting = new Setting(containerEl)
      .setName(t('settings.calibre.name'))
      .setDesc(t('settings.calibre.desc'))
      .addText((text) => {
        calibreText = text;
        text.setPlaceholder(t('settings.calibre.placeholder')).setValue(s.calibrePath);
        text.onChange(async (v) => {
          s.calibrePath = v.trim();
          await plugin.saveSettings();
          plugin.bridge.forgetCalibre();
          void this.refreshCalibreStatus(calibreStatus);
        });
      })
      .addButton((btn) => {
        btn.setButtonText(t('settings.detect')).onClick(() => {
          void (async () => {
            const info = await plugin.bridge.findCalibre(true);
            if (info) {
              s.calibrePath = info.exe;
              await plugin.saveSettings();
              calibreText?.setValue(info.exe);
            }
            await this.refreshCalibreStatus(calibreStatus);
          })();
        });
      })
      .addButton((btn) => {
        btn.setButtonText(t('settings.calibre.download')).onClick(() => {
          window.open(CALIBRE_DOWNLOAD_URL[plugin.locale] || CALIBRE_DOWNLOAD_URL.en, '_blank');
        });
      });
    void calibreSetting;
    const calibreStatus = containerEl.createDiv({ cls: 'koodo-setting-status' });
    const calibreHint = containerEl.createDiv({ cls: 'koodo-setting-hint' });
    calibreHint.setText(t('settings.calibre.downloadHint'));
    void this.refreshCalibreStatus(calibreStatus);

    // ------------------------------------------------------------ Koodo 数据目录
    new Setting(containerEl).setName(t('settings.koodo.heading')).setHeading();

    let koodoText: TextComponent | null = null;
    const koodoStatus = containerEl.createDiv({ cls: 'koodo-setting-status' });
    const updateKoodoStatus = (): void => {
      const dir = normalizeKoodoDir(s.koodoDir);
      if (koodoDirLooksValid(dir)) {
        koodoStatus.setText(t('settings.koodo.found', { path: dir }));
        koodoStatus.removeClass('mod-warning');
      } else {
        koodoStatus.setText(t('settings.koodo.notFound'));
        koodoStatus.addClass('mod-warning');
      }
    };
    // 设置项本体放在状态行下面，所以状态行先创建、稍后再追加？Obsidian 按 DOM 顺序显示，这里把状态行挪到设置项之后
    koodoStatus.remove();
    new Setting(containerEl)
      .setName(t('settings.koodo.dir.name'))
      .setDesc(t('settings.koodo.dir.desc'))
      .addText((text) => {
        koodoText = text;
        text.setPlaceholder(t('settings.koodo.dir.placeholder')).setValue(s.koodoDir);
        text.onChange(async (v) => {
          s.koodoDir = normalizeKoodoDir(v);
          await plugin.saveSettings();
          updateKoodoStatus();
        });
      })
      .addButton((btn) => {
        btn.setButtonText(t('settings.detect')).onClick(async () => {
          const found = detectKoodoDir(s.koodoDir);
          if (found) {
            s.koodoDir = found;
            await plugin.saveSettings();
            koodoText?.setValue(found);
          }
          updateKoodoStatus();
        });
      });
    containerEl.appendChild(koodoStatus);
    updateKoodoStatus();

    // ------------------------------------------------------------ 输出
    new Setting(containerEl).setName(t('settings.output.heading')).setHeading();

    new Setting(containerEl)
      .setName(t('settings.output.dir.name'))
      .setDesc(t('settings.output.dir.desc'))
      .addText((text) => {
        text
          .setPlaceholder('Learning/A.Books Contect&Notes')
          .setValue(s.outDir)
          .onChange(async (v) => {
            const val = v.trim();
            if (!val) return;
            s.outDir = val;
            await plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName(t('settings.indexPage.name'))
      .setDesc(t('settings.indexPage.desc'))
      .addText((text) => {
        text
          .setPlaceholder(t('settings.indexPage.placeholder'))
          .setValue(s.indexPage)
          .onChange(async (v) => {
            s.indexPage = v.trim();
            await plugin.saveSettings();
            plugin.emitShelfChange('locale');
          });
      });

    new Setting(containerEl)
      .setName(t('settings.linkAlias.name'))
      .setDesc(t('settings.linkAlias.desc'))
      .addDropdown((dd) => {
        dd.addOption('none', t('settings.linkAlias.none'));
        dd.addOption('file-heading', t('settings.linkAlias.fileHeading'));
        dd.addOption('book-file-heading', t('settings.linkAlias.bookFileHeading'));
        dd.addOption('heading', t('settings.linkAlias.heading'));
        dd.setValue(s.linkAliasMode);
        dd.onChange(async (v) => {
          s.linkAliasMode = v === 'none' || v === 'file-heading' || v === 'heading' ? v : 'book-file-heading';
          await plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName(t('settings.depth.name'))
      .setDesc(t('settings.depth.desc'))
      .addDropdown((dd) => {
        for (let i = 1; i <= 6; i++) dd.addOption(String(i), String(i));
        dd.setValue(String(s.depth));
        dd.onChange(async (v) => {
          const n = parseInt(v, 10);
          s.depth = Number.isFinite(n) ? Math.max(1, Math.min(6, n)) : 1;
          await plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName(t('settings.filenameNumbering.name'))
      .setDesc(t('settings.filenameNumbering.desc'))
      .addToggle((tg) => {
        tg.setValue(s.filenameNumbering).onChange(async (v) => {
          s.filenameNumbering = v;
          await plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName(t('settings.preset.name'))
      .setDesc(t('settings.preset.desc'))
      .addDropdown((dd) => {
        for (const name of Object.keys(s.tagPresets)) dd.addOption(name, name);
        dd.setValue(s.tagPreset);
        dd.onChange(async (v) => {
          s.tagPreset = v;
          await plugin.saveSettings();
        });
      });

    const presetStatus = containerEl.createDiv({ cls: 'koodo-setting-status' });
    const presetSetting = new Setting(containerEl)
      .setName(t('settings.presetsJson.name'))
      .setDesc(t('settings.presetsJson.desc'))
      .addTextArea((ta) => {
        ta.setValue(JSON.stringify(s.tagPresets, null, 2));
        ta.inputEl.rows = 12;
        ta.inputEl.spellcheck = false;
        ta.inputEl.addClass('koodo-presets-json');
        ta.onChange(async (v) => {
          const parsed = parseTagPresets(v);
          if (!parsed) {
            presetStatus.setText(t('settings.presetsJson.invalid'));
            presetStatus.addClass('mod-warning');
            return;
          }
          presetStatus.setText('');
          presetStatus.removeClass('mod-warning');
          s.tagPresets = parsed;
          if (!s.tagPreset || !parsed[s.tagPreset]) s.tagPreset = Object.keys(parsed)[0];
          await plugin.saveSettings();
        });
      })
      .addButton((btn) => {
        btn.setButtonText(t('settings.presetsJson.reset')).onClick(async () => {
          s.tagPresets = clonePresets(DEFAULT_TAG_PRESETS);
          if (!s.tagPresets[s.tagPreset]) s.tagPreset = 'semantic';
          await plugin.saveSettings();
          this.display();
        });
      });
    presetSetting.setClass('koodo-setting-presets');
    // 状态提示挪到设置项下面
    presetStatus.remove();
    containerEl.appendChild(presetStatus);

    // ------------------------------------------------------------ 同步（本阶段只保存设置）
    new Setting(containerEl).setName(t('settings.sync.heading')).setHeading();

    new Setting(containerEl)
      .setName(t('settings.blockIds.name'))
      .setDesc(t('settings.blockIds.desc'))
      .addToggle((tg) => {
        tg.setValue(s.blockIds).onChange(async (v) => {
          s.blockIds = v;
          await plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName(t('settings.noteBlankLine.name'))
      .setDesc(t('settings.noteBlankLine.desc'))
      .addToggle((tg) => {
        tg.setValue(s.noteBlankLine).onChange(async (v) => {
          s.noteBlankLine = v;
          await plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName(t('settings.appendToEdited.name'))
      .setDesc(t('settings.appendToEdited.desc'))
      .addToggle((tg) => {
        tg.setValue(s.appendToEdited).onChange(async (v) => {
          s.appendToEdited = v;
          await plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName(t('settings.trashMode.name'))
      .setDesc(t('settings.trashMode.desc'))
      .addDropdown((dd) => {
        dd.addOption('recycle', t('settings.trashMode.recycle'));
        dd.addOption('vault', t('settings.trashMode.vault'));
        dd.setValue(s.trashMode);
        dd.onChange(async (v) => {
          s.trashMode = v === 'vault' ? 'vault' : 'recycle';
          await plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName(t('settings.createEmptyConnector.name'))
      .setDesc(t('settings.createEmptyConnector.desc'))
      .addToggle((tg) => {
        tg.setValue(s.createEmptyConnector).onChange(async (v) => {
          s.createEmptyConnector = v;
          await plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName(t('settings.createEmptyLeaf.name'))
      .setDesc(t('settings.createEmptyLeaf.desc'))
      .addToggle((tg) => {
        tg.setValue(s.createEmptyLeaf).onChange(async (v) => {
          s.createEmptyLeaf = v;
          await plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName(t('settings.autoSync.name'))
      .setDesc(t('settings.autoSync.desc'))
      .addToggle((tg) => {
        tg.setValue(s.autoSync).onChange(async (v) => {
          s.autoSync = v;
          await plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName(t('settings.interval.name'))
      .addText((text) => {
        text.inputEl.type = 'number';
        text.inputEl.min = '1';
        text.setValue(String(s.syncIntervalValue));
        text.onChange(async (v) => {
          const n = parseInt(v, 10);
          if (!Number.isFinite(n) || n < 1) return;
          s.syncIntervalValue = Math.min(10080, n);
          await plugin.saveSettings();
        });
      })
      .addDropdown((dd) => {
        dd.addOption('min', t('settings.interval.min'));
        dd.addOption('h', t('settings.interval.hour'));
        dd.setValue(s.syncIntervalUnit);
        dd.onChange(async (v) => {
          s.syncIntervalUnit = v === 'h' ? 'h' : 'min';
          await plugin.saveSettings();
        });
      });

    // ------------------------------------------------------------ 检查
    new Setting(containerEl).setName(t('settings.test.heading')).setHeading();
    const testResult = containerEl.createDiv({ cls: 'koodo-setting-status' });
    new Setting(containerEl)
      .setName(t('settings.test.button'))
      .addButton((btn) => {
        btn
          .setButtonText(t('settings.test.button'))
          .setCta()
          .onClick(async () => {
            btn.setDisabled(true);
            testResult.setText(t('test.running'));
            testResult.removeClass('mod-warning');
            const r = await plugin.testConnection();
            testResult.setText(r.message);
            if (r.ok) testResult.removeClass('mod-warning');
            else testResult.addClass('mod-warning');
            btn.setDisabled(false);
          });
      });

    this.applySettingsSearch(containerEl, search.wrap, this.searchQuery);
  }

  /** 设置页顶部搜索：隐藏不匹配的设置项 / 空分组，输入框本身始终保留 */
  private applySettingsSearch(containerEl: HTMLElement, searchEl: HTMLElement, query: string): void {
    const norm = String(query || '').trim().toLowerCase();
    const children = Array.from(containerEl.children || []) as HTMLElement[];
    const items = children.filter((el) => el !== searchEl);

    const classList = (el: HTMLElement): string[] => {
      const out: string[] = [];
      const anyEl = el as any;
      if (anyEl.classList) {
        for (let i = 0; i < anyEl.classList.length; i++) out.push(anyEl.classList[i]);
      }
      if (typeof anyEl.className === 'string') out.push(...anyEl.className.split(/\s+/));
      if (anyEl.classes && typeof anyEl.classes.forEach === 'function') {
        anyEl.classes.forEach((c: string) => out.push(c));
      }
      return out.filter(Boolean);
    };
    const isHeading = (el: HTMLElement): boolean => classList(el).includes('setting-item-heading');
    const isSettingItem = (el: HTMLElement): boolean => classList(el).includes('setting-item');
    const toggleHidden = (el: HTMLElement, hidden: boolean): void => {
      const anyEl = el as any;
      if (anyEl.classList) anyEl.classList.toggle('is-hidden', hidden);
      else if (typeof anyEl.toggleClass === 'function') anyEl.toggleClass('is-hidden', hidden);
    };
    const textOf = (el: HTMLElement | null): string => {
      if (!el) return '';
      let text = String((el as any).textContent || (el as any).innerText || '');
      try {
        const fields = Array.from(el.querySelectorAll('input, textarea, select, button')) as any[];
        for (const f of fields) {
          text +=
            ' ' +
            String(f.placeholder || '') +
            ' ' +
            String(f.value || '') +
            ' ' +
            String(f.getAttribute && f.getAttribute('aria-label') ? f.getAttribute('aria-label') : '');
        }
      } catch (e) {
        // 只按文本匹配
      }
      return text.toLowerCase();
    };

    type Entry = { el: HTMLElement; accessory: boolean };
    type Group = { heading: HTMLElement | null; entries: Entry[] };
    const groups: Group[] = [];
    let cur: Group = { heading: null, entries: [] };
    groups.push(cur);
    for (const el of items) {
      if (isHeading(el)) {
        cur = { heading: el, entries: [] };
        groups.push(cur);
      } else {
        cur.entries.push({ el, accessory: !isSettingItem(el) });
      }
    }

    for (const g of groups) {
      const headingText = textOf(g.heading);
      const headingMatch = !!norm && headingText.includes(norm);
      let any = false;
      let prevVisible = false;
      for (const ent of g.entries) {
        let show: boolean;
        if (!norm) show = true;
        else if (headingMatch) show = true;
        else if (ent.accessory) show = prevVisible || textOf(ent.el).includes(norm);
        else {
          show = textOf(ent.el).includes(norm);
          prevVisible = show;
        }
        toggleHidden(ent.el, !show);
        if (show) any = true;
      }
      if (g.heading) {
        const showHeading = !norm || headingMatch || any;
        toggleHidden(g.heading, !showHeading);
      }
    }
  }

  private async refreshCalibreStatus(el: HTMLElement): Promise<void> {
    el.setText(this.plugin.t('settings.calibre.checking'));
    el.removeClass('mod-warning');
    const info = await this.plugin.bridge.findCalibre(false);
    if (el.isConnected === false) return; // 页面已重绘
    if (info) {
      el.setText(this.plugin.t('settings.calibre.detected', { path: info.exe, version: info.version }));
      el.removeClass('mod-warning');
    } else {
      el.setText(this.plugin.t('settings.calibre.notFound'));
      el.addClass('mod-warning');
    }
  }
}
