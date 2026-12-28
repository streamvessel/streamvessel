package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.within;
import static org.hamcrest.Matchers.*;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import org.junit.jupiter.api.Test;

class McpTokenApiE2ETest extends AbstractS3E2ETest {

    @Test
    void mintingReturnsThePlaintextTokenExactlyOnce() {
        seedUser("mcp-token@example.com");
        Session session = login("mcp-token@example.com");

        String plaintext = as(session)
                .contentType("application/json")
                .body("""
                        {"name":"Claude Desktop","scope":"READ"}""")
                .when()
                .post("/api/mcp/tokens")
                .then()
                .statusCode(200)
                .body("name", equalTo("Claude Desktop"))
                .body("scope", equalTo("READ"))
                .extract()
                .path("token");

        assertThat(plaintext).startsWith("svmcp_");

        as(session)
                .when()
                .get("/api/mcp/tokens")
                .then()
                .statusCode(200)
                .body("[0].token", nullValue())
                .body("[0].tokenPrefix", startsWith("svmcp_"));
    }

    @Test
    void listingNeverExposesTheHashOrTheSecret() {
        seedUser("mcp-list@example.com");
        Session session = login("mcp-list@example.com");
        as(session)
                .contentType("application/json")
                .body("""
                        {"name":"n","scope":"FULL"}""")
                .when()
                .post("/api/mcp/tokens")
                .then()
                .statusCode(200);

        String body = as(session)
                .when()
                .get("/api/mcp/tokens")
                .then()
                .statusCode(200)
                .extract()
                .asString();

        assertThat(body).doesNotContain("tokenHash");
    }

    @Test
    void aTokenBelongingToAnotherUserCannotBeRevoked() {
        seedUser("owner@example.com");
        Session owner = login("owner@example.com");
        String id = as(owner)
                .contentType("application/json")
                .body("""
                        {"name":"n","scope":"READ"}""")
                .when()
                .post("/api/mcp/tokens")
                .then()
                .statusCode(200)
                .extract()
                .path("id");

        seedUser("stranger@example.com");
        Session stranger = login("stranger@example.com");
        as(stranger).when().delete("/api/mcp/tokens/" + id).then().statusCode(404);

        as(owner).when().get("/api/mcp/tokens").then().body("size()", equalTo(1));
    }

    @Test
    void theTokenApiRequiresASession() {
        io.restassured.RestAssured.given().when().get("/api/mcp/tokens").then().statusCode(401);

        // The 401 alone proves nothing: unmatched /api/** paths are denied outright, so it stays
        // green even with no controller at all. The authenticated 200 is what pins the route down.
        seedUser("mcp-session@example.com");
        as(login("mcp-session@example.com"))
                .when()
                .get("/api/mcp/tokens")
                .then()
                .statusCode(200);
    }

    /**
     * The mint path validates a scope exactly as the share path does. Each of these was a 500 or a
     * silently inert token before: the length is measured after normalisation adds the slash, a
     * leading slash matches no key, and a blank-but-present bucket would widen to every bucket.
     */
    @Test
    void anUnusableScopeIsRefusedRatherThanMintedOrCrashed() {
        Long userId = seedUser("mcp-token-scope-validation@example.com");
        Session session = login("mcp-token-scope-validation@example.com");
        String connection = seedConnection(userId, "scope-validation").toString();

        mintScoped(session, scopeJson(connection, "b", "x".repeat(1024))).then().statusCode(400);
        mintScoped(session, scopeJson(connection, "   ", "logs/")).then().statusCode(400);
        mintScoped(session, scopeJson(connection, null, "logs/")).then().statusCode(400);

        as(session).when().get("/api/mcp/tokens").then().body("size()", equalTo(0));
    }

