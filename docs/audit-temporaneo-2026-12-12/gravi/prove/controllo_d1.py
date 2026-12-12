"""Ispezione in sola lettura dei D1 sintetici a fine prova. Non espone identificatori o contenuti di notifiche."""
import sqlite3,pathlib,sys,json
for index,root in enumerate(sys.argv[1:]):
    p=next(x for x in pathlib.Path(root,'v3','d1').rglob('*.sqlite') if x.name!='metadata.sqlite')
    db=sqlite3.connect(f'file:{p}?mode=ro',uri=True)
    sql={
     'total_rows':"SELECT COUNT(*) FROM transactions",
     'active_rows':"SELECT COUNT(*) FROM transactions WHERE deleted_at IS NULL",
     'balances':"SELECT COUNT(*) FROM account_totals WHERE n<>0",
     'discrepancies':"""WITH actual AS (SELECT user_id,COALESCE(account_id,'') AS account_id,currency,SUM(amount) AS value,SUM(amount_eur) AS eur,COUNT(*) AS n FROM transactions WHERE deleted_at IS NULL AND duplicate_of IS NULL GROUP BY user_id,account_id,currency), cached AS (SELECT user_id,account_id,currency,amount AS value,amount_eur AS eur,n FROM account_totals WHERE n<>0 OR amount<>0 OR amount_eur<>0)
     SELECT (SELECT COUNT(*) FROM (SELECT * FROM actual EXCEPT SELECT * FROM cached))+(SELECT COUNT(*) FROM (SELECT * FROM cached EXCEPT SELECT * FROM actual))""",
     'foreign_or_missing_account':"SELECT COUNT(*) FROM transactions t WHERE t.deleted_at IS NULL AND t.account_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.id=t.account_id AND a.user_id=t.user_id)",
     'orphaned_duplicate':"SELECT COUNT(*) FROM transactions t WHERE t.deleted_at IS NULL AND t.duplicate_of IS NOT NULL AND NOT EXISTS (SELECT 1 FROM transactions o WHERE o.id=t.duplicate_of AND o.deleted_at IS NULL AND o.user_id=t.user_id)",
     'orphaned_recurring':"SELECT COUNT(*) FROM transactions t WHERE t.deleted_at IS NULL AND t.source='recurring' AND t.external_id LIKE 'rec:%' AND NOT EXISTS (SELECT 1 FROM recurring r WHERE r.user_id=t.user_id AND substr(t.external_id,5,length(t.external_id)-15)=r.id)",
     'orphaned_capture':"SELECT COUNT(*) FROM captures c WHERE c.transaction_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM transactions t WHERE t.user_id=c.user_id AND t.id=c.transaction_id)"
    }
    print(json.dumps(dict(index=index,**{k:db.execute(v).fetchone()[0] for k,v in sql.items()})))
    db.close()
