package com.streamvessel.be.security;

import jakarta.servlet.http.HttpSession;
import java.io.Serial;
import java.util.List;
import java.util.Optional;
import org.springframework.security.authentication.AbstractAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContext;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.web.context.HttpSessionSecurityContextRepository;

/**
 * The web session's authentication: the user id every request finds the account by, plus the
 * sign-in it came from.
 *
 * A Google, GitHub or email sign-in is kept as {@code signIn}, which supplies the name, principal,
 * authorities and details, so code reading those sees the original sign-in. An identity provider's
 * sign-in has none; its name is {@code user:<id>}, which no Google or GitHub id or email can equal.
 */
public final class UserSessionAuthentication extends AbstractAuthenticationToken {

    @Serial
    private static final long serialVersionUID = 1L;

    /** Held by email, client-token and identity-provider sessions. Google and GitHub keep their own. */
    public static final List<SimpleGrantedAuthority> USER_AUTHORITIES =
            List.of(new SimpleGrantedAuthority("ROLE_USER"));

    private final Long userId;
    private final Authentication signIn;

    private UserSessionAuthentication(Long userId, Authentication signIn) {
        super(signIn == null ? USER_AUTHORITIES : signIn.getAuthorities());
        if (userId == null) {
            throw new IllegalArgumentException("A session authentication needs the user id");
        }
        this.userId = userId;
        this.signIn = signIn;
        if (signIn != null) {
            setDetails(signIn.getDetails());
        }
        setAuthenticated(true);
    }

    /** A Google, GitHub or email sign-in, bound to its account. */
    public static UserSessionAuthentication of(Long userId, Authentication signIn) {
        if (signIn == null) {
            throw new IllegalArgumentException("Use ofProviderIdentity for a sign-in with no address");
        }
        return new UserSessionAuthentication(userId, signIn);
    }

    /** An identity provider's sign-in, resolved through {@code user_identities}. */
    public static UserSessionAuthentication ofProviderIdentity(Long userId) {
        return new UserSessionAuthentication(userId, null);
    }

    /**
     * Signs the session in as this user. Every sign-in binds its session this way; the caller has
     * already handled session fixation.
     */
    public void bindTo(HttpSession session) {
        SecurityContext context = SecurityContextHolder.createEmptyContext();
        context.setAuthentication(this);
        SecurityContextHolder.setContext(context);
        session.setAttribute(HttpSessionSecurityContextRepository.SPRING_SECURITY_CONTEXT_KEY, context);
    }

    public Long getUserId() {
        return userId;
    }

    public Optional<Authentication> signIn() {
        return Optional.ofNullable(signIn);
    }

    @Override
    public Object getCredentials() {
        return null;
    }

    @Override
    public Object getPrincipal() {
        return signIn == null ? userId : signIn.getPrincipal();
    }

    @Override
    public String getName() {
        return signIn == null ? "user:" + userId : signIn.getName();
    }
}
