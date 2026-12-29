"""Exact package and upstream repository lookups from Homebrew's public APIs."""
import json
import re
from pathlib import Path

from books import bucket
from sync_catalogs import DEST

# These packages link to a vendor website and CDN in Homebrew. Their
# maintained source trees are identified separately by the projects.
PROJECTS = {"obs": "obsproject/obs-studio", "visual-studio-code": "microsoft/vscode"}
SHARDS = 64


def keys(name):
    key = name.lower()
    if "/" in key:
        yield key
        key = key.split("/", 1)[1]
    yield key
    compact = re.sub(r"[\s._-]", "", key)
    if compact != key and len(compact) > 1:
        yield compact


def add_package(shards, family, row):
    prefix = f"https://formulae.brew.sh/{family}/"
    if not row["url"].startswith(prefix):
        return
    token = row["url"][len(prefix):]
    if not re.fullmatch(r"[a-z0-9+][a-z0-9@+_.-]{0,99}", token):
        return
    project = row.get("project") or (PROJECTS.get(token) if family == "cask" else None)
    if project and not re.fullmatch(r"[a-zA-Z0-9_-][\w.-]*/[\w-][\w.-]*", project, flags=re.ASCII):
        project = None
    names = [token]
    if project:
        names.append(project)
    if family == "cask" and row["title"].startswith(token + " "):
        names.append(row["title"][len(token) + 1:])
    entry = [family, token, project]
    for key in {key for name in names for key in keys(name) if key and key.isascii()}:
        group = shards[bucket(key) % SHARDS].setdefault(key, [])
        if entry not in group:
            group.append(entry)
    return project or ""


def build_packages(public: Path):
    shards = [{} for _ in range(SHARDS)]
    projects = set()
    total = 0
    for family, name in [("cask", "casks"), ("formula", "formulae")]:
        path = DEST / (name + ".jsonl")
        if path.exists():
            for line in path.read_text().splitlines():
                project = add_package(shards, family, json.loads(line))
                if project is not None:
                    total += 1
                if project:
                    projects.add(project.lower())
    folder = public / "packages"
    folder.mkdir(exist_ok=True)
    for n, group in enumerate(shards):
        (folder / f"{n}.json").write_text(json.dumps(group, separators=(",", ":"), sort_keys=True))
    return {"packages": total, "projects": len(projects)}
