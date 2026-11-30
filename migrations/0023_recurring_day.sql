-- Giorno del mese scelto per una spesa ricorrente (caso 192): la rata del 31 resta del 31 anche dopo febbraio, quando
-- la data salvata (last_date) è diventata il 28. Le settimanali non lo usano.
ALTER TABLE recurring ADD COLUMN day INTEGER;
UPDATE recurring SET day = CAST(substr(last_date, 9, 2) AS INTEGER) WHERE last_date IS NOT NULL AND period <> 'week';
