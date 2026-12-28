-- The signing region the user chose for the connection, a plain region name such as eu-cz-1.
-- Null leaves the region to the endpoint and to what the provider's refusals teach (region_hints).

ALTER TABLE s3_connections ADD COLUMN region VARCHAR(32);
