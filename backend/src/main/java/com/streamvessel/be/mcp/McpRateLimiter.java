package com.streamvessel.be.mcp;

import java.time.Duration;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicReference;
import org.springframework.stereotype.Component;

/** A ceiling on how fast one token may call tools, and on how many calls it may have in flight. */
@Component
public class McpRateLimiter {

    private final Map<UUID, Bucket> buckets = new ConcurrentHashMap<>();
    private final int capacity;
    private final double refillPerSecond;
    private final int maxInFlight;
    private final Duration idleTtl;

    public McpRateLimiter(McpProperties properties) {
        this.capacity = properties.rate().burst();
        this.refillPerSecond = properties.rate().perMinute() / 60.0;
        this.maxInFlight = properties.rate().maxInFlight();
        this.idleTtl = properties.rate().idleTtl();
    }

    /** What one admission decided, and whether this refusal is worth recording. */
    public enum Admission {
        GRANTED,
        /** The first refusal since this token last got through — the one worth a row. */
        REFUSED_FIRST,
        /** A repeat while the token is still over its ceiling. */
        REFUSED_AGAIN;

        public boolean granted() {
            return this == GRANTED;
        }
    }

    /**
     * Claims one call for {@code tokenId}. A caller that gets {@link Admission#GRANTED} must call
     * {@link #release} when the call ends.
     */
    public Admission tryAcquire(UUID tokenId) {
        // Swept on every admission, not only when someone is refused: a fleet of one-shot tokens
        // never trips a ceiling, and would otherwise grow the map for ever.
        evictIdle();
        // The admission happens inside compute, under the map's bin lock, so it cannot interleave
        // with a sweep of the same token: computeIfAbsent would hand back the bucket and let the
        // sweep evict it before the count was taken, leaving the call running on an orphan while a
        // replacement admitted another past the same ceiling.
        AtomicReference<Admission> admission = new AtomicReference<>();
        buckets.compute(tokenId, (id, existing) -> {
            Bucket bucket = existing == null ? new Bucket(capacity) : existing;
            admission.set(bucket.tryAcquire(refillPerSecond, capacity, maxInFlight));
            return bucket;
        });
        return admission.get();
    }

    public void release(UUID tokenId) {
        Bucket bucket = buckets.get(tokenId);
        if (bucket != null) {
            bucket.release();
        }
    }

    /** computeIfPresent, not values().removeIf: that tests the predicate outside the bin lock and
     *  removes by identity afterwards, so it can drop a bucket admitted in between. */
    private void evictIdle() {
        long cutoff = System.nanoTime() - idleTtl.toNanos();
        buckets.keySet()
                .forEach(tokenId ->
                        buckets.computeIfPresent(tokenId, (id, bucket) -> bucket.idleSince(cutoff) ? null : bucket));
    }

    /**
     * One token's budget. Every field is guarded by the instance lock, including the in-flight
     * count: a second mechanism for one of them would leave a reader working out which is which,
     * and eviction has to see all of it consistently.
     */
    private static final class Bucket {

        private double tokens;
        /** nanoTime, not the wall clock: a backwards step would make the elapsed time negative and
         *  drain the bucket, refusing every active token for the length of the step. */
        private long updatedAt = System.nanoTime();

        private int inFlight;
        /** Whether this token is already over a ceiling, so a repeat refusal costs no audit write:
         *  a refused call takes no in-flight slot, and an unbounded row per attempt would exhaust
         *  the pool the ceiling exists to protect. */
        private boolean refusing;

        private Bucket(int capacity) {
            this.tokens = capacity;
        }

        private synchronized Admission tryAcquire(double refillPerSecond, int capacity, int maxInFlight) {
            long now = System.nanoTime();
            double elapsedSeconds = (now - updatedAt) / 1_000_000_000.0;
            tokens = Math.min(capacity, tokens + elapsedSeconds * refillPerSecond);
            updatedAt = now;
            if (tokens < 1 || inFlight >= maxInFlight) {
                Admission admission = refusing ? Admission.REFUSED_AGAIN : Admission.REFUSED_FIRST;
                refusing = true;
                return admission;
            }
            tokens -= 1;
            inFlight++;
            refusing = false;
            return Admission.GRANTED;
        }

        private synchronized void release() {
            if (inFlight > 0) {
                inFlight--;
            }
        }

        /** Never evict a bucket with a call still running: its in-flight count is the only record
         *  of it, and losing that would let the token exceed its concurrency ceiling. */
        private synchronized boolean idleSince(long cutoffNanos) {
            return inFlight == 0 && updatedAt <= cutoffNanos;
        }
    }
}
