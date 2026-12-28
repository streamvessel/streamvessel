package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.equalTo;
import static org.hamcrest.Matchers.hasSize;
import static org.hamcrest.Matchers.notNullValue;
import static org.hamcrest.Matchers.nullValue;

import io.restassured.http.ContentType;
import io.restassured.path.json.JsonPath;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInfo;
import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.services.s3.model.BucketVersioningStatus;

/**
 * The connection's activity over a real socket: a recipient's purge, and the owner's change of
 * that share's History, show on the owner's Activity page, newest first; nobody else reads it.
 */
class ConnectionActivityE2ETest extends AbstractS3E2ETest {

    private static final String OWNER = "activity-e2e-owner@test.com";
    private static final String RECIPIENT = "activity-e2e-recipient@test.com";
    private static final String KEY = "notes.txt";

    /** A bucket per test: emptying a versioned bucket only adds delete markers, so history would carry over. */
    private String bucket;

    private UUID connectionId;
    private Session ownerSession;
    private Session recipientSession;

    @BeforeEach
    void seed(TestInfo test) {
        bucket = "activity-e2e-" + Integer.toHexString(test.getDisplayName().hashCode());
        freshBucket(bucket);
        adminS3()
                .putBucketVersioning(
                        b -> b.bucket(bucket).versioningConfiguration(v -> v.status(BucketVersioningStatus.ENABLED)));
        Long ownerId = seedUser(OWNER);
        connectionId = seedConnection(ownerId, "activity-e2e");
        ownerSession = login(OWNER);
        seedUser(RECIPIENT);
        recipientSession = login(RECIPIENT);
        for (String text : new String[] {"one", "two"}) {
            adminS3().putObject(b -> b.bucket(bucket).key(KEY), RequestBody.fromString(text));
        }
        as(ownerSession)
                .contentType(ContentType.JSON)
                .body("""
                      {"connectionId":"%s","recipientEmail":"%s","bucket":"%s","permission":"FULL","history":"PURGE"}
                      """.formatted(connectionId, RECIPIENT, bucket))
                .when()
                .post("/api/s3/shares")
                .then()
                .statusCode(200)
                .body("history", equalTo("PURGE"));
        as(recipientSession)
                .when()
                .post("/api/s3/shares/received/" + connectionId + "/accept")
                .then()
                .statusCode(204);
    }

    private JsonPath activity(Session session, String query) {
        return as(session)
                .when()
                .get("/api/s3/activity?connectionId=" + connectionId + query)
                .then()
                .statusCode(200)
                .extract()
                .jsonPath();
    }

    @Test
    void aRecipientsPurgeShowsInTheOwnersActivity() {
        String oldest = as(recipientSession)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", bucket)
                .queryParam("key", KEY)
                .when()
                .get("/api/s3/object/versions")
                .then()
                .statusCode(200)
                .body("versions", hasSize(2))
                .extract()
                .path("versions[1].versionId");

        as(recipientSession)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", bucket)
                .queryParam("key", KEY)
                .queryParam("versionId", oldest)
                .when()
                .delete("/api/s3/object/versions")
                .then()
                .statusCode(204);

        JsonPath page = activity(ownerSession, "");
        assertThat(page.getList("entries")).hasSize(2);
        assertThat(page.getString("entries[0].action")).isEqualTo("PURGE");
        assertThat(page.getString("entries[0].outcome")).isEqualTo("COMPLETED");
        assertThat(page.getString("entries[0].actorKind")).isEqualTo("RECIPIENT");
        assertThat(page.getString("entries[0].actorEmail")).isEqualTo(RECIPIENT);
        assertThat(page.getString("entries[0].channel")).isEqualTo("WEB");
        assertThat(page.getString("entries[0].key")).isEqualTo(KEY);
        assertThat(page.getString("entries[0].versionId")).isEqualTo(oldest);
        assertThat(page.getString("entries[1].action")).isEqualTo("SHARE_HISTORY_CHANGED");
        assertThat(page.getString("entries[1].actorKind")).isEqualTo("OWNER");
        assertThat(page.getString("entries[1].recipientEmail")).isEqualTo(RECIPIENT);
        assertThat(page.getString("entries[1].history")).isEqualTo("PURGE");
        assertThat(page.getString("nextBefore")).isNull();
    }

    @Test
    void theActivityPagesNewestFirst() {
        as(ownerSession)
                .contentType(ContentType.JSON)
                .queryParam("bucket", bucket)
                .body("{\"enabled\":false}")
                .when()
                .post("/api/s3/connections/" + connectionId + "/versioning")
                .then()
                .statusCode(200);

        as(ownerSession)
                .when()
                .get("/api/s3/activity?connectionId=" + connectionId + "&limit=1")
                .then()
                .statusCode(200)
                .body("entries", hasSize(1))
                .body("entries[0].action", equalTo("VERSIONING_SUSPENDED"))
                .body("nextBefore", notNullValue());
        Long before = activity(ownerSession, "&limit=1").getLong("nextBefore");
        as(ownerSession)
                .when()
                .get("/api/s3/activity?connectionId=" + connectionId + "&limit=1&before=" + before)
                .then()
                .statusCode(200)
                .body("entries[0].action", equalTo("SHARE_HISTORY_CHANGED"))
                .body("nextBefore", nullValue());
    }

    /** Only the owner reads it: a recipient gets the 404 a stranger's connection gives. */
    @Test
    void aRecipientCannotReadTheActivity() {
        as(recipientSession)
                .when()
                .get("/api/s3/activity?connectionId=" + connectionId)
                .then()
                .statusCode(404);
    }
}
