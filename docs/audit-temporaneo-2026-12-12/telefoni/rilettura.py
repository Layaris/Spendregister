from api import Client
from urllib.parse import urlparse
from concurrent.futures import ThreadPoolExecutor
import json,threading
for mode in ['singolo','sequenza','simultaneo','simultaneo','simultaneo','conferma','conferma_poi_rilettura']:
 c=Client()
 path=urlparse(c.p('/capture/devices',dict(name='Telefono',platform='android',method='macrodroid'))['url']).path.removeprefix('/api')
 req=dict(app='it.alfa.carte',title='Carta Arancio',text='POS: 80 / Cartoleria Riva. RRN 123456789422',ref='id-1',posted_at='2026-12-05T12:00:00+08:00')
 first=c.p(path,req)
 assert first['status']=='unrecognized'
 if mode.startswith('conferma'):
  second=c.p(path,{**req,'text':'Hai pagato 80,00 EUR presso Cartoleria Riva. RRN 123456789422','ref':'id-2'})
  assert second['status']=='created'
 c.p('/capture/parsers',dict(name='Carta Arancio',app='it.alfa.carte',pattern=r'POS: (?<amount>\d+) / (?<merchant>[^.]+)',default_currency='EUR'))
 retry='/capture/captures/'+first['capture_id']+'/retry'
 barrier=threading.Barrier(2)
 def repeat(i):
  if mode=='simultaneo':barrier.wait(timeout=10)
  res=c.call('POST',retry,{},expect=[200,400,409,500])
  return res.get('status',res.get('error'))
 if mode=='simultaneo':
  with ThreadPoolExecutor(max_workers=2) as pool:statuses=list(pool.map(repeat,range(2)))
 else:statuses=[repeat(i) for i in range(2 if mode=='sequenza' else 0 if mode=='conferma' else 1)]
 tx=c.g('/transactions?limit=20')['items']
 print(json.dumps(dict(mode=mode,retries=statuses,rows=len(tx),uniqueCaptureIds=len(set(r.get('capture_id') for r in tx)),balance=sum(a['balance'] for a in c.g('/bootstrap')['accounts']),expected=-80000)),flush=True)
