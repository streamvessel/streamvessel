-- One-shot authorization codes handed to a packaged client at the end of the OAuth dance (#166).
--
-- Mirrors V010__client_access_token.sql: no FOREIGN KEY on user_id (the entities map it as a plain
-- Long, so prod carries no FKs — see the V001 header), and VARCHAR(64) rather than CHAR(64) because
-- a String field maps to varchar and Hibernate's validator compares type codes.
--
-- code_challenge is NOT NULL on purpose. The callback allowlist is per-extension-id and therefore
-- identical across every install of a published build, so PKCE is the only thing binding a code to
-- the instance that started the flow. A nullable column would let a flow started without a
-- challenge yield a code bound to nothing.

CREATE TABLE client_auth_code (
    id             UUID            NOT NULL,
    user_id        BIGINT          NOT NULL,
    code_hash      VARCHAR(64)     NOT NULL,
    code_challenge VARCHAR(128)    NOT NULL,
    created_at     TIMESTAMP WITH TIME ZONE NOT NULL,
    expires_at     TIMESTAMP WITH TIME ZONE NOT NULL,
    used_at        TIMESTAMP WITH TIME ZONE,
    PRIMARY KEY (id),
    CONSTRAINT uq_client_auth_code_hash UNIQUE (code_hash)
);

CREATE INDEX idx_client_auth_code_user ON client_auth_code (user_id);

-- The purge scans by expires_at alone; the index above leads with user_id and cannot serve it.
-- Same reason as V010's expiry index and V004's login_challenges index.
CREATE INDEX idx_client_auth_code_expires ON client_auth_code (expires_at);
