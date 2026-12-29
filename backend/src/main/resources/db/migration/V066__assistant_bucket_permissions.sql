-- The buckets the assistant may read, per AI service (docs/design-notes/assistant.md, Assistant
-- rules, rule 1). file_permissions holds MCP file permission names, as mcp_access_token.scope does
-- (V052): LIST,OPEN.
CREATE TABLE assistant_bucket_permissions (
    id               UUID                     NOT NULL,
    user_id          BIGINT                   NOT NULL,
    ai_service_id    UUID                     NOT NULL,
    connection_id    UUID                     NOT NULL,
    bucket           VARCHAR(255)             NOT NULL,
    file_permissions VARCHAR(64)              NOT NULL,
    created_at       TIMESTAMP WITH TIME ZONE NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT uq_assistant_bucket_permissions_place
        UNIQUE (user_id, ai_service_id, connection_id, bucket),
    CONSTRAINT ck_assistant_bucket_permissions_file_permissions
        CHECK (file_permissions ~ '^(LIST|OPEN|WRITE|REPLACE_AND_DELETE)(,(LIST|OPEN|WRITE|REPLACE_AND_DELETE))*$')
);

-- assistant_consents ("don't ask again for changes here") is not carried over: changes now ask only
-- where data can be lost, and versioning, not a stored answer, is what stops that question. The table
-- is no longer read and is dropped a release later, once no running instance maps it (see V048).
