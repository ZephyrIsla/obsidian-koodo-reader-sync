import * as fs from 'fs';

export interface CoverEntry {
  url: string;
  /** 封面文件缺失 / 读取失败时为 true（url 为空，界面显示占位卡） */
  missing: boolean;
}

const MIME: Record<string, string> = {
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

/**
 * Koodo 封面内存缓存：读 Koodo cover/ 下的文件 → Blob URL，不往库里复制任何东西。
 * 书架只收带高亮 / 笔记的书（几十本），直接按需读取即可。
 * 关闭书架视图时 revoke 掉全部 URL。
 */
export class CoverCache {
  private map = new Map<string, CoverEntry>();

  get(key: string, coverPath: string): CoverEntry {
    if (!key) return { url: '', missing: true };
    const cached = this.map.get(key);
    if (cached) return cached;
    const entry = this.load(coverPath);
    this.map.set(key, entry);
    return entry;
  }

  private load(coverPath: string): CoverEntry {
    if (!coverPath) return { url: '', missing: true };
    try {
      const buf = fs.readFileSync(coverPath);
      if (!buf.length) return { url: '', missing: true };
      const ext = (coverPath.match(/\.[a-z0-9]+$/i) || [''])[0].toLowerCase();
      const blob = new Blob([buf], { type: MIME[ext] || 'image/jpeg' });
      const url = URL.createObjectURL(blob);
      return { url, missing: !url };
    } catch (e) {
      return { url: '', missing: true };
    }
  }

  /** 清空缓存并释放 Blob URL */
  dispose(): void {
    for (const entry of this.map.values()) {
      if (entry.url) {
        try {
          URL.revokeObjectURL(entry.url);
        } catch (e) {
          // ignore
        }
      }
    }
    this.map.clear();
  }

  get size(): number {
    return this.map.size;
  }
}
