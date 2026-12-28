package com.streamvessel.be.mcp.oauth;

import com.streamvessel.be.mcp.token.McpAccessToken;
import com.streamvessel.be.mcp.token.McpOAuthGrants;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;

@Component
@Profile("server")
@RequiredArgsConstructor
class McpOAuthGrantStore implements McpOAuthGrants {

    private final McpOAuthAuthorizationRepository authorizations;
    private final McpOAuthSpentRefreshRepository spentRefreshTokens;

    @Override
    public Optional<McpAccessToken> grantOfAccessToken(String hash, Instant now) {
        return authorizations.findGrantByAccessHash(hash, now);
    }

    @Override
    public void forget(UUID grantId) {
        authorizations.deleteByGrant(grantId);
        spentRefreshTokens.deleteByGrant(grantId);
    }
}
