"""Measure the production stream and follow its checks. Prints aggregates only."""
import argparse
from collections import Counter
from datetime import datetime, timezone
import json
import sys
import time
from urllib.error import HTTPError
from urllib.request import Request, urlopen

SITE = "https://sourcescout.heyedwardchen.com"
DRIVES = ["quark", "baidu", "aliyun", "xunlei", "115", "uc"]
CASES = [
    ("film", "瘴气营地的青春性事与死亡", ["Teenage Sex and Death at Camp Miasma"]),
    ("film", "现在就出发", []),
    ("film", "死神来了", []),
    ("film", "星际穿越", []),
    ("film", "流浪地球", []),
    ("book", "红楼梦", []),
    ("model", "Qwen/Qwen3.5", []),
    ("software", "Debian", []),
]
PASS = {"file_match", "manifest", "bytes", "readable"}


def post(path, query):
    # No web marker. Benchmarks should not change the site's popularity chart.
    req = Request(SITE + path, data=json.dumps(query).encode(),
                  headers={"Content-Type": "application/json",
                           "User-Agent": "SourceScout-Benchmark/1.0 (+https://github.com/eddysaynun/SourceScout)"})
    return urlopen(req, timeout=35)


def measure(kind, title, aliases):
    query = dict(kind=kind, q=title, aliases=aliases, verify=True,
                 channels=DRIVES if kind in ("film", "book") else ["official"])
    started = datetime.now(timezone.utc).isoformat(timespec="seconds")
    t0 = time.monotonic()

    def elapsed():
        return round(time.monotonic() - t0, 3)

    first = match = None
    event = ""
    with post("/search/stream", query) as response:
        for line in response:
            if line.startswith(b"event: "):
                event = line[7:].decode().strip()
            if not line.startswith(b"data: ") or event == "start":
                continue
            data = json.loads(line[6:])
            items = [data] if event == "checked" else data.get("items", [])
            if first is None and items:
                first = elapsed()
            if match is None and any(v["state"] in PASS for v in items):
                match = elapsed()
            if event == "done":
                break
        else:
            raise ValueError("incomplete stream")
    if data.get("mode") != "cloudflare":
        raise ValueError("catalog fallback")
    summary = dict(q=title, started=started, cached=data["cached"], t=elapsed(),
                   first=first, ms=data["ms"], initial=data["verified_groups"],
                   scheduled=data["pending"], failed_sources=sum("error" in s for s in data["sources"]))
    deadline = time.monotonic() + 32
    while data["pending"] and time.monotonic() < deadline:
        time.sleep(1.2)
        with post("/search/status", query) as response:
            data = json.load(response)
        if match is None and data["verified_groups"]:
            match = elapsed()
    items = data["items"]
    return dict(**summary, match=match, elapsed=elapsed(), pending=data["pending"],
                n=data["unique_urls"], pass_groups=data["verified_groups"],
                states=Counter(v["state"] for v in items),
                methods=Counter(v.get("method", "unchecked") for v in items),
                by=Counter(v["type"] for v in items),
                passed_by=Counter(v["type"] for v in items if v["state"] in PASS))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("titles", nargs="*", help="Run only the specified benchmark titles")
    args = parser.parse_args()
    if set(args.titles) - {c[1] for c in CASES}:
        parser.error("unknown benchmark title")
    errors = 0
    for case in CASES:
        if args.titles and case[1] not in args.titles:
            continue
        try:
            result = measure(*case)
            print(json.dumps(result, ensure_ascii=False), flush=True)
            errors += bool(result["pending"])
        except (OSError, ValueError, KeyError) as err:
            print(case[1], type(err).__name__, getattr(err, "code", ""), file=sys.stderr)
            errors += 1
            if isinstance(err, HTTPError) and err.code == 429:
                break
        time.sleep(1)
    return int(bool(errors))


if __name__ == "__main__":
    sys.exit(main())
