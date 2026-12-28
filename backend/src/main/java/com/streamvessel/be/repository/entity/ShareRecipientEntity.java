package com.streamvessel.be.repository.entity;

import jakarta.persistence.*;
import java.time.Instant;
import java.util.UUID;
import lombok.Getter;
import lombok.Setter;

/**
 * Notification state and the rate-limit ledger for one recipient of one connection. Consent —
 * whether the invitation was accepted or declined — lives on {@code ShareInvitationEntity}
 * instead. Survives a revoke deliberately: see V009.
 */
@Entity
@Table(
        name = "share_recipients",
        indexes = {
            @Index(columnList = "owner_user_id, created_at", name = "idx_share_recipients_owner_created"),
            @Index(columnList = "recipient_email", name = "idx_share_recipients_recipient"),
            @Index(columnList = "created_at", name = "idx_share_recipients_created")
        },
        uniqueConstraints =
                @UniqueConstraint(
                        name = "uq_share_recipients",
                        columnNames = {"connection_id", "recipient_email"}))
@Getter
@Setter
public class ShareRecipientEntity {
    @Id
    @Column(nullable = false, updatable = false)
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(nullable = false)
    private UUID connectionId;

    @Column(nullable = false)
    private Long ownerUserId;

    @Column(nullable = false)
    private String recipientEmail;

    @Column(nullable = false)
    private Instant createdAt;

    private Instant notifiedAt;

    /** Start of the 24-hour window the invitation's resends are counted in; null before the first. */
    private Instant invitationResendWindowStart;

    /** Resends (Resend, or shared again) in that window. SMALLINT, so Short. */
    private Short invitationResendCount = 0;

    @Column(nullable = false, length = 16)
    @Enumerated(EnumType.STRING)
    private NotifyStatus notifyStatus = NotifyStatus.PENDING;
    /** SMALLINT — must be Short, or Hibernate validate fails against the migration. */
    @Column(nullable = false)
    private Short notifyCount = 0;

    @Column(nullable = false)
    private Short notifyAttempts = 0;
}
