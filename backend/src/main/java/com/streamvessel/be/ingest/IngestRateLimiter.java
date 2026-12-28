package com.streamvessel.be.ingest;

import com.streamvessel.be.util.WindowCounter;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.stereotype.Component;

/**
 * The ingest quotas, in memory, best-effort and per instance: uploads per minute, lease calls per
 * minute and unexpired offline slots. Why per instance: docs/design-notes/log-ingest.md.
 */
@Component
public class IngestRateLimiter {

    private static final int MAX_TRACKED = 50_000;

    private final Clock clock;
    private final WindowCounter uploads = new WindowCounter(Duration.ofMinutes(1), MAX_TRACKED);
    private final WindowCounter leases = new WindowCounter(Duration.ofMinutes(1), MAX_TRACKED);
    /** Expiry times of the slots minted per agent+instance and not yet expired. */
    private final Map<String, List<Instant>> slots = new ConcurrentHashMap<>();

    private volatile Instant nextSlotSweep = Instant.MIN;

    public IngestRateLimiter(Clock clock) {
        this.clock = clock;
    }

    /** Seconds until one more upload fits; 0 when it fits now. Counts nothing. */
    public long uploadWait(UUID agentId, String instance, IngestLimits limits) {
        return uploads.retryAfter(instanceKey(agentId, instance), 1, limits.uploadsPerMinute(), clock.instant());
    }

    /** How many more uploads fit in the current minute. Counts nothing. */
    public int uploadsAvailable(UUID agentId, String instance, IngestLimits limits) {
        return (int) uploads.remaining(instanceKey(agentId, instance), limits.uploadsPerMinute(), clock.instant());
    }

    /** Counts uploads already checked against {@link #uploadWait} or {@link #uploadsAvailable}. */
    public void chargeUploads(UUID agentId, String instance, int count) {
        uploads.add(instanceKey(agentId, instance), count, clock.instant());
    }

    /** Seconds to wait before another lease call; 0 counts this one. */
    public long acquireLeaseCall(UUID agentId, String instance, int perMinute) {
        Instant now = clock.instant();
        String key = instanceKey(agentId, instance);
        long wait = leases.retryAfter(key, 1, perMinute, now);
        if (wait == 0) {
            leases.add(key, 1, now);
        }
        return wait;
    }

    /** How many more slots this instance may hold right now. */
    public int slotsAvailable(UUID agentId, String instance, int cap) {
        Instant now = clock.instant();
        List<Instant> live = slots.computeIfPresent(instanceKey(agentId, instance), (k, expiries) -> {
            List<Instant> remaining = new ArrayList<>(expiries);
            remaining.removeIf(expiry -> !expiry.isAfter(now));
            return remaining.isEmpty() ? null : remaining;
        });
        return Math.max(0, cap - (live == null ? 0 : live.size()));
    }

    public void recordSlots(UUID agentId, String instance, List<Instant> expiries) {
        String key = instanceKey(agentId, instance);
        if (slots.size() >= MAX_TRACKED) {
            Instant now = clock.instant();
            // At most one sweep a slot lifetime, as WindowCounter does: a full map of live slots
            // frees nothing, and sweeping per call would make every lease pay a full scan.
            if (!now.isBefore(nextSlotSweep)) {
                slots.values().removeIf(held -> held.stream().noneMatch(expiry -> expiry.isAfter(now)));
                nextSlotSweep = now.plus(IngestProperties.SLOT_LIFETIME);
            }
            // Fails open like WindowCounter: an untracked instance can top up again, which the
            // per-minute upload budget still bounds; refusing would make the map the outage.
            if (slots.size() >= MAX_TRACKED && !slots.containsKey(key)) {
                return;
            }
        }
        slots.merge(key, List.copyOf(expiries), (existing, added) -> {
            List<Instant> merged = new ArrayList<>(existing);
            merged.addAll(added);
            return merged;
        });
    }

    private static String instanceKey(UUID agentId, String instance) {
        return agentId + "|" + instance;
    }
}
