from api import Client
from urllib.parse import urlparse
import json
for body in ['Your refund of EUR 28.50 is being processed.', 'Your refund of EUR 28.50 is pending.', 'Your refund of EUR 28.50 is complete.', 'Your refund of EUR 28.50 was declined.']:
 for same in [True,False]:
  c=Client()
  path=urlparse(c.p('/capture/devices',dict(name='Test',platform='android',method='macrodroid'))['url']).path.removeprefix('/api')
  records=[]
  for i,msg in enumerate([body,'Your refund of EUR 28.50 was declined.']):
   rrn=' RRN 12763458945'+str(0 if same else i)
   status=c.p(path,dict(app='com.test.bank',title='Banca Demo',text=msg+rrn,posted_at=f'2026-12-0{5+i}T12:00:00+08:00',ref='richiesta-'+str(i)))['status']
   records.append([status,sum(a['balance'] for a in c.g('/bootstrap')['accounts'])])
  print(json.dumps(dict(first=body,sameRRN=same,history=records)))
