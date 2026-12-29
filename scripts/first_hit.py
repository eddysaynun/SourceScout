"""Time the first confirmed result, without contributing to the website's popularity list."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from time import perf_counter, sleep
from urllib.request import Request, urlopen
from check_drives import CASES, DRIVES


def test(port, q, window):
    start = perf_counter()
    first = None
    body = json.dumps(q).encode()

    def req(path):
        return urlopen(Request(f"http://127.0.0.1:{port}/search/{path}", data=body,
                               headers={"Content-Type": "application/json"}), timeout=150)

    def mark(items):
        nonlocal first
        if first is None and any(v["state"] in {"file_match", "manifest", "bytes", "readable"}
                                 for v in items):
            first = round((perf_counter() - start)*1000)
            print(json.dumps(dict(q=q["q"], source=q["channels"][0], first_ms=first),
                             ensure_ascii=False), flush=True)

    with req("stream") as stream:
        for line in stream:
            if line.startswith(b"event: "):
                event = line[7:].strip()
            elif line.startswith(b"data: "):
                data = json.loads(line[6:])
                if event == b"checked":
                    mark([data])
                elif event in (b"source", b"done"):
                    mark(data["items"] or [])
                    if event == b"done":
                        break
    initial = data
    while data["pending"] and perf_counter() - start < window:
        sleep(0.25 if first is None else 1)
        with req("status") as response:
            data = json.load(response)
        mark(data["items"])
    print(json.dumps(dict(q=q["q"], source=q["channels"][0], first_ms=first,
                          search_ms=initial["ms"], cached=initial.get("cached", False),
                          verified_initial=initial["verified_groups"], unique=data["unique_urls"],
                          verified=data["verified_groups"], pending=data["pending"],
                          elapsed=round(perf_counter()-start, 2),
                          errors=[v["source"] for v in data["sources"] if v.get("error")]),
                     ensure_ascii=False), flush=True)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--port", type=int, default=18770)
    p.add_argument("--window", type=float, default=90)
    args = p.parse_args()
    with ThreadPoolExecutor(6) as pool:
        jobs = []
        for i, (title, _, aliases) in enumerate(CASES):
            if i:
                sleep(1.5)
            q = {"q": title, "kind": "model" if title.startswith("Qwen/") else "film", "aliases": aliases,
                 "verify": True, "async": True, "channels": ["quark", *DRIVES]}
            jobs.append(pool.submit(test, args.port, q, args.window))
            if q["kind"] == "model":
                jobs.append(pool.submit(test, args.port, dict(q, channels=["official"]), args.window))
        for job in jobs:
            job.result()
