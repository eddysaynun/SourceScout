"""Offline browser regression test. Serve the same UI with controlled SSE timing."""
import json
import os
import threading
import unittest
from http.server import SimpleHTTPRequestHandler

from benchmark_ui import BrowserServer, WEB
from playwright.sync_api import expect, sync_playwright


class Fixture(SimpleHTTPRequestHandler):
    def __init__(self, *args):
        super().__init__(*args, directory=str(WEB))

    def log_message(self, *args):
        pass

    def do_GET(self):
        if self.path == "/discover":
            self.send_response(200)
            self.end_headers()
            self.wfile.write(json.dumps(dict(
                public=True,
                catalog_channels={"film": ["quark", "baidu", "115", "123", "uc"], "book": ["baidu"]},
                trending=[dict(kind="book", title="Novel", count=4),
                          dict(kind="film", title="星际穿越", count=2)],
                ready=[dict(kind="film", title="Verified", channel="115")],
            )).encode())
            return
        return super().do_GET()

    def do_POST(self):
        def send(event, data):
            self.wfile.write(f"event: {event}\ndata: {json.dumps(data)}\n\n".encode())
            self.wfile.flush()

        self.server.web = self.headers.get("X-SourceScout")
        self.server.query = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.send_response(200)
        if self.path == "/search/check":
            target = self.server.query.get("target")
            self.server.checked = target
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            rows = [dict(v) for v in self.server.final["items"]]
            for v in self.server.final["items"]:
                if v.get("can_check") and (target is None or v["url"] == target):
                    v.update(can_check=False, state="file_match", checked_at=1700000000,
                             check_ms=680, method="api", files=[dict(name="流浪地球.mkv", size="10987654321")])
            for v in rows:
                if v.get("can_check") and (target is None or v["url"] == target):
                    v.update(can_check=False, state="unchecked", reason="queued")
            self.wfile.write(json.dumps(dict(items=rows, pending=1)).encode())
            return
        if self.path == "/search/status":
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps(self.server.final).encode())
            return
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        if self.server.query["kind"] == "model":
            stat = dict(source="modelscope", count=1)
            model = dict(title="Example/Model", type="model", state="manifest", method="http",
                         url="https://modelscope.cn/models/Example/Model", sources=["modelscope"],
                         files=[dict(name=f"part-{i}.safetensors", size=str(1 << 30)) for i in range(10)],
                         size_bytes=12 * (1 << 30))
            send("start", ["modelscope"])
            send("source", dict(stat=stat, items=[model]))
            send("done", dict(items=[model], sources=[stat], ms=340, pending=0, verified_groups=1))
            return
        candidates = [
            dict(title="Example", type="quark", sources=["pan:tg"], state="unchecked",
                 url=f"https://pan.quark.cn/s/sample{i}")
            for i in range(3)
        ]
        stat = dict(source="pan:tg", count=3)
        send("start", ["pan:tg"])
        send("source", dict(stat=stat, items=candidates))
        if self.server.query["q"] == "流浪地球":
            for index, v in enumerate(candidates):
                v.update(title=["流浪地球 · 4K 修复版", "流浪地球 电影合集", "流浪地球 第二部"][index],
                         sources=["tg:quarkfree"], state="link", can_check=True)
            candidates[0].update(can_check=False, state="file_match", checked_at=1700000000,
                                 method="http", files=[dict(name="流浪地球.mp4", size="3450000000")])
            self.server.final = dict(items=candidates, pending=0, verified_groups=1)
            send("done", dict(items=candidates, sources=[stat], cached=True, pending=0, ms=4,
                              verified_groups=1))
            return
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
    def test_channels_and_search_without_health_polling(self):
        with BrowserServer(("127.0.0.1", 0), Fixture) as server, sync_playwright() as pw:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            self.addCleanup(server.shutdown)
            browser = pw.chromium.launch(channel=os.getenv("CHROME_CHANNEL", "chrome") or None)
            page = browser.new_page(locale="zh-CN")
            requests = []
            page.on("request", lambda request: requests.append(request.url))
            page.clock.install()
            page.goto(f"http://127.0.0.1:{server.server_port}/")
            expect(page.locator("#freshList")).to_contain_text("Verified")
            expect(page.locator("#health")).to_have_count(0)
            page.click("#options")
            expect(page.locator('#channels [data-id="123"]')).to_be_enabled()
            page.click("#closeSettings")
            page.click("#kinds [data-id=book]")
            page.click("#options")
            expect(page.locator('#channels [data-id="123"]')).to_have_count(0)
            expect(page.locator('#channels [data-id="baidu"]')).to_be_enabled()
            page.keyboard.press("Escape")
            page.clock.fast_forward(31000)
            page.click("#kinds [data-id=model]")
            page.fill("#q", "Example/Model")
            page.route("**/search/stream", lambda route: route.abort())
            page.click(".submit")
            expect(page.locator("#error")).to_have_text("连接失败，请稍后重试。")
            page.unroute("**/search/stream")
            page.route("**/search/stream", lambda route: route.fulfill(status=502), times=1)
            page.click(".submit")
            expect(page.locator("#error")).to_have_text("搜索请求失败，请稍后重试。")
            page.click(".submit")
            expect(page.locator("#rows")).to_contain_text("Example/Model")
            expect(page.locator("#error")).to_be_hidden()
            self.assertFalse(any("/health" in url for url in requests))
            browser.close()

    def test_home_layout_while_discovery_is_pending(self):
        """Hold each network response, then compare positions on either side of it."""
        with BrowserServer(("127.0.0.1", 0), Fixture) as server, sync_playwright() as pw:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            self.addCleanup(server.shutdown)
            browser = pw.chromium.launch(channel=os.getenv("CHROME_CHANNEL", "chrome") or None)
            for width in (390, 1440):
                for state in ("loaded", "empty", "failed", "switched"):
                    with self.subTest(width=width, state=state):
                        page = browser.new_page(locale="zh-CN", viewport={"width": width, "height": 900})
                        scripts, discovery = [], []
                        page.route("**/app.js", lambda route: scripts.append(route))
                        page.route("**/discover", lambda route: discovery.append(route))
                        with page.expect_request("**/app.js"):
                            page.goto(f"http://127.0.0.1:{server.server_port}/", wait_until="commit")
                        expect(page.locator("#q")).to_be_visible()
                        search = page.locator("#q").bounding_box()
                        with page.expect_request("**/discover"):
                            scripts[0].continue_()
                        expect(page.locator("#picks button")).to_have_count(8)
                        self.assertEqual(search, page.locator("#q").bounding_box())
                        if state == "switched":
                            page.click("#kinds [data-id=book]")
                        expect(page.locator("#fresh")).to_have_attribute("aria-busy", "true")

                        def anchors():
                            return page.evaluate("""() => ['#q', '#recommendations', '#hotList'].map(s => {
                              const { x, y } = document.querySelector(s).getBoundingClientRect();
                              return [x, y];
                            })""")

                        before = anchors()
                        if state == "failed":
                            discovery[0].fulfill(status=503)
                        else:
                            data = {"public": True, "ready": [], "trending": []}
                            if state != "empty":
                                for kind, title in [("film", "Film"), ("book", "Book")]:
                                    data["trending"].append(dict(kind=kind, title=title, count=1))
                                    data["ready"].append(dict(kind=kind, title=title * 40, channel="quark"))
                            discovery[0].fulfill(json=data)
                        expect(page.locator("#fresh")).to_have_attribute("aria-busy", "false")
                        self.assertEqual(before, anchors())
                        if state in ("failed", "empty"):
                            expect(page.locator("#fresh")).to_be_hidden()
                        else:
                            title = "Book" if state == "switched" else "Film"
                            expect(page.locator("#freshList button")).to_have_text(title * 40)
                            expect(page.locator("#hotList button")).to_have_text("1" + title)
                        self.assertTrue(page.evaluate("document.body.scrollWidth <= innerWidth"))
                        page.close()
            browser.close()

    def test_stream_and_filters(self):
        with BrowserServer(("127.0.0.1", 0), Fixture) as server, sync_playwright() as pw:
            server.check = threading.Event()
            server.finish = threading.Event()
            threading.Thread(target=server.serve_forever, daemon=True).start()
            self.addCleanup(server.shutdown)
            browser = pw.chromium.launch(channel=os.getenv("CHROME_CHANNEL", "chrome") or None)
            page = browser.new_page(locale="zh-CN", viewport={"width": 375, "height": 800})
            page.goto(f"http://127.0.0.1:{server.server_port}")
            expect(page.locator("#kinds button")).to_have_count(6)
            expect(page.locator("#recommendations")).to_be_visible()
            expect(page.locator("#picks [data-kind=film]")).to_have_count(8)
            expect(page.locator("#freshList")).to_contain_text("Verified")
            page.reload()
            expect(page.locator("#pickTitle")).to_have_text("影视推荐")
            expect(page.locator("#picks [data-kind=film]")).to_have_count(8)
            page.click("#kinds [data-id=software]")
            expect(page.locator("#picks button")).to_have_count(8)
            page.click("#softwareKinds [data-type=systems]")
            expect(page.locator("#picks")).to_contain_text("Debian")
            expect(page.locator("#picks")).to_contain_text("Windows 11")
            expect(page.locator("#hotList")).to_have_text("暂无上榜词")
            page.reload()
            expect(page.locator("#softwareKinds [data-type=systems]")).to_have_attribute("aria-pressed", "true")
            expect(page.locator("#picks")).to_contain_text("Debian")
            page.click("#cycle")
            expect(page.locator("#picks")).to_contain_text("FreeBSD")
            page.click("#kinds [data-id=book]")
            page.reload()
            expect(page.locator("#kinds [data-id=book]")).to_have_attribute("aria-pressed", "true")
            expect(page.locator("#picks")).to_contain_text("红楼梦")
            expect(page.locator("#hotList button")).to_have_text("1Novel")
            expect(page.locator("#picks [data-kind=film]")).to_have_count(0)
            expect(page.locator("#softwareKinds")).to_be_hidden()
            expect(page.locator("#fresh")).to_be_hidden()
            page.click("#kinds [data-id=film]")
            expect(page.locator("#picks [data-kind=film]")).to_have_count(8)
            expect(page.locator("#freshList")).to_contain_text("Verified")
            expect(page.locator("#hotList button strong")).to_have_text("1")
            expect(page.locator("#hotList button .pickTitle")).to_have_text("星际穿越")
            expect(page.locator("#hotList button")).to_have_text("1星际穿越")
            expect(page.locator("#hotList small")).to_have_count(0)
            page.click("#cycle")
            expect(page.locator("#picks")).to_contain_text("千与千寻")
            page.click("#options")
            for name in ("quark", "baidu"):
                page.click(f'#channels [data-id="{name}"]')
            page.click("#applySettings")
            page.fill("#q", "Example")
            page.click(".submit")
            rows = page.locator("#rows article")
            expect(page.locator("#progress")).to_contain_text("3 条待检测")
            self.assertEqual(server.query["channels"], ["quark", "baidu"])
            self.assertEqual(server.web, "web")
            expect(rows).to_have_count(0)
            page.locator("#sources summary").press("Enter")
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
            page.click("#kinds [data-id=book]")
            page.click("#hotList button")
            expect(page.locator("#stop")).to_be_hidden()
            self.assertEqual(server.query["q"], "Novel")
            self.assertEqual(server.query["kind"], "book")
            page.fill("#q", "")
            page.click("#kinds [data-id=film]")
            page.click("#freshList button")
            expect(page.locator("#stop")).to_be_hidden()
            self.assertEqual(server.query["channels"], ["115"])
            page.fill("#q", "流浪地球")
            page.click(".submit")
            expect(page.locator("#moreChecks")).to_be_visible()
            expect(page.locator(".checkOne")).to_have_count(2)
            page.select_option("#sourceFilter", label="夸克网盘")
            second = rows.nth(1)
            second.locator(".title").click()
            second.locator(".checkOne").click()
            expect(second.locator(".detail")).to_contain_text("网盘 API")
            self.assertTrue(server.checked.endswith("/sample1"))
            expect(page.locator("#sourceFilter")).to_have_value("夸克网盘")
            expect(page.locator(".checkOne")).to_have_count(1)
            page.click("#moreChecks")
            expect(page.locator("#moreChecks")).to_be_hidden()
            self.assertIsNone(server.checked)
            expect(page.locator(".checkOne")).to_have_count(0)
            page.select_option("#statusFilter","via:api")
            expect(rows).to_have_count(2)
            page.select_option("#statusFilter","via:http")
            expect(rows).to_have_count(1)
            for width in (320,375,414,768,1360):
                page.set_viewport_size({"width":width,"height":850})
                self.assertTrue(page.evaluate("document.body.scrollWidth <= innerWidth"))
            page.fill("#q", "")
            page.click("#kinds [data-id=model]")
            page.fill("#q", "Example/Model")
            page.click(".submit")
            expect(rows).to_have_count(1)
            expect(rows.first).to_contain_text("12 GB")
            self.assertNotIn("Example", page.url)
            page.route("**/discover", lambda route: route.fulfill(json={"public": True, "trending": [], "ready": []}))
            page.goto(f"http://127.0.0.1:{server.server_port}/?kind=invalid&tab=systems")
            expect(page.locator("#pickTitle")).to_have_text("影视推荐")
            expect(page.locator("#hotList")).to_have_text("暂无上榜词")
            expect(page.locator("#fresh")).to_be_hidden()
            page.unroute("**/discover")
            page.route("**/discover", lambda route: route.fulfill(status=503))
            page.reload()
            expect(page.locator("#hotList")).to_have_text("热榜暂时不可用")
            expect(page.locator("#picks [data-kind=film]")).to_have_count(8)
            browser.close()


if __name__ == "__main__":
    unittest.main()
