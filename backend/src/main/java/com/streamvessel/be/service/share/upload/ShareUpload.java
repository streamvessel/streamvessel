package com.streamvessel.be.service.share.upload;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Index;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;
import java.time.Instant;
import java.util.UUID;
import lombok.Getter;
import lombok.Setter;

/**
 * One file an Upload only recipient sent through one share. Waiting while {@code uploadedAt} is
 * null: the link was signed, and the object has not been seen yet.
 */
@Entity
@Table(
        name = "share_uploads",
        indexes = @Index(columnList = "share_id, uploaded_at", name = "idx_share_uploads_uploaded"),
        uniqueConstraints =
                @UniqueConstraint(
                        name = "uq_share_uploads_key",
                        columnNames = {"share_id", "bucket", "object_key"}))
@Getter
@Setter
public class ShareUpload {

    @Id
    @Column(nullable = false, updatable = false)
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(nullable = false)
    private UUID shareId;

    @Column(nullable = false, length = 255)
    private String bucket;

    @Column(nullable = false, length = 1024)
    private String objectKey;

    /** Null when the storage reported no length, or before the upload is settled. */
    @Column
    private Long size;

    /** When the backend signed the single-PUT link; null for a multipart upload. */
    @Column
    private Instant signedAt;

    @Column
    private Instant linkExpiresAt;

    /** The object's own last-modified time once seen; null while waiting. */
    @Column
    private Instant uploadedAt;

    boolean isWaiting() {
        return uploadedAt == null;
    }
}
