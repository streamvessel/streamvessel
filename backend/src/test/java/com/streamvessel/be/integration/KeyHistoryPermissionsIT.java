package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.activity.ConnectionActivityRecorder;
import com.streamvessel.be.activity.ConnectionActor;
import com.streamvessel.be.controller.dto.UndeleteRequest;
import com.streamvessel.be.mcp.token.FilePermission;
import com.streamvessel.be.mcp.token.FilePermissions;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.storage.FileOperation;
import com.streamvessel.be.service.storage.FileOperationDeniedException;
import com.streamvessel.be.service.storage.ObjectAttributes;
import com.streamvessel.be.service.storage.ObjectVersion;
import com.streamvessel.be.service.storage.ScopedStorageGateway;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.service.versioning.ObjectVersionService;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInfo;

/**
 * An AI app key's history permissions against a real versioned bucket, through the decorator an
 * MCP call drives: a Purge history key that may not open still purges an old version, is refused
 * the newest entry, and a See history key without Replace and delete cannot undelete.
 */
class KeyHistoryPermissionsIT extends AbstractMiniStackGatewayIT {

    private static final ConnectionActor ACTOR =
            ConnectionActor.owner(UUID.fromString("00000000-0000-0000-0000-000000000002"), 1L);
    private static final String KEY = "notes.txt";

    private final ConnectionActivityRecorder activity = mock(ConnectionActivityRecorder.class);
    private final ObjectVersionService service = new ObjectVersionService(null, activity);

    private String bucket;

    @BeforeEach
    void seed(TestInfo test) {
        bucket = "key-history-it-" + Integer.toHexString(test.getDisplayName().hashCode());
        freshBucket(bucket);
        gateway().setBucketVersioning(bucket, true);
        save("one");
        save("two");
    }

    private void save(String text) {
        byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
        gateway()
                .putObject(
                        bucket,
                        KEY,
                        new ByteArrayInputStream(bytes),
                        new ObjectAttributes("text/plain", null, null, null, null, Map.of()),
                        bytes.length);
    }

    private List<ObjectVersion> history() {
        return gateway().listKeyVersionsPage(bucket, KEY, 1000, null, null).versions();
    }

    private StorageGateway ownersKey(FilePermission... permissions) {
        return new ScopedStorageGateway(
                gateway(),
                Grant.UNRESTRICTED,
                FilePermissions.of(permissions).operations(),
                ScopedStorageGateway.Caller.OWNER);
    }

    @Test
    void aPurgeHistoryKeyThatMayNotOpenPurgesAnOldVersion() {
        when(activity.startPurge(any(), anyString(), anyString(), anyString(), any()))
                .thenReturn(1L);
        String older = history().getLast().versionId();

        service.purge(ownersKey(FilePermission.HISTORY, FilePermission.PURGE_HISTORY), ACTOR, bucket, KEY, older);

        assertThat(history()).extracting(ObjectVersion::versionId).doesNotContain(older);
        verify(activity).startPurge(eq(ACTOR), eq(bucket), eq(KEY), eq(older), isNull());
        verify(activity).finishPurge(1L, true);
    }

    @Test
    void aPurgeOnlyKeyCannotPurgeTheNewestEntry() {
        when(activity.startPurge(any(), anyString(), anyString(), anyString(), any()))
                .thenReturn(2L);
        String latest = history().getFirst().versionId();

        assertThatThrownBy(() -> service.purge(
                        ownersKey(FilePermission.HISTORY, FilePermission.PURGE_HISTORY), ACTOR, bucket, KEY, latest))
                .isInstanceOfSatisfying(
                        FileOperationDeniedException.class,
                        denied -> assertThat(denied.operation()).isEqualTo(FileOperation.DELETE));
        assertThat(history()).hasSize(2);
        verify(activity).finishPurge(2L, false);
    }

    @Test
    void aSeeHistoryKeyWithoutReplaceAndDeleteCannotUndelete() {
        gateway().deleteObject(bucket, KEY);
        StorageGateway key =
                ownersKey(FilePermission.LIST, FilePermission.OPEN, FilePermission.WRITE, FilePermission.HISTORY);

        assertThatThrownBy(() -> service.undelete(key, ACTOR, bucket, new UndeleteRequest(List.of(KEY), null, null)))
                .isInstanceOfSatisfying(
                        FileOperationDeniedException.class,
                        denied -> assertThat(denied.operation()).isEqualTo(FileOperation.REPLACE));
        assertThat(history().getFirst().deleteMarker()).isTrue();
    }
}
