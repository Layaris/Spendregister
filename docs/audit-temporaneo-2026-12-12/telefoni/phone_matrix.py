"""Normal redelivery of identical synthetic receipts for the three supported wire formats."""
from api import Client,BASE
from urllib.request import Request,urlopen
from urllib.parse import urlparse
import datetime as dt,json,random,time,collections,concurrent.futures
def send(path,raw):
    q=Request(BASE+path,data=raw.encode(),headers={'content-type':'text/plain'})
    with urlopen(q,timeout=60) as r:return json.load(r)
def run(v,count,seed):
    c=Client()
    path=urlparse(c.p('/capture/devices',dict(name='Telefono '+v,platform='android' if v=='md2' else 'ios',method='macrodroid' if v=='md2' else 'shortcut'))['url']).path
    seq=list(range(1,count+1));r=random.Random(seed)
    raw=[]
    for ix in seq:
        t=(dt.datetime(2026,11,1,8,tzinfo=dt.timezone.utc)+dt.timedelta(hours=ix*8)).isoformat(timespec='seconds')
        ref=f'evento-{seed}-{ix:04d}'
        m=f'Hai pagato {ix},00 EUR presso Esercizio {ix}.'
        raw.append('ledgy-md2\ntest.app.banca\nBanca Demo\n'+ref+'\n'+t+'\n'+m if v=='md2' else '=====LEDGY=====\nledgy-q1\n'+ref+'\n'+t+'\nBanca Demo\n'+m+'\n')
    counter=collections.Counter()
    if v=='md2':
        reqs=raw+raw+raw
        r.shuffle(reqs)
        with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
            for o in pool.map(lambda body:send(path,body),reqs):counter[o.get('status')]+=1
    else:
        # Replay the same acknowledged file as when the network loses the response.
        for i in range(2):
            o=send(path+'/batch?v='+v,''.join(raw))
            assert o['count']==count,(v,count,o)
            if v=='8':assert o['keep']=='' and len(o['refs'])==count
            counter['batch_ok']+=1
        # Valid entries were taken; one empty fragment is counted separately.
        broken='=====LEDGY=====\nledgy-q1\nparziale\n2026-11-01\nBanca\n'
        o=send(path+'/batch?v='+v,''.join(raw)+broken)
        assert o.get('count')==count and o.get('unreadable')==1
        if v=='8':assert o['keep']=='' and len(o['refs'])==count
    for i in range(max(10,count*2)):
        c.g('/bootstrap')
        tx=c.g('/transactions?limit=500')['items']
        if len(tx)>=count:break
        time.sleep(.12)
    # Multiple polls after reaching the target ensure queued replays have time to drain.
    for i in range(max(5,count//2)):
        c.g('/bootstrap')
        time.sleep(.08)
    tx=c.g('/transactions?limit=500')['items']
    expect=[-i*1000 for i in seq]
    balance=c.g('/bootstrap')['accounts'][0]['balance']
    ok=sorted(x['amount'] for x in tx)==sorted(expect) and balance==sum(expect)
    print(json.dumps(dict(format=v,events=count,received=counter,visible=len(tx),balance=balance,expected=sum(expect),match=ok)),flush=True)
for v in ('md2','7','8'):
    for j,n in enumerate((1,5,6,19,51)):
        run(v,n,147+j)
