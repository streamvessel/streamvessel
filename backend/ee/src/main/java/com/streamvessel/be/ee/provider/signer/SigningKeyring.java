package com.streamvessel.be.ee.provider.signer;

import com.nimbusds.jose.JOSEException;
import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.jwk.JWK;
import com.nimbusds.jose.jwk.JWKSet;
import com.nimbusds.jose.jwk.KeyUse;
import com.nimbusds.jose.jwk.RSAKey;
import com.nimbusds.jose.jwk.gen.RSAKeyGenerator;
import com.streamvessel.be.ee.provider.BridgeSettings;
import com.streamvessel.be.security.EncryptorService;
import java.text.ParseException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Comparator;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * The signer's keys, in {@code provider_signing_keys} so the server and the worker sign with the same
 * one; rotation and retirement are in ee/docs/design-notes/provider-token-signer.md.
 */
@Slf4j
@Component
@ConditionalOnBridgeMode
public class SigningKeyring {

    private static final int KEY_BITS = 2048;

    /** Kept past a retired key's last token, for clocks a little apart between instances. */
    private static final Duration CLOCK_SKEW_GRACE = Duration.ofMinutes(1);

    private final SigningKeyRepository signingKeys;
    private final EncryptorService encryptor;
    private final BridgeSettings.Signer settings;
    private final Clock clock;

    public SigningKeyring(
            SigningKeyRepository signingKeys, EncryptorService encryptor, BridgeSettings bridge, Clock clock) {
        this.signingKeys = signingKeys;
        this.encryptor = encryptor;
        this.settings = bridge.signer();
        this.clock = clock;
    }

    /** The first key, at start-up, so the storage finds one in the JWKS before any token is signed. */
    @EventListener(ApplicationReadyEvent.class)
    void addFirstKey() {
        // Always generation 1, so two instances starting at once collide on it rather than one adding
        // generation 2 that signs at once, unpublished.
        if (signingKeys.count() == 0) {
            addNext(List.of(), clock.instant());
        }
    }

    /** Adds the next key once the newest is due to be replaced, and deletes keys no valid token used. */
    @Scheduled(initialDelay = 1, fixedDelay = 1, timeUnit = TimeUnit.HOURS)
    void rotate() {
        Instant now = clock.instant();
        List<SigningKey> all = signingKeys.findAllByOrderByGenerationAsc();
        if (all.isEmpty()) {
            addNext(all, now);
            return;
        }
        SigningKey newest = all.getLast();
        Instant replaceAt = newest.getSignsFrom().plus(settings.keyLifetime()).minus(settings.publishAhead());
        if (!now.isBefore(replaceAt)) {
            addNext(all, now.plus(settings.publishAhead()));
        }
        deleteRetired(all, now);
    }

    /** Adds the next key now, published at once and signing from {@code signsFrom}. */
    void addNext(Instant signsFrom) {
        addNext(signingKeys.findAllByOrderByGenerationAsc(), signsFrom);
    }

    /** Adds the key after the newest of {@code all}, the keys as this instance last read them. */
    private void addNext(List<SigningKey> all, Instant signsFrom) {
        add(all.isEmpty() ? 1 : all.getLast().getGeneration() + 1, signsFrom);
    }

    /** The private key signing now: the newest whose time has come. Never logged. */
    RSAKey signingKey() {
        Instant now = clock.instant();
        List<SigningKey> all = signingKeys.findAllByOrderByGenerationAsc();
        if (all.isEmpty()) {
            throw new IllegalStateException("No signing key: the first one is added at start-up");
        }
        // Before the first key's time comes (clocks a little apart between instances), the oldest.
        SigningKey signing = all.stream()
                .filter(key -> !key.getSignsFrom().isAfter(now))
                .max(Comparator.comparingInt(SigningKey::getGeneration))
                .orElse(all.getFirst());
        return (RSAKey) parse(encryptor.decrypt(signing.getPrivateKey(), signing.getSalt()), signing);
    }

    /** What the JWKS serves: the public half of every key kept. */
    JWKSet published() {
        return new JWKSet(signingKeys.findAllByOrderByGenerationAsc().stream()
                .map(key -> parse(key.getPublicKey(), key))
                .toList());
    }

    private void deleteRetired(List<SigningKey> all, Instant now) {
        for (int index = 0; index + 1 < all.size(); index++) {
            SigningKey key = all.get(index);
            // Once its successor signs, the last token this key signed expires a token lifetime later.
            Instant lastTokenExpires = all.get(index + 1)
                    .getSignsFrom()
                    .plus(settings.tokenLifetime())
                    .plus(CLOCK_SKEW_GRACE);
            // By id, so another instance retiring the same key at once deletes nothing and fails nothing.
            if (!now.isBefore(lastTokenExpires) && signingKeys.deleteByKeyId(key.getKeyId()) > 0) {
                log.info(
                        "Retired signing key {} (generation {}): no token it signed is still valid",
                        key.getKeyId(),
                        key.getGeneration());
            }
        }
    }

    private void add(int generation, Instant signsFrom) {
        RSAKey generated = generate();
        String salt = encryptor.createSalt();
        SigningKey row = new SigningKey();
        row.setKeyId(generated.getKeyID());
        row.setGeneration(generation);
        row.setPrivateKey(encryptor.encrypt(generated.toJSONString(), salt));
        row.setSalt(salt);
        row.setPublicKey(generated.toPublicJWK().toJSONString());
        row.setSignsFrom(signsFrom);
        row.setCreatedAt(clock.instant());
        try {
            signingKeys.saveAndFlush(row);
            log.info("Added signing key {} (generation {}), signing from {}", row.getKeyId(), generation, signsFrom);
        } catch (DataIntegrityViolationException refused) {
            if (signingKeys.findAllByOrderByGenerationAsc().stream()
                    .noneMatch(key -> key.getGeneration() == generation)) {
                throw refused;
            }
            log.info("Signing key generation {} was added by another instance", generation);
        }
    }

    static RSAKey generate() {
        try {
            return new RSAKeyGenerator(KEY_BITS)
                    .keyID(UUID.randomUUID().toString())
                    .keyUse(KeyUse.SIGNATURE)
                    .algorithm(JWSAlgorithm.RS256)
                    .generate();
        } catch (JOSEException failed) {
            throw new IllegalStateException("Unable to generate a signing key", failed);
        }
    }

    private static JWK parse(String json, SigningKey row) {
        try {
            return RSAKey.parse(json);
        } catch (ParseException failed) {
            throw new IllegalStateException("Signing key " + row.getKeyId() + " is not a JWK", failed);
        }
    }
}
