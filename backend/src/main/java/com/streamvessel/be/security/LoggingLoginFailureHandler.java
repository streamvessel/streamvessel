package com.streamvessel.be.security;

import com.streamvessel.be.security.client.ClientCallbacks;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.security.core.AuthenticationException;
import org.springframework.security.oauth2.core.OAuth2AuthenticationException;
import org.springframework.security.oauth2.core.OAuth2Error;
import org.springframework.security.oauth2.core.OAuth2ErrorCodes;
import org.springframework.security.oauth2.core.endpoint.OAuth2ParameterNames;
import org.springframework.security.web.authentication.AuthenticationFailureHandler;
import org.springframework.security.web.authentication.SimpleUrlAuthenticationFailureHandler;

/**
 * A Google or GitHub sign-in that fails on its way back. The framework's handler records why only
 * at debug and shows its own generated login page; this logs the reason and sends a web sign-in to
 * the web app's sign-in page, server-relative like every redirect to the web app.
 *
 * A packaged client's sign-in goes back to the client's own callback, which is still waiting for
 * it, with a fixed error in place of a code. A state naming a callback that is not allowed gets the
 * framework's page, never the web app: that would open in the client's window, signed in as
 * whoever this browser is on the web.
 */
@Slf4j
@RequiredArgsConstructor
public class LoggingLoginFailureHandler implements AuthenticationFailureHandler {

    /** The web app reads {@code error} to say the sign-in did not complete. */
    public static final String TARGET = "/login?error=sign_in_failed";

    /** Appended to a packaged client's callback. Fixed: the provider's own words are only logged. */
    static final String CLIENT_ERROR = "?error=sign_in_failed";

    private final ClientCallbacks clientCallbacks;

    private final AuthenticationFailureHandler frameworkPage =
            new SimpleUrlAuthenticationFailureHandler("/login?error");

    @Override
    public void onAuthenticationFailure(
            HttpServletRequest request, HttpServletResponse response, AuthenticationException exception)
            throws IOException, ServletException {
        log(request, exception);
        Optional<StateWithRedirectURI> client = RedirectStateCodec.decode(
                        request.getParameter(OAuth2ParameterNames.STATE))
                .filter(StateWithRedirectURI::isPackagedClient);
        if (client.isEmpty()) {
            response.sendRedirect(TARGET);
            return;
        }
        // Resolved again: the state comes back through the browser, so it can be forged.
        Optional<String> callback = clientCallbacks.resolve(client.get().clientCallback());
        if (callback.isPresent()) {
            response.sendRedirect(callback.get() + CLIENT_ERROR);
        } else {
            frameworkPage.onAuthenticationFailure(request, response, exception);
        }
    }

    private static void log(HttpServletRequest request, AuthenticationException exception) {
        OAuth2Error error = exception instanceof OAuth2AuthenticationException oauth ? oauth.getError() : null;
        String code = error == null ? exception.getClass().getSimpleName() : error.getErrorCode();
        String description = error == null ? exception.getMessage() : error.getDescription();
        // Whether the browser came back with the session the sign-in started in: a lost one
        // (authorization_request_not_found) is the usual failure in an in-app browser.
        String session = request.getRequestedSessionId() == null
                ? "none"
                : request.isRequestedSessionIdValid() ? "valid" : "invalid";
        String message = "Sign-in failed at {}: {} ({}); session cookie {}";
        Object[] args = {
            SafeRedirect.forLog(request.getRequestURI()),
            SafeRedirect.forLog(code),
            SafeRedirect.forLog(description),
            session,
            exception.getCause()
        };
        // A user who cancels at the provider is not a fault.
        if (OAuth2ErrorCodes.ACCESS_DENIED.equals(code)) {
            log.info(message, args);
        } else {
            log.warn(message, args);
        }
    }
}
