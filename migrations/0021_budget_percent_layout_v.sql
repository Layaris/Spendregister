-- Budget totale in percentuale delle entrate del mese prima (caso 31 dell'audit del 30 nov 2026, scelta del proprietario):
-- `percent` in centesimi di punto (2000 = 20%) sulla riga '*'; NULL = importo fisso (`amount`).
ALTER TABLE budgets ADD COLUMN percent INTEGER;

-- Versione della disposizione della Home salvata nell'account (caso 145): un telefono nuovo non rifà la migrazione
-- delle schede su una disposizione già scelta altrove. Le disposizioni esistenti sono già della versione 3.
ALTER TABLE users ADD COLUMN home_layout_v INTEGER;
UPDATE users SET home_layout_v = 3 WHERE home_layout IS NOT NULL;
