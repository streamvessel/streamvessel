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
import com.streamvessel.be.mcp.ToolCaller;
import com.streamvessel.be.mcp.token.McpAutomationPermission;
import com.streamvessel.be.mcp.token.McpScope;
import com.streamvessel.be.mcp.token.McpTokenKind;
import com.streamvessel.be.mcp.token.TokenScopes;
import com.streamvessel.be.mcp.transport.McpTokenCaller;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.UserService;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.ConnectionShareService;
import com.streamvessel.be.service.storage.FileOperation;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.security.core.context.SecurityContextHolder;

/** A tool called with an explicit caller answers for that caller, whatever the thread holds. */
@ExtendWith(MockitoExtension.class)
class ExplicitToolCallerTest {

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
    void aToolRunsForAnExplicitCallerWithNothingInTheSecurityContext() {
        McpTestAccess.asOwner(userService, connectionShareService, 42L, connection());
        when(s3ConnectionService.getAccessibleBuckets(any(ConnectionAccess.class)))
                .thenReturn(List.of("photos"));

        assertThat(SecurityContextHolder.getContext().getAuthentication()).isNull();
        assertThat(tools.listBuckets(caller(42L, McpScope.READ), CONNECTION)).containsExactly("photos");
    }

    @Test
    void theExplicitCallerDecidesEvenWhenTheThreadHoldsAnotherToken() {
        McpTestSecurityContext.authenticate(7L, McpScope.FULL);

        assertThatThrownBy(() -> tools.listBuckets(null, CONNECTION))
                .isInstanceOf(McpToolException.class)
                .hasMessage("Not authenticated.");
        verifyNoInteractions(userService, connectionShareService, s3ConnectionService);
    }

    @Test
    void aMissingPermissionIsRefusedInTheCallersOwnWords() {
        McpCallContext context = new McpCallContext(userService, connectionShareService, s3ClientProvider);

        assertThatThrownBy(() -> context.requireOperations(caller(42L, McpScope.READ), Set.of(FileOperation.DELETE)))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("This token was not given");
    }

    private static ToolCaller caller(Long userId, McpScope preset) {
        return new McpTokenCaller(
                userId,
                preset.filePermissions(),
                UUID.randomUUID(),
                TokenScopes.UNRESTRICTED,
                false,
                McpTokenKind.PERSONAL,
                McpAutomationPermission.NONE,
                "agent");
    }

    private static S3ConnectionEntity connection() {
        S3ConnectionEntity entity = new S3ConnectionEntity();
        entity.setId(CONNECTION);
        entity.setUserId(42L);
        entity.setConnectionName("my-minio");
        entity.setServiceEndpoint("https://s3.example.invalid");
        return entity;
    }
}
