-- Checkpoint for a multipart upload still in progress, so an interrupted transfer resumes from
-- where it stopped instead of restarting a large object from its first byte (#277).
--
-- A separate table, not columns on transfer_job_objects: that table is documented as one row per
-- object as the worker FINISHES it, and its two endpoint-serving indexes and unique-replace-on-retry
-- semantics are all built around that. An in-progress row here never appears in it, and is removed
-- only once its object finishes SUCCEEDED, or once its job reaches a terminal status with the upload
-- aborted (TransferRunner#abandonOpenUploads) - never merely because the object failed, since that is
-- exactly the row a later attempt reads back to resume. See transfer-engine.md.
--
-- Foreign key with ON DELETE CASCADE, matching transfer_job_objects: a checkpoint has no meaning
-- once its job is gone.
CREATE TABLE transfer_job_object_uploads (
    id               UUID                     NOT NULL,
    job_id           UUID                     NOT NULL REFERENCES transfer_jobs (id) ON DELETE CASCADE,
    source_key       VARCHAR(1024)            NOT NULL,
    destination_key  VARCHAR(2048)            NOT NULL,
    upload_id        TEXT                     NOT NULL,
    part_size        BIGINT                   NOT NULL,
    expected_etag    VARCHAR(1024),
    attributes       TEXT                     NOT NULL,
    parts            TEXT                     NOT NULL,
    updated_at       TIMESTAMP WITH TIME ZONE NOT NULL,
    PRIMARY KEY (id),
    -- One open upload per object per job; a fresh checkpoint replaces a stale one rather than
    -- duplicating it, the same replace-on-retry shape transfer_job_objects uses.
    CONSTRAINT uq_transfer_job_object_uploads UNIQUE (job_id, source_key)
);
