package com.streamvessel.be.mcp.tool;

import static com.streamvessel.be.service.storage.OwnerAccountRefusals.refusal;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anySet;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.streamvessel.be.mcp.McpCallContext;
import com.streamvessel.be.mcp.McpTestAccess;
import com.streamvessel.be.mcp.McpTestProperties;
import com.streamvessel.be.mcp.McpTestSecurityContext;
import com.streamvessel.be.mcp.McpToolException;
import com.streamvessel.be.mcp.dto.McpObjectComparison;
import com.streamvessel.be.mcp.token.FilePermission;
import com.streamvessel.be.mcp.token.FilePermissions;
import com.streamvessel.be.repository.entity.HistoryAccess;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.UserService;
import com.streamvessel.be.service.comparison.ComparedObject;
import com.streamvessel.be.service.comparison.DiffPoolFullException;
import com.streamvessel.be.service.comparison.ObjectComparisonService;
import com.streamvessel.be.service.comparison.TextDiffRunner;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.ConnectionShareService;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.share.ShareScope;
import com.streamvessel.be.service.storage.FileOperation;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.ScopedStorageGateway;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.service.storage.StoredObjectContent;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.security.core.context.SecurityContextHolder;

/**
 * compare_objects' gates, through the real decorator over mocked providers: each side is
 * authorized on its own connection, a version needs See history, and every refusal names its side.
 */
class McpCompareToolsTest {

    private static final String BUCKET = "cfg";
    private static final Long OWNER = 1L;
    private static final Long RECIPIENT = 2L;
    private static final UUID FIRST = UUID.randomUUID();
    private static final UUID SECOND = UUID.randomUUID();

    private final UserService userService = mock(UserService.class);
    private final ConnectionShareService connectionShareService = mock(ConnectionShareService.class);
    private final S3ClientProvider s3ClientProvider = mock(S3ClientProvider.class);
    private final StorageGateway firstStorage = mock(StorageGateway.class);
    private final StorageGateway secondStorage = mock(StorageGateway.class);
    private final TextDiffRunner runner = new TextDiffRunner();
    private final McpCallContext callContext =
            new McpCallContext(userService, connectionShareService, s3ClientProvider);
    private final McpCompareTools tools =
            new McpCompareTools(callContext, new ObjectComparisonService(runner), McpTestProperties.defaults());

    @AfterEach
    void clear() {
        SecurityContextHolder.clearContext();
        runner.stop();
    }

    private static S3ConnectionEntity connection(UUID id, Long owner) {
        S3ConnectionEntity connection = new S3ConnectionEntity();
        connection.setId(id);
        connection.setUserId(owner);
        connection.setConnectionName(id.equals(FIRST) ? "first" : "second");
        return connection;
    }

    /** The caller reaches {@link #FIRST} as {@code first} and {@link #SECOND} as {@code second}. */
    private void reaching(Long userId, ConnectionAccess first, ConnectionAccess second) {
        User user = McpTestAccess.user(userId);
        when(userService.getUserById(userId)).thenReturn(user);
        when(connectionShareService.resolveAccess(any(User.class), eq(FIRST))).thenReturn(first);
        when(connectionShareService.resolveAccess(any(User.class), eq(SECOND))).thenReturn(second);
        when(s3ClientProvider.getStorageGateway(any(ConnectionAccess.class), any(Grant.class), anySet(), any()))
                .thenAnswer(call -> {
                    ConnectionAccess access = call.getArgument(0);
                    Set<FileOperation> operations = call.getArgument(2);
                    return new ScopedStorageGateway(
                            access.connection().getId().equals(FIRST) ? firstStorage : secondStorage,
                            access.effectiveGrant(call.getArgument(1)),
                            operations,
                            access.owner()
                                    ? ScopedStorageGateway.Caller.OWNER
                                    : ScopedStorageGateway.Caller.SHARE_RECIPIENT);
                });
    }

    private static ConnectionAccess shared(UUID id, SharePermission level, HistoryAccess history) {
        return ConnectionAccess.asRecipient(
                connection(id, OWNER), new Grant(List.of(new ShareScope(BUCKET, "", level, history))), List.of());
    }

    private static void key(Long userId, FilePermission... permissions) {
        McpTestSecurityContext.authenticate(userId, FilePermissions.of(permissions));
    }

