-- What the AI services form shows of a saved key (docs/design-notes/assistant.md, A saved key):
-- its last four characters, kept only for a key long enough that they give little away, and when
-- the key was last saved. Both are written when a key is saved; a row saved before this has
-- neither, and is not backfilled: the key cannot be read in SQL, and created_at would date a
-- replaced key wrongly. Nullable, so adding them rewrites nothing.
ALTER TABLE assistant_ai_services ADD COLUMN api_key_hint VARCHAR(4);
ALTER TABLE assistant_ai_services ADD COLUMN api_key_saved_at TIMESTAMP WITH TIME ZONE;
