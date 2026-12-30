package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;

import com.streamvessel.be.mcp.token.McpScope;
import com.streamvessel.be.mcp.token.TokenScopes;
import com.streamvessel.be.mcp.transport.McpTokenAuthentication;
import com.streamvessel.be.owner.SignUpRule;
import com.streamvessel.be.security.UserSessionAuthentication;
import com.streamvessel.be.security.client.ClientTokenAuthentication;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.service.share.ConnectionShareService;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.web.server.ResponseStatusException;

/** Which callers may change what a credential reaches, and which may use the suggested place. */
class AuthServiceWebSessionTest {

    private final AuthService authService = new AuthService(
            mock(UserService.class),
            mock(S3ConnectionService.class),
            mock(S3ClientProvider.class),
            mock(ConnectionShareService.class),
            mock(SignUpRule.class));

    @AfterEach
    void clear() {
        SecurityContextHolder.clearContext();
    }

    @Test
    void theWebSessionPassesBoth() {
        signedInAs(UserSessionAuthentication.ofProviderIdentity(42L));

        assertThatCode(authService::requireWebSession).doesNotThrowAnyException();
        assertThatCode(authService::refuseMcpToken).doesNotThrowAnyException();
    }

    @Test
    void theExtensionsTokenIsRefusedAWebSessionButMayUseTheRest() {
        signedInAs(new ClientTokenAuthentication(42L, UUID.randomUUID()));

        assertForbidden(() -> authService.requireWebSession());
        assertThatCode(authService::refuseMcpToken).doesNotThrowAnyException();
    }

    @Test
    void anMcpTokenIsRefusedBoth() {
        signedInAs(new McpTokenAuthentication(
                42L, McpScope.FULL.filePermissions(), UUID.randomUUID(), TokenScopes.UNRESTRICTED));

        assertForbidden(() -> authService.requireWebSession());
        assertForbidden(() -> authService.refuseMcpToken());
    }

    private static void signedInAs(Authentication authentication) {
        SecurityContextHolder.getContext().setAuthentication(authentication);
    }

    private static void assertForbidden(Runnable call) {
        assertThatThrownBy(call::run)
                .isInstanceOf(ResponseStatusException.class)
                .extracting(e -> ((ResponseStatusException) e).getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);
    }
}
