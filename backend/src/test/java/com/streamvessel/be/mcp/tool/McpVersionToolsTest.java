package com.streamvessel.be.mcp.tool;

import static com.streamvessel.be.service.storage.OwnerAccountRefusals.refusal;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anySet;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.streamvessel.be.activity.ActivityChannel;
import com.streamvessel.be.activity.ActorKind;
import com.streamvessel.be.activity.ConnectionActivityAction;
import com.streamvessel.be.activity.ConnectionActivityOutcome;
import com.streamvessel.be.activity.ConnectionActivityRecorder;
import com.streamvessel.be.activity.ConnectionActivityService;
import com.streamvessel.be.activity.ConnectionActor;
import com.streamvessel.be.activity.dto.ConnectionActivityEntryDto;
import com.streamvessel.be.activity.dto.ConnectionActivityPageDto;
import com.streamvessel.be.mcp.McpCallContext;
import com.streamvessel.be.mcp.McpTestAccess;
import com.streamvessel.be.mcp.McpTestProperties;
import com.streamvessel.be.mcp.McpToolException;
import com.streamvessel.be.mcp.token.FilePermission;
import com.streamvessel.be.mcp.token.FilePermissions;
import com.streamvessel.be.mcp.token.McpAutomationPermission;
import com.streamvessel.be.mcp.token.McpScope;
import com.streamvessel.be.mcp.token.McpTokenKind;
import com.streamvessel.be.mcp.token.TokenScopes;
import com.streamvessel.be.mcp.transport.McpTokenAuthentication;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.HistoryAccess;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.UserService;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.ConnectionShareService;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.share.ShareScope;
import com.streamvessel.be.service.storage.BucketVersioning;
import com.streamvessel.be.service.storage.FileOperation;
import com.streamvessel.be.service.storage.NewestEntryGuard;
import com.streamvessel.be.service.storage.NewestVersionArchivedException;
import com.streamvessel.be.service.storage.ObjectVersion;
import com.streamvessel.be.service.storage.ObjectVersionPage;
import com.streamvessel.be.service.storage.ScopedStorageGateway;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.service.versioning.ObjectVersionService;
import java.time.Instant;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.function.Consumer;
import java.util.stream.Stream;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;
import org.mockito.ArgumentCaptor;
import org.springframework.security.core.context.SecurityContextHolder;

/**
 * The version tools' gates, through the real decorator over a mocked provider, as an MCP call
 * builds its gateway: what each key permission allows, a share's History on top, and who may read
 * the connection's activity.
 */
class McpVersionToolsTest {

    private static final String BUCKET = "b";
    private static final String KEY = "docs/a.txt";
    private static final Long OWNER = 1L;
    private static final Long RECIPIENT = 2L;
    private static final UUID CONNECTION = UUID.randomUUID();

    private final UserService userService = mock(UserService.class);
    private final ConnectionShareService connectionShareService = mock(ConnectionShareService.class);
    private final S3ClientProvider s3ClientProvider = mock(S3ClientProvider.class);
    private final S3Service s3Service = mock(S3Service.class);
    private final ConnectionActivityRecorder recorder = mock(ConnectionActivityRecorder.class);
    private final ConnectionActivityService activityService = mock(ConnectionActivityService.class);
    private final StorageGateway storage = mock(StorageGateway.class);
    private final McpVersionTools tools = new McpVersionTools(
            new McpCallContext(userService, connectionShareService, s3ClientProvider),
            new ObjectVersionService(s3Service, recorder),
            activityService,
            new ObjectReader(s3Service, McpTestProperties.defaults()),
            s3Service,
            McpTestProperties.defaults());

    @AfterEach
    void clear() {
        SecurityContextHolder.clearContext();
    }

    private S3ConnectionEntity connection() {
        S3ConnectionEntity connection = new S3ConnectionEntity();
        connection.setId(CONNECTION);
        connection.setUserId(OWNER);
        return connection;
    }

    /** Every gateway the decorator the provider would build, over {@link #storage}. */
    private void decorating() {
        when(s3ClientProvider.getStorageGateway(any(ConnectionAccess.class), any(Grant.class), anySet(), any()))
                .thenAnswer(call -> {
                    ConnectionAccess access = call.getArgument(0);
                    Set<FileOperation> operations = call.getArgument(2);
                    return new ScopedStorageGateway(
                            storage,
                            access.effectiveGrant(call.getArgument(1)),
                            operations,
                            access.owner()
                                    ? ScopedStorageGateway.Caller.OWNER
                                    : ScopedStorageGateway.Caller.SHARE_RECIPIENT);
                });
    }

