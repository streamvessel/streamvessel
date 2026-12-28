-- Per-tool-call audit for MCP tokens (#198), and the per-user setting that turns it on. Off by
-- default; see docs/design-notes/mcp-server.md.
--
-- token_id is nullable so a later non-MCP action can use the same table, and carries no FOREIGN KEY
-- (as elsewhere in this schema) because a row must outlive the token that wrote it.

ALTER TABLE users ADD COLUMN audit_log_enabled BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE audit_log (
    id            UUID            NOT NULL,
    user_id       BIGINT          NOT NULL,
    token_id      UUID,
    action        VARCHAR(64)     NOT NULL,
    connection_id UUID,
    bucket        VARCHAR(255),
    object_key    VARCHAR(1024),
    target        VARCHAR(1300),
    outcome       VARCHAR(16)     NOT NULL,
    duration_ms   INTEGER         NOT NULL,
    created_at    TIMESTAMP WITH TIME ZONE NOT NULL,
    PRIMARY KEY (id)
);

-- "What did this account do", newest first — the question the table exists to answer.
CREATE INDEX idx_audit_log_user_time ON audit_log (user_id, created_at DESC);
-- "What did this credential do", for a token someone wants to account for or revoke.
CREATE INDEX idx_audit_log_token ON audit_log (token_id);
