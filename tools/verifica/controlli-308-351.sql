-- Controlli SOLO IN LETTURA sui dati già salvati, per i difetti dei casi 308-351 (docs/verifica-308-351.md).
-- Nessuna istruzione scrive: si possono eseguire e ripetere senza effetti. Ogni riparazione va decisa dopo aver letto i
-- risultati, con il proprietario, e fatta con un punto di ripristino (Time Travel di D1) prima.
-- Uso: npx wrangler d1 execute <database> --remote --file tools/verifica/controlli-308-351.sql --json
-- (attenzione al limite di righe lette: ogni controllo legge le tabelle dell'account una volta).

-- 329 · stessa ricevuta (stessa impronta) con due movimenti contati entrambi: unione dell'ospite o backup «Aggiungi».
SELECT 'caso 329' AS controllo, k1.user_id, k1.transaction_id AS primo, k2.transaction_id AS secondo, t2.amount_eur
FROM captures k1
JOIN captures k2 ON k2.user_id = k1.user_id AND k2.hash = k1.hash AND k2.transaction_id <> k1.transaction_id AND k1.received_at < k2.received_at
JOIN transactions t1 ON t1.id = k1.transaction_id AND t1.deleted_at IS NULL AND t1.duplicate_of IS NULL
JOIN transactions t2 ON t2.id = k2.transaction_id AND t2.deleted_at IS NULL AND t2.duplicate_of IS NULL;

-- 339 · copia di una ricevuta che punta a un movimento tolto: non conta nei saldi e «Unisci» risponde 409.
SELECT 'caso 339' AS controllo, t.user_id, t.id, t.amount_eur, t.duplicate_of
FROM transactions t JOIN transactions o ON o.id = t.duplicate_of
WHERE t.deleted_at IS NULL AND o.deleted_at IS NOT NULL;

-- 308 · avviso «in attesa» (non registrato) che ha prenotato il riferimento: la ricevuta vera arrivata dopo è «duplicate»
-- senza movimento. Da leggere a mano: il testo della seconda notifica dice l'importo perso.
SELECT 'caso 308' AS controllo, d.user_id, d.id AS notifica_scartata, d.received_at, substr(d.text, 1, 120) AS testo
FROM captures d
WHERE d.status = 'duplicate' AND d.transaction_id IS NULL;

-- 347 · campione della carta su una riga tolta o su una spesa riunita (non più divisa ma calibrata su una quota).
SELECT 'caso 347' AS controllo, s.user_id, s.card, s.sample_tx_id, t.deleted_at
FROM card_settings s LEFT JOIN transactions t ON t.id = s.sample_tx_id
WHERE s.sample_tx_id IS NOT NULL AND (t.id IS NULL OR t.deleted_at IS NOT NULL);

-- 337 · nomi uniti senza nessuna spesa ricorrente confermata, dove prima c'era un abbonamento automatico registrato.
SELECT 'caso 337' AS controllo, a.user_id, a.alias, a.merchant
FROM merchant_aliases a
WHERE EXISTS (SELECT 1 FROM transactions t WHERE t.user_id = a.user_id AND t.source = 'recurring' AND t.merchant = a.merchant COLLATE NOCASE AND t.deleted_at IS NULL)
  AND NOT EXISTS (SELECT 1 FROM recurring r WHERE r.user_id = a.user_id AND r.merchant = a.merchant COLLATE NOCASE AND r.status = 'confirmed');

-- 341 · spese confermate su un conto archiviato (la scelta della sola categoria approvava il conto di ripiego).
SELECT 'caso 341' AS controllo, t.user_id, t.id, t.account_id, t.occurred_at, t.amount_eur
FROM transactions t JOIN accounts a ON a.id = t.account_id
WHERE t.deleted_at IS NULL AND a.archived = 1 AND t.status = 'confirmed' AND t.source IN ('capture', 'manual');

-- 346 · quote di una spesa divisa nate da un importo letto con separatore ambiguo (la notifica originale lo dice).
SELECT 'caso 346' AS controllo, t.user_id, t.split_group, k.text
FROM transactions t JOIN captures k ON k.transaction_id = t.split_group
WHERE t.split_group IS NOT NULL AND t.deleted_at IS NULL AND k.detail LIKE '%ambiguo%'
GROUP BY t.split_group;
