-- One row per object as a transfer job finishes it: durable provenance for a PARTIAL job, readable
-- by the owner instead of living only in the worker's log (part 3 of the transfer engine).
--
-- Foreign key with ON DELETE CASCADE, unlike the rest of this schema: these rows have no meaning
-- once their job is gone, so a job delete must take them with it rather than leaving orphans behind.

-- destination_key is 2048, not 1024: it is destinationPrefix (up to 1024 once normalized) plus the
-- source key's suffix below sourcePrefix (up to 1024, since a source key is never longer than that)
-- - up to 2048 combined, not the 1024 either half is capped at alone.
CREATE TABLE transfer_job_objects (
    id               UUID                     NOT NULL,
    job_id           UUID                     NOT NULL REFERENCES transfer_jobs (id) ON DELETE CASCADE,
    source_key       VARCHAR(1024)            NOT NULL,
    destination_key  VARCHAR(2048)            NOT NULL,
    outcome          VARCHAR(16)              NOT NULL,
    bytes            BIGINT                   NOT NULL,
    server_side      BOOLEAN,
    error_text       TEXT,
    finished_at      TIMESTAMP WITH TIME ZONE NOT NULL,
    PRIMARY KEY (id),
    -- A requeued job re-copies every object, so the same object finishes more than once across
    -- attempts; this is what lets the later write replace the earlier one instead of duplicating it.
    CONSTRAINT uq_transfer_job_objects UNIQUE (job_id, source_key)
);

-- Two indexes, one per query shape the endpoint actually runs: the default listing filters only on
-- job_id and sorts by finished_at DESC, id; outcome sitting between them in a single combined index
-- would leave that sort unserved whenever outcome itself isn't part of the filter.
CREATE INDEX idx_transfer_job_objects_job ON transfer_job_objects (job_id, finished_at DESC, id);
CREATE INDEX idx_transfer_job_objects_job_outcome ON transfer_job_objects (job_id, outcome, finished_at DESC, id);
