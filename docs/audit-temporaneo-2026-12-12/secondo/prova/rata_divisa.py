"""Stesso rinnovo e stesso giorno, cambia l'ordine delle due quote."""
import json
from api import Client
from abbonamenti import cron,day,payment,subscription,snap

def series(kind):
    tests=[]
    for mode in ['invariata','prima','dopo','testa_tardi','dieci','undici']:
        c=Client()
        b=c.g('/bootstrap')
        acc=b['accounts'][0]['id']
        cats=[x['id'] for x in b['categories'] if x['kind']=='expense' and x['parent_id']]
        subscription(c,'Palestra Cedro',acc)
        tests.append((c,mode,acc,cats))
    cron()
    for c,mode,acc,cats in tests:
        hid=c.g('/transactions?limit=10')['items'][0]['id']
        amounts=[9]+[4]*9 if mode in ['dieci','undici'] else [30,15]
        parts=[dict(amount=a,category_id=cats[i]) for i,a in enumerate(amounts)]
        ids=c.p('/transactions/'+hid+'/split',dict(parts=parts))['ids']
        if mode in ['prima','dopo','testa_tardi']:
            key=ids[0 if mode=='testa_tardi' else 1]
            stamp='08:00:00' if mode=='prima' else '10:00:00'
            c.put('/transactions/'+key,dict(occurred_at=day()+' '+stamp))
        if mode=='undici':
            c.p('/transactions/'+ids[1]+'/split',dict(parts=[dict(amount=2,category_id=cats[i]) for i in (1,10)]))
        def result():
            s=snap(c)
            return dict(total=s['balance'],spent=s['spent'],rows=sorted((x[0],x[1],x[2]) for x in s['rows']))
        before=result()
        error=None
        try:
            payment(c,'Palestra Cedro',acc,kind,49 if mode in ('dieci','undici') else 45)
        except ValueError as ex:
            status,payload=ex.args[0][2:]
            error=[status,payload.get('error','') if isinstance(payload,dict) else '']
        except KeyError:
            error=[c.status,'risposta senza movimento']
        after=result()
        print(json.dumps(dict(mode=mode,kind=kind,error=error,before=before,after=after)),flush=True)
if __name__=='__main__':
    for kind in ['manual','capture']:series(kind)
