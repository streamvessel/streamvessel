package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.Types;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.MigrationVersion;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.testcontainers.containers.PostgreSQLContainer;

/**
 * V017's backfill cannot be observed through {@link AbstractPostgresIT}'s shared container:
 * Flyway runs once at first Spring context boot, against empty tables, before any test method
 * seeds a row. This test owns its own container and drives Flyway itself -- migrate to V016, seed
 * the legacy tables, migrate to V017, then read {@code share_invitations} back with plain JDBC.
 */
class ShareInvitationBackfillIT {

    private static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>("postgres:16-alpine");

    private static final UUID LIVE_SHARE_CONNECTION = UUID.randomUUID();
    private static final String LIVE_SHARE_RECIPIENT = "live-share@example.com";

    private static final UUID DECLINED_BUT_LIVE_CONNECTION = UUID.randomUUID();
    private static final String DECLINED_BUT_LIVE_RECIPIENT = "declined-but-live@example.com";

    private static final UUID DECLINED_AND_REVOKED_CONNECTION = UUID.randomUUID();
    private static final String DECLINED_AND_REVOKED_RECIPIENT = "declined-and-revoked@example.com";

    private static final UUID REVOKED_NEVER_DECLINED_CONNECTION = UUID.randomUUID();
    private static final String REVOKED_NEVER_DECLINED_RECIPIENT = "revoked-never-declined@example.com";

    private static Connection connection;

    @BeforeAll
    static void migrateSeedAndBackfill() throws Exception {
        POSTGRES.start();
        String url = POSTGRES.getJdbcUrl();
        String user = POSTGRES.getUsername();
        String password = POSTGRES.getPassword();

        Flyway.configure()
                .dataSource(url, user, password)
                .locations("classpath:db/migration")
                .target(MigrationVersion.fromVersion("16"))
                .load()
                .migrate();

        connection = DriverManager.getConnection(url, user, password);
        seedLegacyRows();

        Flyway.configure()
                .dataSource(url, user, password)
                .locations("classpath:db/migration")
                .target(MigrationVersion.fromVersion("17"))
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

    private static void seedLegacyRows() throws Exception {
        OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);

        // Case 1: a live share, never declined.
        insertConnectionShare(LIVE_SHARE_CONNECTION, LIVE_SHARE_RECIPIENT, 1L, now);
        insertShareRecipient(LIVE_SHARE_CONNECTION, LIVE_SHARE_RECIPIENT, 1L, now, null);

        // Case 2: declined, but the connection_shares rows are still live -- the ordering case.
        insertConnectionShare(DECLINED_BUT_LIVE_CONNECTION, DECLINED_BUT_LIVE_RECIPIENT, 2L, now);
        insertShareRecipient(DECLINED_BUT_LIVE_CONNECTION, DECLINED_BUT_LIVE_RECIPIENT, 2L, now, now);

        // Case 3: declined after every share was revoked -- no connection_shares row survives.
        insertShareRecipient(DECLINED_AND_REVOKED_CONNECTION, DECLINED_AND_REVOKED_RECIPIENT, 3L, now, now);

        // Case 4: every share revoked, never declined.
        insertShareRecipient(REVOKED_NEVER_DECLINED_CONNECTION, REVOKED_NEVER_DECLINED_RECIPIENT, 4L, now, null);
    }

    private static void insertConnectionShare(
            UUID connectionId, String recipientEmail, long ownerUserId, OffsetDateTime createdAt) throws Exception {
        try (PreparedStatement statement = connection.prepareStatement("""
                INSERT INTO connection_shares (id, connection_id, owner_user_id, recipient_email,
                                               permission, created_at)
                VALUES (?, ?, ?, ?, ?, ?)""")) {
            statement.setObject(1, UUID.randomUUID());
            statement.setObject(2, connectionId);
            statement.setLong(3, ownerUserId);
            statement.setString(4, recipientEmail);
            statement.setString(5, "READ");
            statement.setObject(6, createdAt.toLocalDateTime());
            statement.executeUpdate();
        }
    }

    private static void insertShareRecipient(
            UUID connectionId,
            String recipientEmail,
            long ownerUserId,
            OffsetDateTime createdAt,
            OffsetDateTime declinedAt)
            throws Exception {
        try (PreparedStatement statement = connection.prepareStatement("""
                INSERT INTO share_recipients (id, connection_id, owner_user_id, recipient_email,
                                              created_at, declined_at)
                VALUES (?, ?, ?, ?, ?, ?)""")) {
            statement.setObject(1, UUID.randomUUID());
            statement.setObject(2, connectionId);
            statement.setLong(3, ownerUserId);
            statement.setString(4, recipientEmail);
            statement.setObject(5, createdAt);
            if (declinedAt == null) {
                statement.setNull(6, Types.TIMESTAMP_WITH_TIMEZONE);
            } else {
                statement.setObject(6, declinedAt);
            }
            statement.executeUpdate();
        }
    }

    private static List<String> statusesFor(UUID connectionId, String recipientEmail) throws Exception {
        try (PreparedStatement statement = connection.prepareStatement(
                "SELECT status FROM share_invitations WHERE connection_id = ? AND recipient_email = ?")) {
            statement.setObject(1, connectionId);
            statement.setString(2, recipientEmail);
            try (ResultSet resultSet = statement.executeQuery()) {
                List<String> statuses = new ArrayList<>();
                while (resultSet.next()) {
                    statuses.add(resultSet.getString("status"));
                }
                return statuses;
            }
        }
    }

    @Test
    void aLiveShareWithNoDeclineBecomesAccepted() throws Exception {
        assertThat(statusesFor(LIVE_SHARE_CONNECTION, LIVE_SHARE_RECIPIENT)).containsExactly("ACCEPTED");
    }

    @Test
    void aDeclineWithLiveSharesStillStandingStaysDeclined() throws Exception {
        assertThat(statusesFor(DECLINED_BUT_LIVE_CONNECTION, DECLINED_BUT_LIVE_RECIPIENT))
                .containsExactly("DECLINED");
    }

    @Test
    void aDeclineAfterEveryShareWasRevokedStaysDeclined() throws Exception {
        assertThat(statusesFor(DECLINED_AND_REVOKED_CONNECTION, DECLINED_AND_REVOKED_RECIPIENT))
                .containsExactly("DECLINED");
    }

    @Test
    void aRevokedNeverDeclinedPairGetsNoRow() throws Exception {
        assertThat(statusesFor(REVOKED_NEVER_DECLINED_CONNECTION, REVOKED_NEVER_DECLINED_RECIPIENT))
                .isEmpty();
    }
}
