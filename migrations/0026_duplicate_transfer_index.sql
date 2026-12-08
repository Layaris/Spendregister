-- Eliminare un movimento cerca chi era segnato come suo doppione (`duplicate_of = ?`): senza indice si scorrevano tutti i
-- movimenti dell'account a ogni eliminazione (5.000 righe lette con 5.000 movimenti: revisione dell'8 dic 2026).
-- Indice parziale: contiene solo i possibili doppioni (pochissime righe), quindi non pesa sulle scritture normali.
CREATE INDEX IF NOT EXISTS tx_duplicate ON transactions(user_id, duplicate_of) WHERE duplicate_of IS NOT NULL;

-- Lo stesso per i due lati di un prelievo o di un giroconto (`transfer_group = ?`): aprire, cambiare o eliminare un lato
-- scorreva tutti i movimenti dell'account per trovare l'altro. Parziale come `tx_split`: solo le righe dei giroconti.
CREATE INDEX IF NOT EXISTS tx_transfer ON transactions(user_id, transfer_group) WHERE transfer_group IS NOT NULL;
