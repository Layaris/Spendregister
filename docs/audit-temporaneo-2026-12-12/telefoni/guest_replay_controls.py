"""Replay with changed forwarding time after 31 real minutes, including profile transitions."""
from urllib.parse import urlparse
from datetime import datetime,timezone
from api import Client
import uuid,secrets,sys,time,json
minutes=float(sys.argv[1]) if len(sys.argv)>1 else 31
def moment():return datetime.now(timezone.utc).isoformat(timespec='seconds')
cases=[]
for transition in ('guest','register','merge','replace'):
    for ref in (False,True):
        guest=Client()
        cred=dict(email='essai-'+uuid.uuid4().hex+'@example.invalid',password=secrets.token_hex(18))
        if transition in ['merge','replace']:
            target=Client()
            target.p('/register',cred)
        path=urlparse(guest.p('/capture/devices',{'name':'Telefono di prova','platform':'android','method':'macrodroid'})['url']).path.removeprefix('/api')
        payload=dict(app='test.banca',title='Banca prova',text='Hai pagato 19,00 EUR presso Libreria Blu. RRN 125210020014',posted_at=moment())
        if ref:payload['ref']='synthetic-'+uuid.uuid4().hex
        assert guest.p(path,payload)['status']=='created'
        if transition=='register':guest.p('/register',{**cred,'choice':'keep'})
        elif transition in ['merge','replace']:guest.p('/login',{**cred,'choice':transition})
        assert sum(a['balance'] for a in guest.g('/bootstrap')['accounts'])==-19000
        cases.append((guest,path,payload,transition,ref))
print(json.dumps(dict(waitMinutes=minutes,cases=len(cases))),flush=True)
time.sleep(minutes*60)
for guest,path,payload,transition,ref in cases:
    payload['posted_at']=moment()
    status=guest.p(path,payload)['status']
    rows=guest.g('/transactions?limit=50')['items']
    print(json.dumps(dict(transition=transition,stableRef=ref,status=status,count=len(rows),balance=sum(a['balance'] for a in guest.g('/bootstrap')['accounts']))),flush=True)
