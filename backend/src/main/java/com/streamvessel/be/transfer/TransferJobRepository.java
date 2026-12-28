package com.streamvessel.be.transfer;

import jakarta.persistence.LockModeType;
import jakarta.persistence.QueryHint;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.domain.Limit;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.jpa.repository.QueryHints;
import org.springframework.data.repository.query.Param;
import org.springframework.transaction.annotation.Transactional;

public interface TransferJobRepository extends JpaRepository<TransferJob, UUID> {

    /**
     * The user's running jobs, then their queued ones, then the finished, newest first within each. A
     * limit then drops old finished jobs before one still under way, which may be the oldest of all.
     */
    @Query("""
           select j.id as id, j.status as status, j.mode as mode, j.sourceBucket as sourceBucket,
                  j.sourcePrefix as sourcePrefix, j.destinationBucket as destinationBucket,
                  j.destinationPrefix as destinationPrefix, j.objectsTotal as objectsTotal,
                  j.objectsDone as objectsDone, j.objectsFailed as objectsFailed,
                  j.bytesTotal as bytesTotal, j.bytesDone as bytesDone,
                  j.serverSideBytes as serverSideBytes, j.errorText as errorText,
                  j.createdAt as createdAt, j.startedAt as startedAt, j.finishedAt as finishedAt
           from TransferJob j
           where j.userId = :userId
           order by case
                      when j.status in (com.streamvessel.be.transfer.TransferStatus.RUNNING,
                                        com.streamvessel.be.transfer.TransferStatus.CANCELLING) then 0
                      when j.status = com.streamvessel.be.transfer.TransferStatus.QUEUED then 1
                      else 2
                    end, j.createdAt desc
           """)
    List<ListedTransferJob> findSummaries(@Param("userId") Long userId, Limit limit);

    Optional<TransferJob> findByIdAndUserId(UUID id, Long userId);

    /**
     * The oldest queued jobs. A lock timeout of -2 is Hibernate's SKIP_LOCKED, so concurrent
     * workers skip each other's rows instead of waiting. It works only inside a transaction.
     */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @QueryHints(@QueryHint(name = "jakarta.persistence.lock.timeout", value = "-2"))
    @Query(
            "select j from TransferJob j where j.status = com.streamvessel.be.transfer.TransferStatus.QUEUED order by j.createdAt")
    List<TransferJob> claimCandidates(Pageable pageable);

    /**
     * Status alone, only for {@link TransferRunner#handleUnownedFinalise}, whose next write checks
     * the claim itself. Anything deciding whether to go on needs {@link #findOwnershipById}.
     */
    @Query("select j.status from TransferJob j where j.id = :id")
    Optional<TransferStatus> findStatusById(@Param("id") UUID id);

    /**
     * Status with the claim that owns the row. After the reaper hands a job to a second worker the
     * row reads {@code RUNNING} again, so status alone cannot tell a worker the job is still its
     * own.
     */
    @Query("select new com.streamvessel.be.transfer.JobOwnership(j.status, j.workerId, j.attempt) "
            + "from TransferJob j where j.id = :id")
    Optional<JobOwnership> findOwnershipById(@Param("id") UUID id);

    /**
     * Progress columns only, never {@code status}: the runner's entity is detached, and its stale
     * status would overwrite a {@code CANCELLING} set since.
     *
     * The {@code workerId} and {@code attempt} match keeps a worker the reaper gave up on from
     * overwriting the next attempt's counters and refreshing its heartbeat. The {@code RUNNING}
     * match stops one whose cancelled job the reaper already settled. Zero rows means the caller
     * must stop.
     */
    @Modifying
    @Transactional
    @Query("""
           update TransferJob j
           set j.objectsDone = :objectsDone, j.objectsFailed = :objectsFailed,
               j.bytesDone = :bytesDone, j.serverSideBytes = :serverSideBytes,
               j.heartbeatAt = :heartbeatAt
           where j.id = :id and j.workerId = :workerId and j.attempt = :attempt
             and j.status = com.streamvessel.be.transfer.TransferStatus.RUNNING
           """)
    int recordProgress(
            @Param("id") UUID id,
            @Param("workerId") String workerId,
            @Param("attempt") int attempt,
            @Param("objectsDone") long objectsDone,
            @Param("objectsFailed") long objectsFailed,
            @Param("bytesDone") long bytesDone,
            @Param("serverSideBytes") long serverSideBytes,
            @Param("heartbeatAt") Instant heartbeatAt);

