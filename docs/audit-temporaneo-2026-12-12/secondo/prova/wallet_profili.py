"""API locali, stesse fasi e scelte della schermata Wallet."""
from api import Client
from abbonamenti import account,subscription,cron,snap
import uuid,json,secrets

def wallet(c,scenario,mapping=None,align=True,all=False):
    tok='stabile-'+scenario+'-'+str(uuid.uuid4())
    def ask(step,**data):
        return c.p('/import/wallet/'+step,data)
    prep=ask('prepare',token=tok)
    before=prep['ledgy']['first'] if prep['ledgy']['count'] and not all else None
    accounts=[dict(id=r['id'],currency=r['currency'],name=r['name'],type=r['type'],target=(mapping or {}).get(r['id'],r['suggest'])) for r in prep['accounts']]
    start=ask('start',accounts=accounts,labels=[])
    selection={**start['accounts'],**{a['id']:'skip' for a in accounts if a['target']=='skip'}}
    page=ask('page',token=tok,offset=0,before=before,since=start['started_at'],accounts=selection,categories={})
    assert page['next'] is None
    if align:ask('finish',token=tok,align=start['accounts'])
    return dict(suggest=[a['suggest']=='new' and 'nuovo' or 'esistente' for a in prep['accounts']],before=before,insert=page['imported'],already=page['already'],**balances(c))
def balances(c):
    acc=c.g('/sync/full?table=accounts')['rows']
    vals=c.g('/bootstrap')['accounts']
    return dict(openings=sorted([a['name'],a['initial_balance'],'wallet:' in (a['external_id'] or '')] for a in acc),balance=sum(a['balance'] for a in vals),count=len(c.g('/transactions?limit=50')['items']))

def merge(kind):
    a=Client()
    g=Client()
    cred=dict(email='esempio-'+uuid.uuid4().hex+'@example.invalid',password=secrets.token_hex(18))
    a.p('/register',cred)
    if kind!='solo':account(a,'Viaggio')
    old=account(g,'Viaggio')
    before=wallet(g,'unione',{'uno':old})
    if kind=='solo':g.p('/login',{**cred,'choice':'replace'})
    elif kind!='ospite':g.p('/login',{**cred,'choice':'merge'})
    after=balances(g)
    again=wallet(g,'unione',all=kind=='tutti')
    print(json.dumps(dict(name='unione',kind=kind,before=before,after=after,again=again)),flush=True)

def partial(kind):
    c=Client()
    target=account(c,'Viaggio')
    before=wallet(c,'due',{'uno':target,'due':target})
    again=wallet(c,'due',{'due':'skip'} if kind!='includi' else {},align=kind!='senza_allineare',all=kind=='tutti')
    print(json.dumps(dict(name='parziale',kind=kind,before=before,again=again)),flush=True)

def auto():
    runs=[]
    for order in ['before','after']:
        c=Client()
        acc=account(c,'Viaggio')
        subscription(c,'Palestra Cedro',acc)
        if order=='before':wallet(c,'ricorrenza',{'uno':acc},align=False,all=True)
        runs.append((order,c,acc))
    cron()
    for order,c,acc in runs:
        if order=='after':wallet(c,'ricorrenza',{'uno':acc},align=False,all=True)
    cron()
    for order,c,acc in runs:
        print(json.dumps(dict(name='abbonamento',order=order,**snap(c))),flush=True)

if __name__=='__main__':
    for kind in ['normale','tutti','solo','ospite']:merge(kind)
    for kind in ['normale','tutti','senza_allineare','includi']:partial(kind)
    auto()
