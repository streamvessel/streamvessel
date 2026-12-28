-- The signing region each bucket on a custom-endpoint connection answered to, learned from the
-- provider's own wrong-region refusals: {"service": "eu-cz-1", "buckets": {"photos": "eu-cz-1"}}.
-- "service" is the region ListBuckets answered to, the guess for a bucket not seen yet.
--
-- Written only by targeted jsonb merges (S3ConnectionRepository), never by saving the entity, so a
-- region learned on one request cannot be lost to a connection save or to a region learned for
-- another bucket at the same moment. Null until something is learned, and cleared when the
-- connection's endpoint or access key changes.

ALTER TABLE s3_connections ADD COLUMN region_hints JSONB;
