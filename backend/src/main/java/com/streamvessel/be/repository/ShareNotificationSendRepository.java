package com.streamvessel.be.repository;

import com.streamvessel.be.repository.entity.ShareNotificationSendEntity;
import java.time.Instant;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

public interface ShareNotificationSendRepository extends JpaRepository<ShareNotificationSendEntity, UUID> {

    long countByRecipientEmailAndSentAtAfter(String recipientEmail, Instant since);

    long countBySentAtAfter(Instant since);

    /**
     * Bounded: an unbounded DELETE would hold locks and WAL for however large the backlog got.
     * Native SQL because JPQL cannot express the limit. Mirrors LoginChallengeRepository.
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    @Modifying
    @Query(nativeQuery = true, value = """
            DELETE FROM share_notification_sends WHERE id IN (
                SELECT id FROM share_notification_sends WHERE sent_at < :cutoff
                ORDER BY sent_at FETCH FIRST :maxRows ROWS ONLY)""")
    int deleteOlderThan(@Param("cutoff") Instant cutoff, @Param("maxRows") int maxRows);
}
