from api import Client
from urllib.parse import urlparse
from datetime import datetime,timezone,timedelta
import time,json,uuid,secrets,sys

def moment(offset=0):
    return (datetime.now(timezone.utc)-timedelta(days=offset)).isoformat(timespec='seconds')

cases=[]
for transition in ('guest','merge','replace'):
    for stable in (False,True):
        for variant in ('pending',):
            guest=Client()
            cred=dict(email='sintesi-'+uuid.uuid4().hex+'@example.invalid',password=secrets.token_hex(18))
            if transition!='guest':
                target=Client()
                target.p('/register',cred)
            path=urlparse(guest.p('/capture/devices',dict(name='Prova',platform='android',method='macrodroid'))['url']).path.removeprefix('/api')
            value=80
            first=dict(app='test.banca.alfa',title='Banca Alfa',text='Your card payment of 80.00 EUR at Tech Store is pending. RRN 805300192745',posted_at=moment(4))
            second=dict(app='test.banca.alfa',title='Banca Alfa',text=f'Card payment of 80.00 EUR at Tech Store completed. RRN 805300192745',posted_at=moment())
            if stable:
                first['ref']='primo'
                second['ref']='secondo'
            states=[guest.p(path,p)['status'] for p in [first,second]]
            if transition!='guest':
                guest.p('/login',{**cred,'choice':transition})
            expected=-(value)*1000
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
