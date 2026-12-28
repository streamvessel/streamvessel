package com.streamvessel.be.transfer;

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

@Entity
@Table(name = "transfer_jobs")
@Getter
@Setter
public class TransferJob implements TransferJobSummary {
    @Id
    @Column(nullable = false, updatable = false)
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(nullable = false)
    private Long userId;

    @Column(nullable = false)
    private UUID sourceConnectionId;

    @Column(nullable = false, length = 255)
    private String sourceBucket;

    @Column(nullable = false, length = 1024)
    private String sourcePrefix;

    /** JSON array of keys when the user chose specific objects; null means the whole prefix. */
    @Column(columnDefinition = "text")
    private String sourceKeys;

    @Column(nullable = false)
    private UUID destinationConnectionId;

    @Column(nullable = false, length = 255)
    private String destinationBucket;

    @Column(nullable = false, length = 1024)
    private String destinationPrefix;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 16)
    private TransferMode mode;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 16)
    private TransferStatus status = TransferStatus.QUEUED;

    @Column(nullable = false)
    private long objectsTotal = 0;

    @Column(nullable = false)
    private long objectsDone = 0;

    @Column(nullable = false)
    private long objectsFailed = 0;

    @Column(nullable = false)
    private long bytesTotal = 0;

    @Column(nullable = false)
    private long bytesDone = 0;

    @Column(nullable = false)
    private long serverSideBytes = 0;

    @Column(columnDefinition = "text")
    private String errorText;

    @Column(length = 255)
    private String workerId;

    /** Raised each time the reaper requeues this job; fences a stale worker's writes from a newer
     *  attempt's claim. */
    @Column(nullable = false)
    private int attempt = 0;

    @Column(nullable = false)
    private Instant createdAt;

    @Column
    private Instant startedAt;

    @Column
    private Instant finishedAt;

    @Column
    private Instant heartbeatAt;
}
