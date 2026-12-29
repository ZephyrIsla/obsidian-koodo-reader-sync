import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import bridgeSrc from 'virtual:python:koodo_bridge.py';
import engineSrc from 'virtual:python:koodo2ob.py';

export interface ScriptPaths {
  /** 释放目录（含 hash，便于升级后自动换新） */
  dir: string;
  bridge: string;
  engine: string;
  hash: string;
}

/** 两个 .py 的内容指纹：内容一变，hash 就变，旧目录会被清理。 */
export function pythonBundleHash(): string {
  return crypto
    .createHash('sha1')
    .update(bridgeSrc, 'utf8')
    .update('\n--koodo2ob--\n', 'utf8')
    .update(engineSrc, 'utf8')
    .digest('hex')
    .slice(0, 12);
}

/**
 * 把内嵌的 Python 内核释放到 <pluginDir>/scripts/<hash>/。
 * 已存在且内容一致就不重写（避免每次同步都动磁盘）。
 */
export function ensureScripts(pluginDir: string): ScriptPaths {
  const hash = pythonBundleHash();
  const dir = path.join(pluginDir, 'scripts', hash);
  const bridge = path.join(dir, 'koodo_bridge.py');
  const engine = path.join(dir, 'koodo2ob.py');
  if (!sameFile(bridge, bridgeSrc) || !sameFile(engine, engineSrc)) {
    fs.mkdirSync(dir, { recursive: true });
    writeAtomic(bridge, bridgeSrc);
    writeAtomic(engine, engineSrc);
  }
  cleanupOldVersions(path.join(pluginDir, 'scripts'), hash);
  return { dir, bridge, engine, hash };
}

function sameFile(p: string, expected: string): boolean {
  try {
    return fs.readFileSync(p, 'utf8') === expected;
  } catch (e) {
    return false;
  }
}

function writeAtomic(p: string, content: string): void {
  const tmp = p + '.tmp';
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, p);
}

/** 只清理 scripts/ 下长得像旧版本目录的 12 位 hex 文件夹，别的文件不碰。 */
function cleanupOldVersions(scriptsRoot: string, current: string): void {
  try {
    for (const name of fs.readdirSync(scriptsRoot)) {
      if (name === current || !/^[0-9a-f]{12}$/.test(name)) continue;
      try {
        fs.rmSync(path.join(scriptsRoot, name), { recursive: true, force: true });
      } catch (e) {
        // 清不掉不影响使用（可能被占用），忽略
      }
    }
  } catch (e) {
    // scripts 根目录不存在之类，忽略
  }
}
