-- The open multipart upload of an archive copy, so a copy cut short resumes from the parts the
-- destination holds instead of starting again. Null whenever no upload is open.
--
-- Expand only: nullable, no default. The previous worker never reads it, and treats an item in the
-- new COPYING status as not done, copying that file again from byte 0.
ALTER TABLE archive_items ADD COLUMN upload_id VARCHAR(1024);
