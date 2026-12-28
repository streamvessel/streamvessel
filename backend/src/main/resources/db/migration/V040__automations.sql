-- Automations, stage 1: a subscription watches a folder and posts each new file to the user's app.
-- Design: epic #441; API: docs/design-notes/webhook-api.md.
--
-- No foreign keys on user_id, connection_id, token_id or subscription_id: entities map them as
-- plain columns and prod has no FKs (see the V001 header). The service deletes a subscription's
-- child rows itself; WebhookTokenCleanup deletes subscriptions whose token is revoked or expired.
--
-- Every enum column has a CHECK, so an unknown value fails on write instead of breaking the whole
-- listing on read. They store the Java constant name, except webhook_event.type, which holds the
-- event type as sent (object.created).

-- A token's automations permission and listing purpose. Existing tokens and grants get NONE and
-- AGENT, so this migration grants nothing.
ALTER TABLE mcp_access_token
    ADD COLUMN automations VARCHAR(16) NOT NULL DEFAULT 'NONE',
    ADD COLUMN purpose     VARCHAR(16) NOT NULL DEFAULT 'AGENT';
-- NOT VALID then VALIDATE, as squawk asks for a live table. Inside Flyway's one transaction the
-- ADD CONSTRAINT lock is held to commit either way; on a table of a few rows per user that is brief.
ALTER TABLE mcp_access_token
    ADD CONSTRAINT ck_mcp_access_token_automations CHECK (automations IN ('NONE', 'VIEW', 'MANAGE')) NOT VALID;
ALTER TABLE mcp_access_token VALIDATE CONSTRAINT ck_mcp_access_token_automations;
ALTER TABLE mcp_access_token
    ADD CONSTRAINT ck_mcp_access_token_purpose CHECK (purpose IN ('AGENT', 'AUTOMATION')) NOT VALID;
ALTER TABLE mcp_access_token VALIDATE CONSTRAINT ck_mcp_access_token_purpose;

-- salt: EncryptorService salt for this row's secret, previous secret and header value.
-- target_host: the approval key, lowercased, with its port when not 443.
-- scan_floor, scan_seen: the watch's place; null until the first check.
-- check_lease_until, version: let the worker claim a check without running it twice.
CREATE TABLE webhook_subscription (
    id                         UUID                     NOT NULL,
    user_id                    BIGINT                   NOT NULL,
    token_id                   UUID,
    name                       VARCHAR(100)             NOT NULL,
    connection_id              UUID                     NOT NULL,
    bucket                     VARCHAR(255)             NOT NULL,
    prefix                     VARCHAR(1024)            NOT NULL,
    recursive                  BOOLEAN                  NOT NULL,
    glob                       VARCHAR(200),
    interval_seconds           INTEGER                  NOT NULL,
    target_url                 VARCHAR(2048)            NOT NULL,
    target_host                VARCHAR(260)             NOT NULL,
    link_minutes               INTEGER                  NOT NULL,
    signature_enabled          BOOLEAN                  NOT NULL,
    salt                       VARCHAR(64)              NOT NULL,
    secret_encrypted           VARCHAR(512),
    previous_secret_encrypted  VARCHAR(512),
    previous_secret_until      TIMESTAMP WITH TIME ZONE,
    header_name                VARCHAR(64),
    header_value_encrypted     VARCHAR(2048),
    managed_by                 VARCHAR(16),
    managed_workflow_id        VARCHAR(200),
    managed_workflow_name      VARCHAR(200),
    managed_editor_url         VARCHAR(2048),
    status                     VARCHAR(32)              NOT NULL,
    missed_events              BIGINT                   NOT NULL,
    failing_since              TIMESTAMP WITH TIME ZONE,
    last_status_code           INTEGER,
    last_checked_at            TIMESTAMP WITH TIME ZONE,
    next_check_at              TIMESTAMP WITH TIME ZONE,
    check_lease_until          TIMESTAMP WITH TIME ZONE,
    last_sent_at               TIMESTAMP WITH TIME ZONE,
    scan_floor                 TIMESTAMP WITH TIME ZONE,
    scan_seen                  BYTEA,
    created_at                 TIMESTAMP WITH TIME ZONE NOT NULL,
    created_by_type            VARCHAR(16)              NOT NULL,
    created_by_name            VARCHAR(100),
    version                    BIGINT                   NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT ck_webhook_subscription_status
        CHECK (status IN ('ACTIVE', 'PAUSED', 'PENDING_APPROVAL', 'FAILING', 'TOO_LARGE', 'DISABLED')),
    CONSTRAINT ck_webhook_subscription_managed_by CHECK (managed_by IS NULL OR managed_by IN ('N8N')),
    CONSTRAINT ck_webhook_subscription_created_by CHECK (created_by_type IN ('WEB', 'TOKEN', 'OAUTH'))
);

