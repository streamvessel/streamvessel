-- Passwordless email login. One row per login attempt, carrying BOTH credentials
-- (6-digit code and magic-link token); consuming either burns the row.

CREATE TABLE login_challenges (
    id               BIGSERIAL                NOT NULL,
    email            VARCHAR(255)             NOT NULL,
    code_hash        VARCHAR(255)             NOT NULL,
    link_token_hash  VARCHAR(64)              NOT NULL,
    client_ip        VARCHAR(45)              NOT NULL,
    expires_at       TIMESTAMP WITH TIME ZONE NOT NULL,
    -- Survives retirement: the daily cap sums it, so forgetting history on expiry would hand
    -- out a fresh guessing budget every 10 minutes.
    failed_attempts  SMALLINT                 NOT NULL DEFAULT 0,
    -- Reissues reuse the row, so row-counting alone cannot bound outbound mail.
    resend_count     SMALLINT                 NOT NULL DEFAULT 0,
    created_at       TIMESTAMP WITH TIME ZONE NOT NULL,
    consumed_at      TIMESTAMP WITH TIME ZONE,
    PRIMARY KEY (id)
);

-- "One live challenge per email" enforced structurally: application logic alone would race.
CREATE UNIQUE INDEX uq_login_challenges_live_email
    ON login_challenges (email) WHERE consumed_at IS NULL;

-- Magic-link lookup is by token, so a collision must be impossible, not merely unlikely.
CREATE UNIQUE INDEX uq_login_challenges_link_token_hash
    ON login_challenges (link_token_hash);

-- Rate-limit counts are windowed: they scan by (key, time), not by key alone.
CREATE INDEX idx_login_challenges_email_created ON login_challenges (email, created_at);
CREATE INDEX idx_login_challenges_ip_created    ON login_challenges (client_ip, created_at);
