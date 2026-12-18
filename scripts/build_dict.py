#!/usr/bin/env python3
"""把 ECDICT 的 ecdict.csv 精简成插件内置词典。

用法: python3 scripts/build_dict.py /path/to/ecdict.csv
输出: data/dict.json      常用词 {word: [音标, 中文释义]}，插件启动就加载
      data/dict-ext.json  扩展词（有英文释义的生僻词），常用词库查不到时才加载
      data/dict-more.json 其余有中文释义的词：新词、网络用语、人名地名品牌（yolo、emoji、Obama、Wikipedia、Brexit），
                          前两层都查不到时才加载；纯专业术语（[化] [医] 这类开头的）不收
      data/lemma.json     {变形: 原形}   例如 running -> run
数据来源: https://github.com/skywind3000/ECDICT (MIT License)
"""
import csv
import json
import os
import re
import sys

EXAM_TAGS = {"zk", "gk", "cet4", "cet6", "ky", "toefl", "ielts", "gre"}
MAX_RANK = 30000          # 词频排名在 3 万以内的词
FORM_TYPES = set("pdi3rts")  # 过去式/过去分词/现在分词/三单/比较级/最高级/复数
WORD_RE = re.compile(r"^[A-Za-z][A-Za-z'\-]*$")


def to_int(s):
    try:
        return int(s)
    except (TypeError, ValueError):
        return 0


def usable(row):
    return bool(WORD_RE.match(row["word"]) and row["translation"].strip())


def keep(row):
    if set(row["tag"].split()) & EXAM_TAGS:
        return True
    if to_int(row["collins"]) > 0 or to_int(row["oxford"]) > 0:
        return True
    for key in ("frq", "bnc"):
        rank = to_int(row[key])
        if 0 < rank <= MAX_RANK:
            return True
    return False


# 只有专业领域释义的词（第一行就是 [化] [医] 这类标记）：几乎都是化学名、病名、零件名，读英文时用不上
TECH_RE = re.compile(r"^\s*\[(化|医|计|经|电|生|机|物|植|动|地质|矿|农|建|冶|法|海|天|数|心|纺|食|军|航|水|气|测|核)\]")


def clean_translation(text):
    lines = [l.strip() for l in text.replace("\\n", "\n").split("\n") if l.strip()]
    main = [l for l in lines if not l.startswith("[网络]")]
    lines = main or lines
    return "\n".join(lines[:4])


def clean_phonetic(text):
    # ECDICT 用 ' 和 , 表示主/次重音，并混用了西里尔字母 ә
    return (text.strip().replace("ә", "ə").replace("'", "ˈ")
            .replace(",", "ˌ").replace(":", "ː"))


def parse_exchange(text):
    out = {}
    for part in text.split("/"):
        if ":" in part:
            k, v = part.split(":", 1)
            out[k] = v
    return out


def main(src):
    root = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data")
    os.makedirs(root, exist_ok=True)
    core, ext, more, exchanges = {}, {}, {}, {}
    with open(src, encoding="utf-8", newline="") as f:
        for row in csv.DictReader(f):
            if not usable(row):
                continue
            if keep(row):
                target = core
            elif row["definition"].strip():  # 有 WordNet 英文释义，说明是正式英语词
                target = ext
            elif len(row["word"]) <= 25 and not TECH_RE.match(row["translation"].replace("\\n", "\n")):
                # 其余的放第三层，不参与变形表（保持前两层和 lemma.json 不变）
                key = row["word"].lower()
                if key not in more or row["word"] == key:
                    more[key] = [clean_phonetic(row["phonetic"]), clean_translation(row["translation"])]
                continue
            else:
                continue
            key = row["word"].lower()
            # 同一个小写形式已有（通常是小写原词），就不让专有名词覆盖它
            if (key in core or key in ext) and row["word"] != key:
                continue
            ext.pop(key, None)
            target[key] = [clean_phonetic(row["phonetic"]), clean_translation(row["translation"])]
            exchanges[key] = parse_exchange(row["exchange"])
    words = {**ext, **core}
    for k in words:  # 第三层只收前两层没有的
        more.pop(k, None)

    lemma = {}
    for word, ex in exchanges.items():
        base = ex.get("0", "").lower()
        if base and base != word and base in words:
            lemma[word] = base
        for t, form in ex.items():
            form = form.lower()
            if t in FORM_TYPES and form and form != word and WORD_RE.match(form):
                lemma.setdefault(form, word)

    for name, data in (("dict.json", core), ("dict-ext.json", ext), ("dict-more.json", more)):
        with open(os.path.join(root, name), "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
    with open(os.path.join(root, "lemma.json"), "w", encoding="utf-8") as f:
        json.dump(lemma, f, ensure_ascii=False, separators=(",", ":"))
    print(f"常用词 {len(core)} 个，扩展词 {len(ext)} 个，第三层 {len(more)} 个，变形映射 {len(lemma)} 个")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
