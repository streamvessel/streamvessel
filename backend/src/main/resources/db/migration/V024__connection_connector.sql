-- A stored connection says which connector it is, so a row can describe storage that is not S3.
--
-- Every existing row becomes an S3 row with no data change: the default writes 's3' into all of
-- them. Additive-with-a-default and widening are the only shapes the transfer worker's
-- expand/contract rule allows — the worker never migrates and may still be running the previous
-- mapping while this deploys. It only ever reads these rows, and a null read into a string field
-- is fine.
--
-- Lowercase 's3', not 'S3': the API carries the lowercase form, and the entity writes it through
-- an attribute converter rather than as an enum constant name, so the column, the wire and the
-- Java type all say the same word.
--
-- access_key and service_endpoint stop being required because a connector that is not S3 has
-- neither; secret_key follows them, since an update already omits it to keep the stored one.
-- Relaxing a NOT NULL is one-way once a row uses it — restoring it needs those rows gone first.
--
-- account is the login the connection belongs to, and is null on every S3 row.
--
-- The CHECK is what keeps one bad value from being a whole-account outage: the converter
-- throws on a word it does not know, and from there the failure is the entire list, not the
-- one row. It also means a future connector needs this migration's successor deployed before
-- any code that writes its value.

ALTER TABLE s3_connections ADD COLUMN connector VARCHAR(16) NOT NULL DEFAULT 's3';
ALTER TABLE s3_connections ADD CONSTRAINT ck_s3_connections_connector
    CHECK (connector IN ('s3', 'github', 'drive'));
ALTER TABLE s3_connections ADD COLUMN account VARCHAR(255);

ALTER TABLE s3_connections ALTER COLUMN access_key DROP NOT NULL;
ALTER TABLE s3_connections ALTER COLUMN secret_key DROP NOT NULL;
ALTER TABLE s3_connections ALTER COLUMN service_endpoint DROP NOT NULL;
