"""Local, repeatable Chrome benchmark. Does not contact providers or the production site."""
import argparse
import functools
import json
import os
from pathlib import Path
from statistics import median
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]


def snapshot(rows, files):
    items = []
    for i in range(rows):
        drive = ["quark", "baidu", "aliyun", "115"][i % 4]
        fmt = "mkv" if i % 2 else "mp4"
        items.append(dict(
            title=f"地球脉动 第 {1 + i % 3} 季 · {'4K' if i % 2 else '1080P'} 纪录片合集",
            type=drive, url=f"https://example.org/s/demo_{i}", state="file_match",
            sources=["tg:BBC"], method="api" if i % 3 else "http",
            checked_at=1770000000 + i, check_ms=570,
            files=[dict(name=f"地球脉动.S0{1 + i % 3}E{n + 1:02d}.{fmt}", size=str((i+1) * 1234567))
                   for n in range(files)],
        ))
    return dict(items=items, sources=[dict(source="d1", count=rows)], cached=True,
                pending=0, ms=30, verified_groups=6)


class BrowserServer(ThreadingHTTPServer):
    # A cold browser loads multiple module preloads and scripts concurrently.
    # Python 3.11 defaults to five pending connections, fewer than Chrome opens.
    request_queue_size = 64


class Site(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, data):
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps(data).encode())

    def do_GET(self):
        if self.path == "/discover":
            return self.reply(dict(public=True, ready=[], trending=[
                dict(kind="film", title=t) for t in ["星际穿越", "三体", "千与千寻", "指环王"]
            ]))
        if self.path == "/api/auth/session":
            return self.reply(dict(user=None, config=None))
        if self.path == "/quality":
            return self.reply({})
        return super().do_GET()

    def do_POST(self):
        self.rfile.read(int(self.headers["Content-Length"]))
        if self.path != "/search/stream":
            return self.send_error(404)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        self.wfile.write(self.server.data)


RUN = """expected => new Promise((resolve, reject) => {
  const watchdog = setTimeout(() => reject(new Error("Results did not settle")), 15000);
  const q = document.getElementById("q"), rows = document.getElementById("rows");
  q.value = "地球脉动";
  q.dispatchEvent(new Event("input", {bubbles:true}));
  const start = performance.now();
  const observer = new MutationObserver(() => {
    if (!rows.childElementCount || !document.getElementById("stop").hidden) return;
    observer.disconnect();
    requestAnimationFrame(() => {
      rows.getBoundingClientRect();
      const ready = performance.now();
      const nodes = rows.querySelectorAll("*").length;
      const counts = [rows.childElementCount];
      const filter = document.getElementById("formatFilter");
      const before = performance.now();
      for (const format of ["MKV", "MP4", ""]) {
        filter.value = format;
        filter.dispatchEvent(new Event("change", {bubbles:true}));
        rows.getBoundingClientRect();
        counts.push(rows.childElementCount);
      }
      clearTimeout(watchdog);
      if (String(counts) !== String([expected, Math.floor(expected/2), Math.ceil(expected/2), expected]))
        return reject(new Error("Wrong filter counts: " + counts));
      resolve({ready_ms:ready-start, nodes, filters_ms:performance.now()-before});
    });
  });
  observer.observe(rows, {childList:true,subtree:true});
  document.querySelector("#form").requestSubmit();
})"""


def benchmark(args):
    serve = functools.partial(Site, directory=str(args.web))
    data = json.dumps(snapshot(args.rows, args.files), ensure_ascii=False)
    with BrowserServer(("127.0.0.1", 0), serve) as server, sync_playwright() as pw:
        server.data = ('event: start\ndata: ["d1"]\n\nevent: done\ndata: ' + data + '\n\n').encode()
        threading.Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch(channel=os.getenv("CHROME_CHANNEL", "chrome") or None)
        try:
            for width in args.width:
                page = browser.new_page(locale="zh-CN", viewport={"width": width, "height": 900})
                errors = []
                page.on("pageerror", lambda error: errors.append(str(error)))
                session = page.context.new_cdp_session(page)
                session.send("Emulation.setCPUThrottlingRate", {"rate": args.cpu})
                page.goto(f"http://127.0.0.1:{server.server_port}/")
                page.wait_for_selector("#picks button")
                if args.screens:
                    args.screens.mkdir(parents=True, exist_ok=True)
                    page.screenshot(path=args.screens / f"home-{width}.png")
                runs = [page.evaluate(RUN, args.rows) for _ in range(args.runs + 1)][1:]
                if args.screens:
                    page.screenshot(path=args.screens / f"search-{width}.png")
                if errors:
                    raise RuntimeError(errors)
                print(json.dumps(dict(width=width, cpu=args.cpu, rows=args.rows, files=args.files,
                                      runs=args.runs, **{k: round(median(r[k] for r in runs), 1)
                                                         for k in runs[0]})), flush=True)
                page.close()
        finally:
            browser.close()
            server.shutdown()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--web", type=Path, default=ROOT / "web")
    parser.add_argument("--screens", type=Path)
    parser.add_argument("--rows", type=int, default=100)
    parser.add_argument("--files", type=int, default=40)
    parser.add_argument("--runs", type=int, default=7)
    parser.add_argument("--cpu", type=int, default=4)
    parser.add_argument("--width", type=int, nargs="+", default=[390, 1440])
    benchmark(parser.parse_args())
