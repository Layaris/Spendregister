from api import Client
from urllib.parse import urlparse
import json
# signed amounts in units of original currency; zero means no completed payment
cases=[
 (-28.50,'CNY','支付成功：28.50 CNY。商户：百货商店。'),
 (28.50,'CNY','退款到账：28.50 CNY。商户：百货商店。'),
 (-28.50,'CNY','微信支付成功，支付金额：28.50元，收款方：广州便利店。'),
 (-28.50,'CNY','您已向小李转账28.50元，对方已收款。'),
 (-28.50,'CNY','你向小李转账28.50 CNY，对方已收款。'),
 (0,'CNY','退款申请已提交，金额28.50 CNY，等待商家处理。'),
 (0,'CNY','商家已同意退款，28.50 CNY 预计1-3个工作日到账。'),
 (0,'CNY','退款处理中：28.50 CNY，预计明天到账。'),
 (0,'CNY','您收到一笔转账28.50 CNY，请确认收款。'),
 (-28.50,'CNY','您向小李转账28.50 CNY已到账。'),
 (-28.50,'CNY','支付成功：28.50 CNY。收款账户：广州便利店。'),
 (0,'EUR','Hai richiesto un rimborso di 28,50 EUR. La richiesta è in lavorazione.'),
 (0,'EUR','Rimborso di 28,50 EUR in attesa di approvazione.'),
 (0,'EUR','Il rimborso di 28,50 EUR verrà accreditato entro 5 giorni lavorativi.'),
 (28.50,'EUR','Ti abbiamo restituito 28,50 EUR per il pagamento presso Bar Cedro.'),
 (28.50,'EUR','Pagamento stornato. Riaccreditati 28,50 EUR sulla carta.'),
 (-28.50,'EUR','Hai inviato 28,50 EUR a Marco. Il destinatario ha ricevuto il pagamento.'),
 (-28.50,'EUR','Hai pagato 28,50 EUR presso Bar Cedro e ricevuto 0,50 EUR di cashback.'),
 (-28.50,'EUR','Hai pagato 28,50 EUR presso Bar Cedro. Hai ricevuto 0,50 EUR di cashback.'),
 (0,'EUR','Your refund of EUR 28.50 is being processed.'),
 (0,'EUR','Refund requested for EUR 28.50. Awaiting approval.'),
 (28.50,'EUR','We returned EUR 28.50 to your card.'),
 (-28.50,'EUR','You sent 28.50 EUR to Marco. The recipient has received the money.'),
 (-28.50,'EUR','You paid EUR 28.50 at Cedro. You received EUR 0.50 cashback.'),
 (0,'IDR','Pengembalian dana Rp28.500 sedang diproses.'),
 (28500,'IDR','Dana sebesar Rp28.500 telah dikembalikan ke saldo Anda.'),
 (-28500,'IDR','Pembayaran Rp28.500 di Toko Bunga berhasil.'),
 (-28500,'IDR','Transfer Rp28.500 ke Budi berhasil. Dana sudah diterima oleh penerima.'),
]
for idx,(value,cur,text) in enumerate(cases,1):
 c=Client()
 p=urlparse(c.p('/capture/devices',dict(name='Telefono',platform='android',method='macrodroid'))['url']).path.removeprefix('/api')
 req=dict(app='it.test.carta',title='Banca Demo',text=text,ref='prova-'+str(idx),posted_at='2026-12-05T12:00:00+08:00')
 result=c.p(p,req)
 tx=c.g('/transactions?limit=20')['items']
 actual=sum(t['amount'] for t in tx)
 print(json.dumps(dict(case=idx,expected=round(value*1000),currency=cur,result=result['status'],actual=actual,observedCurrency=[t['currency'] for t in tx],message=text),ensure_ascii=False))
