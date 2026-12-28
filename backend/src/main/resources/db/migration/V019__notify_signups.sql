-- Notify-me sign-ups from streamvessel.com (see docs/design-notes/notify-signups.md).
-- One row per email, upserted: topics union, names replaced when given, news consent never
-- flips back to false here (withdrawal is a support request).
-- Rows are kept until the person asks for removal; there is no automatic purge. client_ip exists
-- only for the per-IP ceiling and is overwritten on every submission.

CREATE TABLE notify_signups (
    id            UUID                     NOT NULL,
    email         VARCHAR(254)             NOT NULL,
    first_name    VARCHAR(100),
    last_name     VARCHAR(100),
    company       VARCHAR(200),
    topics        VARCHAR(64)              NOT NULL,
    news_consent  BOOLEAN                  NOT NULL DEFAULT FALSE,
    consent_at    TIMESTAMP WITH TIME ZONE,
    source        VARCHAR(255),
    client_ip     VARCHAR(45),
    created_at    TIMESTAMP WITH TIME ZONE NOT NULL,
    updated_at    TIMESTAMP WITH TIME ZONE NOT NULL,
    PRIMARY KEY (id)
);

CREATE UNIQUE INDEX uq_notify_signups_email ON notify_signups (email);
-- The per-IP ceiling counts rows one address last touched (created or updated) in the last hour.
CREATE INDEX idx_notify_signups_ip_time ON notify_signups (client_ip, updated_at);
