"""Controlli aggregati sui soli archivi sintetici locali delle prove. Nessuna stampa di identificativi."""
from pathlib import Path
import sqlite3,sys,json

def check(con):
    sql={
      'S1_duplicazione_840':"""
        SELECT 1 FROM accounts a WHERE a.archived=0 AND a.currency='EUR'
        GROUP BY a.user_id HAVING SUM(a.initial_balance)=920000
          AND SUM(a.name='Viaggio' AND a.initial_balance=500000)=1
          AND SUM(a.name='Banca Cedro' AND a.initial_balance=420000)=1
          AND (SELECT SUM(t.amount) FROM transactions t WHERE t.user_id=a.user_id AND t.deleted_at IS NULL)=-80000""",
      'S2_rata_conto_archiviato':"""
        SELECT 1 FROM recurring r JOIN accounts a ON r.account_id=a.id JOIN transactions t ON t.user_id=r.user_id
        WHERE r.merchant='Palestra Cedro' AND a.archived=1 AND t.deleted_at IS NULL AND t.duplicate_of IS NULL
        GROUP BY r.user_id,t.account_id HAVING COUNT(*)=2 AND COUNT(DISTINCT t.source)=2 AND SUM(t.amount)=-90000""",
      'S4_quota_senza_testa':"""
        SELECT 1 FROM transactions t WHERE t.source='wallet' AND t.deleted_at IS NULL AND t.amount=-20000
        AND t.split_group IS NOT NULL AND NOT EXISTS (SELECT 1 FROM transactions p WHERE p.user_id=t.user_id AND p.id=t.split_group)""",
      'S5_due_destinazioni':"""
        SELECT 1 FROM accounts a WHERE a.archived=0 AND a.currency='EUR' AND instr(a.external_id,'wallet:uno')>0
        GROUP BY a.user_id HAVING COUNT(*)=2 AND SUM(a.initial_balance)=920000
          AND (SELECT SUM(t.amount) FROM transactions t WHERE t.user_id=a.user_id AND t.deleted_at IS NULL)=-80000""",
      'S6_rata_e_due_quote_confermate':"""
        SELECT 1 FROM transactions WHERE merchant='Palestra Cedro' AND status='confirmed' AND deleted_at IS NULL AND duplicate_of IS NULL
        GROUP BY user_id HAVING COUNT(*)=3 AND SUM(amount)=-90000 AND COUNT(split_group)=2 AND COUNT(DISTINCT source)=2""",
      'S7_undici_quote_stimate':"""
        SELECT 1 FROM transactions WHERE merchant='Palestra Cedro' AND deleted_at IS NULL
        GROUP BY user_id HAVING COUNT(*)=11 AND SUM(source='recurring')=11 AND SUM(amount)=-45000""",
      'S8_movimento_attivo':"""
        SELECT 1 FROM transactions WHERE merchant='Cedro' AND amount=-42000 AND deleted_at IS NULL AND duplicate_of IS NULL""",
      'S9_vecchio_negozio_e_rata':"""
        SELECT 1 FROM transactions WHERE deleted_at IS NULL AND duplicate_of IS NULL
        GROUP BY user_id HAVING SUM(amount)=-105000 AND SUM(merchant='Seconda in attesa' AND amount=-45000)=1
          AND SUM(merchant='Palestra Cedro' AND source='recurring' AND amount=-45000)=1""",
      'S11_importo_vecchio_e_apertura_compensata':"""
        SELECT 1 FROM accounts a JOIN transactions t ON t.account_id=a.id WHERE a.name='Banca Cedro' AND t.source='wallet' AND t.deleted_at IS NULL
        GROUP BY a.id HAVING SUM(t.amount)=-200000 AND a.initial_balance=1080000 AND COUNT(*)=121""",
      'S12_sostituzione_non_rilevata':"""
        SELECT 1 FROM accounts a JOIN transactions t ON t.account_id=a.id WHERE a.name='Banca Cedro' AND t.source='wallet' AND t.deleted_at IS NULL
        GROUP BY a.id HAVING SUM(t.amount)=-199000 AND a.initial_balance=1040000 AND COUNT(*)=120""",
    }
    obs={tag:bool(con.execute(s+' LIMIT 1').fetchone()) for tag,s in sql.items()}
    obs['totali_divergenti']=con.execute("""
      WITH righe AS (
        SELECT user_id, COALESCE(account_id, '') AS account_id, currency, sum(amount) AS amount, sum(amount_eur) AS amount_eur, count(*) AS n
        FROM transactions WHERE deleted_at IS NULL AND duplicate_of IS NULL GROUP BY user_id, COALESCE(account_id,''), currency
      ), totali AS (
        SELECT user_id,account_id,currency,amount,amount_eur,n FROM account_totals WHERE n<>0 OR amount<>0 OR amount_eur<>0
      )
      SELECT (SELECT count(*) FROM (SELECT * FROM righe EXCEPT SELECT * FROM totali)) +
             (SELECT count(*) FROM (SELECT * FROM totali EXCEPT SELECT * FROM righe))
    """).fetchone()[0]
    print(json.dumps(obs))

if __name__=='__main__':
    found=False
    for path in Path(sys.argv[1]).resolve().glob('v3/d1/*/*.sqlite'):
        with sqlite3.connect(path.as_uri()+'?mode=ro',uri=True) as db:
            db.execute('PRAGMA query_only=ON')
            if not db.execute("SELECT 1 FROM sqlite_master WHERE name='transactions'").fetchone():continue
            found=True
            check(db)
    if not found:raise SystemExit('D1 non trovato. Serve la cartella di stato del Worker locale delle prove.')
