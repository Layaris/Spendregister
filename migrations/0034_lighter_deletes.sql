-- Eliminare una categoria controlla che nessun movimento e nessuna sottocategoria la usi ancora (chiavi esterne): il
-- controllo cerca per sola categoria, e l'indice per utente e categoria non lo aiutava. Ogni categoria tolta rileggeva
-- quindi TUTTI i movimenti di tutti: con 5.000 movimenti, le 80 categorie di un solo ospite vuoto tolto dalla pulizia
-- notturna costavano 441.803 righe lette (fino a 40 ospiti per notte, contro 5 milioni al giorno del piano gratuito).
-- Stesse colonne in ordine inverso: nessuna scrittura in più per movimento, stesse ricerche di prima (24 dic 2026).
CREATE INDEX IF NOT EXISTS tx_category_user ON transactions(category_id, user_id);
DROP INDEX IF EXISTS tx_user_category;
CREATE INDEX IF NOT EXISTS categories_parent ON categories(parent_id) WHERE parent_id IS NOT NULL;

-- L'indice delle notifiche per data serve solo al cron, per quelle scartate o in attesa della categoria: senza le altre
-- resta piccolo, e una notifica diventata subito spesa scrive una riga in meno. Le due query del cron ripetono
-- `status <> 'created'`, altrimenti SQLite non può usarlo.
CREATE INDEX IF NOT EXISTS captures_open ON captures(received_at) WHERE status <> 'created';
DROP INDEX IF EXISTS captures_received;
