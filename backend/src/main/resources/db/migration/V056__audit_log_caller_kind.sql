-- Who made each tool call: an MCP token or the assistant (docs/design-notes/mcp-server.md).
-- Not backfilled, so no statement rewrites the whole table: a row from before this, with a
-- token_id, was an MCP token's; a row without one was written by the signed-in user.
ALTER TABLE audit_log ADD COLUMN caller_kind VARCHAR(16);