    private void asOwner(FilePermission... permissions) {
        McpTestAccess.asOwner(userService, connectionShareService, OWNER, connection());
        decorating();
        key(OWNER, FilePermissions.of(permissions), TokenScopes.UNRESTRICTED);
    }

    private void asRecipient(HistoryAccess history, FilePermission... permissions) {
        McpTestAccess.asRecipient(
                userService,
                connectionShareService,
                RECIPIENT,
                connection(),
                new Grant(List.of(new ShareScope(BUCKET, "", SharePermission.FULL, history))));
        decorating();
        key(RECIPIENT, FilePermissions.of(permissions), TokenScopes.UNRESTRICTED);
    }

    private static void key(Long userId, FilePermissions permissions, TokenScopes scopes) {
        var context = SecurityContextHolder.createEmptyContext();
        context.setAuthentication(new McpTokenAuthentication(
                userId,
                permissions,
                UUID.randomUUID(),
                scopes,
                false,
                McpTokenKind.PERSONAL,
                McpAutomationPermission.NONE,
                "agent"));
        SecurityContextHolder.setContext(context);
    }

    private static final FilePermission[] REPLACE_AND_DELETE_KEY = {
        FilePermission.LIST, FilePermission.OPEN, FilePermission.WRITE, FilePermission.REPLACE_AND_DELETE
    };

