"""End-to-end discovery, local URL handling, interaction and bilingual regressions."""
import functools
import json
import os
import threading
import unittest

from playwright.sync_api import expect, sync_playwright

from benchmark_ui import WEB, BrowserServer, Site, snapshot

ENGINE = os.getenv("SCOUT_BROWSER", "chromium")


class DiscoveryTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        site = functools.partial(Site, directory=str(WEB))
        server = BrowserServer(("127.0.0.1", 0), site)
        cls.base = f"http://127.0.0.1:{server.server_port}/"
        threading.Thread(target=server.serve_forever, daemon=True).start()
        cls.addClassCleanup(server.server_close)
        cls.addClassCleanup(server.shutdown)
        pw = sync_playwright().start()
        cls.addClassCleanup(pw.stop)
        if ENGINE == "chromium":
            cls.browser = pw.chromium.launch(channel=os.getenv("CHROME_CHANNEL", "chrome") or None)
        elif ENGINE in ("webkit", "firefox"):
            cls.browser = getattr(pw, ENGINE).launch()
        else:
            raise ValueError(f"Unsupported SCOUT_BROWSER: {ENGINE}")
        cls.addClassCleanup(cls.browser.close)

    def visit(self, width=1366, lang="zh-CN", path=""):
        phone = width < 600
        p = self.browser.new_page(locale=lang, viewport={"width": width, "height": 844},
                                  is_mobile=phone and ENGINE != "firefox", has_touch=phone, reduced_motion="reduce")
        p.set_default_timeout(3800)
        self.addCleanup(p.close)
        errors = []
        self.addCleanup(self.assertEqual, errors, [])
        p.on("pageerror", lambda e: errors.append(str(e)))
        self.posts = []
        self.requests = []
        p.on("request", lambda r: self.requests.append(r.url))

        def search(route):
            body = route.request.post_data_json
            self.posts.append(body)
            if body["q"] == "offline":
                return route.fulfill(status=503)
            data = snapshot(0 if body["q"] == "Interstellra" else 8, 4)
            for i, row in enumerate(data["items"]):
                row["url"] += "_" + str(len(self.posts))
                row["author"] = "User · 搜索"  # Application strings inside metadata are not translated.
                row["year"] = 2024
                row["language"] = "zh"
                row["files"][0]["name"] = f"BBC-test-{i}.mp4"
            if body["kind"] == "book" and body["q"] in ("Jane Austen", "Jules Verne"):
                languages = (["en", "fr", "en; fr", "und", "eng", None, "zh-Hans", "fre; fr"]
                             if body["q"] == "Jane Austen" else "de en es fi fr he it ja nl zh".split())
                data["items"] = [
                    dict(title=f"{body['q']} edition {i}", url=f"https://www.gutenberg.org/ebooks/{i}",
                         type="catalog", sources=["public:gutenberg"], state="metadata", language=code,
                         media="text" if i % 2 else None)
                    for i, code in enumerate(languages, 1)
                ]
            if body["kind"] == "paper" and body["q"] == "Attention Is All You Need":
                data["items"] = [
                    dict(title=body["q"], url=url, type="pdf" if src == "arxiv" else "catalog",
                         sources=[src], state="metadata", author=author, year=year)
                    for url, src, author, year in [
                        ("https://arxiv.org/pdf/1706.03762", "arxiv", "Ashish Vaswani", "2017"),
                        ("https://doi.org/10.1000/paper-2", "crossref", "A. Example", "2025"),
                    ]
                ]
            route.fulfill(content_type="text/event-stream",
                          body="event: start\ndata: [\"d1\"]\n\nevent: done\ndata: " + json.dumps(data) + "\n\n")

        p.route("**/search/stream", search)
        p.route("**/api/topics", lambda route: route.fulfill(json=[]))
        p.goto(self.base + path)
        p.wait_for_selector("#picks button" if "#" not in path else "#workspace")
        return p

    def search(self, p, query):
        p.fill("#q", query)
        p.click("#form .submit")
        expect(p.locator("#stop")).to_be_hidden()

    def test_source_panel_only_applies_confirmed_changes(self):
        p = self.visit(390)
        expect(p.locator("#aliases")).to_have_count(0)
        self.search(p, "肖申克的救赎")
        initial = self.posts[0]
        self.assertNotIn("aliases", initial)
        self.assertIn("official", initial["channels"])
        self.assertTrue(initial["verify"])
        p.tap("#selectMode")
        p.locator(".choose").first.check()
        p.tap("#options")
        expect(p.locator("#settings")).to_be_visible()
        p.tap("#channels [data-id=quark]")
        p.tap("#check")
        p.keyboard.press("Escape")
        expect(p.locator("#options")).to_be_focused()
        expect(p.locator("#sourceSummary")).to_be_hidden()
        expect(p.locator("#review")).to_have_text("已选 1")
        p.tap("#options")
        expect(p.locator('#channels [data-id=""]')).to_have_attribute("aria-pressed", "true")
        expect(p.locator("#check")).to_be_checked()
        p.tap("#onlyDrives")
        expect(p.locator('#channels [data-id=official]')).to_have_attribute("aria-pressed", "false")
        expect(p.locator('#sourceList [aria-pressed=true]')).to_have_count(len(initial["channels"]) - 1)
        p.tap("#channels [data-id=quark]")
        p.tap("#check")
        self.assertEqual(len(self.posts), 1)
        p.tap("#applySettings")
        expect(p.locator("#stop")).to_be_hidden()
        self.assertEqual(len(self.posts), 2)
        self.assertEqual(self.posts[1]["channels"], [v for v in initial["channels"] if v not in ("quark", "official")])
        self.assertFalse(self.posts[1]["verify"])
        expect(p.locator("#review")).to_have_text("已选 1")
        expect(p.locator("#sourceSummary")).to_contain_text("自动检测已关闭")
        p.tap("#sourceSummary")
        p.tap("#applySettings")
        self.assertEqual(len(self.posts), 2)
        p.tap("#sourceSummary")
        p.tap("#resetSettings")
        p.tap("#applySettings")
        expect(p.locator("#stop")).to_be_hidden()
        self.assertEqual(len(self.posts), 3)
        self.assertEqual(self.posts[-1], initial)
        expect(p.locator("#sourceSummary")).to_be_hidden()
        expect(p.locator("#options")).to_be_focused()

    def test_source_choices_follow_category_and_language(self):
        p = self.visit(320)
        p.tap("#options")
        for source in ["quark", "official"]:
            p.tap(f"#channels [data-id={source}]")
        p.tap("#applySettings")
        expect(p.locator("#q")).to_be_focused()
        expect(p.locator("#sourceSummary")).to_have_text("官网与目录 + 夸克网盘")
        p.tap("#kinds [data-id=paper]")
        p.tap("#options")
        expect(p.locator("#sourceTypes")).to_have_text("官网与目录")
        expect(p.locator("#driveTools")).to_be_hidden()
        expect(p.locator("#channels button:visible")).to_have_count(0)
        self.assertTrue(p.locator("#settings").evaluate(
            "d => d.offsetHeight < innerHeight / 2 && d.scrollWidth <= d.clientWidth"))
        p.tap("#closeSettings")
        p.tap("#kinds [data-id=film]")
        p.tap("#language")
        expect(p.locator("#sourceSummary")).to_have_text("Official sites + Quark")
        self.assertEqual(self.posts, [])
        p.tap("#picks button")
        expect(p.locator("#stop")).to_be_hidden()
        self.assertEqual(self.posts[0]["channels"], ["official", "quark"])
        self.assertNotIn("aliases", self.posts[0])
        self.assertFalse(p.evaluate("document.documentElement.scrollWidth > innerWidth"))

    def test_source_panel_reconciles_a_late_catalog(self):
        p = self.visit(390)
        discovery = []
        p.route("**/discover", lambda route: discovery.append(route))
        with p.expect_request("**/discover"):
            p.reload(wait_until="domcontentloaded")
        p.fill("#q", "Interstellar")
        p.tap("#options")
        p.tap("#channels [data-id=quark]")
        p.tap("#channels [data-id=baidu]")
        p.tap("#check")
        p.focus("#channels [data-id=baidu]")
        discovery[0].fulfill(json={"catalog_channels": {"film": ["baidu", "gdrive", "mega", "nasa"]}})
        expect(p.locator("#sourceList button")).to_have_text(["百度网盘", "Google Drive"])
        expect(p.locator("#sourceList [aria-pressed=true]")).to_have_text("百度网盘")
        expect(p.locator("#channels [data-id=baidu]")).to_be_focused()
        expect(p.locator("#check")).not_to_be_checked()
        self.assertFalse(self.posts)
        p.tap("#applySettings")
        expect(p.locator("#stop")).to_be_hidden()
        self.assertEqual(self.posts, [{"q": "Interstellar", "kind": "film", "channels": ["baidu"],
                                      "verify": False, "async": True}])
        p.tap("#sourceSummary")
        p.tap('#channels [data-id=""]')
        p.tap("#applySettings")
        expect(p.locator("#stop")).to_be_hidden()
        self.assertEqual(self.posts[-1]["channels"], ["official", "baidu", "gdrive"])

    def test_ime_keyboard_typo_and_explicit_search(self):
        p = self.visit()
        self.assertFalse(any(url.endswith("en.js") for url in self.requests))
        # Firefox's fill() completes its own IME cycle, including compositionend.
        # Keep the composition open until we assert that the menu is hidden.
        p.focus("#q")
        p.locator("#q").dispatch_event("compositionstart")
        p.locator("#q").evaluate("""q => {
            q.value = "星季穿越";
            q.dispatchEvent(new InputEvent("input", { bubbles: true, data: q.value,
                isComposing: true, inputType: "insertCompositionText" }));
        }""")
        expect(p.locator("#suggestions")).to_be_hidden()
        p.locator("#q").dispatch_event("compositionend")
        expect(p.locator(".suggestion").first).to_contain_text("星际穿越")
        p.keyboard.press("ArrowDown")
        expect(p.locator("#q")).to_have_attribute("aria-activedescendant", "choice-0")
        p.keyboard.press("Escape")
        expect(p.locator("#q")).to_have_value("星季穿越")
        self.assertEqual([], self.posts)
        p.keyboard.press("ArrowDown")
        p.keyboard.press("Enter")
        expect(p.locator("#rows article")).to_have_count(8)
        self.assertEqual("星际穿越", self.posts[0]["q"])
        p.focus("#selectMode")
        p.keyboard.press("Control+k")
        expect(p.locator("#q")).to_be_focused()
        self.assertNotIn("星际穿越", p.url)
        p.fill("#q", "arXiv:1706.03762")
        p.keyboard.press("Enter")
        expect(p.locator("#kinds [data-id=paper]")).to_have_attribute("aria-pressed", "true")
        expect(p.locator("#stop")).to_be_hidden()
        self.assertEqual(("paper", "1706.03762"), (self.posts[-1]["kind"], self.posts[-1]["q"]))

    def test_language_switch_preserves_results_filters_and_selection(self):
        p = self.visit(390, path="?lang=en")
        expect(p.locator("#pickTitle")).to_have_text("For You")
        p.fill("#q", "Interstellra")
        p.tap(".suggestion")
        expect(p.locator("#q")).to_have_value("Interstellar")
        p.select_option("#sourceFilter", label="Quark")
        expect(p.locator("#rows article")).to_have_count(2)
        p.click("#selectMode")
        p.click("#chooseAll")
        p.click("#language")
        expect(p.locator("html")).to_have_attribute("lang", "zh-CN")
        expect(p.locator("#sourceFilter option:checked")).to_have_text("夸克网盘")
        expect(p.locator("#rows article")).to_have_count(2)
        expect(p.locator("#review")).to_have_text("已选 2")
        p.click("#compare")
        expect(p.locator("#comparison")).to_contain_text("文件匹配")
        expect(p.locator("#comparison")).to_contain_text("User · 搜索")
        p.check("#comparison input")
        expect(p.locator("#comparison tbody .same").first).to_be_hidden()
        p.keyboard.press("Escape")
        expect(p.locator("#selection")).to_be_visible()
        self.assertEqual(1, len(self.posts))
        self.assertIn("lang=zh", p.url)
        p.click("#language")
        p.click("#compare")
        expect(p.locator("#comparison")).to_contain_text("File match")
        p.keyboard.press("Escape")
        p.click("#cancelSelection")
        expect(p.locator("#selection")).to_be_hidden()
        p.goto(self.base)
        expect(p.locator("html")).to_have_attribute("lang", "en")

    def test_edition_language_facets_survive_translation_and_count_each_version_once(self):
        p = self.visit(320)
        p.click("#kinds [data-id=book]")
        self.search(p, "Jane Austen")
        english = p.locator('#facets [data-key="语言:en"]')
        french = p.locator('#facets [data-key="语言:fr"]')
        expect(p.locator("#facets button")).to_have_count(3)
        expect(english).to_have_text("英语3")
        expect(french).to_have_text("法语3")
        english.tap()
        expect(p.locator("#rows article")).to_have_count(3)
        p.click("#language")
        expect(english).to_have_text("English3")
        expect(english).to_have_attribute("aria-pressed", "true")
        expect(p.locator("#rows")).to_contain_text("English / French")
        p.click("#selectMode")
        p.click("#chooseAll")
        p.click("#compare")
        expect(p.locator("#comparison")).to_contain_text("English / French")
        p.keyboard.press("Escape")
        p.click("#cancelSelection")
        french.tap()
        expect(p.locator("#rows article")).to_have_count(5)
        expect(p.locator("#rows")).not_to_contain_text("edition 4")
        expect(p.locator("#rows")).not_to_contain_text("edition 6")
        p.click("#clearFilters")
        expect(p.locator("#rows article")).to_have_count(8)
        self.assertEqual(len(self.posts), 1)
        self.assertTrue(p.evaluate("document.documentElement.scrollWidth <= innerWidth"))

    def test_more_facets_reveal_rare_languages_and_keep_active_options_accessible(self):
        p = self.visit(375, path="?lang=en")
        p.click("#kinds [data-id=book]")
        self.search(p, "Jules Verne")
        more = p.locator('#facets [data-key="more"]')
        expect(more).to_have_text("Show More (2)")
        more.press("Enter")
        expect(p.locator('#facets [data-key="语言:nl"]')).to_be_focused()
        chinese = p.locator('#facets [data-key="语言:zh"]')
        chinese.tap()
        more.tap()
        expect(chinese).to_have_attribute("aria-pressed", "true")
        expect(more).to_have_text("Show More (1)")
        expect(p.locator("#rows article")).to_have_count(1)
        expect(p.locator("#rows")).to_contain_text("Chinese")
        p.click("#clearFilters")
        expect(more).to_have_text("Show More (2)")
        expect(chinese).to_have_count(0)
        self.assertEqual(len(self.posts), 1)

    def test_sticky_selection_and_lazy_file_filters(self):
        p = self.visit()
        self.search(p, "地球脉动")
        expect(p.locator("#rows article")).to_have_count(8)
        self.assertEqual(0, p.locator(".detail > *").count())
        p.locator("#facets button", has_text="4K").click()
        expect(p.locator("#count")).to_have_text("4 / 8")
        p.fill("#refine", "BBC test 7")
        expect(p.locator("#rows article")).to_have_count(1)
        p.click(".title")
        expect(p.locator(".detail")).to_contain_text("BBC-test-7.mp4")
        p.click("#selectMode")
        p.click(".choose")
        p.click("#clearFilters")
        p.select_option("#orderBy", "desc")
        expect(p.locator("#rows article").first.locator(".choose")).to_be_checked()
        self.search(p, "Interstellar")
        p.locator(".choose").first.click()
        expect(p.locator("#review")).to_have_text("已选 2")
        p.click("#compare")
        expect(p.locator("#comparison thead a")).to_have_count(2)
        p.locator("#comparison thead button").first.click()
        expect(p.locator(".reviewLine")).to_have_count(1)
        p.locator(".reviewLine button").click()
        expect(p.locator("#comparison")).to_be_hidden()
        expect(p.locator("#compare")).to_be_disabled()

    def test_paper_comparison_distinguishes_same_title_records(self):
        p = self.visit(375)
        p.click("#kinds [data-id=paper]")
        self.search(p, "Attention Is All You Need")
        expect(p.locator(".resultTitle small").first).to_have_text("Ashish Vaswani · 2017")
        p.locator("#rows .title").first.click()
        expect(p.locator("#rows .provenance").first).to_have_text("arXiv 1706.03762")
        p.click("#language")
        p.click("#selectMode")
        p.click("#chooseAll")
        p.click("#compare")
        expect(p.locator("#comparison")).to_contain_text("Identifier")
        expect(p.locator("#comparison")).to_contain_text("DOI 10.1000/paper-2")
        expect(p.locator("#comparison")).to_contain_text("arXiv 1706.03762")
        self.assertTrue(p.evaluate("document.documentElement.scrollWidth <= innerWidth"))

    def test_compare_subset_keeps_the_rest_of_the_list(self):
        p = self.visit(390)
        self.search(p, "地球脉动")
        p.click("#selectMode")
        p.click("#chooseAll")
        p.click("#compare")
        checks = p.locator("#comparison .compareChoice input")
        expect(checks).to_have_count(8)
        for index in (0, 1, 2, 4):
            checks.nth(index).check()
        expect(checks.nth(3)).to_be_disabled()
        p.click("#comparison .submit")
        expect(p.locator("#comparison thead a")).to_have_count(4)
        p.get_by_role("button", name="重新选择").click()
        expect(p.locator("#comparison input:checked")).to_have_count(4)
        p.keyboard.press("Escape")
        expect(p.locator("#review")).to_have_text("已选 8")
        p.click("#review")
        expect(p.locator(".reviewLine")).to_have_count(8)

    def test_private_share_never_enters_search_discovery_or_browser_storage(self):
        p = self.visit(320, "en-US")
        secret = "local-only-marker"
        self.search(p, "https://mega.nz/file/abcdABCD#" + secret)
        expect(p.locator("#progress")).to_have_text("Local link")
        expect(p.locator("#rows article")).to_have_count(1)
        expect(p.locator("#pin")).to_be_hidden()
        self.assertTrue(p.locator("#rows a").get_attribute("href").endswith(secret))
        p.click("#options")
        p.click("#channels [data-id=quark]")
        p.click("#applySettings")
        expect(p.locator("#progress")).to_have_text("Local link")
        self.search(p, "https://youtu.be/abcdefghijk?si=" + secret)
        expect(p.locator("#kinds [data-id=media]")).to_have_attribute("aria-pressed", "true")
        expect(p.locator("#rows a")).to_have_attribute("href", "https://www.youtube.com/watch?v=abcdefghijk")
        p.fill("#q", "https://files.example.org/share?token=" + secret)
        p.click("#form .submit")
        self.assertFalse(p.locator("#q").evaluate("e=>e.validity.valid"))
        self.assertFalse(self.posts)
        self.assertFalse(any(secret in url for url in self.requests))
        self.assertNotIn(secret, p.evaluate("JSON.stringify([sessionStorage,localStorage,location.href])"))
        self.assertFalse(any("titles-media" in url for url in self.requests))
        self.search(p, "https://github.com/obsproject/obs-studio?utm_source=" + secret)
        self.assertEqual("software", self.posts[-1]["kind"])
        self.assertEqual("obsproject/obs-studio", self.posts[-1]["q"])
        self.assertNotIn(secret, json.dumps(self.posts))
        p.click("#elsewhere summary")
        expect(p.locator("#searchSites a").first).to_have_attribute("href","https://github.com/obsproject/obs-studio")
        self.search(p, "9780141439518")
        p.click("#elsewhere summary")
        expect(p.locator("#searchSites a").first).to_have_attribute("href","https://openlibrary.org/isbn/9780141439518")
        for name, destination in [
            ("https://doi.org/10.5281/zenodo.3723295", "https://doi.org/10.5281/zenodo.3723295"),
            ("https://arxiv.org/pdf/1706.03762v7.pdf", "https://arxiv.org/abs/1706.03762v7"),
        ]:
            self.search(p, name + "?ref=" + secret)
            p.click("#elsewhere summary")
            expect(p.locator("#searchSites a").first).to_have_attribute("href", destination)
            self.assertNotIn(secret, json.dumps(self.posts))
            self.assertFalse(any(destination in url for url in self.requests))

    def test_pins_interest_and_category_survive_reload(self):
        p = self.visit(320)
        expect(p.locator("#picks img, #picks picture")).to_have_count(0)
        p.click("#tune")
        p.click('[data-interest="科幻"]')
        p.uncheck("#adaptive")
        p.click("#applyInterests")
        top = p.locator("#picks .pickTitle").all_text_contents()
        p.click("#cycle")
        self.assertTrue(set(top).isdisjoint(p.locator("#picks .pickTitle").all_text_contents()))
        p.fill("#q", "Jane Austen")
        p.click("#kinds [data-id=book]")
        expect(p.locator("#q")).to_have_value("Jane Austen")
        p.click("#pin")
        p.reload()
        expect(p.locator("#kinds [data-id=book]")).to_have_attribute("aria-pressed", "true")
        p.click("#tune")
        expect(p.locator("#adaptive")).not_to_be_checked()
        expect(p.locator('[data-interest="科幻"]')).to_have_attribute("aria-pressed", "true")
        p.click("#closeInterests")
        p.click("#openPins")
        p.click("#mobilePins button:first-child")
        expect(p.locator("#rows article")).to_have_count(8)
        self.assertEqual("Jane Austen", self.posts[-1]["q"])
        p.click("#pin")
        expect(p.locator("#openPins")).to_be_hidden()
        self.assertFalse(p.evaluate("document.documentElement.scrollWidth > innerWidth"))

    def test_media_controls_external_search_and_private_paste(self):
        p = self.visit(390, "en-US")
        p.click("#kinds [data-id=media]")
        p.click("#options")
        self.assertEqual(set(p.locator("#channels button:visible").all_text_contents()),
                         {"All sources", "Internet Archive", "Wikimedia Commons", "NASA"})
        expect(p.locator("#checkOption")).to_be_hidden()
        p.click("#linkHelp")
        expect(p.locator("#linkTypes")).to_contain_text("Google Drive")
        p.click("#channels [data-id=nasa]")
        p.click("#applySettings")
        self.search(p, "Apollo 11")
        self.assertEqual(["nasa"], self.posts[-1]["channels"])
        self.assertFalse(self.posts[-1]["verify"])
        expect(p.locator("#searchSites a")).to_have_count(0)
        p.click("#elsewhere summary")
        expect(p.locator("#searchSites a")).to_have_count(5)
        link = p.locator("#searchSites a").first
        self.assertEqual(link.get_attribute("href"), "https://www.youtube.com/results?search_query=Apollo%2011")
        self.assertIn("noreferrer", link.get_attribute("rel"))
        p.fill("#q", "drive.google.com/file/d/Abc1234DEFG/view?resourcekey=abc")
        expect(p.locator(".suggestion")).to_contain_text("Google Drive")
        expect(p.locator(".suggestion")).not_to_contain_text("resourcekey")
        p.tap(".suggestion")
        expect(p.locator("#elsewhere")).to_be_hidden()
        expect(p.locator("#searchSites a")).to_have_count(0)
        self.assertTrue(all(url.startswith(self.base) for url in self.requests))
        self.assertEqual(1, len(self.posts))

    @unittest.skipUnless(ENGINE == "chromium", "Media emulation requires the Chromium DevTools Protocol")
    def test_material_transparency_and_forced_colors(self):
        p = self.visit(390)
        session = p.context.new_cdp_session(p)
        for name, setting in [("prefers-reduced-transparency","reduce"),("prefers-contrast","more"),
                              ("forced-colors","active")]:
            session.send("Emulation.setEmulatedMedia", {"features": [{"name": name, "value": setting}]})
            self.assertTrue(p.evaluate("s => matchMedia(s).matches", f"({name}: {setting})"))
            for selector in ["#side", "header nav", ".bar", "#selection"]:
                props = p.locator(selector).evaluate("""e => {
                  const s = getComputedStyle(e);
                  return [s.backdropFilter, s.backgroundColor, s.boxShadow];
                }""")
                self.assertEqual(props[0], "none")
                self.assertNotIn("rgba(", props[1])
                self.assertEqual(props[2], "none")
        session.send("Emulation.setEmulatedMedia", {"features": []})

    def test_reduced_motion_and_keyboard_focus(self):
        p = self.visit(390)
        p.emulate_media(color_scheme="dark", reduced_motion="reduce")
        p.click("#tune")
        self.assertEqual(p.locator("#interests").evaluate("e => getComputedStyle(e).animationName"),"none")
        p.keyboard.press("Escape")
        expect(p.locator("#tune")).to_be_focused()
        self.assertIn("blur", p.locator("#side").evaluate("e => getComputedStyle(e).backdropFilter"))

    def test_recovery_and_deep_link_language_changes(self):
        p = self.visit(390, "en-US")
        self.search(p, "Interstellra")
        expect(p.locator("#recovery")).to_contain_text("Interstellar")
        p.get_by_role("button", name="Change Sources").click()
        expect(p.get_by_role("dialog", name="Search sources")).to_be_visible()
        p.keyboard.press("Escape")
        self.assertEqual(len(self.posts), 1)
        p.locator("#recovery button", has_text="Interstellar").click()
        expect(p.locator("#rows article")).to_have_count(8)
        self.search(p, "offline")
        expect(p.locator("#error")).to_be_visible()
        p.click("#language")
        expect(p.locator("#error")).to_contain_text("搜索暂不可用")
        p.goto(self.base + "?lang=zh#topic/space")
        expect(p.locator("#workspace h1")).to_have_text("回到月球")
        p.click("#language")
        expect(p.locator("#workspace h1")).not_to_have_text("回到月球")
        expect(p.locator("#workspace .resource").first).to_be_visible()
        self.assertEqual("en", p.locator("html").get_attribute("lang"))


if __name__ == "__main__":
    unittest.main()
