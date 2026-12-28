package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.UUID;
import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.MigrationVersion;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.testcontainers.containers.PostgreSQLContainer;

/**
 * V052's rewrite of a token's old tier into its file permissions, in the same {@code scope} column. Owns its container, as
 * {@link ShareInvitationBackfillIT} does: migrate to V051, seed one token per tier, migrate to V052,
 * read the rows back with plain JDBC.
 */
class McpTokenScopeRewriteIT {

    private static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>("postgres:16-alpine");

    private static final UUID READ_TOKEN = UUID.randomUUID();
    private static final UUID WRITE_TOKEN = UUID.randomUUID();
    private static final UUID FULL_TOKEN = UUID.randomUUID();

    private static Connection connection;

    @BeforeAll
    static void migrateSeedAndBackfill() throws Exception {
        POSTGRES.start();
        String url = POSTGRES.getJdbcUrl();
        String user = POSTGRES.getUsername();
        String password = POSTGRES.getPassword();

        migrateTo(url, user, password, "51");
        connection = DriverManager.getConnection(url, user, password);
        seed(READ_TOKEN, "READ");
        seed(WRITE_TOKEN, "WRITE");
        seed(FULL_TOKEN, "FULL");
        migrateTo(url, user, password, "52");
    }

    private static void migrateTo(String url, String user, String password, String version) {
        Flyway.configure()
                .dataSource(url, user, password)
                .locations("classpath:db/migration")
                .target(MigrationVersion.fromVersion(version))
                .load()
                .migrate();
    }

    @AfterAll
    static void tearDown() throws Exception {
        if (connection != null) {
            connection.close();
        }
        POSTGRES.stop();
    }

    private static void seed(UUID id, String scope) throws SQLException {
        OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
        try (PreparedStatement insert = connection.prepareStatement(
                "INSERT INTO mcp_access_token (id, user_id, name, token_hash, token_prefix, scope, created_at,"
                        + " expires_at) VALUES (?, 1, ?, ?, 'svmcp_x', ?, ?, ?)")) {
            insert.setObject(1, id);
            insert.setString(2, scope.toLowerCase());
            insert.setString(3, id.toString().replace("-", ""));
            insert.setString(4, scope);
            insert.setObject(5, now);
            insert.setObject(6, now.plusDays(30));
            insert.executeUpdate();
        }
    }

    private record Backfilled(String scope) {}

    private static Backfilled read(UUID id) throws SQLException {
        try (PreparedStatement select =
                connection.prepareStatement("SELECT scope FROM mcp_access_token WHERE id = ?")) {
            select.setObject(1, id);
            try (ResultSet row = select.executeQuery()) {
                assertThat(row.next()).isTrue();
                return new Backfilled(row.getString(1));
            }
        }
    }

    @Test
    void readBecomesListAndOpen() throws SQLException {
        assertThat(read(READ_TOKEN)).isEqualTo(new Backfilled("LIST,OPEN"));
    }

    /** Write creates new files only; an old WRITE key was never given Replace and delete. */
    @Test
    void writeBecomesListOpenAndWrite() throws SQLException {
        assertThat(read(WRITE_TOKEN)).isEqualTo(new Backfilled("LIST,OPEN,WRITE"));
    }

    @Test
    void fullBecomesAllFour() throws SQLException {
        assertThat(read(FULL_TOKEN)).isEqualTo(new Backfilled("LIST,OPEN,WRITE,REPLACE_AND_DELETE"));
    }

    /** A set no old tier could hold, write-only, fits the rewritten column. */
    @Test
    void aWriteOnlySetFitsTheColumn() throws SQLException {
        try (PreparedStatement insert = connection.prepareStatement(
                "INSERT INTO mcp_access_token (id, user_id, name, kind, scope, created_at, expires_at)"
                        + " VALUES (?, 1, 'uploader', 'OAUTH', 'WRITE', now(), now() + interval '1 day')")) {
            insert.setObject(1, UUID.randomUUID());
            assertThat(insert.executeUpdate()).isEqualTo(1);
        }
    }

    @Test
    void aPermissionNameTheCodeDoesNotKnowIsRefused() {
        assertThatThrownBy(() -> {
                    try (PreparedStatement insert = connection.prepareStatement(
                            "INSERT INTO mcp_access_token (id, user_id, name, kind, scope, created_at,"
                                    + " expires_at) VALUES (?, 1, 'x', 'OAUTH', 'LIST,EVERYTHING', now(), now())")) {
                        insert.setObject(1, UUID.randomUUID());
                        insert.executeUpdate();
                    }
                })
                .isInstanceOf(SQLException.class)
                .hasMessageContaining("ck_mcp_access_token_scope");
    }

    @Test
    void aTokenWithNoPermissionsIsRefused() {
        assertThatThrownBy(() -> {
                    try (PreparedStatement insert = connection.prepareStatement(
                            "INSERT INTO mcp_access_token (id, user_id, name, kind, scope, created_at,"
                                    + " expires_at) VALUES (?, 1, 'x', 'OAUTH', '', now(), now())")) {
                        insert.setObject(1, UUID.randomUUID());
                        insert.executeUpdate();
                    }
                })
                .isInstanceOf(SQLException.class);
    }
}
