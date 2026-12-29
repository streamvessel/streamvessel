package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.UUID;
import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.MigrationVersion;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.testcontainers.containers.PostgreSQLContainer;

/**
 * V065 widens the key permissions' constraint to See history and Purge history, and changes no
 * stored key. Owns its container, as {@link McpTokenScopeRewriteIT} does: migrate to V064, seed a
 * four-permission key, migrate to V065, read it back with plain JDBC.
 */
class McpTokenHistoryPermissionsIT {

    private static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>("postgres:16-alpine");

    private static final UUID FOUR_PERMISSION_TOKEN = UUID.randomUUID();
    private static final String ALL_FOUR = "LIST,OPEN,WRITE,REPLACE_AND_DELETE";

    private static Connection connection;

    @BeforeAll
    static void migrateSeedAndWiden() throws Exception {
        POSTGRES.start();
        String url = POSTGRES.getJdbcUrl();
        String user = POSTGRES.getUsername();
        String password = POSTGRES.getPassword();

        migrateTo(url, user, password, "64");
        connection = DriverManager.getConnection(url, user, password);
        insert(FOUR_PERMISSION_TOKEN, ALL_FOUR);
        migrateTo(url, user, password, "65");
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

    private static int insert(UUID id, String scope) throws SQLException {
        try (PreparedStatement insert = connection.prepareStatement(
                "INSERT INTO mcp_access_token (id, user_id, name, kind, scope, created_at, expires_at)"
                        + " VALUES (?, 1, 'key', 'OAUTH', ?, now(), now() + interval '1 day')")) {
            insert.setObject(1, id);
            insert.setString(2, scope);
            return insert.executeUpdate();
        }
    }

    private static String scopeOf(UUID id) throws SQLException {
        try (PreparedStatement select =
                connection.prepareStatement("SELECT scope FROM mcp_access_token WHERE id = ?")) {
            select.setObject(1, id);
            try (ResultSet row = select.executeQuery()) {
                assertThat(row.next()).isTrue();
                return row.getString(1);
            }
        }
    }

    /** An existing Replace and delete key gains neither history permission. */
    @Test
    void aStoredKeyKeepsItsFourPermissions() throws SQLException {
        assertThat(scopeOf(FOUR_PERMISSION_TOKEN)).isEqualTo(ALL_FOUR);
    }

    @Test
    void aKeyWithBothHistoryPermissionsFitsTheColumn() throws SQLException {
        UUID id = UUID.randomUUID();

        assertThat(insert(id, ALL_FOUR + ",HISTORY,PURGE_HISTORY")).isEqualTo(1);
        assertThat(scopeOf(id)).isEqualTo(ALL_FOUR + ",HISTORY,PURGE_HISTORY");
    }

    @Test
    void aSeeHistoryOnlyKeyFitsTheColumn() throws SQLException {
        assertThat(insert(UUID.randomUUID(), "LIST,OPEN,HISTORY")).isEqualTo(1);
    }

    @Test
    void aPermissionNameTheCodeDoesNotKnowIsStillRefused() {
        assertThatThrownBy(() -> insert(UUID.randomUUID(), "LIST,PURGE"))
                .isInstanceOf(SQLException.class)
                .hasMessageContaining("ck_mcp_access_token_scope");
    }
}
