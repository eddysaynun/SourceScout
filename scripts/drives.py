"""Read visible public share listings in isolated browser contexts. No downloads."""
import asyncio
import json
import os
import re
import sys
from urllib.parse import parse_qs, urlsplit

from playwright.async_api import Error, async_playwright

import quark


# Row selectors exclude headers, ads, download buttons and unrelated suggested items.
NAMES = {
    "baidu": ".JS-list-view-item .filename",
    "aliyun": '[class*="node-card--"] p[class^="title--"]',
    "xunlei": '[class*="SourceListItem__name--"] .highlight-text',
    "115": ".file-list-item .file-name-responsive",
    "uc": "tr[data-row-key] .filename-text",
}
# Only click the normal view-listing action on a code already filled by the site.
GATES = {
    "115": ('input[placeholder*="访问码"]', "确定", "password"),
    "baidu": (".verify-input input", "提取文件", "pwd"),
}
EXPIRED = re.compile(
    r"(?:分享|共享|链接|文件|资源|地址)(?:的文件|的内容|链接|地址|内容)?(?:已经被|已被|已经|已|被)?"
    r"(?:失效|取消|删除|过期|不存在|停止分享)|你打开的链接有误|分享者已取消|分享时间已结束"
)
DENIED = re.compile(r"此链接分享内容.{0,100}无法访问|分享内容.{0,40}(?:违规|已屏蔽)|分享已被屏蔽")
BAD_CODE = re.compile(r"(?:提取码|访问码|密码)(?:不正确|错误|有误)|提取码验证失败")
LOCKED = re.compile(r"安全验证|请完成验证|请先登录|登录后(?:才可|方可|查看)|请输入验证码|滑块验证")
ASK_CODE = re.compile(r"请输入(?:分享)?(?:提取码|访问码|密码)|提取文件")
SIZE = re.compile(r"^[\d.]+\s*[KMGT]?B?$", re.I)

# Read only visible names and their own size/date cells. Folder markers vary by site.
READ = r"""(names, type) => names.filter(n => n.offsetHeight).slice(0, 80).map(n => {
  const text = node => node?.innerText.trim() || "";
  let size = "", modified = "", folder = false;
  if (type === "baidu") {
    const row = n.closest(".JS-list-view-item");
    size = text(row.querySelector(".file-size"));
    modified = text(row.querySelector(".ctime"));
    folder = /个文件|项/.test(size);
  } else if (type === "uc") {
    const cells = n.closest("tr").querySelectorAll("td");
    size = text(cells[cells.length-2]);
    modified = text(cells[cells.length-1]);
    folder = size === "-" || size.endsWith("项");
  } else if (type === "aliyun") {
    const card = n.closest('[class*="node-card--"]');
    folder = !!card.querySelector('img[alt=folder], [class*="folder-cover--"]');
    modified = text(card.querySelector('p[class^="desc--"]'));
  } else if (type === "115") {
    const cells = n.closest(".file-list-item").querySelectorAll(".file-info-responsive");
    size = text(cells[0]);
    modified = text(cells[1]);
    folder = !!n.closest(".file-list-item").querySelector('img[alt="文件夹"]') || size.endsWith("项");
  } else if (type === "xunlei") {
    let row = n.parentElement;
    for (let i=0; row && i<6; i++, row=row.parentElement) {
      const cell = row.querySelector('div[class*="SourceListItem__size--"]');
      if (!cell) continue;
      size = text(cell);
      modified = text(row.querySelector('div[class*="SourceListItem__date--"]'));
      folder = size.endsWith("项");
      break;
    }
  }
  return {name:text(n).slice(0,512), size:folder ? "文件夹" : size, modified};
}).filter(f => f.name)"""


def failure(text):
    if DENIED.search(text):
        return dict(state="blocked", reason="share blocked")
    if EXPIRED.search(text):
        return dict(state="expired", reason="share cancelled or invalid")
    if BAD_CODE.search(text):
        return dict(state="locked", reason="incorrect code")
    if LOCKED.search(text):
        return dict(state="locked", reason="login or challenge")
    return None


async def confirm_code(page, kind, url):
    selector, label, key = GATES[kind]
    code = parse_qs(urlsplit(url).query).get(key, [""])[0]
    field = page.locator(selector).first
    button = page.get_by_text(label, exact=True).first
    if not code or not await field.is_visible() or not await button.is_visible():
        return False
    if await field.input_value() != code:
        return False
    try:
        await button.click(timeout=2500)
    except Error:
        # Navigation may already have started. Do not click a second time.
        return True
    return True


async def read_rows(names, kind):
    rows = await names.evaluate_all(READ, kind)
    # Baidu paints names before asynchronously filling folder counts.
    if kind == "baidu" and any(f["size"] in ("", "-") for f in rows):
        for _ in range(10):
            await asyncio.sleep(0.25)
            rows = await names.evaluate_all(READ, kind)
            if all(f["size"] not in ("", "-") for f in rows):
                break
    return rows


