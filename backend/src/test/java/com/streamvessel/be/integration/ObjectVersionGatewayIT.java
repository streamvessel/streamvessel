package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;

import com.streamvessel.be.activity.ConnectionActivityRecorder;
import com.streamvessel.be.activity.ConnectionActor;
import com.streamvessel.be.controller.dto.RestoredVersionDto;
import com.streamvessel.be.controller.dto.VersionRestoreRequest;
import com.streamvessel.be.service.WriteConflictException;
import com.streamvessel.be.service.storage.ObjectAttributes;
import com.streamvessel.be.service.storage.ObjectVersion;
import com.streamvessel.be.service.storage.ObjectVersionPage;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.service.storage.StoredObjectContent;
import com.streamvessel.be.service.versioning.ObjectVersionService;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInfo;

/** A file's history read, paged and restored against a real versioned bucket. */
class ObjectVersionGatewayIT extends AbstractMiniStackGatewayIT {
    private static final ConnectionActor ACTOR =
            ConnectionActor.owner(UUID.fromString("00000000-0000-0000-0000-000000000001"), 1L);
    private final ConnectionActivityRecorder activity = mock(ConnectionActivityRecorder.class);

    /** Restore takes no link, so the service needs nothing that signs one. */
    private final ObjectVersionService service = new ObjectVersionService(null, activity);

    /** A bucket per test: versioning, once on, cannot be taken off a bucket. */
    private String bucket;

    @BeforeEach
    void seed(TestInfo test) {
        bucket = "versions-it-" + Integer.toHexString(test.getDisplayName().hashCode());
        freshBucket(bucket);
    }

    private void versioned() {
        gateway().setBucketVersioning(bucket, true);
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

    private String read(StoredObjectContent content) throws Exception {
        try (content) {
            return new String(content.content().readAllBytes(), StandardCharsets.UTF_8);
        }
    }

    private List<ObjectVersion> history(String key) {
        return gateway().listKeyVersionsPage(bucket, key, 1000, null, null).versions();
    }

    @Test
    void threeSavesMakeThreeVersionsNewestFirstEachReadable() throws Exception {
        versioned();
        save("notes.txt", "one");
        save("notes.txt", "two");
        save("notes.txt", "three");

        List<ObjectVersion> versions = history("notes.txt");

        assertThat(versions).hasSize(3);
        assertThat(versions.getFirst().latest()).isTrue();
        assertThat(read(gateway()
                        .getObjectVersion(bucket, "notes.txt", versions.get(0).versionId())))
                .isEqualTo("three");
        assertThat(read(gateway()
                        .getObjectVersion(bucket, "notes.txt", versions.get(2).versionId())))
                .isEqualTo("one");
        assertThat(gateway()
                        .getObjectVersionMetadata(
                                bucket, "notes.txt", versions.get(1).versionId())
                        .versionId())
                .isEqualTo(versions.get(1).versionId());
    }

    /** {@code Prefix=a.txt} also matches {@code a.txt.bak}; one key's history pages to its end and stops there. */
    @Test
    void oneKeysHistoryPagesAndStopsAtALongerKey() {
        versioned();
        save("a.txt", "1");
        save("a.txt", "2");
        save("a.txt", "3");
        save("a.txt.bak", "backup");

        List<ObjectVersion> seen = new ArrayList<>();
        String keyMarker = null;
        String versionIdMarker = null;
        int pages = 0;
        do {
            ObjectVersionPage page = gateway().listKeyVersionsPage(bucket, "a.txt", 2, keyMarker, versionIdMarker);
            seen.addAll(page.versions());
            keyMarker = page.nextKeyMarker();
            versionIdMarker = page.nextVersionIdMarker();
            pages++;
        } while (keyMarker != null && pages < 10);

        assertThat(seen).extracting(ObjectVersion::key).containsOnly("a.txt");
        assertThat(seen).hasSize(3);
        assertThat(pages).isEqualTo(2);
    }

    /** A file written before versioning was on keeps the version id "null", which reads like any other. */
    @Test
    void theVersionFromBeforeVersioningIsTheNullVersion() throws Exception {
        save("old.txt", "before");
        versioned();
        save("old.txt", "after");

        List<ObjectVersion> versions = history("old.txt");

        assertThat(versions).extracting(ObjectVersion::versionId).last().isEqualTo("null");
        assertThat(read(gateway().getObjectVersion(bucket, "old.txt", "null"))).isEqualTo("before");
    }

    /** A delete adds a marker above the versions; in the same second it still sits above the version it hides. */
    @Test
    void aDeleteAndAReuploadInOneSecondKeepTheirOrder() {
        versioned();
        save("doc.txt", "first");
        gateway().deleteObject(bucket, "doc.txt");
        save("doc.txt", "second");

        List<ObjectVersion> versions = history("doc.txt");

        assertThat(versions).extracting(ObjectVersion::deleteMarker).containsExactly(false, true, false);
        assertThat(versions.getFirst().latest()).isTrue();
    }

    @Test
    void restoringTheFirstOfThreeMakesAFourthWithItsContent() throws Exception {
        versioned();
        save("notes.txt", "one");
        save("notes.txt", "two");
        save("notes.txt", "three");
        List<ObjectVersion> before = history("notes.txt");
        ObjectVersion current = before.getFirst();
        ObjectVersion first = before.getLast();

        RestoredVersionDto restored = service.restore(
                gateway(),
                ACTOR,
                bucket,
                new VersionRestoreRequest("notes.txt", first.versionId(), current.versionId(), current.eTag()));

        List<ObjectVersion> after = history("notes.txt");
        assertThat(after).hasSize(4);
        assertThat(after.getFirst().versionId()).isEqualTo(restored.versionId());
        assertThat(restored.replacedVersionId()).isEqualTo(current.versionId());
        assertThat(read(gateway().getObject(bucket, "notes.txt"))).isEqualTo("one");
        assertThat(gateway().getObjectMetadata(bucket, "notes.txt").contentType())
                .startsWith("text/plain");
    }

    /** A save after the dialog opened makes the pinned version stale, and nothing is written. */
    @Test
    void aRestorePinnedToAVersionThatIsNoLongerCurrentIsRefused() {
        versioned();
        save("notes.txt", "one");
        save("notes.txt", "two");
        List<ObjectVersion> seen = history("notes.txt");
        save("notes.txt", "someone else's");

        assertThatThrownBy(() -> service.restore(
                        gateway(),
                        ACTOR,
                        bucket,
                        new VersionRestoreRequest(
                                "notes.txt",
                                seen.getLast().versionId(),
                                seen.getFirst().versionId(),
                                null)))
                .isInstanceOf(WriteConflictException.class);
        assertThat(history("notes.txt")).hasSize(3);
    }

    /** MiniStack 1.6.2 holds a copy to its destination If-Match, as AWS does. */
    @Test
    void aCopyPinnedToAStaleDestinationIsRefusedByTheProvider() {
        versioned();
        save("notes.txt", "one");
        save("notes.txt", "two");
        String first = history("notes.txt").getLast().versionId();
        StorageGateway gw = gateway();

        assertThatThrownBy(() -> gw.copyObject(
                        bucket, "notes.txt", first, bucket, "notes.txt", null, null, "\"not-the-current-etag\""))
                .isInstanceOfSatisfying(
                        StorageException.class,
                        e -> assertThat(e.isWriteConflict()).isTrue());
        assertThat(history("notes.txt")).hasSize(2);
    }
}
