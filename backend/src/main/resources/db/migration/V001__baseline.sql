-- Baseline schema for the StreamVessel backend.
-- Hand-written from JPA entity metadata (see com.streamvessel.be.repository.entity.*)
-- and verified column-for-column against the live prod schema.
-- FlywayMigrationValidationTest runs this file on a real Postgres and lets
-- Hibernate ddl-auto=validate check it against the entity mappings.
--
-- Two deliberate choices that mirror prod (confirmed via information_schema / pg_indexes):
--   * No FOREIGN KEY constraints: the entities map user_id as a plain `Long`
--     (not @ManyToOne), so ddl-auto never created FKs and prod has none.
--   * shared_s3_objects.uuid is backed by TWO unique indexes (the UNIQUE
--     constraint below + idx_uuid) because SharedS3Object declares both
--     @Column(unique=true) and @Index(unique=true, name="idx_uuid"). Prod has
--     both; keeping both keeps fresh environments identical to prod.

CREATE TABLE users (
    id                       BIGSERIAL       NOT NULL,
    email                    VARCHAR(255)    NOT NULL,
    first_name               VARCHAR(255),
    last_name                VARCHAR(255),
    accepted_terms_of_service BOOLEAN        NOT NULL DEFAULT false,
    PRIMARY KEY (id),
    CONSTRAINT uq_users_email UNIQUE (email)
);

CREATE TABLE s3_connections (
    id               UUID            NOT NULL,
    user_id          BIGINT          NOT NULL,
    access_key       VARCHAR(255)    NOT NULL,
    secret_key       VARCHAR(255)    NOT NULL,
    salt             VARCHAR(255),
    service_endpoint VARCHAR(255)    NOT NULL,
    connection_name  VARCHAR(255),
    bucket_list      VARCHAR(255),
    cors_allowed     BOOLEAN         DEFAULT true,
    PRIMARY KEY (id)
);

CREATE TABLE shared_s3_objects (
    id          BIGSERIAL       NOT NULL,
    user_id     BIGINT          NOT NULL,
    visibility  SMALLINT        NOT NULL,
    uuid        VARCHAR(255)    NOT NULL,
    storage_id  VARCHAR(255),
    object_key  VARCHAR(1024),
    title       VARCHAR(255),
    description VARCHAR(4096),
    PRIMARY KEY (id),
    CONSTRAINT uq_shared_s3_objects_uuid UNIQUE (uuid)
);

CREATE UNIQUE INDEX idx_uuid ON shared_s3_objects (uuid);
CREATE UNIQUE INDEX idx_object_key ON shared_s3_objects (user_id, object_key);

CREATE TABLE zoom_accounts (
    id               BIGSERIAL       NOT NULL,
    user_id          BIGINT          NOT NULL,
    email            VARCHAR(255)    NOT NULL,
    zoom_user_id     VARCHAR(255),
    zoom_account_id  VARCHAR(255),
    zoom_options     JSON,
    PRIMARY KEY (id),
    CONSTRAINT uq_zoom_accounts_email UNIQUE (email)
);

CREATE TABLE zoom_account_users (
    id           BIGSERIAL       NOT NULL,
    user_id      BIGINT          NOT NULL,
    email        VARCHAR(255)    NOT NULL,
    zoom_user_id VARCHAR(255),
    PRIMARY KEY (id),
    CONSTRAINT uq_zoom_account_users_email UNIQUE (email)
);

CREATE TABLE transfer_logs (
    id                 BIGSERIAL       NOT NULL,
    user_id            BIGINT,
    host_email         VARCHAR(255),
    topic              VARCHAR(255),
    meeting_start_time VARCHAR(255),
    duration           BIGINT,
    file_type          VARCHAR(255),
    file_size          BIGINT,
    file_name_ons3     VARCHAR(255),
    status             VARCHAR(255),
    transfer_start     TIMESTAMP,
    transfer_end       TIMESTAMP,
    PRIMARY KEY (id)
);

-- ===== Spring Security OAuth2 authorized client store =====
CREATE TABLE oauth2_authorized_client (
    client_registration_id     varchar(100)                                NOT NULL,
    principal_name             varchar(200)                                NOT NULL,
    access_token_type          varchar(100)                                NOT NULL,
    access_token_value         bytea                                       NOT NULL,
    access_token_issued_at     timestamp without time zone                 NOT NULL,
    access_token_expires_at    timestamp without time zone                 NOT NULL,
    access_token_scopes        varchar(1000),
    refresh_token_value        bytea,
    refresh_token_issued_at    timestamp without time zone,
    created_at                 timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    PRIMARY KEY (client_registration_id, principal_name)
);
