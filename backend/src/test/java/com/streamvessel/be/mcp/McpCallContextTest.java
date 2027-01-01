package com.streamvessel.be.mcp;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anySet;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

import com.streamvessel.be.mcp.token.FilePermission;
import com.streamvessel.be.mcp.token.FilePermissions;
import com.streamvessel.be.mcp.token.McpAutomationPermission;
import com.streamvessel.be.mcp.token.McpScope;
import com.streamvessel.be.mcp.token.McpTokenKind;
import com.streamvessel.be.mcp.token.TokenScopes;
import com.streamvessel.be.mcp.transport.McpTokenAuthentication;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.UserService;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.ConnectionShareService;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.share.ShareScope;
import com.streamvessel.be.service.storage.FileOperation;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.web.server.ResponseStatusException;

class McpCallContextTest {

    private static final UUID CONNECTION = UUID.fromString("11111111-2222-3333-4444-555555555555");

    private final UserService userService = mock(UserService.class);
    private final ConnectionShareService connectionShareService = mock(ConnectionShareService.class);
    private final S3ClientProvider s3ClientProvider = mock(S3ClientProvider.class);
    // Carries its id: a token's scope is keyed by connection id, so an id-less fixture would be
    // outside every scope and every resolution would 404.
    private final S3ConnectionEntity connection = connectionEntity();

    private static S3ConnectionEntity connectionEntity() {
        S3ConnectionEntity entity = new S3ConnectionEntity();
        entity.setId(CONNECTION);
        return entity;
    }

    private final StorageGateway gateway = mock(StorageGateway.class);

    private final McpCallContext context = new McpCallContext(userService, connectionShareService, s3ClientProvider);

    @AfterEach
    void clear() {
        SecurityContextHolder.clearContext();
    }

    @Test
    void requireOperationsReturnsTheUserIdWhenTheTokenAllowsThem() {
        authenticate(42L, McpScope.FULL);

        assertThat(context.requireOperations(Set.of(FileOperation.WRITE, FileOperation.REPLACE)))
                .isEqualTo(42L);
    }

    @Test
    void requireOperationsNamesThePermissionsTheTokenLacks() {
        authenticate(42L, McpScope.READ);

        assertThatThrownBy(() -> context.requireOperations(Set.of(FileOperation.DELETE)))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("\"Replace and delete\"")
                .hasMessageContaining("MCP access page");
    }

    /** Overwriting needs both Write and Replace and delete; a write-only token is told it lacks the second. */
    @Test
    void replacingNeedsReplaceAndDeleteBesideWrite() {
        authenticate(42L, FilePermissions.of(FilePermission.WRITE));

        assertThatThrownBy(() -> context.requireOperations(Set.of(FileOperation.WRITE, FileOperation.REPLACE)))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("\"Replace and delete\"")
                .hasMessageNotContaining("\"Write files\"");
    }

    /** No permission includes another: a token holding only Replace and delete may not list or open. */
    @Test
    void noPermissionIncludesAnother() {
        authenticate(42L, FilePermissions.of(FilePermission.REPLACE_AND_DELETE));

        assertThat(context.requireOperations(Set.of(FileOperation.DELETE))).isEqualTo(42L);
        assertThatThrownBy(() -> context.requireOperations(Set.of(FileOperation.LIST)))
                .hasMessageContaining("\"List files\"");
        assertThatThrownBy(() -> context.requireOperations(Set.of(FileOperation.OPEN)))
                .hasMessageContaining("\"Open files\"");
        assertThatThrownBy(() -> context.requireOperations(Set.of(FileOperation.WRITE)))
                .hasMessageContaining("\"Write files\"");
    }

    /** The calls that name only where a token may go need no file permission at all. */
    @Test
    void anEmptySetAsksOnlyThatATokenIsCalling() {
        authenticate(42L, FilePermissions.of(FilePermission.WRITE));

        assertThat(context.requireOperations(Set.of())).isEqualTo(42L);
    }

    private static void signedInWithAutomations(McpScope tier, McpAutomationPermission automations) {
        var security = SecurityContextHolder.createEmptyContext();
        security.setAuthentication(new McpTokenAuthentication(
                5L,
                tier.filePermissions(),
                UUID.randomUUID(),
                TokenScopes.UNRESTRICTED,
                false,
                McpTokenKind.PERSONAL,
                automations,
                null));
        SecurityContextHolder.setContext(security);
    }

