package com.streamvessel.be.assistant.aiservice;

import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;

public interface AiServiceRepository extends JpaRepository<AiService, UUID> {

    List<AiService> findByUserIdOrderByCreatedAtAsc(Long userId);

    Optional<AiService> findByIdAndUserId(UUID id, Long userId);

    long countByUserId(Long userId);
}
