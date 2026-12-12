"""Rotate the address only after old and prototype iPhone responses acknowledge the whole file."""
import json,time
from urllib.parse import urlparse
from urllib.request import Request,urlopen
from api import BASE,Client
for version in [7,8]:
    for size in [5,6,24,51]:
        for rotate in [False,True]:
            c=Client(); dev=c.p('/capture/devices',dict(name='Comando prova',platform='ios',method='shortcut'))
            path=urlparse(dev['url']).path+'/batch?v='+str(version)
            parts=[f"=====LEDGY=====\nledgy-q1\nR-{i}\n2026-12-05T{i%14+8:02d}:00:00+08:00\nBanca Demo\nHai pagato {i},00 EUR presso Negozio {i}.\n" for i in range(1,size+1)]
            with urlopen(Request(BASE+path,data=''.join(parts).encode(),headers={'Content-Type':'text/plain'}),timeout=60) as r:ack=json.load(r)
            assert ack['count']==size
            if rotate:c.p('/capture/devices/'+dev['id']+'/token',{})
            for i in range(4+size//3):
                c.g('/bootstrap')
                time.sleep(.15)
            rows=c.g('/transactions?limit=150')['items']
            print(json.dumps(dict(version=version,size=size,rotate=rotate,ack=ack['count'],references=len(ack['refs']) if 'refs' in ack else None,keepLength=len(ack['keep']) if 'keep' in ack else None,count=len(rows),actual=c.g('/bootstrap')['accounts'][0]['balance'],expected=-sum(range(1,size+1))*1000)),flush=True)
