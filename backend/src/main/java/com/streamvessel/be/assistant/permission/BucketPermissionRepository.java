package com.streamvessel.be.assistant.permission;

import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;

public interface BucketPermissionRepository extends JpaRepository<BucketPermission, UUID> {

    List<BucketPermission> findByUserIdOrderByCreatedAtAsc(Long userId);

    Optional<BucketPermission> findByIdAndUserId(UUID id, Long userId);

    Optional<BucketPermission> findByUserIdAndAiServiceIdAndConnectionIdAndBucket(
            Long userId, UUID aiServiceId, UUID connectionId, String bucket);

    void deleteByUserIdAndAiServiceId(Long userId, UUID aiServiceId);
}
