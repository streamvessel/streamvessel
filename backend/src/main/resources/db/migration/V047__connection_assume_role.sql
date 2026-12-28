-- Assume-role connections; see docs/design-notes/assume-role.md.

ALTER TABLE s3_connections
    ADD COLUMN assume_role      BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN role_arn         VARCHAR(2048),
    ADD COLUMN external_id      VARCHAR(1224),
    ADD COLUMN sts_endpoint     VARCHAR(255);
