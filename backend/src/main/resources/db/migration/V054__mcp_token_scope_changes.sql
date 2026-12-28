-- A record of each place added to or removed from an MCP token or OAuth grant after it was made
-- (docs/design-notes/mcp-server.md, Changing a key's places). One row per change, written in the
-- same transaction as the change. A mint and a consent write no row: the token's own scope rows
-- describe what it was given.
--
-- The place is copied, not referenced: a removed scope row is gone, and the record must still say
-- what it named. Empty-string sentinels as in mcp_token_scope. No FOREIGN KEY, as elsewhere.
CREATE TABLE mcp_token_scope_change (
    id                 UUID                     NOT NULL,
    token_id           UUID                     NOT NULL,
    changed_by_user_id BIGINT                   NOT NULL,
    action             VARCHAR(16)              NOT NULL,
    connection_id      UUID                     NOT NULL,
    bucket             VARCHAR(255)             NOT NULL DEFAULT '',
    key_prefix         VARCHAR(1024)            NOT NULL DEFAULT '',
    changed_at         TIMESTAMP WITH TIME ZONE NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT ck_mcp_token_scope_change_action CHECK (action IN ('PLACE_ADDED', 'PLACE_REMOVED'))
);

-- Read as "the changes to this token".
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX idx_mcp_token_scope_change_token ON mcp_token_scope_change (token_id);

-- The owner's view of keys on their connections reads scope rows by connection. Not CONCURRENTLY:
-- Flyway holds a transaction open while it migrates (.squawk.toml), and mcp_token_scope is small.
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX idx_mcp_token_scope_connection ON mcp_token_scope (connection_id);
