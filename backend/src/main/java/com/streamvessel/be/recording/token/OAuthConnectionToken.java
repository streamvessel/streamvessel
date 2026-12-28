package com.streamvessel.be.recording.token;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.Instant;
import java.util.UUID;
import lombok.Getter;
import lombok.Setter;

/**
 * A connection's provider tokens (V034). Provider-neutral by design; Zoom is the only provider
 * today. Both tokens are {@code EncryptorService} ciphertext under this row's own {@link #salt}.
 */
@Entity
@Table(name = "oauth_connection_tokens")
@Getter
@Setter
public class OAuthConnectionToken {

    public static final String ACTIVE = "active";
    public static final String REVOKED = "revoked";

    @Id
    @Column(nullable = false, updatable = false)
    private UUID connectionId;

    @Column(nullable = false, length = 16)
    private String provider;

    @Column(nullable = false, length = 16)
    private String grantKind;

    @Column(nullable = false, columnDefinition = "text")
    private String accessToken;

    @Column(nullable = false, columnDefinition = "text")
    private String refreshToken;

    @Column(nullable = false, length = 64)
    private String salt;

    @Column(nullable = false)
    private Instant expiresAt;

    @Column
    private String externalAccountId;

    @Column
    private String externalUserId;

    @Column(length = 64)
    private String timeZone;

    @Column(nullable = false, length = 16)
    private String status = ACTIVE;

    @Column(nullable = false)
    private Instant updatedAt;

    public boolean revoked() {
        return !ACTIVE.equals(status);
    }
}
