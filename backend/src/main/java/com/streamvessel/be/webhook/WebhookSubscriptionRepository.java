package com.streamvessel.be.webhook;

import com.streamvessel.be.webhook.dto.AutomationStatus;
import jakarta.persistence.LockModeType;
import jakarta.persistence.QueryHint;
import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.jpa.repository.QueryHints;
import org.springframework.data.repository.query.Param;

public interface WebhookSubscriptionRepository extends JpaRepository<WebhookSubscription, UUID> {

    /**
     * The statuses are {@code AutomationStatus.CHECKED}, written as literals so the query matches the
     * partial index on them.
     */
    String DUE_CHECK = " s.status in (com.streamvessel.be.webhook.dto.AutomationStatus.ACTIVE,"
            + " com.streamvessel.be.webhook.dto.AutomationStatus.FAILING) and s.nextCheckAt <= :now"
            + " and (s.takenUntil is null or s.takenUntil < :now)"
            + " and exists (select 1 from WebhookTrustedHost h where h.userId = s.userId and h.host = s.targetHost)";

    List<WebhookSubscription> findAllByUserId(Long userId);

    Optional<WebhookSubscription> findByIdAndUserId(UUID id, Long userId);

    long countByUserId(Long userId);

    @Query("select s.id from WebhookSubscription s where s.tokenId = :tokenId")
    List<UUID> findIdsByTokenId(@Param("tokenId") UUID tokenId);

    /** Subscriptions whose token is revoked, expired or deleted. */
    @Query("""
            select s.id from WebhookSubscription s
            where s.tokenId is not null and not exists (
                select 1 from McpAccessToken t
                where t.id = s.tokenId and t.revokedAt is null and t.expiresAt > :now)""")
    List<UUID> findIdsWithDeadToken(@Param("now") Instant now);

    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("""
            update WebhookSubscription s
            set s.lastSentAt = :at, s.lastStatusCode = :statusCode, s.failingSince = null
            where s.id = :id""")
    int recordDelivered(@Param("id") UUID id, @Param("at") Instant at, @Param("statusCode") Integer statusCode);

    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("""
            update WebhookSubscription s
            set s.lastStatusCode = :statusCode, s.failingSince = coalesce(s.failingSince, :at)
            where s.id = :id""")
    int recordFailed(@Param("id") UUID id, @Param("at") Instant at, @Param("statusCode") Integer statusCode);

    /** A delivered test: ends the failure window without counting as a file sent. */
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("update WebhookSubscription s set s.failingSince = null where s.id = :id")
    int recordRecovered(@Param("id") UUID id);

    /** Only from {@code from}, so a pause or a turn-off in between wins. */
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("update WebhookSubscription s set s.status = :to where s.id = :id and s.status = :from")
    int moveStatus(@Param("id") UUID id, @Param("from") AutomationStatus from, @Param("to") AutomationStatus to);

    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("update WebhookSubscription s set s.missedEvents = s.missedEvents + :count where s.id = :id")
    int addMissed(@Param("id") UUID id, @Param("count") long count);

    /** 1 only for the call that turned it off, so it is announced once. */
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("""
            update WebhookSubscription s set s.status = :disabled, s.version = s.version + 1
            where s.id = :id and s.status in :sending""")
    int turnOff(
            @Param("id") UUID id,
            @Param("sending") Collection<AutomationStatus> sending,
            @Param("disabled") AutomationStatus disabled);

    record TargetHost(UUID id, String host) {}

    @Query("select new com.streamvessel.be.webhook.WebhookSubscriptionRepository$TargetHost(s.id, s.targetHost)"
            + " from WebhookSubscription s where s.id in :ids")
    List<TargetHost> findTargetHosts(@Param("ids") Collection<UUID> ids);

    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("""
            update WebhookSubscription s set s.status = :disabled, s.version = s.version + 1
            where s.id = :id and s.status = :failing and s.failingSince <= :before""")
    int turnOffFailingSince(
            @Param("id") UUID id,
            @Param("failing") AutomationStatus failing,
            @Param("before") Instant before,
            @Param("disabled") AutomationStatus disabled);

    @Query("select s.userId from WebhookSubscription s where s.id = :id")
    Optional<Long> findUserIdById(@Param("id") UUID id);

    @Query("select s.id from WebhookSubscription s where s.status = :failing and s.failingSince <= :before")
    List<UUID> findIdsFailingSince(@Param("failing") AutomationStatus failing, @Param("before") Instant before);
    /**
     * Locked so a second worker skips these rows rather than waiting: -2 is Hibernate's SKIP LOCKED,
     * effective only inside a transaction. A "taken until" mark that ran out belongs to a worker that
     * died mid-check.
     */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @QueryHints(@QueryHint(name = "jakarta.persistence.lock.timeout", value = "-2"))
    @Query("select s from WebhookSubscription s where" + DUE_CHECK + " order by s.nextCheckAt")
    List<WebhookSubscription> lockDueChecks(@Param("now") Instant now, Pageable pageable);

    /** Only spares other workers a second listing; whether a result is saved is {@code watchRevision}'s job. */
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("update WebhookSubscription s set s.takenUntil = :until where s.id in :ids")
    int markTaken(@Param("ids") Collection<UUID> ids, @Param("until") Instant until);

    /**
     * Locked until the caller's transaction ends, so an API change waits for a folder check saving
     * the same row instead of failing at commit as stale.
     */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select s from WebhookSubscription s where s.id = :id and s.userId = :userId")
    Optional<WebhookSubscription> findByIdAndUserIdAndLock(@Param("id") UUID id, @Param("userId") Long userId);

    /** For the lag metric; null when no check is waiting. */
    @Query("select min(s.nextCheckAt) from WebhookSubscription s where" + DUE_CHECK)
    Instant oldestWaitingSince(@Param("now") Instant now);
}
