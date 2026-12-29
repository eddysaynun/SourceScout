"""Build a server-only fallback index from public catalogs, never from the personal DB."""
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlsplit

from sync_catalogs import DEST, PUBLIC, SOURCES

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
    key = "".join(c for c in title.lower() if c.isalnum())
    return channel, key, title, "https://" + u.netloc + u.path


def build():
    if not DEST.exists():
        subprocess.run([sys.executable, str(ROOT / "scripts/sync_catalogs.py")], check=False)
    data, channels, counts = {}, {}, {}
    for name in [*PUBLIC, *(repo.split("/")[0] for repo in SOURCES)]:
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
    payload = dict(revision=revision, index={k: "\n".join(v) for k, v in data.items()}, systems=systems,
                   channels={k: sorted(v) for k, v in channels.items()}, counts=counts)
    (output / "index.json").write_text(json.dumps(payload, ensure_ascii=False))
    print("Cloud catalog entries", counts)


if __name__ == "__main__":
    build()
