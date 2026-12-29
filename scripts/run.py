"""Run real requests against the local backend. No third-party Python dependencies."""
import concurrent.futures
import json
import pathlib
import sys
import urllib.request

out=pathlib.Path('reports')
out.mkdir(exist_ok=True)
def run(case):
    key=case.pop('id')
    case.pop('target')
    case.pop('expected',None)
    case['verify']=True
    req=urllib.request.Request('http://127.0.0.1:18770/search',data=json.dumps(case).encode(),
                               headers={'Content-Type':'application/json'})
    with urllib.request.urlopen(req,timeout=155) as r:
        result=json.load(r)
    (out/(key+'.json')).write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n')
    print(key,result['ms'],result['raw'],result['verified_groups'],
          [(x['source'],x.get('error',x['count'])) for x in result['sources']],
          [x['state'] for x in result['items']],flush=True)

if __name__=='__main__':
    cases=json.loads(pathlib.Path('testdata/cases.json').read_text())
    cases.append(dict(id="film-title-only",target="file_match",kind="film",channel="quark",q=cases[0]["q"]))
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        list(pool.map(run,[c for c in cases if len(sys.argv)==1 or c['id'] in sys.argv[1:]]))

