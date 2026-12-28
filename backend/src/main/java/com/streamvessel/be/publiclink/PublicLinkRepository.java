package com.streamvessel.be.publiclink;

import jakarta.persistence.LockModeType;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface PublicLinkRepository extends JpaRepository<PublicLink, UUID> {

    Optional<PublicLink> findByTokenHash(String tokenHash);

    /**
     * The link, locked until the transaction ends. Adding and revoking both take it, so an add that
     * read the link before a revoke cannot insert its share after the revoke deleted the link's.
     */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT l FROM PublicLink l WHERE l.id = :id AND l.userId = :userId")
    Optional<PublicLink> lockByIdAndUserId(@Param("id") UUID id, @Param("userId") Long userId);

    List<PublicLink> findAllByUserIdOrderByCreatedAtDesc(Long userId);

    List<PublicLink> findAllByUserIdAndConnectionIdOrderByCreatedAtDesc(Long userId, UUID connectionId);
}
