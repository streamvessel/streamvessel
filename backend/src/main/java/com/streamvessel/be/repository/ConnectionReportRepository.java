package com.streamvessel.be.repository;

import com.streamvessel.be.repository.entity.ConnectionReportEntity;
import java.time.Instant;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

public interface ConnectionReportRepository extends JpaRepository<ConnectionReportEntity, Long> {

    /**
     * Redeclared with REQUIRES_NEW, mirroring LoginChallengeRepository: a unique-constraint
     * violation aborts the transaction it runs in, so were this to share a caller's, the service's
     * catch would run but the commit would still throw — a 500 instead of the idempotent 202 that
     * a concurrent retry must get. saveAndFlush, not save, so the violation surfaces at this call
     * rather than at a later flush.
     */
    @Override
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    <S extends ConnectionReportEntity> S saveAndFlush(S entity);

    boolean existsByReportId(UUID reportId);

    long countByClientIpAndCreatedAtAfter(String clientIp, Instant since);

    /** Across all reporters: the global storage ceiling and the mail budget both read this. */
    long countByCreatedAtAfter(Instant since);
}
