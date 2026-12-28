-- Connection sharing: user 1 grants user 2 scoped access to a storage connection.
--
-- One row is one share is one scope. Granting a second path to the same person is a
-- second row; a row with empty bucket/key_prefix grants the whole connection.
--
-- Empty-string sentinels rather than NULL for bucket/key_prefix: Postgres treats NULLs as
-- distinct, so a nullable column would let duplicates past the unique constraint.
--
-- Recipients are identified by email, not user id — that makes a share to an address with no
-- account yet a pending invite that activates on signup, with no binding step.
--
-- No foreign keys, matching the rest of the schema (entities map ids as plain columns and prod
-- has none). A share deliberately outlives the connection it points at; see ConnectionShareService.

CREATE TABLE connection_shares (
    id              UUID            NOT NULL,
    connection_id   UUID            NOT NULL,
    owner_user_id   BIGINT          NOT NULL,
    recipient_email VARCHAR(255)    NOT NULL,
    bucket          VARCHAR(255)    NOT NULL DEFAULT '',
    key_prefix      VARCHAR(1024)   NOT NULL DEFAULT '',
    permission      VARCHAR(16)     NOT NULL,
    created_at      TIMESTAMP       NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT uq_connection_shares_scope UNIQUE (connection_id, recipient_email, bucket, key_prefix)
);

CREATE INDEX idx_connection_shares_recipient ON connection_shares (recipient_email);
-- The owner's own view ("everything I have shared") and every revoke/level change filter on this.
CREATE INDEX idx_connection_shares_owner ON connection_shares (owner_user_id);
CREATE INDEX idx_connection_shares_connection ON connection_shares (connection_id);
