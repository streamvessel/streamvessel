package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;

/**
 * Boots the full application context against a real PostgreSQL (Testcontainers)
 * with Flyway ENABLED and {@code ddl-auto=validate}. This mirrors production
 * startup: Flyway applies the migrations to an empty database, then Hibernate
 * validates every {@code @Entity} mapping against the Flyway-created schema.
 *
 * If a migration drifts from the entity mappings (wrong column name, wrong
 * type), the context fails to start and this test fails — precisely the
 * regression that the create-drop based tests (H2 / MiniStack) cannot catch,
 * because there Hibernate generates the schema itself instead of reading the
 * migrations.
 *
 * Scope limit: this is the empty-database path, where V001 executes.
 * Prod takes the other branch — the schema already exists, so V001 is baselined
 * and only later versions apply. The two paths converge only because V001 is
 * maintained to mirror prod; nothing here proves that (see docs/database.md).
 */
@SpringBootTest
@ActiveProfiles("flyway-it")
class FlywayMigrationValidationIT extends AbstractPostgresIT {

    private static final List<String> ZOOM_TABLES = List.of("zoom_accounts", "zoom_account_users", "transfer_logs");

    @Autowired
    private JdbcTemplate jdbcTemplate;

    @Autowired
    private S3ConnectionRepository s3ConnectionRepository;

    @Test
    void flywayMigrationApplies_andHibernateValidatesAgainstIt() {
        // Reaching this point already proves the context started: Flyway ran the
        // migrations and Hibernate's schema validation passed against the result.
        // The assertions below pin the intent so a future regression reads clearly.
        assertAppliedAsSql("001");

        assertThat(publicTables())
                .contains("users", "s3_connections", "login_challenges")
                .doesNotContain("oauth2_authorized_client");
    }

    /**
     * Hibernate {@code validate} only inspects tables it has mappings for, so an
     * unapplied or gutted drop migration leaves no trace it can detect. Without
     * this test, deleting V002 would still boot and still pass every other check.
     */
    @Test
    void v002_dropsTheZoomTablesThatV001StillCreates() {
        // The end-state assertion at the bottom is only meaningful while these two
        // hold. If V001 stopped creating the tables, or was baselined away rather
        // than executed, "they are absent" would be trivially true and a lost V002
        // would leave prod's tables standing with nothing to flag it.
        assertThat(baselineScript())
                .as("V001 must keep creating the tables V002 drops")
                .contains(ZOOM_TABLES.stream().map("CREATE TABLE %s"::formatted).toArray(String[]::new));
        assertAppliedAsSql("001");

        assertAppliedAsSql("002");
        assertThat(publicTables()).doesNotContainAnyElementsOf(ZOOM_TABLES);
    }

    @Test
    void v003_createsLoginChallengesWithItsUniquenessGuarantees() {
        assertAppliedAsSql("003");
        assertThat(publicTables()).contains("login_challenges");

        // The partial index is what makes "one live challenge per email" structural.
        assertThat(indexDefinitions("login_challenges"))
                .anySatisfy(def -> assertThat(def)
                        .contains("uq_login_challenges_live_email")
                        .contains("UNIQUE")
                        .contains("consumed_at IS NULL"))
                .anySatisfy(def -> assertThat(def)
                        .contains("uq_login_challenges_link_token_hash")
                        .contains("UNIQUE"));
    }

    /**
     * Asserted as a property — any index leading on created_at serves the purge — rather than by
     * name, which would only restate the migration.
     */
    @Test
    void v004_indexesCreatedAtForTheRetentionPurge() {
        assertAppliedAsSql("004");

        assertThat(indexDefinitions("login_challenges"))
                .anySatisfy(def -> assertThat(def).contains("(created_at"));
    }

    /**
     * Same reasoning as the V002 test, and more acute: after the public-sharing removal no entity
     * maps {@code shared_s3_objects} at all, so Hibernate cannot notice if V006 goes missing.
     */
    @Test
    void v006_dropsTheSharedObjectsTableThatV001StillCreates() {
        assertThat(baselineScript())
                .as("V001 must keep creating the table V006 drops")
                .contains("CREATE TABLE shared_s3_objects");
        assertAppliedAsSql("001");

        assertAppliedAsSql("006");
        assertThat(publicTables()).doesNotContain("shared_s3_objects");
    }

    /**
     * Hibernate's validation checks that a column exists and that its type matches, and nothing
     * about whether it is nullable. Without reading it back here, dropping these three relaxations
     * from the migration would leave every test in the suite green and every connection that is
     * not S3-shaped unwritable in production.
     */
    @Test
    void v024_relaxesTheCredentialColumnsAndDefaultsTheConnector() {
        assertAppliedAsSql("024");

        assertThat(nullableColumnsOf("s3_connections"))
                .contains("access_key", "secret_key", "service_endpoint", "account")
                .doesNotContain("connector");
        assertThat(columnDefaultOf("s3_connections", "connector")).contains("'s3'");
    }

