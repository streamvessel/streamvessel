package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.mcp.token.McpScope;
import io.modelcontextprotocol.client.McpSyncClient;
import io.modelcontextprotocol.spec.McpSchema;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.test.context.TestPropertySource;

/**
 * With maintenance switched off, an MCP client is neither offered the maintenance tools nor told
 * about them, while the upload-recovery tools stay.
 */
@TestPropertySource(properties = "app.maintenance.enabled=off")
class McpMaintenanceSwitchedOffE2ETest extends AbstractMcpToolE2ETest {

    @Test
    void theMaintenanceToolsAreNeitherListedNorDescribed() {
        String minted = mint(seedUser("mcp-maintenance-off@example.com"), McpScope.FULL);

        try (McpSyncClient client = connect(minted)) {
            McpSchema.InitializeResult initialized = client.initialize();
            List<String> toolNames = client.listTools().tools().stream()
                    .map(McpSchema.Tool::name)
                    .toList();

            assertThat(toolNames)
                    .doesNotContain("check_bucket_exposure", "measure_bucket")
                    .contains("list_multipart_uploads", "abort_unfinished_uploads");
            assertThat(initialized.instructions())
                    .doesNotContain("check_bucket_exposure", "measure_bucket")
                    .contains("list_connections", "abort_unfinished_uploads");
        }
    }
}
