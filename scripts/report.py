"""Recompute coverage from saved HTTP results without touching any upstream."""
import json
from pathlib import Path


def load(path):
    return json.loads(Path(path).read_text())

cases=load("testdata/cases.json")
doc=["# 实测结果", "", "以下按每道题预先指定的证据计分。只要一个实时来源满足目标即命中，已知链接单独核验。元数据和文件清单不计作下载成功。", "",
     "|需求|证据|实时 URL|满足目标的实时 URL|目标命中|发现 / 总耗时（秒）|",
     "|---|---|---:|---:|---|---:|"]
hits=positives=0
failures=[]
for case in cases:
    result=load("reports/"+case["id"]+".json")
    assert result['query']['q']==case['q'] and result["query"].get("channel")==case.get("channel")
    assert result["query"]["verify"]
    live=[i for i in result["items"] if i["sources"]!=["reference"]]
    assert len(live)==result["live_urls"]
    errors=[s for s in result["sources"] if s.get("error")]
    for s in errors:
        failures.append(f"- {case['id']} / {s['source']} · {s['error']}")
    good=[i for i in live if i["state"]==case["target"] and case.get('expected','') in i["url"]]
    if case["target"]=="none":
        verdict="负例通过" if not live and not errors else "需复核"
    else:
        positives+=1
        hits+=bool(good)
        verdict="是" if good else "否"
    name=case["q"]+(" · 夸克" if case.get("channel") else "")
    doc.append(f"|[{name}]({case['id']}.json)|{case['target']}|{len(live)}|{len(good)}|{verdict}|{result['discovery_ms']/1000:.2f} / {result['ms']/1000:.2f}|")
doc.extend(["",f"正例命中 **{hits}/{positives}**。正文中的 URL 数尚未合并镜像。负例只检查有无误报。样本经过定向选择，不代表互联网整体覆盖率。","",
            "## 电影 · 发现与复核", ""])
r=load("reports/film.json")
refpath = Path("testdata/reference.json")
ref = set(load(refpath)[0]["ids"]) if refpath.is_file() else set()
recalled={i["url"].split("/")[-1] for i in r["items"] if i["sources"]!=["reference"]} & ref
doc.extend([f"查询于 {r['at']}。按上轮 {len(ref)} 条分享 ID 计算，实时找回 {len(recalled)} 条，分母包含失效链接。这一指标只衡量检索，不能代替有效文件命中率。" if ref else "未载入本地历史样本，仅统计本次检索结果。",
            f"实时满足片名与文件类型的候选合并疑似镜像后为 {r['live_verified_groups']} 组，加入历史链接复核后为 {r['verified_groups']} 组。", "",
            "|检索路径|返回记录|独立增量 ID¹|满足文件名与类型|","|---|---:|---:|---:|"])
names={s["source"] for s in r["sources"]}-{"reference"}
for source in r["sources"]:
    name=source["source"]
    if name=="reference":
        continue
    rows=[i for i in r["items"] if name in i["sources"]]
    exclusive=sum(len(names.intersection(i["sources"]))==1 for i in rows)
    doc.append(f"|{name}|{source['count']}|{exclusive}|{sum(i['state']=='file_match' for i in rows)}|")
doc.extend(["","¹ 仅该实时路径返回的分享 ID，可能已失效。频道和插件可指向同一上游。","",
            "|分享 ID|来源|状态|可见文件|","|---|---|---|"])
for i in r["items"]:
    files="、".join(f["name"]+" "+f["size"] for f in i.get("files",[])).replace("|","/").replace("\n"," ")
    doc.append(f"|{i['url'].split('/')[-1]}|{', '.join(i['sources'])}|{i['state']}|{files or '—'}|")
control=load("reports/film-title-only.json")
doc.extend(["","## 仅中文片名的对照","",
    f"[不加别名、不传历史链接](film-title-only.json)时，{control['raw']} 条记录合并为 {control['live_urls']} 个实时分享，{control['live_verified_groups']} 组文件通过名称与类型匹配。用时 {control['ms']/1000:.2f} 秒。该对照不纳入正例分母。"])
doc.extend(["","## 来源异常","",*(failures or ["本轮各适配器未返回请求异常。聚合服务内部的上游故障不一定会透传。"]),"",
            "原始 JSON 保留每条证据与时间。状态定义、匹配方式和复跑步骤见 [README](../README.md)。"])
Path("reports/summary.md").write_text("\n".join(doc)+"\n")
print("\n".join(doc[:29]))

