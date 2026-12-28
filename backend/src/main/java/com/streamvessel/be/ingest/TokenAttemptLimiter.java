package com.streamvessel.be.ingest;

import com.streamvessel.be.util.WindowCounter;
import java.time.Clock;
import java.time.Instant;
import org.springframework.stereotype.Component;

/**
 * Limits on the token endpoint: failures per (client id, source IP), successes per client id. Never
 * failures per client id alone, which is public — see docs/design-notes/log-ingest.md.
 */
@Component
public class TokenAttemptLimiter {

    private static final int MAX_TRACKED = 50_000;

    private final IngestProperties properties;
    private final Clock clock;
    private final WindowCounter failures;
    private final WindowCounter successes;

    public TokenAttemptLimiter(IngestProperties properties, Clock clock) {
        this.properties = properties;
        this.clock = clock;
        this.failures = new WindowCounter(properties.tokenWindow(), MAX_TRACKED);
        this.successes = new WindowCounter(properties.tokenWindow(), MAX_TRACKED);
    }

    /** Seconds to wait, or 0 when this caller may try. */
    public long retryAfter(String clientId, String sourceIp) {
        Instant now = clock.instant();
        long failed = failures.retryAfter(failureKey(clientId, sourceIp), 1, properties.tokenFailuresPerWindow(), now);
        return failed > 0 ? failed : successes.retryAfter(clientId, 1, properties.tokenSuccessesPerWindow(), now);
    }

    public void recordFailure(String clientId, String sourceIp) {
        failures.add(failureKey(clientId, sourceIp), 1, clock.instant());
    }

    public void recordSuccess(String clientId) {
        successes.add(clientId, 1, clock.instant());
    }

    private static String failureKey(String clientId, String sourceIp) {
        return clientId + "|" + sourceIp;
    }
}
