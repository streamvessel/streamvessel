package com.streamvessel.be.recording.archive;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;
import java.time.Instant;
import java.util.UUID;
import lombok.Getter;
import lombok.Setter;

/**
 * One recording file a rule handled (V034). It records where the copy went, so the trash step verifies
 * that very object, even after the rule's destination is changed.
 */
@Entity
@Table(
        name = "archive_items",
        uniqueConstraints =
                @UniqueConstraint(
                        name = "uq_archive_items_rule_file",
                        columnNames = {"rule_id", "file_id"}))
@Getter
@Setter
public class ArchiveItem {

    public static final String COPIED = "COPIED";
    public static final String TRASHED = "TRASHED";
    public static final String DELETED = "DELETED";
    public static final String FAILED = "FAILED";
    /** A copy under way, or cut short with its multipart upload still open ({@code uploadId}). */
    public static final String COPYING = "COPYING";

    @Id
    @Column(nullable = false, updatable = false)
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(nullable = false)
    private UUID ruleId;

    /** The provider user it was listed under. The column keeps its V034 name. */
    @Column(name = "zoom_user_id", nullable = false)
    private String sourceUserId;

    /** The provider's recording: a Zoom meeting UUID, a Webex recording id. The column keeps its V034 name. */
    @Column(name = "meeting_uuid", nullable = false)
    private String recordingId;

    @Column(nullable = false)
    private String fileId;

    @Column(nullable = false, length = 512)
    private String name;

    @Column(nullable = false)
    private UUID destinationConnectionId;

    @Column(nullable = false)
    private String destinationBucket;

    @Column(nullable = false, length = 2048)
    private String destinationKey;

    @Column(nullable = false)
    private long size;

    @Column(nullable = false, length = 16)
    private String status;

    @Column(nullable = false)
    private int attempts;

    @Column(length = 1024)
    private String error;

    /** The destination's open multipart upload for this file (V035), so a copy cut short resumes. */
    @Column(length = 1024)
    private String uploadId;

    @Column
    private Instant recordingStart;

    @Column
    private Instant copiedAt;

    @Column
    /** When the file was trashed, or deleted under a {@code DELETE} rule. */
    private Instant trashedAt;

    @Column(nullable = false)
    private Instant updatedAt;
}
