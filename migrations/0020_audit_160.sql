-- Registro dell'audit del 30 novembre 2026.
-- Caso 108: ogni evento di notifica riconoscibile (codice del comando o ora della notifica) si prenota una volta sola,
-- così due consegne simultanee non creano due spese.
CREATE TABLE capture_claims (
  user_id TEXT NOT NULL,
  hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, hash)
) WITHOUT ROWID;

-- Caso 40: data effettiva della quotazione (il venerdì per una richiesta del sabato), distinta dalla data richiesta.
ALTER TABLE fx_rates ADD COLUMN rate_date TEXT;
