-- Avvisi chiusi con la X nella Home (spesa insolita, doppioni, commissioni, budget, cattura ferma): nell'account e non
-- solo nel browser, così non tornano riaprendo l'app (1 dic 2026: l'app sulla Home dell'iPhone e Safari hanno memorie
-- separate, e con la memoria piena il salvataggio nel browser falliva in silenzio). Elenco JSON degli id, i più recenti in fondo.
ALTER TABLE users ADD COLUMN dismissed_alerts TEXT;
