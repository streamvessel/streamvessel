-- Drops the table left behind by the public-sharing removal (#103).
-- V001 is baselined (recorded, not run) on prod, so the drop needs its own
-- migration — see CLAUDE.md's Database section.
--
-- V001's header explains the table's two unique indexes on uuid by pointing at
-- the SharedS3Object entity; that entity is deleted here, so the explanation
-- now only reads as history of the baseline. Both indexes go with the table.
--
-- No CASCADE: prod carries no FOREIGN KEY constraints (see the V001 header), so
-- nothing depends on this table. If that ever stops being true the migration
-- should fail the deploy rather than quietly drop whatever pointed at it.

DROP TABLE IF EXISTS shared_s3_objects;
