"""Ordinary timeout of the 30-minute replay window, then a resend from a guest's moved device."""
from api import Client
from urllib.parse import urlparse
from datetime import datetime,timezone
import time,json,uuid,secrets,sys
minimum=float(sys.argv[1]) if len(sys.argv)>1 else 31
cases=[]
for merge,client_ref in [(False,False),(True,False),(True,True),(True,False)]:
    # In the last case the same receipt is forwarded again with a new delivery time.
    idx=len(cases)
    guest=Client()
    target=Client()
    cred=dict(email='prova-'+uuid.uuid4().hex+'@example.invalid',password=secrets.token_hex(18))
    target.p('/register',cred)
    p=urlparse(guest.p('/capture/devices',dict(name='Dispositivo di prova',platform='android',method='macrodroid'))['url']).path.removeprefix('/api')
    payload=dict(app='test.banca',title='Banca prova',text='Hai pagato 31,00 EUR presso Libreria Verde. RRN 118829910014',posted_at=datetime.now(timezone.utc).isoformat(timespec='seconds'))
    if client_ref:payload['ref']='notifica-sintetica-'+uuid.uuid4().hex
    status=guest.p(p,payload)
    assert status['status']=='created',status
    if merge:guest.p('/login',{**cred,'choice':'merge'})
    first=guest.g('/transactions?limit=10')['items']
    assert len(first)==1 and first[0]['amount']==-31000,first
    cases.append((idx,merge,client_ref,p,payload,guest))
start=time.monotonic()
print(json.dumps(dict(started=len(cases),window_minutes=minimum)),flush=True)
while time.monotonic()-start < minimum*60: time.sleep(min(20,minimum*60-(time.monotonic()-start)))
for idx,merge,client_ref,p,payload,c in cases:
    if idx==3:payload['posted_at']=datetime.now(timezone.utc).isoformat(timespec='seconds')
    retry=c.p(p,payload)
    rows=c.g('/transactions?limit=50')['items']
    print(json.dumps(dict(merged=merge,ref=client_ref,changed_forward_time=(idx==3),status=retry['status'],visible=len(rows),ledger=[(x['amount'],x['status'],bool(x.get('duplicate_of'))) for x in rows],balance=c.g('/bootstrap')['accounts'][0]['balance'])),flush=True)
