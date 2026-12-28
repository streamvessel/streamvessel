package com.streamvessel.be.security.identity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.Instant;
import java.util.UUID;
import lombok.Getter;
import lombok.Setter;

/**
 * Who signed in, as an identity provider names them, and the account that identity belongs to. A
 * provider sign-in finds its account only through this; see {@link UserIdentityService}.
 */
@Entity
@Table(name = "user_identities")
@Getter
@Setter
public class UserIdentity {

    static final int ISSUER_LENGTH = 512;
    static final int SUBJECT_LENGTH = 255;

    @Id
    @Column(nullable = false, updatable = false)
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    /** The identity provider, e.g. an OIDC issuer URL. */
    @Column(nullable = false, updatable = false, length = ISSUER_LENGTH)
    private String issuer;

    /** The provider's id for the user, compared exactly. */
    @Column(nullable = false, updatable = false, length = SUBJECT_LENGTH)
    private String subject;

    @Column(nullable = false, updatable = false)
    private Long userId;

    @Column(nullable = false, updatable = false)
    private Instant createdAt;
}
