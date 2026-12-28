package com.streamvessel.be.integration;

import static org.hamcrest.Matchers.equalTo;
import static org.hamcrest.Matchers.nullValue;

import io.restassured.http.ContentType;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInfo;

/**
 * The Maintenance card's versioning over a real socket: the owner reads the status with the facts
 * beside it, turns versioning on and suspends it; a share's recipient reads the status alone and
 * cannot change it.
 */
class BucketVersioningToggleE2ETest extends AbstractS3E2ETest {

    private static final String OWNER = "toggle-e2e-owner@test.com";
    private static final String RECIPIENT = "toggle-e2e-recipient@test.com";

    private String bucket;
    private UUID connectionId;
    private Session ownerSession;

    @BeforeEach
    void seed(TestInfo test) {
        bucket = "toggle-e2e-" + Integer.toHexString(test.getDisplayName().hashCode());
        freshBucket(bucket);
        connectionId = seedConnection(seedUser(OWNER), "toggle-e2e");
        ownerSession = login(OWNER);
    }

    private String route() {
        return "/api/s3/connections/" + connectionId + "/versioning";
    }

    private void change(boolean enabled) {
        as(ownerSession)
                .contentType(ContentType.JSON)
                .queryParam("bucket", bucket)
                .body("{\"enabled\":" + enabled + "}")
                .when()
                .post(route())
                .then()
                .statusCode(200);
    }

    @Test
    void theOwnerTurnsVersioningOnAndSuspendsItWithTheFactsBeside() {
        as(ownerSession)
                .queryParam("bucket", bucket)
                .when()
                .get(route())
                .then()
                .statusCode(200)
                .body("status", equalTo("NEVER_ON"))
                .body("canChange", equalTo(true))
                .body("managedByProvider", equalTo(false))
                .body("oldVersionExpiry", equalTo("KEPT_UNTIL_DELETED"));

        change(true);
        as(ownerSession)
                .queryParam("bucket", bucket)
                .when()
                .get(route())
                .then()
                .statusCode(200)
                .body("status", equalTo("ON"));

        change(false);
        as(ownerSession)
                .queryParam("bucket", bucket)
                .when()
                .get(route())
                .then()
                .statusCode(200)
                .body("status", equalTo("SUSPENDED"))
                .body("canChange", equalTo(true));
    }

    @Test
    void aRecipientReadsTheStatusAloneAndCannotChangeIt() {
        seedUser(RECIPIENT);
        Session recipient = login(RECIPIENT);
        as(ownerSession)
                .contentType(ContentType.JSON)
                .body("""
                      {"connectionId":"%s","recipientEmail":"%s","bucket":"%s","keyPrefix":"","permission":"FULL"}
                      """.formatted(connectionId, RECIPIENT, bucket))
                .when()
                .post("/api/s3/shares")
                .then()
                .statusCode(200);
        as(recipient)
                .when()
                .post("/api/s3/shares/received/" + connectionId + "/accept")
                .then()
                .statusCode(204);

        as(recipient)
                .queryParam("bucket", bucket)
                .when()
                .get(route())
                .then()
                .statusCode(200)
                .body("status", equalTo("NEVER_ON"))
                .body("canChange", equalTo(false))
                .body("objectLock", nullValue());
        as(recipient)
                .contentType(ContentType.JSON)
                .queryParam("bucket", bucket)
                .body("{\"enabled\":true}")
                .when()
                .post(route())
                .then()
                .statusCode(404);
    }
}
