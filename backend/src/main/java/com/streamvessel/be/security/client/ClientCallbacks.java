package com.streamvessel.be.security.client;

import java.util.Arrays;
import java.util.Optional;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * The callback URLs a packaged client may be redirected back to once the OAuth dance completes:
 * the extension's, derived from the ids in {@code app.chrome-extension.ids}, and the desktop app's,
 * a listener on the user's own computer.
 *
 * {@link #resolve} answers the allowlist's own entry rather than the caller's string, so a
 * redirect is always built from configuration and never from a request parameter. For the desktop
 * app the one thing taken from the caller is the port, as a number: the app listens on whichever
 * is free (RFC 8252, section 7.3). Matching is exact
 * string equality: a prefix match would accept {@code https://<id>.chromiumapp.org.evil.com/}, and
 * a suffix match {@code https://evil.example/?x=https://<id>.chromiumapp.org/}.
 *
 * Reads {@code app.chrome-extension.ids}, deliberately not the singular
 * {@code app.chrome-extension.id}: that one gates {@code AppConfiguration}'s credentialed
 * {@code /**} CORS mapping, which is off in production only because its value is blank. Setting it
 * to reach this allowlist would switch that mapping on as a side effect.
 */
@Slf4j
@Component
public class ClientCallbacks {

    /**
     * The literal address, never {@code localhost}, which a hosts file or a resolver can point
     * elsewhere. No leading zero, so one port has one spelling.
     */
    private static final Pattern DESKTOP_CALLBACK =
            Pattern.compile("http://127\\.0\\.0\\.1:([1-9][0-9]{3,4})/callback");

    private static final int FIRST_UNPRIVILEGED_PORT = 1024;
    private static final int LAST_PORT = 65535;

    private final Set<String> allowed;

    public ClientCallbacks(@Value("${app.chrome-extension.ids:}") String extensionIds) {
        this.allowed = Arrays.stream(extensionIds.split(","))
                .map(String::trim)
                .filter(id -> !id.isEmpty())
                .map(id -> "https://" + id + ".chromiumapp.org/")
                .collect(Collectors.toUnmodifiableSet());
        if (allowed.isEmpty()) {
            log.info("app.chrome-extension.ids is unset — OAuth sign-in from the extension is disabled.");
        }
    }

    /** The callback equal to {@code candidate}, or empty when it is not one a login may be sent to. */
    public Optional<String> resolve(String candidate) {
        return allowed.stream()
                .filter(entry -> entry.equals(candidate))
                .findFirst()
                .or(() -> desktopCallback(candidate));
    }

    private static Optional<String> desktopCallback(String candidate) {
        if (candidate == null) {
            return Optional.empty();
        }
        Matcher match = DESKTOP_CALLBACK.matcher(candidate);
        if (!match.matches()) {
            return Optional.empty();
        }
        int port = Integer.parseInt(match.group(1));
        return port < FIRST_UNPRIVILEGED_PORT || port > LAST_PORT
                ? Optional.empty()
                : Optional.of("http://127.0.0.1:" + port + "/callback");
    }
}
