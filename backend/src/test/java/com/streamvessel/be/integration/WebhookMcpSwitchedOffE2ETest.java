package com.streamvessel.be.integration;

import static io.restassured.RestAssured.given;

import com.streamvessel.be.mcp.token.McpAutomationPermission;
import com.streamvessel.be.mcp.token.McpScope;
import com.streamvessel.be.mcp.token.McpTokenPurpose;
import com.streamvessel.be.mcp.token.McpTokenService;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpHeaders;
import org.springframework.test.context.TestPropertySource;

/** With MCP switched off, automations stay on the web session and refuse every MCP token. */
@TestPropertySource(properties = "app.mcp.enabled=false")
class WebhookMcpSwitchedOffE2ETest extends AbstractS3E2ETest {

    private static final String OWNER = "mcp-off-owner@test.com";

    @Autowired
    private McpTokenService mcpTokenService;

    @Test
    void anMcpTokenIsRefusedWhileTheWebSessionStillWorks() {
        Long ownerId = seedUser(OWNER);
        String token = mcpTokenService
                .mint(
                        ownerId,
                        "n8n",
                        McpScope.READ.filePermissions(),
                        null,
                        List.of(),
                        McpAutomationPermission.MANAGE,
                        McpTokenPurpose.AUTOMATION)
                .plaintext();

        given().header(HttpHeaders.AUTHORIZATION, "Bearer " + token)
                .get("/api/webhooks")
                .then()
                .statusCode(401);
        as(login(OWNER)).get("/api/webhooks").then().statusCode(200);
    }
}
