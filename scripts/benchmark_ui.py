"""Local, repeatable Chrome benchmark. Does not contact providers or the production site."""
import argparse
import functools
import gzip
import json
import os
from pathlib import Path
from statistics import median
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / os.getenv("SCOUT_WEB", "web")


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


class CompressedSite(Site):
    def do_GET(self):
        path = Path(self.translate_path(self.path))
        if path.is_dir():
            path = path / "index.html"
        if not path.is_file() or path.suffix not in (".html", ".js", ".css", ".svg"):
            return super().do_GET()
        body = gzip.compress(path.read_bytes(), compresslevel=6)
        self.send_response(200)
        self.send_header("Content-Type", self.guess_type(str(path)))
        self.send_header("Content-Encoding", "gzip")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def startup_benchmark(browser, url, width, args):
    """Cold home and first search. No remote calls, browser cache or warmup."""
    samples = []
    for _ in range(args.runs):
        phone = width < 900
        page = browser.new_page(locale="zh-CN", viewport={"width": width, "height": 844},
                                reduced_motion="reduce", is_mobile=phone, has_touch=phone)
        session = page.context.new_cdp_session(page)
        session.send("Emulation.setCPUThrottlingRate", {"rate": args.cpu})
        session.send("Network.enable")
        session.send("Network.emulateNetworkConditions", {
            "offline": False, "latency": 100, "downloadThroughput": 800000, "uploadThroughput": 400000})
        page.add_init_script("""{
          const ready = selector => new Promise(resolve => {
            const check = () => document.querySelector(selector)?.offsetWidth ?
              resolve(performance.now()) : requestAnimationFrame(check);
            requestAnimationFrame(check);
          });
          window.homeFrame = ready('#picks button');
          window.resultFrame = ready('#rows article');
          window.addEventListener('submit', () => window.sent = performance.now(), {capture:true,once:true});
        }""")
        page.goto(url, wait_until="domcontentloaded")
        page.wait_for_selector("#picks button")
        page.wait_for_selector('#fresh[aria-busy="false"]', state="attached")
        sample = page.evaluate("""async () => {
          const scripts=performance.getEntriesByType('resource').filter(r=>r.name.endsWith('.js'));
          return {scripts:scripts.length, gzip_bytes:scripts.reduce((acc,r)=>acc+r.encodedBodySize,0),
                  home_ms:await window.homeFrame};
        }""")
        page.fill("#q", "星际穿越")
        (page.tap if phone else page.click)("#form .submit")
        page.wait_for_selector("#rows article")
        sample["first_result_ms"] = page.evaluate("async () => await window.resultFrame - window.sent")
        samples.append(sample)
        page.close()
    print(json.dumps(dict(width=width, cpu=args.cpu, latency_ms=100, runs=args.runs,
                          **{k: round(median(s[k] for s in samples), 1) for k in samples[0]})), flush=True)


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


def account_benchmark(browser, url, width, runs):
    """Fresh profile each time. Time the first usable frame after a click or tap."""
    mobile = width < 900
    samples = []
    for _ in range(runs):
        page = browser.new_page(locale="zh-CN", viewport={"width": width, "height": 844},
                                reduced_motion="reduce", is_mobile=mobile, has_touch=mobile)
        session = page.context.new_cdp_session(page)
        session.send("Network.enable")
        session.send("Network.emulateNetworkConditions", {
            "offline": False, "latency": 100, "downloadThroughput": 800000, "uploadThroughput": 400000})
        page.route("**/api/auth/session", lambda route: route.fulfill(json={
            "user": None, "config": {"url": url, "providers": ["email", "github", "google"]}}))
        page.goto(url)
        page.wait_for_selector("#account[title]")
        if not mobile:
            page.hover("#account")
            page.wait_for_timeout(200)  # Fixed hover lead, excluded from click-to-form time.
        page.evaluate("""() => {
          const button = document.getElementById('account');
          button.addEventListener('click', () => {
            const start = performance.now();
            window.openTime = new Promise((resolve, reject) => {
              const check = () => {
                const input = document.querySelector('#editor[open] input[type="email"]');
                if (input?.offsetWidth && !input.disabled) resolve(performance.now() - start);
                else if (performance.now() - start > 6000) reject(Error('Sign-in failed to open'));
                else requestAnimationFrame(check);
              };
              requestAnimationFrame(check);
            });
          }, {once:true, capture:true});
        }""")
        if mobile:
            page.tap("#account")
        else:
            page.click("#account")
        page.wait_for_selector('#editor[open] input[type="email"]', timeout=6500)
        samples.append(page.evaluate("window.openTime"))
        page.close()
    print(json.dumps(dict(width=width, runs=runs, latency_ms=100,
                          hover_lead_ms=0 if mobile else 200, open_ms=round(median(samples), 1))), flush=True)


def benchmark(args):
    serve = functools.partial(CompressedSite if args.startup else Site, directory=str(args.web))
    data = json.dumps(snapshot(args.rows, args.files), ensure_ascii=False)
    with BrowserServer(("127.0.0.1", 0), serve) as server, sync_playwright() as pw:
        server.data = ('event: start\ndata: ["d1"]\n\nevent: done\ndata: ' + data + '\n\n').encode()
        threading.Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch(channel=os.getenv("CHROME_CHANNEL", "chrome") or None)
        try:
            for width in args.width:
                if args.startup:
                    startup_benchmark(browser, f"http://127.0.0.1:{server.server_port}/", width, args)
                    continue
                if args.account:
                    account_benchmark(browser, f"http://127.0.0.1:{server.server_port}/", width, args.runs)
                    continue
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
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--account", action="store_true", help="Measure cold account entry with 100 ms latency")
    mode.add_argument("--startup", action="store_true", help="Time first home and search frames with gzip")
    parser.add_argument("--web", type=Path, default=WEB)
    parser.add_argument("--screens", type=Path)
    parser.add_argument("--rows", type=int, default=100)
    parser.add_argument("--files", type=int, default=40)
    parser.add_argument("--runs", type=int, default=7)
    parser.add_argument("--cpu", type=int, default=4)
    parser.add_argument("--width", type=int, nargs="+", default=[390, 1440])
    benchmark(parser.parse_args())
