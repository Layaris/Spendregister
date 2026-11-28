-- Meno righe scritte. Misurate su D1 il 28 nov 2026 (`rows_written` delle risposte): un INSERT conta la riga, ogni
-- indice e il contatore di AUTOINCREMENT; un DELETE conta solo la riga.
-- Registro della copia sul telefono senza indice per utente: GET /api/sync legge per numero (seq > ?), che è già in
-- ordine, e con un solo account vero legge le stesse righe. Ogni modifica scrive una riga in meno (3 → 2).
DROP INDEX IF EXISTS sync_log_user;
