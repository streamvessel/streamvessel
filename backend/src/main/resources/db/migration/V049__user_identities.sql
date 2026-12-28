-- Accounts are found by user id, and an identity provider's sign-in by (issuer, subject), never by
-- email. See docs/design-notes/user-identities.md.

-- An account created by an identity provider's sign-in may have no email. Existing rows keep theirs;
-- uq_users_email stays (PostgreSQL treats NULLs as distinct).
-- squawk-ignore ban-drop-not-null
ALTER TABLE users ALTER COLUMN email DROP NOT NULL;

-- One row per identity that signs in to an account. Deleting a row retires the identity: its next
-- sign-in gets a new account. No FOREIGN KEY on user_id, like the rest of the schema.
CREATE TABLE user_identities (
    id          UUID                     NOT NULL,
    issuer      VARCHAR(512)             NOT NULL,
    subject     VARCHAR(255)             NOT NULL,
    user_id     BIGINT                   NOT NULL,
    created_at  TIMESTAMP WITH TIME ZONE NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT uq_user_identities_issuer_subject UNIQUE (issuer, subject)
);

-- A new, empty table, so a plain index build takes no meaningful lock.
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX idx_user_identities_user_id ON user_identities (user_id);
