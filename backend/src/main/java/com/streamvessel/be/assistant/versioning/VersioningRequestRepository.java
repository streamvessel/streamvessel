package com.streamvessel.be.assistant.versioning;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;

public interface VersioningRequestRepository extends JpaRepository<VersioningRequest, UUID> {

    Optional<VersioningRequest> findFirstByRequesterUserIdAndConnectionIdAndBucketAndSentAtAfterOrderBySentAtDesc(
            Long requesterUserId, UUID connectionId, String bucket, Instant after);

    long countByOwnerUserIdAndSentAtAfter(Long ownerUserId, Instant after);

    long countByRequesterUserIdAndConnectionIdAndSentAtAfter(Long requesterUserId, UUID connectionId, Instant after);

    List<VersioningRequest> findByOwnerUserIdAndDismissedAtIsNullOrderBySentAtDesc(Long ownerUserId);

    Optional<VersioningRequest> findByIdAndOwnerUserId(UUID id, Long ownerUserId);
}
