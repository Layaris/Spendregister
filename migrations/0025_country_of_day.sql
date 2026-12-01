-- Paese di ogni spesa = dove eri quel giorno (1 dic 2026, shared/countries.ts), e pagina Abbonamenti.
-- transactions.country: paese scelto a mano (codice ISO di due lettere, «EU» = zona euro); NULL = deciso da Ledgy.
-- transactions.phone_tz: 1 se l'ora è arrivata con il fuso del telefono (comando iPhone): solo allora il fuso dice dove
-- eri. MacroDroid e le spese scritte a mano hanno il fuso del bilancio, che non dice niente. Le spese di prima restano NULL.
-- trips.country: paese del viaggio; i giorni del viaggio contano lì.
ALTER TABLE transactions ADD COLUMN country TEXT;
ALTER TABLE transactions ADD COLUMN phone_tz INTEGER;
ALTER TABLE trips ADD COLUMN country TEXT;
-- recurring.rejected_tx: movimenti per cui hai risposto «No» a «È il rinnovo di…?» (JSON con gli id): non si richiede.
ALTER TABLE recurring ADD COLUMN rejected_tx TEXT;
