-- The Zoom connector: a connection whose tokens the backend holds, and the automatic archive that
-- copies its recordings into one of the user's own S3 connections. See
-- docs/design-notes/zoom-connector.md.
--
-- Expand only. The transfer worker may still run the previous code while this deploys: it never
-- reads these tables, and it reads s3_connections through a converter that knows no 'zoom', which
-- is why the constraint is widened here and nothing writes 'zoom' until the code that reads it is
-- out (docs/database.md).
--
-- No FOREIGN KEYs, as everywhere since V001. Deleting a Zoom connection deletes its token row, its
-- archive rule and the rule's items in the application (ConnectionDeletedEvent).

-- Widening, not removing: the constraint is re-added just below with every old value and 'zoom',
-- inside the same Flyway transaction, so no reader ever sees the column unconstrained.
-- squawk-ignore ban-drop-constraint
ALTER TABLE s3_connections DROP CONSTRAINT ck_s3_connections_connector;
-- NOT VALID and then VALIDATE: the old list is a subset of the new one, so no row can fail, and
-- the table is small enough that the scan inside Flyway's transaction is brief.
ALTER TABLE s3_connections ADD CONSTRAINT ck_s3_connections_connector
    CHECK (connector IN ('s3', 'github', 'drive', 'zoom')) NOT VALID;
ALTER TABLE s3_connections VALIDATE CONSTRAINT ck_s3_connections_connector;

-- One row per connection whose provider tokens the backend holds. Provider-neutral, so a backend
-- Drive connection can reuse it. Both tokens are encrypted through EncryptorService with the row's
-- own salt; a refresh takes this row FOR UPDATE, since a provider refresh token is single-use.
CREATE TABLE oauth_connection_tokens (
    connection_id        UUID                     NOT NULL,
    provider             VARCHAR(16)              NOT NULL,
    grant_kind           VARCHAR(16)              NOT NULL,
    access_token         TEXT                     NOT NULL,
    refresh_token        TEXT                     NOT NULL,
    salt                 VARCHAR(64)              NOT NULL,
    expires_at           TIMESTAMP WITH TIME ZONE NOT NULL,
    external_account_id  VARCHAR(255),
    external_user_id     VARCHAR(255),
    time_zone            VARCHAR(64),
    status               VARCHAR(16)              NOT NULL,
    updated_at           TIMESTAMP WITH TIME ZONE NOT NULL,
    PRIMARY KEY (connection_id)
);

-- A webhook names a Zoom user or account; these find the connections it is about.
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX idx_oauth_connection_tokens_user ON oauth_connection_tokens (provider, external_user_id);
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX idx_oauth_connection_tokens_account ON oauth_connection_tokens (provider, external_account_id);

-- At most one archive rule per Zoom connection.
CREATE TABLE archive_rules (
    id                         UUID                     NOT NULL,
    user_id                    BIGINT                   NOT NULL,
    source_connection_id       UUID                     NOT NULL,
    destination_connection_id  UUID                     NOT NULL,
    destination_bucket         VARCHAR(255)             NOT NULL,
    destination_prefix         VARCHAR(1024)            NOT NULL,
    kinds                      VARCHAR(255)             NOT NULL,
    zoom_user_ids              TEXT,
    after_copy                 VARCHAR(16)              NOT NULL,
    trash_after_days           INTEGER                  NOT NULL,
    interval_hours             INTEGER                  NOT NULL,
    archive_from               DATE                     NOT NULL,
    enabled                    BOOLEAN                  NOT NULL,
    next_run_at                TIMESTAMP WITH TIME ZONE,
    last_run_at                TIMESTAMP WITH TIME ZONE,
    last_run_status            VARCHAR(16),
    last_error                 VARCHAR(1024),
    watermark                  DATE,
    claimed_by                 VARCHAR(64),
    claimed_at                 TIMESTAMP WITH TIME ZONE,
    created_at                 TIMESTAMP WITH TIME ZONE NOT NULL,
    updated_at                 TIMESTAMP WITH TIME ZONE NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT uq_archive_rules_source UNIQUE (source_connection_id)
);

-- The worker's claim scans due rules by next_run_at.
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX idx_archive_rules_due ON archive_rules (enabled, next_run_at);
-- A deleted destination disables the rules that write to it.
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX idx_archive_rules_destination ON archive_rules (destination_connection_id);

-- One row per Zoom file a rule handled: what was copied where, and whether it was trashed. The
-- destination is recorded per item, so the trash step verifies the object that was written even
-- after the rule is pointed elsewhere. destination_key is the prefix (up to 1024) plus host email,
-- date and names, hence 2048.
CREATE TABLE archive_items (
    id               UUID                     NOT NULL,
    rule_id          UUID                     NOT NULL,
    zoom_user_id     VARCHAR(255)             NOT NULL,
    meeting_uuid     VARCHAR(255)             NOT NULL,
    file_id          VARCHAR(255)             NOT NULL,
    name             VARCHAR(512)             NOT NULL,
    destination_connection_id UUID            NOT NULL,
    destination_bucket        VARCHAR(255)    NOT NULL,
    destination_key  VARCHAR(2048)            NOT NULL,
    size             BIGINT                   NOT NULL,
    status           VARCHAR(16)              NOT NULL,
    attempts         INTEGER                  NOT NULL,
    error            VARCHAR(1024),
    recording_start  TIMESTAMP WITH TIME ZONE,
    copied_at        TIMESTAMP WITH TIME ZONE,
    trashed_at       TIMESTAMP WITH TIME ZONE,
    updated_at       TIMESTAMP WITH TIME ZONE NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT uq_archive_items_rule_file UNIQUE (rule_id, file_id)
);

-- The trash step and the status counts read by rule and status.
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX idx_archive_items_rule_status ON archive_items (rule_id, status, updated_at);
