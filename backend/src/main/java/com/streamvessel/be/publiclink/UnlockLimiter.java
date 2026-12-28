package com.streamvessel.be.publiclink;

import com.streamvessel.be.util.WindowCounter;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import org.springframework.stereotype.Component;

/**
 * Wrong-password ceilings on a public link: per (link, source IP), and a looser one per link so a
 * spread of addresses cannot grind through passwords either. In memory and per instance, like the
 * other attempt limiters; the per-link ceiling means a stranger can lock a link's password prompt
 * for one window, which is the price of not letting them guess at it.
 */
@Component
class UnlockLimiter {

    static final Duration WINDOW = Duration.ofMinutes(15);
    static final int FAILURES_PER_ADDRESS = 10;
    static final int FAILURES_PER_LINK = 50;
    private static final int MAX_TRACKED = 50_000;

    private final Clock clock;
    private final WindowCounter perAddress = new WindowCounter(WINDOW, MAX_TRACKED);
    private final WindowCounter perLink = new WindowCounter(WINDOW, MAX_TRACKED);

    UnlockLimiter(Clock clock) {
        this.clock = clock;
    }

    /** Seconds to wait, or 0 when this caller may try. */
    long retryAfter(String linkId, String address) {
        Instant now = clock.instant();
        return Math.max(
                perAddress.retryAfter(addressKey(linkId, address), 1, FAILURES_PER_ADDRESS, now),
                perLink.retryAfter(linkId, 1, FAILURES_PER_LINK, now));
    }

    void recordFailure(String linkId, String address) {
        Instant now = clock.instant();
        perAddress.add(addressKey(linkId, address), 1, now);
        perLink.add(linkId, 1, now);
    }

    private static String addressKey(String linkId, String address) {
        return linkId + "|" + address;
    }
}
