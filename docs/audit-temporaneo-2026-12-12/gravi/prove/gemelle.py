"""One receipt in two profiles, merged by normal account login."""
import json,secrets,uuid
from urllib.parse import urlparse
from api import Client

def capture(c,text,app,day,split):
    dev=c.p('/capture/devices',dict(name='Sintetico',platform='android',method='macrodroid'))
    path=urlparse(dev['url']).path.removeprefix('/api')
    response=c.p(path,dict(app=app,title='Banca',text=text,posted_at=f'2026-12-{day:02}T12:00:00+08:00'))
    assert response['status'] in ('created','review'),response['status']
    if split:
        cats=[x for x in c.g('/bootstrap')['categories'] if x['kind']=='expense' and x['parent_id']]
        c.p('/transactions/'+response['transaction_id']+'/split',dict(parts=[dict(amount=v,category_id=cats[i]['id']) for i,v in enumerate((60,20))]))

def run(which):
    c=Client()
    guest=Client()
    cred=dict(email='profili-'+uuid.uuid4().hex+'@example.invalid',password=secrets.token_hex(18))
    c.p('/register',cred)
    rrn=' RRN 900100200300'
    text='Hai pagato 80,00 EUR presso Cartoleria Riva.'
    capture(c,text+rrn,'app.alfa',2,which in ('first','both'))
    other='Hai pagato 12,00 EUR presso Farmacia Lago.' if which=='other_amount' else 'Hai pagato 80,00 EUR presso Farmacia Lago.' if which in ('other_shop','control') else text
    capture(guest,other+(rrn if which!='control' else ' RRN 900100200301'),'app.beta' if which in ('other_shop','other_amount','control') else 'app.alfa',9 if other!=text else 2,which in ('last','both'))
    guest.p('/login',{**cred,'choice':'merge'})
    rows=guest.g('/transactions?limit=50')['items']
    print(json.dumps(dict(test=which,accounts=[a['balance'] for a in guest.g('/bootstrap')['accounts']],rows=[[r['amount'],r['status'],bool(r.get('duplicate_of'))] for r in rows])),flush=True)
if __name__=='__main__':
    for variant in ['same','first','last','both','other_amount','other_shop','control']:
        run(variant)
