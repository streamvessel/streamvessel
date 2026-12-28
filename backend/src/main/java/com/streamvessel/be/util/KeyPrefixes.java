package com.streamvessel.be.util;

/**
 * "Ensure exactly one trailing slash, unless empty" — the rule that turns a folder path into an S3
 * listing prefix.
 *
 * <p>This was once a private method on {@code S3Service}, on the grounds
 * that it was S3 listing semantics rather than general string handling and had one consumer. It has
 * two now, in different packages: listing, and the share-scope boundary in {@code ShareScope}. They
 * have to agree exactly — the boundary compares a requested prefix against a scope prefix, so a
 * normalisation that drifted between them would compare differently-shaped strings and decide
 * access on the difference. One definition, not two that look alike.
 */
public final class KeyPrefixes {

    private KeyPrefixes() {}

    /** {@code null} and {@code ""} stay {@code ""} — the bucket root, which is not {@code "/"}. */
    public static String toFolderPrefix(String path) {
        if (path == null || path.isEmpty()) {
            return "";
        }
        return path.endsWith("/") ? path : path + "/";
    }

    /** The inverse: the folder's own name, without the slash that makes it a listing prefix. */
    public static String stripTrailingSlash(String path) {
        return path == null || !path.endsWith("/") ? path : path.substring(0, path.length() - 1);
    }
}
