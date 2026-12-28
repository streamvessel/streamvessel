-- Redirect URIs a user trusts for their own MCP OAuth sign-ins, beyond the server-wide allowlist
-- (app.mcp.oauth.redirect-uris). See docs/design-notes/mcp-oauth.md, Trusted redirect URIs.
--
-- Registration accepts any https redirect; the authorize endpoint sends a code or an error to one
-- off the allowlist only for a signed-in user whose row here names it exactly. Only the user's own
-- session writes these rows, which is what keeps a link someone else sends from using them.
--
-- uri is capped at 2000 characters by the API, well inside a btree entry, so the unique constraint
-- can index it. No FOREIGN KEY on user_id, matching the rest of the schema.
CREATE TABLE mcp_trusted_redirect_uri (
    id          UUID                     NOT NULL,
    user_id     BIGINT                   NOT NULL,
    uri         TEXT                     NOT NULL,
    created_at  TIMESTAMP WITH TIME ZONE NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT uq_mcp_trusted_redirect_uri UNIQUE (user_id, uri)
);
