-- Budget con riporto, tratti passati (scelta del proprietario, 9 dic 2026): «Solo da questo mese» e «Azzera il riporto»
-- spostano l'inizio del riporto in avanti, ma i mesi prima devono restare come erano. `rollover_past` tiene in JSON i
-- tratti di prima ([{"from":"YYYY-MM","amount":millesimi,"carry":millesimi}], in ordine): ognuno vale dal suo mese fino al
-- tratto dopo o a `rollover_from`. NULL = nessun tratto passato.
ALTER TABLE budgets ADD COLUMN rollover_past TEXT;
