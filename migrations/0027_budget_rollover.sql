-- Budget totale con riporto nell'anno (scelta del proprietario, 8 dic 2026): sulla riga '*' con importo fisso,
-- `rollover_from` (YYYY-MM) è il mese da cui l'avanzo o lo sforamento di ogni mese passa al mese dopo; a gennaio si
-- riparte da zero. NULL = budget senza riporto. `rollover_carry` (millesimi di euro, anche negativo) è il riporto già
-- presente all'inizio di quel mese: serve per cambiare l'importo «da questo mese» senza perdere quello accumulato.
ALTER TABLE budgets ADD COLUMN rollover_from TEXT;
ALTER TABLE budgets ADD COLUMN rollover_carry INTEGER;
-- Budget di categoria annuale (es. 2.000 € all'anno in Elettronica): `period` = 'year'; NULL = mensile. Conta le spese
-- da gennaio e resta fuori dai ritagli del totale mensile.
ALTER TABLE budgets ADD COLUMN period TEXT;
