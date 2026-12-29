"""Run once per isolated server database. Searches populate its cache and verification queue."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from time import sleep
from check_drives import CASES, DRIVES
from first_hit import test

PAN = ["quark", *DRIVES]
OFF = ["official"]
NEW = [
    ("film", "哈尔的移动城堡", PAN),
    ("film", "指环王", PAN),
    ("book", "挪威的森林", PAN),
    ("book", "百年孤独", PAN),
    ("software", "Debian", OFF),
    ("software", "Arch Linux", OFF),
    ("software", "Fedora", OFF),
    ("software", "Krita", OFF),
    ("model", "Qwen/Qwen2.5-7B-Instruct", OFF),
    ("paper", "Denoising Diffusion Probabilistic Models", OFF),
]


def cases():
    for title, _, aliases in CASES:
        kind = "model" if title.startswith("Qwen/") else "film"
        yield kind, title, PAN, aliases
        if kind == "model":
            yield kind, title, OFF, aliases
    for kind, title, channels in NEW:
        yield kind, title, channels, []


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--window", type=float, default=60)
    args = parser.parse_args()
    with ThreadPoolExecutor(6) as pool:
        jobs = []
        for kind, title, channels, aliases in cases():
            payload = dict(kind=kind, q=title, channels=channels, aliases=aliases, verify=True)
            payload["async"] = True
            jobs.append(pool.submit(test, args.port, payload, args.window))
            sleep(2)
        for job in jobs:
            job.result()
