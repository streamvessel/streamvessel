-- The exact source revision a MOVE object's row was written against, so a retry that finds the row
-- already SUCCEEDED but the source still present can finish the interrupted delete against the same
-- baseline the normal path would have used, rather than either guessing or leaving it undeleted.
--
-- NULL for COPY rows, which never delete a source and so never need one - a 100,000-object COPY
-- pays nothing for a column it has no use for.
ALTER TABLE transfer_job_objects ADD COLUMN source_revision TEXT;
