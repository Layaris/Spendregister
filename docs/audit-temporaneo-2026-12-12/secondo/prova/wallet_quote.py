"""Altra schermata divide una spesa fra due pagine della stessa importazione."""
from api import Client
import uuid,json

def run(split):
    c=Client()
    token='variabile-sparita-'+uuid.uuid4().hex
    def post(path,**obj):
        return c.p('/import/wallet/'+path,obj)
    prep=post('prepare',token=token)
    start=post('start',accounts=[dict(id=a['id'],name=a['name'],currency=a['currency'],type=a['type'],target=a['suggest']) for a in prep['accounts']],labels=[])
    inserted=[]
    expected=None
    pages=[]
    cursor=None
    for turn in range(2):
        offset=0
        changed=False
        keep=[]
        while offset is not None:
            page=post('page',token=token,since=start['started_at'],offset=offset,before=None,accounts=start['accounts'],categories={})
            keep.extend(page['ids'])
            inserted.extend(page['created'])
            changed=changed or (expected is not None and expected!=page['total'])
            expected=page['total']
            pages.append([turn,offset,page['total']])
            if split and turn==0 and offset==0:
                rows=c.g('/sync/full?table=transactions')['rows']
                h=next(t for t in rows if t['external_id']=='wallet:r0001')
                cats=[x for x in c.g('/bootstrap')['categories'] if x['kind']=='expense' and x['parent_id']]
                c.p('/transactions/'+h['id']+'/split',dict(parts=[dict(amount=v,category_id=cats[i]['id']) for i,v in enumerate([60,20])]))
            offset=page['next']
        if turn==0:
            assert changed
            cursor=c.g('/sync?since=0')['cursor']
        else:assert not changed
    prune=post('prune',keep=keep,created=inserted)
    delta=c.g('/sync?since='+str(cursor))
    def snap():
        rows=c.g('/sync/full?table=transactions')['rows']
        ids={r['id'] for r in rows}
        return dict(count=len(rows),spent=c.g('/stats?from=2026-01-01&to=2026-06-01')['spent'],balance=sum(a['balance'] for a in c.g('/bootstrap')['accounts']),orphan=[r['amount'] for r in rows if r['split_group'] and r['split_group'] not in ids])
    before=snap()
    post('finish',token=token,align=start['accounts'])
    after=snap()
    print(json.dumps(dict(split=split,pages=pages,inserted=len(inserted),removed=prune['removed'],syncRemoved=len(delta['removed'].get('transactions',[])),before=before,after=after)))
if __name__=='__main__':
    run(False)
    run(True)
