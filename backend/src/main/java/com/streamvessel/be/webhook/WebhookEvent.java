package com.streamvessel.be.webhook;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.PostLoad;
import jakarta.persistence.PostPersist;
import jakarta.persistence.Table;
import jakarta.persistence.Transient;
import java.time.Instant;
import java.util.UUID;
import lombok.Getter;
import lombok.Setter;
import org.springframework.data.domain.Persistable;

/** An event in the outbox; {@code id} is the {@code webhook-id} a target dedupes on. See V040. */
@Entity
@Table(name = "webhook_event")
@Getter
@Setter
public class WebhookEvent implements Persistable<String> {
    @Id
    @Column(nullable = false, updatable = false, length = 40)
    private String id;

    @Column(nullable = false)
    private UUID connectionId;

    @Column(nullable = false)
    private String bucket;

    /** Null for a test that found no file. */
    @Column(length = 1024)
    private String objectKey;

    @Column
    private Long size;

    @Column(nullable = false, length = 32)
    private String type;

    @Column(nullable = false, columnDefinition = "TEXT")
    private String payload;

    @Column(nullable = false)
    private Instant createdAt;

    /**
     * The id is set in code, so without this Spring Data can't tell a new event from a stored one
     * and would read the row before every save.
     */
    @Transient
    private boolean isNew = true;

    @Override
    public boolean isNew() {
        return isNew;
    }

    @PostLoad
    @PostPersist
    void markStored() {
        isNew = false;
    }
}
