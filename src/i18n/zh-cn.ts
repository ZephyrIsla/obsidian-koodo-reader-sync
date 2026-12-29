import type { MessageKey } from './en';

/** 简体中文文案。键必须与 en.ts 完全一致（缺一个编译不过）。 */
export const zhCn: Record<MessageKey, string> = {
  'cmd.testConnection': '测试 Koodo 连接',

  'test.ok': 'Calibre {version} · Koodo 正常：{books} 本书有标注 / {notes} 条标注',
  'test.running': '测试中…',
  'err.calibreNotFound': '没找到 Calibre。请安装 Calibre，或在设置里填写路径。',
  'err.koodoMissing': '还没设置 Koodo 数据目录，或该目录下没有 config/notes.db。',
  'err.timeout': '桥接脚本执行超时。',
  'err.bridge': '桥接脚本出错：{msg}',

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
    '用来读 PDF 书签、转 mobi/azw3，并用它自带的 Python 跑同步引擎。留空则自动检测。',
  'settings.calibre.placeholder': '留空自动检测（如 C:\\Program Files\\Calibre2\\calibre-debug.exe）',
  'settings.calibre.download': '下载 Calibre',
  'settings.calibre.downloadHint':
    'Calibre 是免费软件，安装包约 100–200 MB（以官网下载页为准）。装好后回来点「自动检测」；插件不会自己下载或安装任何东西。',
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
    '格式：预设名 → { "#FEF3CD": "Reasoning", ... }。标签名只用 ASCII；想要嵌套标签就写 c/yellow 这种带斜杠的形式。',
  'settings.presetsJson.invalid': 'JSON 格式不对，未保存。',
  'settings.presetsJson.reset': '恢复默认',

  'settings.sync.heading': '同步',
  'settings.autoSync.name': '自动同步',
  'settings.autoSync.desc':
    '定时轮询 Koodo，只同步有变动的书。（自动轮询在后面的里程碑接入，现在先保存设置。）',
  'settings.interval.name': '自动同步间隔',
  'settings.interval.min': '分钟',
  'settings.interval.hour': '小时',

  'settings.test.heading': '检查',
  'settings.test.button': '测试连接',
};
