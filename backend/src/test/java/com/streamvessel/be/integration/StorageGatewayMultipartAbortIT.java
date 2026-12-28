package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.streamvessel.be.service.storage.ObjectAttributes;
import com.streamvessel.be.service.storage.StorageGateway;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.util.Arrays;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * The one gateway behaviour the independent review had to prove by hand: {@code putMultipart}
 * (design §4.2, {@code V2StorageGateway#putMultipart}) aborts the upload on any mid-stream
 * failure, so no parts are left orphaned and billed. The injected stream serves a full first part
 * before failing — a stream that fails immediately would make "no orphaned parts" trivially true
 * whether or not abort actually ran, since nothing would ever have been uploaded to abort.
 */
class StorageGatewayMultipartAbortIT extends AbstractMiniStackGatewayIT {

    private static final String BUCKET = "multipart-abort-it";

    /** Matches {@code V2StorageGateway.PART_SIZE_BYTES}, which is private to that class. */
    private static final long PART_SIZE_BYTES = 16L * 1024 * 1024;

    @BeforeEach
    void seed() {
        freshBucket(BUCKET);
    }

    @Test
    void putObjectAbortsTheUploadAndLeavesNoOrphanedPartsWhenTheSecondPartFails() {
        StorageGateway gw = gateway();
        String key = "aborted/object.bin";

        assertThatThrownBy(() -> gw.putObject(
                        BUCKET,
                        key,
                        new FailAfterBytesInputStream(PART_SIZE_BYTES),
                        ObjectAttributes.ofContentType("application/octet-stream"),
                        PART_SIZE_BYTES + 1))
                .as("the second part's read failure surfaces unrewritten, per putObject's own boundary comment")
                .isInstanceOf(UncheckedIOException.class);

        assertThat(adminS3().listMultipartUploads(b -> b.bucket(BUCKET)).uploads())
                .as("abortMultipartUpload ran — nothing left to be billed for")
                .isEmpty();
        assertThat(gw.doesObjectExist(BUCKET, key))
                .as("completeMultipartUpload never ran")
                .isFalse();
    }

    /**
     * Serves real bytes up to {@code failAfter}, then fails every subsequent read — so a genuine
     * full first part reaches S3 (a real {@code uploadPart} call, not a fake) before the second
     * part's read triggers the abort.
     */
    private static final class FailAfterBytesInputStream extends InputStream {
        private final long failAfter;
        private long served;

        FailAfterBytesInputStream(long failAfter) {
            this.failAfter = failAfter;
        }

        @Override
        public int read() {
            throw new UnsupportedOperationException("gateway reads via the bulk overload only");
        }

        @Override
        public int read(byte[] b, int off, int len) throws IOException {
            if (served >= failAfter) {
                throw new IOException("simulated failure after the first part");
            }
            int toServe = (int) Math.min(len, failAfter - served);
            Arrays.fill(b, off, off + toServe, (byte) 'x');
            served += toServe;
            return toServe;
        }
    }
}
