package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.service.storage.MultipartPart;
import com.streamvessel.be.service.storage.ObjectAttributes;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.service.storage.StoredObjectContent;
import com.streamvessel.be.transfer.ObjectCopy;
import com.streamvessel.be.transfer.ObjectMover;
import com.streamvessel.be.transfer.TransferProperties;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Random;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * All three byte paths against a real S3 backend. They must land identical bytes and identical
 * metadata at the destination — neither the unit mocks nor the e2e tier prove that.
 *
 * 5 MiB parts against a 12 MiB payload: S3's per-part minimum is 5 MiB and the final part is exempt,
 * so this is the smallest fixture that exercises a real multipart assembly.
 */
class MultipartCopyIT extends AbstractMiniStackGatewayIT {

    private static final String BUCKET = "transfer-mover-bucket";
    private static final int LARGE = 12 * 1024 * 1024;

    private StorageGateway gateway;
    private ObjectMover mover;

    @BeforeEach
    void setUp() {
        freshBucket(BUCKET);
        gateway = gateway();
        TransferProperties properties = new TransferProperties();
        properties.setPartSizeBytes(5L * 1024 * 1024);
        // Lowered so a 12 MiB object takes the multipart-copy path without a 5 GiB fixture.
        properties.setServerSideCopyLimitBytes(8L * 1024 * 1024);
        mover = new ObjectMover(properties);
    }

    private void seed(String key, byte[] body) {
        gateway.putObject(
                BUCKET, key, new ByteArrayInputStream(body), ObjectAttributes.ofContentType("text/plain"), body.length);
    }

    private static byte[] random(int length, int seed) {
        byte[] body = new byte[length];
        new Random(seed).nextBytes(body);
        return body;
    }

    private byte[] read(String key) {
        try (StoredObjectContent content = gateway.getObject(BUCKET, key)) {
            return content.content().readAllBytes();
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    /** Nothing here exercises resumption (that is {@code ObjectMoverTest}'s job) — every call
     *  starts fresh and ignores its own checkpoint callbacks. */
    private static final ObjectMover.MultipartCheckpoint NO_CHECKPOINT = new ObjectMover.MultipartCheckpoint() {
        @Override
        public void uploadStarted(
                String uploadId,
                long partSize,
                String expectedETag,
                ObjectAttributes attributes,
                List<String> abandonedUploadIds) {}

        @Override
        public void resumed(List<MultipartPart> confirmedParts) {}

        @Override
        public void partCompleted(MultipartPart part) {}

        @Override
        public void blockingCallFinished() {}

        @Override
        public void abandonedWithoutReplacement(String uploadId) {}

        @Override
        public boolean abandonOn(RuntimeException failure) {
            return true;
        }
    };

    private boolean copy(boolean serverSideEligible, String from, String to, long size) {
        return mover.copy(
                gateway,
                gateway,
                serverSideEligible,
                new ObjectCopy(BUCKET, from, size, BUCKET, to),
                null,
                NO_CHECKPOINT,
                null);
    }

    @Test
    void aSmallObjectCopiesServerSideInOneCall() {
        byte[] body = "small".getBytes(StandardCharsets.UTF_8);
        seed("a/small.txt", body);

        assertThat(copy(true, "a/small.txt", "b/small.txt", body.length)).isTrue();
        assertThat(read("b/small.txt")).isEqualTo(body);
    }

    @Test
    void anObjectPastTheCopyLimitIsCopiedServerSideInPartsAndArrivesIntact() {
        byte[] body = random(LARGE, 7);
        seed("a/ss.bin", body);

        assertThat(copy(true, "a/ss.bin", "b/ss.bin", body.length)).isTrue();
        assertThat(read("b/ss.bin")).isEqualTo(body);
    }

    @Test
    void anObjectLargerThanOnePartStreamsPartByPartAndArrivesIntact() {
        byte[] body = random(LARGE, 42);
        seed("a/large.bin", body);

        assertThat(copy(false, "a/large.bin", "b/large.bin", body.length)).isFalse();
        assertThat(read("b/large.bin")).isEqualTo(body);
    }

    @Test
    void aStreamedObjectKeepsItsContentType() {
        byte[] body = random(LARGE, 3);
        seed("a/typed.bin", body);

        copy(false, "a/typed.bin", "b/typed.bin", body.length);

        ObjectMeta meta = gateway.getObjectMetadata(BUCKET, "b/typed.bin");
        assertThat(meta.contentType()).isEqualTo("text/plain");
    }
}
