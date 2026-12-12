from api import Client
from urllib.parse import urlparse
import json
for amounts in [(80,12,12),(12,12,80),(80,12,13),(12,12,12)]:
 for same in [True,False]:
  c=Client()
  dev=c.p('/capture/devices',dict(name='Banche',platform='android',method='macrodroid'))
  path=urlparse(dev['url']).path.removeprefix('/api')
  results=[]
  for i in [0,1,2,2]:
   rrn='80120345678'+str(0 if same else i)
   place=['Cartoleria Riva','Farmacia Lago','Panificio Rosa'][i]
   posted=f'2026-12-0{2+i*3}T12:00:00+08:00'
   r=c.p(path,dict(title='Carta '+str(i),app='banca.'+str(i),text=f'Hai pagato {amounts[i]},00 EUR presso {place}. RRN {rrn}',posted_at=posted,ref='univoco-'+str(i)))
   results.append(r['status'])
  print(json.dumps(dict(amounts=amounts,sameRRN=same,status=results,expected=-sum(amounts)*1000,balance=c.g('/bootstrap')['accounts'][0]['balance'])),flush=True)