    /**
     * The totals so far, clearing what an earlier attempt counted, since every attempt recounts
     * from scratch. Written at page boundaries of a long listing and once at its end. Fenced like
     * {@link #recordProgress}, for the same reasons.
     */
    @Modifying
    @Transactional
    @Query("""
           update TransferJob j
           set j.objectsTotal = :objectsTotal, j.bytesTotal = :bytesTotal,
               j.objectsDone = 0, j.objectsFailed = 0, j.bytesDone = 0, j.serverSideBytes = 0,
               j.errorText = null, j.heartbeatAt = :heartbeatAt
           where j.id = :id and j.workerId = :workerId and j.attempt = :attempt
             and j.status = com.streamvessel.be.transfer.TransferStatus.RUNNING
           """)
    int recordTotals(
            @Param("id") UUID id,
            @Param("workerId") String workerId,
            @Param("attempt") int attempt,
            @Param("objectsTotal") long objectsTotal,
            @Param("bytesTotal") long bytesTotal,
            @Param("heartbeatAt") Instant heartbeatAt);

    /**
     * The terminal write. The {@code workerId} and {@code attempt} match keeps a stale worker's
     * outcome off a job another has claimed. The {@code RUNNING} match keeps it from replacing a
     * cancel that landed after its last check; the caller then falls back to {@link
     * #finalizeCancelledIfOwned}.
     */
    @Modifying
    @Transactional
    @Query("""
           update TransferJob j
           set j.status = :status, j.errorText = :errorText, j.objectsDone = :objectsDone,
               j.objectsFailed = :objectsFailed, j.bytesDone = :bytesDone,
               j.serverSideBytes = :serverSideBytes, j.finishedAt = :finishedAt, j.heartbeatAt = :heartbeatAt
           where j.id = :id and j.workerId = :workerId and j.attempt = :attempt
             and j.status = com.streamvessel.be.transfer.TransferStatus.RUNNING
           """)
    int finalizeIfOwned(
            @Param("id") UUID id,
            @Param("workerId") String workerId,
            @Param("attempt") int attempt,
            @Param("status") TransferStatus status,
            @Param("errorText") String errorText,
            @Param("objectsDone") long objectsDone,
            @Param("objectsFailed") long objectsFailed,
            @Param("bytesDone") long bytesDone,
            @Param("serverSideBytes") long serverSideBytes,
            @Param("finishedAt") Instant finishedAt,
            @Param("heartbeatAt") Instant heartbeatAt);

    /**
     * The terminal write when {@link #finalizeIfOwned} matched nothing because a cancel landed
     * first. This worker must still own the job.
     */
    @Modifying
    @Transactional
    @Query("""
           update TransferJob j
           set j.status = com.streamvessel.be.transfer.TransferStatus.CANCELLED, j.errorText = :errorText,
               j.objectsDone = :objectsDone, j.objectsFailed = :objectsFailed, j.bytesDone = :bytesDone,
               j.serverSideBytes = :serverSideBytes, j.finishedAt = :finishedAt, j.heartbeatAt = :heartbeatAt
           where j.id = :id and j.workerId = :workerId and j.attempt = :attempt
             and j.status = com.streamvessel.be.transfer.TransferStatus.CANCELLING
           """)
    int finalizeCancelledIfOwned(
            @Param("id") UUID id,
            @Param("workerId") String workerId,
            @Param("attempt") int attempt,
            @Param("errorText") String errorText,
            @Param("objectsDone") long objectsDone,
            @Param("objectsFailed") long objectsFailed,
            @Param("bytesDone") long bytesDone,
            @Param("serverSideBytes") long serverSideBytes,
            @Param("finishedAt") Instant finishedAt,
            @Param("heartbeatAt") Instant heartbeatAt);

