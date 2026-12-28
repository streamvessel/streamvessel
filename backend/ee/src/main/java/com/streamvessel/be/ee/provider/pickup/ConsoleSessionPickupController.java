package com.streamvessel.be.ee.provider.pickup;

import com.streamvessel.be.ee.provider.BridgeSettings;
import com.streamvessel.be.ee.provider.pickup.ConsoleSessionPickupService.PickedUpUser;
import com.streamvessel.be.ee.provider.pickup.PickupRefusedException.Refusal;
import com.streamvessel.be.ee.provider.signer.ConditionalOnBridgeMode;
import com.streamvessel.be.ee.service.FederatedKeys;
import com.streamvessel.be.provider.ProviderProperties;
import com.streamvessel.be.security.LoggingLoginFailureHandler;
import com.streamvessel.be.security.SafeRedirect;
import com.streamvessel.be.security.SignedInUser;
import com.streamvessel.be.security.UserSessionAuthentication;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpSession;
import java.net.URI;
import java.time.Clock;
import java.time.Instant;
import java.time.format.DateTimeParseException;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Profile;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.util.StringUtils;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Sign-in from the provider console's session (ee/docs/design-notes/console-session-pickup.md).
 *
 * {@code GET /auth/console/start} keeps a one-time state in the browser's pre-login session and
 * sends the browser to the pickup page on the console's origin, with the state in the fragment. The
 * page form-POSTs the console session and the state to {@code /auth/console/pickup}, which signs
 * the user in on a new session id and sends the browser to the web app's after-sign-in page
 * ({@code app.front-end.app-path}), as Google and GitHub sign-ins do. Every answer is a redirect: a
 * refusal goes to the web app's sign-in page, as a failed Google or GitHub sign-in does, adding
 * {@code signInError}. An ended console
 * session goes to the console's own sign-in instead ({@code provider.branding.console-url}).
 */
@Slf4j
@RestController
@Profile("server")
@ConditionalOnBridgeMode
public class ConsoleSessionPickupController {

    public static final String START = "/auth/console/start";
    public static final String PICKUP = "/auth/console/pickup";

    /** The query parameter a refusal returns to the web app with: the refusal's error code. */
    public static final String SIGN_IN_ERROR = "signInError";

    /** The form: four short values and a session token of a few kilobytes. */
    public static final int MAX_BODY_BYTES = 16 * 1024;

    private static final String FORM = "application/x-www-form-urlencoded";

    private final ConsoleSessionPickupService pickups;
    private final FederatedKeys federatedKeys;
    private final PickupAttemptLimiter limiter;
    private final Clock clock;
    private final BridgeSettings.SignIn signIn;
    private final String consoleOrigin;
    private final String afterSignInPath;
    private final String consoleSignInUrl;

    public ConsoleSessionPickupController(
            ConsoleSessionPickupService pickups,
            FederatedKeys federatedKeys,
            PickupAttemptLimiter limiter,
            Clock clock,
            ProviderProperties provider,
            BridgeSettings bridge,
            @Value("${app.front-end.app-path}") String afterSignInPath) {
        this.pickups = pickups;
        this.federatedKeys = federatedKeys;
        this.limiter = limiter;
        this.clock = clock;
        this.signIn = bridge.signIn();
        this.consoleOrigin = originOf(URI.create(signIn.pickupPage().trim()));
        this.afterSignInPath = afterSignInPath;
        String consoleUrl = provider.branding().consoleUrl();
        this.consoleSignInUrl = StringUtils.hasText(consoleUrl) ? consoleUrl.trim() : null;
    }

    @GetMapping(START)
    public ResponseEntity<Void> start(HttpServletRequest request) {
        if (!limiter.allow(request.getRemoteAddr())) {
            return refusedWith(Refusal.TOO_MANY_ATTEMPTS, "Too many console sign-ins");
        }
        String state =
                PickupState.issue(request.getSession(true), clock.instant().plus(signIn.stateLifetime()));
        return redirect(HttpStatus.FOUND, signIn.pickupPage().trim() + "#state=" + state);
    }

    @PostMapping(PICKUP)
    public ResponseEntity<Void> pickUp(HttpServletRequest request) {
        try {
            if (!limiter.allow(request.getRemoteAddr())) {
                throw new PickupRefusedException(Refusal.TOO_MANY_ATTEMPTS, "Too many console sign-ins");
            }
            requireConsoleOrigin(request);
            requireSmallForm(request);
            Instant now = clock.instant();
            // Used up before any other field is read, so a bad form also spends the state.
            PickupState.take(request.getSession(false), onlyValue(request, "state"), now);
            String accessKeyId = field(request, "accessKeyId");
            PickedUpUser user = pickups.pickUp(
                    new ConsoleSession(
                            accessKeyId,
                            field(request, "secretAccessKey"),
                            sessionToken(request),
                            expiration(field(request, "expiration"))),
                    now);
            HttpSession session = newSession(request, user.userId());
            UserSessionAuthentication.ofProviderIdentity(user.userId()).bindTo(session);
            ConsoleSessionEndFilter.endAt(session, user.endsAt(), now);
            // The provider's storage has just checked these keys, so the key id is the console session's own.
            ConsoleFingerprint.keep(session, accessKeyId);
            log.info(
                    "Console sign-in: provider user '{}' signed in as user {} until {}",
                    SafeRedirect.forLog(user.username()),
                    user.userId(),
                    user.endsAt());
            return redirect(HttpStatus.SEE_OTHER, afterSignInPath);
        } catch (PickupRefusedException refused) {
            return refusedWith(refused.getRefusal(), refused.getMessage());
        } catch (RuntimeException failed) {
            // Still a redirect: the browser navigated here. The class only, so no value can leak.
            return refusedWith(
                    Refusal.PROVIDER_UNAVAILABLE,
                    "Console sign-in failed: " + failed.getClass().getName());
        }
    }