async def listing(page, kind, rows):
    folder = ""
    names = page.locator(NAMES[kind])
    # Only enter a single unambiguous folder. Never open an individual file.
    for _ in range(2):
        if len(rows) != 1 or rows[0]["size"] != "文件夹":
            break
        parent = rows[0]["name"]
        try:
            if kind in ("aliyun", "xunlei"):
                await names.first.dblclick(timeout=2000)
            else:
                await names.first.click(timeout=2000)
            for _ in range(12):
                await asyncio.sleep(0.3)
                children = await read_rows(names, kind)
                if children and [r["name"] for r in children] != [parent]:
                    folder = (folder + " / " + parent).lstrip(" /")
                    rows = children
                    break
            else:
                break
        except Error:
            break
    unresolved = kind == "baidu" and any(f["size"] in ("", "-") for f in rows)
    for f in rows:
        if f["size"] != "文件夹" and not SIZE.fullmatch(f["size"]):
            f["size"] = ""
    if unresolved:
        return dict(state="share_open", reason="directory visible", folder=folder, files=rows)
    return dict(state="listed", reason="directory visible", folder=folder, files=rows)


async def inspect(page, kind, url):
    # Retry only the initial public navigation, never a code submission.
    for attempt in range(2):
        try:
            response = await page.goto(url, wait_until="domcontentloaded", timeout=11000)
            if not response or response.status not in (502, 503, 504):
                break
        except Error:
            if attempt:
                raise
        if not attempt:
            await asyncio.sleep(0.6)
    if not response or response.status >= 400:
        return dict(state="unknown", reason="share HTTP error")
    names = page.locator(NAMES[kind])
    submitted = False
    waiting_code = False
    host = urlsplit(url).hostname
    for poll in range(48):
        await asyncio.sleep(0.35)
        try:
            current = urlsplit(page.url)
            if current.scheme != "https" or current.hostname != host:
                return dict(state="unknown", reason="unexpected redirect")
            rows = await read_rows(names, kind)
            if rows:
                return await listing(page, kind, rows)
            text = (await page.locator("body").inner_text(timeout=1300))[:2400]
            error = failure(text)
            if error:
                return error
            waiting_code = bool(ASK_CODE.search(text)) or await page.locator(
                'input[placeholder*="提取码"]:visible, input[placeholder*="访问码"]:visible'
            ).count() > 0
            if waiting_code and not submitted:
                if kind in GATES and await confirm_code(page, kind, url):
                    submitted = True
                elif poll >= 4:
                    return dict(state="locked", reason="code required")
        except Error:
            # A successful confirmation may replace the document mid-read.
            if page.is_closed():
                raise
    if waiting_code:
        return dict(state="locked", reason="code required")
    return dict(state="unknown", reason="unrecognized share page")


async def probe(browser, job):
    kind, url = job["type"], job["url"]
    if kind == "quark":
        sid = urlsplit(url).path.split("/")[2]
        for attempt in range(2):
            try:
                return await quark.inspect(browser, sid)
            except Error:
                if attempt:
                    raise
                await asyncio.sleep(1)
    page = await browser.new_page(locale="zh-CN", accept_downloads=False, service_workers="block")
    page.set_default_timeout(3500)
    try:
        return await inspect(page, kind, url)
    finally:
        await page.close()


async def main(jobs):
    if jobs is not None and len(jobs) > 32:
        raise ValueError("too many checks")
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(channel=os.getenv("CHROME_CHANNEL", "chrome") or None)
        limiter = asyncio.Semaphore(6)

        async def publish(job):
            async with limiter:
                try:
                    check = await asyncio.wait_for(probe(browser, job), timeout=38)
                except (asyncio.TimeoutError, Error) as exc:
                    check = dict(state="unknown", reason=type(exc).__name__)
                print(json.dumps({"id": job["id"], "check": check}, ensure_ascii=False), flush=True)
        try:
            if jobs is None:
                # Go owns the six slots. Keep contexts isolated per share.
                loop = asyncio.get_running_loop()
                running = set()
                while line := await loop.run_in_executor(None, sys.stdin.buffer.readline):
                    task = asyncio.create_task(publish(json.loads(line)))
                    running.add(task)
                    task.add_done_callback(running.discard)
                await asyncio.gather(*running)
            else:
                await asyncio.gather(*(publish(job) for job in jobs))
        finally:
            # Do not hold the next batch behind a stalled Chrome shutdown.
            try:
                await asyncio.wait_for(browser.close(), timeout=5)
            except asyncio.TimeoutError:
                pass


if __name__ == "__main__":
    asyncio.run(main(None if "--stream" in sys.argv else json.load(sys.stdin)))
