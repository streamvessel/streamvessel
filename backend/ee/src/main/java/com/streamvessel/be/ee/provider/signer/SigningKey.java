package com.streamvessel.be.ee.provider.signer;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.Instant;
import lombok.Getter;
import lombok.Setter;

/**
 * One key the token signer signs with or has signed with. The private half is stored encrypted
 * ({@link com.streamvessel.be.security.EncryptorService}); the public half is published in the JWKS
 * for as long as the row exists.
 */
@Entity
@Table(name = "provider_signing_keys")
@Getter
@Setter
public class SigningKey {

    /** The JWK {@code kid}, named in each token's header. */
    @Id
    @Column(nullable = false, updatable = false, length = 64)
    private String keyId;

    /** 1 for the first key, then one more per rotation; unique, so two instances cannot both add the next. */
    @Column(nullable = false, updatable = false, unique = true)
    private int generation;

    /** The private JWK as JSON, encrypted. */
    @Column(nullable = false, updatable = false, columnDefinition = "TEXT")
    private String privateKey;

    @Column(nullable = false, updatable = false, length = 32)
    private String salt;

    /** The public JWK as JSON. */
    @Column(nullable = false, updatable = false, columnDefinition = "TEXT")
    private String publicKey;

    /** When this key starts signing; it is published from when the row is added. */
    @Column(nullable = false, updatable = false)
    private Instant signsFrom;

    @Column(nullable = false, updatable = false)
    private Instant createdAt;
}
