package com.streamvessel.be.security;

import com.streamvessel.be.util.Base64Url;
import com.streamvessel.be.util.Sha256;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Locale;
import org.springframework.security.core.Authentication;

/**
 * A non-reversible stand-in for who an authentication belongs to, used where the only question is
 * whether two of them are the same person and the value travels somewhere it should not disclose an
 * identity — specifically the OAuth2 state, which passes through the identity provider.
 *
 * Fingerprints the address rather than {@code getName()}, so the same person compares equal
 * whether they arrived by Google, GitHub or an email code, and lower-cases it first because
 * accounts resolve case-insensitively ({@code findFirstByEmailIgnoreCaseOrderByIdAsc}) — two
 * spellings of one address are one account everywhere else, and must be here too.
 */
final class PrincipalFingerprint {

    private PrincipalFingerprint() {}

    /** Null for an anonymous or unresolvable authentication, which is a distinct answer from a hash. */
    static String of(Authentication authentication) {
        return PrincipalEmail.of(authentication).map(PrincipalFingerprint::hash).orElse(null);
    }

    static boolean sameAs(String fingerprint, Authentication authentication) {
        String candidate = of(authentication);
        return fingerprint != null
                && candidate != null
                && MessageDigest.isEqual(
                        fingerprint.getBytes(StandardCharsets.UTF_8), candidate.getBytes(StandardCharsets.UTF_8));
    }

    private static String hash(String value) {
        // ROOT, not the default locale: under a Turkish locale "I" lower-cases to a dotless
        // "ı" and the same address would fingerprint differently on different machines.
        return Base64Url.encode(Sha256.bytes(value.toLowerCase(Locale.ROOT)));
    }
}
