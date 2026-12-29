# Koodo Reader Sync — 开发说明

Obsidian 插件（桌面端）：把 Koodo Reader 的高亮 / 批注同步进库，带书架与高亮面板。
当前进度见用户构想页的「开发顺序」：**M0 已完成**（工程化 + 双语底座 + Calibre 探测 + 设置页 + 测试连接）。

## 目录结构

```
obsidian-plugin/
├─ manifest.json / versions.json / styles.css   # 插件元数据与样式（要随 release 发布）
├─ main.js                                      # 构建产物（npm run build 生成，不提交）
├─ package.json / tsconfig.json
├─ esbuild.config.mjs                           # 打包 + 把 ../koodo_bridge.py、../koodo2ob.py 当文本嵌进 main.js
└─ src/
   ├─ main.ts            插件入口：加载设置、注册设置页与命令
   ├─ settings-data.ts   设置类型、默认值、校验（标签预设 JSON 解析、Koodo 目录归一化）
   ├─ settings-tab.ts    设置页 UI
   ├─ bridge.ts          Calibre 探测（calibre-debug）、Koodo 目录探测、调桥接脚本（execFile 参数数组）
   ├─ python.ts          内嵌 Python 内核的释放（按内容 hash 放 scripts/<hash>/，旧版本自动清理）
   ├─ i18n/              en.ts（键的源头）/ zh-cn.ts（与 en 键一一对应）/ index.ts（语言检测 + 占位符替换）
   └─ types.d.ts         virtual:python:* 模块声明
```

Python 内核本体仍在插件工程上一级：`../koodo2ob.py`、`../koodo_bridge.py`（唯一副本，构建时自动嵌进 main.js）。

## 构建

```bash
npm install --registry=https://registry.npmmirror.com   # 国内镜像
npm run build      # tsc 类型检查 + esbuild 生产打包 → main.js（约 144 KB，含内嵌 Python）
npm run dev        # 监听 src/ 与两个 .py 改动，自动重打（带 inline sourcemap）
npm run typecheck
```

> `package.json` 里直接写 `node ./node_modules/typescript/bin/tsc` 而不是 `tsc`：
> 本项目所在路径含 `&`（`插件&脚本`），npm 走 cmd 的 `.bin` shim 时会把路径截断。

## 运行时怎么跑

1. 插件加载后，设置页填 Koodo 数据目录（含 `config/`、`book/`、`cover/` 的那层）；Calibre 留空即自动探测（也支持填 `calibre.exe`、安装目录）。
2. 首次调用时把内嵌的 Python 源码释放到 `<插件目录>/scripts/<12位hash>/`，写 `bridge-config.json`（vault、out_dir、depth、标签预设）。
3. 通过 `calibre-debug.exe -e <bridge.py> -- <命令> --config ... --koodo-dir ... --out <临时json>` 调用，读回 JSON。
   - 只用 `child_process.execFile` 的参数数组，不走 shell。
   - 已实测：`--catalog` 在真实库约 0.7–1 秒（43 本有标注 / 7487 条）。
4. Obsidian 社区市场只分发 `main.js` / `manifest.json` / `styles.css`，所以 Python 必须内嵌——这就是 `python.ts` + `esbuild.config.mjs` 存在的原因。

## 设置项（data.json）

| 键 | 说明 |
|---|---|
| `language` | `auto`（跟随 Obsidian 界面语言）/ `zh-cn` / `en` |
| `calibrePath` | 空 = 自动探测 |
| `koodoDir` | Koodo 数据目录（填成 `config` 子目录也会自动纠正） |
| `outDir` | 库内相对输出目录，默认 `Learning/A.Books Contect&Notes` |
| `depth` | 默认拆到第几级标题（1–6） |
| `tagPreset` / `tagPresets` | 默认预设名 + 预设映射表（颜色 hex → 标签） |
| `autoSync` / `syncIntervalValue` / `syncIntervalUnit` | 自动同步开关与间隔（M4 才接轮询，现在只保存） |

## 测试

无头测试（不启动 Obsidian，用 mock 的 `obsidian` 模块）在会话工作区 `tmpbridge/m0test/`：

- `node build-test.mjs && node test-bundle.cjs`：设置加载/保存、语言切换（zh ↔ en）、i18n 占位符、预设 JSON 校验、Koodo 目录归一化、Calibre 探测、`--catalog` 真实链路、内嵌脚本一致性、错误文案、重载恢复，共 23 项。
- `node test-built.cjs`：直接用生产构建的 `main.js` 再跑一遍端到端。
