package com.streamvessel.be.mcp.transport;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

import com.streamvessel.be.mcp.token.McpAccessToken;
import com.streamvessel.be.mcp.token.McpScope;
import com.streamvessel.be.mcp.token.McpTokenService;
import jakarta.servlet.FilterChain;
import java.util.Optional;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.web.context.RequestAttributeSecurityContextRepository;
import org.springframework.security.web.context.SecurityContextRepository;

class McpTokenAuthenticationFilterTest {

    private final McpTokenService tokenService = mock(McpTokenService.class);
    private final SecurityContextRepository contextRepository = new RequestAttributeSecurityContextRepository();
    private final McpTokenAuthenticationFilter filter =
            new McpTokenAuthenticationFilter(tokenService, contextRepository);

    @AfterEach
    void clear() {
        SecurityContextHolder.clearContext();
    }

    @Test
    void aValidBearerTokenPopulatesTheContextWithUserIdAndScope() throws Exception {
        McpAccessToken token = new McpAccessToken();
        token.setUserId(42L);
        token.setFilePermissions(McpScope.WRITE.filePermissions());
        when(tokenService.verify("svmcp_good")).thenReturn(Optional.of(token));

        MockHttpServletRequest request = new MockHttpServletRequest("POST", "/mcp");
        request.addHeader("Authorization", "Bearer svmcp_good");
        FilterChain chain = mock(FilterChain.class);

        filter.doFilter(request, new MockHttpServletResponse(), chain);

        McpTokenAuthentication auth =
                (McpTokenAuthentication) SecurityContextHolder.getContext().getAuthentication();
        assertThat(auth.getUserId()).isEqualTo(42L);
        assertThat(auth.getFilePermissions()).isEqualTo(McpScope.WRITE.filePermissions());
        assertThat(auth.isAuthenticated()).isTrue();
        verify(chain).doFilter(any(), any());
    }

    /**
     * The holder is cleared at the end of the initial dispatch, so only what reached the
     * repository survives the servlet ASYNC dispatch that ends every streamable-HTTP tool call.
     */
    @Test
    void aValidBearerTokenIsSavedWhereTheAsyncDispatchCanReloadIt() throws Exception {
        McpAccessToken token = new McpAccessToken();
        token.setUserId(42L);
        token.setFilePermissions(McpScope.WRITE.filePermissions());
        when(tokenService.verify("svmcp_good")).thenReturn(Optional.of(token));

        MockHttpServletRequest request = new MockHttpServletRequest("POST", "/mcp");
        request.addHeader("Authorization", "Bearer svmcp_good");

        filter.doFilter(request, new MockHttpServletResponse(), mock(FilterChain.class));
        SecurityContextHolder.clearContext();

        McpTokenAuthentication reloaded = (McpTokenAuthentication)
                contextRepository.loadDeferredContext(request).get().getAuthentication();
        assertThat(reloaded.getUserId()).isEqualTo(42L);
    }

    /**
     * RFC 7235 §2.1: the scheme token is case-insensitive. Only the scheme word is — the token
     * itself, verified below, is passed through unchanged.
     */
    @Test
    void aLowercaseBearerSchemeWithAValidTokenPopulatesTheContext() throws Exception {
        McpAccessToken token = new McpAccessToken();
        token.setUserId(7L);
        token.setFilePermissions(McpScope.READ.filePermissions());
        when(tokenService.verify("svmcp_good")).thenReturn(Optional.of(token));

        MockHttpServletRequest request = new MockHttpServletRequest("POST", "/mcp");
        request.addHeader("Authorization", "bearer svmcp_good");
        FilterChain chain = mock(FilterChain.class);

        filter.doFilter(request, new MockHttpServletResponse(), chain);

        McpTokenAuthentication auth =
                (McpTokenAuthentication) SecurityContextHolder.getContext().getAuthentication();
        assertThat(auth.getUserId()).isEqualTo(7L);
        assertThat(auth.getFilePermissions()).isEqualTo(McpScope.READ.filePermissions());
        verify(chain).doFilter(any(), any());
    }

    @Test
    void anUnknownTokenLeavesTheContextEmpty() throws Exception {
        when(tokenService.verify(any())).thenReturn(Optional.empty());
        MockHttpServletRequest request = new MockHttpServletRequest("POST", "/mcp");
        request.addHeader("Authorization", "Bearer svmcp_bad");

        filter.doFilter(request, new MockHttpServletResponse(), mock(FilterChain.class));

        assertThat(SecurityContextHolder.getContext().getAuthentication()).isNull();
    }

    @Test
    void aMissingHeaderLeavesTheContextEmptyAndDoesNotCallTheService() throws Exception {
        filter.doFilter(
                new MockHttpServletRequest("POST", "/mcp"), new MockHttpServletResponse(), mock(FilterChain.class));

        assertThat(SecurityContextHolder.getContext().getAuthentication()).isNull();
        verify(tokenService, never()).verify(any());
    }

    @Test
    void aNonBearerAuthorizationHeaderIsIgnored() throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("POST", "/mcp");
        request.addHeader("Authorization", "Basic dXNlcjpwYXNz");

        filter.doFilter(request, new MockHttpServletResponse(), mock(FilterChain.class));

        assertThat(SecurityContextHolder.getContext().getAuthentication()).isNull();
        verify(tokenService, never()).verify(any());
    }

    /**
     * An empty bearer token must reach the service as "", never as null: McpTokenService.verify
     * hashes its argument and would NPE on null, so the filter's prefix guard is load-bearing.
     */
    @Test
    void anEmptyBearerTokenIsVerifiedAsEmptyStringAndLeavesTheContextEmpty() throws Exception {
        when(tokenService.verify("")).thenReturn(Optional.empty());
        MockHttpServletRequest request = new MockHttpServletRequest("POST", "/mcp");
        request.addHeader("Authorization", "Bearer ");
        FilterChain chain = mock(FilterChain.class);

        filter.doFilter(request, new MockHttpServletResponse(), chain);

        verify(tokenService).verify("");
        assertThat(SecurityContextHolder.getContext().getAuthentication()).isNull();
        verify(chain).doFilter(any(), any());
    }
}
