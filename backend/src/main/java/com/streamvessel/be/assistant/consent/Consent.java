package com.streamvessel.be.assistant.consent;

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

/** "Don't ask again for this bucket": the assistant may change files in this bucket without asking. */
@Entity
@Table(name = "assistant_consents")
@Getter
@Setter
public class Consent {

    @Id
    @Column(nullable = false, updatable = false)
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(nullable = false, updatable = false)
    private Long userId;

    @Column(nullable = false, updatable = false)
    private UUID connectionId;

    @Column(nullable = false, updatable = false, length = 255)
    private String bucket;

    @Column(nullable = false, updatable = false)
    private Instant createdAt;
}
