package com.streamvessel.be.security;

import com.streamvessel.be.util.Base64Url;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.SecureRandom;
import java.util.Collections;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.Map;
import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.PBEKeySpec;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.security.crypto.encrypt.Encryptors;
import org.springframework.stereotype.Service;

/**
 * Encrypts S3 secret keys at rest with AES-GCM, and still reads the legacy
 * {@link Encryptors#delux} ciphertext written before this scheme existed.
 *
 * <p>A v2 value is a self-describing envelope — {@code v2:<iv>:<ciphertext+tag>}, Base64URL. The
 * legacy format is lowercase hex and so can never begin with {@code v2:}, which lets one column
 * hold both formats: no schema change, no downtime, and no user re-enters a secret key. A row
 * becomes v2 the next time its secret is written; until then it is read through the legacy path.
 */
@Service
public class EncryptorService {

    private static final String V2 = "v2:";

    private static final String CIPHER = "AES/GCM/NoPadding";
    private static final int IV_BYTES = 12; // the length GCM is specified for
    private static final int TAG_BITS = 128;
    private static final int SALT_BYTES = 16;

    private static final String KDF = "PBKDF2WithHmacSHA256";
    private static final int KEY_BITS = 256;
    /**
     * {@code app.password} is a high-entropy secret the deployment sets, not a user-chosen
     * password, so the KDF's cost is defence in depth rather than the load-bearing barrier. It is
     * still deliberately slow — and decryption sits on the S3 request path, hence {@link #keys}.
     */
    private static final int ITERATIONS = 210_000;

    private final String password;
    private final SecureRandom random = new SecureRandom();

    /**
     * Keyed by salt (the password is fixed, so one derivation per connection serves the JVM).
     * Bounded LRU: derivation is deliberately slow and sits on the S3 request path, so hot
     * connections stay cached, but an entry per distinct salt must not accumulate forever — nor
     * should evicted key material linger. The cap is generous for real workloads but bounds
     * memory hard; it is tunable only as a safety valve.
     */
    private final Map<String, SecretKey> keys;

    public EncryptorService(
            @Value("${app.password}") String password,
            @Value("${app.encryption.key-cache-max:10000}") int keyCacheMax) {
        requireKey(password);
        this.password = password;
        this.keys = Collections.synchronizedMap(new LinkedHashMap<>(16, 0.75f, true) {
            @Override
            protected boolean removeEldestEntry(Map.Entry<String, SecretKey> eldest) {
                return size() > keyCacheMax;
            }
        });
    }

    /** Refuses a blank key: users' credentials would be stored under an empty one. */
    static void requireKey(String password) {
        if (password == null || password.isBlank()) {
            throw new IllegalStateException("APP_PASSWORD is not set. Cannot start without an encryption key.");
        }
    }

    public String encrypt(String value, String salt) {
        byte[] iv = new byte[IV_BYTES];
        random.nextBytes(iv);
        try {
            Cipher cipher = Cipher.getInstance(CIPHER);
            cipher.init(Cipher.ENCRYPT_MODE, key(salt), new GCMParameterSpec(TAG_BITS, iv));
            byte[] sealed = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
            return V2 + Base64Url.encode(iv) + ":" + Base64Url.encode(sealed);
        } catch (GeneralSecurityException | IllegalArgumentException e) {
            throw new IllegalStateException("Unable to encrypt secret", e);
        }
    }

    public String decrypt(String value, String salt) {
        if (value == null || !value.startsWith(V2)) {
            return legacyDecrypt(value, salt);
        }

        String[] parts = value.split(":");
        if (parts.length != 3) {
            throw new SecretDecryptionException("Malformed v2 ciphertext envelope");
        }
        try {
            Cipher cipher = Cipher.getInstance(CIPHER);
            cipher.init(Cipher.DECRYPT_MODE, key(salt), new GCMParameterSpec(TAG_BITS, Base64Url.decode(parts[1])));
            return new String(cipher.doFinal(Base64Url.decode(parts[2])), StandardCharsets.UTF_8);
        } catch (GeneralSecurityException | RuntimeException e) {
            // GCM's tag check lands here on a wrong key/salt or a tampered ciphertext, and the KDF
            // raises its own IllegalStateException on a corrupt salt. Broad on purpose: a row's
            // storage format must not decide whether the user gets a 409 or a 500.
            throw new SecretDecryptionException("Unable to decrypt secret", e);
        }
    }

    public String createSalt() {
        byte[] salt = new byte[SALT_BYTES];
        random.nextBytes(salt);
        return HexFormat.of().formatHex(salt);
    }

    /** Reads secrets stored before v2. Delete along with delux once no legacy row is left. */
    @SuppressWarnings("deprecation")
    private String legacyDecrypt(String value, String salt) {
        try {
            return Encryptors.delux(password, salt).decrypt(value);
        } catch (RuntimeException e) {
            // delux reports a failed tag check as a bare IllegalStateException, which is
            // indistinguishable from a server fault once it leaves this class.
            throw new SecretDecryptionException("Unable to decrypt secret", e);
        }
    }

    private SecretKey key(String salt) {
        SecretKey cached = keys.get(salt);
        if (cached != null) {
            return cached;
        }
        // Derive outside the lock: PBKDF2 is deliberately slow, so holding the map lock across it
        // would serialize every concurrent S3 request. A lost race just derives the same key twice.
        SecretKey derived = deriveKey(salt);
        keys.put(salt, derived);
        return derived;
    }

    private SecretKey deriveKey(String salt) {
        try {
            var spec = new PBEKeySpec(password.toCharArray(), HexFormat.of().parseHex(salt), ITERATIONS, KEY_BITS);
            byte[] derived =
                    SecretKeyFactory.getInstance(KDF).generateSecret(spec).getEncoded();
            return new SecretKeySpec(derived, "AES");
        } catch (GeneralSecurityException | IllegalArgumentException e) {
            throw new IllegalStateException("Unable to derive encryption key", e);
        }
    }

    /** Test hook: number of derived keys currently held, to assert the cache stays bounded. */
    int cachedKeyCount() {
        return keys.size();
    }
}
