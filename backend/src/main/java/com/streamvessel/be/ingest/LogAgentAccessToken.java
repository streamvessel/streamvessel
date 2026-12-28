package com.streamvessel.be.ingest;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.Instant;
import java.util.UUID;
import lombok.Getter;
import lombok.Setter;

/** An {@code svla_} token, by hash only. Keyed on the hash: lookup is by the credential itself. */
@Entity
@Table(name = "log_agent_access_token")
@Getter
@Setter
public class LogAgentAccessToken {

    @Id
    @Column(nullable = false, updatable = false, length = 64)
    private String tokenHash;

    @Column(nullable = false, updatable = false)
    private UUID agentId;

    @Column(nullable = false, updatable = false)
    private UUID secretId;

    @Column(nullable = false, updatable = false)
    private Instant expiresAt;
}
