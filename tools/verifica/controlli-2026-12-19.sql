-- Controlli SOLO IN LETTURA sui dati già salvati, per i difetti dell'audit del 19 dicembre 2026 (voce in CLAUDE.md).
-- Nessuna istruzione scrive: si possono eseguire e ripetere senza effetti. Dicono dove guardare, non cosa correggere:
-- ogni riga va letta a mano e ogni riparazione decisa col proprietario, con un punto di ripristino (Time Travel di D1).
-- Uso: npx wrangler d1 execute <database> --remote --file tools/verifica/controlli-2026-12-19.sql --json
-- (attenzione al limite di righe lette: ogni controllo scorre i movimenti o i conti dell'account una volta).
-- Non si vedono da qui: un abbonamento sovrascritto da un altro con lo stesso nome (R8: il primo non c'è più), una
-- divisione persa quando la spesa vera ha sostituito la rata (R4) e un saldo iniziale spostato dall'allineamento con
-- Wallet (E): per quest'ultimo si rifà «Prepara» in Importa da Wallet e si confrontano i saldi.

-- G, D · quota di una spesa divisa senza la sua parte originale (unione dell'ospite), o attaccata a una spesa che non
-- risulta divisa (backup «Aggiungi» sopra una spesa che l'account aveva intera): è contata in più nel saldo.
SELECT 'quota senza originale' AS controllo, t.user_id, t.id, t.split_group, t.merchant, t.occurred_at, t.amount, t.currency, t.amount_eur,
  CASE WHEN h.id IS NULL THEN 'originale assente' ELSE 'originale non diviso' END AS problema
FROM transactions t LEFT JOIN transactions h ON h.id = t.split_group AND h.user_id = t.user_id
WHERE t.deleted_at IS NULL AND t.split_group IS NOT NULL AND t.id <> t.split_group
  AND (h.id IS NULL OR h.split_group IS NULL);

-- R1, R5, R6 · rata registrata da Ledgy ancora viva accanto a una spesa vera dello stesso negozio nei cinque giorni
-- vicini: può essere lo stesso pagamento contato due volte (la spesa vera divisa con una quota spostata, la quota col
-- codice della rata eliminata, l'abbonamento passato a «Dalla carta»). Può anche essere giusto: due acquisti veri.
SELECT 'rata e spesa vera' AS controllo, r.user_id, r.id AS rata, t.id AS spesa, r.merchant, r.occurred_at AS giorno_rata, t.occurred_at AS giorno_spesa,
  r.amount_eur AS euro_rata, t.amount_eur AS euro_spesa, t.split_group AS divisa
FROM transactions r
JOIN transactions t ON t.user_id = r.user_id AND t.merchant = r.merchant COLLATE NOCASE AND t.id <> r.id
  AND t.deleted_at IS NULL AND t.duplicate_of IS NULL AND t.type = 'expense' AND t.source <> 'recurring'
  AND COALESCE(t.split_group, t.id) <> COALESCE(r.split_group, r.id)
  AND t.occurred_at >= date(r.occurred_at, '-5 days') AND t.occurred_at < date(r.occurred_at, '+6 days')
WHERE r.deleted_at IS NULL AND r.duplicate_of IS NULL AND r.source = 'recurring';

-- A, B, C · due conti attivi che sono lo stesso conto reale: uno porta il segno di aver già preso l'altro da un
-- backup («bk:<id>»), hanno un codice esterno in comune, oppure l'id di uno è quello dell'altro con un profilo in più
-- in coda. Se hanno tutti e due un saldo iniziale, è probabile che sia contato due volte.
SELECT 'conti uguali' AS controllo, a.user_id, a.id AS conto, b.id AS altro, a.name, b.name AS altro_nome, a.currency, a.initial_balance, b.initial_balance AS altro_iniziale,
  CASE WHEN instr(' ' || COALESCE(a.external_id, '') || ' ', ' bk:' || b.id || ' ') > 0 OR instr(' ' || COALESCE(a.external_id, ''), ' bk:' || b.id || ':') > 0 THEN 'segno del backup'
       WHEN instr(b.id, a.id || '~') = 1 THEN 'stesso id con un profilo in più' ELSE 'codice esterno in comune' END AS motivo
FROM accounts a JOIN accounts b ON b.user_id = a.user_id AND b.id <> a.id AND b.currency = a.currency AND b.archived = 0
WHERE a.archived = 0 AND (
  instr(' ' || COALESCE(a.external_id, '') || ' ', ' bk:' || b.id || ' ') > 0
  OR instr(' ' || COALESCE(a.external_id, ''), ' bk:' || b.id || ':') > 0
  OR instr(b.id, a.id || '~') = 1
  OR (a.id < b.id AND EXISTS (
    SELECT 1 FROM json_each('["' || replace(replace(replace(a.external_id, '\', ''), '"', ''), ' ', '","') || '"]') x
    WHERE x.value <> '' AND instr(x.value, 'bk:') <> 1 AND instr(' ' || b.external_id || ' ', ' ' || x.value || ' ') > 0)));

-- T1 · la stessa ricevuta arrivata prima provvisoria e poi definitiva, contata due volte: due movimenti letti dalle
-- notifiche con lo stesso importo a meno di tre giorni, uno col nome dell'altro più una parola di stato in fondo.
WITH stato(parola) AS (VALUES (' pending'), (' processing'), (' authorised'), (' authorized'), (' accepted'), (' confirmed'), (' completed'),
  (' diproses'), (' menunggu'), (' disetujui'), (' selesai'), (' in corso'), (' in attesa'), (' in elaborazione'))
SELECT 'ricevuta provvisoria e definitiva' AS controllo, a.user_id, a.id AS provvisoria, b.id AS altra, a.merchant, b.merchant AS altro_nome, a.amount, a.currency,
  a.occurred_at, b.occurred_at AS altra_ora
FROM transactions a
JOIN stato s ON length(a.merchant) > length(s.parola) AND lower(substr(a.merchant, -length(s.parola))) = s.parola
JOIN transactions b ON b.user_id = a.user_id AND b.merchant = substr(a.merchant, 1, length(a.merchant) - length(s.parola)) COLLATE NOCASE AND b.id <> a.id
  AND b.amount = a.amount AND b.currency = a.currency AND b.deleted_at IS NULL AND b.duplicate_of IS NULL
  AND b.occurred_at >= date(a.occurred_at, '-2 days') AND b.occurred_at < date(a.occurred_at, '+3 days')
WHERE a.deleted_at IS NULL AND a.duplicate_of IS NULL AND a.source = 'capture';

-- R7 · quota di una spesa divisa con una categoria di entrata (o il contrario): la spesa vera che ha sostituito una
-- rata prendeva la categoria della quota anche se era stata cambiata in entrata.
SELECT 'tipo e categoria della quota' AS controllo, t.user_id, t.id, t.split_group, t.type, c.kind, c.name, t.amount, t.currency
FROM transactions t JOIN categories c ON c.id = t.category_id AND c.user_id = t.user_id
WHERE t.deleted_at IS NULL AND t.split_group IS NOT NULL AND t.type IN ('expense', 'income') AND c.kind <> t.type;
