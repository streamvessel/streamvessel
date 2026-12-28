package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.mcp.audit.AuditLogEntry;
import com.streamvessel.be.mcp.audit.AuditLogRepository;
import com.streamvessel.be.mcp.audit.AuditOutcome;
import com.streamvessel.be.mcp.token.McpScope;
import io.micrometer.core.instrument.MeterRegistry;
import io.modelcontextprotocol.client.McpSyncClient;
import io.modelcontextprotocol.spec.McpSchema;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * What a token did, recorded for every account unless it is turned off. Driven over the
 * real transport, because the recorder wraps the tool specifications the server actually serves — a
 * unit test would exercise a handler the SDK never wired.
 */
class McpAuditLogE2ETest extends AbstractMcpToolE2ETest {

    private static final String BUCKET = "mcp-audit-log-e2e";

    @Autowired
    private AuditLogRepository auditLogRepository;

    @Autowired
    private MeterRegistry meterRegistry;

    @BeforeEach
    void seedBucket() {
        auditLogRepository.deleteAll();
        freshBucket(BUCKET);
    }

    @Test
    void nothingIsRecordedForAnAccountThatTurnedItOff() {
        Long userId = seedUser("mcp-audit-off@example.com");
        var user = userRepository.findById(userId).orElseThrow();
        user.setAuditLogEnabled(false);
        userRepository.saveAndFlush(user);
        UUID connection = seedConnection(userId, "audit-off");
        put(BUCKET, "readable.txt", "body");
        String token = mint(userId, McpScope.FULL);

        try (McpSyncClient client = connect(token)) {
            client.initialize();
            readObject(client, connection, "readable.txt");
        }

        assertThat(auditLogRepository.findAll()).isEmpty();
    }

    /** Seeded with no audit setting at all: a new account is recorded by default. */
    @Test
    void aNewAccountsCallSaysWhichTokenTouchedWhichObject() {
        Long userId = seedUser("mcp-audit-on@example.com");
        UUID connection = seedConnection(userId, "audit-on");
        put(BUCKET, "readable.txt", "body");
        String token = mint(userId, McpScope.FULL);

        try (McpSyncClient client = connect(token)) {
            client.initialize();
            readObject(client, connection, "readable.txt");
        }

        assertThat(auditLogRepository.findAll()).singleElement().satisfies(entry -> {
            assertThat(entry.getUserId()).isEqualTo(userId);
            assertThat(entry.getTokenId()).isNotNull();
            assertThat(entry.getAction()).isEqualTo("read_object");
            assertThat(entry.getConnectionId()).isEqualTo(connection);
            assertThat(entry.getBucket()).isEqualTo(BUCKET);
            // The whole key, not its folder: "read something under /" answers nothing.
            assertThat(entry.getObjectKey()).isEqualTo("readable.txt");
            assertThat(entry.getOutcome()).isEqualTo(AuditOutcome.OK);
            assertThat(entry.getCreatedAt()).isNotNull();
        });
    }

    /** A failed call is the one an audit trail is most often read for. */
    @Test
    void aFailedCallIsRecordedAsSuchRatherThanNotAtAll() {
        Long userId = seedUser("mcp-audit-error@example.com");
        UUID connection = seedConnection(userId, "audit-error");
        String token = mint(userId, McpScope.FULL);

        try (McpSyncClient client = connect(token)) {
            client.initialize();
            McpSchema.CallToolResult result = readObject(client, connection, "absent.txt");
            assertThat(result.isError()).isEqualTo(Boolean.TRUE);
        }

        assertThat(auditLogRepository.findAll())
                .singleElement()
                .extracting(AuditLogEntry::getOutcome)
                .isEqualTo(AuditOutcome.ERROR);
    }

    /** A copy names two places, and the destination is the half that matters after the fact. */
    @Test
    void aCopyRecordsWhereItWentAsWellAsWhereItCameFrom() {
        Long userId = seedUser("mcp-audit-copy@example.com");
        UUID connection = seedConnection(userId, "audit-copy");
        put(BUCKET, "source.txt", "body");
        String token = mint(userId, McpScope.FULL);

        try (McpSyncClient client = connect(token)) {
            client.initialize();
            client.callTool(McpSchema.CallToolRequest.builder("copy_object")
                    .arguments(Map.of(
                            "connectionId",
                            connection.toString(),
                            "sourceBucket",
                            BUCKET,
                            "sourceKey",
                            "source.txt",
                            "destinationBucket",
                            BUCKET,
                            "destinationKey",
                            "copied.txt"))
                    .build());
        }

        assertThat(auditLogRepository.findAll()).singleElement().satisfies(entry -> {
            assertThat(entry.getAction()).isEqualTo("copy_object");
            assertThat(entry.getObjectKey()).isEqualTo("source.txt");
            assertThat(entry.getTarget()).isEqualTo(BUCKET + "/copied.txt");
        });
    }

    /** Every call, not one an hour — the throttling that suits last_used_at would lose the trail. */
    @Test
    void everyCallIsRecordedNotJustTheFirst() {
        Long userId = seedUser("mcp-audit-many@example.com");
        UUID connection = seedConnection(userId, "audit-many");
        put(BUCKET, "readable.txt", "body");
        String token = mint(userId, McpScope.FULL);

        try (McpSyncClient client = connect(token)) {
            client.initialize();
            readObject(client, connection, "readable.txt");
            readObject(client, connection, "readable.txt");
            readObject(client, connection, "readable.txt");
        }

        assertThat(auditLogRepository.findAll()).hasSize(3);
    }

    /**
     * The timer is what makes a failing tool or a looping token visible, and it is the piece
     * silently lost if the recorder's ObjectProvider is ever "simplified" into a direct injection.
     */
    @Test
    void aCallIsMeteredByToolAndOutcome() {
        Long userId = seedUser("mcp-metric@example.com");
        UUID connection = seedConnection(userId, "metered");
        put(BUCKET, "readable.txt", "body");
        String token = mint(userId, McpScope.FULL);

        try (McpSyncClient client = connect(token)) {
            client.initialize();
            readObject(client, connection, "readable.txt");
        }

        assertThat(meterRegistry
                        .find("mcp.tool.calls")
                        .tag("tool", "read_object")
                        .tag("outcome", "OK")
                        .timer())
                .isNotNull()
                .satisfies(timer -> assertThat(timer.count()).isPositive());
    }

    /**
     * Nothing bounds a tool argument, and the columns are finite. An over-long key used to fail the
     * insert and lose the whole row — for exactly the malformed call worth recording.
     */
    @Test
    void anOverLongKeyIsTruncatedRatherThanLosingTheRow() {
        Long userId = seedUser("mcp-audit-long-key@example.com");
        UUID connection = seedConnection(userId, "audit-long-key");
        String key = "x".repeat(2000);
        String token = mint(userId, McpScope.FULL);

        try (McpSyncClient client = connect(token)) {
            client.initialize();
            readObject(client, connection, key);
        }

        assertThat(auditLogRepository.findAll()).singleElement().satisfies(entry -> {
            assertThat(entry.getObjectKey()).hasSize(1024).isEqualTo(key.substring(0, 1024));
            assertThat(entry.getOutcome()).isEqualTo(AuditOutcome.ERROR);
        });
    }

    private McpSchema.CallToolResult readObject(McpSyncClient client, UUID connection, String key) {
        return client.callTool(McpSchema.CallToolRequest.builder("read_object")
                .arguments(Map.of("connectionId", connection.toString(), "bucket", BUCKET, "key", key))
                .build());
    }
}
