package com.streamvessel.be.repository.entity;

import jakarta.persistence.*;
import java.time.Instant;
import java.time.LocalDateTime;
import java.util.UUID;
import lombok.Getter;
import lombok.Setter;

/**
 * One grant of scoped access to a storage connection. A share carries exactly one scope:
 * {@code bucket} empty means every bucket on the connection, {@code keyPrefix} empty means the
 * whole bucket. Recipients are matched by lower-cased email so a share can precede the account.
 */
@Entity
@Table(
        name = "connection_shares",
        indexes = {
            @Index(columnList = "recipient_email", name = "idx_connection_shares_recipient"),
            @Index(columnList = "connection_id", name = "idx_connection_shares_connection"),
            @Index(columnList = "public_link_id", name = "idx_connection_shares_public_link")
        },
        uniqueConstraints =
                @UniqueConstraint(
                        name = "uq_connection_shares_scope",
                        columnNames = {"connection_id", "recipient_email", "bucket", "key_prefix"}))
@Getter
@Setter
public class ConnectionShareEntity {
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
    private String bucket = "";

    @Column(nullable = false, length = 1024)
    private String keyPrefix = "";

    @Column(nullable = false, length = 16)
    @Enumerated(EnumType.STRING)
    private SharePermission permission;

    /**
     * What the recipient may do with a file's history here, as the owner set it. {@code NONE}
     * until the owner sets it. Read it through {@link #heldHistory()}, which applies the level
     * and the public-link rule.
     */
    @Column(nullable = false, length = 16)
    @Enumerated(EnumType.STRING)
    private HistoryAccess historyAccess = HistoryAccess.NONE;

    @Column(nullable = false)
    private LocalDateTime createdAt;

    /** What the recipient may do with a file's history: none on a share added from a public link, else the column within the level. */
    public HistoryAccess heldHistory() {
        return publicLinkId != null ? HistoryAccess.NONE : historyAccess.within(permission);
    }

    /**
     * The public link a visitor added to make this share, or null for one an owner granted. Such
     * a share needs no accepted invitation (adding the link was the consent) and goes when the
     * link is revoked. See docs/design-notes/public-links.md.
     */
    @Column
    private UUID publicLinkId;

    /** The link's expiry, for a share made from one; null for a share that lives until removed. */
    @Column
    private Instant expiresAt;
}
