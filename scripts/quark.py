"""Read public Quark listings only. Input/output are JSON; no account state or downloads."""
import asyncio
import json
import os
import re
import sys
from playwright.async_api import async_playwright, Error

ROWS = "tr[data-row-key] .filename-text"
WAIT = r"""() => document.querySelector('tr[data-row-key] .filename-text') ||
 /分享地址已失效|该分享已被取消|分享已过期|请输入提取码|分享不存在/.test(document.body.innerText)"""
READ = r"""nodes => nodes.map(n => {
  const td = n.closest('tr').querySelectorAll('td');
  return {name:n.title || n.innerText, size:td[td.length-2].innerText.trim(),
          modified:td[td.length-1].innerText.trim()};
})"""

async def inspect(browser, sid):
    page = await browser.new_page(locale="zh-CN", accept_downloads=False)
    page.set_default_timeout(12000)
    try:
        await page.goto('https://pan.quark.cn/s/' + sid, wait_until='domcontentloaded', timeout=18000)
        await page.wait_for_function(WAIT)
        rows = await page.locator(ROWS).evaluate_all(READ)
        if not rows:
            text = await page.locator('body').inner_text()
            if '请输入提取码' in text:
                return dict(state="locked")
            if re.search("分享地址已失效|该分享已被取消|分享已过期|分享不存在", text):
                return dict(state="expired")
            return dict(state="unknown")
        folder = ""
        # Follow a single unambiguous branch. Do not click files or crawl collections.
        for depth in range(3):
            folders=[i for i,row in enumerate(rows) if re.fullmatch(r'\d+\s*项',row["size"])]
            if len(rows)==1 and folders:
                index=0
            elif folders and len(folders)==len(rows):
                likely=[i for i in folders if re.search(r'pdf|epub|电子书|正片',rows[i]['name'],re.I)]
                if len(likely)!=1:
                    break
                index=likely[0]
            else:
                break
            key=await page.locator("tr[data-row-key]").nth(index).get_attribute("data-row-key")
            if not key:
                break
            folder=(folder+' / ' if folder else '') + rows[index]["name"]
            await page.wait_for_timeout(900)
            close=page.locator("button.ant-modal-close:visible").first
            if await close.count():
                await close.click(timeout=2000)
            await page.locator(ROWS).nth(index).click(timeout=4500)
            await page.wait_for_function(
                r"""key => document.querySelector('tr[data-row-key] .filename-text') &&
                    !Array.from(document.querySelectorAll('tr[data-row-key]')).some(n=>n.dataset.rowKey===key)""",
                arg=key)
            rows=await page.locator(ROWS).evaluate_all(READ)
        return dict(state="listed",folder=folder,files=rows[:80])
    finally:
        await page.close()

async def main(ids):
    assert len(ids)<=16 and all(re.fullmatch('[A-Za-z0-9_-]{6,64}',s) for s in ids)
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(channel=os.getenv('CHROME_CHANNEL','chrome') or None)
        limiter=asyncio.Semaphore(3)
        async def probe(sid):
            for n in range(2):
                try:
                    async with limiter:
                        result=await inspect(browser,sid)
                    return result
                except Error as exc:
                    if n:
                        return dict(state="unknown", reason=type(exc).__name__)
                    await asyncio.sleep(1)
        async def publish(sid):
            result = await probe(sid)
            print(json.dumps({"id": sid, "check": result}, ensure_ascii=False), flush=True)

        try:
            await asyncio.gather(*(publish(sid) for sid in ids))
        finally:
            await browser.close()

if __name__=="__main__":
    asyncio.run(main(json.load(sys.stdin)))

