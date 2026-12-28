package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.streamvessel.be.controller.dto.WrittenObjectDto;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.WriteConflictException;
import com.streamvessel.be.service.storage.IfMatchCheck;
import com.streamvessel.be.service.storage.ObjectAttributes;
import com.streamvessel.be.service.storage.StorageException;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.core.ResponseBytes;
import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.services.s3.model.GetObjectResponse;

/**
 * A write conditioned on the revision the caller read: the web editor's save and MCP write_object
 * with ifMatch. MiniStack checks If-Match the way AWS does (412 for a stale ETag, 404 for a missing
 * key) on a single PUT and, since 1.5, on CompleteMultipartUpload, so both write paths run here: a
 * body past one part goes multipart and carries the condition on its completion. The
 * {@code onAProviderNotKnownToHonourIfMatch} cases drive {@code S3Service} on this gateway, which
 * (a custom endpoint, as MiniStack is) is not known to honour If-Match, so the ETag is compared
 * before writing.
 */
class StorageGatewayConditionalWriteIT extends AbstractMiniStackGatewayIT {

    private static final String BUCKET = "conditional-write-it";
    private static final String KEY = "notes/today.txt";

    /**
     * One byte past the gateway's 16 MiB single-PUT threshold, so the write goes multipart in two
     * parts. The happy path checks the ETag's {@code -2} suffix, so a raised threshold fails here
     * rather than quietly testing the single PUT twice.
     */
    private static final byte[] MULTIPART_BODY = new byte[16 * 1024 * 1024 + 1];

    static {
        Arrays.fill(MULTIPART_BODY, (byte) 'a');
    }

    @BeforeEach
    void seed() {
        freshBucket(BUCKET);
        adminS3().putObject(b -> b.bucket(BUCKET).key(KEY), RequestBody.fromString("first"));
    }

    @Test
    void aWriteConditionedOnTheCurrentETagReplacesTheObject() {
        String current = currentETag();

        put("second", current);

        assertThat(read()).isEqualTo("second");
    }

    /** The editor's second save sends what the first answered, so it must be the revision stored. */
    @Test
    void theETagAWriteAnswersIsTheOneTheNextConditionalWriteMatches() {
        String written = put("second", currentETag());

        assertThat(written).isEqualTo(currentETag());

        put("third", written);

        assertThat(read()).isEqualTo("third");
    }

    @Test
    void aWriteConditionedOnAStaleETagIsRefusedWithA412AndLeavesTheObjectAlone() {
        String stale = currentETag();
        adminS3().putObject(b -> b.bucket(BUCKET).key(KEY), RequestBody.fromString("someone else's edit"));

        assertThatThrownBy(() -> put("mine", stale)).isInstanceOfSatisfying(StorageException.class, e -> {
            assertThat(e.getStatusCode()).isEqualTo(412);
            assertThat(e.isWriteConflict()).isTrue();
        });

        assertThat(read()).isEqualTo("someone else's edit");
    }

    @Test
    void aWriteConditionedOnADeletedObjectCreatesNothing() {
        String gone = currentETag();
        adminS3().deleteObject(b -> b.bucket(BUCKET).key(KEY));

        assertThatThrownBy(() -> put("mine", gone))
                .isInstanceOfSatisfying(
                        StorageException.class,
                        e -> assertThat(e.getStatusCode()).isEqualTo(404));

        assertThat(gateway().doesObjectExist(BUCKET, KEY)).isFalse();
    }

    @Test
    void aMultipartWriteConditionedOnTheCurrentETagReplacesTheObject() {
        String written = put(MULTIPART_BODY, currentETag());

        ResponseBytes<GetObjectResponse> stored =
                adminS3().getObjectAsBytes(b -> b.bucket(BUCKET).key(KEY));
        assertThat(written).endsWith("-2\"").isEqualTo(stored.response().eTag());
        assertThat(stored.asByteArray()).isEqualTo(MULTIPART_BODY);
    }

    @Test
    void aMultipartWriteConditionedOnAStaleETagIsRefusedWithA412AndLeavesNothingBehind() {
        String stale = currentETag();
        adminS3().putObject(b -> b.bucket(BUCKET).key(KEY), RequestBody.fromString("someone else's edit"));

        assertThatThrownBy(() -> put(MULTIPART_BODY, stale)).isInstanceOfSatisfying(StorageException.class, e -> {
            assertThat(e.getStatusCode()).isEqualTo(412);
            assertThat(e.isWriteConflict()).isTrue();
        });

        assertThat(read()).isEqualTo("someone else's edit");
        assertThat(adminS3().listMultipartUploads(b -> b.bucket(BUCKET)).uploads())
                .isEmpty();
    }

    /**
     * The path a provider not known to honour If-Match takes (every custom endpoint, MiniStack
     * included): the ETag a real HEAD answers is compared with the one the caller read, in the
     * provider's own spelling, before the PUT.
     */
    @Test
    void onAProviderNotKnownToHonourIfMatchTheCurrentRevisionIsComparedAndWritten() {
        WrittenObjectDto written = save("second", currentETag());

        assertThat(written.ifMatchCheck()).isEqualTo(IfMatchCheck.CHECKED_BEFORE_WRITE);
        assertThat(read()).isEqualTo("second");
        assertThat(save("third", written.etag()).ifMatchCheck()).isEqualTo(IfMatchCheck.CHECKED_BEFORE_WRITE);
        assertThat(read()).isEqualTo("third");
    }

    @Test
    void onAProviderNotKnownToHonourIfMatchAStaleRevisionIsRefusedBeforeThePut() {
        String stale = currentETag();
        adminS3().putObject(b -> b.bucket(BUCKET).key(KEY), RequestBody.fromString("someone else's edit"));

        assertThatThrownBy(() -> save("mine", stale))
                .isInstanceOfSatisfying(
                        WriteConflictException.class,
                        e -> assertThat(e.getStorageFailure()).isEmpty());

        assertThat(read()).isEqualTo("someone else's edit");
    }

    @Test
    void onAProviderNotKnownToHonourIfMatchADeletedObjectIsA404AndCreatesNothing() {
        String gone = currentETag();
        adminS3().deleteObject(b -> b.bucket(BUCKET).key(KEY));

        assertThatThrownBy(() -> save("mine", gone))
                .isInstanceOfSatisfying(
                        StorageException.class,
                        e -> assertThat(e.getStatusCode()).isEqualTo(404));

        assertThat(gateway().doesObjectExist(BUCKET, KEY)).isFalse();
    }

    private WrittenObjectDto save(String content, String ifMatch) {
        return new S3Service()
                .saveObject(gateway(), BUCKET, KEY, content.getBytes(StandardCharsets.UTF_8), "text/plain", ifMatch);
    }

    private String put(String content, String ifMatch) {
        return put(content.getBytes(StandardCharsets.UTF_8), ifMatch);
    }

    private String put(byte[] bytes, String ifMatch) {
        return gateway()
                .putObject(
                        BUCKET,
                        KEY,
                        new ByteArrayInputStream(bytes),
                        ObjectAttributes.ofContentType("text/plain"),
                        bytes.length,
                        ifMatch);
    }

    private String currentETag() {
        return adminS3().headObject(b -> b.bucket(BUCKET).key(KEY)).eTag();
    }

    private String read() {
        return adminS3().getObjectAsBytes(b -> b.bucket(BUCKET).key(KEY)).asUtf8String();
    }
}
