-- Registro delle richieste dei telefoni a /api/in/<token> (30 nov 2026): con il comando iPhone v4/v5 le spese non
-- arrivavano e senza un registro non si vedeva se l'automazione raggiungeva il server, cosa mandava e cosa riceveva.
-- Solo per diagnosi, visibile in Altro › Cattura; si tengono 7 giorni (cron). Mai il token.
CREATE TABLE inbound_log (
  id INTEGER PRIMARY KEY,
  user_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  at TEXT NOT NULL,
  path TEXT NOT NULL,
  version TEXT,
  content_type TEXT,
  bytes INTEGER NOT NULL,
  sample TEXT,
  status INTEGER NOT NULL,
  result TEXT
);
CREATE INDEX inbound_log_device ON inbound_log(device_id, id);