    @Test
    void mcpFullDoesNotPurgeOrSeeHistory() {
        asOwner(McpScope.FULL.filePermissions().granted().toArray(FilePermission[]::new));

        assertThatThrownBy(() -> tools.listObjectVersions(CONNECTION, BUCKET, KEY, null, null, null, null, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("See history");
        assertThatThrownBy(() -> tools.readObjectVersion(CONNECTION, BUCKET, KEY, "v1", null))
                .hasMessageContaining("See history");
        assertThatThrownBy(() -> tools.deleteObjectVersion(CONNECTION, BUCKET, KEY, "v1"))
                .hasMessageContaining("Purge history");
        verifyNoInteractions(storage, recorder);
    }

    @Test
    void anExistingReplaceAndDeleteKeyCannotPurge() {
        asOwner(REPLACE_AND_DELETE_KEY);

        assertThatThrownBy(() -> tools.deleteObjectVersion(CONNECTION, BUCKET, KEY, "v1"))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("\"See history\" and \"Purge history\"");
        verifyNoInteractions(storage, recorder);
    }

    @Test
    void anOpenOnlyKeyCannotReadAVersion() {
        asOwner(FilePermission.OPEN);

        assertThatThrownBy(() -> tools.readObjectVersion(CONNECTION, BUCKET, KEY, "v1", null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("See history");
        assertThatThrownBy(() -> tools.createVersionDownloadLink(CONNECTION, BUCKET, KEY, "v1", null))
                .hasMessageContaining("See history");
        assertThatThrownBy(() -> tools.getObjectVersionMetadata(CONNECTION, BUCKET, KEY, "v1"))
                .hasMessageContaining("See history");
        verifyNoInteractions(storage);
    }

    @Test
    void aCreateOnlyKeyCannotRestore() {
        asOwner(FilePermission.LIST, FilePermission.OPEN, FilePermission.WRITE, FilePermission.HISTORY);

        assertThatThrownBy(() -> tools.restoreObjectVersion(CONNECTION, BUCKET, KEY, "v1", null, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("Replace and delete");
        assertThatThrownBy(() -> tools.undeleteObjects(CONNECTION, BUCKET, List.of(KEY), null, null))
                .hasMessageContaining("Replace and delete");
        verifyNoInteractions(storage, recorder);
    }

    @Test
    void aSeeHistoryKeyIsRefusedOnAShareWithNoHistory() {
        asRecipient(HistoryAccess.NONE, FilePermission.values());

        assertThatThrownBy(() -> tools.listObjectVersions(CONNECTION, BUCKET, KEY, null, null, null, null, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("shared with the user at a level that does not allow that");
        assertThatThrownBy(() -> tools.readObjectVersion(CONNECTION, BUCKET, KEY, "v1", null))
                .hasMessageContaining("shared with the user");
        assertThatThrownBy(() -> tools.deleteObjectVersion(CONNECTION, BUCKET, KEY, "v1"))
                .hasMessageContaining("shared with the user");
        verify(storage, never()).listVersionsPage(any(), any(), any(), anyInt(), any(), any());
        verifyNoInteractions(recorder);
    }

    @Test
    void aKeyReachingOneFolderWithHistoryIsToldItHasHistoryInTheBucket() {
        McpTestAccess.asRecipient(
                userService,
                connectionShareService,
                RECIPIENT,
                connection(),
                new Grant(List.of(new ShareScope(BUCKET, "reports/", SharePermission.READ, HistoryAccess.SEE))));
        decorating();
        key(RECIPIENT, FilePermissions.of(FilePermission.LIST, FilePermission.HISTORY), TokenScopes.UNRESTRICTED);
        when(storage.getBucketVersioning(BUCKET)).thenReturn(BucketVersioning.ON);
        when(storage.highestHistoryIn(BUCKET)).thenReturn(HistoryAccess.PURGE);

        var answer = tools.getBucketVersioning(CONNECTION, BUCKET);

        assertThat(answer.history()).isEqualTo("SEE");
        assertThat(answer.note()).contains("may see and restore history in this bucket");
    }

    @Test
    void aRecipientsKeyCannotReadTheConnectionsActivity() {
        asRecipient(HistoryAccess.PURGE, FilePermission.values());

        assertThatThrownBy(() -> tools.listConnectionActivity(CONNECTION, null))
                .isInstanceOf(McpToolException.class)
                .hasMessage(McpVersionTools.RECIPIENT_ACTIVITY_REFUSAL);
        verifyNoInteractions(activityService);
    }

    @Test
    void aKeyForPartOfTheConnectionCannotReadItsActivity() {
        McpTestAccess.asOwner(userService, connectionShareService, OWNER, connection());
        key(
                OWNER,
                FilePermissions.of(FilePermission.LIST, FilePermission.HISTORY),
                TokenScopes.of(List.of(McpTestAccess.scope(CONNECTION, BUCKET, "docs/"))));

        assertThatThrownBy(() -> tools.listConnectionActivity(CONNECTION, null))
                .isInstanceOf(McpToolException.class)
                .hasMessage(McpVersionTools.SCOPED_ACTIVITY_REFUSAL);
        verifyNoInteractions(activityService);
    }

    @Test
    void aListOnlyOwnerKeyCannotReadTheConnectionsActivity() {
        asOwner(FilePermission.LIST);

        assertThatThrownBy(() -> tools.listConnectionActivity(CONNECTION, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("See history");
        verifyNoInteractions(activityService);
    }

    @Test
    void anOwnersKeyReadsTheActivityPageTheServiceAnswers() {
        asOwner(FilePermission.LIST, FilePermission.HISTORY);
        Instant at = Instant.parse("2026-12-01T10:00:00Z");
        when(activityService.page(OWNER, CONNECTION, 120L, null))
                .thenReturn(new ConnectionActivityPageDto(
                        List.of(new ConnectionActivityEntryDto(
                                119L,
                                at,
                                ConnectionActivityAction.PURGE,
                                ConnectionActivityOutcome.COMPLETED,
                                ActorKind.RECIPIENT,
                                null,
                                "friend@example.com",
                                ActivityChannel.MCP,
                                "cleanup app",
                                BUCKET,
                                KEY,
                                "v1",
                                at,
                                null,
                                null)),
                        119L));

        var page = tools.listConnectionActivity(CONNECTION, 120L);

        assertThat(page.nextBefore()).isEqualTo(119L);
        assertThat(page.entries()).singleElement().satisfies(row -> {
            assertThat(row.who()).isEqualTo("friend@example.com");
            assertThat(row.throughAiApp()).isTrue();
            assertThat(row.aiAppName()).isEqualTo("cleanup app");
            assertThat(row.action()).isEqualTo("PURGE");
            assertThat(row.outcome()).isEqualTo("COMPLETED");
            assertThat(row.versionId()).isEqualTo("v1");
        });
    }

    @Test
    void anOwnersPurgeHistoryKeyCanPurgeAndTheRowNamesTheKey() {
        asOwner(FilePermission.HISTORY, FilePermission.PURGE_HISTORY);
        when(recorder.startPurge(any(), anyString(), anyString(), anyString(), any()))
                .thenReturn(7L);

        var result = tools.deleteObjectVersion(CONNECTION, BUCKET, KEY, "v1");

        assertThat(result.versionId()).isEqualTo("v1");
        ArgumentCaptor<ConnectionActor> actor = ArgumentCaptor.forClass(ConnectionActor.class);
        // A key that may not open reads no date: the purge goes on without one.
        verify(recorder).startPurge(actor.capture(), eq(BUCKET), eq(KEY), eq("v1"), isNull());
        verify(recorder).finishPurge(7L, true);
        verify(storage, never()).getObjectVersionMetadata(any(), any(), any());
        assertThat(actor.getValue().channel()).isEqualTo(ActivityChannel.MCP);
        assertThat(actor.getValue().tokenName()).isEqualTo("agent");
        assertThat(actor.getValue().kind()).isEqualTo(ActorKind.OWNER);
        assertThat(actor.getValue().ownerUserId()).isEqualTo(OWNER);
    }

    @Test
    void aPurgeOnlyKeyCannotPurgeTheNewestEntry() {
        asOwner(FilePermission.HISTORY, FilePermission.PURGE_HISTORY);
        when(recorder.startPurge(any(), anyString(), anyString(), anyString(), any()))
                .thenReturn(8L);
        ObjectVersion latest = new ObjectVersion(KEY, "v2", true, false, 1L, Instant.now(), "\"e\"", "STANDARD");
        doAnswer(call -> {
                    NewestEntryGuard.require(latest, call.getArgument(2), call.getArgument(3));
                    return null;
                })
                .when(storage)
                .deleteObjectVersion(anyString(), anyString(), anyString(), anySet());

        assertThatThrownBy(() -> tools.deleteObjectVersion(CONNECTION, BUCKET, KEY, "v2"))
                .isInstanceOf(McpToolException.class)
                .hasMessage(McpVersionTools.NEWEST_ENTRY_REFUSAL);
        verify(recorder).finishPurge(8L, false);
    }

    @Test
    void aPurgeIsRefusedWhenItsRowCannotBeWritten() {
        asOwner(FilePermission.HISTORY, FilePermission.PURGE_HISTORY);
        when(recorder.startPurge(any(), anyString(), anyString(), anyString(), any()))
                .thenThrow(new org.springframework.web.server.ResponseStatusException(
                        org.springframework.http.HttpStatus.SERVICE_UNAVAILABLE, "not recorded"));

        assertThatThrownBy(() -> tools.deleteObjectVersion(CONNECTION, BUCKET, KEY, "v1"))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("could not be recorded");
        verify(storage, never()).deleteObjectVersion(any(), any(), any(), anySet());
    }

    /** One call per tool that reaches storage, as a recipient holding every permission makes it. */
    static Stream<Arguments> storageCalls() {
        return Stream.of(
                call("get_bucket_versioning", tools -> tools.getBucketVersioning(CONNECTION, BUCKET)),
                call(
                        "list_object_versions",
                        tools -> tools.listObjectVersions(CONNECTION, BUCKET, KEY, null, null, null, null, null)),
                call("read_object_version", tools -> tools.readObjectVersion(CONNECTION, BUCKET, KEY, "v1", null)),
                call(
                        "create_version_download_link",
                        tools -> tools.createVersionDownloadLink(CONNECTION, BUCKET, KEY, "v1", null)),
                call(
                        "get_object_version_metadata",
                        tools -> tools.getObjectVersionMetadata(CONNECTION, BUCKET, KEY, "v1")),
                call(
                        "restore_object_version",
                        tools -> tools.restoreObjectVersion(CONNECTION, BUCKET, KEY, "v1", null, null)),
                call("undelete_objects", tools -> tools.undeleteObjects(CONNECTION, BUCKET, List.of(KEY), null, null)),
                call("delete_object_version", tools -> tools.deleteObjectVersion(CONNECTION, BUCKET, KEY, "v1")));
    }

    private static Arguments call(String name, Consumer<McpVersionTools> call) {
        return Arguments.of(name, call);
    }

    /** AWS names the owner's account in an AccessDenied; a recipient's tool error must not. */
    @ParameterizedTest(name = "{0}")
    @MethodSource("storageCalls")
    void aRecipientNeverReadsTheOwnersAccountInARefusal(String name, Consumer<McpVersionTools> call) {
        asRecipient(HistoryAccess.PURGE, FilePermission.values());
        StorageGateway refusing = mock(StorageGateway.class, invocation -> {
            throw refusal();
        });
        when(s3ClientProvider.getStorageGateway(any(ConnectionAccess.class), any(Grant.class), anySet(), any()))
                .thenAnswer(gateway -> new ScopedStorageGateway(
                        refusing,
                        ((ConnectionAccess) gateway.getArgument(0)).effectiveGrant(gateway.getArgument(1)),
                        gateway.getArgument(2),
                        ScopedStorageGateway.Caller.SHARE_RECIPIENT));
        when(recorder.startPurge(any(), anyString(), anyString(), anyString(), any()))
                .thenReturn(9L);
        when(s3Service.getVersionLink(any(), any(), any(), any(), anyInt(), any(Boolean.class)))
                .thenThrow(refusal());

        assertThatThrownBy(() -> call.accept(tools))
                .isInstanceOf(McpToolException.class)
                .satisfies(refused -> assertThat(refused.getMessage())
                        .doesNotContain("123456789012")
                        .doesNotContain("streamvessel-app"));
    }

    private void onAzure(FilePermission... permissions) {
        S3ConnectionEntity azure = connection();
        azure.setConnector(Connector.AZURE);
        McpTestAccess.asOwner(userService, connectionShareService, OWNER, azure);
        decorating();
        key(OWNER, FilePermissions.of(permissions), TokenScopes.UNRESTRICTED);
    }

    /** Soft delete, which Azure offers on such an account too, is out of these tools' reach but not of the user's. */
    @Test
    void anAzureAccountThatCanKeepNoVersionsIsNotSaidToLoseEverything() {
        onAzure(FilePermission.values());
        when(storage.getBucketVersioning(BUCKET))
                .thenThrow(StorageException.service("NotImplemented", 501, "no versions", null));

        var answer = tools.getBucketVersioning(CONNECTION, BUCKET);

        assertThat(answer.status()).isEqualTo("NOT_SUPPORTED");
        assertThat(answer.history()).isEqualTo("NONE");
        assertThat(answer.note())
                .contains("hierarchical namespace", "soft delete", "Azure portal")
                .doesNotContain("cannot be undone");
    }

    @Test
    void aStorageWithNoVersionsSaysSoRatherThanAnErrorCode() {
        onAzure(FilePermission.values());
        when(storage.listKeyVersionsPage(any(), any(), anyInt(), any(), any()))
                .thenThrow(StorageException.service("NotImplemented", 501, "no versions", null));

        assertThatThrownBy(() -> tools.listObjectVersions(CONNECTION, BUCKET, KEY, null, null, null, null, null))
                .isInstanceOf(McpToolException.class)
                .hasMessage(McpVersionTools.NO_VERSIONS_KEPT);
        assertThatThrownBy(() -> tools.undeleteObjects(CONNECTION, BUCKET, List.of(KEY), null, null))
                .isInstanceOf(McpToolException.class)
                .hasMessage(McpVersionTools.NO_VERSIONS_KEPT);
    }

    /** Azurite copies an archived version, which Azure refuses, so the gateway's answer is written out here. */
    @Test
    void anUndeleteNamesTheFilesWhoseVersionIsArchived() {
        onAzure(FilePermission.values());
        ObjectVersion deletion = new ObjectVersion(KEY, "deleted", true, true, null, null, null, null);
        ObjectVersion kept = new ObjectVersion(KEY, "v1", false, false, 1L, Instant.now(), "\"e\"", "Archive");
        when(storage.listKeyVersionsPage(any(), any(), anyInt(), any(), any()))
                .thenReturn(new ObjectVersionPage(List.of(deletion, kept), List.of(), null, null));
        doThrow(new NewestVersionArchivedException(KEY)).when(storage).removeDeleteMarker(any(), any(), any());

        var answer = tools.undeleteObjects(CONNECTION, BUCKET, List.of(KEY), null, null);

        assertThat(answer.restored()).isEmpty();
        assertThat(answer.archived()).containsExactly(KEY);
        assertThat(answer.note()).contains("1 still deleted", "Archive tier");
    }

    @Test
    void anS3ListingCarriesNoAzureNote() {
        asOwner(FilePermission.LIST, FilePermission.HISTORY);
        when(storage.listKeyVersionsPage(any(), any(), anyInt(), any(), any()))
                .thenReturn(new ObjectVersionPage(List.of(), List.of(), null, null));

        assertThat(tools.listObjectVersions(CONNECTION, BUCKET, KEY, null, null, null, null, null)
                        .note())
                .isNull();
    }
}
