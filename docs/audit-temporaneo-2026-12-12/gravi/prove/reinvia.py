from api import Client
from urllib.parse import urlparse
from datetime import datetime,timezone,timedelta
import time,json,uuid,secrets,sys

def moment(offset=0):
    return (datetime.now(timezone.utc)-timedelta(days=offset)).isoformat(timespec='seconds')

cases=[]
for transition in ('guest','merge','replace'):
    for stable in (False,True):
        for variant in ('money','shop'):
            guest=Client()
            cred=dict(email='sintesi-'+uuid.uuid4().hex+'@example.invalid',password=secrets.token_hex(18))
            if transition!='guest':
                target=Client()
                target.p('/register',cred)
            path=urlparse(guest.p('/capture/devices',dict(name='Prova',platform='android',method='macrodroid'))['url']).path.removeprefix('/api')
            value=31 if variant=='shop' else 19
            first=dict(app='test.banca.alfa',title='Banca Alfa',text='Hai pagato 31,00 EUR presso Cartoleria Riva. RRN 900100200300',posted_at=moment(4))
            second=dict(app='test.banca.beta',title='Banca Beta',text=f'Hai pagato {value},00 EUR presso Libreria Verde. RRN 900100200300',posted_at=moment())
            if stable:
                first['ref']='primo'
                second['ref']='secondo'
            states=[guest.p(path,p)['status'] for p in [first,second]]
            if transition!='guest':
                guest.p('/login',{**cred,'choice':transition})
            expected=-(31+value)*1000
            assert sum(a['balance'] for a in guest.g('/bootstrap')['accounts'])==expected,states
            cases.append((guest,path,second,transition,stable,variant,expected))
minutes=int(sys.argv[1]) if len(sys.argv)>1 else 31
print(json.dumps(dict(cases=len(cases),started=moment(),minutes=minutes)),flush=True)
time.sleep(minutes*60)
for c,path,second,transition,stable,variant,expected in cases:
    second['posted_at']=moment()
    status=c.p(path,second)['status']
    rows=c.g('/transactions?limit=100')['items']
    balance=sum(a['balance'] for a in c.g('/bootstrap')['accounts'])
    print(json.dumps(dict(transition=transition,stable=stable,variant=variant,expected=expected,balance=balance,states=[x['status'] for x in rows],status=status,finished=moment())),flush=True)
