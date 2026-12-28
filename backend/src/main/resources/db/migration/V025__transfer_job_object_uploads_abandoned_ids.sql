-- Upload ids abandoned for one (job, source key) before being confirmed gone, so terminal cleanup
-- can still find and re-abort them even after a fresh upload - or no upload at all - has replaced
-- upload_id above for that same row. A successful abort is not proof the upload is gone: a part
-- already on the wire when it ran can still land afterward and reopen it, so the id must survive
-- somewhere until a later abort actually confirms NoSuchUpload. See transfer-engine.md.
--
-- Nullable: an old worker's insert, written before this column existed, has nothing to put here,
-- and TransferRunner reads a null the same as an empty list.
ALTER TABLE transfer_job_object_uploads ADD COLUMN abandoned_upload_ids TEXT;