    /**
     * Jobs whose worker stopped reporting. A null heartbeat counts: nobody is reporting on that
     * job.
     */
    @Query("""
           select j from TransferJob j
           where j.status in (com.streamvessel.be.transfer.TransferStatus.RUNNING,
                              com.streamvessel.be.transfer.TransferStatus.CANCELLING)
             and (j.heartbeatAt is null or j.heartbeatAt < :cutoff)
           """)
    List<TransferJob> findStale(@Param("cutoff") Instant cutoff);

    /**
     * Matches only the {@code heartbeatAt} the reaper read, so a worker that reports in between
     * keeps its job. Also matches {@code RUNNING}, because a cancel does not touch the heartbeat
     * and would otherwise be undone.
     */
    @Modifying
    @Transactional
    @Query("""
           update TransferJob j
           set j.status = com.streamvessel.be.transfer.TransferStatus.QUEUED, j.workerId = null,
               j.attempt = j.attempt + 1, j.heartbeatAt = :now
           where j.id = :id and j.heartbeatAt is not distinct from :observedHeartbeatAt
             and j.status = com.streamvessel.be.transfer.TransferStatus.RUNNING
           """)
    int requeueIfUnchanged(
            @Param("id") UUID id, @Param("observedHeartbeatAt") Instant observedHeartbeatAt, @Param("now") Instant now);

    /**
     * Ends a stale job that has used its last attempt, under the same two guards as {@link
     * #requeueIfUnchanged}: {@code PARTIAL} if any attempt transferred an object, else {@code
     * FAILED}. It reads the object rows because the job's counters cover only its last attempt.
     */
    @Modifying
    @Transactional
    @Query("""
           update TransferJob j
           set j.status = case
                   when exists (
                       select 1 from TransferJobObject o
                       where o.jobId = j.id
                         and o.outcome = com.streamvessel.be.transfer.TransferObjectOutcome.SUCCEEDED)
                   then com.streamvessel.be.transfer.TransferStatus.PARTIAL
                   else com.streamvessel.be.transfer.TransferStatus.FAILED
               end,
               j.errorText = :errorText, j.finishedAt = :now, j.heartbeatAt = :now
           where j.id = :id and j.heartbeatAt is not distinct from :observedHeartbeatAt
             and j.status = com.streamvessel.be.transfer.TransferStatus.RUNNING
           """)
    int giveUpIfUnchanged(
            @Param("id") UUID id,
            @Param("observedHeartbeatAt") Instant observedHeartbeatAt,
            @Param("errorText") String errorText,
            @Param("now") Instant now);

    /**
     * Same heartbeat guard as {@link #requeueIfUnchanged}, for the job whose cancellation was in
     * flight, plus the same {@code status} guard so a change in the gap fails the match here too.
     */
    @Modifying
    @Transactional
    @Query("""
           update TransferJob j
           set j.status = com.streamvessel.be.transfer.TransferStatus.CANCELLED, j.finishedAt = :now,
               j.heartbeatAt = :now
           where j.id = :id and j.heartbeatAt is not distinct from :observedHeartbeatAt
             and j.status = com.streamvessel.be.transfer.TransferStatus.CANCELLING
           """)
    int cancelIfUnchanged(
            @Param("id") UUID id, @Param("observedHeartbeatAt") Instant observedHeartbeatAt, @Param("now") Instant now);

    /**
     * Cancels only a job still QUEUED, so a claim that lands first is not overwritten. Zero rows
     * means the job moved on; re-read and decide again.
     */
    @Modifying
    @Transactional
    @Query("""
           update TransferJob j
           set j.status = com.streamvessel.be.transfer.TransferStatus.CANCELLED, j.finishedAt = :finishedAt
           where j.id = :id and j.status = com.streamvessel.be.transfer.TransferStatus.QUEUED
           """)
    int cancelIfQueued(@Param("id") UUID id, @Param("finishedAt") Instant finishedAt);

    /**
     * Asks a job still RUNNING to stop, without touching the counters the worker keeps writing.
     * Zero rows means it finished in between; re-read and decide again.
     */
    @Modifying
    @Transactional
    @Query("""
           update TransferJob j
           set j.status = com.streamvessel.be.transfer.TransferStatus.CANCELLING
           where j.id = :id and j.status = com.streamvessel.be.transfer.TransferStatus.RUNNING
           """)
    int cancelIfRunning(@Param("id") UUID id);
}