-- These indexes are on tables created empty in this file, so a plain index blocks nothing.
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX idx_webhook_subscription_user ON webhook_subscription (user_id);
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX idx_webhook_subscription_token ON webhook_subscription (token_id) WHERE token_id IS NOT NULL;
-- The worker's claim: due checks of subscriptions that are checked at all.
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX idx_webhook_subscription_due ON webhook_subscription (next_check_at)
    WHERE status IN ('ACTIVE', 'FAILING');

-- Hosts the user approved for sending; written only from a web session.
CREATE TABLE webhook_trusted_host (
    id           UUID                     NOT NULL,
    user_id      BIGINT                   NOT NULL,
    host         VARCHAR(260)             NOT NULL,
    approved_at  TIMESTAMP WITH TIME ZONE NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT uq_webhook_trusted_host UNIQUE (user_id, host)
);

-- The details panel's history: who created, changed or paused a subscription, and every reveal of
-- its secret or header. actor_type null means the server acted.
CREATE TABLE webhook_activity (
    id               UUID                     NOT NULL,
    subscription_id  UUID                     NOT NULL,
    action           VARCHAR(32)              NOT NULL,
    actor_type       VARCHAR(16),
    token_id         UUID,
    actor_name       VARCHAR(100),
    at               TIMESTAMP WITH TIME ZONE NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT ck_webhook_activity_actor CHECK (actor_type IS NULL OR actor_type IN ('WEB', 'TOKEN', 'OAUTH')),
    CONSTRAINT ck_webhook_activity_action CHECK (action IN (
        'CREATED', 'UPDATED', 'PAUSED', 'RESUMED', 'DISABLED', 'ADDRESS_APPROVED', 'SECRET_REVEALED',
        'SECRET_ROTATED', 'SECRET_SET', 'HEADER_REVEALED', 'HEADER_SET', 'HEADER_CLEARED'))
);

-- squawk-ignore require-concurrent-index-creation
CREATE INDEX idx_webhook_activity_subscription ON webhook_activity (subscription_id, at);

-- The outbox. id is the event id sent as webhook-id ("evt_..."), stable across retries.
-- payload is the JSON body as sent; purged after 7 days.
CREATE TABLE webhook_event (
    id             VARCHAR(40)              NOT NULL,
    connection_id  UUID                     NOT NULL,
    bucket         VARCHAR(255)             NOT NULL,
    object_key     VARCHAR(1024),
    size           BIGINT,
    type           VARCHAR(32)              NOT NULL,
    payload        TEXT                     NOT NULL,
    created_at     TIMESTAMP WITH TIME ZONE NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT ck_webhook_event_type CHECK (type IN ('object.created', 'automation.test'))
);

-- One event to one subscription, with its retries.
CREATE TABLE webhook_delivery (
    id                UUID                     NOT NULL,
    event_id          VARCHAR(40)              NOT NULL,
    subscription_id   UUID                     NOT NULL,
    test              BOOLEAN                  NOT NULL,
    status            VARCHAR(16)              NOT NULL,
    attempt           INTEGER                  NOT NULL,
    next_attempt_at   TIMESTAMP WITH TIME ZONE,
    last_attempt_at   TIMESTAMP WITH TIME ZONE,
    last_status_code  INTEGER,
    last_error        VARCHAR(500),
    last_duration_ms  BIGINT,
    created_at        TIMESTAMP WITH TIME ZONE NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT ck_webhook_delivery_status CHECK (status IN ('PENDING', 'DELIVERED', 'DEAD'))
);

-- squawk-ignore require-concurrent-index-creation
CREATE INDEX idx_webhook_delivery_subscription ON webhook_delivery (subscription_id, created_at);
-- The worker's claim: deliveries waiting for their next attempt.
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX idx_webhook_delivery_due ON webhook_delivery (next_attempt_at) WHERE status = 'PENDING';
