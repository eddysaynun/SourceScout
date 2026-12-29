"""Offline public listing fixtures for the five additional drives."""
import asyncio
import os
import unittest

from playwright.async_api import async_playwright

import drives


class DriveTest(unittest.TestCase):
    def test_failure_signals(self):
        for text, expected in [
            ("无法加载分享\n分享已取消", "expired"),
            ("分享的文件已经被取消了", "expired"),
            ("你打开的链接有误，请重试", "expired"),
            ("来晚啦，该分享已失效", "expired"),
            ("此链接分享内容可能因为涉及侵权等信息，无法访问！", "blocked"),
            ("访问码错误，请重新输入", "locked"),
            ("请输入验证码", "locked"),
        ]:
            self.assertEqual(drives.failure(text)["state"], expected)
        for text in ("登录\n注册\n失效时间：永久有效", "加载中...", "无法加载分享", "请输入访问码"):
            self.assertIsNone(drives.failure(text))

    def test_listing_layouts(self):
        asyncio.run(self.check_pages())

    async def check_pages(self):
        async with async_playwright() as pw:
            browser = await pw.chromium.launch(channel=os.getenv("CHROME_CHANNEL", "chrome") or None)
            page = await browser.new_page()
            try:
                for kind, markup, size in [
                    ("baidu", """<div class="JS-list-view-item"><a class="filename">A.mkv</a>
                     <div class="file-size">-</div></div>
                     <script>setTimeout(()=>document.querySelector('.file-size').innerText='2个文件',120)</script>""",
                     "文件夹"),
                    ("115", """<div class="file-list-item"><img alt="文件夹">
                     <span class="file-name-responsive">A.mkv</span>
                     <div class="file-info-responsive">12 GB</div></div>""", "文件夹"),
                    ("uc", """<table><tr data-row-key="1"><td class="filename-text">A.mkv</td>
                     <td>2G</td><td>2020</td></tr></table>""", "2G"),
                    ("aliyun", """<div class="node-card--example"><img alt="folder">
                     <p class="title--example">A.mkv</p><p class="desc--example">2020</p></div>""",
                     "文件夹"),
                    ("xunlei", """<div><div class="SourceListItem__name--example">
                     <span class="highlight-text">A.mkv</span></div>
                     <div class="SourceListItem__size--example">6.3GB</div></div>""", "6.3GB"),
                ]:
                    await page.set_content(markup)
                    rows = await drives.read_rows(page.locator(drives.NAMES[kind]), kind)
                    self.assertEqual([(r["name"], r["size"]) for r in rows], [("A.mkv", size)], kind)
                await page.set_content("""
                    <input placeholder="请输入访问码" value="1234">
                    <button onclick="this.textContent='submitted'">确定</button>""")
                url = "https://115.com/s/example"
                self.assertFalse(await drives.confirm_code(page, "115", url))
                self.assertFalse(await drives.confirm_code(page, "115", url + "?password=9999"))
                self.assertTrue(await drives.confirm_code(page, "115", url + "?password=1234"))
                self.assertEqual(await page.locator("button").inner_text(), "submitted")
            finally:
                await browser.close()


if __name__ == "__main__":
    unittest.main()
