package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.streamvessel.be.service.comparison.ComparedObject;
import com.streamvessel.be.service.comparison.ComparisonSettings;
import com.streamvessel.be.service.comparison.ObjectComparison;
import com.streamvessel.be.service.comparison.ObjectComparisonService;
import com.streamvessel.be.service.comparison.TextDiffRunner;
import com.streamvessel.be.service.storage.ObjectAttributes;
import com.streamvessel.be.service.storage.ObjectVersion;
import com.streamvessel.be.service.storage.StorageException;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInfo;

/**
 * Comparing files and versions against a real versioned bucket: the current file's GET pinned to
 * its HEAD's ETag, a version read by its id, and equal bytes under different keys.
 */
class ObjectComparisonIT extends AbstractMiniStackGatewayIT {

    private static final String KEY = "app.yaml";
    private static final int LIMIT = 64 * 1024;

    private final TextDiffRunner runner = new TextDiffRunner();
    private final ObjectComparisonService service = new ObjectComparisonService(runner);

    private String bucket;

    @BeforeEach
    void seed(TestInfo test) {
        bucket = "compare-it-" + Integer.toHexString(test.getDisplayName().hashCode());
        freshBucket(bucket);
        gateway().setBucketVersioning(bucket, true);
        save(KEY, "name: web\nport: 80\nreplicas: 2\n");
        save(KEY, "name: web\nport: 8080\nreplicas: 2\n");
        save(KEY, "name: web\nport: 8080\nreplicas: 3\n");
    }

    @AfterEach
    void stop() {
        runner.stop();
    }

    private void save(String key, String text) {
        byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
        gateway()
                .putObject(
                        bucket,
                        key,
                        new ByteArrayInputStream(bytes),
                        new ObjectAttributes("text/yaml", null, null, null, null, Map.of()),
                        bytes.length);
    }

    /** Newest first. */
    private List<String> versionIds() {
        return gateway().listKeyVersionsPage(bucket, KEY, 1000, null, null).versions().stream()
                .map(ObjectVersion::versionId)
                .toList();
    }

    private ComparedObject read(String key, String versionId) {
        return service.read(gateway(), bucket, key, versionId, LIMIT);
    }

    private ObjectComparison compare(ComparedObject from, ComparedObject to) {
        return service.compare(from, to, new ComparisonSettings("from", "to", false, 3, LIMIT, false));
    }

    @Test
    void anOldVersionComparesAgainstTheCurrentFile() {
        String oldest = versionIds().getLast();

        ObjectComparison comparison = compare(read(KEY, oldest), read(KEY, null));

        assertThat(comparison.whyNotComparable()).isNull();
        assertThat(comparison.identical()).isFalse();
        assertThat(comparison.diff().linesAdded()).isEqualTo(2);
        assertThat(comparison.diff().diff()).contains("-port: 80", "+port: 8080", "-replicas: 2", "+replicas: 3");
    }

    @Test
    void twoVersionsCompareByTheirIds() {
        List<String> ids = versionIds();

        ObjectComparison comparison = compare(read(KEY, ids.get(2)), read(KEY, ids.get(1)));

        assertThat(comparison.diff().hunks()).isEqualTo(1);
        assertThat(comparison.diff().diff())
                .contains("-port: 80", "+port: 8080")
                .doesNotContain("replicas: 3");
    }

    @Test
    void theSameBytesUnderAnotherKeyAreIdentical() {
        save("copy.yaml", "name: web\nport: 8080\nreplicas: 3\n");

        ObjectComparison comparison = compare(read(KEY, null), read("copy.yaml", null));

        assertThat(comparison.identical()).isTrue();
        assertThat(comparison.diff().diff()).isEmpty();
    }

    @Test
    void aMissingFileIsTheProvidersNotFound() {
        assertThatThrownBy(() -> read("gone.yaml", null))
                .isInstanceOfSatisfying(
                        StorageException.class,
                        missing -> assertThat(missing.getStatusCode()).isEqualTo(404));
    }
}
