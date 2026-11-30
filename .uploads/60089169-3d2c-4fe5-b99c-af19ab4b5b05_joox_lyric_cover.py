#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
JOOX 歌词 & 歌曲封面接口  (逆向自 bai music_4.5.apk -> us.yibai.baimusic.api.JooxApi)
=================================================================================
两个接口同源, 都是这一个端点 (只是取不同的返回字段):

  GET http://cache.api.joox.com/openjoox2/v1/track/{songid}
        ?country=hk&lang=zh_cn&lyric=1&secret={SECRET}

  SECRET = md5("Jo0x@t3Nc3nTcountry=hk&lang=zh_cn&lyric=1&id=" + songid).hexdigest()  (小写)

请求头 (来自 APK):
  User-Agent:   okhttp/5.3.2
  Connection:   Keep-Alive
  Accept-Encoding: gzip
  Cookie:       _uniqId=e87oit

返回字段:
  歌曲名 : name / songmid / album_name
  封面   : images  ->  [ {width, height, url}, ... ]   (取 width 最大的那张, 通常是 640)
  歌词LRC: lrc_content  -> base64 -> UTF-8 明文 LRC (人类可读)
  歌词QRC: qrc_content  -> base64 -> XML -> <LyricContent="..."> -> 反转义 -> 带逐字时间的 QRC

依赖: 仅标准库 (urllib / gzip / base64 / hashlib / json / re)
用法:
  python3 joox_lyric_cover.py <songid>            # 同时输出歌词+封面
  python3 joox_lyric_cover.py <songid> --cover    # 仅封面
  python3 joox_lyric_cover.py <songid> --lrc      # 仅 LRC 明文
  python3 joox_lyric_cover.py <songid> --qrc      # 仅 QRC (逐字时间)
  python3 joox_lyric_cover.py <songid> --elrc     # QRC -> 增强型 LRC (逐字高亮)
  python3 joox_lyric_cover.py <songid> --lrc --save   # 保存为 <songid>.lrc 文件
  python3 joox_lyric_cover.py <songid> --elrc --save  # 保存为 <songid>.elrc 文件
  --save 会把歌词/封面直接写成文件: <songid>.lrc / .elrc / .qrc / _cover.txt
