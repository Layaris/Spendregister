-- Controlli SOLO IN LETTURA sui dati già salvati, per i difetti dei casi 308-351 (docs/verifica-308-351.md).
-- Nessuna istruzione scrive: si possono eseguire e ripetere senza effetti. Ogni riparazione va decisa dopo aver letto i
-- risultati, con il proprietario, e fatta con un punto di ripristino (Time Travel di D1) prima.
-- Uso: npx wrangler d1 execute <database> --remote --file tools/verifica/controlli-308-351.sql --json
-- (attenzione al limite di righe lette: ogni controllo legge le tabelle dell'account una volta).

-- 329 · stessa ricevuta (stessa impronta) con due movimenti contati entrambi: unione dell'ospite o backup «Aggiungi».
-- A parità di ora d'arrivo decide l'id (col solo `<` due notifiche con la stessa ora non comparivano); il proprietario è
-- lo stesso in ogni join; le quote di una stessa spesa divisa e i due lati di un giroconto non sono doppioni.
SELECT 'caso 329' AS controllo, k1.user_id, k1.transaction_id AS primo, k2.transaction_id AS secondo, t2.amount, t2.currency, t2.amount_eur
FROM captures k1
JOIN captures k2 ON k2.user_id = k1.user_id AND k2.hash = k1.hash AND k2.transaction_id <> k1.transaction_id
  AND (k1.received_at < k2.received_at OR (k1.received_at = k2.received_at AND k1.id < k2.id))
JOIN transactions t1 ON t1.id = k1.transaction_id AND t1.user_id = k1.user_id AND t1.deleted_at IS NULL AND t1.duplicate_of IS NULL
JOIN transactions t2 ON t2.id = k2.transaction_id AND t2.user_id = k2.user_id AND t2.deleted_at IS NULL AND t2.duplicate_of IS NULL
WHERE COALESCE(t1.split_group, t1.id) <> COALESCE(t2.split_group, t2.id)
  AND NOT (t1.transfer_group IS NOT NULL AND t1.transfer_group = t2.transfer_group);

-- 339 · copia di una ricevuta che punta a un movimento tolto, assente o di un altro profilo, o a sé stessa: non conta nei
-- saldi e «Unisci» risponde 409. LEFT JOIN: con il JOIN semplice il bersaglio che non c'è più non compariva.
SELECT 'caso 339' AS controllo, t.user_id, t.id, t.amount, t.currency, t.amount_eur, t.duplicate_of,
  CASE WHEN t.duplicate_of = t.id THEN 'sé stesso' WHEN o.id IS NULL THEN 'assente o di un altro profilo' WHEN o.deleted_at IS NOT NULL THEN 'tolto' ELSE 'a sua volta doppione' END AS problema
FROM transactions t LEFT JOIN transactions o ON o.id = t.duplicate_of AND o.user_id = t.user_id
WHERE t.deleted_at IS NULL AND t.duplicate_of IS NOT NULL
  AND (o.id IS NULL OR o.deleted_at IS NOT NULL OR o.duplicate_of IS NOT NULL OR t.duplicate_of = t.id);

-- 308 · avviso «in attesa» (non registrato) che ha prenotato il riferimento: la ricevuta vera arrivata dopo è «duplicate»
-- senza movimento. Da leggere a mano: il testo della seconda notifica dice l'importo perso.
SELECT 'caso 308' AS controllo, d.user_id, d.id AS notifica_scartata, d.received_at, substr(d.text, 1, 120) AS testo
FROM captures d
WHERE d.status = 'duplicate' AND d.transaction_id IS NULL;

-- 347 · campione della carta su una riga tolta o su una spesa riunita (non più divisa ma calibrata su una quota).
SELECT 'caso 347' AS controllo, s.user_id, s.card, s.sample_tx_id, t.deleted_at
FROM card_settings s LEFT JOIN transactions t ON t.id = s.sample_tx_id AND t.user_id = s.user_id
WHERE s.sample_tx_id IS NOT NULL AND (t.id IS NULL OR t.deleted_at IS NOT NULL);

-- 337 · nomi uniti senza nessuna spesa ricorrente confermata, dove prima c'era un abbonamento automatico registrato.
SELECT 'caso 337' AS controllo, a.user_id, a.alias, a.merchant
FROM merchant_aliases a
WHERE EXISTS (SELECT 1 FROM transactions t WHERE t.user_id = a.user_id AND t.source = 'recurring' AND t.merchant = a.merchant COLLATE NOCASE AND t.deleted_at IS NULL)
  AND NOT EXISTS (SELECT 1 FROM recurring r WHERE r.user_id = a.user_id AND r.merchant = a.merchant COLLATE NOCASE AND r.status = 'confirmed');

-- 341 · spese confermate su un conto archiviato (la scelta della sola categoria approvava il conto di ripiego).
SELECT 'caso 341' AS controllo, t.user_id, t.id, t.account_id, t.occurred_at, t.amount_eur
FROM transactions t JOIN accounts a ON a.id = t.account_id AND a.user_id = t.user_id
WHERE t.deleted_at IS NULL AND a.archived = 1 AND t.status = 'confirmed' AND t.source IN ('capture', 'manual');

-- 346 · quote di una spesa divisa nate da un importo letto con separatore ambiguo (la notifica originale lo dice).
SELECT 'caso 346' AS controllo, t.user_id, t.split_group, k.text
FROM transactions t JOIN captures k ON k.transaction_id = t.split_group AND k.user_id = t.user_id
WHERE t.split_group IS NOT NULL AND t.deleted_at IS NULL AND instr(COALESCE(k.detail, ''), 'ambiguo') > 0
GROUP BY t.user_id, t.split_group, k.text;

-- Entrata in una categoria di spesa o spesa in una categoria di entrata (anche con il cambio arrivato dopo): lo storico la
-- passava ai movimenti successivi dello stesso negozio. Da correggere a mano, una per una, dal dettaglio del movimento.
SELECT 'tipo e categoria' AS controllo, t.user_id, t.id, t.type, c.kind, t.category_id, t.merchant, t.occurred_at
FROM transactions t JOIN categories c ON c.id = t.category_id AND c.user_id = t.user_id
WHERE t.deleted_at IS NULL AND t.type IN ('expense', 'income') AND c.kind <> t.type;

-- Categoria che non esiste (più) per questo profilo.
SELECT 'categoria assente' AS controllo, t.user_id, t.id, t.category_id, t.occurred_at
FROM transactions t LEFT JOIN categories c ON c.id = t.category_id AND c.user_id = t.user_id
WHERE t.deleted_at IS NULL AND t.category_id IS NOT NULL AND c.id IS NULL;
