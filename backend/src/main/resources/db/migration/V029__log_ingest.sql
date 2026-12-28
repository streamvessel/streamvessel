-- Log ingest (#385): agents that trade a client id + secret for short-lived tokens and presigned
-- PUT URLs into their own folder of the customer's bucket. See docs/design-notes/log-ingest.md.
--
-- No FOREIGN KEYs: ids are plain columns, as everywhere since V001. Deleting a secret deletes its
-- tokens and deleting a connection revokes its agents in the application, not by cascade.
--
-- Hash columns are VARCHAR(64), not CHAR(64): a String field maps to varchar, and Hibernate's
-- validator compares type codes (CHAR != VARCHAR).

CREATE TABLE log_agent (
    id             UUID                     NOT NULL,
    client_id      VARCHAR(64)              NOT NULL,
    user_id        BIGINT                   NOT NULL,
    connection_id  UUID                     NOT NULL,
    bucket         VARCHAR(255)             NOT NULL,
    prefix         VARCHAR(1024)            NOT NULL,
    name           VARCHAR(100)             NOT NULL,
    limits         VARCHAR(512),
    created_at     TIMESTAMP WITH TIME ZONE NOT NULL,
    revoked_at     TIMESTAMP WITH TIME ZONE,
    PRIMARY KEY (id),
    CONSTRAINT uq_log_agent_client_id UNIQUE (client_id)
);

CREATE INDEX idx_log_agent_user ON log_agent (user_id);
-- Connection deletion revokes by connection_id.
CREATE INDEX idx_log_agent_connection ON log_agent (connection_id);

CREATE TABLE log_agent_secret (
    id            UUID                     NOT NULL,
    agent_id      UUID                     NOT NULL,
    secret_hash   VARCHAR(64)              NOT NULL,
    created_at    TIMESTAMP WITH TIME ZONE NOT NULL,
    expires_at    TIMESTAMP WITH TIME ZONE,
    last_used_at  TIMESTAMP WITH TIME ZONE,
    PRIMARY KEY (id),
    CONSTRAINT uq_log_agent_secret_hash UNIQUE (secret_hash)
);

CREATE INDEX idx_log_agent_secret_agent ON log_agent_secret (agent_id);

CREATE TABLE log_agent_access_token (
    token_hash  VARCHAR(64)              NOT NULL,
    agent_id    UUID                     NOT NULL,
    secret_id   UUID                     NOT NULL,
    expires_at  TIMESTAMP WITH TIME ZONE NOT NULL,
    PRIMARY KEY (token_hash)
);

CREATE INDEX idx_log_agent_access_token_secret ON log_agent_access_token (secret_id);
-- The expiry purge scans by expires_at alone.
CREATE INDEX idx_log_agent_access_token_expires ON log_agent_access_token (expires_at);

CREATE TABLE log_agent_instance (
    agent_id       UUID                     NOT NULL,
    name           VARCHAR(63)              NOT NULL,
    first_seen_at  TIMESTAMP WITH TIME ZONE NOT NULL,
    last_seen_at   TIMESTAMP WITH TIME ZONE NOT NULL,
    PRIMARY KEY (agent_id, name)
);
