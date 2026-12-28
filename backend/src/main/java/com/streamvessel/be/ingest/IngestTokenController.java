package com.streamvessel.be.ingest;

import com.streamvessel.be.feature.ConditionalOnSwitch;
import com.streamvessel.be.feature.FeatureSwitch;
import com.streamvessel.be.ingest.dto.TokenResponse;
import jakarta.servlet.http.HttpServletRequest;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Base64;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * RFC 6749 §4.4 client credentials, for log agents only. Deliberately not the MCP authorization
 * server: a token minted here lives in its own table and can never reach {@code /mcp}.
 */
@RestController
@RequiredArgsConstructor
@ConditionalOnSwitch(FeatureSwitch.LOG_INGEST)
public class IngestTokenController {

    private static final String BASIC = "Basic ";

    private final LogAgentTokenService tokenService;
    private final TokenAttemptLimiter limiter;

    record ClientCredentials(String id, String secret) {
        static final ClientCredentials MALFORMED = new ClientCredentials("", "");

        // The generated toString() would print the secret.
        @Override
        public String toString() {
            return "ClientCredentials[id=" + id + "]";
        }
    }

    // No consumes: a mismatch would be refused before this controller's advice could answer it in
    // the OAuth error shape. A body that is not a form simply arrives without parameters.
    @PostMapping(IngestSecurityConfig.TOKEN_PATH)
    public ResponseEntity<TokenResponse> token(
            @RequestParam(name = "grant_type", required = false) String grantType,
            @RequestParam(name = "client_id", required = false) String formClientId,
            @RequestParam(name = "client_secret", required = false) String formClientSecret,
            HttpServletRequest request) {
        // @RequestParam reads the query string too, and §2.3.1 forbids credentials there: a URL
        // ends up in access logs, which would leak a long-lived secret.
        if (inQueryString(request, "client_secret")) {
            throw IngestException.badRequest("invalid_request", "Send client credentials in the body or HTTP Basic");
        }
        Optional<ClientCredentials> basic = basicCredentials(request.getHeader(HttpHeaders.AUTHORIZATION));
        boolean usedBasic = basic.isPresent();
        if (usedBasic && formClientSecret != null) {
            // §2.3: a client must not use more than one authentication method per request.
            throw IngestException.badRequest("invalid_request", "Use HTTP Basic or form credentials, not both");
        }
        if (!"client_credentials".equals(grantType)) {
            throw IngestException.badRequest(
                    "unsupported_grant_type", "Only grant_type=client_credentials is supported");
        }
        ClientCredentials credentials = basic.orElseGet(() -> new ClientCredentials(formClientId, formClientSecret));
        // Checked before the limiter and the database: the limiter's keys come from the client id,
        // so an arbitrary string would let a caller fill it with keys of any length.
        if (!LogAgentService.isWellFormedClientId(credentials.id())
                || credentials.secret() == null
                || credentials.secret().isEmpty()) {
            throw IngestException.invalidClient(usedBasic);
        }

        String clientId = credentials.id();
        String sourceIp = request.getRemoteAddr();
        long wait = limiter.retryAfter(clientId, sourceIp);
        if (wait > 0) {
            throw IngestException.tooManyRequests(wait);
        }
        LogAgentTokenService.Issue issue = tokenService.issue(clientId, credentials.secret());
        if (issue.token().isEmpty()) {
            // Only a real client id has a secret worth guessing, and counting invented ones is how a
            // flood would fill the limiter until it fails open.
            if (issue.knownClient()) {
                limiter.recordFailure(clientId, sourceIp);
            }
            throw IngestException.invalidClient(usedBasic);
        }
        limiter.recordSuccess(clientId);
        LogAgentTokenService.IssuedToken issued = issue.token().get();
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .header(HttpHeaders.PRAGMA, "no-cache")
                .body(new TokenResponse(issued.plaintext(), "Bearer", issued.expiresInSeconds()));
    }

    private static boolean inQueryString(HttpServletRequest request, String name) {
        String query = request.getQueryString();
        return query != null
                && Arrays.stream(query.split("&")).anyMatch(pair -> pair.equals(name) || pair.startsWith(name + "="));
    }

    /** Each half form-urlencoded inside the Basic value, per RFC 6749 §2.3.1. */
    static Optional<ClientCredentials> basicCredentials(String header) {
        if (header == null || !header.regionMatches(true, 0, BASIC, 0, BASIC.length())) {
            return Optional.empty();
        }
        try {
            String decoded = new String(
                    Base64.getDecoder().decode(header.substring(BASIC.length()).trim()), StandardCharsets.UTF_8);
            int colon = decoded.indexOf(':');
            if (colon < 0) {
                return Optional.of(ClientCredentials.MALFORMED);
            }
            return Optional.of(new ClientCredentials(
                    URLDecoder.decode(decoded.substring(0, colon), StandardCharsets.UTF_8),
                    URLDecoder.decode(decoded.substring(colon + 1), StandardCharsets.UTF_8)));
        } catch (IllegalArgumentException notBase64OrBadEscape) {
            return Optional.of(ClientCredentials.MALFORMED);
        }
    }
}
