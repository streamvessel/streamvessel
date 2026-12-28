package com.streamvessel.be.repository.entity;

import jakarta.persistence.*;
import java.time.Instant;
import lombok.Getter;
import lombok.Setter;

/** One passwordless login attempt, carrying both credentials; consuming either burns the row. */
@Entity
@Table(name = "login_challenges")
@Getter
@Setter
public class LoginChallengeEntity {

    @Id
    @Column(nullable = false, updatable = false)
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(nullable = false)
    private String email;

    @Column(name = "code_hash", nullable = false)
    private String codeHash;

    @Column(name = "link_token_hash", nullable = false, length = 64)
    private String linkTokenHash;

    @Column(name = "client_ip", nullable = false, length = 45)
    private String clientIp;

    @Column(name = "expires_at", nullable = false)
    private Instant expiresAt;

    /** SMALLINT — must be Short, or Hibernate validate fails against the migration. */
    @Column(name = "failed_attempts", nullable = false)
    private Short failedAttempts;

    @Column(name = "resend_count", nullable = false)
    private Short resendCount;

    @Column(name = "created_at", nullable = false)
    private Instant createdAt;

    @Column(name = "consumed_at")
    private Instant consumedAt;
}
