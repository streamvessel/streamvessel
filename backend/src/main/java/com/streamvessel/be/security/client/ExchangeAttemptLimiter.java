package com.streamvessel.be.security.client;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

/**
 * A per-caller ceiling on authorization-code exchanges. This is a cost bound, not a security
 * control: the code is 32 random bytes, single-use and lives 60 seconds, so guessing one is not the
 * threat — repeatedly asking us to hash and look one up is.
 *
 * In memory, so it is per instance and resets on deploy, which is the right weight for what it
 * defends. Keying by client IP inherits the {@code CF-Connecting-IP} forgeability caveat;
 * that matters for a control that denies access, and this one only slows down a flood.
 */
@Component
@RequiredArgsConstructor
public class ExchangeAttemptLimiter {

    /** A real client exchanges once per sign-in, so this is far above any honest usage. */
    private static final int MAX_PER_WINDOW = 60;

    private static final Duration WINDOW = Duration.ofMinutes(1);
    /** Bounds the map itself: its keys come from callers, so it is an attack surface of its own. */
    private static final int MAX_TRACKED_CLIENTS = 10_000;

    private final Map<String, Attempts> windows = new ConcurrentHashMap<>();
    private final Clock clock;

    public boolean allow(String clientIp) {
        Instant now = clock.instant();
        if (windows.size() >= MAX_TRACKED_CLIENTS) {
            windows.values().removeIf(attempts -> attempts.hasExpiredBy(now));
        }
        if (windows.size() >= MAX_TRACKED_CLIENTS && !windows.containsKey(clientIp)) {
            // Fail open once the map is full of live windows. Denying everyone at that point turns
            // a flood from many addresses into exactly the outage this exists to prevent, and the
            // thing being rationed is cheap enough that letting some through is the better trade.
            return true;
        }
        Attempts attempts = windows.compute(
                clientIp,
                (ip, existing) ->
                        existing == null || existing.hasExpiredBy(now) ? Attempts.startingAt(now) : existing.next());
        return attempts.count() <= MAX_PER_WINDOW;
    }

    /** Holds the window's end rather than its start, so the sweep above allocates nothing per entry. */
    private record Attempts(Instant windowEnd, int count) {

        static Attempts startingAt(Instant now) {
            return new Attempts(now.plus(WINDOW), 1);
        }

        boolean hasExpiredBy(Instant now) {
            return windowEnd.isBefore(now);
        }

        Attempts next() {
            return new Attempts(windowEnd, count + 1);
        }
    }
}
