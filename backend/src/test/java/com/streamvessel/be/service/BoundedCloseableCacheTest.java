package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.stream.Collectors;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;

/**
 * These pin the mechanism {@link com.streamvessel.be.service.storage.V2StorageGateway} relies on
 * to never leak a client and never close one still in use: reuse by key, a hard size bound, a
 * value actually closed rather than merely dropped, and — the property that matters most, since
 * this cache is shared mutable state on a hot path — an entry with an outstanding lease surviving
 * both eviction and shutdown until that lease is released.
 */
class BoundedCloseableCacheTest {

    private static final class TrackedResource implements AutoCloseable {
        private final AtomicInteger closes = new AtomicInteger();

        boolean isClosed() {
            return closes.get() > 0;
        }

        @Override
        public void close() {
            closes.incrementAndGet();
        }
    }

    /** Acquires, reads the value, and releases immediately — a peek, for a test that only cares
     *  about identity or closed-state and must not leave an outstanding lease behind. */
    private static <K> TrackedResource peek(BoundedCloseableCache<K, TrackedResource> cache, K key) {
        BoundedCloseableCache<K, TrackedResource>.Lease lease = cache.acquire(key, k -> new TrackedResource());
        TrackedResource value = lease.value();
        lease.release();
        return value;
    }

    @Test
    void acquire_returnsTheSameInstanceForTheSameKey() {
        BoundedCloseableCache<String, TrackedResource> cache = new BoundedCloseableCache<>(10);

        TrackedResource first = peek(cache, "a");
        TrackedResource second = peek(cache, "a");

        assertThat(second).isSameAs(first);
    }

    @Test
    void acquire_buildsADistinctInstancePerKey() {
        BoundedCloseableCache<String, TrackedResource> cache = new BoundedCloseableCache<>(10);

        TrackedResource a = peek(cache, "a");
        TrackedResource b = peek(cache, "b");

        assertThat(a).isNotSameAs(b);
    }

    @Test
    void evictingOverCapacityClosesAnUnleasedValue() {
        BoundedCloseableCache<Integer, TrackedResource> cache = new BoundedCloseableCache<>(2);

        TrackedResource first = peek(cache, 1);
        peek(cache, 2);
        // Over capacity: evicts key 1, the least recently used entry, with no lease outstanding.
        peek(cache, 3);

        assertThat(first.isClosed())
                .as("evicted entry must be closed, not left for the GC")
                .isTrue();
    }

    /**
     * The property that matters most: eviction must never close a value a caller is still using.
     * Filling the cache past capacity while holding key 1's lease dooms that entry instead of
     * closing it outright; only releasing the lease afterward may close it.
     */
    @Test
    void evictingAnEntryWithAnOutstandingLeaseDoesNotCloseItUntilReleased() {
        BoundedCloseableCache<Integer, TrackedResource> cache = new BoundedCloseableCache<>(2);
        BoundedCloseableCache<Integer, TrackedResource>.Lease held = cache.acquire(1, k -> new TrackedResource());
        cache.acquire(2, k -> new TrackedResource()).release();

        // Push key 1 out while its lease is still held.
        cache.acquire(3, k -> new TrackedResource()).release();
        assertThat(held.value().isClosed())
                .as("a value a caller is still leasing must not be closed by eviction")
                .isFalse();

        held.release();
        assertThat(held.value().isClosed())
                .as("closing must happen once the last lease on a doomed entry is released")
                .isTrue();
    }

    /** A second, independent lease on the same still-cached entry must also gate closing: the
     *  first release must not close a value the second lease is still holding. */
    @Test
    void multipleLeasesOnOneEntryAllMustReleaseBeforeItCloses() {
        BoundedCloseableCache<String, TrackedResource> cache = new BoundedCloseableCache<>(1);
        BoundedCloseableCache<String, TrackedResource>.Lease first = cache.acquire("a", k -> new TrackedResource());
        BoundedCloseableCache<String, TrackedResource>.Lease second = cache.acquire("a", k -> new TrackedResource());
        cache.acquire("b", k -> new TrackedResource()).release(); // dooms "a" (capacity 1)

        first.release();
        assertThat(second.value().isClosed())
                .as("one of two outstanding leases releasing must not close a value the other still holds")
                .isFalse();

        second.release();
        assertThat(second.value().isClosed()).isTrue();
    }

