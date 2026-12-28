-- HTTP sessions for Spring Session JDBC, so a redeploy or restart no longer signs everyone out:
-- Tomcat kept them in memory, which died with the container.
--
-- Spring Session's own schema-postgresql.sql (spring-session-jdbc 4.1.1), with two changes:
-- - principal_name is VARCHAR(255), not 100. It holds Authentication#getName, which on the
--   passwordless login is the email (users.email, VARCHAR(255)); a longer address would fail the
--   session insert and with it the sign-in.
-- - The ids are VARCHAR(36), not CHAR(36) (squawk's ban-char-field). Spring Session only ever
--   writes 36-character UUID strings to them, so nothing pads and nothing compares differently.
--
-- Foreign key with ON DELETE CASCADE, unlike the rest of this schema: an attribute row has no
-- meaning once its session is gone, and Spring Session deletes expired sessions by the parent row
-- alone, relying on the cascade to take the attributes.

CREATE TABLE spring_session (
    primary_id             VARCHAR(36)  NOT NULL,
    session_id             VARCHAR(36)  NOT NULL,
    creation_time          BIGINT       NOT NULL,
    last_access_time       BIGINT       NOT NULL,
    max_inactive_interval  INT          NOT NULL,
    expiry_time            BIGINT       NOT NULL,
    principal_name         VARCHAR(255),
    CONSTRAINT spring_session_pk PRIMARY KEY (primary_id)
);

-- The indexes are on a table this file creates, so they block nothing.
-- squawk-ignore require-concurrent-index-creation
CREATE UNIQUE INDEX spring_session_ix1 ON spring_session (session_id);
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX spring_session_ix2 ON spring_session (expiry_time);
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX spring_session_ix3 ON spring_session (principal_name);

CREATE TABLE spring_session_attributes (
    session_primary_id  VARCHAR(36)  NOT NULL REFERENCES spring_session (primary_id) ON DELETE CASCADE,
    attribute_name      VARCHAR(200) NOT NULL,
    attribute_bytes     BYTEA        NOT NULL,
    CONSTRAINT spring_session_attributes_pk PRIMARY KEY (session_primary_id, attribute_name)
);
