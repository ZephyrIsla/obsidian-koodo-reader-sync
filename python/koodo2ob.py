#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
koodo2ob —— 把 Koodo Reader 导出的 JSON 变成 Obsidian 章节笔记

三条铁律：
  1. 章节文件是机器产物，全量重生成。要手改就先在 frontmatter 加 koodo_locked: true。
  2. 内容不变就不写盘（不刷新 Obsidian，不产生 git 噪声）。
  3. 每条标注 = 一个段落：正文（软换行保留）+ 末尾标签；批注另起一段。

层级从哪来：
  Koodo 的 chapter 字段只有「章」（h1），小节信息在 chapterIndex 里。
  脚本直接打开 <bookKey>.epub，读它自带的目录（和 Koodo 看到的同一个）：
  EPUB3 nav → EPUB2 ncx → 正文 h1~h6 兜底；再用 cfi 里的文档号 + 文本位置
  把每条标注落到具体小节。没有 epub（pdf/mobi/azw3）或解析不出来时，
  退回「一章一文件」的老办法。

双击「生成笔记.bat」走菜单；也可以用命令行参数直接跑。
"""

import argparse
import bisect
import hashlib
import html as _html
import json
import os
import posixpath
import re
import sys
import shutil
import subprocess
import tempfile
import time
import zipfile
import xml.etree.ElementTree as ET

try:                                  # 读 PDF 目录用；没装就退回一章一文件
    import pymupdf
except ImportError:                   # 老版本只提供 fitz 这个名字
    try:
        import fitz as pymupdf
    except ImportError:
        pymupdf = None
from urllib.parse import unquote
from collections import defaultdict
from html.parser import HTMLParser

# ---------------------------------------------------------------- 标签预设 / 样式映射

TAG_SLOT_KEYS = ["bgRed", "bgYellow", "bgGreen", "bgBlue", "lineRed", "lineOrange", "lineGreen", "lineBlue"]
BG_SLOTS = TAG_SLOT_KEYS[:4]
LINE_SLOTS = TAG_SLOT_KEYS[4:]
MAX_TAG_PRESETS = 4
# 背景高亮（Koodo 淡色底）默认字体颜色 = 旧 CSS 片段的「背景色 → 整行深色文字」映射（浅色主题整行色），
# 保证在浅色底上可读：红 #F3C9C9→#8C2121、黄 #FEF3CD→#8C7421、绿 #CEFACD→#396A26、蓝 #CDE9FA→#21648C。
DEFAULT_SLOT_COLORS = {
    "bgRed": "#8C2121", "bgYellow": "#8C7421", "bgGreen": "#396A26", "bgBlue": "#21648C",
    # 线条系（下划线/波浪线）做字体颜色时用同色系柔和版，保证可读性
    "lineRed": "#C0392B", "lineOrange": "#B9770E", "lineGreen": "#1E8449", "lineBlue": "#2471A3",
}
# 0.8.0 曾把背景淡色本身当作默认字体颜色；读到这些旧默认值时迁移回上面的深色默认
LEGACY_BG_DEFAULT_COLORS = {"bgRed": "#F3C9C9", "bgYellow": "#FEF3CD",
                            "bgGreen": "#CEFACD", "bgBlue": "#CDE9FA"}
DEFAULT_TAG_PRESETS = {
    "semantic": {
        "bgRed": {"color": "#8C2121", "label": "Claim"},
        "bgYellow": {"color": "#8C7421", "label": "Reasoning"},
        "bgGreen": {"color": "#396A26", "label": "Example"},
        "bgBlue": {"color": "#21648C", "label": "Concept"},
        "lineRed": {"color": "#C0392B", "label": "Claim"},
        "lineOrange": {"color": "#B9770E", "label": "Reasoning"},
        "lineGreen": {"color": "#1E8449", "label": "Example"},
        "lineBlue": {"color": "#2471A3", "label": "Concept"},
    },
    "color": {
        "bgRed": {"color": "#8C2121", "label": "c/r"},
        "bgYellow": {"color": "#8C7421", "label": "c/y"},
        "bgGreen": {"color": "#396A26", "label": "c/g"},
        "bgBlue": {"color": "#21648C", "label": "c/b"},
        "lineRed": {"color": "#C0392B", "label": "c/r"},
        "lineOrange": {"color": "#B9770E", "label": "c/y"},
        "lineGreen": {"color": "#1E8449", "label": "c/g"},
        "lineBlue": {"color": "#2471A3", "label": "c/b"},
    },
}
_BG_HEX_TO_SLOT = {"#F3C9C9": "bgRed", "#FEF3CD": "bgYellow", "#FBFACC": "bgYellow",
                   "#CEFACD": "bgGreen", "#CDE9FA": "bgBlue"}
_LINE_HEX_TO_SLOT = {"#FF0000": "lineRed", "#FF9900": "lineOrange", "#2EFF2E": "lineGreen",
                     "#60A5FA": "lineBlue", "#0000FF": "lineBlue", "#000080": "lineBlue"}
_HEX_RE = re.compile(r"^#[0-9A-Fa-f]{6}$")
_LABEL_RE = re.compile(r"^[A-Za-z0-9_/-]*$")


def _norm_hex(v, fallback):
    s = str(v or "").strip().upper()
    return s if _HEX_RE.match(s) else fallback


def _default_preset(name):
    base = DEFAULT_TAG_PRESETS.get(name) or DEFAULT_TAG_PRESETS["semantic"]
    return {k: dict(base[k]) for k in TAG_SLOT_KEYS}


def _hex_rgb(h):
    s = str(h or "").lstrip("#")
    if len(s) == 3:
        s = "".join(c * 2 for c in s)
    if not re.match(r"^[0-9A-Fa-f]{6}$", s):
        return (128, 128, 128)
    return (int(s[0:2], 16), int(s[2:4], 16), int(s[4:6], 16))


def _nearest_slot(style, hexv):
    st = _norm_style(style)
    table = _BG_HEX_TO_SLOT if st == "background" else _LINE_HEX_TO_SLOT
    hx = str(hexv or "").upper()
    if hx in table:
        return table[hx]
    slots = BG_SLOTS if st == "background" else LINE_SLOTS
    ref = {"background": {"bgRed": "#F3C9C9", "bgYellow": "#FEF3CD", "bgGreen": "#CEFACD", "bgBlue": "#CDE9FA"},
           "line": {"lineRed": "#FF0000", "lineOrange": "#FF9900", "lineGreen": "#2EFF2E", "lineBlue": "#60A5FA"}}[
        "background" if st == "background" else "line"]
    r, g, b = _hex_rgb(hx)
    best, bd = slots[0], None
    for sl in slots:
        r2, g2, b2 = _hex_rgb(ref[sl])
        d = (r - r2) ** 2 + (g - g2) ** 2 + (b - b2) ** 2
        if bd is None or d < bd:
            bd, best = d, sl
    return best


def _norm_style(style):
    s = str(style or "").strip().lower()
    return s if s in ("background", "underline", "wavy", "strikethrough") else "background"


def slot_key_for(style, color):
    return _nearest_slot(style, color)


def normalize_preset(name, raw):
    """把旧版 {hex: label} 或新版 {slot: {color,label}} 统一成 8 色槽结构；非法返回 None"""
    if not isinstance(raw, dict) or not raw:
        return None
    base = _default_preset(name)
    keys = list(raw.keys())
    if all(k in TAG_SLOT_KEYS for k in keys):
        out = {}
        for k in TAG_SLOT_KEYS:
            sl = raw.get(k) if isinstance(raw.get(k), dict) else {}
            label = str(sl.get("label") or "").strip()
            if label and not _LABEL_RE.match(label):
                return None
            color = _norm_hex(sl.get("color"), DEFAULT_SLOT_COLORS[k])
            if LEGACY_BG_DEFAULT_COLORS.get(k) == color:
                color = DEFAULT_SLOT_COLORS[k]
            out[k] = {"color": color,
                      "label": label if "label" in sl else base[k]["label"]}
        return out
    # 旧版 {hex: label}
    old_color_labels = {"c/yellow": "c/y", "c/blue": "c/b", "c/green": "c/g", "c/red": "c/r", "c/pink": "c/r"}
    entries = []
    for k, v in raw.items():
        if not isinstance(v, str):
            return None
        hx = str(k).strip().upper()
        if not _HEX_RE.match(hx):
            return None
        label = v.strip()
        if name == "color" and label in old_color_labels:
            label = old_color_labels[label]
        if label and not _LABEL_RE.match(label):
            return None
        entries.append((hx, label))
    out = _default_preset(name)
    bg_labels = {}
    for hx, label in entries:
        if hx in _BG_HEX_TO_SLOT:
            sl = _BG_HEX_TO_SLOT[hx]
            out[sl] = {"color": DEFAULT_SLOT_COLORS[sl], "label": label}
            bg_labels[sl] = label
        elif hx in _LINE_HEX_TO_SLOT:
            sl = _LINE_HEX_TO_SLOT[hx]
            out[sl] = {"color": DEFAULT_SLOT_COLORS[sl], "label": label}
        else:
            sl = _nearest_slot("background", hx)
            out[sl] = {"color": hx, "label": label}
            bg_labels[sl] = label
    if bg_labels and not any(hx in _LINE_HEX_TO_SLOT for hx, _ in entries):
        family = {"bgRed": "lineRed", "bgYellow": "lineOrange", "bgGreen": "lineGreen", "bgBlue": "lineBlue"}
        for bsl, lsl in family.items():
            if bsl in bg_labels:
                out[lsl] = {"color": DEFAULT_SLOT_COLORS[lsl], "label": bg_labels[bsl]}
    return out


def normalize_tag_presets(raw, max_presets=MAX_TAG_PRESETS):
    if not isinstance(raw, dict):
        return None
    out = {}
    for name in list(raw.keys())[:max_presets]:
        pname = str(name).strip()
        if not pname:
            continue
        np = normalize_preset(pname, raw[name])
        if np is not None:
            out[pname] = np
    return out or None


def semantic_tag_for(preset_map, style, color, color_style):
    """字体颜色通道：只有 Koodo 样式命中 color_style 且色槽有标签才返回标签名"""
    if not preset_map or not color_style or color_style == "off":
        return ""
    st = _norm_style(style)
    if st == "strikethrough" or st != color_style:
        return ""
    slot = slot_key_for(st, color)
    sl = preset_map.get(slot) or {}
    return str(sl.get("label") or "").strip()


def highlight_dot_for(style, color):
    slot = slot_key_for(style, color)
    return {"bgRed": "🔴", "lineRed": "🔴", "bgYellow": "🟡", "lineOrange": "🟠",
            "bgGreen": "🟢", "lineGreen": "🟢", "bgBlue": "🔵", "lineBlue": "🔵"}.get(slot, "")


# ---------------------------------------------------------------- 默认配置

DEFAULT_CONFIG = {
    # ---------------- 路径（只需要设一次，菜单里改）
    "src": "",                 # Koodo 导出 JSON 所在文件夹
    "vault": "",               # Obsidian 库根目录
    "book_dir": "",            # Koodo 书库目录（里面是 <bookKey>.epub），用来读目录
    "out_dir": "Learning/A.Books Contect&Notes",

    # ---------------- 层级
    "use_toc": True,           # True=按 epub 标题层级；False=按 Koodo 的 chapter 分组
    "depth": 1,                # 默认拆到第几级标题：1=一章一文件，2=小节也单独成文件
    "create_empty": False,     # 旧版总开关（兼容）；新配置请用下面两个细分开关
    "create_empty_connector": True,   # 无内容、但有「带标注/高亮的子章节单独成文件」up 指向它的连接章节：是否也生成（默认开；没有内容子文件的空章节不生成）
    "create_empty_leaf": False,       # 无子节点且无内容的空章节：是否也生成空文件

    # ---------------- 文件名与文件夹
    # 占位符：{num} 章节号 / {chapter} 标题（已去掉「第X章」）/ {title} 原始标题
    #         {book} / {level} / {index}/{index:02d} / {parent}
    "book_folder": "{book}",   # 留空 "" = 不建书名子文件夹
    "filename": "{num} {chapter}",
    # 文件名是否替换原书序列名并加编号前缀（第X章/第一讲→数字、一到十序号去掉、前附 0/0.1…、后记顺延；默认开）
    # 关掉则文件名直接用原书标题（如「第一章 心流…」「一 商的兴起」），不加编号
    "filename_numbering": True,
    # 颗粒度变更 / 删章后的废弃文件去向：
    #   recycle = 系统回收站（默认；Breadcrumbs 不会再把 .trash 里的旧文件当节点）
    #   vault   = 库内 .trash/koodo-sync/<bookKey>/（旧行为）
    "trash_mode": "recycle",

    # ---------------- frontmatter（属性）
    # 一行一个，原样写进 YAML 头部；空数组 [] = 完全不写 frontmatter
    # 占位符：{count} 条数 / {parent} 父笔记名（章=书名）/ {book} / {chapter} / {num} / {date} / {tags} / {file}
    "frontmatter": [
        "up:",
        '  - "[[{parent}]]"',
        'jump: "{jumplink}"',
        "highlights: {count}",
        "date: {date}",
    ],
    "date_fmt": "%Y-%m-%d",
    # 笔记模板：默认会自动释放到 <vault>/Koodo Reader Sync/template.md；可改这个路径或直接改模板文件
    "template_path": "",

    # 顶层章的 up 指到哪个文件夹里的「书名」页（留空 = 只写书名，不带路径）
    "up_dir": "Learning/B.Books Details",
    # book 属性填什么。默认填 Koodo 的原书链接，点一下直接跳回 Koodo 打开，
    # 不用把 epub 放进库里（书挪了位置也不影响）。
    "book_link": "koodo-reader://open-book?bookKey={bookKey}",
    # 跳到本章：用本章第一条标注的 noteKey，Koodo 会打开该书并把阅读位置
    # 设到那条标注的 cfi 上（源码 open-note-from-link 就是这么干的）
    "jump_link": "koodo-reader://open-note?noteKey={noteKey}",

    # ---------------- 背景高亮色 → 末尾标签
    # 必须 ASCII（Obsidian 的 cm-tag-* 类名会抹掉非 ASCII）；斜杠可以，
    # 而且斜杠才是嵌套标签，标签面板里能收起
    "tag_preset": "semantic",             # 全局默认标签预设（每套管理「字体颜色」）
    # 预设结构：每套 8 个色槽（背景红黄绿蓝 + 线条红橙绿蓝），每个槽 {color, label}；
    # 最多 4 套。颜色可在设置里用调色板改；label 是打在高亮行末的语义标签（空=不打）
    "tag_presets": json.loads(json.dumps(DEFAULT_TAG_PRESETS, ensure_ascii=False)),
    # 哪种 Koodo 样式映射成 Obsidian 字体颜色（语义标签 + CSS 文字色 + 面板卡片色）；off=关闭
    "color_style": "background",
    # 哪种 Koodo 样式映射成 Obsidian 原生高亮（二次标注 ==…== 加彩色圆点）；不能关闭
    "mark_style": "underline",
    # 每本书单独指定用哪套（书名 → 预设名），菜单里改，也可手写
    "book_overrides": {},

    # ---------------- 下划线色 → 原生高亮里的表情
    "underline_emoji": {
        "#FF0000": "🔴",
        "#FF9900": "🟠",
        "#2EFF2E": "🟢",
        "#60A5FA": "🔵",
    },
    "nested_mark": "==",          # 二次高亮用 markdown 还是 <mark>：填 "==" 或 "mark"

    # ---------------- 文本细节
    "tag_order": "user_first",    # user_first: … #有意思 #claim / color_first: 反过来
    "keep_koodo_tags": True,      # Koodo 里打的标签是否跟着导出
    "koodo_tag_strip": [],        # 要剥掉的前缀，如 ["Book/"]；留空则原样保留
    "note_prefix": "—— ",         # 批注前缀
    "soft_wrap": True,            # 保留原文换行（软换行，不拆段）
    "escape_leading": True,       # 行首 - # 1. 自动加反斜杠
    "para_gap": 1,                # 段落之间空几行
    # 引文与批注之间是否空一行（默认关：引文和批注紧挨着，同一段落，块 ID 落在批注末尾；
    # 开启：引文与批注分开两段，块 ID 落在引文末尾）
    "note_blank_line": False,
    # 每条高亮 / 批注上方加一行灰色小字时间（用 key 毫秒时间戳 → 本地 YYYY/MM/DD HH:mm:ss；默认关）
    "show_item_date": False,
    # 手改过的文件：Koodo 新增标注时只把新增条目插到原文对应位置（前后块 ID 之间 / 所在小标题末尾 / 文末），
    # 不覆盖已有文字（默认开）
    "append_to_edited": True,
    # 每条标注末尾写 ^k-<key> 块 ID（编辑视图默认用 CSS 隐藏）：
    # 用于面板「跳转到笔记对应段落」和「复制块链接 / 块引用」；关掉后这些功能无法精确定位
    "block_ids": True,
    "locked_key": "koodo_locked", # frontmatter 里写 xxx: true 就跳过这一章
}

DEFAULT_TEMPLATE = """---
up:
  - "[[{parent}]]"
