package com.streamvessel.be.integration;

import static org.hamcrest.Matchers.equalTo;
import static org.hamcrest.Matchers.notNullValue;

import io.restassured.http.ContentType;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** Adding and removing places on a key, the owner's view of keys on their connections, and the suggested place. */
class McpTokenPlacesApiE2ETest extends AbstractS3E2ETest {

    private static final String BUCKET = "mcp-token-places";

    @Test
    void aPlaceIsAddedAndRemovedButNeverTheLastOne() {
        Long userId = seedUser("places-edit@example.com");
        Session session = login("places-edit@example.com");
        String connection = seedConnection(userId, "places-edit").toString();
        String tokenId = mintScoped(session, place(connection, "b", "logs"));

        as(session)
                .contentType(ContentType.JSON)
                .body(place(connection, "b", "reports"))
                .when()
                .post("/api/mcp/tokens/" + tokenId + "/scopes")
                .then()
                .statusCode(200)
                .body("scopes.size()", equalTo(2))
                .body("scopes[1].keyPrefix", equalTo("reports/"))
                .body("scopes[1].id", notNullValue());

        // "logs" and "logs/" are one place.
        as(session)
                .contentType(ContentType.JSON)
                .body(place(connection, "b", "logs/"))
                .when()
                .post("/api/mcp/tokens/" + tokenId + "/scopes")
                .then()
                .statusCode(409)
                .body("errorCode", equalTo("TokenScopeDuplicate"));

        String first =
                as(session).when().get("/api/mcp/tokens").then().extract().path("[0].scopes[0].id");
        as(session)
                .when()
                .delete("/api/mcp/tokens/" + tokenId + "/scopes/" + first)
                .then()
                .statusCode(200)
                .body("scopes.size()", equalTo(1));

        String last = as(session).when().get("/api/mcp/tokens").then().extract().path("[0].scopes[0].id");
        as(session)
                .when()
                .delete("/api/mcp/tokens/" + tokenId + "/scopes/" + last)
                .then()
                .statusCode(409)
                .body("errorCode", equalTo("LastTokenScope"));
    }

    @Test
    void anotherUsersKeyIsNotFound() {
        Long ownerId = seedUser("places-owner@example.com");
        Session owner = login("places-owner@example.com");
        String connection = seedConnection(ownerId, "places-owner").toString();
        String tokenId = mintScoped(owner, place(connection, "b", null));
        seedUser("places-stranger@example.com");
        Session stranger = login("places-stranger@example.com");

        as(stranger)
                .contentType(ContentType.JSON)
                .body(place(connection, "b", "x"))
                .when()
                .post("/api/mcp/tokens/" + tokenId + "/scopes")
                .then()
                .statusCode(404);
        as(stranger)
                .when()
                .delete("/api/mcp/tokens/" + tokenId + "/scopes/" + UUID.randomUUID())
                .then()
                .statusCode(404);
    }

    @Test
    void theOwnerSeesARecipientsKeyOnlyWithItsPlacesOnTheirConnection() {
        freshBucket(BUCKET);
        Long ownerId = seedUser("places-view-owner@example.com");
        Session owner = login("places-view-owner@example.com");
        UUID connection = seedConnection(ownerId, "places-view");
        seedUser("places-view-recipient@example.com");
        as(owner)
                .contentType(ContentType.JSON)
                .body(Map.of(
                        "connectionId", connection.toString(),
                        "recipientEmail", "places-view-recipient@example.com",
                        "bucket", BUCKET,
                        "keyPrefix", "team/",
                        "permission", "READ"))
                .when()
                .post("/api/s3/shares")
                .then()
                .statusCode(200);
        Session recipient = login("places-view-recipient@example.com");
        as(recipient)
                .when()
                .post("/api/s3/shares/received/" + connection + "/accept")
                .then()
                .statusCode(204);
        mintScoped(recipient, place(connection.toString(), BUCKET, "team"));

        as(owner)
                .when()
                .get("/api/mcp/tokens/on-my-connections")
                .then()
                .statusCode(200)
                .body("size()", equalTo(1))
                .body("[0].holderEmail", equalTo("places-view-recipient@example.com"))
                .body("[0].scopes.size()", equalTo(1))
                .body("[0].scopes[0].keyPrefix", equalTo("team/"));
        as(recipient)
                .when()
                .get("/api/mcp/tokens/on-my-connections")
                .then()
                .statusCode(200)
                .body("size()", equalTo(0));
    }

    @Test
    void aSuggestedPlaceIsKeptReadAndCleared() {
        Long userId = seedUser("places-suggested@example.com");
        Session session = login("places-suggested@example.com");
        String connection = seedConnection(userId, "places-suggested").toString();
        String strangers = seedConnection(seedUser("places-suggested-stranger@example.com"), "not-yours")
                .toString();

        as(session).when().get("/api/mcp/suggested-place").then().statusCode(204);
        as(session)
                .contentType(ContentType.JSON)
                .body(place(strangers, "b", null))
                .when()
                .put("/api/mcp/suggested-place")
                .then()
                .statusCode(404);
        as(session).when().get("/api/mcp/suggested-place").then().statusCode(204);
        as(session)
                .contentType(ContentType.JSON)
                .body(place(connection, "b", "logs"))
                .when()
                .put("/api/mcp/suggested-place")
                .then()
                .statusCode(204);
        as(session)
                .when()
                .get("/api/mcp/suggested-place")
                .then()
                .statusCode(200)
                .body("connectionId", equalTo(connection))
                .body("keyPrefix", equalTo("logs/"))
                .body("expiresAt", notNullValue());
        as(session).when().delete("/api/mcp/suggested-place").then().statusCode(204);
        as(session).when().get("/api/mcp/suggested-place").then().statusCode(204);
    }

    @Test
    void aWholeAccountKeyIsNotNarrowedByAddingAPlace() {
        Long userId = seedUser("places-unscoped@example.com");
        Session session = login("places-unscoped@example.com");
        String connection = seedConnection(userId, "places-unscoped").toString();
        String tokenId = as(session)
                .contentType(ContentType.JSON)
                .body("{\"name\":\"whole\",\"filePermissions\":[\"LIST\"]}")
                .when()
                .post("/api/mcp/tokens")
                .then()
                .statusCode(200)
                .extract()
                .path("id");

        as(session)
                .contentType(ContentType.JSON)
                .body(place(connection, "b", null))
                .when()
                .post("/api/mcp/tokens/" + tokenId + "/scopes")
                .then()
                .statusCode(409)
                .body("errorCode", equalTo("TokenUnscoped"));
    }

    private static String place(String connectionId, String bucket, String keyPrefix) {
        String prefix = keyPrefix == null ? "null" : "\"" + keyPrefix + "\"";
        return "{\"connectionId\":\"%s\",\"bucket\":\"%s\",\"keyPrefix\":%s}".formatted(connectionId, bucket, prefix);
    }

    private String mintScoped(Session session, String scope) {
        return as(session)
                .contentType(ContentType.JSON)
                .body("{\"name\":\"scoped\",\"filePermissions\":[\"LIST\",\"OPEN\"],\"scopes\":[" + scope + "]}")
                .when()
                .post("/api/mcp/tokens")
                .then()
                .statusCode(200)
                .extract()
                .path("id");
    }
}
