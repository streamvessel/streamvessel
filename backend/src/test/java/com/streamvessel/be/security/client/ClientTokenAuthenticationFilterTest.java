package com.streamvessel.be.security.client;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

import jakarta.servlet.FilterChain;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.web.context.RequestAttributeSecurityContextRepository;
import org.springframework.security.web.context.SecurityContextRepository;

class ClientTokenAuthenticationFilterTest {

    private final ClientTokenService clientTokenService = mock(ClientTokenService.class);
    private final SecurityContextRepository contexts = new RequestAttributeSecurityContextRepository();
    private final ClientTokenAuthenticationFilter filter =
            new ClientTokenAuthenticationFilter(clientTokenService, contexts);

    @AfterEach
    void clear() {
        SecurityContextHolder.clearContext();
    }

    @Test
    void aValidBearerTokenPopulatesTheContextWithUserIdAndTokenId() throws Exception {
        UUID tokenId = UUID.randomUUID();
        ClientAccessToken token = new ClientAccessToken();
        token.setId(tokenId);
        token.setUserId(42L);
        when(clientTokenService.verify("svcs_good")).thenReturn(Optional.of(token));

        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/auth");
        request.addHeader("Authorization", "Bearer svcs_good");
        FilterChain chain = mock(FilterChain.class);

        filter.doFilter(request, new MockHttpServletResponse(), chain);

        ClientTokenAuthentication auth =
                (ClientTokenAuthentication) SecurityContextHolder.getContext().getAuthentication();
        assertThat(auth.getUserId()).isEqualTo(42L);
        assertThat(auth.getTokenId()).isEqualTo(tokenId);
        assertThat(auth.isAuthenticated()).isTrue();
        assertThat(contexts.containsContext(request))
                .as("kept for the async dispatch that ends a stream")
                .isTrue();
        verify(chain).doFilter(any(), any());
    }

    @Test
    void anUnknownTokenLeavesTheContextEmpty() throws Exception {
        when(clientTokenService.verify(any())).thenReturn(Optional.empty());
        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/auth");
        request.addHeader("Authorization", "Bearer svcs_bad");
        FilterChain chain = mock(FilterChain.class);

        filter.doFilter(request, new MockHttpServletResponse(), chain);

        assertThat(SecurityContextHolder.getContext().getAuthentication()).isNull();
        verify(chain).doFilter(any(), any());
    }

    @Test
    void aMissingHeaderLeavesTheContextEmptyAndDoesNotCallTheService() throws Exception {
        FilterChain chain = mock(FilterChain.class);

        filter.doFilter(new MockHttpServletRequest("GET", "/auth"), new MockHttpServletResponse(), chain);

        assertThat(SecurityContextHolder.getContext().getAuthentication()).isNull();
        verify(clientTokenService, never()).verify(any());
        verify(chain).doFilter(any(), any());
    }

    @Test
    void aNonBearerAuthorizationHeaderIsIgnored() throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/auth");
        request.addHeader("Authorization", "Basic dXNlcjpwYXNz");
        FilterChain chain = mock(FilterChain.class);

        filter.doFilter(request, new MockHttpServletResponse(), chain);

        assertThat(SecurityContextHolder.getContext().getAuthentication()).isNull();
        verify(clientTokenService, never()).verify(any());
        verify(chain).doFilter(any(), any());
    }

    /**
     * BearerClientTokenMatcher.extractToken requires the svcs_ prefix, so an MCP token never
     * reaches verify() even though the scheme matches.
     */
    @Test
    void anMcpTokenPrefixIsIgnoredWithoutCallingTheService() throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/auth");
        request.addHeader("Authorization", "Bearer svmcp_good");
        FilterChain chain = mock(FilterChain.class);

        filter.doFilter(request, new MockHttpServletResponse(), chain);

        assertThat(SecurityContextHolder.getContext().getAuthentication()).isNull();
        verify(clientTokenService, never()).verify(any());
        verify(chain).doFilter(any(), any());
    }
}
