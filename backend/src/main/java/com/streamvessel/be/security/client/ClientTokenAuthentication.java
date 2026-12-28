package com.streamvessel.be.security.client;

import com.streamvessel.be.security.UserSessionAuthentication;
import java.util.UUID;
import lombok.Getter;
import org.springframework.security.authentication.AbstractAuthenticationToken;

/**
 * Authenticated packaged client: the user id and the token's row id, never the credential. The
 * principal is the user id rather than the email because uq_users_email is case-sensitive while
 * lookups are case-insensitive, so an email principal can resolve to a different account.
 */
@Getter
public class ClientTokenAuthentication extends AbstractAuthenticationToken {

    private final Long userId;
    private final UUID tokenId;

    public ClientTokenAuthentication(Long userId, UUID tokenId) {
        super(UserSessionAuthentication.USER_AUTHORITIES);
        this.userId = userId;
        this.tokenId = tokenId;
        setAuthenticated(true);
    }

    @Override
    public Object getCredentials() {
        return null;
    }

    @Override
    public Object getPrincipal() {
        return userId;
    }
}
