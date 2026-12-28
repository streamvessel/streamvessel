-- Per-token scope rows (#99): which connections, buckets and key prefixes one MCP token reaches.
--
-- No rows for a token means whole-account, which is what every token minted before this
-- migration is — so the table is additive and changes nothing on its own.
--
-- connection_id is NOT NULL rather than nullable-means-any: Postgres treats NULLs as distinct, so
-- a nullable column would let duplicate rows past the unique constraint. "Any connection" is
-- expressed by having no rows at all, which is also the shape that needs no row to be read.
--
-- Empty-string sentinels for bucket/key_prefix, matching connection_shares: an empty bucket is
-- every bucket the connection reaches, an empty prefix the whole bucket.
--
-- No FOREIGN KEY on token_id, matching the rest of the schema (entities map ids as plain columns
-- and prod carries no FKs). Rows outlive their token: revocation is a soft flag, and a revoked
-- token's scopes still describe what it could reach.

CREATE TABLE mcp_token_scope (
    id            UUID            NOT NULL,
    token_id      UUID            NOT NULL,
    connection_id UUID            NOT NULL,
    bucket        VARCHAR(255)    NOT NULL DEFAULT '',
    key_prefix    VARCHAR(1024)   NOT NULL DEFAULT '',
    PRIMARY KEY (id),
    CONSTRAINT uq_mcp_token_scope UNIQUE (token_id, connection_id, bucket, key_prefix)
);

-- Every read is "the scopes of this token", on the authentication path.
CREATE INDEX idx_mcp_token_scope_token ON mcp_token_scope (token_id);
