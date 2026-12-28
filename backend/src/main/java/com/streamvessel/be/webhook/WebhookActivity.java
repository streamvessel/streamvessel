package com.streamvessel.be.webhook;

import com.streamvessel.be.webhook.dto.ActivityAction;
import com.streamvessel.be.webhook.dto.ActorType;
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

/** One row of an automation's activity: a change to it, or a reveal of its secret or header. */
@Entity
@Table(name = "webhook_activity")
@Getter
@Setter
public class WebhookActivity {
    @Id
    @Column(nullable = false, updatable = false)
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(nullable = false)
    private UUID subscriptionId;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 32)
    private ActivityAction action;

    /** Null when the server acted. */
    @Enumerated(EnumType.STRING)
    @Column(length = 16)
    private ActorType actorType;

    @Column
    private UUID tokenId;

    @Column(length = 100)
    private String actorName;

    @Column(nullable = false)
    private Instant at;

    /** {@code actorType}, {@code tokenId} and {@code actorName} are null when the server acted. */
    public static WebhookActivity of(
            UUID subscriptionId,
            ActivityAction action,
            ActorType actorType,
            UUID tokenId,
            String actorName,
            Instant at) {
        WebhookActivity row = new WebhookActivity();
        row.subscriptionId = subscriptionId;
        row.action = action;
        row.actorType = actorType;
        row.tokenId = tokenId;
        row.actorName = actorName;
        row.at = at;
        return row;
    }
}
