import urllib.request as req
from pathlib import Path
import os,json,time,sys,subprocess,tempfile,hashlib,struct
sys.path.insert(0,'..')
from api import Client,BASE
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from urllib.parse import urlparse
import threading
base=Path(sys.argv[1])/'shared/macrodroid-md2'
def script(v):
 if isinstance(v,dict):
  for k,i in v.items():
   if k=='scriptText':yield i
   else:yield from script(i)
 if isinstance(v,list):
  for i in v:yield from script(i)
c=Client()
d=c.p('/capture/devices',dict(name='Simulazione Java',platform='android',method='macrodroid'))
url=BASE+urlparse(d['url']).path
class Proxy(BaseHTTPRequestHandler):
 def log_message(self,*args):pass
 def do_POST(self):
  raw=self.rfile.read(int(self.headers['Content-Length']))
  print('POST',mode,hashlib.sha256(raw).hexdigest()[:16],flush=True)
  if mode=='off':self.send_error(503);return
  result=req.urlopen(req.Request(url,raw,{'Content-Type':'text/plain;charset=utf-8'}),timeout=30).read()
  print('WORKER',json.loads(result).get('status'),flush=True)
  if mode=='lost':self.close_connection=True;return
  self.send_response(200);self.send_header('Content-Type','application/json');self.end_headers();self.wfile.write(result)
server=ThreadingHTTPServer(('127.0.0.1',0),Proxy)
threading.Thread(target=server.serve_forever,daemon=True).start()
with tempfile.TemporaryDirectory() as tmp:
 root=Path(tmp)
 def run(name):
  macro=list(script(json.load(open(base/(name+'.json')))))
  assert len(macro)==1
  (root/'script.bsh').write_text(macro[0])
  p=subprocess.run(['java','--add-exports=java.base/sun.net.www.protocol.http=ALL-UNNAMED','--add-exports=java.base/sun.nio.ch=ALL-UNNAMED','-Xmx80m','-XX:ActiveProcessorCount=1','-cp','.:bsh-2.1.1.jar:android-json.jar','MacroHarness.java',str(root/'script.bsh'),tmp,str(root/'data.json'),'1'],capture_output=True,text=True,check=True)
  print(name,p.stdout.strip())
  assert 'ERROR' not in p.stdout
 def check():
  files=[]
  for path in root.glob('ledgy-md2-spool-v1/*.md2'):
   b=path.read_bytes()
   assert struct.unpack('>I',b[:4])[0]==len(b)-36 and hashlib.sha256(b[4:-32]).digest()==b[-32:]
   files.append(b[-32:].hex()[:16])
  rows=c.g('/transactions?limit=20')['items']
  print('files',files,'rows',sorted(r['amount'] for r in rows),'balance',sum(a['balance'] for a in c.g('/bootstrap')['accounts']),flush=True)
  return len(files),len(rows)
 for n,mode,exp in [(17,'off',(1,0)),(0,'lost',(1,1)),(0,'ok',(0,1)),(23,'ok',(0,2))]:
  (root/'data.json').write_text(json.dumps([dict(pacchetto='com.revolut.revolut',titolo='Revolut',testo=f'Paid {n}.00 EUR at Cedro {n}',istante=str(int(time.time()*1000)),indirizzo=f'http://127.0.0.1:{server.server_port}/')]))
  if n:run('salva-spese')
  run('invia-coda')
  assert check()==exp
