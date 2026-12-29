"""Refresh local title/link indexes. Fetch only catalog documents, never their targets."""
import concurrent.futures
import html
import json
import os
from pathlib import Path
import re
import tempfile
from urllib.parse import quote
from urllib.request import urlopen

DEST = Path(__file__).resolve().parents[1] / ".catalogs"
SOURCES = {
    "scenlinx/pan-resources": ["01_综合", "02_综艺", "03_动漫", "04_软件游戏", "05_纪录片",
                               "07_教程学习", "08_怀旧剧场", "09_海外剧场"],
    "acoooder/aliyunpanshare": ["最近热播电影", "最近热播电视剧", "最近热播综艺", "最新美剧合集", "经典合集"],
    "leobba/quark-share": ["01影视/①电影", "01影视/②动漫", "01影视/③综艺"],
}
LINK = re.compile(r'https?://[A-Za-z0-9.-]+/s/[A-Za-z0-9_-]+(?:\?[A-Za-z0-9_=&%-]+)?')
LIMIT = 8 << 20


def entries(text):
    if text.lstrip().startswith("## "):
        for part in re.split(r"(?m)^## ", text)[1:]:
            name = re.search(r"(?m)^名称[：:]\s*(.+)$", part)
            title = name[1] if name else part.splitlines()[0]
            # Ignore summaries, recommendations and footers outside drive fields.
            for line in part.splitlines():
                if re.match(r"^(?:夸克|百度|迅雷|阿里|115|UC|天翼|123|移动)", line):
                    yield title, line
    elif "<tr" in text:
        for row in re.findall(r"(?is)<tr\b[^>]*>(.*?)</tr>", text):
            cells = re.findall(r"(?is)<td\b[^>]*>(.*?)</td>", row)
            if len(cells) >= 2:
                yield re.sub("<[^>]+>", "", cells[-2]), cells[-1]
    else:
        for line in text.splitlines():
            cells = line.strip().strip("|").split("|")
            if len(cells) >= 2:
                yield cells[0], cells[1]


def parse(text):
    for name, field in entries(text):
        title = " ".join(html.unescape(name).split())
        if title and len(title) <= 420:
            for link in dict.fromkeys(LINK.findall(html.unescape(field))):
                yield {"title": title, "url": link}


def refresh(repo):
    dest = DEST / (repo.split("/")[0] + ".jsonl")
    seen = set()
    with tempfile.NamedTemporaryFile(dir=DEST, delete=False, mode="w", encoding="utf8") as output:
        try:
            for path in SOURCES[repo]:
                url = f"https://raw.githubusercontent.com/{repo}/main/{quote(path)}.md"
                with urlopen(url, timeout=20) as response:
                    data = response.read(LIMIT + 1)
                if len(data) > LIMIT:
                    raise ValueError("oversized document")
                rows = list(parse(data.decode("utf-8-sig")))
                if not rows:
                    raise ValueError(f"unrecognized catalog: {path}")
                kind = "software" if "软件" in path else "book" if "学习" in path else "film"
                for row in rows:
                    key = (kind, row["title"], row["url"])
                    if key in seen:
                        continue
                    seen.add(key)
                    print(json.dumps(dict(row, kind=kind), ensure_ascii=False), file=output)
            output.flush()
            os.replace(output.name, dest)
        except Exception:
            Path(output.name).unlink(missing_ok=True)
            raise
    return len(seen)


if __name__ == "__main__":
    DEST.mkdir(mode=0o700, exist_ok=True)
    failed = False
    with concurrent.futures.ThreadPoolExecutor(3) as pool:
        jobs = {repo: pool.submit(refresh, repo) for repo in SOURCES}
        for repo, task in jobs.items():
            try:
                print(repo, task.result(), flush=True)
            except Exception as error:
                print(repo, "refresh failed, keeping previous index:", error)
                failed = True
    raise SystemExit(int(failed))
