-- Revisione del 28 nov 2026.
-- 1. Coda delle notifiche: una notifica che dà sempre errore non deve bloccare quelle dopo. Si contano i tentativi;
--    dopo 5 finisce tra le notifiche ricevute come "non registrata" (si può riprovare dall'app) e la coda va avanti.
ALTER TABLE inbound_queue ADD COLUMN tries INTEGER NOT NULL DEFAULT 0;
ALTER TABLE inbound_queue ADD COLUMN last_error TEXT;

-- 2. Righe scritte dalle operazioni grandi (svuota, import da Wallet, backup, regole sullo storico), per giorno UTC:
--    il piano gratuito di D1 ne concede 100.000 al giorno per tutto l'account Cloudflare (anche Multifolio e PackSnap).
CREATE TABLE write_quota (
  day TEXT PRIMARY KEY,
  rows INTEGER NOT NULL DEFAULT 0
);

-- 3. Indice mai usato (tutte le query su occurred_utc filtrano anche l'utente e usano tx_user_time): una scrittura in
--    meno per ogni movimento aggiunto, cambiato o tolto.
DROP INDEX IF EXISTS tx_occurred_utc;
