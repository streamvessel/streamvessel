package com.streamvessel.be.util;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;

/**
 * SHA-256 of a UTF-8 string, the one hash this application stores credentials under.
 *
 * Not BCrypt: the credentials hashed here carry 256 bits of entropy, so a fast digest is safe, and
 * lookup is by the credential itself, which a salted hash cannot support. That argument covers the
 * credentials only. A caller hashing something guessable gets no secrecy from this — see
 * {@code PrincipalFingerprint}, which uses it for equality rather than for hiding a value.
 */
public final class Sha256 {

    private Sha256() {}

    public static byte[] bytes(String value) {
        try {
            return MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 unavailable", e);
        }
    }

    /** Lowercase hex, which is what every {@code *_hash} column holds. */
    public static String hex(String value) {
        return HexFormat.of().formatHex(bytes(value));
    }
}