    /**
     * The converter throws on a word it does not know, and the read that throws is the whole list
     * rather than the one row — so a value nothing can map is refused at the write, where it is
     * still one account's problem. The cost is that a future connector needs this constraint
     * widened and deployed before any code that writes its value.
     */
    @Test
    void v024_refusesAConnectorValueNothingCanMap() {
        assertAppliedAsSql("024");

        assertThat(checkConstraintsOf("s3_connections"))
                .anySatisfy(definition ->
                        assertThat(definition).contains("connector").contains("'github'"));
    }

    /**
     * The constraint V024 added is the list of connectors a row may name, so a Zoom row needs V034's
     * widening deployed before any code writes one — and reads back through the converter.
     */
    @Test
    void v034_admitsZoomRowsAndCreatesTheZoomTables() {
        assertAppliedAsSql("034");
        assertThat(publicTables()).contains("oauth_connection_tokens", "archive_rules", "archive_items");
        assertThat(checkConstraintsOf("s3_connections"))
                .anySatisfy(definition ->
                        assertThat(definition).contains("connector").contains("'zoom'"));

        UUID id = UUID.randomUUID();
        jdbcTemplate.update(
                "INSERT INTO s3_connections (id, user_id, connection_name, connector) VALUES (?, ?, ?, 'zoom')",
                id,
                4243L,
                "zoom-v034");
        try {
            assertThat(s3ConnectionRepository.findById(id))
                    .get()
                    .extracting(S3ConnectionEntity::getConnector)
                    .isEqualTo(Connector.ZOOM);
        } finally {
            jdbcTemplate.update("DELETE FROM s3_connections WHERE id = ?", id);
        }
    }

    /** V039 widens the same list for Webex, keeping every connector before it. */
    @Test
    void v039_admitsWebexRows() {
        assertAppliedAsSql("039");
        assertThat(checkConstraintsOf("s3_connections"))
                .anySatisfy(definition -> assertThat(definition)
                        .contains("connector")
                        .contains("'zoom'")
                        .contains("'webex'"));

        UUID id = UUID.randomUUID();
        jdbcTemplate.update(
                "INSERT INTO s3_connections (id, user_id, connection_name, connector) VALUES (?, ?, ?, 'webex')",
                id,
                4244L,
                "webex-v039");
        try {
            assertThat(s3ConnectionRepository.findById(id))
                    .get()
                    .extracting(S3ConnectionEntity::getConnector)
                    .isEqualTo(Connector.WEBEX);
        } finally {
            jdbcTemplate.update("DELETE FROM s3_connections WHERE id = ?", id);
        }
    }

    /**
     * The whole migration for every row that already exists: it says nothing about a connector and
     * has to read back as an S3 one, through the converter that maps the lowercase column value.
     */
    @Test
    void aRowThatNamesNoConnectorReadsBackAsAnS3Connection() {
        UUID id = UUID.randomUUID();
        jdbcTemplate.update(
                "INSERT INTO s3_connections (id, user_id, connection_name) VALUES (?, ?, ?)", id, 4242L, "before-v024");
        try {
            assertThat(s3ConnectionRepository.findById(id))
                    .get()
                    .extracting(S3ConnectionEntity::getConnector)
                    .isEqualTo(Connector.S3);
        } finally {
            jdbcTemplate.update("DELETE FROM s3_connections WHERE id = ?", id);
        }
    }

    private List<String> nullableColumnsOf(String table) {
        return jdbcTemplate.queryForList(
                "SELECT column_name FROM information_schema.columns "
                        + "WHERE table_schema = 'public' AND table_name = ? AND is_nullable = 'YES'",
                String.class,
                table);
    }

    private List<String> checkConstraintsOf(String table) {
        return jdbcTemplate.queryForList(
                "SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c "
                        + "JOIN pg_class t ON t.oid = c.conrelid "
                        + "JOIN pg_namespace n ON n.oid = t.relnamespace "
                        + "WHERE n.nspname = 'public' AND t.relname = ? AND c.contype = 'c'",
                String.class,
                table);
    }

    private String columnDefaultOf(String table, String column) {
        return jdbcTemplate.queryForObject(
                "SELECT column_default FROM information_schema.columns "
                        + "WHERE table_schema = 'public' AND table_name = ? AND column_name = ?",
                String.class,
                table,
                column);
    }

    private List<String> indexDefinitions(String table) {
        return jdbcTemplate.queryForList(
                "SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = ?", String.class, table);
    }

    /** Asserts the version was executed against this database, not recorded as a baseline marker. */
    private void assertAppliedAsSql(String version) {
        List<Map<String, Object>> history = migrationHistory();
        assertThat(history).as("flyway_schema_history contents: %s", history).anySatisfy(row -> {
            assertThat(row.get("version")).isEqualTo(version);
            assertThat(row.get("type")).isEqualTo("SQL");
            assertThat(row.get("success")).isEqualTo(true);
        });
    }

    private List<Map<String, Object>> migrationHistory() {
        return jdbcTemplate.queryForList(
                "SELECT version, description, type, success FROM flyway_schema_history ORDER BY installed_rank");
    }

    private List<String> publicTables() {
        return jdbcTemplate.queryForList(
                "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'", String.class);
    }

    private String baselineScript() {
        try (var in = new ClassPathResource("db/migration/V001__baseline.sql").getInputStream()) {
            return new String(in.readAllBytes(), StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }
}
