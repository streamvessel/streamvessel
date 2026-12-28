package com.streamvessel.be.webhook;

import com.streamvessel.be.webhook.dto.AutomationStatus;
import com.streamvessel.be.webhook.dto.DeliveryStatus;
import jakarta.persistence.LockModeType;
import jakarta.persistence.QueryHint;
import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.UUID;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.jpa.repository.QueryHints;
import org.springframework.data.repository.query.Param;

public interface WebhookDeliveryRepository extends JpaRepository<WebhookDelivery, UUID> {

    long countBySubscriptionIdAndStatus(UUID subscriptionId, DeliveryStatus status);

    List<WebhookDelivery> findAllBySubscriptionIdOrderByCreatedAtDesc(UUID subscriptionId, Limit limit);

    /** Failed so far: dead, or pending after at least one failed attempt. */
    @Query("""
            select d from WebhookDelivery d
            where d.subscriptionId = :subscriptionId
              and (d.status = :dead or (d.status = :pending and d.attempt > 0))
            order by d.createdAt desc""")
    List<WebhookDelivery> findFailed(
            @Param("subscriptionId") UUID subscriptionId,
            @Param("dead") DeliveryStatus dead,
            @Param("pending") DeliveryStatus pending,
            Limit limit);

    @Modifying
    @Query("delete from WebhookDelivery d where d.subscriptionId in :ids")
    void deleteAllBySubscriptionIdIn(@Param("ids") Collection<UUID> ids);

    /** Locked so a second worker skips them rather than waiting: -2 is Hibernate's SKIP LOCKED, effective only inside a transaction. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @QueryHints(@QueryHint(name = "jakarta.persistence.lock.timeout", value = "-2"))
    @Query("""
            select d from WebhookDelivery d
            where d.status = :pending and d.test = false and d.nextAttemptAt <= :now
              and exists (select 1 from WebhookSubscription s
                          where s.id = d.subscriptionId and s.status in :sending
                            and s.targetHost not in :fullHosts
                            and exists (select 1 from WebhookTrustedHost h
                                        where h.userId = s.userId and h.host = s.targetHost))
            order by d.nextAttemptAt""")
    List<WebhookDelivery> claimCandidates(
            @Param("pending") DeliveryStatus pending,
            @Param("now") Instant now,
            @Param("sending") Collection<AutomationStatus> sending,
            @Param("fullHosts") Collection<String> fullHosts,
            Limit limit);

    /** {@code lease} is the {@code nextAttemptAt} this worker claimed with; 0 when another worker has since taken the delivery over. */
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("""
            update WebhookDelivery d
            set d.status = :status, d.attempt = :attempt, d.nextAttemptAt = :nextAttemptAt,
                d.lastAttemptAt = :at, d.lastStatusCode = :statusCode, d.lastError = :error,
                d.lastDurationMs = :durationMs
            where d.id = :id and d.status = :pending and d.nextAttemptAt = :lease""")
    int recordAttempt(
            @Param("id") UUID id,
            @Param("lease") Instant lease,
            @Param("pending") DeliveryStatus pending,
            @Param("status") DeliveryStatus status,
            @Param("attempt") int attempt,
            @Param("nextAttemptAt") Instant nextAttemptAt,
            @Param("at") Instant at,
            @Param("statusCode") Integer statusCode,
            @Param("error") String error,
            @Param("durationMs") Long durationMs);

    /** Hands a claimed delivery back without an attempt, due again at {@code at}. */
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("""
            update WebhookDelivery d set d.nextAttemptAt = :at
            where d.id = :id and d.status = :pending and d.nextAttemptAt = :lease""")
    int release(
            @Param("id") UUID id,
            @Param("lease") Instant lease,
            @Param("pending") DeliveryStatus pending,
            @Param("at") Instant at);

    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("""
            update WebhookDelivery d
            set d.status = :dead, d.nextAttemptAt = null, d.lastAttemptAt = :at, d.lastError = :reason
            where d.subscriptionId = :subscriptionId and d.status = :pending""")
    int endPending(
            @Param("subscriptionId") UUID subscriptionId,
            @Param("pending") DeliveryStatus pending,
            @Param("dead") DeliveryStatus dead,
            @Param("at") Instant at,
            @Param("reason") String reason);

    long countByStatus(DeliveryStatus status);

    /** Ages a delivery by when it finished, so one that waited long behind a pause stays visible after it ends. */
    @Modifying
    @Query("""
            delete from WebhookDelivery d
            where coalesce(d.lastAttemptAt, d.createdAt) < :before and d.status <> :pending""")
    int deleteFinishedBefore(@Param("before") Instant before, @Param("pending") DeliveryStatus pending);
}
