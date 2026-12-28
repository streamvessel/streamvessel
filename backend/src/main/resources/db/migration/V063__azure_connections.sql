-- Azure Blob Storage connections: the account name in access_key, a SAS token or an account key in
-- secret_key. See docs/design-notes/azure-connections.md.
--
-- Expand only, as V039 did for 'webex'.

-- An encrypted SAS token does not fit in 255 characters. Raising a varchar's limit only
-- changes the catalog: Postgres neither rewrites nor scans the table for it.
-- squawk-ignore changing-column-type
ALTER TABLE s3_connections ALTER COLUMN secret_key TYPE VARCHAR(4096);

-- Widening, not removing: the constraint is re-added just below with every old value and 'azure',
-- inside the same Flyway transaction, so no reader ever sees the column unconstrained.
-- squawk-ignore ban-drop-constraint
ALTER TABLE s3_connections DROP CONSTRAINT ck_s3_connections_connector;
-- NOT VALID and then VALIDATE: the old list is a subset of the new one, so no row can fail.
ALTER TABLE s3_connections ADD CONSTRAINT ck_s3_connections_connector
    CHECK (connector IN ('s3', 'github', 'drive', 'zoom', 'webex', 'azure')) NOT VALID;
ALTER TABLE s3_connections VALIDATE CONSTRAINT ck_s3_connections_connector;
