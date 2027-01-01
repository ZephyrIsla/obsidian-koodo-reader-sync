import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ensureScripts, ScriptPaths } from './python';
import {
  KoodoSyncSettings,
  koodoDirLooksValid,
  normalizeKoodoDir,
} from './settings-data';

export type BridgeErrorCode = 'calibre' | 'koodo' | 'timeout' | 'bridge';

export class BridgeError extends Error {
  code: BridgeErrorCode;
  data?: any;

  constructor(code: BridgeErrorCode, message?: string, data?: any) {
    super(message || code);
    this.name = 'BridgeError';
    this.code = code;
    this.data = data;
  }
}

export interface CalibreInfo {
  exe: string;
  version: string;
}

export interface ExecOutcome {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface BridgeEnv {
  /** 插件的绝对路径（vault/.obsidian/plugins/koodo-sync） */
  pluginDir: string;
  /** Obsidian 库根目录的绝对路径 */
  vaultPath: string;
}

const EXE_NAME = process.platform === 'win32' ? 'calibre-debug.exe' : 'calibre-debug';

// ---------------------------------------------------------------- exec

/** 统一用 execFile + 参数数组，不走 shell（Windows 路径带空格 / & 也不会被解释） */
export function execFileCapture(exe: string, args: string[], timeoutMs: number): Promise<ExecOutcome> {
  return new Promise((resolve) => {
    let done = false;
    const child = execFile(
      exe,
      args,
      { windowsHide: true, timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, encoding: 'utf8' },
      (err: any, stdout: string | Buffer, stderr: string | Buffer) => {
        if (done) return;
        done = true;
        const timedOut = !!(err && (err.killed === true || err.signal === 'SIGTERM'));
        let code = 0;
        if (err) {
          code = typeof err.code === 'number' ? err.code : 1;
        }
        resolve({
          code,
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
          timedOut,
        });
      }
    );
    child.on('error', () => {
      // execFile 的 error 事件也会进 callback；这里只兜底，避免未捕获异常
    });
  });
}

function dedupe(list: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    if (!item) continue;
    const key = process.platform === 'win32' ? item.toLowerCase() : item;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

// ---------------------------------------------------------------- calibre

/** 把用户填的路径（可能是 exe、安装目录、或 calibre.exe）统一成 calibre-debug 可执行文件 */
export function normalizeCalibreExe(input: string): string {
  const p = (input || '').trim().replace(/^["']+|["']+$/g, '');
  if (!p) return '';
  try {
    if (fs.statSync(p).isDirectory()) return path.join(p, EXE_NAME);
  } catch (e) {
    // 路径还不存在：按字符串猜
  }
  const base = path.basename(p).toLowerCase();
  if (base === EXE_NAME.toLowerCase()) return p;
  if (path.extname(p).toLowerCase() === '.exe') {
    // calibre.exe / ebook-convert.exe / calibredb.exe → 同目录下的 calibre-debug.exe
    return path.join(path.dirname(p), EXE_NAME);
  }
  if (!path.extname(p)) return path.join(p, EXE_NAME);
  return p;
}

export function calibreCandidates(explicitPath?: string): string[] {
  const out: string[] = [];
  if (explicitPath && explicitPath.trim()) out.push(normalizeCalibreExe(explicitPath));
  if (process.env.CALIBRE_DEBUG) out.push(normalizeCalibreExe(process.env.CALIBRE_DEBUG));

  const home = os.homedir();
  if (process.platform === 'win32') {
    out.push('C:\\Program Files\\Calibre2\\' + EXE_NAME);
    out.push('C:\\Program Files (x86)\\Calibre2\\' + EXE_NAME);
    const local = process.env.LOCALAPPDATA;
    if (local) {
      out.push(path.join(local, 'Programs', 'Calibre2', EXE_NAME));
      out.push(path.join(local, 'Programs', 'calibre', EXE_NAME));
    }
  } else if (process.platform === 'darwin') {
    out.push('/Applications/calibre.app/Contents/MacOS/calibre-debug');
    out.push(path.join(home, 'Applications', 'calibre.app', 'Contents', 'MacOS', 'calibre-debug'));
  } else {
    out.push('/usr/bin/calibre-debug');
    out.push('/usr/local/bin/calibre-debug');
    out.push('/opt/calibre/calibre-debug');
    out.push(path.join(home, '.local', 'bin', 'calibre-debug'));
  }

  // PATH 里找
  const pathEnv = process.env.PATH || (process.env as any).Path || '';
  for (const dir of String(pathEnv).split(path.delimiter)) {
    const d = dir.trim().replace(/^"|"$/g, '');
    if (d) out.push(path.join(d, EXE_NAME));
  }
  return dedupe(out);
}

async function verifyCalibre(exe: string): Promise<CalibreInfo | null> {
  try {
    if (!fs.existsSync(exe)) return null;
  } catch (e) {
    return null;
  }
  const r = await execFileCapture(exe, ['--version'], 10000);
  const text = (r.stdout + '\n' + r.stderr).trim();
  if (r.code !== 0 || !/calibre/i.test(text)) return null;
  const m = text.match(/calibre\s+([\w.\-]+)/i);
  return { exe, version: m ? m[1] : '?' };
}

/** 依次验证候选路径，返回第一个能跑的 calibre-debug；都不行返回 null */
export async function detectCalibre(explicitPath?: string): Promise<CalibreInfo | null> {
  for (const cand of calibreCandidates(explicitPath)) {
    const info = await verifyCalibre(cand);
    if (info) return info;
  }
  return null;
}

// ---------------------------------------------------------------- koodo dir

export function koodoDirCandidates(explicit?: string): string[] {
  const out: string[] = [];
  if (explicit) out.push(normalizeKoodoDir(explicit));
  const home = os.homedir();
  const appdata = process.env.APPDATA;
  if (appdata) {
    out.push(path.join(appdata, 'koodo-reader'));
    out.push(path.join(appdata, 'Koodo Reader'));
  }
  if (process.platform === 'darwin') {
    out.push(path.join(home, 'Library', 'Application Support', 'koodo-reader'));
    out.push(path.join(home, 'Library', 'Application Support', 'Koodo Reader'));
  } else if (process.platform !== 'win32') {
    const xdg = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
    out.push(path.join(xdg, 'koodo-reader'));
  }
  return dedupe(out);
}

/** 找一个真实存在 config/notes.db 的 Koodo 数据目录；找不到返回 '' */
export function detectKoodoDir(explicit?: string): string {
  for (const cand of koodoDirCandidates(explicit)) {
    if (koodoDirLooksValid(cand)) return normalizeKoodoDir(cand);
  }
  return '';
}

// ---------------------------------------------------------------- bridge

export interface KoodoBridgeOptions {
  timeoutMs?: number;
}

export class KoodoBridge {
  private calibre: CalibreInfo | null = null;
  private calibreCheckedFor = '';

  constructor(private env: BridgeEnv, private getSettings: () => KoodoSyncSettings) {}

  /** 设置页改了 Calibre 路径后调用，让下次重新探测 */
  forgetCalibre(): void {
    this.calibre = null;
    this.calibreCheckedFor = '';
  }

  async findCalibre(force = false): Promise<CalibreInfo | null> {
    const explicit = (this.getSettings().calibrePath || '').trim();
    if (!force && this.calibre && this.calibreCheckedFor === explicit) return this.calibre;
    this.calibre = await detectCalibre(explicit);
    this.calibreCheckedFor = explicit;
    return this.calibre;
  }

  /** 当前设置对应的 Koodo 数据目录（已归一化） */
  koodoDir(): string {
    return normalizeKoodoDir(this.getSettings().koodoDir);
  }

  scriptPaths(): ScriptPaths {
    return ensureScripts(this.env.pluginDir);
  }

  /** 把插件设置里管理的几项写成桥接脚本认得的 koodo2ob 配置（其余用引擎默认值） */
  writeRuntimeConfig(): string {
    const s = this.getSettings();
    const cfg = {
      vault: this.env.vaultPath,
      out_dir: s.outDir,
      depth: s.depth,
      create_empty_connector: s.createEmptyConnector,
      create_empty_leaf: s.createEmptyLeaf,
      block_ids: s.blockIds,
      note_blank_line: s.noteBlankLine,
      show_item_date: s.showItemDate,
      append_to_edited: s.appendToEdited,
      filename_numbering: s.filenameNumbering,
      trash_mode: s.trashMode,
      tag_preset: s.tagPreset,
      tag_presets: s.tagPresets,
      color_style: s.colorStyle,
      mark_style: s.markStyle,
    };
    const p = path.join(this.env.pluginDir, 'bridge-config.json');
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const tmp = p + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), 'utf8');
    fs.renameSync(tmp, p);
    return p;
  }

  /**
   * 调一次桥接脚本：
   *   calibre-debug -e scripts/<hash>/koodo_bridge.py -- <args...> --config <cfg> --koodo-dir <dir> --out <tmp>
   * 返回解析后的 JSON（res.ok 必须为 true，否则抛 BridgeError）。
   */
  async call<T = any>(args: string[], opts: KoodoBridgeOptions = {}): Promise<T> {
    const calibre = await this.findCalibre();
    if (!calibre) throw new BridgeError('calibre');

    const koodoDir = this.koodoDir();
    if (!koodoDirLooksValid(koodoDir)) throw new BridgeError('koodo');

    const scripts = this.scriptPaths();
    const cfgPath = this.writeRuntimeConfig();
    const outPath = path.join(
      os.tmpdir(),
      `koodo-sync-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`
    );
    const full = [
      '-e',
      scripts.bridge,
      '--',
      ...args,
      '--config',
      cfgPath,
      '--koodo-dir',
      koodoDir,
      '--out',
      outPath,
    ];
    const timeoutMs = opts.timeoutMs ?? 300000;
    try {
      const r = await execFileCapture(calibre.exe, full, timeoutMs);
      let data: any = null;
      try {
        data = JSON.parse(fs.readFileSync(outPath, 'utf8'));
      } catch (e) {
        data = null;
      }
      if (data && data.ok) return data as T;

      let msg = '';
      if (data && (data.error || data.state_error)) {
        msg = String(data.error || data.state_error);
      } else {
        const lines = r.stderr.trim().split(/\r?\n/).filter(Boolean);
        msg = lines.length ? lines[lines.length - 1] : `exit ${r.code}`;
      }
      if (r.timedOut) throw new BridgeError('timeout', msg, data);
      throw new BridgeError('bridge', msg, data);
    } finally {
      try {
        fs.unlinkSync(outPath);
      } catch (e) {
        // ignore
      }
    }
  }

  /** 轻量测试：--version 走通 bridge 本身（不读 Koodo 数据） */
  async version(timeoutMs = 20000): Promise<any> {
    const calibre = await this.findCalibre();
    if (!calibre) throw new BridgeError('calibre');
    const scripts = this.scriptPaths();
    const outPath = path.join(
      os.tmpdir(),
      `koodo-sync-ver-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`
    );
    try {
      const r = await execFileCapture(
        calibre.exe,
        ['-e', scripts.bridge, '--', '--version', '--out', outPath],
        timeoutMs
      );
      let data: any = null;
      try {
        data = JSON.parse(fs.readFileSync(outPath, 'utf8'));
      } catch (e) {
        data = null;
      }
      if (data && data.ok) return data;
      const lines = r.stderr.trim().split(/\r?\n/).filter(Boolean);
      const msg = (data && data.error) || (lines.length ? lines[lines.length - 1] : `exit ${r.code}`);
      throw new BridgeError(r.timedOut ? 'timeout' : 'bridge', String(msg), data);
    } finally {
      try {
        fs.unlinkSync(outPath);
      } catch (e) {
        // ignore
      }
    }
  }
}
