-- Background object transfers between a user's own connections (part 1 of the transfer engine).

CREATE TABLE transfer_jobs (
    id                        UUID            NOT NULL,
    user_id                   BIGINT          NOT NULL,
    source_connection_id      UUID            NOT NULL,
    source_bucket             VARCHAR(255)    NOT NULL,
    source_prefix             VARCHAR(1024)   NOT NULL,
    source_keys               TEXT,
    destination_connection_id UUID            NOT NULL,
    destination_bucket        VARCHAR(255)    NOT NULL,
    destination_prefix        VARCHAR(1024)   NOT NULL,
    mode                      VARCHAR(16)     NOT NULL,
    status                    VARCHAR(16)     NOT NULL,
    objects_total             BIGINT          NOT NULL,
    objects_done              BIGINT          NOT NULL,
    objects_failed            BIGINT          NOT NULL,
    bytes_total               BIGINT          NOT NULL,
    bytes_done                BIGINT          NOT NULL,
    server_side_bytes         BIGINT          NOT NULL,
    error_text                TEXT,
    worker_id                 VARCHAR(255),
    attempt                   INTEGER         NOT NULL,
    created_at                TIMESTAMP WITH TIME ZONE NOT NULL,
    started_at                TIMESTAMP WITH TIME ZONE,
    finished_at               TIMESTAMP WITH TIME ZONE,
    heartbeat_at              TIMESTAMP WITH TIME ZONE,
    PRIMARY KEY (id)
);

CREATE INDEX idx_transfer_jobs_claim ON transfer_jobs (status, created_at);
CREATE INDEX idx_transfer_jobs_user ON transfer_jobs (user_id, created_at DESC);
