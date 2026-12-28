-- The AI services a user brings to the assistant (docs/design-notes/assistant.md). The key is
-- encrypted with EncryptorService under the row's own salt and never answered back.
CREATE TABLE assistant_ai_services (
    id         UUID                     NOT NULL,
    user_id    BIGINT                   NOT NULL,
    kind       VARCHAR(32)              NOT NULL,
    name       VARCHAR(100)             NOT NULL,
    base_url   VARCHAR(2048),
    model      VARCHAR(200)             NOT NULL,
    api_key    TEXT                     NOT NULL,
    salt       VARCHAR(64)              NOT NULL,
    is_default BOOLEAN                  NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT ck_assistant_ai_services_kind CHECK (kind IN ('ANTHROPIC', 'OPENAI', 'OPENAI_COMPATIBLE'))
);

-- A new table, empty: a plain index takes no lock anyone waits on.
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX idx_assistant_ai_services_user ON assistant_ai_services (user_id, created_at);