    /** The same scope twice violates the table's unique constraint; that must read as a refusal. */
    @Test
    void aScopeNamedTwiceIsRefusedRatherThanBreakingTheInsert() {
        Long userId = seedUser("mcp-token-scope-dupe@example.com");
        Session session = login("mcp-token-scope-dupe@example.com");
        String connection = seedConnection(userId, "scope-dupe").toString();

        // "logs" and "logs/" normalise to the same row.
        mintScoped(session, scopeJson(connection, "b", "logs/") + "," + scopeJson(connection, "b", "logs"))
                .then()
                .statusCode(400);
    }

    /** A token cannot be scoped to a connection its owner cannot reach. */
    @Test
    void aScopeNamingAStrangersConnectionIsNotFound() {
        Long strangerId = seedUser("mcp-token-scope-stranger@example.com");
        String theirs = seedConnection(strangerId, "not-yours").toString();
        seedUser("mcp-token-scope-mine@example.com");
        Session session = login("mcp-token-scope-mine@example.com");

        mintScoped(session, scopeJson(theirs, "b", null)).then().statusCode(404);
    }

    /** A scoped token reports its scopes back, so the page can say what the credential reaches. */
    @Test
    void theListingReportsWhatATokenWasScopedTo() {
        Long userId = seedUser("mcp-token-scope-listing@example.com");
        Session session = login("mcp-token-scope-listing@example.com");
        String connection = seedConnection(userId, "scope-listing").toString();

        mintScoped(session, scopeJson(connection, "b", "logs")).then().statusCode(200);

        as(session)
                .when()
                .get("/api/mcp/tokens")
                .then()
                .statusCode(200)
                .body("[0].scopes.size()", equalTo(1))
                .body("[0].scopes[0].bucket", equalTo("b"))
                // Stored slashed: that slash is what keeps logs/ out of logs-archive/.
                .body("[0].scopes[0].keyPrefix", equalTo("logs/"));
    }

    /**
     * The wire default is what matters here: a client that sends no expiry - which is what the
     * documented request body looks like - must not be handed a credential that never dies.
     */
    @Test
    void aMintWithNoExpiryIsGivenOneAndToldWhatItIs() {
        seedUser("mcp-token-expiry@example.com");
        Session session = login("mcp-token-expiry@example.com");

        String expiresAt = as(session)
                .contentType("application/json")
                .body("""
                        {"name":"no expiry asked for","scope":"READ"}""")
                .when()
                .post("/api/mcp/tokens")
                .then()
                .statusCode(200)
                .extract()
                .path("expiresAt");

        assertThat(Instant.parse(expiresAt))
                .isCloseTo(Instant.now().plus(90, ChronoUnit.DAYS), within(1, ChronoUnit.HOURS));
        as(session).when().get("/api/mcp/tokens").then().body("[0].expiresAt", notNullValue());
    }

    @Test
    void aMintAskingToOutliveTheCeilingIsRefused() {
        seedUser("mcp-token-ceiling@example.com");
        Session session = login("mcp-token-ceiling@example.com");

        as(session)
                .contentType("application/json")
                .body("{\"name\":\"decade\",\"scope\":\"FULL\",\"expiresAt\":\""
                        + Instant.now().plus(3650, ChronoUnit.DAYS) + "\"}")
                .when()
                .post("/api/mcp/tokens")
                .then()
                .statusCode(400);

        as(session).when().get("/api/mcp/tokens").then().body("size()", equalTo(0));
    }

    private static String scopeJson(String connectionId, String bucket, String keyPrefix) {
        StringBuilder json =
                new StringBuilder("{\"connectionId\":\"").append(connectionId).append("\"");
        if (bucket != null) {
            json.append(",\"bucket\":\"").append(bucket).append("\"");
        }
        if (keyPrefix != null) {
            json.append(",\"keyPrefix\":\"").append(keyPrefix).append("\"");
        }
        return json.append("}").toString();
    }

    private io.restassured.response.Response mintScoped(Session session, String scopes) {
        return as(session)
                .contentType("application/json")
                .body("{\"name\":\"scoped\",\"scope\":\"READ\",\"scopes\":[" + scopes + "]}")
                .when()
                .post("/api/mcp/tokens");
    }
}
