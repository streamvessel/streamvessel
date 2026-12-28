package com.streamvessel.be.security;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.security.crypto.encrypt.Encryptors;

class EncryptorServiceTest {

    private static final String PASSWORD = "master-password";
    /** Shaped like a real AWS secret key (40 chars). */
    private static final String SECRET = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";

    private final EncryptorService encryptor = new EncryptorService(PASSWORD, 10_000);

    @ParameterizedTest
    @ValueSource(strings = {"", "  "})
    void refusesABlankMasterPassword(String blank) {
        assertThatThrownBy(() -> new EncryptorService(blank, 10_000))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("APP_PASSWORD");
    }

    @Test
    void encrypt_thenDecrypt_roundTrips() {
        String salt = encryptor.createSalt();

        String ciphertext = encryptor.encrypt(SECRET, salt);

        assertThat(ciphertext).doesNotContain(SECRET);
        assertThat(encryptor.decrypt(ciphertext, salt)).isEqualTo(SECRET);
    }

    @Test
    void encrypt_producesAVersionedEnvelope() {
        assertThat(encryptor.encrypt(SECRET, encryptor.createSalt())).startsWith("v2:");
    }

    @Test
    void encrypt_usesAFreshIv_soTheSameSecretNeverEncryptsAlike() {
        // Reusing an IV under one key is catastrophic for GCM, so this is not a style preference.
        String salt = encryptor.createSalt();

        assertThat(encryptor.encrypt(SECRET, salt)).isNotEqualTo(encryptor.encrypt(SECRET, salt));
    }

    @Test
    void decrypt_stillReadsLegacyDeluxCiphertext() {
        // THE guard for this migration: secrets saved before v2 are delux-encrypted. If we
        // cannot read those, users are locked out of their storage with no way to recover the key.
        String salt = encryptor.createSalt();
        String legacy = Encryptors.delux(PASSWORD, salt).encrypt(SECRET);

        assertThat(encryptor.decrypt(legacy, salt)).isEqualTo(SECRET);
    }

    @Test
    void decrypt_rejectsTamperedCiphertext() {
        String salt = encryptor.createSalt();
        String tampered = flipACiphertextChar(encryptor.encrypt(SECRET, salt));

        assertThatThrownBy(() -> encryptor.decrypt(tampered, salt)).isInstanceOf(SecretDecryptionException.class);
    }

    @Test
    void decrypt_withTheWrongSalt_fails() {
        String ciphertext = encryptor.encrypt(SECRET, encryptor.createSalt());

        assertThatThrownBy(() -> encryptor.decrypt(ciphertext, encryptor.createSalt()))
                .isInstanceOf(SecretDecryptionException.class);
    }

    @Test
    void decrypt_withTheWrongPassword_fails() {
        String salt = encryptor.createSalt();
        String ciphertext = encryptor.encrypt(SECRET, salt);

        assertThatThrownBy(() -> new EncryptorService("not-the-master-password", 10_000).decrypt(ciphertext, salt))
                .isInstanceOf(SecretDecryptionException.class);
    }

    @Test
    void decrypt_legacyCiphertextWhoseMasterPasswordNoLongerMatches_reportsAnUnreadableSecret() {
        // The legacy branch wraps nothing, so Spring's own
        // IllegalStateException("Unable to invoke Cipher due to bad padding") escaped to the
        // client as a 500 — indistinguishable from a genuine server bug.
        String salt = encryptor.createSalt();
        String legacy = Encryptors.delux(PASSWORD, salt).encrypt(SECRET);

        assertThatThrownBy(() -> new EncryptorService("not-the-master-password", 10_000).decrypt(legacy, salt))
                .isInstanceOf(SecretDecryptionException.class);
    }

    @Test
    void decrypt_malformedV2Envelope_reportsAnUnreadableSecret() {
        // Same remedy as a tag mismatch — the stored value is unreadable and only the user can
        // replace it — so it must not reach the caller as a generic fault either.
        assertThatThrownBy(() -> encryptor.decrypt("v2:missing-a-segment", encryptor.createSalt()))
                .isInstanceOf(SecretDecryptionException.class);
    }

    @Test
    void decrypt_v2RowWhoseSaltIsCorrupt_reportsAnUnreadableSecret() {
        // The KDF raises its own IllegalStateException, which the v2 branch's catch did not cover —
        // so the very same damaged row answered 409 when stored as legacy hex and 500 as a v2
        // envelope. The row's format is not something a caller should be able to feel.
        assertThatThrownBy(() -> encryptor.decrypt("v2:AAAAAAAAAAAAAAAA:AAAAAAAA", "not-hex-at-all"))
                .isInstanceOf(SecretDecryptionException.class);
    }

    @Test
    void decrypt_v2RowWhoseSaltIsNull_reportsAnUnreadableSecret() {
        // salt is a nullable column. The NPE escapes deriveKey's own narrow catch, so only the
        // widened catch in decrypt turns this into an unreadable secret rather than a 500.
        assertThatThrownBy(() -> encryptor.decrypt("v2:AAAAAAAAAAAAAAAA:AAAAAAAA", null))
                .isInstanceOf(SecretDecryptionException.class);
    }

    @Test
    void ciphertext_fitsTheSecretKeyColumn() {
        // s3_connections.secret_key is VARCHAR(255) and V001 fixes that width, so the envelope has to
        // fit as-is — a wider column would mean a schema migration against the live database.
        String generousSecret = "x".repeat(128);

        assertThat(encryptor.encrypt(generousSecret, encryptor.createSalt())).hasSizeLessThanOrEqualTo(255);
    }

    @Test
    void saltsAreUnique() {
        assertThat(encryptor.createSalt()).isNotEqualTo(encryptor.createSalt());
    }

    @Test
    void derivedKeyCache_isBounded_andEvictionDoesNotBreakDecryption() {
        // EncryptorService is a singleton and every connection has its own salt, so an unbounded
        // cache would grow for the life of the JVM. Cap = 2, then use 5 distinct salts.
        var small = new EncryptorService(PASSWORD, 2);

        String[] ciphertexts = new String[5];
        String[] salts = new String[5];
        for (int i = 0; i < 5; i++) {
            salts[i] = small.createSalt();
            ciphertexts[i] = small.encrypt(SECRET, salts[i]);
        }

        assertThat(small.cachedKeyCount())
                .as("the derived-key cache must stay bounded")
                .isLessThanOrEqualTo(2);
        // An evicted key is re-derived deterministically from password+salt, so every ciphertext —
        // including the ones whose key was evicted — must still decrypt.
        for (int i = 0; i < 5; i++) {
            assertThat(small.decrypt(ciphertexts[i], salts[i])).isEqualTo(SECRET);
        }
    }

    /** Flips one character inside the ciphertext segment, so GCM's tag check must reject it. */
    private static String flipACiphertextChar(String envelope) {
        int i = envelope.lastIndexOf(':') + 3;
        char c = envelope.charAt(i);
        return envelope.substring(0, i) + (c == 'A' ? 'B' : 'A') + envelope.substring(i + 1);
    }
}