"""

import base64
import gzip
import hashlib
import json
import re
import sys
import urllib.request

TRACK_URL = "http://cache.api.joox.com/openjoox2/v1/track/{songid}"
SECRET_SALT = "Jo0x@t3Nc3nTcountry=hk&lang=zh_cn&lyric=1&id="
HEADERS = {
    "User-Agent": "okhttp/5.3.2",
    "Connection": "Keep-Alive",
    "Accept-Encoding": "gzip",
    "Cookie": "_uniqId=e87oit",
}


def joox_secret(songid: str) -> str:
    """计算 track 接口签名 (与 APK JooxApi.jooxSecret 一致)。"""
    return hashlib.md5((SECRET_SALT + str(songid)).encode("utf-8")).hexdigest()


def _http_get(url: str) -> bytes:
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=15) as r:
        data = r.read()
    if data[:2] == b"\x1f\x8b":  # 服务端可能 gzip
        data = gzip.decompress(data)
    return data


def fetch_track(songid: str) -> dict:
    """拉取 track 接口, 返回解析后的 JSON (兼容顶层字段 / data / songinfo 三种形态)。"""
    url = (TRACK_URL.format(songid=songid)
           + "?country=hk&lang=zh_cn&lyric=1&secret=" + joox_secret(songid))
    j = json.loads(_http_get(url).decode("utf-8", "ignore"))
    # APK 里先取 j['data'], 再取 j['songinfo']; 实测 4.5 接口字段在顶层
    if not any(k in j for k in ("images", "lrc_content", "qrc_content", "name")):
        j = j.get("data") or j.get("songinfo") or j
    return j


def get_cover(j: dict) -> dict:
    """取封面: images 数组里挑 width 最大的一张。"""
    imgs = j.get("images") or []
    if not imgs:
        # 兜底: 旧字段
        for k in ("album_url", "img"):
            if j.get(k):
                u = j[k]
                return {"url": ("https:" + u) if u.startswith("//") else u,
                        "width": 0, "height": 0}
        return {}
    best = max(imgs, key=lambda x: int(x.get("width", 0) or 0))
    return {"url": best.get("url", ""), "width": best.get("width"), "height": best.get("height")}


def get_lrc(j: dict) -> str:
    """取 LRC 明文: lrc_content base64 解码。"""
    lc = j.get("lrc_content")
    if not lc:
        return ""
    return base64.b64decode(lc).decode("utf-8", "ignore")


def _unescape(text: str) -> str:
    text = re.sub(r"&#(\d+);", lambda m: chr(int(m.group(1))), text)
    text = re.sub(r"&#x([0-9a-fA-F]+);", lambda m: chr(int(m.group(1), 16)), text)
    return (text.replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">")
                .replace("&quot;", '"').replace("&apos;", "'"))


def get_qrc(j: dict) -> str:
    """取 QRC 逐字歌词: qrc_content base64 解码 -> 提取 LyricContent -> 反转义。

    还原的是带逐字时间的 QRC 文本, 形如:
        [0,6930]七(0,462)里(462,462)香(924,462) ...
    若只要纯 LRC 行, 用 get_lrc()。
    """
    qc = j.get("qrc_content")
    if not qc:
        return ""
    xml = base64.b64decode(qc).decode("utf-8", "ignore")
    m = re.search(r'LyricContent="([^"]*)"', xml, re.S)
    if not m:
        return xml  # 容错: 直接返回原始
    return _unescape(m.group(1))


def qrc_to_lrc(qrc: str) -> str:
    """把 QRC 逐字时间文本压成普通 LRC 行 (去掉逐字括号)。

    例: [0,6930]七(0,462)里(462,462)香(924,462) (1386,462)-...
       -> [00:00.00]七里香 -...
    """
    lines = []
    for blk in qrc.split("\n"):
        blk = blk.strip()
        if not blk:
            continue
        m = re.match(r"\[(\d+),(\d+)\](.*)", blk)
        if not m:
            lines.append(blk)
            continue
        start_ms = int(m.group(1))
        text = re.sub(r"\((\d+),(\d+)\)", "", m.group(3))
        text = re.sub(r"-+", "", text).strip()
        mm = start_ms // 60000
        ss = (start_ms % 60000) // 1000
        cs = (start_ms % 1000) // 10
        lines.append(f"[{mm:02d}:{ss:02d}.{cs:02d}]{text}")
    return "\n".join(lines)


def _fmt_time(ms: int) -> str:
    """毫秒 -> mm:ss.xx (百分秒, 标准 LRC 精度)。"""
    ms = max(0, int(ms))
    mm = ms // 60000
    ss = (ms % 60000) // 1000
    cs = (ms % 1000) // 10
    return f"{mm:02d}:{ss:02d}.{cs:02d}"


def qrc_to_elrc(qrc: str) -> str:
    """把 JOOX QRC (逐字歌词) 转换为增强型 LRC (Enhanced LRC)。

    增强型 LRC 在每个歌词字/词前嵌入逐字开始时间标签 <mm:ss.xx>,
    可被支持逐字高亮的播放器 (如部分 Android 播放器 / 支持 word-timing 的 LRC 工具) 使用。

    QRC 时间以后缀形式紧跟字符: 七(0,462) 表示"七"从 0ms 开始、占 462ms, 且为全局绝对毫秒。
    分组括号 ( ... ) 内的首个无字符时间标记 (前导间隔) 会被忽略, 不影响逐字时间。
    """
    out = []
    for raw in qrc.split("\n"):
        raw = raw.rstrip("\r")
        if not raw.strip():
            continue
        # 元数据行 [ti:...] / [ar:...] / [al:...] / [offset:...] 等直接保留
        if re.match(r"^\[[\w]+:", raw):
            out.append(raw)
            continue
        # 行头 [line_start_ms, line_dur_ms]
        mh = re.match(r"^\[(\d+),(\d+)\](.*)$", raw)
        if not mh:
            out.append(raw)  # 非标准行原样保留
            continue
        line_start = int(mh.group(1))
        body = mh.group(3)

        # 解析 body: 字符序列 (含逐字时间)
        units = []    # 已分配时间的字符: (char, start_ms)
        pending = []  # 待分配时间的字符 (FIFO)
        i, n = 0, len(body)
        while i < n:
            c = body[i]
            if c == '(':
                tm = re.match(r"\(\s*(\d+)\s*,\s*(\d+)\s*\)", body[i:])
                if tm:
                    start = int(tm.group(1))
                    if pending:
                        ch, _ = pending.pop(0)
                        units.append((ch, start))
                    # pending 为空 => 分组前导/无字符时间标记, 忽略
                    i += tm.end()
                    continue
                i += 1  # 分组开括号, 无时间, 跳过
                continue
            elif c == ')':
                i += 1  # 分组闭括号, 跳过
                continue
            else:
                # 连续 ASCII 字母/数字合并为一个"词" (英文单词整体一个标签)
                if (c.isascii() and c.isalnum() and pending
                        and pending[-1][0].isascii() and pending[-1][0].isalnum()):
                    prev = pending[-1]
                    pending[-1] = (prev[0] + c, None)
                else:
                    pending.append((c, None))
                i += 1
        # 行尾仍未分配到时间的字符, 追加 (不带时间标签)
        for ch, _ in pending:
            units.append((ch, None))

        # 拼接增强型 LRC 行
        line = "[" + _fmt_time(line_start) + "]"
        for ch, start in units:
            if ch == ' ':
                line += ' '
            elif ch == '-':
                line += '-'
            elif start is None:
                line += ch
            else:
                line += "<" + _fmt_time(start) + ">" + ch
        out.append(line)
    return "\n".join(out)


def write_file(path: str, content: str) -> str:
    """把内容写成 UTF-8 文件并返回路径。"""
    with open(path, "w", encoding="utf-8") as f:
        f.write(content)
    return path


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)
    songid = sys.argv[1]
    save = "--save" in sys.argv
    mode = "all"
    if "--cover" in sys.argv:
        mode = "cover"
    elif "--lrc" in sys.argv:
        mode = "lrc"
    elif "--qrc" in sys.argv:
        mode = "qrc"
    elif "--elrc" in sys.argv:
        mode = "elrc"

    j = fetch_track(songid)
    result = {
        "songid": songid,
        "name": j.get("name", ""),
        "songmid": j.get("songmid", ""),
        "album": j.get("album_name", ""),
    }
    if mode in ("all", "cover"):
        result["cover"] = get_cover(j)
    if mode in ("all", "lrc"):
        result["lrc"] = get_lrc(j)
    if mode in ("all", "qrc"):
        result["qrc"] = get_qrc(j)
    if mode in ("all", "elrc"):
        result["elrc"] = qrc_to_elrc(get_qrc(j))

    # --save: 直接落盘为文件 (歌词类不打印全文, 避免刷屏; all 模式仍打印汇总)
    if save:
        saved = []
        if result.get("lrc"):
            saved.append(write_file(f"{songid}.lrc", result["lrc"]))
        if result.get("elrc"):
            saved.append(write_file(f"{songid}.elrc", result["elrc"]))
        if result.get("qrc"):
            saved.append(write_file(f"{songid}.qrc", result["qrc"]))
        if result.get("cover", {}).get("url"):
            saved.append(write_file(f"{songid}_cover.txt", result["cover"]["url"]))
        if saved:
            print("已保存:")
            for p in saved:
                print("  " + p)
        else:
            print("无可保存内容 (该歌曲可能无歌词/封面)")
        if mode != "all":
            return

    if mode == "cover" and "cover" in result:
        print(json.dumps(result["cover"], ensure_ascii=False, indent=2))
    elif mode == "lrc" and "lrc" in result:
        print(result["lrc"])
    elif mode == "qrc" and "qrc" in result:
        print(result["qrc"])
    elif mode == "elrc" and "elrc" in result:
        print(result["elrc"])
    else:
        print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
