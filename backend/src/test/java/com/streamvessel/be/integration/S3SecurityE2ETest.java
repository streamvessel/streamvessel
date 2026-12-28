package com.streamvessel.be.integration;

import static io.restassured.RestAssured.given;

import io.restassured.http.ContentType;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class S3SecurityE2ETest extends AbstractS3E2ETest {

    private static final String OWNER = "owner@test.com";
    private static final String ATTACKER = "attacker@test.com";
    private static final String BUCKET = "security-bucket";

    private UUID ownerConnectionId;
    private Session attackerSession;

    @BeforeEach
    void seed() {
        freshBucket(BUCKET);
        Long ownerId = seedUser(OWNER);
        ownerConnectionId = seedConnection(ownerId, "owned");
        seedUser(ATTACKER);
        attackerSession = login(ATTACKER);
    }

    @Test
    void unauthenticated_connectionList_returns401() {
        given().when().get("/api/s3/connections").then().statusCode(401);
    }

    @Test
    void unauthenticated_objectList_returns401() {
        given().queryParam("connectionId", ownerConnectionId.toString())
                .queryParam("bucket", BUCKET)
                .queryParam("path", "")
                .when()
                .get("/api/s3/list/page")
                .then()
                .statusCode(401);
    }

    @Test
    void authenticatedWithoutCsrf_createConnection_returns403() {
        // No X-XSRF-TOKEN header -> CSRF filter rejects the mutation.
        given().filter(attackerSession.cookies())
                .contentType(ContentType.JSON)
                .body("""
                      {"accessKey":"k","secretKey":"s","serviceEndpoint":"https://x","connectionName":"n"}
                      """)
                .when()
                .post("/api/s3/connections")
                .then()
                .statusCode(403);
    }

    @Test
    void authenticatedWithoutCsrf_deleteObject_returns403() {
        given().filter(attackerSession.cookies())
                .queryParam("connectionId", ownerConnectionId.toString())
                .queryParam("bucket", BUCKET)
                .queryParam("key", "x")
                .when()
                .delete("/api/s3/object")
                .then()
                .statusCode(403);
    }

    @Test
    void crossUser_readConnection_returns404() {
        // Attacker is authenticated but the connection belongs to OWNER.
        as(attackerSession)
                .when()
                .get("/api/s3/connections/" + ownerConnectionId)
                .then()
                .statusCode(404);
    }

    @Test
    void crossUser_objectOpViaForeignConnectionId_returns404() {
        as(attackerSession)
                .queryParam("connectionId", ownerConnectionId.toString())
                .queryParam("bucket", BUCKET)
                .queryParam("path", "")
                .when()
                .get("/api/s3/list/page")
                .then()
                .statusCode(404);
    }

    @Test
    void authenticatedWithoutCsrf_setCors_returns403() {
        // Mutating /cors without the X-XSRF-TOKEN header is rejected by the CSRF
        // filter. An allowed Origin gets the request past CORS, so the 403 is CSRF.
        given().filter(attackerSession.cookies())
                .header("Origin", "chrome-extension://e2e-test-extension")
                .when()
                .post("/api/s3/connections/" + ownerConnectionId + "/cors")
                .then()
                .statusCode(403);
    }
}
