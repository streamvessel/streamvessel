package com.streamvessel.be.transfer;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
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
 * One object as a {@link TransferJob} finished it, for the job's owner to read. See {@code
 * docs/design-notes/transfer-engine.md}.
 */
@Entity
@Table(name = "transfer_job_objects", uniqueConstraints = @UniqueConstraint(columnNames = {"job_id", "source_key"}))
@Getter
@Setter
public class TransferJobObject {
    @Id
    @Column(nullable = false, updatable = false)
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(nullable = false)
    private UUID jobId;

    @Column(nullable = false, length = 1024)
    private String sourceKey;

    /** Up to 1024 for {@code destinationPrefix} plus up to 1024 for the rest of the source key. */
    @Column(nullable = false, length = 2048)
    private String destinationKey;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 16)
    private TransferObjectOutcome outcome;

    @Column(nullable = false)
    private long bytes;

    /** Null on a failure, which may come before anyone knows. */
    private Boolean serverSide;

    /**
     * The source's headers and user metadata when this row was written, as JSON. Only on a MOVE's
     * {@code SUCCEEDED} row, so a later attempt can check the source before finishing the delete.
     */
    @Column(columnDefinition = "text")
    private String sourceRevision;

    @Column(columnDefinition = "text")
    private String errorText;

    @Column(nullable = false)
    private Instant finishedAt;
}