    /** The message names the refusal and, at most, the provider username; never a posted value. */
    private ResponseEntity<Void> refusedWith(Refusal refusal, String message) {
        log.warn("Console sign-in refused, {}: {}", refusal.errorCode(), message);
        if (refusal == Refusal.CONSOLE_SESSION_REFUSED && consoleSignInUrl != null) {
            // The console session has ended: the user signs in to the console again, and their next
            // bucket click starts a new pickup.
            return redirect(HttpStatus.SEE_OTHER, consoleSignInUrl);
        }
        return redirect(
                HttpStatus.SEE_OTHER,
                LoggingLoginFailureHandler.TARGET + "&" + SIGN_IN_ERROR + "=" + refusal.errorCode());
    }

    /** Only the pickup page's own origin; a browser always sends Origin on a form POST. */
    private void requireConsoleOrigin(HttpServletRequest request) {
        String origin = request.getHeader(HttpHeaders.ORIGIN);
        if (origin == null || !origin.equalsIgnoreCase(consoleOrigin)) {
            throw new PickupRefusedException(
                    Refusal.WRONG_ORIGIN,
                    "The pickup did not come from the console's origin " + consoleOrigin + "; Origin was "
                            + (origin == null ? "absent" : "'" + SafeRedirect.forLog(origin) + "'"));
        }
    }

    /** A form POST with a known, small length and no query string, read before any field. */
    private static void requireSmallForm(HttpServletRequest request) {
        if (request.getQueryString() != null) {
            throw badRequest("the pickup takes no query string");
        }
        String type = request.getContentType();
        if (type == null || !type.toLowerCase().startsWith(FORM)) {
            throw badRequest("the pickup takes only " + FORM);
        }
        long length = request.getContentLengthLong();
        if (length < 1 || length > MAX_BODY_BYTES) {
            throw badRequest("the pickup body must have a length of at most " + MAX_BODY_BYTES + " bytes");
        }
    }

    /** The field's one value, or null when it is missing, blank or given twice. */
    private static String onlyValue(HttpServletRequest request, String name) {
        String[] values = request.getParameterValues(name);
        return values == null || values.length != 1 || values[0].isBlank() ? null : values[0];
    }

    /** Only a real console session has a session token; long-term keys have none. */
    private static String sessionToken(HttpServletRequest request) {
        String token = onlyValue(request, "sessionToken");
        if (token == null) {
            throw new PickupRefusedException(Refusal.NOT_A_CONSOLE_SESSION, "The keys have no session token");
        }
        return token;
    }

    /** The field's one value; the name is logged, the value never. */
    private static String field(HttpServletRequest request, String name) {
        String value = onlyValue(request, name);
        if (value == null) {
            throw badRequest("the pickup needs exactly one " + name);
        }
        return value;
    }

    private static Instant expiration(String value) {
        try {
            return Instant.parse(value);
        } catch (DateTimeParseException unreadable) {
            throw badRequest("the expiration is not an ISO-8601 instant");
        }
    }

    private static PickupRefusedException badRequest(String why) {
        return new PickupRefusedException(Refusal.BAD_REQUEST, "Bad pickup request: " + why);
    }

    /**
     * Drops the session the browser had and opens a new one, so a planted session id never signs in.
     * Another user's keys are forgotten with it: Spring Session JDBC tells no listener.
     */
    private HttpSession newSession(HttpServletRequest request, long userId) {
        HttpSession existing = request.getSession(false);
        if (existing != null) {
            SignedInUser.idOf(existing).filter(previous -> previous != userId).ifPresent(federatedKeys::forget);
            existing.invalidate();
        }
        return request.getSession(true);
    }

    private static ResponseEntity<Void> redirect(HttpStatus status, String location) {
        return ResponseEntity.status(status)
                .header(HttpHeaders.LOCATION, location)
                .cacheControl(CacheControl.noStore())
                .header("Referrer-Policy", "no-referrer")
                .build();
    }

    /** What a browser sends as Origin: scheme and host in lower case, and the port unless it is the default. */
    static String originOf(URI page) {
        String scheme = page.getScheme().toLowerCase();
        int port = page.getPort();
        boolean defaultPort =
                port == -1 || ("https".equals(scheme) && port == 443) || ("http".equals(scheme) && port == 80);
        return scheme + "://" + page.getHost().toLowerCase() + (defaultPort ? "" : ":" + port);
    }
}
