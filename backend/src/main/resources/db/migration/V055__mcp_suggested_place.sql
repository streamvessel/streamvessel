-- The place a user last picked to share with an AI app, offered first on the OAuth consent screen
-- (docs/design-notes/mcp-server.md, Suggested place). One row per user, replaced on each pick, and
-- read only until expires_at (15 minutes after the pick). An expired row is ignored, never served.
-- In the database rather than in memory because the extension sets it and the browser's consent
-- page reads it, possibly on another instance.
--
-- Empty-string sentinels as in mcp_token_scope. No FOREIGN KEY, as elsewhere.
CREATE TABLE mcp_suggested_place (
    user_id       BIGINT                   NOT NULL,
    connection_id UUID                     NOT NULL,
    bucket        VARCHAR(255)             NOT NULL DEFAULT '',
    key_prefix    VARCHAR(1024)            NOT NULL DEFAULT '',
    expires_at    TIMESTAMP WITH TIME ZONE NOT NULL,
    PRIMARY KEY (user_id)
);
