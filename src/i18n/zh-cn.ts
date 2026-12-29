import type { MessageKey } from './en';

/** 简体中文文案。键必须与 en.ts 完全一致（缺一个编译不过）。 */
export const zhCn: Record<MessageKey, string> = {
  'cmd.testConnection': '测试连接',
  'cmd.syncAll': '同步所有书籍',
  'cmd.syncCurrent': '同步当前书籍',

  'test.ok': 'Calibre {version} · Koodo 正常：{books} 本书有标注 / {notes} 条标注',
  'test.running': '测试中…',
  'err.calibreNotFound': '没找到 Calibre。请安装 Calibre，或在设置里填写路径。',
  'err.koodoMissing': '还没设置 Koodo 数据目录，或该目录下没有 config/notes.db。',
  'err.timeout': '桥接脚本执行超时。',
  'err.bridge': '桥接脚本出错：{msg}',

  'sync.running': '正在同步 Koodo 笔记…',
  'sync.busy': '已有同步任务正在进行。',
  'sync.noBooks': 'Koodo 里没有找到带高亮或笔记的书。',
  'sync.noneCurrent': '当前笔记不在 Koodo 同步的输出文件夹里。',
  'sync.bookNotFound': '无法把当前文件夹和 Koodo 里的书对上。',
  'sync.result':
    '同步完成：新建 {created}，更新 {updated}，未变 {unchanged}，手改跳过 {edited}，锁定 {locked}，错误 {errors}',
  'sync.bookResult': '《{name}》{summary}',
  'sync.cleanup': '旧文件移入回收站 {n} 个',
  'sync.moreErrors': '（另有 {n} 条，详见控制台）',

  'settings.language.heading': '语言',
  'settings.language.name': '界面语言',
  'settings.language.desc':
    '自动：跟随 Obsidian 的界面语言。命令面板里的命令名会在重载插件后刷新。',
  'settings.language.auto': '自动（跟随 Obsidian）',
  'settings.language.zh': '简体中文',
  'settings.language.en': 'English',

  'settings.tools.heading': '外部工具',
  'settings.calibre.name': 'Calibre',
  'settings.calibre.desc':
    '用来读 PDF 书签、需要时把 mobi/azw3 临时以 epub 形式打开（只生成临时副本，不会改动原书文件），并用它自带的 Python 跑同步引擎。留空则自动检测。',
  'settings.calibre.placeholder': '留空自动检测（如 C:\\Program Files\\Calibre2\\calibre-debug.exe）',
  'settings.calibre.download': '下载 Calibre',
  'settings.calibre.downloadHint':
    'Calibre 是免费软件，安装包约 200–300 MB（以官网下载页为准）。装好后回来点「自动检测」；插件不会自己下载或安装任何东西。',
  'settings.calibre.detected': '已找到：{path}（calibre {version}）',
  'settings.calibre.notFound': '没找到。请安装 Calibre，或在上方填写路径。',
  'settings.calibre.checking': '检测中…',
  'settings.detect': '自动检测',

  'settings.koodo.heading': 'Koodo Reader',
  'settings.koodo.dir.name': 'Koodo 数据目录',
  'settings.koodo.dir.desc':
    '里面包含 config/、book/、cover/ 的那一层（不是 config 这一层）。只读打开，Koodo 开着也能读。',
  'settings.koodo.dir.placeholder': '例如 F:\\MINE\\Koodo Reader',
  'settings.koodo.found': '数据正常：{path}',
  'settings.koodo.notFound': '这个目录下没找到 config/notes.db。',

  'settings.output.heading': '输出',
  'settings.output.dir.name': '笔记输出文件夹（库内相对路径）',
  'settings.output.dir.desc':
    '相对 Obsidian 库根目录；每本书会在此下建一个同名子文件夹。不确定就留默认。',
  'settings.depth.name': '默认拆到第几级',
  'settings.depth.desc':
    '1 = 顶层章节各一文件；2 = 小节也单独成文件。之后可以按书单独设置。',
  'settings.preset.name': '默认标签预设',
  'settings.preset.desc': '书没有单独指定时，用它决定高亮颜色对应哪些标签。',
  'settings.presetsJson.name': '标签预设（进阶，JSON）',
  'settings.presetsJson.desc':
    '格式：预设名 → { "#FEF3CD": "Reasoning", ... }。标签名只用 ASCII（英文字母、数字和常见符号，别用中文）；想要嵌套标签就写 c/yellow 这种带斜杠的形式。',
  'settings.presetsJson.invalid': 'JSON 格式不对，未保存。',
  'settings.presetsJson.reset': '恢复默认',

  'settings.sync.heading': '同步',
  'settings.createEmpty.name': '无内容的章节也建文件',
  'settings.createEmpty.desc':
    '默认关闭：没有任何高亮或批注的章节不生成文件。打开后会为这些章节生成只有 frontmatter 的空笔记。',
  'settings.autoSync.name': '自动同步',
  'settings.autoSync.desc':
    '定时轮询 Koodo，只同步有变动的书。（自动轮询在后面的里程碑接入，现在先保存设置。）',
  'settings.interval.name': '自动同步间隔',
  'settings.interval.min': '分钟',
  'settings.interval.hour': '小时',

  'settings.test.heading': '检查',
  'settings.test.button': '测试连接',
};
