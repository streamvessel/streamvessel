package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/** The web editor's save, whose body is the file itself. */
class SaveObjectE2ETest extends AbstractS3E2ETest {

    private static final String BUCKET = "save-object-e2e";
    private static final String SAVE_PATH = "/api/s3/object/content";

    private UUID connectionId;
    private Session session;

    @BeforeEach
    void seed() {
        freshBucket(BUCKET);
        Long userId = seedUser("save-object@test.com");
        connectionId = seedConnection(userId, "save-object");
        session = login("save-object@test.com");
    }

    /** Either side of the 16 MiB part size, and a key whose characters must survive the query string. */
    @ParameterizedTest
    @ValueSource(ints = {5, 17 * 1024 * 1024})
    void aFileUnderTheCapIsStoredWithItsType(int size) {
        String key = "notes/a+b & ü%.txt";
        assertThat(saveStatus(key, new byte[size])).isEqualTo(200);

        var stored = adminS3().headObject(b -> b.bucket(BUCKET).key(key));
        assertThat(stored.contentType()).isEqualTo("text/plain");
        assertThat(stored.contentLength()).isEqualTo(size);
    }

    @Test
    void anEmptyFileIsStored() {
        assertThat(saveStatus("folder/", new byte[0])).isEqualTo(200);
        assertThat(objectExists(BUCKET, "folder/")).isTrue();
    }

    /** The caller gets the answer, not a dropped connection. */
    @Test
    void aFileOverTheCapIsRefused() {
        assertThat(saveStatus("big.txt", new byte[21 * 1024 * 1024])).isEqualTo(413);
        assertThat(objectExists(BUCKET, "big.txt")).isFalse();
    }

    private int saveStatus(String key, byte[] file) {
        return as(session)
                .contentType("application/octet-stream")
                .body(file)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", BUCKET)
                .queryParam("key", key)
                .queryParam("contentType", "text/plain")
                .when()
                .post(SAVE_PATH)
                .statusCode();
    }
}
