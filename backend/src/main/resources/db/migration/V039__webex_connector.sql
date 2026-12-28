-- The Webex connector: a connection whose tokens the backend holds in oauth_connection_tokens
-- (provider 'webex'), archived by the same archive_rules and archive_items as Zoom's. See
-- docs/design-notes/webex-connector.md.
--
-- Expand only, as V034 did for 'zoom': the constraint is widened here and nothing writes 'webex'
-- until the code that reads it is out (docs/database.md).

-- Widening, not removing: the constraint is re-added just below with every old value and 'webex',
-- inside the same Flyway transaction, so no reader ever sees the column unconstrained.
-- squawk-ignore ban-drop-constraint
ALTER TABLE s3_connections DROP CONSTRAINT ck_s3_connections_connector;
-- NOT VALID and then VALIDATE: the old list is a subset of the new one, so no row can fail.
ALTER TABLE s3_connections ADD CONSTRAINT ck_s3_connections_connector
    CHECK (connector IN ('s3', 'github', 'drive', 'zoom', 'webex')) NOT VALID;
ALTER TABLE s3_connections VALIDATE CONSTRAINT ck_s3_connections_connector;
