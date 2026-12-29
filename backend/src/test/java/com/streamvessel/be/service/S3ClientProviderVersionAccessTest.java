package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.streamvessel.be.mcp.token.FilePermissions;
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
import com.streamvessel.be.service.storage.ScopeDeniedException;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Consumer;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;

/**
 * A file's history is the owner's, and a recipient's only where the share's History says so. Each
 * caller's gateway is built the way a request builds it, through {@link S3ClientProvider}; a
 * refused version operation is refused before it reaches storage, and an allowed one is shown by
 * signing, which touches no storage.
 */
class S3ClientProviderVersionAccessTest {

    private static final String BUCKET = "mybucket";
    private static final String KEY = "team/notes.txt";

    private final ConnectionSecrets connectionSecrets = mock(ConnectionSecrets.class);
    private final S3ClientProvider provider = new S3ClientProvider(connectionSecrets, new StorageEndpointPolicy(true));

    private S3ConnectionEntity connection(String bucketPath) {
        when(connectionSecrets.secretKeyOf(any())).thenReturn("secret");
        S3ConnectionEntity connection = new S3ConnectionEntity();
        connection.setAccessKey("k");
        connection.setServiceEndpoint("https://s3.example.com");
        connection.setBucketPath(bucketPath);
        return connection;
    }

    private static ConnectionShareEntity share(SharePermission level, UUID publicLinkId) {
        ConnectionShareEntity share = new ConnectionShareEntity();
        share.setPermission(level);
        share.setPublicLinkId(publicLinkId);
        return share;
    }

    private StorageGateway recipient(SharePermission level, UUID publicLinkId) {
        return recipient(new ShareScope(BUCKET, "", level), publicLinkId);
    }

    private StorageGateway recipient(SharePermission level, HistoryAccess history) {
        return recipient(new ShareScope(BUCKET, "", level, history), null);
    }

    private StorageGateway recipient(ShareScope scope, UUID publicLinkId) {
        Grant grant = new Grant(List.of(scope));
        SharePermission level = scope.permission();
        return provider.getStorageGateway(
                ConnectionAccess.asRecipient(connection(null), grant, List.of(share(level, publicLinkId))),
                Grant.UNRESTRICTED,
                BUCKET);
    }