jump: "{jumplink}"
highlights: {count}
date: {date}
same: [{same}]
next: [{next}]
---
{content}
"""

TEMPLATE_DIR_NAME = "Koodo Reader Sync"


TOL = 6
BAD_FS = re.compile(r'[\\/:*?"<>|\r\n\t]')
BAD_TAG = re.compile(r"[^\w\u4e00-\u9fa5/\-]")


# ---------------------------------------------------------------- 基础工具

def normalize_frontmatter(lines):
    """把用户手改坏的 frontmatter 模板拉直。

    常见坏法：从 JSON/py 里连方括号一起复制（"[up:" / "date: {date}]"），
    或列表项前面那两个空格被吃掉（- "[[{parent}]]" 会被当成顶层 key）。
    返回 (新列表, 是否改动过)。
    """
    out, changed = [], False
    for raw in (lines or []):
        t = str(raw)
        head = t.rstrip()
        if head.endswith("]") and not head.endswith('"]'):
            t = head[:-1]
            changed = True
        if t.lstrip().startswith("[") and len(t.strip()) > 1:
            i = t.index("[")
            t = t[:i] + t[i + 1:]
            changed = True
        if re.match(r"^\s*-\s", t) and not t.startswith("  - "):
            t = "  " + t.lstrip()
            changed = True
        out.append(t)
    return out, changed


def load_config(script_dir):
    """只认 DEFAULT_CONFIG 里有的键，其余忽略（旧版配置残留不会报错）。"""
    path = os.path.join(script_dir, "koodo2ob.json")
    cfg = json.loads(json.dumps(DEFAULT_CONFIG, ensure_ascii=False))
    if os.path.exists(path):
        try:
            with open(path, encoding="utf-8") as f:
                user = json.load(f)
            for k, v in user.items():
                if k not in cfg:
                    continue
                if isinstance(cfg[k], dict) and isinstance(v, dict):
                    if k == "book_overrides":
                        cfg[k] = v
                    elif k == "tag_presets":
                        # 新结构（8 色槽）直接整体替换；旧 hex→label 格式保留默认预设做底再迁移
                        sample = next((x for x in v.values() if isinstance(x, dict)), {})
                        if sample and all(sk in TAG_SLOT_KEYS for sk in sample.keys()):
                            cfg[k] = v
                        else:
                            merged = json.loads(json.dumps(cfg[k], ensure_ascii=False))
                            for pname, pm in v.items():
                                if isinstance(pm, dict):
                                    merged[pname] = pm
                            cfg[k] = merged
                    else:
                        cfg[k].update(v)
                else:
                    cfg[k] = v
        except Exception as e:
            print(f"[!] koodo2ob.json 读不动，用默认值：{e}")
    # 属性升级：老配置里只写了 up 的，补上 book / highlights / date
    # book_link 老值（{bookKey}.epub）换成 Koodo 原书链接
    if (cfg.get("book_link") or "").strip() == "{bookKey}.epub":
        cfg["book_link"] = DEFAULT_CONFIG["book_link"]
        print("[i] book 链接改成 koodo-reader://open-book?bookKey=xxx")

    fm_fixed, fm_changed = normalize_frontmatter(cfg.get("frontmatter"))
    if fm_changed:
        cfg["frontmatter"] = fm_fixed
        print("[i] 属性模板有方括号/缩进问题，已自动修正：")
        for ln in fm_fixed:
            print("      " + ln)

    OLD_FM = ["up:", '  - "[[{parent}]]"']
    fm_old_book = 'book: "[[{booklink}]]"'
    fm_new_book = 'book: "{booklink}"'
    fmn = list(cfg.get("frontmatter") or [])
    # 上一版（有 book/highlights/date、没有 jump）→ 补上 jump
    prev_fm = ["up:", '  - "[[{parent}]]"', fm_new_book,
               "highlights: {count}", "date: {date}"]
    if fmn == prev_fm:
        fmn = list(DEFAULT_CONFIG["frontmatter"])
        cfg["frontmatter"] = fmn
        print("[i] 属性加了一行 jump（跳到本章那条链接）")
    if fm_old_book in fmn:
        fmn[fmn.index(fm_old_book)] = fm_new_book
        cfg["frontmatter"] = fmn
        print("[i] book 属性改成 Koodo 原书链接（不再用 [[]]）")
    if list(cfg.get("frontmatter") or []) == OLD_FM:
        cfg["frontmatter"] = list(DEFAULT_CONFIG["frontmatter"])
        print("[i] 属性升级：在 up 后面补了 book / highlights / date")

    # 预设规范化 / 旧格式迁移（hex→label → 8 色槽）；书级预设名失效时回落到全局
    cfg["tag_presets"] = normalize_tag_presets(cfg.get("tag_presets")) or json.loads(
        json.dumps(DEFAULT_TAG_PRESETS, ensure_ascii=False))
    good = set(cfg["tag_presets"])
    for bn, ov in list((cfg.get("book_overrides") or {}).items()):
        if not isinstance(ov, dict):
            continue
        p = ov.get("tag_preset")
        if not p:
            continue
        if p == "color_ascii":
            # 已并入 color：保留「只按颜色、不要语义」的意图，别退回 semantic
            ov["tag_preset"] = "color"
            print(f"[i] 《{bn}》的 color_ascii 已并入 color（依旧只按颜色）")
        elif p not in good:
            print(f"[i] 《{bn}》原来指定了已移除的预设 {p!r}，改用 {cfg.get('tag_preset')}")
            ov.pop("tag_preset", None)
    if cfg.get("tag_preset") not in good:
        cfg["tag_preset"] = next(iter(good), "semantic")
    return cfg, path


def save_config(cfg, path):
    with open(path, "w", encoding="utf-8") as f:
        json.dump(cfg, f, ensure_ascii=False, indent=2)


def ask(prompt, default=""):
    try:
        s = input(f"{prompt}" + (f" [{default}]" if default else "") + "：").strip()
    except EOFError:
        s = ""
    return s or default


WIN_RESERVED = ({"con", "prn", "aux", "nul"}
                | {f"com{i}" for i in range(1, 10)}
                | {f"lpt{i}" for i in range(1, 10)})


def safe_name(s, limit=80):
    s = BAD_FS.sub(" ", s or "").strip()
    s = re.sub(r"\s+", " ", s)
    s = s[:limit].rstrip(" .") or "未命名"
    if s.lower() in WIN_RESERVED:      # CON.md / NUL.md 这类在 Windows 上写不进去
        s = "_" + s
    return s


def fit_name(folder, name, limit=250):
    """整条路径快超 Windows 260 时，把文件名按剩余空间截短"""
    if len(os.path.join(folder, name)) <= limit:
        return name
    room = limit - len(os.path.join(folder, "")) - 3
    room = max(12, room)
    base = name[:-3] if name.lower().endswith(".md") else name
    return base[:room].rstrip(" .") + ".md"


def make_tag(s):
    s = (s or "").strip().lstrip("#")
    s = BAD_TAG.sub("-", s)
    s = re.sub(r"-{2,}", "-", s).strip("-")
    return s


def split_tags(raw):
    """Koodo 一个字段里可能挤了好几个标签，用逗号分隔"""
    out = []
    for part in re.split(r"[,，;；]", raw or ""):
        t = make_tag(part)
        if t and t not in out:
            out.append(t)
    return out


def hexn(h):
    return (h or "").strip().upper()


def collect_files(src):
    if os.path.isfile(src):
        return [src]
    out = []
    for root, _, files in os.walk(src):
        for fn in files:
            if fn.lower().endswith(".json"):
                out.append(os.path.join(root, fn))
    return sorted(out)


def parse_range(rec):
    """(字符起点, 字符终点, 页码)；PDF 只有 page，epub 只有 characterRange"""
    try:
        d = json.loads(rec["range"])
    except Exception:
        return 0, 0, None
    r = d.get("characterRange") or {}
    page = d.get("page")
    try:
        page = int(page) if page is not None else None
    except (TypeError, ValueError):
        page = None
    try:
        return int(r.get("start") or 0), int(r.get("end") or 0), page
    except (TypeError, ValueError):
        return 0, 0, page


def soft(text):
    """保留单换行（渲染成软换行），多换行压成一个，避免拆成多段"""
    text = text.replace("\r", "")
    text = re.sub(r"[ \t]+\n", "\n", text)
    text = re.sub(r"\n{2,}", "\n", text)
    return text.strip()


BLOCK_START = re.compile(r"^(\s*)([#>\-*+]|\d+[.)])(\s|$)")


def escape_block_starts(text):
    """正文里以 markdown 块语法开头的行会被解析成标题/列表/引用，加反斜杠保住它"""
    out = []
    for line in text.split("\n"):
        m = BLOCK_START.match(line)
        if m:
            line = m.group(1) + "\\" + line[len(m.group(1)):]
        out.append(line)
    return "\n".join(out)


def load_records(src):
    recs, seen, skipped = [], set(), defaultdict(int)
    for path in collect_files(src):
        try:
            with open(path, encoding="utf-8") as f:
                data = json.load(f)
        except Exception as e:
            print(f"[!] 跳过 {os.path.basename(path)}：{e}")
            continue
        if not isinstance(data, list):
            continue
        for raw in data:
            if not isinstance(raw, dict):
                continue
            key = raw.get("key")
            if not key or key in seen:
                continue
            seen.add(key)
            typ = (raw.get("type") or "text").lower()
            text = raw.get("text") or ""
            if typ not in ("text", "markdown") or not text.strip():
                skipped[typ or "empty"] += 1
                continue
            s, e, page = parse_range(raw)
            cfi = {}
            try:
                cfi = json.loads(raw.get("cfi") or "{}")
            except Exception:
                pass
            recs.append({
                "key": key,
                "bookKey": raw.get("bookKey") or "",
                "bookName": raw.get("bookName") or "未命名",
                "chapter": raw.get("chapter") or "",
                "chapterIndex": int(raw.get("chapterIndex") or 0),
                "date": (raw.get("date") or "").strip(),
                "docCfi": int(cfi.get("chapterDocIndex") or 0),
                "text": soft(text),
                "notes": soft(raw.get("notes") or ""),
                "tag": raw.get("tag") or "",
                "color": hexn(raw.get("color")),
                "style": (raw.get("styleType") or "background").lower(),
                "start": s,
                "end": e,
                "page": page,
            })
    if skipped:
        print("[i] 跳过非文本标注：" + "，".join(f"{k}×{v}" for k, v in sorted(skipped.items())))
    return recs


# ---------------------------------------------------------------- epub 目录

TAG_RE = re.compile(r"<[^>]+>")
HEAD_RE = re.compile(r"<h([1-6])\b[^>]*>(.*?)</h\1>", re.S | re.I)
BLOCK_RE = re.compile(r"<(p|div|br|h[1-6]|li|tr|blockquote)\b", re.I)
WS_RE = re.compile(r"[\s\u3000]+")

CN_NUM = {"零": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5,
          "六": 6, "七": 7, "八": 8, "九": 9}


def cn2int(s):
    """一 / 十一 / 二十三 → 1 / 11 / 23"""
    if not s:
        return None
    if s.isdigit():
        return int(s)
    total, section = 0, 0
    for ch in s:
        if ch in CN_NUM:
            section = CN_NUM[ch]
        elif ch == "十":
            section = (section or 1) * 10
            total += section
            section = 0
        elif ch == "百":
            section = (section or 1) * 100
            total += section
            section = 0
        else:
            return None
    return total + section


CN_CHAPTER = re.compile(r"^第\s*([0-9]+|[零一二两三四五六七八九十百]+)\s*(?:部分|[章节節回卷部篇讲講课課]|单元|單元)")
CN_ORD = re.compile(r"^\s*(?:[（(【\[]\s*([零一二两三四五六七八九十百]{1,3})\s*[）)】\]]|([零一二两三四五六七八九十百]{1,3})\s*(?:[、，,．.:：]|[\s\u3000]+))\s*")
EN_CHAP = re.compile(r"^(?:chapter|chap\.?)\s*([0-9]+)", re.I)
DEC_TITLE = re.compile(r"^([0-9]+(?:\.[0-9]+)+)\s*")
DEC_SPACED = re.compile(r"^([0-9]+(?:\s*[.．]\s*[0-9]+)+)\s*[.、]?\s*")
LEAD_NUM = re.compile(r"^([0-9]{1,3})[\s、．.]+(?=\S)")
BARE_NUM = re.compile(r"^([0-9]{1,3})$")
TRIM = " 、．.:：,，"


def split_num(title):
    """'第一章 理论是什么?' → ('1','理论是什么?')；'01 睡吧' → ('01','睡吧')"""
    t = (title or "").strip()
    m = CN_CHAPTER.match(t)
    if m:
        n = cn2int(m.group(1))
        if n is not None:
            return str(n), (t[m.end():].strip(TRIM) or t)
    m = DEC_SPACED.match(t)              # "2. 3 标题" → "2.3"
    if m:
        num = re.sub(r"\s+", "", m.group(1))
        return num, (t[m.end():].strip(TRIM) or t)
    for pat in (EN_CHAP, DEC_TITLE, LEAD_NUM):
        m = pat.match(t)
        if m:
            return m.group(1), (t[m.end():].strip(TRIM) or t)
    m = BARE_NUM.match(t)
    if m:
        return m.group(1), t
    return None, t


def strip_cn_ordinal(title):
    """'一 商的兴起' → '商的兴起'；'（二）xxx' → 'xxx'；'三、xxx' → 'xxx'。
    不是「中文序号 + 分隔符（空格/顿号/括号）」开头就返回 None（一带一路、两个 这类词不动）。"""
    t = (title or "").strip()
    m = CN_ORD.match(t)
    if not m:
        return None
    rest = t[m.end():].strip(TRIM)
    return rest or None


def _strip_dup_serial(rest, num):
    """去掉 rest 开头和 num 重复的序列名：('第1章 逻辑学的基本概念','1') → '逻辑学的基本概念'；
    ('1.1 什么是逻辑学','1.1') → '什么是逻辑学'（防止「1 第1章 …」「1.1 1.1 …」这种双编号）。"""
    if not rest or num is None:
        return rest
    want = str(num).strip()
    if not want:
        return rest
    for _ in range(2):
        t = (rest or "").strip()
        m = CN_CHAPTER.match(t)
        if m:
            n = cn2int(m.group(1))
            if n is not None and str(n) == want:
                r2 = t[m.end():].strip(TRIM)
                if r2:
                    rest = r2
                    continue
        matched = False
        for pat in (DEC_SPACED, EN_CHAP, DEC_TITLE, LEAD_NUM):
            m = pat.match(t)
            if m:
                g = re.sub(r"\s+", "", m.group(1)) if pat is DEC_SPACED else m.group(1)
                if g == want:
                    r2 = t[m.end():].strip(TRIM)
                    if r2:
                        rest = r2
                        matched = True
                break
        if not matched:
            break
    return rest


SELF_ORDER_RE = re.compile(
    r"^(?:"
    r"[A-Za-z]\s*(?:篇|部|卷|章|节|節|講|讲|辑|輯|编|編)"
    r"|[A-Za-z][\.、:：)）]\s*\S"
    r"|(?:part|book|volume|vol\.?|section|sec\.?|unit|appendix)\b"
    r"|[IVXLCDM]{1,5}[\.、:：]\s*\S"
    r")", re.I)


def is_self_ordered_title(title):
    """标题自己就带可按文件名排序的标号（A篇 / B篇 / Part I / SECTION A / I. …）→ 不再加编号、不改名"""
    return bool(SELF_ORDER_RE.match((title or "").strip()))


def _num_key(num):
    parts = str(num or "").split(".")
    out = []
    for p in parts:
        if not p.isdigit():
            return None
        out.append(int(p))
    return tuple(out) if out else None


def html_text(raw):
    raw = re.sub(r"(?is)<(script|style)\b.*?</\1>", "", raw)
    raw = BLOCK_RE.sub("\n<", raw)
    raw = TAG_RE.sub("", raw)
    raw = _html.unescape(raw)
    raw = raw.replace("\u3000", " ")
    raw = re.sub(r"[ \t]*\n[ \t]*", "\n", raw)
    raw = re.sub(r"\n{2,}", "\n", raw)
    return raw.strip()


def _clean(s):
    s = TAG_RE.sub("", s)
    s = _html.unescape(s)
    return WS_RE.sub(" ", s).strip()


class _Norm:
    """去掉全部空白后的文本 + 回原坐标的映射，标题里带换行也能定位。"""

    def __init__(self, text):
        self.buf, self.map = [], []
        for i, ch in enumerate(text):
            if not ch.isspace() and ch != "\u3000":
                self.buf.append(ch)
                self.map.append(i)
        self.s = "".join(self.buf)

    def idx(self, orig_pos):
        lo = bisect.bisect_left(self.map, orig_pos)
        return lo


def doc_headings(raw):
    """(纯文本, [{'level','text','pos'}]) —— pos 是纯文本里的偏移"""
    text = html_text(raw)
    return text, _headings_from_text(raw, text)


def _headings_from_text(raw, text):
    """纯文本已算好时只扫标题标签（和 doc_headings 返回的列表一致）"""
    n = _Norm(text)
    out, cursor = [], 0
    for m in HEAD_RE.finditer(raw):
        name = _clean(m.group(2))
        if not name:
            continue
        nd = WS_RE.sub("", name)
        i = n.s.find(nd, cursor)
        if i < 0:
            i = n.s.find(nd)
        if i < 0:
            continue
        out.append({"level": int(m.group(1)), "text": name, "pos": n.map[i]})
        cursor = i + len(nd)
    return out


def find_book_file(book_dir, key, hint=""):
    """先找 Koodo 书库目录 <bookKey>.<ext>；没有就从 hint（books.db 里记的原书路径）找"""
    if book_dir and os.path.isdir(book_dir):
        for ext in (".epub", ".pdf", ".mobi", ".azw3", ".azw", ".txt"):
            p = os.path.join(book_dir, key + ext)
            if os.path.exists(p):
                return p
    if hint and os.path.exists(hint):
        return hint
    return None


def _local_name(tag):
    return tag.split("}", 1)[-1].split(":")[-1].lower()


def _read_rootfile(z):
    """META-INF/container.xml → 根 OPF 路径"""
    try:
        raw = z.read("META-INF/container.xml").decode("utf-8", "ignore")
    except Exception:
        return ""
    m = re.search(r"<rootfile[^>]*full-path\s*=\s*[\"']([^\"']+)[\"']", raw)
    return unquote(m.group(1)) if m else ""


def read_package(z):
    """读 EPUB 的包信息。按 container.xml 找根 OPF（合并本里才不会抓错子书），
    返回 {'opf','title','manifest','spine','nav_path','ncx_path'}；读不到就 None。
    """
    names = z.namelist()
    nameset = set(names)
    opf = _read_rootfile(z)
    if not opf or opf not in nameset:
        cands = [n for n in names if n.lower().endswith(".opf")]
        if not cands:
            return None
        # 没有 container.xml 时取最浅层的（合并本里根 OPF 最浅）
        opf = sorted(cands, key=lambda x: (x.count("/"), len(x)))[0]
    try:
        raw = z.read(opf).decode("utf-8", "ignore")
    except Exception:
        return None
    opf_dir = posixpath.dirname(opf)
    m = re.search(r"<dc:title[^>]*>(.*?)</dc:title>", raw, re.S | re.I)
    title = _clean(m.group(1)) if m else ""
    manifest = {}
    for m in re.finditer(r"<item\b[^>]*>", raw, re.I):
        tag = m.group(0)

        def attr(name, _t=tag):
            mm = re.search(r"\b" + name + r"\s*=\s*[\"']([^\"']*)[\"']", _t)
            return mm.group(1) if mm else ""

        iid = attr("id")
        if not iid:
            continue
        manifest[iid] = {"href": unquote(attr("href")), "media": attr("media-type").lower(),
                         "props": attr("properties").lower()}
    sm = re.search(r"<spine\b[^>]*>", raw, re.I)
    toc_id = ""
    if sm:
        tm = re.search(r"\btoc\s*=\s*[\"']([^\"']+)[\"']", sm.group(0))
        toc_id = tm.group(1) if tm else ""
    spine = []
    for sid in re.findall(r"<itemref\b[^>]*\bidref\s*=\s*[\"']([^\"']+)[\"']", raw, re.I):
        it = manifest.get(sid)
        if it:
            spine.append(posixpath.normpath(posixpath.join(opf_dir, it["href"])).lstrip("/"))

    def mk(i):
        if not i or i not in manifest:
            return ""
        return posixpath.normpath(posixpath.join(opf_dir, manifest[i]["href"])).lstrip("/")

    nav_id = next((i for i, it in manifest.items() if "nav" in it["props"].split()), "")
    if not nav_id:
        nav_id = next((i for i, it in manifest.items()
                       if it["href"].lower().endswith(("nav.xhtml", "nav.html", "toc.xhtml"))), "")
    ncx_id = toc_id if (toc_id in manifest and manifest[toc_id]["media"] in ("", "application/x-dtbncx+xml")) else ""
    if not ncx_id:
        ncx_id = next((i for i, it in manifest.items()
                       if it["media"] == "application/x-dtbncx+xml" or it["href"].lower().endswith(".ncx")), "")
    return {"opf": opf, "title": title, "manifest": manifest, "spine": spine,
            "nav_path": mk(nav_id), "ncx_path": mk(ncx_id)}


class _NavParser(HTMLParser):
    """抽 EPUB3 nav 里的条目：[(层级, 标题, href)]；没有链接的 span 分组标题也收。"""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.navs = []
        self.cur = None
        self.list_depth = 0
        self.in_a = False
        self.a_href = ""
        self.a_text = []
        self.in_span = False
        self.span_text = []
        self.li_pending = None

    def handle_starttag(self, tag, attrs):
        t = tag.lower()
        a = {k.lower(): (v or "") for k, v in attrs}
        if t == "nav":
            typ = a.get("epub:type", "") + " " + a.get("type", "")
            self.cur = {"type": typ.strip(), "id": a.get("id", ""),
                        "label": a.get("aria-label", ""), "items": []}
            self.navs.append(self.cur)
            self.list_depth = 0
            return
        if self.cur is None:
            return
        if t in ("ol", "ul"):
            self.list_depth += 1
        elif t == "li":
            self.li_pending = len(self.cur["items"])
        elif t == "a" and self.list_depth > 0:
            self.in_a = True
            self.a_href = a.get("href", "")
            self.a_text = []
        elif t == "span" and self.list_depth > 0 and self.li_pending is not None:
            # 无链接的一级 label 常见于分组标题：只有当前 li 还没有条目时才收
            if len(self.cur["items"]) == self.li_pending:
                self.in_span = True
                self.span_text = []

    def handle_endtag(self, tag):
        t = tag.lower()
        if self.cur is None:
            return
        if t == "nav":
            self.cur = None
            self.list_depth = 0
            return
        if t == "a" and self.in_a:
            label = _clean("".join(self.a_text))
            if label:
                self.cur["items"].append((self.list_depth, label, self.a_href))
            self.in_a = False
        elif t == "span" and self.in_span:
            label = _clean("".join(self.span_text))
            if label:
                self.cur["items"].append((self.list_depth, label, ""))
            self.in_span = False
        elif t in ("ol", "ul") and self.list_depth > 0:
            self.list_depth -= 1

    def handle_data(self, data):
        if self.in_a:
            self.a_text.append(data)
        elif self.in_span:
            self.span_text.append(data)


def parse_nav_html(raw):
    """EPUB3 nav.xhtml → [(层级, 标题, href)]；优先 epub:type=toc 的那个 nav。"""
    p = _NavParser()
    try:
        p.feed(raw)
    except Exception:
        pass
    picked = None
    for nv in p.navs:
        if "toc" in nv["type"].split():
            picked = nv
            break
    if picked is None:
        for nv in p.navs:
            if "landmark" not in nv["type"] and "page-list" not in nv["type"] and nv["items"]:
                picked = nv
                break
    if picked is None:
        for nv in p.navs:
            if nv["items"]:
                picked = nv
                break
    if picked is None:
        return [], {}
    return picked["items"], picked


def parse_ncx(xml_bytes):
    """navMap → [(层级, 标题, src)]；命名空间不敏感，坏 XML 尽量救一下"""
    items = []
    try:
        root = ET.fromstring(xml_bytes)
    except Exception:
        try:
            root = ET.fromstring(re.sub(rb"^\s*<\?xml[^>]*\?>", b"", xml_bytes))
        except Exception:
            return items
    nav = None
    for el in root.iter():
        if _local_name(el.tag) == "navmap":
            nav = el
            break
    if nav is None:
        return items

    def walk(el, level):
        for ch in list(el):
            if _local_name(ch.tag) != "navpoint":
                continue
            label, src = "", ""
            for c in ch.iter():
                lc = _local_name(c.tag)
                if lc == "navlabel" and not label:
                    for t in c.iter():
                        if _local_name(t.tag) == "text" and t.text:
                            label = _clean(t.text)
                            break
                elif lc == "content" and not src:
                    src = c.get("src") or ""
            if label:
                items.append((level, label, src))
            walk(ch, level + 1)

    walk(nav, 1)
    return items


def _doc_index(order, path):
    """zip 内路径 → spine 序号；大小写 / 目录层级不一致时按文件名再找一次"""
    if not path:
        return None
    if path in order:
        return order.index(path)
    low = path.lower()
    for i, o in enumerate(order):
        if o.lower() == low:
            return i
    base = posixpath.basename(path).lower()
    for i, o in enumerate(order):
        if posixpath.basename(o).lower() == base:
            return i
    return None


def _anchor_pos(raw, anchor):
    """锚点在纯文本里的偏移（和 h 标签定位同一坐标系）；找不到返回 None"""
    for a in (anchor, unquote(anchor)):
        if not a:
            continue
        m = re.search(r"(?:id|name)\s*=\s*[\"']" + re.escape(a) + r"[\"']", raw)
        if m:
            return len(html_text(raw[:m.start()]))
    return None


def build_toc_heads(z, items, base, order):
    """自带目录条目 [(层级, 标题, href)] → [(doc, pos, 层级, 标题)]。

    pos 是该锚点在 html_text 里的偏移。同一文档多条目录项却没锚点/锚点失效时：
    先按标题文本在文档里找（从上一位置往后），仍找不到就沿用上一位置。
    目录阅读顺序不必等于 spine 顺序（封面常被排到最后），所以不跨文档压平。
    """
    raw_cache = {}

    def get_raw(path):
        if path not in raw_cache:
            try:
                raw_cache[path] = z.read(path).decode("utf-8", "ignore")
            except Exception:
                raw_cache[path] = ""
        return raw_cache[path]

    resolved = []
    for lv, title, href in items:
        title = _clean(title or "")
        if not title:
            continue
        file_part, _, anchor = (href or "").partition("#")
        file_part = unquote(file_part.replace("\\", "/")).split("?")[0]
        path = posixpath.normpath(posixpath.join(base, file_part)).lstrip("/") if file_part else ""
        doc = _doc_index(order, path)
        if doc is None:
            continue
        pos = _anchor_pos(get_raw(order[doc]), anchor) if anchor else None
        resolved.append([doc, pos, lv, title])

    by_doc = defaultdict(list)
    for i, r in enumerate(resolved):
        by_doc[r[0]].append(i)
    for doc, idxs in by_doc.items():
        raw = get_raw(order[doc])
        norm_obj = None
        prev_pos = 0
        for i in idxs:
            r = resolved[i]
            pos = r[1]
            if pos is None and len(idxs) > 1:
                if norm_obj is None:
                    norm_obj = _Norm(html_text(raw))
                nd = WS_RE.sub("", r[3])
                start = norm_obj.idx(prev_pos) if prev_pos else 0
                k = norm_obj.s.find(nd, start) if nd else -1
                if k < 0 and nd:
                    k = norm_obj.s.find(nd)
                if k >= 0 and norm_obj.map[k] >= prev_pos:
                    pos = norm_obj.map[k]
            if pos is None:
                pos = prev_pos
            elif pos < prev_pos:
                pos = prev_pos
            r[1] = pos
            prev_pos = pos
    return [(r[0], r[1], r[2], r[3]) for r in resolved]


class Node:
    __slots__ = ("level", "title", "num", "rest", "doc", "pos", "parent",
                 "children", "recs", "idx", "file", "has_recs")

    def __init__(self, level, title, doc, pos):
        self.level, self.title, self.doc, self.pos = level, title, doc, pos
        n, rest = split_num(title)
        if n is None:
            ord_rest = strip_cn_ordinal(title)
            if ord_rest:
                rest = ord_rest
        else:
            rest = _strip_dup_serial(rest, n)
        self.num, self.rest = n, rest
        self.parent, self.children, self.recs = None, [], []
        self.idx, self.file, self.has_recs = 0, None, False

    def __repr__(self):
        return f"<Node L{self.level} {self.title!r}>"


_TOC_CN_NUM = "零一二两三四五六七八九十百"
_TOC_NUM_WORDS = {
    "zero": "0", "one": "1", "two": "2", "three": "3", "four": "4", "five": "5",
    "six": "6", "seven": "7", "eight": "8", "nine": "9", "ten": "10",
    "eleven": "11", "twelve": "12", "thirteen": "13", "fourteen": "14", "fifteen": "15",
    "sixteen": "16", "seventeen": "17", "eighteen": "18", "nineteen": "19", "twenty": "20",
}
_TOC_ROMAN = {"i": "1", "ii": "2", "iii": "3", "iv": "4", "v": "5", "vi": "6",
              "vii": "7", "viii": "8", "ix": "9", "x": "10"}
_TOC_TENS = {"twenty": 20, "thirty": 30, "forty": 40, "fifty": 50, "sixty": 60,
             "seventy": 70, "eighty": 80, "ninety": 90}
_TOC_UNITS = {"one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6,
              "seven": 7, "eight": 8, "nine": 9}
_TOC_TEENS = {"ten": 10, "eleven": 11, "twelve": 12, "thirteen": 13, "fourteen": 14,
              "fifteen": 15, "sixteen": 16, "seventeen": 17, "eighteen": 18, "nineteen": 19}
# 目录/版权/扉页这类「家具页」：目录项本身保留，但不再往它里面加正文标题
_TOC_FURNITURE = {
    "目录", "目錄", "总目录", "總目錄", "contents", "tableofcontents", "版权信息", "版权页",
    "版權信息", "版权申明", "copyright", "cover", "封面", "封底", "titlepage", "扉页",
    "書名頁", "书名页", "dedication", "献词", "题献", "alsoby", "版权", "coverpage",
}
_TOC_FURN_TOKENS = {
    "目录", "目錄", "总目录", "總目錄", "contents", "content", "table", "of", "版权信息",
    "版权页", "版權信息", "版权申明", "copyright", "cover", "封面", "封底", "titlepage",
    "title", "page", "扉页", "書名頁", "书名页", "dedication", "献词", "题献", "alsoby",
    "版权", "coverpage",
}
_TOC_CAP_RE = re.compile(
    r"^\s*[（(【\[]?\s*(?:表|圖|图|Figure|Fig\.?|Table|Tab\.?|Chart|Illustration|Map|Diagram|圖表|图表)"
    r"\s*[0-9０-９一二三四五六七八九十]", re.I)
_TOC_PREFIX_RE = re.compile(
    r"^(?:第[" + _TOC_CN_NUM + r"0-9０-９]+(?:部分|章|節|节|篇|部|卷|回|讲|講|课|課|单元|單元)"
    r"|(?:chapter|chap|ch|part|section|lesson|unit|lecture|book))", re.I)
_TOC_FOOT_RE = re.compile(r"[\[［【（(]\s*[0-9０-９]+\s*[\]］】）)]")


def _toc_norm(s):
    """比较用：小写、去脚注号 [12]、只留字母数字和汉字"""
    s = _TOC_FOOT_RE.sub("", (s or "").lower())
    return re.sub(r"[^0-9a-z\u00c0-\u024f\u2160-\u217f\u4e00-\u9fff]+", "", s)


def _toc_strip_numwords(rest):
    """'twentyoneandmore' → 'andmore'；不是英文数字词开头返回 None"""
    i, got = 0, False
    for word, val in list(_TOC_TEENS.items()) + list(_TOC_TENS.items()) + list(_TOC_UNITS.items()):
        if rest.startswith(word):
            i, got = len(word), True
            if val >= 20:
                for u2 in _TOC_UNITS:
                    if rest.startswith(u2, i):
                        i += len(u2)
                        break
            break
    return rest[i:] if got else None


def _toc_core(s):
    """去掉「第X章 / Chapter N / Part N」编号前缀后的比较串（判断章节名装饰用）"""
    raw = _TOC_FOOT_RE.sub("", (s or "").lower())
    c = re.sub(r"[^0-9a-z\u00c0-\u024f\u2160-\u217f\u4e00-\u9fff]+", "", raw)
    m = _TOC_PREFIX_RE.match(c)
    if m:
        rest = c[m.end():]
        if m.group(0).startswith("第"):
            c = rest
        else:
            mm = re.match(r"^([a-z]+|[0-9０-９]+)", rest)
            stripped = None
            if mm:
                if re.fullmatch(r"[0-9０-９]+", mm.group(1)) or mm.group(1) in _TOC_ROMAN or mm.group(1) in _TOC_NUM_WORDS:
                    stripped = rest[mm.end():]
                else:
                    sw = _toc_strip_numwords(rest)
                    if sw is not None:
                        stripped = sw
            if stripped is not None:
                c = stripped
    c2 = re.sub(r"^[0-9０-９]{1,3}(?=[^0-9０-９])", "", c)
    if c2 and len(c2) >= 2:
        c = c2
    return c


def _toc_is_bare_num(s):
    """标题只有序号（一 / 二 / 3 / IV / One）→ 不当小节标题"""
    raw = re.sub(r"\s+", "", (s or "")).strip("（）()[]【】.、")
    if not raw:
        return True
    if re.fullmatch(r"[0-9０-９]{1,3}", raw):
        return True
    if re.fullmatch(r"[" + _TOC_CN_NUM + r"]{1,2}", raw):
        return True
    if raw.lower() in _TOC_NUM_WORDS or raw.lower() in _TOC_ROMAN:
        return True
    return bool(re.fullmatch(r"[IVXLCDM]{1,7}", raw))


def _toc_is_furniture(s):
    if _toc_norm(s) in _TOC_FURNITURE:
        return True
    toks = re.findall(r"[a-z]+|[\u4e00-\u9fff]+", (s or "").lower())
    return bool(toks) and all(t in _TOC_FURN_TOKENS for t in toks)


def _merge_toc_headings(heads, book_title, raw_by_doc, cache):
    """把正文 h1~h4 标题并进书自带目录（nav/ncx），得到最小章节表。

    目录条目原样保留（章节准确）；只把「目录项覆盖范围内」的正文标题补成其子节点：
      - 按正文标题级别 h1→h4 逐级挂到父节点下面（缺级自动补）；
      - 与所在/紧邻目录项（含祖先）同名的标题是章节名装饰（如「— CHAPTER ONE —」+「The Boy Who Lived」），跳过；
      - 跳过 h5/h6（图表题注）、目录/版权/扉页等家具页、纯序号标题（一 / 1）；
      - 目录项本身是家具页时，它范围内不加标题。
    返回 [(doc, pos, level, title)]；目录项顺序不变，新增标题紧跟其父目录项。
    """
    if not heads:
        return heads
    hs_by_doc = {}
    for di, raw in raw_by_doc.items():
        hs_by_doc[di] = _headings_from_text(raw, cache.get(di) or html_text(raw))

    tkeys = sorted((h[0], h[1], i) for i, h in enumerate(heads))
    btok = set(re.findall(r"[a-z]{2,}", (book_title or "").lower()))
    stack, anc = [], []
    for i, h in enumerate(heads):
        lv = h[2]
        while stack and heads[stack[-1]][2] >= lv:
            stack.pop()
        anc.append(list(stack))
        stack.append(i)
    tcore = [_toc_core(h[3]) for h in heads]
    tkey = [_toc_norm(h[3]) for h in heads]
    # 同一锚点的目录项（Calibre 的 sigil_toc_id 常把「第X讲」和它第一个小节指向同一个锚点）
    by_anchor = defaultdict(list)
    doc_tkey = defaultdict(set)
    doc_tcore = defaultdict(set)
    for i, h in enumerate(heads):
        by_anchor[(h[0], h[1])].append(i)
        doc_tkey[h[0]].add(tkey[i])
        if tcore[i]:
            doc_tcore[h[0]].add(tcore[i])

    attached = defaultdict(list)
    added_seen = defaultdict(set)
    for di in sorted(hs_by_doc):
        for h in hs_by_doc[di]:
            if h["level"] >= 5:
                continue
            txt = h["text"]
            k = _toc_norm(txt)
            if not k or len(k) <= 1:
                continue
            # 1~3 个拉丁字母的短词（BY / SOS / A / Now / Tea…）多是装饰或索引字母
            if re.fullmatch(r"[A-Za-z]{1,3}", txt.strip()):
                continue
            if _TOC_CAP_RE.match(txt) or _toc_is_bare_num(txt) or len(txt) > 60:
                continue
            if k in _TOC_FURNITURE or _toc_is_furniture(txt):
                continue
            hc = _toc_core(txt)
            if not hc:
                continue
            jr = bisect.bisect_right(tkeys, (di, h["pos"], 10 ** 9))
            j = jr - 1
            if j < 0:
                continue
            ti = tkeys[j][2]
            if _toc_is_furniture(heads[ti][3]):
                continue
            # 与本文档里任一目录项同名/同核 → 是那一条的章节名（锚点常落在标题中间），不重复加
            if k in doc_tkey[di] or hc in doc_tcore[di]:
                continue
            cands = [ti] + anc[ti]
            if jr < len(tkeys):
                tn = tkeys[jr][2]
                cands += [tn] + anc[tn] + by_anchor[(heads[tn][0], heads[tn][1])]
            dup = False
            for ci in cands:
                cc = tcore[ci]
                if not cc:
                    continue
                if k == tkey[ci] or hc == cc or (len(hc) >= 3 and hc in cc) or (len(cc) >= 3 and cc in hc):
                    dup = True
                    break
            # 与目录项同位置且标题是它名字的截短（「后记」vs「后记 顺天才能改命」）→ 装饰
            if not dup and len(hc) >= 2 and any(
                    tcore[ci] and (di, h["pos"]) == (heads[ci][0], heads[ci][1]) and
                    (hc in tcore[ci] or tcore[ci] in hc) for ci in cands):
                dup = True
            if dup:
                continue
            toks = re.findall(r"[a-z]{2,}", txt.lower())
            if btok and toks and len(toks) <= 3 and all(t in btok for t in toks):
                continue
            # 同一父节点下同名标题只留第一条（书里重复的「聚焦」「蒙格語錄」小栏目、重复的「幕间」）
            seen = added_seen[ti]
            if k in seen or hc in seen:
                continue
            seen.add(k)
            seen.add(hc)
            attached[ti].append((di, h["pos"], h["level"], txt))

    out = []
    for i, h in enumerate(heads):
        out.append(h)
        lst = attached.get(i)
        if not lst:
            continue
        lst.sort(key=lambda x: (x[0], x[1]))
        st = []
        for (di, pos, r, title) in lst:
            while st and st[-1][0] >= r:
                st.pop()
            lv = (st[-1][1] if st else h[2]) + 1
            st.append((r, lv))
            out.append((di, pos, lv, title))
    return out


_PDF_WARNED = set()


def _no_window():
    return 0x08000000 if os.name == "nt" else 0


_CALIBRE_CACHE = {}


def calibre_tool(name):
    """找 Calibre 的附属命令（pdftohtml / ebook-convert）。返回路径或 None"""
    if name in _CALIBRE_CACHE:
        return _CALIBRE_CACHE[name]
    cands = []
    if name == "pdftohtml":
        try:
            from calibre.ebooks.pdf.pdftohtml import PDFTOHTML
            cands.append(PDFTOHTML)
        except Exception:
            pass
    exe = os.path.abspath(sys.executable or "")
    exe_dir = os.path.dirname(exe)
    ext = ".exe" if os.name == "nt" else ""
    if "calibre" in exe.lower():
        if name == "ebook-convert":
            cands.append(os.path.join(exe_dir, "ebook-convert" + ext))
        elif name == "pdftohtml":
            cands.append(os.path.join(exe_dir, "app", "bin", "pdftohtml" + ext))
    w = shutil.which(name)
    if w:
        cands.append(w)
    if os.name == "nt":
        for base in (r"C:\Program Files\Calibre2", r"C:\Program Files (x86)\Calibre2",
                     os.path.expandvars(r"%LOCALAPPDATA%\Programs\Calibre2")):
            if name == "ebook-convert":
                cands.append(os.path.join(base, "ebook-convert.exe"))
            elif name == "pdftohtml":
                cands.append(os.path.join(base, "app", "bin", "pdftohtml.exe"))
    else:
        cands += ["/opt/calibre/" + name,
                  "/Applications/calibre.app/Contents/MacOS/" + name]
    for c in cands:
        if c and os.path.exists(c):
            _CALIBRE_CACHE[name] = c
            return c
    _CALIBRE_CACHE[name] = None
    return None


def pdf_outline_poppler(path):
    """Calibre 自带 pdftohtml 只转第 1 页，输出 XML 末尾就带全书 <outline>。
    返回 [(level, title, page)]；拿不到返回 []。"""
    exe = calibre_tool("pdftohtml")
    if not exe:
        return []
    try:
        with tempfile.TemporaryDirectory(prefix="koodo2ob-pdf-") as td:
            out = os.path.join(td, "toc.xml")
            subprocess.run([exe, "-xml", "-i", "-q", "-f", "1", "-l", "1", path, out],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                           timeout=45, creationflags=_no_window())
            if not os.path.exists(out):
                return []
            root = ET.parse(out).getroot()
    except Exception:
        return []
    ol = root.find("outline")
    if ol is None:
        return []
    res = []

    def add_item(el, lv):
        t = _clean("".join(el.itertext()))
        try:
            pg = int(el.get("page") or 0)
        except (TypeError, ValueError):
            pg = 0
        if t:
            res.append((lv, t, pg))

    def walk(node, lv):
        for el in node:
            if el.tag == "item":
                add_item(el, lv)
            elif el.tag == "outline":
                walk(el, lv + 1)

    for el in ol:
        if el.tag == "item":
            add_item(el, 1)
        elif el.tag == "outline":
            walk(el, 2)
    return res


def load_pdf_toc(path):
    """PDF：优先用 Calibre（poppler）取内嵌书签，没有 Calibre 再退回 PyMuPDF。
    页号直接当「文档序号」，节内位置恒为 0 —— 和 epub 的 (doc, pos) 同构。"""
    heads = []
    for lv, title, pg in pdf_outline_poppler(path):
        lv = max(1, min(6, int(lv)))
        pg = max(0, int(pg))
        heads.append((pg, 0, lv, title))
    if not heads and pymupdf is not None:
        try:
            doc = pymupdf.open(path)
            try:
                raw = doc.get_toc(simple=True)
            finally:
                doc.close()
            for item in raw or []:
                if len(item) < 3:
                    continue
                lv, title, pg = item[0], _clean(str(item[1])), item[2]
                if not title:
                    continue
                try:
                    lv = max(1, min(6, int(lv)))
                    pg = max(0, int(pg))
                except (TypeError, ValueError):
                    continue
                heads.append((pg, 0, lv, title))
        except Exception:
            pass
    if not heads:
        if "pdf" not in _PDF_WARNED:
            _PDF_WARNED.add("pdf")
            print("[!] 这本 PDF 没有书签，或没有可用的 Calibre / PyMuPDF；退回按 Koodo 章节分组")
        return None
    return {"order": [], "heads": heads, "cache": {}, "title": "",
            "path": path, "from": "pdf"}


def _cache_dir():
    """mobi/azw3 转 epub 的缓存目录（跨进程复用）。

    calibre-debug 会把 tempfile.gettempdir() 指到「本次运行专属」的临时目录
    （如 ...\\Temp\\calibre-xxxx，进程退出即删），拿它当缓存目录等于每次都要重转；
    这里直接读环境变量里的系统临时目录（TEMP/TMP/TMPDIR）。
    """
    base = ""
    for k in ("TEMP", "TMP", "TMPDIR"):
        v = os.environ.get(k) or ""
        if not v or not os.path.isdir(v):
            continue
        nm = os.path.basename(os.path.normpath(v)).lower()
        if nm.startswith("calibre"):      # Calibre 自己改过的单次运行临时目录，不能用来缓存
            continue
        base = v
        break
    if not base:
        base = os.path.join(os.path.expanduser("~"), ".cache")
    return os.path.join(base, "koodo2ob-cache")


def _cache_prune(cdir, keep_name, max_age_days=30, max_bytes=800 * 1024 * 1024):
    """清理转换缓存：超过 max_age_days 的删掉；总大小超过 max_bytes 时从最旧的开始删（保留当前文件）。"""
    try:
        items = []
        total = 0
        for fn in os.listdir(cdir):
            fp = os.path.join(cdir, fn)
            try:
                st = os.stat(fp)
            except OSError:
                continue
            if not os.path.isfile(fp):
                continue
            items.append((st.st_mtime, st.st_size, fn))
            total += st.st_size
        items.sort()                      # 旧的在前
        now = time.time()
        for mt, size, fn in items:
            if fn == keep_name:
                continue
            if now - mt > max_age_days * 86400 or total > max_bytes:
                try:
                    os.remove(os.path.join(cdir, fn))
                    total -= size
                except OSError:
                    pass
    except OSError:
        pass


def convert_to_epub(path):
    """mobi / azw3 → 缓存目录里的 epub（按路径+大小+修改时间缓存），不碰 Koodo 书库"""
    exe = calibre_tool("ebook-convert")
    if not exe:
        print("[!] 没找到 Calibre 的 ebook-convert，mobi/azw3 读不了目录")
        return None
    try:
        st = os.stat(path)
    except OSError:
        return None
    cdir = _cache_dir()
    try:
        os.makedirs(cdir, exist_ok=True)
    except OSError:
        return None
    tag = hashlib.sha1(os.path.abspath(path).encode("utf-8", "replace")).hexdigest()[:10]
    name = f"k-{tag}-{st.st_size}-{int(st.st_mtime)}.epub"
    out = os.path.join(cdir, name)
    if os.path.exists(out) and zipfile.is_zipfile(out):
        return out
    # 先写临时文件，成功后再原子改名（两个进程同时转换同一本也不会互相写坏）
    tmp = os.path.join(cdir, f".tmp-{tag}-{os.getpid()}-{int(time.time() * 1000)}.epub")
    try:
        r = subprocess.run([exe, path, tmp], stdout=subprocess.DEVNULL,
                           stderr=subprocess.PIPE, stdin=subprocess.DEVNULL, timeout=600,
                           creationflags=_no_window())
    except Exception as e:
        print(f"[!] 转 epub 失败（{os.path.basename(path)}）：{e}")
        try:
            os.remove(tmp)
        except OSError:
            pass
        return None
    if r.returncode != 0 or not os.path.exists(tmp) or not zipfile.is_zipfile(tmp):
        print(f"[!] 转 epub 失败（{os.path.basename(path)}）："
              f"{r.stderr.decode('utf-8', 'ignore')[:160]}")
        try:
            os.remove(tmp)
        except OSError:
            pass
        return None
    try:
        os.replace(tmp, out)
    except OSError:
        # 改名失败（如另一进程刚写好同名文件 / 杀软占用）：缓存已存在就用缓存，否则退回临时文件
        if os.path.exists(out) and zipfile.is_zipfile(out):
            try:
                os.remove(tmp)
            except OSError:
                pass
            return out
        return tmp if os.path.exists(tmp) else None
    _cache_prune(cdir, name)
    return out


def load_epub_toc(path):
    """目录来源与 Koodo（epub.js）一致：nav → ncx → 正文 h1~h6 兜底。

    nav 只有 1 条（常见于只写了个书名/封面的坏 nav）时也退回 ncx。
    """
    try:
        z = zipfile.ZipFile(path)
    except Exception:
        return None
    try:
        pkg = read_package(z)
        if not pkg:
            return None
        order = pkg["spine"]
        names = set(z.namelist())
        heads, kind, cache = [], "h", {}
        toc_heads = None
        # 1) EPUB3 nav（先读出来，和 ncx 比较一下）
        nav_items = []
        if pkg["nav_path"] and pkg["nav_path"] in names:
            try:
                raw = z.read(pkg["nav_path"]).decode("utf-8", "ignore")
                nav_items, _meta = parse_nav_html(raw)
            except Exception:
                nav_items = []
        # 2) EPUB2 ncx
        ncx_items = []
        if pkg["ncx_path"] and pkg["ncx_path"] in names:
            try:
                ncx_items = parse_ncx(z.read(pkg["ncx_path"]))
            except Exception:
                ncx_items = []
        # nav 残缺（合集只写一册 / 只写一层，条目远少于 ncx）时改用 ncx
        if nav_items and ncx_items and len(ncx_items) >= 8 and len(ncx_items) >= 2 * len(nav_items):
            nav_items = []
        if nav_items and len(nav_items) >= 2:
            heads = build_toc_heads(z, nav_items, posixpath.dirname(pkg["nav_path"]), order)
            if heads:
                kind = "nav"
        if not heads and ncx_items:
            heads = build_toc_heads(z, ncx_items, posixpath.dirname(pkg["ncx_path"]), order)
            if heads:
                kind = "ncx"
        if heads:
            raws = {}
            for di, href in enumerate(order):
                if href not in names:
                    continue
                try:
                    raw = z.read(href).decode("utf-8", "ignore")
                except Exception:
                    continue
                raws[di] = raw
                cache[di] = html_text(raw)
            toc_heads = list(heads)
            if kind in ("nav", "ncx"):
                try:
                    heads = _merge_toc_headings(heads, pkg["title"], raws, cache)
                except Exception:
                    heads = toc_heads
        else:
            # 3) 兜底：正文标题
            prev_doc = None
            for di, href in enumerate(order):
                if href not in names:
                    continue
                try:
                    raw = z.read(href).decode("utf-8", "ignore")
                except Exception:
                    continue
                text, hs = doc_headings(raw)
                cache[di] = text
                for h in hs:
                    # 跨文档的首标题和上一条同级同名 → 多半是页眉/书名重复，跳过
                    if (heads and di != prev_doc and heads[-1][2] == h["level"]
                            and heads[-1][3] == h["text"] and heads[-1][0] == prev_doc):
                        continue
                    heads.append((di, h["pos"], h["level"], h["text"]))
                prev_doc = di
        if not heads:
            return None
        return {"order": order, "heads": heads, "cache": cache,
                "title": pkg["title"], "path": path, "from": kind,
                "toc_heads": toc_heads if toc_heads is not None else list(heads)}
    finally:
        z.close()


def load_toc(book_dir, key, hint=""):
    """返回 {'order','heads','cache','title'}；拿不到就 None"""
    path = find_book_file(book_dir, key, hint)
    if not path:
        return None
    low = path.lower()
    if low.endswith(".epub"):
        return load_epub_toc(path)
    if low.endswith(".pdf"):
        return load_pdf_toc(path)
    if low.endswith((".mobi", ".azw3", ".azw")):
        ep = convert_to_epub(path)
        if ep:
            toc = load_epub_toc(ep)
            if toc:
                # 转换出来的 EPUB 文档编号与 Koodo 读到的不一致：落位时允许按正文全文找
                toc["converted"] = True
            return toc
        return None
    return None


def build_nodes(toc):
    """层级树 + 平铺表"""
    flat, roots, stack = [], [], []
    for doc, pos, level, title in toc["heads"]:
        n = Node(level, title, doc, pos)
        while stack and stack[-1].level >= level:
            stack.pop()
        if stack:
            n.parent = stack[-1]
            stack[-1].children.append(n)
        else:
            roots.append(n)
        stack.append(n)
        flat.append(n)
    return roots, flat


def _node_at(flat, by_doc, gkeys, nflat, doc, pos):
    """(doc, pos) → 该文档里位置在它之前、最近的目录节点"""
    nodes = by_doc.get(doc)
    if nodes:
        j = bisect.bisect_right(nodes, (pos, nflat)) - 1
        if j >= 0:
            return flat[nodes[j][1]]
        jj = bisect.bisect_left(gkeys, (doc, -1, -1)) - 1
        return flat[gkeys[jj][2]] if jj >= 0 else flat[0]
    jj = bisect.bisect_right(gkeys, (doc, pos, nflat)) - 1
    return flat[gkeys[jj][2]] if jj >= 0 else flat[0]


def _find_text_any_doc(texts, needle, rec, flat, by_doc, gkeys, nflat, limit=8):
    """在转换出来的 EPUB 全部文档里按正文文字找标注位置（文档编号与 Koodo 对不上时用）。

    命中多处时优先挑「所在目录节点或其祖先标题 == Koodo 记录的 chapter」的那处；都不匹配取第一处。
    """
    probes = [needle]
    if len(needle) > 12:
        probes.append(needle[:12])
    hits = []
    for probe in probes:
        if not probe:
            continue
        for di in sorted(texts):
            i = texts[di].s.find(probe)
            if i >= 0:
                hits.append((di, texts[di].map[i]))
                if len(hits) >= limit:
                    break
        if hits:
            break
    if not hits:
        return None
    if len(hits) == 1:
        return hits[0]
    ch = WS_RE.sub("", rec.get("chapter") or "").lower()
    if ch:
        for di, pos in hits:
            cur = _node_at(flat, by_doc, gkeys, nflat, di, pos)
            guard = 0
            while cur is not None and guard < 50:
                if WS_RE.sub("", cur.title or "").lower() == ch:
                    return (di, pos)
                cur = cur.parent
                guard += 1
    return hits[0]


def assign_records(flat, toc, recs):
    """把每条标注挂到具体小节；返回 (命中数, 没落位的列表)

    按「文档」分组各自二分：取同一文档里位置在标注之前、最近的那个目录项；
    同位置取最后一条（最深的那个小节）。标注在本文档第一条目录项之前 → 归
    上一个目录项；本文档没有目录项 → 按全局 (doc, pos) 找前驱。
    docCfi 比 chapterIndex 准（两者偶尔对不上），优先用 docCfi。

    azw3 / mobi 是 ebook-convert 现转的临时 EPUB：Koodo 记录的 chapterDocIndex
    是它自己解析的文档号，和转出来的 EPUB 文档编号对不上，直接按正文文字全文找。
    """
    texts = {di: _Norm(t) for di, t in toc["cache"].items()}
    by_doc = defaultdict(list)
    for idx, n in enumerate(flat):
        by_doc[n.doc].append((n.pos, idx))
    for d in by_doc:
        by_doc[d].sort()
    gkeys = sorted((n.doc, n.pos, idx) for idx, n in enumerate(flat))
    nflat = len(flat)
    converted = bool(toc.get("converted"))
    hit, miss = 0, []
    for r in recs:
        needle = WS_RE.sub("", r["text"])
        if not needle:
            miss.append(r)
            continue
        placed = None
        if converted:
            placed = _find_text_any_doc(texts, needle, r, flat, by_doc, gkeys, nflat)
        else:
            orders = (r.get("docCfi"), r.get("chapterIndex"))
            for di in orders:
                if di in texts:
                    i = texts[di].s.find(needle)
                    if i >= 0:
                        placed = (di, texts[di].map[i])
                        break
            if placed is None and len(needle) > 12:
                short = needle[:12]
                for di in orders:
                    if di in texts:
                        i = texts[di].s.find(short)
                        if i >= 0:
                            placed = (di, texts[di].map[i])
                            break
        if placed is None:
            miss.append(r)
            continue
        doc, pos = placed
        r["_doc"] = doc
        node = _node_at(flat, by_doc, gkeys, nflat, doc, pos)
        node.recs.append(r)
        hit += 1
    return hit, miss


def assign_pdf_records(flat, recs):
    """PDF 落位：先按 chapter 标题对目录，对不上再按页码落在哪一节。

    Koodo 对 PDF 的 chapter 字段就是它读到的 outline 标题，和 pymupdf 的
    get_toc() 文本基本一字不差，所以标题比对是主路径；
    页码只是兜底（不同 PDF 的页码基准偶尔差一页）。
    """
    by_title = defaultdict(list)
    for n in flat:
        by_title[WS_RE.sub("", n.title).lower()].append(n)
    ordered = sorted(flat, key=lambda n: (n.doc, n.pos))
    pages = [n.doc for n in ordered]

    hit, miss = 0, []
    for r in recs:
        ch = WS_RE.sub("", (r.get("chapter") or "")).lower()
        page = r.get("page")
        node = None
        cands = by_title.get(ch) if ch else None
        if cands:
            # 同名小节有好几个时，取页码最近的那个
            node = cands[0] if len(cands) == 1 else min(
                cands, key=lambda n: abs(n.doc - (page if page is not None else n.doc)))
        if node is None and page is not None and ordered:
            j = bisect.bisect_right(pages, page) - 1
            node = ordered[max(0, j)]
        if node is None:
            miss.append(r)
            continue
        node.recs.append(r)
        hit += 1
    return hit, miss


CJK_RE = re.compile(r"[\u4e00-\u9fff]")


def _int_lead(num):
    m = re.match(r"\d+", str(num or ""))
    return int(m.group(0)) if m else None


def number_nodes(roots):
    """给节点编号（文件名前缀用，保证同层级编号严格顺延、按文件名排序与目录树阅读顺序一致）。

    1) 标题自带编号的（第X章/讲/节/部分/篇/卷/单元、Chapter N、1.2、01 xxx…）先用书里的号；
       同层级里如果后面的号 <= 前一个（比如章末「第1章概要」解析出的 1 排到 1.6 后面）→ 作废重排；
    2) 「含汉字」且不是自排序标题（A篇 / B篇 / Part I / SECTION A 这类原样保留）的没号节点自动补号：
       * 正式章节之前：顶层 0、0.1、0.2…；挂在已编号父节点下的用 父号.1、父号.2…；
       * 同层级接在上一个编号后面顺延（4.6 之后是 4.7；独立整数系列 8 之后是 9）；
       * 整本书正式章节之后（后记 / 参考文献…）：接着最后一个章节号顺延（10 之后 11、12…）；
       * 同层级两个带号节点之间插入的：接在前一个号后面（1.1，不撞后面的 2）；
       * 整本书都没有带号节点时：顶层按 0、0.1、0.2… 顺排；
    3) 纯英文等不含汉字的无号标题保持不编号（Part I / SECTION A 之类原样）。
    """
    def has_cjk(n):
        return bool(CJK_RE.search(n.title or ""))

    # ---- 1) 同层级显式编号校验：必须严格递增，否则作废当没号
    def validate(ch):
        prev = None
        for c in ch:
            if c.num is not None:
                k = _num_key(c.num)
                if k is None or (prev is not None and k <= prev):
                    c.num = None
                else:
                    prev = k
            if c.children:
                validate(c.children)

    validate(roots)

    # ---- 预计算先序序号 / 正式章节范围
    pre = []

    def collect(n):
        pre.append(n)
        for c in n.children:
            collect(c)

    for r in roots:
        collect(r)
    pre_pos = {id(n): i for i, n in enumerate(pre)}
    formal_idx = [i for i, n in enumerate(pre) if n.num is not None]
    last_f = formal_idx[-1] if formal_idx else -1
    last_formal_num = pre[last_f].num if last_f >= 0 else None

    def assign(ch, pnum, is_root):
        prev = None            # 上一个分到号的兄弟编号
        front_k, front_first = 0, False
        after_cont = None
        for i, c in enumerate(ch):
            if c.num is not None:
                prev = c.num
                continue
            if not has_cjk(c) or is_self_ordered_title(c.title):
                continue
            if is_root:
                if last_f >= 0 and pre_pos[id(c)] > last_f:
                    # 整本书正式章节之后（后记 / 参考文献…）：接着最后一个章节号顺延
                    if after_cont is None:
                        after_cont = (_int_lead(last_formal_num) or 0) + 1
                    c.num = str(after_cont)
                    after_cont += 1
                elif not front_first:
                    front_first, front_k = True, 1
                    c.num = "0"
                else:
                    c.num = f"0.{front_k}"
                    front_k += 1
                prev = c.num
                continue
            if prev is None:
                # 本层第一个带号节点之前：挂在已编号父节点下用 父号.1…；否则 0 / 0.1…
                if pnum is not None:
                    front_k += 1
                    c.num = f"{pnum}.{front_k}"
                elif not front_first:
                    front_first, front_k = True, 1
                    c.num = "0"
                else:
                    c.num = f"0.{front_k}"
                    front_k += 1
                prev = c.num
                continue
            # 接在上一个编号后面顺延
            cand = None
            if pnum is not None and prev.startswith(pnum + "."):
                comps = prev[len(pnum) + 1:].split(".")
                if comps and comps[-1].isdigit():
                    cand = f"{pnum}.{int(comps[-1]) + 1}"
            if cand is None:
                cand = str((_int_lead(prev) or 0) + 1)
            # 后面紧跟着的显式编号若会撞号/更小 → 改成挂在 prev 下面（1.1 / 1.1.1）
            nxt = next((x for x in ch[i + 1:] if x.num is not None), None)
            if nxt is not None:
                nk, ck = _num_key(nxt.num), _num_key(cand)
                if nk is not None and ck is not None and ck >= nk:
                    cand = f"{prev}.1"
                    for k in range(1, 100):
                        cand2 = f"{prev}.{k}"
                        ck2 = _num_key(cand2)
                        if ck2 is None or ck2 < nk:
                            cand = cand2
                            break
            c.num = cand
            prev = c.num
        for c in ch:
            assign(c.children, c.num, False)

    assign(roots, None, True)

    def rec_marks(n):
        n.has_recs = bool(n.recs)
        for c in n.children:
            rec_marks(c)
            if c.has_recs:
                n.has_recs = True

    for r in roots:
        rec_marks(r)


def index_nodes(roots):
    """给每个节点一个显示行号（菜单里选章用）"""
    flat = []
    for r in roots:
        _walk_idx(r, flat)
    return flat


def _walk_idx(n, flat):
    n.idx = len(flat) + 1
    flat.append(n)
    for c in n.children:
        _walk_idx(c, flat)


# ---------------------------------------------------------------- 二次高亮

# 一次 / 二次 / 三次标注的默认样式顺序：同区间叠层时按这个决定外→内（背景高亮最外，波浪线最内）
_STYLE_RANK = {"background": 0, "underline": 1, "wavy": 2, "strikethrough": 3}


def style_roles(cfg):
    """三层标注角色：1=字体颜色（块级语义标签，不包内联符号）/ 2=Obsidian 高亮 ==圆点…== / 3=加粗 **…**。

    默认 color_style=background → 1，mark_style=underline → 2，剩下的 wavy → 3（暂定固定：波浪线=三次标注=加粗）。
    """
    valid = ("background", "underline", "wavy")
    l1 = str(cfg.get("color_style") or "background").lower()
    l2 = str(cfg.get("mark_style") or "underline").lower()
    l1 = l1 if l1 in valid else ""
    l2 = l2 if l2 in valid else ""
    used = {x for x in (l1, l2) if x}
    rest = [x for x in ("wavy", "underline", "background") if x not in used]
    l3 = rest[0] if rest else "wavy"
    return l1, l2, l3


def layer_of(style, cfg):
    """该样式对应的叠加层级：1/2/3，其它（删除线等）返回 0（不参与叠加包装）。"""
    st = _norm_style(style)
    l1, l2, l3 = style_roles(cfg)
    if st == l3:
        return 3
    if st == l2:
        return 2
    if st == l1:
        return 1
    return 0


def _valid_span(r):
    s, e = r.get("start"), r.get("end")
    return isinstance(s, int) and isinstance(e, int) and e > s


def _same_doc(a, b):
    da, db = a.get("_doc"), b.get("_doc")
    return not (da is not None and db is not None and da != db)


def contains(a, b):
    """a 是否包住 b（b 是 a 的子/孙级叠加标注）。

    优先用 range.characterRange 的字符偏移判断（同一文档内绝对偏移）；
    同区间但样式不同按层级 背景高亮→横线→波浪线 排外→内；同区间同样式视为重复记录、互不包含。
    没有有效 offset 的旧记录退回「文本互相包含」的旧判断。
    """
    if a is b:
        return False
    if not _same_doc(a, b):
        return False
    at = (a.get("text") or "").strip()
    bt = (b.get("text") or "").strip()
    if _valid_span(a) and _valid_span(b):
        sa, ea = a["start"], a["end"]
        sb, eb = b["start"], b["end"]
        la, lb = ea - sa, eb - sb
        if la == lb:
            if sa != sb or ea != eb:
                return False
            if _norm_style(a.get("style")) == _norm_style(b.get("style")):
                return False
            if len(bt) < 2:
                return False
            if at and bt and bt not in at and at not in bt:
                return False
            ra = _STYLE_RANK.get(_norm_style(a.get("style")), 9)
            rb = _STYLE_RANK.get(_norm_style(b.get("style")), 9)
            if ra == rb:
                return str(a.get("key") or "") < str(b.get("key") or "")
            return ra < rb
        if la < lb:
            return False
        if not (sa <= sb and eb <= ea):
            return False
        if len(bt) < 2 or bt == at:
            return False
        return bt in at
    # 旧记录：没有有效 range 时沿用文本包含判断
    if (a.get("end", 0) - a.get("start", 0)) <= (b.get("end", 0) - b.get("start", 0)):
        return False
    if not (a["start"] - TOL <= b["start"] and b["end"] <= a["end"] + TOL):
        return False
    return len(bt) >= 2 and bt in at and bt != at


def build_tree(recs):
    """按包含关系把标注组织成多叉树（支持任意层级的叠加标注）。返回 (roots, children)。

    children: {父 key: [直接子标注]}；孙级及更深在各自父下面，用 descendant_recs 取全部后代。
    """
    parent_of = {}
    for b in recs:
        cands = [a for a in recs if a is not b and contains(a, b)]
        if cands:
            parent_of[b["key"]] = min(
                cands,
                key=lambda a: (
                    (a.get("end", 0) - a.get("start", 0)),
                    -_STYLE_RANK.get(_norm_style(a.get("style")), 9) if _valid_span(a) else 0,
                    -len(str(a.get("key") or "")),
                ),
            )
    children = defaultdict(list)
    for b in recs:
        p = parent_of.get(b["key"])
        if p:
            children[p["key"]].append(b)
    roots = [r for r in recs if r["key"] not in parent_of]
    return roots, children


def descendant_recs(children, root_key):
    """children 映射里 root_key 的全部后代标注（含孙级及更深），按阅读顺序（start, end）。"""
    out, stack = [], list(children.get(root_key, []))
    while stack:
        x = stack.pop(0)
        out.append(x)
        stack = list(children.get(x.get("key"), [])) + stack
    out.sort(key=lambda r: (r.get("start", 0), r.get("end", 0)))
    return out


def find_occurrence(hay, needle, approx):
    idxs, i = [], hay.find(needle)
    while i != -1:
        idxs.append(i)
        i = hay.find(needle, i + 1)
    if not idxs:
        return -1
    return min(idxs, key=lambda x: abs(x - approx))


def mark_wrap(s, cfg):
    """二次高亮的外壳：原生 == 还是行内 <mark>"""
    if (cfg.get("nested_mark") or "==").lower() == "mark":
        return f"<mark>{s}</mark>"
    return f"=={s}=="


def _kid_offsets(base, root, kid, root_spot=0):
    """把子/孙标注的绝对 characterRange 换成本段引文里的局部区间 (s, e)；换算不准就用文本查找兜底。"""
    seg = (kid.get("text") or "").strip()
    if not seg or not base:
        return None
    L = len(base)
    ds, de = kid.get("start"), kid.get("end")
    rs = root.get("start")
    if isinstance(ds, int) and isinstance(de, int) and isinstance(rs, int) and de > ds:
        ls, le = ds - rs - root_spot, de - rs - root_spot
        if 0 <= ls < le <= L:
            piece = base[ls:le]
            if piece == seg or piece.strip() == seg:
                return ls, le
        approx = ls
    else:
        approx = 0
    off = find_occurrence(base, seg, approx)
    if off < 0:
        return None
    return off, off + len(seg)


def wrap_annotations(text, rec, kids, cfg):
    """把一条主标注的引文按叠加层级套上内联符号（支持三次及更深层叠）。

    角色（style_roles）：1=字体颜色（块级语义标签，引文本身不包内联符号）；2=Obsidian 高亮 ==圆点…==；3=加粗 **…**。
    默认：背景高亮 > 横线 > 波浪线 = 字体颜色（整块） > 二次高亮 == == > 三次加粗 ** **。
    子/孙标注按 characterRange 相对主标注的局部偏移切段，边界扫描保证嵌套正确、部分交叠也能拆成合法 Markdown。
    孤立的横线 / 波浪线主标注（自己就是最外层）：整段引文包一层 ==圆点…== / **…**。
    """
    if not text:
        return text
    L = len(text)
    l1, l2, l3 = style_roles(cfg)
    root_style = _norm_style(rec.get("style"))
    root_layer = layer_of(root_style, cfg)
    spans = []
    # 主标注自己是二次/三次（没有更高一层的父标注）：整段套壳
    if root_layer == 2 and root_style != l1:
        spans.append({"s": 0, "e": L, "level": 2, "dot": highlight_dot_for(root_style, rec.get("color")), "root": True})
    elif root_layer == 3 and root_style != l1:
        spans.append({"s": 0, "e": L, "level": 3, "dot": "", "root": True})
    raw = rec.get("text") or ""
    root_spot = raw.find(text) if raw else 0
    if root_spot < 0:
        root_spot = 0
    for kid in kids or []:
        lv = layer_of(kid.get("style"), cfg)
        if lv not in (2, 3):
            continue                                # 一次标注（字体颜色）是块级标签，不包内联符号
        off = _kid_offsets(text, rec, kid, root_spot)
        if not off:
            continue
        s, e = off
        spans.append({
            "s": s, "e": e, "level": lv,
            "dot": highlight_dot_for(kid.get("style"), kid.get("color")) if lv == 2 else "",
            "root": False,
        })
    if not spans:
        return text
    # 同层去重叠：只保留最外层（先开始、跨度大、root 优先）；同层嵌套/交叠的内层忽略，避免 Invalid 的 ==a==b==
    by_level = {2: [], 3: []}
    for sp in sorted(spans, key=lambda x: (x["s"], -x["e"], 0 if x.get("root") else 1)):
        arr = by_level[sp["level"]]
        if any(not (sp["e"] <= q["s"] or sp["s"] >= q["e"]) for q in arr):
            continue
        if arr and arr[-1]["e"] == sp["s"] and arr[-1]["dot"] == sp["dot"]:
            arr[-1]["e"] = sp["e"]           # 相邻且包装相同：合并，避免 ==a====b==
        else:
            arr.append(dict(sp))
    active = by_level[2] + by_level[3]
    if not active:
        return text
    pts = sorted({0, L} | {sp["s"] for sp in active} | {sp["e"] for sp in active})
    out, cur = [], []
    for i in range(len(pts) - 1):
        a, b = pts[i], pts[i + 1]
        if a >= b:
            continue
        stack = []
        for lv in (2, 3):
            for sp in by_level[lv]:
                if sp["s"] <= a and b <= sp["e"]:
                    stack.append((lv, sp["dot"]))
                    break
        k = 0
        while k < len(cur) and k < len(stack) and cur[k] == stack[k]:
            k += 1
        for tok in reversed(cur[k:]):
            out.append("==" if tok[0] == 2 else "**")
        for tok in stack[k:]:
            out.append(("==" + tok[1]) if tok[0] == 2 else "**")
        out.append(text[a:b])
        cur = stack
    for tok in reversed(cur):
        out.append("==" if tok[0] == 2 else "**")
    return "".join(out)


# ---------------------------------------------------------------- 渲染

def block_id_for(key):
    """一条标注的确定性块 ID（Obsidian 块 ID 只允许字母、数字、连字符）：k-<noteKey>。"""
    s = re.sub(r"[^A-Za-z0-9-]", "-", str(key or "")).strip("-")
    return ("k-" + s) if s else ""


def item_time_label(rec):
    """标注的完整时间：notes.key 是写入时的毫秒时间戳，按本地时区格式化成 YYYY/MM/DD HH:mm:ss
    （与 Koodo 卡片 / 插件高亮面板一致）；key 非数字时退回 date（仅年月日）。"""
    key = str((rec or {}).get("key") or "").strip()
    if key.isdigit() and len(key) >= 12:
        try:
            return time.strftime("%Y/%m/%d %H:%M:%S", time.localtime(int(key) / 1000.0))
        except Exception:
            pass
    return str((rec or {}).get("date") or "").strip()


def _render_root_block(rec, kids, cfg):
    """渲染一条 root 标注（连同二次高亮 kids）为一段文本。

    返回 (text, count, tags, copies)。
    - text 不含与其他标注之间的空行（调用方按 para_gap 用空行连接各段）
    - 块 ID（^k-<noteKey>）位置：必须是段落末尾、下一行是空行，否则在 Obsidian 里失效：
      * 引文和批注之间空行关闭（默认）：引文 + 批注同一段落，块 ID 加在最后（批注末尾；无批注则引文末尾）
      * 引文和批注之间空行开启：引文是独立段落，块 ID 加在引文末尾（备注没有单独 key）
    """
    gap = max(0, int(cfg.get("para_gap", 1)))
    note_blank = bool(cfg.get("note_blank_line", False))
    preset = cfg.get("_preset") or cfg.get("tag_preset", "semantic")
    pmap = (cfg.get("tag_presets") or {}).get(preset) or (cfg.get("tag_presets") or {}).get("semantic") or {}
    use_ids = bool(cfg.get("block_ids", True))

    raw_text = (rec.get("text") or "").strip()
    body = wrap_annotations(raw_text, rec, kids, cfg) if raw_text else ""
    if body and cfg.get("escape_leading", True):
        body = escape_block_starts(body)

    tags = []
    if cfg.get("keep_koodo_tags", True):
        for t in split_tags(rec.get("tag") or ""):
            for pre in cfg.get("koodo_tag_strip") or []:
                if pre and t.startswith(pre):
                    t = t[len(pre):]
            t = make_tag(t)
            if t and t not in tags:
                tags.append(t)
    ctag = semantic_tag_for(pmap, rec.get("style"), rec.get("color"), cfg.get("color_style", "background"))
    if ctag:
        tags = ([ctag] + tags) if cfg.get("tag_order") == "color_first" else (tags + [ctag])

    bid = block_id_for(rec.get("key") or "")
    id_tok = ("^" + bid) if (use_ids and bid) else ""
    show_item_date = bool(cfg.get("show_item_date", False))

    notes = []
    if rec.get("notes"):
        notes.append(rec["notes"])
    for kid in sorted(kids, key=lambda r: r["start"]):
        if kid.get("notes"):
            notes.append(kid["notes"])

    # 复制文本（跟随正文组装：原文 → 空行 / 换行 → note_prefix + 批注）
    parts = []
    if raw_text:
        parts.append(raw_text)
    for n in notes:
        parts.append(str(cfg.get("note_prefix") or "") + str(n))
    copy_sep = ("\n" * (gap + 1)) if note_blank else "\n"
    copy_text = copy_sep.join(parts)
    all_keys = [rec.get("key") or ""] + [k.get("key") or "" for k in kids]
    copies = {}
    for k in all_keys:
        if k:
            copies[k] = {"rootKey": rec.get("key") or "", "blockId": id_tok, "rawId": bid if id_tok else "", "text": copy_text}

    tag_str = " ".join("#" + t for t in tags)
    text = ""
    count = 0
    if body and notes:
        body_line = body + ((" " + tag_str) if tags else "")
        note_lines = [str(cfg.get("note_prefix") or "") + n for n in notes]
        if note_blank:
            # 引文独立成段：块 ID 在引文末尾；批注另起段（不重复写 ID）
            if id_tok:
                body_line = body_line.rstrip() + " " + id_tok
            text = ("\n" * (gap + 1)).join([body_line] + note_lines)
        else:
            # 引文 + 批注同一段落（紧挨着）：块 ID 在整段末尾（批注末尾）
            if id_tok:
                note_lines[-1] = note_lines[-1].rstrip() + " " + id_tok
            text = "\n".join([body_line] + note_lines)
        count = 1
    elif body:
        line = body + ((" " + tag_str) if tags else "")
        if id_tok:
            line = line.rstrip() + " " + id_tok
        text = line
        count = 1
    elif notes:
        if tags:
            notes[0] = notes[0] + " " + tag_str
        note_lines = [str(cfg.get("note_prefix") or "") + n for n in notes]
        if id_tok:
            note_lines[-1] = note_lines[-1].rstrip() + " " + id_tok
        sep = ("\n" * (gap + 1)) if gap > 0 else "\n"
        text = sep.join(note_lines)
        count = 1
    if text and show_item_date:
        dt = item_time_label(rec)
        if dt:
            # 灰色小字紧贴条目上方、不空行（行内 HTML span + 单换行，仍在同一段落里，块 ID 仍在该段末尾）
            text = '<span class="koodo-item-date">%s</span>\n%s' % (dt, text)
    return text, count, tags, copies


def render_records_ex(recs, cfg):
    """渲染标注段落。返回 (正文, 条数, 出现的标签, per_key 信息)。

    per_key 信息：{key: {"rootKey", "blockId": "^k-…" 或 "", "text": 复制用纯文本}}
    """
    roots, children = build_tree(recs)
    roots.sort(key=lambda r: (r["start"], r["end"]))
    gap = max(0, int(cfg.get("para_gap", 1)))
    out, count, seen_tags, copies = [], 0, [], {}
    for rec in roots:
        kids = descendant_recs(children, rec["key"])
        text, c, tags, cp = _render_root_block(rec, kids, cfg)
        copies.update(cp)
        if not text:
            continue
        out.append(text)
        count += c
        for t in tags:
            if t not in seen_tags:
                seen_tags.append(t)
    return ("\n" * (gap + 1)).join(out).rstrip(), count, seen_tags, copies


def render_records(recs, cfg):
    body, count, tags, _copies = render_records_ex(recs, cfg)
    return body, count, tags


def subtree_record_blocks(node, cfg, base_level, chain=None):
    """文件内按阅读顺序的单条标注块列表（手改文件追加新条目时按块 ID 定位插入点用）。

    每块: {"rootKey", "keys": [root + kids], "text", "headings": [所在小标题链], "sig": 文本签名}
    - text 与生成完整文件时该条渲染的内容完全一致（用同一个 _render_root_block），不含小节标题
    - headings 是合并进本文件的小节标题链（subtree_blocks 会为这些小节输出 `#` 标题）；文件顶层内容的 headings 为空
    """
    chain = list(chain or [])
    out = []
    if node.recs:
        roots, children = build_tree(node.recs)
        roots.sort(key=lambda r: (r["start"], r["end"]))
        for rec in roots:
            kids = descendant_recs(children, rec["key"])
            text, _c, _tags, _cp = _render_root_block(rec, kids, cfg)
            if not text:
                continue
            sig_src = (rec.get("text") or "").strip()
            if not sig_src:
                notes = []
                if rec.get("notes"):
                    notes.append(str(rec["notes"]))
                for kid in sorted(kids, key=lambda r: r["start"]):
                    if kid.get("notes"):
                        notes.append(str(kid["notes"]))
                sig_src = " ".join(notes)
            out.append({
                "rootKey": rec.get("key") or "",
                "keys": [rec.get("key") or ""] + [k.get("key") or "" for k in kids],
                "text": text,
                "headings": list(chain),
                "sig": _toc_norm(sig_src)[:24] if sig_src else "",
            })
    for ch in node.children:
        if ch.file or not ch.has_recs:
            continue
        inner = subtree_record_blocks(ch, cfg, base_level, chain + [ch.title])
        if inner:
            out.extend(inner)
    return out


def _id_token_for(root_key):
    bid = block_id_for(root_key or "")
    return ("^" + bid) if bid else ""


def _id_re(token):
    return re.compile(r"(?<![A-Za-z0-9-])" + re.escape(token) + r"(?![A-Za-z0-9-])")


def _token_line_indexes(lines, token):
    pat = _id_re(token)
    return [i for i, ln in enumerate(lines) if pat.search(ln)]


def _find_seq_lines(lines, seq):
    """在 lines 里从后往前找连续出现的 seq，返回其行号列表 [start..end]；找不到返回 []"""
    if not seq or len(seq) > len(lines):
        return []
    for st in range(len(lines) - len(seq), -1, -1):
        if all(lines[st + k] == seq[k] for k in range(len(seq))):
            return list(range(st, st + len(seq)))
    return []


def _trim_blank_tail(seq):
    out = list(seq)
    while out and not out[-1].strip():
        out.pop()
    return out


def _trim_blank_head(seq):
    out = list(seq)
    while out and not out[0].strip():
        out.pop(0)
    return out


def _heading_re():
    return re.compile(r"^(#{1,6})\s+(.+?)\s*#*\s*$")


def _find_heading_section(lines, headings):
    """在 lines 里找标题链里最深的那个小标题（标题文字归一化比较），返回 (标题行, 该节结束行) 或 None"""
    hre = _heading_re()
    for title in reversed(list(headings or [])):
        want = _toc_norm(title or "")
        if not want:
            continue
        found = None
        lvl = 0
        for i, ln in enumerate(lines):
            m = hre.match(ln)
            if not m:
                continue
            if _toc_norm(m.group(2)) == want:
                found = i
                lvl = len(m.group(1))
        if found is None:
            continue
        end = len(lines)
        for k in range(found + 1, len(lines)):
            m = hre.match(lines[k])
            if m and len(m.group(1)) <= lvl:
                end = k
                break
        return found, end
    return None


def merge_new_blocks(old_text, blocks, prev_keys, cfg):
    """手改过的文件里只追加「新增」标注块，不动已有文字。

    old_text: 磁盘上的手改文件内容（\\n 归一）
    blocks:   subtree_record_blocks 的结果（文件内全部单条标注块，按生成顺序）
    prev_keys: 上次同步记录里该文件包含的 key 列表（set/list）；None = 旧版 state 没记 keys
    cfg:      引擎配置（block_ids / para_gap 等）

    规则：
    - 已经能在 old_text 里找到该块块 ID（^k-rootKey）的 → 已有，不动；
    - prev_keys 存在时：只有 rootKey 不在 prev_keys 里的才是 Koodo 新增（用户手动删掉的旧块不会补回）；
    - prev_keys 不存在（旧 state）时：块 ID 不在文件里 且 文本签名（归一化前 24 字）也不在文件里 → 视为新增，避免重复追加；
    - 插入位置：优先找生成顺序里前一个 / 后一个「文件里认得出块 ID」的块，插在两者之间
      （前块块 ID 行之后、后块所在段落之前）；找不到任何锚点 → 若所属小标题在文件里存在则追加到该标题节末尾，
      否则追加到文末。两条都找不到（如文件根本没有块 ID）也走这个兜底。
    返回 (新文本, 追加条数)。
    """
    if not old_text or not blocks:
        return old_text, 0
    gap = max(1, int(cfg.get("para_gap", 1)))
    legacy = prev_keys is None
    prev_set = set(prev_keys or [])
    trailing_nl = old_text.endswith("\n")
    lines = old_text[:-1].split("\n") if trailing_nl else old_text.split("\n")

    old_norm = _toc_norm(old_text) if legacy else ""
    token_present = {}
    for b in blocks:
        tok = _id_token_for(b.get("rootKey"))
        token_present[b.get("rootKey")] = bool(tok) and bool(_id_re(tok).search(old_text))

    new_flags = []
    for b in blocks:
        rk = b.get("rootKey")
        if token_present.get(rk):
            new_flags.append(False)
            continue
        if not legacy:
            new_flags.append(rk not in prev_set)
        else:
            sig = b.get("sig") or ""
            sig_seen = bool(sig) and len(sig) >= 4 and sig in old_norm
            new_flags.append(not sig_seen)

    appended = 0
    for i, b in enumerate(blocks):
        if not new_flags[i]:
            continue
        block_lines = [ln for ln in (b.get("text") or "").split("\n")]
        if not block_lines:
            continue
        # 当前 lines 里每个块块 ID 所在行（含本次/之前刚插入的新块）
        token_lines = {}
        for j, bb in enumerate(blocks):
            tok = _id_token_for(bb.get("rootKey"))
            ls = _token_line_indexes(lines, tok) if tok else []
            if not ls and j < i and new_flags[j]:
                # 关掉块 ID 时新块没有可用锚点：按块文本精确找已插入的位置，保证多条连续追加顺序不乱
                ls = _find_seq_lines(lines, (bb.get("text") or "").split("\n"))
            if ls:
                token_lines[j] = ls
        prev_idx = None
        for j in range(i - 1, -1, -1):
            if j in token_lines:
                prev_idx = j
                break
        next_idx = None
        for j in range(i + 1, len(blocks)):
            if j in token_lines:
                next_idx = j
                break

        if prev_idx is not None:
            L = token_lines[prev_idx][-1]
            # 块 ID 行后如果还紧跟着用户续写的非空行（同一段落），插到那一整段之后，别把用户段落切断
            while L + 1 < len(lines) and lines[L + 1].strip():
                L += 1
            rest = _trim_blank_head(lines[L + 1:])
            lines = lines[:L + 1] + [""] * gap + block_lines + ([""] * gap + rest if rest else [])
        elif next_idx is not None:
            first = token_lines[next_idx][0]
            start = first
            while start > 0 and lines[start - 1].strip():
                start -= 1
            head = _trim_blank_tail(lines[:start])
            rest = _trim_blank_head(lines[start:])
            lines = head + ([""] * gap if head else []) + block_lines + ([""] * gap + rest if rest else [])
        else:
            sec = _find_heading_section(lines, b.get("headings") or [])
            if sec is not None:
                _h, end = sec
                head = _trim_blank_tail(lines[:end])
                rest = _trim_blank_head(lines[end:])
                lines = head + ([""] * gap if head else []) + block_lines + ([""] * gap + rest if rest else [])
            else:
                head = _trim_blank_tail(lines)
                lines = head + ([""] * gap if head else []) + block_lines
        appended += 1

    if not appended:
        return old_text, 0
    out = "\n".join(lines)
    if trailing_nl or not out.endswith("\n"):
        out = out.rstrip("\n") + "\n"
    return out, appended


def subtree_blocks(node, cfg, base_level):
    """该节点自有内容 + 未单独成文件的子节（按相对层级出标题）"""
    blocks, count, tags = [], 0, []
    if node.recs:
        body, c, t = render_records(node.recs, cfg)
        if body:
            blocks.append(body)
            count += c
            tags.extend(t)
    for ch in node.children:
        if ch.file or not ch.has_recs:
            continue
        inner, c, t = subtree_blocks(ch, cfg, base_level)
        if not inner:
            continue
        lvl = min(6, max(1, ch.level - base_level + 1))
        blocks.append("#" * lvl + " " + ch.title)
        blocks.extend(inner)
        count += c
        tags.extend(t)
    return blocks, count, tags


# 同级节点（same 列表里除自己外的其它同级文件）超过这个数就不写 same：
# Breadcrumbs 矩阵图里同一层的边会太多、累积之后节点/边也过多
SAME_MAX_SIBLINGS = 8


def file_neighbors(picked):
    """算 same / next 两组邻居（只算 picked 里成了文件的节点）。

    - same：同层级文件（同一个「最近的文件父节点」下的其它文件，按树顺序，不含自己）；
      同级节点超过 SAME_MAX_SIBLINGS 个（> 8）时整条 same 留空（模板里整行省略）；next 不受影响
    - next：先放「下一级的第一个文件」（该节点下面最近的第一个文件），再放「同层级的下一个文件」
    返回 ({id(node): [node...]}, {id(node): [node...]})
    """
    pset = set(picked)

    def fparent(n):
        p = n.parent
        while p is not None and p not in pset:
            p = p.parent
        return p

    ordered = sorted(picked, key=lambda n: n.idx)
    groups, under = defaultdict(list), defaultdict(list)
    for n in ordered:
        groups[id(n.parent)].append(n)          # same：同一树父节点下的兄弟文件
        under[id(fparent(n))].append(n)         # under：最近的文件祖先 → 它下面的文件
    same_map, next_map = {}, {}
    for n in ordered:
        sibs = groups[id(n.parent)]
        i = sibs.index(n)
        nxt = []
        kids = under.get(id(n)) or []
        if kids:
            nxt.append(kids[0])                 # 1) 下一级的第一个文件
        if i + 1 < len(sibs):
            nxt.append(sibs[i + 1])             # 2) 同层级的下一个文件
        peers = [x for x in sibs if x is not n]
        same_map[id(n)] = peers if len(peers) <= SAME_MAX_SIBLINGS else []
        next_map[id(n)] = nxt
    return same_map, next_map


def links_value(nodes):
    """[node...] → '"[[a]]", "[[b]]"'（填进模版 same: [{same}] / next: [{next}] 里）"""
    out = []
    for x in nodes or []:
        f = x.file or ""
        nm = f[:-3] if f.lower().endswith(".md") else f
        if nm:
            out.append('"[[%s]]"' % nm.replace('"', "'"))
    return ", ".join(out)


class _Soft(dict):
    def __missing__(self, k):
        return ""


def fill(tpl, ctx):
    try:
        return tpl.format_map(_Soft(ctx))
    except Exception:
        return tpl


def render_frontmatter(cfg, ctx):
    lines = cfg.get("frontmatter") or []
    if not lines:
        return ""
    out = []
    for ln in lines:
        s = str(ln)
        # 跳转链接取不到（这篇没有标注）就整行不写，别留个空属性
        if "{jumplink}" in s and not ctx.get("jumplink"):
            continue
        # same / next 没有邻居时整行不写（别留 same: [] 这种空属性）
        if "{same}" in s and not ctx.get("same"):
            continue
        if "{next}" in s and not ctx.get("next"):
            continue
        out.append(fill(s, ctx))
    if not out:
        return ""
    return "---\n" + "\n".join(out) + "\n---\n"


def template_path(cfg):
    """模板文件路径：默认 <vault>/Koodo Reader Sync/template.md。"""
    raw = (cfg.get("template_path") or "").strip()
    vault = cfg.get("vault") or ""
    if raw:
        if os.path.isabs(raw) or re.match(r"^[A-Za-z]:", raw):
            return os.path.normpath(raw)
        return os.path.join(vault, *[p for p in raw.replace("\\", "/").split("/") if p])
    if not vault:
        return ""
    return os.path.join(vault, TEMPLATE_DIR_NAME, "template.md")


def ensure_template(cfg):
    """模板不存在时自动释放默认模板（不覆盖用户已改的文件）。返回路径。"""
    p = template_path(cfg)
    if not p:
        return ""
    if not os.path.exists(p):
        os.makedirs(os.path.dirname(os.path.abspath(p)), exist_ok=True)
        tmp = p + ".tmp"
        with open(tmp, "w", encoding="utf-8", newline="\n") as f:
            f.write(DEFAULT_TEMPLATE)
        os.replace(tmp, p)
    return p


def _template_read(cfg):
    p = template_path(cfg)
    if p and os.path.exists(p):
        try:
            with open(p, encoding="utf-8") as f:
                return f.read().replace("\r\n", "\n")
        except Exception:
            pass
    return ""


def render_document(cfg, ctx, blocks):
    """按模板文件生成整篇笔记（frontmatter + 正文占位符 {content}）。

    模板结构：可选 YAML frontmatter（--- ... ---），后面是 Markdown 正文；
    正文里的 {content} 会被替换成生成的高亮/批注块；没写 {content} 时把内容追加在末尾。
    找不到模板文件时退回旧版 frontmatter 配置 + 正文。
    """
    tpl = _template_read(cfg)
    blocks_str = "\n\n".join(blocks) if blocks else ""
    if not tpl:
        fm = render_frontmatter(cfg, ctx)
        content = (fm.rstrip("\n") + "\n") if fm else ""
        if blocks_str:
            content += blocks_str + "\n"
        return content

    fm_lines = None
    body_tpl = tpl
    if tpl.startswith("---\n"):
        lines = tpl.split("\n")
        close = None
        for i in range(1, len(lines)):
            if lines[i].strip() == "---":
                close = i
                break
        if close is not None:
            fm_lines = lines[1:close]
            body_tpl = "\n".join(lines[close + 1:])
            # 保留原来的换行结构：模板在结束 --- 后如果直接换行，body_tpl 就是空串/正常内容
            if body_tpl.startswith("\n"):
                pass
    out_fm = ""
    if fm_lines is not None:
        out = []
        for ln in fm_lines:
            if "{jumplink}" in ln and not ctx.get("jumplink"):
                continue
            if "{highlight_key}" in ln and not ctx.get("highlight_key"):
                continue
            if "{same}" in ln and not ctx.get("same"):
                continue
            if "{next}" in ln and not ctx.get("next"):
                continue
            out.append(fill(ln, ctx))
        if out:
            out_fm = "---\n" + "\n".join(out) + "\n---"
    # 正文也支持占位符；保护 {content} 不被 fill 提前消耗
    sentinel = "\x00KOODO_CONTENT\x00"
    body_tpl2 = body_tpl.replace("{content}", sentinel)
    body = fill(body_tpl2, ctx).replace(sentinel, blocks_str)
    if sentinel not in body_tpl2 and not "{content}" in body_tpl:
        if blocks_str:
            body = (body.rstrip("\n") + "\n\n" + blocks_str) if body.strip() else blocks_str
    if out_fm:
        content = out_fm + "\n" + body
    else:
        content = body
    if content and not content.endswith("\n"):
        content += "\n"
    return content


def write_file(path, content, dry=False, force=False, locked_key="koodo_locked"):
    if os.path.exists(path):
        try:
            with open(path, encoding="utf-8") as f:
                old = f.read()
        except UnicodeDecodeError:
            old = ""          # 不是 UTF-8（手改后存成 GBK 之类）：当新文件重写
        if re.search(rf"^{locked_key}:\s*true", old, re.M):
            return "locked"
        if old == content and not force:
            return "unchanged"
        status = "updated"
    else:
        status = "created"
    if dry:
        return "would-" + status
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(content)
    return status


# ---------------------------------------------------------------- 书目

def group_by_book(recs):
    """按「章节名」分组，不按 chapterIndex。

    Koodo 的 chapterIndex 是拍平的小节序号，同一章会被拆成 13、14、15…，
    但 chapter 字段是章名。按名字合并，才是一个章节一个文件。
    """
    books = defaultdict(dict)
    for r in recs:
        bk = r["bookKey"] or r["bookName"]
        name = (r["chapter"] or "").strip() or "(无章节名)"
        g = books[bk].get(name)
        if g is None:
            books[bk][name] = {"idx": r["chapterIndex"], "recs": [r]}
        else:
            g["idx"] = min(g["idx"], r["chapterIndex"])
            g["recs"].append(r)
    names = {}
    for r in recs:
        names[r["bookKey"] or r["bookName"]] = r["bookName"]
    return books, names


def fallback_nodes(books, bk):
    """没有 epub 时：一章一文件，退回老逻辑"""
    groups = sorted(books[bk].items(), key=lambda kv: kv[1]["idx"])
    roots = []
    for name, g in groups:
        n = Node(1, name, 0, g["idx"])
        n.recs = g["recs"]
        roots.append(n)
    return roots


def prepare_book(books, names, bk, cfg):
    """返回 (roots, flat, mode)；mode: toc / fallback"""
    if cfg.get("use_toc", True):
        toc = load_toc(cfg.get("book_dir"), bk, cfg.get("book_file") or "")
        if toc:
            roots, flat = build_nodes(toc)
            recs = [r for g in books[bk].values() for r in g["recs"]]
            if toc.get("from") == "pdf":
                hit, miss = assign_pdf_records(flat, recs)
            else:
                hit, miss = assign_records(flat, toc, recs)
            if miss:
                # 落不到小节的：按 Koodo 的章名找对应标题，再不行挂第一个
                by_ch = {}
                for n in flat:
                    by_ch.setdefault(WS_RE.sub("", n.title).lower(), n)
                for r in miss:
                    key = WS_RE.sub("", (r["chapter"] or "")).lower()
                    tgt = by_ch.get(key)
                    if tgt is None and key:
                        # 章名只是标题前半段（Koodo「第一章」vs 目录「第一章 前往斯泰尔斯」）：唯一命中才用
                        pref = [n for n in flat if WS_RE.sub("", n.title).lower().startswith(key)]
                        if len(pref) == 1:
                            tgt = pref[0]
                    if tgt is None:
                        tgt = flat[0]
                    tgt.recs.append(r)
            number_nodes(roots)
            index_nodes(roots)
            kind = toc.get("from", "ncx")
            return roots, flat, ("toc" if kind in ("nav", "h") else kind)
    roots = fallback_nodes(books, bk)
    for n in roots:
        n.has_recs = bool(n.recs)
    number_nodes(roots)
    index_nodes(roots)
    return roots, roots, "fallback"


# ---------------------------------------------------------------- 菜单显示

def show_tree(roots):
    """打印带行号的目录树"""
    flat = index_nodes(roots)
    print()
    seen = set()
    for n in flat:
        depth = 0
        p = n.parent
        while p:
            depth += 1
            p = p.parent
        pad = "      " * depth
        if n.recs:
            mark = f"   {len(n.recs)} 条"
        elif n.has_recs:
            mark = f"   （含 {len(list(iter_subtree(n)))} 条）"
        else:
            mark = ""
        print(f"  {n.idx:>3}  {pad}{'#' * min(n.level, 6)} {n.title}{mark}")
    return flat


def iter_subtree(n):
    for c in n.recs:
        yield c
    for c in n.children:
        yield from iter_subtree(c)


def chapter_dates(node):
    """该文件所在顶层章（Koodo 的 h1）里所有标注日期 → (最新, 最早)"""
    root = node
    while root.parent is not None:
        root = root.parent
    ds = [r["date"] for r in iter_subtree(root) if r.get("date")]
    if not ds:
        return "", ""
    return max(ds), min(ds)


def chapter_date(node):
    """该文件所在顶层章里最新的一条标注日期（兼容旧调用）"""
    return chapter_dates(node)[0]


def first_highlight_key(node):
    """该文件范围里、阅读顺序最靠前的那条高亮/标注的 key（用来跳回那一章）"""
    rs = [r for r in iter_subtree(node) if r.get("key")]
    if not rs:
        return ""
    # 过滤掉只有备注没有划线文本的独立批注（如果存在），优先真正的高亮记录
    with_text = [r for r in rs if (r.get("text") or "").strip()]
    rs = with_text or rs
    rs.sort(key=lambda r: (r.get("chapterIndex") or 0, r.get("start") or 0, r.get("key") or ""))
    return rs[0]["key"]


def first_note_key(node):
    return first_highlight_key(node)


def _depth_of(n):
    d = 0
    p = n.parent
    while p:
        d += 1
        p = p.parent
    return d


def pick_nodes(roots, depth, rows=26):
    """方向键勾选：↑↓ 移动，空格 勾/取消，a 全选，c 清空，回车 生成。

    勾上的单独成文件；没勾的子节会并进最近的上层文件。
    不是真终端（比如管道/重定向）时返回 None，调用方退回输入式。
    """
    flat = index_nodes(roots)
    if not flat:
        return None
    try:
        import msvcrt
    except Exception:
        return None
    if not sys.stdin.isatty():
        return None

    sel = {n.idx for n in flat if n.level <= depth and n.has_recs}
    pos, lo = 0, 0
    while True:
        os.system("cls")
        print("  ┌────────────────────────────────────────────────┐")
        print("  │ ↑↓ 移动   空格 勾选/取消   a 全选   c 清空     │")
        print("  │ 勾上的单独成文件；没勾的子节并进上层文件  回车 生成 │")
        print("  └────────────────────────────────────────────────┘")
        print()
        lo = max(0, min(lo, len(flat) - rows)) if len(flat) > rows else 0
        if pos < lo:
            lo = pos
        if pos >= lo + rows:
            lo = pos - rows + 1
        for i in range(lo, min(len(flat), lo + rows)):
            n = flat[i]
            d = _depth_of(n)
            cur = "▶" if i == pos else " "
            mark = "[x]" if n.idx in sel else "[ ]"
            cnt = f"  {len(n.recs)}条" if n.recs else (
                f"  含{len(list(iter_subtree(n)))}条" if n.has_recs else "")
            room = 62 - d * 2
            t = n.title
            if len(t) > room:
                t = t[:max(6, room - 1)] + "…"
            if i == pos:
                print(f" {cur}{mark} {'  ' * d}{t}{cnt}")
            else:
                print(f" {cur}{mark} {'  ' * d}{t}{cnt}")
        if len(flat) > rows:
            print(f"\n   第 {pos + 1} 行 / 共 {len(flat)} 行")
        print(f"\n   已勾 {len(sel)} 个")

        k = msvcrt.getch()
        if k in (b"\xe0", b"\x00"):
            k2 = msvcrt.getch()
            if k2 in (b"H", b"K"):
                pos = max(0, pos - 1)
            elif k2 in (b"P", b"M"):
                pos = min(len(flat) - 1, pos + 1)
        elif k in (b"\r", b"\n"):
            return sel
        elif k == b"\x1b":
            return None
        elif k in (b" ", b"x"):
            i = flat[pos].idx
            sel.discard(i) if i in sel else sel.add(i)
        elif k == b"a":
            sel = {n.idx for n in flat if n.level <= depth and n.has_recs}
        elif k == b"c":
            sel = set()


def mode_label(mode):
    return {"toc": "EPUB 目录", "ncx": "EPUB 目录·NCX 兜底",
            "pdf": "PDF 目录"}.get(mode, "Koodo 章节")


def show_books(books, names):
    items = sorted(books.items(), key=lambda kv: names[kv[0]])
    for i, (bk, _) in enumerate(items, 1):
        nb = len(books[bk])
        total = sum(len(g["recs"]) for g in books[bk].values())
        print(f"  {i}) {names[bk]}   {nb} 章 / {total} 条")
    return items


# ---------------------------------------------------------------- 菜单

def pick(prompt, valid):
    s = ask(prompt)
    if not s:
        return None
    out = []
    for part in re.split(r"[,，\s]+", s):
        if part.isdigit() and 1 <= int(part) <= valid:
            out.append(int(part) - 1)
    return out or None


def show_cfg_value(v):
    if isinstance(v, list):
        return "|".join(str(x) for x in v)
    if isinstance(v, bool):
        return "y" if v else "n"
    return "" if v is None else str(v)


def advanced(cfg):
    """所有个人化的东西都能在这儿改，不用打开 json。"""
    while True:
        print("\n---------------- 高级设置 ----------------")
        rows = [
            ("frontmatter", "属性（用 | 分隔多行）"),
            ("filename", "章文件名模板"),
            ("book_folder", "书名文件夹（空=不建）"),
            ("depth", "默认拆到第几级标号"),
            ("use_toc", "读 epub 目录 y/n"),
            ("book_dir", "Koodo 书库目录"),
            ("note_prefix", "批注前缀"),
            ("para_gap", "段落间空行数"),
            ("tag_preset", "全局默认预设"),
            ("tag_order", "标签顺序 color_first/user_first"),
            ("keep_koodo_tags", "保留 Koodo 标签 y/n"),
            ("koodo_tag_strip", "剥掉的标签前缀（逗号分隔）"),
            ("nested_mark", "二次高亮外壳 == 或 mark"),
            ("underline_emoji", "下划线表情"),
            ("tag_presets", "颜色→标签映射"),
        ]
        for i, (k, label) in enumerate(rows, 1):
            cur = cfg.get(k)
            if k == "tag_presets":
                cur = f"{len(cfg['tag_presets'])} 套：" + "、".join(cfg["tag_presets"])
            elif k == "underline_emoji":
                cur = " ".join(f"{v}" for v in cfg["underline_emoji"].values())
            print(f"  {i:>2}) {label:<24} 现在：{show_cfg_value(cur)}")
        print("   0) 返回")
        s = ask("  改哪一项").strip()
        if not s or s == "0":
            return
        if not s.isdigit() or not 1 <= int(s) <= len(rows):
            continue
        key, label = rows[int(s) - 1]

        if key == "tag_presets":
            for pname, mapping in cfg["tag_presets"].items():
                print(f"\n  [{pname}]")
                for hexv, tag in mapping.items():
                    ans = ask(f"    {hexv} → ", tag)
                    if ans:
                        mapping[hexv] = ans
            continue
        if key == "underline_emoji":
            print()
            for hexv, emo in cfg["underline_emoji"].items():
                ans = ask(f"    {hexv} → ", emo)
                if ans:
                    cfg["underline_emoji"][hexv] = ans
            continue

        cur = cfg.get(key)
        raw = ask(f"  {label}", show_cfg_value(cur))
        if raw == show_cfg_value(cur):
            continue
        if key == "frontmatter":
            cfg[key] = [x.strip() for x in raw.split("|") if x.strip()]
        elif key == "koodo_tag_strip":
            cfg[key] = [x.strip() for x in raw.split(",") if x.strip()]
        elif key in ("para_gap", "depth"):
            cfg[key] = int(raw) if raw.isdigit() else 1
        elif key in ("keep_koodo_tags", "use_toc"):
            cfg[key] = raw.lower().startswith("y")
        else:
            cfg[key] = raw


def menu(cfg, cfg_path, args):
    print("=" * 56)
    print(" Koodo → Obsidian  ·  章节笔记生成")
    print("=" * 56)

    src = args.src or cfg.get("src")
    while True:
        src = ask("\n[1/5] Koodo 导出的 JSON 文件夹", src)
        if src and os.path.isdir(src):
            break
        print("  × 路径不存在，再来一次")
    cfg["src"] = src

    bd = cfg.get("book_dir")
    if cfg.get("use_toc", True) and not (bd and os.path.isdir(bd)):
        bd = ask("      Koodo 书库目录（读目录用）", bd)
        if bd and os.path.isdir(bd):
            cfg["book_dir"] = bd
        else:
            print("  ! 没书库目录，只能按 Koodo 的 chapter 分组（一章一文件，无层级）")
            cfg["use_toc"] = False

    recs = load_records(src)
    if not recs:
        sys.exit("[x] 这个文件夹里没有读到标注")
    books, names = group_by_book(recs)
    print(f"\n[i] 共 {len(recs)} 条标注，{len(books)} 本书")

    print("\n[2/5] 要生成哪几本？（回车=全部）")
    items = show_books(books, names)
    idx = pick("  编号，逗号分隔", len(items))
    chosen = [items[i] for i in idx] if idx else items

    # 章节：逐本勾选（多本时以前会跳过这一步，导致选择被静默丢掉）
    want_map = {}
    depth = int(cfg.get("depth") or 1)
    if ask("  要逐本勾选章节吗？(y/N，N=全部按默认拆)").lower().startswith("y"):
        for bk, _ in chosen:
            roots, flat, mode = prepare_book(books, names, bk, cfg)
            print(f"\n《{names[bk]}》  "
                  f"[{mode_label(mode)}]")
            picked = pick_nodes(roots, depth)
            if picked is None:
                show_tree(roots)
                raw = ask(f"  行号，逗号分隔；回车=按默认拆到第 {depth} 级")
                picked = {int(x) for x in re.split(r"[,，\s]+", raw) if x.isdigit()} if raw else None
                if picked:
                    bad = picked - {n.idx for n in flat}
                    if bad:
                        print(f"  ! 这些行号不存在，已忽略：{sorted(bad)}")
                    picked = (picked - bad) or None
            if picked:
                want_map[bk] = picked
                print(f"  勾了 {len(picked)} 个：只生成这些，父章自动补上")
            else:
                print(f"  没勾 / 跳过，按默认拆到第 {depth} 级")

    # 标签预设：按书记住，旧书用 color（色/黄…），新书用 semantic
    ov = cfg.setdefault("book_overrides", {})
    print("\n[3/5] 标签预设：" + " / ".join(cfg["tag_presets"])
          + f"（全局默认 {cfg.get('tag_preset')}）")
    for i, (bk, _) in enumerate(chosen, 1):
        bn = names[bk]
        cur = (ov.get(bn) or {}).get("tag_preset") or cfg.get("tag_preset")
        print(f"    {i}) 《{bn}》 → {cur}")
    s = ask("  要改哪本（编号，回车=不改）").strip()
    if s.isdigit() and 1 <= int(s) <= len(chosen):
        bn = names[chosen[int(s) - 1][0]]
        newp = ask(f"  《{bn}》用哪套", (ov.get(bn) or {}).get("tag_preset") or cfg.get("tag_preset"))
        if newp in cfg["tag_presets"]:
            ov.setdefault(bn, {})["tag_preset"] = newp
            print(f"  ✓ 已记住：《{bn}》→ {newp}")
        else:
            print("  × 没这套预设，跳过")

    print("\n[4/5] 输出到哪个目录（库内相对路径，回车=沿用上次）")
    out_dir = ask("  路径", args.out or cfg.get("out_dir"))
    cfg["out_dir"] = out_dir

    vault = args.vault or cfg.get("vault")
    vault = ask("  Obsidian 库根目录", vault)
    if not os.path.isdir(vault):
        sys.exit(f"[x] 库目录不对：{vault}")
    cfg["vault"] = vault

    print("\n[5/5] 怎么跑？")
    print("    1) 直接写入")
    print("    2) 只预览，不写盘")
    print("    3) 高级设置（属性、文件名、颜色映射…）")
    mode = ask("  选", "1").strip()
    if mode == "3":
        advanced(cfg)
        mode = ask("  现在怎么跑？1) 写入 2) 预览", "1").strip()
    dry = (mode == "2")
    save_config(cfg, cfg_path)

    run(books, names, cfg, chosen, want_map, dry=dry, force=False)


# ---------------------------------------------------------------- 生成

def empty_flags(cfg):
    """两细分开关；旧配置只写了 create_empty 时同时控制两者（向后兼容）。"""
    if "create_empty_connector" in cfg or "create_empty_leaf" in cfg:
        return bool(cfg.get("create_empty_connector")), bool(cfg.get("create_empty_leaf"))
    ce = bool(cfg.get("create_empty"))
    return ce, ce


def _filter_empty_picked(picked, flat, empty_connector, empty_leaf):
    """按两个开关过滤“最终文件内容为空”的节点。

    空 = 自己没内容，且子树里有内容的节点都已经被单独成文件（所以它的文件只会是空壳）。
      - n.recs 非空 / 有未成文件的子节内容（内容会并进这个文件） → 不是空文件，必保留；
      - 空文件但有带内容的后代（has_recs，且内容都在单独成文件的子节点里）→ 连接节点：
        只有当它有「带内容/标注的子节点单独成文件、up 指向它」时才需要，由 empty_connector 控制；
        整棵子树都没有内容（has_recs False）的章节不算连接节点，不会生成；
      - 无子节点且无内容的空叶子 → 由 empty_leaf 控制。
    """
    picked_ids = {id(n) for n in picked}

    def empty_output(n):
        if n.recs:
            return False
        for c in n.children:
            if c.has_recs and id(c) not in picked_ids:
                return False
        return True

    keep = set()
    for n in picked:
        if n.recs or n.has_recs:
            if not empty_output(n):
                keep.add(id(n))
            elif empty_connector:
                # 连接节点：只有它下面确实有带内容/标注的子文件（picked 且 has_recs）需要 up 指向它时才建
                if any(id(c) in picked_ids and c.has_recs for c in n.children):
                    keep.add(id(n))
        elif not n.children and empty_leaf:
            keep.add(id(n))
    return [n for n in flat if id(n) in keep]


def plan_nodes(roots, want, depth, create_empty=False, create_empty_connector=None, create_empty_leaf=None):
    """决定哪些节点单独成文件。want=None 时按 depth 自动选。

    空文件规则：
      create_empty_connector：无内容但有子节点的连接节点是否生成；
      create_empty_leaf：无子节点且无内容的空叶子是否生成；
      两者都不传时沿用旧参数 create_empty（同时控制两者）。
    """
    if create_empty_connector is None and create_empty_leaf is None:
        create_empty_connector = create_empty_leaf = bool(create_empty)
    ec, el = bool(create_empty_connector), bool(create_empty_leaf)
    flat = index_nodes(roots)
    if want:
        sel = [n for n in flat if n.idx in want]
        extra = {}
        for n in sel:
            p = n.parent
            while p:
                extra[id(p)] = p
                p = p.parent
        picked = [n for n in flat if n in sel or id(n) in extra]
        return _filter_empty_picked(picked, flat, ec, el)
    out = []

    def walk(n):
        if n.level <= depth:
            if n.has_recs:
                out.append(n)
            elif not n.children and el:
                out.append(n)
        for c in n.children:
            walk(c)

    for r in roots:
        walk(r)
    return _filter_empty_picked(out, flat, ec, el)


def run(books, names, cfg, chosen, want_map=None, dry=False, force=False):
    ensure_template(cfg)
    st = sync_css(cfg)
    if st in ("created", "updated"):
        print(f"[i] CSS 片段已同步（{st}）：{css_path(cfg)}")

    out_dir = (cfg.get("out_dir") or "").strip() or "Learning/A.Books Contect&Notes"
    parts = [p for p in out_dir.replace("\\", "/").split("/") if p.strip()]
    root = os.path.join(cfg["vault"], *parts)
    stats = defaultdict(int)
    today = time.strftime(cfg.get("date_fmt") or "%Y-%m-%d")
    overrides = cfg.get("book_overrides") or {}
    ups = set()
    used_global = set()

    for bk, _ in chosen:
        book_name = names[bk]
        roots, flat, mode = prepare_book(books, names, bk, cfg)
        bfolder = (cfg.get("book_folder") or "").strip()
        target = root
        if bfolder:
            target = os.path.join(root, safe_name(fill(bfolder, {"book": book_name})))
        print(f"\n《{book_name}》  {len(roots)} 个顶层 / {len(flat)} 节  "
              f"[{mode_label(mode)}]")

        preset = (overrides.get(book_name) or {}).get("tag_preset") or cfg.get("tag_preset")
        cfg_local = dict(cfg)
        cfg_local["_preset"] = preset

        used = set() if bfolder else used_global
        want = (want_map or {}).get(bk)
        ec, el = empty_flags(cfg)
        picked = plan_nodes(roots, want, int(cfg.get("depth") or 1), create_empty_connector=ec, create_empty_leaf=el)
        if want and not picked:
            print("  ! 勾选的行号在这本书里没有，改用默认拆分")
        if want and picked:
            picked_set = {n.idx for n in picked}
            extra = sorted(picked_set - set(want))
            print(f"  拆分方式：按勾选 {len(want)} 个" +
                  (f"（另补父章 {len(extra)} 个）" if extra else ""))
        else:
            print(f"  拆分方式：默认拆到第 {int(cfg.get('depth') or 1)} 级")

        # 先给每个要成文件的节点定文件名（up 链接要用到）
        numbering = bool(cfg.get("filename_numbering", True))
        for n in picked:
            raw = fill(cfg["filename"], {
                "num": (n.num if n.num is not None else "") if numbering else "",
                "chapter": safe_name(n.rest if numbering else n.title),
                "title": safe_name(n.title),
                "book": safe_name(book_name),
                "level": n.level,
            }).strip()
            raw = safe_name(raw)
            if not raw.lower().endswith(".md"):
                raw += ".md"
            raw = fit_name(target, raw)
            base, k = raw[:-3], 2
            while raw.lower() in used:
                raw = f"{base} ({k}).md"
                k += 1
            used.add(raw.lower())
            n.file = raw

        booklink = resolve_book_link(cfg, bk)
        same_map, next_map = file_neighbors(picked)

        for n in picked:
            blocks, count, tags = subtree_blocks(n, cfg_local, n.level)
            if n.parent and n.parent.file:
                parent = (n.parent.file[:-3] if n.parent.file.lower().endswith(".md")
                          else n.parent.file)
            else:
                # 顶层章：up 指到 <up_dir>/<书名>；没设 up_dir 就只写书名
                updir = (cfg.get("up_dir") or "").strip().strip("/\\")
                parent = f"{updir}/{book_name}" if updir else book_name
            ups.add(parent)
            latest_date, earliest_date = chapter_dates(n)
            nk = first_highlight_key(n)
            ctx = {
                "count": count,
                "book": book_name.replace('"', "'"),
                "bookKey": bk,
                "booklink": booklink.replace('"', "'"),
                "noteKey": nk,
                "highlightKey": nk,
                "highlight_key": nk,
                "jumplink": fill(cfg.get("jump_link") or "", {"noteKey": nk, "highlightKey": nk}),
                "parent": (parent or book_name).replace('"', "'"),
                "chapter": (n.rest or "").replace('"', "'"),
                "title": (n.title or "").replace('"', "'"),
                "num": n.num if n.num is not None else "",
                "level": n.level,
                "index": n.idx,
                "date": latest_date or today,
                "date_latest": latest_date or today,
                "date_earliest": earliest_date or today,
                "today": today,
                "tags": ", ".join(tags),
                "file": n.file[:-3],
                "same": links_value(same_map.get(id(n))),
                "next": links_value(next_map.get(id(n))),
            }
            content = render_document(cfg, ctx, blocks)
            status = write_file(os.path.join(target, n.file), content,
                                dry=dry, force=force, locked_key=cfg["locked_key"])
            stats[status] += 1
            flag = "" if count else "  (空)"
            print(f"  {status:>12}  {n.file}   ({count} 条){flag}")
        print(f"  → {target}")

    print("\n[i] 合计：" + "，".join(f"{k} {v}" for k, v in sorted(stats.items())))
    check_snippet(cfg, dry, ups)


def check_snippet(cfg, dry, ups=()):
    snip = css_path(cfg)
    if not dry and not os.path.exists(snip):
        print(f"[!] CSS 片段没写成：{snip}\n"
              "    可以单独跑 python koodo2ob.py --sync-css 重试")
    if not dry:
        check_up_links(cfg, ups)


# ---------------------------------------------------------------- CSS 片段同步
# 配置只写一份：tag_presets。改完 json 跑一次脚本，CSS 里的标签染色段落
# 自动重写，不用再手动改 / 对三处。

AUTO_BEGIN = "/* ===== AUTO-TAGS:BEGIN  由 koodo2ob.py 按 koodo2ob.json 生成，别手改 ===== */"
AUTO_END = "/* ===== AUTO-TAGS:END ===== */"

# 已知高亮色：(整行文字, 胶囊底, 胶囊字, 深色主题整行)
CSS_SWATCH = {
    # 旧背景色键（兼容旧配置 / 旧 hex 预设）
    "#FEF3CD": ("#8C7421", "#F3E2AC", "#6B5714", "#D8BE63"),
    "#CDE9FA": ("#21648C", "#C4DFF2", "#164A6B", "#77AEDA"),
    "#CEFACD": ("#396A26", "#C9E8B8", "#2A4F1A", "#7FB86A"),
    "#F3C9C9": ("#8C2121", "#EFC0C0", "#6B1414", "#D98A8A"),
    # 新默认字体颜色本身（背景槽默认值）→ 沿用同一套浅/深/胶囊配色
    "#8C7421": ("#8C7421", "#F3E2AC", "#6B5714", "#D8BE63"),
    "#21648C": ("#21648C", "#C4DFF2", "#164A6B", "#77AEDA"),
    "#396A26": ("#396A26", "#C9E8B8", "#2A4F1A", "#7FB86A"),
    "#8C2121": ("#8C2121", "#EFC0C0", "#6B1414", "#D98A8A"),
}


def _rgb(h):
    h = (h or "").strip().lstrip("#")
    if len(h) == 3:
        h = "".join(c * 2 for c in h)
    if len(h) != 6:
        return (128, 128, 128)
    try:
        return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))
    except ValueError:
        return (128, 128, 128)


def _mix(a, b, t):
    ra, rb = _rgb(a), _rgb(b)
    return "#%02X%02X%02X" % tuple(
        max(0, min(255, round(x + (y - x) * t))) for x, y in zip(ra, rb))


def _rel_lum(hexv):
    def ch(v):
        x = v / 255.0
        return x / 12.92 if x <= 0.03928 else ((x + 0.055) / 1.055) ** 2.4
    r, g, b = _rgb(hexv)
    return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b)


def _swatch(hexv):
    """没登记过的色号也能出 CSS：按亮度自动加深/提亮（色槽颜色本身就是字体颜色基准）"""
    v = (hexv or "").strip().upper()
    if v in CSS_SWATCH:
        return CSS_SWATCH[v]
    lum = _rel_lum(v)
    light = _mix(v, "#000000", 0.55) if lum > 0.45 else v
    dark = _mix(v, "#FFFFFF", 0.35) if lum < 0.45 else v
    chip_bg = _mix(v, "#FFFFFF", 0.8)
    chip_fg = _mix(v, "#000000", 0.62) if lum > 0.45 else v
    return (light, chip_bg, chip_fg, dark)


def _tag_class_variants(tag):
    """#c/yellow 在 Obsidian 里的类名，各版本不一致，全列一遍：
    cm-tag-cyellow / cm-tag-c-yellow / cm-tag-c\\/yellow"""
    v = []

    def add(x):
        if x and x not in v:
            v.append(x)

    # 注意：类选择器里不能出现未转义的 /（.cm-tag-c/blue 是非法选择器，
    # 一条非法会让整条规则被丢弃），所以含斜杠时只写转义/变形版本。
    if "/" not in tag:
        add(tag)
        if tag.lower() != tag:
            add(tag.lower())
    else:
        for base in (tag, tag.lower()):
            add(base.replace("/", ""))
            add(base.replace("/", "-"))
            add(base.replace("/", "\\/"))
    return v


def _tag_hash_variants(tag):
    v = []

    def add(x):
        if x and x not in v:
            v.append(x)

    add(tag)
    if tag.lower() != tag:
        add(tag.lower())
    if "/" in tag:
        add(tag.replace("/", "-"))
    return v


def _editor_sels(tag):
    out = [f".cm-line:has(.cm-tag-{c})" for c in _tag_class_variants(tag)]
    if "/" in tag:
        out.append(f'.cm-line:has([class*="cm-tag-{tag}"])')
    out += [f'.markdown-rendered p:has(a.tag[href="#{h}"])'
            for h in _tag_hash_variants(tag)]
    return out


def _chip_sels(tag):
    out = [f".cm-tag-{c}" for c in _tag_class_variants(tag)]
    if "/" in tag:
        out.append(f'[class*="cm-tag-{tag}"]')
    out += [f'a.tag[href="#{h}"]' for h in _tag_hash_variants(tag)]
    return out


def build_tag_css(cfg):
    """按 tag_presets 生成整段标签染色规则（浅色 + 深色 + 胶囊）"""
    by_hex = {}
    for pname, preset in (cfg.get("tag_presets") or {}).items():
        for slot in TAG_SLOT_KEYS:
            sl = (preset or {}).get(slot) or {}
            hexv = str(sl.get("color") or "").strip().upper()
            tag = str(sl.get("label") or "").strip()
            if not tag or not hexv:
                continue
            bucket = by_hex.setdefault(hexv, [])
            if (tag, pname) not in bucket:
                bucket.append((tag, pname))

    lines = [AUTO_BEGIN,
             "/* 想换颜色/标签名：改 koodo2ob.json 的 tag_presets，再跑一次脚本 */",
             ""]
    for hexv in sorted(by_hex):
        line, chip_bg, chip_fg, dark = _swatch(hexv)
        items = by_hex[hexv]
        label = "、".join(f"{t}（{p}）" for t, p in items)
        lines.append(f"/* {hexv} → {label} */")
        ed, ch = [], []
        for tag, _ in items:
            ed += [x for x in _editor_sels(tag) if x not in ed]
            ch += [x for x in _chip_sels(tag) if x not in ch]
        lines.append(",\n".join(ed) + f" {{ color: {line}; }}")
        lines.append(",\n".join(ch) + f" {{ background: {chip_bg}; color: {chip_fg}; }}")
        lines.append(",\n".join(".theme-dark " + x for x in ed) + f" {{ color: {dark}; }}")
        lines.append(",\n".join(".theme-dark " + x for x in ch) + " { opacity: .85; }")
        lines.append("")
    lines.append(".koodo-item-date { color: var(--text-faint); font-size: 0.84em; line-height: 1.4; margin-bottom: 0.05em; }")
    lines.append(AUTO_END)
    return "\n".join(lines)


CSS_HEAD = """/* ============================================================
   Koodo 标注 → Obsidian  ·  标签染色片段
   ------------------------------------------------------------
   本文件由 koodo2ob.py 自动维护。
   改颜色 / 改标签名：改 koodo2ob.json 的 tag_presets，再跑一次脚本，
   下面 AUTO-TAGS 段落会整段重写，不用手改这个文件。

   安装：放进 <库>/.obsidian/snippets/
         设置 → 外观 → CSS 片段 → 刷新 → 打开「koodo-高亮」
   ------------------------------------------------------------
   三条铁律：
   1. 只染「整行文字色」和「胶囊色」，靠行末标签驱动。
      原理：Live Preview 里标签会挂 cm-tag-<名字> 这个 class。
   2. 标签名必须是 ASCII。#观点 这种中文会被抹成 cm-tag-，匹配不上。
   3. 绝不碰 mark / .cm-highlight 的背景色（高亮交给 Style Obmd）。
   ============================================================ */"""


def css_path(cfg):
    return os.path.join(cfg.get("vault") or "", ".obsidian",
                        "snippets", "koodo-高亮.css")


def sync_css(cfg):
    """把 tag_presets 同步进 CSS 片段，返回 created/updated/unchanged/skip"""
    if not cfg.get("vault") or not os.path.isdir(cfg["vault"]):
        return "skip"
    path = css_path(cfg)
    block = build_tag_css(cfg)
    old = ""
    if os.path.exists(path):
        try:
            with open(path, encoding="utf-8") as f:
                old = f.read()
        except UnicodeDecodeError:
            old = ""
    m1 = old.find("/* ---------- ①")
    m2 = old.find("   ④ 高亮")
    if m1 >= 0 and m2 > m1:
        # 老的手写版（①②③）：整段换成自动段，④⑤ 的排查说明留着。
        # 这条优先于 AUTO 判断，这样上一版写坏的文件也能自动纠正。
        cut = old.rfind("/* ====", 0, m2)
        if cut <= m1:
            cut = m2
        new = old[:m1].rstrip() + "\n\n" + block + "\n\n" + old[cut:]
    elif AUTO_BEGIN in old and AUTO_END in old:
        i = old.index(AUTO_BEGIN)
        j = old.index(AUTO_END) + len(AUTO_END)
        new = old[:i] + block + old[j:]
    elif old:
        new = old.rstrip() + "\n\n" + block + "\n"
    else:
        new = CSS_HEAD + "\n\n" + block + "\n"
    if new == old:
        return "unchanged"
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(new)
    return "created" if not old else "updated"


def resolve_book_link(cfg, bk):
    """{booklink} 的值：默认是 koodo-reader://open-book?bookKey=xxx"""
    tpl = cfg.get("book_link")
    if not tpl:
        tpl = "koodo-reader://open-book?bookKey={bookKey}"
    return fill(tpl, {"bookKey": bk, "book": bk})


