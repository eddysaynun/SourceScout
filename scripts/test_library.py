"""Browser tests with an isolated local Worker/D1 and a loopback identity fixture."""

import json
import os
import secrets
import signal
import socket
import subprocess
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import urlopen

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
CATALOG = json.loads((ROOT / "testdata/catalog.example.json").read_text())
ENTRY = CATALOG["entry"]
WRANGLER = str(ROOT / "node_modules/.bin/wrangler")


class Identity(BaseHTTPRequestHandler):
    """Only the Auth SDK boundary is simulated. Never call a deployed provider."""

    def log_message(self, *_):
        pass

    def reply(self, data, status=200):
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Access-Control-Allow-Origin", self.server.site)
        self.send_header(
            "Access-Control-Allow-Headers",
            "apikey,authorization,content-type,x-supabase-api-version,x-client-info",
        )
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.end_headers()
        if data:
            self.wfile.write(json.dumps(data).encode())

    def do_OPTIONS(self):
        self.reply(None, 204)

    def do_GET(self):
        if self.path.startswith("/auth/v1/authorize?"):
            params = parse_qs(urlsplit(self.path).query)
            assert params["code_challenge"] and params["provider"][0] in ("google", "github")
            cb = params["redirect_to"][0]
            assert cb.startswith(self.server.site + "/auth/callback")
            self.send_response(302)
            self.send_header("Location", cb + ("&" if "?" in cb else "?") + urlencode({"code": params["provider"][0] + "-code"}))
            self.end_headers()
            return
        if self.path == "/auth/v1/user":
            token = self.headers.get("Authorization", "").removeprefix("Bearer ")
            user = self.server.users.get(token)
            return self.reply(user, 200 if user else 401)
        self.reply({}, 404)

    def do_POST(self):
        if self.path.startswith("/auth/v1/logout"):
            return self.reply(None, 204)
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        provider = "email"
        if self.path.endswith("grant_type=pkce"):
            assert data["code_verifier"] and data["auth_code"] in ("github-code", "google-code", "email-code")
            provider = data["auth_code"].split("-")[0]
            if provider == "email":
                data = {"email": "pending@example.com", "data": {"name": "小禾"}}
            else:
                data = {"email": "oauth@example.com", "data": {"name": "云用户"}}
                if provider == "google":
                    data["data"]["picture"] = "https://lh3.googleusercontent.com/a/example=s64-c"
                else:
                    data["data"]["avatar_url"] = "https://avatars.githubusercontent.com/u/123?v=4"
        email = data["email"]
        if email == "pending@example.com" and not self.path.endswith("grant_type=pkce"):
            assert data["code_challenge"]
            if self.path.startswith("/auth/v1/resend"):
                assert data["type"] == "signup"
                return self.reply({"sent": True})
            assert self.path.startswith("/auth/v1/signup")
            assert set(data["data"]) == {"username"}
            return self.reply({"id": email, "email": email, "email_confirmed_at": None})
        user = {
            "id": email,
            "email": email,
            "email_confirmed_at": "2026-01-01",
            "user_metadata": data.get("data", {}),
            "app_metadata": {"provider": provider},
        }
        token = secrets.token_hex(32)
        self.server.users[token] = user
        self.reply(
            {
                "access_token": token,
                "refresh_token": secrets.token_hex(32),
                "expires_in": 3600,
                "token_type": "bearer",
                "user": user,
            }
        )


def start_worker(cleanup):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    server = ThreadingHTTPServer(("127.0.0.1", 0), Identity)
    server.site, server.users = f"http://127.0.0.1:{port}", {}
    threading.Thread(target=server.serve_forever, daemon=True).start()
    cleanup(server.server_close)
    cleanup(server.shutdown)
    tmp = tempfile.TemporaryDirectory()
    cleanup(tmp.cleanup)
    config = Path(tmp.name, "local.env")
    config.write_text(
        f"SUPABASE_URL=http://127.0.0.1:{server.server_port}\n"
        "SUPABASE_PUBLISHABLE_KEY=sb_publishable_fixture\n"
        "SUPABASE_PROVIDERS=email,github,google\n"
        f"CATALOG_PROFILE='{json.dumps(CATALOG, ensure_ascii=False)}'\n"
    )
    options = ["--local", "--persist-to", tmp.name]
    env = dict(os.environ, WRANGLER_SEND_METRICS="false")
    subprocess.run(
        [WRANGLER, "d1", "execute", "sourcescout", *options, "--file", "cloudflare/schema.sql"],
        cwd=ROOT,
        env=env,
        check=True,
        stdout=subprocess.DEVNULL,
    )
    logfile = Path(tmp.name, "worker.log")
    with logfile.open("w") as log:
        proc = subprocess.Popen(
            [
                WRANGLER,
                "dev",
                *options,
                "--host",
                "127.0.0.1",
                "--port",
                str(port),
                "--compatibility-date",
                "2026-07-28",
                "--env-file",
                str(config),
                "--show-interactive-dev-session=false",
            ],
            cwd=ROOT,
            env=env,
            stdout=log,
            stderr=log,
            start_new_session=True,
        )

    def stop():
        if proc.poll() is None:
            os.killpg(proc.pid, signal.SIGTERM)
            proc.wait(timeout=8)

    cleanup(stop)
    for _ in range(100):
        try:
            with urlopen(server.site + "/api/auth/session", timeout=1) as r:
                assert json.load(r)["config"]["url"] == f"http://127.0.0.1:{server.server_port}"
                return server.site
        except OSError:
            if proc.poll() is not None:
                break
            time.sleep(0.15)
    raise RuntimeError(logfile.read_text()[-1500:])


def submit(page):
    page.locator('#editor button[type="submit"]').click()


def fill_new_password(page, english=False):
    password = secrets.token_hex(16)
    page.get_by_label("Password" if english else "密码", exact=True).fill(password)
    page.get_by_label("Confirm password" if english else "确认密码", exact=True).fill(password)


def register(page, name):
    page.get_by_text("注册新账号").click()
    page.get_by_label("昵称").fill(name)
    page.get_by_label("邮箱").fill(secrets.token_hex(6) + "@example.com")
    fill_new_password(page)
    submit(page)
    expect(page.locator("#account")).to_have_text(name[0])


class WorkerBrowserCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.base = start_worker(cls.addClassCleanup)
        pw = sync_playwright().start()
        cls.addClassCleanup(pw.stop)
        cls.browser = pw.chromium.launch(channel=os.getenv("CHROME_CHANNEL", "chrome") or None)
        cls.addClassCleanup(cls.browser.close)

    def visit(self, route="", width=1280):
        page = self.browser.new_context(locale="zh-CN", viewport={"width": width, "height": 850}).new_page()
        page.set_default_timeout(7000)
        self.addCleanup(page.context.close)
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        self.addCleanup(self.assertEqual, errors, [])
        page.goto(self.base + "/" + route.lstrip("/"))
        return page


class LibraryTest(WorkerBrowserCase):
    def test_publish_clone_and_revoke(self):
        p = self.visit("#library")
        p.click("#account")
        register(p, "小橘子")
        p.get_by_role("button", name="添加资源").click()
        p.get_by_label("资源链接").fill("https://example.org/book?pwd=hidden&id=4")
        p.get_by_label("资源名称").fill("选读")
        p.get_by_label("类别", exact=True).select_option("book")
        p.get_by_label("标签", exact=True).fill("科幻，文学")
        p.get_by_label("笔记", exact=True).fill("我的笔记")
        submit(p)
        expect(p.locator(".resourceTitle")).to_have_text("选读")
        p.get_by_role("button", name="发布", exact=True).click()
        expect(p.locator(".preview")).not_to_contain_text("hidden")
        p.get_by_label("在公开专题中展示").check()
        submit(p)
        url = p.locator(".publicUrl").inner_text()
        p.keyboard.press("Escape")
        reader = self.visit(urlsplit(url).path, 375)
        expect(reader.locator("meta[property='og:title']")).to_have_attribute("content", "我的收藏")
        self.assertNotIn("hidden&id", reader.content())
        expect(reader.locator(".resourceTitle")).to_have_attribute("href", "https://example.org/book?id=4")
        expect(reader.locator("#workspace")).not_to_contain_text("我的笔记")
        reader.get_by_role("link", name="小橘子").click()
        expect(reader.locator(".topicLink")).to_have_count(1)
        home = self.base + "/u/" + reader.url.split("/")[-1]
        reader.goto(home)
        expect(reader.locator("#workspace h1")).to_contain_text("小橘子")
        reader.locator(".topicLink").click()
        reader.get_by_role("button", name="收藏整个专题").click()
        register(reader, "大西瓜")
        expect(reader.locator("#modalTitle")).to_have_text("复制到我的知识库")
        submit(reader)
        reader.wait_for_url("**/#library/*")
        expect(reader.locator(".reading .resource")).to_have_count(1)
        self.assertNotEqual(reader.url, p.url)
        reader.goto(self.base + "/#topic/transformer")
        reader.get_by_role("button", name="收藏整个专题").click()
        submit(reader)
        expect(reader.locator(".resource")).to_have_count(3)
        reader.locator(".librarySearch input").fill("编码器")
        expect(reader.locator(".resource")).to_have_count(1)
        reader.get_by_role("button", name="编辑资源", exact=True).click()
        reader.get_by_label("收录到", exact=True).select_option(label="我的收藏")
        submit(reader)
        expect(reader.locator(".librarySearch input")).to_have_value("编码器")
        expect(reader.locator(".noMatches")).to_be_visible()
        reader.get_by_role("button", name="清除筛选").click()
        expect(reader.locator(".resource")).to_have_count(2)
        reader.locator(".railItem", has_text="我的收藏").click()
        expect(reader.locator(".resource")).to_have_count(2)
        for w in [320, 375, 740, 900, 1440]:
            reader.set_viewport_size({"width": w, "height": 850})
            self.assertTrue(reader.evaluate("document.body.scrollWidth <= innerWidth"))
        p.reload()
        expect(p.locator(".resource")).to_have_count(1)
        p.get_by_role("button", name="管理发布").click()
        p.get_by_role("button", name="撤回发布").click()
        submit(p)
        expect(p.get_by_role("button", name="发布", exact=True)).to_be_visible()
        reader.goto(url)
        expect(reader.locator("#workspace")).to_contain_text("已撤回")
        reader.goto(home)
        expect(reader.locator("#workspace")).to_contain_text("暂无公开专题")
        p.click("#account")
        p.get_by_role("button", name="退出登录", exact=True).click()
        expect(p.locator("#workspace")).not_to_contain_text("我的笔记")
        p.reload()
        expect(p.locator(".shelfEmpty")).to_be_visible()

    def test_search_save_duplicate_and_edit(self):
        p = self.visit()
        self.assertFalse(
            p.evaluate(
                "performance.getEntriesByType('resource').some(r=>r.name.includes('generated/auth.js'))"
            )
        )
        item = {
            "url": "https://example.org/t",
            "title": "新书",
            "type": "catalog",
            "state": "metadata",
            "sources": ["openlibrary"],
        }
        final = {"items": [item], "sources": [], "ms": 40, "pending": 0}
        p.route(
            "**/search/stream",
            lambda route: route.fulfill(body="event: done\ndata: " + json.dumps(final) + "\n\n"),
        )
        p.click("#kinds [data-id=book]")
        p.fill("#q", "新书")
        p.click(".submit")
        p.click(".bookmark")
        register(p, "读书人")
        expect(p.get_by_label("资源名称")).to_have_value("新书")
        p.get_by_label("笔记", exact=True).fill("第一章")
        submit(p)
        expect(p.locator(".bookmark")).to_have_attribute("aria-pressed", "true")
        p.click(".bookmark")
        expect(p.locator("#modalTitle")).to_have_text("已收藏")
        submit(p)
        expect(p.get_by_label("笔记", exact=True)).to_have_value("第一章")
        p.get_by_label("笔记", exact=True).fill("第二章")
        submit(p)
        p.click("a[href='#library']")
        expect(p.locator(".resource")).to_have_count(1)
        expect(p.locator(".note")).to_have_text("第二章")
        p.click("a[href='#search']")
        expect(p.locator("#q")).to_have_value("新书")

    def test_bilingual_private_batch_save_and_duplicate_skip(self):
        p = self.visit("?lang=en", 320)
        posts = []
        p.on("request", lambda r: posts.append(r.url) if r.method == "POST" else None)

        def paste(text):
            p.fill("#q", text)
            p.click("#form .submit")
            expect(p.locator("#progress")).to_have_text("Local link")
            if p.locator("#selection").is_hidden():
                p.click("#selectMode")
            p.locator(".choose").check()

        first = "https://drive.google.com/file/d/GoogleDrive123456/view"
        second = "https://www.dropbox.com/scl/fi/Dropbox123/manual.pdf?rlkey=local"
        third = "https://youtu.be/abcdefghijk"
        paste(first)
        paste(second)
        self.assertFalse(posts)
        expect(p.locator("#review")).to_have_attribute("aria-label", "Selected · 2")
        p.click("#saveBatch")
        p.get_by_text("Create an Account").click()
        p.get_by_label("Display name").fill("A Reader")
        p.get_by_label("Email", exact=True).fill(secrets.token_hex(6) + "@example.com")
        fill_new_password(p, english=True)
        submit(p)
        expect(p.locator("#modalTitle")).to_have_text("Save Selection")
        expect(p.locator(".batchPreview > div")).to_have_count(2)
        expect(p.locator("#editor input[type=checkbox]")).to_be_checked()
        p.get_by_label("New collection title").fill("Sources")
        p.get_by_label("Tags for all items").fill("sample, draft")
        submit(p)
        expect(p.locator("#selection")).to_be_hidden()
        expect(p.locator("#toast")).to_contain_text("Saved 2 resources")
        self.assertEqual(1, sum(url.endswith("/api/library/save") for url in posts))
        paste(second)
        paste(third)
        p.click("#saveBatch")
        expect(p.locator("#editor")).to_contain_text("skipping 1 duplicate")
        expect(p.locator(".batchPreview > div")).to_have_count(1)
        self.assertTrue(p.evaluate("document.querySelector('#editor').scrollWidth <= innerWidth"))
        submit(p)
        expect(p.locator("#toast")).to_contain_text("Saved 1 resource")
        p.click("a[href='#library']")
        expect(p.locator(".resource")).to_have_count(3)
        expect(p.locator(".resource", has_text="sample")).to_have_count(2)
        p.click("#language")
        expect(p.locator(".resource")).to_have_count(3)
        expect(p.locator("#workspace")).to_contain_text("Sources")
        p.click("a[href='#search']")
        p.fill("#q", "https://mega.nz/file/abcdefghi#share")
        p.click("#form .submit")
        p.click("#rows .bookmark")
        expect(p.locator("#editor input[type=checkbox]")).to_be_checked()
        self.assertFalse(any("/search" in url for url in posts))

    def test_batch_export_private_and_dark_mode(self):
        page = self.visit("#library", 320)
        page.emulate_media(color_scheme="dark")
        page.click("#account")
        register(page, "小雪人")
        page.get_by_role("button", name="添加资源").click()
        page.get_by_role("button", name="批量添加").click()
        batch = page.get_by_label("链接清单", exact=True)
        batch.fill("a\nhttps://example.com/1")
        submit(page)
        expect(page.locator(".alert")).to_contain_text("第 1 行")
        batch.fill("页面一 https://example.com/1\n- [页面二](https://example.com/2)\nhttps://example.com/1")
        expect(page.locator(".hint")).to_contain_text("跳过 1 个重复链接")
        page.get_by_label("仅自己可见", exact=False).check()
        submit(page)
        expect(page.locator(".resource")).to_have_count(2)
        page.get_by_role("button", name="发布", exact=True).click()
        expect(page.locator("#editor")).to_contain_text("至少一条")
        page.keyboard.press("Escape")
        page.get_by_role("button", name="编辑专题", exact=True).click()
        with page.expect_download() as downloaded:
            page.get_by_role("button", name="导出 Markdown").click()
        text = downloaded.value.path().read_text()
        self.assertIn("[页面二](<https://example.com/2>)", text)
        self.assertEqual(text.count("仅自己可见"), 2)
        self.assertTrue(page.evaluate("document.body.scrollWidth <= innerWidth"))

    def test_direct_account_routes_and_lightweight_form(self):
        p = self.visit("?lang=en#register", 390)
        expect(p.locator("#modalTitle")).to_have_text("Create Account")
        expect(p.locator(".credential:visible")).to_have_count(4)
        scripts = p.evaluate("""performance.getEntriesByType("resource")
            .map(r => new URL(r.name).pathname).filter(path => path.endsWith(".js"))""")
        self.assertCountEqual(scripts, ["/ui/app.js", "/ui/account.js", "/en.js"])
        p.click(".authLinks button")
        p.wait_for_url("**/?lang=en#login")
        expect(p.locator(".credential:visible")).to_have_count(2)
        p.keyboard.press("Escape")
        p.wait_for_url("**/?lang=en")
        expect(p.locator("#q")).to_be_visible()
        p.goto(self.base + "/?lang=zh#login")
        expect(p.locator("#modalTitle")).to_have_text("欢迎回来")
        p.get_by_text("注册新账号").click()
        p.wait_for_url("**/?lang=zh#register")
        expect(p.locator(".credential:visible")).to_have_count(4)

    def test_minimal_account_form_and_recovery(self):
        p = self.visit(width=320)
        p.click("#account")
        dialog = p.locator("#editor")
        expect(dialog.locator(".credential:visible")).to_have_count(2)
        self.assertEqual(["邮箱", "密码"], dialog.locator(".credential:visible input").evaluate_all(
            "items => items.map(e => e.placeholder)"))
        expect(dialog.locator(".providers button")).to_have_count(2)
        p.get_by_label("邮箱", exact=True).fill("reader@example.com")
        p.get_by_text("忘记密码", exact=True).click()
        expect(dialog.locator(".credential:visible")).to_have_count(1)
        expect(p.get_by_label("邮箱", exact=True)).to_have_value("reader@example.com")
        p.get_by_text("返回登录", exact=True).click()
        expect(p.get_by_label("邮箱", exact=True)).to_have_value("reader@example.com")
        p.get_by_text("注册新账号").click()
        expect(dialog.locator(".credential:visible")).to_have_count(4)
        p.get_by_label("昵称", exact=True).fill("小禾")
        entry = p.get_by_label("密码", exact=True)
        confirm = p.get_by_label("确认密码", exact=True)
        entry.fill("abcdefghijk")
        confirm.fill("abcdefghijl")
        p.get_by_role("button", name="显示密码", exact=True).click()
        expect(entry).to_have_attribute("type", "text")
        expect(confirm).to_have_attribute("type", "password")
        posts = []
        p.on("request", lambda r: posts.append(r.url) if r.method == "POST" else None)
        submit(p)
        expect(dialog.locator(".alert")).to_contain_text("两次输入的密码不一致")
        expect(confirm).to_be_focused()
        self.assertEqual([], posts)
        p.set_viewport_size({"width": 320, "height": 360})
        p.get_by_text("已有账号，去登录").click()
        expect(entry).to_have_attribute("type", "password")
        expect(confirm).to_be_hidden()
        expect(confirm).to_have_value("")
        expect(dialog.locator(".alert")).to_be_hidden()
        expect(dialog.locator(".sheetHead")).to_be_in_viewport()

    def test_email_confirmation_required_and_resend(self):
        p = self.visit("#library")
        p.click("#account")
        p.get_by_text("注册新账号").click()
        p.get_by_label("昵称").fill("小禾")
        p.get_by_label("邮箱").fill("pending@example.com")
        fill_new_password(p)
        submit(p)
        expect(p.locator("#editor")).to_contain_text("验证链接")
        expect(p.get_by_label("密码", exact=True)).to_have_value("")
        p.get_by_role("button", name="重新发送验证邮件").click()
        expect(p.locator("#editor")).to_contain_text("已重新发送")
        expect(p.locator("#account")).to_have_text("登录")
        p.get_by_label("邮箱").fill("other@example.com")
        expect(p.locator("#editor")).not_to_contain_text("已重新发送")

    def test_provider_redirects(self):
        for name in ["GitHub", "Google"]:
            with self.subTest(provider=name):
                page = self.visit("#topic/transformer")
                if name == "GitHub":
                    page.get_by_role("button", name="收藏整个专题").click()
                else:
                    page.locator(".bookmark").first.click()
                provider = page.get_by_role("button", name=name + " 登录", exact=True)
                if name == "Google":
                    icon = provider.locator("img")
                    expect(icon).to_have_attribute("alt", "")
                    expect(icon).to_have_attribute("src", "/google-g.png")
                    icon.evaluate("image => image.decode()")
                avatar = ("https://lh3.googleusercontent.com/a/example=s192-c" if name == "Google"
                          else "https://avatars.githubusercontent.com/u/123?s=192&v=4")
                page.route(avatar, lambda route: route.fulfill(path=ROOT / "web/google-g.png"))
                provider.click()
                expect(page.locator("#account")).to_have_text("云")
                expect(page.locator("#account img")).to_have_attribute("src", avatar)
                page.locator("#account img").evaluate("image => image.decode()")
                if name == "GitHub":
                    expect(page.get_by_label("专题名称")).to_have_value("读懂 Transformer")
                else:
                    expect(page.get_by_label("资源名称")).to_have_value("动手学深度学习")
                    expect(page.get_by_label("标签", exact=True)).to_have_value("深度学习")
                self.assertNotIn("code=", page.url)
                self.assertFalse(
                    page.evaluate("Object.keys(localStorage).some(k=>k.startsWith('sourcescout.auth'))")
                )

    def test_avatar_upload_crop_persist_replace_remove(self):
        p = self.visit("?lang=zh#register", 320)
        file = p.get_by_label("头像图片")
        file.set_input_files({"name": "invalid.png", "mimeType": "image/png", "buffer": b"not-a-png"})
        expect(p.locator(".cropNotice")).to_contain_text("无法读取")
        file.set_input_files(ROOT / "web/google-g.png")
        expect(p.locator(".portrait canvas")).to_be_visible()
        p.get_by_label("缩放头像").fill("1.5")
        p.locator(".portrait canvas").press("ArrowRight")
        p.get_by_label("昵称").fill("读书人")
        p.get_by_label("邮箱").fill(secrets.token_hex(6) + "@example.com")
        fill_new_password(p)
        self.assertTrue(p.evaluate("document.body.scrollWidth <= innerWidth"))
        submit(p)
        img = p.locator("#account img")
        expect(img).to_be_visible()
        first = img.get_attribute("src")
        self.assertTrue(first.startswith("data:image/jpeg;base64,"))
        self.assertLessEqual(len(first), 46000)
        self.assertEqual(img.evaluate("async i => {await i.decode(); return i.naturalWidth}"), 192)
        p.wait_for_url("**/?lang=zh#library")
        expect(p.locator(".libraryLayout")).to_be_visible()
        p.goto(self.base + "/?lang=zh#register")
        p.wait_for_url("**/?lang=zh#library")
        expect(p.locator(".libraryLayout")).to_be_visible()
        expect(p.locator("#editor")).to_be_hidden()
        p.reload()
        expect(img).to_have_attribute("src", first)
        p.click("#account")
        file.set_input_files(ROOT / "web/google-g.png")
        expect(p.locator(".portrait canvas")).to_be_visible()
        submit(p)
        expect(img).not_to_have_attribute("src", first)
        p.click("#account")
        p.get_by_text("移除头像").click()
        submit(p)
        expect(img).to_have_count(0)
        p.reload()
        expect(p.locator("#account")).to_have_text("读")
        expect(img).to_have_count(0)

    def test_avatar_pending_confirmation_new_tab(self):
        p = self.visit()
        p.click("#account")
        p.get_by_text("注册新账号").click()
        p.get_by_label("昵称").fill("小禾")
        p.get_by_label("头像图片").set_input_files(ROOT / "web/google-g.png")
        expect(p.locator(".portrait canvas")).to_be_visible()
        p.get_by_label("邮箱").fill("pending@example.com")
        fill_new_password(p)
        submit(p)
        expect(p.locator("#editor")).to_contain_text("验证链接")
        expect(p.locator("#account img")).to_have_count(0)
        self.assertTrue(p.evaluate("!!localStorage.getItem('sourcescout.pending-avatar')"))
        second = p.context.new_page()
        second.goto(self.base + "/auth/callback?code=email-code")
        expect(second.locator("#account")).to_have_text("小")
        expect(second.locator("#account img")).to_be_visible()
        self.assertFalse(second.evaluate("!!localStorage.getItem('sourcescout.pending-avatar')"))
        second.reload()
        expect(second.locator("#account img")).to_be_visible()

    def test_parallel_edits_preserve_unsubmitted_notes(self):
        p = self.visit("#topic/transformer")
        p.get_by_role("button", name="收藏整个专题").click()
        register(p, "读者甲")
        expect(p.locator("#modalTitle")).to_have_text("复制到我的知识库")
        submit(p)
        expect(p.locator(".resource")).to_have_count(3)
        second = p.context.new_page()
        second.set_default_timeout(6000)
        second.goto(p.url)
        expect(second.locator(".resource")).to_have_count(3)

        def edit(page, text):
            page.get_by_role("button", name="编辑资源", exact=True).first.click()
            page.get_by_label("笔记", exact=True).fill(text)

        edit(p, "未提交的笔记")
        edit(second, "第二个标签页的修改")
        submit(second)
        expect(second.locator(".note").first).to_have_text("第二个标签页的修改")
        submit(p)
        expect(p.locator(".alert")).to_contain_text("已在其他页面更改")
        expect(p.get_by_label("笔记", exact=True)).to_have_value("未提交的笔记")
        p.keyboard.press("Escape")
        expect(p.locator(".note").first).to_have_text("第二个标签页的修改")

        edit(p, "可同时保存")
        second.goto(self.base + "/#topic/recording")
        second.get_by_role("button", name="收藏整个专题").click()
        submit(second)
        expect(second.locator(".railItem")).to_have_count(3)
        submit(p)
        expect(p.locator(".note").first).to_have_text("可同时保存")
        expect(p.locator(".railItem")).to_have_count(3)
        second.click("#account")
        second.get_by_role("button", name="退出登录", exact=True).click()
        expect(p.locator(".shelfEmpty")).to_be_visible()
        expect(p.locator("#workspace")).not_to_contain_text("可同时保存")


