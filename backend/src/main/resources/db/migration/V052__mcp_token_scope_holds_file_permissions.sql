-- scope held one tier, READ < WRITE < FULL. It now holds the token's file permissions
-- (docs/design-notes/mcp-server.md, File permissions): names, comma-separated, as
-- FilePermissionsConverter writes them. Never empty: a mint and a consent refuse an empty set.
--
-- WRITE becomes List, Open and Write. Write creates new files only: overwriting and editing
-- metadata need Replace and delete too, which an old WRITE token was never given.

-- Widening a varchar rewrites no row in Postgres; the longest value is 34 characters.
-- squawk-ignore changing-column-type
ALTER TABLE mcp_access_token ALTER COLUMN scope TYPE VARCHAR(64);

UPDATE mcp_access_token
SET scope = CASE scope
        WHEN 'READ' THEN 'LIST,OPEN'
        WHEN 'WRITE' THEN 'LIST,OPEN,WRITE'
        ELSE 'LIST,OPEN,WRITE,REPLACE_AND_DELETE'
    END;

-- NOT VALID then VALIDATE, as squawk asks for a live table (see V040).
ALTER TABLE mcp_access_token
    ADD CONSTRAINT ck_mcp_access_token_scope
        CHECK (scope ~ '^(LIST|OPEN|WRITE|REPLACE_AND_DELETE)(,(LIST|OPEN|WRITE|REPLACE_AND_DELETE))*$')
        NOT VALID;
ALTER TABLE mcp_access_token VALIDATE CONSTRAINT ck_mcp_access_token_scope;
