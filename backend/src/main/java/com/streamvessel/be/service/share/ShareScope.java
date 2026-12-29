package com.streamvessel.be.service.share;

import com.streamvessel.be.repository.entity.HistoryAccess;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.util.BucketPath;
import com.streamvessel.be.util.KeyPrefixes;
import java.util.Optional;

/**
 * One scope of a share: a bucket (empty = every bucket on the connection) and a key prefix
 * (empty = the whole bucket), at one permission level, with what it allows of a file's history.
 *
 * <p>A non-empty prefix is normalised to end with {@code /}. That trailing slash is what keeps a
 * grant on {@code projects/alpha} out of {@code projects/alpha-secret/}. The history is clamped to
 * the level ({@link HistoryAccess#within}), so no scope holds more history than its level can use.
 */
public record ShareScope(String bucket, String keyPrefix, SharePermission permission, HistoryAccess history) {

    /** The {@code key_prefix} column's width, checked against the NORMALISED value: a 1024-char
     *  prefix passes a {@code @Size(max = 1024)} and then grows a slash, and the insert 500s. */
    public static final int MAX_KEY_PREFIX_LENGTH = 1024;

    public ShareScope {
        bucket = bucket == null ? "" : bucket;
        keyPrefix = normalize(keyPrefix);
        history = (history == null ? HistoryAccess.NONE : history).within(permission);
    }

    /** A scope with no history, as every share has until its owner gives it some. */
    public ShareScope(String bucket, String keyPrefix, SharePermission permission) {
        this(bucket, keyPrefix, permission, HistoryAccess.NONE);
    }

    /**
     * A scope that says only where: everything there, history and purge included. An owner's own
     * connection scope and a key's places are this; what the caller may do is decided beside it.
     */
    public static ShareScope place(String bucket, String keyPrefix) {
        return new ShareScope(bucket, keyPrefix, SharePermission.FULL, HistoryAccess.PURGE);
    }

    static String normalize(String prefix) {
        return KeyPrefixes.toFolderPrefix(prefix);
    }

    /** True when this scope reaches {@code key} in {@code bucket}, at whatever permission. */
    public boolean covers(String bucket, String key) {
        return coversBucket(bucket) && coversKey(key);
    }

    boolean coversBucket(String candidate) {
        return bucket.isEmpty() || bucket.equals(candidate);
    }

    /** True when {@code key} sits at or below this scope's prefix. */
    boolean coversKey(String key) {
        return keyPrefix.isEmpty() || (key != null && key.startsWith(keyPrefix));
    }

    /**
     * True when a listing of {@code prefix} stays inside this scope. The requested prefix is
     * slash-normalised first so {@code projects/alpha} is recognised as the same folder as the
     * {@code projects/alpha/} scope.
     */
    boolean coversListing(String prefix) {
        return keyPrefix.isEmpty() || normalize(prefix).startsWith(keyPrefix);
    }

    /** True when {@code prefix} already starts inside the scope, so S3 can be given it verbatim. */
    boolean coversRawListing(String prefix) {
        return keyPrefix.isEmpty() || (prefix != null && prefix.startsWith(keyPrefix));
    }

    /** True when {@code prefix} is a strict ancestor of this scope — the route down to the grant. */
    boolean isBelow(String prefix) {
        String requested = normalize(prefix);
        return !keyPrefix.isEmpty() && keyPrefix.startsWith(requested) && !keyPrefix.equals(requested);
    }

    /**
     * This scope as it can actually be exercised on a connection restricted to {@code raw};
     * empty when it lies entirely outside. An unnamed bucket takes the connection's own scope;
     * one wider than the connection narrows to it.
     */
    Optional<ShareScope> within(BucketPath raw) {
        // Canonicalised here, not trusted from the caller: these are the only prefix comparisons
        // in the package that do not go through the normalising constructor, and an unslashed
        // scope would let projects/alpha admit projects/alpha-secret/.
        BucketPath scope = raw.canonical();
        return intersect(place(scope.bucket(), scope.prefix()));
    }

    /**
     * The part of this scope that {@code other} also covers, at the lower of the two permissions
     * and the lower of the two histories; empty when they do not overlap. An unnamed bucket takes the other side's, and of two nested
     * prefixes the deeper one wins — so narrowing can only ever restrict.
     */
    Optional<ShareScope> intersect(ShareScope other) {
        if (!bucket.isEmpty() && !other.bucket.isEmpty() && !bucket.equals(other.bucket)) {
            return Optional.empty();
        }
        String narrowest = bucket.isEmpty() ? other.bucket : bucket;
        SharePermission lower = SharePermission.lower(permission, other.permission);
        if (lower == null) {
            return Optional.empty();
        }
        HistoryAccess lowerHistory = HistoryAccess.lower(history, other.history);
        if (keyPrefix.startsWith(other.keyPrefix)) {
            return Optional.of(new ShareScope(narrowest, keyPrefix, lower, lowerHistory));
        }
        return other.keyPrefix.startsWith(keyPrefix)
                ? Optional.of(new ShareScope(narrowest, other.keyPrefix, lower, lowerHistory))
                : Optional.empty();
    }

    /** The single sub-folder of {@code prefix} that leads toward this scope. Assumes {@link #isBelow}. */
    String nextSegmentFrom(String prefix) {
        String requested = normalize(prefix);
        String rest = keyPrefix.substring(requested.length());
        return requested + rest.substring(0, rest.indexOf('/') + 1);
    }
}
