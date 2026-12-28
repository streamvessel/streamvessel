package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.streamvessel.be.service.storage.MultipartPart;
import com.streamvessel.be.service.storage.ObjectAttributes;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StoredObjectContent;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Random;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * The browser-driven multipart flow end to end against a real S3 backend: the backend opens and
 * completes the upload while a plain HTTP client — standing in for a browser, deliberately not the
 * SDK — pushes the bytes through presigned UploadPart URLs.
 *
 * <p>A 5 MiB part (S3's per-part minimum) plus a 1 MiB remainder — the last part is exempt from the
 * minimum — keeps this at ~6 MiB: proving the mechanism needs no multi-GB fixture.
 */
class PresignedMultipartUploadIT extends AbstractMiniStackGatewayIT {

    private static final String BUCKET = "presigned-multipart-bucket";
    private static final int FIRST_PART = 5 * 1024 * 1024;
    private static final int LAST_PART = 1024 * 1024;
    private static final int EXPIRY_MINUTES = 60;

    /** One per JVM: each client owns an HTTP connection pool and its threads, and nothing closes
     *  a per-part one. */
    private static final HttpClient HTTP = HttpClient.newHttpClient();

    @BeforeEach
    void seed() {
        freshBucket(BUCKET);
    }

    @Test
    void createPresignUploadComplete_reassemblesTheObjectByteForByte() throws Exception {
        byte[] payload = new byte[FIRST_PART + LAST_PART];
        new Random(7).nextBytes(payload);
        String key = "big/presigned.bin";

        String uploadId = gateway().createMultipartUpload(BUCKET, key, attributes(Map.of()));

        List<MultipartPart> parts = List.of(
                uploadPart(key, uploadId, 1, Arrays.copyOfRange(payload, 0, FIRST_PART)),
                uploadPart(key, uploadId, 2, Arrays.copyOfRange(payload, FIRST_PART, payload.length)));

        gateway().completeMultipartUpload(BUCKET, key, uploadId, parts);

        assertThat(gateway().doesObjectExist(BUCKET, key)).isTrue();
        StoredObjectContent stored = gateway().getObject(BUCKET, key);
        assertThat(stored.contentLength()).isEqualTo((long) payload.length);
        try (var in = stored.content()) {
            assertThat(in.readAllBytes())
                    .as("parts reassembled in order, byte-for-byte")
                    .isEqualTo(payload);
        }
    }

    @Test
    void createWithUserMetadata_landsOnTheCompletedObject() throws Exception {
        byte[] payload = new byte[LAST_PART];
        new Random(11).nextBytes(payload);
        String key = "big/with-metadata.bin";
        Map<String, String> metadata = Map.of("copied-from", "conn-a", "original-key", "a/b.bin");

        String uploadId = gateway().createMultipartUpload(BUCKET, key, attributes(metadata));
        gateway().completeMultipartUpload(BUCKET, key, uploadId, List.of(uploadPart(key, uploadId, 1, payload)));

        assertThat(gateway().getObjectMetadata(BUCKET, key).userMetadata()).containsAllEntriesOf(metadata);
    }

    @Test
    void abort_afterUploadingAPart_leavesNoObject() throws Exception {
        byte[] part = new byte[FIRST_PART];
        new Random(9).nextBytes(part);
        String key = "big/aborted.bin";

        String uploadId = gateway().createMultipartUpload(BUCKET, key, attributes(Map.of()));
        MultipartPart uploadedPart = uploadPart(key, uploadId, 1, part);

        gateway().abortMultipartUpload(BUCKET, key, uploadId);

        assertThat(gateway().doesObjectExist(BUCKET, key)).isFalse();
        // No visible object is expected of an in-progress upload too, so it alone doesn't prove
        // abort ran. Completing with the real uploaded part's ETag is the real check: a single
        // 5 MiB part is a valid manifest on its own, so this would *succeed* if the upload were
        // still open — it only fails because abort actually removed it.
        assertThatThrownBy(() -> gateway().completeMultipartUpload(BUCKET, key, uploadId, List.of(uploadedPart)))
                .isInstanceOf(StorageException.class)
                .extracting(e -> ((StorageException) e).getErrorCode())
                .isEqualTo("NoSuchUpload");
    }

    @Test
    void createWithSystemHeaders_landsThemOnTheCompletedObject() throws Exception {
        byte[] payload = {1, 2, 3};
        String key = "big/with-headers.bin";
        ObjectAttributes attributes = new ObjectAttributes(
                "text/plain", "gzip", "de-DE", "max-age=3600", "attachment; filename=\"notes.txt\"", Map.of());

        String uploadId = gateway().createMultipartUpload(BUCKET, key, attributes);
        gateway().completeMultipartUpload(BUCKET, key, uploadId, List.of(uploadPart(key, uploadId, 1, payload)));

        assertThat(gateway().getObjectMetadata(BUCKET, key).rawMetadata())
                .containsEntry("Content-Type", "text/plain")
                .containsEntry("Content-Encoding", "gzip")
                .containsEntry("Content-Language", "de-DE")
                .containsEntry("Cache-Control", "max-age=3600")
                .containsEntry("Content-Disposition", "attachment; filename=\"notes.txt\"");
    }

    private static ObjectAttributes attributes(Map<String, String> userMetadata) {
        return new ObjectAttributes("application/octet-stream", null, null, null, null, userMetadata);
    }

    /** PUTs one part through its presigned URL with a plain HTTP client and returns the part's ETag.
     *  The Content-Type is deliberate: a browser always sends one, and the signature covers only the
     *  host header, so this exercises that rather than merely asserting it. */
    private MultipartPart uploadPart(String key, String uploadId, int partNumber, byte[] body) throws Exception {
        String url = gateway().presignUploadPart(BUCKET, key, uploadId, partNumber, EXPIRY_MINUTES);
        HttpResponse<Void> response = HTTP.send(
                HttpRequest.newBuilder(URI.create(url))
                        .header("Content-Type", "application/octet-stream")
                        .PUT(HttpRequest.BodyPublishers.ofByteArray(body))
                        .build(),
                HttpResponse.BodyHandlers.discarding());

        assertThat(response.statusCode()).isEqualTo(200);
        String eTag = response.headers()
                .firstValue("ETag")
                .orElseThrow(() -> new AssertionError("no ETag on the part response"));
        return new MultipartPart(partNumber, eTag);
    }
}
