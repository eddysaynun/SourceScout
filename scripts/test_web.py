"""Offline browser regression test. Serve the same UI with controlled SSE timing."""
import json
import os
import threading
import unittest
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

WEB = Path(__file__).resolve().parents[1] / "web"


class Fixture(SimpleHTTPRequestHandler):
    def __init__(self, *args):
        super().__init__(*args, directory=str(WEB))

    def log_message(self, *args):
        pass

    def do_GET(self):
        if self.path == "/discover":
            self.send_response(200)
            self.end_headers()
            self.wfile.write(json.dumps(dict(trending=[dict(kind="book", title="Novel", count=4)],
                                            ready=[dict(kind="film", title="Verified", channel="115")])).encode())
            return
        if self.path != "/health":
            return super().do_GET()
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b'{"mode":"cloudflare","catalog_channels":{"film":["quark","baidu","aliyun","xunlei","115","uc"]}}')

    def do_POST(self):
        def send(event, data):
            self.wfile.write(f"event: {event}\ndata: {json.dumps(data)}\n\n".encode())
            self.wfile.flush()

        self.server.web = self.headers.get("X-SourceScout")
        self.server.query = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.send_response(200)
        if self.path == "/search/status":
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps(self.server.final).encode())
            return
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        candidates = [
            dict(title="Example", type="quark", sources=["pan:tg"], state="unchecked",
                 url=f"https://pan.quark.cn/s/sample{i}")
            for i in range(3)
        ]
        stat = dict(source="pan:tg", count=3)
        send("start", ["pan:tg"])
        send("source", dict(stat=stat, items=candidates))
        if self.server.query["q"] == "Queued":
            for item in candidates:
                item.update(reason="queued")
            self.server.final = dict(items=[dict(v, state="file_match", reason="", checked_at=1700000000)
                                           for v in candidates], pending=0, verified_groups=3)
            send("done", dict(items=candidates, sources=[stat], cached=True, pending=3,
                              ms=3, verified_groups=0))
            return
        if not self.server.check.wait(10):
            return
        candidates[0].update(state="expired")
        candidates[1].update(state="listed", files=[dict(name="1.mp4", size="1.2G")])
        for item in candidates[:2]:
            send("checked", item)
        if not self.server.finish.wait(10):
            return
        candidates[2].update(state="file_match", files=[dict(name="Example.mkv", size="80M")])
        send("checked", candidates[2])
        send("done", dict(items=candidates, sources=[stat], ms=2000, verified_groups=1))


class WebTest(unittest.TestCase):
    def test_stream_and_filters(self):
        with ThreadingHTTPServer(("127.0.0.1", 0), Fixture) as server, sync_playwright() as pw:
            server.check = threading.Event()
            server.finish = threading.Event()
            threading.Thread(target=server.serve_forever, daemon=True).start()
            self.addCleanup(server.shutdown)
            browser = pw.chromium.launch(channel=os.getenv("CHROME_CHANNEL", "chrome") or None)
            page = browser.new_page(viewport={"width": 375, "height": 800})
            page.goto(f"http://127.0.0.1:{server.server_port}")
            expect(page.locator("#kinds button")).to_have_count(5)
            expect(page.locator("#recommendations")).to_be_hidden()
            expect(page.locator("#fresh")).to_be_hidden()
            page.click("#kinds [data-id=software]")
            expect(page.locator("#picks button")).to_have_count(8)
            page.click("#softwareKinds [data-type=systems]")
            expect(page.locator("#picks")).to_contain_text("Debian")
            expect(page.locator("#picks")).to_contain_text("Windows 11")
            page.click("#cycle")
            expect(page.locator("#picks")).to_contain_text("FreeBSD")
            page.click("#kinds [data-id=book]")
            expect(page.locator("#picks")).to_contain_text("红楼梦")
            expect(page.locator("#softwareKinds")).to_be_hidden()
            expect(page.locator("#fresh")).to_be_hidden()
            page.click("#kinds [data-id=film]")
            expect(page.locator("#picks [data-kind=film]")).to_have_count(8)
            expect(page.locator("#freshList")).to_contain_text("Verified")
            expect(page.locator("#hotList")).to_contain_text("4 次")
            page.click("#cycle")
            expect(page.locator("#picks")).to_contain_text("千与千寻")
            page.click("#options")
            for name in ("quark", "baidu"):
                page.click(f'#channels [data-id="{name}"]')
            page.fill("#q", "Example")
            page.click(".submit")
            rows = page.locator("#rows article")
            expect(page.locator("#progress")).to_contain_text("3 条待检测")
            self.assertEqual(server.query["channels"], ["quark", "baidu"])
            self.assertEqual(server.web, "web")
            expect(rows).to_have_count(0)
            page.locator("summary").press("Enter")
            expect(page.locator("#providers")).to_be_visible()
            server.check.set()
            expect(rows).to_have_count(1)
            expect(rows).to_contain_text("目录可读")
            page.select_option("#formatFilter", "MP4")
            page.select_option("#sizeFilter", "large")
            server.finish.set()
            expect(page.locator("#stop")).to_be_hidden()
            expect(rows).to_have_count(1)
            expect(page.locator("#count")).to_have_text("1 / 3")
            page.click("#clearFilters")
            expect(rows).to_have_count(2)
            page.select_option("#statusFilter", "expired")
            expect(rows).to_have_count(1)
            expect(rows).to_contain_text("已失效")
            page.select_option("#statusFilter", "pass")
            expect(rows).to_contain_text("文件匹配")
            self.assertTrue(page.evaluate("document.body.scrollWidth <= innerWidth"))
            page.fill("#q", "Queued")
            page.click(".submit")
            expect(page.locator("#progress")).to_contain_text("3 条后台检测中")
            expect(page.locator("#progress")).to_contain_text("缓存命中")
            self.assertTrue(server.query["async"])
            expect(rows).to_have_count(0)
            page.select_option("#statusFilter", "unchecked")
            expect(rows).to_have_count(3)
            page.select_option("#statusFilter", "pass")
            expect(page.locator("#progress")).to_contain_text("3 组通过检测")
            expect(rows).to_have_count(3)
            rows.first.locator(".title").click()
            expect(rows.first).to_contain_text("上次检测")
            self.assertTrue(page.evaluate("document.body.scrollWidth <= innerWidth"))
            page.fill("#q", "")
            page.click("#hotList button")
            expect(page.locator("#stop")).to_be_hidden()
            self.assertEqual(server.query["q"], "Novel")
            self.assertEqual(server.query["kind"], "book")
            page.fill("#q", "")
            page.click("#kinds [data-id=film]")
            page.click("#freshList button")
            expect(page.locator("#stop")).to_be_hidden()
            self.assertEqual(server.query["channels"], ["115"])
            browser.close()


if __name__ == "__main__":
    unittest.main()