def vault_note_names(vault):
    """{小写文件名: [相对路径, …]}"""
    names = defaultdict(list)
    if not vault or not os.path.isdir(vault):
        return names
    for root, dirs, files in os.walk(vault):
        dirs[:] = [d for d in dirs if d not in (".obsidian", ".trash", ".git")]
        rel = os.path.relpath(root, vault)
        for f in files:
            if f.lower().endswith(".md"):
                names[f[:-3].lower()].append(
                    f[:-3] if rel == "." else os.path.join(rel, f[:-3]))
    return names


def _norm(p):
    return p.replace("\\", "/").strip("/").lower()


def check_up_links(cfg, targets):
    """up 目标在库里找不到 / 有重名时提醒一句"""
    if not targets:
        return
    have = vault_note_names(cfg.get("vault"))
    if not have:
        return
    allp = {_norm(p) for ps in have.values() for p in ps}
    miss, dup = [], []
    for t in targets:
        tl = _norm(t)
        if "/" in tl:
            # 带路径的（Learning/B.Books Details/书名）按完整路径比
            if not (tl in allp or any(p.endswith("/" + tl) for p in allp)):
                miss.append(t)
        elif tl not in have:
            miss.append(t)
        elif len(have[tl]) > 1:
            dup.append((t, have[tl]))
    if miss:
        print("\n[!] 这些 up 目标在库里没有同名笔记，链过去会是空页：")
        for t in miss:
            print(f"    [[{t}]]")
        print("    （MOC 改名了、或还没建；可以先把 up_dir 改成实际文件夹）")
    if dup:
        print("\n[!] 这些 up 目标在库里有重名笔记，[[书名]] 不一定指到你想要的那页：")
        for t, paths in dup:
            print(f"    [[{t}]]")
            for p in paths[:4]:
                print(f"        {p}")
        print("    （在面包屑里点进去看一眼；要精确就把某一页改名，例如加「·详情」）")


