package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.equalTo;
import static org.hamcrest.Matchers.nullValue;

import io.restassured.http.ContentType;
import io.restassured.response.ValidatableResponse;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.services.s3.model.NoSuchBucketException;

/**
 * POST /api/s3/connections/{id}/buckets over the socket. MiniStack, like AWS us-east-1, answers
 * 200 to re-creating a bucket the caller already owns, so the 409 mapping is pinned by the unit
 * test rather than here.
 */
class BucketCreationE2ETest extends AbstractS3E2ETest {

    private static final String OWNER = "owner@bucket-creation.test";
    private static final String STRANGER = "stranger@bucket-creation.test";
    private static final String ALLOWED_ORIGIN = "chrome-extension://e2e-test-extension";

    private final List<String> created = new ArrayList<>();
    private Long ownerId;
    private Session owner;

    @BeforeEach
    void seed() {
        ownerId = seedUser(OWNER);
        owner = login(OWNER);
    }

    @AfterEach
    void removeCreatedBuckets() {
        for (String bucket : created) {
            try {
                adminS3().deleteBucket(b -> b.bucket(bucket));
            } catch (NoSuchBucketException ignored) {
                // Never created: the test expected a refusal.
            }
        }
    }

    private String uniqueBucket() {
        String bucket = "e2e-create-" + UUID.randomUUID().toString().substring(0, 8);
        created.add(bucket);
        return bucket;
    }

    private ValidatableResponse create(Session session, UUID connectionId, String name) {
        return as(session)
                .contentType(ContentType.JSON)
                .body("{\"name\": \"%s\", \"region\": null}".formatted(name))
                .when()
                .post("/api/s3/connections/" + connectionId + "/buckets")
                .then();
    }

    private boolean bucketExists(String bucket) {
        try {
            adminS3().headBucket(b -> b.bucket(bucket));
            return true;
        } catch (NoSuchBucketException e) {
            return false;
        }
    }

    @Test
    void theOwnerCreatesABucket() {
        UUID connectionId = seedConnection(ownerId, "primary");
        String bucket = uniqueBucket();

        create(owner, connectionId, bucket)
                .statusCode(200)
                .body("name", equalTo(bucket))
                .body("region", nullValue())
                .body("cors", nullValue());

        assertThat(bucketExists(bucket)).isTrue();
    }

    @Test
    void aStrangerGetsNotFound() {
        UUID connectionId = seedConnection(ownerId, "primary");
        seedUser(STRANGER);
        Session stranger = login(STRANGER);
        String bucket = uniqueBucket();

        create(stranger, connectionId, bucket).statusCode(404);

        assertThat(bucketExists(bucket)).isFalse();
    }

    @Test
    void aScopedConnectionIsRefused() {
        String scopeBucket = uniqueBucket();
        freshBucket(scopeBucket);
        UUID connectionId = seedScopedConnection(ownerId, "scoped", scopeBucket + "/team/");
        String bucket = uniqueBucket();

        create(owner, connectionId, bucket).statusCode(403).body("s3ErrorCode", equalTo("ScopedConnection"));

        assertThat(bucketExists(bucket)).isFalse();
    }

    @Test
    void anInvalidNameIsRefused() {
        UUID connectionId = seedConnection(ownerId, "primary");

        create(owner, connectionId, "Not_A_Bucket").statusCode(400).body("s3ErrorCode", equalTo("InvalidBucketName"));
    }

    @Test
    void aConnectionThatAllowsCorsConfiguresTheNewBucket() {
        UUID connectionId = seedConnection(ownerId, "primary");
        var connection = s3ConnectionRepository.findById(connectionId).orElseThrow();
        connection.setCorsAllowed(true);
        s3ConnectionRepository.save(connection);
        String bucket = uniqueBucket();

        as(owner)
                .header("Origin", ALLOWED_ORIGIN)
                .contentType(ContentType.JSON)
                .body("{\"name\": \"%s\"}".formatted(bucket))
                .when()
                .post("/api/s3/connections/" + connectionId + "/buckets")
                .then()
                .statusCode(200)
                .body("cors.bucket", equalTo(bucket))
                .body("cors.status", equalTo("CONFIGURED"));

        assertThat(bucketExists(bucket)).isTrue();
    }
}
