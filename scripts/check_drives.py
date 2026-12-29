"""Run live multi-drive searches and print only counts, never URLs or codes."""
from collections import Counter
import json
from urllib.request import Request, urlopen

DRIVES = ["baidu", "aliyun", "xunlei", "115", "uc"]
CASES = [
    ("瘴气营地的青春性事与死亡", DRIVES, ["Teenage Sex and Death at Camp Miasma"]),
    ("现在就出发", DRIVES, []),
    ("死神来了", DRIVES, []),
    ("Qwen/Qwen3.5", DRIVES, []),
    ("星际穿越", ["aliyun"], []),
]


def run(title, channels, aliases):
    query = dict(q=title, channels=channels, aliases=aliases, verify=True,
                 kind="model" if title.startswith("Qwen/") else "film")
    req = Request("http://127.0.0.1:18770/search/stream", data=json.dumps(query).encode(),
                  headers={"Content-Type": "application/json"})
    checked = {}
    with urlopen(req, timeout=155) as stream:
        for line in stream:
            if line.startswith(b"event: "):
                event = line[7:].strip()
            elif line.startswith(b"data: ") and event == b"checked":
                row = json.loads(line[6:])
                checked[row["url"]] = row["state"]
            elif line.startswith(b"data: ") and event == b"done":
                result = json.loads(line[6:])
                break
        else:
            raise RuntimeError("incomplete stream")
    counts = {}
    for item in result["items"]:
        if checked.get(item["url"]) != item["state"] or item["type"] not in channels:
            raise RuntimeError("unexpected source or missing check")
        counts.setdefault(item["type"], Counter())[item["state"]] += 1
    return dict(query=query, ms=result["ms"], checked=len(checked), groups=result["verified_groups"],
                errors=[s["source"] for s in result["sources"] if s.get("error")], counts=counts)


if __name__ == "__main__":
    for case in CASES:
        print(json.dumps(run(*case), ensure_ascii=False), flush=True)
