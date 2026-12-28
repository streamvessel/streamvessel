-- "Don't ask again for this bucket" (docs/design-notes/assistant.md). Checked against the user's
-- current access at every use, so a row for a share that ended grants nothing.
CREATE TABLE assistant_consents (
    id            UUID                     NOT NULL,
    user_id       BIGINT                   NOT NULL,
    connection_id UUID                     NOT NULL,
    bucket        VARCHAR(255)             NOT NULL,
    created_at    TIMESTAMP WITH TIME ZONE NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT uq_assistant_consents_place UNIQUE (user_id, connection_id, bucket)
);
