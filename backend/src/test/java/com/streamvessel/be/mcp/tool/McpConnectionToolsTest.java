package com.streamvessel.be.mcp.tool;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.streamvessel.be.mcp.McpCallContext;
import com.streamvessel.be.mcp.McpTestAccess;
import com.streamvessel.be.mcp.McpTestSecurityContext;
import com.streamvessel.be.mcp.McpToolException;
import com.streamvessel.be.mcp.dto.McpConnection;
import com.streamvessel.be.mcp.token.FilePermission;
import com.streamvessel.be.mcp.token.FilePermissions;
import com.streamvessel.be.mcp.token.McpScope;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.HistoryAccess;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.UserService;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.ConnectionShareService;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.share.ShareScope;
import com.streamvessel.be.service.share.SharedConnection;
import com.streamvessel.be.service.storage.StorageException;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.security.core.context.SecurityContextHolder;

@ExtendWith(MockitoExtension.class)
class McpConnectionToolsTest {

    private static final UUID CONNECTION = UUID.fromString("11111111-2222-3333-4444-555555555555");

    @Mock
    private S3ConnectionService s3ConnectionService;

    @Mock
    private UserService userService;

    @Mock
    private ConnectionShareService connectionShareService;

    @Mock
    private S3ClientProvider s3ClientProvider;

    private McpConnectionTools tools;

    @BeforeEach
    void setUp() {
        tools = new McpConnectionTools(
                new McpCallContext(userService, connectionShareService, s3ClientProvider),
                s3ConnectionService,
                connectionShareService);
    }

    @AfterEach
    void clear() {
        SecurityContextHolder.clearContext();
    }

    @Test
    void theScopeGateRunsBeforeTheRepositoryIsTouched() {
        assertThatThrownBy(tools::listConnections).isInstanceOf(McpToolException.class);

        verifyNoInteractions(s3ConnectionService, userService, connectionShareService);
    }

    /**
     * That the three exposed fields are read off the right entity. It does <em>not</em> prove the
     * credentials are gone — asserting three values says nothing about a fourth. The guard against
     * a credential reaching the model is {@link McpToolReturnTypeTest}, which walks the return type.
     */
    @Test
    void connectionsAreMappedToTheCredentialFreeDto() {
        User user = authenticateAs(42L);
        when(s3ConnectionService.getConnections(42L)).thenReturn(List.of(entity()));
        when(connectionShareService.findReceived(user)).thenReturn(List.of());

        assertThat(tools.listConnections()).singleElement().satisfies(connection -> {
            assertThat(connection.id()).isEqualTo(CONNECTION);
            assertThat(connection.name()).isEqualTo("my-minio");
            assertThat(connection.endpoint()).isEqualTo("https://s3.example.invalid");
            assertThat(connection.owned()).isTrue();
            assertThat(connection.ownerEmail()).isNull();
        });
    }

    /**
     * A connection shared with the caller is listed alongside their own, and says so. Not opt-in
     * the way REST's {@code ?include=shared} is: an agent has no query parameter, and a tool
     * argument it must know to pass is one it will not pass.
     */
    @Test
    void connectionsSharedWithTheCallerAreListedAndMarkedAsShared() {
        User user = authenticateAs(42L);
        S3ConnectionEntity shared = entity();
        shared.setUserId(99L);
        when(s3ConnectionService.getConnections(42L)).thenReturn(List.of());
        when(connectionShareService.findReceived(user))
                .thenReturn(List.of(new SharedConnection(
                        shared,
                        "owner@example.invalid",
                        List.of(),
                        new Grant(List.of(new ShareScope("bucket", "logs/", SharePermission.READ))))));

        assertThat(tools.listConnections()).singleElement().satisfies(connection -> {
            assertThat(connection.owned()).isFalse();
            assertThat(connection.ownerEmail()).isEqualTo("owner@example.invalid");
            assertThat(connection.allowed()).containsExactly("LIST", "OPEN");
            assertThat(connection.bucketPath()).isEqualTo("bucket/logs/");
        });
    }

    /** HISTORY and PURGE are listed where the key and the share both hold them, and only there. */
    @Test
    void historyIsListedWhereTheKeyAndTheShareBothHoldIt() {
        McpTestSecurityContext.authenticate(
                42L, FilePermissions.of(FilePermission.LIST, FilePermission.OPEN, FilePermission.HISTORY));
        User user = McpTestAccess.userResolvedBy(userService, 42L);
        S3ConnectionEntity shared = entity();
        shared.setUserId(99L);
        S3ConnectionEntity own = entity();
        own.setId(UUID.randomUUID());
        when(s3ConnectionService.getConnections(42L)).thenReturn(List.of(own));
        when(connectionShareService.findReceived(user))
                .thenReturn(List.of(new SharedConnection(
                        shared,
                        "owner@example.invalid",
                        List.of(),
                        new Grant(List.of(new ShareScope("bucket", "", SharePermission.FULL, HistoryAccess.NONE))))));

        List<McpConnection> listed = tools.listConnections();

        assertThat(listed.get(0).allowed()).containsExactly("LIST", "OPEN", "HISTORY");
        assertThat(listed.get(1).allowed()).containsExactly("LIST", "OPEN");
    }