    @Test
    void releasingALeaseTwiceClosesAtMostOnce() {
        BoundedCloseableCache<Integer, TrackedResource> cache = new BoundedCloseableCache<>(1);
        BoundedCloseableCache<Integer, TrackedResource>.Lease held = cache.acquire(1, k -> new TrackedResource());
        cache.acquire(2, k -> new TrackedResource()).release(); // dooms key 1

        held.release();
        held.release();

        assertThat(held.value().isClosed()).isTrue();
    }

    @Test
    void aKeyStillWithinCapacityIsNeverClosed() {
        BoundedCloseableCache<Integer, TrackedResource> cache = new BoundedCloseableCache<>(2);

        TrackedResource first = peek(cache, 1);
        peek(cache, 2);

        assertThat(first.isClosed()).isFalse();
    }

    @Test
    void accessingAnEntryProtectsItFromEviction() {
        BoundedCloseableCache<Integer, TrackedResource> cache = new BoundedCloseableCache<>(2);

        TrackedResource first = peek(cache, 1);
        peek(cache, 2);
        // Touch key 1 again so key 2, not key 1, becomes the least recently used.
        peek(cache, 1);
        peek(cache, 3);

        assertThat(peek(cache, 1))
                .as("just-accessed entry must still be the cached instance, not rebuilt after an eviction")
                .isSameAs(first);
        assertThat(first.isClosed()).as("and therefore never closed").isFalse();
    }

    /** The worker runs jobs concurrently on virtual threads, so two racing calls for the same
     *  connection must still build exactly one client between them. */
    @Test
    void concurrentCallsForTheSameKeyBuildExactlyOneValue() throws InterruptedException {
        BoundedCloseableCache<String, TrackedResource> cache = new BoundedCloseableCache<>(10);
        int threadCount = 50;
        CountDownLatch ready = new CountDownLatch(threadCount);
        CountDownLatch go = new CountDownLatch(1);
        ExecutorService pool = Executors.newVirtualThreadPerTaskExecutor();
        try {
            List<Future<TrackedResource>> futures = IntStream.range(0, threadCount)
                    .mapToObj(i -> pool.submit(() -> {
                        ready.countDown();
                        go.await();
                        TrackedResource value = cache.acquire("shared", k -> new TrackedResource())
                                .value();
                        return value;
                    }))
                    .collect(Collectors.toList());
            ready.await();
            go.countDown();
            long distinctInstances = futures.stream()
                    .map(f -> {
                        try {
                            return f.get();
                        } catch (Exception e) {
                            throw new RuntimeException(e);
                        }
                    })
                    .distinct()
                    .count();
            assertThat(distinctInstances).isEqualTo(1);
        } finally {
            pool.shutdown();
        }
    }

    @Test
    void close_closesEveryUnleasedCachedValue() {
        BoundedCloseableCache<String, TrackedResource> cache = new BoundedCloseableCache<>(10);
        TrackedResource a = peek(cache, "a");
        TrackedResource b = peek(cache, "b");

        cache.close();

        assertThat(a.isClosed()).isTrue();
        assertThat(b.isClosed()).isTrue();
    }

    /** Shutdown races an in-flight caller exactly as eviction does, and must be just as safe. */
    @Test
    void close_doesNotCloseAnOutstandingLeaseUntilItIsReleased() {
        BoundedCloseableCache<String, TrackedResource> cache = new BoundedCloseableCache<>(10);
        BoundedCloseableCache<String, TrackedResource>.Lease held = cache.acquire("a", k -> new TrackedResource());

        cache.close();
        assertThat(held.value().isClosed())
                .as("shutdown must not close a value a caller still holds a lease on")
                .isFalse();

        held.release();
        assertThat(held.value().isClosed()).isTrue();
    }

