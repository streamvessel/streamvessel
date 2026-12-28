-- OAuth sign-in for the MCP server. See docs/design-notes/mcp-oauth.md.
--
-- An OAuth grant is a row in mcp_access_token (kind = 'OAUTH'), so token scopes, audit rows, the
-- rate limit and the session cap key on it unchanged. It has no secret of its own, so token_hash
-- and token_prefix become nullable; Postgres allows many NULLs under the UNIQUE constraint. kind is
-- VARCHAR for the same reason scope is.
ALTER TABLE mcp_access_token ADD COLUMN kind VARCHAR(16) NOT NULL DEFAULT 'PERSONAL';
ALTER TABLE mcp_access_token ALTER COLUMN token_hash DROP NOT NULL;
ALTER TABLE mcp_access_token ALTER COLUMN token_prefix DROP NOT NULL;

-- Clients registered through open DCR: public clients only, so no secret column. Scopes, grant
-- types and token settings are the same for every client and are applied in code. No FOREIGN KEYs
-- here or below, matching the rest of the schema.
CREATE TABLE mcp_oauth_client (
    id             VARCHAR(64)              NOT NULL,
    client_id      VARCHAR(64)              NOT NULL,
    client_name    VARCHAR(100),
    redirect_uris  TEXT                     NOT NULL,
    created_at     TIMESTAMP WITH TIME ZONE NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT uq_mcp_oauth_client_client_id UNIQUE (client_id)
);

CREATE INDEX idx_mcp_oauth_client_created ON mcp_oauth_client (created_at);

-- One row per authorization, holding hashes only. Every lookup is by hash, so each hash column is
-- unique (NULLs allowed). The request fields are the client's own values, of no fixed length.
CREATE TABLE mcp_oauth_authorization (
    id                           VARCHAR(64)              NOT NULL,
    version                      BIGINT                   NOT NULL,
    registered_client_id         VARCHAR(64)              NOT NULL,
    principal_name               VARCHAR(255)             NOT NULL,
    authorized_scopes            VARCHAR(255)             NOT NULL,
    created_at                   TIMESTAMP WITH TIME ZONE NOT NULL,
    request_authorization_uri    TEXT,
    request_redirect_uri         TEXT,
    request_scopes               VARCHAR(255),
    request_state                TEXT,
    request_additional           TEXT,
    state_hash                   VARCHAR(64),
    code_hash                    VARCHAR(64),
    code_issued_at               TIMESTAMP WITH TIME ZONE,
    code_expires_at              TIMESTAMP WITH TIME ZONE,
    code_invalidated             BOOLEAN                  NOT NULL DEFAULT FALSE,
    access_hash                  VARCHAR(64),
    access_issued_at             TIMESTAMP WITH TIME ZONE,
    access_expires_at            TIMESTAMP WITH TIME ZONE,
    access_invalidated           BOOLEAN                  NOT NULL DEFAULT FALSE,
    previous_access_hash         VARCHAR(64),
    previous_access_expires_at   TIMESTAMP WITH TIME ZONE,
    refresh_hash                 VARCHAR(64),
    refresh_issued_at            TIMESTAMP WITH TIME ZONE,
    refresh_expires_at           TIMESTAMP WITH TIME ZONE,
    refresh_invalidated          BOOLEAN                  NOT NULL DEFAULT FALSE,
    previous_refresh_hash        VARCHAR(64),
    previous_refresh_rotated_at  TIMESTAMP WITH TIME ZONE,
    previous_refresh_retried     BOOLEAN                  NOT NULL DEFAULT FALSE,
    consent_user_id              BIGINT,
    consent_expires_at           TIMESTAMP WITH TIME ZONE,
    grant_id                     UUID,
    PRIMARY KEY (id),
    CONSTRAINT uq_mcp_oauth_authorization_state UNIQUE (state_hash),
    CONSTRAINT uq_mcp_oauth_authorization_code UNIQUE (code_hash),
    CONSTRAINT uq_mcp_oauth_authorization_access UNIQUE (access_hash),
    CONSTRAINT uq_mcp_oauth_authorization_previous_access UNIQUE (previous_access_hash),
    CONSTRAINT uq_mcp_oauth_authorization_refresh UNIQUE (refresh_hash),
    CONSTRAINT uq_mcp_oauth_authorization_previous_refresh UNIQUE (previous_refresh_hash)
);

-- The client purge asks whether any authorization refers to a client; revocation deletes by grant.
CREATE INDEX idx_mcp_oauth_authorization_client ON mcp_oauth_authorization (registered_client_id);
CREATE INDEX idx_mcp_oauth_authorization_grant ON mcp_oauth_authorization (grant_id);
-- One index per purge, so each bounded delete reads only the rows it removes: those never exchanged
-- for tokens, and those whose refresh token has expired.
CREATE INDEX idx_mcp_oauth_authorization_abandoned ON mcp_oauth_authorization (created_at)
    WHERE grant_id IS NULL;
CREATE INDEX idx_mcp_oauth_authorization_refresh_expires ON mcp_oauth_authorization (refresh_expires_at);

-- Every refresh token a connection has rotated away from, until it would have expired anyway.
-- Presenting one again revokes the grant: an authorization row remembers only the last, and a
-- thief rotating twice would otherwise push the real client's token out of reach.
CREATE TABLE mcp_oauth_spent_refresh (
    hash        VARCHAR(64)              NOT NULL,
    grant_id    UUID                     NOT NULL,
    expires_at  TIMESTAMP WITH TIME ZONE NOT NULL,
    PRIMARY KEY (hash)
);

CREATE INDEX idx_mcp_oauth_spent_refresh_grant ON mcp_oauth_spent_refresh (grant_id);
CREATE INDEX idx_mcp_oauth_spent_refresh_expires ON mcp_oauth_spent_refresh (expires_at);
