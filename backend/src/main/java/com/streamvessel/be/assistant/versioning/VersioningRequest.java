package com.streamvessel.be.assistant.versioning;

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

/** A share recipient asking the owner to turn on versioning for one bucket. */
@Entity
@Table(name = "assistant_versioning_requests")
@Getter
@Setter
public class VersioningRequest {

    @Id
    @Column(nullable = false, updatable = false)
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(nullable = false, updatable = false)
    private Long requesterUserId;

    @Column(nullable = false, updatable = false)
    private Long ownerUserId;

    @Column(nullable = false, updatable = false)
    private UUID connectionId;

    @Column(nullable = false, updatable = false, length = 255)
    private String bucket;

    @Column(nullable = false, updatable = false)
    private Instant sentAt;

    @Column
    private Instant dismissedAt;
}
