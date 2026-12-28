package com.streamvessel.be.recording.archive;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.Instant;
import java.time.LocalDate;
import java.util.UUID;
import lombok.Getter;
import lombok.Setter;

/** A recordings connection's archive rule (V034): at most one per source connection. */
@Entity
@Table(name = "archive_rules")
@Getter
@Setter
public class ArchiveRule {

    @Id
    @Column(nullable = false, updatable = false)
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(nullable = false)
    private Long userId;

    @Column(nullable = false, unique = true)
    private UUID sourceConnectionId;

    @Column(nullable = false)
    private UUID destinationConnectionId;

    @Column(nullable = false)
    private String destinationBucket;

    /** {@code ''} or {@code a/b/}. */
    @Column(nullable = false, length = 1024)
    private String destinationPrefix;

    /** Comma-separated recording kinds, e.g. {@code VIDEO,AUDIO}. */
    @Column(nullable = false)
    private String kinds;

    /**
     * Comma-separated provider users on a company connection (Zoom user ids, Webex emails); null
     * means every user. The column keeps its V034 name.
     */
    @Column(name = "zoom_user_ids", columnDefinition = "text")
    private String sourceUserIds;

    /** The emails of {@link #sourceUserIds}, in the same order; null when it is. */
    @Column(columnDefinition = "text")
    private String sourceUserEmails;

    /** {@code KEEP}, {@code TRASH} or {@code DELETE}. */
    @Column(nullable = false, length = 16)
    private String afterCopy;

    @Column(nullable = false)
    private int trashAfterDays;

    @Column(nullable = false)
    private int intervalHours;

    @Column(nullable = false)
    private LocalDate archiveFrom;

    @Column(nullable = false)
    private boolean enabled;

    @Column
    private Instant nextRunAt;

    @Column
    private Instant lastRunAt;

    /** {@code OK}, {@code PARTIAL}, {@code FAILED} or, while claimed, {@code RUNNING}. */
    @Column(length = 16)
    private String lastRunStatus;

    @Column(length = 1024)
    private String lastError;

    /** The day up to which a sweep finished with no failures; the next walk starts 3 days before it. */
    @Column
    private LocalDate watermark;

    @Column(length = 64)
    private String claimedBy;

    /** Set at the claim and renewed per file and per part, so a dead worker's claim goes stale. */
    @Column
    private Instant claimedAt;

    @Column(nullable = false)
    private Instant createdAt;

    @Column(nullable = false)
    private Instant updatedAt;
}