    @Test
    void afterClose_aKeyIsRebuiltRatherThanServedFromTheClosedEntry() {
        BoundedCloseableCache<String, TrackedResource> cache = new BoundedCloseableCache<>(10);
        TrackedResource before = peek(cache, "a");

        cache.close();
        TrackedResource after = peek(cache, "a");

        assertThat(after).isNotSameAs(before);
        assertThat(after.isClosed()).isFalse();
    }

    // --- closing must never happen under the cache's own lock ------------------------------------

    private static final class SlowCloseResource implements AutoCloseable {
        private final CountDownLatch closeStarted;
        private final CountDownLatch releaseClose;

        SlowCloseResource(CountDownLatch closeStarted, CountDownLatch releaseClose) {
            this.closeStarted = closeStarted;
            this.releaseClose = releaseClose;
        }

        @Override
        public void close() throws InterruptedException {
            closeStarted.countDown();
            releaseClose.await();
        }
    }

    /**
     * Closing a socket or shutting down an executor can block for a while; doing that under the
     * cache's single lock would stall every other thread's {@code acquire}/{@code release} for as
     * long as that close takes. This proves a slow close of one entry cannot delay an unrelated
     * key's acquire — it would time out here if it could.
     */
    @Test
    void aSlowCloseNeverBlocksAnUnrelatedAcquire() throws Exception {
        CountDownLatch closeStarted = new CountDownLatch(1);
        CountDownLatch releaseClose = new CountDownLatch(1);
        BoundedCloseableCache<Integer, AutoCloseable> cache = new BoundedCloseableCache<>(1);
        cache.acquire(1, k -> new SlowCloseResource(closeStarted, releaseClose)).release();

        ExecutorService pool = Executors.newSingleThreadExecutor();
        try {
            // Capacity 1: this evicts key 1, whose close() blocks until releaseClose counts down.
            Future<?> eviction = pool.submit(
                    () -> cache.acquire(2, k -> (AutoCloseable) () -> {}).release());
            assertThat(closeStarted.await(5, TimeUnit.SECONDS))
                    .as("the slow close should have started")
                    .isTrue();

            long startNanos = System.nanoTime();
            cache.acquire(3, k -> (AutoCloseable) () -> {}).release();
            long elapsedMillis = (System.nanoTime() - startNanos) / 1_000_000;

            assertThat(elapsedMillis)
                    .as("acquiring an unrelated key must not wait for another entry's close")
                    .isLessThan(2000);

            releaseClose.countDown();
            eviction.get(5, TimeUnit.SECONDS);
        } finally {
            pool.shutdownNow();
        }
    }

    // --- observability -----------------------------------------------------------

    @Test
    void evictionCountTracksEntriesEvictedForSize() {
        BoundedCloseableCache<Integer, TrackedResource> cache = new BoundedCloseableCache<>(2);
        peek(cache, 1);
        peek(cache, 2);
        assertThat(cache.evictionCount()).isZero();

        peek(cache, 3);

        assertThat(cache.evictionCount()).isEqualTo(1);
    }

    @Test
    void closeCountTracksValuesActuallyClosed() {
        BoundedCloseableCache<Integer, TrackedResource> cache = new BoundedCloseableCache<>(2);
        peek(cache, 1);
        peek(cache, 2);

        peek(cache, 3); // evicts and immediately closes key 1, which had no outstanding lease

        assertThat(cache.closeCount()).isEqualTo(1);
    }

    @Test
    void closeCountLagsEvictionCountWhileALeaseIsHeld() {
        BoundedCloseableCache<Integer, TrackedResource> cache = new BoundedCloseableCache<>(2);
        BoundedCloseableCache<Integer, TrackedResource>.Lease held = cache.acquire(1, k -> new TrackedResource());
        peek(cache, 2);

        peek(cache, 3); // evicts key 1, but its lease is still outstanding

        assertThat(cache.evictionCount()).isEqualTo(1);
        assertThat(cache.closeCount())
                .as("a held lease on an evicted entry is exactly what a leaked lease looks like here")
                .isZero();

        held.release();
        assertThat(cache.closeCount()).isEqualTo(1);
    }
}
