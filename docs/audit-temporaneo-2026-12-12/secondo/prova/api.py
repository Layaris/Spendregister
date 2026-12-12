"""Local audit only. Account data generated at runtime. Zero production requests."""
import json, urllib.request as url, urllib.error as err, urllib.parse, os, pathlib, random
BASE=os.environ.get('LEDGY_LOCAL','http://localhost:21345')
if urllib.parse.urlparse(BASE).hostname not in ('localhost','127.0.0.1','::1'): raise ValueError('Local server required')
class Client:
    def __init__(self):
        self.cookie=''
        self.ip='10.246.'+str(random.randint(1,245))+'.'+str(random.randint(1,245))
        self.call('POST','/guest',{})
    def call(self, method, path, body=None, expect=None):
        req=url.Request(BASE+'/api'+path, method=method,data=None if body is None else json.dumps(body).encode(),headers={'CF-Connecting-IP':self.ip,'Origin':BASE,'Cookie':self.cookie,'content-type':'application/json'})
        try: res=url.urlopen(req,timeout=int(os.getenv('AUDIT_HTTP_TIMEOUT','30')))
        except err.HTTPError as e: res=e
        with res:
            raw=res.read()
            ck=res.headers.get('Set-Cookie')
            if ck:self.cookie=ck.split(';')[0]
            self.headers=dict((k.lower(),v) for k,v in res.headers.items())
            self.status=res.status
            try:obj=json.loads(raw)
            except ValueError:obj=raw[:300].decode('utf8','replace')
            if not (res.status in expect if expect is not None else 200<=res.status<300):raise ValueError((method,path,res.status,obj))
            return obj
    def g(self,p):return self.call('GET',p)
    def p(self,p,b):return self.call('POST',p,b)
    def put(self,p,b):return self.call('PUT',p,b)
    def d(self,p):return self.call('DELETE',p)
def leg(i,account,amount,group,day='2026-12-05'):
    return dict(id=i,type='transfer',account_id=account,amount=amount,currency='EUR',amount_eur=amount,fx_rate=1,occurred_at=day+' 10:00:00',merchant='Giroconto',source='wallet',status='confirmed',transfer_group=group)
def addrows(c,table,rows):
    c.p('/backup/import/begin',dict(mode='merge',format='ledgy-backup',version=1))
    return c.p('/backup/import/chunk',dict(mode='merge',table=table,rows=rows,maps={}))
