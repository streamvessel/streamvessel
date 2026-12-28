package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.service.storage.ObjectMeta;
import java.nio.charset.StandardCharsets;
import java.util.Date;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.services.s3.model.StorageClass;

/**
 * The header names in {@code rawMetadata} are a string contract between the gateway and everything
 * that reads the map back out, pinned here against a real HEAD response.
 *
 * <p>Size and content type are also covered end to end by {@code McpObjectMetadataE2ETest}, so a
 * rename of those two does not ship green — this is the same contract one tier lower, where it
 * lives. {@code Last-Modified} is the one with no other observer at all.
 */
class StorageGatewayObjectMetadataIT extends AbstractMiniStackGatewayIT {

    private static final String BUCKET = "object-metadata-it";
    private static final String KEY = "docs/report.pdf";
    private static final byte[] CONTENT = "a known, countable payload".getBytes(StandardCharsets.UTF_8);

    @BeforeEach
    void seed() {
        freshBucket(BUCKET);
        adminS3()
                .putObject(
                        b -> b.bucket(BUCKET).key(KEY).contentType("application/pdf"), RequestBody.fromBytes(CONTENT));
    }

    @Test
    void sizeAndContentTypeSurviveTheHeaderMapsStringKeys() {
        ObjectMeta meta = gateway().getObjectMetadata(BUCKET, KEY);

        assertThat(meta.contentLength()).isEqualTo(CONTENT.length);
        assertThat(meta.contentType()).isEqualTo("application/pdf");
    }

    /** McpObjectTools reads this one by key and pattern-matches the type — both have to hold. */
    @Test
    void lastModifiedIsPresentUnderItsOwnKeyAsADate() {
        Object lastModified =
                gateway().getObjectMetadata(BUCKET, KEY).rawMetadata().get("Last-Modified");

        assertThat(lastModified).isInstanceOf(Date.class);
    }

    /**
     * The class an object was stored under has to reach {@code ObjectMeta}: it is the only channel
     * between the HEAD and the self-copy a metadata edit runs.
     *
     * <p>That the copy carries it is pinned in {@code V2StorageGatewayMetadataTest} instead.
     * MiniStack keeps the class on a self-copy that omits it, so an edit asserted here would pass
     * with or without the fix.
     */
    @Test
    void theStorageClassAnObjectWasStoredUnderIsReported() {
        String key = "archive/cold.bin";
        adminS3()
                .putObject(
                        b -> b.bucket(BUCKET).key(key).storageClass(StorageClass.STANDARD_IA),
                        RequestBody.fromBytes(CONTENT));

        assertThat(gateway().getObjectMetadata(BUCKET, key).storageClass()).isEqualTo("STANDARD_IA");
    }
}
