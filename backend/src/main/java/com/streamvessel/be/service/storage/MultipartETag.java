package com.streamvessel.be.service.storage;

import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.List;
import java.util.Optional;

/**
 * The ETag S3 gives an object assembled from a known list of parts: the MD5 of the parts' own MD5s
 * concatenated, then {@code -} and the part count.
 */
public final class MultipartETag {

    private static final int MD5_HEX_LENGTH = 32;

    private MultipartETag() {}

    /** @param parts must already be in ascending part order — the digest is order-sensitive. */
    public static Optional<String> of(List<MultipartPart> parts) {
        if (parts == null || parts.isEmpty()) {
            return Optional.empty();
        }
        MessageDigest digest = md5();
        for (MultipartPart part : parts) {
            String hex = normalise(part.eTag());
            if (hex.length() != MD5_HEX_LENGTH) {
                return Optional.empty();
            }
            try {
                digest.update(HexFormat.of().parseHex(hex));
            } catch (IllegalArgumentException notHex) {
                return Optional.empty();
            }
        }
        return Optional.of(HexFormat.of().formatHex(digest.digest()) + "-" + parts.size());
    }

    /** False when the ETag cannot be worked out — an unknown is not a match. */
    public static boolean matches(String eTag, List<MultipartPart> parts) {
        return eTag != null
                && of(parts)
                        .map(expected -> expected.equalsIgnoreCase(normalise(eTag)))
                        .orElse(false);
    }

    /** Must strip the same {@code W/} and quotes as {@code S3Service.normaliseETag}, or a weak
     *  ETag reads as unknown. */
    public static String normalise(String eTag) {
        if (eTag == null) {
            return "";
        }
        String value = eTag.trim();
        if (value.startsWith("W/")) {
            value = value.substring(2);
        }
        return value.replace("\"", "").trim();
    }

    private static MessageDigest md5() {
        try {
            // nosemgrep: java.lang.security.audit.crypto.use-of-md5.use-of-md5
            return MessageDigest.getInstance("MD5");
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("MD5 is not available", e);
        }
    }
}
