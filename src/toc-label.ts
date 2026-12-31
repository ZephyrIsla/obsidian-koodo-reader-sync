/**
 * 目录节点显示名 = 生成笔记的文件名样式：
 *   - 开启「文件名加上编号」时：{num} {chapter}（num = 重排后的编号，chapter = 去掉重复序列名/中文序号后的 rest），
 *     并按生成文件名的规则清洗非法字符 / 截断；
 *   - 关闭时：原书标题原样显示（不加编号、不改写）。
 * 详情页目录树、笔记面板章节筛选树、卡片章节标题共用，保证三处显示一致。
 */
export interface TocLabelNode {
  num?: string;
  rest?: string;
  title?: string;
}

export function cleanFileLabel(v: string): string {
  return String(v || '')
    .replace(/[\\/:*?"<>|\r\n\t]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
    .replace(/[ .]+$/, '');
}

export function tocLabel(n: TocLabelNode, filenameNumbering: boolean): string {
  const title = String(n.title || '');
  const num = String(n.num || '').trim();
  if (!filenameNumbering) return cleanFileLabel(title) || title;
  const rest = String(n.rest || '').trim();
  const raw = num && rest ? `${num} ${rest}` : num || rest || title;
  return cleanFileLabel(raw) || raw;
}
