-- Two more file permissions a key may hold (docs/design-notes/mcp-server.md, File permissions):
-- HISTORY (See history) and PURGE_HISTORY (Purge history). No stored key gains either.
--
-- Expand only, as V039 did: the constraint is widened, and it ships with the code that writes and
-- reads the two names. Flyway runs it before that code serves. An older image cannot read a key
-- holding either name, so a rollback past this release needs such keys revoked first.

-- Widening, not removing: the constraint is re-added just below with every old name and the two
-- new ones, inside the same Flyway transaction, so no reader ever sees the column unconstrained.
-- squawk-ignore ban-drop-constraint
ALTER TABLE mcp_access_token DROP CONSTRAINT ck_mcp_access_token_scope;
-- NOT VALID and then VALIDATE: every stored value matches the old pattern, so none can fail.
-- All six names together are 56 characters, inside the column's 64.
ALTER TABLE mcp_access_token
    ADD CONSTRAINT ck_mcp_access_token_scope
        CHECK (scope ~ '^(LIST|OPEN|WRITE|REPLACE_AND_DELETE|HISTORY|PURGE_HISTORY)(,(LIST|OPEN|WRITE|REPLACE_AND_DELETE|HISTORY|PURGE_HISTORY))*$')
        NOT VALID;
ALTER TABLE mcp_access_token VALIDATE CONSTRAINT ck_mcp_access_token_scope;