    /** Every version operation the gateway has, as a request would call it. */
    static Stream<Arguments> versionOperations() {
        Map<String, Consumer<StorageGateway>> operations = Map.of(
                "listVersionsPage", gw -> gw.listVersionsPage(BUCKET, "team/", null, 10, null, null),
                "listKeyVersionsPage", gw -> gw.listKeyVersionsPage(BUCKET, KEY, 10, null, null),
                "presignGetVersion", gw -> gw.presignGetVersion(BUCKET, KEY, "v1", 10, null, null),
                "getObjectVersion", gw -> gw.getObjectVersion(BUCKET, KEY, "v1"),
                "getObjectVersionMetadata", gw -> gw.getObjectVersionMetadata(BUCKET, KEY, "v1"),
                "copyObject from a version", gw -> gw.copyObject(BUCKET, KEY, "v1", BUCKET, KEY, null, null, "\"e\""),
                "uploadPartCopy from a version",
                        gw -> gw.uploadPartCopy(BUCKET, KEY, "u", 1, BUCKET, KEY, "v1", 0, 9, null));
        return operations.entrySet().stream().map(entry -> Arguments.of(entry.getKey(), entry.getValue()));
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("versionOperations")
    void aReadOnlyShareWithNoHistoryIsRefused(String name, Consumer<StorageGateway> operation) {
        assertThatThrownBy(() -> operation.accept(recipient(SharePermission.READ, HistoryAccess.NONE)))
                .isInstanceOf(ScopeDeniedException.class);
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("versionOperations")
    void aFullShareWithNoHistoryIsRefused(String name, Consumer<StorageGateway> operation) {
        assertThatThrownBy(() -> operation.accept(recipient(SharePermission.FULL, HistoryAccess.NONE)))
                .isInstanceOf(ScopeDeniedException.class);
    }

    /**
     * A folder link a visitor added to their account is a Read only share with no history, as
     * {@code ConnectionShareService} builds its grant whatever its row says.
     */
    @ParameterizedTest(name = "{0}")
    @MethodSource("versionOperations")
    void aShareAddedFromAPublicLinkIsRefused(String name, Consumer<StorageGateway> operation) {
        assertThatThrownBy(() -> operation.accept(recipient(SharePermission.READ, UUID.randomUUID())))
                .isInstanceOf(ScopeDeniedException.class);
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("versionOperations")
    void aPublicLinkVisitorIsRefused(String name, Consumer<StorageGateway> operation) {
        StorageGateway visitor = provider.getVisitorGateway(
                connection(null), new Grant(List.of(new ShareScope(BUCKET, "", SharePermission.READ))));

        assertThatThrownBy(() -> operation.accept(visitor)).isInstanceOf(ScopeDeniedException.class);
        assertThat(visitor.historyAt(BUCKET, KEY)).isEqualTo(HistoryAccess.NONE);
    }

    /** The four older permissions hold no history, so an owner's key holding them is refused. */
    @ParameterizedTest(name = "{0}")
    @MethodSource("versionOperations")
    void anOwnersKeyIsRefused(String name, Consumer<StorageGateway> operation) {
        StorageGateway key = provider.getStorageGateway(
                ConnectionAccess.asOwner(connection(null)),
                Grant.UNRESTRICTED,
                FilePermissions.ON_CURRENT_FILE.operations(),
                BUCKET);

        assertThatThrownBy(() -> operation.accept(key))
                .isInstanceOfSatisfying(
                        FileOperationDeniedException.class,
                        denied -> assertThat(denied.operation()).isEqualTo(FileOperation.HISTORY));
    }

    /** An Upload only share cannot list or open, so no history reaches it either. */
    @ParameterizedTest(name = "{0}")
    @MethodSource("versionOperations")
    void anUploadOnlyShareIsRefused(String name, Consumer<StorageGateway> operation) {
        assertThatThrownBy(() -> operation.accept(recipient(SharePermission.WRITE_ONLY, HistoryAccess.SEE)))
                .isInstanceOf(ScopeDeniedException.class);
    }

    @Test
    void aShareWithHistoryListsAndSignsAVersionLink() {
        StorageGateway reader = recipient(SharePermission.READ, HistoryAccess.SEE);

        assertThat(reader.presignGetVersion(BUCKET, KEY, "v1", 10, null, null)).contains("versionId=v1");
        assertThat(reader.historyAt(BUCKET, KEY)).isEqualTo(HistoryAccess.SEE);
    }

    /** Restoring overwrites the current file, so Read only with history may look but not restore. */
    @Test
    void aReadOnlyShareWithHistoryCannotRestoreOrUndelete() {
        StorageGateway reader = recipient(SharePermission.READ, HistoryAccess.SEE);

        assertThatThrownBy(() -> reader.copyObject(BUCKET, KEY, "v1", BUCKET, KEY, null, null, "\"e\""))
                .isInstanceOf(ScopeDeniedException.class);
        assertThatThrownBy(() -> reader.removeDeleteMarker(BUCKET, KEY, "m1")).isInstanceOf(ScopeDeniedException.class);
    }

    /** Read and write with history restores, but a WRITE share cannot delete a version. */
    @Test
    void aWriteShareCannotDeleteAVersion() {
        StorageGateway editor = recipient(SharePermission.WRITE, HistoryAccess.SEE);

        assertThatThrownBy(() -> editor.deleteObjectVersion(BUCKET, KEY, "v1", FileOperation.all()))
                .isInstanceOf(ScopeDeniedException.class);
    }

    @Test
    void aFullShareWithoutThePurgeChoiceCannotPurge() {
        StorageGateway full = recipient(SharePermission.FULL, HistoryAccess.SEE);

        assertThatThrownBy(() -> full.deleteObjectVersion(BUCKET, KEY, "v1", FileOperation.all()))
                .isInstanceOf(ScopeDeniedException.class);
        assertThat(full.historyAt(BUCKET, KEY)).isEqualTo(HistoryAccess.SEE);
    }

    /** The share's history holds only where its scope does. */
    @Test
    void aShareWithHistoryOnAFolderReadsNoHistoryBesideIt() {
        StorageGateway reader =
                recipient(new ShareScope(BUCKET, "team/", SharePermission.READ, HistoryAccess.SEE), null);

        assertThat(reader.presignGetVersion(BUCKET, KEY, "v1", 10, null, null)).contains("versionId=v1");
        assertThatThrownBy(() -> reader.presignGetVersion(BUCKET, "elsewhere/a.txt", "v1", 10, null, null))
                .isInstanceOf(ScopeDeniedException.class);
        assertThatThrownBy(() -> reader.listVersionsPage(BUCKET, "elsewhere/", "/", 10, null, null))
                .isInstanceOf(ScopeDeniedException.class);
    }

    /** A recipient's key is the share and the key at once: a key without See history is refused. */
    @Test
    void aRecipientsKeyIsRefusedHistoryTheShareHolds() {
        Grant grant = new Grant(List.of(new ShareScope(BUCKET, "", SharePermission.FULL, HistoryAccess.SEE)));
        StorageGateway key = provider.getStorageGateway(
                ConnectionAccess.asRecipient(connection(null), grant, List.of(share(SharePermission.FULL, null))),
                Grant.UNRESTRICTED,
                FilePermissions.ON_CURRENT_FILE.operations(),
                BUCKET);

        assertThatThrownBy(() -> key.presignGetVersion(BUCKET, KEY, "v1", 10, null, null))
                .isInstanceOfSatisfying(
                        FileOperationDeniedException.class,
                        denied -> assertThat(denied.operation()).isEqualTo(FileOperation.HISTORY));
        assertThat(key.historyAt(BUCKET, KEY)).isEqualTo(HistoryAccess.NONE);
    }

    /** Signing touches no storage, so it shows the owner's gateways let a version read through. */
    @Test
    void theOwnerSignsALinkToAnOldVersion() {
        StorageGateway owner =
                provider.getStorageGateway(ConnectionAccess.asOwner(connection(null)), Grant.UNRESTRICTED, BUCKET);
        StorageGateway scopedOwner = provider.getStorageGateway(
                ConnectionAccess.asOwner(connection(BUCKET + "/team/")), Grant.UNRESTRICTED, BUCKET);

        assertThat(owner.presignGetVersion(BUCKET, KEY, "v1", 10, null, null)).contains("versionId=v1");
        assertThat(scopedOwner.presignGetVersion(BUCKET, KEY, "v1", 10, null, null))
                .contains("versionId=v1");
        assertThatThrownBy(() -> scopedOwner.presignGetVersion(BUCKET, "elsewhere/notes.txt", "v1", 10, null, null))
                .isInstanceOf(ScopeDeniedException.class);
    }

    /** An owner's key with all four permissions is decorated, and still reads as the owner: unmasked, no recipient's presign ceiling. */
    @Test
    void anOwnersFourPermissionKeyStillActsAsTheOwner() {
        StorageGateway owner =
                provider.getStorageGateway(ConnectionAccess.asOwner(connection(null)), Grant.UNRESTRICTED, BUCKET);
        StorageGateway key = provider.getStorageGateway(
                ConnectionAccess.asOwner(connection(null)),
                Grant.UNRESTRICTED,
                FilePermissions.ON_CURRENT_FILE.operations(),
                BUCKET);

        assertThat(key.effectivePresignMinutes(7 * 24 * 60)).isEqualTo(owner.effectivePresignMinutes(7 * 24 * 60));
        assertThat(key.permissionAt(BUCKET, KEY)).isEqualTo(SharePermission.FULL);
        assertThat(key.presignGet(BUCKET, KEY, 10, null, null)).contains(KEY);
    }
}
