package com.streamvessel.be.transfer;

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
 * A multipart upload still open for one (job, source key), recorded as its parts land so a later
 * attempt can resume it. An object that fails keeps its row for that reason. See {@code
 * docs/design-notes/transfer-engine.md}.
 */
@Entity
@Table(
        name = "transfer_job_object_uploads",
        uniqueConstraints = @UniqueConstraint(columnNames = {"job_id", "source_key"}))
@Getter
@Setter
public class TransferJobObjectUpload {
    @Id
    @Column(nullable = false, updatable = false)
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(nullable = false)
    private UUID jobId;

    @Column(nullable = false, length = 1024)
    private String sourceKey;

    @Column(nullable = false, length = 2048)
    private String destinationKey;

    @Column(nullable = false, columnDefinition = "text")
    private String uploadId;

    /** The size the parts already sent were cut to. An attempt that computes another cannot resume. */
    @Column(nullable = false)
    private long partSize;

    /**
     * The source revision every part is pinned to. A row with a null value can never be resumed,
     * only replaced.
     *
     * Not named {@code expectedETag}: the naming strategy would map that to {@code expectedetag},
     * which is not the migration's column.
     */
    @Column(length = 1024)
    private String expectedEtag;

    /**
     * The {@code ObjectAttributes} the upload was opened with, as JSON. Compared on resume, because
     * a metadata-only replacement of the source keeps its ETag.
     */
    @Column(nullable = false, columnDefinition = "text")
    private String attributes;

    /** Every completed part, as JSON, in ascending order. */
    @Column(nullable = false, columnDefinition = "text")
    private String parts;

    /**
     * Earlier uploads for this key that were aborted but not confirmed gone, as a JSON array. The
     * row is deleted only once these and {@code uploadId} are all confirmed gone. Null on a row
     * written before the column existed, and read as empty.
     */
    @Column(columnDefinition = "text")
    private String abandonedUploadIds;

    @Column(nullable = false)
    private Instant updatedAt;
}
