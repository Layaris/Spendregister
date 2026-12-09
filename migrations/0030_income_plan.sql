-- Ripartizione del reddito (Statistiche, scelta del proprietario del 9 dic 2026): il piano dell'utente in JSON
-- (quote, categorie → gruppi, entrate escluse, conti di destinazione; shared/income.ts). NULL = piano consigliato.
ALTER TABLE users ADD COLUMN income_plan TEXT;

-- Il piano passa agli altri telefoni con la sincronizzazione delle impostazioni: il trigger della 0017 elenca le colonne.
DROP TRIGGER IF EXISTS sync_users_upd;
CREATE TRIGGER sync_users_upd AFTER UPDATE OF timezone, display_currency, theme, home_layout, features, hero_style, email, recovery_created_at, income_plan ON users BEGIN
  INSERT INTO sync_log (user_id, tbl, row_key) VALUES (NEW.id, 'users', NEW.id);
END;
