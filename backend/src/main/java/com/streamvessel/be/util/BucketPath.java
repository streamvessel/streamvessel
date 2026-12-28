package com.streamvessel.be.util;

import java.util.regex.Pattern;

/**
 * A connection's {@code bucket/prefix/} restriction, parsed. An empty {@link #bucket()} means the
 * connection is unrestricted and behaves as it always has.
 *
 * <p>Mirrors {@code parseBucketPath}/{@code normalizeBucketPath} in the web app's
 * {@code @stream-vessel/s3-endpoint-kit}. This value is a security boundary, so it is re-parsed and
 * re-normalised on arrival rather than trusted to already be in the canonical form.
 */
public record BucketPath(String bucket, String prefix) {

    /** The {@code bucket_path} column's width — see {@code V011__connection_bucket_path.sql}. */
    public static final int MAX_LENGTH = 1280;

    public static final BucketPath NONE = new BucketPath("", "");

    private static final String S3_SCHEME = "s3://";
    private static final Pattern LEADING_SLASHES = Pattern.compile("^/+");

    /** Splits {@code s3://bucket/prefix}, {@code /bucket/prefix} or {@code bucket/prefix}. */
    public static BucketPath parse(String raw) {
        if (raw == null || raw.isEmpty()) {
            return NONE;
        }
        String path = raw.trim();
        if (path.startsWith(S3_SCHEME)) {
            path = path.substring(S3_SCHEME.length());
        }
        path = stripLeadingSlashes(path);
        int slash = path.indexOf('/');
        if (slash < 0) {
            return new BucketPath(path, "");
        }
        return new BucketPath(path.substring(0, slash), path.substring(slash + 1));
    }

    /** {@code null} and a leading-slash-only value both collapse to {@code ""}. */
    public static String stripLeadingSlashes(String path) {
        return path == null ? "" : LEADING_SLASHES.matcher(path).replaceFirst("");
    }

    /** Canonical {@code bucket/prefix/} form; {@code ""} for anything that names no bucket. */
    public static String normalize(String raw) {
        return parse(raw).normalized();
    }

    /**
     * This path with the prefix in the form it is stored and enforced in. {@link #parse} keeps the
     * prefix exactly as typed, to mirror the web app's parser; anything that compares against the
     * saved scope — or asks S3 about it — has to ask about the saved shape instead.
     */
    public BucketPath canonical() {
        return new BucketPath(bucket, KeyPrefixes.toFolderPrefix(prefix));
    }

    /**
     * This path as the single string clients read. The one renderer of the format, so an owned
     * connection's scope and a share's grant cannot drift into rendering differently.
     */
    public String normalized() {
        if (bucket.isEmpty()) {
            return "";
        }
        return prefix.isEmpty() ? bucket : bucket + "/" + KeyPrefixes.toFolderPrefix(prefix);
    }

    /** True when this path restricts the connection to one bucket. */
    public boolean isScoped() {
        return !bucket.isEmpty();
    }

    /** Whether a connection with this scope reaches all of {@code bucket}, as a bucket-wide setting needs. */
    public boolean reachesWholeBucket(String bucket) {
        return !isScoped() || (this.bucket.equals(bucket) && prefix.isEmpty());
    }
}
