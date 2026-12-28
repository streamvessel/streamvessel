package com.streamvessel.be.security;

import com.streamvessel.be.security.client.ClientTokenAuthentication;
import jakarta.servlet.http.HttpSession;
import java.util.Optional;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContext;
import org.springframework.security.web.context.HttpSessionSecurityContextRepository;

/** The user id an authentication carries, which is how a request finds its account. */
public final class SignedInUser {

    private SignedInUser() {}

    /** The user id a web session is signed in as, if any. */
    public static Optional<Long> idOf(HttpSession session) {
        return session != null
                        && session.getAttribute(HttpSessionSecurityContextRepository.SPRING_SECURITY_CONTEXT_KEY)
                                instanceof SecurityContext context
                ? idOf(context.getAuthentication())
                : Optional.empty();
    }

    /** The user id the authentication carries, if any. */
    public static Optional<Long> idOf(Authentication authentication) {
        if (authentication instanceof UserSessionAuthentication session) {
            return Optional.of(session.getUserId());
        }
        if (authentication instanceof ClientTokenAuthentication clientToken) {
            return Optional.ofNullable(clientToken.getUserId());
        }
        return Optional.empty();
    }

    /** Whether anyone is signed in, including a user with no email. */
    public static boolean isSignedIn(Authentication authentication) {
        return idOf(authentication).isPresent()
                || PrincipalEmail.of(authentication).isPresent();
    }
}
