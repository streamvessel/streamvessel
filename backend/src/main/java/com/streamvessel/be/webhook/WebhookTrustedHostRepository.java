package com.streamvessel.be.webhook;

import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;

public interface WebhookTrustedHostRepository extends JpaRepository<WebhookTrustedHost, UUID> {

    List<WebhookTrustedHost> findAllByUserIdOrderByHost(Long userId);

    Optional<WebhookTrustedHost> findByUserIdAndHost(Long userId, String host);

    Optional<WebhookTrustedHost> findByIdAndUserId(UUID id, Long userId);

    boolean existsByUserIdAndHost(Long userId, String host);
}
