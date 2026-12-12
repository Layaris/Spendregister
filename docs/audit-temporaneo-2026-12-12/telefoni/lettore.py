"""Two independently recognised expenses, merchant and amount depend on notification source."""
from api import Client
from urllib.parse import urlparse
from itertools import product
import json
for kind,reverse,same in product(['parser','titolo','controllo'],[False,True],[True,False]):
 c=Client()
 path=urlparse(c.p('/capture/devices',dict(name='Telefono',platform='android',method='macrodroid'))['url']).path.removeprefix('/api')
 c.p('/capture/parsers',dict(name='Carta Arancio',app='it.alfa.carte',pattern=r'POS: (?<amount>\d+) / (?<merchant>[^.]+)',default_currency='EUR'))
 messages=[dict(app='it.alfa.carte',title='Carta Arancio',text='Hai pagato 80,00 EUR presso Cartoleria Riva.'),dict(app='it.beta.carte',title='Carta Verde',text='Hai pagato 12,00 EUR presso Farmacia Lago.')]
 if kind=='parser':messages[0]['text']='POS: 80 / Cartoleria Riva.'
 if kind=='titolo':
  messages[0]['title']='Hai pagato 80,00 EUR presso Cartoleria Riva.'
  messages[0]['text']='Carta Arancio.'
 statuses=[]
 for i in ([1,0,1,0] if reverse else [0,1,0,1]):
  rrn='85201234789'+str(0 if same else i)
  req={**messages[i],'text':messages[i]['text']+' RRN '+rrn,'ref':'riferimento-'+str(i),'posted_at':f'2026-12-0{1+i*4}T15:00:00+08:00'}
  statuses.append(c.p(path,req)['status'])
 print(json.dumps(dict(kind=kind,reverse=reverse,sameRRN=same,status=statuses,balance=sum(a['balance'] for a in c.g('/bootstrap')['accounts']),expected=-92000)),flush=True)
