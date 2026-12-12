"""Solo sull'archivio locale sintetico creato per le prove. Stampa quantità aggregate."""
from pathlib import Path
import sqlite3,sys,json
for root in sys.argv[1:]:
    db=next(p for p in Path(root,'v3','d1').rglob('*.sqlite') if p.name!='metadata.sqlite')
    con=sqlite3.connect(f'file:{db}?mode=ro',uri=True)
    for label,stmt in [
        ('same_origin',"SELECT a.source, a.amount, b.amount, count(*) FROM transactions a JOIN transactions b ON a.user_id=b.user_id AND a.id<>b.id AND substr(b.id,1,length(a.id)+1)=a.id||'~' AND instr(substr(b.id,length(a.id)+2),'~')>0 WHERE a.deleted_at IS NULL AND b.deleted_at IS NULL GROUP BY a.source,a.amount,b.amount ORDER BY COUNT(*) DESC LIMIT 8"),
        ('automatic',"SELECT source,amount,LENGTH(id)-LENGTH(replace(id,'~','')) AS n,LENGTH(external_id)-LENGTH(REPLACE(external_id,'~','')) AS ext,COUNT(*) FROM transactions WHERE merchant='Palestra Aurora' AND deleted_at IS NULL GROUP BY source,amount,n,ext"),
        ('transfer_groups',"SELECT cnt, total,COUNT(*) FROM (SELECT count(*) cnt,sum(amount) total FROM transactions WHERE transfer_group IS NOT NULL GROUP BY user_id, transfer_group HAVING COUNT(*)>2) GROUP BY cnt,total")]:
        print(json.dumps(dict(check=label,values=list(con.execute(stmt)))))
    con.close()
