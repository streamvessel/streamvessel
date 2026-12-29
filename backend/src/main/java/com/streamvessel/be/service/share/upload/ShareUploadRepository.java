package com.streamvessel.be.service.share.upload;

import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.UUID;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.transaction.annotation.Transactional;

public interface ShareUploadRepository extends JpaRepository<ShareUpload, UUID> {

    List<ShareUpload> findAllByShareIdAndBucketAndObjectKeyIn(UUID shareId, String bucket, Collection<String> keys);

    long countByShareIdAndUploadedAtIsNull(UUID shareId);

    List<ShareUpload> findAllByShareIdAndUploadedAtIsNullOrderBySignedAtDesc(UUID shareId, Pageable page);

    List<ShareUpload> findAllByShareIdAndUploadedAtIsNotNullOrderByUploadedAtDesc(UUID shareId, Pageable page);

    /** The newest settled upload per share, for the owner's people list. */
    @Query("SELECT u.shareId AS shareId, MAX(u.uploadedAt) AS lastUploadAt FROM ShareUpload u"
            + " WHERE u.shareId IN :shareIds AND u.uploadedAt IS NOT NULL GROUP BY u.shareId")
    List<LastUpload> findLastUploads(@Param("shareIds") Collection<UUID> shareIds);

    @Modifying
    @Transactional
    @Query("DELETE FROM ShareUpload u WHERE u.shareId = :shareId")
    int deleteAllByShareId(@Param("shareId") UUID shareId);

    interface LastUpload {
        UUID getShareId();

        Instant getLastUploadAt();
    }
}
