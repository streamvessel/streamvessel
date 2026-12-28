package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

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
import org.springframework.test.context.TestPropertySource;

/**
 * What a refused call looks like to the client. Only the transport can settle this: an
 * {@code McpToolException} becomes {@code isError} because Spring AI catches it inside its own
 * callback, and the rate limit refuses outside that — so a throw would escape as a transport
 * failure the client raises rather than a result the model can read.
 *
 * Its own context, with a ceiling of one call: every other MCP suite makes several calls and would
 * trip a limit this low.
 */
@TestPropertySource(properties = {"app.mcp.rate.per-minute=1", "app.mcp.rate.burst=1", "app.mcp.rate.max-in-flight=4"})
class McpRateLimitE2ETest extends AbstractMcpToolE2ETest {

    private static final String BUCKET = "mcp-rate-limit-e2e";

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
    void aRefusedCallReachesTheModelAsAToolErrorItCanActOn() {
        Long userId = seedUser("mcp-rate-limit@example.com");
        UUID connection = seedConnection(userId, "rate-limited");
        put(BUCKET, "readable.txt", "body");
        String token = mint(userId, McpScope.FULL);

        try (McpSyncClient client = connect(token)) {
            client.initialize();

            McpSchema.CallToolResult first = read(client, connection);
            assertThat(first.isError()).as("%s", first).isNotEqualTo(Boolean.TRUE);

            McpSchema.CallToolResult refused = read(client, connection);

            assertThat(refused.isError())
                    .as("a refusal the client throws is one the model never sees")
                    .isEqualTo(Boolean.TRUE);
            assertThat(textOf(refused)).contains("too quickly").contains("Wait");
        }
    }

    /** The refusal is recorded too — an audit trail that omits what was blocked is misleading. */
    @Test
    void aRefusedCallIsRecorded() {
        Long userId = seedUser("mcp-rate-limit-audit@example.com");
        UUID connection = seedConnection(userId, "rate-limited-audit");
        put(BUCKET, "readable.txt", "body");
        String token = mint(userId, McpScope.FULL);

        try (McpSyncClient client = connect(token)) {
            client.initialize();
            read(client, connection);
            read(client, connection);
        }

        assertThat(auditLogRepository.findAll())
                .extracting(entry -> entry.getOutcome())
                .containsExactlyInAnyOrder(AuditOutcome.OK, AuditOutcome.REFUSED);
    }

    /**
     * A refused call takes no in-flight slot, so a row per attempt would be an unbounded write
     * against the pool the ceiling exists to protect. One row says the token hit the limit; the
     * repeats say nothing more.
     */
    @Test
    void hammeringAfterARefusalDoesNotWriteARowPerAttempt() {
        Long userId = seedUser("mcp-rate-limit-flood@example.com");
        UUID connection = seedConnection(userId, "rate-limited-flood");
        put(BUCKET, "readable.txt", "body");
        String token = mint(userId, McpScope.FULL);

        try (McpSyncClient client = connect(token)) {
            client.initialize();
            for (int i = 0; i < 8; i++) {
                read(client, connection);
            }
        }

        assertThat(auditLogRepository.findAll())
                .extracting(entry -> entry.getOutcome())
                .containsExactlyInAnyOrder(AuditOutcome.OK, AuditOutcome.REFUSED);
    }

    /**
     * The metric is an in-memory counter with none of the row's cost, and a token hammering its
     * ceiling is exactly what an operator needs to see — so it counts every refusal, where the row
     * counts one per episode.
     */
    @Test
    void everyRefusalIsMeteredEvenThoughOnlyTheFirstIsRecorded() {
        Long userId = seedUser("mcp-rate-limit-metric@example.com");
        UUID connection = seedConnection(userId, "rate-limited-metric");
        put(BUCKET, "readable.txt", "body");
        String token = mint(userId, McpScope.FULL);

        // A delta, not an absolute: the registry is a singleton the whole context shares, so
        // sibling tests have already counted refusals into this timer.
        long before = refusalsMetered();

        try (McpSyncClient client = connect(token)) {
            client.initialize();
            for (int i = 0; i < 5; i++) {
                read(client, connection);
            }
        }

        assertThat(refusalsMetered() - before)
                .as("one grant then four refusals, all metered")
                .isEqualTo(4);
    }

    private long refusalsMetered() {
        var timer = meterRegistry
                .find("mcp.tool.calls")
                .tag("tool", "read_object")
                .tag("outcome", "REFUSED")
                .timer();
        return timer == null ? 0 : timer.count();
    }

    private McpSchema.CallToolResult read(McpSyncClient client, UUID connection) {
        return client.callTool(McpSchema.CallToolRequest.builder("read_object")
                .arguments(Map.of("connectionId", connection.toString(), "bucket", BUCKET, "key", "readable.txt"))
                .build());
    }
}
