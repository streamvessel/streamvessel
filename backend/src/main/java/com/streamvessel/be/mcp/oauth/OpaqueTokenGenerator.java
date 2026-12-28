package com.streamvessel.be.mcp.oauth;

import com.streamvessel.be.mcp.token.McpTokenService;
import com.streamvessel.be.util.Base64Url;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Instant;
import lombok.RequiredArgsConstructor;
import org.springframework.security.oauth2.core.OAuth2AccessToken;
import org.springframework.security.oauth2.core.OAuth2RefreshToken;
import org.springframework.security.oauth2.core.OAuth2Token;
import org.springframework.security.oauth2.server.authorization.OAuth2TokenType;
import org.springframework.security.oauth2.server.authorization.settings.TokenSettings;
import org.springframework.security.oauth2.server.authorization.token.OAuth2TokenContext;
import org.springframework.security.oauth2.server.authorization.token.OAuth2TokenGenerator;

/**
 * Opaque, prefixed tokens, and a refresh token for public clients too: the framework's own generator
 * issues none to a public client on the code grant. Lifetimes come from the client's token settings,
 * which {@link McpOAuthClients#shape} sets.
 */
@RequiredArgsConstructor
class OpaqueTokenGenerator implements OAuth2TokenGenerator<OAuth2Token> {

    static final String REFRESH_PREFIX = "svmcpr_";
    private static final SecureRandom RANDOM = new SecureRandom();

    private final Clock clock;

    @Override
    public OAuth2Token generate(OAuth2TokenContext context) {
        Instant now = clock.instant();
        TokenSettings settings = context.getRegisteredClient().getTokenSettings();
        if (OAuth2TokenType.ACCESS_TOKEN.equals(context.getTokenType())) {
            return new OAuth2AccessToken(
                    OAuth2AccessToken.TokenType.BEARER,
                    McpTokenService.OAUTH_ACCESS_PREFIX + secret(),
                    now,
                    now.plus(settings.getAccessTokenTimeToLive()),
                    context.getAuthorizedScopes());
        }
        if (OAuth2TokenType.REFRESH_TOKEN.equals(context.getTokenType())) {
            return new OAuth2RefreshToken(
                    REFRESH_PREFIX + secret(), now, now.plus(settings.getRefreshTokenTimeToLive()));
        }
        return null;
    }

    private static String secret() {
        byte[] bytes = new byte[32];
        RANDOM.nextBytes(bytes);
        return Base64Url.encode(bytes);
    }
}
