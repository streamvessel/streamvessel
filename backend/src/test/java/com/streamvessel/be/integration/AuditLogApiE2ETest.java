package com.streamvessel.be.integration;

import static io.restassured.RestAssured.given;
import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.contains;
import static org.hamcrest.Matchers.hasSize;
import static org.hamcrest.Matchers.is;
import static org.hamcrest.Matchers.notNullValue;
import static org.hamcrest.Matchers.nullValue;
import static org.hamcrest.Matchers.startsWith;

import com.streamvessel.be.mcp.audit.AuditLogEntry;
import com.streamvessel.be.mcp.audit.AuditLogRepository;
import com.streamvessel.be.mcp.audit.AuditOutcome;
import com.streamvessel.be.mcp.token.FilePermissions;
import com.streamvessel.be.mcp.token.McpTokenService;
import com.streamvessel.be.security.client.ClientTokenService;
import io.restassured.response.Response;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/** Reading the activity log and downloading it, over the socket. */
class AuditLogApiE2ETest extends AbstractS3E2ETest {

    @Autowired
    private AuditLogRepository auditLogRepository;

    @Autowired
    private McpTokenService mcpTokenService;

    @Autowired
    private ClientTokenService clientTokenService;

    @BeforeEach
    void clearLog() {
        auditLogRepository.deleteAll();
    }

    @Test
    void aPageNamesTheTokenAndConnectionAndContinuesFromItsCursor() {
        Long userId = seedUser("audit-api-page@example.com");
        UUID connection = seedConnection(userId, "Backups");
        UUID token = mcpTokenService
                .mint(
                        userId,
                        "Claude Code",
                        FilePermissions.ON_CURRENT_FILE,
                        Instant.now().plus(30, ChronoUnit.DAYS))
                .token()
                .getId();
        for (int i = 0; i < 3; i++) {
            save(
                    userId,
                    token,
                    connection,
                    "read_object",
                    "file-" + i + ".txt",
                    Instant.now().minusSeconds(10 - i));
        }
        Session session = login("audit-api-page@example.com");

        Response first = as(session).queryParam("size", 2).when().get("/api/mcp/audit-log");
        first.then()
                .statusCode(200)
                .body("items", hasSize(2))
                .body("items[0].objectKey", is("file-2.txt"))
                .body("items[0].tokenName", is("Claude Code"))
                .body("items[0].tokenKind", is("PERSONAL"))
                .body("items[0].connectionName", is("Backups"))
                .body("nextCursor", notNullValue());

        as(session)
                .queryParam("size", 2)
                .queryParam("cursor", first.path("nextCursor").toString())
                .when()
                .get("/api/mcp/audit-log")
                .then()
                .statusCode(200)
                .body("items.objectKey", contains("file-0.txt"))
                .body("nextCursor", nullValue());
    }

    @Test
    void theActionsAreListedForTheFilter() {
        Long userId = seedUser("audit-api-actions@example.com");
        save(userId, null, null, "read_object", "a", Instant.now());
        save(userId, null, null, "delete_object", "b", Instant.now());
        Session session = login("audit-api-actions@example.com");

        as(session)
                .when()
                .get("/api/mcp/audit-log/actions")
                .then()
                .statusCode(200)
                .body("$", contains("delete_object", "read_object"));
    }

    @Test
    void theExportIsAQuotedCsvFileNamedForItsRange() {
        Long userId = seedUser("audit-api-export@example.com");
        save(userId, null, null, "write_object", "=HYPERLINK(\"x\")", Instant.now());
        Session session = login("audit-api-export@example.com");

        Response response = as(session)
                .queryParam("from", "2026-01-01T00:00:00Z")
                .queryParam("to", "2099-01-01T00:00:00Z")
                .when()
                .get("/api/mcp/audit-log/export");

        response.then()
                .statusCode(200)
                .header("Content-Type", startsWith("text/csv"))
                .header("Content-Disposition", is("attachment; filename=\"activity-log_2026-01-01_2099-01-01.csv\""))
                .header("X-Audit-Log-Truncated", is("false"))
                .header("Cache-Control", is("no-store"));
        String body = new String(response.asByteArray(), StandardCharsets.UTF_8);
        assertThat(body).startsWith("﻿time_utc,action,outcome,");
        assertThat(body.split("\r\n")).hasSize(2);
        assertThat(body).contains(",\"'=HYPERLINK(\"\"x\"\")\",");
    }

    @Test
    void anExportWithOnlyAnEndReadsTheMonthBeforeItAndFreesTheNextExport() {
        seedUser("audit-api-export-end@example.com");
        Session session = login("audit-api-export-end@example.com");

        for (int i = 0; i < 2; i++) {
            as(session)
                    .queryParam("to", "2026-06-01T00:00:00Z")
                    .when()
                    .get("/api/mcp/audit-log/export")
                    .then()
                    .statusCode(200)
                    .header(
                            "Content-Disposition",
                            is("attachment; filename=\"activity-log_2026-05-02_2026-06-01.csv\""));
        }
    }

    @Test
    void aPackagedClientsTokenMayReadTheLog() {
        Long userId = seedUser("audit-api-bearer@example.com");
        save(userId, null, null, "read_object", "k", Instant.now());
        String token = clientTokenService.mint(userId).plaintext();

        given().header("Authorization", "Bearer " + token)
                .when()
                .get("/api/mcp/audit-log")
                .then()
                .statusCode(200)
                .body("items", hasSize(1));
    }

    @Test
    void aMalformedRequestIsRefusedAndSignedOutIsUnauthorised() {
        seedUser("audit-api-bad@example.com");
        Session session = login("audit-api-bad@example.com");

        as(session)
                .queryParam("cursor", "nope!")
                .when()
                .get("/api/mcp/audit-log")
                .then()
                .statusCode(400);
        as(session)
                .queryParam("outcome", "MAYBE")
                .when()
                .get("/api/mcp/audit-log")
                .then()
                .statusCode(400);
        as(session)
                .queryParam("from", "yesterday")
                .when()
                .get("/api/mcp/audit-log")
                .then()
                .statusCode(400);
        given().when().get("/api/mcp/audit-log").then().statusCode(401);
        given().when().get("/api/mcp/audit-log/export").then().statusCode(401);
    }

    private void save(Long userId, UUID token, UUID connection, String action, String key, Instant at) {
        AuditLogEntry entry = new AuditLogEntry();
        entry.setUserId(userId);
        entry.setTokenId(token);
        entry.setConnectionId(connection);
        entry.setAction(action);
        entry.setOutcome(AuditOutcome.OK);
        entry.setBucket("bucket");
        entry.setObjectKey(key);
        entry.setCreatedAt(at);
        auditLogRepository.save(entry);
    }
}
