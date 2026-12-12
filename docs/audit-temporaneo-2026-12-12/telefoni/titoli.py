"""Send the real MD2 and Shortcut wire formats to a local synthetic device."""
from api import Client, BASE
import json,urllib.parse,urllib.request,itertools
def send(path,body):
 req=urllib.request.Request(BASE+path,data=body.encode(),headers={'Content-Type':'text/plain'})
 with urllib.request.urlopen(req,timeout=45) as resp:return json.load(resp)
for device,in_title,same,reverse in itertools.product(['md2','7','8'],[True,False],[True,False],[True,False]):
 c=Client()
 md=device=='md2'
 path=urllib.parse.urlparse(c.p('/capture/devices',dict(name='Test',platform='android' if md else 'ios',method='macrodroid' if md else 'shortcut'))['url']).path
 chunks=[]
 for i in ([1,0] if reverse else [0,1]):
  rrn='85412345678'+str(0 if same else i)
  text=['Hai pagato 80,00 EUR presso Cartoleria Riva.','Hai pagato 12,00 EUR presso Farmacia Lago.'][i]
  title=['Banca Arancio','Banca Verde'][i]
  if in_title and i==0:text,title=title,text
  ref='demo-'+str(i)
  date=f'2026-12-0{1+i*4}T15:00:00+08:00'
  body=text+' RRN '+rrn
  chunks.append(f'ledgy-md2\nit.carte.test{i}\n{title}\n{ref}\n{date}\n{body}' if md else f'=====LEDGY=====\nledgy-q1\n{ref}\n{date}\n{title}\n{body}\n')
 ack=[]
 for _ in range(2):
  if md:ack.append([send(path,q)['status'] for q in chunks])
  else:
   r=send(path+'/batch?v='+device,''.join(chunks))
   ack.append([r.get('count'),r.get('keep'),len(r.get('refs',[]))])
 tx=c.g('/transactions?limit=20')['items']
 print(json.dumps(dict(device=device,title=in_title,sameRRN=same,reversed=reverse,ack=ack,rows=len(tx),balance=sum(a['balance'] for a in c.g('/bootstrap')['accounts']),expected=-92000)),flush=True)
