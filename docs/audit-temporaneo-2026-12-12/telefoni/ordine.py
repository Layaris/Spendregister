from api import Client
from urllib.parse import urlparse
from itertools import permutations
import json
for distinct in [False, True]:
 for order in permutations(range(3)):
  c=Client()
  device=c.p('/capture/devices',dict(name='Android 16',platform='android',method='macrodroid'))
  path=urlparse(device['url']).path.removeprefix('/api')
  rows=[]
  for i,eur in enumerate([80,12,12]):
   name=['Cartoleria Riva','Farmacia Lago','Panificio Rosa'][i]
   reference=900100200300+(i if distinct else 0)
   rows.append(dict(title='Banca '+str(i),app='it.demo.banca'+str(i),text=f'Hai pagato {eur},00 EUR presso {name}. RRN {reference}',posted_at=f'2026-12-0{2+i*3}T12:00:00+08:00',ref='archivio-'+str(i)))
  status=[c.p(path,rows[i])['status'] for i in order*2]
  amounts=sorted(t['amount'] for t in c.g('/transactions?limit=10')['items'])
  print(json.dumps(dict(distinctRRN=distinct,order=order,first=status[:3],replay=status[3:],amounts=amounts,balance=c.g('/bootstrap')['accounts'][0]['balance'],expected=-104000)),flush=True)
