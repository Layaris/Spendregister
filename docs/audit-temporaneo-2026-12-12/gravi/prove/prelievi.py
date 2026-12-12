from gemelle import capture,Client
import uuid,secrets,json

msg='Cash withdrawal 80.00 EUR ATM CENTRO RRN 900100200300'
def bank(c):
    key=c.g('/bootstrap')['accounts'][0]['id']
    c.put('/accounts/'+key,dict(archived=True))
    c.p('/accounts',dict(name='Banca Alfa',currency='EUR',initial_balance=0))
def summary(c):
    return dict(balances={a['name']:a['balance'] for a in c.g('/bootstrap')['accounts']},rows=[[r['amount'],r['status'],bool(r.get('duplicate_of'))] for r in c.g('/transactions?limit=50')['items']])
for mode in ('merge','single','distinct'):
    c=Client()
    creds=dict(email='atm-'+uuid.uuid4().hex+'@example.invalid',password=secrets.token_hex(18))
    c.p('/register',creds)
    bank(c)
    capture(c,msg,'banca.alfa',2,False)
    before=summary(c)
    if mode=='single':
        path=c.p('/capture/devices',dict(name='Secondo',platform='android',method='macrodroid'))['url'].split('/api')[1]
        assert c.p(path,dict(app='banca.alfa',title='Banca',text=msg,posted_at='2026-12-02T12:00:00+08:00'))['status']=='duplicate'
        after=summary(c)
    else:
        g=Client()
        bank(g)
        capture(g,msg if mode=='merge' else msg.replace('300','301'),'banca.alfa',2,False)
        assert before['balances']==summary(g)['balances']
        g.p('/login',{**creds,'choice':'merge'})
        after=summary(g)
    print(json.dumps(dict(test=mode,before=before,after=after)))
