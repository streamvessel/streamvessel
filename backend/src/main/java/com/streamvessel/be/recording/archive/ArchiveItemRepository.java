package com.streamvessel.be.recording.archive;

import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.UUID;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.transaction.annotation.Transactional;

public interface ArchiveItemRepository extends JpaRepository<ArchiveItem, UUID> {

    List<ArchiveItem> findByRuleIdAndFileIdIn(UUID ruleId, Collection<String> fileIds);

    /** Items whose copy left a multipart upload open, which must be aborted before they are deleted. */
    List<ArchiveItem> findByRuleIdAndUploadIdIsNotNull(UUID ruleId);

    /** Whether another recording's files already took any of these keys. */
    boolean existsByRuleIdAndDestinationKeyInAndRecordingIdNot(
            UUID ruleId, Collection<String> destinationKeys, String recordingId);

    /** Every item the rule holds for one recording: what a whole-recording trash weighs. */
    List<ArchiveItem> findByRuleIdAndRecordingId(UUID ruleId, String recordingId);

    /** Each status of the rule's items with its count, as {@code [status, count]} rows. */
    @Query("select i.status, count(i) from ArchiveItem i where i.ruleId = :rule group by i.status")
    List<Object[]> countByStatus(@Param("rule") UUID ruleId);

    /** Newest first; the status block shows the latest few. */
    List<ArchiveItem> findByRuleIdAndStatusOrderByUpdatedAtDesc(UUID ruleId, String status, Pageable pageable);

    /** Copies old enough for the trash step. */
    @Query("select i from ArchiveItem i where i.ruleId = :rule and i.status = 'COPIED' and i.copiedAt <= :before"
            + " order by i.copiedAt")
    List<ArchiveItem> findTrashable(@Param("rule") UUID ruleId, @Param("before") Instant before);

    @Modifying
    @Transactional
    @Query("delete from ArchiveItem i where i.ruleId = :rule")
    int deleteByRuleId(@Param("rule") UUID ruleId);
}
