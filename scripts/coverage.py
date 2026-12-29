"""Run a fixed six-drive benchmark. Print counts only. No link or code in the report."""
from collections import Counter
import json
from urllib.request import Request, urlopen

from check_drives import CASES, DRIVES


def measure(query):
    req = Request("http://127.0.0.1:18770/search", data=json.dumps(query).encode(),
                  headers={"Content-Type": "application/json"})
    with urlopen(req, timeout=155) as response:
        result = json.load(response)
    states = Counter(v["state"] for v in result["items"])
    origins = Counter(s for v in result["items"] if v["state"] == "file_match"
                      for s in v["sources"] if not s.startswith("pan:"))
    return dict(q=query["q"], channels=query["channels"], raw=result["raw"],
                unique=result["unique_urls"], verified=result["verified_groups"],
                unchecked=states["unchecked"], unknown=states["unknown"], states=states,
                matched_origins=origins, discovery_ms=result["discovery_ms"], ms=result["ms"],
                failed=[s["source"] for s in result["sources"] if s.get("error")])


if __name__ == "__main__":
    for title, _, aliases in CASES:
        query = dict(q=title, kind="model" if title.startswith("Qwen/") else "film",
                     aliases=aliases, verify=True, channels=["quark", *DRIVES])
        print(json.dumps(measure(query), ensure_ascii=False), flush=True)
    # Keep the model library comparison out of netdisk totals.
    print(json.dumps(measure(dict(q="Qwen/Qwen3.5", kind="model", verify=True,
                                  channels=["official"])), ensure_ascii=False))
