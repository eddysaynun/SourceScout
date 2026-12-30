"""Browser audit of the static app with local data. Run after npm run build.

Returns every distinct measured foreground/background pair, including a
black/white underlay stress test on translucent controls. Does not contact
identity services, providers or the deployed app.
"""
import argparse
from collections import Counter
from functools import partial
import json
import os
from pathlib import Path
import threading

from playwright.sync_api import sync_playwright

from benchmark_ui import WEB, BrowserServer, Site, snapshot


# Resolve browser colors (including color-mix) into sRGB before compositing.
# Test both extremes underneath the first glass surface. This models regular
# fills with a solid tint, not blur at individual pixels of imagery.
CHECK = r"""touch => {
  const issues = new Set(), pairs = new Set();
  const css = new Map();
  const style = el => {
    if (!css.has(el)) css.set(el, getComputedStyle(el));
    return css.get(el);
  };
  const tag = el => el.id ? "#"+el.id : el.localName + (el.classList[0] ? "."+el.classList[0] : "");
  const canvas = document.createElement("canvas").getContext("2d",{willReadFrequently:true});
  const colors = new Map();
  const rgba = value => {
    if (!colors.has(value)) {
      canvas.clearRect(0,0,1,1);
      canvas.fillStyle = value;
      canvas.fillRect(0,0,1,1);
      const data = Array.from(canvas.getImageData(0,0,1,1).data);
      data[3] /= 255;
      colors.set(value,data);
    }
    return colors.get(value);
  };
  const hex = rgb => "#"+rgb.slice(0,3).map(v => Math.round(v).toString(16).padStart(2,"0")).join("");
  const blend = (fg,bg) => bg.slice(0,3).map((v,i) => v*(1-fg[3])+fg[i]*fg[3]);
  const luminance = rgb => rgb.slice(0,3).reduce((sum,val,i) => {
    const f = val/255;
    return sum + [0.2126,0.7152,0.0722][i]*(f<=0.04045 ? f/12.92 : ((f+0.055)/1.055)**2.4);
  },0);
  const root = document.querySelector("dialog[open]") || document.body;
  const background = new Map();
  function backdrops(el) {
    if (!el) return [rgba(style(document.body).backgroundColor)];
    if (background.has(el)) return background.get(el);
    const props=style(el), bg=rgba(props.backgroundColor);
    const back = props.backdropFilter && props.backdropFilter!=="none"
      ? [[0,0,0],[255,255,255]] : backdrops(el.parentElement);
    const composited = bg[3]===1 ? [bg] : back.map(c=>blend(bg,c));
    background.set(el,composited);
    return composited;
  }
  const area = el => {
    const box = el.getBoundingClientRect();
    return [box.width,box.height];
  };
  if (document.documentElement.scrollWidth>innerWidth+1) issues.add("overflow page");
  for (const el of root.querySelectorAll("*")) {
    if (el.namespaceURI!=="http://www.w3.org/1999/xhtml" ||
        el.matches("option,optgroup,script,style,template") || !el.checkVisibility({visibilityProperty:true})) continue;
    const [w,h]=area(el);
    if (!w || !h || el.closest("[hidden]")) continue;
    if (el.matches("dialog,.fields,.sheetFoot,#filters,.bar,.line,#selection,.sheet,.summary,.dialogFoot,.boardTitle,#side,.shelfHead,.libraryFilters,.settingsBody,#sourceList,#sourceTypes,.checkRow"))
      if (el.scrollWidth>el.clientWidth+1) issues.add("overflow "+tag(el));
    const interactive = el.matches("button, a[href], summary, input, textarea, select, [role=option], [tabindex='0']");
    if (interactive && touch) {
      const rects = [el,...el.labels||[]].map(area);
      if (!rects.some(([w,h])=>w>=43.9 && h>=43.9)) issues.add("small "+tag(el)+" "+Math.floor(w)+"×"+Math.floor(h));
    }
    if (interactive && el.matches("button,a[href]") && !el.textContent.trim() &&
        !el.getAttribute("aria-label") && !el.querySelector("img[alt]:not([alt=''])")) issues.add("unnamed "+tag(el));
    const placeholder = el.matches("input:placeholder-shown,textarea:placeholder-shown") && el.placeholder;
    if (!placeholder && !el.matches("input:not([type=checkbox],[type=range],[type=file]),select,textarea") &&
        !Array.from(el.childNodes).some(c=>c.nodeType===3 && c.data.trim())) continue;
    const ink = rgba(placeholder ? getComputedStyle(el,"::placeholder").color : style(el).color);
    for (const bg of backdrops(el)) {
      let fg = blend(ink,bg);
      if (style(el).opacity<1) fg = blend([...fg,+style(el).opacity],bg);
      const a=luminance(bg), b=luminance(fg);
      const ratio=(Math.max(a,b)+.05)/(Math.min(a,b)+.05);
      const pair=hex(fg)+" / "+hex(bg)+" "+ratio.toFixed(2);
      pairs.add(pair);
      if (ratio<4.5) issues.add("contrast "+tag(el)+" "+pair);
    }
  }
  return {issues:[...issues],pairs:[...pairs]};
}"""

