"""Wallet fittizio in sola lettura. Ogni import usa una nuova etichetta casuale."""
from datetime import date,timedelta
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
import json
import urllib.parse as parse
from collections import Counter
from threading import Lock

counts=Counter()
lock=Lock()
def conto(key,name,balance):
    return dict(id=key,name=name,currencyCode='EUR',accountType='CurrentAccount',balance=dict(currentBalance=balance,currencyCode='EUR'))
def pagamento(i,cost=1,key='uno',shop=None,state='cleared'):
    stamp=(date(2026,1,1)+timedelta(days=i-1)).isoformat()+'T04:00:00.000Z'
    return dict(id=f'r{i:04}',accountId=key,recordDate=stamp,recordType='expense',recordState=state,counterParty=shop or 'Cedro '+str(i),amount=dict(value=-cost,currencyCode='EUR'))
def archive(variant,active):
    if variant in ('parziale','mancante','completo','commissione'):
        rows=[]
        for i,key,sign,ratio in [(1,'uno',-1,0.65),(2,'due',1,0.70)]:
            item=pagamento(i,100,key,'Giroconto')
            amount=sign*(105 if i==1 and variant=='commissione' else 100)
            item.update(recordType='expense' if sign<0 else 'income',amount=dict(value=amount,currencyCode='CHF'),transfer=dict(transferId='operazione1',type='out' if sign<0 else 'in'))
            if variant=='completo' or (i==2 and variant!='mancante'):
                item.update(convertedAmount=dict(currencyCode='EUR',value=round(amount*ratio,2),ratio=ratio))
            rows.append(item)
        return [conto('uno','Banca Cedro',0),conto('due','Banca Glicine',0)],rows
    if variant=='unione':return [conto('uno','Banca Cedro',420)],[pagamento(1,80)]
    if variant=='due':return [conto('uno','Banca Cedro',420),conto('due','Banca Glicine',240)],[pagamento(1,80),pagamento(2,60,'due')]
    if variant=='ricorrenza':
        from datetime import datetime,timezone
        r=pagamento(1,45,shop='Palestra Cedro')
        r['recordDate']=datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00','Z')
        return [conto('uno','Banca Cedro',-45)],[r]
    rs=[pagamento(i) for i in range(1,121)]
    if variant=='interrotta':
        return [conto('uno','Banca Cedro',880)],rs
    rs[0]=pagamento(1,80)
    if active:
        if variant=='sparita':rs=rs[1:]
        elif variant=='scambio':
            rs[0]=pagamento(1,40,shop='Altro negozio')
            rs[0]['id']='nuovo'
        elif variant in ('annullata','prezzo'):
            rs[0]=pagamento(1,80,state='void') if variant=='annullata' else pagamento(1,40)
            rs.append(pagamento(121))
    balance=1000+sum(r['amount']['value'] for r in rs if r['recordState']!='void')
    return [conto('uno','Banca Cedro',balance)],rs
class Wallet(BaseHTTPRequestHandler):
    def log_message(self,*args):pass
    def do_GET(self):
        parsed=parse.urlparse(self.path)
        name=parsed.path.rsplit('/',1)[-1]
        params=parse.parse_qs(parsed.query)
        limit=int(params.get('limit',[100])[0])
        offset=int(params.get('offset',[0])[0])
        seed=self.headers.get('Authorization','').removeprefix('Bearer ')
        mode,variant=seed.split('-',2)[:2]
        with lock:
            if name=='records' and limit==100:counts[seed]+=1
            n=counts[seed]
        accounts,rows=archive(variant,mode=='stabile' or n>1)
        for filt in params.get('recordDate',[]):
            if filt.startswith('lt.'):
                rows=[r for r in rows if r['recordDate'][:10]<filt[3:]]
        vector={'accounts':accounts,'records':rows,'labels':[],'categories':[]}[name]
        resp={name:vector[offset:offset+limit],'total':len(vector)}
        if offset+limit<len(vector):resp['nextOffset']=offset+limit
        payload=json.dumps(resp).encode('utf-8')
        self.send_response(200)
        self.send_header('Content-Type','application/json')
        self.send_header('Content-Length',str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)
if __name__=='__main__':
    ThreadingHTTPServer(('127.0.0.1',21346),Wallet).serve_forever()
