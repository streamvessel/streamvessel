package com.streamvessel.be.ingest;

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

@Entity
@Table(name = "log_agent_secret")
@Getter
@Setter
public class LogAgentSecret {

    @Id
    @Column(nullable = false, updatable = false)
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(nullable = false, updatable = false)
    private UUID agentId;

    @Column(nullable = false, unique = true, length = 64, updatable = false)
    private String secretHash;

    @Column(nullable = false, updatable = false)
    private Instant createdAt;

    /** Null: never expires. */
    @Column
    private Instant expiresAt;

    @Column
    private Instant lastUsedAt;

    public boolean isLive(Instant now) {
        return expiresAt == null || expiresAt.isAfter(now);
    }
}