HIT = """() => {
  const issues = [];
  for(const el of document.querySelectorAll("#selection button, #side .pages a, #rows article:last-child .tools > *, #rows article:last-child .choose")) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    const pt = document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
    if (!el.contains(pt)) issues.push("overlap "+(el.id||el.className||el.localName));
  }
  return issues;
}"""


def run(args):
    serve = partial(Site, directory=str(WEB))
    payload = json.dumps(snapshot(12, 3), ensure_ascii=False)
    pairs = {"light": set(), "dark": set()}
    issues = Counter()
    first = {}
    cases = 0
    with BrowserServer(("127.0.0.1", 0), serve) as server, sync_playwright() as pw:
        server.data = ('event: start\ndata: ["d1"]\n\nevent: done\ndata: ' + payload + '\n\n').encode()
        url = f"http://127.0.0.1:{server.server_port}"
        threading.Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch(channel=os.getenv("CHROME_CHANNEL", "chrome") or None)
        try:
            for scheme in ("light", "dark"):
                for lang in ("zh-CN", "en-US"):
                    for width in args.width:
                        mobile = width < 900
                        desc = f"{lang}-{scheme}-{width}"
                        p = browser.new_page(locale=lang, viewport={"width": width, "height": 844},
                                             reduced_motion="reduce", color_scheme=scheme,
                                             has_touch=mobile, is_mobile=mobile)
                        p.set_default_timeout(4000)

                        def report(issue, state="browser"):
                            issues[issue] += 1
                            first.setdefault(issue, desc + "-" + state)

                        def capture(state):
                            nonlocal cases
                            cases += 1
                            result = p.evaluate(CHECK, mobile)
                            pairs[scheme].update(result["pairs"])
                            for i in result["issues"]:
                                report(i, state)
                            if args.screens and width in (320, 390, 1440):
                                args.screens.mkdir(exist_ok=True, parents=True)
                                p.screenshot(path=args.screens / f"{desc}-{state}.png")

                        p.on("pageerror", lambda e: report(str(e)))
                        p.on("console", lambda m: report(m.text[:150]) if m.type == "error" else None)
                        p.route("**/api/auth/session", lambda r: r.fulfill(json={
                            "user": None, "config": {"url": url, "providers": ["email","github","google"]}}))
                        p.goto(url + "/")
                        p.wait_for_selector("#hotList button")
                        capture("home")
                        p.click("#tune")
                        p.click("[data-interest='科幻']")
                        capture("interests")
                        p.click("#applyInterests")
                        p.click("#options")
                        p.click("#channels [data-id=quark]")
                        p.click("#channels [data-id=baidu]")
                        capture("channels")
                        p.click("#linkHelp")
                        capture("link-help")
                        p.click("#applySettings")
                        capture("source-summary")
                        p.fill("#q", "Interstellra")
                        p.wait_for_selector(".suggestion")
                        capture("suggest")
                        p.click(".suggestion")
                        p.wait_for_selector("#rows article")
                        p.click("#sources summary")
                        p.locator(".title").first.click()
                        p.click("#selectMode")
                        capture("results")
                        p.locator(".choose").first.check()
                        p.locator(".choose").nth(1).check()
                        p.evaluate("scrollTo(0,document.documentElement.scrollHeight)")
                        for issue in p.evaluate(HIT):
                            report(issue, "selected")
                        capture("selected")
                        p.click("#elsewhere summary")
                        p.wait_for_selector("#searchSites a")
                        capture("other-sites")
                        p.click("#compare")
                        p.wait_for_selector("#comparison[open]")
                        capture("comparison")
                        p.keyboard.press("Escape")
                        p.click("#cancelSelection")
                        p.click("a[href='#library']")
                        p.wait_for_selector(".shelfEmpty")
                        capture("library")
                        p.click("#account")
                        p.wait_for_selector(".authLinks")
                        capture("sign-in")
                        p.click(".forgot")
                        capture("recover")
                        p.click(".accountSheet .sheetFoot .linkButton")
                        p.click(".authLinks button")
                        capture("register")
                        p.keyboard.press("Escape")
                        p.goto(url + "/#topic/space")
                        p.wait_for_selector("#workspace .resource")
                        capture("guide")
                        if width in (320, 390, 900, 1440):
                            p.click("a[href='#search']")
                            p.wait_for_selector("#rows article")
                            p.add_style_tag(content="html {font-size:200% !important}")
                            capture("large-text")
                            p.click("#options")
                            capture("channels-large")
                            p.click("#closeSettings")
                            p.click("#account")
                            p.click(".authLinks button")
                            capture("register-large")
                        p.close()
        finally:
            browser.close()
            server.shutdown()
    output = dict(cases=cases, issues={k: [v,first[k]] for k,v in issues.items()},
                  pairs={k:sorted(v) for k,v in pairs.items()})
    if args.report:
        args.report.parent.mkdir(exist_ok=True, parents=True)
        args.report.write_text(json.dumps(output, ensure_ascii=False, indent=2))
    print(cases, "screen states,", sum(map(len,pairs.values())), "contrast pairs,", len(issues), "issues")
    for issue, number in issues.most_common():
        print(number, first[issue], issue)
    if issues:
        raise SystemExit(1)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--width", type=int, nargs="+", default=[320, 375, 390, 768, 899, 900, 1024, 1440])
    parser.add_argument("--screens", type=Path)
    parser.add_argument("--report", type=Path)
    run(parser.parse_args())
