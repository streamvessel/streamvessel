package com.streamvessel.be.repository.entity;

import jakarta.persistence.*;
import java.time.Instant;
import java.util.UUID;
import lombok.Getter;
import lombok.Setter;

/**
 * Whether a recipient has consented to one (connection, recipient) pair. See V017.
 */
@Entity
@Table(
        name = "share_invitations",
        indexes = {
            @Index(columnList = "connection_id, recipient_email, status", name = "idx_share_invitations_gate"),
            @Index(columnList = "recipient_email, status", name = "idx_share_invitations_recipient")
        },
        uniqueConstraints =
                @UniqueConstraint(
                        name = "uq_share_invitations",
                        columnNames = {"connection_id", "recipient_email"}))
@Getter
@Setter
public class ShareInvitationEntity {
    @Id
    @Column(nullable = false, updatable = false)
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(nullable = false)
    private UUID connectionId;

    @Column(nullable = false)
    private String recipientEmail;

    @Column(nullable = false)
    private Long ownerUserId;

    @Column(nullable = false, length = 16)
    @Enumerated(EnumType.STRING)
    private InvitationStatus status;

    @Column(nullable = false)
    private Instant createdAt;

    private Instant respondedAt;
    private Instant acceptedAt;
    /** SMALLINT — must be Short, or Hibernate validate fails against the migration. */
    @Column(nullable = false)
    private Short invitationCount = 1;
}
