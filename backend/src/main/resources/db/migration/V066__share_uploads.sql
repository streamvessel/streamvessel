-- What an Upload only recipient sent the owner (docs/design-notes/connection-sharing.md, What an
-- Upload only person sent). One row per share and key: a key under an Upload only share can be
-- written once, since the person cannot replace it.
--
-- A row starts waiting when the backend signs the person's single-PUT link (signed_at,
-- link_expires_at) and is settled once the object is seen (size, uploaded_at). A multipart upload,
-- which the backend completes itself, is written settled. Only the owner reads them, and revoking
-- the share deletes them. No FOREIGN KEY, as elsewhere.
CREATE TABLE share_uploads (
    id              UUID                     NOT NULL,
    share_id        UUID                     NOT NULL,
    bucket          VARCHAR(255)             NOT NULL,
    object_key      VARCHAR(1024)            NOT NULL,
    size            BIGINT,
    signed_at       TIMESTAMP WITH TIME ZONE,
    link_expires_at TIMESTAMP WITH TIME ZONE,
    uploaded_at     TIMESTAMP WITH TIME ZONE,
    PRIMARY KEY (id),
    CONSTRAINT uq_share_uploads_key UNIQUE (share_id, bucket, object_key)
);

-- Read as "this share's newest uploads". Not CONCURRENTLY: the table is new (.squawk.toml).
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX idx_share_uploads_uploaded ON share_uploads (share_id, uploaded_at);
