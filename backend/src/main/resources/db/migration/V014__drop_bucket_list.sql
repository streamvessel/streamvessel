-- Drops s3_connections.bucket_list (#110 follow-up).
--
-- It was a display list behind the bucket picker, and briefly a boundary on the MCP write tools
-- alone. It could not be set: the field is commented out of the web app's connection form and was
-- never bound in the extension's, so only rows predating that carry a value.
--
-- What a connection reaches is bucket_path, enforced by ScopedStorageGateway where the gateway is
-- built. A connection with no bucket_path answers the picker from a live ListBuckets, which is
-- what an empty bucket_list already did.

ALTER TABLE s3_connections DROP COLUMN IF EXISTS bucket_list;
