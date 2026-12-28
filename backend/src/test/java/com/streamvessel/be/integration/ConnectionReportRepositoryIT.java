package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.streamvessel.be.StreamVesselApplication;
import com.streamvessel.be.repository.ConnectionReportRepository;
import com.streamvessel.be.repository.entity.ConnectionReportEntity;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * The persistence properties the idempotent 202 rests on, against a real PostgreSQL: jsonb
 * round-trips the payload, a duplicate report_id fails AT the saveAndFlush call rather than at a
 * later commit, and that write commits in a transaction of its own.
 */
@SpringBootTest(classes = StreamVesselApplication.class)
@ActiveProfiles("flyway-it")
class ConnectionReportRepositoryIT extends AbstractPostgresIT {

    @Autowired
    private ConnectionReportRepository repository;

    @Autowired
    private TransactionTemplate transactionTemplate;

    @BeforeEach
    void clean() {
        repository.deleteAll();
    }

    private ConnectionReportEntity report(UUID reportId, String ip, String payload) {
        ConnectionReportEntity entity = new ConnectionReportEntity();
        entity.setReportId(reportId);
        entity.setSchemaVersion(1);
        entity.setContactEmail("reporter@example.com");
        entity.setClientIp(ip);
        entity.setPayload(payload);
        entity.setCreatedAt(Instant.now());
        return entity;
    }

    @Test
    void storesAndReadsBackJsonPayload() {
        UUID id = UUID.randomUUID();
        repository.saveAndFlush(report(id, "203.0.113.5", "{\"attempts\":[],\"omittedAttempts\":0}"));

        ConnectionReportEntity found = repository.findAll().getFirst();
        assertThat(found.getReportId()).isEqualTo(id);
        assertThat(found.getPayload()).contains("omittedAttempts");
        assertThat(repository.existsByReportId(id)).isTrue();
        assertThat(repository.existsByReportId(UUID.randomUUID())).isFalse();
    }

    @Test
    void duplicateReportIdFailsAtTheSaveCall() {
        UUID id = UUID.randomUUID();
        repository.saveAndFlush(report(id, "203.0.113.5", "{}"));

        // The property the concurrent-retry 202 rests on: it must throw HERE, so the service's
        // catch can turn it into a 202 rather than the request dying at commit time.
        assertThatThrownBy(() -> repository.saveAndFlush(report(id, "203.0.113.6", "{}")))
                .isInstanceOf(DataIntegrityViolationException.class);
    }

    /**
     * The negative control for REQUIRES_NEW, mirroring LoginChallengeWriteTransactionIT: a
     * degradation to REQUIRED is silent — the write still happens, just in the caller's transaction
     * — so rolling the caller back and finding the row anyway is the only thing that tells the two
     * propagations apart. A green suite would never notice the difference.
     */
    @Test
    void saveCommitsInATransactionOfItsOwn() {
        UUID id = UUID.randomUUID();

        transactionTemplate.execute(status -> {
            repository.saveAndFlush(report(id, "203.0.113.5", "{}"));
            status.setRollbackOnly();
            return null;
        });

        assertThat(repository.existsByReportId(id)).isTrue();
    }

    @Test
    void windowedCountsSeeOnlyRowsInsideTheWindow() {
        repository.saveAndFlush(report(UUID.randomUUID(), "203.0.113.5", "{}"));
        repository.saveAndFlush(report(UUID.randomUUID(), "203.0.113.5", "{}"));
        repository.saveAndFlush(report(UUID.randomUUID(), "198.51.100.9", "{}"));

        Instant hourAgo = Instant.now().minusSeconds(3600);
        assertThat(repository.countByClientIpAndCreatedAtAfter("203.0.113.5", hourAgo))
                .isEqualTo(2);
        assertThat(repository.countByCreatedAtAfter(hourAgo)).isEqualTo(3);
        assertThat(repository.countByCreatedAtAfter(Instant.now().plusSeconds(60)))
                .isZero();
    }
}
