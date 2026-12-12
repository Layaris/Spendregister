"""Confronta giorno contabile, saldo e correzioni in quattro valute. Ogni unità vale 63 euro con FX_FIXED."""
from api import Client
from datetime import datetime,timezone,timedelta
import time,json,uuid,sys
units={'EUR':63,'USD':70,'SGD':90,'IDR':1260000}
today=datetime.now(timezone(timedelta(hours=8))).date()
def day(shift):
    return (today+timedelta(days=shift)).isoformat()
def check(base,paid,kind):
    unit=units[base]
    txunit=units[paid]
    sign=1 if kind=='income' else -1
    c=Client()
    account=c.p('/accounts',dict(name='Viaggio',currency=base,initial_balance=5*unit,client_id=uuid.uuid4().hex))['id']
    def tx(n,dayoffset):
        return c.p('/transactions',dict(type=kind,amount=n*txunit,currency=paid,account_id=account,client_id=uuid.uuid4().hex,merchant='Esempio '+str(n),occurred_at=day(dayoffset)+' 10:00:00'))['id']
    def balances():
        a=next(a for a in c.g('/bootstrap')['accounts'] if a['id']==account)
        return [a['balance'],a['balance_eur']]
    def flow(last):
        data=c.g('/stats?from='+day(-2)+'&to='+day(last))
        return [data['spent'],data['income']]
    def adjust():
        c.p('/accounts/'+account+'/adjust',dict(balance=8*unit,currency=base))
    tx(2,-1)
    future=tx(1,1)
    adjust()
    adjust()
    first=balances()
    current=flow(1)
    all_time=flow(2)
    c.put('/transactions/'+future,dict(occurred_at=day(-1)+' 14:00:00'))
    adjust()
    adjust()
    after=balances()
    values=sorted([t['amount'] for t in c.g('/transactions?limit=50')['items'] if t['source']=='adjustment'])
    results=dict(base=base,paid=paid,kind=kind,first=first,current=current,all_time=all_time,after=after,adjustments=values)
    print(json.dumps(results),flush=True)
    assert first==[(8+sign)*unit*1000,(8+sign)*63000],results
    assert current==([126000,0] if sign<0 else [0,126000]),results
    assert all_time==([189000,0] if sign<0 else [0,189000]),results
    assert after==[8000*unit,504000],results
    assert values==sorted([(3-2*sign)*unit*1000,-sign*unit*1000]),results
for base in units:
    for paid in units:
        for kind in ('expense','income'):
            check(base,paid,kind)
            time.sleep(2)
