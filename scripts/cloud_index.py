"""Build a server-only fallback index from public catalogs, never from the personal DB."""
import json
import os
import re
import subprocess
import unicodedata
import sys
from pathlib import Path
from urllib.parse import urlsplit

from sync_catalogs import DEST, PUBLIC, SOURCES
from books import build_books
from packages import build_packages

ROOT = Path(__file__).resolve().parents[1]
HOSTS = {
    "pan.quark.cn": "quark", "pan.baidu.com": "baidu", "www.alipan.com": "aliyun",
    "www.aliyundrive.com": "aliyun", "pan.xunlei.com": "xunlei", "115.com": "115",
    "115cdn.com": "115", "drive.uc.cn": "uc",
}
OFFICIAL = {
    "downloads": "huggingface.co", "newmodels": "huggingface.co", "papers": "arxiv.org",
    "gutenberg": "www.gutenberg.org", "casks": "formulae.brew.sh",
}


def record(name, row):
    u = urlsplit(row["url"])
    title = " ".join(row["title"].split())
    if not title or u.scheme not in ("http", "https") or not u.netloc:
        return
    if name in PUBLIC:
        if u.netloc != OFFICIAL[name]:
            return
        channel = "official"
    else:
        channel = HOSTS.get(u.netloc)
        if not channel or not re.fullmatch(r"/s/[a-zA-Z0-9_-]{3,128}/?", u.path):
            return
    key = "".join(c for c in unicodedata.normalize("NFKC", title).lower() if c.isalnum())
    return channel, key, title, "https://" + u.netloc + u.path


def build():
    if not DEST.exists():
        subprocess.run([sys.executable, str(ROOT / "scripts/sync_catalogs.py")], check=False)
    data, channels, counts = {}, {}, {}
    titles = {k: {} for k in ("software", "paper", "model", "book")}
    for name in [*PUBLIC, *(repo.split("/")[0] for repo in SOURCES)]:
        # Formulae are looked up in the static package shards, separate
        # from the core D1 catalog and Worker startup payload.
        if name == "formulae":
            continue
        path = DEST / (name + ".jsonl")
        if not path.exists():
            continue
        source = ("public:" if name in PUBLIC else "index:") + name
        for line in path.read_text().splitlines():
            row = json.loads(line)
            v = record(name, row)
            if not v:
                continue
            kind = row["kind"]
            channel, key, title, link = v
            data.setdefault(kind, []).append("\t".join((key, title, link, channel, source)))
            # Optional on-device autocomplete vocabulary. Only public official
            # titles, never links, share listings, search logs or personal data.
            if channel == "official" and kind in titles and not re.search(r"https?://|[@?&=]", title, re.I):
                suggestion = title.split(" ", 1)[0] if name == "casks" else title
                if 2 <= len(suggestion) <= 150:
                    titles[kind][suggestion] = None
            if channel != "official":
                channels.setdefault(kind, set()).add(channel)
            counts[source] = counts.get(source, 0) + 1
    if not {"film", "book", "model", "paper", "software"}.issubset(data):
        raise SystemExit("Missing public catalogs. Retry before publishing.")
    systems = dict(re.findall(r'"([^"]+)":\s+"(https://[^"]+)"', (ROOT / "systems.go").read_text()))
    output = ROOT / "cloudflare/generated"
    output.mkdir(exist_ok=True)
    commit = os.getenv("WORKERS_CI_COMMIT_SHA") or os.getenv("CF_PAGES_COMMIT_SHA")
    if not commit:
        commit = subprocess.run(["git", "rev-parse", "HEAD"], cwd=ROOT, capture_output=True, text=True).stdout.strip()
    revision = commit[:12] if re.fullmatch("[a-f0-9]{40}", commit) else "local"
    feeds = re.findall(r"(film|book|software|model|paper):([A-Za-z0-9_]+)",
                       (ROOT / "collector.go").read_text().split("var channelName")[0])
    hosts = dict(HOSTS)
    for key, values in re.findall(r'"(\w+)":\s*\{([^}]+)\}', (ROOT / "channels.go").read_text().split("func validPanType")[0]):
        for host in re.findall(r'"([^"]+)"', values):
            hosts[host] = key
    blocks = {}
    for kind, lines in data.items():
        by_source = {}
        for line in lines:
            by_source.setdefault(line.rsplit("\t", 1)[1], []).append(line)
        blocks[kind] = [
            dict(source=source, part=n//50, content="\n".join(rows[n:n+50]))
            for source, rows in by_source.items() for n in range(0, len(rows), 50)
        ]
    public = ROOT / "web/generated"
    public.mkdir(exist_ok=True)
    packages = build_packages(public)
    print("Homebrew packages and upstream projects", packages)
    try:
        books = build_books(public)
        print("Gutenberg text catalog", books)
    except Exception as error:
        books = 0
        print("Gutenberg bulk index unavailable; using core catalogs:", error, file=sys.stderr)
    blocks["media"] = []
    payload = dict(books=books, software=packages, feeds=feeds, hosts=hosts, public=PUBLIC, repos=SOURCES,
                   revision=revision, index=blocks, systems=systems,
                   channels={k: sorted(v) for k, v in channels.items()}, counts=counts)
    (output / "index.json").write_text(json.dumps(payload, ensure_ascii=False))
    for kind, suggestions in titles.items():
        (public / f"titles-{kind}.json").write_text(
            json.dumps(list(suggestions), ensure_ascii=False, separators=(",", ":"))
        )
    print("Cloud catalog entries", counts)


if __name__ == "__main__":
    build()