    private static ObjectMeta meta(int size, String eTag) {
        Map<String, Object> raw = new HashMap<>();
        raw.put("Content-Length", (long) size);
        raw.put("Content-Type", "text/plain");
        raw.put("ETag", eTag);
        return new ObjectMeta(raw, Map.of(), null);
    }

    private static void holding(StorageGateway storage, String key, String text, String eTag) {
        byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
        when(storage.getObjectMetadata(BUCKET, key)).thenReturn(meta(bytes.length, eTag));
        when(storage.getObject(BUCKET, key, eTag))
                .thenAnswer(call -> new StoredObjectContent(new ByteArrayInputStream(bytes), bytes.length));
    }

    private static void holdingVersion(StorageGateway storage, String key, String versionId, String text) {
        byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
        when(storage.getObjectVersionMetadata(BUCKET, key, versionId))
                .thenReturn(meta(bytes.length, "\"" + versionId + "\""));
        when(storage.getObjectVersion(BUCKET, key, versionId))
                .thenAnswer(call -> new StoredObjectContent(new ByteArrayInputStream(bytes), bytes.length));
    }

    private McpObjectComparison compare(UUID toConnection, String toKey, String versionId, String toVersionId) {
        return tools.compareObjects(
                FIRST, BUCKET, "app.yaml", versionId, toConnection, null, toKey, toVersionId, null, null, null, null);
    }

    @Test
    void comparesTwoFilesAcrossTwoConnections() {
        key(OWNER, FilePermission.OPEN);
        reaching(
                OWNER,
                ConnectionAccess.asOwner(connection(FIRST, OWNER)),
                ConnectionAccess.asOwner(connection(SECOND, OWNER)));
        holding(firstStorage, "app.yaml", "a: 1\nb: 2\n", "\"e1\"");
        holding(secondStorage, "app.yaml", "a: 1\nb: 3\n", "\"e2\"");

        McpObjectComparison answer = compare(SECOND, null, null, null);

        assertThat(answer.comparable()).isTrue();
        assertThat(answer.identical()).isFalse();
        assertThat(answer.summary().linesAdded()).isEqualTo(1);
        assertThat(answer.diff()).contains("--- first: cfg/app.yaml", "+++ second: cfg/app.yaml", "-b: 2", "+b: 3");
        assertThat(answer.to().connectionId()).isEqualTo(SECOND);
    }

