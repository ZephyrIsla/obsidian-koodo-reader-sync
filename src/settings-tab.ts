import { App, PluginSettingTab, Setting, TextComponent } from 'obsidian';
import type KoodoSyncPlugin from './main';
import { createSearchBox } from './ui/search-box';
import { detectKoodoDir } from './bridge';
import type { LanguageSetting } from './i18n';
import {
  DEFAULT_TAG_PRESETS,
  MAX_TAG_PRESETS,
  clonePresets,
  koodoDirLooksValid,
  normalizeKoodoDir,
} from './settings-data';
import { ALL_SLOTS, type TagPreset, type TagSlotKey } from './tag-presets';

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

    new Setting(containerEl)
      .setName(t('settings.colorStyle.name'))
      .setDesc(t('settings.colorStyle.desc'))
      .addDropdown((dd) => {
        dd.addOption('background', t('settings.style.background'));
        dd.addOption('underline', t('settings.style.underline'));
        dd.addOption('wavy', t('settings.style.wavy'));
        dd.addOption('off', t('settings.style.off'));
        dd.setValue(s.colorStyle);
        dd.onChange(async (v) => {
          s.colorStyle = v === 'off' || v === 'underline' || v === 'wavy' ? v : 'background';
          await plugin.saveSettings();
          this.display();
        });
      });

    new Setting(containerEl)
      .setName(t('settings.markStyle.name'))
      .setDesc(t('settings.markStyle.desc'))
      .addDropdown((dd) => {
        dd.addOption('background', t('settings.style.background'));
        dd.addOption('underline', t('settings.style.underline'));
        dd.addOption('wavy', t('settings.style.wavy'));
        dd.setValue(s.markStyle);
        dd.onChange(async (v) => {
          s.markStyle = v === 'background' || v === 'wavy' ? v : 'underline';
          await plugin.saveSettings();
        });
      });

    // ---------------- 标签预设编辑器（最多 4 套，每套 8 个色槽）
    const presetStatus = containerEl.createDiv({ cls: 'koodo-setting-status koodo-preset-status' });
    const editor = containerEl.createDiv({ cls: 'koodo-preset-editor' });
    editor.createDiv({ cls: 'koodo-preset-editor-title', text: t('settings.presetsEditor.name') });
    editor.createDiv({ cls: 'koodo-preset-editor-desc', text: t('settings.presetsEditor.desc') });

    let activePreset = s.tagPreset;
    if (!s.tagPresets[activePreset]) activePreset = Object.keys(s.tagPresets)[0] || 'semantic';

    const commitPresets = async (msg = ''): Promise<void> => {
      s.tagPresets = clonePresets(s.tagPresets);
      if (!s.tagPresets[s.tagPreset]) s.tagPreset = Object.keys(s.tagPresets)[0] || 'semantic';
      presetStatus.setText(msg);
      presetStatus.toggleClass('mod-warning', false);
      await plugin.saveSettings();
    };

    const tabs = editor.createDiv({ cls: 'koodo-preset-tabs' });
    for (const name of Object.keys(s.tagPresets)) {
      const tb = tabs.createEl('button', {
        cls: 'koodo-preset-tab' + (name === activePreset ? ' is-active' : ''),
        text: name,
        attr: { type: 'button', 'data-preset': name },
      });
      tb.addEventListener('click', () => {
        activePreset = name;
        this.display();
      });
    }
    const addBtn = tabs.createEl('button', {
      cls: 'koodo-preset-add',
      text: t('settings.presetsEditor.add'),
      attr: { type: 'button' },
    }) as HTMLButtonElement;
    addBtn.disabled = Object.keys(s.tagPresets).length >= MAX_TAG_PRESETS;
    addBtn.addEventListener('click', async () => {
      if (Object.keys(s.tagPresets).length >= MAX_TAG_PRESETS) return;
      let n = 1;
      while (s.tagPresets['preset' + n]) n++;
      const newName = 'preset' + n;
      const base: TagPreset = clonePresets({ semantic: DEFAULT_TAG_PRESETS.semantic }).semantic;
      s.tagPresets[newName] = clonePresets({ [newName]: base })[newName];
      activePreset = newName;
      await commitPresets(t('settings.presetsEditor.added', { name: newName }));
      this.display();
    });
    const delBtn = tabs.createEl('button', {
      cls: 'koodo-preset-del',
      text: t('settings.presetsEditor.remove'),
      attr: { type: 'button' },
    }) as HTMLButtonElement;
    const namesAll = Object.keys(s.tagPresets);
    delBtn.disabled = namesAll.length <= 1;
    delBtn.addEventListener('click', async () => {
      const names = Object.keys(s.tagPresets);
      if (names.length <= 1 || !s.tagPresets[activePreset]) return;
      delete s.tagPresets[activePreset];
      if (s.tagPreset === activePreset) s.tagPreset = Object.keys(s.tagPresets)[0];
      activePreset = s.tagPreset;
      await commitPresets(t('settings.presetsEditor.removed', { name: activePreset }));
      this.display();
    });
    const resetBtn = tabs.createEl('button', {
      cls: 'koodo-preset-reset',
      text: t('settings.presetsEditor.reset'),
      attr: { type: 'button' },
    });
    resetBtn.addEventListener('click', async () => {
      s.tagPresets = clonePresets(DEFAULT_TAG_PRESETS);
      s.tagPreset = 'semantic';
      s.colorStyle = 'background';
      s.markStyle = 'underline';
      activePreset = 'semantic';
      await commitPresets(t('settings.presetsEditor.resetDone'));
      this.display();
    });

    const activeMap: TagPreset = s.tagPresets[activePreset] || clonePresets({ semantic: DEFAULT_TAG_PRESETS.semantic }).semantic;
    if (!s.tagPresets[activePreset]) s.tagPresets[activePreset] = activeMap;
    const groups: Array<{ key: string; slots: TagSlotKey[] }> = [
      { key: 'background', slots: ['bgRed', 'bgYellow', 'bgGreen', 'bgBlue'] },
      { key: 'line', slots: ['lineRed', 'lineOrange', 'lineGreen', 'lineBlue'] },
    ];
    const slotLabelKey: Record<TagSlotKey, string> = {
      bgRed: 'settings.slot.bgRed',
      bgYellow: 'settings.slot.bgYellow',
      bgGreen: 'settings.slot.bgGreen',
      bgBlue: 'settings.slot.bgBlue',
      lineRed: 'settings.slot.lineRed',
      lineOrange: 'settings.slot.lineOrange',
      lineGreen: 'settings.slot.lineGreen',
      lineBlue: 'settings.slot.lineBlue',
    };
    for (const g of groups) {
      editor.createDiv({ cls: 'koodo-preset-group-title', text: t(g.key === 'background' ? 'settings.presetsEditor.groupBg' : 'settings.presetsEditor.groupLine') });
      for (const slot of ALL_SLOTS.filter((x) => (g.slots as string[]).includes(x))) {
        const row = editor.createDiv({ cls: 'koodo-preset-row', attr: { 'data-slot': slot } });
        row.createSpan({ cls: 'koodo-preset-slot-name', text: t(slotLabelKey[slot] as any) });
        const colorInput = row.createEl('input', {
          cls: 'koodo-preset-color',
          attr: { type: 'color', 'aria-label': t(slotLabelKey[slot] as any) },
        }) as HTMLInputElement;
        colorInput.value = activeMap[slot].color;
        const labelInput = row.createEl('input', {
          cls: 'koodo-preset-label',
          attr: { type: 'text', placeholder: t('settings.presetsEditor.labelPlaceholder') },
        }) as HTMLInputElement;
        labelInput.value = activeMap[slot].label;
        const sw = row.createSpan({ cls: 'koodo-preset-swatch' });
        sw.setAttr('style', `--koodo-swatch:${activeMap[slot].color}`);
        colorInput.addEventListener('input', async () => {
          const hex = String(colorInput.value || '').toUpperCase();
          if (!/^#[0-9A-F]{6}$/.test(hex)) return;
          s.tagPresets[activePreset][slot].color = hex;
          sw.setAttr('style', `--koodo-swatch:${hex}`);
          await plugin.saveSettings();
        });
        labelInput.addEventListener('change', async () => {
          const label = String(labelInput.value || '').trim();
          if (label && !/^[A-Za-z0-9_/-]+$/.test(label)) {
            presetStatus.setText(t('settings.presetsEditor.invalidLabel'));
            presetStatus.addClass('mod-warning');
            labelInput.addClass('mod-warning');
            return;
          }
          labelInput.removeClass('mod-warning');
          s.tagPresets[activePreset][slot].label = label;
          await commitPresets('');
        });
      }
    }
    editor.appendChild(presetStatus);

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
