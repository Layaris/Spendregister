-- Notifiche di un movimento (`captures.transaction_id = ?`): markReceiptTwins (unione dell'ospite, backup «Aggiungi»)
-- le cercava per ogni movimento dell'account senza indice, movimenti × notifiche righe lette (audit dell'8 dic sera, A1).
CREATE INDEX IF NOT EXISTS captures_tx ON captures(user_id, transaction_id);
