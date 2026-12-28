package com.streamvessel.be.util;

import java.time.Duration;
import java.time.Instant;
import java.util.concurrent.atomic.AtomicReference;
import org.slf4j.Logger;
import org.slf4j.event.Level;

/**
 * Lets one occurrence of a condition through per interval, so a path an unauthenticated caller can
 * drive at will stays visible without becoming its own log-volume problem. Callers log the allowed
 * occurrence at its normal level and the rest at DEBUG — never nothing.
 *
 * <p>One gate per condition, global rather than keyed by caller: a map keyed by an anonymous
 * caller's address is itself unbounded growth, trading log volume for heap.
 */
public final class LogThrottle {

    private final Duration interval;
    private final AtomicReference<Instant> last = new AtomicReference<>(Instant.EPOCH);

    public LogThrottle(Duration interval) {
        this.interval = interval;
    }

    /** @return true when this occurrence should be logged normally rather than dropped to DEBUG. */
    public boolean allow(Instant now) {
        Instant previous = last.get();
        return previous.isBefore(now.minus(interval)) && last.compareAndSet(previous, now);
    }

    /** Log at {@code level} when the gate allows, at DEBUG otherwise — throttled, never silenced. */
    public void log(Logger log, Instant now, Level level, String format, Object... args) {
        log.atLevel(allow(now) ? level : Level.DEBUG).log(format, args);
    }
}
