-- The UPDATE is for long-lived dev and staging databases; production has no null rows.
UPDATE mcp_access_token
SET expires_at = created_at + INTERVAL '90 days'
WHERE expires_at IS NULL;

ALTER TABLE mcp_access_token
    ALTER COLUMN expires_at SET NOT NULL;
