# Koodo Reader Sync（Obsidian 插件）

把 Koodo Reader 的高亮与批注同步进 Obsidian 库，按书籍目录层级拆成章节笔记；内置 Koodo 风格的书架标签页（浏览、筛选、单本/批量导入）。
桌面端插件（`isDesktopOnly: true`），中 / 英双语，外部依赖只有 [Calibre](https://calibre-ebook.com/)（不打包、只调用）。

当前进度：
- ✅ M0 工程化：TypeScript + esbuild 源码构建、i18n、Calibre/Koodo 自动探测、设置页（顶部带搜索框，可按名称 / 说明 / 按钮文字过滤设置项，带 × 清空）、Python 内核内嵌分发
- ✅ M1 最小可用：命令面板手动同步（全部书籍 / 当前书籍）、增量与手改保护、结果通知
- ✅ M2 书架：主工作区独立标签页，封面 / 卡片 / 列表三视图，导航（全部图书 / 我的笔记 / 我的高亮 / 我的书架）、搜索 / 状态筛选 / 排序（字段 + 升序/降序）、单本导入 + 多选 / 全选批量导入、封面 Blob URL（不复制进库）、在 Koodo 中打开、打开 Detail / 索引页、状态栏同步时间
- ✅ M3：Koodo 风格我的高亮 / 我的笔记页；单书详情页（可折叠目录树 + 每节高亮/批注数 + 颗粒度三态 + 手动勾选 + 导入前预览确认）；按书保存颗粒度计划；每条标注写入确定性块 ID（`^k-<noteKey>`，默认生成、编辑视图隐藏），卡片五按钮（复制块链接 / 复制块引用 / 跳转到笔记对应段落 / 在 Koodo 中打开 / 复制文本）
- ✅ M4 自动同步（轮询 `notes.db` 含 WAL 的 mtime，间隔可设，只增量同步已导入且 dirty 的书；首次仍需手动）、单任务队列 + 锁、失败重试 3 次 + `sync.log`、状态栏 同步中 / 已同步时间 / 失败；SQLite 全程只读（`mode=ro` + `PRAGMA query_only` + `busy_timeout`）
- ⏳ M5 其余细节、M6 发布、M7 与 Book Meta 联动

## 使用（开发版）

1. `npm install --registry=https://registry.npmmirror.com`，然后 `npm run build`，得到根目录 `main.js`。
2. 把 `main.js`、`manifest.json`、`styles.css` 复制到 `<你的库>/.obsidian/plugins/koodo-sync/`，在 Obsidian 的第三方插件里启用。
3. 打开插件设置：
   - **Koodo 数据目录**：包含 `config/`、`book/`、`cover/` 的那一层（填成 `config` 子目录会自动纠正）。
   - **Calibre**：留空自动探测；也可填 `calibre.exe` / 安装目录 / `calibre-debug.exe`。未安装时设置页有「下载 Calibre」按钮（按界面语言打开中文 / 英文官网下载页，不会自动安装任何东西）。
   - 其余：输出文件夹、默认拆到第几级、默认标签预设、标签预设 JSON、无内容章节是否建文件。
4. 命令面板执行 **同步所有书籍** 或 **同步当前书籍**（当前笔记需位于输出文件夹内）。完成后右上角通知：新建 / 更新 / 未变 / 手改跳过 / 锁定 / 错误。
5. 点左侧功能区书本图标，或命令面板 **打开书架**：在主工作区开一个书架标签页（不是右侧边栏；已打开则切过去）。
   - 左侧导航：**全部图书**（只收有高亮 / 笔记的书，不是 Koodo 全库；徽章是书的数量）/ **我的笔记**（徽章是该书的批注条数总数）/ **我的高亮**（徽章是高亮条数总数）/ **我的书架**（只列含有标注书的 Koodo 书架；悬停看「该 Koodo 书架共 N 本，已显示 M 本」）。书架不做收藏功能，所以没有「我的喜爱」。
   - 顶部：搜索书名 / 作者、状态筛选（全部 / 未导入 / 已同步 / 有新内容 / 已手改）、排序字段（最近阅读 / 阅读进度 / 书名）+ 顺序（降序 / 升序，全局持久化）、视图切换（封面 / 卡片 / 列表）、**全选**、刷新、上次同步时间。「最近阅读」来自 Koodo 的 `recentBooks`（最近读的在前）。
   - 每本书：封面（读 Koodo `cover/` 转 Blob URL，不复制不占库空间；缺封面用书名首字占位）、书名、作者、格式、进度（`New`/未读 或 `12.34%`）、条数、状态标签、「导入」按钮；`…` 菜单：导入标注 / 在 Koodo Reader 中打开 / 打开 Detail 页（从已生成笔记的 `up` 解析，找不到提示尚无 Detail 页）。
   - 复选框多选后出现批量条：**导入所选** / **清空选择**；顶部 **全选** 只选当前筛选结果。
   - 设置里填了「总索引页」时，顶部会出现 **打开索引页** 按钮。
   - 点一本书记录（封面 / 卡片 / 列表行）进入 **插件内单书详情页**（外部 Detail 笔记仍在 `…` 菜单「打开 Detail 页」）：
     - 目录树可折叠，每个节点显示该节（含子树）的 **高亮数 · 批注数**；
     - 颗粒度三态：**跟随默认**（用设置里的默认层级）/ **拆到 N 级**（1–6）/ **手动勾选**（勾选树节点，父节点自动补上且只保留第一个子节点之前的内容，自动补的父节点复选框显示 indeterminate）；改动立即写入 `state.json` 这本书的 `plan`，下次同步 / 卡片导入沿用；
     - 颗粒度标题右侧有 **强制覆盖已手改内容** 按钮（按书保存 `state.books[key].forceOverwrite`）：关闭时手动改过的文件默认跳过并标「手改跳过」；打开后下次预览与同步会直接覆盖这些文件（不再需要手写 `koodo_locked` 属性来保护/放行）；
     - **预览导入**：dry-run 列出将新建 / 更新 / 手改跳过 / 锁定 / 已有 / 移到回收站 / 保留的旧文件，确认后才真正写入。
6. 点书架左侧 **我的高亮** / **我的笔记**：主区域换成 Koodo 风格的卡片列表页：
   - 顶部搜索（高亮正文 / 批注 / 书名 / 章节 / 标签；所有搜索框右侧都有 × 一键清空）、**时间倒序 / 时间正序**切换、刷新。
   - **按章节筛选 / 查看**：点击左侧某本书 → 在图书筛选栏右边展开 **章节筛选列表**（顶部「全部章节」吸顶常驻，下面按合并后的目录树缩进显示章节名 = 生成笔记文件名样式，条数按当前搜索 + 标签筛选实时统计，只列有匹配的分支）；样式是 Obsidian 文件树风格：细箭头 + 层级竖线、**无复选框**，点整行即选中（再次点击取消）；点父节会把它和所有子节一起选中并全部高亮，子节可单独点，支持任意多选；选「全部章节」清空章节筛选。点卡片等其它地方**不会**收起章节列表（方便连续切换章节查看），点击当前书或工具栏 **按章节筛选** 按钮可收起 / 展开。
   - 选中单本书时卡片按章节目录顺序**分组显示**（每组标题是同样的文件树风格箭头 + 章名 + 条数，组内容器带左侧竖线；可折叠；组内仍按当前时间排序、两列错落 + 分页懒加载）；浏览卡片时如果当前章节有父节，父节名会**吸顶常驻**在卡片区顶部，滚到下一个父节时换成新的父节 / 消失；卡片引文用合并目录里的精确章节名；选择「全部」时仍是按时间平铺。
   - 详情页目录树同样是文件树风格（细箭头 + 层级竖线；「手动勾选」模式仍保留复选框）。
   - 标签栏最右边是 **清除标签筛选**（有标签筛选时才出现）：只清语义标签 / Koodo 标签，不动书籍筛选、章节筛选和搜索框（旧版「清除筛选」会连书籍筛选一起清掉的 bug 已修）；章节筛选用章节栏顶部「全部章节」清空。
   - 图书筛选栏的「全部高亮 / 全部笔记」与章节筛选栏的「全部章节」都吸顶常驻；书架最左侧导航栏收窄到 168px，给图书 + 章节两栏腾空间。
   - 标签筛选固定两行，标签名完全跟随设置、不写死：**语义标签**（上，按 Koodo 背景高亮红 / 黄 / 绿 / 蓝顺序展示，标签名取当前标签预设，前面带对应颜色圆点）和 **Koodo标签**（下，取 Koodo 的 `noteTags` 与条目上出现过的标签）；每行 label 后都有 `|` 分隔线，右侧有信息图标可悬停查看筛选规则。
   - 标签交互仿 Obsidian 标签面板：**点一次包含，再点排除，第三次清除**；同一组内多个“包含”满足任一即可（OR），任何一个“排除”命中都会过滤掉（排除优先）；语义标签组与 Koodo 标签组同时生效（AND）。
   - 进入页面时左侧自动弹出 **图书筛选面板**（宽 200px）：顶部吸顶的「全部高亮」/「全部笔记」，下面竖排当前视图里有条目的书名与条数，顺序跟随书架全局排序（字段 + 升序/降序）；可用工具栏 **按图书筛选** 按钮收起 / 展开。
   - 卡片默认按时间倒序（与 Koodo 一致），显示时间、高亮正文 / 批注、来源《书名》章节、语义标签与 Koodo 标签徽章；有语义标签时卡片按设置里的颜色渲染左侧色条与轻微底色（跟随配置，不写死）；两列错落排列（瀑布流，短卡片不会留下大空位，长短有区分度）；每页 24 条，滚动到底或点「加载更多」继续加载。
   - 卡片右下角五个按钮，顺序固定：**复制块链接**（`[[章节笔记#^k-key|别名]]`，别名按设置 `linkAliasMode`；默认 `书名-文件名-最近的父标题`，没有父标题则 `书名-文件名`）/ **复制块引用**（`![[章节笔记#^k-key|别名]]`，嵌入引用；同样按 `linkAliasMode` 加别名——Obsidian 里加别名不会让块引用变成纯文字，之后把 `![[…]]` 改成 `[[…]]` 别名也已在）/ **跳转到笔记（对应内容）**（在新标签打开生成的章节笔记并定位到该条标注所在段落）/ **在 Koodo Reader 中打开**（external-link 图标；`open-note?noteKey=`，会改 Koodo 阅读进度）/ **复制文本**（纯文本：高亮就是原文；笔记按正文同一套规则组装——引文原文 + `para_gap` 个空行 + `note_prefix` + 批注，跟随正文不写死）。还没导入过的书：前两个复制与跳转只提示未导入，复制文本仍可用；已导入但文件是旧版（无块 ID）时跳转会打开文件并提示重新同步。

> 层级（`up` 属性）在 Obsidian 里由 Breadcrumbs 插件呈现；按章节拆出的笔记，其顶层 `up` 指向 `{up_dir}/<书名>` 索引页（默认 `Learning/B.Books Details/<书名>`）。

## 同步行为

- 每本书输出到 `<outDir>/<安全书名>/`，文件名默认 `{num} {chapter}.md`，一条标注一个段落。
- 笔记模板（默认路径 `<vault>/Koodo Reader Sync/template.md`）：可选 `---` YAML frontmatter + 正文；正文里的 `{content}` 会替换成生成的高亮/批注块（不写 `{content}` 则追加在末尾）。默认：
  ```markdown
  ---
  up:
    - "[[{parent}]]"
  jump: "{jumplink}"
  highlights: {count}
  date: {date}
  same: [{same}]
  next: [{next}]
  ---
  {content}
  ```
  可用占位符：`{parent}` 父笔记（章=书名）、`{book}` / `{bookKey}` / `{chapter}` / `{title}` / `{num}` / `{level}` / `{index}` / `{count}` 条数 / `{tags}` / `{file}`、`{jumplink}`（Koodo `open-note?noteKey=…`，取该文件范围第一条高亮/标注的 key）、`{noteKey}` / `{highlight_key}` / `{highlightKey}`（同一个 key，取阅读顺序第一条有文本的高亮）、`{date}`（最新阅读日，默认）、`{date_latest}`（同 `{date}`）、`{date_earliest}`（最早阅读日）、`{today}` 生成当天、`{booklink}` 原书链接。`{jumplink}` / `{highlight_key}` 为空时含该占位符的 frontmatter 行会整行省略；frontmatter 里可以随意加属性和占位符。`{same}` / `{next}` 是给 Breadcrumbs 用的递进链路占位符（只填 `up` / `same` / `next`，`prev` / `down` 由 Breadcrumbs 自己反推）：`same` = 同一树父节点下的其它同级文件（如 `1 xxx` 与 `2 xxx`、`1.1 xxx` 与 `1.3 xxx`），`next` = 先放「下一级的第一个文件」（如 `1.1 xxx`）再放「同层级的下一文件」（如 `2 xxx`）；展开成 `"[[a]]", "[[b]]"` 填进 `same: [{same}]` 的方括号里，没有邻居时整行省略（不会留 `same: []`）。
- 章节目录 = **书自带的目录（骨架，与 Koodo 看到的一致）+ 正文 h1~h4 标题（补成最细的小节）**。来源优先级：EPUB3 `nav`（`epub:type="toc"`）→ EPUB2 `ncx` → 两者都没有才扫正文 `h1~h6` 兜底；`nav` 只有 1 条（只写了书名/封面的坏 nav）或明显残缺（条目数不到 `ncx` 一半且 `ncx` ≥ 8 条，如合集 nav 只写了第一册）时也用 `ncx`；合并本按 `META-INF/container.xml` 找根 OPF，不再抓错子书。目录条目里的 `#锚点` 用来定节内位置；同一文档多条目录项没有锚点或锚点失效时，按标题文字在文档里从上一位置往后找，仍找不到就沿用上一位置。**合并**：目录条目一个不少、顺序不变；正文标题按「落在哪个目录项的范围里（按文档 + 位置）」挂到它下面，再按 h1→h4 相对级别逐级往下（h2→h3→h4 自动补级，缺级也能接上），所以像《心流》这种 ncx 只列章的书也能拿到「1.1 人何时最幸福？→ 1.1.1 幸福的代名词」这种最细小节。**防噪声**：`h5`/`h6`（图表题注）不并入；与所在 / 紧邻目录项同名或互为包含的装饰标题不并入（比较时忽略空格标点、脚注号 `[12]`、罗马数字 `Ⅰ~Ⅻ` 与「第X章 / Chapter N / Part N」编号前缀，`— CHAPTER ONE —` + `The Boy Who Lived` 这类拆开的章名也算同名）；和**同一文档里任一目录项**同名/同核的标题也不并入（`sigil_toc_id` 这类锚点落在标题中间、章首还重复印了一遍小节名的情况）；与目录项同位置且只是它名字截短的（`后记` vs `后记 顺天才能改命`）不并入；「目录 / 版权 / 扉页」等家具页本身以及它们范围内的标题不加；纯序号标题（一 / 1 / IV / One）不并入；1~3 个拉丁字母的短词（索引字母 `A` `B` `C`、`BY`）不并入；只由书名里的词组成的标题（如扉页上的 `HARRY` / `POTTER`）不并入；超过 60 字的段落式「标题」不并入；同一父节点下新增的同名小节只留第一条（书里重复的「聚焦」「蒙格語錄」小栏目、重复的「幕间」、按人物名反复出现的小节名）——书自带目录本身的重复条目原样保留。每条标注先按 `cfi.chapterDocIndex`（其次 `chapterIndex`）确定所在正文文档并找文本位置，再二分落到该文档里「最近的前一个目录项」（同位置取最深的一节，所以会落到最细的那个小节）；本文档第一条目录项之前的标注归到上一个目录项。PDF 仍按 PDF 内嵌书签。Koodo 书库目录里找不到 `<bookKey>.epub` 时（引用导入等只记了原书路径、没把文件收进 `book/` 的书），沿 `books.db` 里登记的 `path` 去本地原路径读原书。
- 文件名默认 `{num} {chapter}.md`；正文每条标注按 `tag_presets` 颜色映射加标签，颜色/标签名改设置即跟随。
- 文件名编号（设置项 `filenameNumbering`，默认开；关掉则文件名直接用原书标题原样写、不加编号）：开时 `{num}` 是一套重排过的层级号，保证按文件名排序和目录树 / Breadcrumbs 顺序一致：① 标题自带的号沿用（`第X章/讲/节/部分/篇/卷/单元`、`Chapter N`（不分大小写）、`1.2`、`01 xxx`…）；标题里重复的序列名会去掉（`1 第1章 逻辑学…` → `1 逻辑学…`、`1.1 1.1 什么是…` → `1.1 什么是…`），中文序号 `一 二 三` / `（一）` / `第1章概要` 这类开头的序列名也从文件名里去掉（`一 琦善其人` → `1.1 琦善其人`）；② 正式章节之前的内容用 `0`、`0.1`、`0.2`…（挂在已编号父节点下的用 `父号.1`…）；③ 同层级一律顺延，后面的号小于等于前一个（如章末 `第1章概要` 解析出的 `1` 排在 `1.6` 后面）就作废重排成 `1.7`、`1.8`；夹在两个带号节点之间的接在前一个号后面；④ 后记 / 参考文献等正式章节之后的内容接着最后一个章节号顺延（10 之后 11、12…）；⑤ `A篇 推理` / `B篇 非形式逻辑` / `Part I` / `SECTION A` 这类本身就能按文件名正确排序、不碍眼的标题**原样保留、不加编号不改名**；纯英文无号标题同样不动（英文只处理 `Chapter N` → 数字）；⑥ 整本书都没有带号节点时顶层按 `0`、`0.1`、`0.2`… 顺排。模板里的 `{num}` / `{chapter}` 同步使用重排后的号和去掉序列名后的标题。详情页的目录树显示的就是生成笔记的文件名样式：开启时显示重排后的 `{num} {chapter}`（做了和文件名一样的非法字符清洗），关闭时按原书标题原样显示。
- 块链接别名（设置 `linkAliasMode`）：`none` 不使用别名；`file-heading` 文件名-最近的父标题（没有则文件名）；`book-file-heading`（默认）书名-文件名-最近的父标题（没有则书名-文件名）；`heading` 最近的父标题（没有则文件名）。「最近的父标题」= 生成笔记里该条标注上方最近的 Markdown 小标题（由 `--locate` 从生成文件向上扫描得到）。别名里的 `|` 会替换成 `-`、`[` `]` 换成括号；块链接和块引用都会加别名（块引用即 `![[路径#^k-…|别名]]`，以后去掉 `!` 就是带同样别名的块链接）。
- 块 ID：默认（设置项 `blockIds`，默认开）每条标注的高亮段末尾写一个 `^k-<noteKey>`（在 `#标签` 之后；只有批注没有划线文本时写在最后一条批注末尾），noteKey 是 Koodo 的毫秒时间戳，跨同步稳定。阅读视图不显示；编辑 / 实时预览里由插件 `styles.css` 默认透明，只有光标 / 焦点真正点进那一行（`.cm-active`，准备编辑）才淡显，鼠标扫过（悬停）不显示。关掉后新同步的笔记不再写入块 ID（已有 ID 不自动删除，手改保护的文件仍会被跳过），此时「跳转到笔记」只打开文件、「复制块链接 / 引用」不可用。旧版本生成的笔记需重新同步一次才会有块 ID。
- 颜色 → 标签由预设决定，默认两套：`semantic`（Reasoning / Concept / Example / Claim）与 `color`（`c/yellow` 等嵌套标签）；同时自动重写库里的 CSS 片段 `.obsidian/snippets/koodo-高亮.css`（`AUTO-TAGS` 块）。
- 同步任务：所有手动 / 自动同步走同一个单任务队列（串行不并发）；桥接失败或报告有错误自动重试（最多 3 次尝试），每次尝试与结果追加到插件目录的 `sync.log`；状态栏显示「同步中 / 已同步 时间 / 同步失败（红色，下次成功恢复）」。
- 增量：`state.json` 记录每本书的标注指纹与每个生成文件的内容 hash；内容没变不写盘；文件被手改则跳过并标记；详情页的 **强制覆盖已手改内容** 按钮（`state.books[key].forceOverwrite`）打开后覆盖手改文件；`koodo_locked: true` 仍被尊重（遗留保护属性，一般不再需要手写）；颗粒度改变 / 删章后废弃的机器生成文件默认移到**系统回收站**（设置项 `trashMode`：`recycle` 默认 —— 库里看不到，Breadcrumbs 也不会再链接到；`vault` —— 旧行为，移到 `<vault>/.trash/koodo-sync/<bookKey>/`，仍会被 Breadcrumbs 当成多余节点；系统回收站不可用时自动退回 `.trash/koodo-sync/`）。
- 模板：默认模板随插件自动释放到库根目录 `<vault>/Koodo Reader Sync/template.md`（只创建，不覆盖用户改过的文件），生成的笔记内容完全跟随该文件；也可以在设置/配置里用 `template_path` 指定别的位置。**已有库里的旧 template.md 不会自动加 `same` / `next` 两行**：想要这两个属性就在模板 frontmatter 末尾手加 `same: [{same}]` / `next: [{next}]`，或者删掉旧模板后下次同步会重新释放新默认模板。
- 只读读取 Koodo 的 `notes.db`（兼容 WAL）/ `books.db`，以及 Koodo 的配置（书架 / 阅读进度 / 收藏 / 标签 / 最近阅读 `recentBooks`）。Koodo 2.5.x 把配置写到 Electron 的 `Local Storage/leveldb`，插件用纯标准库解析 `.ldb`（Snappy 解压）+ `.log`；读不到时才退回数据目录下的旧 `config/config.json`（旧文件可能停在几个月前，会导致漏书架 / 漏进度）。Koodo 开着也可以读；不会改动书籍原文件或 Koodo 数据。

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
   ├─ shelf/data.ts               书架数据层（纯函数）：导航计数、筛选/搜索/排序（含方向）、状态判定、进度格式、up 解析
   ├─ shelf/covers.ts             Koodo 封面 → Blob URL 内存缓存（关闭视图即 revoke）
   ├─ notes/data.ts               高亮 / 笔记数据层（纯函数）：归一化、时间格式、标签预设（红黄绿蓝顺序）、三态过滤、图书筛选列表
   ├─ template.ts                 模板文件自动释放到 <vault>/Koodo Reader Sync/template.md（不覆盖）
   ├─ templates/template.md       默认笔记模板（构建时嵌入 main.js）
   ├─ views/shelf-view.ts         书架 ItemView（标签页）：侧栏 + 工具栏 + 三视图 + 批量条 + 菜单 + 详情页接入
   ├─ views/notes-page.ts         我的高亮 / 我的笔记 页面：工具栏 + 两行标签筛选 + 图书筛选面板 + 双列错落卡片（最短列优先）+ 五按钮（块链接/块引用/跳转/ Koodo /复制文本）
   ├─ views/book-detail-page.ts   单书详情页：目录树（可折叠）+ 颗粒度三态 + 强制覆盖已手改内容 + 手动勾选 + 预览/确认导入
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
2. `--catalog [--state state.json]`：有标注的书列表（真实数据 43 本 / 7487 条）；带 `--state` 时顺带比对每个生成文件的内容 hash，返回 `editedFiles` / `missingFiles` / `lockedFiles`（书架「已手改」依据）。`progress` 为 0–100 的两位小数（来自 localStorage 里的 `recordLocation`）；`shelfOrder` 按 Koodo 的 `sortedShelfList` 顺序。
3. `--notes`：全部高亮与批注（`kind: highlight` 对应 `notes=''`，`kind: note` 对应有批注；`annotation` 跳过），带 `bookName` / `chapter` / `color` / Koodo `tags` / `noteType`，并返回 `koodoTags`（`noteTags` 配置 + 出现过的标签）。
   - `--toc --key` 除目录树外还返回 `keyPaths`（`noteKey → 目录节点 path`，覆盖这本书全部标注），笔记面板按章节筛选 / 分组 / 引文章节名直接复用详情页同一棵合并目录树；取不到目录（未同步 / 解析失败）时退回 Koodo 的 `chapter` 名平铺。
4. `--job <job.json>`：按 `outDir` 计算每本书输出目录，默认颗粒度写入；返回逐文件结果与总计。
5. `--locate --key <noteKey> [--state state.json]`：查一条标注的位置：`target` / `file`（来自 state 的 `key_file`；这本书没同步过则空）、`blockId`（`^k-…`）、`hasBlock`（目标文件里是否真的写着它）、`heading`（生成文件里该块上方最近的 Markdown 标题，复制块链接的别名用）、`copyText`（复制文本，由引擎用与正文相同的 `para_gap` / `note_prefix` 组装）；未同步的书也会返回 `copyText`（全库查找）。
6. 插件把 Notice 摘要展示给用户，错误写入控制台。

## 设置项（data.json）

| 键 | 说明 |
|---|---|
| `language` | `auto`（跟随 Obsidian 界面语言）/ `zh-cn` / `en` |
| `calibrePath` | 空 = 自动探测 |
| `koodoDir` | Koodo 数据目录 |
| `outDir` | 库内相对输出目录，默认 `Learning/A.Books Contect&Notes` |
| `depth` | 默认拆到第几级标题（1–6） |
| `createEmptyConnector` | 无内容但有子节点的连接章节是否也生成只有 frontmatter 的文件（默认 `true`）。只有「下面有带内容/高亮的子章节单独成文件、且子文件的 `up` 指向它」时才生成；整棵子树都没有标注的空章节不会生成。旧 `createEmpty` 会同时打开 connector + leaf |
| `createEmptyLeaf` | 无子节点且无内容的空章节是否也生成只有 frontmatter 的文件（默认 `false`） |
| `blockIds` | 每条标注末尾写 `^k-<noteKey>` 块 ID（默认 `true`；用于跳转到笔记对应段落 / 复制块链接与引用；关闭后果见上） |
| `linkAliasMode` | 复制块链接的别名模式：`none` / `file-heading` / `book-file-heading`（默认）/ `heading`（见同步行为） |
| `tagPreset` / `tagPresets` | 默认预设名 + 预映射表（`#RRGGBB` → 标签，ASCII） |
| `autoSync` / `syncIntervalValue` / `syncIntervalUnit` | 自动同步开关与间隔（分钟 / 小时）。开启后定时轮询 Koodo `notes.db`（含 `-wal`/`-shm`）指纹，变化时只增量同步**已导入且有新内容**的书；从没导入过的书不会自动创建（首次仍需手动）。颗粒度按书不同的用户建议关闭自动同步、改用逐本导入 |
| `shelfView` | 书架上次使用的视图：`cover` / `card` / `list` |
| `shelfSort` | 书架全局排序字段：`recent`（最近阅读）/ `progress` / `name`（高亮/笔记页的图书筛选面板顺序也跟随它） |
| `shelfSortOrder` | 书架全局排序方向：`desc` / `asc`（默认进度降序） |
| `lastSyncAt` | 最近一次同步完成的 ISO 时间（状态栏与书架顶部显示；旧状态没有时回退读 `state.json` 的 `importedAt`） |
| `indexPage` | 可选：库内「总索引页」路径；填了书架顶部才有「打开索引页」按钮（默认空） |

## 已知限制

- 仅桌面端（需要 Calibre / Node 文件系统）。
- PDF 只有带内嵌书签且能提取到文字的才有层级；纯扫描件 / 漫画按 Koodo 章节兜底。
- 「同步当前书籍」以当前笔记所在的书名文件夹匹配，不依赖 frontmatter。
- 按章节拆分后同一本书前后想要不同颗粒度，在详情页的颗粒度三态里按书保存 `plan`；这类书自动同步建议关闭。
- 书架只展示有高亮 / 笔记的书（Koodo 全库里 0 标注的书不进书架）；「我的书架」只列至少有 1 本带标注书的 Koodo 书架。
- 书架不支持收藏，所以没有「我的喜爱」。
- 高亮 / 笔记页标签是 Obsidian 式三态：包含（组内 OR）、排除（一票否决）、清除；语义标签组 + Koodo 标签组同时生效（AND）；搜索 / 标签 / 图书筛选可叠加。筛选规则也写在工具栏信息图标悬浮提示里。
- 详情页的「手动勾选」父节点自动补上；两个空文件开关默认关闭（只影响最终内容为空的节点）。
- 块 ID 只在（重新）同步且设置 `blockIds` 开启时写入：旧版本生成的笔记、被手改跳过或 `koodo_locked` 的文件没有块 ID，跳转只打开文件，「复制块链接 / 引用」会提示需重新同步；纯批注（无划线文本）条目的块 ID 落在批注末尾，跳转会定位到批注。
- 强制覆盖只对手改（hash 对不上）与未托管（existing）文件生效；`koodo_locked: true` 仍按锁定处理（遗留属性）。开启后预览、确认导入、书架导入与「同步所有书籍」都会覆盖。
- 模板默认放在库根目录 `Koodo Reader Sync/template.md`；插件更新不会覆盖你改过的模板，删掉后下次同步会重新释放默认模板。
- 目录规则升级为「书自带目录 + 正文标题合并」后：旧版（按正文标题或纯 nav/ncx）生成的笔记，第一次用新版本同步会按新目录重算——文件名相同但内容变了记为「更新」；新目录里已经不存在的机器生成旧文件（例如旧版的一堆标题噪声）移到 `.trash/koodo-sync/<bookKey>/`（手改过 / `koodo_locked` 的保留并计入「保留」）。建议先在详情页点一次 **预览导入** 看将新建 / 更新 / 移回收站的数量再确认；《心流》这类书想拆到小节，在详情页把颗粒度调成「拆到 N 级」或手动勾选（顶层是套书书名，章在第二级，小节在第三级往下）。
- Koodo 2.5.x 的书架 / 进度来自 Electron localStorage；Koodo 完全没启动过或删掉该目录时会退回旧 `config.json`（可能不完整）。
- 书架上点卡片本体 = 进入插件内单书详情页；外部 Detail 页（来自 `up`）在 `…` 菜单「打开 Detail 页」里，尚无 Detail 页时只提示，不会自动建空页。
- 「已手改」只统计 state hash 与磁盘内容不一致的生成文件；`koodo_locked: true` 的文件单独算「锁定」。
- 书架上的导入按钮按每本书当前保存的颗粒度计划同步（没设过就用设置里的默认层级）。

## License

MIT
