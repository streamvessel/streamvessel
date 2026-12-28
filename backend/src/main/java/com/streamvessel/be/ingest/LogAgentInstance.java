package com.streamvessel.be.ingest;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.IdClass;
import jakarta.persistence.Table;
import java.io.Serializable;
import java.time.Instant;
import java.util.UUID;
import lombok.Getter;
import lombok.Setter;

/** A name an agent reported. For the UI only — nothing authorizes on it. */
@Entity
@Table(name = "log_agent_instance")
@IdClass(LogAgentInstance.Key.class)
@Getter
@Setter
public class LogAgentInstance {

    @Id
    @Column(nullable = false, updatable = false)
    private UUID agentId;

    @Id
    @Column(nullable = false, updatable = false, length = 63)
    private String name;

    @Column(nullable = false, updatable = false)
    private Instant firstSeenAt;

    @Column(nullable = false)
    private Instant lastSeenAt;

    public record Key(UUID agentId, String name) implements Serializable {
        public Key() {
            this(null, null);
        }
    }
}
