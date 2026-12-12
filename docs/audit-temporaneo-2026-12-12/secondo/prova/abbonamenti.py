"""Ricorrenze, conto archiviato e addebiti a cavallo di un cambio di frequenza."""
from api import BASE,Client
from datetime import datetime,timedelta,timezone
from urllib.parse import urlparse
from urllib.request import urlopen
import uuid,json
today=datetime.now(timezone(timedelta(hours=8))).date()
def day(n=0):return (today+timedelta(days=n)).isoformat()
def cron():
    with urlopen(BASE+'/__scheduled?cron=0+1+*+*+*',timeout=120) as r:
        assert r.status==200
def account(c,name='Riserva',currency='EUR'):
    return c.p('/accounts',dict(name=name,currency=currency,initial_balance=0,client_id=uuid.uuid4().hex))['id']
def subscription(c,merchant,acc,period='month',every=1,anchor=None,auto=True):
    c.p('/recurring',dict(new=True,merchant=merchant,period=period,every=every,status='confirmed',amount_eur=-45000,amount=45000,currency='EUR',auto_add=auto,account_id=acc,next_date=anchor or day()))
    return c.g('/recurring?today='+day())['confirmed'][0]['id']
def payment(c,merchant,acc,kind='manual',amount=45):
    if kind=='manual':
        return c.p('/transactions',dict(account_id=acc,type='expense',merchant=merchant,amount=amount,currency='EUR',occurred_at=day()+' 09:00:00',client_id=uuid.uuid4().hex))['id']
    dev=c.p('/capture/devices',dict(name='Notifica di prova',method='macrodroid',platform='android'))
    path=urlparse(dev['url']).path.removeprefix('/api')
    return c.p(path,dict(app='test.banca',title='Banca Cedro',text=f'Hai pagato {amount},00 EUR presso '+merchant+'.',ref='unica',posted_at=datetime.now(timezone.utc).isoformat().replace('+00:00','Z')))['transaction_id']
def snap(c):
    b=c.g('/bootstrap')
    accounts={a['id']:a['name'] for a in b['accounts']}
    rows=c.g('/transactions?limit=60')['items']
    s=c.g('/stats?from='+day(-380)+'&to='+day(2))
    rec=c.g('/recurring?today='+day())['confirmed']
    return dict(rows=sorted([r['source'],r['amount'],r['status'],r['merchant'],accounts.get(r['account_id'])] for r in rows),balance=sum(a['balance'] for a in b['accounts']),spent=s['spent'],plans=[[r['period'],r['every'],r['next_date'],r['state']] for r in rec])
def archived():
    tests=[]
    for kind in ['manual','capture']:
        for arch in [False,True]:
            for order in ['before','after']:
                c=Client()
                primary=c.g('/bootstrap')['accounts'][0]['id']
                old=account(c)
                merchant='Palestra Cedro'
                subscription(c,merchant,old if arch else primary)
                if arch:c.put('/accounts/'+old,dict(archived=True))
                if order=='before':payment(c,merchant,primary,kind)
                tests.append((c,order,arch,primary,kind))
    cron()
    for c,order,arch,primary,kind in tests:
        if order=='after':payment(c,'Palestra Cedro',primary,kind)
    cron()
    for c,order,arch,primary,kind in tests:
        print(json.dumps(dict(name='archivio',archived=arch,order=order,kind=kind,**snap(c))),flush=True)
def pace():
    tests=[]
    for old,new in [('year','month'),('month','year'),('week','year'),('month','week')]:
        c=Client()
        p=c.g('/bootstrap')['accounts'][0]['id']
        mid=subscription(c,'Palestra Cedro',p,old,anchor=day(-8 if old!='week' else -6))
        tests.append((c,old,new,mid))
    cron()
    for c,old,new,mid in tests:
        before=snap(c)
        c.put('/recurring/'+mid,dict(period=new,every=1))
        print(json.dumps(dict(name='frequenza',old=old,new=new,before=before,after=snap(c))),flush=True)
    cron()
    for c,old,new,mid in tests:print(json.dumps(dict(name='frequenza dopo cron',old=old,new=new,after=snap(c))),flush=True)
if __name__=='__main__':
    archived()
    pace()
