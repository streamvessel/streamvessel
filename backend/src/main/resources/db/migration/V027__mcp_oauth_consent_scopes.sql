-- The connections, buckets and prefixes a user limited an OAuth connection to on the consent
-- screen (#327). The consent happens before the grant row exists, so the choice waits here, as a
-- JSON array in the token API's shape, until the code is exchanged and it becomes mcp_token_scope
-- rows against the grant. NULL is the whole account, as no scope rows are.
ALTER TABLE mcp_oauth_authorization ADD COLUMN consent_connection_scopes TEXT;
