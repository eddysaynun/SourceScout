"""Sharded, public title/author index from Project Gutenberg's metadata feed."""
import csv
import gzip
import io
import json
import os
from pathlib import Path
import re
import tempfile
from time import monotonic
import unicodedata

from sync_catalogs import fetch, DEST

FEED = "https://www.gutenberg.org/cache/epub/feeds/pg_catalog.csv.gz"
BUCKETS = 512
VERSION = 1


def bucket(term):
    n = 0
    for c in term:
        n = (31 * n + ord(c)) % BUCKETS
    return n


def words(value):
    # Keep in sync with cloudflare/books.js. Chinese phrases need no spaces.
    value = "".join(c for c in unicodedata.normalize("NFKD", value.lower())
                    if unicodedata.category(c) != "Mn")
    for token in re.findall(r"[\u3400-\u9fff]+|[^\W_\u3400-\u9fff]+", value):
        if "\u3400" <= token[0] <= "\u9fff":
            yield from (token[i:i+2] for i in range(len(token) - 1))
        elif len(token) >= 2:
            yield token


def title_author(row):
    title = " ".join(row["Title"].split())[:260]
    authors = []
    for part in row["Authors"].split(";")[:2]:
        name = re.split(r", (?:[?~-]?\d|active |d\. |b\. )", part.strip(), maxsplit=1)[0]
        if "," in name:
            last, first = name.split(",", 1)
            name = first.strip() + " " + last
        if name and name not in ("Various", "Anonymous"):
            authors.append(" ".join(name.split()))
    return title, ", ".join(authors)[:96]


def partition(reader):
    buckets = [{} for _ in range(BUCKETS)]
    seen = set()
    for row in reader:
        num = row["Text#"]
        if row["Type"] != "Text" or not re.fullmatch("[0-9]{1,8}", num) or num in seen:
            continue
        title, author = title_author(row)
        if not title:
            continue
        seen.add(num)
        record = [int(num), title, author, row["Language"][:12]]
        for token in set(words(title + " " + author)):
            buckets[bucket(token)].setdefault(token, []).append(record)
    return buckets, len(seen)


def build_books(public: Path):
    cache = DEST / "pg_catalog.csv.gz"
    if not cache.is_file():
        data = fetch(FEED, 12 << 20, monotonic() + 90)
        with gzip.GzipFile(fileobj=io.BytesIO(data)) as f:
            if not f.read(50).startswith(b"Text#,Type,Issued,Title,"):
                raise ValueError("unexpected metadata format")
        with tempfile.NamedTemporaryFile(dir=DEST, delete=False) as output:
            output.write(data)
        os.replace(output.name, cache)
    catalog = public / "books"
    marker = DEST / "book-build.json"
    fingerprint = [VERSION, cache.stat().st_mtime_ns]
    if marker.exists() and len(list(catalog.glob("*.json"))) == BUCKETS:
        try:
            state = json.loads(marker.read_text())
            if state["fingerprint"] == fingerprint:
                return state["count"]
        except (ValueError, KeyError):
            pass
    with gzip.open(cache, "rt", encoding="utf-8-sig", newline="") as f:
        index, count = partition(csv.DictReader(f))
    if count < 50000:
        raise ValueError("incomplete metadata feed")
    catalog.mkdir(exist_ok=True)
    for i, terms in enumerate(index):
        # Bound the worst case for common words. Broad queries also have live
        # Open Library results. Exact phrases use the longest available word.
        docs = {word: terms[word][:1200] for word in sorted(terms)}
        data = json.dumps(docs, ensure_ascii=False, separators=(",", ":"))
        (catalog / (str(i) + ".json")).write_text(data, encoding="utf-8")
    marker.write_text(json.dumps(dict(fingerprint=fingerprint, count=count)))
    return count
