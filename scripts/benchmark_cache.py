"""Measure wall time to the complete candidate response and separate check milestones."""
import argparse
from collections import Counter
import json
from statistics import median
from time import perf_counter, sleep
from urllib.request import Request, urlopen

from check_drives import CASES, DRIVES


def request(port, q, path="/search"):
    req = Request(f"http://127.0.0.1:{port}{path}", data=json.dumps(q).encode(),
                  headers={"Content-Type": "application/json"})
    start = perf_counter()
    with urlopen(req, timeout=155) as response:
        body = response.read()
    ms = round(1000 * (perf_counter() - start), 2)
    return json.loads(body), ms


def report(q, phase, result, ms, start):
    print(json.dumps(dict(q=q["q"], channels=q["channels"], phase=phase, ms=ms,
                          elapsed=round(perf_counter()-start, 1),
                          cached=result.get("cached", False), unique=result["unique_urls"],
                          verified=result["verified_groups"], pending=result["pending"],
                          states=Counter(v["state"] for v in result["items"]),
                          errors=[s["source"] for s in result["sources"] if s.get("error")]),
                     ensure_ascii=False), flush=True)


def run(port, timeout):
    waiting = []
    cases = [(title, aliases, ["quark", *DRIVES]) for title, _, aliases in CASES]
    cases.append(("Qwen/Qwen3.5", [], ["official"]))
    for title, aliases, channels in cases:
        q = dict(q=title, kind="model" if title.startswith("Qwen/") else "film",
                 channels=channels, aliases=aliases, verify=True)
        q["async"] = True
        start = perf_counter()
        first, ms = request(port, q)
        report(q, "first", first, ms, start)
        repeats = [request(port, q) for _ in range(5)]
        report(q, "repeat", repeats[-1][0], median(ms for _, ms in repeats), start)
        waiting.append((q, start, set()))
    while waiting:
        for case in waiting.copy():
            q, start, seen = case
            result, ms = request(port, q, "/search/status")
            checked = result["unique_urls"] - result["pending"]
            for count in (32, 64, 96, 128):
                if checked >= count and count not in seen:
                    report(q, f"checked-{count}", result, ms, start)
                    seen.add(count)
            for seconds in (300, 600):
                mark = f"{seconds}s"
                if perf_counter()-start >= seconds and mark not in seen and result["pending"]:
                    repeats = [request(port, q) for _ in range(5)]
                    report(q, mark, repeats[-1][0], median(ms for _, ms in repeats), start)
                    seen.add(mark)
            if not result["pending"] or perf_counter()-start > timeout:
                repeats = [request(port, q) for _ in range(5)]
                report(q, "timeout" if result["pending"] else "complete", repeats[-1][0],
                       median(ms for _, ms in repeats), start)
                waiting.remove(case)
        if waiting:
            sleep(3)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=18770)
    parser.add_argument("--timeout", type=float, default=1800)
    args = parser.parse_args()
    run(args.port, args.timeout)
