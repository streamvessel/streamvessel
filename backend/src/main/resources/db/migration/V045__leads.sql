-- The marketing site's "talk to us" form: one row per submission, kept until the person asks for
-- removal. client_ip exists only for the per-IP ceiling.

CREATE TABLE leads (
    id            UUID                     NOT NULL,
    email         VARCHAR(254)             NOT NULL,
    first_name    VARCHAR(100),
    last_name     VARCHAR(100),
    company       VARCHAR(200)             NOT NULL,
    role          VARCHAR(100),
    audience      VARCHAR(32)              NOT NULL,
    interests     VARCHAR(64),
    user_count    VARCHAR(16),
    message       VARCHAR(2000),
    news_consent  BOOLEAN                  NOT NULL DEFAULT FALSE,
    consent_at    TIMESTAMP WITH TIME ZONE,
    source        VARCHAR(255),
    client_ip     VARCHAR(45),
    created_at    TIMESTAMP WITH TIME ZONE NOT NULL,
    PRIMARY KEY (id)
);

-- squawk-ignore require-concurrent-index-creation
CREATE INDEX idx_leads_ip_time ON leads (client_ip, created_at);
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX idx_leads_created_at ON leads (created_at);
