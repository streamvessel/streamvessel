package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.mcp.McpCallContext;
import com.streamvessel.be.mcp.audit.AuditLogRepository;
import com.streamvessel.be.mcp.token.McpAutomationPermission;
import com.streamvessel.be.mcp.token.McpScope;
import com.streamvessel.be.mcp.token.McpTokenPurpose;
import com.streamvessel.be.mcp.token.MintedToken;
import io.modelcontextprotocol.client.McpSyncClient;
import io.modelcontextprotocol.spec.McpSchema;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import tools.jackson.databind.JsonNode;

/**
 * The automation tools over the real transport: the automations permission gates them, a token's
 * new destination waits for the user, and revoking the token that made an automation deletes it.
 */
class McpAutomationToolsE2ETest extends AbstractMcpToolE2ETest {

    private static final String BUCKET = "mcp-automations-e2e";

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private AuditLogRepository auditLogRepository;

    private Long userId;
    private UUID connectionId;

    @BeforeEach
    void seed() {
        jdbc.update("delete from webhook_delivery");
        jdbc.update("delete from webhook_activity");
        jdbc.update("delete from webhook_subscription");
        jdbc.update("delete from webhook_trusted_host");
        auditLogRepository.deleteAll();
        userId = seedUser("mcp-automations-" + UUID.randomUUID() + "@example.com");
        connectionId = seedConnection(userId, "automations");
    }

    @Test
    void aViewTokenListsButCannotCreate() {
        try (McpSyncClient client =
                connect(mint(McpScope.READ, McpAutomationPermission.VIEW).plaintext())) {
            client.initialize();

            McpSchema.CallToolResult listed = call(client, "list_automations", Map.of());
            assertThat(listed.isError()).isNotEqualTo(Boolean.TRUE);
            assertThat(jsonOf(listed).path("total").asLong()).isZero();

            McpSchema.CallToolResult created = call(client, "create_automation", createArguments());
            assertThat(created.isError()).isTrue();
            assertThat(textOf(created)).contains(McpCallContext.AUTOMATIONS_REFUSAL);
        }
        assertThat(jdbc.queryForObject("select count(*) from webhook_subscription", Long.class))
                .isZero();
    }

    @Test
    void aManageTokensAutomationWaitsForTheUserAndEndsWithTheToken() {
        MintedToken minted = mint(McpScope.READ, McpAutomationPermission.MANAGE);
        UUID automationId;
        try (McpSyncClient client = connect(minted.plaintext())) {
            client.initialize();

            McpSchema.CallToolResult created = call(client, "create_automation", createArguments());
            assertThat(created.isError()).as(textOf(created)).isNotEqualTo(Boolean.TRUE);
            JsonNode body = jsonOf(created);
            JsonNode automation = body.path("automation");
            automationId = UUID.fromString(automation.path("id").asString());
            assertThat(automation.path("status").asString()).isEqualTo("pending_approval");
            assertThat(automation.path("createdByType").asString()).isEqualTo("token");
            assertThat(automation.path("note").asString())
                    .contains("hooks.example.test")
                    .contains("/automations");
            assertThat(body.path("secret").asString()).startsWith("whsec_");
            assertThat(body.path("approvalUrl").asString()).endsWith("/automations");

            // Nothing a token does approves the host, so it cannot start its own automation.
            McpSchema.CallToolResult resumed =
                    call(client, "resume_automation", Map.of("automationId", automationId.toString()));
            assertThat(resumed.isError()).isTrue();
            assertThat(textOf(resumed)).contains("hooks.example.test").contains("this token cannot");

            McpSchema.CallToolResult updated = call(
                    client,
                    "update_automation",
                    Map.of("automationId", automationId.toString(), "targetUrl", "https://other.example.test/in"));
            JsonNode moved = jsonOf(updated);
            assertThat(moved.path("targetHost").asString()).isEqualTo("other.example.test");
            assertThat(moved.path("name").asString()).isEqualTo("Invoices");
            assertThat(moved.path("prefix").asString()).isEqualTo("inbox/");
        }

        assertThat(auditLogRepository.findAll())
                .filteredOn(entry -> entry.getAction().equals("create_automation"))
                .singleElement()
                .satisfies(entry -> {
                    assertThat(entry.getConnectionId()).isEqualTo(connectionId);
                    assertThat(entry.getBucket()).isEqualTo(BUCKET);
                    assertThat(entry.getTarget()).isEqualTo("https://hooks.example.test/inbox");
                });
        assertThat(auditLogRepository.findAll())
                .filteredOn(entry -> entry.getAction().equals("update_automation"))
                .singleElement()
                .extracting(entry -> entry.getTarget())
                .isEqualTo("automation " + automationId + " -> https://other.example.test/in");

        mcpTokenService.revoke(userId, minted.token().getId());

        assertThat(jdbc.queryForObject(
                        "select count(*) from webhook_subscription where id = ?", Long.class, automationId))
                .isZero();
    }

    private MintedToken mint(McpScope tier, McpAutomationPermission automations) {
        return mcpTokenService.mint(
                userId, "agent", tier.filePermissions(), null, List.of(), automations, McpTokenPurpose.AGENT);
    }

    private Map<String, Object> createArguments() {
        return Map.of(
                "connectionId", connectionId.toString(),
                "bucket", BUCKET,
                "prefix", "inbox/",
                "name", "Invoices",
                "targetUrl", "https://hooks.example.test/inbox");
    }
}
