-- Client ID Metadata Documents (#331). A client whose client_id is an HTTPS URL is described by the
-- document at that URL instead of registering, and its mcp_oauth_client row caches the document.
-- client_id widens to hold the URL; metadata_fetched_at is when the document was last fetched, NULL
-- for a DCR client. See docs/design-notes/mcp-oauth.md.
ALTER TABLE mcp_oauth_client ALTER COLUMN client_id TYPE VARCHAR(512);
ALTER TABLE mcp_oauth_client ADD COLUMN metadata_fetched_at TIMESTAMP WITH TIME ZONE;

-- The unused-client purge ages a row from its last fetch, falling back to registration, and filters
-- and orders by that expression; the created_at index it replaces had no other user.
DROP INDEX idx_mcp_oauth_client_created;
CREATE INDEX idx_mcp_oauth_client_age ON mcp_oauth_client ((COALESCE(metadata_fetched_at, created_at)));
