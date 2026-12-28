package com.streamvessel.be.integration;

import static io.restassured.RestAssured.given;
import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.is;

import com.streamvessel.be.security.client.ClientTokenService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

class McpSettingsApiE2ETest extends AbstractS3E2ETest {

    @Autowired
    private ClientTokenService clientTokenService;

    @Test
    void aNewAccountReadsAsAuditedAndCanTurnItOffAndOnAgain() {
        Long userId = seedUser("mcp-settings@example.com");
        Session session = login("mcp-settings@example.com");

        as(session).when().get("/api/mcp/settings").then().statusCode(200).body("auditLogEnabled", is(true));

        put(session, false).then().statusCode(200).body("auditLogEnabled", is(false));
        as(session).when().get("/api/mcp/settings").then().statusCode(200).body("auditLogEnabled", is(false));
        assertThat(userRepository.findAuditLogEnabledById(userId)).contains(false);

        put(session, true).then().statusCode(200).body("auditLogEnabled", is(true));
        assertThat(userRepository.findAuditLogEnabledById(userId)).contains(true);
    }

    @Test
    void aMissingValueIsRefusedRatherThanStoredAsNull() {
        seedUser("mcp-settings-null@example.com");
        Session session = login("mcp-settings-null@example.com");

        as(session)
                .contentType("application/json")
                .body("{}")
                .when()
                .put("/api/mcp/settings")
                .then()
                .statusCode(400);
    }

    /**
     * The extension's bearer may read the setting and turn it on, but switching the trail off needs
     * the web session.
     */
    @Test
    void aClientTokenCanTurnItOnButNotOff() {
        Long userId = seedUser("mcp-settings-bearer@example.com");
        var user = userRepository.findById(userId).orElseThrow();
        user.setAuditLogEnabled(false);
        userRepository.saveAndFlush(user);
        String token = clientTokenService.mint(userId).plaintext();

        bearerPut(token, true).then().statusCode(200).body("auditLogEnabled", is(true));
        given().header("Authorization", "Bearer " + token)
                .when()
                .get("/api/mcp/settings")
                .then()
                .statusCode(200)
                .body("auditLogEnabled", is(true));
        bearerPut(token, false).then().statusCode(403);

        assertThat(userRepository.findAuditLogEnabledById(userId)).contains(true);
    }

    @Test
    void signedOutIsRefused() {
        given().when().get("/api/mcp/settings").then().statusCode(401);
    }

    private io.restassured.response.Response bearerPut(String token, boolean enabled) {
        return given().header("Authorization", "Bearer " + token)
                .contentType("application/json")
                .body("{\"auditLogEnabled\":" + enabled + "}")
                .when()
                .put("/api/mcp/settings");
    }

    private io.restassured.response.Response put(Session session, boolean enabled) {
        return as(session)
                .contentType("application/json")
                .body("{\"auditLogEnabled\":" + enabled + "}")
                .when()
                .put("/api/mcp/settings");
    }
}
