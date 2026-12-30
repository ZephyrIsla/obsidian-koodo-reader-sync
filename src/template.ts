import * as fs from 'fs';
import * as path from 'path';
import templateSrc from 'virtual:template:template.md';

/** 用户库根目录下的插件文件夹（不放子目录，直接 template.md） */
export const TEMPLATE_DIR_NAME = 'Koodo Reader Sync';
export const TEMPLATE_FILE_NAME = 'template.md';

export function templateFilePath(vaultPath: string): string {
  return path.join(vaultPath, TEMPLATE_DIR_NAME, TEMPLATE_FILE_NAME);
}

/**
 * 模板随 main.js 自动释放到 <vault>/Koodo Reader Sync/template.md。
 * 已存在就绝不覆盖（用户可能已经加了属性/占位符）。
 */
export function ensureTemplate(vaultPath: string): string {
  const p = templateFilePath(vaultPath);
  if (!vaultPath) return p;
  try {
    if (!fs.existsSync(p)) {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      const tmp = p + '.tmp';
      fs.writeFileSync(tmp, templateSrc, 'utf8');
      fs.renameSync(tmp, p);
    }
  } catch (e) {
    console.error('[koodo-sync] release template failed:', e);
  }
  return p;
}
