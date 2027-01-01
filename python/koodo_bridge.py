#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""koodo_bridge.py —— Obsidian 插件用的 JSON 接口层（只依赖标准库 + Calibre）

由 calibre-debug 运行：
    calibre-debug -e koodo_bridge.py -- --catalog --koodo-dir <dir> --out result.json

命令：
  --catalog            书架数据（有标注的书 + 统计 + 导入状态）
  --toc --key <bk>     一本书的目录树（含每节标注数）
  --notes [--book bk]  全部 / 某本书的高亮与批注
  --job <job.json>     执行导入（可 dry-run）；job 里带 bookKey、目标文件夹、颗粒度计划
  --locate --key <noteKey>  查一条标注在已生成文件里的位置（按 state）

只读 Koodo 数据；写只写到 Obsidian 库里的目标文件夹和 state 文件。
"""
import argparse
import ctypes
import hashlib
import json
import os
import re
import sqlite3
import subprocess
import sys
import time
import traceback
from collections import defaultdict
from urllib.parse import quote

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
import koodo2ob as K


# ---------------------------------------------------------------- 基础

OLD_COLORS = {
    0: ("background", "#FEF3CD"),
    1: ("background", "#FBFACC"),
    2: ("background", "#CEFACD"),
    3: ("background", "#CDE9FA"),
    4: ("underline", "#FF0000"),
    5: ("underline", "#000080"),
    6: ("underline", "#0000FF"),
    7: ("underline", "#2EFF2E"),
}


def connect_ro(path):
    if not os.path.exists(path):
        raise FileNotFoundError(path)
    uri = "file:" + quote(path.replace("\\", "/"), safe="/:") + "?mode=ro"
    con = sqlite3.connect(uri, uri=True, timeout=10)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA query_only=1")
    con.execute("PRAGMA busy_timeout=10000")
    return con


def default_config():
    return json.loads(json.dumps(K.DEFAULT_CONFIG, ensure_ascii=False))


def merge_config(base_path=None, overrides=None):
    cfg = default_config()
    if base_path and os.path.exists(base_path):
        try:
            with open(base_path, encoding="utf-8") as f:
                user = json.load(f)
            for k, v in user.items():
                if k not in cfg:
                    continue
                if isinstance(cfg[k], dict) and isinstance(v, dict):
                    if k in ("book_overrides",):
                        cfg[k] = v
                    elif k == "tag_presets":
                        sample = next((x for x in v.values() if isinstance(x, dict)), {})
                        if sample and all(sk in K.TAG_SLOT_KEYS for sk in sample.keys()):
                            # 新版 8 色槽结构：插件发来的是完整设置，整体替换
                            np = K.normalize_tag_presets(v)
                            if np:
                                cfg[k] = np
                        else:
                            merged = json.loads(json.dumps(cfg[k], ensure_ascii=False))
                            for pname, pm in v.items():
                                if isinstance(pm, dict):
                                    merged[pname] = pm
                            np = K.normalize_tag_presets(merged)
                            if np:
                                cfg[k] = np
                    else:
                        cfg[k].update(v)
                else:
                    cfg[k] = v
        except Exception as e:
            sys.stderr.write(f"[bridge] config 读不动，用默认值: {e}\n")
    if overrides:
        for k, v in overrides.items():
            if v is None:
                continue
            if isinstance(v, dict) and isinstance(cfg.get(k), dict) and k != "book_overrides":
                cfg[k].update(v)
            else:
                cfg[k] = v
    return cfg


def locate_paths(args, cfg):
    koodo_dir = args.koodo_dir or ""
    if not koodo_dir:
        bd = cfg.get("book_dir") or ""
        if bd:
            koodo_dir = os.path.dirname(os.path.normpath(bd))
    if not koodo_dir:
        raise ValueError("需要 --koodo-dir（Koodo Reader 的数据目录，里面有 config/ 和 book/）")
    notes_db = args.notes_db or os.path.join(koodo_dir, "config", "notes.db")
    books_db = args.books_db or os.path.join(koodo_dir, "config", "books.db")
    return {
        "koodo_dir": koodo_dir,
        "notes_db": notes_db,
        "books_db": books_db,
        "book_dir": os.path.join(koodo_dir, "book"),
        "cover_dir": os.path.join(koodo_dir, "cover"),
        "config_json": os.path.join(koodo_dir, "config", "config.json"),
    }


def fmt_date(raw):
    if isinstance(raw, dict):
        d = raw
    else:
        s = str(raw or "").strip()
        if not s:
            return ""
        if s.startswith("{"):
            try:
                d = json.loads(s)
            except Exception:
                return s[:10]
        else:
            return s[:10]
    try:
        return "%04d-%02d-%02d" % (int(d.get("year") or 0), int(d.get("month") or 1), int(d.get("day") or 1))
    except Exception:
        return ""


def norm_color(raw):
    style, color = "background", "#FEF3CD"
    if isinstance(raw, int) or (isinstance(raw, str) and raw.strip().isdigit()):
        v = int(raw)
        style, color = OLD_COLORS.get(v, ("background", "#FEF3CD"))
    elif isinstance(raw, str) and "-" in raw:
        style, color = raw.split("-", 1)
        style = (style or "background").strip().lower()
        color = (color or "#FEF3CD").strip().upper()
    if not color.startswith("#") or len(color) != 7:
        color = "#FEF3CD"
    if color == "#FBFACC":            # 旧版浅黄 → 与黄同义，才能映射到同一标签
        color = "#FEF3CD"
    return style, color


def parse_tags(raw):
    if raw is None:
        return []
    if isinstance(raw, list):
        return [str(x) for x in raw if str(x).strip()]
    s = str(raw).strip()
    if not s:
        return []
    if s.startswith("["):
        try:
            arr = json.loads(s)
            if isinstance(arr, list):
                return [str(x) for x in arr if str(x).strip()]
        except Exception:
            pass
    return [x.strip() for x in re.split(r"[,，;；]", s) if x.strip()]


def parse_range_db(raw):
    try:
        d = json.loads(raw) if isinstance(raw, str) else (raw or {})
    except Exception:
        d = {}
    if not isinstance(d, dict):
        d = {}
    r = d.get("characterRange") or {}
    page = d.get("page")
    try:
        page = int(page) if page is not None and str(page).strip() != "" else None
    except (TypeError, ValueError):
        page = None
    try:
        return int(r.get("start") or 0), int(r.get("end") or 0), page
    except (TypeError, ValueError):
        return 0, 0, page


def parse_cfi_doc(raw):
    try:
        d = json.loads(raw) if isinstance(raw, str) else (raw or {})
        return int(d.get("chapterDocIndex") or 0)
    except Exception:
        return 0


def sha1_text(s):
    return hashlib.sha1(s.encode("utf-8")).hexdigest()


def book_file_hint(paths, key):
    """Koodo 书库目录里没有 <key>.<ext> 时，退回 books.db 记的原书路径
    （Koodo 没把文件收进 book/ 的书，如部分导入的书）。返回 "" 表示不用兜底。"""
    if K.find_book_file(paths.get("book_dir"), key):
        return ""
    p = ""
    try:
        con = connect_ro(paths["books_db"])
        row = con.execute("SELECT path FROM books WHERE key=?", (key,)).fetchone()
        con.close()
        p = (row[0] if row else "") or ""
    except Exception:
        return ""
    return p if p and os.path.exists(p) else ""


def load_books_meta(books_db):
    meta = {}
    if not os.path.exists(books_db):
        return meta
    con = connect_ro(books_db)
    try:
        cols = [r[1] for r in con.execute("PRAGMA table_info(books)")]
        want = [c for c in ("key", "name", "author", "description", "md5", "cover",
                            "format", "publisher", "isbn", "size", "path", "language")
                if c in cols]
        if "key" in want:
            for row in con.execute("SELECT " + ",".join(want) + " FROM books"):
                d = {c: row[c] for c in want}
                meta[d.get("key") or ""] = d
    finally:
        con.close()
    return meta


def load_records_db(paths, book_key=None):
    """直接读 notes.db，产出和 K.load_records(JSON) 同构的列表"""
    con = connect_ro(paths["notes_db"])
    try:
        cols = [r[1] for r in con.execute("PRAGMA table_info(notes)")]
        if book_key:
            rows = con.execute("SELECT * FROM notes WHERE bookKey=?", (book_key,)).fetchall()
        else:
            rows = con.execute("SELECT * FROM notes").fetchall()
    finally:
        con.close()
    meta = load_books_meta(paths["books_db"])
    recs = []
    seen = set()
    for raw in rows:
        d = {c: raw[c] for c in cols}
        key = str(d.get("key") or "")
        if not key or key in seen:
            continue
        typ = str(d.get("type") or "text").lower()
        if typ not in ("text", "markdown"):
            continue
        text = K.soft(str(d.get("text") or ""))
        raw_notes = K.soft(str(d.get("notes") or ""))
        is_annotation = raw_notes == "annotation"
        notes = "" if is_annotation else raw_notes
        if not text.strip() and not notes.strip():
            continue
        seen.add(key)
        bk = str(d.get("bookKey") or "")
        bm = meta.get(bk) or {}
        style, color = norm_color(d.get("color"))
        s, e, page = parse_range_db(d.get("range"))
        tags = parse_tags(d.get("tag"))
        kind = "annotation" if is_annotation else ("note" if notes.strip() else "highlight")
        recs.append({
            "key": key,
            "bookKey": bk,
            "bookName": bm.get("name") or "未命名",
            "chapter": str(d.get("chapter") or ""),
            "chapterIndex": int(d.get("chapterIndex") or 0),
            "date": fmt_date(d.get("date")),
            "docCfi": parse_cfi_doc(d.get("cfi")),
            "text": text,
            "notes": notes,
            "kind": kind,
            "noteType": typ if typ in ("markdown", "html") else "text",
            "tag": ",".join(tags),
            "tags": tags,
            "color": color,
            "style": style,
            "start": s,
            "end": e,
            "page": page,
        })
    return recs


def _hash_fields(r):
    return [r["key"], r["text"], r["notes"], r["color"], r["style"], r["tag"],
            r["date"], r["chapter"], r["chapterIndex"], r["page"], r["start"], r["end"]]


def book_hash(recs):
    rows = sorted((_hash_fields(r) for r in recs), key=lambda x: x[0])
    return hashlib.sha1(json.dumps(rows, ensure_ascii=False).encode("utf-8")).hexdigest()


def read_state(path):
    if not path or not os.path.exists(path):
        return {"version": 1, "books": {}}
    try:
        with open(path, encoding="utf-8") as f:
            st = json.load(f)
        if not isinstance(st, dict) or "books" not in st:
            return {"version": 1, "books": {}}
        return st
    except Exception:
        return {"version": 1, "books": {}}


def write_state(path, state):
    if not path:
        return
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        json.dump(state, f, ensure_ascii=False, indent=1)
    os.replace(tmp, path)


# ---------------------------------------------------------------- 回收站 / 丢弃

class _SHFILEOPSTRUCTW(ctypes.Structure):
    """SHFILEOPSTRUCTW（全平台可定义；只在 Windows 上真正调用）"""
    _fields_ = [("hwnd", ctypes.c_void_p), ("wFunc", ctypes.c_uint),
                ("pFrom", ctypes.c_wchar_p), ("pTo", ctypes.c_wchar_p),
                ("fFlags", ctypes.c_ushort), ("fAnyOperationsAborted", ctypes.c_int),
                ("hNameMappings", ctypes.c_void_p), ("lpszProgressTitle", ctypes.c_wchar_p)]


def _win_recycle(path):
    """Windows：SHFileOperationW + FOF_ALLOWUNDO → 移入系统回收站（纯 ctypes，无第三方库）"""
    op = _SHFILEOPSTRUCTW()
    op.hwnd = None
    op.wFunc = 3                     # FO_DELETE
    op.pFrom = os.path.abspath(path) + "\0\0"
    op.pTo = None
    op.fFlags = 0x0040 | 0x0010 | 0x0004 | 0x0400   # ALLOWUNDO | NOCONFIRMATION | SILENT | NOERRORUI
    try:
        res = ctypes.windll.shell32.SHFileOperationW(ctypes.byref(op))
    except Exception:
        return False
    return res == 0 and not os.path.exists(path)


def os_trash(path):
    """把单个文件移到系统回收站（macOS Finder / Linux gio trash / Windows 回收站）。失败返回 False。"""
    try:
        if os.name == "nt":
            return _win_recycle(path)
        if sys.platform == "darwin":
            r = subprocess.run(["osascript", "-e",
                                'tell application "Finder" to delete (POSIX file "%s" as alias)' % path.replace('"', '\\"')],
                               capture_output=True, timeout=20)
            return r.returncode == 0 and not os.path.exists(path)
        r = subprocess.run(["gio", "trash", "--", path], capture_output=True, timeout=20)
        return r.returncode == 0 and not os.path.exists(path)
    except Exception:
        return False


# ---------------------------------------------------------------- Koodo 配置
# Koodo 2.5.x 把书架 / 阅读进度 / 标签等配置写进 Electron 的 localStorage（LevelDB），
# 数据目录下的 config/config.json 只是旧版遗留（可能是几个月前的旧值）。
# 这里用纯标准库读 Chromium LocalStorage LevelDB（.ldb SSTable + .log WAL，含 Snappy 解压），
# 读不到再退回 config.json。

_LDB_MAGIC = b"\x57\xfb\x80\x8b\x24\x75\x47\xdb"
_LS_CONFIG_KEYS = ("shelfList", "sortedShelfList", "recordLocation", "favoriteBooks", "deletedBooks", "noteTags", "recentBooks")


def _varint(buf, i):
    result, shift = 0, 0
    while True:
        b = buf[i]
        i += 1
        result |= (b & 0x7F) << shift
        if not (b & 0x80):
            return result, i
        shift += 7
        if shift > 70:
            raise ValueError("varint too long")


def _snappy_decompress(data):
    n, shift, i = 0, 0, 0
    while True:
        b = data[i]
        i += 1
        n |= (b & 0x7F) << shift
        if not (b & 0x80):
            break
        shift += 7
    out = bytearray()
    while i < len(data):
        tag = data[i]
        i += 1
        typ = tag & 3
        if typ == 0:
            ln = tag >> 2
            if ln < 60:
                ln += 1
            else:
                extra = ln - 59
                ln = int.from_bytes(data[i:i + extra], "little") + 1
                i += extra
            out += data[i:i + ln]
            i += ln
        else:
            if typ == 1:
                ln = ((tag >> 2) & 7) + 4
                off = ((tag >> 5) << 8) | data[i]
                i += 1
            elif typ == 2:
                ln = (tag >> 2) + 1
                off = int.from_bytes(data[i:i + 2], "little")
                i += 2
            else:
                ln = (tag >> 2) + 1
                off = int.from_bytes(data[i:i + 4], "little")
                i += 4
            if off <= 0 or off > len(out):
                raise ValueError("bad snappy copy offset")
            start = len(out) - off
            for k in range(ln):
                out.append(out[start + k])
    if len(out) != n:
        raise ValueError("snappy length mismatch")
    return bytes(out)


def _ldb_block(data, off, size):
    raw = data[off:off + size]
    ctype = data[off + size]
    if ctype == 0:
        blk = raw
    elif ctype == 1:
        blk = _snappy_decompress(raw)
    else:
        raise ValueError("unsupported block compression %s" % ctype)
    return blk


def _ldb_block_entries(blk):
    if len(blk) < 4:
        return
    num_restarts = int.from_bytes(blk[-4:], "little")
    limit = len(blk) - 4 - num_restarts * 4
    if limit < 0:
        return
    i, prev = 0, b""
    while i < limit:
        shared, i = _varint(blk, i)
        non_shared, i = _varint(blk, i)
        vlen, i = _varint(blk, i)
        if i + non_shared + vlen > limit:
            break
        key = prev[:shared] + blk[i:i + non_shared]
        i += non_shared
        val = blk[i:i + vlen]
        i += vlen
        yield key, val
        prev = key


def _ldb_handle(buf, i):
    off, i = _varint(buf, i)
    size, i = _varint(buf, i)
    return (off, size), i


def _read_ldb_file(path):
    data = open(path, "rb").read()
    if len(data) < 48 or data[-8:] != _LDB_MAGIC:
        return []
    footer = data[-48:]
    _, j = _ldb_handle(footer, 0)
    idx_h, _ = _ldb_handle(footer, j)
    index_blk = _ldb_block(data, idx_h[0], idx_h[1])
    out = []
    for _ikey, ival in _ldb_block_entries(index_blk):
        data_h, _ = _ldb_handle(ival, 0)
        blk = _ldb_block(data, data_h[0], data_h[1])
        for k, v in _ldb_block_entries(blk):
            if len(k) >= 8:
                tag = int.from_bytes(k[-8:], "little")
                out.append((tag >> 8, k[:-8], tag & 0xFF, v))
    return out


def _read_ldb_log(path):
    data = open(path, "rb").read()
    recs = []
    pos = 0
    pending = b""
    while pos + 7 <= len(data):
        rem = 32768 - (pos % 32768)
        if rem < 7:
            pos += rem
            continue
        length = data[pos + 4] | (data[pos + 5] << 8)
        typ = data[pos + 6]
        if pos + 7 + length > len(data):
            break
        payload = data[pos + 7:pos + 7 + length]
        pos += 7 + length
        if typ == 0 or length == 0:
            continue
        if typ == 1:
            batch = payload
        elif typ == 2:
            pending = payload
            continue
        elif typ == 3:
            pending += payload
            continue
        elif typ == 4:
            batch = pending + payload
            pending = b""
        else:
            continue
        if len(batch) < 12:
            continue
        seq = int.from_bytes(batch[:8], "little")
        count = int.from_bytes(batch[8:12], "little")
        i = 12
        for c in range(count):
            if i >= len(batch):
                break
            tag = batch[i]
            i += 1
            klen, i = _varint(batch, i)
            key = batch[i:i + klen]
            i += klen
            if tag == 1:
                vlen, i = _varint(batch, i)
                val = batch[i:i + vlen]
                i += vlen
                recs.append((seq + c, key, 1, val))
            elif tag == 0:
                recs.append((seq + c, key, 0, b""))
            else:
                break
    return recs


def _read_leveldb_latest(dirpath):
    allrecs = []
    try:
        names = os.listdir(dirpath)
    except Exception:
        return {}
    for name in names:
        p = os.path.join(dirpath, name)
        try:
            if name.endswith(".ldb"):
                allrecs.extend(_read_ldb_file(p))
            elif name.endswith(".log"):
                allrecs.extend(_read_ldb_log(p))
        except Exception as e:
            sys.stderr.write("[bridge] localStorage 分片读不动 %s: %s\n" % (name, e))
    allrecs.sort(key=lambda x: x[0])
    latest = {}
    for seq, key, typ, val in allrecs:
        latest[key] = (seq, typ, val)
    return latest


def _decode_ls_value(v):
    if not v:
        return ""
    if v[0] == 0:
        return v[1:].decode("utf-16-le", "replace")
    return v[1:].decode("latin-1", "replace")


def _localstorage_dirs():
    out = []
    env = os.environ.get("KOODO_LOCALSTORAGE_DIR")
    if env:
        out.append(env)
    home = os.path.expanduser("~")
    appdata = os.environ.get("APPDATA")
    names = ("koodo-reader", "Koodo Reader")
    if appdata:
        for n in names:
            out.append(os.path.join(appdata, n, "Local Storage", "leveldb"))
    if sys.platform == "darwin":
        for n in names:
            out.append(os.path.join(home, "Library", "Application Support", n, "Local Storage", "leveldb"))
    elif sys.platform != "win32":
        xdg = os.environ.get("XDG_CONFIG_HOME") or os.path.join(home, ".config")
        for n in names:
            out.append(os.path.join(xdg, n, "Local Storage", "leveldb"))
    return out


def read_localstorage_config():
    """读 Electron localStorage 里 Koodo 的配置；返回 None 表示找不到可读的存储。"""
    for d in _localstorage_dirs():
        if not os.path.isdir(d):
            continue
        latest = _read_leveldb_latest(d)
        if not latest:
            continue
        found = {}
        for rawkey, (seq, typ, val) in latest.items():
            if typ != 1:
                continue
            try:
                ks = rawkey.decode("latin-1", "ignore")
            except Exception:
                continue
            name = ks.split("\x01")[-1]
            if name not in _LS_CONFIG_KEYS:
                continue
            try:
                raw = _decode_ls_value(val)
                found[name] = json.loads(raw)
            except Exception:
                # 有些浏览器值没有带编码字节前缀，直接按 JSON 试一次
                try:
                    found[name] = json.loads(raw[1:] if raw[:1] in ("\x00", "\x01") else raw)
                except Exception:
                    pass
        if found:
            sys.stderr.write("[bridge] Koodo 配置来自 localStorage: %s\n" % d)
            return found
    return None


def _parse_json_fields(d):
    for k in ("recordLocation", "favoriteBooks", "shelfList", "sortedShelfList", "deletedBooks", "noteTags", "recentBooks"):
        if isinstance(d.get(k), str):
            try:
                d[k] = json.loads(d[k])
            except Exception:
                d[k] = [] if k in ("sortedShelfList", "deletedBooks", "noteTags", "recentBooks") else {}
    return d


def read_koodo_config(koodo_dir):
    d = {}
    p = os.path.join(koodo_dir, "config", "config.json")
    try:
        with open(p, encoding="utf-8") as f:
            legacy = json.load(f)
        if isinstance(legacy, dict):
            d = _parse_json_fields(legacy)
    except Exception:
        d = {}
    try:
        ls = read_localstorage_config()
    except Exception as e:
        sys.stderr.write("[bridge] 读 localStorage 失败，用 config.json 旧值: %s\n" % e)
        ls = None
    if ls:
        for k, v in ls.items():
            # 只覆盖真正读到的键；localStorage 里的空 dict 不覆盖旧值（旧版没有该键）
            if v is not None and not (isinstance(v, (dict, list)) and len(v) == 0 and d.get(k)):
                d[k] = v
    return d


def progress_map(koodo_cfg):
    out = {}
    rl = koodo_cfg.get("recordLocation")
    if isinstance(rl, dict):
        for bk, v in rl.items():
            try:
                if isinstance(v, str):
                    v = json.loads(v)
                if isinstance(v, dict):
                    pct = v.get("percentage")
                    if pct is not None and str(pct).strip() != "":
                        # 0–100 的百分数，保留两位小数（例如 1.10 表示 1.10%）
                        out[bk] = round(max(0.0, min(100.0, float(pct) * 100.0)), 2)
            except Exception:
                pass
    return out


def find_cover(cover_dir, key):
    for ext in (".jpeg", ".jpg", ".png", ".webp", ".gif"):
        p = os.path.join(cover_dir, key + ext)
        if os.path.exists(p):
            return p
    return None


def book_file(book_dir, key, fmt):
    ext = "." + (fmt or "").lower()
    for e in [ext] if ext != "." else []:
        p = os.path.join(book_dir, key + e)
        if os.path.exists(p):
            return p
    return None


def inspect_files(vault, st):
    """对比 state 记录的文件 hash 与磁盘内容 → 手改 / 缺失 / 锁定 的计数。

    与 cmd_job 的判定保持一致：锁定（koodo_locked: true）优先；其次读盘文本按 \\n 归一后比 sha1；
    磁盘上找不到或读不了算缺失（下次同步会当作新建重新生成）。
    """
    out = {"edited": 0, "missing": 0, "locked": 0}
    files = st.get("files") or {}
    target = (st.get("target") or "").strip()
    if not files or not target or not vault:
        return out
    try:
        base = _resolve_target(vault, target)
    except Exception:
        return out
    for fn, info in files.items():
        fp = os.path.join(base, fn)
        if not os.path.exists(fp):
            out["missing"] += 1
            continue
        txt = _read_text(fp)
        if txt is None:
            out["missing"] += 1
            continue
        locked_key = re.escape("koodo_locked")
        if re.search(rf"^{locked_key}:\s*true", txt, re.M):
            out["locked"] += 1
            continue
        if isinstance(info, dict) and info.get("edited"):
            # 追加过新条目的手改文件：内容与机器生成不同，仍算手改（不会被整篇覆盖）
            out["edited"] += 1
            continue
        prev = info.get("hash") if isinstance(info, dict) else ""
        if prev and sha1_text(txt) != prev:
            out["edited"] += 1
    return out


# ---------------------------------------------------------------- catalog

def cmd_catalog(args, cfg):
    paths = locate_paths(args, cfg)
    recs = load_records_db(paths)
    meta = load_books_meta(paths["books_db"])
    kcfg = read_koodo_config(paths["koodo_dir"])
    prog = progress_map(kcfg)
    fav_raw = kcfg.get("favoriteBooks")
    if isinstance(fav_raw, str):
        try:
            fav_raw = json.loads(fav_raw)
        except Exception:
            fav_raw = []
    if isinstance(fav_raw, dict):
        fav_set = set(str(x) for x in fav_raw.keys())
    elif isinstance(fav_raw, list):
        fav_set = set(str(x) for x in fav_raw)
    else:
        fav_set = set()
    recent = kcfg.get("recentBooks") if isinstance(kcfg.get("recentBooks"), list) else []
    recent_rank = {}
    for i, rk in enumerate(recent):
        s_rk = str(rk)
        if s_rk and s_rk not in recent_rank:
            recent_rank[s_rk] = i
    shelves = kcfg.get("shelfList") if isinstance(kcfg.get("shelfList"), dict) else {}
    book_shelves = defaultdict(list)
    for sname, keys in shelves.items():
        if isinstance(keys, list):
            for bk in keys:
                book_shelves[bk].append(sname)
    # 书架顺序跟 Koodo 侧边栏一致：sortedShelfList 优先，其余按 shelfList 键补后面
    sorted_names = kcfg.get("sortedShelfList") if isinstance(kcfg.get("sortedShelfList"), list) else []
    seen_names = set()
    shelf_order = []
    for sname in list(sorted_names) + list(shelves.keys()):
        if not isinstance(sname, str) or sname in seen_names or sname not in shelves:
            continue
        keys = shelves.get(sname)
        if not isinstance(keys, list):
            continue
        seen_names.add(sname)
        shelf_order.append({"name": sname, "total": len(keys)})

    by_book = defaultdict(list)
    for r in recs:
        by_book[r["bookKey"]].append(r)

    state_path = args.state or ""
    state = read_state(state_path)
    st_books = state.get("books") or {}

    keys = list(by_book.keys())
    if args.all:
        keys = list(meta.keys())
        for bk in by_book:
            if bk not in meta:
                keys.append(bk)

    books = []
    for bk in keys:
        rs = by_book.get(bk, [])
        bm = meta.get(bk) or {}
        nb = sum(1 for r in rs if r["notes"].strip())
        hc = sum(1 for r in rs if (r.get("kind") or ("note" if r["notes"].strip() else "highlight")) == "highlight")
        nc = sum(1 for r in rs if (r.get("kind") or ("note" if r["notes"].strip() else "highlight")) == "note")
        hs = book_hash(rs) if rs else ""
        st = st_books.get(bk) or {}
        imported_hash = st.get("hash") or ""
        imported = bool(imported_hash) or bool(st.get("files"))
        files = st.get("files") or {}
        fmt = (bm.get("format") or "").lower()
        bp = book_file(paths["book_dir"], bk, fmt)
        last_key = max((r["key"] for r in rs), default="")
        fstats = inspect_files(cfg.get("vault") or "", st) if st else {"edited": 0, "missing": 0, "locked": 0}
        books.append({
            "key": bk,
            "name": bm.get("name") or (rs[0]["bookName"] if rs else "未命名"),
            "author": bm.get("author") or "",
            "format": fmt,
            "publisher": bm.get("publisher") or "",
            "description": bm.get("description") or "",
            "isbn": bm.get("isbn") or "",
            "md5": bm.get("md5") or "",
            "cover": find_cover(paths["cover_dir"], bk) or "",
            "hasFile": bool(bp),
            "bookPath": bp or "",
            "progress": prog.get(bk, 0),
            "recentRank": recent_rank.get(bk, -1),
            "favorite": bk in fav_set,
            "shelves": book_shelves.get(bk) or [],
            "notes": len(rs),
            "annotations": nb,
            "highlightCount": hc,
            "noteCount": nc,
            "chapters": len({r["chapter"] for r in rs}),
            "lastKey": last_key,
            "hash": hs,
            "imported": imported,
            "importedHash": imported_hash,
            "dirty": bool(imported) and imported_hash != hs,
            "fileCount": len(files),
            "editedFiles": fstats["edited"],
            "missingFiles": fstats["missing"],
            "lockedFiles": fstats["locked"],
            "importedAt": st.get("importedAt") or "",
            "target": st.get("target") or "",
        })
    books.sort(key=lambda b: (-(int(b["lastKey"]) if str(b["lastKey"]).isdigit() else 0), b["name"]))
    return {
        "ok": True,
        "koodoDir": paths["koodo_dir"],
        "notesDb": paths["notes_db"],
        "count": len(books),
        "notesTotal": len(recs),
        "shelfOrder": shelf_order,
        "presets": list((cfg.get("tag_presets") or {}).keys()),
        "tagPreset": cfg.get("tag_preset"),
        "defaultDepth": int(cfg.get("depth") or 1),
        "books": books,
    }


# ---------------------------------------------------------------- notes

def cmd_notes(args, cfg):
    paths = locate_paths(args, cfg)
    recs = load_records_db(paths, args.book or None)
    meta = load_books_meta(paths["books_db"])
    kcfg = read_koodo_config(paths["koodo_dir"])
    out = []
    seen_tags = []
    for r in recs:
        kind = r.get("kind") or ("note" if r["notes"].strip() else "highlight")
        if kind == "annotation":
            continue
        bm = meta.get(r["bookKey"]) or {}
        for t in r.get("tags") or []:
            if t not in seen_tags:
                seen_tags.append(t)
        out.append({
            "key": r["key"],
            "bookKey": r["bookKey"],
            "bookName": bm.get("name") or r["bookName"],
            "chapter": r["chapter"],
            "chapterIndex": r["chapterIndex"],
            "date": r["date"],
            "kind": kind,
            "text": r["text"],
            "notes": r["notes"],
            "noteType": r.get("noteType") or "text",
            "color": r["color"],
            "style": r["style"],
            "tags": r["tags"],
            "page": r["page"],
            "hasNote": bool(r["notes"].strip()),
        })
    out.sort(key=lambda x: int(x["key"]) if str(x["key"]).isdigit() else 0, reverse=True)
    # 标签2：Koodo 自带的 noteTags 列表在前，笔记里出现过的额外标签补在后面
    koodo_tags = [str(x) for x in (kcfg.get("noteTags") or []) if str(x).strip()]
    for t in seen_tags:
        if t not in koodo_tags:
            koodo_tags.append(t)
    return {"ok": True, "count": len(out), "koodoTags": koodo_tags, "notes": out}


# ---------------------------------------------------------------- toc

def node_paths(roots):
    """返回 [(node, path)]，path 用 '0'、'0.2' 这样的稳定路径（相对整棵树）"""
    out = []

    def walk(n, path):
        out.append((n, path))
        for i, c in enumerate(n.children, 1):
            walk(c, path + "." + str(i))

    for i, r in enumerate(roots, 1):
        walk(r, str(i))
    return out


def normalize_plan(plan, default_depth=1):
    """把前端传来的 / state 里存的颗粒度计划收敛成 {mode, depth?, selected?}。"""
    p = plan if isinstance(plan, dict) else {}
    mode = str(p.get("mode") or "default").lower()
    if mode == "selected":
        sel = []
        seen = set()
        for x in (p.get("selected") or []):
            sx = str(x)
            if sx and sx not in seen:
                seen.add(sx)
                sel.append(sx)
        return {"mode": "selected", "selected": sel}
    if mode == "depth":
        try:
            d = int(p.get("depth") or default_depth)
        except Exception:
            d = int(default_depth or 1)
        return {"mode": "depth", "depth": max(1, min(6, d))}
    return {"mode": "default"}


def cmd_toc(args, cfg):
    if not args.key:
        raise ValueError("--toc 需要 --key <bookKey>")
    paths = locate_paths(args, cfg)
    recs = load_records_db(paths, args.key)
    meta = load_books_meta(paths["books_db"])
    bm = meta.get(args.key) or {}
    cfg2 = dict(cfg)
    cfg2["book_dir"] = paths["book_dir"]
    cfg2["book_file"] = book_file_hint(paths, args.key)
    books, names = K.group_by_book(recs)
    names[args.key] = bm.get("name") or (recs[0]["bookName"] if recs else "未命名")
    if args.key not in books:
        books[args.key] = {}
    roots, flat, mode = K.prepare_book(books, names, args.key, cfg2)
    pairs = node_paths(roots)
    path_of = {id(n): p for n, p in pairs}
    default_depth = int(cfg.get("depth") or 1)
    state = read_state(args.state or "")
    saved = ((state.get("books") or {}).get(args.key) or {}).get("plan")
    plan = normalize_plan(saved, default_depth)

    def serialize(n):
        total = 0
        hlt = 0
        nts = 0
        for r in K.iter_subtree(n):
            total += 1
            kind = r.get("kind") or ("note" if r["notes"].strip() else "highlight")
            if kind == "note":
                nts += 1
            elif kind == "highlight":
                hlt += 1
        return {
            "path": path_of[id(n)],
            "idx": n.idx,
            "level": n.level,
            "title": n.title,
            "num": str(n.num) if n.num is not None else "",
            "rest": n.rest or "",
            "direct": len(n.recs),
            "total": total,
            "highlights": hlt,
            "notes": nts,
            "hasRecs": bool(total),
            "children": [serialize(c) for c in n.children],
        }

    # 每条标注（noteKey）落在目录树的哪个节点 path（笔记面板按章节筛选 / 分组用，和详情页同一棵树）
    key_paths = {}
    for n in flat:
        p = path_of[id(n)]
        for r in n.recs:
            k = r.get("key")
            if k is not None:
                key_paths[str(k)] = p

    return {
        "ok": True,
        "bookKey": args.key,
        "name": names[args.key],
        "mode": {"toc": "EPUB 目录", "ncx": "EPUB 目录·NCX 兜底", "pdf": "PDF 目录", "fallback": "按章节"}.get(mode, mode),
        "count": len(flat),
        "defaultDepth": default_depth,
        "plan": plan,
        "tree": [serialize(r) for r in roots],
        "keyPaths": key_paths,
    }


# ---------------------------------------------------------------- job / import

def _atomic_write(path, content):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".koodo-tmp"
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        f.write(content)
    os.replace(tmp, path)


def _read_text(path):
    try:
        with open(path, encoding="utf-8") as f:
            return f.read().replace("\r\n", "\n")
    except FileNotFoundError:
        return None
    except UnicodeDecodeError:
        return ""          # 非 UTF-8：当作可覆盖的未知内容


def _keys_under(node):
    keys = []

    def walk(n):
        for r in n.recs:
            keys.append(r["key"])
        for c in n.children:
            if c.file or not c.has_recs:
                continue
            walk(c)

    walk(node)
    return keys


def _resolve_target(vault, target):
    t = (target or "").strip().replace("\\", "/")
    if not t:
        raise ValueError("这本书没有输出目录")
    if os.path.isabs(t) or re.match(r"^[A-Za-z]:", t):
        return os.path.normpath(t)
    return os.path.normpath(os.path.join(vault, *[p for p in t.split("/") if p]))


def _select_picked(roots, plan, cfg):
    """按计划返回 (picked, mode_desc)"""
    depth_default = int(cfg.get("depth") or 1)
    plan = normalize_plan(plan, depth_default)
    ec, el = K.empty_flags(cfg)
    mode = plan.get("mode") or "default"
    if mode == "selected":
        wanted_paths = set(plan.get("selected") or [])
        pairs = node_paths(roots)
        want = {n.idx for n, p in pairs if p in wanted_paths}
        if want:
            picked = K.plan_nodes(roots, want, depth_default, create_empty_connector=ec, create_empty_leaf=el)
            return picked, "selected:%d" % len(want)
        mode = "default"
    depth = int(plan.get("depth") or depth_default) if mode == "depth" else depth_default
    picked = K.plan_nodes(roots, None, depth, create_empty_connector=ec, create_empty_leaf=el)
    return picked, ("depth:%d" % depth) if mode == "depth" else ("default:%d" % depth_default)


def cmd_job(args, cfg):
    job_path = args.job
    if not job_path:
        raise ValueError("--job 需要 job.json")
    with open(job_path, encoding="utf-8") as f:
        job = json.load(f)
    dry = bool(args.dry or job.get("dry"))
    clean_obsolete = bool(job.get("clean_obsolete", True))
    overwrite_edited = bool(job.get("overwrite_edited", False))
    global_force = bool(job.get("force", False))
    state_path = args.state or job.get("state_path") or ""
    paths = locate_paths(args, cfg)
    recs_all = load_records_db(paths)
    meta = load_books_meta(paths["books_db"])
    state = read_state(state_path)
    st_books = state.setdefault("books", {})
    cfg["book_dir"] = cfg.get("book_dir") or paths["book_dir"]
    vault = cfg.get("vault") or job.get("vault") or ""
    if not vault:
        raise ValueError("缺少 vault 路径")
    cfg["vault"] = vault
    K.ensure_template(cfg)

    # 标签染色 CSS 现在由插进件代码自己生成注入（不再写库内 CSS 片段）
    css_status = "skip"

    by_book = defaultdict(list)
    for r in recs_all:
        by_book[r["bookKey"]].append(r)
    names = {}
    for bk, rs in by_book.items():
        bm = meta.get(bk) or {}
        names[bk] = bm.get("name") or (rs[0]["bookName"] if rs else "未命名")

    report = {"ok": True, "dry": dry, "css": css_status, "books": [],
              "totals": defaultdict(int)}
    totals = report["totals"]

    for ent in job.get("books") or []:
        bk = str(ent.get("key") or "")
        if not bk:
            continue
        bname = (ent.get("name") or names.get(bk) or (meta.get(bk) or {}).get("name") or "未命名")
        names[bk] = bname
        res = {"key": bk, "name": bname, "target": ent.get("target") or "",
               "status": "ok", "created": [], "updated": [], "appended": [], "appended_notes": 0,
               "unchanged": 0, "locked": [], "edited": [], "existing": [], "errors": [],
               "obsolete_removed": [], "obsolete_kept": [], "files": []}
        plan = {}
        try:
            target_rel = (ent.get("target") or "").strip()
            target = _resolve_target(vault, target_rel)
            res["target"] = target_rel
            book_recs = by_book.get(bk) or []
            books, names2 = K.group_by_book(book_recs)
            cfg2 = dict(cfg)
            cfg2["book_file"] = book_file_hint(paths, bk)
            if bk not in books:
                books[bk] = {}
            roots, flat, mode = K.prepare_book(books, names, bk, cfg2)
            saved_plan = ((st_books.get(bk) or {}).get("plan")) if isinstance(st_books.get(bk), dict) else None
            raw_plan = ent.get("plan") if ent.get("plan") is not None else saved_plan
            plan = normalize_plan(raw_plan, int(cfg2.get("depth") or 1))
            res["plan"] = plan
            picked, plan_desc = _select_picked(roots, plan, cfg2)
            res["planDesc"] = plan_desc
            res["mode"] = mode

            # 文件名（和旧 run() 一致）
            numbering = bool(cfg2.get("filename_numbering", True))
            used = set()
            for n in picked:
                raw = K.fill(cfg2["filename"], {
                    "num": (n.num if n.num is not None else "") if numbering else "",
                    "chapter": K.safe_name(n.rest if numbering else n.title),
                    "title": K.safe_name(n.title),
                    "book": K.safe_name(bname),
                    "level": n.level,
                }).strip()
                raw = K.safe_name(raw)
                if not raw.lower().endswith(".md"):
                    raw += ".md"
                raw = K.fit_name(target, raw)
                base, k = raw[:-3], 2
                while raw.lower() in used:
                    raw = f"{base} ({k}).md"
                    k += 1
                used.add(raw.lower())
                n.file = raw
            planned_names = {n.file for n in picked}
            same_map, next_map = K.file_neighbors(picked)

            # 每本书的标签预设：state.books[bookKey].tagPreset（空=跟随全局默认）优先；
            # 兼容旧 book_overrides（按书名）
            st_book = st_books.get(bk) or {}
            presets_avail = cfg2.get("tag_presets") or {}
            book_preset = str(st_book.get("tagPreset") or "").strip()
            legacy_preset = str(((cfg2.get("book_overrides") or {}).get(bname) or {}).get("tag_preset") or "").strip()
            preset = book_preset if book_preset in presets_avail else (
                legacy_preset if legacy_preset in presets_avail else cfg2.get("tag_preset"))
            if preset not in presets_avail:
                preset = next(iter(presets_avail), "semantic")
            cfg_local = dict(cfg2)
            cfg_local["_preset"] = preset
            today = time.strftime(cfg2.get("date_fmt") or "%Y-%m-%d")
            booklink = K.resolve_book_link(cfg2, bk)
            # old_files 在下方清理时要用；先取出来
            old_files = dict(st_book.get("files") or {})
            new_files = {}
            key_file = {}
            same_target = (st_book.get("target") or "") == target_rel
            force_all = global_force or bool(ent.get("force")) or overwrite_edited or bool(st_book.get("forceOverwrite"))

            for n in picked:
                blocks, count, tags = K.subtree_blocks(n, cfg_local, n.level)
                if n.parent and n.parent.file:
                    parent = (n.parent.file[:-3] if n.parent.file.lower().endswith(".md") else n.parent.file)
                else:
                    updir = (cfg2.get("up_dir") or "").strip().strip("/\\")
                    parent = f"{updir}/{bname}" if updir else bname
                nk = K.first_highlight_key(n)
                latest_date, earliest_date = K.chapter_dates(n)
                ctx = {
                    "count": count,
                    "book": bname.replace('"', "'"),
                    "bookKey": bk,
                    "booklink": booklink.replace('"', "'"),
                    "noteKey": nk,
                    "highlightKey": nk,
                    "highlight_key": nk,
                    "jumplink": K.fill(cfg2.get("jump_link") or "", {"noteKey": nk, "highlightKey": nk}),
                    "parent": (parent or bname).replace('"', "'"),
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
                    "same": K.links_value(same_map.get(id(n))),
                    "next": K.links_value(next_map.get(id(n))),
                }
                content = K.render_document(cfg2, ctx, blocks)

                fpath = os.path.join(target, n.file)
                old = _read_text(fpath)
                prev = old_files.get(n.file) or {}
                prev_hash = prev.get("hash") if isinstance(prev, dict) else None
                prev_edited = bool(prev.get("edited")) if isinstance(prev, dict) else False
                new_hash = sha1_text(content)
                status = ""
                if old is None:
                    status = "created"
                elif re.search(rf"^{re.escape(cfg2.get('locked_key') or 'koodo_locked')}:\s*true", old, re.M):
                    status = "locked"
                elif old == content:
                    status = "unchanged"
                elif force_all:
                    status = "updated"
                elif prev_hash and sha1_text(old) == prev_hash and not prev_edited:
                    status = "updated"
                elif prev_hash or prev_edited:
                    status = "edited"
                else:
                    status = "existing"

                # 手改文件 + Koodo 新增标注：只把新条目插到对应位置，不动已有文字
                appended_text, appended_count = None, 0
                if status == "edited" and bool(cfg2.get("append_to_edited", True)) and old is not None:
                    try:
                        blocks = K.subtree_record_blocks(n, cfg_local, n.level)
                        prev_keys = prev.get("keys") if isinstance(prev, dict) and isinstance(prev.get("keys"), list) else None
                        merged_text, added = K.merge_new_blocks(old, blocks, prev_keys, cfg_local)
                        if added > 0:
                            appended_text, appended_count = merged_text, added
                    except Exception as e:
                        res["errors"].append(f"append {n.file}: {e}")

                outcome = "appended" if appended_text is not None else status
                if not dry and outcome in ("created", "updated", "appended"):
                    try:
                        _atomic_write(fpath, appended_text if outcome == "appended" else content)
                        if outcome == "appended":
                            new_hash = sha1_text(appended_text)
                    except Exception as e:
                        res["errors"].append(f"{n.file}: {e}")
                        outcome = "error"

                if dry:
                    if outcome in ("created", "updated"):
                        res.setdefault("would-" + outcome, []).append(n.file)
                    elif outcome == "appended":
                        res.setdefault("would-appended", []).append(n.file)
                        res["appended_notes"] = res.get("appended_notes", 0) + appended_count
                    elif outcome in ("locked", "edited", "existing"):
                        res[outcome].append(n.file)
                else:
                    if outcome in ("created", "updated", "appended"):
                        res[outcome].append(n.file)
                        if outcome == "appended":
                            res["appended_notes"] = res.get("appended_notes", 0) + appended_count
                    elif outcome in ("locked", "edited", "existing"):
                        res[outcome].append(n.file)
                res["files"].append({
                    "file": n.file,
                    "status": ("would-" + outcome) if dry and outcome in ("created", "updated", "appended") else outcome,
                    "notes": count,
                    "appended": appended_count if outcome == "appended" else 0,
                })
                totals["files"] += 1

                file_keys = _keys_under(n)
                if outcome in ("created", "updated", "appended"):
                    if outcome == "created":
                        totals["created"] += 1
                    elif outcome == "updated":
                        totals["updated"] += 1
                    else:
                        totals["appended"] += 1
                        totals["appended_notes"] += appended_count
                    if not dry:
                        if outcome == "appended":
                            new_files[n.file] = {"hash": new_hash, "notes": count, "keys": file_keys, "edited": True}
                        else:
                            new_files[n.file] = {"hash": new_hash, "notes": count, "keys": file_keys}
                        for k in file_keys:
                            key_file[k] = n.file
                elif outcome == "unchanged":
                    totals["unchanged"] += 1
                    if not dry:
                        new_files[n.file] = {"hash": new_hash, "notes": count, "keys": file_keys}
                        for k in file_keys:
                            key_file[k] = n.file
                elif outcome in ("locked", "edited", "existing"):
                    totals[outcome] += 1
                    if not dry and same_target:
                        if isinstance(prev, dict) and prev:
                            kept = dict(prev)
                            kept["keys"] = sorted(set(list(prev.get("keys") or []) + file_keys))
                            if outcome == "edited":
                                kept["edited"] = True
                            new_files[n.file] = kept
                        for k in file_keys:
                            key_file[k] = n.file
                elif outcome == "error":
                    totals["errors"] += 1

            # 旧文件清理 / 预览（只清机器生成且内容未被改动的）
            if dry:
                for fn, info in old_files.items():
                    if fn in planned_names:
                        continue
                    fp = os.path.join(target, fn)
                    old = _read_text(fp)
                    prev_hash = (info or {}).get("hash") if isinstance(info, dict) else None
                    locked_key = re.escape(str(cfg2.get("locked_key") or "koodo_locked"))
                    if old is not None and re.search(rf"^{locked_key}:\s*true", old, re.M):
                        res["obsolete_kept"].append(fn)
                        totals["obsolete_kept"] += 1
                    elif old is not None and prev_hash and sha1_text(old) == prev_hash and clean_obsolete:
                        res["obsolete_removed"].append(fn)
                        totals["obsolete_removed"] += 1
                    else:
                        res["obsolete_kept"].append(fn)
                        totals["obsolete_kept"] += 1
            elif same_target and not dry:
                for fn, info in old_files.items():
                    if fn in new_files:
                        continue
                    fp = os.path.join(target, fn)
                    if not os.path.exists(fp):
                        totals["obsolete_removed"] += 1
                        continue
                    old = _read_text(fp)
                    prev_hash = (info or {}).get("hash") if isinstance(info, dict) else None
                    if old is not None and re.search(rf"^{re.escape(cfg2.get('locked_key') or 'koodo_locked')}:\s*true", old, re.M):
                        res["obsolete_kept"].append(fn)
                        totals["obsolete_kept"] += 1
                        new_files[fn] = info
                        continue
                    if old is not None and prev_hash and sha1_text(old) == prev_hash and clean_obsolete:
                        mode = str(cfg2.get("trash_mode") or "recycle").lower()
                        done = False
                        if mode != "vault":
                            done = os_trash(fp)          # 默认：系统回收站（Breadcrumbs 看不到）
                        if not done:
                            try:                         # vault 模式，或系统回收站不可用时兜底
                                trash = os.path.join(vault, ".trash", "koodo-sync", bk)
                                os.makedirs(trash, exist_ok=True)
                                dst = os.path.join(trash, time.strftime("%H%M%S-") + fn)
                                os.replace(fp, dst)
                                done = True
                            except Exception as e:
                                res["obsolete_kept"].append(fn)
                                res["errors"].append(f"cleanup {fn}: {e}")
                                totals["obsolete_kept"] += 1
                                new_files[fn] = info
                        if done:
                            res["obsolete_removed"].append(fn)
                            totals["obsolete_removed"] += 1
                    else:
                        res["obsolete_kept"].append(fn)
                        totals["obsolete_kept"] += 1
                        new_files[fn] = info
            elif not dry:
                # 目标目录变了：旧目录文件不能动，但仍保留记录提醒
                for fn, info in old_files.items():
                    if fn not in new_files:
                        res["obsolete_kept"].append(fn)
                        new_files[fn] = info

            if not dry:
                st_books[bk] = {
                    "hash": book_hash(book_recs),
                    "target": target_rel,
                    "files": new_files,
                    "key_file": key_file,
                    "importedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
                    "plan": plan,
                    "forceOverwrite": bool(st_book.get("forceOverwrite")),
                    "tagPreset": str(st_book.get("tagPreset") or ""),
                    # 每本书指定的输出文件夹（空 = 跟随全局映射）；state 重写时必须保留
                    "targetFolder": str(st_book.get("targetFolder") or ""),
                }
        except Exception as e:
            res["status"] = "error"
            res["errors"].append(str(e))
            totals["errors"] += 1
        report["books"].append(res)

    if not dry and state_path:
        try:
            write_state(state_path, state)
        except Exception as e:
            report["ok"] = False
            report["state_error"] = str(e)
    report["totals"] = dict(totals)
    return report


def _root_for_key(recs, key):
    """找到包含 key 的 root 标注（key 本身是 root，或者是它的二次高亮 kids）。"""
    if not recs:
        return None, []
    roots, children = K.build_tree(recs)
    for r in roots:
        if r.get("key") == key:
            return r, children.get(r.get("key"), [])
        for kid in children.get(r.get("key"), []):
            if kid.get("key") == key:
                return r, children.get(r.get("key"), [])
    return None, []


def _heading_before_block(text, block_id):
    """生成文件里块 ID 所在行往上找最近的 Markdown 标题（就是「最近的父标题」）。"""
    lines = text.splitlines()
    for i, ln in enumerate(lines):
        if block_id in ln:
            for j in range(i - 1, -1, -1):
                m = re.match(r"^#{1,6}[ \t]+(.+?)\s*#*\s*$", lines[j])
                if m:
                    return m.group(1).strip()
            return ""
    return ""


def cmd_locate(args, cfg):
    """查一条标注的位置信息，用于面板：跳转到生成笔记对应段落 / 复制块链接 / 复制块引用 / 复制文本。

    返回：
      bookKey / target / file: 这条标注落在哪个生成文件（state.key_file；没有说明该书还没同步）
      blockId: 形如 "^k-<key>" 的块 ID（引擎 block_ids 开启时才有），hasBlock: 目标文件里是否真的写着它
      copyText: 纯文本（跟随正文组装：高亮原文 + para_gap 空行 + note_prefix + 批注）
    """
    if not args.key:
        raise ValueError("--locate 需要 --key <noteKey>")
    paths = locate_paths(args, cfg)
    state = read_state(args.state or "")
    bk, file_name, target = "", "", ""
    for bkey, st in (state.get("books") or {}).items():
        kf = st.get("key_file") or {}
        if args.key in kf:
            bk = bkey
            file_name = kf[args.key]
            target = st.get("target") or ""
            break
    if bk:
        recs = load_records_db(paths, bk)
    else:
        # 还没同步过这本书：仍然要能复制文本，所以去全库找一下（按 bookKey 过滤后再建树）
        all_recs = load_records_db(paths, None)
        hit = next((r for r in all_recs if r.get("key") == args.key), None)
        if hit:
            bk = str(hit.get("bookKey") or "")
            recs = [r for r in all_recs if str(r.get("bookKey") or "") == bk]
        else:
            recs = []
    root, kids = _root_for_key(recs, args.key)
    if root is None:
        return {"ok": True, "key": args.key, "rootKey": "", "bookKey": bk, "target": "",
                "file": "", "blockId": "", "hasBlock": False, "copyText": ""}
    _body, _cnt, _tags, copies = K.render_records_ex([root] + kids, cfg)
    info = copies.get(args.key) or copies.get(root.get("key")) or {}
    block_id = info.get("blockId") or ""
    has_block = False
    if file_name and target and block_id:
        fp = os.path.join(cfg.get("vault") or "", target.replace("\\", "/"), file_name)
        txt = _read_text(fp) or ""
        has_block = (" " + block_id) in txt or txt.rstrip().endswith(block_id)
    heading = ""
    if has_block:
        fp = os.path.join(cfg.get("vault") or "", target.replace("\\", "/"), file_name)
        heading = _heading_before_block(_read_text(fp) or "", block_id)
    return {"ok": True, "key": args.key, "rootKey": root.get("key") or "", "bookKey": bk,
            "target": target, "file": file_name, "blockId": block_id, "hasBlock": has_block,
            "heading": heading, "copyText": info.get("text") or ""}


# ---------------------------------------------------------------- main

def build_parser():
    ap = argparse.ArgumentParser(add_help=True)
    ap.add_argument("--catalog", action="store_true")
    ap.add_argument("--toc", action="store_true")
    ap.add_argument("--notes", action="store_true")
    ap.add_argument("--job")
    ap.add_argument("--locate", action="store_true")
    ap.add_argument("--key")
    ap.add_argument("--book")
    ap.add_argument("--all", action="store_true")
    ap.add_argument("--koodo-dir")
    ap.add_argument("--notes-db")
    ap.add_argument("--books-db")
    ap.add_argument("--config")
    ap.add_argument("--state")
    ap.add_argument("--out")
    ap.add_argument("--dry", action="store_true")
    ap.add_argument("--version", action="store_true")
    return ap


def main():
    ap = build_parser()
    args = ap.parse_args()
    out_path = args.out
    try:
        if args.version:
            res = {"ok": True, "version": "0.2.0", "python": sys.version.split()[0]}
        else:
            base = args.config
            if base is None:
                cand = os.path.join(HERE, "koodo2ob.json")
                base = cand if os.path.exists(cand) else None
            cfg = merge_config(base)
            if args.job and not (args.catalog or args.toc or args.notes or args.locate):
                with open(args.job, encoding="utf-8") as jf:
                    job_cfg = (json.load(jf).get("config") or {})
                cfg = merge_config(base, job_cfg)
                res = cmd_job(args, cfg)
            elif args.catalog:
                res = cmd_catalog(args, cfg)
            elif args.toc:
                res = cmd_toc(args, cfg)
            elif args.notes:
                res = cmd_notes(args, cfg)
            elif args.locate:
                res = cmd_locate(args, cfg)
            else:
                res = {"ok": False, "error": "没有指定命令（--catalog / --toc / --notes / --job）"}
    except Exception as e:
        res = {"ok": False, "error": str(e), "trace": traceback.format_exc()}

    if out_path:
        os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
        tmp = out_path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(res, f, ensure_ascii=False)
        os.replace(tmp, out_path)
    else:
        try:
            sys.stdout.reconfigure(encoding="utf-8")
        except Exception:
            pass
        print(json.dumps(res, ensure_ascii=False))
    if not res.get("ok", True):
        sys.exit(1)


if __name__ == "__main__":
    main()
