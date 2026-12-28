package com.streamvessel.be.mcp;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;

/** The ceiling on how fast one token may call tools, and how many calls it may have running. */
class McpRateLimiterTest {

    private static final UUID TOKEN = UUID.randomUUID();
    private static final UUID OTHER = UUID.randomUUID();
    /** Long enough that nothing is evicted mid-test on a loaded machine. */
    private static final Duration NEVER_IDLE = Duration.ofHours(1);

    private static McpRateLimiter limiterWith(int perMinute, int burst, int maxInFlight) {
        return limiterWith(perMinute, burst, maxInFlight, NEVER_IDLE);
    }

    private static McpRateLimiter limiterWith(int perMinute, int burst, int maxInFlight, Duration idleTtl) {
        return new McpRateLimiter(McpTestProperties.rate(perMinute, burst, maxInFlight, idleTtl));
    }

    /**
     * One token a minute, so the refill cannot hand the test a spare one part-way through — at the
     * shipped rate a pause on a loaded machine refills the bucket and the last assertion flips.
     */
    @Test
    void aBurstIsAllowedUpToTheBucketSizeAndThenRefused() {
        McpRateLimiter limiter = limiterWith(1, 3, 10);

        for (int i = 0; i < 3; i++) {
            assertThat(limiter.tryAcquire(TOKEN).granted()).as("call %d", i).isTrue();
            limiter.release(TOKEN);
        }
        assertThat(limiter.tryAcquire(TOKEN).granted()).isFalse();
    }

    /** The budget is per token, or one noisy agent would starve every other credential. */
    @Test
    void oneTokenExhaustingItsBudgetDoesNotAffectAnother() {
        McpRateLimiter limiter = limiterWith(1, 1, 10);

        assertThat(limiter.tryAcquire(TOKEN).granted()).isTrue();
        limiter.release(TOKEN);
        assertThat(limiter.tryAcquire(TOKEN).granted()).isFalse();

        assertThat(limiter.tryAcquire(OTHER).granted()).isTrue();
    }

    /**
     * Concurrency and rate are separate ceilings: a token well inside its rate can still hold too
     * many calls open at once, which is what pins a connection pool.
     */
    @Test
    void callsLeftInFlightAreRefusedEvenWithBudgetToSpare() {
        McpRateLimiter limiter = limiterWith(600, 100, 2);

        assertThat(limiter.tryAcquire(TOKEN).granted()).isTrue();
        assertThat(limiter.tryAcquire(TOKEN).granted()).isTrue();
        assertThat(limiter.tryAcquire(TOKEN).granted())
                .as("a third concurrent call")
                .isFalse();

        limiter.release(TOKEN);
        assertThat(limiter.tryAcquire(TOKEN).granted())
                .as("one finished, so there is room again")
                .isTrue();
    }

    /**
     * A fleet of one-shot tokens is the shape that grows the map: each makes a call or two and
     * never trips a ceiling. An exhausted budget coming back is how the test sees the entry go.
     */
    @Test
    void anIdleTokensBudgetIsForgottenSoTheMapCannotGrowForEver() {
        McpRateLimiter limiter = limiterWith(1, 1, 10, Duration.ZERO);

        assertThat(limiter.tryAcquire(TOKEN).granted()).isTrue();
        limiter.release(TOKEN);

        assertThat(limiter.tryAcquire(TOKEN).granted())
                .as("the exhausted bucket was evicted, so this token starts fresh")
                .isTrue();
    }

    /** Never evict a token mid-call: its in-flight count is the only record that the call exists. */
    @Test
    void aTokenWithACallStillRunningIsNotForgotten() {
        McpRateLimiter limiter = limiterWith(600, 100, 1, Duration.ZERO);

        assertThat(limiter.tryAcquire(TOKEN).granted()).isTrue();

        assertThat(limiter.tryAcquire(TOKEN).granted())
                .as("evicting the bucket here would let the token exceed its concurrency ceiling")
                .isFalse();
    }

    /** A release for a token the limiter never admitted must not drive the count below zero. */
    @Test
    void anUnmatchedReleaseDoesNotCreateSpareCapacity() {
        McpRateLimiter limiter = limiterWith(600, 100, 1);

        limiter.release(TOKEN);
        assertThat(limiter.tryAcquire(TOKEN).granted()).isTrue();
        limiter.release(TOKEN);
        limiter.release(TOKEN);

        assertThat(limiter.tryAcquire(TOKEN).granted()).isTrue();
        assertThat(limiter.tryAcquire(TOKEN).granted())
                .as("still one at a time")
                .isFalse();
    }

    /**
     * A refused call holds no in-flight slot, so auditing every attempt would be an unbounded write
     * the ceiling does not cover — the pool it exists to protect. Only the first of an episode is
     * worth a row; getting through resets it.
     */
    @Test
    void onlyTheFirstRefusalOfAnEpisodeIsWorthRecording() {
        McpRateLimiter limiter = limiterWith(1, 1, 10);

        assertThat(limiter.tryAcquire(TOKEN)).isEqualTo(McpRateLimiter.Admission.GRANTED);
        limiter.release(TOKEN);
        assertThat(limiter.tryAcquire(TOKEN)).isEqualTo(McpRateLimiter.Admission.REFUSED_FIRST);
        assertThat(limiter.tryAcquire(TOKEN)).isEqualTo(McpRateLimiter.Admission.REFUSED_AGAIN);
        assertThat(limiter.tryAcquire(TOKEN)).isEqualTo(McpRateLimiter.Admission.REFUSED_AGAIN);
    }

    @Test
    void gettingThroughAgainStartsAFreshEpisode() {
        McpRateLimiter limiter = limiterWith(600, 100, 1);

        assertThat(limiter.tryAcquire(TOKEN)).isEqualTo(McpRateLimiter.Admission.GRANTED);
        assertThat(limiter.tryAcquire(TOKEN)).isEqualTo(McpRateLimiter.Admission.REFUSED_FIRST);
        limiter.release(TOKEN);

        assertThat(limiter.tryAcquire(TOKEN)).isEqualTo(McpRateLimiter.Admission.GRANTED);
        limiter.release(TOKEN);
        assertThat(limiter.tryAcquire(TOKEN)).isEqualTo(McpRateLimiter.Admission.GRANTED);
    }

    /**
     * The ceiling has to hold when threads race the same token, which is how this is used — one
     * limiter shared by virtual threads.
     *
     * It does not cover the eviction/admission race that motivated doing the admission inside
     * {@code compute}: that window is nanoseconds wide, and this test passes against the racy
     * version too. The fix there is by construction, not by this.
     */
    @Test
    void concurrentCallersNeverExceedTheInFlightCeiling() throws Exception {
        int ceiling = 4;
        McpRateLimiter limiter = limiterWith(100_000, 100_000, ceiling, Duration.ZERO);
        AtomicInteger live = new AtomicInteger();
        AtomicInteger peak = new AtomicInteger();

        try (ExecutorService pool = Executors.newVirtualThreadPerTaskExecutor()) {
            List<Future<?>> running = new ArrayList<>();
            for (int i = 0; i < 200; i++) {
                running.add(pool.submit(() -> {
                    if (!limiter.tryAcquire(TOKEN).granted()) {
                        return;
                    }
                    peak.accumulateAndGet(live.incrementAndGet(), Math::max);
                    Thread.yield();
                    live.decrementAndGet();
                    limiter.release(TOKEN);
                }));
            }
            for (Future<?> task : running) {
                task.get();
            }
        }

        assertThat(peak.get()).isLessThanOrEqualTo(ceiling);
        assertThat(live.get()).isZero();
    }
}
