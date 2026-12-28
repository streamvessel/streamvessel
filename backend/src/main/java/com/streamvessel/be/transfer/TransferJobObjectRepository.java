package com.streamvessel.be.transfer;

import java.util.Collection;
import java.util.List;
import java.util.UUID;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.transaction.annotation.Transactional;

public interface TransferJobObjectRepository extends JpaRepository<TransferJobObject, UUID> {

    Page<TransferJobObject> findByJobId(UUID jobId, Pageable pageable);

    Page<TransferJobObject> findByJobIdAndOutcome(UUID jobId, TransferObjectOutcome outcome, Pageable pageable);

    /**
     * Run right before the fresh rows for the same keys are inserted, in the same transaction, so a
     * retried object's row replaces its earlier one.
     */
    @Modifying
    @Transactional
    @Query("delete from TransferJobObject o where o.jobId = :jobId and o.sourceKey in :sourceKeys")
    void deleteByJobIdAndSourceKeyIn(@Param("jobId") UUID jobId, @Param("sourceKeys") Collection<String> sourceKeys);

    /** Only the four fields a retry needs, never whole entities: a job may hold 100,000 rows. */
    @Query("select new com.streamvessel.be.transfer.PriorSuccess(o.sourceKey, o.bytes, o.serverSide, o.sourceRevision) "
            + "from TransferJobObject o where o.jobId = :jobId and o.outcome = "
            + "com.streamvessel.be.transfer.TransferObjectOutcome.SUCCEEDED")
    List<PriorSuccess> findSucceededByJobId(@Param("jobId") UUID jobId);
}
