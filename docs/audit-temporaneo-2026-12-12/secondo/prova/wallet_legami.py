"""Due importazioni dello stesso conto prima dell'accesso oppure nelle due schede."""
from concurrent.futures import ThreadPoolExecutor
import threading,uuid,secrets,json
from api import Client
from abbonamenti import account
from wallet_profili import balances,wallet

def paired(rename):
    a,g=Client(),Client()
    cred=dict(email='doppia-'+uuid.uuid4().hex+'@example.invalid',password=secrets.token_hex(18))
    a.p('/register',cred)
    for c in [a,g]:
        wallet(c,'unione')
    if rename:
        key=next(x['id'] for x in a.g('/bootstrap')['accounts'] if x['name']=='Banca Cedro')
        a.put('/accounts/'+key,dict(name='Viaggio'))
    left=balances(a)
    right=balances(g)
    g.p('/login',{**cred,'choice':'merge'})
    after=balances(g)
    print(json.dumps(dict(name='doppia importazione',rename=rename,left=left,right=right,after=after)),flush=True)
def twin(i,kind):
    c=Client()
    target=[account(c,'Viaggio'),account(c,'Casa')]
    if kind=='nuovi':target=['new','new']
    prefix='/import/wallet/'
    token='stabile-unione-'+uuid.uuid4().hex
    prep=c.p(prefix+'prepare',dict(token=token))
    point=threading.Barrier(2) if kind!='serie' else None
    def begin(key):
        second=object.__new__(Client)
        second.cookie=c.cookie
        second.ip=c.ip
        if point:point.wait()
        out=second.call('POST',prefix+'start',dict(accounts=[dict(id=a['id'],name=a['name'],type=a['type'],currency=a['currency'],target=key) for a in prep['accounts']],labels=[]),expect=[200,409])
        return second.status,out
    if point:
        with ThreadPoolExecutor(max_workers=2) as pool:results=list(pool.map(begin,target))
    else:results=list(map(begin,target))
    for status,result in results:
        if status!=200:continue
        c.p(prefix+'page',dict(token=token,since=result['started_at'],offset=0,before=None,accounts=result['accounts'],categories={}))
        c.p(prefix+'finish',dict(token=token,align=result['accounts']))
    b=balances(c)
    print(json.dumps(dict(name='schede',i=i,kind=kind,starts=[x[0] for x in results],**b)),flush=True)
if __name__=='__main__':
    for rename in [False,True]:paired(rename)
    for kind,n in [('serie',1),('nuovi',3),('esistenti',12)]:
        for i in range(n):twin(i,kind)
