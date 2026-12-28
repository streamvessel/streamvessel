-- Federated connections (#508): an S3 connection that stores no keys and gets short-lived ones by
-- trading a token for the user at the storage provider. See docs/design-notes/federated-connections.md.
--
-- Expand only. Every existing row keeps storing its keys: the default writes 'stored-key' into all
-- of them, and identity_issuer stays null.
--
-- identity_issuer is the identity provider whose user the keys are traded for, the issuer of a
-- user_identities row; set only on a federated connection.
ALTER TABLE s3_connections
    ADD COLUMN credential_mode VARCHAR(16) NOT NULL DEFAULT 'stored-key',
    ADD COLUMN identity_issuer VARCHAR(512);

-- NOT VALID then VALIDATE, as squawk asks for a live table. Every row holds the default, so none fails.
ALTER TABLE s3_connections
    ADD CONSTRAINT ck_s3_connections_credential_mode
    CHECK (credential_mode IN ('stored-key', 'federated')) NOT VALID;
ALTER TABLE s3_connections VALIDATE CONSTRAINT ck_s3_connections_credential_mode;

-- A federated row names its issuer: with none it would escape the unique index below.
ALTER TABLE s3_connections
    ADD CONSTRAINT ck_s3_connections_federated_issuer
    CHECK (credential_mode <> 'federated' OR identity_issuer IS NOT NULL) NOT VALID;
ALTER TABLE s3_connections VALIDATE CONSTRAINT ck_s3_connections_federated_issuer;

-- One federated connection per user and provider: a second sign-in reuses it, and two first
-- sign-ins at once cannot both create one. Not CONCURRENTLY: Flyway holds a transaction open while
-- it migrates, and a concurrent build waits on it for ever (.squawk.toml). s3_connections is small,
-- and the partial index holds no existing row.
-- squawk-ignore require-concurrent-index-creation
CREATE UNIQUE INDEX uq_s3_connections_federated
    ON s3_connections (user_id, identity_issuer)
    WHERE credential_mode = 'federated';
