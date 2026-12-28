package com.streamvessel.be.webhook;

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

/** A host the user approved for sending, from a web session only. See V040. */
@Entity
@Table(name = "webhook_trusted_host")
@Getter
@Setter
public class WebhookTrustedHost {
    @Id
    @Column(nullable = false, updatable = false)
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(nullable = false)
    private Long userId;

    @Column(nullable = false, length = 260)
    private String host;

    @Column(nullable = false)
    private Instant approvedAt;
}
