package com.streamvessel.be.security.client;

import java.util.Arrays;
import java.util.Optional;
import java.util.Set;
import java.util.stream.Collectors;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * The callback URLs a packaged client may be redirected back to once the OAuth dance completes,
 * derived from the extension ids in {@code app.chrome-extension.ids}.
 *
 * {@link #resolve} answers the allowlist's own entry rather than the caller's string, so a
 * redirect is always built from configuration and never from a request parameter. Matching is exact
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

    private final Set<String> allowed;

    public ClientCallbacks(@Value("${app.chrome-extension.ids:}") String extensionIds) {
        this.allowed = Arrays.stream(extensionIds.split(","))
                .map(String::trim)
                .filter(id -> !id.isEmpty())
                .map(id -> "https://" + id + ".chromiumapp.org/")
                .collect(Collectors.toUnmodifiableSet());
        if (allowed.isEmpty()) {
            log.info("app.chrome-extension.ids is unset — packaged-client OAuth sign-in is disabled.");
        }
    }

    /** The configured entry equal to {@code candidate}, or empty when it is not allowlisted. */
    public Optional<String> resolve(String candidate) {
        return allowed.stream().filter(entry -> entry.equals(candidate)).findFirst();
    }
}