    /** The automations permission is its own ladder: FULL files grants none of it. */
    @Test
    void aFileTierNeverGrantsTheAutomationsPermission() {
        signedInWithAutomations(McpScope.FULL, McpAutomationPermission.NONE);

        assertThat(context.allowsAutomations(McpAutomationPermission.VIEW)).isFalse();
    }

    @Test
    void viewReadsAndOnlyManageChanges() {
        signedInWithAutomations(McpScope.READ, McpAutomationPermission.VIEW);

        assertThat(context.allowsAutomations(McpAutomationPermission.VIEW)).isTrue();
        assertThat(context.allowsAutomations(McpAutomationPermission.MANAGE)).isFalse();

        signedInWithAutomations(McpScope.READ, McpAutomationPermission.MANAGE);
        assertThat(context.allowsAutomations(McpAutomationPermission.MANAGE)).isTrue();
    }

    /**
     * The user of an OAuth connection never handled a token, so the refusal sends them to reconnect
     * and allow more rather than after a token that does not exist.
     */
    @Test
    void anOAuthConnectionWithoutThePermissionIsToldToReconnect() {
        var security = SecurityContextHolder.createEmptyContext();
        security.setAuthentication(new McpTokenAuthentication(
                5L,
                McpScope.READ.filePermissions(),
                UUID.randomUUID(),
                TokenScopes.UNRESTRICTED,
                false,
                McpTokenKind.OAUTH,
                McpAutomationPermission.NONE,
                null));
        SecurityContextHolder.setContext(security);

        assertThatThrownBy(() -> context.requireOperations(Set.of(FileOperation.WRITE)))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("was not allowed \"Write files\"")
                .hasMessageContaining("Reconnect StreamVessel")
                .hasMessageNotContaining("token");
    }

    @Test
    void requireOperationsRejectsAnUnauthenticatedCall() {
        assertThatThrownBy(() -> context.requireOperations(Set.of())).isInstanceOf(McpToolException.class);
    }

    /** Write means create only: a key that held the old WRITE tier may not overwrite either. */
    @Test
    void aKeyFromTheOldWriteTierMayNotReplace() {
        authenticate(7L, McpScope.WRITE.filePermissions());

        assertThat(context.requireOperations(Set.of(FileOperation.WRITE))).isEqualTo(7L);
        assertThatThrownBy(() -> context.requireOperations(Set.of(FileOperation.WRITE, FileOperation.REPLACE)))
                .hasMessageContaining("\"Replace and delete\"");
    }

    /** The token's permissions are refused before the connection row is read, whichever shape asks. */
    @Test
    void authorizeRejectsTheOperationsBeforeTouchingTheConnection() {
        authenticate(42L, McpScope.READ);

        assertThatThrownBy(() -> context.authorize(Set.of(FileOperation.WRITE), CONNECTION, "bucket"))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("Write files");
        assertThatThrownBy(() -> context.authorize(Set.of(FileOperation.WRITE), CONNECTION))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("Write files");

        verifyNoInteractions(userService, connectionShareService, s3ClientProvider);
    }

    /**
     * A connection the token was not scoped to must be indistinguishable from one that does not
     * exist. A 403 here would confirm it exists, and turn list_connections into a partial answer.
     */
    @Test
    void aConnectionOutsideTheTokensScopeIsNotFoundRatherThanForbidden() {
        McpTestAccess.asOwner(userService, connectionShareService, 42L, connection);
        authenticateScopedTo(UUID.randomUUID(), "", "");

        assertThatThrownBy(() -> context.authorize(Set.of(FileOperation.LIST), CONNECTION))
                .isInstanceOf(ResponseStatusException.class)
                .satisfies(e -> assertThat(
                                ((ResponseStatusException) e).getStatusCode().value())
                        .isEqualTo(404));

        verifyNoInteractions(s3ClientProvider);
        verify(connectionShareService, never()).resolveAccess(any(User.class), any(UUID.class));
    }

    @Test
    void aTokenScopedToAConnectionStillReachesIt() {
        McpTestAccess.asOwner(userService, connectionShareService, 42L, connection);
        authenticateScopedTo(CONNECTION, "b", "logs/");

        assertThat(context.authorize(Set.of(FileOperation.LIST), CONNECTION).connection())
                .isSameAs(connection);
    }

