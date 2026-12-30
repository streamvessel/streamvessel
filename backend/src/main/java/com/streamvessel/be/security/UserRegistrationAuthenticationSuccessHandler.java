package com.streamvessel.be.security;

import com.streamvessel.be.owner.SignUpClosedException;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.security.client.ClientAuthCodeService;
import com.streamvessel.be.security.client.ClientCallbacks;
import com.streamvessel.be.service.AuthService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.servlet.http.HttpSession;
import java.io.IOException;
import java.util.Optional;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.security.core.Authentication;
import org.springframework.security.oauth2.client.authentication.OAuth2AuthenticationToken;
import org.springframework.security.web.authentication.SimpleUrlAuthenticationSuccessHandler;
import org.springframework.stereotype.Component;

@Component
@Slf4j
public class UserRegistrationAuthenticationSuccessHandler extends SimpleUrlAuthenticationSuccessHandler {

    private final AuthService authService;
    private final ClientAuthCodeService clientAuthCodeService;
    private final ClientCallbacks clientCallbacks;
    private final String frontEndAppPath;

    public UserRegistrationAuthenticationSuccessHandler(
            AuthService authService,
            ClientAuthCodeService clientAuthCodeService,
            ClientCallbacks clientCallbacks,
            @Value("${app.front-end.app-path}") String frontEndAppPath) {
        this.authService = authService;
        this.clientAuthCodeService = clientAuthCodeService;
        this.clientCallbacks = clientCallbacks;
        this.frontEndAppPath = frontEndAppPath;
    }

    @Override
    public void onAuthenticationSuccess(
            HttpServletRequest request, HttpServletResponse response, Authentication authentication)
            throws IOException {
        // Before the packaged-client branch, which may end this session.
        Long signedInUserId;
        try {
            signedInUserId =
                    authentication instanceof OAuth2AuthenticationToken ? signIn(authentication, request) : null;
        } catch (SignUpClosedException e) {
            refuseSignUp(request, response);
            return;
        }

        // Decoded once and threaded through both branches: decoding again below would warn a
        // second time about the same malformed state.
        Optional<StateWithRedirectURI> carried = RedirectStateCodec.decode(request.getParameter("state"));

        response.sendRedirect(carried.filter(StateWithRedirectURI::isPackagedClient)
                .flatMap(state -> packagedClientTarget(state, request, authentication, signedInUserId))
                .orElseGet(() -> resolveTarget(carried)));
    }

    /**
     * Hands the completed login back to a packaged client as a one-shot code.
     *
     * Kept separate from {@link #resolveTarget} rather than widening it: that one refuses every
     * absolute URL through {@link SafeRedirect}, which is the guard the web login needs and exactly
     * what a chromiumapp.org callback is not.
     *
     * Empty falls back to the web app path, which the client sees as a sign-in that produced no
     * code. There is deliberately no error parameter: such a branch would have to build a URL out
     * of the very input that just failed validation.
     */
    private Optional<String> packagedClientTarget(
            StateWithRedirectURI carried, HttpServletRequest request, Authentication authentication, Long userId) {
        // First, and whatever is decided below: this flow borrowed the browser's session, and a
        // refusal that left an authenticated one behind would be the silent web-app login the
        // session rule exists to prevent.
        endBorrowedSession(request, carried, authentication);

        // The resolver refuses an unallowlisted callback up front, so one arriving here means a
        // forged state. Resolving again is also what keeps the redirect built from configuration.
        Optional<String> callback = clientCallbacks.resolve(carried.clientCallback());
        if (callback.isEmpty()) {
            log.warn(
                    "Refusing to hand a login to unallowlisted callback '{}'",
                    SafeRedirect.forLog(carried.clientCallback()));
            return Optional.empty();
        }

        if (userId == null) {
            log.warn("Packaged-client login completed with no resolvable user; no code issued");
            return Optional.empty();
        }

        String code = clientAuthCodeService.mint(userId, carried.codeChallenge());
        // Base64URL output, so nothing here needs escaping — and nothing else is appended.
        return Optional.of(callback.get() + "?code=" + code);
    }

    /** The session goes too: Spring has already stored the provider's sign-in there. */
    private static void refuseSignUp(HttpServletRequest request, HttpServletResponse response) throws IOException {
        HttpSession session = request.getSession(false);
        if (session != null) {
            session.invalidate();
        }
        log.info("Sign-up refused: this server does not accept new accounts");
        boolean packaged = RedirectStateCodec.decode(request.getParameter("state"))
                .map(StateWithRedirectURI::isPackagedClient)
                .orElse(false);
        // As LoggingLoginFailureHandler: the web app must not open in a packaged client's window.
        response.sendRedirect(
                packaged
                        ? request.getContextPath() + "/login?error"
                        : LoggingLoginFailureHandler.TARGET + "&signInError=" + SignUpClosedException.ERROR_CODE);
    }

    /**
     * Finds or registers the account and binds its id to the session. Spring has already rotated
     * the session against fixation.
     */
    private Long signIn(Authentication authentication, HttpServletRequest request) {
        User user = authService.processOAuth2Login(authentication);
        if (user == null) {
            return null;
        }
        UserSessionAuthentication.of(user.getId(), authentication).bindTo(request.getSession());
        return user.getId();
    }

    /**
     * The session survives only where it already belonged to this same person. Both unconditional
     * answers are wrong, in opposite directions — see "The session the auth window borrows" in
     * docs/design-notes/client-token-auth.md.
     */
    private static void endBorrowedSession(
            HttpServletRequest request, StateWithRedirectURI carried, Authentication authentication) {
        HttpSession session = request.getSession(false);
        if (session == null) {
            return;
        }
        if (PrincipalFingerprint.sameAs(carried.priorPrincipal(), authentication)) {
            return;
        }
        session.invalidate();
    }

    private String resolveTarget(Optional<StateWithRedirectURI> carried) {
        // Most logins carry no custom redirect (Spring's own state), so this is not an error path.
        String target = carried.map(StateWithRedirectURI::redirectUri)
                .filter(uri -> !uri.isBlank())
                .orElse(null);

        if (target == null) {
            return frontEndAppPath;
        }
        if (!SafeRedirect.isSafe(target)) {
            // The resolver refuses these up front, so a hostile target here means a forged state.
            log.warn("Refusing off-site post-login redirect to '{}'", SafeRedirect.forLog(target));
            return frontEndAppPath;
        }
        return target;
    }
}
