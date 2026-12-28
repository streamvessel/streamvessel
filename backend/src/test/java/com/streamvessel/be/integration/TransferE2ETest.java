package com.streamvessel.be.integration;

import static io.restassured.RestAssured.given;
import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.equalTo;

import java.time.Instant;
import java.util.Map;
import java.util.UUID;
import lombok.SneakyThrows;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.test.context.TestPropertySource;
import software.amazon.awssdk.core.sync.RequestBody;

/**
 * The worker runs in-process here, so one socket test covers queue, claim, move and report. In
 * production the two are separate processes sharing only the table.
 */
@TestPropertySource(properties = {"transfer.worker.enabled=true", "transfer.worker.poll-interval=1s"})
class TransferE2ETest extends AbstractS3E2ETest {

    private static final String BUCKET = "transfer-e2e-bucket";

    private Session session;
    private UUID connectionId;

    @BeforeEach
    void seedAccountAndBucket() {
        Long userId = seedUser("transfer-e2e@streamvessel.test");
        connectionId = seedConnection(userId, "transfer-e2e");
        session = login("transfer-e2e@streamvessel.test");
        freshBucket(BUCKET);
    }

    private void seedObject(String key, String body) {
        adminS3().putObject(b -> b.bucket(BUCKET).key(key), RequestBody.fromString(body));
    }

    private String startTransfer(String sourcePrefix, String destinationPrefix, String mode) {
        return given().spec(as(session))
                .contentType("application/json")
                .body(Map.of(
                        "sourceConnectionId", connectionId.toString(),
                        "sourceBucket", BUCKET,
                        "sourcePrefix", sourcePrefix,
                        "destinationConnectionId", connectionId.toString(),
                        "destinationBucket", BUCKET,
                        "destinationPrefix", destinationPrefix,
                        "mode", mode))
                .post("/api/s3/transfers")
                .then()
                .statusCode(202)
                .body("status", equalTo("QUEUED"))
                .extract()
                .path("id");
    }

    /** Polled rather than awaited: awaitility is not a dependency here. */
    @SneakyThrows
    private void awaitSucceeded(String id) {
        Instant deadline = Instant.now().plusSeconds(60);
        while (Instant.now().isBefore(deadline)) {
            String status = given().spec(as(session))
                    .get("/api/s3/transfers/{id}", id)
                    .then()
                    .statusCode(200)
                    .extract()
                    .path("status");
            if ("SUCCEEDED".equals(status)) {
                return;
            }
            if (!"QUEUED".equals(status) && !"RUNNING".equals(status)) {
                throw new AssertionError("transfer " + id + " ended as " + status);
            }
            Thread.sleep(250);
        }
        throw new AssertionError("transfer " + id + " did not finish within 60s");
    }

    @Test
    void aQueuedTransferMovesTheObjectsAndReportsItself() {
        seedObject("a/one.txt", "first");
        seedObject("a/nested/two.txt", "second");

        String id = startTransfer("a/", "b/", "COPY");
        awaitSucceeded(id);

        given().spec(as(session))
                .get("/api/s3/transfers/{id}", id)
                .then()
                .statusCode(200)
                .body("objectsDone", equalTo(2))
                .body("objectsFailed", equalTo(0))
                .body("percentComplete", equalTo(100));

        assertThat(objectExists(BUCKET, "b/one.txt")).isTrue();
        assertThat(objectExists(BUCKET, "b/nested/two.txt")).isTrue();
        assertThat(objectExists(BUCKET, "a/one.txt")).isTrue();
    }

    @Test
    void aMoveLeavesNothingBehindAtTheSource() {
        seedObject("m/one.txt", "moved");

        String id = startTransfer("m/", "moved/", "MOVE");
        awaitSucceeded(id);

        assertThat(objectExists(BUCKET, "moved/one.txt")).isTrue();
        assertThat(objectExists(BUCKET, "m/one.txt")).isFalse();
    }

    @Test
    void aTransferThatIsNotYoursIsNotFound() {
        given().spec(as(session))
                .get("/api/s3/transfers/{id}", UUID.randomUUID())
                .then()
                .statusCode(404);
    }
}
