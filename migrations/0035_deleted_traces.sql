-- Tracce dei movimenti eliminati (27 dic 2026): `deleted_at` resta 60 giorni, poi il giro notturno toglie la riga
-- (`pruneDeleted` in worker/sync.ts). L'indice contiene solo i movimenti eliminati: una spesa normale non scrive una riga
-- in più, e la pulizia non scorre lo storico. Nessun dato cambia.
CREATE INDEX IF NOT EXISTS tx_deleted ON transactions(deleted_at) WHERE deleted_at IS NOT NULL;
