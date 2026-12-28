package com.streamvessel.be.service;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.LongAdder;
import java.util.function.Function;
import lombok.extern.slf4j.Slf4j;

/**
 * A size-bounded, thread-safe cache for resources that own something worth closing, where a value
 * can still be in use when it would otherwise be evicted. A held {@link Lease} is what makes
 * eviction safe: an entry with an outstanding lease is marked doomed rather than closed, and is
 * only actually closed once its last lease is released — never while a caller still holds one.
 *
 * <p>{@link #acquire} runs the whole lookup-or-build under one lock, so two concurrent callers for
 * the same key never both build one. This is only correct for a factory with no blocking I/O of
 * its own — {@link com.streamvessel.be.service.storage.ClientLeaser}'s client construction is
 * local, so holding the lock for it costs nothing worth avoiding. Actually closing a value is a
 * different matter — that can block on socket teardown or executor shutdown — so every path that
 * decides something needs closing hands the value off to a local collected outside the lock, and
 * closes it only after releasing the lock.
 */
@Slf4j
final class BoundedCloseableCache<K, V extends AutoCloseable> implements AutoCloseable {

    private final class Entry {
        final V value;
        int refCount;
        boolean doomed;

        Entry(V value) {
            this.value = value;
        }
    }

    /** A held reference to a cached value. Must be released exactly once; releasing more than
     *  once is a harmless no-op rather than a double-decrement. */
    final class Lease implements AutoCloseable {
        private final Entry entry;
        private boolean released;

        private Lease(Entry entry) {
            this.entry = entry;
        }

        V value() {
            return entry.value;
        }

        /** Alias for {@link #release()}, so a lease can be used in a try-with-resources block. */
        @Override
        public void close() {
            release();
        }

        void release() {
            V toClose = null;
            synchronized (lock) {
                if (released) {
                    return;
                }
                released = true;
                entry.refCount--;
                if (entry.doomed && entry.refCount == 0) {
                    toClose = entry.value;
                }
            }
            if (toClose != null) {
                closes.increment();
                closeQuietly(toClose);
            }
        }
    }

    private final int maxEntries;
    private final Object lock = new Object();
    private final LinkedHashMap<K, Entry> entries;
    private final LongAdder evictions = new LongAdder();
    private final LongAdder closes = new LongAdder();

    /** Set by {@code removeEldestEntry} for {@link #acquire} to close once the lock is released;
     *  guarded by {@link #lock}, and always read-and-cleared within the same acquisition. */
    private V pendingEvictionClose;

    private boolean closed;

    BoundedCloseableCache(int maxEntries) {
        this.maxEntries = maxEntries;
        this.entries = new LinkedHashMap<>(16, 0.75f, true) {
            @Override
            protected boolean removeEldestEntry(Map.Entry<K, Entry> eldest) {
                if (size() <= BoundedCloseableCache.this.maxEntries) {
                    return false;
                }
                evictions.increment();
                Entry entry = eldest.getValue();
                if (entry.refCount == 0) {
                    pendingEvictionClose = entry.value;
                } else {
                    entry.doomed = true;
                    log.debug("Evicted a cache entry with an outstanding lease; closing once it releases");
                }
                return true;
            }
        };
    }

    /** Returns a lease on the value for {@code key}, building and caching it via {@code factory}
     *  if absent. Release the lease when done with the value — never hold it longer than that. */
    Lease acquire(K key, Function<K, V> factory) {
        Lease lease;
        V toClose;
        synchronized (lock) {
            if (closed) {
                log.warn("Cache used after shutdown; building a value that will not be reused or closed by it");
            }
            Entry entry = entries.get(key);
            if (entry == null) {
                entry = new Entry(factory.apply(key));
                entries.put(key, entry);
            }
            entry.refCount++;
            lease = new Lease(entry);
            toClose = pendingEvictionClose;
            pendingEvictionClose = null;
        }
        if (toClose != null) {
            closes.increment();
            closeQuietly(toClose);
        }
        return lease;
    }

    /** Closes every value with no outstanding lease and dooms the rest, so a lease released after
     *  shutdown still closes what it was holding. */
    @Override
    public void close() {
        List<V> toClose = new ArrayList<>();
        synchronized (lock) {
            closed = true;
            for (Entry entry : entries.values()) {
                if (entry.refCount == 0) {
                    toClose.add(entry.value);
                } else {
                    entry.doomed = true;
                }
            }
            entries.clear();
        }
        closes.add(toClose.size());
        toClose.forEach(BoundedCloseableCache::closeQuietly);
    }

    /** Entries evicted for size, whether closed immediately or doomed for a later release. */
    long evictionCount() {
        return evictions.sum();
    }

    /** Values actually closed — by eviction, by a lease releasing a doomed entry, or by
     *  {@link #close()}. This lagging far behind {@link #evictionCount()} for a sustained period
     *  is what a leaked lease looks like from outside the cache. */
    long closeCount() {
        return closes.sum();
    }

    private static void closeQuietly(AutoCloseable closeable) {
        try {
            closeable.close();
        } catch (Exception ignored) {
            // best-effort cleanup; the resource is gone from the cache either way
        }
    }
}
