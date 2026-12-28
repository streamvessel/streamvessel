package com.streamvessel.be.assistant.consent;

import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;

public interface ConsentRepository extends JpaRepository<Consent, UUID> {

    List<Consent> findByUserIdOrderByCreatedAtAsc(Long userId);

    Optional<Consent> findByIdAndUserId(UUID id, Long userId);

    Optional<Consent> findByUserIdAndConnectionIdAndBucket(Long userId, UUID connectionId, String bucket);
}
