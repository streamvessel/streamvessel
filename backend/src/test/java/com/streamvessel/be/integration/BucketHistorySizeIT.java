package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.controller.dto.BucketHistorySizeChunkDto;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.storage.ObjectAttributes;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInfo;

/** A bucket's history size, walked chunk by chunk over a real versioned bucket. */
class BucketHistorySizeIT extends AbstractMiniStackGatewayIT {

    private final S3Service s3Service = new S3Service();

    private String bucket;

    @BeforeEach
    void seed(TestInfo test) {
        bucket = "history-size-it-" + Integer.toHexString(test.getDisplayName().hashCode());
        freshBucket(bucket);
    }

    private void save(String key, String text) {
        byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
        gateway()
                .putObject(
                        bucket,
                        key,
                        new ByteArrayInputStream(bytes),
                        new ObjectAttributes("text/plain", null, null, null, null, Map.of()),
                        bytes.length);
    }

    private record Totals(long bytes, int versions, int markers, int entries, int chunks) {}

    /** The client's loop: call again with both markers until none comes back. */
    private Totals walk(String prefix, int pageSize, int chunkEntries) {
        long bytes = 0;
        int versions = 0;
        int markers = 0;
        int entries = 0;
        int chunks = 0;
        String keyMarker = null;
        String versionIdMarker = null;
        do {
            BucketHistorySizeChunkDto chunk = s3Service.measureBucketHistoryChunk(
                    gateway(), bucket, prefix, keyMarker, versionIdMarker, pageSize, chunkEntries);
            bytes += chunk.noncurrentBytes();
            versions += chunk.noncurrentVersions();
            markers += chunk.deleteMarkers();
            entries += chunk.entries();
            keyMarker = chunk.nextKeyMarker();
            versionIdMarker = chunk.nextVersionIdMarker();
            chunks++;
        } while ((keyMarker != null || versionIdMarker != null) && chunks < 50);
        return new Totals(bytes, versions, markers, entries, chunks);
    }

    /**
     * Twelve entries over several chunks of three, a key's versions split across chunk boundaries:
     * a.txt three saves (two old, 2 + 2 bytes), b.txt two saves then deleted twice (two old, 3 + 3
     * bytes, two markers), c.txt one save then deleted (one old, 1 byte, one marker), d.txt one save.
     */
    @Test
    void versionsAndMarkersAcrossSeveralChunksAddUpToTheWholeHistory() {
        gateway().setBucketVersioning(bucket, true);
        save("a.txt", "a1");
        save("a.txt", "a2");
        save("a.txt", "a3");
        save("b.txt", "bb1");
        save("b.txt", "bb2");
        gateway().deleteObject(bucket, "b.txt");
        gateway().deleteObject(bucket, "b.txt");
        save("c.txt", "c");
        gateway().deleteObject(bucket, "c.txt");
        save("d.txt", "dddd");

        Totals totals = walk("", 2, 3);

        assertThat(totals.entries()).isEqualTo(12);
        assertThat(totals.versions()).isEqualTo(5);
        assertThat(totals.bytes()).isEqualTo(2 + 2 + 3 + 3 + 1);
        assertThat(totals.markers()).isEqualTo(3);
        assertThat(totals.chunks()).isGreaterThanOrEqualTo(4);
    }

    @Test
    void oneChunkAtTheRoutesOwnSizeCountsTheSame() {
        gateway().setBucketVersioning(bucket, true);
        save("a.txt", "a1");
        save("a.txt", "a2");
        gateway().deleteObject(bucket, "a.txt");

        BucketHistorySizeChunkDto chunk = s3Service.measureBucketHistoryChunk(gateway(), bucket, "", null, null);

        assertThat(chunk.noncurrentVersions()).isEqualTo(2);
        assertThat(chunk.noncurrentBytes()).isEqualTo(4);
        assertThat(chunk.deleteMarkers()).isEqualTo(1);
        assertThat(chunk.nextKeyMarker()).isNull();
    }

    /** A prefix keeps the walk inside it, as a scoped connection needs. */
    @Test
    void aPrefixWalksOnlyItsOwnHistory() {
        gateway().setBucketVersioning(bucket, true);
        save("in/a.txt", "1");
        save("in/a.txt", "22");
        save("out/a.txt", "1");
        save("out/a.txt", "333");

        Totals totals = walk("in/", 1, 1);

        assertThat(totals.versions()).isEqualTo(1);
        assertThat(totals.bytes()).isEqualTo(1);
    }

    /** A bucket that never kept versions has no history: every file is its own current version. */
    @Test
    void aBucketNeverVersionedHasNoHistory() {
        save("a.txt", "1");
        save("a.txt", "22");

        Totals totals = walk("", 1000, 1000);

        assertThat(totals.versions()).isZero();
        assertThat(totals.markers()).isZero();
    }
}
