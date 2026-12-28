-- Scoped connections: the owner restricts a connection to one bucket, or one prefix inside it.
--
-- Exists for restricted IAM. A key without s3:ListAllMyBuckets cannot answer "which buckets?", so
-- the connection could not be created at all; naming the one bucket up front replaces that call.
--
-- NULL, not '': every row that predates this column is unscoped and must keep behaving exactly as
-- it did, and "no scope" is genuinely the absence of one rather than an empty scope.
--
-- Width is connection_shares' bucket (255) + '/' + key_prefix (1024): the same ceiling as a share
-- scope, because the two are compared against the same S3 keys.

ALTER TABLE s3_connections ADD COLUMN bucket_path VARCHAR(1280);
