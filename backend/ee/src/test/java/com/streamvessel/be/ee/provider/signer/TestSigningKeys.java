package com.streamvessel.be.ee.provider.signer;

import com.nimbusds.jose.jwk.JWKSet;
import com.nimbusds.jose.jwk.RSAKey;
import com.nimbusds.jwt.JWTClaimsSet;
import java.time.Instant;

/**
 * The keyring's package-private operations, for a test in another package: rotating by hand, and
 * signing a token the signer itself never would (a groups claim) to pin what the storage does with
 * one.
 */
public final class TestSigningKeys {

    private TestSigningKeys() {}

    public static void addFirstKey(SigningKeyring keyring) {
        keyring.addFirstKey();
    }

    public static void addNext(SigningKeyring keyring, Instant signsFrom) {
        keyring.addNext(signsFrom);
    }

    public static void rotate(SigningKeyring keyring) {
        keyring.rotate();
    }

    public static JWKSet published(SigningKeyring keyring) {
        return keyring.published();
    }

    public static RSAKey signingNow(SigningKeyring keyring) {
        return keyring.signingKey();
    }

    /** A key no storage trusts. */
    public static RSAKey newKey() {
        return SigningKeyring.generate();
    }

    public static String sign(JWTClaimsSet claims, RSAKey key) {
        return WebIdentityTokenSigner.sign(claims, key);
    }
}
