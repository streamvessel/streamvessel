package com.streamvessel.be.webhook;

import com.streamvessel.be.webhook.dto.DeliveryStatus;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.Instant;
import java.util.UUID;
import lombok.Getter;
import lombok.Setter;

/** One event to one subscription, with its retries. Written and drained by the delivery worker. */
@Entity
@Table(name = "webhook_delivery")
@Getter
@Setter
public class WebhookDelivery {
    @Id
    @Column(nullable = false, updatable = false)
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(nullable = false, length = 40)
    private String eventId;

    @Column(nullable = false)
    private UUID subscriptionId;

    @Column(nullable = false)
    private boolean test;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 16)
    private DeliveryStatus status;

    @Column(nullable = false)
    private int attempt;

    @Column
    private Instant nextAttemptAt;

    @Column
    private Instant lastAttemptAt;

    @Column
    private Integer lastStatusCode;

    @Column(length = 500)
    private String lastError;

    @Column
    private Long lastDurationMs;

    @Column(nullable = false)
    private Instant createdAt;
}
