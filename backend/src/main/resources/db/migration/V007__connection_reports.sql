-- Connection-failure reports from the browser extension (#129). Public, unauthenticated writes.
--
-- report_id is client-generated and UNIQUE: "Try again" re-sends the same id, so a duplicate means
-- the client never saw our 202 — never that there are two reports.
--
-- payload is jsonb, not text: it is queryable (payload->'client'->>'appVersion' across reports),
-- at the cost of normalizing key order and dropping duplicate keys. The email attachment is
-- therefore built from the raw request bytes, never re-read from this column.
--
-- No purge. Retention is indefinite by decision (#130); the global hourly ceiling in
-- ConnectionReportService is what bounds acute growth.

CREATE TABLE connection_reports (
    id              BIGSERIAL                NOT NULL,
    report_id       UUID                     NOT NULL,
    schema_version  INT                      NOT NULL,
    -- Denormalized out of the payload so support can query and answer without parsing it, and so
    -- reports whose notification was suppressed or lost can be recovered from columns alone.
    contact_email   VARCHAR(255)             NOT NULL,
    client_ip       VARCHAR(45)              NOT NULL,
    payload         JSONB                    NOT NULL,
    created_at      TIMESTAMP WITH TIME ZONE NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT uq_connection_reports_report_id UNIQUE (report_id)
);

-- Windowed scans: by (key, time), not by key alone. The bare created_at index serves the global
-- storage ceiling and the mail budget, which count across all reporters — the composite cannot
-- answer that scan. No index on report_id: the UNIQUE constraint's implicit one serves it.
CREATE INDEX idx_connection_reports_ip_created ON connection_reports (client_ip, created_at);
CREATE INDEX idx_connection_reports_created    ON connection_reports (created_at);
