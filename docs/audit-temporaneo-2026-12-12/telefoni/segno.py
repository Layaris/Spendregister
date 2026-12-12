"""Controlled comparisons for matching notification content. One synthetic profile per message pair."""
from api import Client
from urllib.parse import urlparse
import json
pairs=[
 ('destinatario','Hai inviato 28,50 EUR a Marco.','Hai inviato 28,50 EUR a Marco. Il destinatario ha ricevuto il pagamento.',-28500),
 ('recipient','You sent 28.50 EUR to Marco.','You sent 28.50 EUR to Marco. The recipient has received the money.',-28500),
 ('penerima','Transfer Rp28.500 ke Budi berhasil.','Transfer Rp28.500 ke Budi berhasil. Dana sudah diterima oleh penerima.',-28500000),
 ('ricevente','你向小李转账28.50 CNY。','你向小李转账28.50 CNY，对方已收款。',-28500),
 ('beneficiario','支付成功：28.50 CNY。收款方：广州便利店。','支付成功：28.50 CNY。收款账户：广州便利店。',-28500),
 ('rimborso','Hai ricevuto un rimborso di 28,50 EUR.','Ti abbiamo restituito 28,50 EUR per il pagamento presso Bar Cedro.',28500),
 ('refund','Your refund of EUR 28.50 is complete.','We returned EUR 28.50 to your card.',28500),
 ('pengembalian','Pengembalian dana Rp28.500 berhasil.','Dana sebesar Rp28.500 telah dikembalikan ke saldo Anda.',28500000),
 ('pendente','Rimborso di 28,50 EUR in attesa di approvazione.','Hai richiesto un rimborso di 28,50 EUR. La richiesta è in lavorazione.',0),
 ('processing','Your refund of EUR 28.50 is pending.','Your refund of EUR 28.50 is being processed.',0),
 ('richiesta','退款失败：28.50 CNY。','退款申请已提交，金额28.50 CNY，等待商家处理。',0)]
for key,control,example,expect in pairs:
 for label,text in [('controllo',control),('variante',example)]:
  c=Client()
  path=urlparse(c.p('/capture/devices',dict(name='Test',platform='android',method='macrodroid'))['url']).path.removeprefix('/api')
  req=dict(app='com.test.bank',title='Banca Demo',text=text,posted_at='2026-12-10T12:00:00+08:00',ref='riferimento-12')
  statuses=[c.p(path,req)['status'] for _ in range(2)]
  tx=c.g('/transactions?limit=40')['items']
  print(json.dumps(dict(pair=key,test=label,expected=expect,actual=sum(t['amount'] for t in tx),states=statuses,rows=len(tx),accountBalance=sum(a['balance'] for a in c.g('/bootstrap')['accounts']),text=text),ensure_ascii=False),flush=True)
