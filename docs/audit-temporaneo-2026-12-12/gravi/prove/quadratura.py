"""Quadrature su movimenti ordinari sintetici. Tassi locali fissi, importi scelti senza frazioni di centesimo."""
from api import Client
from random import Random
import json,uuid,os,time,sys
r=Random(125129)
steps=int(sys.argv[1]) if len(sys.argv)>1 else 180
c=Client()
acc=[c.g('/bootstrap')['accounts'][0]['id']]
for name in ['Giorno','Riserva','Trasferte']:
    acc.append(c.p('/accounts',dict(name=name,currency='EUR',initial_balance=0))['id'])
cats={kind:[x['id'] for x in c.g('/bootstrap')['categories'] if x['kind']==kind and x.get('parent_id')] for kind in ('expense','income')}
# Coppie (importo da inviare, millesimi EUR attesi) per un'unità.
rates={'EUR':(1,1000),'USD':(1,900),'SGD':(1,700),'IDR':(2000,100)}
record={}
counts={}
checks=0
def check(i,op):
    global checks
    checks+=1
    got=[next(a['balance'] for a in snapshot['accounts'] if a['id']==k) for k in acc]
    expected=[sum(rates[cur][1]*n*sign for (a,cur,n,sign) in record.values() if a==k) for k in acc]
    stats=c.g('/stats?from=2026-12-01&to=2026-12-31')
    flow=[sum(rates[cur][1]*n for (a,cur,n,sign) in record.values() if sign==s) for s in (-1,1)]
    summary=dict(step=i,action=op,rows=len(record),expected=expected,balances=got,spent_income=flow,stats=[stats['spent'],stats['income']])
    ok=expected==got and summary['spent_income']==summary['stats']
    if not ok or i%10==0 or i==steps: print(json.dumps(summary),flush=True)
    assert ok,'Quadratura mancata'
for i in range(1,steps+1):
    op=r.choice(['create','move','edit','type','split','delete','currency','retry','create','create']) if len(record)>1 else 'create'
    counts[op]=counts.get(op,0)+1
    if op in ['create','retry']:
        currency=r.choice(list(rates))
        n=r.randint(3,99)
        kind=r.choice(['expense','income'])
        a=r.choice(acc)
        b=dict(amount=rates[currency][0]*n,currency=currency,type=kind,account_id=a,client_id=uuid.uuid4().hex,merchant=f'Giornale {i}',occurred_at='2026-12-%02d 10:00:00'%r.randint(1,11))
        tx=c.p('/transactions',b)['id']
        if op=='retry':
            assert c.p('/transactions',b)['id']==tx
        record[tx]=(a,currency,n,1 if kind=='income' else -1)
    else:
        tx=r.choice(list(record))
        a,cur,n,sign=record[tx]
        path='/transactions/'+tx
        if op=='move':
            a=r.choice(acc)
            c.put(path,dict(account_id=a))
        elif op=='edit':
            n=r.randint(3,99)
            c.put(path,dict(amount=n*rates[cur][0]))
        elif op=='currency':
            cur=r.choice(list(rates))
            c.put(path,dict(currency=cur,amount=n*rates[cur][0]))
        elif op=='type':
            sign=-sign
            kind='income' if sign>0 else 'expense'
            c.put(path,dict(type=kind,category_id=cats[kind][0] if cats[kind] else None))
        elif op=='split':
            kind='income' if sign>0 else 'expense'
            cs=cats[kind]
            parts=[dict(amount=k*rates[cur][0],category_id=cs[j%len(cs)] if cs else None) for j,k in enumerate([1,1,n-2])]
            ids=c.p(path+'/split',dict(parts=parts))['ids']
            snapshot=c.g('/bootstrap')
            check(i,'split')
            c.p('/transactions/'+ids[-1]+'/unsplit',{})
        elif op=='delete':
            c.d(path)
            del record[tx]
        if op!='delete':record[tx]=(a,cur,n,sign)
    snapshot=c.g('/bootstrap')
    check(i,op)
    time.sleep(float(os.environ.get('PAUSA','0.5')))
print(json.dumps(dict(actions=counts,checks=checks)))
