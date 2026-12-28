-- A recipient asking a connection's owner to turn on versioning for one bucket
-- (docs/design-notes/assistant.md, Asking the owner). The owner sees it until they turn
-- versioning on or dismiss it.
CREATE TABLE assistant_versioning_requests (
    id                UUID                     NOT NULL,
    requester_user_id BIGINT                   NOT NULL,
    owner_user_id     BIGINT                   NOT NULL,
    connection_id     UUID                     NOT NULL,
    bucket            VARCHAR(255)             NOT NULL,
    sent_at           TIMESTAMP WITH TIME ZONE NOT NULL,
    dismissed_at      TIMESTAMP WITH TIME ZONE,
    PRIMARY KEY (id)
);

-- A new table, empty: a plain index takes no lock anyone waits on.
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX idx_assistant_versioning_requests_requester
    ON assistant_versioning_requests (requester_user_id, connection_id, bucket, sent_at);
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX idx_assistant_versioning_requests_owner ON assistant_versioning_requests (owner_user_id, sent_at);
