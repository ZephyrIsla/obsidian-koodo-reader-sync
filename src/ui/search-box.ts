export interface SearchBoxOptions {
  /** 额外加在 input 上的 class（保留 koodo-search） */
  inputClass?: string;
  placeholder: string;
  ariaLabel?: string;
  /** 清除按钮的 title / aria-label */
  clearTitle: string;
  value?: string;
  onInput: (value: string) => void;
}

export interface SearchBoxHandle {
  wrap: HTMLElement;
  input: HTMLInputElement;
  clearBtn: HTMLButtonElement;
  setValue: (value: string) => void;
}

/** 插件面板统一搜索框：输入框 + 一键清除的 × 按钮（有内容时才显示） */
export function createSearchBox(parent: HTMLElement, opts: SearchBoxOptions): SearchBoxHandle {
  const wrap = parent.createDiv({ cls: 'koodo-search-wrap' });
  const input = wrap.createEl('input', {
    cls: 'koodo-search' + (opts.inputClass ? ' ' + opts.inputClass : ''),
    attr: {
      type: 'search',
      placeholder: opts.placeholder,
      'aria-label': opts.ariaLabel || opts.placeholder,
    },
  }) as HTMLInputElement;
  const clearBtn = wrap.createEl('button', {
    cls: 'koodo-search-clear',
    text: '×',
    attr: { type: 'button', title: opts.clearTitle, 'aria-label': opts.clearTitle },
  }) as HTMLButtonElement;
  const sync = (): void => {
    clearBtn.toggleClass('is-hidden', !input.value);
  };
  const fire = (): void => {
    sync();
    opts.onInput(input.value);
  };
  input.value = opts.value || '';
  sync();
  input.addEventListener('input', fire);
  clearBtn.addEventListener('click', (ev: any) => {
    if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
    if (!input.value) return;
    input.value = '';
    fire();
    if (typeof input.focus === 'function') input.focus();
  });
  return {
    wrap,
    input,
    clearBtn,
    setValue: (v: string) => {
      input.value = v || '';
      sync();
    },
  };
}