    /**
     * Absent rather than listed as an entry every call then refuses — the rule an inert share
     * already follows, and the one that keeps this listing the whole answer to what the token
     * reaches.
     */
    @Test
    void aConnectionWithNoObjectStorageIsNotListed() {
        User user = authenticateAs(42L);
        S3ConnectionEntity github = entity();
        github.setConnector(Connector.GITHUB);
        when(s3ConnectionService.getConnections(42L)).thenReturn(List.of(github));
        when(connectionShareService.findReceived(user)).thenReturn(List.of());

        assertThat(tools.listConnections()).isEmpty();
    }

    @Test
    void anEntrySaysWhichStorageItIsAndWhatIsDifferentThere() {
        User user = authenticateAs(42L);
        S3ConnectionEntity azure = entity();
        azure.setConnector(Connector.AZURE);
        when(s3ConnectionService.getConnections(42L)).thenReturn(List.of(entity(), azure));
        when(connectionShareService.findReceived(user)).thenReturn(List.of());

        assertThat(tools.listConnections())
                .satisfiesExactly(
                        s3 -> {
                            assertThat(s3.storageType()).isEqualTo("s3");
                            assertThat(s3.limits()).isNull();
                        },
                        listed -> {
                            assertThat(listed.storageType()).isEqualTo("azure");
                            assertThat(listed.limits()).contains("container", "access tier");
                            assertThat(listed.endpoint()).isEqualTo("https://s3.example.invalid");
                        });
    }

    /** Azure's endpoint names the owner's account. */
    @Test
    void theOwnersEndpointOfASharedAzureConnectionIsWithheld() {
        User user = authenticateAs(42L);
        S3ConnectionEntity shared = entity();
        shared.setUserId(99L);
        shared.setConnector(Connector.AZURE);
        when(s3ConnectionService.getConnections(42L)).thenReturn(List.of());
        when(connectionShareService.findReceived(user))
                .thenReturn(List.of(new SharedConnection(
                        shared,
                        "owner@example.invalid",
                        List.of(),
                        new Grant(List.of(new ShareScope("bucket", "logs/", SharePermission.READ))))));

        assertThat(tools.listConnections()).singleElement().satisfies(connection -> {
            assertThat(connection.endpoint()).isNull();
            assertThat(connection.storageType()).isEqualTo("azure");
        });
    }

    @Test
    void aBucketListingFailureBecomesAToolErrorCarryingTheS3ErrorCode() {
        S3ConnectionEntity connection = entity();
        McpTestAccess.asOwner(userService, connectionShareService, 42L, connection);
        authenticate(42L);
        when(s3ConnectionService.getAccessibleBuckets(any(ConnectionAccess.class)))
                .thenThrow(StorageException.service("AccessDenied", 403, "Access Denied", null));

        assertThatThrownBy(() -> tools.listBuckets(CONNECTION))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("AccessDenied");
    }

    /** A pool timeout or other DB-layer failure on this entry-point tool must come back as the
     *  same curated, cause-free text every other tool gives an unmapped failure. */
    @Test
    void aDbLayerFailureBecomesACuratedToolErrorRatherThanTheRawExceptionText() {
        authenticateAs(42L);
        when(s3ConnectionService.getConnections(42L))
                .thenThrow(new DataAccessResourceFailureException(
                        "HikariPool-1 - Connection is not available, request timed out after 1000ms"));

        assertThatThrownBy(tools::listConnections)
                .isInstanceOf(McpToolException.class)
                .hasMessage("The request could not be completed.")
                .hasMessageNotContaining("HikariPool")
                .hasMessageNotContaining("Connection is not available")
                .hasNoCause();
    }

    private static S3ConnectionEntity entity() {
        S3ConnectionEntity entity = new S3ConnectionEntity();
        entity.setId(CONNECTION);
        entity.setUserId(42L);
        entity.setConnectionName("my-minio");
        entity.setServiceEndpoint("https://s3.example.invalid");
        entity.setAccessKey("AKIAEXAMPLE");
        entity.setSecretKey("ciphertext");
        entity.setSalt("deadbeef");
        return entity;
    }

    private User authenticateAs(Long userId) {
        authenticate(userId);
        return McpTestAccess.userResolvedBy(userService, userId);
    }

    private static void authenticate(Long userId) {
        McpTestSecurityContext.authenticate(userId, McpScope.READ);
    }
}
