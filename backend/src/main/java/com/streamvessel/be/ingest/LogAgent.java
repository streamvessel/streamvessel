package com.streamvessel.be.ingest;

import jakarta.persistence.Column;
import jakarta.persistence.Convert;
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
 * One log agent: a credential bound to one folder of one owned connection. The client id is public
 * and shared by every container running the agent; the secrets are in {@link LogAgentSecret}.
 */
@Entity
@Table(name = "log_agent")
@Getter
@Setter
public class LogAgent {

    @Id
    @Column(nullable = false, updatable = false)
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(nullable = false, unique = true, length = 64, updatable = false)
    private String clientId;

    @Column(nullable = false, updatable = false)
    private Long userId;

    @Column(nullable = false, updatable = false)
    private UUID connectionId;

    @Column(nullable = false, length = 255, updatable = false)
    private String bucket;

    /** Stored with its trailing slash, or empty for the bucket root. */
    @Column(nullable = false, length = 1024, updatable = false)
    private String prefix;

    @Column(nullable = false, length = 100)
    private String name;

    /** Null means the deployment's defaults throughout. */
    @Convert(converter = IngestLimitsConverter.class)
    @Column(length = 512)
    private IngestLimits limits;

    @Column(nullable = false, updatable = false)
    private Instant createdAt;

    @Column
    private Instant revokedAt;

    public boolean isRevoked() {
        return revokedAt != null;
    }

    /** {@code <prefix><agentId>/} — every key this agent may write starts here. */
    public String folder() {
        return prefix + id + "/";
    }
}
