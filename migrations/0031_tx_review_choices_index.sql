-- Eliminare una categoria rilegge le spese con le scelte di «Chiedimi» (`review_choices IS NOT NULL`): senza indice si
-- scorrevano tutti i movimenti dell'account a ogni eliminazione (5.000 righe lette con 5.000 movimenti; audit del
-- 12 dic 2026, quinto giro). Indice parziale: contiene solo quelle poche righe, quindi non pesa sulle scritture normali.
CREATE INDEX IF NOT EXISTS tx_review_choices ON transactions(user_id) WHERE review_choices IS NOT NULL AND deleted_at IS NULL;
