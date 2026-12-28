package com.streamvessel.be.mcp.oauth;

import jakarta.servlet.http.HttpServletRequest;
import java.util.Map;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpHeaders;
import org.springframework.security.authentication.AuthenticationProvider;
import org.springframework.security.core.Authentication;
import org.springframework.security.oauth2.core.AuthorizationGrantType;
import org.springframework.security.oauth2.core.ClientAuthenticationMethod;
import org.springframework.security.oauth2.core.OAuth2AuthenticationException;
import org.springframework.security.oauth2.core.OAuth2ErrorCodes;
import org.springframework.security.oauth2.core.endpoint.OAuth2ParameterNames;
import org.springframework.security.oauth2.server.authorization.authentication.OAuth2ClientAuthenticationToken;
import org.springframework.security.oauth2.server.authorization.client.RegisteredClient;
import org.springframework.security.oauth2.server.authorization.client.RegisteredClientRepository;
import org.springframework.security.web.authentication.AuthenticationConverter;
import org.springframework.security.web.util.matcher.RequestMatcher;

/**
 * Lets a public client present a refresh token. The framework authenticates a public client only on
 * a PKCE code exchange, so a refresh from one would otherwise fail with {@code invalid_client}.
 */
final class PublicClientRefreshAuthentication {

    /**
     * Set on what {@link Converter} produces, so {@link Provider} handles only that and leaves the
     * framework's own public-client authentication, which demands a PKCE verifier, to the code grant.
     */
    static final String MARKER = "sv_public_refresh";

    private PublicClientRefreshAuthentication() {}

    /**
     * Only on the token endpoint: the client-authentication filter also guards introspection and
     * revocation, and a refresh grant type sent there must not authenticate a public client.
     */
    @RequiredArgsConstructor
    static final class Converter implements AuthenticationConverter {
        private final RequestMatcher tokenEndpoint;

        @Override
        public Authentication convert(HttpServletRequest request) {
            if (!tokenEndpoint.matches(request)
                    || !AuthorizationGrantType.REFRESH_TOKEN
                            .getValue()
                            .equals(request.getParameter(OAuth2ParameterNames.GRANT_TYPE))
                    || request.getHeader(HttpHeaders.AUTHORIZATION) != null
                    || request.getParameter(OAuth2ParameterNames.CLIENT_SECRET) != null) {
                return null;
            }
            String[] clientIds = request.getParameterValues(OAuth2ParameterNames.CLIENT_ID);
            if (clientIds == null || clientIds.length != 1 || clientIds[0].isBlank()) {
                throw new OAuth2AuthenticationException(OAuth2ErrorCodes.INVALID_REQUEST);
            }
            return new OAuth2ClientAuthenticationToken(
                    clientIds[0], ClientAuthenticationMethod.NONE, null, Map.of(MARKER, true));
        }
    }

    @RequiredArgsConstructor
    static final class Provider implements AuthenticationProvider {
        private final RegisteredClientRepository clients;

        @Override
        public Authentication authenticate(Authentication authentication) {
            OAuth2ClientAuthenticationToken token = (OAuth2ClientAuthenticationToken) authentication;
            if (!Boolean.TRUE.equals(token.getAdditionalParameters().get(MARKER))) {
                return null;
            }
            // Every client is public and may refresh: McpOAuthClients#shape makes it so on every read.
            RegisteredClient client = clients.findByClientId(String.valueOf(token.getPrincipal()));
            if (client == null) {
                throw new OAuth2AuthenticationException(OAuth2ErrorCodes.INVALID_CLIENT);
            }
            return new OAuth2ClientAuthenticationToken(client, ClientAuthenticationMethod.NONE, null);
        }

        @Override
        public boolean supports(Class<?> authentication) {
            return OAuth2ClientAuthenticationToken.class.isAssignableFrom(authentication);
        }
    }
}
