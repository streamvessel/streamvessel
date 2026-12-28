package com.streamvessel.be.repository.entity;

import jakarta.persistence.*;
import java.time.Instant;
import java.util.UUID;
import lombok.Getter;
import lombok.Setter;

/** One successful notification. The unit the windowed mail ceilings count. */
@Entity
@Table(
        name = "share_notification_sends",
        indexes = {
            @Index(columnList = "recipient_email, sent_at", name = "idx_share_sends_recipient_sent"),
            @Index(columnList = "sent_at", name = "idx_share_sends_sent")
        })
@Getter
@Setter
public class ShareNotificationSendEntity {
    @Id
    @Column(nullable = false, updatable = false)
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(nullable = false)
    private String recipientEmail;

    @Column(nullable = false)
    private Instant sentAt;
}
