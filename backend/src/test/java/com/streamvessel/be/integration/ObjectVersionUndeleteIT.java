package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;

import com.streamvessel.be.activity.ConnectionActivityRecorder;
import com.streamvessel.be.activity.ConnectionActor;
import com.streamvessel.be.controller.dto.UndeleteRequest;
import com.streamvessel.be.controller.dto.UndeleteResultDto;
import com.streamvessel.be.service.storage.DeleteMarkerNotLatestException;
import com.streamvessel.be.service.storage.FileOperation;
import com.streamvessel.be.service.storage.FileOperationDeniedException;
import com.streamvessel.be.service.storage.ObjectAttributes;
import com.streamvessel.be.service.storage.ObjectVersion;
import com.streamvessel.be.service.versioning.ObjectVersionService;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.EnumSet;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInfo;

/** Undelete and purge against a real versioned bucket: stacked and null markers, suspended buckets, paging. */
class ObjectVersionUndeleteIT extends AbstractMiniStackGatewayIT {
    private static final ConnectionActor ACTOR =
            ConnectionActor.owner(UUID.fromString("00000000-0000-0000-0000-000000000001"), 1L);
    private final ConnectionActivityRecorder activity = mock(ConnectionActivityRecorder.class);

    private final ObjectVersionService service = new ObjectVersionService(null, activity);

    private String bucket;

    @BeforeEach
    void seed(TestInfo test) {
        bucket = "undelete-it-" + Integer.toHexString(test.getDisplayName().hashCode());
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

    private List<ObjectVersion> history(String key) {
        return gateway().listKeyVersionsPage(bucket, key, 1000, null, null).versions();
    }

    private boolean exists(String key) {
        return Boolean.TRUE.equals(gateway().doesObjectExist(bucket, key));
    }

    private UndeleteResultDto undelete(String... keys) {
        return service.undelete(gateway(), ACTOR, bucket, new UndeleteRequest(List.of(keys), null, null));
    }

    @Test
    void aFileDeletedTwiceComesBackOnlyWhenBothMarkersGo() {
        gateway().setBucketVersioning(bucket, true);
        save("notes.txt", "one");
        gateway().deleteObject(bucket, "notes.txt");
        gateway().deleteObject(bucket, "notes.txt");
        assertThat(history("notes.txt")).filteredOn(ObjectVersion::deleteMarker).hasSize(2);

        UndeleteResultDto result = undelete("notes.txt");

        assertThat(result.restored()).containsExactly("notes.txt");
        assertThat(exists("notes.txt")).isTrue();
        assertThat(history("notes.txt")).noneMatch(ObjectVersion::deleteMarker);
    }

    @Test
    void aFileWrittenAgainIsLeftAsItIs() {
        gateway().setBucketVersioning(bucket, true);
        save("notes.txt", "one");
        gateway().deleteObject(bucket, "notes.txt");
        save("notes.txt", "two");

        assertThat(undelete("notes.txt").notDeleted()).containsExactly("notes.txt");
        assertThat(history("notes.txt")).hasSize(3);
    }

    @Test
    void removeDeleteMarkerRefusesAMarkerThatIsNotLatest() {
        gateway().setBucketVersioning(bucket, true);
        save("notes.txt", "one");
        gateway().deleteObject(bucket, "notes.txt");
        String marker = history("notes.txt").getFirst().versionId();
        save("notes.txt", "two");

        assertThatThrownBy(() -> gateway().removeDeleteMarker(bucket, "notes.txt", marker))
                .isInstanceOf(DeleteMarkerNotLatestException.class);
    }

    /** A delete while suspended writes the "null" marker, over the "null" version written before versioning. */
    @Test
    void aSuspendedBucketsNullMarkerOverAnOlderVersionIsUndeleted() {
        save("notes.txt", "before versioning");
        gateway().setBucketVersioning(bucket, true);
        save("notes.txt", "versioned");
        gateway().setBucketVersioning(bucket, false);
        gateway().deleteObject(bucket, "notes.txt");
        ObjectVersion top = history("notes.txt").getFirst();
        assertThat(top.deleteMarker()).isTrue();
        assertThat(top.versionId()).isEqualTo("null");

        assertThat(undelete("notes.txt").restored()).containsExactly("notes.txt");
        assertThat(exists("notes.txt")).isTrue();
    }

    @Test
    void undeleteByPrefixFollowsTheCursorAcrossPages() {
        gateway().setBucketVersioning(bucket, true);
        List<String> keys = new ArrayList<>();
        // Two entries a key, so the prefix's history spans more than one undelete page.
        for (int i = 0; i < 120; i++) {
            String key = "docs/f%03d.txt".formatted(i);
            keys.add(key);
            save(key, "x");
            gateway().deleteObject(bucket, key);
        }
        save("docs/kept.txt", "here");

        List<String> restored = new ArrayList<>();
        String cursor = null;
        int calls = 0;
        do {
            UndeleteResultDto page =
                    service.undelete(gateway(), ACTOR, bucket, new UndeleteRequest(null, "docs/", cursor));
            restored.addAll(page.restored());
            cursor = page.nextKeyMarker();
            calls++;
        } while (cursor != null && calls < 10);

        assertThat(calls).isGreaterThan(1);
        assertThat(restored).containsExactlyInAnyOrderElementsOf(keys);
        assertThat(keys).allMatch(this::exists);
    }

    @Test
    void purgingAnOlderVersionRemovesItAndLeavesTheFile() {
        gateway().setBucketVersioning(bucket, true);
        save("notes.txt", "one");
        save("notes.txt", "two");
        String older = history("notes.txt").getLast().versionId();

        service.purge(gateway(), ACTOR, bucket, "notes.txt", older);

        assertThat(history("notes.txt")).hasSize(1);
        assertThat(exists("notes.txt")).isTrue();
    }

    @Test
    void thePurgeGuardRefusesTheNewestEntryToAPurgeOnlyHolder() {
        gateway().setBucketVersioning(bucket, true);
        save("notes.txt", "one");
        save("notes.txt", "two");
        String latest = history("notes.txt").getFirst().versionId();
        var purgeOnly = EnumSet.of(FileOperation.HISTORY, FileOperation.PURGE);

        assertThatThrownBy(() -> gateway().deleteObjectVersion(bucket, "notes.txt", latest, purgeOnly))
                .isInstanceOf(FileOperationDeniedException.class);

        gateway().deleteObject(bucket, "notes.txt");
        String marker = history("notes.txt").getFirst().versionId();
        assertThatThrownBy(() -> gateway().deleteObjectVersion(bucket, "notes.txt", marker, purgeOnly))
                .isInstanceOf(FileOperationDeniedException.class);
        assertThat(history("notes.txt")).hasSize(3);
    }

    /** Purging the latest marker is how the owner's purge brings a file back too, all of history kept. */
    @Test
    void anOwnerPurgingTheLatestMarkerBringsTheFileBack() {
        gateway().setBucketVersioning(bucket, true);
        save("notes.txt", "one");
        gateway().deleteObject(bucket, "notes.txt");

        service.purge(
                gateway(),
                ACTOR,
                bucket,
                "notes.txt",
                history("notes.txt").getFirst().versionId());

        assertThat(exists("notes.txt")).isTrue();
    }
}
