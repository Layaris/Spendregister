-- Eccezioni esplicite alla registrazione automatica. Le vecchie righe non cambiano.
ALTER TABLE recurring ADD COLUMN skipped_dates TEXT;