class RestrictedTest(WorkerBrowserCase):
    def test_popular_picks_are_opt_in_localized_and_scoped_to_the_selected_category(self):
        p = self.visit("#" + ENTRY, 320)
        gate = p.locator(".restricted .btn.primary")
        picks = p.locator(".restrictedPicks button")
        field = p.locator(".restricted .bar input")
        gate.click()
        register(p, "小溪")
        expect(gate).to_have_text(CATALOG["accept"][0])
        expect(picks).to_have_count(0)
        expect(p.locator("body")).not_to_contain_text(CATALOG["picks"]["video"][0][0])
        seen = []

        def respond(route):
            data = route.request.post_data_json
            seen.append((data["kind"], data["q"]))
            route.fulfill(json={
                "items": [{"title": data["q"], "links": [{"url": "https://example.org/", "source": "Example"}]}],
                "unavailable": [], "failed": False, "indexed": True,
            })

        p.route("**/api/restricted/search", respond)
        gate.click()
        expect(field).to_have_attribute("placeholder", "人名、片名或编号")
        for i, (kind, rows) in enumerate(CATALOG["picks"].items()):
            p.locator(f".restrictedKinds [data-kind={kind}]").click()
            expect(picks).to_have_text([row[0] for row in rows])
            self.assertEqual(len(seen), i)
            picks.first.click()
            expect(field).to_have_value(rows[0][0])
            expect(p.locator(".restrictedList h2")).to_have_text(rows[0][0])
            expect(p.locator(".restrictedStatus")).to_contain_text("目录收录")
            expect(picks.first).to_have_attribute("aria-current", "true")
            self.assertEqual(seen[-1], (kind, rows[0][0]))
            self.assertTrue(p.evaluate("document.body.scrollWidth <= innerWidth"))
        p.locator(".restrictedKinds [data-kind=video]").click()
        p.click("#language")
        expect(picks).to_have_text([row[1] for row in CATALOG["picks"]["video"]])
        self.assertEqual(len(seen), len(CATALOG["picks"]))
        field.fill("https://invalid.example/link")
        field.press("Enter")
        picks.first.press("Enter")
        term = CATALOG["picks"]["video"][0][1]
        expect(p.locator(".restrictedList h2")).to_have_text(term)
        self.assertEqual(seen[-1], ("video", term))
        field.fill("new query")
        expect(p.locator(".restrictedPicks [aria-current]")).to_have_count(0)
        self.assertTrue(p.evaluate("document.body.scrollWidth <= innerWidth"))
        blocked = []
        p.route("**/api/restricted/search", lambda route: blocked.append(route), times=1)
        with p.expect_request("**/api/restricted/search"):
            picks.first.click()
        expect(p.locator(".restrictedStatus")).to_have_text("Searching…")
        picks.nth(1).click()
        chosen = CATALOG["picks"]["video"][1][1]
        expect(p.locator(".restrictedList h2")).to_have_text(chosen)
        blocked[0].fulfill(json={"items": [{"title": "Stale", "links": []}], "unavailable": []})
        expect(field).to_have_value(chosen)
        expect(p.locator(".restrictedList h2")).to_have_text(chosen)
        p.get_by_role("button", name="Exit", exact=True).click()
        expect(picks).to_have_count(0)
        self.assertNotIn(term, p.evaluate("JSON.stringify([localStorage, sessionStorage, history.state])"))

    def test_specialized_categories_links_copy_and_drive_filter(self):
        p = self.visit("#demo+", width=320)
        p.locator(".restricted .btn.primary").click()
        register(p, "小秋")
        p.get_by_role("button", name=CATALOG["accept"][0]).click()
        field = p.locator(".restricted .bar input")
        expect(field).to_be_visible()
        submissions = []
        digest = "01ab" * 10
        p.evaluate("""() => {
            window.copied = [];
            Object.defineProperty(navigator, 'clipboard', {value: {writeText: async s => {
                if (window.copied.length) throw Error("Permission denied");
                window.copied.push(s);
            }}});
        }""")

        def search(route):
            data = route.request.post_data_json
            submissions.append((data["kind"], data["q"]))
            item = {"title": "Test album", "author": "Creator", "links": [
                {"source": "Catalog", "url": "https://example.org/work"}
            ]}
            sites = []
            if data["kind"] == "drive":
                item["links"] = [
                    {"source": "A", "url": "https://pan.quark.cn/s/album", "drive": "quark"},
                    {"source": "B", "url": "https://pan.baidu.com/s/album", "drive": "baidu"},
                ]
            elif data["kind"] == "magnet":
                item.update({"infoHash": digest, "size": "1.2 GiB"})
            else:
                sites.append({"source": "Other", "url": "https://example.org/search?q=Test"})
            route.fulfill(json={"items": [item], "sites": sites, "unavailable": [], "failed": False})

        p.route("**/api/restricted/search", search)
        results = p.locator(".restrictedList")
        options = p.locator(".restrictedKinds")
        for i, kind in enumerate(["image", "photo", "doujin", "magnet", "drive"]):
            options.locator(f'[data-kind="{kind}"]').click()
            expect(results.locator("article")).to_have_count(0)
            expect(p.locator(".restrictedSites a")).to_have_count(0)
            self.assertEqual(len(submissions), i)
            if kind not in ("magnet", "drive"):
                field.fill("Test")
            expect(field).to_have_value("Test")
            field.press("Enter")
            expect(results.locator("h2")).to_have_text("Test album")
            self.assertEqual(submissions[-1], (kind, "Test"))
            expect(p.locator(".restricted img, .restricted video, .restricted iframe, .restricted audio")).to_have_count(0)
            self.assertTrue(p.evaluate("document.documentElement.scrollWidth <= innerWidth"))
            if kind == "magnet":
                expect(results).to_contain_text("1.2 GiB")
                expect(results.locator('a[href^="magnet:"]')).to_have_count(0)
                self.assertEqual(p.evaluate("window.copied"), [])
                results.get_by_role("button", name="复制磁力链接").click()
                expect(results).to_contain_text("链接已复制")
                value = "magnet:?xt=urn:btih:" + digest
                self.assertEqual(p.evaluate("window.copied"), [value])
                results.get_by_role("button", name="链接已复制").click()
                expect(results.locator("input[readonly]")).to_have_value(value)
            elif kind == "drive":
                expect(results.locator("a")).to_have_count(2)
                p.get_by_label("筛选网盘").select_option("quark")
                expect(results.locator("a")).to_have_text("夸克网盘")
                p.click("#language")
                expect(p.get_by_label("Filter by drive")).to_have_value("quark")
                expect(results.locator("a")).to_have_text("Quark")
                p.get_by_label("Filter by drive").select_option("")
                expect(results.locator("a")).to_have_count(2)
                self.assertTrue(p.evaluate("document.documentElement.scrollWidth <= innerWidth"))
            else:
                expect(p.locator(".restrictedStatus")).to_have_text("1 条")
                expect(p.locator(".restrictedSites a")).to_have_attribute("rel", "noopener noreferrer nofollow")
                expect(results.locator("small")).to_have_text("Creator")
        self.assertEqual(len(submissions), 5)
        self.assertFalse(p.evaluate("""performance.getEntriesByType('resource').some(r =>
            ['example.org', 'pan.baidu.com', 'pan.quark.cn'].includes(new URL(r.name).hostname))"""))
        storage = p.evaluate("JSON.stringify([localStorage, sessionStorage, history.state])")
        for text in [digest, "Test album", "pan.quark.cn"]:
            self.assertNotIn(text, storage)
        p.get_by_role("button", name="Exit", exact=True).click()
        expect(p.locator(".restricted")).to_have_count(0)

    def test_login_after_leaving_and_partial_source_failures(self):
        p = self.visit("#demo+", 360)
        p.get_by_role("button", name="返回搜索", exact=True).click()
        expect(p.locator("#q")).to_be_visible()
        p.click("#account")
        register(p, "小林")
        expect(p.locator("#editor")).to_be_hidden()
        expect(p.locator(".restricted")).to_have_count(0)
        expect(p.locator("body")).not_to_contain_text(CATALOG["title"][0])
        for route in ["#demo", "#demo+/game", "#search"]:
            p.goto(self.base + "/" + route)
            expect(p.locator("#q")).to_be_visible()
            expect(p.locator(".restricted")).to_have_count(0)

        p.goto(self.base + "/#demo+")
        p.get_by_role("button", name=CATALOG["accept"][0]).click()
        p.locator(".restrictedKinds [data-kind=game]").click()
        field = p.locator(".restricted input")

        def search(route):
            items = [] if route.request.post_data_json["q"] == "offline" else [
                {"title": "Demo Game", "links": [
                    {"source": "PEGI", "rating": "PEGI 12", "url": "https://pegi.info/search-pegi"}
                ]}
            ]
            route.fulfill(json={
                "items": items, "failed": not items,
                "unavailable": [{"source": "Catalog", "url": "https://example.org/catalog", "error": "超时"}],
            })

        p.route("**/api/restricted/search", search)
        field.fill("game")
        field.press("Enter")
        expect(p.locator(".restrictedList a")).to_have_text("PEGI 12")
        expect(p.locator(".restrictedStatus a")).to_have_attribute("href", "https://example.org/catalog")
        expect(p.locator(".restrictedStatus a")).to_have_attribute("rel", "noopener noreferrer nofollow")
        field.fill("offline")
        field.press("Enter")
        expect(p.locator(".restrictedStatus")).to_contain_text("所有来源查询失败")
        expect(p.locator(".restrictedList article")).to_have_count(0)
        expect(p.locator(".restrictedStatus a")).to_be_visible()
        self.assertTrue(p.evaluate("document.body.scrollWidth <= innerWidth"))

    def test_directory_preview_updates_and_stale_stream_cannot_replace_a_new_category(self):
        p = self.visit("#demo+", width=360)
        p.locator(".restricted .btn.primary").click()
        register(p, "小蓝")
        p.get_by_role("button", name=CATALOG["accept"][0]).click()
        p.locator(".restrictedKinds [data-kind=image]").click()
        field = p.locator(".restricted .bar input")
        rows = p.locator(".restrictedList h2")
        p.evaluate("""() => {
            const original = window.fetch;
            window.fetch = (url, options) => {
                if (url !== '/api/restricted/search') return original(url, options);
                if (options.headers.Accept !== 'application/x-ndjson') throw Error('Missing stream support');
                const site = {source:'Collection', url:'https://example.org/search'};
                const data = title => ({
                    items:[{title, links:[site]}], sites:[site],
                    unavailable:[{...site, error:'HTTP 403'}], failed:false
                });
                const encode = obj => new TextEncoder().encode(JSON.stringify(obj) + '\\n');
                const body = new ReadableStream({start(controller) {
                    const initial = encode({partial:{...data('入选作品'), indexed:true}});
                    const split = initial.indexOf(0xe5) + 1;
                    controller.enqueue(initial.slice(0, split));
                    controller.enqueue(initial.slice(split));
                    window.finishSearch = () => {
                        controller.enqueue(encode({result:data('新作品')}));
                        controller.close();
                    };
                }});
                return Promise.resolve(new Response(body, {headers:{'Content-Type':'application/x-ndjson'}}));
            };
        }""")
        field.fill("海")
        field.press("Enter")
        expect(rows).to_have_text("入选作品")
        expect(p.locator(".restrictedStatus")).to_contain_text("搜索中")
        p.evaluate("finishSearch()")
        expect(rows).to_have_text("新作品")
        expect(p.locator(".restrictedSites a")).to_have_count(1)
        expect(p.locator(".restrictedStatus a")).to_have_count(0)
        field.fill("蓝海")
        field.press("Enter")
        expect(rows).to_have_text("入选作品")
        p.locator(".restrictedKinds [data-kind=photo]").click()
        p.evaluate("finishSearch()")
        expect(rows).to_have_count(0)
        expect(p.locator(".restrictedStatus")).to_be_empty()

    def test_catalog_paging_source_filter_and_explicit_broader_search(self):
        p = self.visit("#demo+", 320)
        p.locator(".restricted .btn.primary").click()
        register(p, "长风")
        p.get_by_role("button", name=CATALOG["accept"][0]).click()
        field = p.locator(".restricted .bar input")
        titles = p.locator(".restrictedList h2")
        requests = []

        def search(route):
            body = route.request.post_data_json
            term, offset = body["q"], body.get("offset", 0)
            requests.append((term, offset))
            item = {"title": "Ocean", "links": [{"source": "Catalog", "url": "https://example.org/blue"}]}
            data = {"items": [], "unavailable": [], "failed": False}
            if term == "Catalog":
                data.update(items=[dict(item, title="Sea") if offset else item], indexed=True)
                if not offset:
                    data["next"] = 30
            elif term == "Catalog Ocean":
                data.update(scope="Catalog", indexed=True)
            else:
                other = {"title": "Ocean currents", "links": [{"source": "Other", "url": "https://example.org/o"}]}
                data.update(items=[item, other])
            route.fulfill(json=data)

        p.route("**/api/restricted/search", search)
        field.fill("Catalog")
        field.press("Enter")
        p.get_by_role("button", name="加载更多", exact=True).click()
        expect(titles).to_have_text(["Ocean", "Sea"])
        expect(p.get_by_role("button", name="加载更多", exact=True)).to_have_count(0)
        field.fill("Catalog Ocean")
        field.press("Enter")
        expect(p.locator(".restrictedStatus")).to_contain_text("当前目录暂无匹配")
        self.assertEqual(requests, [("Catalog", 0), ("Catalog", 30), ("Catalog Ocean", 0)])
        p.get_by_role("button", name="搜索全部来源").click()
        expect(field).to_have_value("Ocean")
        expect(titles).to_have_text(["Ocean", "Ocean currents"])
        p.get_by_label("筛选来源", exact=True).select_option("Other")
        expect(titles).to_have_text("Ocean currents")
        p.click("#language")
        expect(p.get_by_label("Filter by source")).to_have_value("Other")
        self.assertTrue(p.evaluate("document.body.scrollWidth<=innerWidth"))
        p.locator(".restrictedKinds [data-kind=image]").click()
        expect(titles).to_have_count(0)
        expect(p.locator(".restrictedStatus select")).to_have_count(0)
        self.assertEqual(len(requests), 4)

    def test_provider_return_does_not_auto_confirm_and_exit_cancels_search(self):
        p = self.visit("#demo+", 375)
        p.emulate_media(color_scheme="dark")
        gate = p.locator(".restricted .btn.primary")
        field = p.locator(".restricted input")
        p.route("https://avatars.githubusercontent.com/**", lambda r: r.fulfill(path=ROOT / "web/google-g.png"))
        gate.click()
        p.get_by_role("button", name="GitHub 登录").click()
        expect(p.locator("#account")).to_have_text("云")
        p.wait_for_url("**/#demo+")
        expect(gate).to_have_text(CATALOG["accept"][0])
        expect(field).to_have_count(0)
        p.clock.install()
        gate.click()
        field.fill("expires")
        p.clock.fast_forward(1801000)
        expect(field).to_have_count(0)
        expect(gate).to_be_visible()
        gate.click()
        expect(field).to_have_value("")
        blocked = []
        p.route("**/api/restricted/search", lambda r: blocked.append(r))
        field.fill("pending")
        with p.expect_request("**/api/restricted/search"):
            field.press("Enter")
        expect(p.locator(".restrictedStatus")).to_have_text("搜索中…")
        field.fill("replacement")
        expect(p.locator(".restricted .submit")).to_have_text("搜索")
        blocked[0].fulfill(json={
            "items": [{"title": "Stale result", "links": []}], "unavailable": [], "failed": False,
        })
        expect(field).to_have_value("replacement")
        expect(p.locator(".restrictedList article")).to_have_count(0)
        with p.expect_request("**/api/restricted/search"):
            field.press("Enter")
        expect(p.locator(".restrictedStatus")).to_have_text("搜索中…")
        p.get_by_role("button", name="退出", exact=True).click()
        expect(p.locator("#q")).to_be_visible()
        self.assertEqual(len(blocked), 2)
        blocked[1].fulfill(json={
            "items": [{"title": "Late result", "links": []}], "unavailable": [], "failed": False,
        })
        expect(p.locator("body")).not_to_contain_text("Late result")
        p.goto(self.base + "/#demo+")
        expect(gate).to_be_visible()
        expect(field).to_have_count(0)

    def test_restricted_page_is_opt_in_only_and_scoped_to_one_visit(self):
        p = self.visit(width=320)
        requests = []
        p.on("request", lambda req: requests.append(req) if req.method == "POST" else None)
        p.click("#account")
        register(p, "小禾")
        expect(p.locator("#editor")).to_be_hidden()
        expect(p.locator("#kinds button")).to_have_count(6)
        expect(p.locator("body")).not_to_contain_text(CATALOG["title"][0])
        self.assertFalse(p.evaluate("""performance.getEntriesByType("resource")
            .some(r => r.name.includes("restricted.js"))"""))
        self.assertFalse(any("/restricted/" in req.url for req in requests))

        p.fill("#q", "普通搜索")
        p.goto(self.base + "/#demo+")
        enter = p.locator(".restricted .btn.primary")
        expect(enter).to_have_text(CATALOG["accept"][0])
        expect(p.locator(".restricted input")).to_have_count(0)
        self.assertEqual(
            [urlsplit(req.url).path for req in requests if "/restricted/" in req.url],
            ["/api/restricted/open"],
        )
        enter.click()
        field = p.locator(".restricted input")
        expect(field).to_have_value("")
        expect(p.locator(".restrictedKinds button")).to_have_count(9)
        expect(p.locator("#finder")).to_be_hidden()
        self.assertTrue(requests[-1].url.endswith("/api/restricted/confirm"))
        self.assertEqual(requests[-1].post_data_json, {"entry": ENTRY, "confirmed": True})
        requests.clear()
        p.route("**/api/restricted/search", lambda r: r.fulfill(json={
            "items": [{"title": "Private result", "code": "DEMO-001", "year": "2020",
                       "links": [{"url": "https://example.org/work", "source": "Catalog"}]}],
            "unavailable": [], "failed": False,
        }))
        field.fill("https://example.org/share?pwd=hidden")
        field.press("Enter")
        self.assertFalse(requests)
        field.fill("Private query")
        field.press("Enter")
        expect(p.locator(".restrictedList h2")).to_have_text("Private result")
        expect(p.locator(".restrictedList a")).to_have_attribute("rel", "noopener noreferrer nofollow")
        expect(p.locator(".restrictedList img, .restrictedList .bookmark")).to_have_count(0)
        self.assertEqual([urlsplit(r.url).path for r in requests], ["/api/restricted/search"])
        body = requests[0].post_data_json
        self.assertEqual(body["kind"], "video")
        self.assertEqual(body["q"], "Private query")
        self.assertTrue(requests[0].headers["x-account"])
        self.assertNotIn("Private", p.url)
        self.assertNotIn("Private", p.title())
        storage = p.evaluate("JSON.stringify([localStorage, sessionStorage, history.state])")
        for private in ["Private", "DEMO-001", body["grant"]["signature"]]:
            self.assertNotIn(private, storage)
        p.click("#language")
        expect(p.locator(".restrictedList h2")).to_have_text("Private result")
        expect(p.locator(".restrictedStatus")).to_have_text("1 result")
        self.assertTrue(p.evaluate("document.body.scrollWidth <= innerWidth"))
        field.fill("different query")
        expect(p.locator(".restrictedList article")).to_have_count(0)
        self.assertEqual(len(requests), 1)
        p.locator(".restrictedKinds [data-kind=game]").click()
        expect(field).to_have_value("")
        expect(p.locator(".restrictedList article")).to_have_count(0)
        field.fill("unsent text")
        p.click("a[href='#library']")
        expect(p.locator(".restricted")).to_have_count(0)
        p.go_back()
        expect(enter).to_be_visible()
        expect(field).to_have_count(0)
        expect(p.locator("#q")).to_have_value("普通搜索")
        enter.click()
        expect(field).to_have_value("")
        p.reload()
        expect(enter).to_be_visible()
        p.get_by_role("button", name="Back to Search").click()
        expect(p.locator("#q")).to_have_value("")
        expect(p.locator("body")).not_to_contain_text("Private result")
        expect(p.locator(".restricted")).to_have_count(0)

    def test_hidden_page_guest_login_expiry_and_logout(self):
        p = self.visit("#demo+")
        gate = p.locator(".restricted .btn.primary")
        field = p.locator(".restricted input")
        expect(gate).to_have_text("登录或注册")
        expect(field).to_have_count(0)
        gate.click()
        register(p, "星河")
        expect(gate).to_have_text(CATALOG["accept"][0])
        expect(field).to_have_count(0)
        gate.click()
        p.route("**/api/restricted/search", lambda r: r.fulfill(status=403, json={"error": "Expired"}))
        field.fill("sample")
        field.press("Enter")
        expect(gate).to_have_text(CATALOG["accept"][0])
        expect(field).to_have_count(0)
        gate.click()
        expect(field).to_have_value("")
        field.fill("unsent")
        p.click("#account")
        p.get_by_role("button", name="退出登录", exact=True).click()
        expect(gate).to_have_text("登录或注册")
        expect(field).to_have_count(0)
        expect(p.locator("#finder")).to_be_hidden()


if __name__ == "__main__":
    unittest.main()
