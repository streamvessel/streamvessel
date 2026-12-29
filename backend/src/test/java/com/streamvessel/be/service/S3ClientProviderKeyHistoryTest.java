package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anySet;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.streamvessel.be.mcp.token.FilePermission;
import com.streamvessel.be.mcp.token.FilePermissions;
import com.streamvessel.be.mcp.token.McpScope;
import com.streamvessel.be.repository.entity.ConnectionShareEntity;
import com.streamvessel.be.repository.entity.HistoryAccess;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.security.outbound.StorageEndpointPolicy;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.share.ShareScope;
import com.streamvessel.be.service.storage.FileOperation;
import com.streamvessel.be.service.storage.FileOperationDeniedException;
import com.streamvessel.be.service.storage.NewestEntryGuard;
import com.streamvessel.be.service.storage.ObjectVersion;
import com.streamvessel.be.service.storage.ScopeDeniedException;
import com.streamvessel.be.service.storage.ScopedStorageGateway;
import com.streamvessel.be.service.storage.StorageGateway;
import java.time.Instant;
import java.util.EnumSet;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.Test;

/**
 * What an AI app key may do with history: only what See history and Purge history give, and on a
 * share only what the share's History allows too. Each gateway is built the way an MCP call builds
 * it, through {@link S3ClientProvider} with the key's operations; signing and the purge's
 * permission check touch no storage.
 */
class S3ClientProviderKeyHistoryTest {

    private static final String BUCKET = "mybucket";
    private static final String KEY = "team/notes.txt";

    private final ConnectionSecrets connectionSecrets = mock(ConnectionSecrets.class);
    private final S3ClientProvider provider = new S3ClientProvider(connectionSecrets, new StorageEndpointPolicy(true));

    private S3ConnectionEntity connection() {
        when(connectionSecrets.secretKeyOf(any())).thenReturn("secret");
        S3ConnectionEntity connection = new S3ConnectionEntity();
        connection.setAccessKey("k");
        connection.setServiceEndpoint("https://s3.example.com");
        return connection;
    }

    private StorageGateway ownersKey(FilePermission... permissions) {
        return provider.getStorageGateway(
                ConnectionAccess.asOwner(connection()),
                Grant.UNRESTRICTED,
                FilePermissions.of(permissions).operations(),
                BUCKET);
    }

    private StorageGateway recipientsKey(HistoryAccess history, FilePermission... permissions) {
        ConnectionShareEntity share = new ConnectionShareEntity();
        share.setPermission(SharePermission.FULL);
        Grant grant = new Grant(List.of(new ShareScope(BUCKET, "", SharePermission.FULL, history)));
        return provider.getStorageGateway(
                ConnectionAccess.asRecipient(connection(), grant, List.of(share)),
                Grant.UNRESTRICTED,
                FilePermissions.of(permissions).operations(),
                BUCKET);
    }

    private static final FilePermission[] REPLACE_AND_DELETE_KEY = {
        FilePermission.LIST, FilePermission.OPEN, FilePermission.WRITE, FilePermission.REPLACE_AND_DELETE
    };

    @Test
    void mcpFullDoesNotPurgeOrSeeHistory() {
        StorageGateway key = provider.getStorageGateway(
                ConnectionAccess.asOwner(connection()),
                Grant.UNRESTRICTED,
                McpScope.FULL.filePermissions().operations(),
                BUCKET);

        assertDenied(() -> key.presignGetVersion(BUCKET, KEY, "v1", 10, null, null), FileOperation.HISTORY);
        assertDenied(() -> key.requireMayPurge(BUCKET, KEY), FileOperation.HISTORY);
        assertThat(key.historyAt(BUCKET, KEY)).isEqualTo(HistoryAccess.NONE);
    }

    @Test
    void anExistingReplaceAndDeleteKeyCannotPurge() {
        StorageGateway key = ownersKey(REPLACE_AND_DELETE_KEY);

        assertThatThrownBy(() -> key.deleteObjectVersion(BUCKET, KEY, "v1", FileOperation.all()))
                .isInstanceOf(FileOperationDeniedException.class);
    }

    @Test
    void anOpenOnlyKeyCannotReadAVersion() {
        StorageGateway key = ownersKey(FilePermission.LIST, FilePermission.OPEN);

        assertDenied(() -> key.presignGetVersion(BUCKET, KEY, "v1", 10, null, null), FileOperation.HISTORY);
    }

    @Test
    void aSeeHistoryKeyReadsAVersionButCannotPurge() {
        StorageGateway key = ownersKey(FilePermission.LIST, FilePermission.OPEN, FilePermission.HISTORY);

        assertThat(key.presignGetVersion(BUCKET, KEY, "v1", 10, null, null)).contains("versionId=v1");
        assertThat(key.historyAt(BUCKET, KEY)).isEqualTo(HistoryAccess.SEE);
        assertDenied(() -> key.requireMayPurge(BUCKET, KEY), FileOperation.PURGE);
    }

    @Test
    void anOwnersPurgeHistoryKeyCanPurge() {
        StorageGateway key = ownersKey(FilePermission.HISTORY, FilePermission.PURGE_HISTORY);

        assertThatCode(() -> key.requireMayPurge(BUCKET, KEY)).doesNotThrowAnyException();
        assertThat(key.historyAt(BUCKET, KEY)).isEqualTo(HistoryAccess.PURGE);
    }