def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass

    script_dir = os.path.dirname(os.path.abspath(__file__))
    cfg, cfg_path = load_config(script_dir)

    ap = argparse.ArgumentParser()
    ap.add_argument("--src")
    ap.add_argument("--vault")
    ap.add_argument("--out")
    ap.add_argument("--book")
    ap.add_argument("--book-dir")
    ap.add_argument("--chapters")
    ap.add_argument("--depth", type=int)
    ap.add_argument("--list", action="store_true")
    ap.add_argument("--tree", action="store_true")
    ap.add_argument("--dry", action="store_true")
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--sync-css", action="store_true",
                    help="只按当前配置重写 CSS 片段，不生成笔记")
    args = ap.parse_args()

    if args.sync_css:
        st = sync_css(cfg)
        print(f"[i] CSS 片段：{st} → {css_path(cfg)}")
        return

    if not any([args.src, args.vault, args.book, args.chapters, args.list,
                args.tree, args.dry, args.force, args.depth, args.book_dir]):
        menu(cfg, cfg_path, args)
        return

    src = args.src or cfg.get("src")
    if not src or not os.path.isdir(src):
        sys.exit("[x] 需要 --src 指定 JSON 文件夹")
    if args.book_dir:
        cfg["book_dir"] = args.book_dir
    if cfg.get("use_toc", True) and not (cfg.get("book_dir") and os.path.isdir(cfg["book_dir"])):
        print("[i] 没设 Koodo 书库目录（book_dir），按 Koodo 章节分组，没有层级")
    recs = load_records(src)
    books, names = group_by_book(recs)
    items = sorted(books.items(), key=lambda kv: names[kv[0]])
    saved_depth = cfg.get("depth")
    if args.depth:
        cfg["depth"] = args.depth

    if args.list or args.tree:
        if args.book:
            items = [(bk, ch) for bk, ch in items
                     if args.book in names[bk] or args.book == bk]
        print(f"[i] {len(recs)} 条标注，{len(items)} 本书")
        for bk, _ in items:
            roots, flat, mode = prepare_book(books, names, bk, cfg)
            print(f"\n《{names[bk]}》  {len(roots)} 顶层 / {len(flat)} 节  "
                  f"[{mode_label(mode)}]")
            show_tree(roots)
        return

    vault = args.vault or cfg.get("vault")
    if not vault or not os.path.isdir(vault):
        sys.exit(f"[x] 库目录不对：{vault}")
    cfg["vault"] = vault
    if args.out:
        cfg["out_dir"] = args.out
    cfg["src"] = src
    # --depth 只对这次生效，别写回配置文件（否则下次"默认"偷偷变了）
    keep = dict(cfg)
    keep["depth"] = saved_depth
    save_config(keep, cfg_path)

    if args.book:
        chosen = [(bk, ch) for bk, ch in items
                  if args.book in names[bk] or args.book == bk]
    else:
        chosen = items
    want_map = {}
    if args.chapters:
        if len(chosen) != 1:
            sys.exit("[x] --chapters 只能配合 --book 用在单本书上（行号是每本书各自的）")
        sel = {int(x) for x in re.split(r"[,，\s]+", args.chapters) if x.isdigit()}
        for bk, _ in chosen:
            want_map[bk] = sel

    run(books, names, cfg, chosen, want_map, dry=args.dry, force=args.force)


if __name__ == "__main__":
    main()
