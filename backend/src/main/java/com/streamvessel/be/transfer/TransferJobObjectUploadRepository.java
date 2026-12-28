package com.streamvessel.be.transfer;

import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.transaction.annotation.Transactional;

public interface TransferJobObjectUploadRepository extends JpaRepository<TransferJobObjectUpload, UUID> {

    Optional<TransferJobObjectUpload> findByJobIdAndSourceKey(UUID jobId, String sourceKey);

    /**
     * Terminal jobs that still hold checkpoints, such as one cancelled while queued. Nothing claims
     * a terminal job again, so nothing else would abort their uploads.
     */
    @Query(
            "select u.jobId from TransferJobObjectUpload u, TransferJob j where j.id = u.jobId and j.status in :terminal group by u.jobId order by min(u.updatedAt) asc")
    List<UUID> findJobIdsOfTerminalJobs(@Param("terminal") Collection<TransferStatus> terminal, Pageable page);

    /**
     * Moves a job to the back of the sweep, so one whose abort keeps failing cannot hold up the
     * rest.
     */
    @Modifying
    @Transactional
    @Query("update TransferJobObjectUpload u set u.updatedAt = :now where u.jobId = :jobId")
    void touchAll(@Param("jobId") UUID jobId, @Param("now") Instant now);

    /** Without the parts manifest, which can be hundreds of kilobytes per object. */
    @Query("select new com.streamvessel.be.transfer.OpenUpload(u.sourceKey, u.destinationKey, u.uploadId, "
            + "u.abandonedUploadIds) from TransferJobObjectUpload u where u.jobId = :jobId")
    List<OpenUpload> findOpenUploads(@Param("jobId") UUID jobId, Pageable page);

    /**
     * Read once per run, without the parts manifest: a resume takes the landed parts from the
     * provider.
     */
    @Query(
            "select new com.streamvessel.be.transfer.StoredCheckpoint(u.sourceKey, u.uploadId, u.partSize, "
                    + "u.expectedEtag, u.attributes, u.abandonedUploadIds) from TransferJobObjectUpload u where u.jobId = :jobId")
    List<StoredCheckpoint> findCheckpoints(@Param("jobId") UUID jobId);

    /** Run before writing a key's new checkpoint. */
    @Modifying
    @Transactional
    @Query("delete from TransferJobObjectUpload u where u.jobId = :jobId and u.sourceKey = :sourceKey")
    void deleteByJobIdAndSourceKey(@Param("jobId") UUID jobId, @Param("sourceKey") String sourceKey);

    /** Unconditional: the caller has confirmed that every upload these rows name is gone. */
    @Modifying
    @Transactional
    @Query("delete from TransferJobObjectUpload u where u.jobId = :jobId and u.sourceKey in :sourceKeys")
    void deleteByJobIdAndSourceKeyIn(@Param("jobId") UUID jobId, @Param("sourceKeys") Collection<String> sourceKeys);

    /**
     * For objects that finished: keeps a row still naming an abandoned upload not confirmed gone,
     * since nothing else would ever abort it. {@code abandonOpenUploads} takes it once the job is
     * terminal.
     */
    @Modifying
    @Transactional
    @Query("delete from TransferJobObjectUpload u where u.jobId = :jobId and u.sourceKey in :sourceKeys "
            + "and (u.abandonedUploadIds is null or u.abandonedUploadIds = '[]')")
    void deleteFinishedByJobIdAndSourceKeyIn(
            @Param("jobId") UUID jobId, @Param("sourceKeys") Collection<String> sourceKeys);
}
