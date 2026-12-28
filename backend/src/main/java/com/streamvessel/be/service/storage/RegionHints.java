package com.streamvessel.be.service.storage;

import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.BiConsumer;

/**
 * The signing regions a connection's buckets were found to answer to. Consulted, and taught, only
 * where the signing region is a guess: a custom endpoint, which the backend signs for the region
 * its host names ({@link EndpointRegions}), else us-east-1, unless one of these says otherwise. A
 * {@code null} bucket means the connection's bucket-less calls, and is also the guess for a bucket
 * nothing is known about yet.
 *
 * A hint is never trusted blindly: a call made under a wrong one is refused with the right region,
 * corrected and retried like a call made under no hint at all.
 */
public final class RegionHints {

    private static final String SERVICE = "";

    private final Map<String, String> regions = new ConcurrentHashMap<>();
    private final BiConsumer<String, String> onLearned;

    /**
     * @param service the region bucket-less calls answered to, or null
     * @param onLearned told of each region that is new or changed, to keep it
     */
    public RegionHints(String service, Map<String, String> buckets, BiConsumer<String, String> onLearned) {
        regions.putAll(buckets);
        if (service != null) {
            regions.put(SERVICE, service);
        }
        this.onLearned = onLearned;
    }

    /** Hints held only by this instance: a gateway built from bare credentials has no row to keep them in. */
    public static RegionHints inMemory() {
        return new RegionHints(null, Map.of(), (bucket, region) -> {});
    }

    /** The region to sign for on {@code bucket}, or empty to keep the client's own. */
    public Optional<String> regionFor(String bucket) {
        String known = bucket == null ? null : regions.get(bucket);
        return Optional.ofNullable(known != null ? known : regions.get(SERVICE));
    }

    /** True when {@code bucket} itself has been answered or assumed, rather than falling back to the connection's guess. */
    public boolean knows(String bucket) {
        return bucket != null && regions.containsKey(bucket);
    }

    /** {@code bucket} (or, for {@code null}, the bucket-less calls) answered to {@code region}. */
    public void learned(String bucket, String region) {
        if (!region.equals(regions.put(key(bucket), region))) {
            onLearned.accept(bucket, region);
        }
    }

    /** Taken as {@code bucket}'s region for this instance only, when nothing could confirm it: not kept. */
    void assumed(String bucket, String region) {
        regions.putIfAbsent(key(bucket), region);
    }

    private static String key(String bucket) {
        return bucket == null ? SERVICE : bucket;
    }
}
