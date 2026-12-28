-- Personal access tokens for the MCP server (#96).
--
-- No FOREIGN KEY on user_id: the entities map it as a plain Long (not @ManyToOne),
-- so prod carries no FKs — see the V001 header.
--
-- scope is VARCHAR, not the SMALLINT ordinal used elsewhere: this is a permission
-- column, and an ordinal would silently re-grant every existing token if a tier were
-- ever inserted between two others.
--
-- token_hash is VARCHAR(64), not CHAR(64): a String field maps to varchar, and
-- Hibernate's validator compares type codes (CHAR != VARCHAR).

CREATE TABLE mcp_access_token (
    id            UUID            NOT NULL,
    user_id       BIGINT          NOT NULL,
    name          VARCHAR(100)    NOT NULL,
    token_hash    VARCHAR(64)     NOT NULL,
    token_prefix  VARCHAR(16)     NOT NULL,
    scope         VARCHAR(16)     NOT NULL,
    created_at    TIMESTAMP WITH TIME ZONE NOT NULL,
    last_used_at  TIMESTAMP WITH TIME ZONE,
    expires_at    TIMESTAMP WITH TIME ZONE,
    revoked_at    TIMESTAMP WITH TIME ZONE,
    PRIMARY KEY (id),
    CONSTRAINT uq_mcp_access_token_hash UNIQUE (token_hash)
);

CREATE INDEX idx_mcp_access_token_user ON mcp_access_token (user_id);
