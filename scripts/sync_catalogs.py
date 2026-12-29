"""Refresh local title/link indexes. Fetch only catalog documents, never their targets."""
import concurrent.futures
import html
import json
import os
import sys
from pathlib import Path
import re
import tempfile
from time import monotonic
from urllib.parse import quote
from urllib.request import urlopen

DEST = Path(__file__).resolve().parents[1] / ".catalogs"
PUBLIC = {
    "downloads": "https://huggingface.co/api/models?sort=downloads&limit=500",
    "newmodels": "https://huggingface.co/api/models?sort=lastModified&limit=200",
    "papers": "https://huggingface.co/api/daily_papers?limit=100",
    "gutenberg": "https://www.gutenberg.org/browse/scores/top",
    "casks": "https://formulae.brew.sh/api/cask.json",
    "formulae": "https://formulae.brew.sh/api/formula.json",
}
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


def fetch(url, limit, deadline):
    # A per-socket timeout alone does not bound a slow, continuous transfer.
    remaining = deadline - monotonic()
    if remaining <= 0:
        raise TimeoutError("index deadline exceeded")
    data = bytearray()
    with urlopen(url, timeout=min(20, remaining)) as response:
        while True:
            chunk = response.read1(64 << 10)
            if monotonic() > deadline:
                raise TimeoutError("index deadline exceeded")
            if not chunk:
                return data
            data.extend(chunk)
            if len(data) > limit:
                raise ValueError("oversized index")


def refresh(repo):
    deadline = monotonic() + 90
    dest = DEST / (repo.split("/")[0] + ".jsonl")
    seen = set()
    with tempfile.NamedTemporaryFile(dir=DEST, delete=False, mode="w", encoding="utf8") as output:
        try:
            for path in SOURCES[repo]:
                url = f"https://raw.githubusercontent.com/{repo}/main/{quote(path)}.md"
                data = fetch(url, LIMIT, deadline)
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


def upstream(package):
    """Extract only the repository identity, never use the binary download URL."""
    for raw in [package.get("homepage"), package.get("url"),
                package.get("urls", {}).get("stable", {}).get("url")]:
        if not isinstance(raw, str):
            continue
        match = re.fullmatch(
            r"https://github\.com/([\w-][\w.-]*/[\w-][\w.-]*)(?:/(?:archive|releases|tree)/.*|/?)",
            raw, re.ASCII)
        if match:
            return match[1].removesuffix(".git")


def public_rows(source, text, projects=None):
    if source == "gutenberg":
        for num, title in re.findall(r'href="/ebooks/([0-9]+)">([^<]+)', text):
            title = re.sub(r"\s+\([0-9]+\)$", "", html.unescape(title)).strip()
            yield "book", title, "https://www.gutenberg.org/ebooks/" + num
        return
    for v in json.loads(text):
        if source == "papers":
            paper = v.get("paper", {})
            if paper.get("id") and v.get("title"):
                yield "paper", v["title"], "https://arxiv.org/pdf/" + paper["id"]
        elif source in ("casks", "formulae"):
            app = source == "casks"
            token = v.get("token" if app else "name")
            if not v.get("disabled") and not v.get("deprecated") and token:
                title = " ".join([token, *v.get("name", [])]) if app else token
                url = "https://formulae.brew.sh/" + ("cask/" if app else "formula/") + token
                if projects is not None and (project := upstream(v)):
                    projects[url] = project
                yield "software", title, url
        elif v.get("id") and not v.get("private"):
            yield "model", v["id"], "https://huggingface.co/" + v["id"]


def refresh_public(name):
    raw = fetch(PUBLIC[name], 40 << 20, monotonic() + 90)
    rows, projects = {}, {}
    for kind, title, url in public_rows(name, raw.decode(), projects):
        if title and len(title) <= 420:
            rows[url] = dict(kind=kind, title=title, url=url)
            if url in projects:
                rows[url]["project"] = projects[url]
    if not rows:
        raise ValueError("empty public index")
    with tempfile.NamedTemporaryFile(dir=DEST, delete=False, mode="w", encoding="utf8") as out:
        for row in rows.values():
            print(json.dumps(row, ensure_ascii=False), file=out)
    os.replace(out.name, DEST / (name + ".jsonl"))
    return len(rows)


if __name__ == "__main__":
    if len(sys.argv) > 1:
        DEST = Path(sys.argv[1]).resolve()
    DEST.mkdir(mode=0o700, exist_ok=True, parents=True)
    failed = False
    with concurrent.futures.ThreadPoolExecutor(3) as pool:
        jobs = {repo: pool.submit(refresh_public, repo) for repo in PUBLIC}
        jobs.update({repo: pool.submit(refresh, repo) for repo in SOURCES})
        for repo, task in jobs.items():
            try:
                print(repo, task.result(), flush=True)
            except Exception as error:
                print(repo, "refresh failed, keeping previous index:", error, flush=True)
                failed = True
    raise SystemExit(int(failed))
