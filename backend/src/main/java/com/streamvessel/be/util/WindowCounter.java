package com.streamvessel.be.util;

import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Fixed-window counters in memory, per key. Best-effort by design (per instance, reset on deploy):
 * a peek and a later add are not one atomic step, so concurrent callers can overshoot a little.
 *
 * Bounded like ExchangeAttemptLimiter, and for the same reason: keys come from callers. Once full of
 * live windows it fails open — refusing everyone is the outage a limit exists to prevent.
 */
public final class WindowCounter {

    private final Map<String, Window> windows = new ConcurrentHashMap<>();
    private final Duration length;
    private final int maxKeys;
    private volatile Instant nextSweep = Instant.MIN;

    public WindowCounter(Duration length, int maxKeys) {
        this.length = length;
        this.maxKeys = maxKeys;
    }

    /** Seconds until {@code amount} more would fit under {@code limit}; 0 when it fits now. */
    public long retryAfter(String key, long amount, long limit, Instant now) {
        Window window = windows.get(key);
        if (window == null || window.hasEndedBy(now)) {
            return amount <= limit ? 0 : secondsUntil(now.plus(length), now);
        }
        return window.count() + amount <= limit ? 0 : secondsUntil(window.end(), now);
    }

    /** How much more fits under {@code limit} in the key's current window. */
    public long remaining(String key, long limit, Instant now) {
        Window window = windows.get(key);
        long used = window == null || window.hasEndedBy(now) ? 0 : window.count();
        return Math.max(0, limit - used);
    }

    public void add(String key, long amount, Instant now) {
        if (windows.size() >= maxKeys) {
            // At most one sweep a window: once the map is full of live windows a sweep frees
            // nothing, and repeating it per call would make every caller pay a full scan.
            if (!now.isBefore(nextSweep)) {
                windows.values().removeIf(window -> window.hasEndedBy(now));
                nextSweep = now.plus(length);
            }
            if (windows.size() >= maxKeys && !windows.containsKey(key)) {
                return;
            }
        }
        windows.compute(
                key,
                (k, existing) -> existing == null || existing.hasEndedBy(now)
                        ? new Window(now.plus(length), amount)
                        : new Window(existing.end(), existing.count() + amount));
    }

    private static long secondsUntil(Instant end, Instant now) {
        return Math.max(1, Duration.between(now, end).toSeconds() + 1);
    }

    private record Window(Instant end, long count) {
        boolean hasEndedBy(Instant now) {
            return !end.isAfter(now);
        }
    }
}
