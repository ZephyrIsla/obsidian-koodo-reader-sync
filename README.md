# Koodo Reader Sync（Obsidian 插件）

把 Koodo Reader 的高亮与批注同步进 Obsidian 库，按书籍目录层级拆成章节笔记；内置 Koodo 风格的书架标签页（浏览、筛选、单本/批量导入）。
桌面端插件（`isDesktopOnly: true`），中 / 英双语，外部依赖只有 [Calibre](https://calibre-ebook.com/)（不打包、只调用）。

当前进度：
- ✅ M0 工程化：TypeScript + esbuild 源码构建、i18n、Calibre/Koodo 自动探测、设置页、Python 内核内嵌分发
- ✅ M1 最小可用：命令面板手动同步（全部书籍 / 当前书籍）、增量与手改保护、结果通知
- ✅ M2 书架：主工作区独立标签页，封面 / 卡片 / 列表三视图，导航（全部图书 / 我的喜爱 / 我的笔记 / 我的高亮 / 我的书架）、搜索 / 状态筛选 / 排序、单本导入 + 多选 / 全选批量导入、封面 Blob URL（不复制进库）、在 Koodo 中打开、打开 Detail / 索引页、状态栏同步时间
- ⏳ M3 按书颗粒度与高亮面板、M4 自动同步、M5 细节、M6 发布、M7 与 Book Meta 联动

## 使用（开发版）

1. `npm install --registry=https://registry.npmmirror.com`，然后 `npm run build`，得到根目录 `main.js`。
2. 把 `main.js`、`manifest.json`、`styles.css` 复制到 `<你的库>/.obsidian/plugins/koodo-sync/`，在 Obsidian 的第三方插件里启用。
3. 打开插件设置：
   - **Koodo 数据目录**：包含 `config/`、`book/`、`cover/` 的那一层（填成 `config` 子目录会自动纠正）。
   - **Calibre**：留空自动探测；也可填 `calibre.exe` / 安装目录 / `calibre-debug.exe`。未安装时设置页有「下载 Calibre」按钮（按界面语言打开中文 / 英文官网下载页，不会自动安装任何东西）。
   - 其余：输出文件夹、默认拆到第几级、默认标签预设、标签预设 JSON、无内容章节是否建文件。
4. 命令面板执行 **同步所有书籍** 或 **同步当前书籍**（当前笔记需位于输出文件夹内）。完成后右上角通知：新建 / 更新 / 未变 / 手改跳过 / 锁定 / 错误。
5. 点左侧功能区书本图标，或命令面板 **打开书架**：在主工作区开一个书架标签页（不是右侧边栏；已打开则切过去）。
   - 左侧导航：**全部图书**（只收有高亮 / 笔记的书，不是 Koodo 全库）/ **我的喜爱** / **我的笔记**（有批注的书）/ **我的高亮** / **我的书架**（只列含有标注书的 Koodo 书架；悬停看「该 Koodo 书架共 N 本，已显示 M 本」）。
   - 顶部：搜索书名 / 作者、状态筛选（全部 / 未导入 / 已同步 / 有新内容 / 已手改）、排序（阅读进度 / 书名）、视图切换（封面 / 卡片 / 列表）、**全选**、刷新、上次同步时间。
   - 每本书：封面（读 Koodo `cover/` 转 Blob URL，不复制不占库空间；缺封面用书名首字占位）、书名、作者、格式、进度（`New`/未读 或 `12.34%`）、条数、状态标签、「导入」按钮；`…` 菜单：导入高亮 / 在 Koodo Reader 中打开 / 打开 Detail 页（从已生成笔记的 `up` 解析，找不到提示尚无 Detail 页）。
   - 复选框多选后出现批量条：**导入所选** / **清空选择**；顶部 **全选** 只选当前筛选结果。
   - 设置里填了「总索引页」时，顶部会出现 **打开索引页** 按钮。

> 层级（`up` 属性）在 Obsidian 里由 Breadcrumbs 插件呈现；按章节拆出的笔记，其顶层 `up` 指向 `{up_dir}/<书名>` 索引页（默认 `Learning/B.Books Details/<书名>`）。

## 同步行为

- 每本书输出到 `<outDir>/<安全书名>/`，文件名默认 `{num} {chapter}.md`，一条标注一个段落。
- frontmatter 默认：`up`（父笔记）、`jump`（Koodo `open-note?noteKey=…` 跳回本章）、`highlights`（条数）、`date`（该章最新阅读日）。
- 颜色 → 标签由预设决定，默认两套：`semantic`（Reasoning / Concept / Example / Claim）与 `color`（`c/yellow` 等嵌套标签）；同时自动重写库里的 CSS 片段 `.obsidian/snippets/koodo-高亮.css`（`AUTO-TAGS` 块）。
- 增量：`state.json` 记录每本书的标注指纹与每个生成文件的内容 hash；内容没变不写盘；文件被手改则跳过并标记；frontmatter 写 `koodo_locked: true` 永不覆盖；颗粒度改变后废弃的机器生成文件移到 `<vault>/.trash/koodo-sync/`。
- 只读读取 Koodo 的 `notes.db`（兼容 WAL）/ `books.db` / `config.json`，Koodo 开着也可以同步；不会改动书籍原文件。

## 目录结构

```
obsidian-plugin/
├─ manifest.json / versions.json / LICENSE
├─ styles.css                     设置页 + 书架样式（只用主题变量）
├─ package.json / tsconfig.json / esbuild.config.mjs
├─ main.js                        构建产物（npm run build；不提交）
├─ scripts/sync-python.mjs        开发时把上级目录的 .py 同步进 python/（克隆仓库时自动跳过）
├─ python/
│  ├─ koodo_bridge.py             插件与引擎之间的 JSON 接口层（只读 Koodo + 调 poppler/ebook-convert）
│  └─ koodo2ob.py                 目录树 / 标注落位 / Markdown 与 CSS 生成引擎
└─ src/
   ├─ main.ts                     插件生命周期：设置、注册命令
   ├─ settings-data.ts            设置类型、默认值、校验、安全文件名 / Koodo 目录归一化
   ├─ settings-tab.ts             设置页
   ├─ bridge.ts                   Calibre 探测、Koodo 数据目录探测、execFile 调桥接脚本
   ├─ sync.ts                     job.json 组装、结果汇总
   ├─ python.ts                   内嵌 Python 内核算 hash 释放到 scripts/<hash>/
   ├─ shelf/data.ts               书架数据层（纯函数）：导航计数、筛选/搜索/排序、状态判定、进度格式、up 解析
   ├─ shelf/covers.ts             Koodo 封面 → Blob URL 内存缓存（关闭视图即 revoke）
   ├─ views/shelf-view.ts         书架 ItemView（标签页）：侧栏 + 工具栏 + 三视图 + 批量条 + 菜单
   ├─ i18n/                       en.ts（键源头）/ zh-cn.ts（缺键编译失败）/ index.ts
   └─ types.d.ts                  virtual:python:* 声明
```

## 构建

```bash
npm install --registry=https://registry.npmmirror.com
npm run build      # sync-python → tsc 类型检查 → esbuild 生产打包 → main.js
npm run dev        # 监听 src/ 与 python/ 改动自动重打（inline sourcemap）
npm run typecheck
```

说明：
- 路径含 `&` 时 cmd 的 `.bin` shim 会截断，所以脚本直接调用 `node ./node_modules/typescript/bin/tsc`。
- Obsidian 社区市场只分发 `main.js` / `manifest.json` / `styles.css`，带不了 `.py`；因此构建时 esbuild 把 `python/*.py` 以字符串打进 `main.js`，首次调用按内容 hash 释放到 `<插件目录>/scripts/<hash>/`，再用 `calibre-debug.exe -e` 运行。旧 hash 目录会自动清理。
- 调用只用 `child_process.execFile` 的参数数组，不经过 shell。

## 运行时调用链

1. `calibre-debug -e scripts/<hash>/koodo_bridge.py -- --catalog|--toc|--notes|--job|--locate ... --config bridge-config.json --koodo-dir <dir> --out <临时 json>`
2. `--catalog [--state state.json]`：有标注的书列表（真实数据 43 本 / 7487 条，约 0.8 秒）；带 `--state` 时顺带比对每个生成文件的内容 hash，返回 `editedFiles` / `missingFiles` / `lockedFiles`（书架「已手改」依据）。`progress` 为 0–100 的两位小数；`shelfOrder` 是 Koodo 书架原始顺序与总数。
3. `--job <job.json>`：按 `outDir` 计算每本书输出目录，默认颗粒度写入；返回逐文件结果与总计。
4. 插件把 Notice 摘要展示给用户，错误写入控制台。

## 设置项（data.json）

| 键 | 说明 |
|---|---|
| `language` | `auto`（跟随 Obsidian 界面语言）/ `zh-cn` / `en` |
| `calibrePath` | 空 = 自动探测 |
| `koodoDir` | Koodo 数据目录 |
| `outDir` | 库内相对输出目录，默认 `Learning/A.Books Contect&Notes` |
| `depth` | 默认拆到第几级标题（1–6） |
| `createEmpty` | 无高亮 / 批注的章节是否也生成只有 frontmatter 的文件（默认 `false`） |
| `tagPreset` / `tagPresets` | 默认预设名 + 预映射表（`#RRGGBB` → 标签，ASCII） |
| `autoSync` / `syncIntervalValue` / `syncIntervalUnit` | 自动同步开关与间隔（M4 接入轮询，目前先保存） |
| `shelfView` | 书架上次使用的视图：`cover` / `card` / `list` |
| `lastSyncAt` | 最近一次同步完成的 ISO 时间（状态栏与书架顶部显示；旧状态没有时回退读 `state.json` 的 `importedAt`） |
| `indexPage` | 可选：库内「总索引页」路径；填了书架顶部才有「打开索引页」按钮（默认空） |

## 已知限制

- 仅桌面端（需要 Calibre / Node 文件系统）。
- PDF 只有带内嵌书签且能提取到文字的才有层级；纯扫描件 / 漫画按 Koodo 章节兜底。
- 「同步当前书籍」以当前笔记所在的书名文件夹匹配，不依赖 frontmatter。
- 按章节拆分后若同一本书前后想要不同颗粒度，后续在 M3 支持按书配置；自动同步建议这类用户关闭。
- 书架只展示有高亮 / 笔记的书（Koodo 全库里 0 标注的书不进书架）；「我的书架」只列至少有 1 本带标注书的 Koodo 书架。
- 书架上点卡片本体 = 打开该书的 Detail 页（来自 `up`）；尚无 Detail 页时只提示，不会自动建空页。
- 「已手改」只统计 state hash 与磁盘内容不一致的生成文件；`koodo_locked: true` 的文件单独算「锁定」。
- 书架按钮会按当前全局默认颗粒度（设置里的「默认拆到第几级」）同步；按书单独设颗粒度在 M3。

## License

MIT