    /** Restore copies over the current file, so it also needs Write and Replace and delete. */
    @Test
    void aCreateOnlyKeyCannotRestore() {
        StorageGateway key =
                ownersKey(FilePermission.LIST, FilePermission.OPEN, FilePermission.WRITE, FilePermission.HISTORY);

        assertThatThrownBy(() -> key.copyObject(BUCKET, KEY, "v1", BUCKET, KEY, null, null, "\"e\""))
                .isInstanceOf(ScopeDeniedException.class);
        assertDenied(() -> key.requireMayRemoveDeleteMarker(BUCKET, KEY, "m1"), FileOperation.REPLACE);
    }

    @Test
    void aSeeHistoryKeyIsRefusedOnAShareWithNoHistory() {
        StorageGateway key =
                recipientsKey(HistoryAccess.NONE, FilePermission.LIST, FilePermission.OPEN, FilePermission.HISTORY);

        assertThatThrownBy(() -> key.presignGetVersion(BUCKET, KEY, "v1", 10, null, null))
                .isInstanceOf(ScopeDeniedException.class);
        assertThat(key.historyAt(BUCKET, KEY)).isEqualTo(HistoryAccess.NONE);
    }

    /** A recipient's key holds the lower of the key and the share. */
    @Test
    void aRecipientsKeyPurgesOnlyWhereBothTheKeyAndTheShareAllowIt() {
        FilePermission[] purging = {FilePermission.HISTORY, FilePermission.PURGE_HISTORY};

        assertThatThrownBy(() -> recipientsKey(HistoryAccess.SEE, purging).requireMayPurge(BUCKET, KEY))
                .isInstanceOf(ScopeDeniedException.class);
        assertThatCode(() -> recipientsKey(HistoryAccess.PURGE, purging).requireMayPurge(BUCKET, KEY))
                .doesNotThrowAnyException();
        assertDenied(
                () -> recipientsKey(HistoryAccess.PURGE, FilePermission.HISTORY).requireMayPurge(BUCKET, KEY),
                FileOperation.PURGE);
    }

    /**
     * Purging the newest entry rolls the file back or brings it back, so a key holding only See
     * history and Purge history may purge older entries alone. The gateway hands the storage only
     * what the key holds, and the newest-entry check below it refuses the rest.
     */
    @Test
    void aPurgeOnlyKeyCannotPurgeTheNewestEntry() {
        ObjectVersion latest = new ObjectVersion(KEY, "v2", true, false, 1L, Instant.now(), "\"e\"", "STANDARD");
        ObjectVersion latestMarker = new ObjectVersion(KEY, "m1", true, true, null, Instant.now(), null, null);
        StorageGateway storage = mock(StorageGateway.class);
        doAnswer(call -> {
                    String versionId = call.getArgument(2);
                    ObjectVersion newest = versionId.startsWith("m") ? latestMarker : latest;
                    NewestEntryGuard.require(newest, versionId, call.getArgument(3));
                    return null;
                })
                .when(storage)
                .deleteObjectVersion(anyString(), anyString(), anyString(), anySet());
        Set<FileOperation> purgeOnly = FilePermissions.of(FilePermission.HISTORY, FilePermission.PURGE_HISTORY)
                .operations();
        StorageGateway key =
                new ScopedStorageGateway(storage, Grant.UNRESTRICTED, purgeOnly, ScopedStorageGateway.Caller.OWNER);

        assertThatCode(() -> key.deleteObjectVersion(BUCKET, KEY, "v1", FileOperation.all()))
                .doesNotThrowAnyException();
        assertDenied(() -> key.deleteObjectVersion(BUCKET, KEY, "v2", FileOperation.all()), FileOperation.DELETE);
        assertDenied(() -> key.deleteObjectVersion(BUCKET, KEY, "m1", FileOperation.all()), FileOperation.WRITE);
        assertDenied(
                () -> key.deleteObjectVersion(BUCKET, KEY, NewestEntryGuard.NULL_VERSION_ID, FileOperation.all()),
                FileOperation.DELETE);

        Set<FileOperation> withDelete = EnumSet.copyOf(purgeOnly);
        withDelete.add(FileOperation.DELETE);
        StorageGateway deleting =
                new ScopedStorageGateway(storage, Grant.UNRESTRICTED, withDelete, ScopedStorageGateway.Caller.OWNER);
        assertThatCode(() -> deleting.deleteObjectVersion(BUCKET, KEY, "v2", FileOperation.all()))
                .doesNotThrowAnyException();
    }

    /** A whole-account key holding all six is the owner's session, as an unrestricted one always was. */
    @Test
    void anOwnersKeyWithEveryPermissionReachesHistoryAsTheOwnerDoes() {
        StorageGateway key = ownersKey(FilePermission.values());

        assertThat(key.presignGetVersion(BUCKET, KEY, "v1", 10, null, null)).contains("versionId=v1");
        assertThatCode(() -> key.requireMayPurge(BUCKET, KEY)).doesNotThrowAnyException();
    }

    private static void assertDenied(
            org.assertj.core.api.ThrowableAssert.ThrowingCallable call, FileOperation operation) {
        assertThatThrownBy(call)
                .isInstanceOfSatisfying(
                        FileOperationDeniedException.class,
                        denied -> assertThat(denied.operation()).isEqualTo(operation));
    }
}
