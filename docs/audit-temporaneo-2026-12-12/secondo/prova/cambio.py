"""Importazione di un giroconto in CHF su due conti EUR. FX_FIXED omette CHF."""
from api import Client
from wallet_profili import wallet
import json

def run(kind,action):
    c=Client()
    wallet(c,kind,align=False)
    def rows():
        return sorted([r for r in c.g('/sync/full?table=transactions')['rows'] if not r['deleted_at']],key=lambda r:r['amount'])
    def snap():
        accts=c.g('/bootstrap')['accounts']
        return dict(balances=sorted([a['name'],a['balance']] for a in accts if a['name'].startswith('Banca')),legs=[[r[k] for k in ['amount','currency','amount_eur','fx_rate','fx_date','status']] for r in rows()])
    before=snap()
    leg=rows()[1 if action=='entrata' else 0]
    c.put('/transactions/'+leg['id'],dict(occurred_at='2026-01-01 18:00:00') if action=='ora' else dict(amount=120))
    print(json.dumps(dict(test=kind,action=action,before=before,after=snap())),flush=True)

if __name__=='__main__':
    for k in ['parziale','completo','mancante','commissione']:
        for act in ['uscita','entrata','ora']:
            run(k,act)
