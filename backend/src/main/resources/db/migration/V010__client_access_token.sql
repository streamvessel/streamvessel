-- Bearer tokens for packaged clients: the Chrome extension now, the desktop app later (#166).
--
-- No FOREIGN KEY on user_id: the entities map it as a plain Long (not @ManyToOne),
-- so prod carries no FKs — see the V001 header.
--
-- token_hash is VARCHAR(64), not CHAR(64): a String field maps to varchar, and
-- Hibernate's validator compares type codes (CHAR != VARCHAR).

CREATE TABLE client_access_token (
    id            UUID            NOT NULL,
    user_id       BIGINT          NOT NULL,
    token_hash    VARCHAR(64)     NOT NULL,
    created_at    TIMESTAMP WITH TIME ZONE NOT NULL,
    expires_at    TIMESTAMP WITH TIME ZONE NOT NULL,
    revoked_at    TIMESTAMP WITH TIME ZONE,
    PRIMARY KEY (id),
    CONSTRAINT uq_client_access_token_hash UNIQUE (token_hash)
);

CREATE INDEX idx_client_access_token_user ON client_access_token (user_id);

-- The expiry purge scans by expires_at alone; the index above leads with user_id and cannot serve
-- it. Same reason as V004's login_challenges index and V009's *_sent/*_created pairs.
CREATE INDEX idx_client_access_token_expires ON client_access_token (expires_at);
