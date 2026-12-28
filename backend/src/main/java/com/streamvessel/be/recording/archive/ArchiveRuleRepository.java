package com.streamvessel.be.recording.archive;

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
import org.springframework.transaction.annotation.Transactional;

public interface ArchiveRuleRepository extends JpaRepository<ArchiveRule, UUID> {

    Optional<ArchiveRule> findBySourceConnectionId(UUID sourceConnectionId);

    Optional<ArchiveRule> findBySourceConnectionIdAndUserId(UUID sourceConnectionId, Long userId);

    List<ArchiveRule> findAllBySourceConnectionIdIn(Collection<UUID> sourceConnectionIds);

    List<ArchiveRule> findAllByDestinationConnectionId(UUID destinationConnectionId);

    /**
     * Due rules, oldest due first, locked so a second worker skips them rather than waiting (-2 is
     * Hibernate's SKIP LOCKED, effective only inside a transaction; the transfer worker's pattern).
     * A rule whose source grant is gone or revoked is paused, not due: it resumes on reconnect. A rule
     * of a provider not in {@code providers} is left to a process configured for it, and one of a
     * company connection waits until its provider is in {@code companyProviders}. A claim older than
     * {@code stale} belonged to a worker that stopped renewing it.
     */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @QueryHints(@QueryHint(name = "jakarta.persistence.lock.timeout", value = "-2"))
    @Query("select r from ArchiveRule r where r.enabled = true and r.nextRunAt <= :now"
            + " and (r.claimedAt is null or r.claimedAt < :stale)"
            + " and exists (select t from OAuthConnectionToken t"
            + " where t.connectionId = r.sourceConnectionId and t.status = 'active'"
            + " and t.provider in :providers"
            + " and (t.grantKind <> 'company' or t.provider in :companyProviders))"
            + " order by r.nextRunAt")
    List<ArchiveRule> claimCandidates(
            @Param("now") Instant now,
            @Param("stale") Instant stale,
            @Param("providers") Collection<String> providers,
            @Param("companyProviders") Collection<String> companyProviders,
            Pageable pageable);

    /** Renews a claim; 0 when this worker no longer holds it. */
    @Modifying
    @Transactional
    @Query("update ArchiveRule r set r.claimedAt = :now where r.id = :id and r.claimedBy = :worker")
    int renewClaim(@Param("id") UUID id, @Param("worker") String worker, @Param("now") Instant now);

    @Modifying
    @Transactional
    @Query("update ArchiveRule r set r.nextRunAt = :now, r.updatedAt = :now"
            + " where r.sourceConnectionId in :ids and r.enabled = true")
    int dueNow(@Param("ids") Collection<UUID> sourceConnectionIds, @Param("now") Instant now);

    @Modifying
    @Transactional
    @Query("delete from ArchiveRule r where r.sourceConnectionId = :id")
    int deleteBySourceConnectionId(@Param("id") UUID sourceConnectionId);
}