    @Test
    void compareObjectsNeedsOpenFilesOnBothSidesAcrossTwoConnections() {
        key(RECIPIENT, FilePermission.LIST);
        assertThatThrownBy(() -> compare(SECOND, null, null, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("Open files");

        key(RECIPIENT, FilePermission.LIST, FilePermission.OPEN);
        reaching(
                RECIPIENT,
                shared(FIRST, SharePermission.READ, HistoryAccess.NONE),
                shared(SECOND, SharePermission.WRITE_ONLY, HistoryAccess.NONE));
        holding(firstStorage, "app.yaml", "a: 1\n", "\"e1\"");

        assertThatThrownBy(() -> compare(SECOND, null, null, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageStartingWith("to: ")
                .hasMessageContaining("shared with the user");
        verifyNoInteractions(secondStorage);
    }

    @Test
    void aSideWithAVersionIdNeedsSeeHistory() {
        key(OWNER, FilePermission.OPEN);
        assertThatThrownBy(() -> compare(null, null, null, "v1"))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("See history");

        key(RECIPIENT, FilePermission.OPEN, FilePermission.HISTORY);
        reaching(
                RECIPIENT,
                shared(FIRST, SharePermission.READ, HistoryAccess.SEE),
                shared(SECOND, SharePermission.READ, HistoryAccess.NONE));
        holding(firstStorage, "app.yaml", "a: 1\n", "\"e1\"");
        assertThatThrownBy(() -> compare(SECOND, null, null, "v1"))
                .isInstanceOf(McpToolException.class)
                .hasMessageStartingWith("to: ")
                .hasMessageContaining("shared with the user");
        verifyNoInteractions(secondStorage);
    }

    @Test
    void aVersionComparesAgainstTheCurrentFile() {
        key(OWNER, FilePermission.OPEN, FilePermission.HISTORY);
        reaching(
                OWNER,
                ConnectionAccess.asOwner(connection(FIRST, OWNER)),
                ConnectionAccess.asOwner(connection(SECOND, OWNER)));
        holdingVersion(firstStorage, "app.yaml", "v1", "port: 80\n");
        holding(firstStorage, "app.yaml", "port: 8080\n", "\"e2\"");

        McpObjectComparison answer = compare(null, null, "v1", null);

        assertThat(answer.diff()).contains("--- cfg/app.yaml@v1", "+++ cfg/app.yaml", "-port: 80", "+port: 8080");
        assertThat(answer.from().versionId()).isEqualTo("v1");
        assertThat(answer.to().versionId()).isNull();
    }

    @Test
    void aMissingToSideFileSaysTo() {
        key(OWNER, FilePermission.OPEN);
        reaching(
                OWNER,
                ConnectionAccess.asOwner(connection(FIRST, OWNER)),
                ConnectionAccess.asOwner(connection(SECOND, OWNER)));
        holding(firstStorage, "app.yaml", "a: 1\n", "\"e1\"");
        when(firstStorage.getObjectMetadata(BUCKET, "gone.yaml"))
                .thenThrow(StorageException.service("NoSuchKey", 404, "Not Found", null));

        assertThatThrownBy(() -> compare(null, "gone.yaml", null, null))
                .isInstanceOf(McpToolException.class)
                .hasMessage("to: There is no file at cfg/gone.yaml.");
    }

    @Test
    void aMissingBucketIsNotCalledAMissingFile() {
        key(OWNER, FilePermission.OPEN);
        reaching(
                OWNER,
                ConnectionAccess.asOwner(connection(FIRST, OWNER)),
                ConnectionAccess.asOwner(connection(SECOND, OWNER)));
        holding(firstStorage, "app.yaml", "a: 1\n", "\"e1\"");
        when(firstStorage.getObjectMetadata("gone", "app.yaml"))
                .thenThrow(StorageException.service("NoSuchBucket", 404, "The bucket does not exist", null));

        assertThatThrownBy(() -> tools.compareObjects(
                        FIRST, BUCKET, "app.yaml", null, null, "gone", null, null, null, null, null, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageStartingWith("to: ")
                .satisfies(refused -> assertThat(refused.getMessage()).doesNotContain("There is no file"));
    }

    @Test
    void bothSidesNamingOneFileIsRefused() {
        key(OWNER, FilePermission.OPEN);

        assertThatThrownBy(() -> compare(FIRST, "app.yaml", null, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("same file");
        assertThatThrownBy(() -> tools.compareObjects(
                        FIRST, BUCKET, "a.yaml", null, null, null, "b.yaml", null, null, 21, null, null))
                .hasMessageContaining("0 to 20");
        verifyNoInteractions(firstStorage);
    }

    @Test
    void aFullDiffPoolAsksTheModelToRetry() {
        key(OWNER, FilePermission.OPEN);
        reaching(
                OWNER,
                ConnectionAccess.asOwner(connection(FIRST, OWNER)),
                ConnectionAccess.asOwner(connection(SECOND, OWNER)));
        ObjectComparisonService full = mock(ObjectComparisonService.class);
        ComparedObject object = new ComparedObject("x", 2L, "\"e\"", null, "text/plain", new byte[2]);
        when(full.read(any(), anyString(), anyString(), any(), anyInt())).thenReturn(object);
        when(full.compare(any(), any(), any())).thenThrow(new DiffPoolFullException());
        McpCompareTools refusing = new McpCompareTools(callContext, full, McpTestProperties.defaults());

        assertThatThrownBy(() -> refusing.compareObjects(
                        FIRST, BUCKET, "a.yaml", null, null, null, "b.yaml", null, null, null, null, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("Wait a few seconds and retry");
    }

    /** AWS names the owner's account in an AccessDenied; a recipient's tool error must not. */
    @Test
    void aRecipientNeverReadsTheOwnersAccountInARefusal() {
        key(RECIPIENT, FilePermission.OPEN, FilePermission.HISTORY);
        reaching(
                RECIPIENT,
                shared(FIRST, SharePermission.READ, HistoryAccess.SEE),
                shared(SECOND, SharePermission.READ, HistoryAccess.SEE));
        holding(firstStorage, "app.yaml", "a: 1\n", "\"e1\"");
        when(secondStorage.getObjectVersionMetadata(anyString(), anyString(), anyString()))
                .thenThrow(refusal());

        assertThatThrownBy(() -> compare(SECOND, null, null, "v1"))
                .isInstanceOf(McpToolException.class)
                .satisfies(refused -> assertThat(refused.getMessage())
                        .startsWith("to: ")
                        .doesNotContain("123456789012")
                        .doesNotContain("streamvessel-app"));
    }
}