    /**
     * What this component owes the factory: the token's own scope for this connection. Composing
     * it with the connection's and deciding whether to wrap is the factory's job, covered by
     * {@code S3ClientProviderScopeTest}.
     */
    @Test
    void theTokensScopeIsWhatTheGatewayIsBuiltWith() {
        McpTestAccess.asOwner(userService, connectionShareService, 42L, connection);
        authenticateScopedTo(CONNECTION, "b", "logs/");

        context.authorize(Set.of(FileOperation.LIST), CONNECTION, "b");

        ArgumentCaptor<Grant> passed = ArgumentCaptor.forClass(Grant.class);
        verify(s3ClientProvider).getStorageGateway(any(ConnectionAccess.class), passed.capture(), anySet(), eq("b"));
        assertThat(passed.getValue().scopes()).containsExactly(ShareScope.place("b", "logs/"));
    }

    /** Composition, not replacement: a token scoped somewhere its connection does not reach ends
     *  up granting nothing rather than widening back out to the token's own scope. */
    @Test
    void aTokenScopedOutsideTheConnectionsOwnScopeGrantsNothing() {
        connection.setBucketPath("b/live/");
        McpTestAccess.asOwner(userService, connectionShareService, 42L, connection);
        authenticateScopedTo(CONNECTION, "b", "archive/");

        assertThat(context.effectiveGrant(ConnectionAccess.asOwner(connection)).isEmpty())
                .isTrue();
    }

    /**
     * A token scoped where its connection no longer reaches is dropped from the listing, so a
     * direct call on it must 404 too — a 403 would confirm the connection exists.
     */
    @Test
    void aTokenScopedOutsideTheConnectionIsNotFoundRatherThanForbidden() {
        connection.setBucketPath("b/live/");
        McpTestAccess.asOwner(userService, connectionShareService, 42L, connection);
        authenticateScopedTo(CONNECTION, "b", "archive/");

        assertThatThrownBy(() -> context.authorize(Set.of(FileOperation.LIST), CONNECTION))
                .isInstanceOf(ResponseStatusException.class)
                .satisfies(e -> assertThat(
                                ((ResponseStatusException) e).getStatusCode().value())
                        .isEqualTo(404));
    }

    @Test
    void anAzureConnectionIsReachedAsAnS3OneIs() {
        connection.setConnector(Connector.AZURE);
        ownsTheConnection();
        authenticate(42L, McpScope.READ);

        assertThat(context.reaches(ConnectionAccess.asOwner(connection))).isTrue();
        assertThat(context.authorize(Set.of(FileOperation.LIST), CONNECTION).connection())
                .isSameAs(connection);
    }

    /**
     * Every tool here works on objects in buckets, so a connection of another connector is not one
     * this token reaches — the same answer the listing has to give, since the two ask one question.
     */
    @Test
    void aConnectionWithNoObjectStorageIsNotReached() {
        connection.setConnector(Connector.GITHUB);

        authenticate(42L, McpScope.READ);

        assertThat(context.reaches(ConnectionAccess.asOwner(connection))).isFalse();
    }

    /**
     * Its own words, not a status. The MCP layer echoes a reason only for a 404 and flattens every
     * other status to "the request could not be completed", which tells a model nothing and invites
     * it to retry the identical call.
     */
    @Test
    void aCallOnAConnectionWithNoObjectStorageIsRefusedInWordsNamingTheConnector() {
        connection.setConnector(Connector.GITHUB);
        ownsTheConnection();
        authenticate(42L, McpScope.READ);

        assertThatThrownBy(() -> context.authorize(Set.of(FileOperation.LIST), CONNECTION))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("github")
                .hasMessageContaining("retrying will not help");
        verifyNoInteractions(s3ClientProvider);
    }

    /** One row read per call. */
    @Test
    void authorizeResolvesTheConnectionRowOnce() {
        authenticate(42L, McpScope.FULL);
        ownsTheConnection();

        context.authorize(Set.of(FileOperation.WRITE), CONNECTION, "listed");

        verify(connectionShareService).resolveAccess(any(User.class), any(UUID.class));
    }

    /** A token restricted to {@code CONNECTION}, rooted at {@code bucket/prefix}. */
    private void authenticateScopedTo(UUID connectionId, String bucket, String prefix) {
        McpTestSecurityContext.authenticate(
                42L,
                McpScope.FULL.filePermissions(),
                TokenScopes.of(List.of(McpTestAccess.scope(connectionId, bucket, prefix))));
    }

    private void ownsTheConnection() {
        McpTestAccess.asOwner(userService, connectionShareService, 42L, connection);
    }

    private void authenticate(Long userId, McpScope preset) {
        McpTestSecurityContext.authenticate(userId, preset);
    }

    private void authenticate(Long userId, FilePermissions filePermissions) {
        McpTestSecurityContext.authenticate(userId, filePermissions);
    }
}
