-- Public links: an owner hands anyone a link to one file or folder of a connection.
--
-- No FOREIGN KEY on user_id or connection_id: the entities map them as plain columns, so prod
-- carries no FKs — see the V001 header. A link whose connection is gone answers 404 on use.
--
-- token_hash is the SHA-256 of the token in the URL, VARCHAR(64) for the same reason as V010's.
-- token_ciphertext holds the token itself, encrypted by EncryptorService, so the owner can copy the
-- link again; the hash is what a request is looked up by.
-- password_hash is a bcrypt hash, null when the link has no password.
-- expires_at null means the link lives until the owner revokes it.

CREATE TABLE public_links (
    id                UUID                     NOT NULL,
    user_id           BIGINT                   NOT NULL,
    connection_id     UUID                     NOT NULL,
    bucket            VARCHAR(255)             NOT NULL,
    object_key        VARCHAR(1024)            NOT NULL,
    folder            BOOLEAN                  NOT NULL,
    token_hash        VARCHAR(64)              NOT NULL,
    token_ciphertext  VARCHAR(255)             NOT NULL,
    password_hash     VARCHAR(255),
    created_at        TIMESTAMP WITH TIME ZONE NOT NULL,
    expires_at        TIMESTAMP WITH TIME ZONE,
    PRIMARY KEY (id),
    CONSTRAINT uq_public_links_token_hash UNIQUE (token_hash)
);

-- The table is created just above and is empty, so a plain index blocks nothing.
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX idx_public_links_user ON public_links (user_id);
