package com.streamvessel.be.service.model;

/**
 * One prefix-wide copy: where the objects come from, where they go, and whether the source is
 * removed once its copy has landed.
 *
 * @param move delete each source object after its copy succeeds. The copy always happens first, so
 *             a failure leaves the source in place rather than losing it.
 */
public record PrefixCopy(
        String sourceBucket, String sourcePrefix, String destinationBucket, String destinationPrefix, boolean move) {

    /** The key this object lands on: its path below the source prefix, under the destination. */
    public String destinationKeyFor(String sourceKey) {
        return destinationPrefix + sourceKey.substring(sourcePrefix.length());
    }

    /**
     * Whether the two prefixes overlap in one bucket — either nesting, in either direction.
     *
     * Destination inside source is the obvious one: the walk would keep finding what it had just
     * written. Source inside destination is the dangerous one. Moving {@code data/} to the bucket
     * root rewrites {@code data/data/report.csv} to {@code data/report.csv}, which is a key the walk
     * already listed and is about to move in turn — so the original object at that key is replaced
     * and then deleted, and its content exists nowhere.
     */
    public boolean prefixesOverlap() {
        return sourceBucket.equals(destinationBucket)
                && (destinationPrefix.startsWith(sourcePrefix) || sourcePrefix.startsWith(destinationPrefix));
    }
}
