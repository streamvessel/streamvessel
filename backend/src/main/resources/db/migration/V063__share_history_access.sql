-- What a share's recipient may do with a file's history (docs/design-notes/versioning.md):
-- NONE, SEE or PURGE, by name. The default is NONE, so no existing share gains anything. PURGE is
-- allowed from the start so the release that lets owners give it needs no second migration.
-- A constant default adds the column without rewriting the table in Postgres 11 and later.
ALTER TABLE connection_shares ADD COLUMN history_access VARCHAR(16) DEFAULT 'NONE' NOT NULL;

-- NOT VALID then VALIDATE, as squawk asks for a live table (see V052).
ALTER TABLE connection_shares
    ADD CONSTRAINT ck_connection_shares_history_access
        CHECK (history_access IN ('NONE', 'SEE', 'PURGE'))
        NOT VALID;
ALTER TABLE connection_shares VALIDATE CONSTRAINT ck_connection_shares_history_access;
